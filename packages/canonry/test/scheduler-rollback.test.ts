import { eq } from 'drizzle-orm'
import { expect, onTestFinished, test, vi } from 'vitest'
import { waitForDispatch } from './helpers/wait-for-dispatch.js'
import { refreshKinds, RunStatuses, SchedulableRunKinds, type RefreshKind } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { integrationSchedules, projects, runs, scheduledRefreshes, schedules } from '@canonry/canonry-db'
import { RefreshQueue } from '../src/refresh-queue.js'
import { SCHEDULE_SPREAD_MS, Scheduler } from '../src/scheduler.js'

const due = '2026-09-23T04:00:00.000Z'
const next = '2026-09-24T04:00:00.000Z'
const ga = SchedulableRunKinds['ga-sync']
const gbp = SchedulableRunKinds['gbp-sync']
const ads = SchedulableRunKinds['ads-sync']
const bundle = SchedulableRunKinds['data-refresh']

// The calendar timer fires on the minute. Real cron callbacks are still
// waiting for their project-specific spread when the server stops.
function setup(first: string, projectId = 'p', spreadMs = 60_000) {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate'] })
  vi.setSystemTime(Date.parse(due) - 1_000)
  const now = new Date().toISOString()
  const db = createTestDatabase()
  db.insert(projects).values({
    id: projectId, name: 'example', displayName: 'Example', canonicalDomain: 'example.com',
    country: 'US', language: 'en', createdAt: now, updatedAt: now,
  }).run()
  const timer = (kind: string) => ({
    id: kind, kind, projectId, timezone: 'UTC', createdAt: now, updatedAt: now, nextRunAt: due,
    cronExpr: first === kind ? '' : '0 4 * * *',
    recurrence: first === kind ? { startDate: '2026-09-23', everyDays: 1, time: '04:00' } : null,
  })
  db.insert(schedules).values([timer(bundle), timer(gbp), timer(ads)]).run()
  db.insert(integrationSchedules).values({ ...timer(ga), enabled: false, integrationEnabled: true }).run()
  const sent: RefreshKind[] = []
  const gaSlots: Array<{ dueAt: string; scheduleId: string }> = []
  const inTransaction: boolean[] = []
  const revision = () => 'grant'
  const queue: RefreshQueue = new RefreshQueue(db, revision, async (name, kind) => {
    if (!queue.claim(name, kind)) return
    sent.push(kind)
    if (kind === ga) {
      const { dueAt, scheduleId } = scheduledRefreshes
      gaSlots.push(db.select({ dueAt, scheduleId }).from(scheduledRefreshes).where(eq(scheduledRefreshes.kind, ga)).get()!)
    }
  }, { database: ':memory:', apiUrl: 'http://localhost', apiKey: 'cnry_test', providers: {} })
  const direct = (kind: RefreshKind) => (id: string) => {
    inTransaction.push(db.$client.inTransaction)
    const updated = db.update(runs).set({ status: RunStatuses.completed, finishedAt: new Date().toISOString() })
      .where(eq(runs.id, id)).returning().get()
    if (updated?.kind === kind) sent.push(kind)
  }
  const scheduler = new Scheduler(db, {
    onRunCreated: vi.fn(), onDataRefreshRequested: queue.wake, getRefreshRevision: revision,
    onAdsSyncRequested: direct(ads), onGbpSyncRequested: direct(gbp),
  }, { spreadMs })
  onTestFinished(() => {
    scheduler.stop()
    queue.stop()
    db.$client.close()
    vi.useRealTimers()
  })
  // 7.172 snapshots enabled timers and runs every stored missed slot on boot.
  const legacyCatchUp = () => db.$client.prepare(
    'SELECT kind FROM schedules WHERE enabled = 1 AND next_run_at < ? ORDER BY kind',
  ).pluck().all(new Date().toISOString())
  const drain = async () => {
    await waitForDispatch(() => expect(db.select().from(scheduledRefreshes).all().filter(row => row.finishedAt)).toHaveLength(refreshKinds.length))
    return sent.splice(0).sort()
  }
  return { db, scheduler, queue, sent, gaSlots, inTransaction, legacyCatchUp, drain }
}

