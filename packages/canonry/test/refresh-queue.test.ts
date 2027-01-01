import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { expect, onTestFinished, test, vi } from 'vitest'
import { waitForDispatch } from './helpers/wait-for-dispatch.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, gbpLocations, integrationSchedules, projects, runs, scheduledRefreshes, schedules } from '@canonry/canonry-db'
import { refreshKinds, RunKinds, RunStatuses, RunTriggers, SchedulableRunKinds, type RefreshKind } from '@canonry/canonry-contracts'
import { runBingJob, runInBingLane } from '../src/bing-job-lane.js'
import { patchGoogleConnection } from '../src/google-config.js'
import { refreshIntegration, type DataRefreshClient } from '../src/data-refresh.js'
import { addLogListener, type LogEntry } from '../src/logger.js'
import { RefreshQueue, type RefreshRevision } from '../src/refresh-queue.js'
import { refreshRevision } from '../src/refresh-revision.js'
import type { CanonryConfig } from '../src/config.js'
import { Scheduler } from '../src/scheduler.js'

const due = '2026-09-23T04:00:00.000Z'
const now = '2026-09-23T04:00:01.000Z'
const next = '2026-10-07T04:00:00.000Z'

function setup() {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date(now))
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'refresh-queue-'))
  const file = path.join(dir, 'test.db')
  const db = createTestDatabase(file)
  db.insert(projects).values({
    id: 'p', name: 'example', displayName: 'Example', canonicalDomain: 'example.com',
    country: 'US', language: 'en', createdAt: now, updatedAt: now,
  }).run()
  const schedule = {
    id: 'ga', projectId: 'p', kind: 'ga-sync', enabled: false, integrationEnabled: true,
    cronExpr: '', recurrence: { everyDays: 14, startDate: '2026-09-23', time: '00:00' },
    timezone: 'America/New_York', nextRunAt: due, createdAt: now, updatedAt: now,
  }
  db.insert(integrationSchedules).values(schedule).run()
  const bundle = () => db.insert(schedules).values({
    ...schedule, id: 'all', kind: 'data-refresh', enabled: true, integrationEnabled: null,
  }).run()
  const revision = vi.fn<RefreshRevision>(() => 'grant-1')
  const wake = vi.fn(() => db.$client.inTransaction)
  const scheduler = new Scheduler(db, { onRunCreated: vi.fn(), onDataRefreshRequested: wake, getRefreshRevision: revision })
  onTestFinished(() => {
    scheduler.stop()
    db.$client.close()
    fs.rmSync(dir, { recursive: true, force: true })
    vi.useRealTimers()
  })
  const config: CanonryConfig = { database: file, apiUrl: 'http://localhost', apiKey: 'cnry_test', providers: {} }
  return { db, file, scheduler, revision, wake, bundle, config, schedule }
}

test('rollback retains the calendar slot, then either scheduler can wake exactly one durable handoff', async () => {
  const { db, scheduler, revision, wake, config } = setup()
  db.$client.exec("CREATE TEMP TRIGGER reject_receipt BEFORE INSERT ON scheduled_refreshes BEGIN SELECT RAISE(ABORT, 'busy'); END")
  scheduler.start()
  const ga = () => db.select().from(integrationSchedules).where(eq(integrationSchedules.id, 'ga')).get()
  expect(ga()).toMatchObject({ nextRunAt: due, updatedAt: now, lastRunAt: null })
  expect(wake).not.toHaveBeenCalled()
  db.$client.exec('DROP TRIGGER reject_receipt')
  vi.advanceTimersByTime(60_000)
  expect(ga()).toMatchObject({ nextRunAt: next, enabled: false, integrationEnabled: true })
  expect(wake).toHaveBeenCalledExactlyOnceWith('example')
  expect(wake).toHaveReturnedWith(false)
  scheduler.stop()
  scheduler.start()
  expect(wake).toHaveBeenCalledOnce()

  const dispatch = vi.fn(async () => {})
  const a = new RefreshQueue(db, revision, dispatch, config)
  const b = new RefreshQueue(db, revision, dispatch, config)
  a.wake()
  b.wake()
  await vi.advanceTimersByTimeAsync(0)
  expect(dispatch).toHaveBeenCalledExactlyOnceWith('example', 'ga-sync', new Date(Date.now()))
  expect(db.select().from(scheduledRefreshes).get()?.finishedAt).toBe(new Date().toISOString())
  a.stop()
  b.stop()
})

test.each(['pending', 'started', 'reconnected', 'edited', 'disabled', 'deleted'])('restart reconciles %s requests without replay', async state => {
  const { db, file, scheduler, revision, config } = setup()
  scheduler.start()
  scheduler.stop()
  // A sibling write cannot invalidate the admitted GA4 request.
  expect(db.update(schedules).set({ updatedAt: next }).where(eq(schedules.kind, 'doctor')).run().changes).toBe(1)
  if (state === 'started') db.update(scheduledRefreshes).set({ startedAt: now }).run()
  if (state === 'reconnected') revision.mockReturnValue('grant-2')
  if (state === 'edited') db.update(integrationSchedules).set({ updatedAt: next }).where(eq(integrationSchedules.id, 'ga')).run()
  if (state === 'disabled') db.update(integrationSchedules).set({ integrationEnabled: false }).where(eq(integrationSchedules.id, 'ga')).run()
  if (state === 'deleted') db.delete(integrationSchedules).where(eq(integrationSchedules.id, 'ga')).run()

  const reopened = createClient(file)
  const dispatch = vi.fn(async () => {})
  const queue = new RefreshQueue(reopened, revision, dispatch, config)
  try {
    queue.recover()
    await vi.advanceTimersByTimeAsync(0)
    queue.recover()
    expect(dispatch).toHaveBeenCalledTimes(state === 'pending' ? 1 : 0)
    expect(reopened.select().from(scheduledRefreshes).get()).toMatchObject({ dueAt: due, finishedAt: now })
  } finally {
    queue.stop()
    reopened.$client.close()
  }
})

