import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { expect, onTestFinished, test, vi } from 'vitest'
import { createClient, migrate, projects, scheduledRefreshes, schedules } from '@canonry/canonry-db'
import { refreshKinds, SchedulableRunKinds, type RefreshKind } from '@canonry/canonry-contracts'
import { runBingJob, runInBingLane } from '../src/bing-job-lane.js'
import { RefreshQueue, type RefreshRevision } from '../src/refresh-queue.js'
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
  const db = createClient(file)
  migrate(db)
  db.insert(projects).values({
    id: 'p', name: 'example', displayName: 'Example', canonicalDomain: 'example.com',
    country: 'US', language: 'en', createdAt: now, updatedAt: now,
  }).run()
  const schedule = {
    id: 'ga', projectId: 'p', kind: 'ga-sync', enabled: false, integrationEnabled: true,
    cronExpr: '', recurrence: { everyDays: 14, startDate: '2026-09-23', time: '00:00' },
    timezone: 'America/New_York', nextRunAt: due, createdAt: now, updatedAt: now,
  }
  db.insert(schedules).values(schedule).run()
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
  const ga = () => db.select().from(schedules).where(eq(schedules.id, 'ga')).get()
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
  if (state === 'edited') db.update(schedules).set({ updatedAt: next }).where(eq(schedules.id, 'ga')).run()
  if (state === 'disabled') db.update(schedules).set({ integrationEnabled: false }).where(eq(schedules.id, 'ga')).run()
  if (state === 'deleted') db.delete(schedules).where(eq(schedules.id, 'ga')).run()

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

test('a dedicated slot survives deletion, and the bundle takes over on the next occurrence only', () => {
  const { db, scheduler, bundle } = setup()
  scheduler.start()
  scheduler.stop()
  const read = () => db.select().from(scheduledRefreshes).where(eq(scheduledRefreshes.kind, 'ga-sync')).get()
  const admitted = read()
  expect(admitted).toMatchObject({ dueAt: due, scheduleId: 'ga' })
  db.update(scheduledRefreshes).set({ startedAt: now, finishedAt: now }).run()
  db.delete(schedules).where(eq(schedules.id, 'ga')).run()
  bundle()
  scheduler.start()
  expect(read()).toEqual({ ...admitted, startedAt: now, finishedAt: now })
  expect(db.select().from(scheduledRefreshes).all()).toHaveLength(9)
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
    expect(slots.filter(row => row.kind !== reconnected).map(row => row.dueAt)).toEqual(Array(8).fill(due))
    expect(seen).toHaveLength(3)
    workers.resolve()
    await vi.waitFor(() => expect(seen).toHaveLength(9))
    expect([...seen].sort()).toEqual([...refreshKinds].sort())
  } finally {
    workers.resolve()
    queue.stop()
  }
})

test.each(['free', 'manual job'] as const)('a shared Bing key admits its waiting sync first and leaves capacity for GA and another Bing account (%s)', async lane => {
  const { db, scheduler, revision, config, schedule, wake } = setup()
  const inspect = SchedulableRunKinds['bing-inspect-sitemap']
  const sync = SchedulableRunKinds['bing-sync']
  const earlier = '2026-09-23T03:59:00.000Z'
  const connections = ['alpha', 'beta', 'gamma', 'other'].map(name => ({
    domain: name + '.test', apiKey: name === 'other' ? 'other-key' : 'shared-key', createdAt: now, updatedAt: now,
  }))
  config.bing = { connections }
  for (const connection of connections) {
    const id = connection.domain
    db.insert(projects).values({
      id, name: id, displayName: id, canonicalDomain: id, country: 'US', language: 'en', createdAt: now, updatedAt: now,
    }).run()
    db.insert(schedules).values({ ...schedule, id, projectId: id, kind: inspect, nextRunAt: id === 'alpha.test' ? '2026-09-23T03:58:00.000Z' : earlier }).run()
  }
  db.insert(schedules).values({ ...schedule, id: 'sync', projectId: 'alpha.test', kind: sync }).run()

  const manual = Promise.withResolvers<void>()
  const held = lane === 'manual job' ? runInBingLane('shared-key', 'inspect', () => manual.promise) : undefined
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
        queue.releaseBingKey()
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
      void runInBingLane('shared-key', 'inspect', async () => { order.push('manual inspection') })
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
    await vi.waitFor(() => expect(starts).toHaveLength(6))
    expect(starts.slice(3).sort()).toEqual([
      'alpha.test/bing-inspect-sitemap', 'beta.test/bing-inspect-sitemap', 'gamma.test/bing-inspect-sitemap',
    ])
    if (held) expect(order).toEqual(['scheduled sync', 'manual inspection'])
    const finished = () => db.select().from(scheduledRefreshes).all().filter(row => row.finishedAt)
    await vi.waitFor(() => expect(finished()).toHaveLength(5))
    coverage.resolve()
    await vi.waitFor(() => expect(finished()).toHaveLength(6))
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
  db.update(schedules).set({ kind }).where(eq(schedules.id, 'ga')).run()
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
    await vi.waitFor(() => expect(dispatch).toHaveBeenCalledExactlyOnceWith('example', kind, expect.any(Date)))
  } finally {
    queue.stop()
    manual.resolve()
    await held
  }
})
