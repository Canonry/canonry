import { afterEach, expect, test, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, runs, schedules } from '@canonry/canonry-db'
import { Scheduler } from '../src/scheduler.js'

const recurrence = { everyDays: 14, startDate: '2026-09-23', time: '00:00' }
const cleanups: Array<() => void> = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  vi.useRealTimers()
})

function setup(now: string, nextRunAt: string | null, enabled = true, fakeTimers = false) {
  vi.useFakeTimers({ toFake: fakeTimers ? ['Date', 'setTimeout', 'clearTimeout'] : ['Date'] })
  vi.setSystemTime(new Date(now))
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-calendar-scheduler-'))
  cleanups.push(() => fs.rmSync(directory, { recursive: true, force: true }))
  const db = createTestDatabase(path.join(directory, 'test.db'))
  cleanups.push(() => db.$client.close())
  db.insert(projects).values({
    id: 'project', name: 'calendar-project', displayName: 'Calendar Project', canonicalDomain: 'example.test',
    country: 'US', language: 'en', createdAt: now, updatedAt: now,
  }).run()
  db.insert(schedules).values({
    id: 'calendar-schedule', projectId: 'project', kind: 'answer-visibility', cronExpr: '', recurrence,
    preset: null, timezone: 'America/New_York', enabled, providers: [], nextRunAt, createdAt: now, updatedAt: now,
  }).run()
  const onRunCreated = vi.fn()
  const onGbpSyncRequested = vi.fn((_id: string, _projectId: string) => db.$client.inTransaction)
  const scheduler = new Scheduler(db, { onRunCreated, onGbpSyncRequested })
  cleanups.push(() => scheduler.stop())
  return { db, scheduler, onRunCreated, onGbpSyncRequested }
}

test('calendar scheduler holds before the anchor and records its first local occurrence', () => {
  const { db, scheduler, onRunCreated } = setup('2026-09-20T12:00:00.000Z', null)
  scheduler.start()

  expect(onRunCreated).not.toHaveBeenCalled()
  expect(db.select().from(schedules).where(eq(schedules.id, 'calendar-schedule')).get()?.nextRunAt)
    .toBe('2026-09-23T04:00:00.000Z')
})

test('calendar startup catches up once, skips older slots, and a restart cannot replay the claimed occurrence', () => {
  const { db, scheduler, onRunCreated } = setup('2026-11-20T12:00:00.000Z', '2026-09-23T04:00:00.000Z')
  scheduler.start()

  expect(onRunCreated).toHaveBeenCalledTimes(1)
  expect(db.select().from(schedules).where(eq(schedules.id, 'calendar-schedule')).get()?.nextRunAt)
    .toBe('2026-12-02T05:00:00.000Z')

  scheduler.stop()
  const restarted = new Scheduler(db, { onRunCreated })
  cleanups.push(() => restarted.stop())
  restarted.start()
  expect(onRunCreated).toHaveBeenCalledTimes(1)
})

test.each(['startup', 'timer'])('GBP %s retries a failed admission without losing or duplicating the calendar slot', (phase) => {
  const due = '2026-09-23T04:00:00.000Z'
  const now = phase === 'startup' ? '2026-09-23T04:00:01.000Z' : '2026-09-23T03:59:59.900Z'
  const { db, scheduler, onGbpSyncRequested } = setup(now, due, true, true)
  db.update(schedules).set({ kind: 'gbp-sync' }).run()
  const schedule = () => db.select().from(schedules).where(eq(schedules.id, 'calendar-schedule')).get()!
  const attempted = vi.fn(() => null)
  db.$client.function('record_attempt', attempted)
  db.$client.exec(`CREATE TEMP TRIGGER reject_gbp BEFORE INSERT ON runs WHEN NEW.kind = 'gbp-sync'
    BEGIN SELECT record_attempt(); SELECT RAISE(ABORT, 'queue unavailable'); END`)
  scheduler.start()
  vi.advanceTimersByTime(100)
  expect(attempted).toHaveBeenCalledTimes(1)
  expect(schedule()).toMatchObject({ nextRunAt: due, lastRunAt: null, updatedAt: now })
  expect(onGbpSyncRequested).not.toHaveBeenCalled()
  expect(db.select().from(runs).all()).toEqual([])

  db.$client.exec('DROP TRIGGER reject_gbp')
  vi.advanceTimersByTime(60_000)
  const queued = db.select().from(runs).all()
  expect(queued).toMatchObject([{ kind: 'gbp-sync', status: 'queued', trigger: 'scheduled' }])
  expect(schedule()).toMatchObject({ nextRunAt: '2026-10-07T04:00:00.000Z', lastRunAt: queued[0]!.createdAt })
  expect(onGbpSyncRequested).toHaveBeenCalledWith(queued[0]!.id, 'project')
  expect(onGbpSyncRequested).toHaveReturnedWith(false)
  scheduler.stop()
  scheduler.start()
  expect(onGbpSyncRequested).toHaveBeenCalledTimes(1)
})

