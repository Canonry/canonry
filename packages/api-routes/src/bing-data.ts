import crypto from 'node:crypto'
import { and, asc, count, desc, eq, gt, gte, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import {
  bingCrawlStats,
  bingInboundLinks,
  bingLinkedPages,
  bingLinkSyncs,
  bingKeywordDemand,
  bingPageStats,
  bingQueryStats,
  bingSiteSnapshots,
  bingSitemaps,
  bingTrafficDaily,
  queries,
  runs,
} from '@canonry/canonry-db'
import {
  parseDecimalInteger,
  RatioUnits,
  RunKinds,
  RunStatuses,
  bingLinkStatusSchema,
  bingSiteSnapshotKindSchema,
  calendarDateRange,
  isCalendarDate,
  escapeLikePattern,
  linearTrend,
  normalizeQueryText,
  providerError,
  providerRateLimited,
  roundRatio,
  validationError,
  type BingCrawlStatsResponseDto,
  type BingFetchedUrlsResponseDto,
  type BingKeywordDemandResponseDto,
  type BingKeywordResearchResponseDto,
  type BingLinkHistoryDto,
  type BingLinksResponseDto,
  type BingPageQueriesResponseDto,
  type BingPageTotalsResponseDto,
  type BingQueryHistoryResponseDto,
  type BingQueryPagesResponseDto,
  type BingQueryTotalsResponseDto,
  type BingSearchComparisonDto,
  type BingSearchTotalsDto,
  type BingSiteResponseDto,
  type BingSubmitSitemapResponseDto,
  type BingSitemapsResponseDto,
  type BingStatsRowDto,
  type BingTrafficResponseDto,
  type BingUrlChildrenResponseDto,
  type BingUrlTrafficResponseDto,
  type BingWeeklyTotalsRowDto,
} from '@canonry/canonry-contracts'
import {
  BingApiError,
  bingDateToDay,
  bingPositionOrNull,
  bingKeywordMarket,
  getChildrenUrlInfo,
  getChildrenUrlTrafficInfo,
  getFetchedUrlDetails,
  getFetchedUrls,
  getKeyword,
  getKeywordHistory,
  getLinkCounts,
  getPageQueryStats,
  getQueryPageDetailStats,
  getQueryPageStats,
  getQueryTrafficStats,
  getRelatedKeywords,
  getUrlLinks,
  getUrlTrafficInfo,
  parseBingDate,
  submitFeed,
  BingErrorCodes,
  type BingCredential,
  type BingQueryStats,
} from '@canonry/canonry-integration-bing'
import type { BingProject } from './bing.js'
import { assertForwardRange } from './google.js'
import { computeGscPeriodComparison } from './gsc-period-comparison.js'
import { resolveProject, syncRunTrigger, type ScheduledSyncClaim } from './helpers.js'

/** Default span of a stored read with no explicit dates, anchored at the newest stored day. */
export const BING_DEFAULT_WINDOW_DAYS = 28
const MAX_WINDOW_DAYS = 3660
const DEFAULT_LIST_LIMIT = 100
const MAX_LIST_LIMIT = 5000

export interface BingSiteAccess {
  credential: BingCredential
  siteUrl: string
}

export interface BingDataRoutesOptions {
  claimScheduledSync?: ScheduledSyncClaim
  onSyncRequested?: (runId: string, projectId: string) => void
  /** Resolves the project's Bing credential and selected site, or throws the usual "connect first" errors. */
  requireSite: (project: BingProject) => BingSiteAccess
  /** `requireSite` for a call that submits something. Refuses the read-only sign-in; `action` names what was refused. */
  requireWritableSite: (project: BingProject, action: string) => BingSiteAccess
  /** Resolves just the credential (keyword research needs no site). */
  requireCredential: (project: BingProject) => BingCredential
}

function shiftDay(day: string, deltaDays: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + deltaDays)
  return d.toISOString().slice(0, 10)
}

function parseDays(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback
  const n = parseDecimalInteger(raw)
  if (n === null || n < 1 || n > MAX_WINDOW_DAYS) {
    throw validationError(`"days" must be an integer from 1 to ${MAX_WINDOW_DAYS}`)
  }
  return n
}

function parseLimit(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_LIST_LIMIT
  const n = parseDecimalInteger(raw)
  if (n === null || n < 1) throw validationError('"limit" must be a positive integer')
  return Math.min(n, MAX_LIST_LIMIT)
}

function parseOffset(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 0
  const n = parseDecimalInteger(raw)
  if (n === null || n < 0) throw validationError('"offset" must be a non-negative integer')
  return n
}

function parsePage(raw: string | undefined): number {
  if (raw === undefined || raw === '') return 0
  const n = parseDecimalInteger(raw)
  if (n === null || n < 0 || n > 65535) throw validationError('"page" must be an integer from 0 to 65535')
  return n
}

function requireText(value: string | undefined, name: string): string {
  const trimmed = value?.trim()
  if (!trimmed) throw validationError(`"${name}" is required`)
  return trimmed
}

function requireHttpUrl(value: string | undefined, name: string): string {
  const raw = requireText(value, name)
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('not http')
  } catch {
    throw validationError(`"${name}" must be an http(s) URL`)
  }
  return raw
}

const BING_WINDOW_DAYS: Readonly<Record<string, number | null>> = { '7d': 7, '30d': 30, '90d': 90, all: null }

