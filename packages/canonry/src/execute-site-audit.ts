import crypto from 'node:crypto'
import { and, eq, ne, sql } from 'drizzle-orm'
import type { DatabaseClient } from '@canonry/canonry-db'
import {
  projects,
  runs,
  siteAuditPages,
  siteAuditSnapshots,
  siteCrawlAttempts,
  siteCrawlEdges,
  siteCrawlEventReceipts,
  siteCrawlFindings,
  siteCrawlPages,
  siteCrawlRunRequests,
  siteCrawlSnapshots,
} from '@canonry/canonry-db'
import { runSiteCrawl } from '@canonry/agent-readiness'
import type {
  CrawlEdgeObservation,
  CrawlEvent,
  CrawlPageMetrics,
  CrawlPageObservation,
  SiteCrawlReport,
} from '@canonry/agent-readiness'
import {
  SITE_AUDIT_DEFAULT_PAGE_LIMIT,
  SITE_AUDIT_MAX_EDGE_LIMIT,
  SITE_AUDIT_MAX_PAGE_LIMIT,
  SITE_CRAWL_URL_VERSION_AUDIT_STATE,
  deriveSiteHealthState,
  factorStatusFromScore,
  siteCrawlUrlVersionOf,
  isSelfLink,
  hostOf,
  percentOf,
  type RunStatus,
  type SiteAuditCrossCuttingIssueDto,
  type SiteAuditFactorSummaryDto,
  type SiteAuditPageFactorDto,
  type SiteAuditRunRequest,
  type SiteCrawlAuditFactorDto,
  type SiteCrawlCriticalDefectDto,
  type SiteCrawlSiteDto,
  ONBOARDING_FLOW_VERSION,
  RunTriggers,
  bucketOnboardingCount,
  describeError,
  buildOutcomeDiagnostics,
  OutcomeOperationKinds,
  OutcomePhases,
  SiteAuditSetupFailureReasons,
  type OutcomePhase,
} from '@canonry/canonry-contracts'
import { resolvePublicHttpTarget, resolveWebhookTarget } from '@canonry/canonry-api-routes'
import { createLogger } from './logger.js'
import {
  buildSiteAuditCompletedProps,
  describeRunFailure,
  type SiteAuditCrawlOutcome,
  type SiteAuditTelemetryStatus,
} from './run-telemetry.js'
import { trackEvent } from './telemetry.js'
import { resolveSiteAuditRootUrl } from './site-audit-root.js'
import { describeSiteAuditSetupError, SiteAuditSetupError, siteAuditSetupFailureReason } from './site-audit-setup-error.js'
import {
  deleteSiteCrawlGraphLayout,
  persistSiteCrawlGraphLayout,
  prepareSiteCrawlGraphLayout,
} from './site-crawl-graph-layout.js'
import { classifySiteCrawlTemplateLinks } from './site-crawl-template-links.js'
import { computeFactorAverages, recordedSharePct } from './site-audit-factors.js'
import { describeUnscoredSiteAudit } from './site-audit-no-score.js'
import { buildSiteCrawlIssueEvidence } from './site-audit-issues.js'
import { activePlanEntityRegistry } from './site-audit-entity-registry.js'

const log = createLogger('SiteAudit')

export {
  SITE_AUDIT_DEFAULT_PAGE_LIMIT,
  SITE_AUDIT_MAX_EDGE_LIMIT,
  SITE_AUDIT_MAX_PAGE_LIMIT,
} from '@canonry/canonry-contracts'

export interface SiteAuditOptions extends Partial<SiteAuditRunRequest> {
  /** The local server owns this controller; never accepted from an HTTP body. */
  signal?: AbortSignal
  /** Internal test/operations seam; never accepted from an HTTP body. */
  graphLayoutTimeoutMs?: number
}

type AuditPage = Pick<CrawlPageObservation, 'audit'>
type AuditFactor = NonNullable<NonNullable<AuditPage['audit']>['factors']>[number]
type DatabaseTransaction = Parameters<Parameters<DatabaseClient['transaction']>[0]>[0]

class SiteAuditCancelledError extends Error {
  override name = 'SiteAuditCancelledError'
}

/**
 * Media extensions that can never be a page.
 *
 * Deliberately narrow, and deliberately NOT "everything non-HTML": a PDF and a
 * text file are readable by an answer engine and stay in the graph. These are
 * rendered assets rather than destinations a reader is sent to.
 *
 * They are not universally link-free — an SVG can carry `<text>` and
 * `xlink:href`, and any URL can 301, which makes it an edge source. An edge
 * whose source is excluded falls back to the raw URL as its node key, so it
 * references no page row. That is tolerable for media (the edge is dropped by
 * the layout's INNER JOIN) and is the reason the exclusion is not widened.
 */
/**
 * Copies of one parameter pattern (a site section plus a set of query
 * parameter names) the crawl fetches before it stops fetching that pattern.
 * A URL version is only learned from, never scored, so after a few proven
 * copies the rest are skipped and their fetches and page slots go to pages.
 * One page of the pattern that is not a copy keeps the whole pattern fetched.
 */
const SITE_AUDIT_SKIP_URL_VERSIONS_AFTER = 3

const NON_PAGE_MEDIA_EXTENSIONS = /\.(?:jpe?g|png|gif|webp|avif|bmp|ico|tiff?|svg|mp4|webm|mov|avi|mp3|wav|ogg|woff2?|ttf|otf|eot)(?:$|\?)/i

/** Media content types, for a server that serves an image from an extensionless URL. */
const NON_PAGE_MEDIA_CONTENT_TYPE = /^(?:image|video|audio|font)\//i

/**
 * Both signals are checked because neither is sufficient alone: a CDN can serve
 * `/media/12345` with no extension, and a misconfigured host can return
 * `application/octet-stream` for a plain `.jpg`.
 */
export function isNonPageMedia(page: Pick<CrawlPageObservation, 'requestedUrl' | 'contentType'>): boolean {
  if (page.contentType && NON_PAGE_MEDIA_CONTENT_TYPE.test(page.contentType.trim())) return true
  try {
    // Test the PATH, so a `?utm_source=x.png` query value cannot mask a page.
    return NON_PAGE_MEDIA_EXTENSIONS.test(new URL(page.requestedUrl).pathname)
  } catch {
    return NON_PAGE_MEDIA_EXTENSIONS.test(page.requestedUrl)
  }
}

function toHomepageUrl(canonicalDomain: string): string {
  const trimmed = canonicalDomain.trim().replace(/\/+$/, '')
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
}

async function assertSiteAuditUrlAllowed(rawUrl: string, field: string): Promise<void> {
  const check = await resolveWebhookTarget(rawUrl)
  if (!check.ok) throw new SiteAuditSetupError(SiteAuditSetupFailureReasons.sitemap_rejected, `${field} ${check.message.replace(/^"url" /, '')}`)
}

export function clampSiteAuditLimit(limit: number | undefined): number {
  if (limit == null || !Number.isFinite(limit)) return SITE_AUDIT_DEFAULT_PAGE_LIMIT
  return Math.max(1, Math.min(SITE_AUDIT_MAX_PAGE_LIMIT, Math.floor(limit)))
}

