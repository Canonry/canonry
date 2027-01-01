import { and, eq, gt, gte, inArray, lte, min } from 'drizzle-orm'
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

const SETTLED_AFTER_DAYS = 10

/** Days of pages, countries and devices one request reads. A report over Google's row limit fails whole. */
const STRETCH_DAYS = 30

interface Report { scope: GscReportScope; type: GscReportType }
const ALL_WEB: Report = { scope: GscReportScopes.overall, type: GscReportTypes.web }

/** What a sync reads. All web traffic comes first, because it shows since when the site is in Search Console. */
const SYNCED_REPORTS: readonly Report[] = [ALL_WEB, ...GSC_STORED_SURFACES]

/** A refused sign-in, a throttle or a dead connection fails every later report too. */
function endsReads(err: unknown): boolean {
  return !(err instanceof GoogleApiError) || err.status === 401 || err.status === 429
}

interface Days { from: string; through: string }
interface Coverage { coveredFrom: string; coveredThrough: string }

/**
 * First day to ask Google for. A first read takes everything Google still keeps.
 * Later ones refresh the sync's own window, reaching back to the last day covered
 * so a long pause leaves no hole.
 */
export function gscSurfaceReadStart(coverage: Coverage | undefined, syncStart: string, oldest: string): string {
  return coverage ? latest(earliest(syncStart, coverage.coveredThrough), oldest) : oldest
}

/**
 * The days known after reading `start` to `through`. Google answers the same for a
 * day without impressions and for one before the site was in Search Console, so only
 * the days from `since` on, when Google first showed the site, count as read.
 */
