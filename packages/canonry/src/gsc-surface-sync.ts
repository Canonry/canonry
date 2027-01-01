import { and, eq, gte, inArray, lt, lte, min } from 'drizzle-orm'
import {
  gscAiPageMonths, gscAiPageReads, gscDailyTotals, gscReportBreakdowns, gscSurfaceCoverage, gscSurfaceDailyTotals, type DatabaseClient,
} from '@canonry/canonry-db'
import { fetchGscReport, fetchGscReportBreakdown, GoogleApiError, GSC_DATA_LAG_DAYS, GSC_MAX_ROWS_PER_REQUEST } from '@canonry/canonry-integration-google'
import {
  calendarMonthBounds, describeError, gscAiReportTypeSchema, GSC_AI_START_DATE, GSC_DASHBOARD_MAX_DAYS, GSC_STORED_SURFACES,
  gscReportBreakdownSchema, GscReportDimensions, GscReportScopes, GscReportTypes, gscReportValidationError, RunKinds, RunStatuses,
  shiftIsoCalendarDate, type GscAiReportType, type GscReportScope, type GscReportType,
} from '@canonry/canonry-contracts'
import { createLogger } from './logger.js'
import { requireRunningSync, SyncRunStopped, syncRunInState } from './sync-claim.js'

const log = createLogger('GscSurfaceSync')

const earliest = (a: string, b: string) => a < b ? a : b
const latest = (a: string, b: string) => a > b ? a : b

/** Google corrects a day for about this long. */
const SETTLED_AFTER_DAYS = 10

/** Days of pages, countries and devices one request reads. A report over Google's row limit fails whole. */
const STRETCH_DAYS = 30

interface Report { scope: GscReportScope; type: GscReportType }
type SurfaceDay = typeof gscSurfaceDailyTotals.$inferInsert
type Transaction = Parameters<Parameters<DatabaseClient['transaction']>[0]>[0]
type Reader = Pick<DatabaseClient, 'select'>
const ALL_WEB: Report = { scope: GscReportScopes.overall, type: GscReportTypes.web }

/** What a sync reads. All web traffic comes first, because it shows since when the site is in Search Console. */
const SYNCED_REPORTS: readonly Report[] = [ALL_WEB, ...GSC_STORED_SURFACES]

/** A refused sign-in, a throttle or a dead connection fails every later report too. */
function endsReads(err: unknown): boolean {
  return !(err instanceof GoogleApiError) || err.status === 401 || err.status === 429
}

interface Days { from: string; through: string }
interface Coverage { coveredFrom: string; coveredThrough: string }
interface ReportCoverage extends Coverage { detailedFrom: string | null; detailedThrough: string | null }
/** The daily totals Google gave from `start` on, and the first day it changed that has its pages, countries and devices. */
interface GivenDays { start: string; rows: readonly SurfaceDay[]; changed: string | undefined }

/** The days of a report that have their pages, countries and devices. */
function detailedDays(stored: ReportCoverage | undefined): Days | null {
  return stored?.detailedFrom != null && stored.detailedThrough != null ? { from: stored.detailedFrom, through: stored.detailedThrough } : null
}

/**
 * First day to ask Google for. A report that lacks some of its past is read whole, which is
 * one request too: the days from `first` on, and their pages, countries and devices from
 * `firstDetailed` on, null for a report without them. Any other refreshes the sync's own
 * window. After a long pause that reaches back to the last day it has whole, and to the days
 * before it that Google may have corrected since.
 */
function gscSurfaceReadStart(
  stored: ReportCoverage | undefined,
  { syncStart, oldest, first, firstDetailed }: { syncStart: string; oldest: string; first: string; firstDetailed: string | null },
): string {
  if (!stored || stored.coveredFrom > first) return oldest
  const whole = firstDetailed === null ? { from: stored.coveredFrom, through: stored.coveredThrough } : detailedDays(stored)
  if (!whole || whole.from > (firstDetailed ?? first)) return oldest
  return latest(earliest(syncStart, shiftIsoCalendarDate(whole.through, -SETTLED_AFTER_DAYS)), oldest)
}

