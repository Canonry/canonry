import { and, eq, gte, inArray, lte } from 'drizzle-orm'
import { gscReportBreakdowns, gscReportDays, type DatabaseClient } from '@canonry/canonry-db'
import {
  calendarDateRange, GSC_AI_START_DATE, GSC_DASHBOARD_MAX_DAYS, gscAiReportTypeSchema, gscReportBreakdownSchema,
  GscReportDimensions, GscReportScopes, gscReportValidationError, RunKinds, RunStatuses, shiftIsoCalendarDate,
  type GscAiReportType, type GscReportScope,
} from '@canonry/canonry-contracts'
import { fetchGscReport, fetchGscReportBreakdown, GoogleApiError, GSC_DATA_LAG_DAYS } from '@canonry/canonry-integration-google'
import { requireRunningSync, syncRunInState } from './sync-claim.js'

export interface GscSavedReport {
  scope: GscReportScope
  type: GscAiReportType
}

/** What every sync saves: Google's AI figures of each search type, then all traffic of that type to compare them with. */
export const GSC_SAVED_REPORTS: GscSavedReport[] = gscAiReportTypeSchema.options.flatMap(type => [
  { scope: GscReportScopes.generativeAi, type },
  { scope: GscReportScopes.overall, type },
])

/** Days of pages, countries and devices one request reads. A report over Google's row limit fails whole. */
const STRETCH_DAYS = 30

/** `dates`, oldest first, in as few stretches as fit the limit, newest first. Days between two of them are read with them. */
function stretches(dates: string[]): Array<{ from: string; to: string }> {
  const found: Array<{ from: string; to: string }> = []
  for (const date of [...dates].reverse()) {
    const newest = found.at(-1)
    if (newest && date > shiftIsoCalendarDate(newest.to, -STRETCH_DAYS)) newest.from = date
    else found.push({ from: date, to: date })
  }
  return found
}

export interface GscReportSync {
  projectId: string
  runId: string
  accessToken: string
  propertyId: string
  report: GscSavedReport
  /** The first day Google still has, and today, on its Pacific calendar. */
  oldest: string
  today: string
  /** The last day Google gave search figures for. Null when it never gave any. */
  searchThrough: string | null
  /** Read every day in full again, also the ones whose totals are as they were. */
  full: boolean
}

/**
 * Save one report day by day, with the pages, countries and devices behind each day,
 * so nothing has to ask Google live to show it. One request reads the total of every
 * day Google still has, whatever the sync's own window. Only days that are new, or
 * that Google has corrected, are then read in full: a first sync fills the history,
 * later ones read a few days, and a day that could not be read is read by the next.
 * A `full` sync reads them all again.
 *
 * Google leaves out the days without an impression, and also the days it has yet
 * to publish. So a day it left out is a zero only when it gave a later one, or when
 * its usual lag has passed and it has given the site's search figures that far
 * (`searchThrough`). A newer day stays without a row, which means unread.
 *
 * Returns the number of days the report covers.
 */
export async function syncGscReport(
  db: DatabaseClient,
  { projectId, runId, accessToken, propertyId, report, oldest, today, searchThrough, full }: GscReportSync,
): Promise<number> {
  const running = syncRunInState(runId, projectId, RunKinds['gsc-sync'], RunStatuses.running)
  const assertRunning = () => requireRunningSync(db, running)
  const startDate = oldest > GSC_AI_START_DATE ? oldest : GSC_AI_START_DATE
  assertRunning()
  const { rows = [], responseAggregationType } = await fetchGscReport(accessToken, propertyId, {
    ...report, startDate, endDate: today, dimension: GscReportDimensions.date, limit: GSC_DASHBOARD_MAX_DAYS, offset: 0,
  })

  const key = { projectId, scope: report.scope, searchType: report.type }
  const saved = new Map(db.select().from(gscReportDays).where(and(
    eq(gscReportDays.projectId, projectId), eq(gscReportDays.scope, report.scope), eq(gscReportDays.searchType, report.type),
    gte(gscReportDays.date, startDate),
  )).all().map(day => [day.date, day]))
  if (rows.length === 0 && [...saved.values()].some(day => day.impressions > 0)) {
    throw new GoogleApiError('Google gave no days for a report that had some', 502)
  }

  const given = new Map(rows.map(row => [row.keys![0]!, row]))
  const quietThrough = [searchThrough ?? '', shiftIsoCalendarDate(today, -GSC_DATA_LAG_DAYS)].sort()[0]!
  const published = [...given.keys(), quietThrough].sort().at(-1)!
  const createdAt = new Date().toISOString()
  const days = calendarDateRange(startDate, published).map((date) => {
    const { clicks = 0, impressions = 0, position = null } = given.get(date) ?? {}
    return { ...key, date, clicks, impressions, position, aggregation: responseAggregationType ?? null, createdAt }
  })
  const unread = days.filter(({ date, clicks, impressions }) => {
    const before = saved.get(date)
    return full || before?.clicks !== clicks || before.impressions !== impressions
  })

  for (const { from, to } of stretches(unread.map(day => day.date))) {
    const stretch = days.filter(day => day.date >= from && day.date <= to)
    const splits = gscReportBreakdownSchema.options.filter(dimension =>
      stretch.some(day => day.impressions > 0) && gscReportValidationError({ ...report, dimension }) === null)
    const breakdowns = (await Promise.all(splits.map(async (dimension) => {
      const values = await fetchGscReportBreakdown(accessToken, propertyId, { ...report, dimension, startDate: from, endDate: to, beforeRequest: assertRunning })
      return values.map(value => ({ ...key, dimension, ...value }))
    }))).flat()

    db.transaction((tx) => {
      requireRunningSync(tx, running)
      tx.delete(gscReportDays).where(and(
        eq(gscReportDays.projectId, projectId), eq(gscReportDays.scope, report.scope), eq(gscReportDays.searchType, report.type),
        gte(gscReportDays.date, from), lte(gscReportDays.date, to),
      )).run()
      tx.delete(gscReportBreakdowns).where(and(
        eq(gscReportBreakdowns.projectId, projectId), eq(gscReportBreakdowns.scope, report.scope), eq(gscReportBreakdowns.searchType, report.type),
        // Every dimension, named: the key orders by it before the date.
        inArray(gscReportBreakdowns.dimension, gscReportBreakdownSchema.options),
        gte(gscReportBreakdowns.date, from), lte(gscReportBreakdowns.date, to),
      )).run()
      tx.insert(gscReportDays).values(stretch).run()
      // 400 rows of 9 columns stay well below SQLite's limit of variables. Google orders equal rows as it
      // likes, so one can stand on two pages of an answer. The first is kept.
      for (let i = 0; i < breakdowns.length; i += 400) tx.insert(gscReportBreakdowns).values(breakdowns.slice(i, i + 400)).onConflictDoNothing().run()
    }, { behavior: 'immediate' })
  }
  return days.length
}
