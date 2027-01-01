import crypto from 'node:crypto'
import { and, asc, count, desc, eq, gte, inArray, isNotNull, isNull, lt, or, sql, type SQL } from 'drizzle-orm'
import { alias } from 'drizzle-orm/sqlite-core'
import type { FastifyInstance } from 'fastify'
import {
  runs,
  projects,
  siteAuditPages,
  siteAuditSnapshots,
  siteCrawlEdges,
  siteCrawlAttempts,
  siteCrawlFindings,
  siteCrawlGraphEdges,
  siteCrawlGraphLayouts,
  siteCrawlGraphNodes,
  siteCrawlPages,
  siteCrawlRunRequests,
  siteCrawlSnapshots,
} from '@canonry/canonry-db'
import {
  AGENT_READINESS_PATH_SEGMENTS,
  RunKinds,
  RunStatuses,
  RunTriggers,
  calendarDateSchema,
  conflict,
  deriveSiteHealthState,
  deriveSiteHealthReason,
  siteHealthStateSchema,
  factorStatusFromScore,
  factorStatusFromDistribution,
  hostOf,
  requireSiteAuditDomains,
  resolveSiteAuditDomains,
  SiteAuditTrendDirections,
  SiteCrawlFetchedStates,
  SiteCrawlIndexabilityReasons,
  normalizeSiteAuditRunRequest,
  missingDependency,
  notFound,
  operationInProgress,
  parseDecimalInteger,
  parseRunError,
  siteAuditPageFactorSchema,
  siteAuditRequestIdentity,
  siteAuditRunRequestSchema,
  type SiteAuditRunRequest,
  siteCrawlAuditFactorSchema,
  siteCrawlCriticalDefectSchema,
  siteCrawlUrlVersionFilterSchema,
  SiteCrawlUrlVersionFilters,
  type SiteCrawlUrlVersionFilter,
  siteHealthLinkKindSchema,
  siteHealthTemplateDetectionSchema,
  SiteHealthLinkKinds,
  SiteHealthTemplateDetections,
  templateLinkSource,
  validationError,
  type RunStatus,
  type SiteAuditPageDto,
  type SiteAuditLivePageHealthDto,
  type SiteAuditPagesResponseDto,
  type SiteAuditRunPhase,
  type SiteAuditRunProgressDto,
  type SiteAuditScoreDto,
  type SiteAuditRunSelectionDto,
  type SiteAuditTrendResponseDto,
  type SiteCrawlDeadLinksResponseDto,
  type SiteCrawlEdgeDto,
  type SiteCrawlGraphResponseDto,
  type SiteCrawlInternalLinksResponseDto,
  type SiteCrawlInventorySummaryDto,
  type SiteCrawlHealthReasonCountDto,
  type SiteCrawlAvailableScanDatesDto,
  type SiteCrawlNeighborsResponseDto,
  type SiteCrawlPageDto,
  type SiteCrawlPageAuditDto,
  type SiteCrawlPagesFilterState,
  type SiteCrawlPagesResponseDto,
  type SiteCrawlPlacementOccurrencesDto,
  type SiteCrawlStructureResponseDto,
  type SiteCrawlSummaryDto,
  type SiteHealthChangeRecordDto,
  type SiteHealthChangesResponseDto,
  type SiteHealthLinkKind,
  type SiteHealthPathResponseDto,
  type SiteHealthState,
  type SiteHealthTemplateDetection,
  type SiteHealthScansResponseDto,
  type SiteHealthSubgraphRelation,
  type SiteHealthSubgraphResponseDto,
  SITE_CRAWL_GRAPH_DEFAULT_MAX_EDGES,
  SITE_CRAWL_GRAPH_DEFAULT_MAX_NODES,
  SITE_CRAWL_GRAPH_MAX_EDGES,
  SITE_CRAWL_GRAPH_MAX_NODES,
  SITE_HEALTH_CHANGES_DEFAULT_LIMIT,
  SITE_HEALTH_CHANGES_MAX_LIMIT,
  SITE_HEALTH_PATH_DEFAULT_MAX_DEPTH,
  SITE_HEALTH_PATH_MAX_DEPTH,
  SITE_HEALTH_PATH_MAX_VISITED_NODES,
  SITE_HEALTH_SCANS_DEFAULT_LIMIT,
  SITE_HEALTH_SCANS_MAX_LIMIT,
  SITE_HEALTH_SUBGRAPH_DEFAULT_MAX_EDGES,
  SITE_HEALTH_SUBGRAPH_DEFAULT_MAX_NODES,
  SITE_HEALTH_SUBGRAPH_MAX_EDGES,
  SITE_HEALTH_SUBGRAPH_MAX_NODES,
} from '@canonry/canonry-contracts'
import { notProbeRun, resolveProject } from './helpers.js'
import { parseSiteAuditIssueQuery, readSiteAuditIssues } from './technical-aeo-issues.js'

const FETCHED_SITE_CRAWL_STATES: ReadonlySet<string> = new Set([
  ...SiteCrawlFetchedStates,
  // Snapshots published before the full-crawl contract used this aggregate
  // state. Keep historical structure counts truthful without admitting it to
  // the current crawler vocabulary.
  'fetched',
])

export interface TechnicalAeoRoutesOptions {
  /**
   * Fired after a `site-audit` run row is created. Wire this in the host server
   * to `executeSiteAudit(...).then(() => runCoordinator.onRunCompleted(...))`.
   */
  onSiteAuditRequested?: (runId: string, projectId: string, opts?: Partial<SiteAuditRunRequest>) => void
}

/** Run statuses that count as a real, surfaceable site audit. */
const SURFACEABLE_STATUSES = [RunStatuses.completed, RunStatuses.partial]

/**
 * The site-audit scorecards the dashboard surfaces for a project: completed or
 * partial scans, never a probe. Join `runs` on `siteAuditSnapshots.runId`. The
 * score trend and the trends read both use this, so they always chart the same
 * scans.
 */
export function surfaceableSiteAuditFilters(projectId: string): SQL[] {
  return [
    eq(siteAuditSnapshots.projectId, projectId),
    eq(runs.projectId, projectId),
    eq(runs.kind, RunKinds['site-audit']),
    inArray(runs.status, SURFACEABLE_STATUSES),
    notProbeRun(),
  ]
}

export function visibleCrawlFilters(projectId: string): SQL[] {
  return [
    eq(siteCrawlSnapshots.projectId, projectId),
    eq(runs.projectId, projectId),
    eq(runs.kind, RunKinds['site-audit']),
    inArray(runs.status, SURFACEABLE_STATUSES),
    notProbeRun(),
  ]
}

/** Read only the stop reason from this run's published crawl. */
export function storedPartialCrawl(db: FastifyInstance['db'], projectId: string, run: Pick<typeof runs.$inferSelect, 'id' | 'status'>) {
  if (run.status !== RunStatuses.partial) return undefined
  return db.select({ termination: siteCrawlSnapshots.termination }).from(siteCrawlSnapshots).where(and(
    eq(siteCrawlSnapshots.projectId, projectId),
    eq(siteCrawlSnapshots.runId, run.id),
  )).get()
}

/** The stored lifecycle stage of one scan, as its progress read and the setup read report it. */
export function siteAuditRunPhase(
  status: RunStatus,
  attempt: typeof siteCrawlAttempts.$inferSelect | undefined,
  layoutState: 'pending' | 'ready' | 'unavailable',
): SiteAuditRunPhase {
  switch (status) {
    case RunStatuses.queued:
      return 'queued'
    case RunStatuses.running:
      return (attempt?.pagesFetched ?? 0) > 0 ? 'checking' : 'discovering'
    case RunStatuses.completed:
      return attempt && layoutState === 'pending' ? 'arranging-map' : 'completed'
    case RunStatuses.partial:
      return attempt && layoutState === 'pending' ? 'arranging-map' : 'partial'
    case RunStatuses.failed:
      return 'failed'
    case RunStatuses.cancelled:
      return 'cancelled'
  }
}

function emptyScore(projectName: string): SiteAuditScoreDto {
  return {
    project: projectName,
    hasData: false,
    runId: null,
    runStatus: null,
    sitemapUrl: null,
    auditedAt: null,
    aggregateScore: 0,
    pagesDiscovered: 0,
    pagesAudited: 0,
    pagesSkipped: 0,
    pagesErrored: 0,
    deltaScore: null,
    trend: null,
    previousScore: null,
    previousAuditedAt: null,
    factors: [],
    crossCuttingIssues: [],
    prioritizedFixes: [],
  }
}

function parsePositiveInt(value: unknown, fallback: number, max: number): number {
  const n = typeof value === 'number' ? value : parseDecimalInteger(value)
  if (n === null || !Number.isSafeInteger(n) || n < 0) return fallback
  return Math.min(max, n)
}

function parseBoundedLimit(value: unknown, fallback: number, max: number): number {
  const parsed = parsePositiveInt(value, fallback, max)
  return Math.max(1, parsed)
}

/** Closed vocabulary: an unknown value is a request error, never an empty list. */
function parseSiteHealthState(value: unknown): SiteHealthState | null {
  if (value === undefined || value === '') return null
  const allowed = siteHealthStateSchema.safeParse(value)
  if (!allowed.success) {
    throw validationError(`"healthState" must be one of: ${siteHealthStateSchema.options.join(', ')}`)
  }
  return allowed.data
}

/** Closed vocabulary like `healthState`; an absent value keeps every crawled address. */
function parseUrlVersionFilter(value: unknown): SiteCrawlUrlVersionFilter {
  if (value === undefined || value === '') return SiteCrawlUrlVersionFilters.include
  const allowed = siteCrawlUrlVersionFilterSchema.safeParse(value)
  if (!allowed.success) {
    throw validationError(`"urlVersions" must be one of: ${siteCrawlUrlVersionFilterSchema.options.join(', ')}`)
  }
  return allowed.data
}

function parseBoolean(value: unknown): boolean | null {
  if (value === true || value === 'true' || value === '1') return true
  if (value === false || value === 'false' || value === '0') return false
  return null
}

/** Opaque offset cursor. Every list is bounded, and callers cannot select raw offsets. */
function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset })).toString('base64url')
}

function decodeCursor(value: unknown): number {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) return 0
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as { offset?: unknown }
    return typeof parsed.offset === 'number' && Number.isSafeInteger(parsed.offset) && parsed.offset >= 0
      ? Math.min(parsed.offset, 1_000_000)
      : 0
  } catch {
    return 0
  }
}

/** Date selects a snapshot identity, so combining it with a run ID is ambiguous. */
function parseCrawlDate(value: unknown, runId?: string): string | undefined {
  if (value === undefined) return undefined
  const parsed = calendarDateSchema.safeParse(value)
  if (!parsed.success) throw validationError('"date" must be a calendar date as YYYY-MM-DD')
  if (runId !== undefined) throw validationError('"date" and "runId" are mutually exclusive')
  return parsed.data
}

/** New page cursors preserve the resolved snapshot and effective filters; old offset cursors remain readable. */
function decodeCrawlPageCursor(value: unknown, selectionKey: string | null): number {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) return 0
  let parsed: { selectionKey?: unknown } | null
  try {
    parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as { selectionKey?: unknown } | null
  } catch {
    return 0
  }
  if (parsed?.selectionKey !== undefined && parsed.selectionKey !== selectionKey) {
    throw validationError('Crawl page cursor no longer matches the selected scan and filters; restart pagination')
  }
  return decodeCursor(value)
}

