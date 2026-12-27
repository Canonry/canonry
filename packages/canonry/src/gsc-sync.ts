import crypto from 'node:crypto'
import { eq, and, gt, gte, lte, min, sql } from 'drizzle-orm'
import { claimSearchSite, reconnectProject } from '@canonry/canonry-api-routes'
import type { DatabaseClient } from '@canonry/canonry-db'
import { runs, projects, gscSearchData, gscAiDailyTotals, gscDailyTotals, gscQueryDailyTotals, gscDataWatermarks, gscSitemaps, sitemapListSyncs } from '@canonry/canonry-db'
import {
  describeGoogleFailure,
  fetchGscReport,
  fetchSearchAnalytics,
  listSitemaps,
  GSC_DATA_LAG_DAYS,
  GSC_REPORTING_TIME_ZONE,
  type GscSitemap,
} from '@canonry/canonry-integration-google'
import {
  calendarDateRange, describeError, FeatureNames, formatIsoDateInTimeZone, googleOAuthSetupSteps, GSC_AI_START_DATE, GSC_DASHBOARD_MAX_DAYS,
  GscReportDimensions, GscReportScopes, GscReportTypes, inclusiveDayCount, isoDateDaysBeforeInTimeZone, OutcomeReasonCodes, OutcomeStatuses,
  RunKinds, RunStatuses, shiftIsoCalendarDate, type GscSyncSummary,
} from '@canonry/canonry-contracts'
import type { CanonryConfig } from './config.js'
import { gscJobAccessToken } from './gsc-job-token.js'
import { writeCoverageSnapshot } from './gsc-coverage-snapshot.js'
import { getConnectionGoogleAuth, getGoogleConnection } from './google-config.js'
import { createLogger } from './logger.js'
import { claimSyncRun, requireRunningSync, SyncRunStopped, syncRunInState } from './sync-claim.js'
import { googleRunFailure, startRunOutcome, syncStopped, withOutcomeReason } from './sync-outcome.js'

const log = createLogger('GscSync')

// `formatDate` / `daysAgo` were the UTC-calendar helpers this file used to
// bound its fetch window. Both are gone: GSC reports on the Pacific calendar,
// so the bounds now come from `formatIsoDateInTimeZone` +
// `shiftIsoCalendarDate`, which step real calendar dates in the right zone.

/**
 * Sitemap indexes whose files one sync reads. Each is one more Search Console
 * call; an index past the cap keeps the files a previous sync stored.
 */
export const GSC_SITEMAP_INDEX_MAX_PER_SYNC = 20

const DEFAULT_SYNC_DAYS = 30
/** About the 16 months Search Console keeps. */
const MAX_SYNC_DAYS = 480

function countOrNull(value: string | undefined): number | null {
  if (value === undefined || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) && n >= 0 ? n : null
}

/** The URLs a sitemap lists, summed over Google's content types, or null when Google sent none. */
function gscSitemapUrlCount(sitemap: GscSitemap): number | null {
  if (!sitemap.contents || sitemap.contents.length === 0) return null
  return sitemap.contents.reduce((sum, content) => sum + (countOrNull(content.submitted) ?? 0), 0)
}

/**
 * Store the property's sitemaps, and the files inside each index, so the
 * dashboard and agents read them without a live call. Rows Google no longer
 * lists are removed, except the files of an index this sync did not reach.
 */