test.each([
  [null, null, true],
  [null, 'https://example.com/sitemap.xml', true],
  ['https://example.com/news.xml', 'https://example.com/products.xml', false],
] as const)('restart checks the effective GSC sitemap (%s → %s) across token rotation', async (before, after, current) => {
  const { db, file, scheduler, revision, config } = setup()
  const kind = SchedulableRunKinds['gsc-sync']
  db.update(integrationSchedules).set({ kind }).run()
  config.google = { connections: [{
    domain: 'example.com', connectionType: 'gsc', propertyId: 'sc-domain:example.com', sitemapUrl: before,
    refreshToken: 'synthetic-refresh', createdAt: now, updatedAt: now,
  }] }
  revision.mockImplementation((...args) => refreshRevision(db, ...args, config))
  scheduler.start()
  scheduler.stop()
  patchGoogleConnection(config, 'example.com', 'gsc', { sitemapUrl: after, accessToken: 'rotated', updatedAt: next })

  const reopened = createClient(file)
  const dispatch = vi.fn(async () => {})
  const queue = new RefreshQueue(reopened, (...args) => refreshRevision(reopened, ...args, config), dispatch, config)
  try {
    queue.recover()
    await vi.advanceTimersByTimeAsync(0)
    queue.recover()
    await vi.advanceTimersByTimeAsync(0)
    expect(dispatch.mock.calls).toEqual(current ? [['example', kind, new Date(now)]] : [])
    expect(reopened.select().from(scheduledRefreshes).get()).toMatchObject({ kind, startedAt: current ? now : null, finishedAt: now })
  } finally {
    queue.stop()
    reopened.$client.close()
  }
})

test('upgraded GBP and Ads keep their combined refreshes and share one dispatch at a matching UTC slot', async () => {
  const { db, bundle, revision, config } = setup()
  bundle()
  const gbp = SchedulableRunKinds['gbp-sync']
  const ads = SchedulableRunKinds['ads-sync']
  const separate = '2026-10-06T04:00:00.000Z'
  const legacy = { projectId: 'p', enabled: true, timezone: 'UTC', createdAt: now, updatedAt: now }
  db.insert(schedules).values([
    { ...legacy, id: 'gbp', kind: gbp, cronExpr: '0 4 6,7 * *', nextRunAt: separate },
    { ...legacy, id: 'ads', kind: ads, cronExpr: '5/15 * * * *', nextRunAt: null },
  ]).run()
  const sent: RefreshKind[] = []
  const scheduler = new Scheduler(db, {
    onRunCreated: vi.fn(), onDataRefreshRequested: vi.fn(), getRefreshRevision: revision,
    onGbpSyncRequested: id => {
      sent.push(gbp)
      db.update(runs).set({ status: RunStatuses.completed }).where(eq(runs.id, id)).run()
    },
    onAdsSyncRequested: vi.fn(),
  })
  const recover = async (slot: string, pauseBundle = false) => {
    vi.setSystemTime(Date.parse(slot) + 1)
    scheduler.start()
    scheduler.stop()
    // A later bundle pause must not cancel the still-enabled direct occurrence.
    if (pauseBundle) db.update(schedules).set({ enabled: false }).where(eq(schedules.id, 'all')).run()
    // Restart between admission and the first bundled POST.
    const queue = new RefreshQueue(db, revision, async (_name, kind) => {
      if (kind === gbp || kind === ads) sent.push(kind)
    }, config)
    try {
      queue.recover()
      await waitForDispatch(() => expect(db.select().from(scheduledRefreshes).all().filter(row => !row.finishedAt)).toEqual([]))
      return sent.splice(0).sort()
    } finally {
      queue.stop()
    }
  }
  expect(await recover(due)).toEqual([ads, gbp])
  expect(await recover(separate)).toEqual([gbp])
  expect(await recover(next, true)).toEqual([gbp])
  expect(await recover(next)).toEqual([])
})

test.each(['pause', 'edit', 'rollback'])('pending GA4 survives only a modern sibling change (%s)', async event => {
  const { db, scheduler, revision, config, bundle } = setup()
  bundle()
  const later = '2026-09-23T04:01:00.000Z'
  const sibling = eq(schedules.id, 'all')
  // A modern bundle deliberately excludes GA4. A rolled-back one can run it
  // even if the earlier bundle still has receipts at GA4's exact due time.
  if (event !== 'rollback') {
    db.update(schedules).set({ nextRunAt: later, recurrence: { everyDays: 14, startDate: '2026-09-23', time: '00:01' } }).where(sibling).run()
    vi.setSystemTime(Date.parse(later) + 1)
  }
  scheduler.start()
  scheduler.stop()
  const ga = () => db.select().from(scheduledRefreshes).where(eq(scheduledRefreshes.kind, SchedulableRunKinds['ga-sync'])).get()
  expect(ga()).toMatchObject({ dueAt: due, scheduleId: 'ga', startedAt: null, finishedAt: null })
  const updatedAt = '2026-09-23T04:02:00.000Z'
  vi.setSystemTime(new Date(updatedAt))
  db.update(schedules).set(event === 'rollback'
    ? { updatedAt, lastRunAt: later, nextRunAt: next }
    : { updatedAt, enabled: event !== 'pause', nextRunAt: event === 'pause' ? null : next }).where(sibling).run()

  const sent: RefreshKind[] = []
  const queue = new RefreshQueue(db, revision, async (_, kind) => { sent.push(kind) }, config)
  try {
    queue.recover()
    await waitForDispatch(() => expect(ga()?.finishedAt).toEqual(expect.any(String)))
    queue.recover()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent.filter(kind => kind === SchedulableRunKinds['ga-sync'])).toHaveLength(event === 'rollback' ? 0 : 1)
  } finally { queue.stop() }
})

