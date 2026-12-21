import { eq } from 'drizzle-orm'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import cron from 'node-cron'
import { afterEach, expect, test, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, scheduledRefreshes, schedules } from '@canonry/canonry-db'
import { refreshKinds } from '@canonry/canonry-contracts'
import { addLogListener, type LogEntry } from '../src/logger.js'
import { RefreshQueue } from '../src/refresh-queue.js'
import { Scheduler } from '../src/scheduler.js'

const cleanups: Array<() => void> = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

/** Enabled cron schedules for one project, stored as an older version saved them. */
function storedSchedules(rows: Array<{ kind: string; cronExpr: string; timezone: string; nextRunAt?: string; lastRunAt?: string }>, options: { spreadMs?: number } = {}) {
  const now = new Date().toISOString()
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-unrunnable-cron-'))
  const db = createTestDatabase(path.join(directory, 'test.db'))
  cleanups.push(() => fs.rmSync(directory, { recursive: true, force: true }))
  cleanups.push(() => db.$client.close())
  db.insert(projects).values({
    id: 'project', name: 'example', displayName: 'Example', canonicalDomain: 'example.test',
    country: 'US', language: 'en', createdAt: now, updatedAt: now,
  }).run()
  for (const row of rows) {
    db.insert(schedules).values({
      id: `schedule-${row.kind}`, projectId: 'project', kind: row.kind, cronExpr: row.cronExpr, timezone: row.timezone, nextRunAt: row.nextRunAt, lastRunAt: row.lastRunAt,
      enabled: true, providers: [], createdAt: now, updatedAt: now,
    }).run()
  }
  const entries: LogEntry[] = []
  cleanups.push(addLogListener(entry => { if (entry.module === 'Scheduler') entries.push(entry) }))
  const refresh = vi.fn()
  const doctor = vi.fn()
  const scheduler = new Scheduler(db, { onRunCreated: vi.fn(), onDataRefreshRequested: refresh, onDoctorRequested: doctor }, options)
  cleanups.push(() => scheduler.stop())
  const kindsLogged = (action: string) => entries.filter(entry => entry.action === action).map(entry => entry.kind).sort()
  return { db, scheduler, entries, kindsLogged, refresh, doctor }
}

test('start skips each stored cron the scheduler cannot run, keeps its row, and registers the rest', () => {
  const stored = [
    { kind: 'data-refresh', cronExpr: '30 12 * * *', timezone: 'UTC' },
    // node-cron reads these two but no time ever matches them, so its
    // schedule() threw and start() registered no schedule at all.
    { kind: 'answer-visibility', cronExpr: '0 0 1-7 * 1#5', timezone: 'UTC' },
    { kind: 'gbp-sync', cronExpr: '30 2 8-14 3 0', timezone: 'America/New_York' },
    // A zone Intl does not know made schedule() throw the same way.
    { kind: 'backlinks-sync', cronExpr: '0 3 * * *', timezone: 'Mars/Olympus_Mons' },
  ]
  const { db, scheduler, entries, kindsLogged } = storedSchedules(stored)
  const tasksBefore = cron.getTasks().size

  scheduler.start()

  expect(kindsLogged('cron.invalid')).toEqual(['answer-visibility', 'backlinks-sync', 'gbp-sync'])
  expect(entries.find(entry => entry.action === 'cron.invalid' && entry.kind === 'gbp-sync'))
    .toMatchObject({ projectId: 'project', cronExpr: '30 2 8-14 3 0', timezone: 'America/New_York' })
  // The project's default health schedule is created and registered too.
  expect(kindsLogged('cron.registered')).toEqual(['data-refresh', 'doctor'])
  // Checking a cron leaves no node-cron task behind: only the two registered ones remain.
  expect(cron.getTasks().size).toBe(tasksBefore + 2)
  // The rows stay as stored, so the doctor can still report them.
  const kept = db.select({ kind: schedules.kind, cronExpr: schedules.cronExpr, timezone: schedules.timezone, enabled: schedules.enabled })
    .from(schedules).all().filter(row => row.kind !== 'doctor')
  expect(kept).toEqual(stored.map(row => ({ ...row, enabled: true })))
})