export async function syncGscSitemaps(
  db: DatabaseClient,
  projectId: string,
  runId: string,
  accessToken: string,
  propertyId: string,
): Promise<{ sitemaps: number; indexesRead: number }> {
  const running = syncRunInState(runId, projectId, RunKinds['gsc-sync'], RunStatuses.running)
  requireRunningSync(db, running)
  const top = await listSitemaps(accessToken, propertyId)
  const indexes = top.filter((sitemap) => sitemap.isSitemapsIndex)
  const read = indexes.slice(0, GSC_SITEMAP_INDEX_MAX_PER_SYNC)
  const files = new Map<string, GscSitemap[]>()
  for (const index of read) {
    requireRunningSync(db, running)
    files.set(index.path, await listSitemaps(accessToken, propertyId, index.path))
  }

  const syncedAt = new Date().toISOString()
  const toRow = (sitemap: GscSitemap, parentUrl: string | null) => ({
    projectId,
    url: sitemap.path,
    parentUrl,
    isIndex: Boolean(sitemap.isSitemapsIndex),
    isPending: Boolean(sitemap.isPending),
    type: sitemap.type ?? null,
    urlCount: gscSitemapUrlCount(sitemap),
    warnings: countOrNull(sitemap.warnings),
    errors: countOrNull(sitemap.errors),
    submittedAt: sitemap.lastSubmitted ?? null,
    lastDownloadedAt: sitemap.lastDownloaded ?? null,
    syncRunId: runId,
    syncedAt,
  })
  const rows = [
    ...top.map((sitemap) => toRow(sitemap, null)),
    ...[...files.entries()].flatMap(([parent, children]) => children.map((child) => toRow({ ...child, isSitemapsIndex: false }, parent))),
  ]
  // A file listed both on its own and inside an index is one sitemap; keep its top-level row.
  const byUrl = new Map<string, (typeof rows)[number]>()
  for (const row of rows) if (!byUrl.has(row.url)) byUrl.set(row.url, row)
  const unread = new Set(indexes.slice(GSC_SITEMAP_INDEX_MAX_PER_SYNC).map((index) => index.path))

  db.transaction((tx) => {
    requireRunningSync(tx, running)
    const stored = tx.select({ url: gscSitemaps.url, parentUrl: gscSitemaps.parentUrl }).from(gscSitemaps).where(eq(gscSitemaps.projectId, projectId)).all()
    for (const row of stored) {
      if (byUrl.has(row.url) || (row.parentUrl !== null && unread.has(row.parentUrl))) continue
      tx.delete(gscSitemaps).where(and(eq(gscSitemaps.projectId, projectId), eq(gscSitemaps.url, row.url))).run()
    }
    for (const row of byUrl.values()) {
      tx.insert(gscSitemaps).values({ id: crypto.randomUUID(), ...row }).onConflictDoUpdate({
        target: [gscSitemaps.projectId, gscSitemaps.url],
        set: { ...row },
      }).run()
    }
    tx.insert(sitemapListSyncs).values({ projectId, engine: 'google', syncedAt, syncRunId: runId }).onConflictDoUpdate({
      target: [sitemapListSyncs.projectId, sitemapListSyncs.engine],
      set: { syncedAt, syncRunId: runId },
    }).run()
  }, { behavior: 'immediate' })
  return { sitemaps: byUrl.size, indexesRead: read.length }
}

/**
 * Store how often Google showed the site in its generative AI features (AI
 * Overviews and AI Mode), day by day. One request covers every day Google still
 * has, whatever the sync's own window: a first sync fills the history, and a day
 * that could not be read is read by the next one.
 *
 * Google leaves out the days without an impression, and also the days it has yet
 * to publish. So a day it left out is a zero only when it gave a later one, or when
 * its usual lag has passed and it has given the site's search figures that far
 * (`searchThrough`). A newer day stays without a row, which means unread.
 */
export async function syncGscAiDailyTotals(
  db: DatabaseClient,
  projectId: string,
  runId: string,
  accessToken: string,
  propertyId: string,
  today: string,
  searchThrough: string | null,
): Promise<number> {
  const oldest = shiftIsoCalendarDate(today, -MAX_SYNC_DAYS)
  const startDate = oldest > GSC_AI_START_DATE ? oldest : GSC_AI_START_DATE
  const { rows = [] } = await fetchGscReport(accessToken, propertyId, {
    startDate, endDate: today, scope: GscReportScopes.generativeAi, type: GscReportTypes.web,
    dimension: GscReportDimensions.date, limit: GSC_DASHBOARD_MAX_DAYS, offset: 0,
  })
  const stored = and(eq(gscAiDailyTotals.projectId, projectId), gte(gscAiDailyTotals.date, startDate))
  if (rows.length === 0 && db.select().from(gscAiDailyTotals).where(and(stored, gt(gscAiDailyTotals.impressions, 0))).get()) {
    throw new Error('Google gave no generative AI days for a site that had some')
  }
  const byDate = new Map(rows.map(row => [row.keys![0]!, row]))
  const quietThrough = [searchThrough ?? '', shiftIsoCalendarDate(today, -GSC_DATA_LAG_DAYS)].sort()[0]!
  const published = [...byDate.keys(), quietThrough].sort().at(-1)!
  const createdAt = new Date().toISOString()
  const days = calendarDateRange(startDate, published).map(date => ({
    id: crypto.randomUUID(),
    projectId,
    date,
    clicks: byDate.get(date)?.clicks ?? 0,
    impressions: byDate.get(date)?.impressions ?? 0,
    createdAt,
  }))
  db.transaction((tx) => {
    requireRunningSync(tx, syncRunInState(runId, projectId, RunKinds['gsc-sync'], RunStatuses.running))
    if (days.length === 0) return
    // Later days come from a newer sync that finished first. Keep them.
    tx.delete(gscAiDailyTotals).where(and(stored, lte(gscAiDailyTotals.date, published))).run()
    tx.insert(gscAiDailyTotals).values(days).run()
  }, { behavior: 'immediate' })
  return days.length
}