test.each([ga, bundle, gbp, ads])('a 7.172 restart after %s fires first cannot repeat the same slot', async first => {
  const { db, scheduler, queue, inTransaction, legacyCatchUp, drain } = setup(first)
  scheduler.start()
  await vi.advanceTimersByTimeAsync(1_001)
  scheduler.stop()
  expect(legacyCatchUp()).toEqual([])
  expect(await drain()).toEqual([...refreshKinds].sort())
  expect(inTransaction).toEqual([false, false])
  const receipts = db.select().from(scheduledRefreshes).all()
  for (const kind of [ga, gbp, ads]) {
    expect(receipts.find(row => row.kind === kind)).toMatchObject({ scheduleId: kind, dueAt: due })
  }

  queue.recover()
  scheduler.start()
  await vi.advanceTimersByTimeAsync(60_000)
  scheduler.stop()
  expect(db.select().from(scheduledRefreshes).all()).toEqual(receipts)
  vi.setSystemTime(Date.parse(next) + 1)
  scheduler.start()
  expect(await drain()).toEqual([...refreshKinds].sort())
  expect(legacyCatchUp()).toEqual([])
  expect(db.select().from(scheduledRefreshes).all().every(row => row.dueAt === next)).toBe(true)
})

test('a bundle reservation failure rolls back the direct runs, timer claims and queued siblings together', async () => {
  const { db, scheduler, sent, legacyCatchUp, drain } = setup(ga)
  db.$client.exec(`CREATE TEMP TRIGGER reject_bundle BEFORE INSERT ON scheduled_refreshes
    WHEN NEW.schedule_id = 'data-refresh' BEGIN SELECT RAISE(ABORT, 'busy'); END`)
  scheduler.start()
  await vi.advanceTimersByTimeAsync(1_001)
  scheduler.stop()
  expect(legacyCatchUp()).toEqual([ads, bundle, gbp])
  expect(db.select().from(integrationSchedules).get()?.nextRunAt).toBe(due)
  expect(db.select().from(runs).all()).toEqual([])
  expect(db.select().from(scheduledRefreshes).all()).toEqual([])
  expect(sent).toEqual([])
  db.$client.exec('DROP TRIGGER reject_bundle')
  scheduler.start()
  expect(await drain()).toEqual([...refreshKinds].sort())
  expect(legacyCatchUp()).toEqual([])
})

test('a matching bundle leaves adjacent timers alone and cannot fire an invalid dedicated cron', async () => {
  const { db, scheduler, sent, inTransaction, drain } = setup(ga)
  const earlier = '2026-09-23T03:59:00.000Z'
  const later = '2026-09-23T04:01:00.000Z'
  const gsc = SchedulableRunKinds['gsc-sync']
  db.insert(integrationSchedules).values({
    ...db.select().from(integrationSchedules).get()!, id: gsc, kind: gsc,
    recurrence: null, cronExpr: '59 3 * * *', nextRunAt: earlier,
  }).run()
  db.update(schedules).set({ cronExpr: '1 4 * * *', nextRunAt: later }).where(eq(schedules.kind, ads)).run()
  db.update(schedules).set({ timezone: 'Mars/Olympus_Mons' }).where(eq(schedules.kind, gbp)).run()
  scheduler.start()
  await vi.advanceTimersByTimeAsync(1_001)
  scheduler.stop()
  expect(await drain()).toEqual([...refreshKinds].sort())
  expect(inTransaction).toEqual([])
  const receipts = db.select().from(scheduledRefreshes).all()
  expect(receipts.find(row => row.kind === gsc)).toMatchObject({ dueAt: earlier, scheduleId: gsc })
  expect(receipts.find(row => row.kind === gbp)).toMatchObject({ dueAt: due, scheduleId: bundle })
  expect(db.select().from(schedules).where(eq(schedules.kind, ads)).get()?.nextRunAt).toBe(later)

  vi.setSystemTime(Date.parse(later) + 1)
  scheduler.start()
  expect(sent).toEqual([ads])
  expect(inTransaction).toEqual([false])
})