test.each(['overdue', 'pending'])('a 7.172 rollback bundle covers the %s GA4 slot only once', async state => {
  const { db, scheduler, revision, config, bundle } = setup()
  const warnings: LogEntry[] = []
  onTestFinished(addLogListener(entry => {
    if (entry.module === 'ScheduledRefresh' && entry.level === 'warn') warnings.push(entry)
  }))
  if (state === 'pending') {
    scheduler.start()
    scheduler.stop()
  }
  bundle()
  db.update(schedules).set({ lastRunAt: now, nextRunAt: next, integrationEnabled: false }).where(eq(schedules.id, 'all')).run()
  vi.setSystemTime(Date.parse(now) + 60_000)
  const sent: RefreshKind[] = []
  const queue = new RefreshQueue(db, revision, async (_name, kind) => { sent.push(kind) }, config)
  try {
    queue.recover()
    scheduler.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual([])
    scheduler.stop()
    // A current combined timer excludes GA4. Fire it first at the next
    // occurrence to prove that the dedicated callback still owns that slot.
    vi.setSystemTime(Date.parse(next) + 1)
    db.update(integrationSchedules).set({ nextRunAt: '2026-10-21T04:00:00.000Z' }).where(eq(integrationSchedules.id, 'ga')).run()
    scheduler.start()
    scheduler.stop()
    queue.wake()
    await waitForDispatch(() => expect(sent.sort()).toEqual(refreshKinds.filter(kind => kind !== SchedulableRunKinds['ga-sync']).sort()))
    // A later bundle edit changes its revision without changing what ran.
    db.update(schedules).set({ updatedAt: new Date(Date.parse(next) + 2).toISOString() }).where(eq(schedules.id, 'all')).run()
    db.update(integrationSchedules).set({ nextRunAt: next }).where(eq(integrationSchedules.id, 'ga')).run()
    scheduler.start()
    queue.wake()
    await waitForDispatch(() => expect(sent.sort()).toEqual([...refreshKinds].sort()))
    expect(warnings).toMatchObject([{
      action: 'skip.ambiguous-legacy-dispatch', projectId: 'p', kind: 'ga-sync', dueAt: due, otherLastRunAt: now,
    }])
  } finally { queue.stop() }
})

test.each(['pending', 'overdue', 'recreated'])('deleting a fired 7.172 bundle cannot replay %s GA4 on upgrade', async state => {
  const { db, scheduler, revision, config, bundle } = setup()
  if (state === 'pending') {
    scheduler.start()
    scheduler.stop()
  }
  bundle()
  db.update(schedules).set({ lastRunAt: now, nextRunAt: next }).where(eq(schedules.id, 'all')).run()
  db.delete(schedules).where(eq(schedules.id, 'all')).run()
  if (state === 'recreated') {
    bundle()
    db.update(schedules).set({ id: 'replacement', enabled: false, nextRunAt: null }).where(eq(schedules.id, 'all')).run()
  }
  const sent: RefreshKind[] = []
  const queue = new RefreshQueue(db, revision, async (_, kind) => { sent.push(kind) }, config)
  try {
    queue.recover()
    scheduler.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual([])
    scheduler.stop()
    vi.setSystemTime(Date.parse(next) + 1)
    scheduler.start()
    queue.wake()
    await vi.advanceTimersByTimeAsync(0)
    expect(sent).toEqual([SchedulableRunKinds['ga-sync']])
  } finally { queue.stop() }
})

test.each(['overdue', 'pending'])('a later combined catch-up cannot replay the %s GA4 slot covered by 7.172', async state => {
  const { db, scheduler, revision, config, bundle, schedule } = setup()
  // The combined timer was created first and is due again before GA4.
  db.delete(integrationSchedules).where(eq(integrationSchedules.id, 'ga')).run()
  bundle()
  db.insert(integrationSchedules).values(schedule).run()
  db.update(schedules).set({ nextRunAt: '2026-09-24T04:00:00.000Z', integrationEnabled: false }).where(eq(schedules.id, 'all')).run()
  if (state === 'pending') {
    scheduler.start()
    scheduler.stop()
  }
  db.update(schedules).set({ lastRunAt: now }).where(eq(schedules.id, 'all')).run()
  vi.setSystemTime(new Date('2026-09-24T04:00:01.000Z'))
  const sent: RefreshKind[] = []
  const queue = new RefreshQueue(db, revision, async (_name, kind) => { sent.push(kind) }, config)
  try {
    queue.recover()
    scheduler.start()
    await waitForDispatch(() => expect(db.select().from(scheduledRefreshes).all().filter(row => !row.finishedAt)).toEqual([]))
    expect(sent.sort()).toEqual(refreshKinds.filter(kind => kind !== SchedulableRunKinds['ga-sync']).sort())
  } finally { queue.stop() }
})

test.each(['all', 'gbp', 'deleted gbp'])('upgrade between matching legacy callbacks respects the prior %s dispatch', first => {
  const { db, bundle, schedule } = setup()
  bundle()
  db.insert(schedules).values({ ...schedule, id: 'gbp', kind: 'gbp-sync', enabled: true, integrationEnabled: null }).run()
  // 7.172.0 advanced one timer, then stopped before the other callback.
  db.update(schedules).set({ lastRunAt: now, nextRunAt: next }).where(eq(schedules.id, first === 'all' ? 'all' : 'gbp')).run()
  if (first === 'deleted gbp') db.delete(schedules).where(eq(schedules.id, 'gbp')).run()
  const scheduler = new Scheduler(db, { onRunCreated: vi.fn(), onDataRefreshRequested: vi.fn(), onGbpSyncRequested: vi.fn() })
  scheduler.start()
  scheduler.stop()
  const gbp = () => db.select().from(scheduledRefreshes).where(eq(scheduledRefreshes.kind, SchedulableRunKinds['gbp-sync'])).get()
  if (first === 'deleted gbp') expect(gbp()).toMatchObject({ finishedAt: now, startedAt: null })
  else expect(gbp()).toBeUndefined()
  expect(db.select().from(runs).all()).toEqual([])
  vi.setSystemTime(Date.parse(next) + 1)
  scheduler.start()
  scheduler.stop()
  expect(gbp()?.dueAt).toBe(next)
  if (first === 'deleted gbp') expect(gbp()).toMatchObject({ scheduleId: 'all', finishedAt: null })
  else expect(db.select().from(runs).all().map(row => row.kind)).toEqual(['gbp-sync'])
})

test.each(['all', 'gbp'])('a newly created timer (%s) makes GBP exclusive until paused', created => {
  const { db, scheduler, bundle, schedule } = setup()
  bundle()
  const kind = SchedulableRunKinds['gbp-sync']
  db.insert(schedules).values({
    ...schedule, kind, id: 'gbp', enabled: true, integrationEnabled: null,
    recurrence: { ...schedule.recurrence, startDate: '2026-09-24' }, nextRunAt: '2026-09-24T04:00:00.000Z',
  }).run()
  db.update(schedules).set({ integrationEnabled: false }).where(eq(schedules.id, created)).run()
  const read = () => db.select().from(scheduledRefreshes).where(eq(scheduledRefreshes.kind, kind)).get()
  scheduler.start()
  scheduler.stop()
  expect(read()).toBeUndefined()
  // A rolled-back scheduler can pause a known timer by writing only enabled.
  db.update(schedules).set({ enabled: false }).where(eq(schedules.id, 'gbp')).run()
  vi.setSystemTime(Date.parse(next) + 1)
  scheduler.start()
  expect(read()).toMatchObject({ dueAt: next, scheduleId: 'all' })
})