interface GscSyncOptions {
  days?: number
  full?: boolean
  config: CanonryConfig
  /** Persists a refreshed access token; defaults to the active config.yaml. */
  saveConfigPatch?: (patch: Partial<CanonryConfig>) => void
}

export async function executeGscSync(
  db: DatabaseClient,
  runId: string,
  projectId: string,
  opts: GscSyncOptions,
): Promise<boolean> {
  const kind = RunKinds['gsc-sync']
  if (!claimSyncRun(db, runId, projectId, kind)) return false
  const running = syncRunInState(runId, projectId, kind, RunStatuses.running)
  const reportOutcome = startRunOutcome(db, runId, FeatureNames.search_console, 'sync')
  let reconnectFrom: string | null | undefined

  try {
    // Load the project to get canonicalDomain for domain-scoped connection lookup
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
    if (!project) {
      throw withOutcomeReason(new Error(`Project not found: ${projectId}`), OutcomeReasonCodes.NOT_FOUND)
    }

    const conn = getGoogleConnection(opts.config, project.canonicalDomain, 'gsc')
    const { clientId: googleClientId, clientSecret: googleClientSecret } = getConnectionGoogleAuth(opts.config, conn)
    if (!googleClientId || !googleClientSecret) {
      throw withOutcomeReason(new Error(`Google OAuth is not configured in the local Canonry config. ${googleOAuthSetupSteps()}`), OutcomeReasonCodes.NOT_CONNECTED)
    }
    reconnectFrom = reconnectProject(db, project, conn)
    if (!conn || !conn.refreshToken) {
      throw withOutcomeReason(new Error('No GSC connection found or connection is incomplete'), OutcomeReasonCodes.NOT_CONNECTED)
    }

    if (!conn.propertyId) {
      throw withOutcomeReason(
        new Error('No GSC property selected. List the sites with "canonry google properties <project>", then pick one with "canonry google set-property <project> <url>".'),
        OutcomeReasonCodes.PROPERTY_NOT_FOUND,
      )
    }
    const propertyId = conn.propertyId
    claimSearchSite(db, 'google', project, propertyId)

    const assertRunning = () => requireRunningSync(db, running)
    const accessToken = await gscJobAccessToken(opts, conn, googleClientId, googleClientSecret, assertRunning)
    assertRunning()

    // Determine date range.
    //
    // Ask through TODAY, not through a hard-coded lag boundary. Google's
    // publishing delay varies; pinning the ceiling at `today - 3` meant the
    // sync never requested the day Google had already published, so stored
    // data sat a day behind the Search Console UI forever (measured on
    // canonry.ai: GSC served through 08-10 while Canonry held 08-09). The API
    // returns the days that exist and omits the rest, so asking wide is free.
    //
    // The lag still pads the START, so a `days`-day request yields `days` days
    // of PUBLISHED data rather than `days` minus the delay.
    // Both bounds are dates on GOOGLE's reporting calendar, which is Pacific
    // Time. A UTC date names the following day between 00:00 and 08:00 UTC —
    // exactly when a nightly sync tends to fire — so both bounds would sit a
    // day out for a third of the clock.
    const lagOffset = GSC_DATA_LAG_DAYS
    const endDate = formatIsoDateInTimeZone(new Date().toISOString(), GSC_REPORTING_TIME_ZONE)
    // Reach back at least to the last day collected. Days skipped while disconnected
    // or failing would stay empty for good, and read as days without traffic.
    const last = db.select().from(gscDataWatermarks).where(eq(gscDataWatermarks.projectId, projectId)).get()
    // A quiet site has no rows for days the last sync asked about, though Google had
    // published those up to `lagOffset` days before that sync ran.
    const collectedBy = (sync: typeof gscDataWatermarks.$inferSelect) => {
      const asked = sync.syncedThroughDate ?? sync.dataThroughDate
      const published = isoDateDaysBeforeInTimeZone(sync.updatedAt, lagOffset, GSC_REPORTING_TIME_ZONE)
      const quietThrough = asked < published ? asked : published
      return quietThrough > sync.dataThroughDate ? quietThrough : sync.dataThroughDate
    }
    // Without a watermark no sync has stored all three reports, so start over from the first stored
    // day. A site whose queries Google withholds has it in the daily totals only.
    const firstStoredDay = (table: typeof gscSearchData | typeof gscDailyTotals) =>
      db.select({ date: min(table.date) }).from(table).where(eq(table.projectId, projectId)).get()?.date ?? endDate
    const collectedThrough = last
      ? collectedBy(last)
      : [firstStoredDay(gscSearchData), firstStoredDay(gscDailyTotals)].sort()[0]!
    const daysSinceCollected = inclusiveDayCount(collectedThrough, endDate) ?? 0
    const requestedDays = opts.days && opts.days > 0 ? Math.trunc(opts.days) : DEFAULT_SYNC_DAYS
    const days = opts.full ? MAX_SYNC_DAYS : Math.min(MAX_SYNC_DAYS, Math.max(requestedDays, daysSinceCollected))
    const startDate = shiftIsoCalendarDate(endDate, -(days + lagOffset))
    // A report over the row limit fails whole. Collect a longer range in slices no
    // longer than a usual sync, or than the shorter one asked for, so a site that
    // syncs day to day can always catch up.
    const sliceDays = Math.min(requestedDays, DEFAULT_SYNC_DAYS) + lagOffset + 1
    const sliceEnds = Array.from({ length: Math.ceil((days + lagOffset + 1) / sliceDays) }, (_, index) => shiftIsoCalendarDate(endDate, -index * sliceDays))
    // Go on from the last day collected to today, then back from it. Wherever a sync
    // stops, the stored days have no hole, which would read as days without traffic.
    const forward = sliceEnds.filter(to => to >= collectedThrough).reverse()
    // One timestamp for every slice's daily totals and the watermark: readers tell
    // by it which days a single sync covered.
    const syncedAt = new Date().toISOString()
    const batchSize = 400
    const pages = new Set<string>()
    let searchRows = 0
    let dailyTotals = 0
    let queryTotals = 0
    let dataThroughDate: string | null = null
    let askedThrough = ''

    log.info('fetch.start', { runId, projectId, propertyId, startDate, endDate, sliceDays })
    for (const to of [...forward, ...sliceEnds.slice(forward.length)]) {
      const sliceStart = shiftIsoCalendarDate(to, 1 - sliceDays)
      const from = sliceStart > startDate ? sliceStart : startDate
      if (to > askedThrough) askedThrough = to
      /** One report for this slice, by query, page, country, device and date unless told otherwise. */
      const fetchReport = (dimensions?: string[]) => {
        assertRunning()
        return fetchSearchAnalytics(accessToken, propertyId, { startDate: from, endDate: to, dimensions, beforeRequest: assertRunning })
      }

      const rows = await fetchReport()
      log.info('fetch.complete', { runId, projectId, from, to, rowCount: rows.length })

      // Atomically replace rows for this project in the same date range using
      // batched multi-row inserts inside a single transaction (keeps each batch
      // well below SQLITE_MAX_VARIABLE_NUMBER: 400 rows × 13 cols = 5,200 vars).
      const insertNow = new Date().toISOString()
      db.transaction((tx) => {
        requireRunningSync(tx, running)
        tx.delete(gscSearchData)
          .where(
            and(
              eq(gscSearchData.projectId, projectId),
              sql`${gscSearchData.date} >= ${from}`,
              sql`${gscSearchData.date} <= ${to}`,
            ),
          )
          .run()

        for (let i = 0; i < rows.length; i += batchSize) {
          const batch = rows.slice(i, i + batchSize).map((row) => {
            // keys order matches dimensions: query, page, country, device, date
            const [query, page, country, device, date] = row.keys
            return {
              id: crypto.randomUUID(),
              projectId,
              syncRunId: runId,
              date: date ?? '',
              query: query ?? '',
              page: page ?? '',
              country: country ?? null,
              device: device ?? null,
              clicks: row.clicks,
              impressions: row.impressions,
              ctr: String(row.ctr),
              position: String(row.position),
              createdAt: insertNow,
            }
          })
          if (batch.length > 0) {
            tx.insert(gscSearchData).values(batch).run()
          }
        }
      }, { behavior: 'immediate' })

      // Property-level daily totals (no query/page dimensions). Summing the
      // dimensioned rows above does NOT equal Google's property total: the `page`
      // dimension over-counts impressions and the dropped anonymized rare queries
      // under-count clicks. Fetch the un-dimensioned daily figure so the headline
      // totals + daily trend match the GSC UI.
      const totalRows = await fetchReport(['date'])

      const observedThrough = totalRows
        .map((row) => row.keys[0] ?? '')
        .filter((date) => date !== '')
        .reduce<string | null>((max, date) => (max === null || date > max ? date : max), null)
      db.transaction((tx) => {
        requireRunningSync(tx, running)
        tx.delete(gscDailyTotals)
          .where(
            and(
              eq(gscDailyTotals.projectId, projectId),
              sql`${gscDailyTotals.date} >= ${from}`,
              sql`${gscDailyTotals.date} <= ${to}`,
            ),
          )
          .run()

        for (let i = 0; i < totalRows.length; i += batchSize) {
          const batch = totalRows.slice(i, i + batchSize).map((row) => {
            const [date] = row.keys
            return {
              id: crypto.randomUUID(),
              projectId,
              date: date ?? '',
              clicks: row.clicks,
              impressions: row.impressions,
              position: String(row.position),
              createdAt: syncedAt,
            }
          })
          if (batch.length > 0) {
            tx.insert(gscDailyTotals).values(batch).run()
          }
        }
      }, { behavior: 'immediate' })

      log.info('daily-totals.complete', {
        runId, projectId, rowCount: totalRows.length, observedThrough, syncedThrough: to,
      })

      // Per-query daily totals (no `page` dimension). Same reason as above,
      // applied one level down: summing `gsc_search_data` by query multiplies
      // impressions by how many of the site's pages ranked on the same SERP.
      // That error is ~0% for a query with one ranking page and ~500% for
      // brand+category terms where several rank together, so it reorders a
      // top-queries table rather than merely inflating it. Google deduplicates
      // when `page` is absent, and also returns its own per-query `position`.
      const queryTotalRows = await fetchReport(['date', 'query'])

      const queryTotalsNow = new Date().toISOString()
      const validQueryTotals = queryTotalRows
        .map((row) => {
          // keys order matches dimensions: date, query
          const [date, query] = row.keys
          if (!date || !query) return null
          return {
            id: crypto.randomUUID(),
            projectId,
            date,
            query,
            clicks: row.clicks,
            impressions: row.impressions,
            position: String(row.position),
            syncedAt: queryTotalsNow,
            syncRunId: runId,
            createdAt: queryTotalsNow,
          }
        })
        .filter((row): row is NonNullable<typeof row> => row !== null)

      dataThroughDate = db.transaction((tx) => {
        requireRunningSync(tx, running)
        tx.delete(gscQueryDailyTotals)
          .where(
            and(
              eq(gscQueryDailyTotals.projectId, projectId),
              sql`${gscQueryDailyTotals.date} >= ${from}`,
              sql`${gscQueryDailyTotals.date} <= ${to}`,
            ),
          )
          .run()

        for (let i = 0; i < validQueryTotals.length; i += batchSize) {
          tx.insert(gscQueryDailyTotals).values(validQueryTotals.slice(i, i + batchSize)).run()
        }

        // Advance the monotonic data watermark, now that all three reports have
        // this slice. The next sync starts from it, so advancing any earlier would
        // leave a hole in the report that failed.
        //
        // The furthest date this sync SAW, never lower than what a previous sync
        // already recorded. Search Analytics omits zero-data days, so the observed
        // max walks backward across a quiet stretch; letting the anchor follow it
        // would slide every window into the past and move its totals. Monotonic is
        // the property that makes this usable as a frontier at all.
        //
        // `syncedThroughDate` records how far this sync ASKED, so the gap between the two
        // is attributable rather than mysterious. A sync that stops halfway can move it back:
        // `report.daily-data` counts days up to it as asked about by this very sync.
        const existing = tx.select().from(gscDataWatermarks)
          .where(eq(gscDataWatermarks.projectId, projectId)).get()
        const nextThrough = [existing?.dataThroughDate ?? null, observedThrough]
          .filter((d): d is string => d !== null)
          .reduce<string | null>((max, d) => (max === null || d > max ? d : max), null)
        if (nextThrough !== null) {
          const watermark = { dataThroughDate: nextThrough, syncedThroughDate: askedThrough, updatedAt: syncedAt }
          tx.insert(gscDataWatermarks).values({ projectId, ...watermark })
            .onConflictDoUpdate({ target: gscDataWatermarks.projectId, set: watermark }).run()
        }
        return nextThrough
      }, { behavior: 'immediate' })

      log.info('query-totals.complete', { runId, projectId, rowCount: queryTotalRows.length })

      searchRows += rows.length
      dailyTotals += totalRows.length
      queryTotals += validQueryTotals.length
      for (const row of rows) pages.add(row.keys[1] ?? '')
    }

    // Two extras ride along with the sync, so nothing has to ask Google live to
    // show them. A failure of either keeps what an earlier sync stored and does
    // not fail this one: the search data above is already saved.
    let generativeAiDays: number | null = null
    try {
      generativeAiDays = await syncGscAiDailyTotals(db, projectId, runId, accessToken, propertyId, endDate, dataThroughDate)
      log.info('ai-daily-totals.complete', { runId, projectId, rowCount: generativeAiDays })
    } catch (err) {
      if (err instanceof SyncRunStopped) return syncStopped(reportOutcome)
      log.warn('ai-daily-totals.failed', { runId, projectId, error: describeError(err) })
    }

    let sitemapsStored: number | null = null
    try {
      const stored = await syncGscSitemaps(db, projectId, runId, accessToken, propertyId)
      sitemapsStored = stored.sitemaps
      log.info('sitemaps.complete', { runId, projectId, ...stored })
    } catch (err) {
      if (err instanceof SyncRunStopped) return syncStopped(reportOutcome)
      log.warn('sitemaps.failed', { runId, projectId, error: describeError(err) })
    }

    // URL inspection deliberately does NOT happen here.
    //
    // Each call to Google's URL Inspection API costs ~7.1s (≈6.3s of Google's
    // own latency for a live index lookup, plus the ~1.1s pacing the API's
    // 1 req/sec soft limit requires) and one unit of a 2000/property/day quota.
    // Inspecting inline made the run scale with the site: measured at 240.9s of
    // a 241.9s sync for 31 URLs — 99.6% of the run — while the search-analytics
    // work above finished in 1.07s. The dashboard polls this run for 120s, so
    // every sync on a site with more than ~17 indexed pages timed out, silently,
    // and showed pre-sync numbers.
    //
    // Coverage is instead owned by `inspect-sitemap`, which the server already
    // chains off a successful sync via `maybeRefreshGscCoverage`. That walks the
    // whole sitemap rather than the top 50 by clicks, so it is both more complete
    // and no longer duplicated — the two loops previously re-inspected 33 of the
    // same URLs per cycle, spending quota to confirm what search analytics had
    // already reported for free.

    // Single writer — see gsc-coverage-snapshot.ts. `inspect-sitemap` chains
    // off this run and rewrites the same row, so both must compute it the same
    // way or the chained run silently overwrites what this one derived.
    // Mark run as completed, with what it stored: the run is the only place a
    // caller (`GET /runs/:id`, `canonry_gsc_sync`) can read that from.
    const syncSummary: GscSyncSummary = {
      type: 'gsc',
      days,
      startDate,
      endDate,
      searchRows,
      dailyTotals,
      queryTotals,
      generativeAiDays,
      sitemaps: sitemapsStored,
      dataThroughDate,
    }
    const coverage = db.transaction((tx) => {
      const finished = tx.update(runs)
        .set({ status: RunStatuses.completed, finishedAt: new Date().toISOString(), syncSummary })
        .where(running).run()
      if (finished.changes !== 1) return null
      return writeCoverageSnapshot(tx, projectId, runId)
    })
    if (coverage === null) return syncStopped(reportOutcome)

    log.info('sync.completed', { runId, projectId, searchDataRows: searchRows, indexed: coverage.indexed, notIndexed: coverage.notIndexed, unknown: coverage.unknown, verifiedByInspection: coverage.verifiedByInspection })
    const counts = { rows: searchRows, urls: pages.size }
    reportOutcome(searchRows === 0
      ? { status: OutcomeStatuses.skipped, reasonCode: OutcomeReasonCodes.NO_DATA, counts }
      : { status: OutcomeStatuses.succeeded, counts })
    return true
  } catch (err) {
    if (err instanceof SyncRunStopped) return syncStopped(reportOutcome)
    const errorMsg = describeGoogleFailure(err, 'gsc', reconnectFrom)
    const finished = db.update(runs)
      .set({ status: RunStatuses.failed, error: errorMsg, finishedAt: new Date().toISOString() })
      .where(running).run()
    if (finished.changes !== 1) return syncStopped(reportOutcome)

    log.error('sync.failed', { runId, projectId, error: errorMsg })
    reportOutcome({ status: OutcomeStatuses.failed, ...googleRunFailure(err) })
    throw err
  }
}
