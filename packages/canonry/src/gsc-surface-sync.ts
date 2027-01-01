import { and, eq, gte, lte } from 'drizzle-orm'
import { gscAiPageMonths, gscAiPageReads, gscSurfaceCoverage, gscSurfaceDailyTotals, type DatabaseClient } from '@canonry/canonry-db'
import { fetchGscReport, GoogleApiError, GSC_DATA_LAG_DAYS, GSC_MAX_ROWS_PER_REQUEST } from '@canonry/canonry-integration-google'
import {
  calendarMonthBounds, describeError, gscAiReportTypeSchema, GSC_AI_START_DATE, GSC_DASHBOARD_MAX_DAYS, GSC_STORED_SURFACES,
  GscReportDimensions, GscReportScopes, RunKinds, RunStatuses, shiftIsoCalendarDate, type GscAiReportType,
} from '@canonry/canonry-contracts'
import { createLogger } from './logger.js'
import { requireRunningSync, SyncRunStopped, syncRunInState } from './sync-claim.js'

const log = createLogger('GscSurfaceSync')

const earliest = (a: string, b: string) => a < b ? a : b
const latest = (a: string, b: string) => a > b ? a : b

const SETTLED_AFTER_DAYS = 10

/** A refused sign-in, a throttle or a dead connection fails every later report too. */
function endsReads(err: unknown): boolean {
  return !(err instanceof GoogleApiError) || err.status === 401 || err.status === 429
}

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
 * The days known after reading `start` to today. Google omits days without
 * impressions, and publishes a day within `GSC_DATA_LAG_DAYS`, so days up to
 * `published` were read even when nothing came back for them.
 *
 * Google also answers with nothing for days before the site was in Search Console.
 * So a first read counts from its first row, or without one from `recent`.
 * A later read moves the start back only to a day Google has a row for.
 */
export function gscSurfaceCoverageAfter(
  coverage: Coverage | undefined, read: { start: string; recent: string; published: string; firstRow?: string; lastRow?: string },
): Coverage {
  const { start, published, firstRow, lastRow } = read
  const through = lastRow ? latest(published, lastRow) : published
  if (!coverage) return { coveredFrom: firstRow ?? latest(start, read.recent), coveredThrough: through }
  // Google no longer keeps the days between an old read and this one: start over.
  if (shiftIsoCalendarDate(coverage.coveredThrough, 1) < start) return { coveredFrom: start, coveredThrough: through }
  return { coveredFrom: earliest(coverage.coveredFrom, firstRow ?? coverage.coveredFrom), coveredThrough: latest(coverage.coveredThrough, through) }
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
  accessToken: string, propertyId: string, type: GscAiReportType, days: { from: string; through: string }, beforeRequest: () => void,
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

/**
 * Store the daily totals of every report in `GSC_STORED_SURFACES`, and the Google AI
 * figures of each page per month. A report that fails keeps its stored days, and only
 * a failure that would repeat stops the others. Returns the days stored, or null when no report could be read.
 */
export async function syncGscSurfaces(
  db: DatabaseClient, projectId: string, runId: string, accessToken: string, propertyId: string,
  range: { syncStart: string; oldestKept: string; today: string },
): Promise<number | null> {
  const running = syncRunInState(runId, projectId, RunKinds['gsc-sync'], RunStatuses.running)
  const published = shiftIsoCalendarDate(range.today, -GSC_DATA_LAG_DAYS)
  const oldestAi = latest(range.oldestKept, GSC_AI_START_DATE)
  let stored: number | null = null
  for (const { scope, type } of GSC_STORED_SURFACES) {
    const surface = (table: typeof gscSurfaceCoverage | typeof gscSurfaceDailyTotals) => and(eq(table.projectId, projectId), eq(table.scope, scope), eq(table.type, type))
    try {
      requireRunningSync(db, running)
      const oldest = scope === GscReportScopes.generativeAi ? oldestAi : range.oldestKept
      const start = gscSurfaceReadStart(db.select().from(gscSurfaceCoverage).where(surface(gscSurfaceCoverage)).get(), range.syncStart, oldest)
      const report = await fetchGscReport(accessToken, propertyId, {
        startDate: start, endDate: range.today, scope, type,
        dimension: GscReportDimensions.date, limit: GSC_DASHBOARD_MAX_DAYS, offset: 0,
      })
      const rows = (report.rows ?? []).map(row => ({ projectId, scope, type, date: row.keys![0]!, clicks: row.clicks, impressions: row.impressions }))
      const dates = rows.map(row => row.date).sort()
      const read = { start, recent: latest(range.syncStart, shiftIsoCalendarDate(published, -29)), published, firstRow: dates[0], lastRow: dates.at(-1) }
      db.transaction((tx) => {
        requireRunningSync(tx, running)
        const previous = tx.select().from(gscSurfaceCoverage).where(surface(gscSurfaceCoverage)).get()
        tx.delete(gscSurfaceDailyTotals).where(and(surface(gscSurfaceDailyTotals), gte(gscSurfaceDailyTotals.date, start), lte(gscSurfaceDailyTotals.date, range.today))).run()
        if (rows.length > 0) tx.insert(gscSurfaceDailyTotals).values(rows).run()
        const coverage = { ...gscSurfaceCoverageAfter(previous, read), syncedAt: new Date().toISOString() }
        tx.insert(gscSurfaceCoverage).values({ projectId, scope, type, ...coverage })
          .onConflictDoUpdate({ target: [gscSurfaceCoverage.projectId, gscSurfaceCoverage.scope, gscSurfaceCoverage.type], set: coverage }).run()
      }, { behavior: 'immediate' })
      stored = (stored ?? 0) + rows.length
      log.info('complete', { runId, projectId, scope, type, startDate: start, rowCount: rows.length })
    } catch (err) {
      if (err instanceof SyncRunStopped) throw err
      log.warn('failed', { runId, projectId, scope, type, error: describeError(err) })
      if (endsReads(err)) return stored
    }
  }
  for (const type of gscAiReportTypeSchema.options) {
    const reads = db.select().from(gscAiPageReads).where(and(eq(gscAiPageReads.projectId, projectId), eq(gscAiPageReads.type, type))).all()
    const known = db.select().from(gscSurfaceCoverage).where(and(
      eq(gscSurfaceCoverage.projectId, projectId), eq(gscSurfaceCoverage.scope, GscReportScopes.generativeAi), eq(gscSurfaceCoverage.type, type),
    )).get()
    if (!known) continue
    try {
      for (const { month, from, through } of gscAiPageMonthsDue(reads, latest(oldestAi, known.coveredFrom), published)) {
        const pages = await readAiPages(accessToken, propertyId, type, { from, through }, () => requireRunningSync(db, running))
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