/**
 * Resolve a stored read's window. Explicit `startDate` wins; then `window`
 * (`7d`, `30d`, `90d`, `all`), then `days` (default 28). A relative window
 * ends at `endDate`, or at the newest stored day so a lagging Bing feed does
 * not read as a run of zeros. `window=all` has no start.
 */
export function resolveBingWindow(
  query: { startDate?: string; endDate?: string; days?: string; window?: string },
  latest: string | null,
  defaultDays = BING_DEFAULT_WINDOW_DAYS,
): { startDate: string | null; endDate: string | null } {
  assertForwardRange(query.startDate, query.endDate)
  if (query.window !== undefined && query.window !== '') {
    if (!(query.window in BING_WINDOW_DAYS)) throw validationError('"window" must be 7d, 30d, 90d or all')
    if (query.startDate || (query.days !== undefined && query.days !== '')) {
      throw validationError('"window" cannot be combined with "startDate" or "days"')
    }
  }
  if (query.startDate) return { startDate: query.startDate, endDate: query.endDate ?? null }
  const anchor = query.endDate ?? latest
  if (query.window !== undefined && query.window !== '') {
    const windowDays = BING_WINDOW_DAYS[query.window] ?? null
    if (!anchor) return { startDate: null, endDate: null }
    return { startDate: windowDays === null ? null : shiftDay(anchor, -(windowDays - 1)), endDate: anchor }
  }
  const days = parseDays(query.days, defaultDays)
  if (!anchor) return { startDate: null, endDate: null }
  return { startDate: shiftDay(anchor, -(days - 1)), endDate: anchor }
}

/** Calendar days from `startDate` to `endDate`, both included. */
function spanDays(startDate: string, endDate: string): number {
  return Math.round((Date.parse(`${endDate}T00:00:00Z`) - Date.parse(`${startDate}T00:00:00Z`)) / 86_400_000) + 1
}

function ctrOf(clicks: number, impressions: number): number {
  return impressions > 0 ? clicks / impressions : 0
}

function round(value: number | null): number | null {
  return value === null ? null : Math.round(value * 100) / 100
}

/** Map a Bing failure on a live call to an API error that says what happened upstream. */
function bingReadError(credential: BingCredential, err: unknown, what: string, verb = 'read'): unknown {
  if (!(err instanceof BingApiError)) return err
  const isKey = typeof credential === 'string'
  // A throttle passes, so it is PROVIDER_ERROR (exit 2), as on request-indexing.
  if (err.isThrottle || err.status === 429) {
    return providerRateLimited(
      `Bing is throttling the account ${isKey ? 'this key belongs to' : 'that signed in'}, so it did not ${verb} ${what}. Try again later.`,
      { detail: err.message },
    )
  }
  if (err.bingErrorCode === BingErrorCodes.NotAuthorized) {
    return providerError(`Bing refused to ${verb} ${what}: ${isKey ? 'this API key' : 'the account that signed in'} is not allowed to (owner-only).`, { bingErrorCode: BingErrorCodes.NotAuthorized })
  }
  if (err.status === 400 && err.bingErrorCode === null) {
    // Our own pre-flight validation (empty query, bad URL) also raises BingApiError 400.
    return validationError(err.message)
  }
  return providerError(`Bing could not ${verb} ${what}: ${err.message}`, { bingErrorCode: err.bingErrorCode, httpStatus: err.status })
}

async function liveRead<T>(credential: BingCredential, what: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (err) {
    throw bingReadError(credential, err, what)
  }
}

function statsRows(rows: readonly BingQueryStats[]): BingStatsRowDto[] {
  return rows
    .map((row) => ({
      date: bingDateToDay(row.Date),
      key: row.Query,
      clicks: Math.max(0, row.Clicks ?? 0),
      impressions: Math.max(0, row.Impressions ?? 0),
      ctr: ctrOf(row.Clicks ?? 0, row.Impressions ?? 0),
      avgImpressionPosition: bingPositionOrNull(row.AvgImpressionPosition),
      avgClickPosition: bingPositionOrNull(row.AvgClickPosition),
    }))
    .sort((a, b) => (b.date ?? '').localeCompare(a.date ?? '') || b.clicks - a.clicks || b.impressions - a.impressions)
}

type WeeklyTable = typeof bingQueryStats | typeof bingPageStats

/** Weekly-stat aggregates shared by `/bing/queries` and `/bing/pages`. */
function weeklyAggregates(table: WeeklyTable) {
  // Positions are weighted by impressions (or clicks), with a floor of 1 so a
  // row Bing positioned but counted zero for still contributes.
  return {
    clicks: sql<number>`COALESCE(SUM(${table.clicks}), 0)`,
    impressions: sql<number>`COALESCE(SUM(${table.impressions}), 0)`,
    avgImpressionPosition: sql<number | null>`SUM(${table.avgImpressionPosition} * MAX(${table.impressions}, 1)) / SUM(CASE WHEN ${table.avgImpressionPosition} IS NOT NULL THEN MAX(${table.impressions}, 1) END)`,
    avgClickPosition: sql<number | null>`SUM(${table.avgClickPosition} * MAX(${table.clicks}, 1)) / SUM(CASE WHEN ${table.avgClickPosition} IS NOT NULL THEN MAX(${table.clicks}, 1) END)`,
    weeks: sql<number>`COUNT(DISTINCT ${table.date})`,
  }
}