function normalizeParentPath(value: unknown): string {
  if (typeof value !== 'string' || value.trim() === '') return '/'
  const bare = value.trim().split(/[?#]/, 1)[0] ?? '/'
  const prefixed = bare.startsWith('/') ? bare : `/${bare}`
  const collapsed = prefixed.replace(/\/{2,}/g, '/')
  return collapsed.length > 1 && collapsed.endsWith('/') ? collapsed.slice(0, -1) : collapsed
}

/** A persisted crawl is capped by the run request contract at 50,000 pages. */
const MAX_STRUCTURE_SOURCE_ROWS = 50_000

/** Folder identity deliberately folds trailing slashes without changing URL identity. */
function structureHierarchyPath(path: string): string {
  if (path.length <= 1) return path
  return path.replace(/\/+$/, '') || '/'
}

/**
 * Project one persisted page into the immediate child folder below `parentPath`.
 * This stays in JS so path delimiters are never handed to a dialect-specific
 * SQL function (or to LIKE, where literal `%` and `_` become wildcards).
 */
function structureChildPath(parentPath: string, path: string): string | null {
  const hierarchyPath = structureHierarchyPath(path)
  if (hierarchyPath === parentPath) return null

  const relative = parentPath === '/'
    ? hierarchyPath.startsWith('/') ? hierarchyPath.slice(1) : ''
    : hierarchyPath.startsWith(`${parentPath}/`) ? hierarchyPath.slice(parentPath.length + 1) : ''
  if (relative.length === 0) return null

  const separator = relative.indexOf('/')
  const segment = separator === -1 ? relative : relative.slice(0, separator)
  return parentPath === '/' ? `/${segment}` : `${parentPath}/${segment}`
}

/** A site a scan covered, as the `site` filters name it. */
interface ScanSite {
  host: string
  main: boolean
}

/**
 * The sites a scan covered, main domain first: as the scan recorded them, or
 * the main domain alone for a scan made before scans recorded their sites.
 */
function scanSitesOf(snapshot: Pick<typeof siteCrawlSnapshots.$inferSelect, 'sites' | 'rootUrl'>): ScanSite[] {
  if (snapshot.sites?.length) return snapshot.sites.map(({ host, main }) => ({ host, main }))
  return [{ host: hostOf(snapshot.rootUrl) ?? snapshot.rootUrl, main: true }]
}

/**
 * The site a `site` filter names in this scan, or undefined when none was
 * asked for. Any form of the domain works (`www.`, a scheme or a path are
 * ignored). A site the scan did not cover is a 400 naming the ones it did, so
 * an empty list never passes for "this site has no pages".
 */
function resolveSiteFilter(
  snapshot: Pick<typeof siteCrawlSnapshots.$inferSelect, 'sites' | 'rootUrl'>,
  value: unknown,
): ScanSite | undefined {
  if (value === undefined || value === '') return undefined
  if (typeof value !== 'string') throw validationError('site must be provided once')
  const host = hostOf(value)
  const sites = scanSitesOf(snapshot)
  const match = host ? sites.find((site) => site.host === host) : undefined
  if (!match) {
    throw validationError(`This scan did not cover ${value.trim()}. It covered ${sites.map((site) => site.host).join(', ')}.`, {
      site: value,
      scanSites: sites.map((site) => site.host),
    })
  }
  return match
}

/** The page rows of one site. Main-domain rows carry no site, which is also every row of an older scan. */
function siteCondition(site: ScanSite): SQL {
  return site.main ? isNull(siteCrawlPages.site) : eq(siteCrawlPages.site, site.host)
}

function mapCrawlPage(row: typeof siteCrawlPages.$inferSelect): SiteCrawlPageDto {
  const site = row.site ?? hostOf(row.url)
  return {
    nodeKey: row.nodeKey,
    url: row.url,
    finalUrl: row.finalUrl,
    ...(site ? { site } : {}),
    path: row.path,
    parentPath: row.parentPath,
    discoverySource: row.discoverySource,
    fetchState: row.fetchState,
    httpStatus: row.httpStatus,
    canonicalUrl: row.canonicalUrl,
    indexabilityState: row.indexabilityState,
    indexabilityReasons: row.indexabilityReasons,
    auditState: row.auditState,
    auditScore: row.auditScore,
    inventoryEligible: row.inventoryEligible,
    depth: row.depth,
    inboundUniqueEdges: row.inboundUniqueEdges,
    outboundUniqueEdges: row.outboundUniqueEdges,
    inboundOccurrences: row.inboundOccurrences,
    outboundOccurrences: row.outboundOccurrences,
    linkScoreRaw: row.linkScoreRaw,
    linkScoreNormalized: row.linkScoreNormalized,
    healthState: deriveSiteHealthState(row),
    healthReason: deriveSiteHealthReason(row),
    urlVersionOf: row.urlVersionOf ?? null,
  }
}

/**
 * A scan stored before canonry kept the audit engine's per-factor share has no
 * `sharePct` in its JSON. That reads as not recorded (`null`), never as 0 and
 * never as the weight: weights are relative and do not add up to 100.
 */
function withRecordedShare<T extends { sharePct: number | null }>(factor: T): T {
  return { ...factor, sharePct: typeof factor.sharePct === 'number' ? factor.sharePct : null }
}

/** `sharePct` of what the average score lacks, to one decimal. Unknown without a recorded share. */
export function potentialPoints({ sharePct, avgScore }: { sharePct: number | null; avgScore: number }): number | null {
  return sharePct === null ? null : Math.round(sharePct * (100 - Math.min(100, Math.max(0, avgScore))) / 10) / 10
}

function mapCrawlPageAuditEvidence(row: typeof siteCrawlPages.$inferSelect): Pick<
  Extract<SiteCrawlPageAuditDto, { state: 'ready' }>,
  'evidenceState' | 'factors' | 'criticalDefects'
> {
  const fields = row.auditFields
  const rawFactors = Array.isArray(fields.factors) ? fields.factors : []
  const rawCriticalDefects = Array.isArray(fields.criticalDefects) ? fields.criticalDefects : []
  const parsedFactors = rawFactors.map((factor) => siteCrawlAuditFactorSchema.safeParse(factor))
  const parsedCriticalDefects = rawCriticalDefects.map((defect) => siteCrawlCriticalDefectSchema.safeParse(defect))
  const complete = fields.schemaVersion === '1.0'
    && Array.isArray(fields.factors)
    && Array.isArray(fields.criticalDefects)
    && parsedFactors.every((result) => result.success)
    && parsedCriticalDefects.every((result) => result.success)

  const factors = parsedFactors.flatMap((result, index) => {
    if (result.success) return [result.data]
    const legacy = siteAuditPageFactorSchema.safeParse(rawFactors[index])
    return legacy.success
      ? [{
          ...legacy.data,
          status: factorStatusFromScore(legacy.data.score),
          applicable: null,
          findings: [],
          recommendations: [],
        }]
      : []
  })

  return {
    evidenceState: complete ? 'complete' : 'scores-only',
    factors,
    criticalDefects: parsedCriticalDefects.flatMap((result) => result.success ? [result.data] : []),
  }
}

const LIVE_PAGE_HEALTH_CANDIDATE_LIMIT = 48
const LIVE_PAGE_HEALTH_EXAMPLE_LIMIT = 12

/**
 * The live preview intentionally projects no finding prose. Invalid or legacy
 * evidence is skipped rather than guessed, while an explicitly inapplicable
 * factor cannot make a page appear actionable.
 */
function countLivePageHealthChecks(auditFields: Record<string, unknown>): number {
  const rawFactors = Array.isArray(auditFields.factors) ? auditFields.factors : []
  const rawCriticalDefects = Array.isArray(auditFields.criticalDefects) ? auditFields.criticalDefects : []
  let checks = 0
  for (const rawFactor of rawFactors) {
    const factor = siteCrawlAuditFactorSchema.safeParse(rawFactor)
    if (factor.success && factor.data.applicable !== false && factor.data.status !== 'pass') checks++
  }
  for (const rawCriticalDefect of rawCriticalDefects) {
    if (siteCrawlCriticalDefectSchema.safeParse(rawCriticalDefect).success) checks++
  }
  return checks
}

/**
 * A link's placement counts, or null when this scan recorded none.
 *
 * The three columns are written together, so one NULL means the observation is
 * absent entirely. Zeros are a real, different answer: a redirect edge has no
 * position in a page, and an all-`unknown` link sits on a page that declares no
 * landmark. Coalescing absence to zeros would erase that distinction.
 */
function mapPlacementOccurrences(
  row: Pick<
    typeof siteCrawlEdges.$inferSelect,
    'placementNavigationOccurrences' | 'placementContentOccurrences' | 'placementUnknownOccurrences'
  >,
): SiteCrawlPlacementOccurrencesDto | null {
  const navigation = row.placementNavigationOccurrences
  const content = row.placementContentOccurrences
  const unknown = row.placementUnknownOccurrences
  if (navigation == null || content == null || unknown == null) return null
  return { navigation, content, unknown }
}

/**
 * The scan's detection state is required, not optional: which rule produced a
 * link's `isTemplate` is only answerable against the scan it belongs to, and a
 * count a consumer cannot attribute to a rule is exactly the thing this change
 * exists to prevent.
 */
function mapCrawlEdge(
  row: typeof siteCrawlEdges.$inferSelect,
  detection: SiteHealthTemplateDetection,
): SiteCrawlEdgeDto {
  const placementOccurrences = mapPlacementOccurrences(row)
  return {
    edgeKey: row.edgeKey,
    sourceNodeKey: row.sourceNodeKey,
    sourceUrl: row.sourceUrl,
    targetNodeKey: row.targetNodeKey,
    targetUrl: row.targetUrl,
    relation: row.relation,
    internal: row.internal,
    followable: row.followable,
    occurrences: row.occurrences,
    followableOccurrences: row.followableOccurrences,
    nofollowOccurrences: row.nofollowOccurrences,
    anchors: row.anchors,
    isTemplate: row.isTemplate,
    templateRatio: row.templateRatio,
    templateSource: templateLinkSource(detection, {
      isTemplate: row.isTemplate,
      templateRatio: row.templateRatio,
      placementOccurrences,
    }),
    placementOccurrences,
  }
}

/**
 * Whether nav/footer detection ran for this scan.
 *
 * A persisted value outside the closed set (a row written by a newer engine
 * image, say) is reported as unclassified rather than echoed raw: a consumer
 * keys copy off these values, and an unknown one must not read as `applied`.
 */
function templateDetectionOf(value: string | null): SiteHealthTemplateDetection {
  const parsed = siteHealthTemplateDetectionSchema.safeParse(value)
  return parsed.success ? parsed.data : SiteHealthTemplateDetections['unavailable-legacy-scan']
}

/** Closed vocabulary: an unknown value is a request error, never an empty list. */
function parseLinkKind(value: unknown): SiteHealthLinkKind {
  if (value === undefined || value === '') return SiteHealthLinkKinds.all
  const allowed = siteHealthLinkKindSchema.safeParse(value)
  if (!allowed.success) {
    throw validationError(`"linkKind" must be one of: ${siteHealthLinkKindSchema.options.join(', ')}`)
  }
  return allowed.data
}

/**
 * The `linkKind` filter, or undefined for `all`.
 *
 * A scan whose links were never classified holds NULL, and NULL is not `false`
 * in SQL, so an unclassified scan correctly matches NEITHER `content` nor
 * `template`. The response's `templateDetection` is what tells the caller that
 * the resulting empty list means "could not tell", not "none".
 */
function linkKindFilter(linkKind: SiteHealthLinkKind): SQL | undefined {
  if (linkKind === SiteHealthLinkKinds.content) return eq(siteCrawlEdges.isTemplate, false)
  if (linkKind === SiteHealthLinkKinds.template) return eq(siteCrawlEdges.isTemplate, true)
  return undefined
}

/** Distinct aliases bound graph edges to the caller's retained node ranks. */
const graphSourceNode = alias(siteCrawlGraphNodes, 'site_crawl_graph_source_node')
const graphTargetNode = alias(siteCrawlGraphNodes, 'site_crawl_graph_target_node')

interface CrawlDetailScope {
  projectId: string
  runId: string
  attemptId: string
}

interface SiteHealthChangeKeyRow {
  entity: 'page' | 'link'
  change: 'added' | 'removed' | 'changed'
  key: string
}

interface SiteHealthChangeCounts {
  added: number
  removed: number
  changed: number
}

interface SiteHealthChangesSummary {
  pages: SiteHealthChangeCounts
  links: SiteHealthChangeCounts
}

interface SiteHealthChangesCursor {
  v: 1
  fromRunId: string
  toRunId: string
  scope: 'all' | 'pages' | 'links'
  change: 'all' | 'added' | 'removed' | 'changed'
  entity: 'page' | 'link'
  key: string
}

/** SQLite null-safe semantic comparisons. The aliases are fixed by the bounded summary/keyset queries below. */
const PAGE_CHANGE_PREDICATE = sql`(
  current.url IS NOT previous.url
  OR current.final_url IS NOT previous.final_url
  OR current.path IS NOT previous.path
  OR current.parent_path IS NOT previous.parent_path
  OR current.discovery_source IS NOT previous.discovery_source
  OR current.fetch_state IS NOT previous.fetch_state
  OR current.http_status IS NOT previous.http_status
  OR current.canonical_url IS NOT previous.canonical_url
  OR current.indexability_state IS NOT previous.indexability_state
  OR current.indexability_reasons IS NOT previous.indexability_reasons
  OR current.audit_state IS NOT previous.audit_state
  OR current.audit_score IS NOT previous.audit_score
  OR current.inventory_eligible IS NOT previous.inventory_eligible
  OR current.depth IS NOT previous.depth
  OR current.inbound_unique_edges IS NOT previous.inbound_unique_edges
  OR current.outbound_unique_edges IS NOT previous.outbound_unique_edges
  OR current.inbound_occurrences IS NOT previous.inbound_occurrences
  OR current.outbound_occurrences IS NOT previous.outbound_occurrences
  OR current.link_score_raw IS NOT previous.link_score_raw
  OR current.link_score_normalized IS NOT previous.link_score_normalized
)`

const LINK_CHANGE_PREDICATE = sql`(
  current.source_node_key IS NOT previous.source_node_key
  OR current.source_url IS NOT previous.source_url
  OR current.target_node_key IS NOT previous.target_node_key
  OR current.target_url IS NOT previous.target_url
  OR current.relation IS NOT previous.relation
  OR current.followable IS NOT previous.followable
  OR current.occurrences IS NOT previous.occurrences
  OR current.followable_occurrences IS NOT previous.followable_occurrences
  OR current.nofollow_occurrences IS NOT previous.nofollow_occurrences
  OR current.anchors IS NOT previous.anchors
)`

function encodeSiteHealthChangesCursor(cursor: SiteHealthChangesCursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url')
}

function decodeSiteHealthChangesCursor(
  value: unknown,
  context: Pick<SiteHealthChangesCursor, 'fromRunId' | 'toRunId' | 'scope' | 'change'>,
): SiteHealthChangesCursor | null {
  if (value == null || value === '') return null
  if (typeof value !== 'string' || value.length > 2_048) throw validationError('Invalid Agent Readiness changes cursor')
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Partial<SiteHealthChangesCursor>
    const valid = parsed.v === 1
      && parsed.fromRunId === context.fromRunId
      && parsed.toRunId === context.toRunId
      && parsed.scope === context.scope
      && parsed.change === context.change
      && (parsed.entity === 'page' || parsed.entity === 'link')
      && typeof parsed.key === 'string'
      && parsed.key.length > 0
      && parsed.key.length <= 2_048
    if (!valid) throw new Error('context mismatch')
    return parsed as SiteHealthChangesCursor
  } catch {
    throw validationError('Agent Readiness changes cursor does not match this snapshot comparison and filter')
  }
}

function compareChangeKeys(left: SiteHealthChangeKeyRow, right: SiteHealthChangeKeyRow): number {
  return Buffer.compare(Buffer.from(left.key), Buffer.from(right.key))
}

function valueChanged(before: unknown, after: unknown): boolean {
  if (Array.isArray(before) || Array.isArray(after) || (before && typeof before === 'object') || (after && typeof after === 'object')) {
    return JSON.stringify(before) !== JSON.stringify(after)
  }
  return before !== after
}

const PAGE_CHANGE_FIELDS = [
  'url', 'finalUrl', 'path', 'parentPath', 'discoverySource', 'fetchState', 'httpStatus',
  'canonicalUrl', 'indexabilityState', 'indexabilityReasons', 'auditState', 'auditScore',
  'inventoryEligible', 'depth', 'inboundUniqueEdges', 'outboundUniqueEdges',
  'inboundOccurrences', 'outboundOccurrences', 'linkScoreRaw', 'linkScoreNormalized',
] as const satisfies ReadonlyArray<keyof SiteCrawlPageDto>

/**
 * `isTemplate` and `templateRatio` are deliberately absent. Both are derived
 * from the WHOLE scan, so adding one page shifts every ratio and comparing a
 * pre-detection scan to a classified one would mark every link changed. That
 * would drown the real link additions and removals this diff exists to show.
 */
const LINK_CHANGE_FIELDS = [
  'sourceNodeKey', 'sourceUrl', 'targetNodeKey', 'targetUrl', 'relation', 'internal',
  'followable', 'occurrences', 'followableOccurrences', 'nofollowOccurrences', 'anchors',
] as const satisfies ReadonlyArray<keyof SiteCrawlEdgeDto>

function changedFields<T extends Record<string, unknown>>(
  before: T | null,
  after: T | null,
  fields: readonly (keyof T)[],
): string[] {
  if (!before || !after) return []
  return fields.filter((field) => valueChanged(before[field], after[field])).map(String)
}

export async function technicalAeoRoutes(app: FastifyInstance, opts: TechnicalAeoRoutesOptions) {
  /**
   * Every Agent Readiness route answers at its canonical `agent-readiness` path
   * and at the deprecated `technical-aeo` alias, with one handler.
   */
  const agentReadinessRoutes = (suffix = ''): string[] =>
    AGENT_READINESS_PATH_SEGMENTS.map(segment => `/projects/:name/${segment}${suffix}`)


  /** Date hints describe visible persisted snapshots; they never select a substitute crawl. */
  const availableScanDatesFor = (projectId: string, requestedDate?: string): SiteCrawlAvailableScanDatesDto | undefined => {
    if (!requestedDate) return undefined
    const date = sql<string>`substr(${siteCrawlSnapshots.createdAt}, 1, 10)`
    const filters = visibleCrawlFilters(projectId)
    const allDates = and(...filters)
    const matchingDates = and(...filters, eq(sql<string>`substr(${siteCrawlSnapshots.createdAt}, 6, 5)`, requestedDate.slice(5)))
    const readDates = (where: SQL | undefined) => app.db.select({ date }).from(siteCrawlSnapshots)
      .innerJoin(runs, eq(siteCrawlSnapshots.runId, runs.id)).where(where).groupBy(date).orderBy(desc(date)).limit(10).all()
      .map(row => row.date)
    const countDates = (where: SQL | undefined) => app.db.select({ value: sql<number>`count(distinct ${date})` }).from(siteCrawlSnapshots)
      .innerJoin(runs, eq(siteCrawlSnapshots.runId, runs.id)).where(where).get()?.value ?? 0
    return { recentDates: readDates(allDates), totalDates: countDates(allDates),
      matchingMonthDayDates: readDates(matchingDates), matchingMonthDayTotal: countDates(matchingDates) }
  }

  /**
   * Latest UTC scan date, then complete scans, newest first; among incomplete
   * scans the largest observed page sample. Every complete scan covered the
   * whole site, so the newest is the current state: a rescan after a fix can
   * fetch fewer pages (a removed dead link was a fetched 404) and must still
   * replace the scan it corrects. `recordedBefore` replays that choice as it stood before an instant;
   * `scoredOnly` applies it to the crawls that also stored a scorecard, while
   * `runSelection` still counts and lists every crawl on the selected date.
   */
  const resolveCrawl = (
    projectId: string,
    runId?: string,
    requestedDate?: string,
    scope: { recordedBefore?: string; scoredOnly?: boolean } = {},
  ) => {
    const filters = visibleCrawlFilters(projectId)
    if (scope.recordedBefore) filters.push(lt(siteCrawlSnapshots.createdAt, scope.recordedBefore))
    // Null for an incomplete scan, so page count decides among those.
    const newestIfComplete = sql`case when ${siteCrawlSnapshots.complete} then ${siteCrawlSnapshots.createdAt} end`
    if (requestedDate) {
      const nextDate = new Date(`${requestedDate}T00:00:00.000Z`)
      nextDate.setUTCDate(nextDate.getUTCDate() + 1)
      filters.push(gte(siteCrawlSnapshots.createdAt, requestedDate), lt(siteCrawlSnapshots.createdAt, nextDate.toISOString()))
    }
    const selectionFilters = scope.scoredOnly
      ? [...filters, sql`exists (select 1 from ${siteAuditSnapshots} where ${siteAuditSnapshots.projectId} = ${siteCrawlSnapshots.projectId} and ${siteAuditSnapshots.runId} = ${siteCrawlSnapshots.runId})`]
      : filters
    const selected = app.db
      .select({ snapshot: siteCrawlSnapshots, runStatus: runs.status })
      .from(siteCrawlSnapshots)
      .innerJoin(runs, eq(siteCrawlSnapshots.runId, runs.id))
      .where(and(...selectionFilters, runId ? eq(siteCrawlSnapshots.runId, runId) : undefined))
      .orderBy(
        desc(sql`substr(${siteCrawlSnapshots.createdAt}, 1, 10)`),
        desc(siteCrawlSnapshots.complete),
        desc(newestIfComplete),
        desc(siteCrawlSnapshots.pagesFetched),
        desc(siteCrawlSnapshots.createdAt),
        desc(siteCrawlSnapshots.runId),
      )
      .limit(1)
      .get()
    if (!selected) return undefined
    const date = selected.snapshot.createdAt.slice(0, 10)
    const nextDate = new Date(`${date}T00:00:00.000Z`)
    nextDate.setUTCDate(nextDate.getUTCDate() + 1)
    const sameDate = and(...filters,
      gte(siteCrawlSnapshots.createdAt, date),
      lt(siteCrawlSnapshots.createdAt, nextDate.toISOString()),
    )
    const sameDateRunCount = app.db.select({ value: count() }).from(siteCrawlSnapshots)
      .innerJoin(runs, eq(siteCrawlSnapshots.runId, runs.id)).where(sameDate).get()?.value ?? 0
    const candidates = app.db.select({
      runId: siteCrawlSnapshots.runId, createdAt: siteCrawlSnapshots.createdAt,
      complete: siteCrawlSnapshots.complete, pages: siteCrawlSnapshots.pagesFetched,
    }).from(siteCrawlSnapshots).innerJoin(runs, eq(siteCrawlSnapshots.runId, runs.id))
      .where(sameDate).orderBy(desc(siteCrawlSnapshots.complete), desc(newestIfComplete), desc(siteCrawlSnapshots.pagesFetched),
        desc(siteCrawlSnapshots.createdAt), desc(siteCrawlSnapshots.runId)).limit(10).all()
    const runSelection: SiteAuditRunSelectionDto = {
      reason: runId ? 'explicit-run'
        : scope.scoredOnly ? 'latest-scored-scan'
          : requestedDate ? selected.snapshot.complete ? 'requested-date-complete' : 'requested-date-most-pages'
            : selected.snapshot.complete ? 'latest-date-complete' : 'latest-date-most-pages',
      date,
      sameDateRunCount,
      ambiguousDate: sameDateRunCount > 1,
      candidates,
      candidatesTruncated: sameDateRunCount > candidates.length,
    }
    return { ...selected, runSelection }
  }

  /**
   * The scorecard of the preferred crawl; on a default read where that crawl
   * stored none, of the preferred scored crawl; and with no scored crawl, of
   * the preferred legacy score-only audit. `recordedBefore` replays the
   * default choice as it stood before an instant.
   */
  const resolveAudit = (projectId: string, runId?: string, recordedBefore?: string) => {
    const filters = [
      ...surfaceableSiteAuditFilters(projectId),
      ...(recordedBefore ? [lt(siteAuditSnapshots.createdAt, recordedBefore)] : []),
    ]
    const complete = sql<boolean>`case when ${runs.status} = ${RunStatuses.completed} then 1 else 0 end`
    // Same policy as resolveCrawl: the newest completed audit, else the most pages audited.
    const newestIfComplete = sql`case when ${runs.status} = ${RunStatuses.completed} then ${siteAuditSnapshots.createdAt} end`
    const selectAudit = (pinnedRunId?: string) => app.db.select({ snap: siteAuditSnapshots, runStatus: runs.status })
      .from(siteAuditSnapshots).innerJoin(runs, eq(siteAuditSnapshots.runId, runs.id))
      .where(and(...filters, pinnedRunId ? eq(siteAuditSnapshots.runId, pinnedRunId) : undefined))
      .orderBy(desc(sql`substr(${siteAuditSnapshots.createdAt}, 1, 10)`), desc(complete), desc(newestIfComplete),
        desc(siteAuditSnapshots.pagesAudited), desc(siteAuditSnapshots.createdAt), desc(siteAuditSnapshots.runId))
      .limit(1).get()
    const auditOfCrawl = (target: ReturnType<typeof resolveCrawl>) => {
      const selected = target ? selectAudit(target.snapshot.runId) : undefined
      return target && selected ? { ...selected, runSelection: target.runSelection } : undefined
    }
    const crawl = resolveCrawl(projectId, runId, undefined, { recordedBefore })
    if (crawl) {
      // A partial crawl that audited no page stores no scorecard. A default
      // read then takes the preferred scored crawl by the same policy rather
      // than reporting that no audit exists; an explicit run stays pinned.
      const scored = auditOfCrawl(crawl)
        ?? (runId ? undefined : auditOfCrawl(resolveCrawl(projectId, undefined, undefined, { recordedBefore, scoredOnly: true })))
      if (scored || runId) return scored
    }
    const selected = selectAudit(runId)
    if (!selected) return undefined
    const date = selected.snap.createdAt.slice(0, 10)
    const nextDate = new Date(`${date}T00:00:00.000Z`)
    nextDate.setUTCDate(nextDate.getUTCDate() + 1)
    const sameDate = and(...filters, gte(siteAuditSnapshots.createdAt, date),
      lt(siteAuditSnapshots.createdAt, nextDate.toISOString()))
    const sameDateRunCount = app.db.select({ value: count() }).from(siteAuditSnapshots)
      .innerJoin(runs, eq(siteAuditSnapshots.runId, runs.id)).where(sameDate).get()?.value ?? 0
    const candidates = app.db.select({
      runId: siteAuditSnapshots.runId, createdAt: siteAuditSnapshots.createdAt,
      complete, pages: siteAuditSnapshots.pagesAudited,
    }).from(siteAuditSnapshots).innerJoin(runs, eq(siteAuditSnapshots.runId, runs.id))
      .where(sameDate).orderBy(desc(complete), desc(newestIfComplete), desc(siteAuditSnapshots.pagesAudited),
        desc(siteAuditSnapshots.createdAt), desc(siteAuditSnapshots.runId)).limit(10).all()
      .map(candidate => ({ ...candidate, complete: Boolean(candidate.complete) }))
    const runSelection: SiteAuditRunSelectionDto = {
      // A crawl exists here only when none stored a scorecard: this score is a fallback.
      reason: runId ? 'explicit-run' : crawl ? 'latest-scored-scan'
        : selected.runStatus === RunStatuses.completed ? 'latest-date-complete' : 'latest-date-most-pages',
      date,
      sameDateRunCount,
      ambiguousDate: sameDateRunCount > 1,
      candidates,
      candidatesTruncated: sameDateRunCount > candidates.length,
    }
    return { ...selected, runSelection }
  }

  const detailScopeFor = (projectId: string, snapshot: typeof siteCrawlSnapshots.$inferSelect): CrawlDetailScope | null => (
    snapshot.detailsAvailable && snapshot.attemptId
      ? { projectId, runId: snapshot.runId, attemptId: snapshot.attemptId }
      : null
  )

  /** Null once an old scan's links are removed, so none kept never reads as none found. */
  const linkScopeFor = (projectId: string, snapshot: typeof siteCrawlSnapshots.$inferSelect): CrawlDetailScope | null => (
    snapshot.linksRemovedAt ? null : detailScopeFor(projectId, snapshot)
  )

  /** SQL folds stored variants first; only the shared contract decides their primary health reason. */
  const crawlReasonGroups = (where: SQL | undefined) => {
    const canonicalOther = sql<number>`case when ${siteCrawlPages.canonicalNodeKey} is not null
      and ${siteCrawlPages.canonicalNodeKey} <> ${siteCrawlPages.nodeKey} then 1 else 0 end`
    const canonicalReason = sql<number>`exists (select 1 from json_each(${siteCrawlPages.indexabilityReasons})
      where value = ${SiteCrawlIndexabilityReasons.canonicalToOther})`
    // Six fetch states, four indexability states and three boolean inputs fit
    // within 256 groups. Refuse an unexpected legacy explosion rather than
    // truncating an exact total or materializing the full page payloads.
    const groups = app.db.select({
      fetchState: siteCrawlPages.fetchState,
      indexabilityState: siteCrawlPages.indexabilityState,
      inventoryEligible: siteCrawlPages.inventoryEligible,
      canonicalOther,
      canonicalReason,
      pages: count(),
      exampleUrl: sql<string>`min(${siteCrawlPages.url})`,
    }).from(siteCrawlPages).where(where).groupBy(
      siteCrawlPages.fetchState, siteCrawlPages.indexabilityState, siteCrawlPages.inventoryEligible,
      canonicalOther, canonicalReason,
    ).limit(257).all()
    if (groups.length > 256) throw validationError('Persisted crawl has too many distinct health-state variants to summarize')
    return groups.map(group => ({
      inventoryEligible: group.inventoryEligible,
      healthReason: deriveSiteHealthReason({
        fetchState: group.fetchState,
        indexabilityState: group.indexabilityState,
        indexabilityReasons: group.canonicalReason ? [SiteCrawlIndexabilityReasons.canonicalToOther] : [],
        // Preserve only the identity inequality tested by the canonical helper.
        nodeKey: 'source',
        canonicalNodeKey: group.canonicalOther ? 'other' : null,
      }),
      pages: group.pages,
      exampleUrl: group.exampleUrl,
    }))
  }

  const reasonCounts = (groups: ReturnType<typeof crawlReasonGroups>): SiteCrawlHealthReasonCountDto[] => {
    const counts = new Map<SiteCrawlHealthReasonCountDto['healthReason'], SiteCrawlHealthReasonCountDto>()
    for (const group of groups) {
      const existing = counts.get(group.healthReason)
      if (existing) {
        existing.pages += group.pages
        if (group.exampleUrl < existing.exampleUrl) existing.exampleUrl = group.exampleUrl
      } else counts.set(group.healthReason, { healthReason: group.healthReason, pages: group.pages, exampleUrl: group.exampleUrl })
    }
    return [...counts.values()].sort((a, b) => a.healthReason.localeCompare(b.healthReason))
  }

  const inventorySummaryFor = (scope: CrawlDetailScope | null): SiteCrawlInventorySummaryDto | null => {
    if (!scope) return null
    const inScope = and(eq(siteCrawlPages.projectId, scope.projectId),
      eq(siteCrawlPages.runId, scope.runId), eq(siteCrawlPages.attemptId, scope.attemptId))
    const groups = crawlReasonGroups(inScope)
    const total = groups.reduce((sum, group) => sum + group.pages, 0)
    const eligible = groups.reduce((sum, group) => sum + (group.inventoryEligible ? group.pages : 0), 0)
    const urlVersions = app.db.select({ value: count() }).from(siteCrawlPages)
      .where(and(inScope, isNotNull(siteCrawlPages.urlVersionOf))).get()?.value ?? 0
    // Skipped without a fetch, so counted on the attempt rather than as rows.
    const urlVersionsNotFetched = app.db.select({ value: siteCrawlAttempts.urlVersionsSkipped }).from(siteCrawlAttempts)
      .where(and(eq(siteCrawlAttempts.projectId, scope.projectId), eq(siteCrawlAttempts.runId, scope.runId),
        eq(siteCrawlAttempts.id, scope.attemptId))).get()?.value ?? 0
    return { scope: 'selected-snapshot', total, eligible, excluded: total - eligible,
      excludedReasons: reasonCounts(groups.filter(group => !group.inventoryEligible)), urlVersions, urlVersionsNotFetched }
  }

  /**
   * Which scan answered and whether it finished. A default read can land on a
   * crawl that stopped at its budget, so every crawl read says so rather than
   * letting a missing page or link pass for a site-wide absence.
   */
  const completenessOf = (target: NonNullable<ReturnType<typeof resolveCrawl>>) => ({
    complete: target.snapshot.complete,
    termination: target.snapshot.termination,
    runSelection: target.runSelection,
    ...(target.snapshot.linksRemovedAt ? { linksRemovedAt: target.snapshot.linksRemovedAt } : {}),
  })
  const NO_CRAWL_COMPLETENESS = { complete: false, termination: null }

  const pageInScope = (
    scope: CrawlDetailScope,
    selector: { nodeKey?: string; url?: string },
  ): typeof siteCrawlPages.$inferSelect | null => {
    if (!selector.nodeKey && !selector.url) return null
    return app.db.select().from(siteCrawlPages).where(and(
      eq(siteCrawlPages.projectId, scope.projectId),
      eq(siteCrawlPages.runId, scope.runId),
      eq(siteCrawlPages.attemptId, scope.attemptId),
      selector.nodeKey
        ? eq(siteCrawlPages.nodeKey, selector.nodeKey)
        : eq(siteCrawlPages.url, selector.url!),
    )).orderBy(asc(siteCrawlPages.nodeKey)).limit(1).get() ?? null
  }

  const rootPageInScope = (
    scope: CrawlDetailScope,
    rootUrl: string,
  ): typeof siteCrawlPages.$inferSelect | null => pageInScope(scope, { url: rootUrl }) ?? app.db
    .select().from(siteCrawlPages).where(and(
      eq(siteCrawlPages.projectId, scope.projectId),
      eq(siteCrawlPages.runId, scope.runId),
      eq(siteCrawlPages.attemptId, scope.attemptId),
      eq(siteCrawlPages.depth, 0),
    )).orderBy(asc(siteCrawlPages.nodeKey)).limit(1).get() ?? null

  /**
   * True when `runId` names a real, surfaceable, non-probe site-audit run in
   * this project. Every crawl-scoped read uses it to separate two very
   * different misses: a run that exists but predates crawl persistence (a
   * legacy score-only scan, which must answer with its honest no-crawl shape)
   * from a runId this project never had (which stays a 404).
   */
  const isSurfaceableAuditRun = (projectId: string, runId: string): boolean => Boolean(app.db
    .select({ id: runs.id })
    .from(runs)
    .where(and(
      eq(runs.id, runId),
      eq(runs.projectId, projectId),
      eq(runs.kind, RunKinds['site-audit']),
      inArray(runs.status, SURFACEABLE_STATUSES),
      notProbeRun(),
    ))
    .limit(1)
    .get())

  /** Refuse only a runId this project never surfaced; legacy scans fall through. */
  const assertKnownAuditRun = (projectId: string, runId: string | undefined): void => {
    if (runId && !isSurfaceableAuditRun(projectId, runId)) throw notFound('Site crawl run', runId)
  }

  /** Legacy rows are a scorecard only: they never stand in for a crawl graph. */
  const hasLegacyAudit = (projectId: string): boolean => Boolean(app.db
    .select({ runId: siteAuditSnapshots.runId })
    .from(siteAuditSnapshots)
    .innerJoin(runs, eq(siteAuditSnapshots.runId, runs.id))
    .where(and(
      eq(siteAuditSnapshots.projectId, projectId),
      eq(runs.projectId, projectId),
      eq(runs.kind, RunKinds['site-audit']),
      inArray(runs.status, SURFACEABLE_STATUSES),
      notProbeRun(),
    ))
    .limit(1)
    .get())

  const emptyCrawlSummary = (projectName: string, legacyAuditAvailable: boolean): SiteCrawlSummaryDto => ({
    project: projectName,
    hasCrawlData: false,
    legacyAuditAvailable,
    runId: null,
    inventorySummary: null,
    runStatus: null,
    requestedRootUrl: null,
    rootUrl: null,
    effectiveOptions: {},
    complete: false,
    termination: null,
    detailsAvailable: false,
    counts: { pagesDiscovered: 0, pagesFetched: 0, pagesEligible: 0, edges: 0, findings: 0 },
    deadLinks: { state: 'unavailable' },
  })

  // GET /projects/:name/agent-readiness — latest scorecard, or one historical run, + delta vs prior run.
  for (const path of agentReadinessRoutes()) app.get<{
    Params: { name: string }
    Querystring: { runId?: string }
  }>(path, async (request): Promise<SiteAuditScoreDto> => {
    const project = resolveProject(app.db, request.params.name)
    const latest = resolveAudit(project.id, request.query.runId)

    if (!latest) {
      const crawl = resolveCrawl(project.id, request.query.runId)
      if (!crawl && request.query.runId) throw notFound('Site audit run', request.query.runId)
      return crawl ? {
        ...emptyScore(project.name), runId: crawl.snapshot.runId, runStatus: crawl.runStatus as RunStatus,
        runSelection: crawl.runSelection,
      } : emptyScore(project.name)
    }

    const snap = latest.snap
    // The scorecard a default read returned just before this one was recorded.
    // Replaying the selection keeps a scan it passed over (a partial beside a
    // complete scan from the same day) from becoming the baseline. A partial
    // recorded earlier that same day is passed over by this complete scan
    // too, so the baseline is then the default from before that date.
    const replayed = resolveAudit(project.id, undefined, snap.createdAt)
    const date = snap.createdAt.slice(0, 10)
    const previous = replayed && latest.runStatus === RunStatuses.completed
      && replayed.runStatus !== RunStatuses.completed && replayed.snap.createdAt.startsWith(date)
      ? resolveAudit(project.id, undefined, `${date}T00:00:00.000Z`)?.snap ?? null
      : replayed?.snap ?? null
    // The sites a scorecard scored: its crawl's sites with a scored page, or
    // the main domain alone for a scan that recorded none (or had no crawl).
    const crawlSitesOf = (runId: string) => app.db
      .select({ sites: siteCrawlSnapshots.sites, rootUrl: siteCrawlSnapshots.rootUrl }).from(siteCrawlSnapshots)
      .where(and(eq(siteCrawlSnapshots.projectId, project.id), eq(siteCrawlSnapshots.runId, runId)))
      .get()
    const scoredSitesOf = (crawl: ReturnType<typeof crawlSitesOf>): string[] => crawl?.sites?.length
      ? crawl.sites.filter((site) => site.pagesAudited > 0).map((site) => site.host).sort()
      : [hostOf(crawl?.rootUrl ?? project.canonicalDomain) ?? project.canonicalDomain]
    const currentCrawl = crawlSitesOf(snap.runId)
    // A score over other sites is not the same measurement: no change is
    // claimed between them. A site added, removed or not reached counts.
    const sitesChanged = previous !== null
      && scoredSitesOf(currentCrawl).join('\n') !== scoredSitesOf(crawlSitesOf(previous.runId)).join('\n')
    const deltaScore = previous && !sitesChanged ? snap.aggregateScore - previous.aggregateScore : null
    const trend = deltaScore == null
      ? null
      : deltaScore > 0
        ? SiteAuditTrendDirections.up
        : deltaScore < 0
          ? SiteAuditTrendDirections.down
          : SiteAuditTrendDirections.flat

    const affectedPageRanking: NonNullable<SiteAuditScoreDto['affectedPageRanking']> = {
      basis: 'pages-below-pass', scope: 'audited-pages', pagesAudited: snap.pagesAudited,
      items: [], unavailableFactorIds: [],
    }
    for (const factor of snap.factorAverages) {
      if (!Number.isInteger(factor.pagesFailing) || factor.pagesFailing < 0
        || !Number.isInteger(factor.pagesPartial) || factor.pagesPartial < 0) {
        affectedPageRanking.unavailableFactorIds.push(factor.id)
        continue
      }
      affectedPageRanking.items.push({
        factorId: factor.id, pagesBelowPass: factor.pagesFailing + factor.pagesPartial,
        pagesFailing: factor.pagesFailing, pagesPartial: factor.pagesPartial,
      })
    }
    affectedPageRanking.items.sort((a, b) => b.pagesBelowPass - a.pagesBelowPass || a.factorId.localeCompare(b.factorId))
    affectedPageRanking.unavailableFactorIds.sort()
    // Each site's score comes from the crawl that stored this scorecard.
    const scannedSites = currentCrawl?.sites ?? null

    return {
      project: project.name,
      hasData: true,
      runId: snap.runId,
      runStatus: latest.runStatus as RunStatus,
      sitemapUrl: snap.sitemapUrl,
      auditedAt: snap.auditedAt,
      aggregateScore: snap.aggregateScore,
      pagesDiscovered: snap.pagesDiscovered,
      pagesAudited: snap.pagesAudited,
      pagesSkipped: snap.pagesSkipped,
      pagesErrored: snap.pagesErrored,
      deltaScore,
      trend,
      previousScore: previous?.aggregateScore ?? null,
      previousAuditedAt: previous?.auditedAt ?? null,
      ...(sitesChanged ? { deltaUnavailableReason: 'sites-changed' as const } : {}),
      runSelection: latest.runSelection,
      factors: snap.factorAverages.map(factor => ({
        ...withRecordedShare(factor),
        potentialPoints: potentialPoints(withRecordedShare(factor)),
        status: factorStatusFromDistribution(factor),
      })),
      affectedPageRanking,
      crossCuttingIssues: snap.crossCuttingIssues,
      prioritizedFixes: snap.prioritizedFixes,
      ...(scannedSites ? {
        sites: scannedSites.map(({ host, main, aggregateScore, pagesAudited }) => ({ host, main, aggregateScore, pagesAudited })),
      } : {}),
    }
  })

  // GET /projects/:name/agent-readiness/pages — per-page breakdown of the latest or selected run.
  for (const path of agentReadinessRoutes('/pages')) app.get<{
    Params: { name: string }
    Querystring: { runId?: string; status?: string; sort?: string; limit?: string; offset?: string }
  }>(path, async (request): Promise<SiteAuditPagesResponseDto> => {
    const project = resolveProject(app.db, request.params.name)

    const latest = resolveAudit(project.id, request.query.runId)

    if (!latest) {
      const crawl = resolveCrawl(project.id, request.query.runId)
      if (!crawl && request.query.runId) throw notFound('Site audit run', request.query.runId)
      return { project: project.name, runId: crawl?.snapshot.runId ?? null, auditedAt: null, total: 0, pages: [],
        ...(crawl ? { runSelection: crawl.runSelection } : {}),
      }
    }

    const statusFilter = request.query.status === 'success' || request.query.status === 'error'
      ? request.query.status
      : null
    const conds = [eq(siteAuditPages.projectId, project.id), eq(siteAuditPages.runId, latest.snap.runId)]
    if (statusFilter) conds.push(eq(siteAuditPages.status, statusFilter))
    const where = and(...conds)

    const totalRow = app.db.select({ value: count() }).from(siteAuditPages).where(where).get()
    const total = totalRow?.value ?? 0

    const limit = parsePositiveInt(request.query.limit, 100, 500)
    const offset = parsePositiveInt(request.query.offset, 0, Number.MAX_SAFE_INTEGER)
    const orderBy = request.query.sort === 'score-desc'
      ? desc(siteAuditPages.overallScore)
      : request.query.sort === 'url'
        ? asc(siteAuditPages.url)
        : asc(siteAuditPages.overallScore)

    const rows = app.db
      .select()
      .from(siteAuditPages)
      .where(where)
      .orderBy(orderBy)
      .limit(limit)
      .offset(offset)
      .all()

    const pages: SiteAuditPageDto[] = rows.map((row) => ({
      url: row.url,
      overallScore: row.overallScore,
      status: row.status === 'error' ? 'error' : 'success',
      error: row.error,
      factors: row.factors.map(withRecordedShare),
    }))

    return { project: project.name, runId: latest.snap.runId, auditedAt: latest.snap.auditedAt, runSelection: latest.runSelection, total, pages }
  })

  // GET /projects/:name/agent-readiness/trend — aggregate score over time (oldest-first).
  for (const path of agentReadinessRoutes('/trend')) app.get<{
    Params: { name: string }
    Querystring: { limit?: string }
  }>(path, async (request): Promise<SiteAuditTrendResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const limit = parsePositiveInt(request.query.limit, 30, 365)

    const rows = app.db
      .select({
        runId: siteAuditSnapshots.runId,
        auditedAt: siteAuditSnapshots.auditedAt,
        aggregateScore: siteAuditSnapshots.aggregateScore,
        pagesAudited: siteAuditSnapshots.pagesAudited,
      })
      .from(siteAuditSnapshots)
      .innerJoin(runs, eq(siteAuditSnapshots.runId, runs.id))
      .where(and(...surfaceableSiteAuditFilters(project.id)))
      .orderBy(desc(siteAuditSnapshots.createdAt))
      .limit(limit)
      .all()

    return { project: project.name, points: rows.reverse() }
  })

  // GET /projects/:name/agent-readiness/crawl — persisted crawl metadata only;
  // legacy scorecard rows never fabricate a graph-shaped response.
  for (const path of agentReadinessRoutes('/crawl')) app.get<{
    Params: { name: string }
    Querystring: { runId?: string; date?: string }
  }>(path, async (request): Promise<SiteCrawlSummaryDto> => {
    const project = resolveProject(app.db, request.params.name)
    const requestedDate = parseCrawlDate(request.query.date, request.query.runId)
    const target = resolveCrawl(project.id, request.query.runId, requestedDate)
    const legacyAuditAvailable = hasLegacyAudit(project.id)
    if (!target) {
      assertKnownAuditRun(project.id, request.query.runId)
      return { ...emptyCrawlSummary(project.name, legacyAuditAvailable), requestedDate,
        availableScanDates: availableScanDatesFor(project.id, requestedDate) }
    }

    const snapshot = target.snapshot
    const deadLinks = !snapshot.checkDeadLinks || snapshot.deadLinkState === 'disabled'
      ? { state: 'disabled' as const }
      : snapshot.deadLinkState === 'complete'
        ? { state: 'complete' as const, checked: snapshot.deadLinksChecked, found: snapshot.deadLinksFound, unverified: snapshot.deadLinksUnverified }
        : snapshot.deadLinkState === 'partial'
          ? { state: 'partial' as const, checked: snapshot.deadLinksChecked, found: snapshot.deadLinksFound, unverified: snapshot.deadLinksUnverified }
          : { state: 'unavailable' as const }

    return {
      project: project.name,
      hasCrawlData: true,
      legacyAuditAvailable,
      runId: snapshot.runId,
      requestedDate,
      inventorySummary: inventorySummaryFor(detailScopeFor(project.id, snapshot)),
      runStatus: target.runStatus as RunStatus,
      requestedRootUrl: snapshot.requestedRootUrl,
      rootUrl: snapshot.rootUrl,
      crawlSchemaVersion: snapshot.crawlSchemaVersion,
      engineVersion: snapshot.engineVersion,
      normalizationVersion: snapshot.normalizationVersion,
      indexabilityVersion: snapshot.indexabilityVersion,
      linkScoreVersion: snapshot.linkScoreVersion,
      effectiveOptions: snapshot.effectiveOptions,
      ...completenessOf(target),
      detailsAvailable: snapshot.detailsAvailable,
      counts: {
        pagesDiscovered: snapshot.pagesDiscovered,
        pagesFetched: snapshot.pagesFetched,
        pagesEligible: snapshot.pagesEligible,
        edges: snapshot.edgesDiscovered,
        internalLinks: mapLinkTotal(project.id, snapshot),
        findings: snapshot.findingsCount,
      },
      deadLinks,
      ...(snapshot.sites ? { sites: snapshot.sites } : {}),
    }
  })

  /** The links between mapped pages once the site map is built, the same total the graph read reports. */
  function mapLinkTotal(projectId: string, snapshot: { runId: string; attemptId: string | null }): number | null {
    if (!snapshot.attemptId) return null
    const layout = app.db.select({ state: siteCrawlGraphLayouts.state, layoutVersion: siteCrawlGraphLayouts.layoutVersion, totalEdges: siteCrawlGraphLayouts.totalEdges })
      .from(siteCrawlGraphLayouts)
      .where(and(
        eq(siteCrawlGraphLayouts.projectId, projectId),
        eq(siteCrawlGraphLayouts.runId, snapshot.runId),
        eq(siteCrawlGraphLayouts.attemptId, snapshot.attemptId),
      ))
      .limit(1).get()
    return layout?.state === 'ready' && layout.layoutVersion ? layout.totalEdges : null
  }

  // GET /projects/:name/agent-readiness/graph — the persisted Agent Readiness
  // projection. Sampling and ForceAtlas2 run exactly once at snapshot publish;
  // reads only scan the bounded 20k/50k derived tables.
  for (const path of agentReadinessRoutes('/graph')) app.get<{
    Params: { name: string }
    Querystring: { runId?: string; maxNodes?: string; maxEdges?: string; linkKind?: string }
  }>(path, async (request, reply): Promise<SiteCrawlGraphResponseDto | void> => {
    const project = resolveProject(app.db, request.params.name)
    const linkKind = parseLinkKind(request.query.linkKind)
    const target = resolveCrawl(project.id, request.query.runId)
    if (!target) {
      assertKnownAuditRun(project.id, request.query.runId)
      return {
        project: project.name, hasCrawlData: false, runId: null, ...NO_CRAWL_COMPLETENESS, rootNodeKey: null,
        layout: { state: 'unavailable', version: null, reason: 'no-crawl' },
        // Nothing was classified because nothing was crawled.
        templateDetection: SiteHealthTemplateDetections['unavailable-legacy-scan'],
        linkKind,
        totalNodes: 0, totalEdges: 0, totalTemplateEdges: 0, totalContentEdges: 0,
        nodes: [], edges: [], omittedNodes: 0, omittedEdges: 0, sampled: false,
      }
    }

    const snapshot = target.snapshot
    const templateDetection = templateDetectionOf(snapshot.templateDetection)
    if (!snapshot.detailsAvailable || !snapshot.attemptId || snapshot.linksRemovedAt) {
      return {
        project: project.name, hasCrawlData: true, runId: snapshot.runId, ...completenessOf(target), rootNodeKey: null,
        layout: { state: 'unavailable', version: null, reason: 'details-unavailable' },
        templateDetection, linkKind,
        totalNodes: 0, totalEdges: 0, totalTemplateEdges: 0, totalContentEdges: 0,
        nodes: [], edges: [], omittedNodes: 0, omittedEdges: 0, sampled: false,
      }
    }
    // The home page is the one node an operator always needs to find, so its
    // identity is server-owned rather than guessed from a path or a depth.
    const rootNodeKey = rootPageInScope(
      { projectId: project.id, runId: snapshot.runId, attemptId: snapshot.attemptId },
      snapshot.rootUrl,
    )?.nodeKey ?? null

    const persistedLayout = app.db.select().from(siteCrawlGraphLayouts).where(and(
      eq(siteCrawlGraphLayouts.projectId, project.id),
      eq(siteCrawlGraphLayouts.runId, snapshot.runId),
      eq(siteCrawlGraphLayouts.attemptId, snapshot.attemptId),
    )).limit(1).get()
    if (!persistedLayout) {
      return {
        project: project.name, hasCrawlData: true, runId: snapshot.runId, ...completenessOf(target), rootNodeKey,
        layout: { state: 'unavailable', version: null, reason: 'legacy-snapshot' },
        templateDetection, linkKind,
        totalNodes: 0, totalEdges: 0, totalTemplateEdges: 0, totalContentEdges: 0,
        nodes: [], edges: [], omittedNodes: 0, omittedEdges: 0, sampled: false,
      }
    }
    if (persistedLayout.state !== 'ready' || !persistedLayout.layoutVersion) {
      const totalNodes = persistedLayout.totalNodes
      const totalEdges = persistedLayout.totalEdges
      return {
        project: project.name, hasCrawlData: true, runId: snapshot.runId, ...completenessOf(target), rootNodeKey,
        layout: {
          state: 'unavailable', version: null,
          reason: persistedLayout.failureCode === 'empty-crawl' ? 'empty-crawl' : 'layout-failed',
        },
        templateDetection, linkKind,
        totalNodes,
        totalEdges,
        totalTemplateEdges: persistedLayout.totalTemplateEdges,
        totalContentEdges: Math.max(0, totalEdges - persistedLayout.totalTemplateEdges),
        nodes: [], edges: [], omittedNodes: totalNodes, omittedEdges: totalEdges,
        sampled: totalNodes > 0 || totalEdges > 0,
      }
    }

    const maxNodes = parseBoundedLimit(request.query.maxNodes, SITE_CRAWL_GRAPH_DEFAULT_MAX_NODES, SITE_CRAWL_GRAPH_MAX_NODES)
    const maxEdges = parseBoundedLimit(request.query.maxEdges, SITE_CRAWL_GRAPH_DEFAULT_MAX_EDGES, SITE_CRAWL_GRAPH_MAX_EDGES)

    // Published crawl snapshots and their ForceAtlas2 layouts are immutable.
    // Validate ETag before reading up to 20k nodes + 50k edges from SQLite so
    // repeat dashboard tab opens return 304 Not Modified in O(1).
    const etag = `W/"site-graph:${snapshot.runId}:${snapshot.attemptId}:${persistedLayout.layoutVersion}:${maxNodes}:${maxEdges}:${linkKind}"`
    reply.header('ETag', etag)
    reply.header('Cache-Control', 'private, max-age=300')
    const ifNoneMatch = request.headers['if-none-match']
    if (typeof ifNoneMatch === 'string') {
      const normalizedTarget = etag.replace(/^W\//, '')
      const matches = ifNoneMatch.split(',').some((tag) => {
        const trimmed = tag.trim()
        return trimmed === '*' || trimmed.replace(/^W\//, '') === normalizedTarget
      })
      if (matches) {
        reply.status(304).send()
        return
      }
    }
    const graphScope = [
      eq(siteCrawlGraphNodes.projectId, project.id),
      eq(siteCrawlGraphNodes.runId, snapshot.runId),
      eq(siteCrawlGraphNodes.attemptId, snapshot.attemptId),
    ]
    const nodeRows = app.db.select({
      nodeKey: siteCrawlPages.nodeKey,
      url: siteCrawlPages.url,
      path: siteCrawlPages.path,
      depth: siteCrawlPages.depth,
      indexabilityState: siteCrawlPages.indexabilityState,
      indexabilityReasons: siteCrawlPages.indexabilityReasons,
      canonicalNodeKey: siteCrawlPages.canonicalNodeKey,
      fetchState: siteCrawlPages.fetchState,
      auditState: siteCrawlPages.auditState,
      auditScore: siteCrawlPages.auditScore,
      inventoryEligible: siteCrawlPages.inventoryEligible,
      inboundUniqueEdges: siteCrawlPages.inboundUniqueEdges,
      outboundUniqueEdges: siteCrawlPages.outboundUniqueEdges,
      linkScoreNormalized: siteCrawlPages.linkScoreNormalized,
      x: siteCrawlGraphNodes.x,
      y: siteCrawlGraphNodes.y,
    }).from(siteCrawlGraphNodes).innerJoin(siteCrawlPages, and(
      eq(siteCrawlPages.projectId, siteCrawlGraphNodes.projectId),
      eq(siteCrawlPages.runId, siteCrawlGraphNodes.runId),
      eq(siteCrawlPages.attemptId, siteCrawlGraphNodes.attemptId),
      eq(siteCrawlPages.nodeKey, siteCrawlGraphNodes.nodeKey),
    )).where(and(...graphScope, lt(siteCrawlGraphNodes.sampleRank, maxNodes)))
      .orderBy(asc(siteCrawlGraphNodes.sampleRank)).all()
    const nodes = nodeRows.map(({ indexabilityReasons, canonicalNodeKey, ...row }) => ({
      ...row,
      healthState: deriveSiteHealthState({ ...row, indexabilityReasons, canonicalNodeKey }),
      healthReason: deriveSiteHealthReason({ ...row, indexabilityReasons, canonicalNodeKey }),
    }))
    // The map keeps template links in the payload and hides them client side,
    // so switching them on costs no refetch and cannot move a node. A caller
    // that wants a smaller payload asks for one with `linkKind`.
    const graphLinkKindFilter = linkKind === SiteHealthLinkKinds.all
      ? undefined
      : eq(siteCrawlGraphEdges.isTemplate, linkKind === SiteHealthLinkKinds.template)
    const edges = app.db.select({
      edgeKey: siteCrawlGraphEdges.edgeKey,
      sourceNodeKey: siteCrawlGraphEdges.sourceNodeKey,
      targetNodeKey: siteCrawlGraphEdges.targetNodeKey,
      followable: siteCrawlGraphEdges.followable,
      occurrences: siteCrawlGraphEdges.occurrences,
      isTemplate: siteCrawlGraphEdges.isTemplate,
    }).from(siteCrawlGraphEdges)
      .innerJoin(graphSourceNode, and(
        eq(graphSourceNode.projectId, siteCrawlGraphEdges.projectId),
        eq(graphSourceNode.runId, siteCrawlGraphEdges.runId),
        eq(graphSourceNode.attemptId, siteCrawlGraphEdges.attemptId),
        eq(graphSourceNode.nodeKey, siteCrawlGraphEdges.sourceNodeKey),
        lt(graphSourceNode.sampleRank, maxNodes),
      ))
      .innerJoin(graphTargetNode, and(
        eq(graphTargetNode.projectId, siteCrawlGraphEdges.projectId),
        eq(graphTargetNode.runId, siteCrawlGraphEdges.runId),
        eq(graphTargetNode.attemptId, siteCrawlGraphEdges.attemptId),
        eq(graphTargetNode.nodeKey, siteCrawlGraphEdges.targetNodeKey),
        lt(graphTargetNode.sampleRank, maxNodes),
      ))
      .where(and(
        eq(siteCrawlGraphEdges.projectId, project.id),
        eq(siteCrawlGraphEdges.runId, snapshot.runId),
        eq(siteCrawlGraphEdges.attemptId, snapshot.attemptId),
        lt(siteCrawlGraphEdges.sampleRank, maxEdges),
        graphLinkKindFilter,
      ))
      .orderBy(asc(siteCrawlGraphEdges.sampleRank)).all()
    const totalNodes = persistedLayout.totalNodes
    const totalEdges = persistedLayout.totalEdges
    const totalTemplateEdges = persistedLayout.totalTemplateEdges
    const omittedNodes = Math.max(0, totalNodes - nodes.length)
    const omittedEdges = Math.max(0, totalEdges - edges.length)
    return {
      project: project.name,
      hasCrawlData: true,
      runId: snapshot.runId,
      ...completenessOf(target),
      rootNodeKey,
      layout: {
        state: 'ready',
        version: persistedLayout.layoutVersion,
        computedAt: persistedLayout.createdAt,
        templateLinksExcluded: persistedLayout.templateLinksExcluded,
      },
      templateDetection,
      linkKind,
      totalNodes,
      // Deliberately still every graph-compatible link, whatever `linkKind`
      // asked for. The two counts below split it; none of the three moves
      // because a caller narrowed the payload.
      totalEdges,
      totalTemplateEdges,
      totalContentEdges: Math.max(0, totalEdges - totalTemplateEdges),
      nodes,
      edges,
      omittedNodes,
      omittedEdges,
      sampled: omittedNodes > 0 || omittedEdges > 0,
    }
  })

  // GET /projects/:name/agent-readiness/subgraph — a bounded canonical
  // neighborhood for agents. It deliberately excludes visualization layout.
  for (const path of agentReadinessRoutes('/subgraph')) app.get<{
    Params: { name: string }
    Querystring: {
      runId?: string
      nodeKey?: string
      url?: string
      hops?: string
      maxNodes?: string
      maxEdges?: string
    }
  }>(path, async (request): Promise<SiteHealthSubgraphResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const hops = Math.min(3, parsePositiveInt(request.query.hops, 1, 3))
    const maxNodes = parseBoundedLimit(
      request.query.maxNodes,
      SITE_HEALTH_SUBGRAPH_DEFAULT_MAX_NODES,
      SITE_HEALTH_SUBGRAPH_MAX_NODES,
    )
    const maxEdges = parseBoundedLimit(
      request.query.maxEdges,
      SITE_HEALTH_SUBGRAPH_DEFAULT_MAX_EDGES,
      SITE_HEALTH_SUBGRAPH_MAX_EDGES,
    )
    const target = resolveCrawl(project.id, request.query.runId)
    const empty = (
      state: 'no-crawl' | 'details-unavailable',
      runId: string | null,
      hasCrawlData: boolean,
      complete: boolean,
      termination: string | null,
    ): SiteHealthSubgraphResponseDto => ({
      project: project.name,
      hasCrawlData,
      runId,
      complete,
      termination,
      state,
      focusNodeKey: null,
      focusUrl: null,
      hops,
      totalNodes: 0,
      totalEdges: 0,
      nodes: [],
      edges: [],
      omittedNodes: 0,
      omittedEdges: 0,
      countAccuracy: state === 'no-crawl' ? 'exact' : 'lower-bound',
      truncated: false,
    })
    if (!target) {
      assertKnownAuditRun(project.id, request.query.runId)
      return empty('no-crawl', null, false, false, null)
    }
    const snapshot = target.snapshot
    const scope = linkScopeFor(project.id, snapshot)
    if (!scope) return empty('details-unavailable', snapshot.runId, true, snapshot.complete, snapshot.termination)

    const explicitFocus = Boolean(request.query.nodeKey || request.query.url)
    const focus = explicitFocus
      ? pageInScope(scope, { nodeKey: request.query.nodeKey, url: request.query.url })
      : rootPageInScope(scope, snapshot.rootUrl)
    if (!focus) {
      if (explicitFocus) throw notFound('Site crawl page', request.query.nodeKey ?? request.query.url!)
      return {
        ...empty('details-unavailable', snapshot.runId, true, snapshot.complete, snapshot.termination),
        truncated: false,
      }
    }

    const distances = new Map<string, number>([[focus.nodeKey, 0]])
    const directRelations = new Map<string, Exclude<SiteHealthSubgraphRelation, 'focus' | 'transitive'>>()
    const edgeRows = new Map<string, typeof siteCrawlEdges.$inferSelect>()
    const omittedNodeKeys = new Set<string>()
    const omittedEdgeKeys = new Set<string>()
    const seenEdgeKeys = new Set<string>()
    let frontier = [focus.nodeKey]
    let queryTruncated = false

    for (let distance = 0; distance < hops && frontier.length > 0; distance += 1) {
      const candidates = app.db.select().from(siteCrawlEdges).where(and(
        eq(siteCrawlEdges.projectId, scope.projectId),
        eq(siteCrawlEdges.runId, scope.runId),
        eq(siteCrawlEdges.attemptId, scope.attemptId),
        eq(siteCrawlEdges.internal, true),
        isNotNull(siteCrawlEdges.targetNodeKey),
        or(
          inArray(siteCrawlEdges.sourceNodeKey, frontier),
          inArray(siteCrawlEdges.targetNodeKey, frontier),
        ),
      )).orderBy(asc(siteCrawlEdges.edgeKey))
        .limit(maxEdges + maxNodes + 1)
        .all()
      if (candidates.length > maxEdges + maxNodes) queryTruncated = true

      const next = new Set<string>()
      for (const edge of candidates.slice(0, maxEdges + maxNodes)) {
        if (!edge.targetNodeKey || seenEdgeKeys.has(edge.edgeKey)) continue
        seenEdgeKeys.add(edge.edgeKey)
        const sourceInFrontier = frontier.includes(edge.sourceNodeKey)
        const neighborKey = sourceInFrontier ? edge.targetNodeKey : edge.sourceNodeKey
        if (!distances.has(neighborKey)) {
          if (distances.size < maxNodes) {
            distances.set(neighborKey, distance + 1)
            next.add(neighborKey)
          } else {
            omittedNodeKeys.add(neighborKey)
          }
        }
        if (distance === 0 && neighborKey !== focus.nodeKey) {
          const direction = edge.sourceNodeKey === focus.nodeKey ? 'outbound' : 'inbound'
          const prior = directRelations.get(neighborKey)
          directRelations.set(neighborKey, prior && prior !== direction ? 'both' : direction)
        }
        if (distances.has(edge.sourceNodeKey) && distances.has(edge.targetNodeKey)) {
          if (edgeRows.size < maxEdges) edgeRows.set(edge.edgeKey, edge)
          else omittedEdgeKeys.add(edge.edgeKey)
        } else {
          omittedEdgeKeys.add(edge.edgeKey)
        }
      }
      frontier = [...next].sort()
    }

    const nodeKeys = [...distances.keys()]
    const pageRows = nodeKeys.length === 0 ? [] : app.db.select().from(siteCrawlPages).where(and(
      eq(siteCrawlPages.projectId, scope.projectId),
      eq(siteCrawlPages.runId, scope.runId),
      eq(siteCrawlPages.attemptId, scope.attemptId),
      inArray(siteCrawlPages.nodeKey, nodeKeys),
    )).all()
    const persistedNodeKeys = new Set(pageRows.map((row) => row.nodeKey))
    // Traversal visits edges adjacent to the previous frontier. Links wholly
    // within the final hop are never visited, so a cheap bounded probe keeps
    // an induced-neighborhood edge count from being presented as exact.
    const outermostNodeKeys = pageRows
      .filter((row) => distances.get(row.nodeKey) === hops)
      .map((row) => row.nodeKey)
    const omittedOutermostEdge = outermostNodeKeys.length === 0
      ? undefined
      : app.db.select({ edgeKey: siteCrawlEdges.edgeKey }).from(siteCrawlEdges).where(and(
        eq(siteCrawlEdges.projectId, scope.projectId),
        eq(siteCrawlEdges.runId, scope.runId),
        eq(siteCrawlEdges.attemptId, scope.attemptId),
        eq(siteCrawlEdges.internal, true),
        isNotNull(siteCrawlEdges.targetNodeKey),
        inArray(siteCrawlEdges.sourceNodeKey, outermostNodeKeys),
        inArray(siteCrawlEdges.targetNodeKey, outermostNodeKeys),
      )).limit(1).get()
    if (omittedOutermostEdge && !seenEdgeKeys.has(omittedOutermostEdge.edgeKey)) {
      omittedEdgeKeys.add(omittedOutermostEdge.edgeKey)
    }
    const nodes = pageRows.map((row) => ({
      ...mapCrawlPage(row),
      distance: distances.get(row.nodeKey) ?? 0,
      relationToFocus: row.nodeKey === focus.nodeKey
        ? 'focus' as const
        : directRelations.get(row.nodeKey) ?? 'transitive' as const,
    })).sort((a, b) => a.distance - b.distance || a.nodeKey.localeCompare(b.nodeKey))
    // Parsed once for the scan, not once per edge: it is a property of the
    // snapshot, and every other call site already reads it that way.
    const subgraphDetection = templateDetectionOf(snapshot.templateDetection)
    const edges = [...edgeRows.values()]
      .filter((edge) => edge.targetNodeKey && persistedNodeKeys.has(edge.sourceNodeKey) && persistedNodeKeys.has(edge.targetNodeKey))
      .sort((a, b) => a.edgeKey.localeCompare(b.edgeKey))
      .map((row) => mapCrawlEdge(row, subgraphDetection))
    const omittedNodes = omittedNodeKeys.size + Math.max(0, distances.size - pageRows.length)
    const omittedEdges = omittedEdgeKeys.size + (queryTruncated ? 1 : 0) + Math.max(0, edgeRows.size - edges.length)
    const truncated = omittedNodes > 0 || omittedEdges > 0
    return {
      project: project.name,
      hasCrawlData: true,
      runId: snapshot.runId,
      ...completenessOf(target),
      state: 'ready',
      focusNodeKey: focus.nodeKey,
      focusUrl: focus.url,
      hops,
      totalNodes: nodes.length + omittedNodes,
      totalEdges: edges.length + omittedEdges,
      nodes,
      edges,
      omittedNodes,
      omittedEdges,
      countAccuracy: truncated ? 'lower-bound' : 'exact',
      truncated,
    }
  })

  // GET /projects/:name/agent-readiness/path — directed shortest path over
  // followable internal anchor links, with a hard exploration budget.
  for (const path of agentReadinessRoutes('/path')) app.get<{
    Params: { name: string }
    Querystring: {
      runId?: string
      fromNodeKey?: string
      fromUrl?: string
      toNodeKey?: string
      toUrl?: string
      maxDepth?: string
    }
  }>(path, async (request): Promise<SiteHealthPathResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const maxDepth = parseBoundedLimit(
      request.query.maxDepth,
      SITE_HEALTH_PATH_DEFAULT_MAX_DEPTH,
      SITE_HEALTH_PATH_MAX_DEPTH,
    )
    if (!request.query.toNodeKey && !request.query.toUrl) {
      throw validationError('toNodeKey or toUrl is required')
    }
    const target = resolveCrawl(project.id, request.query.runId)
    if (!target) {
      assertKnownAuditRun(project.id, request.query.runId)
      return {
        project: project.name, runId: null, state: 'no-crawl', from: null, to: null,
        complete: false, termination: null,
        maxDepth, visitedNodes: 0, nodes: [], edges: [],
      }
    }
    const snapshot = target.snapshot
    const scope = linkScopeFor(project.id, snapshot)
    if (!scope) {
      return {
        project: project.name, runId: snapshot.runId, state: 'details-unavailable', from: null, to: null,
        ...completenessOf(target),
        maxDepth, visitedNodes: 0, nodes: [], edges: [],
      }
    }
    const explicitFrom = Boolean(request.query.fromNodeKey || request.query.fromUrl)
    const fromPage = explicitFrom
      ? pageInScope(scope, { nodeKey: request.query.fromNodeKey, url: request.query.fromUrl })
      : rootPageInScope(scope, snapshot.rootUrl)
    if (!fromPage) throw notFound('Site crawl page', request.query.fromNodeKey ?? request.query.fromUrl ?? snapshot.rootUrl)
    const toPage = pageInScope(scope, { nodeKey: request.query.toNodeKey, url: request.query.toUrl })
    if (!toPage) throw notFound('Site crawl page', request.query.toNodeKey ?? request.query.toUrl!)
    const reference = (row: typeof siteCrawlPages.$inferSelect) => ({
      nodeKey: row.nodeKey,
      url: row.url,
      path: row.path,
    })

    const predecessor = new Map<string, { nodeKey: string; edge: typeof siteCrawlEdges.$inferSelect }>()
    const visited = new Set<string>([fromPage.nodeKey])
    let frontier = [fromPage.nodeKey]
    let found = fromPage.nodeKey === toPage.nodeKey
    let truncated = false

    for (let depth = 0; depth < maxDepth && frontier.length > 0 && !found; depth += 1) {
      const candidates = app.db.select().from(siteCrawlEdges).where(and(
        eq(siteCrawlEdges.projectId, scope.projectId),
        eq(siteCrawlEdges.runId, scope.runId),
        eq(siteCrawlEdges.attemptId, scope.attemptId),
        eq(siteCrawlEdges.internal, true),
        eq(siteCrawlEdges.followable, true),
        eq(siteCrawlEdges.relation, 'anchor'),
        isNotNull(siteCrawlEdges.targetNodeKey),
        inArray(siteCrawlEdges.sourceNodeKey, frontier),
      )).orderBy(asc(siteCrawlEdges.edgeKey))
        .limit(SITE_HEALTH_PATH_MAX_VISITED_NODES + 1)
        .all()
      if (candidates.length > SITE_HEALTH_PATH_MAX_VISITED_NODES) truncated = true

      const candidateTargetKeys = [...new Set(candidates
        .map((edge) => edge.targetNodeKey)
        .filter((nodeKey): nodeKey is string => nodeKey != null))]
      const persistedTargetKeys = new Set(candidateTargetKeys.length === 0 ? [] : app.db
        .select({ nodeKey: siteCrawlPages.nodeKey })
        .from(siteCrawlPages)
        .where(and(
          eq(siteCrawlPages.projectId, scope.projectId),
          eq(siteCrawlPages.runId, scope.runId),
          eq(siteCrawlPages.attemptId, scope.attemptId),
          inArray(siteCrawlPages.nodeKey, candidateTargetKeys),
        )).all().map((row) => row.nodeKey))
      const next = new Set<string>()
      for (const edge of candidates.slice(0, SITE_HEALTH_PATH_MAX_VISITED_NODES)) {
        if (!edge.targetNodeKey || !persistedTargetKeys.has(edge.targetNodeKey) || visited.has(edge.targetNodeKey)) continue
        if (visited.size >= SITE_HEALTH_PATH_MAX_VISITED_NODES) {
          truncated = true
          break
        }
        visited.add(edge.targetNodeKey)
        predecessor.set(edge.targetNodeKey, { nodeKey: edge.sourceNodeKey, edge })
        next.add(edge.targetNodeKey)
        if (edge.targetNodeKey === toPage.nodeKey) {
          found = true
          break
        }
      }
      frontier = [...next].sort()
    }

    if (!found) {
      return {
        project: project.name,
        runId: snapshot.runId,
        ...completenessOf(target),
        state: truncated || frontier.length > 0 ? 'truncated' : 'unreachable',
        from: reference(fromPage),
        to: reference(toPage),
        maxDepth,
        visitedNodes: visited.size,
        nodes: [],
        edges: [],
      }
    }

    const pathKeys = [toPage.nodeKey]
    const pathEdges: Array<typeof siteCrawlEdges.$inferSelect> = []
    while (pathKeys[0] !== fromPage.nodeKey) {
      const step = predecessor.get(pathKeys[0]!)
      if (!step) break
      pathEdges.unshift(step.edge)
      pathKeys.unshift(step.nodeKey)
    }
    const pathRows = app.db.select().from(siteCrawlPages).where(and(
      eq(siteCrawlPages.projectId, scope.projectId),
      eq(siteCrawlPages.runId, scope.runId),
      eq(siteCrawlPages.attemptId, scope.attemptId),
      inArray(siteCrawlPages.nodeKey, pathKeys),
    )).all()
    const pageByKey = new Map(pathRows.map((row) => [row.nodeKey, row]))
    const pathDetection = templateDetectionOf(snapshot.templateDetection)
    return {
      project: project.name,
      runId: snapshot.runId,
      ...completenessOf(target),
      state: 'found',
      from: reference(fromPage),
      to: reference(toPage),
      maxDepth,
      visitedNodes: visited.size,
      nodes: pathKeys.map((key) => mapCrawlPage(pageByKey.get(key)!)),
      edges: pathEdges.map((row) => mapCrawlEdge(row, pathDetection)),
    }
  })

  // GET /projects/:name/agent-readiness/changes — exact canonical page/link
  // changes between two immutable complete snapshots. ForceAtlas2 x/y are not
  // part of identity and never create a change.
  for (const path of agentReadinessRoutes('/changes')) app.get<{
    Params: { name: string }
    Querystring: {
      fromRunId?: string
      toRunId?: string
      scope?: string
      change?: string
      cursor?: string
      limit?: string
    }
  }>(path, async (request): Promise<SiteHealthChangesResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const scopeFilter = request.query.scope ?? 'all'
    if (scopeFilter !== 'all' && scopeFilter !== 'pages' && scopeFilter !== 'links') {
      throw validationError('scope must be all, pages, or links')
    }
    const changeFilter = request.query.change ?? 'all'
    if (changeFilter !== 'all' && changeFilter !== 'added' && changeFilter !== 'removed' && changeFilter !== 'changed') {
      throw validationError('change must be all, added, removed, or changed')
    }

    const completeSnapshotFilters = [
      eq(siteCrawlSnapshots.projectId, project.id),
      eq(runs.projectId, project.id),
      eq(runs.kind, RunKinds['site-audit']),
      eq(runs.status, RunStatuses.completed),
      eq(siteCrawlSnapshots.complete, true),
      notProbeRun(),
    ]
    const afterTarget = request.query.toRunId
      ? resolveCrawl(project.id, request.query.toRunId)
      : app.db.select({ snapshot: siteCrawlSnapshots, runStatus: runs.status })
        .from(siteCrawlSnapshots)
        .innerJoin(runs, eq(siteCrawlSnapshots.runId, runs.id))
        .where(and(...completeSnapshotFilters))
        .orderBy(desc(siteCrawlSnapshots.createdAt), desc(siteCrawlSnapshots.runId))
        .limit(1)
        .get()
    if (request.query.toRunId && !afterTarget) throw notFound('Site crawl run', request.query.toRunId)
    const beforeTarget = request.query.fromRunId
      ? resolveCrawl(project.id, request.query.fromRunId)
      : afterTarget
        ? app.db.select({ snapshot: siteCrawlSnapshots, runStatus: runs.status })
          .from(siteCrawlSnapshots)
          .innerJoin(runs, eq(siteCrawlSnapshots.runId, runs.id))
          .where(and(
            ...completeSnapshotFilters,
            or(
              lt(siteCrawlSnapshots.createdAt, afterTarget.snapshot.createdAt),
              and(
                eq(siteCrawlSnapshots.createdAt, afterTarget.snapshot.createdAt),
                lt(siteCrawlSnapshots.runId, afterTarget.snapshot.runId),
              ),
            ),
          ))
          .orderBy(desc(siteCrawlSnapshots.createdAt), desc(siteCrawlSnapshots.runId))
          .limit(1)
          .get()
        : undefined
    if (request.query.fromRunId && !beforeTarget) throw notFound('Site crawl run', request.query.fromRunId)
    if (!afterTarget) {
      // No complete crawl to compare is not the same as no crawl: a project
      // whose every scan stopped at its budget has crawls, just none that a
      // diff can be trusted on.
      const latestCrawl = resolveCrawl(project.id)
      if (latestCrawl) {
        return {
          project: project.name, state: 'unavailable', reason: 'partial-not-comparable',
          fromRunId: null, toRunId: latestCrawl.snapshot.runId,
        }
      }
      return { project: project.name, state: 'unavailable', reason: 'no-crawl', fromRunId: null, toRunId: null }
    }
    if (!beforeTarget) {
      return {
        project: project.name, state: 'unavailable', reason: 'insufficient-history',
        fromRunId: null, toRunId: afterTarget.snapshot.runId,
      }
    }

    const beforeSnapshot = beforeTarget.snapshot
    const afterSnapshot = afterTarget.snapshot
    if (beforeSnapshot.runId === afterSnapshot.runId) {
      throw validationError('fromRunId and toRunId must identify different crawls')
    }
    const crawlOrder = beforeSnapshot.createdAt.localeCompare(afterSnapshot.createdAt)
    if (crawlOrder > 0 || (crawlOrder === 0 && beforeSnapshot.runId >= afterSnapshot.runId)) {
      throw validationError('fromRunId must identify a crawl earlier than toRunId')
    }
    if (!beforeSnapshot.complete || !afterSnapshot.complete
      || beforeTarget.runStatus !== RunStatuses.completed || afterTarget.runStatus !== RunStatuses.completed) {
      return {
        project: project.name, state: 'unavailable', reason: 'partial-not-comparable',
        fromRunId: beforeSnapshot.runId, toRunId: afterSnapshot.runId,
      }
    }
    const scopeOf = scopeFilter === 'pages' ? detailScopeFor : linkScopeFor
    const beforeScope = scopeOf(project.id, beforeSnapshot)
    const afterScope = scopeOf(project.id, afterSnapshot)
    if (!beforeScope || !afterScope) {
      return {
        project: project.name, state: 'unavailable', reason: 'details-unavailable',
        fromRunId: beforeSnapshot.runId, toRunId: afterSnapshot.runId,
      }
    }

    const versions = {
      crawlSchema: [beforeSnapshot.crawlSchemaVersion, afterSnapshot.crawlSchemaVersion],
      normalization: [beforeSnapshot.normalizationVersion, afterSnapshot.normalizationVersion],
      indexability: [beforeSnapshot.indexabilityVersion, afterSnapshot.indexabilityVersion],
      linkScore: [beforeSnapshot.linkScoreVersion, afterSnapshot.linkScoreVersion],
    } as const
    const mismatchedVersions = Object.entries(versions)
      .filter(([, pair]) => pair[0] !== pair[1])
      .map(([name]) => name)
    if (mismatchedVersions.length > 0) {
      return {
        project: project.name, state: 'incompatible', reason: 'incompatible-versions',
        fromRunId: beforeSnapshot.runId, toRunId: afterSnapshot.runId, mismatchedVersions,
      }
    }

    const cursor = decodeSiteHealthChangesCursor(request.query.cursor, {
      fromRunId: beforeSnapshot.runId,
      toRunId: afterSnapshot.runId,
      scope: scopeFilter,
      change: changeFilter,
    })
    const loadSummary = (): SiteHealthChangesSummary => {
      type AfterCounts = { added: number; changed: number }
      type RemovedCount = { removed: number }
      const includeAdded = changeFilter === 'all' || changeFilter === 'added'
      const includeRemoved = changeFilter === 'all' || changeFilter === 'removed'
      const includeChanged = changeFilter === 'all' || changeFilter === 'changed'
      const zero = (): SiteHealthChangeCounts => ({ added: 0, removed: 0, changed: 0 })
      const summary: SiteHealthChangesSummary = { pages: zero(), links: zero() }

      if (scopeFilter !== 'links') {
        if (includeAdded || includeChanged) {
          const addedExpression = includeAdded
            ? sql`COALESCE(SUM(CASE WHEN previous.id IS NULL THEN 1 ELSE 0 END), 0)`
            : sql`0`
          const changedExpression = includeChanged
            ? sql`COALESCE(SUM(CASE WHEN previous.id IS NOT NULL AND ${PAGE_CHANGE_PREDICATE} THEN 1 ELSE 0 END), 0)`
            : sql`0`
          const [counts = { added: 0, changed: 0 }] = app.db.all<AfterCounts>(sql`
            SELECT ${addedExpression} AS added, ${changedExpression} AS changed
            FROM site_crawl_pages AS current
            LEFT JOIN site_crawl_pages AS previous
              ON previous.project_id = ${beforeScope.projectId}
              AND previous.run_id = ${beforeScope.runId}
              AND previous.attempt_id = ${beforeScope.attemptId}
              AND previous.node_key = current.node_key
            WHERE current.project_id = ${afterScope.projectId}
              AND current.run_id = ${afterScope.runId}
              AND current.attempt_id = ${afterScope.attemptId}
          `)
          summary.pages.added = Number(counts.added)
          summary.pages.changed = Number(counts.changed)
        }
        if (includeRemoved) {
          const [counts = { removed: 0 }] = app.db.all<RemovedCount>(sql`
            SELECT COUNT(*) AS removed
            FROM site_crawl_pages AS previous
            LEFT JOIN site_crawl_pages AS current
              ON current.project_id = ${afterScope.projectId}
              AND current.run_id = ${afterScope.runId}
              AND current.attempt_id = ${afterScope.attemptId}
              AND current.node_key = previous.node_key
            WHERE previous.project_id = ${beforeScope.projectId}
              AND previous.run_id = ${beforeScope.runId}
              AND previous.attempt_id = ${beforeScope.attemptId}
              AND current.id IS NULL
          `)
          summary.pages.removed = Number(counts.removed)
        }
      }

      if (scopeFilter !== 'pages') {
        if (includeAdded || includeChanged) {
          const addedExpression = includeAdded
            ? sql`COALESCE(SUM(CASE WHEN previous.id IS NULL THEN 1 ELSE 0 END), 0)`
            : sql`0`
          const changedExpression = includeChanged
            ? sql`COALESCE(SUM(CASE WHEN previous.id IS NOT NULL AND ${LINK_CHANGE_PREDICATE} THEN 1 ELSE 0 END), 0)`
            : sql`0`
          const [counts = { added: 0, changed: 0 }] = app.db.all<AfterCounts>(sql`
            SELECT ${addedExpression} AS added, ${changedExpression} AS changed
            FROM site_crawl_edges AS current
            LEFT JOIN site_crawl_edges AS previous
              ON previous.project_id = ${beforeScope.projectId}
              AND previous.run_id = ${beforeScope.runId}
              AND previous.attempt_id = ${beforeScope.attemptId}
              AND previous.internal = 1
              AND previous.edge_key = current.edge_key
            WHERE current.project_id = ${afterScope.projectId}
              AND current.run_id = ${afterScope.runId}
              AND current.attempt_id = ${afterScope.attemptId}
              AND current.internal = 1
          `)
          summary.links.added = Number(counts.added)
          summary.links.changed = Number(counts.changed)
        }
        if (includeRemoved) {
          const [counts = { removed: 0 }] = app.db.all<RemovedCount>(sql`
            SELECT COUNT(*) AS removed
            FROM site_crawl_edges AS previous
            LEFT JOIN site_crawl_edges AS current
              ON current.project_id = ${afterScope.projectId}
              AND current.run_id = ${afterScope.runId}
              AND current.attempt_id = ${afterScope.attemptId}
              AND current.internal = 1
              AND current.edge_key = previous.edge_key
            WHERE previous.project_id = ${beforeScope.projectId}
              AND previous.run_id = ${beforeScope.runId}
              AND previous.attempt_id = ${beforeScope.attemptId}
              AND previous.internal = 1
              AND current.id IS NULL
          `)
          summary.links.removed = Number(counts.removed)
        }
      }
      return summary
    }
    const summary = cursor ? null : loadSummary()
    const limit = parseBoundedLimit(request.query.limit, SITE_HEALTH_CHANGES_DEFAULT_LIMIT, SITE_HEALTH_CHANGES_MAX_LIMIT)
    const sumCounts = (counts: SiteHealthChangeCounts): number => counts.added + counts.removed + counts.changed
    const total = summary
      ? sumCounts(summary.pages) + sumCounts(summary.links)
      : null
    const collectEntity = (
      entity: 'page' | 'link',
      afterKey: string,
      wanted: number,
    ): SiteHealthChangeKeyRow[] => {
      if (wanted <= 0) return []
      const includeAfter = changeFilter === 'all' || changeFilter === 'added' || changeFilter === 'changed'
      const includeRemoved = changeFilter === 'all' || changeFilter === 'removed'
      const table = entity === 'page' ? 'site_crawl_pages' : 'site_crawl_edges'
      const keyColumn = entity === 'page' ? 'node_key' : 'edge_key'
      const internalCurrent = entity === 'link' ? sql`AND current.internal = 1` : sql``
      const internalPreviousJoin = entity === 'link' ? sql`AND previous.internal = 1` : sql``
      const internalPrevious = entity === 'link' ? sql`AND previous.internal = 1` : sql``
      const internalCurrentJoin = entity === 'link' ? sql`AND current.internal = 1` : sql``
      const difference = entity === 'page' ? PAGE_CHANGE_PREDICATE : LINK_CHANGE_PREDICATE
      const afterKind = changeFilter === 'added'
        ? sql`previous.id IS NULL`
        : changeFilter === 'changed'
          ? sql`previous.id IS NOT NULL AND ${difference}`
          : sql`previous.id IS NULL OR (previous.id IS NOT NULL AND ${difference})`
      const afterRows = includeAfter ? app.db.all<SiteHealthChangeKeyRow>(sql`
        SELECT ${entity} AS entity,
          CASE WHEN previous.id IS NULL THEN 'added' ELSE 'changed' END AS change,
          current.${sql.raw(keyColumn)} AS key
        FROM ${sql.raw(table)} AS current
        LEFT JOIN ${sql.raw(table)} AS previous
          ON previous.project_id = ${beforeScope.projectId}
          AND previous.run_id = ${beforeScope.runId}
          AND previous.attempt_id = ${beforeScope.attemptId}
          ${internalPreviousJoin}
          AND previous.${sql.raw(keyColumn)} = current.${sql.raw(keyColumn)}
        WHERE current.project_id = ${afterScope.projectId}
          AND current.run_id = ${afterScope.runId}
          AND current.attempt_id = ${afterScope.attemptId}
          ${internalCurrent}
          AND current.${sql.raw(keyColumn)} > ${afterKey}
          AND (${afterKind})
        ORDER BY current.${sql.raw(keyColumn)} ASC
        LIMIT ${wanted}
      `) : []
      const removedRows = includeRemoved ? app.db.all<SiteHealthChangeKeyRow>(sql`
        SELECT ${entity} AS entity, 'removed' AS change, previous.${sql.raw(keyColumn)} AS key
        FROM ${sql.raw(table)} AS previous
        LEFT JOIN ${sql.raw(table)} AS current
          ON current.project_id = ${afterScope.projectId}
          AND current.run_id = ${afterScope.runId}
          AND current.attempt_id = ${afterScope.attemptId}
          ${internalCurrentJoin}
          AND current.${sql.raw(keyColumn)} = previous.${sql.raw(keyColumn)}
        WHERE previous.project_id = ${beforeScope.projectId}
          AND previous.run_id = ${beforeScope.runId}
          AND previous.attempt_id = ${beforeScope.attemptId}
          ${internalPrevious}
          AND previous.${sql.raw(keyColumn)} > ${afterKey}
          AND current.id IS NULL
        ORDER BY previous.${sql.raw(keyColumn)} ASC
        LIMIT ${wanted}
      `) : []
      const merged: SiteHealthChangeKeyRow[] = []
      let afterIndex = 0
      let removedIndex = 0
      while (merged.length < wanted && (afterIndex < afterRows.length || removedIndex < removedRows.length)) {
        const afterRow = afterRows.at(afterIndex)
        const removedRow = removedRows.at(removedIndex)
        if (!removedRow || (afterRow && compareChangeKeys(afterRow, removedRow) <= 0)) {
          merged.push(afterRow!)
          afterIndex += 1
        } else {
          merged.push(removedRow)
          removedIndex += 1
        }
      }
      return merged
    }

    const keyRows: SiteHealthChangeKeyRow[] = []
    const wanted = limit + 1
    if (scopeFilter !== 'links' && cursor?.entity !== 'link') {
      keyRows.push(...collectEntity('page', cursor?.entity === 'page' ? cursor.key : '', wanted))
    }
    if (keyRows.length < wanted && scopeFilter !== 'pages') {
      keyRows.push(...collectEntity('link', cursor?.entity === 'link' ? cursor.key : '', wanted - keyRows.length))
    }
    const visibleKeys = keyRows.slice(0, limit)
    const pageKeys = visibleKeys.filter((row) => row.entity === 'page').map((row) => row.key)
    const linkKeys = visibleKeys.filter((row) => row.entity === 'link').map((row) => row.key)
    const pageRowsFor = (scope: CrawlDetailScope) => pageKeys.length === 0 ? [] : app.db
      .select().from(siteCrawlPages).where(and(
        eq(siteCrawlPages.projectId, scope.projectId),
        eq(siteCrawlPages.runId, scope.runId),
        eq(siteCrawlPages.attemptId, scope.attemptId),
        inArray(siteCrawlPages.nodeKey, pageKeys),
      )).all()
    const edgeRowsFor = (scope: CrawlDetailScope) => linkKeys.length === 0 ? [] : app.db
      .select().from(siteCrawlEdges).where(and(
        eq(siteCrawlEdges.projectId, scope.projectId),
        eq(siteCrawlEdges.runId, scope.runId),
        eq(siteCrawlEdges.attemptId, scope.attemptId),
        eq(siteCrawlEdges.internal, true),
        inArray(siteCrawlEdges.edgeKey, linkKeys),
      )).all()
    const beforePages = new Map(pageRowsFor(beforeScope).map((row) => [row.nodeKey, mapCrawlPage(row)]))
    const afterPages = new Map(pageRowsFor(afterScope).map((row) => [row.nodeKey, mapCrawlPage(row)]))
    // Each side is attributed against ITS OWN scan. The two can disagree: a
    // re-crawl on a newer engine classifies by placement while the older side
    // is still ubiquity, and a link that "changed" because the rule changed
    // must be readable as exactly that.
    const beforeDetection = templateDetectionOf(beforeSnapshot.templateDetection)
    const afterDetection = templateDetectionOf(afterSnapshot.templateDetection)
    const beforeLinks = new Map(edgeRowsFor(beforeScope).map((row) => [row.edgeKey, mapCrawlEdge(row, beforeDetection)]))
    const afterLinks = new Map(edgeRowsFor(afterScope).map((row) => [row.edgeKey, mapCrawlEdge(row, afterDetection)]))
    const changes: SiteHealthChangeRecordDto[] = visibleKeys.map((row) => {
      if (row.entity === 'page') {
        const before = beforePages.get(row.key) ?? null
        const after = afterPages.get(row.key) ?? null
        const pageChangedFields = changedFields(before, after, PAGE_CHANGE_FIELDS)
        if (before && after && before.healthState !== after.healthState) pageChangedFields.push('healthState')
        return {
          entity: 'page', change: row.change, key: row.key,
          changedFields: pageChangedFields, before, after,
        }
      }
      const before = beforeLinks.get(row.key) ?? null
      const after = afterLinks.get(row.key) ?? null
      return {
        entity: 'link', change: row.change, key: row.key,
        changedFields: changedFields(before, after, LINK_CHANGE_FIELDS), before, after,
      }
    })
    return {
      project: project.name,
      state: 'ready',
      fromRunId: beforeSnapshot.runId,
      toRunId: afterSnapshot.runId,
      versions: {
        crawlSchema: afterSnapshot.crawlSchemaVersion,
        normalization: afterSnapshot.normalizationVersion,
        indexability: afterSnapshot.indexabilityVersion,
        linkScore: afterSnapshot.linkScoreVersion,
      },
      filters: { scope: scopeFilter, change: changeFilter },
      summaryState: cursor ? 'omitted-on-continuation' : 'exact',
      summary,
      total,
      nextCursor: keyRows.length > limit && visibleKeys.length > 0
        ? encodeSiteHealthChangesCursor({
          v: 1,
          fromRunId: beforeSnapshot.runId,
          toRunId: afterSnapshot.runId,
          scope: scopeFilter,
          change: changeFilter,
          entity: visibleKeys.at(-1)!.entity,
          key: visibleKeys.at(-1)!.key,
        })
        : null,
      changes,
    }
  })

  // Stored issue groups use the same published attempt and non-probe run selection as page evidence.
  for (const path of agentReadinessRoutes('/issues')) app.get<{ Params: { name: string }; Querystring: Record<string, unknown> }>(
    path, async (request) => {
      const project = resolveProject(app.db, request.params.name)
      const query = parseSiteAuditIssueQuery(request.query)
      const target = resolveCrawl(project.id, query.runId)
      if (!target) assertKnownAuditRun(project.id, query.runId)
      const site = target ? resolveSiteFilter(target.snapshot, query.site) : undefined
      return readSiteAuditIssues({ db: app.db, project, target, query, site })
    },
  )
  for (const path of agentReadinessRoutes('/issues/:issueId/pages')) app.get<{ Params: { name: string; issueId: string }; Querystring: Record<string, unknown> }>(
    path, async (request) => {
      const project = resolveProject(app.db, request.params.name)
      const query = parseSiteAuditIssueQuery(request.query)
      const target = resolveCrawl(project.id, query.runId)
      if (!target) assertKnownAuditRun(project.id, query.runId)
      const site = target ? resolveSiteFilter(target.snapshot, query.site) : undefined
      return readSiteAuditIssues({ db: app.db, project, target, query, site, issueId: request.params.issueId })
    },
  )

  // GET /projects/:name/agent-readiness/crawl/pages/audit — one page's exact
  // weighted factors and independent critical defects. Evidence is loaded on
  // selection so the 20k-node visualization DTO stays compact.
  for (const path of agentReadinessRoutes('/crawl/pages/audit')) app.get<{
    Params: { name: string }
    Querystring: { runId?: unknown; nodeKey?: unknown; url?: unknown }
  }>(path, async (request): Promise<SiteCrawlPageAuditDto> => {
    const project = resolveProject(app.db, request.params.name)
    const scalarQueryString = (value: unknown, name: string): string | undefined => {
      if (value === undefined) return undefined
      if (typeof value !== 'string') throw validationError(`${name} must be provided once`)
      return value
    }
    const runId = scalarQueryString(request.query.runId, 'runId')
    const nodeKey = scalarQueryString(request.query.nodeKey, 'nodeKey')?.trim()
    const url = scalarQueryString(request.query.url, 'url')?.trim()
    if (Number(Boolean(nodeKey)) + Number(Boolean(url)) !== 1) {
      throw validationError('Provide exactly one of nodeKey or url')
    }

    const target = resolveCrawl(project.id, runId)
    if (!target) {
      assertKnownAuditRun(project.id, runId)
      return { state: 'no-crawl', project: project.name, runId: null }
    }
    const snapshot = target.snapshot
    const provenance = {
      project: project.name,
      runId: snapshot.runId,
      ...completenessOf(target),
    }
    const scope = detailScopeFor(project.id, snapshot)
    if (!scope) return { state: 'details-unavailable', ...provenance }

    const page = pageInScope(scope, nodeKey ? { nodeKey } : { url: url! })
    if (!page) return { state: 'not-found', ...provenance }
    const identity = {
      nodeKey: page.nodeKey,
      url: page.url,
      auditState: page.auditState,
    }
    if (page.auditScore == null) {
      return {
        state: 'not-audited',
        ...provenance,
        ...identity,
        auditScore: null,
        factors: [],
        criticalDefects: [],
      }
    }

    return {
      state: 'ready',
      ...provenance,
      ...identity,
      auditScore: page.auditScore,
      ...mapCrawlPageAuditEvidence(page),
    }
  })

  // GET /projects/:name/agent-readiness/crawl/pages — filterable, cursor-paged
  // crawl nodes. A crawl summary may exist before detail persistence finishes.
  for (const path of agentReadinessRoutes('/crawl/pages')) app.get<{
    Params: { name: string }
    Querystring: {
      runId?: string
      date?: string
      cursor?: string
      limit?: string
      inventoryEligible?: string
      fetchState?: string
      indexabilityState?: string
      healthState?: string
      auditState?: string
      urlVersions?: string
      nodeKey?: string
      sort?: string
      site?: string
    }
  }>(path, async (request): Promise<SiteCrawlPagesResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const requestedDate = parseCrawlDate(request.query.date, request.query.runId)
    const target = resolveCrawl(project.id, request.query.runId, requestedDate)
    if (!target) {
      assertKnownAuditRun(project.id, request.query.runId)
      decodeCrawlPageCursor(request.query.cursor, null)
      return { project: project.name, hasCrawlData: false, runId: null, requestedDate, inventorySummary: null, healthReasonCounts: null,
        availableScanDates: availableScanDatesFor(project.id, requestedDate),
        ...NO_CRAWL_COMPLETENESS, total: 0, nextCursor: null, healthStateFilter: null, pages: [] }
    }
    const snapshot = target.snapshot
    // Checked before anything else, so a site this scan did not cover is
    // refused even when its page rows are unavailable.
    const site = resolveSiteFilter(snapshot, request.query.site)
    if (!snapshot.detailsAvailable || !snapshot.attemptId) {
      decodeCrawlPageCursor(request.query.cursor, null)
      return { project: project.name, hasCrawlData: true, runId: snapshot.runId, requestedDate, inventorySummary: null, healthReasonCounts: null,
        ...completenessOf(target), total: 0, nextCursor: null, healthStateFilter: null, site: site?.host ?? null, pages: [] }
    }

    const inventorySummary = inventorySummaryFor(detailScopeFor(project.id, snapshot))

    const filters = [
      eq(siteCrawlPages.projectId, project.id),
      eq(siteCrawlPages.runId, snapshot.runId),
      eq(siteCrawlPages.attemptId, snapshot.attemptId),
    ]
    if (site) filters.push(siteCondition(site))
    // Addressing one page by key is the same bounded read as the list, so a
    // client that already holds a node key never has to page to find its row.
    if (request.query.nodeKey) filters.push(eq(siteCrawlPages.nodeKey, request.query.nodeKey))
    const inventoryEligible = parseBoolean(request.query.inventoryEligible)
    if (inventoryEligible != null) filters.push(eq(siteCrawlPages.inventoryEligible, inventoryEligible))
    if (request.query.fetchState) filters.push(eq(siteCrawlPages.fetchState, request.query.fetchState))
    if (request.query.indexabilityState) filters.push(eq(siteCrawlPages.indexabilityState, request.query.indexabilityState))
    if (request.query.auditState) filters.push(eq(siteCrawlPages.auditState, request.query.auditState))
    // A URL version is a copy of another page that the audit did not score.
    // The dashboard lists pages only; `only` reads the set-aside copies.
    const urlVersions = parseUrlVersionFilter(request.query.urlVersions)
    if (urlVersions === SiteCrawlUrlVersionFilters.exclude) filters.push(isNull(siteCrawlPages.urlVersionOf))
    if (urlVersions === SiteCrawlUrlVersionFilters.only) filters.push(isNotNull(siteCrawlPages.urlVersionOf))
    const healthState = parseSiteHealthState(request.query.healthState)
    const limit = parseBoundedLimit(request.query.limit, 100, 200)
    const sort = ['score-desc', 'score-asc', 'path'].includes(request.query.sort ?? '') ? request.query.sort : 'url'
    const selectionKey = crypto.createHash('sha256').update(JSON.stringify({
      projectId: project.id, runId: snapshot.runId, attemptId: snapshot.attemptId, requestedDate: requestedDate ?? null,
      nodeKey: request.query.nodeKey || null, inventoryEligible, fetchState: request.query.fetchState || null,
      indexabilityState: request.query.indexabilityState || null, auditState: request.query.auditState || null,
      // Absent for the default, so a cursor issued before this filter existed still matches.
      ...(urlVersions === SiteCrawlUrlVersionFilters.include ? {} : { urlVersions }),
      ...(site ? { site: site.host } : {}),
      healthState, sort,
    })).digest('base64url')
    const offset = decodeCrawlPageCursor(request.query.cursor, selectionKey)
    const orderBy = sort === 'score-desc'
      ? [desc(siteCrawlPages.auditScore), asc(siteCrawlPages.nodeKey)] as const
      : sort === 'score-asc'
        ? [asc(siteCrawlPages.auditScore), asc(siteCrawlPages.nodeKey)] as const
        : sort === 'path'
          ? [asc(siteCrawlPages.path), asc(siteCrawlPages.nodeKey)] as const
          : [asc(siteCrawlPages.url), asc(siteCrawlPages.nodeKey)] as const

    // Health state is written at publish time by the contract's own
    // `deriveSiteHealthState` and backfilled by migration 130, so filtering it
    // is an ordinary indexed WHERE. A NULL can still appear if an older engine
    // image wrote the page after that migration; recomputing here would be the
    // O(all pages) read this replaced, and deriving it in SQL would be a second
    // implementation that drifts. Say the filter did not run instead.
    let healthStateFilter: SiteCrawlPagesFilterState | null = null
    if (healthState) {
      // Scoped to the SNAPSHOT, never to the request's other filters. A probe
      // narrowed by nodeKey (or fetch state, or audit state) answers about one
      // slice, so the same snapshot could report `applied` to the inspector and
      // `unavailable-legacy-scan` to the list, and `applied` would silently
      // omit legacy rows that belong in the result.
      const legacyRow = app.db.select({ id: siteCrawlPages.id }).from(siteCrawlPages)
        .where(and(
          eq(siteCrawlPages.projectId, project.id),
          eq(siteCrawlPages.runId, snapshot.runId),
          eq(siteCrawlPages.attemptId, snapshot.attemptId),
          isNull(siteCrawlPages.healthState),
        )).limit(1).get()
      healthStateFilter = legacyRow ? 'unavailable-legacy-scan' : 'applied'
      if (healthStateFilter === 'applied') filters.push(eq(siteCrawlPages.healthState, healthState))
    }
    if (healthStateFilter === 'unavailable-legacy-scan') {
      return {
        project: project.name,
        hasCrawlData: true,
        runId: snapshot.runId,
        requestedDate,
        inventorySummary,
        healthReasonCounts: null,
        ...completenessOf(target),
        total: 0,
        nextCursor: null,
        healthStateFilter,
        site: site?.host ?? null,
        pages: [],
      }
    }

    const where = and(...filters)
    const total = app.db.select({ value: count() }).from(siteCrawlPages).where(where).get()?.value ?? 0
    const rows = app.db.select().from(siteCrawlPages).where(where).orderBy(...orderBy).limit(limit).offset(offset).all()
    const nextOffset = offset + rows.length
    return {
      project: project.name,
      hasCrawlData: true,
      runId: snapshot.runId,
      requestedDate,
      inventorySummary,
      healthReasonCounts: reasonCounts(crawlReasonGroups(where)),
      ...completenessOf(target),
      total,
      nextCursor: nextOffset < total ? Buffer.from(JSON.stringify({ offset: nextOffset, selectionKey })).toString('base64url') : null,
      healthStateFilter,
      site: site?.host ?? null,
      pages: rows.map(mapCrawlPage),
    }
  })

  // GET /projects/:name/agent-readiness/structure — one path level only. This
  // deliberately cannot materialize an unbounded site tree.
  for (const path of agentReadinessRoutes('/structure')) app.get<{
    Params: { name: string }
    Querystring: { runId?: string; parentPath?: string; cursor?: string; limit?: string; site?: string }
  }>(path, async (request): Promise<SiteCrawlStructureResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const parentPath = normalizeParentPath(request.query.parentPath)
    const target = resolveCrawl(project.id, request.query.runId)
    if (!target) {
      assertKnownAuditRun(project.id, request.query.runId)
      return { project: project.name, hasCrawlData: false, runId: null, ...NO_CRAWL_COMPLETENESS, parentPath, nextCursor: null, children: [] }
    }
    const snapshot = target.snapshot
    // Folder paths never carry a host, so two sites' folders are never mixed:
    // the main domain unless `site` names another site the scan covered.
    const site = resolveSiteFilter(snapshot, request.query.site) ?? scanSitesOf(snapshot)[0]!
    if (!snapshot.detailsAvailable || !snapshot.attemptId) {
      return { project: project.name, hasCrawlData: true, runId: snapshot.runId, ...completenessOf(target), site: site.host, parentPath, nextCursor: null, children: [] }
    }

    // A crawl cannot persist more than MAX_STRUCTURE_SOURCE_ROWS pages. Read
    // only the columns needed for a one-level projection, then aggregate in
    // JS. This keeps delimiter parsing dialect-neutral and treats `%` / `_`
    // literally instead of giving them LIKE semantics.
    const sourceRows = app.db
      .select({
        path: siteCrawlPages.path,
        url: siteCrawlPages.url,
        inventoryEligible: siteCrawlPages.inventoryEligible,
        fetchState: siteCrawlPages.fetchState,
      })
      .from(siteCrawlPages)
      .where(and(
        eq(siteCrawlPages.projectId, project.id),
        eq(siteCrawlPages.runId, snapshot.runId),
        eq(siteCrawlPages.attemptId, snapshot.attemptId),
        siteCondition(site),
      ))
      .limit(MAX_STRUCTURE_SOURCE_ROWS + 1)
      .all()
    if (sourceRows.length > MAX_STRUCTURE_SOURCE_ROWS) {
      throw validationError(`Persisted crawl exceeds the ${MAX_STRUCTURE_SOURCE_ROWS}-page structure limit`)
    }

    const children = new Map<string, {
      url: string | null
      hasPage: boolean
      pageCount: number
      inventoryEligibleCount: number
      fetchedCount: number
    }>()
    for (const row of sourceRows) {
      const childPath = structureChildPath(parentPath, row.path)
      if (!childPath) continue
      const child = children.get(childPath) ?? {
        url: null,
        hasPage: false,
        pageCount: 0,
        inventoryEligibleCount: 0,
        fetchedCount: 0,
      }
      child.pageCount++
      if (row.inventoryEligible) child.inventoryEligibleCount++
      if (FETCHED_SITE_CRAWL_STATES.has(row.fetchState)) child.fetchedCount++
      if (structureHierarchyPath(row.path) === childPath) {
        child.hasPage = true
        // Preserve the old SQL `max(url)` tie break when both `/docs` and
        // `/docs/` are observed as distinct URL identities.
        if (child.url == null || row.url > child.url) child.url = row.url
      }
      children.set(childPath, child)
    }

    const limit = parseBoundedLimit(request.query.limit, 50, 100)
    const offset = decodeCursor(request.query.cursor)
    const sortedChildren = [...children.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
    const page = sortedChildren.slice(offset, offset + limit + 1)
    const hasMore = page.length > limit
    const visible = hasMore ? page.slice(0, limit) : page
    return {
      project: project.name,
      hasCrawlData: true,
      runId: snapshot.runId,
      ...completenessOf(target),
      site: site.host,
      parentPath,
      nextCursor: hasMore ? encodeCursor(offset + visible.length) : null,
      children: visible.map(([path, child]) => ({
        path,
        url: child.url,
        hasPage: child.hasPage,
        pageCount: child.pageCount,
        inventoryEligibleCount: child.inventoryEligibleCount,
        fetchedCount: child.fetchedCount,
      })),
    }
  })

  // GET /projects/:name/agent-readiness/internal-links — cursor-paged internal
  // edges, never the full graph in one response.
  for (const path of agentReadinessRoutes('/internal-links')) app.get<{
    Params: { name: string }
    Querystring: {
      runId?: string
      cursor?: string
      limit?: string
      sourceUrl?: string
      targetUrl?: string
      followable?: string
      linkKind?: string
    }
  }>(path, async (request): Promise<SiteCrawlInternalLinksResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const linkKind = parseLinkKind(request.query.linkKind)
    const target = resolveCrawl(project.id, request.query.runId)
    if (!target) {
      assertKnownAuditRun(project.id, request.query.runId)
      return {
        project: project.name, hasCrawlData: false, runId: null, ...NO_CRAWL_COMPLETENESS, total: 0, nextCursor: null,
        templateDetection: SiteHealthTemplateDetections['unavailable-legacy-scan'], linkKind, edges: [],
      }
    }
    const snapshot = target.snapshot
    const templateDetection = templateDetectionOf(snapshot.templateDetection)
    if (!snapshot.detailsAvailable || !snapshot.attemptId || snapshot.linksRemovedAt) {
      return {
        project: project.name, hasCrawlData: true, runId: snapshot.runId, ...completenessOf(target), total: 0, nextCursor: null,
        templateDetection, linkKind, edges: [],
      }
    }

    const filters: (SQL | undefined)[] = [
      eq(siteCrawlEdges.projectId, project.id),
      eq(siteCrawlEdges.runId, snapshot.runId),
      eq(siteCrawlEdges.attemptId, snapshot.attemptId),
      eq(siteCrawlEdges.internal, true),
      linkKindFilter(linkKind),
    ]
    if (request.query.sourceUrl) filters.push(eq(siteCrawlEdges.sourceUrl, request.query.sourceUrl))
    if (request.query.targetUrl) filters.push(eq(siteCrawlEdges.targetUrl, request.query.targetUrl))
    const followable = parseBoolean(request.query.followable)
    if (followable != null) filters.push(eq(siteCrawlEdges.followable, followable))
    const where = and(...filters)
    const total = app.db.select({ value: count() }).from(siteCrawlEdges).where(where).get()?.value ?? 0
    const limit = parseBoundedLimit(request.query.limit, 100, 200)
    const offset = decodeCursor(request.query.cursor)
    const rows = app.db
      .select()
      .from(siteCrawlEdges)
      .where(where)
      .orderBy(asc(siteCrawlEdges.edgeKey))
      .limit(limit)
      .offset(offset)
      .all()
    const nextOffset = offset + rows.length
    return {
      project: project.name,
      hasCrawlData: true,
      runId: snapshot.runId,
      ...completenessOf(target),
      total,
      nextCursor: nextOffset < total ? encodeCursor(nextOffset) : null,
      templateDetection,
      linkKind,
      edges: rows.map((row) => mapCrawlEdge(row, templateDetection)),
    }
  })

  // GET /projects/:name/agent-readiness/internal-links/neighbors — a bounded
  // local graph neighborhood for one canonical node/URL.
  for (const path of agentReadinessRoutes('/internal-links/neighbors')) app.get<{
    Params: { name: string }
    Querystring: { runId?: string; nodeKey?: string; url?: string; limit?: string; linkKind?: string }
  }>(path, async (request): Promise<SiteCrawlNeighborsResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const linkKind = parseLinkKind(request.query.linkKind)
    if (!request.query.nodeKey && !request.query.url) {
      throw validationError('Provide nodeKey or url')
    }
    const target = resolveCrawl(project.id, request.query.runId)
    if (!target) {
      assertKnownAuditRun(project.id, request.query.runId)
      return {
        project: project.name, hasCrawlData: false, runId: null, ...NO_CRAWL_COMPLETENESS, nodeKey: request.query.nodeKey ?? null, url: request.query.url ?? null,
        templateDetection: SiteHealthTemplateDetections['unavailable-legacy-scan'], linkKind,
        inbound: [], outbound: [], inboundTruncated: false, outboundTruncated: false,
      }
    }
    const snapshot = target.snapshot
    const templateDetection = templateDetectionOf(snapshot.templateDetection)
    if (!snapshot.detailsAvailable || !snapshot.attemptId || snapshot.linksRemovedAt) {
      return {
        project: project.name, hasCrawlData: true, runId: snapshot.runId, ...completenessOf(target), nodeKey: request.query.nodeKey ?? null, url: request.query.url ?? null,
        templateDetection, linkKind,
        inbound: [], outbound: [], inboundTruncated: false, outboundTruncated: false,
      }
    }
    const scope = [
      eq(siteCrawlEdges.projectId, project.id),
      eq(siteCrawlEdges.runId, snapshot.runId),
      eq(siteCrawlEdges.attemptId, snapshot.attemptId),
      eq(siteCrawlEdges.internal, true),
      linkKindFilter(linkKind),
    ]
    const inboundMatch = request.query.nodeKey && request.query.url
      ? or(eq(siteCrawlEdges.targetNodeKey, request.query.nodeKey), eq(siteCrawlEdges.targetUrl, request.query.url))
      : request.query.nodeKey
        ? eq(siteCrawlEdges.targetNodeKey, request.query.nodeKey)
        : eq(siteCrawlEdges.targetUrl, request.query.url!)
    const outboundMatch = request.query.nodeKey && request.query.url
      ? or(eq(siteCrawlEdges.sourceNodeKey, request.query.nodeKey), eq(siteCrawlEdges.sourceUrl, request.query.url))
      : request.query.nodeKey
        ? eq(siteCrawlEdges.sourceNodeKey, request.query.nodeKey)
        : eq(siteCrawlEdges.sourceUrl, request.query.url!)
    const limit = parseBoundedLimit(request.query.limit, 50, 100)
    const inboundRows = app.db.select().from(siteCrawlEdges).where(and(...scope, inboundMatch)).orderBy(asc(siteCrawlEdges.edgeKey)).limit(limit + 1).all()
    const outboundRows = app.db.select().from(siteCrawlEdges).where(and(...scope, outboundMatch)).orderBy(asc(siteCrawlEdges.edgeKey)).limit(limit + 1).all()
    return {
      project: project.name,
      hasCrawlData: true,
      runId: snapshot.runId,
      ...completenessOf(target),
      nodeKey: request.query.nodeKey ?? null,
      url: request.query.url ?? null,
      templateDetection,
      linkKind,
      inbound: inboundRows.slice(0, limit).map((row) => mapCrawlEdge(row, templateDetection)),
      outbound: outboundRows.slice(0, limit).map((row) => mapCrawlEdge(row, templateDetection)),
      inboundTruncated: inboundRows.length > limit,
      outboundTruncated: outboundRows.length > limit,
    }
  })

  // GET /projects/:name/agent-readiness/dead-links — no crawl opt-in is a
  // distinct state, never a deceptive empty list.
  for (const path of agentReadinessRoutes('/dead-links')) app.get<{
    Params: { name: string }
    Querystring: { runId?: string; cursor?: string; limit?: string }
  }>(path, async (request): Promise<SiteCrawlDeadLinksResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const target = resolveCrawl(project.id, request.query.runId)
    const legacyAuditAvailable = hasLegacyAudit(project.id)
    if (!target) {
      assertKnownAuditRun(project.id, request.query.runId)
      return { project: project.name, runId: null, state: 'unavailable', legacyAuditAvailable }
    }
    const snapshot = target.snapshot
    if (!snapshot.checkDeadLinks || snapshot.deadLinkState === 'disabled') {
      return { project: project.name, runId: snapshot.runId, state: 'disabled', checkDeadLinks: false, runSelection: target.runSelection }
    }
    if (snapshot.deadLinkState === 'unavailable') {
      return { project: project.name, runId: snapshot.runId, state: 'unavailable', legacyAuditAvailable, runSelection: target.runSelection }
    }
    if (!snapshot.attemptId) {
      return { project: project.name, runId: snapshot.runId, state: 'partial', checkDeadLinks: true, checked: snapshot.deadLinksChecked, found: snapshot.deadLinksFound, unverified: snapshot.deadLinksUnverified, total: 0, nextCursor: null, deadLinks: [], runSelection: target.runSelection }
    }
    const where = and(
      eq(siteCrawlFindings.projectId, project.id),
      eq(siteCrawlFindings.runId, snapshot.runId),
      eq(siteCrawlFindings.attemptId, snapshot.attemptId),
      eq(siteCrawlFindings.findingType, 'dead-link'),
      // Belt and braces on the client-facing surface: a row without a status
      // code is not evidence of a broken link, and this response is where such
      // a row would be read as one. Migration 140 removed every stored row that
      // looked like this and the writer can no longer produce one, so this
      // matches nothing today — it is here because a rolling deploy can still
      // run an older writer against a migrated database for a few minutes, and
      // a fabricated broken link shown to a client is not worth the saved
      // predicate. Applied to `total` as well as the rows, or the count would
      // promise a page the list cannot fill.
      isNotNull(sql`json_extract(${siteCrawlFindings.evidence}, '$.statusCode')`),
    )
    const total = app.db.select({ value: count() }).from(siteCrawlFindings).where(where).get()?.value ?? 0
    const limit = parseBoundedLimit(request.query.limit, 100, 200)
    const offset = decodeCursor(request.query.cursor)
    const rows = app.db.select().from(siteCrawlFindings).where(where).orderBy(asc(siteCrawlFindings.findingKey)).limit(limit).offset(offset).all()
    const nextOffset = offset + rows.length
    const deadLinks = rows.map((row) => ({
      findingKey: row.findingKey,
      severity: row.severity,
      sourceNodeKey: row.sourceNodeKey,
      sourceUrl: row.sourceUrl,
      targetNodeKey: row.targetNodeKey,
      targetUrl: row.targetUrl,
      evidence: row.evidence,
    }))
    const state = snapshot.deadLinkState === 'complete' ? 'complete' as const : 'partial' as const
    return {
      project: project.name,
      runId: snapshot.runId,
      runSelection: target.runSelection,
      state,
      checkDeadLinks: true,
      checked: snapshot.deadLinksChecked,
      found: snapshot.deadLinksFound,
      unverified: snapshot.deadLinksUnverified,
      total,
      nextCursor: nextOffset < total ? encodeCursor(nextOffset) : null,
      deadLinks,
    }
  })

  // GET /projects/:name/agent-readiness/runs — Agent Readiness audit scan history. Every
  // non-probe site-audit run is listed, including the legacy score-only ones,
  // so selecting a scan never depends on guessing which runs kept a crawl.
  for (const path of agentReadinessRoutes('/runs')) app.get<{
    Params: { name: string }
    Querystring: { limit?: string }
  }>(path, async (request): Promise<SiteHealthScansResponseDto> => {
    const project = resolveProject(app.db, request.params.name)
    const limit = parseBoundedLimit(request.query.limit, SITE_HEALTH_SCANS_DEFAULT_LIMIT, SITE_HEALTH_SCANS_MAX_LIMIT)
    const rows = app.db
      .select({
        runId: runs.id,
        status: runs.status,
        createdAt: runs.createdAt,
        startedAt: runs.startedAt,
        finishedAt: runs.finishedAt,
      })
      .from(runs)
      .where(and(
        eq(runs.projectId, project.id),
        eq(runs.kind, RunKinds['site-audit']),
        notProbeRun(),
      ))
      .orderBy(desc(runs.createdAt), desc(runs.id))
      .limit(limit)
      .all()

    // Exactly the snapshots `resolveCrawl` would resolve, so `hasCrawlData`
    // and the crawl-scoped reads can never disagree about the same run.
    const runIds = rows.map((row) => row.runId)
    const crawlRunIds = new Set(runIds.length === 0 ? [] : app.db
      .select({ runId: siteCrawlSnapshots.runId })
      .from(siteCrawlSnapshots)
      .innerJoin(runs, eq(siteCrawlSnapshots.runId, runs.id))
      .where(and(
        eq(siteCrawlSnapshots.projectId, project.id),
        eq(runs.projectId, project.id),
        eq(runs.kind, RunKinds['site-audit']),
        inArray(runs.status, SURFACEABLE_STATUSES),
        notProbeRun(),
        inArray(siteCrawlSnapshots.runId, runIds),
      ))
      .all()
      .map((row) => row.runId))

    return {
      project: project.name,
      preferredRunId: resolveCrawl(project.id)?.snapshot.runId ?? resolveAudit(project.id)?.snap.runId ?? null,
      scans: rows.map((row) => ({
        ...row,
        status: row.status as RunStatus,
        hasCrawlData: crawlRunIds.has(row.runId),
      })),
    }
  })

  // GET /projects/:name/agent-readiness/runs/:runId/progress — exact stored
  // progress only. It never polls an executor, fetches a page, or invokes a
  // provider: onboarding can safely resume after a reload without inventing a
  // progress percentage for an unknown final corpus.
  for (const path of agentReadinessRoutes('/runs/:runId/progress')) app.get<{
    Params: { name: string; runId: string }
  }>(path, async (request): Promise<SiteAuditRunProgressDto> => {
    const project = resolveProject(app.db, request.params.name)
    const run = app.db.select().from(runs).where(and(
      eq(runs.id, request.params.runId),
      eq(runs.projectId, project.id),
      eq(runs.kind, RunKinds['site-audit']),
      notProbeRun(),
    )).get()
    if (!run) throw notFound('Site audit run', request.params.runId)

    const attempt = app.db.select().from(siteCrawlAttempts).where(and(
      eq(siteCrawlAttempts.projectId, project.id),
      eq(siteCrawlAttempts.runId, run.id),
    )).orderBy(desc(siteCrawlAttempts.attemptNumber), desc(siteCrawlAttempts.updatedAt)).limit(1).get()
    const persistedLayout = attempt
      ? app.db.select().from(siteCrawlGraphLayouts).where(and(
        eq(siteCrawlGraphLayouts.projectId, project.id),
        eq(siteCrawlGraphLayouts.runId, run.id),
        eq(siteCrawlGraphLayouts.attemptId, attempt.id),
      )).get()
      : undefined
    const partialSnapshot = storedPartialCrawl(app.db, project.id, run)
    const layoutState = persistedLayout?.state === 'ready' || persistedLayout?.state === 'unavailable'
      ? persistedLayout.state
      : run.status === RunStatuses.completed || run.status === RunStatuses.partial
        ? 'unavailable'
        : 'pending'

    return {
      project: project.name,
      runId: run.id,
      status: run.status as RunStatus,
      phase: siteAuditRunPhase(run.status as RunStatus, attempt, layoutState),
      attempt: attempt
        ? {
          id: attempt.id,
          state: attempt.state,
          pagesDiscovered: attempt.pagesDiscovered,
          pagesFetched: attempt.pagesFetched,
          pagesEligible: attempt.pagesEligible,
          pagesErrored: attempt.pagesErrored,
          edgesDiscovered: attempt.edgesDiscovered,
          lastUpdatedAt: attempt.updatedAt,
          startedAt: attempt.startedAt,
          finishedAt: attempt.finishedAt,
          error: attempt.error,
        }
        : null,
      layout: {
        state: layoutState,
        layoutVersion: persistedLayout?.layoutVersion ?? null,
        failureCode: persistedLayout?.failureCode ?? null,
        updatedAt: persistedLayout?.updatedAt ?? null,
      },
      ...partialSnapshot,
      error: run.status === RunStatuses.cancelled
        ? parseRunError(run.error)?.message ?? attempt?.error ?? run.error ?? null
        : run.error ?? attempt?.error ?? null,
    }
  })

  // GET /projects/:name/agent-readiness/runs/:runId/page-health-preview — a
  // small, durable preview for the active onboarding scan. This deliberately
  // exposes neither final scorecards nor finding prose: terminal reads hand
  // the caller back to the immutable Agent Readiness snapshot instead.
  for (const path of agentReadinessRoutes('/runs/:runId/page-health-preview')) app.get<{
    Params: { name: string; runId: string }
  }>(path, async (request): Promise<SiteAuditLivePageHealthDto> => (
    app.db.transaction((tx) => {
      const project = tx.select().from(projects).where(eq(projects.name, request.params.name)).get()
      if (!project) throw notFound('Project', request.params.name)

      const run = tx.select().from(runs).where(and(
        eq(runs.id, request.params.runId),
        eq(runs.projectId, project.id),
        eq(runs.kind, RunKinds['site-audit']),
        notProbeRun(),
      )).get()
      if (!run) throw notFound('Site audit run', request.params.runId)

      const attempt = tx.select().from(siteCrawlAttempts).where(and(
        eq(siteCrawlAttempts.projectId, project.id),
        eq(siteCrawlAttempts.runId, run.id),
      )).orderBy(desc(siteCrawlAttempts.attemptNumber), desc(siteCrawlAttempts.updatedAt)).limit(1).get()
      const state = run.status === RunStatuses.queued
        ? 'waiting'
        : run.status === RunStatuses.running
          ? 'collecting'
          : 'terminal'
      const base = {
        project: project.name,
        runId: run.id,
        status: run.status as RunStatus,
        state,
        attemptId: attempt?.id ?? null,
        updatedAt: attempt?.updatedAt ?? null,
      } as const

      if (!attempt) {
        return { ...base, pagesAudited: 0, examples: [] }
      }

      const auditedWhere = and(
        eq(siteCrawlPages.projectId, project.id),
        eq(siteCrawlPages.runId, run.id),
        eq(siteCrawlPages.attemptId, attempt.id),
        eq(siteCrawlPages.auditState, 'success'),
      )
      const pagesAudited = tx.select({ value: count() }).from(siteCrawlPages).where(auditedWhere).get()?.value ?? 0

      if (state !== 'collecting') {
        return { ...base, pagesAudited, examples: [] }
      }

      const candidates = tx.select({
        nodeKey: siteCrawlPages.nodeKey,
        url: siteCrawlPages.url,
        auditScore: siteCrawlPages.auditScore,
        auditFields: siteCrawlPages.auditFields,
      }).from(siteCrawlPages).where(and(
        auditedWhere,
        isNotNull(siteCrawlPages.auditScore),
        lt(siteCrawlPages.auditScore, 70),
      )).orderBy(asc(siteCrawlPages.auditScore), asc(siteCrawlPages.nodeKey)).limit(LIVE_PAGE_HEALTH_CANDIDATE_LIMIT).all()
      const examples = candidates.flatMap((candidate) => {
        if (candidate.auditScore == null) return []
        const checksNeedingAttention = countLivePageHealthChecks(candidate.auditFields)
        return checksNeedingAttention > 0
          ? [{
              nodeKey: candidate.nodeKey,
              url: candidate.url,
              auditScore: candidate.auditScore,
              checksNeedingAttention,
            }]
          : []
      }).slice(0, LIVE_PAGE_HEALTH_EXAMPLE_LIMIT)

      return { ...base, pagesAudited, examples }
    })
  ))

  // POST /projects/:name/agent-readiness/runs — exact-identity consolidation.
  for (const path of agentReadinessRoutes('/runs')) app.post<{
    Params: { name: string }
    Body: Partial<SiteAuditRunRequest>
  }>(path, async (request) => {
    const parsed = siteAuditRunRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      throw validationError(parsed.error.issues[0]?.message ?? 'Invalid site-audit request')
    }
    if (!opts.onSiteAuditRequested) {
      throw missingDependency('Agent Readiness audit scans are not available on this deployment.', {
        reason: 'no-site-audit-handler',
      })
    }

    const result = app.db.transaction((tx) => {
      const project = tx.select().from(projects).where(eq(projects.name, request.params.name)).get()
      if (!project) throw notFound('Project', request.params.name)
      if (parsed.data.expectedMainDomain !== undefined && parsed.data.expectedMainDomain !== project.canonicalDomain) {
        throw conflict('The main domain changed. Review the scan settings before starting again.', {
          reason: 'site-audit-domain-changed',
        })
      }
      // Resolve the main domain and all defaults inside admission. They form the
      // scan identity even when a client omitted the review precondition.
      const requestedSites = parsed.data.sites === undefined
        ? undefined
        : requireSiteAuditDomains(project, parsed.data.sites, 'sites')
      const savedSites = resolveSiteAuditDomains(project, project.siteAuditDomains).domains
      const effectiveRequest = normalizeSiteAuditRunRequest(
        { ...parsed.data, expectedMainDomain: project.canonicalDomain, sites: requestedSites },
        project.siteAuditMaxPages,
        savedSites,
      )
      const identityKey = siteAuditRequestIdentity(effectiveRequest)
      const existing = tx
        .select({
          id: runs.id,
          status: runs.status,
          identityKey: siteCrawlRunRequests.identityKey,
          effectiveOptions: siteCrawlRunRequests.effectiveOptions,
        })
        .from(runs)
        .leftJoin(siteCrawlRunRequests, and(
          eq(siteCrawlRunRequests.projectId, runs.projectId),
          eq(siteCrawlRunRequests.runId, runs.id),
        ))
        .where(and(
          eq(runs.projectId, project.id),
          eq(runs.kind, RunKinds['site-audit']),
          inArray(runs.status, [RunStatuses.queued, RunStatuses.running]),
        ))
        .get()
      if (existing) {
        if (existing.identityKey === identityKey) {
          return { runId: existing.id, status: existing.status as RunStatus, created: false } as const
        }
        throw operationInProgress(
          `An Agent Readiness audit scan is already ${existing.status} with different request options.`,
          {
            activeRunId: existing.id,
            activeStatus: existing.status,
            activeOptions: existing.effectiveOptions,
            requestedOptions: effectiveRequest,
          },
        )
      }

      const now = new Date().toISOString()
      const runId = crypto.randomUUID()
      tx.insert(runs).values({
        id: runId,
        projectId: project.id,
        kind: RunKinds['site-audit'],
        status: RunStatuses.queued,
        trigger: RunTriggers.manual,
        createdAt: now,
      }).run()
      tx.insert(siteCrawlRunRequests).values({
        runId,
        projectId: project.id,
        identityKey,
        effectiveOptions: effectiveRequest,
        createdAt: now,
      }).run()
      return { runId, status: RunStatuses.queued, created: true, projectId: project.id, effectiveRequest } as const
    })

    if (result.created) {
      const { effectiveRequest } = result
      opts.onSiteAuditRequested(result.runId, result.projectId, {
        sitemapUrl: effectiveRequest.sitemapUrl ?? undefined,
        limit: parsed.data.limit,
        maxPages: effectiveRequest.maxPages,
        // Stays undefined when unset so the engine derives the edge budget
        // from the page count instead of inheriting a flat ceiling here.
        maxEdges: effectiveRequest.maxEdges ?? undefined,
        maxDepth: effectiveRequest.maxDepth ?? undefined,
        checkDeadLinks: effectiveRequest.checkDeadLinks,
        includeGeo: effectiveRequest.includeGeo,
        includeAgentSkills: effectiveRequest.includeAgentSkills,
        sites: effectiveRequest.sites,
      })
    }

    return { runId: result.runId, status: result.status }
  })
}