test('a missed bundle tick cannot reopen a matching live slot on rollback', async () => {
  const { db, scheduler, legacyCatchUp, drain } = setup(ga)
  db.update(schedules).set({ cronExpr: '0,59 3,4 * * *' }).where(eq(schedules.kind, bundle)).run()
  scheduler.start()
  // The 03:59 tick was missed while the server was running.
  db.update(schedules).set({ nextRunAt: '2026-09-23T03:59:00.000Z' }).where(eq(schedules.kind, bundle)).run()
  await vi.advanceTimersByTimeAsync(1_001)
  scheduler.stop()
  expect(legacyCatchUp()).toEqual([])
  expect(await drain()).toEqual([...refreshKinds].sort())
  expect(db.select().from(schedules).where(eq(schedules.kind, bundle)).get()?.nextRunAt).toBe('2026-09-23T04:59:00.000Z')
})

test('a predicted cron time that the live scheduler rejects cannot dispatch through a sibling', async () => {
  const { db, scheduler, legacyCatchUp, sent } = setup(ga)
  // The 23rd is a Wednesday. cron-parser predicts the 23rd OR a Monday,
  // but node-cron requires BOTH fields to match.
  db.update(schedules).set({ cronExpr: '0 4 23 * 1' }).where(eq(schedules.kind, bundle)).run()
  db.update(schedules).set({ enabled: false }).where(eq(schedules.kind, gbp)).run()
  db.update(schedules).set({ enabled: false }).where(eq(schedules.kind, ads)).run()
  scheduler.start()
  await vi.advanceTimersByTimeAsync(1_001)
  scheduler.stop()
  await waitForDispatch(() => expect(sent).toEqual([ga]))
  expect(legacyCatchUp()).toEqual([])
  expect(db.select().from(scheduledRefreshes).all().map(row => row.kind)).toEqual([ga])
})

test('a delayed callback cannot retire a real tick already waiting behind a false prediction', async () => {
  const { db, scheduler, sent, drain } = setup('', 'client', 120_000)
  const forecast = '2026-09-23T23:59:00.000Z'
  const midnight = '2026-09-24T00:00:00.000Z'
  vi.setSystemTime(Date.parse(forecast) - 1_000)
  db.update(schedules).set({ enabled: false }).run()
  db.update(schedules).set({ enabled: true, cronExpr: '0,59 0,23 23,24 * 4', nextRunAt: forecast }).where(eq(schedules.kind, bundle)).run()
  db.update(integrationSchedules).set({ cronExpr: '59 23 * * *', nextRunAt: forecast }).run()
  scheduler.start()
  // Simulate an older writer restoring the false token after startup repaired it.
  db.update(schedules).set({ nextRunAt: forecast }).where(eq(schedules.kind, bundle)).run()
  // GA4 runs ~74s after 23:59. The real Thursday bundle runs ~46s after midnight.
  await vi.advanceTimersByTimeAsync(80_000)
  expect(sent).toEqual([ga])
  expect(db.select().from(schedules).where(eq(schedules.kind, bundle)).get()?.nextRunAt).toBe(midnight)
  await vi.advanceTimersByTimeAsync(30_000)
  expect(await drain()).toEqual([...refreshKinds].sort())
  const receipts = db.select().from(scheduledRefreshes).all()
  expect(receipts.find(row => row.kind === ga)?.dueAt).toBe(forecast)
  expect(receipts.filter(row => row.dueAt === midnight)).toHaveLength(refreshKinds.length - 1)
})