test('a schedule whose registration throws is logged and skipped, and the others still register', () => {
  const { scheduler, entries, kindsLogged } = storedSchedules([
    { kind: 'data-refresh', cronExpr: '30 12 * * *', timezone: 'UTC' },
    { kind: 'answer-visibility', cronExpr: '0 9 * * 1', timezone: 'UTC' },
  ])
  // A failure the cron check cannot foresee, such as node-cron refusing the task itself.
  const schedule = cron.schedule
  vi.spyOn(cron, 'schedule').mockImplementation((expression, task, options) => {
    if (expression === '0 9 * * 1') throw new Error('node-cron refused the task')
    return schedule(expression, task, options)
  })

  scheduler.start()

  expect(entries.filter(entry => entry.action === 'schedule.start-failed')).toEqual([
    expect.objectContaining({ projectId: 'project', kind: 'answer-visibility', error: 'node-cron refused the task' }),
  ])
  expect(kindsLogged('cron.registered')).toEqual(['data-refresh', 'doctor'])
})

test.each([true, false])('an older first-Monday prediction catches up once even after an off-day restart (%s)', earlyBoot => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-09-01T04:00:30Z'))
  const { db, scheduler, refresh } = storedSchedules([{
    kind: 'data-refresh', cronExpr: '0 4 1-7 * 1', timezone: 'UTC', nextRunAt: '2026-09-01T04:00:00.000Z',
  }])
  const restart = () => {
    scheduler.start()
    scheduler.stop()
    return db.select().from(schedules).all().find(row => row.id === 'schedule-data-refresh')
  }
  if (earlyBoot) {
    expect(restart()).toMatchObject({ nextRunAt: '2026-09-07T04:00:00.000Z', lastRunAt: null })
    expect(refresh).not.toHaveBeenCalled()
  }
  vi.setSystemTime(new Date(earlyBoot ? '2026-09-07T04:00:30Z' : '2026-09-07T04:00:00Z'))
  expect(restart()?.nextRunAt).toBe('2026-10-05T04:00:00.000Z')
  restart()
  expect(refresh).toHaveBeenCalledExactlyOnceWith('example')
})

test.each(['30 1 25-31 * 0', '30 1 * * *'])('a restart between the two London 01:30s keeps exactly the live occurrence for %s', cronExpr => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-10-25T01:10:00Z'))
  const { db, scheduler, refresh } = storedSchedules([{
    kind: 'data-refresh', cronExpr, timezone: 'Europe/London', nextRunAt: '2026-10-25T00:30:00.000Z',
  }])
  scheduler.start()
  scheduler.stop()
  expect(refresh).not.toHaveBeenCalled()
  expect(db.select().from(schedules).all().find(row => row.id === 'schedule-data-refresh')?.nextRunAt)
    .toBe('2026-10-25T01:30:00.000Z')
  vi.setSystemTime(new Date('2026-10-25T01:31:00Z'))
  scheduler.start()
  scheduler.stop()
  scheduler.start()
  expect(refresh).toHaveBeenCalledExactlyOnceWith('example')
})

test.each(['before', 'after'])('a tick crossing registration fires once when the clock moves %s arming', async when => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const nextRunAt = '2026-09-07T04:00:00.000Z'
  vi.setSystemTime(Date.parse(nextRunAt) - 1)
  const cronExpr = '0 4 1-7 * 1'
  const { scheduler, doctor } = storedSchedules([{ kind: 'doctor', cronExpr, timezone: 'UTC', nextRunAt }])
  const schedule = cron.schedule
  vi.spyOn(cron, 'schedule').mockImplementation((expression, task, options) => {
    if (expression === cronExpr && when === 'before') vi.setSystemTime(Date.parse(nextRunAt))
    const live = schedule(expression, task, options)
    if (expression === cronExpr && when === 'after') vi.setSystemTime(Date.parse(nextRunAt))
    return live
  })
  scheduler.start()
  await vi.advanceTimersByTimeAsync(125_000)
  expect(doctor).toHaveBeenCalledExactlyOnceWith('example')
})

test.each(['30 1 25-31 * 0', '30 1 * * *'])('a restart at 01:45 BST still arms 01:30 GMT for %s', async cronExpr => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-10-25T00:45:00Z'))
  const nextRunAt = '2026-10-25T01:30:00.000Z'
  const { scheduler, refresh, db } = storedSchedules([{ kind: 'data-refresh', cronExpr, timezone: 'Europe/London', nextRunAt }])
  scheduler.start()
  scheduler.stop()
  scheduler.start()
  expect(db.select().from(schedules).all().find(row => row.id === 'schedule-data-refresh')?.nextRunAt).toBe(nextRunAt)
  await vi.advanceTimersByTimeAsync(45 * 60_000 - 1)
  expect(refresh).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1_001)
  expect(refresh).toHaveBeenCalledExactlyOnceWith('example')
  scheduler.stop()
  scheduler.start()
  expect(refresh).toHaveBeenCalledTimes(1)
})