export function clampSiteAuditEdgeLimit(limit: number | undefined): number | undefined {
  /**
   * An unset edge limit stays unset. The engine derives maxEdges from the
   * resolved page count (7.1.0: pages x 50, floored at 100,000), and a flat
   * default passed from here would CAP BELOW that derivation for any crawl
   * over 2,000 pages, quietly recreating the ceiling the derivation removed.
   * An operator's explicit value is clamped and honoured exactly.
   */
  if (limit == null || !Number.isFinite(limit)) return undefined
  return Math.max(1, Math.min(SITE_AUDIT_MAX_EDGE_LIMIT, Math.floor(limit)))
}

function toPageFactor(factor: AuditFactor): SiteAuditPageFactorDto {
  // Keep the engine's share of the page score beside the weight. The weight is
  // relative (the core set sums to 111), so without the share every reader had
  // only a number that overstates the factor when shown as a percent.
  return { id: factor.id, name: factor.name, weight: factor.weight, score: factor.score, sharePct: recordedSharePct(factor) }
}

function toCrawlAuditFactor(factor: AuditFactor): SiteCrawlAuditFactorDto {
  return {
    ...toPageFactor(factor),
    status: factorStatusFromScore(factor.score),
    applicable: factor.applicable ?? null,
    findings: factor.findings,
    recommendations: factor.recommendations,
    ...(factor.advisoryRecommendations === undefined ? {} : { advisoryRecommendations: factor.advisoryRecommendations }),
  }
}

function crawlAuditFields(audit: NonNullable<CrawlPageObservation['audit']>): {
  schemaVersion: '1.0'
  factors: SiteCrawlAuditFactorDto[]
  criticalDefects: SiteCrawlCriticalDefectDto[]
} {
  return {
    schemaVersion: '1.0',
    factors: audit.factors.map(toCrawlAuditFactor),
    criticalDefects: audit.criticalDefects,
  }
}

function pagePath(page: CrawlPageObservation): string {
  if (page.path) return page.path
  try { return new URL(page.finalUrl ?? page.requestedUrl).pathname || '/' } catch { return '/' }
}

function parentPath(page: CrawlPageObservation): string {
  const path = pagePath(page)
  if (path === '/') return '/'
  const trimmed = path.endsWith('/') ? path.slice(0, -1) : path
  const slash = trimmed.lastIndexOf('/')
  return slash <= 0 ? '/' : trimmed.slice(0, slash) || '/'
}

function pageDiscoverySource(page: CrawlPageObservation): string {
  if (page.provenance.root) return 'root'
  if (page.provenance.sitemapSources.length > 0) return 'sitemap'
  return 'link'
}

/**
 * The page this observation is a URL version of, or null for a page. The
 * crawler fetches a parameter address to learn what it is; once its canonical
 * says it is a copy of the same path, the audit sets it aside.
 */
function urlVersionOf(page: Pick<CrawlPageObservation, 'state' | 'requestedUrl' | 'canonicalUrl'>): string | null {
  return siteCrawlUrlVersionOf({ fetchState: page.state, url: page.requestedUrl, canonicalUrl: page.canonicalUrl })
}

/** A crawled page that carries an audit and is not a URL version, so it is scored. */
function isScoredPage(page: CrawlPageObservation): page is CrawlPageObservation & { audit: NonNullable<CrawlPageObservation['audit']> } {
  return page.audit != null && urlVersionOf(page) === null
}

function pageAuditState(page: CrawlPageObservation): string {
  if (urlVersionOf(page) !== null) return SITE_CRAWL_URL_VERSION_AUDIT_STATE
  if (page.audit) return 'success'
  if (page.state === 'fetch-error') return 'error'
  return 'not-applicable'
}

function isInventoryEligible(page: CrawlPageObservation): boolean {
  // Inventory is a crawl fact, not an analyzer-success fact. A transient
  // factor failure must not hide an otherwise canonical/indexable HTML page
  // from GSC coverage.
  return page.state === 'html' && page.indexability.state === 'indexable'
}

function isCancelled(error: unknown, signal: AbortSignal | undefined): boolean {
  // A caller aborting its signal does not make every concurrent failure a
  // cancellation. Only the signal's exact reason (or Fetch's typed abort)
  // carries that meaning.
  if (error instanceof SiteAuditCancelledError) return true
  if (signal?.aborted && signal.reason !== undefined && error === signal.reason) return true
  return error instanceof DOMException && error.name === 'AbortError'
}

function isLegacyScorecardPage(page: CrawlPageObservation): boolean {
  // Legacy `site_audit_pages` means a page received a scorecard, or the
  // request itself failed. Crawl-only observations (robots, redirects,
  // non-HTML, and depth-budget stubs) have useful graph state but no legacy
  // audit failure to report. A URL version is a copy of a page, not a page,
  // so it has no scorecard of its own either.
  return isScoredPage(page) || page.state === 'fetch-error'
}

/** An owned site the scan was asked to cover besides the main domain, as resolved before the crawl. */
interface ExtraSiteRoot {
  host: string
  /** The root the crawl starts this site from; null when it could not be resolved. */
  rootUrl: string | null
  error: string | null
}

/**
 * Bare host of the site a page belongs to, or null on the main domain. Null
 * is what every row of a scan made before multi-site scans holds, so the main
 * domain reads the same in old and new scans.
 */
function pageSite(page: Pick<CrawlPageObservation, 'requestedUrl'>, mainHost: string | null): string | null {
  const host = hostOf(page.requestedUrl)
  return host === null || host === mainHost ? null : host
}

/**
 * Every site the scan covered, main domain first, then the extra sites in the
 * order asked. Counts are over the page rows stored (media is never stored),
 * and a site's score is the rounded mean of its scored pages: the headline
 * score's own formula, applied to one site's pages.
 */
function siteRollups(input: {
  mainHost: string
  mainRootUrl: string
  extraSites: readonly ExtraSiteRoot[]
  pages: Iterable<CrawlPageObservation>
}): SiteCrawlSiteDto[] {
  const rollups = new Map<string | null, { pages: number; pagesEligible: number; scored: number[] }>()
  const rollupOf = (site: string | null) => {
    const existing = rollups.get(site)
    if (existing) return existing
    const created = { pages: 0, pagesEligible: 0, scored: [] as number[] }
    rollups.set(site, created)
    return created
  }
  for (const page of input.pages) {
    if (isNonPageMedia(page)) continue
    const rollup = rollupOf(pageSite(page, input.mainHost))
    rollup.pages += 1
    if (isInventoryEligible(page)) rollup.pagesEligible += 1
    if (isScoredPage(page)) rollup.scored.push(page.audit.overallScore)
  }
  const describe = (site: string | null, host: string, rootUrl: string | null, error: string | null): SiteCrawlSiteDto => {
    const rollup = rollups.get(site)
    const scored = rollup?.scored ?? []
    return {
      host,
      main: site === null,
      rootUrl,
      pages: rollup?.pages ?? 0,
      pagesEligible: rollup?.pagesEligible ?? 0,
      pagesAudited: scored.length,
      aggregateScore: scored.length > 0 ? Math.round(scored.reduce((total, score) => total + score, 0) / scored.length) : null,
      error,
    }
  }
  const sites = [describe(null, input.mainHost, input.mainRootUrl, null)]
  const listed = new Set<string>()
  for (const extra of input.extraSites) {
    listed.add(extra.host)
    sites.push(describe(extra.host, extra.host, extra.rootUrl, extra.error))
  }
  // A page on a host nobody asked for cannot happen with today's engine; if
  // one ever does, it is still counted rather than silently dropped.
  for (const site of [...rollups.keys()].filter((key): key is string => key !== null && !listed.has(key)).sort()) {
    sites.push(describe(site, site, null, null))
  }
  return sites
}