test('a dedicated slot survives deletion, and the bundle takes over on the next occurrence only', () => {
  const { db, scheduler, bundle } = setup()
  scheduler.start()
  scheduler.stop()
  const read = () => db.select().from(scheduledRefreshes).where(eq(scheduledRefreshes.kind, 'ga-sync')).get()
  const admitted = read()
  expect(admitted).toMatchObject({ dueAt: due, scheduleId: 'ga' })
  db.update(scheduledRefreshes).set({ startedAt: now, finishedAt: now }).run()
  db.delete(integrationSchedules).where(eq(integrationSchedules.id, 'ga')).run()
  bundle()
  scheduler.start()
  expect(read()).toEqual({ ...admitted, startedAt: now, finishedAt: now })
  expect(db.select().from(scheduledRefreshes).all()).toHaveLength(10)
  scheduler.stop()
  vi.setSystemTime(new Date(next).getTime() + 1)
  scheduler.start()
  expect(read()).toMatchObject({ dueAt: next, scheduleId: 'all', startedAt: null })
})

test('bounded slots stay occupied after a queued HTTP response until the worker settles', async () => {
  const { db, scheduler, revision, bundle, config } = setup()
  bundle()
  scheduler.start()
  const workers = Promise.withResolvers<void>()
  const seen: RefreshKind[] = []
  const queue: RefreshQueue = new RefreshQueue(db, revision, async (name, kind) => {
    expect(queue.claim(name, kind)).toBe(true)
    queue.track(workers.promise)
    seen.push(kind)
  }, config)
  try {
    queue.wake()
    await vi.advanceTimersByTimeAsync(0)
    expect(seen).toHaveLength(3)
    expect(queue.claim('example', seen[0]!)).toBe(false)
    // Reconnect a waiting integration while all three worker slots are occupied.
    const reconnected = refreshKinds.find(kind => !seen.includes(kind))!
    revision.mockImplementation((_project, kind) => kind === reconnected ? 'grant-2' : 'grant-1')
    scheduler.stop()
    vi.setSystemTime(Date.parse(next) + 1)
    scheduler.start()
    const slots = db.select().from(scheduledRefreshes).all()
    expect(slots.find(row => row.kind === reconnected)).toMatchObject({ dueAt: next, revision: 'grant-2', startedAt: null })
    expect(slots.filter(row => row.kind !== reconnected).map(row => row.dueAt)).toEqual(Array(9).fill(due))
    expect(seen).toHaveLength(3)
    workers.resolve()
    await waitForDispatch(() => expect(seen).toHaveLength(10))
    expect([...seen].sort()).toEqual([...refreshKinds].sort())
  } finally {
    workers.resolve()
    queue.stop()
  }
})

test.each([
  { lane: 'free', shared: 'key' },
  { lane: 'manual job', shared: 'sign-in account' },
])('a shared Bing $shared admits its waiting sync first and leaves capacity for GA and another Bing account ($lane)', async ({ lane, shared }) => {
  const { db, scheduler, revision, config, schedule, wake } = setup()
  const inspect = SchedulableRunKinds['bing-inspect-sitemap']
  const sync = SchedulableRunKinds['bing-sync']
  const earlier = '2026-09-23T03:59:00.000Z'
  const connections = ['alpha', 'beta', 'gamma', 'other'].map(name => {
    const account = name === 'other' ? 'other-account' : 'shared-account'
    return {
      domain: name + '.test', createdAt: now, updatedAt: now,
      ...(shared === 'key' ? { apiKey: account } : { oauth: { grantId: name, accountKey: account, accessToken: 'access-' + name, refreshToken: 'refresh-' + name, tokenExpiresAt: now } }),
    }
  })
  config.bing = { connections }
  for (const connection of connections) {
    const id = connection.domain
    db.insert(projects).values({
      id, name: id, displayName: id, canonicalDomain: id, country: 'US', language: 'en', createdAt: now, updatedAt: now,
    }).run()
    db.insert(integrationSchedules).values({ ...schedule, id, projectId: id, kind: inspect, nextRunAt: id === 'alpha.test' ? '2026-09-23T03:58:00.000Z' : earlier }).run()
  }
  db.insert(integrationSchedules).values({ ...schedule, id: 'sync', projectId: 'alpha.test', kind: sync }).run()

  const manual = Promise.withResolvers<void>()
  const held = lane === 'manual job' ? runInBingLane('shared-account', 'inspect', () => manual.promise) : undefined
  const worker = Promise.withResolvers<void>()
  const coverage = Promise.withResolvers<void>()
  const order: string[] = []
  const starts: string[] = []
  const queue: RefreshQueue = new RefreshQueue(db, revision, async (name, kind) => {
    expect(queue.claim(name, kind)).toBe(true)
    starts.push(name + '/' + kind)
    if (kind === sync) queue.track(runBingJob(db, config, name, 'sync', () => {
      order.push('scheduled sync')
      return worker.promise
    }))
    if (kind === inspect) queue.track(runBingJob(db, config, name, 'inspect', async () => {}).then(async () => {
      if (name === 'alpha.test') {
        queue.releaseSlot()
        await coverage.promise
      }
    }))
  }, config)
  try {
    wake.mockImplementation(() => {
      queue.wake()
      return db.$client.inTransaction
    })
    scheduler.start()
    await new Promise(resolve => setImmediate(resolve))
    if (held) {
      void runInBingLane('shared-account', 'inspect', async () => { order.push('manual inspection') })
      expect(order).toEqual([])
      manual.resolve()
      await held
      await new Promise(resolve => setImmediate(resolve))
      expect(order).toEqual(['scheduled sync'])
    }
    queue.wake()
    await new Promise(resolve => setImmediate(resolve))
    expect(starts.slice().sort()).toEqual(['alpha.test/bing-sync', 'example/ga-sync', 'other.test/bing-inspect-sitemap'])
    worker.resolve()
    await waitForDispatch(() => expect(starts).toHaveLength(6))
    expect(starts.slice(3).sort()).toEqual([
      'alpha.test/bing-inspect-sitemap', 'beta.test/bing-inspect-sitemap', 'gamma.test/bing-inspect-sitemap',
    ])
    if (held) expect(order).toEqual(['scheduled sync', 'manual inspection'])
    // alpha's follow-up coverage is still running, and holds no receipt or slot.
    const finished = () => db.select().from(scheduledRefreshes).all().filter(row => row.finishedAt)
    await waitForDispatch(() => expect(finished()).toHaveLength(6))
    coverage.resolve()
  } finally {
    queue.stop()
    coverage.resolve()
    manual.resolve()
    await held
    worker.resolve()
  }
})