test.each([ga, bundle])('a stale %s forecast cannot be claimed by a real sibling on restart', async stale => {
  const { db, scheduler, sent, legacyCatchUp } = setup('')
  db.update(schedules).set({ enabled: false }).where(eq(schedules.kind, gbp)).run()
  db.update(schedules).set({ enabled: false }).where(eq(schedules.kind, ads)).run()
  const table = stale === ga ? integrationSchedules : schedules
  // The 23rd is a Wednesday in September and a Monday in November.
  db.update(table).set({ cronExpr: '0 4 23 * 1' }).where(eq(table.kind, stale)).run()
  vi.setSystemTime(Date.parse(due) + 1_000)
  scheduler.start()
  scheduler.stop()
  scheduler.start()
  expect(legacyCatchUp()).toEqual([])
  expect(db.select().from(table).where(eq(table.kind, stale)).get())
    .toMatchObject({ lastRunAt: null, nextRunAt: '2026-11-23T04:00:00.000Z' })
  const expected = stale === ga ? refreshKinds.filter(kind => kind !== ga).sort() : [ga]
  expect(db.select().from(scheduledRefreshes).all().map(row => row.kind).sort()).toEqual(expected)
  await waitForDispatch(() => expect([...sent].sort()).toEqual(expected))
})

test('repairing a legacy forecast keeps the previous real slot pending until its first dispatch', async () => {
  const { db, scheduler, queue, sent } = setup('')
  db.update(schedules).set({ enabled: false }).run()
  db.update(integrationSchedules).set({ cronExpr: '0 4 23 * 3' }).run()
  vi.setSystemTime(Date.parse(due) + 1_000)
  scheduler.start()
  scheduler.stop()
  // A previous scheduler left next Wednesday on disk, but only the 23rd qualifies.
  const forecast = '2026-09-30T04:00:00.000Z'
  db.update(integrationSchedules).set({ nextRunAt: forecast }).run()
  expect(db.select().from(scheduledRefreshes).get()).toMatchObject({ dueAt: due, startedAt: null })
  vi.setSystemTime(Date.parse(forecast) + 1_000)
  scheduler.start(() => queue.recover())
  expect(db.select().from(integrationSchedules).get()?.nextRunAt).toBe('2026-12-23T04:00:00.000Z')
  expect(db.select().from(scheduledRefreshes).get()).toMatchObject({ dueAt: due, finishedAt: null })
  await waitForDispatch(() => expect(sent).toEqual([ga]))
  expect(db.select().from(scheduledRefreshes).all().map(row => row.dueAt)).toEqual([due])
})

test('a failed forecast repair cannot block a due sibling or dispatch through it', async () => {
  const { db, scheduler, queue, sent } = setup('')
  db.update(schedules).set({ enabled: false }).run()
  db.update(schedules).set({ enabled: true, cronExpr: '0 4 23 * 1' }).where(eq(schedules.kind, bundle)).run()
  db.$client.exec(`CREATE TEMP TRIGGER reject_repair BEFORE UPDATE OF next_run_at ON schedules
    WHEN OLD.kind = 'data-refresh' BEGIN SELECT RAISE(ABORT, 'busy'); END`)
  vi.setSystemTime(Date.parse(due) + 1_000)
  scheduler.start(() => queue.recover())
  await waitForDispatch(() => expect(sent).toEqual([ga]))
  expect(db.select().from(scheduledRefreshes).all().map(row => row.kind)).toEqual([ga])
  expect(db.select().from(schedules).where(eq(schedules.kind, bundle)).get()?.nextRunAt).toBe(due)
  scheduler.stop()
  db.$client.exec('DROP TRIGGER reject_repair')
  scheduler.start(() => queue.recover())
  expect(db.select().from(schedules).where(eq(schedules.kind, bundle)).get()?.nextRunAt).toBe('2026-11-23T04:00:00.000Z')
  expect(sent).toEqual([ga])
})