function totalsShape(row: { clicks: number; impressions: number; avgImpressionPosition: number | null; avgClickPosition: number | null; weeks: number }) {
  return {
    clicks: Number(row.clicks),
    impressions: Number(row.impressions),
    ctr: ctrOf(Number(row.clicks), Number(row.impressions)),
    avgImpressionPosition: round(row.avgImpressionPosition === null ? null : Number(row.avgImpressionPosition)),
    avgClickPosition: round(row.avgClickPosition === null ? null : Number(row.avgClickPosition)),
    weeks: Number(row.weeks),
  }
}

export async function bingDataRoutes(app: FastifyInstance, opts: BingDataRoutesOptions) {
  // POST /projects/:name/bing/sync
  app.post<{ Params: { name: string } }>('/projects/:name/bing/sync', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    // Refuse before writing a run row, like the GSC sync: a project with no
    // Bing site would otherwise collect a failed run every scheduled refresh.
    opts.requireSite(project)

    const runId = crypto.randomUUID()
    app.db.insert(runs).values({
      id: runId,
      projectId: project.id,
      kind: RunKinds['bing-sync'],
      status: RunStatuses.queued,
      trigger: syncRunTrigger(opts.claimScheduledSync, project.name, RunKinds['bing-sync']),
      createdAt: new Date().toISOString(),
    }).run()
    opts.onSyncRequested?.(runId, project.id)
    return app.db.select().from(runs).where(eq(runs.id, runId)).get()
  })

  // POST /projects/:name/bing/sitemaps
  //
  // Ask Bing to read a sitemap: a new one joins the site's list once Bing has
  // read it, a listed one is read again. Bing answers `{"d":null}` either way.
  app.post<{ Params: { name: string }; Body: { sitemapUrl?: string } }>('/projects/:name/bing/sitemaps', async (request): Promise<BingSubmitSitemapResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const sitemapUrl = requireHttpUrl(request.body?.sitemapUrl, 'sitemapUrl')
    const { credential, siteUrl } = opts.requireWritableSite(project, 'submit sitemaps')
    try {
      await submitFeed(credential, siteUrl, sitemapUrl)
    } catch (err) {
      throw bingReadError(credential, err, 'the sitemap', 'accept')
    }
    return { sitemapUrl, accepted: true }
  })

  // GET /projects/:name/bing/traffic
  app.get<{
    Params: { name: string }
    Querystring: { startDate?: string; endDate?: string; days?: string; window?: string }
  }>('/projects/:name/bing/traffic', async (request): Promise<BingTrafficResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const bounds = app.db
      .select({ latest: sql<string | null>`MAX(${bingTrafficDaily.date})`, earliest: sql<string | null>`MIN(${bingTrafficDaily.date})` })
      .from(bingTrafficDaily)
      .where(eq(bingTrafficDaily.projectId, project.id))
      .get()
    const latest = bounds?.latest ?? null
    const earliest = bounds?.earliest ?? null
    const window = resolveBingWindow(request.query, latest)
    // The comparison reaches one window back when the stored days cover it, so
    // fetch from there; the response itself reports the window only.
    const priorStart = window.startDate && window.endDate
      ? shiftDay(window.startDate, -spanDays(window.startDate, window.endDate))
      : null
    const priorWindowIsSynced = priorStart !== null && earliest !== null && earliest <= priorStart
    const fetchStart = priorWindowIsSynced ? priorStart : window.startDate
    const conditions: SQL[] = [eq(bingTrafficDaily.projectId, project.id)]
    if (fetchStart) conditions.push(gte(bingTrafficDaily.date, fetchStart))
    if (window.endDate) conditions.push(lte(bingTrafficDaily.date, window.endDate))
    const fetched = latest === null && !request.query.startDate
      ? []
      : app.db.select().from(bingTrafficDaily).where(and(...conditions)).orderBy(asc(bingTrafficDaily.date)).all()
    const rows = window.startDate ? fetched.filter((row) => row.date >= window.startDate!) : fetched
    const clicks = rows.reduce((sum, row) => sum + row.clicks, 0)
    const impressions = rows.reduce((sum, row) => sum + row.impressions, 0)

    // Bing omits days with no traffic, so fit over the calendar: a missing day
    // inside the stored range is a zero day, not a gap to close up. Days before
    // the first stored day were never synced, so the span starts no earlier.
    const byDate = new Map(rows.map((row) => [row.date, row]))
    const syncedStart = window.startDate && earliest && window.startDate > earliest ? window.startDate : (earliest ?? window.startDate)
    const denseDates = rows.length === 0 ? [] : calendarDateRange(syncedStart ?? rows[0]!.date, window.endDate ?? rows[rows.length - 1]!.date)
    const dense = (pick: (row: { clicks: number; impressions: number }) => number | null) =>
      denseDates.map((date) => pick(byDate.get(date) ?? { clicks: 0, impressions: 0 }))

    // A window that ends after the newest stored day would count unsynced days as zeroes.
    const endsWithinData = latest !== null && window.endDate !== null && window.endDate <= latest
    const comparisonRows = fetched.map((row) => ({ date: row.date, clicks: row.clicks, impressions: row.impressions, position: null, fromPropertyTotals: true }))
    const periodComparison = !endsWithinData || rows.length === 0
      ? null
      : priorWindowIsSynced
        ? computeGscPeriodComparison(comparisonRows, { startDate: priorStart, endDate: window.endDate!, basis: 'prior-window' })
        : computeGscPeriodComparison(comparisonRows, { startDate: syncedStart ?? rows[0]!.date, endDate: window.endDate!, basis: 'split-window' })

    return {
      rows: rows.map((row) => ({ date: row.date, clicks: row.clicks, impressions: row.impressions, ctr: ctrOf(row.clicks, row.impressions) })),
      totals: { clicks, impressions, ctr: ctrOf(clicks, impressions) },
      window,
      latestAvailableDate: latest,
      earliestAvailableDate: earliest,
      trends: {
        clicks: linearTrend(dense((row) => row.clicks)),
        impressions: linearTrend(dense((row) => row.impressions)),
        ctr: linearTrend(dense((row) => (row.impressions > 0 ? row.clicks / row.impressions : null))),
      },
      periodComparison,
    }
  })

  function weeklyList<K extends 'query' | 'page'>(
    table: WeeklyTable,
    keyColumn: typeof bingQueryStats.query | typeof bingPageStats.page,
    projectId: string,
    query: { startDate?: string; endDate?: string; days?: string; window?: string; search?: string; match?: string; groupBy?: string; limit?: string; offset?: string },
    keyGroup: K,
  ): {
    groupBy: K | 'week'
    keyed: Array<{ key: string } & ReturnType<typeof totalsShape>>
    weekly: BingWeeklyTotalsRowDto[]
    totalMatching: number
    truncated: boolean
    window: { startDate: string | null; endDate: string | null }
    latestAvailableDate: string | null
    totals: BingSearchTotalsDto | null
    comparison: BingSearchComparisonDto | null
  } {
    const bounds = app.db
      .select({ latest: sql<string | null>`MAX(${table.date})`, earliest: sql<string | null>`MIN(${table.date})` })
      .from(table)
      .where(eq(table.projectId, projectId))
      .get()
    const latest = bounds?.latest ?? null
    const window = resolveBingWindow(query, latest)
    const groupBy = query.groupBy ?? keyGroup
    if (groupBy !== keyGroup && groupBy !== 'week') {
      throw validationError(`"groupBy" must be ${keyGroup} or week`)
    }
    const match = query.match ?? 'contains'
    if (match !== 'contains' && match !== 'exact') throw validationError('"match" must be contains or exact')
    const search = query.search?.trim()
    const filters: SQL[] = [eq(table.projectId, projectId)]
    if (search) {
      filters.push(match === 'exact'
        ? eq(keyColumn, search)
        : sql`${keyColumn} LIKE ${'%' + escapeLikePattern(search) + '%'} ESCAPE '\\'`)
    }
    const between = (startDate: string | null, endDate: string | null) => {
      const conditions = [...filters]
      if (startDate) conditions.push(gte(table.date, startDate))
      if (endDate) conditions.push(lte(table.date, endDate))
      return and(...conditions)
    }
    const where = between(window.startDate, window.endDate)
    const empty = latest === null && !query.startDate
    const sumOver = (condition: SQL | undefined) => totalsShape(
      app.db.select(weeklyAggregates(table)).from(table).where(condition).get()
        ?? { clicks: 0, impressions: 0, avgImpressionPosition: null, avgClickPosition: null, weeks: 0 },
    )
    const windowTotals = empty ? null : sumOver(where)
    const totals = windowTotals && windowTotals.weeks > 0 ? windowTotals : null

    // The prior window only counts when stored weeks reach back to it. A week
    // is dated by one day, so one dated up to six days after the prior
    // window's first day still falls inside it.
    let comparison: BingSearchComparisonDto | null = null
    if (totals && window.startDate && window.endDate && bounds?.earliest) {
      const days = spanDays(window.startDate, window.endDate)
      const priorStart = shiftDay(window.startDate, -days)
      if (bounds.earliest <= shiftDay(priorStart, 6)) {
        const prior = sumOver(between(priorStart, shiftDay(window.startDate, -1)))
        comparison = {
          days,
          prior,
          difference: {
            clicks: totals.clicks - prior.clicks,
            impressions: totals.impressions - prior.impressions,
            ctr: roundRatio(totals.ctr - prior.ctr, RatioUnits.fraction),
            avgImpressionPosition: totals.avgImpressionPosition !== null && prior.avgImpressionPosition !== null
              ? round(totals.avgImpressionPosition - prior.avgImpressionPosition)
              : null,
          },
        }
      }
    }

    if (groupBy === 'week') {
      const weekly: BingWeeklyTotalsRowDto[] = empty
        ? []
        : app.db
          .select({ date: table.date, ...weeklyAggregates(table) })
          .from(table)
          .where(where)
          .groupBy(table.date)
          .orderBy(asc(table.date))
          .all()
          .map((row) => ({ date: row.date, ...totalsShape(row) }))
      return { groupBy: 'week', keyed: [], weekly, totalMatching: weekly.length, truncated: false, window, latestAvailableDate: latest, totals, comparison }
    }

    const limit = parseLimit(query.limit)
    const offset = parseOffset(query.offset)
    const aggregates = weeklyAggregates(table)
    const keyed = empty
      ? []
      : app.db
        .select({ key: keyColumn, ...aggregates })
        .from(table)
        .where(where)
        .groupBy(keyColumn)
        .orderBy(desc(aggregates.clicks), desc(aggregates.impressions), asc(keyColumn))
        .limit(limit)
        .offset(offset)
        .all()
        .map((row) => ({ key: row.key, ...totalsShape(row) }))
    const totalMatching = empty
      ? 0
      : Number(app.db.select({ total: sql<number>`COUNT(DISTINCT ${keyColumn})` }).from(table).where(where).get()?.total ?? 0)
    return { groupBy: keyGroup, keyed, weekly: [], totalMatching, truncated: offset + keyed.length < totalMatching, window, latestAvailableDate: latest, totals, comparison }
  }

  // GET /projects/:name/bing/queries
  app.get<{
    Params: { name: string }
    Querystring: { startDate?: string; endDate?: string; days?: string; window?: string; query?: string; match?: string; groupBy?: string; limit?: string; offset?: string }
  }>('/projects/:name/bing/queries', async (request): Promise<BingQueryTotalsResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const result = weeklyList(bingQueryStats, bingQueryStats.query, project.id, { ...request.query, search: request.query.query }, 'query')
    return {
      groupBy: result.groupBy,
      rows: result.keyed.map(({ key, ...rest }) => ({ query: key, ...rest })),
      weekly: result.weekly,
      totalMatching: result.totalMatching,
      truncated: result.truncated,
      window: result.window,
      latestAvailableDate: result.latestAvailableDate,
      totals: result.totals,
      comparison: result.comparison,
    }
  })

  // GET /projects/:name/bing/pages
  app.get<{
    Params: { name: string }
    Querystring: { startDate?: string; endDate?: string; days?: string; window?: string; page?: string; match?: string; groupBy?: string; limit?: string; offset?: string }
  }>('/projects/:name/bing/pages', async (request): Promise<BingPageTotalsResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const result = weeklyList(bingPageStats, bingPageStats.page, project.id, { ...request.query, search: request.query.page }, 'page')
    return {
      groupBy: result.groupBy,
      rows: result.keyed.map(({ key, ...rest }) => ({ page: key, ...rest })),
      weekly: result.weekly,
      totalMatching: result.totalMatching,
      truncated: result.truncated,
      window: result.window,
      latestAvailableDate: result.latestAvailableDate,
      totals: result.totals,
      comparison: result.comparison,
    }
  })

  // GET /projects/:name/bing/crawl-stats
  app.get<{
    Params: { name: string }
    Querystring: { startDate?: string; endDate?: string; days?: string }
  }>('/projects/:name/bing/crawl-stats', async (request): Promise<BingCrawlStatsResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const latest = app.db.select({ latest: sql<string | null>`MAX(${bingCrawlStats.date})` }).from(bingCrawlStats).where(eq(bingCrawlStats.projectId, project.id)).get()?.latest ?? null
    const window = resolveBingWindow(request.query, latest)
    const conditions: SQL[] = [eq(bingCrawlStats.projectId, project.id)]
    if (window.startDate) conditions.push(gte(bingCrawlStats.date, window.startDate))
    if (window.endDate) conditions.push(lte(bingCrawlStats.date, window.endDate))
    const rows = latest === null && !request.query.startDate
      ? []
      : app.db.select().from(bingCrawlStats).where(and(...conditions)).orderBy(desc(bingCrawlStats.date)).all()
    return {
      rows: rows.map(({ id: _id, projectId: _projectId, syncRunId: _syncRunId, syncedAt: _syncedAt, ...day }) => day),
      window,
      latestAvailableDate: latest,
    }
  })

  // GET /projects/:name/bing/sitemaps
  app.get<{ Params: { name: string } }>('/projects/:name/bing/sitemaps', async (request): Promise<BingSitemapsResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const rows = app.db.select().from(bingSitemaps).where(eq(bingSitemaps.projectId, project.id))
      .orderBy(sql`${bingSitemaps.parentUrl} IS NOT NULL`, asc(bingSitemaps.url))
      .all()
    return {
      sitemaps: rows.map((row) => ({
        url: row.url,
        parentUrl: row.parentUrl,
        type: row.type,
        status: row.status,
        urlCount: row.urlCount,
        fileSize: row.fileSize,
        compressed: row.compressed,
        submittedAt: row.submittedAt,
        lastCrawledAt: row.lastCrawledAt,
        syncedAt: row.syncedAt,
      })),
      syncedAt: rows.reduce<string | null>((latest, row) => (latest === null || row.syncedAt > latest ? row.syncedAt : latest), null),
    }
  })

  // GET /projects/:name/bing/site
  app.get<{ Params: { name: string }; Querystring: { kind?: string } }>('/projects/:name/bing/site', async (request): Promise<BingSiteResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const conditions: SQL[] = [eq(bingSiteSnapshots.projectId, project.id)]
    if (request.query.kind) {
      const kind = bingSiteSnapshotKindSchema.safeParse(request.query.kind)
      if (!kind.success) throw validationError(`"kind" must be one of: ${bingSiteSnapshotKindSchema.options.join(', ')}`)
      conditions.push(eq(bingSiteSnapshots.kind, kind.data))
    }
    const order = new Map(bingSiteSnapshotKindSchema.options.map((kind, index) => [kind, index]))
    const rows = app.db.select().from(bingSiteSnapshots).where(and(...conditions)).all()
      .filter((row) => bingSiteSnapshotKindSchema.safeParse(row.kind).success)
      .sort((a, b) => (order.get(a.kind as never) ?? 99) - (order.get(b.kind as never) ?? 99))
    return {
      snapshots: rows.map((row) => ({
        kind: bingSiteSnapshotKindSchema.parse(row.kind),
        status: row.status === 'ok' || row.status === 'unauthorized' ? row.status : 'failed',
        payload: row.payload ?? null,
        error: row.error,
        syncedAt: row.syncedAt,
      })),
      syncedAt: rows.reduce<string | null>((latest, row) => (latest === null || row.syncedAt > latest ? row.syncedAt : latest), null),
    }
  })

  // GET /projects/:name/bing/keyword-demand
  app.get<{ Params: { name: string }; Querystring: { query?: string } }>('/projects/:name/bing/keyword-demand', async (request): Promise<BingKeywordDemandResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const market = bingKeywordMarket(project.country, project.language)
    const marketWhere = and(
      eq(bingKeywordDemand.projectId, project.id),
      eq(bingKeywordDemand.country, market.country),
      eq(bingKeywordDemand.language, market.language),
    )
    const stored = app.db.select().from(bingKeywordDemand).where(marketWhere).orderBy(asc(bingKeywordDemand.date)).all()
    const byQuery = new Map<string, typeof stored>()
    for (const row of stored) {
      const list = byQuery.get(row.query) ?? []
      list.push(row)
      byQuery.set(row.query, list)
    }
    // Every tracked query gets a row, read or not, so a gap is visible.
    const tracked = app.db.select({ query: queries.query }).from(queries).where(eq(queries.projectId, project.id)).orderBy(asc(queries.query)).all()
    const names = [...new Set([...tracked.map((row) => row.query), ...byQuery.keys()])]
    const rows = names.map((name) => {
      const weeks = byQuery.get(name) ?? []
      const newest = weeks.at(-1) ?? null
      return {
        query: name,
        country: market.country,
        language: market.language,
        latestWeek: newest?.date ?? null,
        latestImpressions: newest?.impressions ?? null,
        latestBroadImpressions: newest?.broadImpressions ?? null,
        avgWeeklyImpressions: weeks.length > 0 ? Math.round((weeks.reduce((sum, w) => sum + w.impressions, 0) / weeks.length) * 10) / 10 : null,
        weeks: weeks.length,
        syncedAt: weeks.reduce<string | null>((latest, w) => (latest === null || w.syncedAt > latest ? w.syncedAt : latest), null),
      }
    }).sort((a, b) => (b.avgWeeklyImpressions ?? -1) - (a.avgWeeklyImpressions ?? -1) || a.query.localeCompare(b.query))
    const requested = request.query.query?.trim()
    // Demand is stored under the spelling Bing was asked with. A tracked query
    // answers to any spelling, as an add does, so a text with no rows of its
    // own reads the rows of the tracked query it names.
    const named = requested && !byQuery.has(requested)
      ? tracked.find((row) => normalizeQueryText(row.query) === normalizeQueryText(requested))?.query ?? requested
      : requested
    const history = named
      ? (byQuery.get(named) ?? []).map((week) => ({ date: week.date, impressions: week.impressions, broadImpressions: week.broadImpressions }))
      : []
    return { market, rows, history }
  })

  // ── Live reads ──────────────────────────────────────────────────────────

  // GET /projects/:name/bing/query-pages
  app.get<{ Params: { name: string }; Querystring: { query?: string } }>('/projects/:name/bing/query-pages', async (request): Promise<BingQueryPagesResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const searchQuery = requireText(request.query.query, 'query')
    const site = opts.requireSite(project)
    const rows = await liveRead(site.credential, 'pages for this query', () => getQueryPageStats(site.credential, site.siteUrl, searchQuery))
    return { query: searchQuery, rows: statsRows(rows) }
  })

  // GET /projects/:name/bing/page-queries
  app.get<{ Params: { name: string }; Querystring: { page?: string } }>('/projects/:name/bing/page-queries', async (request): Promise<BingPageQueriesResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const page = requireHttpUrl(request.query.page, 'page')
    const site = opts.requireSite(project)
    const rows = await liveRead(site.credential, 'queries for this page', () => getPageQueryStats(site.credential, site.siteUrl, page))
    return { page, rows: statsRows(rows) }
  })

  // GET /projects/:name/bing/query-history
  app.get<{ Params: { name: string }; Querystring: { query?: string; page?: string } }>('/projects/:name/bing/query-history', async (request): Promise<BingQueryHistoryResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const searchQuery = requireText(request.query.query, 'query')
    const page = request.query.page ? requireHttpUrl(request.query.page, 'page') : null
    const site = opts.requireSite(project)
    if (page) {
      const rows = await liveRead(site.credential, 'this query on this page', () => getQueryPageDetailStats(site.credential, site.siteUrl, searchQuery, page))
      return {
        query: searchQuery,
        page,
        granularity: 'week',
        rows: rows
          .map((row) => ({ date: bingDateToDay(row.Date), clicks: Math.max(0, row.Clicks ?? 0), impressions: Math.max(0, row.Impressions ?? 0), ctr: ctrOf(row.Clicks ?? 0, row.Impressions ?? 0), position: bingPositionOrNull(row.Position) }))
          .sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '')),
      }
    }
    const rows = await liveRead(site.credential, 'this query', () => getQueryTrafficStats(site.credential, site.siteUrl, searchQuery))
    return {
      query: searchQuery,
      page: null,
      granularity: 'day',
      rows: rows
        .map((row) => ({ date: bingDateToDay(row.Date), clicks: Math.max(0, row.Clicks ?? 0), impressions: Math.max(0, row.Impressions ?? 0), ctr: ctrOf(row.Clicks ?? 0, row.Impressions ?? 0), position: null }))
        .sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '')),
    }
  })

  // GET /projects/:name/bing/url-traffic
  app.get<{ Params: { name: string }; Querystring: { url?: string; children?: string; page?: string } }>('/projects/:name/bing/url-traffic', async (request): Promise<BingUrlTrafficResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const url = requireHttpUrl(request.query.url, 'url')
    const page = parsePage(request.query.page)
    const withChildren = request.query.children === 'true' || request.query.children === '1'
    const site = opts.requireSite(project)
    const info = await liveRead(site.credential, 'traffic for this URL', () => getUrlTrafficInfo(site.credential, site.siteUrl, url))
    const children = withChildren
      ? await liveRead(site.credential, 'traffic for the URLs under this one', () => getChildrenUrlTrafficInfo(site.credential, site.siteUrl, url, page))
      : []
    const shape = (row: { Url?: string; Clicks?: number; Impressions?: number; IsPage?: boolean } | undefined, fallbackUrl: string) => ({
      url: row?.Url ?? fallbackUrl,
      clicks: Math.max(0, row?.Clicks ?? 0),
      impressions: Math.max(0, row?.Impressions ?? 0),
      isPage: row?.IsPage === true,
    })
    return { url: shape(info, url), children: children.map((row) => shape(row, row.Url)), page }
  })

  // GET /projects/:name/bing/url-children
  app.get<{ Params: { name: string }; Querystring: { url?: string; page?: string } }>('/projects/:name/bing/url-children', async (request): Promise<BingUrlChildrenResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const url = requireHttpUrl(request.query.url, 'url')
    const page = parsePage(request.query.page)
    const site = opts.requireSite(project)
    const rows = await liveRead(site.credential, 'the URLs under this one', () => getChildrenUrlInfo(site.credential, site.siteUrl, url, page))
    return {
      url,
      page,
      rows: rows.map((row) => ({
        url: row.Url,
        httpStatus: typeof row.HttpStatus === 'number' ? row.HttpStatus : null,
        documentSize: typeof row.DocumentSize === 'number' ? row.DocumentSize : null,
        anchorCount: typeof row.AnchorCount === 'number' ? row.AnchorCount : null,
        isPage: typeof row.IsPage === 'boolean' ? row.IsPage : null,
        totalChildUrlCount: typeof row.TotalChildUrlCount === 'number' ? row.TotalChildUrlCount : null,
        discoveryDate: parseBingDate(row.DiscoveryDate ?? null),
        lastCrawledDate: parseBingDate(row.LastCrawledDate ?? null),
      })),
    }
  })

  // GET /projects/:name/bing/links
  app.get<{ Params: { name: string }; Querystring: { url?: string; page?: string } }>('/projects/:name/bing/links', async (request): Promise<BingLinksResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const url = request.query.url ? requireHttpUrl(request.query.url, 'url') : null
    const page = parsePage(request.query.page)
    const site = opts.requireSite(project)
    if (url) {
      const links = await liveRead(site.credential, 'inbound links for this URL', () => getUrlLinks(site.credential, site.siteUrl, url, page))
      return { url, page, totalPages: links.TotalPages, rows: links.Details.map((row) => ({ url: row.Url, count: null, anchorText: row.AnchorText ?? null })) }
    }
    const counts = await liveRead(site.credential, 'inbound link counts', () => getLinkCounts(site.credential, site.siteUrl, page))
    return { url: null, page, totalPages: counts.TotalPages, rows: counts.Links.map((row) => ({ url: row.Url, count: Math.max(0, row.Count ?? 0), anchorText: null })) }
  })

  // GET /projects/:name/bing/link-history
  app.get<{ Params: { name: string }; Querystring: { status?: string; since?: string; url?: string; limit?: string; offset?: string } }>('/projects/:name/bing/link-history', async (request): Promise<BingLinkHistoryDto> => {
    const project = resolveProject(app.db, request.params.name)
    const { since, url } = request.query
    const status = request.query.status ? bingLinkStatusSchema.safeParse(request.query.status).data : null
    if (status === undefined) throw validationError(`"status" must be one of: ${bingLinkStatusSchema.options.join(', ')}`)
    if (since && !isCalendarDate(since)) throw validationError('"since" must be a YYYY-MM-DD date')
    const limit = parseLimit(request.query.limit)
    const offset = parseOffset(request.query.offset)
    const links = eq(bingInboundLinks.projectId, project.id)
    const matching = and(
      links,
      status === 'live' ? isNull(bingInboundLinks.lostAt) : status === 'lost' ? isNotNull(bingInboundLinks.lostAt) : undefined,
      since ? or(gte(bingInboundLinks.firstSeenAt, since), gte(bingInboundLinks.lostAt, since)) : undefined,
      url ? eq(bingInboundLinks.url, url) : undefined,
    )
    const synced = app.db.select().from(bingLinkSyncs).where(eq(bingLinkSyncs.projectId, project.id)).get()
    const pages = app.db.select({ linked: count(), waiting: sql<number>`COALESCE(SUM(${bingLinkedPages.linksReadCount} IS NULL), 0)` })
      .from(bingLinkedPages).where(and(eq(bingLinkedPages.projectId, project.id), gt(bingLinkedPages.linkCount, 0))).get()!
    const totals = app.db.select({ all: count(), lost: count(bingInboundLinks.lostAt) }).from(bingInboundLinks).where(links).get()!
    const months = new Map<string, { gained: number; lost: number }>()
    for (const [column, key] of [[bingInboundLinks.firstSeenAt, 'gained'], [bingInboundLinks.lostAt, 'lost']] as const) {
      const month = sql<string>`substr(${column}, 1, 7)`
      for (const row of app.db.select({ month, links: count() }).from(bingInboundLinks).where(and(links, isNotNull(column))).groupBy(month).all()) {
        months.set(row.month, { gained: 0, lost: 0, ...months.get(row.month), [key]: row.links })
      }
    }
    const changedAt = sql`COALESCE(${bingInboundLinks.lostAt}, ${bingInboundLinks.firstSeenAt}, '')`
    return {
      firstSyncedAt: synced?.firstSyncedAt ?? null,
      syncedAt: synced?.syncedAt ?? null,
      linkedPages: pages.linked,
      waitingPages: pages.waiting,
      live: totals.all - totals.lost,
      lost: totals.lost,
      months: [...months].map(([month, moved]) => ({ month, ...moved })).sort((a, b) => a.month.localeCompare(b.month)),
      total: app.db.select({ links: count() }).from(bingInboundLinks).where(matching).get()!.links,
      limit,
      offset,
      links: app.db.select({
        url: bingInboundLinks.url, sourceUrl: bingInboundLinks.sourceUrl, anchorText: bingInboundLinks.anchorText,
        firstSeenAt: bingInboundLinks.firstSeenAt, lastSeenAt: bingInboundLinks.lastSeenAt, lostAt: bingInboundLinks.lostAt,
      }).from(bingInboundLinks).where(matching)
        .orderBy(desc(changedAt), asc(bingInboundLinks.url), asc(bingInboundLinks.sourceUrl)).limit(limit).offset(offset).all(),
    }
  })

  // GET /projects/:name/bing/fetched-urls
  app.get<{ Params: { name: string }; Querystring: { url?: string } }>('/projects/:name/bing/fetched-urls', async (request): Promise<BingFetchedUrlsResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const url = request.query.url ? requireHttpUrl(request.query.url, 'url') : null
    const site = opts.requireSite(project)
    if (url) {
      const details = await liveRead(site.credential, 'the Fetch as Bingbot result', () => getFetchedUrlDetails(site.credential, site.siteUrl, url))
      return {
        rows: [],
        details: details
          ? {
              url: details.Url ?? url,
              date: parseBingDate(details.Date ?? null),
              status: details.Status ?? null,
              headers: details.Headers ?? null,
              document: details.Document ?? null,
            }
          : null,
      }
    }
    const rows = await liveRead(site.credential, 'Fetch as Bingbot history', () => getFetchedUrls(site.credential, site.siteUrl))
    return {
      rows: rows.map((row) => ({
        url: row.Url,
        date: parseBingDate(row.Date ?? null),
        expired: typeof row.Expired === 'boolean' ? row.Expired : null,
        fetched: typeof row.Fetched === 'boolean' ? row.Fetched : null,
      })),
      details: null,
    }
  })

  // GET /projects/:name/bing/keywords
  app.get<{
    Params: { name: string }
    Querystring: { keyword?: string; country?: string; language?: string; startDate?: string; endDate?: string }
  }>('/projects/:name/bing/keywords', async (request): Promise<BingKeywordResearchResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const keyword = requireText(request.query.keyword, 'keyword')
    const projectMarket = bingKeywordMarket(project.country, project.language)
    const market = {
      country: request.query.country?.trim().toLowerCase() || projectMarket.country,
      language: request.query.language?.trim() || projectMarket.language,
    }
    assertForwardRange(request.query.startDate, request.query.endDate)
    const today = new Date().toISOString().slice(0, 10)
    const endDate = request.query.endDate ?? today
    const startDate = request.query.startDate ?? shiftDay(endDate, -(BING_DEFAULT_WINDOW_DAYS - 1))
    const credential = opts.requireCredential(project)
    // Three independent Bing reads; sequential so one request never fans out
    // into a burst on the shared account limit.
    const volume = await liveRead(credential, 'keyword volume', () => getKeyword(credential, keyword, market, startDate, endDate))
    const history = await liveRead(credential, 'keyword history', () => getKeywordHistory(credential, keyword, market))
    const related = await liveRead(credential, 'related keywords', () => getRelatedKeywords(credential, keyword, market, startDate, endDate))
    return {
      keyword,
      market,
      window: { startDate, endDate },
      volume: volume ? { impressions: Math.max(0, volume.Impressions ?? 0), broadImpressions: Math.max(0, volume.BroadImpressions ?? 0) } : null,
      history: history
        .map((week) => ({ date: bingDateToDay(week.Date), impressions: Math.max(0, week.Impressions ?? 0), broadImpressions: Math.max(0, week.BroadImpressions ?? 0) }))
        .filter((week): week is { date: string; impressions: number; broadImpressions: number } => week.date !== null)
        .sort((a, b) => a.date.localeCompare(b.date)),
      related: related
        .map((row) => ({ query: row.Query, impressions: Math.max(0, row.Impressions ?? 0), broadImpressions: Math.max(0, row.BroadImpressions ?? 0) }))
        .sort((a, b) => b.impressions - a.impressions || a.query.localeCompare(b.query)),
    }
  })
}