test('a scheduled inspection stays pending behind manual Bing work and wakes when the lane is idle', async () => {
  const { db, scheduler, config, revision } = setup()
  config.bing = { connections: [{ domain: 'example.com', apiKey: 'occupied', createdAt: now, updatedAt: now }] }
  const kind = SchedulableRunKinds['bing-inspect-sitemap']
  db.update(integrationSchedules).set({ kind }).where(eq(integrationSchedules.id, 'ga')).run()
  const manual = Promise.withResolvers<void>()
  const held = runInBingLane('occupied', 'sync', () => manual.promise)
  const dispatch = vi.fn(async () => {})
  const queue = new RefreshQueue(db, revision, dispatch, config)
  try {
    scheduler.start()
    queue.wake()
    await new Promise(resolve => setImmediate(resolve))
    expect(db.select().from(scheduledRefreshes).get()).toMatchObject({ kind, startedAt: null, finishedAt: null })
    manual.resolve()
    await held
    await waitForDispatch(() => expect(dispatch).toHaveBeenCalledExactlyOnceWith('example', kind, expect.any(Date)))
  } finally {
    queue.stop()
    manual.resolve()
    await held
  }
})

test.each([
  [RunTriggers.manual, RunStatuses.failed, 1],
  [RunTriggers.manual, RunStatuses.cancelled, 1],
  // A manual sync may read less than the refresh: a shorter window, one component, provider or location.
  [RunTriggers.manual, RunStatuses.completed, 1],
  [RunTriggers.scheduled, RunStatuses.failed, 1],
  [RunTriggers.scheduled, RunStatuses.completed, 0],
] as const)('a scheduled refresh waits for a running %s sync that ends %s, then dispatches %i times', async (trigger, status, sent) => {
  const { db, scheduler, revision, config } = setup()
  const entries: LogEntry[] = []
  onTestFinished(addLogListener(entry => { if (entry.module === 'ScheduledRefresh') entries.push(entry) }))
  const logged = (action: string) => entries.filter(entry => entry.action === action)
  db.insert(runs).values({
    id: 'manual', projectId: 'p', kind: SchedulableRunKinds['ga-sync'], status: RunStatuses.running,
    trigger, createdAt: '2026-09-23T03:59:00.000Z',
  }).run()
  scheduler.start()
  scheduler.stop()
  const receipt = () => db.select().from(scheduledRefreshes).get()
  expect(receipt()).toMatchObject({ kind: 'ga-sync', dueAt: due, startedAt: null, finishedAt: null })
  const dispatch = vi.fn(async () => {})
  const queue = new RefreshQueue(db, revision, dispatch, config)
  const settle = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
    await new Promise(resolve => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(0)
  }
  try {
    queue.wake()
    await settle(0)
    // Another check while the sync still runs keeps waiting and logs nothing new.
    await settle(30_000)
    expect(dispatch).not.toHaveBeenCalled()
    expect(receipt()).toMatchObject({ startedAt: null, finishedAt: null })
    expect(logged('refresh.waiting')).toEqual([expect.objectContaining({ projectId: 'p', kind: 'ga-sync', dueAt: due, activeRunId: 'manual' })])
    db.update(runs).set({ status, finishedAt: new Date().toISOString() }).where(eq(runs.id, 'manual')).run()
    await settle(30_000)
    expect(dispatch).toHaveBeenCalledTimes(sent)
    expect(receipt()).toMatchObject({ startedAt: sent ? expect.any(String) : null, finishedAt: expect.any(String) })
    expect(logged('refresh.served')).toEqual(sent ? [] : [expect.objectContaining({ kind: 'ga-sync', dueAt: due, runId: 'manual' })])
  } finally { queue.stop() }
})

test.each([
  [RunTriggers.manual, 1],
  [RunTriggers.scheduled, 0],
] as const)('a refresh due before a %s sync that finished before the queue drained dispatches %i times', async (trigger, sent) => {
  const { db, scheduler, revision, config } = setup()
  db.insert(runs).values({
    id: 'earlier', projectId: 'p', kind: SchedulableRunKinds['ga-sync'], status: RunStatuses.completed, trigger,
    createdAt: due, startedAt: due, finishedAt: now,
  }).run()
  scheduler.start()
  scheduler.stop()
  const dispatch = vi.fn(async () => {})
  const queue = new RefreshQueue(db, revision, dispatch, config)
  try {
    queue.wake()
    await vi.advanceTimersByTimeAsync(0)
    await new Promise(resolve => setImmediate(resolve))
    expect(dispatch).toHaveBeenCalledTimes(sent)
    // A served receipt finishes without starting. A dispatched one starts, then finishes on release.
    expect(db.select().from(scheduledRefreshes).get()).toMatchObject({
      dueAt: due, startedAt: sent ? expect.any(String) : null, finishedAt: expect.any(String),
    })
  } finally { queue.stop() }
})

test('a refresh whose claim meets a sync that started after the queue checked waits for it, then runs', async () => {
  const { db, scheduler, revision, config } = setup()
  scheduler.start()
  scheduler.stop()
  const receipt = () => db.select().from(scheduledRefreshes).get()
  const refusals: unknown[] = []
  const claimed: string[] = []
  const queue: RefreshQueue = new RefreshQueue(db, revision, async (name, kind) => {
    // A manual sync of the same kind starts after the drain found none active.
    if (!refusals.length) {
      db.insert(runs).values({ id: 'manual', projectId: 'p', kind, status: RunStatuses.running, trigger: RunTriggers.manual, createdAt: now }).run()
    }
    try {
      expect(queue.claim(name, kind)).toBe(true)
    } catch (err) {
      refusals.push(err)
      throw err
    }
    claimed.push(kind)
  }, config)
  const settle = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
    await new Promise(resolve => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(0)
  }
  try {
    queue.wake()
    await settle(0)
    expect(refusals).toEqual([expect.objectContaining({ code: 'CONFLICT', statusCode: 409 })])
    expect(claimed).toEqual([])
    // The refused claim reached no provider, so the refresh stays pending behind the sync.
    expect(receipt()).toMatchObject({ dueAt: due, startedAt: null, finishedAt: null })
    db.update(runs).set({ status: RunStatuses.completed, finishedAt: new Date().toISOString() }).where(eq(runs.id, 'manual')).run()
    await settle(30_000)
    expect(claimed).toEqual(['ga-sync'])
    expect(refusals).toHaveLength(1)
    expect(receipt()).toMatchObject({ startedAt: expect.any(String), finishedAt: expect.any(String) })
  } finally { queue.stop() }
})