export function gscSurfaceCoverageAfter(coverage: Coverage | undefined, { start, since, through }: { start: string; since: string; through: string }): Coverage {
  // Google no longer keeps the days between an old read and this one: start over.
  const kept = coverage && shiftIsoCalendarDate(coverage.coveredThrough, 1) >= start ? coverage : { coveredFrom: start, coveredThrough: through }
  return { coveredFrom: latest(since, earliest(kept.coveredFrom, start)), coveredThrough: latest(kept.coveredThrough, through) }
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
 * The stretches whose pages, countries and devices to read: on from the last day that
 * has them, then back from the first. Wherever a sync stops, the days that have them
 * have no hole, and the next sync reads the rest. A `full` sync reads them all again.
 */
export function gscDetailsDue(read: Days | null, wanted: Days, full: boolean): Days[] {
  if (!read) return stretches(wanted)
  return [
    ...stretches({ from: shiftIsoCalendarDate(read.through, 1), through: wanted.through }).reverse(),
    ...stretches({ from: wanted.from, through: full ? read.through : shiftIsoCalendarDate(read.from, -1) }),
  ]
}

/**
 * The months whose pages to read from Google, each with the days to add up. Google can
 * publish a day late and revise it, so a month is settled only when it was read
 * `SETTLED_AFTER_DAYS` past its end.
 */
export function gscAiPageMonthsDue(
  reads: readonly (Coverage & { month: string; syncedAt: string })[], oldest: string, published: string,
): { month: string; from: string; through: string }[] {
  const due: { month: string; from: string; through: string }[] = []
  for (let from = oldest; from <= published;) {
    const month = from.slice(0, 7)
    const lastDay = calendarMonthBounds(month).until.slice(0, 10)
    const read = reads.find(row => row.month === month)
    // Reading fewer days than are stored would replace a fuller month.
    if (!read || (read.syncedAt.slice(0, 10) < shiftIsoCalendarDate(lastDay, SETTLED_AFTER_DAYS) && from <= read.coveredFrom)) due.push({ month, from, through: earliest(lastDay, published) })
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

  /** The daily totals. Returns how many days Google gave. */
  async function syncDays(report: Report, detailed: boolean): Promise<number> {
    const { scope, type } = report
    assertRunning()
    const stored = coverageOf(report)
    // Until the details of a report are read, its totals are read whole: 7.215.0 stored
    // them without the position and without how Google counted.
    const known = detailed && stored?.detailedFrom == null ? undefined : stored
    const start = gscSurfaceReadStart(known, range.syncStart, scope === GscReportScopes.generativeAi ? oldestAi : range.oldestKept)
    const answer = await fetchGscReport(accessToken, propertyId, {
      startDate: start, endDate: range.today, scope, type,
      dimension: GscReportDimensions.date, limit: GSC_DASHBOARD_MAX_DAYS, offset: 0,
    })
    const rows = (answer.rows ?? []).map(row => ({
      projectId, scope, type, date: row.keys![0]!, clicks: row.clicks, impressions: row.impressions,
      position: row.position ?? null, aggregation: answer.responseAggregationType ?? null,
    }))
    const through = rows.reduce((last, row) => latest(last, row.date), published)
    db.transaction((tx) => {
      requireRunningSync(tx, running)
      const days = and(ofReport(gscSurfaceDailyTotals, report), gte(gscSurfaceDailyTotals.date, start), lte(gscSurfaceDailyTotals.date, through))
      const before = tx.select().from(gscSurfaceDailyTotals).where(days).all()
      // All of them gone at once is likelier an empty answer than the truth.
      if (rows.length === 0 && before.length > 0) throw new GoogleApiError('Google gave no days for a report that had some', 502)
      tx.delete(gscSurfaceDailyTotals).where(days).run()
      if (rows.length > 0) tx.insert(gscSurfaceDailyTotals).values(rows).run()

      const first = (table: typeof gscDailyTotals | typeof gscSurfaceDailyTotals, where: ReturnType<typeof and>) =>
        tx.select({ date: min(table.date) }).from(table).where(where).get()?.date
      const since = [
        first(gscDailyTotals, eq(gscDailyTotals.projectId, projectId)),
        first(gscSurfaceDailyTotals, ofReport(gscSurfaceDailyTotals, ALL_WEB)),
        first(gscSurfaceDailyTotals, ofReport(gscSurfaceDailyTotals, report)),
      ].filter(date => date != null).sort()[0]
      if (since === undefined || latest(start, since) > through) return
      const previous = tx.select().from(gscSurfaceCoverage).where(ofReport(gscSurfaceCoverage, report)).get()
      const covered = gscSurfaceCoverageAfter(previous, { start, since, through })
      const given = new Map(rows.map(row => [row.date, row]))
      const old = new Map(before.map(row => [row.date, row]))
      const changed = [...new Set([...given.keys(), ...old.keys()])]
        .filter(date => given.get(date)?.clicks !== old.get(date)?.clicks || given.get(date)?.impressions !== old.get(date)?.impressions).sort()[0]
      const coverage = { ...covered, ...detailsKept(previous, changed), syncedAt: new Date().toISOString() }
      tx.insert(gscSurfaceCoverage).values({ projectId, scope, type, ...coverage })
        .onConflictDoUpdate({ target: [gscSurfaceCoverage.projectId, gscSurfaceCoverage.scope, gscSurfaceCoverage.type], set: coverage }).run()
    }, { behavior: 'immediate' })
    log.info('complete', { runId, projectId, scope, type, startDate: start, rowCount: rows.length })
    return rows.length
  }

  /** The pages, countries and devices behind the days that do not have theirs yet. */
  async function syncDetails(report: Report & { type: GscAiReportType }): Promise<void> {
    const covered = coverageOf(report)
    if (!covered) return
    const wanted = { from: latest(covered.coveredFrom, oldestAi), through: covered.coveredThrough }
    const { detailedFrom, detailedThrough } = covered
    // Google may no longer keep the days between: then there is nothing to go on from.
    let read = detailedFrom !== null && detailedThrough !== null && shiftIsoCalendarDate(detailedThrough, 1) >= wanted.from
      ? { from: detailedFrom, through: detailedThrough } : null
    for (const { from, through } of gscDetailsDue(read, wanted, range.full)) {
      const busy = db.select({ date: gscSurfaceDailyTotals.date }).from(gscSurfaceDailyTotals).where(and(
        ofReport(gscSurfaceDailyTotals, report), gt(gscSurfaceDailyTotals.impressions, 0), gte(gscSurfaceDailyTotals.date, from), lte(gscSurfaceDailyTotals.date, through),
      )).get()
      const dimensions = busy ? gscReportBreakdownSchema.options.filter(dimension => gscReportValidationError({ ...report, dimension }) === null) : []
      const values = (await Promise.all(dimensions.map(async (dimension) => {
        const rows = await fetchGscReportBreakdown(accessToken, propertyId, { ...report, dimension, startDate: from, endDate: through, beforeRequest: assertRunning })
        return rows.map(row => ({ projectId, ...report, dimension, ...row }))
      }))).flat()
      read = read ? { from: earliest(read.from, from), through: latest(read.through, through) } : { from, through }
      const detailed = { detailedFrom: read.from, detailedThrough: read.through }
      db.transaction((tx) => {
        requireRunningSync(tx, running)
        tx.delete(gscReportBreakdowns).where(and(
          ofReport(gscReportBreakdowns, report),
          // Every dimension, named: the key orders by it before the date.
          inArray(gscReportBreakdowns.dimension, gscReportBreakdownSchema.options),
          gte(gscReportBreakdowns.date, from), lte(gscReportBreakdowns.date, through),
        )).run()
        // 400 rows of 9 columns stay well below SQLite's limit of variables. Google orders equal rows as it
        // likes, so one can stand on two pages of an answer. The first is kept.
        for (let i = 0; i < values.length; i += 400) tx.insert(gscReportBreakdowns).values(values.slice(i, i + 400)).onConflictDoNothing().run()
        tx.update(gscSurfaceCoverage).set(detailed).where(ofReport(gscSurfaceCoverage, report)).run()
      }, { behavior: 'immediate' })
    }
  }

  let stored: number | null = null
  for (const report of SYNCED_REPORTS) {
    try {
      const { data: type } = gscAiReportTypeSchema.safeParse(report.type)
      stored = (stored ?? 0) + await syncDays(report, type !== undefined)
      if (type) await syncDetails({ scope: report.scope, type })
    } catch (err) {
      if (err instanceof SyncRunStopped) throw err
      log.warn('failed', { runId, projectId, ...report, error: describeError(err) })
      if (endsReads(err)) return stored
    }
  }
  for (const type of gscAiReportTypeSchema.options) {
    const reads = db.select().from(gscAiPageReads).where(and(eq(gscAiPageReads.projectId, projectId), eq(gscAiPageReads.type, type))).all()
    const known = coverageOf({ scope: GscReportScopes.generativeAi, type })
    if (!known) continue
    try {
      for (const { month, from, through } of gscAiPageMonthsDue(reads, latest(oldestAi, known.coveredFrom), published)) {
        const pages = await readAiPages(accessToken, propertyId, type, { from, through }, assertRunning)
        db.transaction((tx) => {
          requireRunningSync(tx, running)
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

/** The days that keep their pages, countries and devices when totals are stored again: those before the first that changed. */
function detailsKept(
  coverage: typeof gscSurfaceCoverage.$inferSelect | undefined, changed: string | undefined,
): { detailedFrom: string | null; detailedThrough: string | null } {
  const { detailedFrom = null, detailedThrough = null } = coverage ?? {}
  if (detailedFrom === null || detailedThrough === null || changed === undefined || changed > detailedThrough) return { detailedFrom, detailedThrough }
  return changed <= detailedFrom ? { detailedFrom: null, detailedThrough: null } : { detailedFrom, detailedThrough: shiftIsoCalendarDate(changed, -1) }
}
