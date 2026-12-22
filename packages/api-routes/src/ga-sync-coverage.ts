import { and, asc, desc, eq, lt, min, type SQL } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { calendarDateRange, groupIsoDateRanges, shiftIsoCalendarDate } from '@canonry/canonry-contracts'
import { gaSyncCoverage, gaTrafficSnapshots } from '@canonry/canonry-db'
import { GA4_MAX_SYNC_DAYS, type GA4DateRange } from '@canonry/canonry-integration-google-analytics'

type Database = FastifyInstance['db']
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]
type Component = 'traffic' | 'daily' | 'ai' | 'social' | 'acquisition' | 'leads'

// Older pages could be marked complete despite uncollected rows.
export const GA_PAGED_DEFINITION = 'v2'

export interface GaSyncCoveragePlan {
  projectId: string
  propertyId: string
  component: Component
  definition: string
  requested: GA4DateRange
  ranges: GA4DateRange[]
  /** Days before `requested` that no sync read, or that the last one read while they were still filling. */
  missed: string[]
  refreshStart: string
}

/** GA4 data can still change for two weeks. */
const FILLING_DAYS = 14

/**
 * Before syncs recorded the days they read, each read every report for the same
 * days: the ones its landing-page rows span. With whether they had settled when
 * the last of those syncs ran.
 */
function daysReadBeforeCoverage(db: Database, projectId: string): Map<string, boolean> {
  const recorded = db.select({ from: min(gaSyncCoverage.date) }).from(gaSyncCoverage)
    .where(and(eq(gaSyncCoverage.projectId, projectId), eq(gaSyncCoverage.component, 'traffic'))).get()?.from
  const row = (order: SQL) => db.select({ date: gaTrafficSnapshots.date, syncedAt: gaTrafficSnapshots.syncedAt }).from(gaTrafficSnapshots)
    .where(and(eq(gaTrafficSnapshots.projectId, projectId), recorded ? lt(gaTrafficSnapshots.date, recorded) : undefined))
    .orderBy(order).limit(1).get()
  const first = row(asc(gaTrafficSnapshots.date))
  const last = row(desc(gaTrafficSnapshots.date))
  if (!first || !last) return new Map()
  const fillingFrom = shiftIsoCalendarDate(last.syncedAt.slice(0, 10), 1 - FILLING_DAYS)
  return new Map(calendarDateRange(first.date, last.date).map(date => [date, date < fillingFrom]))
}

/**
 * The days before the requested ones to read as well, after time disconnected,
 * an outage or shorter syncs. A day read while it was still filling is read once
 * more when it has settled. None is older than the first day ever read, or than
 * GA4 detail goes back.
 */
function missedDays(db: Database, { projectId, propertyId, component, requested }: Pick<GaSyncCoveragePlan, 'projectId' | 'propertyId' | 'component' | 'requested'>, refreshStart: string): string[] {
  const settled = daysReadBeforeCoverage(db, projectId)
  for (const row of db.select({ date: gaSyncCoverage.date, settled: gaSyncCoverage.settled }).from(gaSyncCoverage).where(and(
    eq(gaSyncCoverage.projectId, projectId),
    eq(gaSyncCoverage.propertyId, propertyId),
    eq(gaSyncCoverage.component, component),
  )).all()) settled.set(row.date, row.settled)
  const first = [...settled.keys()].sort()[0]
  if (!first) return []
  const oldest = shiftIsoCalendarDate(requested.endDate, -GA4_MAX_SYNC_DAYS)
  return calendarDateRange(first > oldest ? first : oldest, shiftIsoCalendarDate(requested.startDate, -1))
    .filter(date => !settled.has(date) || (!settled.get(date) && date < refreshStart))
}