test.each([
  // POST /ads/sync answers with a sync of its kind already in flight and claims nothing.
  ['waits for a sync of its kind that started after the queue checked, then runs', true],
  ['is finished when nothing of its kind runs, as a refusal is', false],
] as const)('a refresh whose request answers without a claim %s', async (_label, manualStarts) => {
  const { db, scheduler, revision, config } = setup()
  scheduler.start()
  scheduler.stop()
  const receipt = () => db.select().from(scheduledRefreshes).get()
  let requests = 0
  const queue: RefreshQueue = new RefreshQueue(db, revision, async (name, kind) => {
    if (requests++ > 0) {
      queue.claim(name, kind)
      return
    }
    if (manualStarts) db.insert(runs).values({ id: 'manual', projectId: 'p', kind, status: RunStatuses.running, trigger: RunTriggers.manual, createdAt: now }).run()
  }, config)
  const settle = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
    await new Promise(resolve => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(0)
  }
  try {
    queue.wake()
    await settle(0)
    expect(requests).toBe(1)
    if (!manualStarts) {
      expect(receipt()).toMatchObject({ startedAt: expect.any(String), finishedAt: expect.any(String) })
      return
    }
    expect(receipt()).toMatchObject({ dueAt: due, startedAt: null, finishedAt: null })
    // A failed manual sync read nothing, so the refresh still runs.
    db.update(runs).set({ status: RunStatuses.failed, finishedAt: new Date().toISOString() }).where(eq(runs.id, 'manual')).run()
    await settle(30_000)
    expect(requests).toBe(2)
    expect(receipt()).toMatchObject({ startedAt: expect.any(String), finishedAt: expect.any(String) })
  } finally { queue.stop() }
})

test.each([
  ['returns to the queue when its claim met a newly started sync', true],
  ['stays started, so the next boot closes it, once it was claimed', false],
] as const)('a refresh released after the queue stops %s', async (_label, requeue) => {
  const { db, scheduler, revision, config } = setup()
  scheduler.start()
  scheduler.stop()
  const receipt = () => db.select().from(scheduledRefreshes).get()
  const queue: RefreshQueue = new RefreshQueue(db, revision, async (name, kind) => {
    // A manual sync of the same kind starts after the drain checked, and the server stops.
    if (requeue) db.insert(runs).values({ id: 'manual', projectId: 'p', kind, status: RunStatuses.running, trigger: RunTriggers.manual, createdAt: now }).run()
    queue.stop()
    queue.claim(name, kind)
  }, config)
  queue.wake()
  await vi.advanceTimersByTimeAsync(0)
  await new Promise(resolve => setImmediate(resolve))
  await vi.advanceTimersByTimeAsync(0)
  expect(receipt()).toMatchObject(requeue ? { startedAt: null, finishedAt: null } : { startedAt: expect.any(String), finishedAt: null })
  // The next boot runs a refresh that reached no provider, and never retries one that may have.
  const restarted = new RefreshQueue(db, revision, async () => {}, config)
  restarted.recover()
  restarted.stop()
  expect(receipt()).toMatchObject(requeue ? { dueAt: due, startedAt: null, finishedAt: null } : { finishedAt: expect.any(String) })
})

test('a refresh requeued after shutdown closed the database is released without an error', async () => {
  const { db, scheduler, revision, config } = setup()
  scheduler.start()
  scheduler.stop()
  const errors: LogEntry[] = []
  onTestFinished(addLogListener(entry => { if (entry.level === 'error') errors.push(entry) }))
  const refused: unknown[] = []
  // Like refreshIntegration, the dispatch reports a refused claim and resolves.
  const queue: RefreshQueue = new RefreshQueue(db, revision, async (name, kind) => {
    db.insert(runs).values({ id: 'manual', projectId: 'p', kind, status: RunStatuses.running, trigger: RunTriggers.manual, createdAt: now }).run()
    try {
      queue.claim(name, kind)
    } catch (err) {
      refused.push(err)
      queue.stop()
      db.$client.close()
    }
  }, config)
  queue.wake()
  await vi.advanceTimersByTimeAsync(0)
  await new Promise(resolve => setImmediate(resolve))
  await vi.advanceTimersByTimeAsync(0)
  expect(refused).toEqual([expect.objectContaining({ code: 'CONFLICT', statusCode: 409 })])
  expect(errors).toEqual([])
})