function toLegacyIssue(summary: SiteAuditFactorSummaryDto, totalPages: number): SiteAuditCrossCuttingIssueDto | null {
  const affected = summary.pagesPartial + summary.pagesFailing
  if (affected === 0 || summary.avgScore >= 70) return null
  return {
    factorId: summary.id,
    factorName: summary.name,
    avgScore: summary.avgScore,
    affectedPages: affected,
    totalPages,
    affectedPct: percentOf(affected, totalPages) ?? 0,
    topRecommendations: [],
  }
}

function observedErrorCount(pages: Iterable<CrawlPageObservation>): number {
  let total = 0
  for (const page of pages) if (page.state === 'fetch-error') total++
  return total
}

/**
 * A page the crawler could check. The crawl engine files both an
 * HTTP 4xx/5xx response AND a failed transport under `state: 'fetch-error'`;
 * only the second carries no status code, and only the second is silent about
 * whether the URL is actually broken.
 */
function isDeadLinkCheck(page: { state: string; statusCode: number | null }): boolean {
  if (page.state === 'discovered' || page.state === 'robots-blocked') return false
  return page.state !== 'fetch-error' || page.statusCode !== null
}

function deadLinkCheckedCount(edges: Iterable<CrawlEdgeObservation>, pages: Iterable<CrawlPageObservation>): number {
  // Match the engine's dead-link scope: only internal anchor targets count.
  // A discovered or robots-blocked URL was never fetched/attempted, so saying
  // it was checked would make the opt-in result deceptively optimistic. A URL
  // whose fetch never completed is the same overstatement one step later: it
  // was attempted, but nothing came back, so it was not checked either.
  const attemptedUrls = new Set<string>()
  for (const page of pages) {
    if (!isDeadLinkCheck(page)) continue
    attemptedUrls.add(page.requestedUrl)
    if (page.finalUrl) attemptedUrls.add(page.finalUrl)
  }
  return new Set([...edges]
    .filter((edge) => edge.type === 'anchor' && edge.classification === 'internal' && attemptedUrls.has(edge.to))
    .map((edge) => edge.to)).size
}

/**
 * Terminal telemetry for one site audit: `site_audit.completed` always, plus
 * `activation.completed` (`kind: site_health`) for a project's first audit that
 * scored at least one page. Agent Readiness is the first-run path, so without this
 * an operator who never runs an answer-visibility sweep never activates.
 *
 * Called only after the terminal state is committed, and never throws: a
 * telemetry or lookup failure must not turn a published crawl into a failed
 * run, which the catch path would otherwise record and report a second time.
 */
function trackSiteAuditOutcome(db: DatabaseClient, input: {
  runId: string
  projectId: string
  status: SiteAuditTelemetryStatus
  startTime: number
  trigger: string | null
  canonicalDomain: string | null
  crawl?: SiteAuditCrawlOutcome
  /** The exception that failed the audit, described without its message. */
  error?: unknown
  operationId: string
  phase: OutcomePhase
  observedPageCount?: number
  observedPageErrors?: number
}): void {
  try {
    const errorCode = input.status === 'cancelled' ? 'RUN_CANCELLED' : input.status === 'failed' ? 'INTERNAL' : undefined
    trackEvent(
      'site_audit.completed',
      {
        ...buildSiteAuditCompletedProps(input),
        operationId: input.operationId,
        operationKind: OutcomeOperationKinds['site-audit'],
        diagnostics: buildOutcomeDiagnostics(input.error, { phase: input.phase }),
        ...(input.observedPageCount !== undefined ? { observedPages: input.observedPageCount, observedPageErrors: input.observedPageErrors } : {}),
        ...(input.status === 'failed' && input.phase === OutcomePhases.setup
          ? { setupFailureReason: siteAuditSetupFailureReason(input.error) } : {}),
        ...(input.status === 'failed' ? describeRunFailure(input.error) : {}),
      },
      errorCode ? { errorCode } : undefined,
    )

    const pagesAudited = input.crawl?.pagesAudited ?? 0
    if (pagesAudited === 0 || input.trigger === RunTriggers.probe) return
    // The snapshot for this run was written in the publish transaction, so any
    // OTHER snapshot means the project already had a scored audit.
    const prior = db.select({ id: siteAuditSnapshots.id })
      .from(siteAuditSnapshots)
      .where(and(eq(siteAuditSnapshots.projectId, input.projectId), ne(siteAuditSnapshots.runId, input.runId)))
      .limit(1)
      .get()
    if (prior) return
    trackEvent('activation.completed', {
      flowVersion: ONBOARDING_FLOW_VERSION,
      kind: 'site_health',
      status: input.status,
      pagesAuditedBucket: bucketOnboardingCount(pagesAudited),
    })
  } catch (error) {
    log.warn('telemetry.failed', { runId: input.runId, projectId: input.projectId, error: describeError(error) })
  }
}

/**
 * Local full-crawl executor.
 *
 * Events update an attempt-local graph durably as they arrive.  A distinct
 * immutable `site_crawl_snapshot` records every terminal traversal. Default
 * reads use the newest snapshot, complete or stopped at its budget (`partial`);
 * an explicitly selected run stays inspectable after a newer scan replaces it.
 */