test.each([
  { attempted: false, forecast: '2026-10-26T01:30:00.000Z' },
  { attempted: true, forecast: '2026-10-26T01:30:00.000Z' },
  { attempted: true, forecast: '2026-10-25T01:30:00.000Z' },
])('a legacy London save at 01:45 BST only admits an unserved 01:30 GMT ($attempted, $forecast)', async ({ attempted, forecast }) => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const saved = '2026-10-25T00:45:00.000Z'
  vi.setSystemTime(new Date(saved))
  // 7.172 predicts tomorrow on save, but another boot at 01:10 GMT can
  // rewrite the prediction to today even after a catch-up at 01:45 BST.
  const { scheduler, refresh } = storedSchedules([{
    kind: 'data-refresh', cronExpr: '30 1 * * *', timezone: 'Europe/London',
    nextRunAt: forecast, lastRunAt: attempted ? saved : undefined,
  }])
  vi.setSystemTime(new Date('2026-10-25T01:10:00Z'))
  scheduler.start()
  await vi.advanceTimersByTimeAsync(20 * 60_000 - 1)
  expect(refresh).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1_001)
  expect(refresh).toHaveBeenCalledTimes(attempted ? 0 : 1)
  scheduler.stop()
  scheduler.start()
  expect(refresh).toHaveBeenCalledTimes(attempted ? 0 : 1)
})

test('a stored spring-gap forecast cannot start a refresh for a nonexistent local minute', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-03-08T07:31:00Z'))
  const { scheduler, refresh } = storedSchedules([{
    kind: 'data-refresh', cronExpr: '30 2 * * *', timezone: 'America/New_York', nextRunAt: '2026-03-08T07:30:00.000Z',
  }])
  scheduler.start()
  expect(refresh).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(23 * 3_600_000)
  expect(refresh).toHaveBeenCalledExactlyOnceWith('example')
})

test.each(['01:10', '01:31'])('an upgrade at %s GMT cannot replay a London 01:30 already attempted by the old server', async boot => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date(`2026-10-25T${boot}:30Z`))
  const { scheduler, refresh, db } = storedSchedules([{
    kind: 'data-refresh', cronExpr: '30 1 * * *', timezone: 'Europe/London',
    // 7.172 caught up 01:30 BST after the clocks changed and saved 01:30 GMT again.
    lastRunAt: '2026-10-25T01:10:01.000Z', nextRunAt: '2026-10-25T01:30:00.000Z',
  }])
  scheduler.start()
  await vi.advanceTimersByTimeAsync(22 * 60_000)
  expect(refresh).not.toHaveBeenCalled()
  expect(db.select().from(schedules).all().find(row => row.id === 'schedule-data-refresh')?.nextRunAt)
    .toBe('2026-10-26T01:30:00.000Z')
})

test.each([
  // 7.172 ran 01:15 GMT on time, after a 30 s spread, and saved 01:30 GMT.
  { boot: '2026-10-25T01:16:00Z', lastRunAt: '2026-10-25T01:15:30.012Z', nextRunAt: '2026-10-25T01:30:00.000Z' },
  // 7.172 was down from yesterday, caught up 01:15 BST at 01:35 BST, and
  // saved cron-parser's next run: 01:15 GMT tomorrow.
  { boot: '2026-10-25T00:40:00Z', lastRunAt: '2026-10-25T00:35:00.000Z', nextRunAt: '2026-10-26T01:15:00.000Z' },
  // A 7.172 restart after 01:00 GMT then saved today's 01:15 GMT instead.
  { boot: '2026-10-25T01:05:00Z', lastRunAt: '2026-10-25T00:35:00.000Z', nextRunAt: '2026-10-25T01:15:00.000Z' },
])('an upgrade at $boot after a 7.172 firing still runs the unserved 01:30 GMT once', async ({ boot, lastRunAt, nextRunAt }) => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-10-01T00:00:00Z'))
  const { scheduler, refresh, db } = storedSchedules([{
    kind: 'data-refresh', cronExpr: '15,30 1 * * *', timezone: 'Europe/London', lastRunAt, nextRunAt,
  }])
  vi.setSystemTime(new Date(boot))
  scheduler.start()
  await vi.advanceTimersByTimeAsync(Date.parse('2026-10-25T01:30:00Z') - Date.parse(boot) - 1)
  expect(refresh).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(refresh).toHaveBeenCalledExactlyOnceWith('example')
  scheduler.stop()
  scheduler.start()
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  expect(refresh).toHaveBeenCalledTimes(1)
  expect(db.select().from(schedules).all().find(row => row.id === 'schedule-data-refresh')?.nextRunAt)
    .toBe('2026-10-26T01:15:00.000Z')
})