/** Reuse mature successful days; always revisit two weeks and reconcile older data monthly. */
export function planGaSyncCoverage(
  db: Database,
  input: Omit<GaSyncCoveragePlan, 'ranges' | 'missed' | 'refreshStart' | 'definition'> & { definition?: string },
  now: string,
): GaSyncCoveragePlan {
  const definition = input.definition ?? 'v1'
  const refreshStart = shiftIsoCalendarDate(input.requested.endDate, 1 - FILLING_DAYS)
  const reconcileAfter = new Date(Date.parse(now) - 30 * 86_400_000).toISOString()
  const covered = new Set(db.select().from(gaSyncCoverage).where(and(
    eq(gaSyncCoverage.projectId, input.projectId),
    eq(gaSyncCoverage.propertyId, input.propertyId),
    eq(gaSyncCoverage.component, input.component),
    eq(gaSyncCoverage.definition, definition),
  )).all().filter(row => row.settled && row.syncedAt > reconcileAfter).map(row => row.date))
  const missing = calendarDateRange(input.requested.startDate, input.requested.endDate)
    .filter(date => date >= refreshStart || !covered.has(date))
  return {
    ...input, definition, refreshStart,
    ranges: groupIsoDateRanges(missing).map(range => ({ startDate: range.start, endDate: range.end })),
    missed: missedDays(db, input, refreshStart),
  }
}

/** Save only beside committed rows. Empty successful ranges also prove coverage. */
export function saveGaSyncCoverage(tx: Transaction, plan: GaSyncCoveragePlan, ranges: GA4DateRange[], syncedAt: string, syncRunId: string): void {
  for (const range of ranges) {
    for (const date of calendarDateRange(range.startDate, range.endDate)) {
      const values = {
        projectId: plan.projectId, propertyId: plan.propertyId, component: plan.component,
        definition: plan.definition, date, settled: date < plan.refreshStart, syncedAt, syncRunId,
      }
      tx.insert(gaSyncCoverage).values(values).onConflictDoUpdate({
        target: [gaSyncCoverage.projectId, gaSyncCoverage.component, gaSyncCoverage.date],
        set: values,
      }).run()
    }
  }
  // Coverage is bounded even though stored reporting history can be retained longer.
  tx.delete(gaSyncCoverage).where(and(
    eq(gaSyncCoverage.projectId, plan.projectId),
    lt(gaSyncCoverage.date, shiftIsoCalendarDate(plan.requested.endDate, -362)),
  )).run()
}

/** Freeze calendar bounds before I/O, including when a sync crosses midnight. */
export async function fetchGaSyncRanges<T>(plan: GaSyncCoveragePlan, fetchRange: (range: GA4DateRange) => Promise<T>): Promise<Array<{ range: GA4DateRange; report: T }>> {
  const results: Array<{ range: GA4DateRange; report: T }> = []
  for (const range of plan.ranges) {
    results.push({ range, report: await fetchRange(range) })
  }
  return results
}

/** A report of a sync, for the days it missed. */
export interface GaMissedReport {
  plan: GaSyncCoveragePlan
  /** Answers what stores the range. */
  read: (range: GA4DateRange) => Promise<(tx: Transaction, syncedAt: string) => void>
}

/**
 * Read the days that `reports` missed, oldest first. Call it once the sync's own
 * days are saved, so that a long gap never holds back new data. It goes week by
 * week: months of a busy property are more rows than one GA4 report gives, and
 * storing them at once would block the server. A week is saved for all the reports
 * it is read for or for none, because rates compare their rows. When GA4 fails,
 * answers the range it did not finish, and the next sync goes on there.
 */
export async function readMissedGaDays(
  db: Database,
  reports: readonly GaMissedReport[],
  syncRunId: string,
  assertCurrent: () => void,
): Promise<(GA4DateRange & { error: unknown }) | null> {
  const weeks: GA4DateRange[] = []
  for (const { start, end } of groupIsoDateRanges(reports.flatMap(({ plan }) => plan.missed))) {
    for (let startDate = start; startDate <= end; startDate = shiftIsoCalendarDate(startDate, 7)) {
      const endDate = shiftIsoCalendarDate(startDate, 6)
      weeks.push({ startDate, endDate: endDate < end ? endDate : end })
    }
  }
  for (const week of weeks) {
    const due = reports.filter(({ plan }) => plan.missed.some(date => date >= week.startDate && date <= week.endDate))
    try {
      assertCurrent()
      const saves = await Promise.all(due.map(({ read }) => read(week)))
      const syncedAt = new Date().toISOString()
      db.transaction(tx => {
        assertCurrent()
        for (const save of saves) save(tx, syncedAt)
        for (const { plan } of due) saveGaSyncCoverage(tx, plan, [week], syncedAt, syncRunId)
      })
    } catch (error) {
      // A cancelled sync, or one whose property changed, stops instead.
      assertCurrent()
      return { startDate: week.startDate, endDate: weeks.at(-1)!.endDate, error }
    }
  }
  return null
}