/**
 * The days known after reading `start` to `through`. Google answers the same for a
 * day without impressions and for one before the site was in Search Console, so only
 * the days from `since` on, when Google first showed the site, count as read.
 */
function gscSurfaceCoverageAfter(coverage: Coverage | undefined, { start, since, through }: { start: string; since: string; through: string }): Coverage {
  // Google no longer keeps the days between an old read and this one: start over.
  const kept = coverage && shiftIsoCalendarDate(coverage.coveredThrough, 1) >= start ? coverage : { coveredFrom: start, coveredThrough: through }
  return { coveredFrom: latest(since, earliest(kept.coveredFrom, start)), coveredThrough: latest(kept.coveredThrough, through) }
}

/** The days whose clicks or impressions differ between two answers of Google, a day that only one of them has too, the oldest first. */
function gscDaysChanged(before: readonly SurfaceDay[], after: readonly SurfaceDay[]): string[] {
  const counts = (days: readonly SurfaceDay[]) => new Map(days.map(({ date, clicks, impressions }) => [date, `${clicks} ${impressions}`]))
  const [old, given] = [counts(before), counts(after)]
  return [...new Set([...old.keys(), ...given.keys()])].filter(date => old.get(date) !== given.get(date)).sort()
}

/** `days` in stretches that one request can read, the newest first. */
function stretches({ from, through }: Days): Days[] {
  const found: Days[] = []
  for (let last = through; last >= from; last = shiftIsoCalendarDate(last, -STRETCH_DAYS)) {
    found.push({ from: latest(from, shiftIsoCalendarDate(last, 1 - STRETCH_DAYS)), through: last })
  }
  return found
}

/**
 * The stretches whose pages, countries and devices to read: on from the first day that
 * Google `changed`, or else from the last day that has them, then back from the first.
 * Wherever a sync stops, the days that have them have no hole, and the next sync reads
 * the rest. A `full` sync reads them all again.
 */
export function gscDetailsDue(read: Days | null, wanted: Days, changed: string | undefined, full: boolean): Days[] {
  if (!read) return stretches(wanted)
  const on = changed ?? shiftIsoCalendarDate(read.through, 1)
  return [
    ...stretches({ from: on, through: wanted.through }).reverse(),
    ...stretches({ from: wanted.from, through: shiftIsoCalendarDate(full ? on : read.from, -1) }),
  ]
}

/**
 * The months whose pages to read from Google, each with the days to add up. Google can
 * publish a day late and revise it, so a month is settled only when it was read
 * `SETTLED_AFTER_DAYS` past its end, for every day known of it.
 */
export function gscAiPageMonthsDue(
  reads: readonly (Coverage & { month: string; syncedAt: string })[], oldest: string, published: string,
): { month: string; from: string; through: string }[] {
  const due: { month: string; from: string; through: string }[] = []
  for (let from = oldest; from <= published;) {
    const month = from.slice(0, 7)
    const lastDay = calendarMonthBounds(month).until.slice(0, 10)
    const through = earliest(lastDay, published)
    const read = reads.find(row => row.month === month)
    const settled = read && read.coveredThrough >= through && read.syncedAt.slice(0, 10) >= shiftIsoCalendarDate(lastDay, SETTLED_AFTER_DAYS)
    // Reading fewer days than are stored would replace a fuller month.
    if (!read || from < read.coveredFrom || (from === read.coveredFrom && !settled)) due.push({ month, from, through })
    from = shiftIsoCalendarDate(lastDay, 1)
  }
  return due
}

/** Every page of the report. Google may list more pages than one answer holds. */
async function readAiPages(
  accessToken: string, propertyId: string, type: GscAiReportType, days: Days, beforeRequest: () => void,
) {
  const pages = new Map<string, { clicks: number; impressions: number }>()
  for (let offset = 0; ; offset += GSC_MAX_ROWS_PER_REQUEST) {
    beforeRequest()
    const { rows = [] } = await fetchGscReport(accessToken, propertyId, {
      startDate: days.from, endDate: days.through, scope: GscReportScopes.generativeAi, type,
      dimension: GscReportDimensions.page, limit: GSC_MAX_ROWS_PER_REQUEST, offset,
    })
    for (const row of rows) pages.set(row.keys![0]!, { clicks: row.clicks, impressions: row.impressions })
    if (rows.length < GSC_MAX_ROWS_PER_REQUEST) return pages
  }
}