test('a refresh that waits for a newly started sync logs the wait, and a later failure still as a failure', async () => {
  const { db, scheduler, revision, config } = setup()
  scheduler.start()
  scheduler.stop()
  const entries: LogEntry[] = []
  onTestFinished(addLogListener(entry => { if (entry.module === 'DataRefresh') entries.push(entry) }))
  let requests = 0
  const client = {
    gaSync: async (name: string) => {
      // The first request meets a manual sync that started after the drain checked.
      if (requests++ === 0) {
        db.insert(runs).values({ id: 'manual', projectId: 'p', kind: RunKinds['ga-sync'], status: RunStatuses.running, trigger: RunTriggers.manual, createdAt: now }).run()
      }
      queue.claim(name, RunKinds['ga-sync'])
      throw new Error('GA4 request failed')
    },
  } as unknown as DataRefreshClient
  // Wired as the server wires it.
  const queue: RefreshQueue = new RefreshQueue(db, revision, (name, kind, at) =>
    refreshIntegration(client, name, kind, at, () => queue.requeued()), config)
  const settle = async (ms: number) => {
    await vi.advanceTimersByTimeAsync(ms)
    await new Promise(resolve => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(0)
  }
  const logged = () => entries.map(entry => [entry.level, entry.action])
  try {
    queue.wake()
    await settle(0)
    expect(logged()).toEqual([['info', 'integration.refresh-requeued']])
    db.update(runs).set({ status: RunStatuses.completed, finishedAt: new Date().toISOString() }).where(eq(runs.id, 'manual')).run()
    await settle(30_000)
    expect(requests).toBe(2)
    expect(logged()).toEqual([['info', 'integration.refresh-requeued'], ['warn', 'integration.refresh-failed']])
  } finally { queue.stop() }
})

test('a refresh that frees its slot before its coverage sweep frees it once, so at most three syncs run', async () => {
  const { db, scheduler, revision, bundle, config } = setup()
  bundle()
  scheduler.start()
  const syncs = new Map<RefreshKind, PromiseWithResolvers<void>>()
  const sweeps = new Map<RefreshKind, PromiseWithResolvers<void>>()
  const seen: RefreshKind[] = []
  const queue: RefreshQueue = new RefreshQueue(db, revision, async (name, kind) => {
    expect(queue.claim(name, kind)).toBe(true)
    const sync = Promise.withResolvers<void>()
    const sweep = Promise.withResolvers<void>()
    syncs.set(kind, sync)
    sweeps.set(kind, sweep)
    // As the server's GSC chain does: the sync ends, frees the slot, then sweeps coverage outside the queue.
    queue.track(sync.promise.then(() => {
      queue.releaseSlot()
      return sweep.promise
    }))
    seen.push(kind)
  }, config)
  const settle = async () => {
    for (let step = 0; step < 5; step++) {
      await vi.advanceTimersByTimeAsync(0)
      await new Promise(resolve => setImmediate(resolve))
    }
  }
  try {
    queue.wake()
    await settle()
    expect(seen).toHaveLength(3)
    const [first, second] = seen as [RefreshKind, RefreshKind]
    syncs.get(first)!.resolve()
    await settle()
    // Its slot went to the next refresh while its sweep runs.
    expect(seen).toHaveLength(4)
    sweeps.get(first)!.resolve()
    await settle()
    // The worker settled with its slot already free: three syncs run, and no fourth starts.
    expect(seen).toHaveLength(4)
    // Control: a sync that ends frees one slot, which admits exactly one more refresh.
    syncs.get(second)!.resolve()
    await settle()
    expect(seen).toHaveLength(5)
  } finally {
    for (const kind of seen) {
      syncs.get(kind)!.resolve()
      sweeps.get(kind)!.resolve()
    }
    await settle()
    queue.stop()
  }
})

test.each([true, false])('a dedicated Ads timer logs the run it skips for (active run: %s)', active => {
  const { db, revision } = setup()
  const entries: LogEntry[] = []
  onTestFinished(addLogListener(entry => { if (entry.module === 'ScheduledRefresh') entries.push(entry) }))
  const kind = SchedulableRunKinds['ads-sync']
  db.insert(schedules).values({
    id: 'ads', projectId: 'p', kind, enabled: true, integrationEnabled: false, cronExpr: '0 4 * * *',
    timezone: 'UTC', nextRunAt: due, createdAt: now, updatedAt: now,
  }).run()
  if (active) {
    db.insert(runs).values({ id: 'manual', projectId: 'p', kind, status: RunStatuses.running, trigger: RunTriggers.manual, createdAt: now }).run()
  }
  const handoff = vi.fn()
  const scheduler = new Scheduler(db, { onRunCreated: vi.fn(), onDataRefreshRequested: vi.fn(), onAdsSyncRequested: handoff, getRefreshRevision: revision })
  scheduler.start()
  scheduler.stop()
  expect(handoff).toHaveBeenCalledTimes(active ? 0 : 1)
  expect(db.select().from(runs).where(eq(runs.kind, kind)).all()).toHaveLength(1)
  expect(entries.filter(entry => entry.action === 'refresh.skipped-active'))
    .toEqual(active ? [expect.objectContaining({ projectId: 'p', kind, dueAt: due, activeRunId: 'manual' })] : [])
})

test.each([SchedulableRunKinds['gbp-sync'], SchedulableRunKinds['ads-sync']] as const)(
  'a %s handoff that throws fails its run, so the next occurrence still runs',
  kind => {
    const { db, revision } = setup()
    db.insert(schedules).values({
      id: 'direct', projectId: 'p', kind, enabled: true, integrationEnabled: false, cronExpr: '0 4 * * *',
      timezone: 'UTC', nextRunAt: due, createdAt: now, updatedAt: now,
    }).run()
    const handoff = vi.fn().mockImplementationOnce(() => { throw new Error('SQLITE_BUSY: database is locked') })
    const callbacks = kind === SchedulableRunKinds['gbp-sync'] ? { onGbpSyncRequested: handoff } : { onAdsSyncRequested: handoff }
    const scheduler = new Scheduler(db, { onRunCreated: vi.fn(), onDataRefreshRequested: vi.fn(), getRefreshRevision: revision, ...callbacks })
    const directRuns = () => db.select().from(runs).where(eq(runs.kind, kind)).orderBy(runs.createdAt).all()
    scheduler.start()
    scheduler.stop()
    expect(directRuns()).toEqual([expect.objectContaining({
      status: RunStatuses.failed, finishedAt: expect.any(String), error: expect.stringContaining('SQLITE_BUSY'),
    })])
    vi.setSystemTime(Date.parse('2026-09-24T04:00:00.000Z') + 1)
    scheduler.start()
    scheduler.stop()
    expect(handoff).toHaveBeenCalledTimes(2)
    expect(directRuns().map(row => row.status)).toEqual([RunStatuses.failed, RunStatuses.queued])
  },
)

/** A due calendar GBP timer whose start fails until `handoff` lets it through. */
function calendarGbpStart(
  handoff: (runId: string, projectId: string) => void,
  timer: { recurrence?: { everyDays: number; startDate: string; time: string }; nextRunAt?: string; bootAt?: string } = {},
) {
  const { db, revision } = setup()
  db.insert(gbpLocations).values({
    id: 'loc', projectId: 'p', accountName: 'accounts/1', locationName: 'locations/1',
    displayName: 'Downtown', selected: true, createdAt: now, updatedAt: now,
  }).run()
  db.insert(schedules).values({
    id: 'gbp', projectId: 'p', kind: SchedulableRunKinds['gbp-sync'], enabled: true, integrationEnabled: false,
    cronExpr: '', recurrence: timer.recurrence ?? { everyDays: 14, startDate: '2026-09-23', time: '04:00' },
    timezone: 'UTC', nextRunAt: timer.nextRunAt ?? due, createdAt: now, updatedAt: now,
  }).run()
  const scheduler = new Scheduler(db, {
    onRunCreated: vi.fn(), onDataRefreshRequested: vi.fn(), getRefreshRevision: revision,
    getGbpGrantId: () => 'grant-1', onGbpSyncRequested: handoff,
  })
  onTestFinished(() => scheduler.stop())
  const gbpRuns = () => db.select().from(runs).where(eq(runs.kind, SchedulableRunKinds['gbp-sync'])).orderBy(runs.createdAt).all()
  if (timer.bootAt) vi.setSystemTime(new Date(timer.bootAt))
  scheduler.start()
  const [queued] = gbpRuns()
  expect(queued).toMatchObject({ status: RunStatuses.queued, startedAt: null })
  return { db, scheduler, gbpRuns, runId: queued!.id }
}

const busy = () => { throw new Error('SQLITE_BUSY: database is locked') }

test('a calendar GBP start that fails once is retried with the same run a minute later', () => {
  const handoff = vi.fn<(runId: string, projectId: string) => void>().mockImplementationOnce(busy)
  const { scheduler, gbpRuns, runId } = calendarGbpStart(handoff)
  // A second report of the same failure keeps one retry.
  scheduler.failUnstartedSync(runId, 'p', RunKinds['gbp-sync'], new Error('SQLITE_BUSY: database is locked'))
  vi.advanceTimersByTime(59_999)
  expect(handoff).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(1)
  expect(handoff.mock.calls).toEqual([[runId, 'p'], [runId, 'p']])
  vi.advanceTimersByTime(60 * 60_000)
  expect(handoff).toHaveBeenCalledTimes(2)
  expect(gbpRuns()).toEqual([expect.objectContaining({ id: runId, status: RunStatuses.queued, error: null })])
})

test('a calendar GBP start that keeps failing fails its run ten minutes after it was queued', () => {
  const handoff = vi.fn<(runId: string, projectId: string) => void>(busy)
  const { scheduler, gbpRuns, runId } = calendarGbpStart(handoff)
  vi.advanceTimersByTime(9 * 60_000)
  expect(handoff).toHaveBeenCalledTimes(10)
  expect(gbpRuns()).toEqual([expect.objectContaining({ id: runId, status: RunStatuses.queued })])
  vi.advanceTimersByTime(60_000)
  expect(handoff).toHaveBeenCalledTimes(11)
  expect(gbpRuns()).toEqual([expect.objectContaining({
    id: runId, status: RunStatuses.failed, finishedAt: expect.any(String), error: expect.stringContaining('SQLITE_BUSY'),
  })])
  vi.advanceTimersByTime(60 * 60_000)
  expect(handoff).toHaveBeenCalledTimes(11)
  // The failed run no longer blocks the next occurrence.
  scheduler.stop()
  vi.setSystemTime(Date.parse(next) + 1000)
  handoff.mockImplementation(() => {})
  scheduler.start()
  expect(handoff).toHaveBeenCalledTimes(12)
  expect(gbpRuns().map(row => row.status)).toEqual([RunStatuses.failed, RunStatuses.queued])
})

test('a calendar GBP start stops retrying before the next occurrence, so that occurrence starts its own run', () => {
  // A daily 04:00 timer that missed yesterday's slot, caught up at boot at 03:55:30.
  const handoff = vi.fn<(runId: string, projectId: string) => void>(busy)
  const { db, gbpRuns, runId } = calendarGbpStart(handoff, {
    recurrence: { everyDays: 1, startDate: '2026-09-22', time: '04:00' },
    nextRunAt: '2026-09-22T04:00:00.000Z', bootAt: '2026-09-23T03:55:30.000Z',
  })
  expect(db.select().from(schedules).where(eq(schedules.id, 'gbp')).get()?.nextRunAt).toBe('2026-09-23T04:00:00.000Z')
  // Retries at 03:56:30, 03:57:30, 03:58:30 and 03:59:30 fail. The next would
  // come after 04:00, so the run fails now.
  vi.advanceTimersByTime(4 * 60_000)
  expect(handoff).toHaveBeenCalledTimes(5)
  expect(gbpRuns()).toEqual([expect.objectContaining({
    id: runId, status: RunStatuses.failed, finishedAt: expect.any(String), error: expect.stringContaining('SQLITE_BUSY'),
  })])
  // The 04:00 occurrence reserves a run of its own and starts it.
  handoff.mockImplementation(() => {})
  vi.advanceTimersByTime(30_000)
  expect(handoff).toHaveBeenCalledTimes(6)
  const [failed, started] = gbpRuns()
  expect(handoff).toHaveBeenLastCalledWith(started?.id, 'p')
  expect([failed?.id, failed?.status, started?.status]).toEqual([runId, RunStatuses.failed, RunStatuses.queued])
  vi.advanceTimersByTime(60 * 60_000)
  expect(handoff).toHaveBeenCalledTimes(6)
})

test.each([
  ['its run is cancelled', 'cancelled', RunStatuses.cancelled],
  ['its timer is edited', 'edited', RunStatuses.failed],
  ['the scheduler stops', 'stopped', RunStatuses.queued],
] as const)('a calendar GBP start that failed is not retried once %s', (_label, state, status) => {
  const handoff = vi.fn<(runId: string, projectId: string) => void>(busy)
  const { db, scheduler, gbpRuns, runId } = calendarGbpStart(handoff)
  if (state === 'cancelled') db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: now }).where(eq(runs.id, runId)).run()
  // An edit changes the timer the run was admitted for, so nothing resumes it.
  if (state === 'edited') db.update(schedules).set({ updatedAt: '2026-09-23T04:00:30.000Z' }).where(eq(schedules.id, 'gbp')).run()
  if (state === 'stopped') {
    scheduler.stop()
    // A worker that fails during shutdown also leaves the run for the next boot.
    scheduler.failUnstartedSync(runId, 'p', RunKinds['gbp-sync'], new Error('worker stopped'))
  }
  vi.advanceTimersByTime(60 * 60_000)
  expect(handoff).toHaveBeenCalledTimes(1)
  expect(gbpRuns()).toEqual([expect.objectContaining({ id: runId, status })])
})