export async function executeSiteAudit(
  db: DatabaseClient,
  runId: string,
  projectId: string,
  opts: SiteAuditOptions = {},
): Promise<void> {
  const startedAt = new Date().toISOString()
  const claim = db.update(runs)
    .set({ status: 'running', startedAt })
    .where(and(eq(runs.id, runId), eq(runs.projectId, projectId), eq(runs.status, 'queued')))
    .run()
  if (claim.changes === 0) return
  const startTime = Date.now()
  const operationId = crypto.randomUUID()
  let phase: OutcomePhase = OutcomePhases.setup
  const trigger = db.select({ trigger: runs.trigger }).from(runs).where(eq(runs.id, runId)).get()?.trigger ?? null
  let canonicalDomain: string | null = null

  const attemptNumber = (db.select({ value: sql<number>`coalesce(max(${siteCrawlAttempts.attemptNumber}), 0)` })
    .from(siteCrawlAttempts)
    .where(eq(siteCrawlAttempts.runId, runId))
    .get()?.value ?? 0) + 1
  const attemptId = crypto.randomUUID()
  db.insert(siteCrawlAttempts).values({
    id: attemptId,
    projectId,
    runId,
    attemptNumber,
    state: 'running',
    startedAt,
    createdAt: startedAt,
    updatedAt: startedAt,
  }).run()

  const observedPages = new Map<string, CrawlPageObservation>()
  const observedEdges = new Map<string, CrawlEdgeObservation>()
  // Set before the crawl starts; a page on this host is on the main domain.
  let mainHost: string | null = null
  const nodeKeyByUrl = new Map<string, string>()
  const nodePriorityByUrl = new Map<string, number>()

  /**
   * A redirect observation aliases its terminal URL, but it is not the node
   * that owns that terminal response. The crawler intentionally ships pages in
   * deterministic key order (not fetch order), so keep the direct terminal
   * observation as the stable winner independent of row ordering.
   */
  const registerNode = (url: string, nodeKey: string, priority: number, changedUrls: Set<string>): void => {
    const currentPriority = nodePriorityByUrl.get(url)
    const currentNodeKey = nodeKeyByUrl.get(url)
    if (
      currentPriority == null
      || priority > currentPriority
      || (priority === currentPriority && currentNodeKey != null && nodeKey.localeCompare(currentNodeKey) < 0)
    ) {
      nodePriorityByUrl.set(url, priority)
      nodeKeyByUrl.set(url, nodeKey)
      changedUrls.add(url)
    }
  }

  const registerPageNode = (page: CrawlPageObservation, changedUrls: Set<string>): void => {
    observedPages.set(page.key, page)
    // A requested URL names the exact observation, including a redirect node.
    registerNode(page.requestedUrl, page.key, 2, changedUrls)
    // The redirect's final URL is only a fallback until its own terminal page
    // observation arrives. This is what avoids hash-sort-dependent graph keys.
    if (page.finalUrl && page.finalUrl !== page.requestedUrl) registerNode(page.finalUrl, page.key, 1, changedUrls)
  }

  const bindReferences = (tx: DatabaseTransaction, changedUrls: Iterable<string>, now: string): void => {
    for (const url of [...new Set(changedUrls)].sort()) {
      const nodeKey = nodeKeyByUrl.get(url)
      if (!nodeKey) continue
      const scope = [
        eq(siteCrawlEdges.projectId, projectId),
        eq(siteCrawlEdges.runId, runId),
        eq(siteCrawlEdges.attemptId, attemptId),
      ]
      tx.update(siteCrawlEdges).set({ sourceNodeKey: nodeKey, updatedAt: now }).where(and(
        ...scope,
        eq(siteCrawlEdges.sourceUrl, url),
      )).run()
      tx.update(siteCrawlEdges).set({ targetNodeKey: nodeKey, updatedAt: now }).where(and(
        ...scope,
        eq(siteCrawlEdges.targetUrl, url),
      )).run()
      // Resolving canonical identity can flip a page to `hidden`, so the
      // derived column is recomputed for exactly the rows this touches
      // instead of being left at whatever insert time could see.
      const pageScope = [
        eq(siteCrawlPages.projectId, projectId),
        eq(siteCrawlPages.runId, runId),
        eq(siteCrawlPages.attemptId, attemptId),
      ]
      const canonicalTargets = tx.select({
        id: siteCrawlPages.id,
        nodeKey: siteCrawlPages.nodeKey,
        fetchState: siteCrawlPages.fetchState,
        indexabilityState: siteCrawlPages.indexabilityState,
        indexabilityReasons: siteCrawlPages.indexabilityReasons,
      }).from(siteCrawlPages).where(and(...pageScope, eq(siteCrawlPages.canonicalUrl, url))).all()
      for (const target of canonicalTargets) {
        tx.update(siteCrawlPages).set({
          canonicalNodeKey: nodeKey,
          healthState: deriveSiteHealthState({ ...target, canonicalNodeKey: nodeKey }),
          updatedAt: now,
        }).where(eq(siteCrawlPages.id, target.id)).run()
      }
    }
  }

  const persistPage = (tx: DatabaseTransaction, page: CrawlPageObservation, now: string): void => {
    // A URL version keeps its crawl facts (status, canonical, links) but no
    // score or factor evidence: the engine scored a copy of another page.
    const versionOf = urlVersionOf(page)
    const audit = versionOf === null ? page.audit : null
    const canonicalNodeKey = page.canonicalUrl ? nodeKeyByUrl.get(page.canonicalUrl) ?? null : null
    // Persisted once here, by the SAME function the map, the API filter, and
    // the agents read, so no consumer has to recompute it and none can drift.
    const healthState = deriveSiteHealthState({
      fetchState: page.state,
      indexabilityState: page.indexability.state,
      indexabilityReasons: page.indexability.reasons,
      canonicalNodeKey,
      nodeKey: page.key,
    })
    tx.insert(siteCrawlPages).values({
      id: crypto.randomUUID(),
      projectId,
      runId,
      attemptId,
      nodeKey: page.key,
      url: page.requestedUrl,
      site: pageSite(page, mainHost),
      path: pagePath(page),
      parentPath: parentPath(page),
      discoverySource: pageDiscoverySource(page),
      discoveryProvenance: [{
        discoveredFrom: page.provenance.discoveredFrom,
        sitemapSources: page.provenance.sitemapSources,
        root: page.provenance.root,
      }],
      sitemapMetadata: { sources: page.provenance.sitemapSources },
      fetchState: page.state,
      fetchedAt: page.state === 'discovered' || page.state === 'robots-blocked' ? null : now,
      httpStatus: page.statusCode,
      contentType: page.contentType,
      finalUrl: page.finalUrl,
      redirectChain: page.redirectChain.map((hop) => hop.to),
      directives: { metaRobots: page.metaRobots, xRobots: page.xRobots },
      canonicalUrl: page.canonicalUrl,
      canonicalNodeKey,
      indexabilityState: page.indexability.state,
      indexabilityReasons: page.indexability.reasons,
      healthState,
      urlVersionOf: versionOf,
      auditState: pageAuditState(page),
      auditScore: audit?.overallScore ?? null,
      auditFields: audit ? crawlAuditFields(audit) : {},
      inventoryEligible: isInventoryEligible(page),
      depth: page.depth,
      inboundUniqueEdges: page.metrics.inbound.uniqueEdges,
      outboundUniqueEdges: page.metrics.outbound.uniqueEdges,
      inboundOccurrences: page.metrics.inbound.totalOccurrences,
      outboundOccurrences: page.metrics.outbound.totalOccurrences,
      linkScoreRaw: page.metrics.linkScoreRaw,
      linkScoreNormalized: page.metrics.linkScore,
      createdAt: now,
      updatedAt: now,
    }).onConflictDoUpdate({
      target: [siteCrawlPages.projectId, siteCrawlPages.runId, siteCrawlPages.attemptId, siteCrawlPages.nodeKey],
      set: {
        url: page.requestedUrl,
        site: pageSite(page, mainHost),
        path: pagePath(page),
        parentPath: parentPath(page),
        discoverySource: pageDiscoverySource(page),
        discoveryProvenance: [{ discoveredFrom: page.provenance.discoveredFrom, sitemapSources: page.provenance.sitemapSources, root: page.provenance.root }],
        sitemapMetadata: { sources: page.provenance.sitemapSources },
        fetchState: page.state,
        fetchedAt: page.state === 'discovered' || page.state === 'robots-blocked'
          ? null
          : sql`coalesce(${siteCrawlPages.fetchedAt}, ${now})`,
        httpStatus: page.statusCode,
        contentType: page.contentType,
        finalUrl: page.finalUrl,
        redirectChain: page.redirectChain.map((hop) => hop.to),
        directives: { metaRobots: page.metaRobots, xRobots: page.xRobots },
        canonicalUrl: page.canonicalUrl,
        canonicalNodeKey,
        indexabilityState: page.indexability.state,
        indexabilityReasons: page.indexability.reasons,
        healthState,
        urlVersionOf: versionOf,
        auditState: pageAuditState(page),
        auditScore: audit?.overallScore ?? null,
        auditFields: audit ? crawlAuditFields(audit) : {},
        inventoryEligible: isInventoryEligible(page),
        depth: page.depth,
        inboundUniqueEdges: page.metrics.inbound.uniqueEdges,
        outboundUniqueEdges: page.metrics.outbound.uniqueEdges,
        inboundOccurrences: page.metrics.inbound.totalOccurrences,
        outboundOccurrences: page.metrics.outbound.totalOccurrences,
        linkScoreRaw: page.metrics.linkScoreRaw,
        linkScoreNormalized: page.metrics.linkScore,
        updatedAt: now,
      },
    }).run()

  }

  const persistPages = (tx: DatabaseTransaction, pages: CrawlPageObservation[], now: string): void => {
    const changedUrls = new Set<string>()
    // Media is excluded from the GRAPH, not from the observation set.
    //
    // `observedPages` is the record of what the crawl attempted, and three
    // counters read it for exactly that: `deadLinkCheckedCount` builds its
    // attempted-URL set from it, `observedErrorCount` counts fetch failures,
    // and the legacy scorecard admits fetch-error rows. Dropping media here
    // made a broken image report "1 found from 0 checked" — found from the
    // engine's report, checked from a set the image had been removed from —
    // which inverts the invariant that a found dead link was also a checked
    // one. So every observation is recorded, and only the graph is filtered.
    for (const page of pages) observedPages.set(page.key, page)
    const pageNodes = pages.filter(page => !isNonPageMedia(page))
    // Both passes take the filtered list: registration and persistence are
    // independent, so filtering only the first would leave the row written and
    // merely unreferenced, which is not what excluding a node means.
    // Register a whole event before writing references: the final HTML node
    // wins even when it sorts before or after its redirect alias.
    for (const page of pageNodes) registerPageNode(page, changedUrls)
    for (const page of pageNodes) persistPage(tx, page, now)
    bindReferences(tx, changedUrls, now)
  }

  /**
   * The crawler's placement report for one link, or nulls when the crawl never
   * produced one. All three columns move together so a read can tell "we never
   * looked" from "the page declared no landmark that answers the question",
   * which is what `{ navigation: 0, content: 0, unknown: n }` means.
   */
  const edgePlacementColumns = (edge: CrawlEdgeObservation): {
    placementNavigationOccurrences: number | null
    placementContentOccurrences: number | null
    placementUnknownOccurrences: number | null
  } => ({
    placementNavigationOccurrences: edge.placementOccurrences?.navigation ?? null,
    placementContentOccurrences: edge.placementOccurrences?.content ?? null,
    placementUnknownOccurrences: edge.placementOccurrences?.unknown ?? null,
  })

  const persistEdge = (tx: DatabaseTransaction, edge: CrawlEdgeObservation, now: string): void => {
    // A page linking to itself is not a link TO or FROM another page, and the
    // engine's own page metrics already exclude it. Persisting it made the
    // edge table disagree with the page rows built from the same crawl: a
    // self-loop landed in BOTH the inbound and the outbound neighbour list, so
    // every self-linking page read one higher in each direction than its own
    // tiles. Dropping it here is what makes every reader agree by
    // construction, instead of each one remembering to filter.
    if (isSelfLink(edge.from, edge.to)) return
    observedEdges.set(edge.key, edge)
    tx.insert(siteCrawlEdges).values({
      id: crypto.randomUUID(), projectId, runId, attemptId, edgeKey: edge.key,
      sourceNodeKey: nodeKeyByUrl.get(edge.from) ?? edge.from,
      sourceUrl: edge.from,
      targetNodeKey: nodeKeyByUrl.get(edge.to) ?? null,
      targetUrl: edge.to,
      relation: edge.type,
      internal: edge.classification === 'internal',
      followable: edge.followableOccurrences > 0,
      occurrences: edge.totalOccurrences,
      followableOccurrences: edge.followableOccurrences,
      nofollowOccurrences: edge.nofollowOccurrences,
      anchors: edge.anchorSummaries.map((anchor) => anchor.text),
      ...edgePlacementColumns(edge),
      createdAt: now, updatedAt: now,
    }).onConflictDoUpdate({
      target: [siteCrawlEdges.projectId, siteCrawlEdges.runId, siteCrawlEdges.attemptId, siteCrawlEdges.edgeKey],
      set: {
        sourceNodeKey: nodeKeyByUrl.get(edge.from) ?? edge.from,
        sourceUrl: edge.from,
        targetNodeKey: nodeKeyByUrl.get(edge.to) ?? null,
        targetUrl: edge.to,
        relation: edge.type,
        internal: edge.classification === 'internal',
        followable: edge.followableOccurrences > 0,
        occurrences: edge.totalOccurrences,
        followableOccurrences: edge.followableOccurrences,
        nofollowOccurrences: edge.nofollowOccurrences,
        anchors: edge.anchorSummaries.map((anchor) => anchor.text),
        ...edgePlacementColumns(edge),
        updatedAt: now,
      },
    }).run()
  }

  const persistMetrics = (tx: DatabaseTransaction, key: string, metrics: CrawlPageMetrics, now: string): void => {
    tx.update(siteCrawlPages).set({
      inboundUniqueEdges: metrics.inbound.uniqueEdges,
      outboundUniqueEdges: metrics.outbound.uniqueEdges,
      inboundOccurrences: metrics.inbound.totalOccurrences,
      outboundOccurrences: metrics.outbound.totalOccurrences,
      depth: metrics.shortestFollowableAnchorDepth,
      linkScoreRaw: metrics.linkScoreRaw,
      linkScoreNormalized: metrics.linkScore,
      updatedAt: now,
    }).where(and(
      eq(siteCrawlPages.projectId, projectId),
      eq(siteCrawlPages.runId, runId),
      eq(siteCrawlPages.attemptId, attemptId),
      eq(siteCrawlPages.nodeKey, key),
    )).run()
  }

  const persistEvent = async (event: CrawlEvent): Promise<void> => {
    const now = new Date().toISOString()
    db.transaction((tx) => {
      const receipt = tx.select({ checksum: siteCrawlEventReceipts.checksum })
        .from(siteCrawlEventReceipts)
        .where(and(
          eq(siteCrawlEventReceipts.attemptId, attemptId),
          eq(siteCrawlEventReceipts.sequence, event.sequence),
          eq(siteCrawlEventReceipts.batchId, event.batchId),
        )).get()
      if (receipt) {
        if (receipt.checksum !== event.checksum) {
          throw new Error(`Crawl checkpoint checksum mismatch for ${event.batchId} (${event.sequence})`)
        }
        return
      }

      tx.insert(siteCrawlEventReceipts).values({
        id: crypto.randomUUID(), projectId, runId, attemptId,
        sequence: event.sequence, batchId: event.batchId, checksum: event.checksum,
        receipt: { type: event.type }, createdAt: now,
      }).run()

      if (event.type === 'pages') persistPages(tx, event.rows, now)
      if (event.type === 'edges') for (const edge of event.rows) persistEdge(tx, edge, now)
      if (event.type === 'metrics') for (const metric of event.rows) persistMetrics(tx, metric.key, metric.metrics, now)

      const progress = event.type === 'progress'
        ? event.progress
        : event.type === 'summary'
          ? event.summary
          : null
      if (progress) {
        tx.update(siteCrawlAttempts).set({
          lastEventSequence: event.sequence,
          lastEventChecksum: event.checksum,
          pagesDiscovered: progress.pagesDiscovered,
          pagesFetched: progress.pagesFetched,
          pagesEligible: event.type === 'summary'
            ? observedPages.size === 0 ? 0 : [...observedPages.values()].filter(isInventoryEligible).length
            : sql`${siteCrawlAttempts.pagesEligible}`,
          pagesErrored: event.type === 'summary' ? observedErrorCount(observedPages.values()) : sql`${siteCrawlAttempts.pagesErrored}`,
          // Only the summary knows how many URL versions the crawl left unfetched.
          urlVersionsSkipped: event.type === 'summary'
            ? event.summary.urlVersions?.skipped ?? 0
            : sql`${siteCrawlAttempts.urlVersionsSkipped}`,
          edgesDiscovered: progress.edgesObserved,
          updatedAt: now,
        }).where(eq(siteCrawlAttempts.id, attemptId)).run()
      } else {
        tx.update(siteCrawlAttempts).set({
          lastEventSequence: event.sequence,
          lastEventChecksum: event.checksum,
          updatedAt: now,
        }).where(eq(siteCrawlAttempts.id, attemptId)).run()
      }
    })
  }

  try {
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
    if (!project) throw new SiteAuditSetupError(SiteAuditSetupFailureReasons.project_missing, `Project not found: ${projectId}`)
    const approved = db.select({ options: siteCrawlRunRequests.effectiveOptions }).from(siteCrawlRunRequests)
      .where(and(eq(siteCrawlRunRequests.projectId, projectId), eq(siteCrawlRunRequests.runId, runId))).get()
    const mainDomain = approved?.options.mainDomain ?? opts.expectedMainDomain
    if (mainDomain !== undefined && mainDomain !== project.canonicalDomain) {
      throw new SiteAuditSetupError(SiteAuditSetupFailureReasons.target_rejected, 'The main domain changed after this scan was queued. Review the scan settings and start again.')
    }
    canonicalDomain = project.canonicalDomain

    const homepageUrl = toHomepageUrl(project.canonicalDomain)
    const maxPages = clampSiteAuditLimit(opts.maxPages ?? opts.limit)
    const maxEdges = clampSiteAuditEdgeLimit(opts.maxEdges)
    const resolvedRoot = await resolveSiteAuditRootUrl(homepageUrl, {
      resolveTarget: resolvePublicHttpTarget,
      signal: opts.signal,
    })
    const crawlRootUrl = resolvedRoot.effectiveUrl
    mainHost = hostOf(crawlRootUrl)
    if (opts.sitemapUrl) await assertSiteAuditUrlAllowed(opts.sitemapUrl, 'sitemapUrl')
    // Each extra owned site goes through the same public-target gate and
    // redirect rules as the main root, all at once, so slow sites cost one
    // timeout rather than one each. One that cannot be reached is recorded
    // with its reason and skipped; it never fails the main site's scan.
    const extraSites: ExtraSiteRoot[] = await Promise.all(
      [...new Set(opts.sites ?? [])].filter((host) => host !== mainHost).map(async (host): Promise<ExtraSiteRoot> => {
        try {
          const resolved = await resolveSiteAuditRootUrl(toHomepageUrl(host), {
            resolveTarget: resolvePublicHttpTarget,
            signal: opts.signal,
          })
          return { host, rootUrl: resolved.effectiveUrl, error: null }
        } catch (error) {
          if (isCancelled(error, opts.signal)) throw error
          log.warn('extra-site.unreachable', { runId, projectId, host, error: describeError(error) })
          return { host, rootUrl: null, error: describeSiteAuditSetupError(error) }
        }
      }),
    )
    const additionalRoots = extraSites.flatMap((site) => site.rootUrl ? [site.rootUrl] : [])
    // An Advanced project's Properties let the engine flag a page that names
    // another Property. A plan that cannot be read never stops the scan.
    let entities: ReturnType<typeof activePlanEntityRegistry> = null
    try {
      entities = activePlanEntityRegistry(db, projectId)
    } catch (error) {
      log.warn('entity-registry.unavailable', { runId, projectId, error: describeError(error) })
    }

    log.info('start', {
      operationId,
      runId,
      projectId,
      homepageUrl,
      crawlRootUrl,
      redirects: resolvedRoot.redirects.length,
      maxPages,
      maxEdges,
      maxDepth: opts.maxDepth ?? null,
      entityPlanRevision: entities?.planRevision ?? null,
      extraSites: extraSites.map((site) => site.host),
    })
    // The engine (>= 7.1.0) derives maxFetches / maxDurationMs / maxBytes /
    // maxEdges from the page budget natively, so passing only the two limits
    // the operator actually chose is what keeps the page budget the one that
    // binds. Setting any fetch-side budget here would pin it and fight that
    // derivation — an explicit value is honoured exactly, even a bad one.
    phase = OutcomePhases.crawl
    const report: SiteCrawlReport = await runSiteCrawl(crawlRootUrl, {
      mode: 'summary',
      sitemapUrl: opts.sitemapUrl,
      maxPages,
      maxEdges,
      maxDepth: opts.maxDepth,
      checkDeadLinks: opts.checkDeadLinks ?? false,
      includeGeo: opts.includeGeo ?? false,
      includeAgentSkills: opts.includeAgentSkills ?? true,
      skipUrlVersionsAfter: SITE_AUDIT_SKIP_URL_VERSIONS_AFTER,
      ...(additionalRoots.length > 0 ? { additionalRoots } : {}),
      ...(entities ? { entityRegistry: entities.registry } : {}),
      signal: opts.signal,
      onEvent: async (event) => {
        phase = OutcomePhases.persistence
        await persistEvent(event)
        phase = OutcomePhases.crawl
      },
    })

    const crawlSummary = report.summary
    // The engine's rollup counts every audited address. A URL version was
    // fetched only to learn it is a copy of another page, so the score, the
    // factor rollup, the fix counts and the legacy scorecard describe pages:
    // the rollup is recomputed over them with the engine's own formula, the
    // rounded mean page score.
    const pageObservations = [...observedPages.values()].filter((page) => urlVersionOf(page) === null)
    const scoredPages = pageObservations.filter(isScoredPage)
    const pagesAudited = scoredPages.length
    const noScoreMessage = pagesAudited === 0
      ? describeUnscoredSiteAudit(crawlSummary, pageObservations, observedPages.size > pageObservations.length)
      : null
    // A completed crawl of URL versions still has a graph, even though those
    // copies contribute no independent score. Retain it just like a partial.
    if (crawlSummary.complete && crawlSummary.auditRollup.auditedPages === 0 && noScoreMessage) throw new Error(noScoreMessage)
    phase = OutcomePhases.persistence

    // Classification must precede layout: the layout excludes template links
    // from its physics and the sampling query orders by the same column. The
    // ubiquity fallback is a whole-crawl decision (a link's ubiquity is only
    // known once every page has been fetched), so it cannot happen inside the
    // per-event writes even though placement alone could.
    const placementRulesetVersion = crawlSummary.linkPlacementRulesetVersion ?? null
    const templateLinks = classifySiteCrawlTemplateLinks(
      db,
      { projectId, runId, attemptId },
      crawlSummary.pagesFetched,
      placementRulesetVersion,
    )
    log.info('template-links', {
      runId,
      projectId,
      detection: templateLinks.detection,
      templateEdges: templateLinks.templateEdgeCount,
      placementEdges: templateLinks.placementEdgeCount,
      placementRulesetVersion,
    })

    const graphLayout = await prepareSiteCrawlGraphLayout(db, {
      projectId,
      runId,
      attemptId,
      rootUrl: crawlSummary.finalRootUrl ?? crawlSummary.rootUrl,
    }, { signal: opts.signal, timeoutMs: opts.graphLayoutTimeoutMs })
    const finishedAt = new Date().toISOString()
    const aggregateScore = pagesAudited > 0
      ? Math.round(scoredPages.reduce((total, page) => total + page.audit.overallScore, 0) / pagesAudited)
      : null
    const factors = computeFactorAverages(pageObservations)
    const errorCount = observedErrorCount(observedPages.values())
    const terminalStatus: RunStatus = crawlSummary.complete ? 'completed' : 'partial'
    const deadLinksChecked = opts.checkDeadLinks ? deadLinkCheckedCount(observedEdges.values(), observedPages.values()) : 0
    // The engine makes the broken-vs-unverified split itself (6.0.0+): a
    // finding always carries a real error status, and a target that never
    // answered — or answered 429, which describes our crawl rate rather than
    // the resource — lands in `unverified`. Those are different claims and
    // only findings may be shown to a client as broken links.
    const deadLinkFindings = report.deadLinks.findings
    const unverifiedLinks = report.deadLinks.unverified
    const deadLinksFound = deadLinkFindings.length
    // Counted per TARGET, not per finding, because this number's partner is
    // `deadLinksChecked` — the two partition the internal anchor targets the
    // crawl attempted, and `checked` counts unique targets. The engine reports
    // one row per (from, to) edge, so six unreachable URLs linked from several
    // pages each arrive as fifteen rows; printing 15 beside a target-based
    // "193 checked" states two different units as one comparison.
    // `deadLinksFound` stays per-finding on purpose: a broken link is an edge,
    // and each one is a separate thing to fix.
    const deadLinksUnverified = new Set(unverifiedLinks.map((finding) => finding.to)).size
    const legacyIssues = factors.map((factor) => toLegacyIssue(factor, pagesAudited)).filter((issue): issue is SiteAuditCrossCuttingIssueDto => issue !== null)
    const issueEvidence = buildSiteCrawlIssueEvidence(crawlSummary.siteIssues, pageObservations)
    const finalRootUrl = crawlSummary.finalRootUrl ?? crawlSummary.rootUrl
    const sites = siteRollups({
      mainHost: mainHost ?? hostOf(finalRootUrl) ?? new URL(finalRootUrl).hostname,
      mainRootUrl: finalRootUrl,
      extraSites,
      pages: observedPages.values(),
    })

    // Derived layout persistence is isolated from the canonical crawl
    // publication. A worker timeout, package/runtime incompatibility, or row
    // write failure leaves a truthful unavailable graph but can never turn a
    // successful crawl into a failed run. Persist before the terminal CAS so a
    // completed run never exposes a transient "layout pending" state.
    try {
      persistSiteCrawlGraphLayout(db, { projectId, runId, attemptId }, graphLayout, finishedAt)
    } catch (error) {
      log.warn('graph-layout.persist-failed', {
        runId,
        projectId,
        error: describeError(error),
      })
      // A failed node/edge batch rolls its transaction back. Persist the
      // minimal unavailable marker separately so this new snapshot cannot be
      // mistaken for a pre-layout legacy snapshot at read time.
      try {
        persistSiteCrawlGraphLayout(db, { projectId, runId, attemptId }, {
          state: 'unavailable',
          failureCode: 'layout-error',
          totalNodes: graphLayout.totalNodes,
          totalEdges: graphLayout.totalEdges,
          totalTemplateEdges: graphLayout.totalTemplateEdges,
          nodeCount: 0,
          edgeCount: 0,
          nodes: [],
          edges: [],
        }, finishedAt)
      } catch (markerError) {
        log.warn('graph-layout.marker-persist-failed', {
          runId,
          projectId,
          error: describeError(markerError),
        })
      }
    }

    const published = db.transaction((tx) => {
      // Claim terminal publication first, in the same transaction as every
      // snapshot write. If cancellation already won, do not leave an orphaned
      // complete/partial graph behind a cancelled run.
      const claim = tx.update(runs).set({ status: terminalStatus, error: noScoreMessage, finishedAt })
        .where(and(eq(runs.id, runId), eq(runs.status, 'running'))).run()
      if (claim.changes === 0) return false

      // Preserve compatibility only when a real scorecard exists. A partial
      // traversal with zero successful page audits still publishes its graph
      // below, but must not surface a deceptive legacy score of zero.
      if (aggregateScore !== null) {
        tx.insert(siteAuditSnapshots).values({
          id: crypto.randomUUID(), projectId, runId,
          sitemapUrl: opts.sitemapUrl ?? new URL('/sitemap.xml', crawlRootUrl).href,
          auditedAt: crawlSummary.completedAt,
          aggregateScore,
          pagesDiscovered: crawlSummary.pagesDiscovered,
          pagesAudited,
          pagesSkipped: Math.max(0, crawlSummary.pagesDiscovered - crawlSummary.pagesObserved),
          pagesErrored: errorCount,
          factorAverages: factors,
          crossCuttingIssues: legacyIssues,
          prioritizedFixes: legacyIssues.map((issue) => `Improve ${issue.factorName}`),
          createdAt: finishedAt,
        }).run()
        for (const page of observedPages.values()) {
          if (!isLegacyScorecardPage(page)) continue
          tx.insert(siteAuditPages).values({
            id: crypto.randomUUID(), projectId, runId,
            url: page.finalUrl ?? page.requestedUrl,
            overallScore: page.audit?.overallScore ?? 0,
            status: page.audit ? 'success' : 'error',
            error: page.error,
            factors: page.audit?.factors.map(toPageFactor) ?? [],
            createdAt: finishedAt,
          }).run()
        }
      }

      tx.insert(siteCrawlSnapshots).values({
        id: crypto.randomUUID(), projectId, runId, attemptId,
        requestedRootUrl: resolvedRoot.requestedUrl,
        rootUrl: crawlSummary.finalRootUrl ?? crawlSummary.rootUrl,
        crawlSchemaVersion: crawlSummary.crawlSchemaVersion,
        engineVersion: crawlSummary.engineVersion,
        normalizationVersion: crawlSummary.urlNormalizationVersion,
        indexabilityVersion: crawlSummary.indexabilityRulesetVersion,
        linkScoreVersion: crawlSummary.linkScoreAlgorithmVersion,
        effectiveOptions: {
          // Null, never absent: a reader must be able to tell "the operator set
          // no edge budget and the engine derived one" from a missing field.
          mode: 'summary', sitemapUrl: opts.sitemapUrl ?? null, maxPages, maxEdges: maxEdges ?? null,
          maxDepth: opts.maxDepth ?? null, checkDeadLinks: opts.checkDeadLinks ?? false,
          includeGeo: opts.includeGeo ?? false, includeAgentSkills: opts.includeAgentSkills ?? true,
          // The plan revision whose Properties pages were checked against; null when none were.
          entityPlanRevision: entities?.planRevision ?? null,
          // Owned domains asked for besides the main domain, as bare hosts.
          sites: extraSites.map((site) => site.host),
        },
        pageBudget: maxPages,
        edgeBudget: maxEdges ?? null,
        maxDepth: opts.maxDepth ?? null,
        checkDeadLinks: opts.checkDeadLinks ?? false,
        complete: crawlSummary.complete,
        termination: crawlSummary.terminationReason ?? 'complete',
        detailsAvailable: true,
        pagesDiscovered: crawlSummary.pagesDiscovered,
        pagesFetched: crawlSummary.pagesFetched,
        pagesEligible: [...observedPages.values()].filter(isInventoryEligible).length,
        pagesErrored: errorCount,
        edgesDiscovered: crawlSummary.edgesObserved,
        findingsCount: deadLinksFound,
        issueEvidence,
        deadLinkState: report.deadLinks.state,
        deadLinksChecked,
        deadLinksFound,
        deadLinksUnverified,
        templateDetection: templateLinks.detection,
        linkPlacementRulesetVersion: placementRulesetVersion,
        sites,
        createdAt: finishedAt,
        updatedAt: finishedAt,
      }).run()
      if (opts.checkDeadLinks) {
        // Only links with a real error STATUS are persisted as findings. An
        // unverified link is counted on the snapshot and deliberately not
        // written here, because every reader of this table — the API route,
        // the CLI, the dashboard — presents a row as a broken link.
        for (const finding of deadLinkFindings) {
          tx.insert(siteCrawlFindings).values({
            id: crypto.randomUUID(), projectId, runId, attemptId,
            findingKey: finding.key,
            findingType: 'dead-link', severity: 'error',
            sourceNodeKey: nodeKeyByUrl.get(finding.from) ?? null,
            sourceUrl: finding.from,
            targetNodeKey: nodeKeyByUrl.get(finding.to) ?? null,
            targetUrl: finding.to,
            evidence: { statusCode: finding.statusCode, reason: finding.reason },
            createdAt: finishedAt, updatedAt: finishedAt,
          }).run()
        }
      }

      tx.update(siteCrawlAttempts).set({
        state: terminalStatus,
        error: noScoreMessage,
        pagesDiscovered: crawlSummary.pagesDiscovered,
        pagesFetched: crawlSummary.pagesFetched,
        pagesEligible: [...observedPages.values()].filter(isInventoryEligible).length,
        pagesErrored: errorCount,
        edgesDiscovered: crawlSummary.edgesObserved,
        finishedAt,
        updatedAt: finishedAt,
      }).where(eq(siteCrawlAttempts.id, attemptId)).run()
      return true
    })

    if (!published) {
      // Layout publication deliberately precedes the terminal CAS so a
      // completed run never exposes a pending graph. If cancellation won the
      // CAS, remove that unpublished derived data (nodes/edges cascade). A
      // cleanup failure must not replace the typed cancellation result.
      try {
        deleteSiteCrawlGraphLayout(db, { projectId, runId, attemptId })
      } catch (cleanupError) {
        log.warn('graph-layout.cleanup-failed', {
          runId,
          projectId,
          error: describeError(cleanupError),
        })
      }
      const current = db.select({ status: runs.status }).from(runs).where(eq(runs.id, runId)).get()
      if (current?.status === 'cancelled') throw new SiteAuditCancelledError(`Site audit cancelled before publication: ${runId}`)
      throw new Error(`Site audit run was no longer running before publication: ${runId}`)
    }

    log.info('completed', {
      operationId,
      runId,
      projectId,
      status: terminalStatus,
      complete: crawlSummary.complete,
      pages: crawlSummary.pagesObserved,
      urlVersionsSkipped: crawlSummary.urlVersions?.skipped ?? 0,
      urlVersionPatterns: (crawlSummary.urlVersions?.patterns ?? []).map((pattern) => ({
        section: pattern.section,
        parameters: pattern.parameters,
        copies: pattern.copies,
        skipped: pattern.skipped,
      })),
    })
    trackSiteAuditOutcome(db, {
      operationId,
      phase,
      runId,
      projectId,
      status: crawlSummary.complete ? 'completed' : 'partial',
      startTime,
      trigger,
      canonicalDomain,
      crawl: {
        complete: crawlSummary.complete,
        termination: crawlSummary.terminationReason,
        pagesDiscovered: crawlSummary.pagesDiscovered,
        pagesFetched: crawlSummary.pagesFetched,
        pagesAudited,
        pagesErrored: errorCount,
        aggregateScore,
        pageBudget: maxPages,
        checkDeadLinks: opts.checkDeadLinks ?? false,
        deadLinksFound,
      },
    })
  } catch (error) {
    const finishedAt = new Date().toISOString()
    const cancelled = isCancelled(error, opts.signal)
    const message = !cancelled && phase === OutcomePhases.setup ? describeSiteAuditSetupError(error) : describeError(error)
    db.transaction((tx) => {
      tx.update(siteCrawlAttempts).set({
        state: cancelled ? 'cancelled' : 'failed',
        error: message,
        finishedAt,
        updatedAt: finishedAt,
      }).where(eq(siteCrawlAttempts.id, attemptId)).run()
      tx.update(runs).set({
        status: cancelled ? 'cancelled' : 'failed',
        error: message,
        finishedAt,
      }).where(and(eq(runs.id, runId), eq(runs.status, 'running'))).run()
    })
    log.error('failed', { operationId, runId, projectId, phase, cancelled, error: message })
    trackSiteAuditOutcome(db, {
      operationId,
      phase,
      observedPageCount: observedPages.size,
      observedPageErrors: observedErrorCount(observedPages.values()),
      runId,
      projectId,
      status: cancelled ? 'cancelled' : 'failed',
      startTime,
      trigger,
      canonicalDomain,
      error,
    })
    throw error
  }
}