test('GBP catch-up rejects a stale revision even when an edit keeps the same due time', () => {
  const now = '2026-09-24T12:00:00.000Z'
  const { db, scheduler, onGbpSyncRequested } = setup(now, '2026-09-23T04:00:00.000Z', true, true)
  db.update(schedules).set({ kind: 'gbp-sync' }).run()
  db.insert(projects).values({ ...db.select().from(projects).get()!, id: 'second', name: 'second' }).run()
  db.insert(schedules).values({ ...db.select().from(schedules).get()!, id: 'second-slot', projectId: 'second' }).run()
  onGbpSyncRequested.mockImplementationOnce((_run, project) => {
    const sibling = project === 'project' ? 'second' : 'project'
    db.update(schedules).set({ updatedAt: '2026-09-24T12:00:00.001Z' }).where(eq(schedules.projectId, sibling)).run()
    return db.$client.inTransaction
  })
  scheduler.start()
  expect(onGbpSyncRequested).toHaveBeenCalledTimes(1)
  vi.advanceTimersByTime(60_000)
  expect(onGbpSyncRequested.mock.calls.map(([, project]) => project).sort()).toEqual(['project', 'second'])
})

test('calendar occurrence claims are persistent and disabled rows never dispatch callbacks', () => {
  const { db, scheduler, onRunCreated } = setup('2026-09-24T12:00:00.000Z', '2026-09-23T04:00:00.000Z')
  const row = db.select().from(schedules).where(eq(schedules.id, 'calendar-schedule')).get()!
  const claim = scheduler as unknown as { claimCalendarOccurrence: (schedule: typeof row, dueAt: string, now: Date) => boolean, triggerRun: (scheduleId: string, projectId: string, kind: 'answer-visibility') => void }

  expect(claim.claimCalendarOccurrence(row, row.nextRunAt!, new Date())).toBe(true)
  expect(claim.claimCalendarOccurrence(row, row.nextRunAt!, new Date())).toBe(false)

  db.update(schedules).set({ enabled: false }).where(eq(schedules.id, row.id)).run()
  claim.triggerRun(row.id, row.projectId, 'answer-visibility')
  expect(onRunCreated).not.toHaveBeenCalled()
})


test('calendar timer dispatches at the exact due instant once and advances the next occurrence', () => {
  const { db, scheduler, onRunCreated } = setup('2026-09-23T03:59:59.900Z', null, true, true)
  scheduler.start()

  vi.advanceTimersByTime(99)
  expect(onRunCreated).not.toHaveBeenCalled()
  const due = db.select().from(schedules).where(eq(schedules.id, 'calendar-schedule')).get()!

  vi.advanceTimersByTime(1)
  expect(onRunCreated).toHaveBeenCalledTimes(1)
  expect(db.select().from(schedules).where(eq(schedules.id, 'calendar-schedule')).get()?.nextRunAt)
    .toBe('2026-10-07T04:00:00.000Z')

  db.update(runs).set({ status: 'completed' }).run()
  const duplicate = scheduler as unknown as {
    triggerRun: (scheduleId: string, projectId: string, kind: 'answer-visibility', slot: typeof due) => void
  }
  duplicate.triggerRun('calendar-schedule', 'project', 'answer-visibility', due)
  expect(onRunCreated).toHaveBeenCalledTimes(1)

  vi.advanceTimersByTime(60_000)
  expect(onRunCreated).toHaveBeenCalledTimes(1)
})

// Date.parse reads '1' (as 2001) and '2026-09-22 06:00:00' (as a local time),
// but stored times are compared as text: only what the scheduler writes counts.
test.each(['1', '2026-09-22 06:00:00', 'garbage'])('a running calendar timer whose stored next run is edited to %j repairs it without starting a run', (edited) => {
  const { db, scheduler, onRunCreated } = setup('2026-09-23T03:59:59.900Z', null, true, true)
  const stored = () => db.select().from(schedules).where(eq(schedules.id, 'calendar-schedule')).get()?.nextRunAt
  scheduler.start()
  vi.advanceTimersByTime(100)
  expect(onRunCreated).toHaveBeenCalledTimes(1)
  db.update(runs).set({ status: 'completed' }).run()

  db.update(schedules).set({ nextRunAt: edited }).where(eq(schedules.id, 'calendar-schedule')).run()
  vi.advanceTimersByTime(60_000)
  expect(onRunCreated).toHaveBeenCalledTimes(1)
  expect(stored()).toBe('2026-10-07T04:00:00.000Z')
})

test('calendar timer does not dispatch when a registered schedule is disabled before its due time', () => {
  const { db, scheduler, onRunCreated } = setup('2026-09-23T03:59:59.900Z', null, true, true)
  scheduler.start()
  db.update(schedules).set({ enabled: false }).where(eq(schedules.id, 'calendar-schedule')).run()

  vi.advanceTimersByTime(100)
  expect(onRunCreated).not.toHaveBeenCalled()
})