test('distinct eligible minutes in a repeated hour each fire once across a restart', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-10-25T00:50:00Z'))
  const { scheduler, doctor } = storedSchedules([{
    kind: 'doctor', cronExpr: '15,30 1 * * *', timezone: 'Europe/London', nextRunAt: '2026-10-25T01:15:00.000Z',
  }])
  scheduler.start()
  await vi.advanceTimersByTimeAsync(26 * 60_000)
  expect(doctor).toHaveBeenCalledTimes(1)
  scheduler.stop()
  scheduler.start()
  await vi.advanceTimersByTimeAsync(15 * 60_000)
  expect(doctor).toHaveBeenCalledTimes(2)
})

test.each([
  ['finished', 2],
  ['still pending', 1],
] as const)('a refresh timer runs both London GMT minutes, and merges 01:30 into 01:15 work %s', async (state, perKind) => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  // 01:50 BST: both BST copies have passed, both GMT copies are ahead.
  vi.setSystemTime(new Date('2026-10-25T00:50:00Z'))
  const { scheduler, refresh, db } = storedSchedules([{
    kind: 'data-refresh', cronExpr: '15,30 1 * * *', timezone: 'Europe/London', nextRunAt: '2026-10-25T01:15:00.000Z',
  }])
  const dispatched: string[] = []
  const queue = new RefreshQueue(db, () => '', async (_name, kind) => { dispatched.push(kind) }, {
    database: ':memory:', apiUrl: 'http://localhost', apiKey: 'cnry_test', providers: {},
  })
  cleanups.push(() => queue.stop())
  // A busy queue leaves the 01:15 work unstarted until after 01:30.
  if (state === 'finished') refresh.mockImplementation(() => queue.wake())
  const open = () => db.select().from(scheduledRefreshes).all().filter(row => !row.finishedAt)
  scheduler.start()
  await vi.advanceTimersByTimeAsync(26 * 60_000)
  expect(refresh).toHaveBeenCalledOnce()
  if (state === 'finished') await vi.waitFor(() => expect(open()).toEqual([]))
  else expect(open()).toHaveLength(refreshKinds.length)
  await vi.advanceTimersByTimeAsync(15 * 60_000)
  expect(refresh).toHaveBeenCalledTimes(perKind)
  queue.wake()
  await vi.waitFor(() => expect(open()).toEqual([]))
  expect(Object.fromEntries(refreshKinds.map(kind => [kind, dispatched.filter(sent => sent === kind).length])))
    .toEqual(Object.fromEntries(refreshKinds.map(kind => [kind, perKind])))
  expect(db.select().from(schedules).all().find(row => row.id === 'schedule-data-refresh')?.nextRunAt).toBe('2026-10-26T01:15:00.000Z')
})

test.each(['00:45', '01:10'])('a catch-up for yesterday at %s UTC leaves today’s repeated minute eligible', async boot => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date(`2026-10-25T${boot}:00Z`))
  const { scheduler, refresh, db } = storedSchedules([{
    kind: 'data-refresh', cronExpr: '30 1 * * *', timezone: 'Europe/London', nextRunAt: '2026-10-24T00:30:00.000Z',
  }])
  scheduler.start()
  expect(refresh).toHaveBeenCalledTimes(1)
  // The worker finished yesterday's request. A pending request would coalesce.
  const completedAt = new Date().toISOString()
  db.update(scheduledRefreshes).set({ startedAt: completedAt, finishedAt: completedAt }).run()
  scheduler.stop()
  vi.setSystemTime(new Date('2026-10-25T01:12:00Z'))
  scheduler.start()
  await vi.advanceTimersByTimeAsync(19 * 60_000)
  expect(refresh).toHaveBeenCalledTimes(2)
})

test('the native timer and repeated-hour fallback cannot both dispatch one tick', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-10-25T00:29:59.999Z'))
  const cronExpr = '30 1 * * *'
  const { scheduler, doctor } = storedSchedules([{
    kind: 'doctor', cronExpr, timezone: 'Europe/London', nextRunAt: '2026-10-25T01:30:00.000Z',
  }])
  const schedule = cron.schedule
  vi.spyOn(cron, 'schedule').mockImplementation((expression, task, options) => {
    const live = schedule(expression, task, options)
    if (expression === cronExpr) vi.setSystemTime(new Date('2026-10-25T00:30:00Z'))
    return live
  })
  scheduler.start()
  await vi.advanceTimersByTimeAsync(3_602_000)
  expect(doctor).toHaveBeenCalledExactlyOnceWith('example')
})