test.each([
  { projectId: 'client', dedicated: true, combined: false },
  { projectId: 'example', dedicated: false, combined: true },
  { projectId: 'example', dedicated: true, combined: true },
])('irregular minutes keep every GA4 occurrence once with dedicated=$dedicated combined=$combined', async ({ projectId, dedicated, combined }) => {
  const { db, scheduler, queue, gaSlots } = setup('', projectId, SCHEDULE_SPREAD_MS)
  const cronExpr = '*/5,59 * * * *'
  db.update(schedules).set({ enabled: false }).run()
  db.update(schedules).set({ cronExpr, enabled: combined, integrationEnabled: false }).where(eq(schedules.kind, bundle)).run()
  db.update(integrationSchedules).set({ cronExpr, integrationEnabled: dedicated }).run()
  scheduler.start()
  // The first adjacent minutes lie beyond the first eight gaps. These projects'
  // ordinary delays exceed a minute, so 04:59 must use its own shorter window.
  await vi.advanceTimersByTimeAsync(3_571_000)
  expect(gaSlots).toContainEqual({ dueAt: '2026-09-23T04:59:00.000Z', scheduleId: dedicated ? ga : bundle })
  await vi.advanceTimersByTimeAsync(150_000)
  scheduler.stop()
  scheduler.start(() => queue.recover())
  await vi.advanceTimersByTimeAsync(10_000)
  const minutes = [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55, 59, 60]
  expect(gaSlots).toEqual(minutes.map(minute => ({
    dueAt: new Date(Date.parse(due) + minute * 60_000).toISOString(), scheduleId: dedicated ? ga : bundle,
  })))
})

test('a delayed live refresh advances from its original tick so restart can claim the next one', async () => {
  const { db, scheduler, queue, gaSlots } = setup('', 'client', SCHEDULE_SPREAD_MS)
  db.update(schedules).set({ enabled: false }).run()
  db.update(integrationSchedules).set({ cronExpr: '*/5 * * * *' }).run()
  scheduler.start()
  await vi.advanceTimersByTimeAsync(1_001)
  // The clock jumps while the 04:00 callback waits for its spread delay.
  vi.setSystemTime(new Date('2026-09-23T04:04:30Z'))
  await vi.advanceTimersByTimeAsync(75_000)
  scheduler.stop()
  scheduler.start(() => queue.recover())
  await vi.advanceTimersByTimeAsync(1_000)
  expect(gaSlots).toEqual([{ dueAt: due, scheduleId: ga }, { dueAt: '2026-09-23T04:05:00.000Z', scheduleId: ga }])
})

test('a UTC sibling cannot claim the first London 01:00 after a missed bundle tick', async () => {
  const { db, scheduler, sent, drain } = setup('', 'p', 0)
  const first = '2026-10-25T00:00:00.000Z'
  const second = '2026-10-25T01:00:00.000Z'
  vi.setSystemTime(Date.parse(first) - 1_000)
  db.update(schedules).set({ enabled: false }).run()
  db.update(schedules).set({
    enabled: true, cronExpr: '0,30 0,1 * * *', timezone: 'Europe/London', nextRunAt: second,
  }).where(eq(schedules.kind, bundle)).run()
  db.update(integrationSchedules).set({ cronExpr: '0 0 * * *', nextRunAt: first }).run()
  scheduler.start()
  // A missed 00:30 BST tick leaves an older token. Both copies of 01:00
  // match the local fields, but node-cron fires the London timer only at GMT.
  db.update(schedules).set({ nextRunAt: '2026-10-24T23:30:00.000Z' }).where(eq(schedules.kind, bundle)).run()
  await vi.advanceTimersByTimeAsync(1_001)
  expect(sent).toEqual([ga])
  await vi.advanceTimersByTimeAsync(3_600_000)
  expect(await drain()).toEqual([...refreshKinds].sort())
  const receipts = db.select().from(scheduledRefreshes).all()
  for (const receipt of receipts) {
    expect(receipt.dueAt).toBe(receipt.kind === ga ? first : second)
  }
})