export interface GscSurfaceRange {
  /** First day of the sync's own window. */
  syncStart: string
  /** First day Google still keeps, and today, on its Pacific calendar. */
  oldestKept: string
  today: string
  /** The last day Google gave search figures for. Null when it never gave any. */
  searchThrough: string | null
  /** Read the pages, countries and devices of every day again. */
  full: boolean
}

/**
 * Store the daily totals of all web traffic and of every report in `GSC_STORED_SURFACES`,
 * the pages, countries and devices behind each day of the AI figures and of all traffic
 * beside them, and the Google AI figures of each page per month. A report that fails keeps
 * its stored days, and only a failure that would repeat stops the others. Returns the days
 * stored, or null when no report could be read.
 */
export async function syncGscSurfaces(
  db: DatabaseClient, projectId: string, runId: string, accessToken: string, propertyId: string, range: GscSurfaceRange,
): Promise<number | null> {
  const running = syncRunInState(runId, projectId, RunKinds['gsc-sync'], RunStatuses.running)
  const assertRunning = () => requireRunningSync(db, running)
  // Google leaves out a day without impressions, and a day it has yet to publish. So a day it left
  // out is quiet only once its usual lag has passed and it gave search figures that far.
  const published = earliest(range.searchThrough ?? '', shiftIsoCalendarDate(range.today, -GSC_DATA_LAG_DAYS))
  const oldestAi = latest(range.oldestKept, GSC_AI_START_DATE)
  const ofReport = (table: typeof gscSurfaceCoverage | typeof gscSurfaceDailyTotals | typeof gscReportBreakdowns, { scope, type }: Report) =>
    and(eq(table.projectId, projectId), eq(table.scope, scope), eq(table.type, type as GscAiReportType))
  const coverageOf = (report: Report) => db.select().from(gscSurfaceCoverage).where(ofReport(gscSurfaceCoverage, report)).get()

  /** The first day Google showed the site, in its search figures or in any report. */
  function firstShown(source: Reader): string | undefined {
    const search = source.select({ date: min(gscDailyTotals.date) }).from(gscDailyTotals).where(eq(gscDailyTotals.projectId, projectId)).get()?.date
    const reports = source.select({ date: min(gscSurfaceDailyTotals.date) }).from(gscSurfaceDailyTotals).where(eq(gscSurfaceDailyTotals.projectId, projectId)).get()?.date
    return [search, reports].filter(date => date != null).sort()[0]
  }

  /** Puts the totals Google gave in place of the stored ones. */
  function storeDays(tx: Transaction, report: Report, { from, through }: Days, rows: readonly SurfaceDay[]): void {
    tx.delete(gscSurfaceDailyTotals).where(and(ofReport(gscSurfaceDailyTotals, report), gte(gscSurfaceDailyTotals.date, from), lte(gscSurfaceDailyTotals.date, through))).run()
    const given = rows.filter(({ date }) => date >= from && date <= through)
    if (given.length > 0) tx.insert(gscSurfaceDailyTotals).values(given).run()
  }

  /**
   * The daily totals. The days from the first that Google `changed` on keep their old ones
   * until `syncDetails` has their new pages, countries and devices, so that a request that
   * fails never leaves a day with only some of its figures.
   */
  async function syncDays(report: Report, detailed: boolean): Promise<GivenDays> {
    const { scope, type } = report
    assertRunning()
    const oldest = scope === GscReportScopes.generativeAi ? oldestAi : range.oldestKept
    const stored = coverageOf(report)
    // v8 previews read all traffic only since Google's AI figures begin, so they don't say when Google first showed the site.
    const fromPreview = scope === GscReportScopes.overall && stored?.coveredFrom === GSC_AI_START_DATE
    const shown = (fromPreview ? null : firstShown(db)) ?? oldest
    const start = gscSurfaceReadStart(stored, {
      syncStart: range.syncStart, oldest, first: latest(shown, oldest), firstDetailed: detailed ? latest(shown, oldestAi) : null,
    })
    const answer = await fetchGscReport(accessToken, propertyId, {
      startDate: start, endDate: range.today, scope, type,
      dimension: GscReportDimensions.date, limit: GSC_DASHBOARD_MAX_DAYS, offset: 0,
    })
    const rows = (answer.rows ?? []).map(row => ({
      projectId, scope, type, date: row.keys![0]!, clicks: row.clicks, impressions: row.impressions,
      position: row.position ?? null, aggregation: answer.responseAggregationType ?? null,
    }))
    const through = rows.reduce((last, row) => latest(last, row.date), published)
    const changed = db.transaction((tx) => {
      requireRunningSync(tx, running)
      const previous = tx.select().from(gscSurfaceCoverage).where(ofReport(gscSurfaceCoverage, report)).get()
      const before = tx.select().from(gscSurfaceDailyTotals)
        .where(and(ofReport(gscSurfaceDailyTotals, report), gte(gscSurfaceDailyTotals.date, start), lte(gscSurfaceDailyTotals.date, through))).all()
      // Google can correct away the only days a report had. When one that had settled by the last read is gone too, the answer is likelier a mistake.
      const lastRead = previous?.syncedAt.slice(0, 10) ?? range.today
      if (rows.length === 0 && before.some(day => day.date < shiftIsoCalendarDate(lastRead, -SETTLED_AFTER_DAYS))) {
        throw new GoogleApiError('Google gave no days for a report that had some', 502)
      }
      const complete = detailedDays(previous)
      const firstChanged = complete ? gscDaysChanged(before, rows).find(date => date >= complete.from && date <= complete.through) : undefined
      if (complete && firstChanged !== undefined) {
        storeDays(tx, report, { from: start, through: shiftIsoCalendarDate(firstChanged, -1) }, rows)
        storeDays(tx, report, { from: shiftIsoCalendarDate(complete.through, 1), through }, rows)
      } else storeDays(tx, report, { from: start, through }, rows)
      const since = firstShown(tx)
      if (since !== undefined && latest(start, since) <= through) {
        const coverage = { ...gscSurfaceCoverageAfter(previous, { start, since, through }), syncedAt: new Date().toISOString() }
        tx.insert(gscSurfaceCoverage).values({ projectId, scope, type, ...coverage })
          .onConflictDoUpdate({ target: [gscSurfaceCoverage.projectId, gscSurfaceCoverage.scope, gscSurfaceCoverage.type], set: coverage }).run()
      }
      return firstChanged
    }, { behavior: 'immediate' })
    log.info('complete', { runId, projectId, scope, type, startDate: start, rowCount: rows.length })
    return { start, rows, changed }
  }

  /** The pages, countries and devices behind the days that lack theirs, each stretch stored with its totals from `rows`. */
  async function syncDetails(report: Report & { type: GscAiReportType }, { start, rows, changed }: GivenDays): Promise<void> {
    const covered = coverageOf(report)
    if (!covered) return
    const wanted = { from: latest(covered.coveredFrom, oldestAi), through: covered.coveredThrough }
    const complete = detailedDays(covered)
    // Google may no longer keep the days between: then there is nothing to go on from.
    let read = complete && shiftIsoCalendarDate(complete.through, 1) >= wanted.from
      ? { from: latest(complete.from, covered.coveredFrom), through: complete.through } : null
    for (const { from, through } of gscDetailsDue(read, wanted, changed, range.full)) {
      // Another sync of the project can have stored days since that this one did not ask for. The next sync reads their parts.
      if (from < start) return
      const busy = rows.some(row => row.impressions > 0 && row.date >= from && row.date <= through)
      const dimensions = busy ? gscReportBreakdownSchema.options.filter(dimension => gscReportValidationError({ ...report, dimension }) === null) : []
      const values = (await Promise.all(dimensions.map(async (dimension) => {
        const parts = await fetchGscReportBreakdown(accessToken, propertyId, { ...report, dimension, startDate: from, endDate: through, beforeRequest: assertRunning })
        return parts.map(part => ({ projectId, ...report, dimension, ...part }))
      }))).flat()
      read = read ? { from: earliest(read.from, from), through: latest(read.through, through) } : { from, through }
      const details = { detailedFrom: read.from, detailedThrough: read.through }
      db.transaction((tx) => {
        requireRunningSync(tx, running)
        storeDays(tx, report, { from, through }, rows)
        tx.delete(gscReportBreakdowns).where(and(
          ofReport(gscReportBreakdowns, report),
          // Every dimension, named: the key orders by it before the date.
          inArray(gscReportBreakdowns.dimension, gscReportBreakdownSchema.options),
          gte(gscReportBreakdowns.date, from), lte(gscReportBreakdowns.date, through),
        )).run()
        // 400 rows of 9 columns stay well below SQLite's limit of variables. Google orders equal rows as it
        // likes, so one can stand on two pages of an answer. The first is kept.
        for (let i = 0; i < values.length; i += 400) tx.insert(gscReportBreakdowns).values(values.slice(i, i + 400)).onConflictDoNothing().run()
        tx.update(gscSurfaceCoverage).set(details).where(ofReport(gscSurfaceCoverage, report)).run()
      }, { behavior: 'immediate' })
    }
  }

  let stored: number | null = null
  for (const report of SYNCED_REPORTS) {
    try {
      const { data: type } = gscAiReportTypeSchema.safeParse(report.type)
      const given = await syncDays(report, type !== undefined)
      stored = (stored ?? 0) + given.rows.length
      if (type) await syncDetails({ scope: report.scope, type }, given)
    } catch (err) {
      if (err instanceof SyncRunStopped) throw err
      log.warn('failed', { runId, projectId, ...report, error: describeError(err) })
      if (endsReads(err)) return stored
    }
  }
  for (const type of gscAiReportTypeSchema.options) {
    const known = coverageOf({ scope: GscReportScopes.generativeAi, type })
    if (!known) continue
    const since = firstShown(db) ?? ''
    const ofType = and(eq(gscAiPageReads.projectId, projectId), eq(gscAiPageReads.type, type))
    // 7.215.0 could add up days from before Google first showed the site. Such a month is read again, or goes when it has no other days.
    const reads = db.select().from(gscAiPageReads).where(ofType).all().filter(read => read.coveredFrom >= since)
    try {
      for (const { month, from, through } of gscAiPageMonthsDue(reads, latest(oldestAi, known.coveredFrom), published)) {
        const pages = await readAiPages(accessToken, propertyId, type, { from, through }, assertRunning)
        db.transaction((tx) => {
          requireRunningSync(tx, running)
          tx.delete(gscAiPageReads).where(and(ofType, lt(gscAiPageReads.coveredThrough, since))).run()
          tx.delete(gscAiPageMonths).where(and(eq(gscAiPageMonths.projectId, projectId), eq(gscAiPageMonths.type, type), eq(gscAiPageMonths.month, month))).run()
          for (const [page, counts] of pages) tx.insert(gscAiPageMonths).values({ projectId, type, month, page, ...counts }).run()
          const read = { coveredFrom: from, coveredThrough: through, syncedAt: new Date().toISOString() }
          tx.insert(gscAiPageReads).values({ projectId, type, month, ...read })
            .onConflictDoUpdate({ target: [gscAiPageReads.projectId, gscAiPageReads.type, gscAiPageReads.month], set: read }).run()
        }, { behavior: 'immediate' })
      }
    } catch (err) {
      if (err instanceof SyncRunStopped) throw err
      log.warn('pages-failed', { runId, projectId, type, error: describeError(err) })
      if (endsReads(err)) return stored
    }
  }
  return stored
}