test('a rollback that rewrites only the forecast cannot replay the first New York 01:30', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-11-01T05:29:59Z'))
  const { scheduler, doctor, db } = storedSchedules([{
    kind: 'doctor', cronExpr: '30 1 * * *', timezone: 'America/New_York', nextRunAt: '2026-11-01T05:30:00.000Z',
  }])
  scheduler.start()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(doctor).toHaveBeenCalledTimes(1)
  scheduler.stop()
  // Old registration during the second 01:10 predicts the second 01:30.
  db.update(schedules).set({ nextRunAt: '2026-11-01T06:30:00.000Z' }).where(eq(schedules.kind, 'doctor')).run()
  vi.setSystemTime(new Date('2026-11-01T06:15:00Z'))
  scheduler.start()
  expect(doctor).toHaveBeenCalledTimes(1)
})

const refreshZones = [
  ['UTC', '2026-09-23T06:00:00.000Z', '2026-09-24T06:00:00.000Z', '2026-09-25T06:00:00.000Z'],
  ['America/New_York', '2026-09-23T10:00:00.000Z', '2026-09-24T10:00:00.000Z', '2026-09-25T10:00:00.000Z'],
] as const
// Date.parse reads the last two, as 2001 and as a local time a day earlier,
// but the scheduler compares stored times as text: only what it writes counts.
const notStoredTimes = ['garbage', '1', '2026-09-22 06:00:00']
test.each(notStoredTimes.flatMap(value => refreshZones.map(zone => [value, ...zone] as const)))('a refresh timer whose stored next run is %j repairs it and keeps running (%s)', async (garbage, timezone, first, second, third) => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-09-23T03:00:00Z'))
  // Production spreads ticks: this timer's offset is 10,043 ms, so it runs after its tick.
  const { scheduler, refresh, db } = storedSchedules([{ kind: 'data-refresh', cronExpr: '0 6 * * *', timezone, nextRunAt: garbage }], { spreadMs: 120_000 })
  const stored = () => db.select().from(schedules).where(eq(schedules.id, 'schedule-data-refresh')).get()?.nextRunAt
  scheduler.start()
  // The missed time cannot be read, so there is nothing to catch up.
  expect(refresh).not.toHaveBeenCalled()
  expect(stored()).toBe(first)
  await vi.advanceTimersByTimeAsync(Date.parse(first) - Date.now() + 11_000)
  expect(refresh).toHaveBeenCalledOnce()
  expect(stored()).toBe(second)
  // The queue ran that work. A hand edit while the server runs is repaired by the next tick.
  db.update(scheduledRefreshes).set({ startedAt: first, finishedAt: first }).run()
  db.update(schedules).set({ nextRunAt: garbage }).where(eq(schedules.id, 'schedule-data-refresh')).run()
  await vi.advanceTimersByTimeAsync(Date.parse(second) - Date.now() + 11_000)
  expect(refresh).toHaveBeenCalledTimes(2)
  expect(stored()).toBe(third)
})

test('a spread refresh still runs when the wall clock steps back while it waits', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date('2026-09-23T05:59:00Z'))
  const due = '2026-09-23T06:00:00.000Z'
  const { scheduler, refresh, db } = storedSchedules([{ kind: 'data-refresh', cronExpr: '0 6 * * *', timezone: 'UTC', nextRunAt: due }], { spreadMs: 120_000 })
  scheduler.start()
  // The tick waits for this timer's 10,043 ms offset in its 60 s window.
  await vi.advanceTimersByTimeAsync(Date.parse(due) - Date.now() + 1_000)
  expect(refresh).not.toHaveBeenCalled()
  // An NTP step or a VM resume moves the wall clock back 20 s meanwhile.
  vi.setSystemTime(Date.now() - 20_000)
  await vi.advanceTimersByTimeAsync(9_043)
  expect(refresh).toHaveBeenCalledExactlyOnceWith('example')
  expect(db.select().from(schedules).where(eq(schedules.id, 'schedule-data-refresh')).get()?.nextRunAt).toBe('2026-09-24T06:00:00.000Z')
  // node-cron reaching 06:00 again on the stepped-back clock is the same tick.
  await vi.advanceTimersByTimeAsync(120_000)
  expect(refresh).toHaveBeenCalledOnce()
})
