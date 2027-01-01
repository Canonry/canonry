import { and, asc, desc, eq, gte, inArray, lte, isNotNull, isNull, or, sql } from 'drizzle-orm'
import {
  gaAcquisitionDaily, gaLeadEventsDaily, gaSearchLandingWindows, gaSyncCoverage,
  gscDailyTotals, gscSearchData, gscUrlInspections, parseJsonColumn, projects, runs,
  siteCrawlEdges, siteCrawlFindings, siteCrawlPages, siteCrawlSnapshots,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { formatIsoDateInTimeZone, RunKinds, RunStatuses, shellQuote, shiftIsoCalendarDate } from '@canonry/canonry-contracts'
import {
  type WebflowSeoProjectSignalsDto, type WebflowSeoSignalCoverage, type WebflowSeoSignalsDto, webflowSeoUrlKey,
} from '@canonry/canonry-contracts'
import { notProbeRun } from './helpers.js'
import { visibleCrawlFilters } from './technical-aeo.js'
import { webflowCrawlOrder } from './webflow-seo-crawl.js'
import { readWebflowSeoSecondarySignals, readWebflowTrafficSignals } from './webflow-seo-secondary-signals.js'
import { GA_PAGED_DEFINITION } from './ga-sync-coverage.js'

const SOURCE_ROW_LIMIT = 20_000
const PAGE_ROW_LIMIT = 40
const CAPTURE_DAYS = 90
const STALE_MS = 30 * 86_400_000
const GSC_ZONE = 'America/Los_Angeles' as const

type DateWindow = { from: string; to: string }
type CaptureOptions = { projectId: string; capturedAt: string }
type SearchMetrics = NonNullable<WebflowSeoSignalsDto['search']['observedTotals']>
type RowByPage<T> = Map<string, T[]>
type SourceScope = CaptureOptions & { from: string; to: string; projectName: string }

export function webflowSignalCoverage(
  matched: number | null, returned: number, sourceAt: string | null, cutoff: string,
  collect: string | null, reason: string | null = null, truncated = false,
): WebflowSeoSignalCoverage {
  const stale = sourceAt !== null && Date.parse(cutoff) - Date.parse(sourceAt) >= STALE_MS
  return {
    state: truncated || (reason && returned > 0) ? 'partial' : matched === null || returned === 0
      ? 'unavailable' : stale ? 'stale' : 'observed',
    sourceAt, matched, returned, truncated,
    reason: reason ?? (stale ? 'source-stale' : returned === 0 ? 'no-matching-stored-evidence' : null),
    collect,
  }
}

function sourceScope(db: DatabaseClient, options: CaptureOptions): SourceScope {
  const project = db.select({ name: projects.name }).from(projects).where(eq(projects.id, options.projectId)).get()
  const to = options.capturedAt.slice(0, 10)
  return {
    ...options, to, from: shiftIsoCalendarDate(to, 1 - CAPTURE_DAYS),
    projectName: shellQuote(project?.name ?? options.projectId),
  }
}

function newest(values: Array<string | null>): string | null {
  return values.reduce<string | null>((latest, value) => value && (!latest || value > latest) ? value : latest, null)
}

function groupByPage<T>(rows: T[], keys: Set<string>, urlOf: (row: T) => string | null): RowByPage<T> {
  const result: RowByPage<T> = new Map()
  for (const row of rows) {
    const key = webflowSeoUrlKey(urlOf(row))
    if (key === null || !keys.has(key)) continue
    const list = result.get(key) ?? []
    list.push(row)
    result.set(key, list)
  }
  return result
}

function sourceTime(value: string | null): number | null {
  if (value === null || value.trim() === '') return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

/** A position must carry its impression denominator. Never average subgroup averages. */
function searchTotals(rows: Array<{ clicks: number; impressions: number; position: number | null }>): SearchMetrics | null {
  if (rows.length === 0) return null
  let clicks = 0
  let impressions = 0
  let positionSum = 0
  let allPositionsKnown = true
  for (const row of rows) {
    clicks += row.clicks
    impressions += row.impressions
    if (row.impressions === 0) continue
    if (row.position === null || row.position === 0) allPositionsKnown = false
    else positionSum += row.position * row.impressions
  }
  return {
    clicks, impressions,
    ctr: impressions > 0 ? clicks / impressions : null,
    position: allPositionsKnown && impressions > 0 ? positionSum / impressions : null,
  }
}

function byDay<T extends { date: string }>(rows: T[]): Map<string, T[]> {
  const dates = new Map<string, T[]>()
  for (const row of rows) {
    const group = dates.get(row.date) ?? []
    group.push(row)
    dates.set(row.date, group)
  }
  return dates
}

function searchReadings(db: DatabaseClient, scope: SourceScope, keys: Set<string>) {
  // This table only records named queries, never Google's property or page
  // total. Keep each selected row's search window, cohort and attempt lineage.
  const date = formatIsoDateInTimeZone(scope.capturedAt, GSC_ZONE)
  const rows = db.select({
    rowid: sql<number>`${gscSearchData}.rowid`, row: gscSearchData,
  }).from(gscSearchData).innerJoin(runs, and(eq(runs.id, gscSearchData.syncRunId), eq(runs.projectId, gscSearchData.projectId)))
    .where(and(
      eq(gscSearchData.projectId, scope.projectId), eq(runs.kind, RunKinds['gsc-sync']), notProbeRun(),
      inArray(runs.status, [RunStatuses.completed, RunStatuses.partial]),
      gte(gscSearchData.date, scope.from), lte(gscSearchData.date, date),
      lte(gscSearchData.createdAt, scope.capturedAt), lte(runs.finishedAt, scope.capturedAt),
    )).orderBy(desc(gscSearchData.date), sql`${gscSearchData}.rowid`).limit(SOURCE_ROW_LIMIT + 1).all()
  const inspections = db.select({ row: gscUrlInspections }).from(gscUrlInspections)
    .leftJoin(runs, and(eq(runs.id, gscUrlInspections.syncRunId), eq(runs.projectId, gscUrlInspections.projectId)))
    .where(and(
      eq(gscUrlInspections.projectId, scope.projectId), lte(gscUrlInspections.inspectedAt, scope.capturedAt),
      lte(gscUrlInspections.createdAt, scope.capturedAt), or(isNull(gscUrlInspections.syncRunId), notProbeRun()),
    )).orderBy(desc(gscUrlInspections.inspectedAt), asc(gscUrlInspections.id)).limit(SOURCE_ROW_LIMIT).all()
  return {
    capped: rows.length > SOURCE_ROW_LIMIT,
    byPage: groupByPage(rows.slice(0, SOURCE_ROW_LIMIT), keys, item => item.row.page),
    inspections: groupByPage(inspections, keys, item => item.row.url),
  }
}

function pageSearch(source: ReturnType<typeof searchReadings>, key: string, scope: SourceScope): WebflowSeoSignalsDto['search'] {
  const rows = (source.byPage.get(key) ?? []).map(({ rowid, row }) => ({
    id: String(rowid), date: row.date, runId: row.syncRunId, syncedAt: row.createdAt, page: key, query: row.query,
    country: row.country, device: row.device, clicks: row.clicks, impressions: row.impressions,
    ctr: row.impressions > 0 ? row.clicks / row.impressions : null,
    position: row.impressions > 0 ? sourceTime(row.position) : null,
  }))
  const inspections = (source.inspections.get(key) ?? []).slice(0, PAGE_ROW_LIMIT).map(({ row }) => ({
    id: row.id, runId: row.syncRunId, url: key, inspectedAt: row.inspectedAt, indexingState: row.indexingState,
    verdict: row.verdict, coverageState: row.coverageState, pageFetchState: row.pageFetchState,
    robotsTxtState: row.robotsTxtState,
    referringUrls: [...new Set(row.referringUrls.flatMap(url => webflowSeoUrlKey(url) ?? []))].slice(0, PAGE_ROW_LIMIT),
  }))
  const daily = [...byDay(rows)].reverse().map(([date, day]) => ({ date, ...searchTotals(day)! }))
  return {
    coverage: webflowSignalCoverage(
      source.capped ? null : rows.length || null, Math.min(rows.length, PAGE_ROW_LIMIT),
      newest(rows.map(row => row.syncedAt)), scope.capturedAt, `canonry google sync ${scope.projectName} --type gsc`,
      rows.length ? 'named-queries-only-property-and-page-totals-unavailable-at-this-grain' : null,
      source.capped || rows.length > PAGE_ROW_LIMIT,
    ),
    grain: 'named-page-query-rows', property: null, timeZone: GSC_ZONE,
    rows: rows.slice(0, PAGE_ROW_LIMIT), daily: source.capped ? [] : daily, observedTotals: source.capped ? null : searchTotals(rows),
    inspections,
  }
}

function gaKey(host: string, landing: string): string | null {
  const raw = landing.trim()
  if (!raw.startsWith('/') || raw.startsWith('//') || /[\\@/?#]/.test(host)) return null
  return webflowSeoUrlKey(`https://${host.trim().toLowerCase()}${raw}`)?.slice('https://'.length) ?? null
}

function withGaKey<T extends { hostName: string; landingPage: string }>(rows: T[], keys: Set<string>): RowByPage<T> {
  // GA's dimensions record the host and complete landing path, not scheme.
  const urls = new Map<string, string | null>()
  for (const key of keys) {
    const url = new URL(key)
    const match = url.host + url.pathname + url.search
    urls.set(match, urls.has(match) ? null : key)
  }
  return groupByPage(rows, keys, row => urls.get(gaKey(row.hostName, row.landingPage) ?? '') ?? null)
}

function gaCoverageTimeZone(row: typeof gaSyncCoverage.$inferSelect): string | null {
  // GA sync encodes the reporting definition as [version, zone].
  // Lead coverage nests that JSON string beside the tracked event names.
  const definition = parseJsonColumn<unknown>(row.definition, null)
  const base = row.component === 'leads' && Array.isArray(definition) && typeof definition[0] === 'string'
    ? parseJsonColumn<unknown>(definition[0], null) : definition
  return Array.isArray(base) && base.length === 2 && (base[0] === 'v1' || base[0] === GA_PAGED_DEFINITION) && typeof base[1] === 'string' && base[1].length > 0
    ? base[1] : null
}

function gaReadings(db: DatabaseClient, scope: SourceScope, keys: Set<string>) {
  const rows = db.select({ row: gaAcquisitionDaily }).from(gaAcquisitionDaily)
    .leftJoin(runs, and(eq(runs.id, gaAcquisitionDaily.syncRunId), eq(runs.projectId, gaAcquisitionDaily.projectId)))
    .where(and(
      eq(gaAcquisitionDaily.projectId, scope.projectId),
      gte(gaAcquisitionDaily.date, scope.from), lte(gaAcquisitionDaily.date, scope.to),
      lte(gaAcquisitionDaily.syncedAt, scope.capturedAt), lte(gaAcquisitionDaily.createdAt, scope.capturedAt),
      or(isNull(gaAcquisitionDaily.syncRunId), notProbeRun()),
    )).orderBy(desc(gaAcquisitionDaily.date), asc(gaAcquisitionDaily.id)).limit(SOURCE_ROW_LIMIT + 1).all()
  const outcomes = db.select({ row: gaLeadEventsDaily }).from(gaLeadEventsDaily)
    .leftJoin(runs, and(eq(runs.id, gaLeadEventsDaily.syncRunId), eq(runs.projectId, gaLeadEventsDaily.projectId)))
    .where(and(
      eq(gaLeadEventsDaily.projectId, scope.projectId), eq(gaLeadEventsDaily.attributionScope, 'landing-page'),
      gte(gaLeadEventsDaily.date, scope.from), lte(gaLeadEventsDaily.date, scope.to),
      lte(gaLeadEventsDaily.syncedAt, scope.capturedAt), lte(gaLeadEventsDaily.createdAt, scope.capturedAt),
      or(isNull(gaLeadEventsDaily.syncRunId), notProbeRun()),
    )).orderBy(desc(gaLeadEventsDaily.date), asc(gaLeadEventsDaily.id)).limit(SOURCE_ROW_LIMIT + 1).all()
  const coverage = db.select().from(gaSyncCoverage).where(and(
    eq(gaSyncCoverage.projectId, scope.projectId), lte(gaSyncCoverage.syncedAt, scope.capturedAt),
    gte(gaSyncCoverage.date, scope.from), lte(gaSyncCoverage.date, scope.to),
    inArray(gaSyncCoverage.component, ['acquisition', 'leads']),
  )).all()
  const windows = gaSearchWindowsAt(db, scope)
  return {
    capped: rows.length > SOURCE_ROW_LIMIT,
    outcomesCapped: outcomes.length > SOURCE_ROW_LIMIT,
    windows: new Map(windows.map(row => [row.syncRunId, row])),
    provenance: new Map(coverage.map(row => [
      JSON.stringify([row.component, row.date, row.syncRunId]), { propertyId: row.propertyId, timeZone: gaCoverageTimeZone(row) },
    ])),
    rows: withGaKey(rows.slice(0, SOURCE_ROW_LIMIT).map(({ row }) => row), keys),
    outcomes: withGaKey(outcomes.slice(0, SOURCE_ROW_LIMIT).map(({ row }) => row), keys),
  }
}

function gaSearchWindowsAt(db: DatabaseClient, scope: SourceScope) {
  return db.select({ row: gaSearchLandingWindows }).from(gaSearchLandingWindows)
    .leftJoin(runs, and(eq(runs.id, gaSearchLandingWindows.syncRunId), eq(runs.projectId, gaSearchLandingWindows.projectId)))
    .where(and(
      eq(gaSearchLandingWindows.projectId, scope.projectId), lte(gaSearchLandingWindows.syncedAt, scope.capturedAt),
      or(isNull(gaSearchLandingWindows.syncRunId), notProbeRun()),
    )).orderBy(asc(gaSearchLandingWindows.periodStart), asc(gaSearchLandingWindows.id)).all().map(({ row }) => row)
}

function pageAnalytics(source: ReturnType<typeof gaReadings>, key: string, scope: SourceScope): WebflowSeoSignalsDto['analytics'] {
  const landingUrl = new URL(key)
  const landingPage = landingUrl.pathname + landingUrl.search
  function basis(row: typeof gaAcquisitionDaily.$inferSelect | typeof gaLeadEventsDaily.$inferSelect, component: 'acquisition' | 'leads') {
    const window = row.syncRunId ? source.windows.get(row.syncRunId) : undefined
    const provenance = source.provenance.get(JSON.stringify([component, row.date, row.syncRunId]))
    const propertyId = provenance?.propertyId ?? window?.propertyId ?? null
    const timeZone = provenance?.timeZone ?? (window?.propertyId === propertyId ? window.timeZone : null)
    return {
      id: row.id, date: row.date, syncedAt: row.syncedAt, runId: row.syncRunId,
      hostName: row.hostName, landingPage,
      channel: row.channelGroup, source: row.source, medium: row.medium,
      propertyId, timeZone,
    }
  }
  const rows = (source.rows.get(key) ?? []).map(row => ({ ...basis(row, 'acquisition'), sessions: row.sessions }))
  const outcomes = (source.outcomes.get(key) ?? []).map(row => ({ ...basis(row, 'leads'), eventName: row.eventName, eventCount: row.eventCount }))
  const daily = [...byDay(rows)].reverse().map(([date, day]) => ({ date, sessions: day.reduce((sum, row) => sum + row.sessions, 0) }))
  const sourceAt = newest([...rows, ...outcomes].map(row => row.syncedAt))
  const partial = source.capped || source.outcomesCapped || Math.max(rows.length, outcomes.length) > PAGE_ROW_LIMIT
  const propertyUnknown = [...rows, ...outcomes].some(row => row.propertyId === null || row.timeZone === null)
  return {
    coverage: webflowSignalCoverage(
      source.capped || source.outcomesCapped ? null : (rows.length + outcomes.length || null),
      Math.min(rows.length, PAGE_ROW_LIMIT) + Math.min(outcomes.length, PAGE_ROW_LIMIT),
      sourceAt, scope.capturedAt, `canonry ga sync ${scope.projectName}`,
      propertyUnknown ? 'property-or-reporting-time-zone-not-pinned-by-the-source' : null, partial,
    ),
    grain: 'host-and-landing-page',
    sessions: source.capped || !rows.length ? null : daily.reduce((sum, row) => sum + row.sessions, 0),
    daily: source.capped ? [] : daily, rows: rows.slice(0, PAGE_ROW_LIMIT), outcomes: outcomes.slice(0, PAGE_ROW_LIMIT),
  }
}

function crawlReadings(db: DatabaseClient, scope: SourceScope, keys: Set<string>) {
  const snapshot = db.select({ snapshot: siteCrawlSnapshots })
    .from(siteCrawlSnapshots).innerJoin(runs, eq(siteCrawlSnapshots.runId, runs.id))
    .where(and(...visibleCrawlFilters(scope.projectId),
      lte(siteCrawlSnapshots.createdAt, scope.capturedAt), lte(siteCrawlSnapshots.updatedAt, scope.capturedAt),
      lte(runs.finishedAt, scope.capturedAt)))
    .orderBy(...webflowCrawlOrder()).get()?.snapshot
  if (!snapshot?.attemptId) return null
  const prefix = { projectId: scope.projectId, runId: snapshot.runId, attemptId: snapshot.attemptId }
  const pages = db.select().from(siteCrawlPages).where(and(
    eq(siteCrawlPages.projectId, prefix.projectId), eq(siteCrawlPages.runId, prefix.runId), eq(siteCrawlPages.attemptId, prefix.attemptId),
  )).orderBy(asc(siteCrawlPages.id)).limit(SOURCE_ROW_LIMIT + 1).all()
  const edges = db.select().from(siteCrawlEdges).where(and(
    eq(siteCrawlEdges.projectId, prefix.projectId), eq(siteCrawlEdges.runId, prefix.runId), eq(siteCrawlEdges.attemptId, prefix.attemptId),
    eq(siteCrawlEdges.internal, true), inArray(siteCrawlEdges.relation, ['anchor', 'link']),
  )).orderBy(asc(siteCrawlEdges.id)).limit(SOURCE_ROW_LIMIT + 1).all()
  const deadLinks = db.select().from(siteCrawlFindings).where(and(
    eq(siteCrawlFindings.projectId, prefix.projectId), eq(siteCrawlFindings.runId, prefix.runId), eq(siteCrawlFindings.attemptId, prefix.attemptId),
    eq(siteCrawlFindings.findingType, 'dead-link'), isNotNull(sql`json_extract(${siteCrawlFindings.evidence}, '$.statusCode')`),
  )).orderBy(asc(siteCrawlFindings.id)).limit(SOURCE_ROW_LIMIT + 1).all()
  return {
    snapshot, pages: groupByPage(pages.slice(0, SOURCE_ROW_LIMIT), keys, row => row.url),
    incoming: groupByPage(edges.slice(0, SOURCE_ROW_LIMIT), keys, row => row.targetUrl),
    outgoing: groupByPage(edges.slice(0, SOURCE_ROW_LIMIT), keys, row => row.sourceUrl),
    deadLinks: groupByPage(deadLinks.slice(0, SOURCE_ROW_LIMIT), keys, row => row.sourceUrl),
    // Removed links must not read as none found.
    capped: Boolean(snapshot.linksRemovedAt) || [pages, edges, deadLinks].some(list => list.length > SOURCE_ROW_LIMIT),
  }
}

type CrawlResult = Pick<WebflowSeoSignalsDto, 'crawl' | 'findings'>

function pageCrawl(source: ReturnType<typeof crawlReadings>, key: string, scope: SourceScope): CrawlResult {
  const snapshot = source?.snapshot
  const matches = source?.pages.get(key) ?? []
  const page = matches.length === 1 ? matches[0]! : null
  const incomingRows = source?.incoming.get(key) ?? []
  const outgoingRows = source?.outgoing.get(key) ?? []
  const dead = source?.deadLinks.get(key) ?? []
  const findings: CrawlResult['findings'] = []

  function links(rows: typeof incomingRows) {
    return rows.slice(0, PAGE_ROW_LIMIT).flatMap(row => {
      const sourceUrl = webflowSeoUrlKey(row.sourceUrl)
      const targetUrl = webflowSeoUrlKey(row.targetUrl)
      if (!sourceUrl || !targetUrl) return []
      return [{
        id: row.id, sourceUrl, targetUrl, occurrences: row.occurrences, followableOccurrences: row.followableOccurrences,
        anchors: row.anchors.slice(0, PAGE_ROW_LIMIT), template: row.isTemplate,
        navigationOccurrences: row.placementNavigationOccurrences, contentOccurrences: row.placementContentOccurrences,
        unknownOccurrences: row.placementUnknownOccurrences,
      }]
    })
  }
  const incoming = links(incomingRows)
  const outgoing = links(outgoingRows)
  const truncated = Boolean(source?.capped) || Math.max(incomingRows.length, outgoingRows.length, dead.length) > PAGE_ROW_LIMIT
  const enoughGraph = snapshot?.complete === true && snapshot.detailsAvailable && snapshot.pagesErrored === 0
    && snapshot.pagesDiscovered === snapshot.pagesFetched && !source?.capped
  const orphan = page && (page.inboundOccurrences > 0 || incomingRows.length > 0) ? 'linked'
    : page && enoughGraph && page.fetchState === 'html' && key !== webflowSeoUrlKey(snapshot.rootUrl) ? 'candidate'
    : 'unverified'
  for (const issue of snapshot?.issueEvidence?.siteIssues ?? []) {
    const affected = [...new Set(issue.affectedUrls.flatMap(url => webflowSeoUrlKey(url) ?? []))]
    if (!affected.includes(key)) continue
    findings.push({
      code: issue.code, summary: issue.message,
      peers: affected.filter(url => url !== key).slice(0, PAGE_ROW_LIMIT),
      evidenceIds: [issue.key ?? snapshot!.id],
    })
  }
  if (orphan === 'candidate' && page && snapshot) {
    findings.push({
      code: 'internal-orphan-candidate',
      summary: 'No inbound internal links were observed in the completed crawl.',
      peers: [], evidenceIds: [page.id, snapshot.id],
    })
  }
  for (const item of dead.slice(0, PAGE_ROW_LIMIT)) {
    findings.push({
      code: 'dead-internal-link', summary: 'Agent Readiness observed a dead link from this page.',
      peers: webflowSeoUrlKey(item.targetUrl) ? [webflowSeoUrlKey(item.targetUrl)!] : [], evidenceIds: [item.id],
    })
  }

  return {
    crawl: {
      coverage: webflowSignalCoverage(
        page ? 1 : null, page ? 1 : 0, snapshot?.createdAt ?? null, scope.capturedAt,
        `canonry agent-readiness run ${scope.projectName}`,
        matches.length > 1 ? 'ambiguous-normalized-crawl-url'
          : page && !enoughGraph ? 'crawl-coverage-incomplete' : null, truncated,
      ),
      runId: snapshot?.runId ?? null, snapshotId: snapshot?.id ?? null, attemptId: snapshot?.attemptId ?? null,
      page: page && {
        id: page.id, url: key, resolvedUrl: webflowSeoUrlKey(page.finalUrl), canonicalUrl: webflowSeoUrlKey(page.canonicalUrl),
        discoverySource: page.discoverySource, fetchState: page.fetchState,
        httpStatus: page.httpStatus, fetchedAt: page.fetchedAt, indexabilityState: page.indexabilityState,
        indexabilityReasons: page.indexabilityReasons, auditScore: page.auditScore, depth: page.depth,
        inboundOccurrences: page.inboundOccurrences, outboundOccurrences: page.outboundOccurrences,
      },
      incoming: page ? incoming : [], outgoing: page ? outgoing : [], orphan,
      deadLinks: dead.slice(0, PAGE_ROW_LIMIT).map(row => ({
        id: row.id, sourceUrl: webflowSeoUrlKey(row.sourceUrl), targetUrl: webflowSeoUrlKey(row.targetUrl), severity: row.severity,
      })),
    },
    findings,
  }
}

export function captureWebflowSeoSignals(db: DatabaseClient, options: CaptureOptions & { urls: string[] }): Record<string, WebflowSeoSignalsDto> {
  const keys = new Set(options.urls.flatMap(url => webflowSeoUrlKey(url) ?? []))
  if (keys.size === 0) return {}
  const scope = sourceScope(db, options)
  const search = searchReadings(db, scope, keys)
  const ga = gaReadings(db, scope, keys)
  const crawl = crawlReadings(db, scope, keys)
  const secondary = readWebflowSeoSecondarySignals(db, scope, keys)
  return Object.fromEntries([...keys].map(key => [key, {
    url: key, capturedAt: scope.capturedAt, window: { from: scope.from, to: scope.to },
    ...pageCrawl(crawl, key, scope),
    search: pageSearch(search, key, scope),
    analytics: pageAnalytics(ga, key, scope),
    ...secondary(key),
  } satisfies WebflowSeoSignalsDto]))
}

function gaSearchWindowCoverage(
  windows: WebflowSeoProjectSignalsDto['gaSearchLanding']['windows'],
  capturedAt: string,
  collect: string | null,
): WebflowSeoSignalCoverage {
  const partial = windows.some(row => row.rowsCapped || row.subjectToThresholding || row.dataLossFromOtherRow)
  return webflowSignalCoverage(windows.length || null, windows.length, newest(windows.map(row => row.observedAt)),
    capturedAt, collect, partial ? 'provider-window-incomplete' : null)
}

export function captureWebflowSeoProjectSignals(db: DatabaseClient, options: CaptureOptions): WebflowSeoProjectSignalsDto {
  const scope = sourceScope(db, options)
  const dailyRows = db.select().from(gscDailyTotals).where(and(
    eq(gscDailyTotals.projectId, scope.projectId), gte(gscDailyTotals.date, scope.from),
    lte(gscDailyTotals.date, formatIsoDateInTimeZone(scope.capturedAt, GSC_ZONE)), lte(gscDailyTotals.createdAt, scope.capturedAt),
  )).orderBy(asc(gscDailyTotals.date)).all()
  const daily = dailyRows.map(row => ({
    id: row.id, date: row.date, sourceAt: row.createdAt,
    clicks: row.clicks, impressions: row.impressions, ctr: row.impressions > 0 ? row.clicks / row.impressions : null,
    position: row.impressions > 0 ? sourceTime(row.position) : null,
  }))
  const windows = gaSearchWindowsAt(db, scope).map(row => ({
    id: row.id, propertyId: row.propertyId, timeZone: row.timeZone, window: row.windowKey,
    start: row.periodStart, end: row.periodEnd, observedAt: row.syncedAt, runId: row.syncRunId,
    clicks: row.totalClicks, impressions: row.totalImpressions, ctr: row.totalCtr, position: row.totalAveragePosition,
    activeUsers: row.totalActiveUsers, rowsCapped: row.rowsCapped, subjectToThresholding: row.subjectToThresholding,
    dataLossFromOtherRow: row.dataLossFromOtherRow,
  }))
  return {
    capturedAt: scope.capturedAt, window: { from: scope.from, to: scope.to },
    search: {
      coverage: webflowSignalCoverage(daily.length || null, daily.length, newest(daily.map(row => row.sourceAt)),
        scope.capturedAt, `canonry google sync ${scope.projectName} --type gsc`),
      grain: 'property', property: null, timeZone: GSC_ZONE, totals: searchTotals(daily), daily,
    },
    gaSearchLanding: {
      coverage: gaSearchWindowCoverage(windows, scope.capturedAt, `canonry ga sync ${scope.projectName} --only search-landing`),
      grain: 'property-window', windows,
    },
    traffic: readWebflowTrafficSignals(db, scope),
  }
}

function requestedWindow(pinned: DateWindow, filters: { from?: string; to?: string }): DateWindow {
  return {
    from: filters.from ?? (filters.to && filters.to < pinned.from ? filters.to : pinned.from),
    to: filters.to ?? (filters.from && filters.from > pinned.to ? filters.from : pinned.to),
  }
}

function inWindow(value: string, window: DateWindow): boolean {
  const date = value.slice(0, 10)
  return date >= window.from && date <= window.to
}

function restrictedCoverage(
  coverage: WebflowSeoSignalCoverage, returned: number, outside: boolean,
): WebflowSeoSignalCoverage {
  return {
    ...coverage, returned,
    matched: coverage.truncated ? null : returned || null,
    state: outside ? 'partial' : returned === 0 && !coverage.truncated ? 'unavailable' : coverage.state,
    reason: outside ? 'requested-window-extends-beyond-the-pinned-evidence' : coverage.reason,
  }
}

export function filterWebflowSeoSignals(signals: WebflowSeoSignalsDto, filters: { from?: string; to?: string }): WebflowSeoSignalsDto {
  if (!filters.from && !filters.to) return signals
  const window = requestedWindow(signals.window, filters)
  const outside = window.from < signals.window.from || window.to > signals.window.to
  const searchRows = signals.search.rows.filter(row => inWindow(row.date, window))
  const searchDaily = signals.search.daily.filter(row => inWindow(row.date, window))
  const analyticsRows = signals.analytics.rows.filter(row => inWindow(row.date, window))
  const analyticsDaily = signals.analytics.daily.filter(row => inWindow(row.date, window))
  const outcomes = signals.analytics.outcomes.filter(row => inWindow(row.date, window))
  const rankings = signals.rankings.rows.filter(row => inWindow(row.observedAt, window))
  // A release describes a domain, even when it was last extracted before the page window.
  const backlinks = signals.backlinks.rows.filter(row => row.observedAt.slice(0, 10) <= window.to)
  const citations = signals.citations.rows.filter(row => inWindow(row.observedAt, window))
  const traffic = signals.traffic.rows.filter(row => inWindow(row.hour, window))
  return {
    ...signals, window,
    search: {
      ...signals.search, rows: searchRows, daily: searchDaily, observedTotals: searchTotals(searchDaily),
      inspections: signals.search.inspections.filter(row => inWindow(row.inspectedAt, window)),
      coverage: restrictedCoverage(signals.search.coverage, searchRows.length, outside),
    },
    analytics: {
      ...signals.analytics, rows: analyticsRows, daily: analyticsDaily, outcomes,
      sessions: analyticsDaily.length ? analyticsDaily.reduce((sum, row) => sum + row.sessions, 0) : null,
      coverage: restrictedCoverage(signals.analytics.coverage, analyticsRows.length + outcomes.length, outside),
    },
    rankings: { rows: rankings, coverage: restrictedCoverage(signals.rankings.coverage, rankings.length, outside) },
    backlinks: backlinks.length === signals.backlinks.rows.length ? signals.backlinks
      : { rows: backlinks, coverage: restrictedCoverage(signals.backlinks.coverage, backlinks.length, false) },
    citations: { rows: citations, coverage: restrictedCoverage(signals.citations.coverage, citations.length, outside) },
    traffic: { rows: traffic, coverage: restrictedCoverage(signals.traffic.coverage, traffic.length, outside) },
  }
}

export function filterWebflowSeoProjectSignals(signals: WebflowSeoProjectSignalsDto, filters: { from?: string; to?: string }): WebflowSeoProjectSignalsDto {
  if (!filters.from && !filters.to) return signals
  const window = requestedWindow(signals.window, filters)
  const outside = window.from < signals.window.from || window.to > signals.window.to
  const daily = signals.search.daily.filter(row => inWindow(row.date, window))
  // No daily GA4 search-landing totals exist. Return only exact saved windows.
  const windows = signals.gaSearchLanding.windows.filter(row => row.start === window.from && row.end === window.to)
  const landingCoverage = gaSearchWindowCoverage(windows, signals.capturedAt, signals.gaSearchLanding.coverage.collect)
  const traffic = signals.traffic.rows.filter(row => inWindow(row.hour, window))
  return {
    ...signals, window,
    search: {
      ...signals.search, totals: searchTotals(daily), daily,
      coverage: restrictedCoverage(signals.search.coverage, daily.length, outside),
    },
    gaSearchLanding: {
      ...signals.gaSearchLanding, windows,
      coverage: restrictedCoverage(landingCoverage, windows.length, outside),
    },
    traffic: { ...signals.traffic, rows: traffic, coverage: restrictedCoverage(signals.traffic.coverage, traffic.length, outside) },
  }
}

/** Exact public body duplicates only. The caller supplies full observed body text from one snapshot. */
export function findWebflowExactBodyDuplicates<T extends { id: string; url: string; bodyText: string | null }>(observations: T[]): Map<string, Array<{ id: string; url: string }>> {
  const groups = new Map<string, Array<{ id: string; url: string }>>()
  for (const row of observations) {
    const url = webflowSeoUrlKey(row.url)
    if (!url || !row.bodyText?.trim()) continue
    const group = groups.get(row.bodyText) ?? []
    group.push({ id: row.id, url })
    groups.set(row.bodyText, group)
  }
  const duplicates = new Map<string, Array<{ id: string; url: string }>>()
  for (const group of groups.values()) {
    if (group.length < 2) continue
    for (const row of group) {
      const peers = group.filter(peer => peer.url !== row.url).slice(0, PAGE_ROW_LIMIT)
      if (peers.length) duplicates.set(row.id, peers)
    }
  }
  return duplicates
}
