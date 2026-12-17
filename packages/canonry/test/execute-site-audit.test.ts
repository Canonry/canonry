import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createClient,
  measurementPlanVersions,
  migrate,
  projects,
  runs,
  siteAuditPages,
  siteAuditSnapshots,
  siteCrawlAttempts,
  siteCrawlEdges,
  siteCrawlEventReceipts,
  siteCrawlGraphEdges,
  siteCrawlGraphLayouts,
  siteCrawlGraphNodes,
  siteCrawlPages,
  siteCrawlRunRequests,
  siteCrawlSnapshots,
} from '@canonry/canonry-db'

// The executor is intentionally tested at the event boundary.  The audit
// engine has its own HTTP/BFS suite; Canonry owns receipt, graph, and publish
// semantics.
vi.mock('@canonry/agent-readiness', () => ({ runSiteCrawl: vi.fn() }))
vi.mock('@canonry/canonry-api-routes', () => ({
  resolvePublicHttpTarget: vi.fn(),
  resolveWebhookTarget: vi.fn().mockResolvedValue({ ok: true }),
}))
vi.mock('../src/site-audit-root.js', () => ({
  resolveSiteAuditRootUrl: vi.fn(async (url: string) => {
    const normalizedUrl = new URL(url).href
    return { requestedUrl: normalizedUrl, effectiveUrl: normalizedUrl, redirects: [] }
  }),
}))
import { runSiteCrawl } from '@canonry/agent-readiness'
import { resolveWebhookTarget } from '@canonry/canonry-api-routes'
import { FACTOR_DEFINITIONS, scoreFactors } from '@canonry/agent-readiness/scoring'
import { isNonPageMedia,
  clampSiteAuditEdgeLimit,
  clampSiteAuditLimit,
  executeSiteAudit,
  SITE_AUDIT_DEFAULT_PAGE_LIMIT,
  SITE_AUDIT_MAX_EDGE_LIMIT,
  SITE_AUDIT_MAX_PAGE_LIMIT,
} from '../src/execute-site-audit.js'
import { hashDomain } from '../src/run-telemetry.js'
import { resolveSiteAuditRootUrl } from '../src/site-audit-root.js'
import { SITE_CRAWL_GRAPH_LAYOUT_VERSION } from '../src/site-crawl-graph-layout.js'
import { entityPlan, storePlanRevision } from './site-audit-entity-plan-fixture.js'
import { deriveSiteHealthState, normalizeSiteAuditRunRequest, siteAuditRequestIdentity } from '@canonry/canonry-contracts'

const NOW = '2026-08-08T00:00:00.000Z'

function scoredFactor(id: string, name: string, weight: number, score: number) {
  return {
    id, name, weight, score,
    findings: [{ type: 'info', code: `${id}.test-evidence`, message: `${name} evidence.` }],
    recommendations: [`Improve ${name}.`],
  }
}

function page(key: string, url: string, overrides: Record<string, unknown> = {}) {
  return {
    key,
    requestedUrl: url,
    finalUrl: url,
    state: 'html',
    depth: key === 'page:root' ? 0 : 1,
    provenance: { discoveredFrom: [], sitemapSources: [], root: key === 'page:root' },
    statusCode: 200,
    contentType: 'text/html',
    redirectChain: [],
    canonicalUrl: url,
    metaRobots: [],
    xRobots: [],
    path: new URL(url).pathname,
    directory: '/',
    indexability: { state: 'indexable', reasons: [], rulesetVersion: '1.0.0' },
    audit: {
      url,
      finalUrl: url,
      auditedAt: NOW,
      overallScore: 88,
      factors: [scoredFactor('sd', 'Structured Data', 12, 88)],
      criticalDefects: [{
        id: 'missing-meta-description',
        severity: 'warning',
        detail: 'No meta description found.',
        recommendation: 'Add a concise meta description.',
      }],
    },
    error: null,
    metrics: {
      inbound: { totalOccurrences: 0, uniqueEdges: 0 },
      outbound: { totalOccurrences: 0, uniqueEdges: 0 },
      shortestFollowableAnchorDepth: key === 'page:root' ? 0 : 1,
      linkScoreRaw: 0.5,
      linkScore: 100,
    },
    ...overrides,
  }
}

function summary(overrides: Record<string, unknown> = {}) {
  return {
    crawlSchemaVersion: '1.0',
    engineVersion: '4.5.0',
    crawlEngineVersion: '1.0.0',
    urlNormalizationVersion: '1.0.0',
    indexabilityRulesetVersion: '1.0.0',
    linkScoreAlgorithmVersion: 'pagerank-1.0.0',
    rootUrl: 'https://example.com/',
    finalRootUrl: 'https://example.com/',
    startedAt: NOW,
    completedAt: NOW,
    complete: true,
    terminationReason: null,
    warnings: [],
    pagesDiscovered: 2,
    pagesFetched: 2,
    pagesObserved: 2,
    edgesObserved: 1,
    bytesRead: 100,
    fetchesStarted: 2,
    elapsedMs: 10,
    limits: {
      maxPages: 500,
      maxEdges: 10_000,
      maxFetches: 5000,
      maxDurationMs: 120000,
      maxBytes: 1000000,
      maxPageBytes: 100000,
      maxDepth: 10,
      maxLinksPerPage: 1000,
      maxQueryVariants: 10,
      maxSitemapFanout: 1000,
      maxSitemapUrls: 50000,
      concurrency: 1,
    },
    auditRollup: { auditedPages: 2, aggregateScore: 88, factors: [{ id: 'sd', name: 'Structured Data', count: 2, averageScore: 88 }] },
    ...overrides,
  }
}

async function emitCompleteGraph(
  options: { onEvent?: (event: unknown) => Promise<void> | void },
  complete = true,
  rootUrl = 'https://example.com/',
  summaryOverrides: Record<string, unknown> = {},
) {
  const childUrl = new URL('/a', rootUrl).href
  await options.onEvent?.({
    type: 'pages', sequence: 1, batchId: 'pages-1', checksum: 'pages-checksum',
    rows: [page('page:root', rootUrl), page('page:a', childUrl)],
  })
  await options.onEvent?.({
    type: 'edges', sequence: 2, batchId: 'edges-1', checksum: 'edges-checksum',
    rows: [{
      key: 'edge:root-a', from: rootUrl, to: childUrl, type: 'anchor', classification: 'internal',
      totalOccurrences: 2, followableOccurrences: 2, nofollowOccurrences: 0, anchorSummaries: [{ text: 'A', occurrences: 2 }],
    }],
  })
  await options.onEvent?.({
    type: 'metrics', sequence: 3, batchId: 'metrics-1', checksum: 'metrics-checksum',
    rows: [
      { key: 'page:root', metrics: page('page:root', rootUrl).metrics },
      { key: 'page:a', metrics: page('page:a', childUrl).metrics },
    ],
  })
  const endSummary = summary({
    rootUrl,
    finalRootUrl: rootUrl,
    ...(complete ? {} : { complete: false, terminationReason: 'max-pages' }),
    ...summaryOverrides,
  })
  await options.onEvent?.({ type: 'summary', sequence: 4, batchId: 'summary-1', checksum: complete ? 'summary-ok' : 'summary-partial', summary: endSummary })
  return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
}

describe('clampSiteAuditLimit', () => {
  it('defaults and clamps page budget', () => {
    expect(clampSiteAuditLimit(undefined)).toBe(SITE_AUDIT_DEFAULT_PAGE_LIMIT)
    expect(clampSiteAuditLimit(0)).toBe(1)
    expect(clampSiteAuditLimit(99999)).toBe(SITE_AUDIT_MAX_PAGE_LIMIT)
  })

  it('leaves an unset edge budget unset so the engine derives it from the page count', () => {
    // Passing the flat default here would cap BELOW the engine's derivation
    // (pages x 50, floored at 100,000) for any crawl over 2,000 pages,
    // quietly recreating the ceiling the 7.1.0 engine removed.
    expect(clampSiteAuditEdgeLimit(undefined)).toBeUndefined()
    expect(clampSiteAuditEdgeLimit(Number.NaN)).toBeUndefined()
    expect(clampSiteAuditEdgeLimit(0)).toBe(1)
    expect(clampSiteAuditEdgeLimit(400_000)).toBe(400_000)
    expect(clampSiteAuditEdgeLimit(99_999_999)).toBe(SITE_AUDIT_MAX_EDGE_LIMIT)
  })
})

describe('executeSiteAudit', () => {
  let tmpDir: string
  let db: ReturnType<typeof createClient>
  let projectId: string

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-exec-site-audit-'))
    db = createClient(path.join(tmpDir, 'test.db'))
    migrate(db)
    projectId = crypto.randomUUID()
    db.insert(projects).values({
      id: projectId, name: 'p', displayName: 'P', canonicalDomain: 'example.com', country: 'US', language: 'en', providers: [], locations: [],
      createdAt: NOW, updatedAt: NOW,
    }).run()
    vi.mocked(runSiteCrawl).mockReset()
    vi.mocked(resolveSiteAuditRootUrl).mockReset()
    vi.mocked(resolveSiteAuditRootUrl).mockImplementation(async (url) => {
      const normalizedUrl = new URL(url).href
      return { requestedUrl: normalizedUrl, effectiveUrl: normalizedUrl, redirects: [] }
    })
  })

  afterEach(() => {
    vi.useRealTimers()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  function seedRun(): string {
    const id = crypto.randomUUID()
    db.insert(runs).values({ id, projectId, kind: 'site-audit', status: 'queued', trigger: 'manual', createdAt: NOW }).run()
    return id
  }

  it('rejects a changed queued main domain before resolving the crawl root', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (url, options) => emitCompleteGraph(options, true, url))
    const queue = () => {
      const runId = seedRun()
      const effectiveOptions = normalizeSiteAuditRunRequest({ expectedMainDomain: 'example.com' })
      db.insert(siteCrawlRunRequests).values({
        runId, projectId, identityKey: siteAuditRequestIdentity(effectiveOptions), effectiveOptions, createdAt: NOW,
      }).run()
      return runId
    }
    const runId = queue()
    db.update(projects).set({ canonicalDomain: 'other.example.com' }).where(eq(projects.id, projectId)).run()
    await expect(executeSiteAudit(db, runId, projectId)).rejects.toMatchObject({ reason: 'target_rejected' })
    expect(resolveSiteAuditRootUrl).not.toHaveBeenCalled()
    expect(runSiteCrawl).not.toHaveBeenCalled()
    expect(db.select().from(runs).where(eq(runs.id, runId)).get()?.status).toBe('failed')

    db.update(projects).set({ canonicalDomain: 'example.com' }).where(eq(projects.id, projectId)).run()
    await executeSiteAudit(db, queue(), projectId)
    expect(runSiteCrawl).toHaveBeenCalledTimes(1)
  })

  it('persists checkpoint batches, publishes a complete immutable graph, and keeps legacy audit reads populated', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (url, options) => emitCompleteGraph(options, true, url))
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId, { maxPages: 500, maxEdges: 10_000 })

    expect(db.select().from(runs).where(eq(runs.id, runId)).get()?.status).toBe('completed')
    const attempt = db.select().from(siteCrawlAttempts).where(eq(siteCrawlAttempts.runId, runId)).get()
    expect(attempt).toMatchObject({ state: 'completed', lastEventSequence: 4 })
    expect(db.select().from(siteCrawlEventReceipts).where(eq(siteCrawlEventReceipts.attemptId, attempt!.id)).all()).toHaveLength(4)
    const crawlPages = db.select().from(siteCrawlPages).where(eq(siteCrawlPages.attemptId, attempt!.id)).all()
    expect(crawlPages).toHaveLength(2)
    expect(crawlPages.find((page) => page.nodeKey === 'page:root')?.auditFields).toEqual({
      schemaVersion: '1.0',
      factors: [{
        id: 'sd',
        name: 'Structured Data',
        weight: 12,
        score: 88,
        // This fixture engine records no share, so none is stored: not 12, not 0.
        sharePct: null,
        status: 'pass',
        applicable: null,
        findings: [{ type: 'info', code: 'sd.test-evidence', message: 'Structured Data evidence.' }],
        recommendations: ['Improve Structured Data.'],
      }],
      criticalDefects: [{
        id: 'missing-meta-description',
        severity: 'warning',
        detail: 'No meta description found.',
        recommendation: 'Add a concise meta description.',
      }],
    })
    expect(db.select().from(siteCrawlEdges).where(eq(siteCrawlEdges.attemptId, attempt!.id)).get()).toMatchObject({ occurrences: 2, followable: true })
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).get()).toMatchObject({ complete: true, detailsAvailable: true })
    expect(db.select().from(siteCrawlGraphLayouts).where(eq(siteCrawlGraphLayouts.runId, runId)).get()).toMatchObject({
      state: 'ready', layoutVersion: SITE_CRAWL_GRAPH_LAYOUT_VERSION, totalNodes: 2, totalEdges: 1, nodeCount: 2, edgeCount: 1,
    })
    const graphNodes = db.select().from(siteCrawlGraphNodes).where(eq(siteCrawlGraphNodes.runId, runId)).all()
    expect(graphNodes).toHaveLength(2)
    expect(graphNodes.find((node) => node.nodeKey === 'page:root')).toMatchObject({ x: 0, y: 0, sampleRank: 0 })
    expect(db.select().from(siteCrawlGraphEdges).where(eq(siteCrawlGraphEdges.runId, runId)).get()).toMatchObject({
      edgeKey: 'edge:root-a', sourceNodeKey: 'page:root', targetNodeKey: 'page:a', sampleRank: 0,
    })
    expect(db.select().from(siteAuditSnapshots).where(eq(siteAuditSnapshots.runId, runId)).get()).toMatchObject({ aggregateScore: 88 })
    expect(db.select().from(siteAuditPages).where(eq(siteAuditPages.runId, runId)).all()).toHaveLength(2)
  })

  it("checks pages against the active plan's Properties and records the plan revision", async () => {
    storePlanRevision(db, projectId, entityPlan(), 4)
    vi.mocked(runSiteCrawl).mockImplementation(async (url, options) => emitCompleteGraph(options, true, url))
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId)

    expect(runSiteCrawl).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ entityRegistry: { entities: [
      expect.objectContaining({ key: 'harbor-point', names: ['Harbor Point', 'Harbor Point Apartments', 'Harbor Point Austin'] }),
      expect.objectContaining({ key: 'ridge-view', names: ['Ridge View'] }),
    ] } }))
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).get()?.effectiveOptions).toMatchObject({ entityPlanRevision: 4 })
  })

  it('scans without Properties when the project has no plan or its plan cannot be read', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (url, options) => emitCompleteGraph(options, true, url))
    const withoutPlan = seedRun()
    await executeSiteAudit(db, withoutPlan, projectId)
    expect(vi.mocked(runSiteCrawl).mock.calls[0]?.[1]).not.toHaveProperty('entityRegistry')
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, withoutPlan)).get()?.effectiveOptions).toMatchObject({ entityPlanRevision: null })

    const versionId = storePlanRevision(db, projectId, entityPlan(), 1)
    db.update(measurementPlanVersions).set({ canonicalJson: '{' }).where(eq(measurementPlanVersions.id, versionId)).run()
    const unreadable = seedRun()
    await executeSiteAudit(db, unreadable, projectId)
    expect(vi.mocked(runSiteCrawl).mock.calls[1]?.[1]).not.toHaveProperty('entityRegistry')
    expect(db.select().from(runs).where(eq(runs.id, unreadable)).get()?.status).toBe('completed')
  })

  it('asks the crawl to stop fetching proven URL versions and stores how many it skipped', async () => {
    const urlVersions = {
      skipAfter: 3,
      skipped: 40,
      patterns: [{ section: '/units', parameters: ['forcecache'], copies: 3, skipped: 40, exampleUrl: 'https://example.com/units/1/?forcecache=1' }],
    }
    vi.mocked(runSiteCrawl).mockImplementation(async (url, options) => emitCompleteGraph(options, true, url, { urlVersions }))
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId)

    expect(runSiteCrawl).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({ skipUrlVersionsAfter: 3 }))
    expect(db.select().from(siteCrawlAttempts).where(eq(siteCrawlAttempts.runId, runId)).get()).toMatchObject({ urlVersionsSkipped: 40 })

    // An engine summary without the count (older engines) stores 0.
    vi.mocked(runSiteCrawl).mockImplementation(async (url, options) => emitCompleteGraph(options, true, url))
    const olderRun = seedRun()
    await executeSiteAudit(db, olderRun, projectId)
    expect(db.select().from(siteCrawlAttempts).where(eq(siteCrawlAttempts.runId, olderRun)).get()).toMatchObject({ urlVersionsSkipped: 0 })
  })

  it('does not score URL versions: the site score, fix counts and legacy scorecard cover pages only', async () => {
    const scored = (url: string, score: number) => page(`page:${new URL(url).pathname}${new URL(url).search}`, url, {
      audit: { ...page('page:x', url).audit, overallScore: score, factors: [scoredFactor('sd', 'Structured Data', 12, score)] },
    })
    // Stored shapes from a real crawl: a filter view whose canonical names
    // its path (indexability unknown), and a cache-busting unit address
    // marked noindex with the clean address as canonical.
    const filterView = page('page:filter', 'https://example.com/apartments/?field=neighborhood&value=Buckhead', {
      canonicalUrl: 'https://example.com/apartments/',
      indexability: { state: 'unknown', reasons: ['canonical-to-other'], rulesetVersion: '1.0.0' },
      audit: { ...page('page:x', 'https://example.com/').audit, overallScore: 20, factors: [scoredFactor('sd', 'Structured Data', 12, 20)] },
    })
    const cacheCopy = page('page:unit', 'https://example.com/units/7/?forcecache=1', {
      canonicalUrl: 'https://example.com/units/7/',
      indexability: { state: 'noindex', reasons: ['meta-robots-noindex'], rulesetVersion: '1.0.0' },
      audit: { ...page('page:x', 'https://example.com/').audit, overallScore: 10, factors: [scoredFactor('sd', 'Structured Data', 12, 10)] },
    })
    // A parameter address that names itself as canonical is a page.
    const pageTwo = scored('https://example.com/blog?page=2', 60)
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      await options.onEvent?.({
        type: 'pages', sequence: 1, batchId: 'pages-1', checksum: 'pages-checksum',
        rows: [scored('https://example.com/', 90), scored('https://example.com/apartments/', 70), pageTwo, filterView, cacheCopy],
      })
      // The engine's own rollup counts every audited address: (90+70+60+20+10)/5.
      const endSummary = summary({ pagesObserved: 5, auditRollup: { auditedPages: 5, aggregateScore: 50, factors: [] } })
      await options.onEvent?.({ type: 'summary', sequence: 2, batchId: 'summary-1', checksum: 'summary-ok', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId)

    const snapshot = db.select().from(siteAuditSnapshots).where(eq(siteAuditSnapshots.runId, runId)).get()!
    // (90 + 70 + 60) / 3 = 73.3, not the engine's 50 over five addresses.
    expect(snapshot).toMatchObject({ aggregateScore: 73, pagesAudited: 3 })
    // Scores 90 and 70 pass, 60 is partial; the copies' failing 20 and 10 are not counted.
    expect(snapshot.factorAverages).toEqual([expect.objectContaining({
      id: 'sd', avgScore: 73, status: 'partial', pagesPassing: 2, pagesPartial: 1, pagesFailing: 0,
    })])
    expect(db.select({ url: siteAuditPages.url }).from(siteAuditPages).where(eq(siteAuditPages.runId, runId)).all().map((row) => row.url).sort())
      .toEqual(['https://example.com/', 'https://example.com/apartments/', 'https://example.com/blog?page=2'])

    const rows = db.select().from(siteCrawlPages).where(eq(siteCrawlPages.runId, runId)).all()
    const row = (url: string) => rows.find((candidate) => candidate.url === url)!
    for (const [url, main] of [
      ['https://example.com/apartments/?field=neighborhood&value=Buckhead', 'https://example.com/apartments/'],
      ['https://example.com/units/7/?forcecache=1', 'https://example.com/units/7/'],
    ]) {
      expect(row(url)).toMatchObject({ urlVersionOf: main, auditState: 'url-version', auditScore: null, auditFields: {}, healthState: 'hidden' })
    }
    expect(row('https://example.com/blog?page=2')).toMatchObject({ urlVersionOf: null, auditState: 'success', auditScore: 60 })
  })

  it.each([
    { name: 'omitted', summaryFields: {}, expected: null },
    { name: 'measured empty', summaryFields: { siteIssues: [] }, expected: { schemaVersion: '1.0', groupIdentityVersion: 'duplicate-metadata-v1', siteIssues: [] } },
  ])('persists $name cross-page issue evidence distinctly', async ({ summaryFields, expected }) => {
    vi.mocked(runSiteCrawl).mockImplementation(async (url, options) => emitCompleteGraph(options, true, url, summaryFields))
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId)
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).get()?.issueEvidence).toEqual(expected)
  })

  it.each([true, false])('retains updated issue findings and final depths with complete=%s provenance', async (complete) => {
    const rootUrl = 'https://example.com/'
    const urls = [rootUrl, `${rootUrl}bridge`, `${rootUrl}child`, `${rootUrl}orphan`]
    const title = 'A shared page title for these observed pages'
    const advisory = 'Review this title for useful page-specific context.'
    const message = '4 pages share the same title word for word.'
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const pages = urls.map((url, index) => {
        const original = page(index === 0 ? 'page:root' : `page:${index}`, url)
        return {
          ...original,
          depth: 0,
          provenance: { ...original.provenance, sitemapSources: [`${rootUrl}sitemap.xml`] },
          audit: {
            ...original.audit,
            metadata: { pageTitle: title, metaDescription: null },
            factors: [{
              ...scoredFactor('entity-consistency', 'Entity Consistency', 8, 88),
              recommendations: [advisory],
              advisoryRecommendations: [advisory],
            }],
          },
          metrics: { ...original.metrics, shortestFollowableAnchorDepth: index === 3 ? null : index },
        }
      })
      await options.onEvent?.({ type: 'pages', sequence: 1, batchId: 'initial-pages', checksum: 'initial-pages', rows: pages })
      await options.onEvent?.({
        type: 'edges', sequence: 2, batchId: 'edges', checksum: 'edges',
        rows: [0, 1].map((index) => ({
          key: `edge:${index}`, from: urls[index], to: urls[index + 1], type: 'anchor', classification: 'internal',
          totalOccurrences: 1, followableOccurrences: 1, nofollowOccurrences: 0, anchorSummaries: [{ text: 'Next', occurrences: 1 }],
        })),
      })
      const updatedPages = pages.map((observation) => ({
        ...observation,
        audit: {
          ...observation.audit,
          factors: observation.audit.factors.map((factor) => ({
            ...factor,
            findings: [...factor.findings, { type: 'info', code: 'site.duplicate-title', message }],
          })),
        },
      }))
      await options.onEvent?.({ type: 'pages', sequence: 3, batchId: 'duplicate-pages', checksum: 'duplicate-pages', rows: updatedPages })
      await options.onEvent?.({
        type: 'metrics', sequence: 4, batchId: 'final-metrics', checksum: 'final-metrics',
        rows: pages.map((observation) => ({ key: observation.key, metrics: observation.metrics })),
      })
      const endSummary = summary({
        engineVersion: '7.3.0', complete, terminationReason: complete ? null : 'max-pages',
        pagesDiscovered: 4, pagesFetched: 4, pagesObserved: 4, edgesObserved: 2,
        auditRollup: { auditedPages: 4, aggregateScore: 88, factors: [] },
        siteIssues: [{ code: 'site.duplicate-title', message, affectedUrls: [urls[3], urls[1], urls[0], urls[2], urls[1]] }],
      })
      await options.onEvent?.({ type: 'summary', sequence: 5, batchId: 'summary', checksum: 'summary', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })

    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId)
    const snapshot = db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).get()!
    expect(snapshot).toMatchObject({ complete, termination: complete ? 'complete' : 'max-pages', engineVersion: '7.3.0' })
    expect(snapshot.issueEvidence).toEqual({
      schemaVersion: '1.0', groupIdentityVersion: 'duplicate-metadata-v1',
      siteIssues: [{ key: expect.stringMatching(/^site-issue:[a-f0-9]{64}$/), code: 'site.duplicate-title', message, affectedUrls: urls }],
    })
    const retainedPages = db.select().from(siteCrawlPages).where(eq(siteCrawlPages.runId, runId)).all()
    expect(retainedPages).toHaveLength(4)
    expect(retainedPages.find((row) => row.url === urls[2])?.depth).toBe(2)
    expect(retainedPages.find((row) => row.url === urls[3])?.depth).toBeNull()
    for (const retained of retainedPages) {
      expect(retained.auditScore).toBe(88)
      expect(retained.auditFields).toMatchObject({
        factors: [{
          id: 'entity-consistency', score: 88, status: 'pass',
          advisoryRecommendations: [advisory],
          findings: expect.arrayContaining([{ type: 'info', code: 'site.duplicate-title', message }]),
        }],
      })
    }
  })

  it('persists the crawler placement report, and the ruleset version that produced it', async () => {
    // Placement is the evidence behind every nav-vs-content decision, so it is
    // stored per link rather than collapsed into the decision. The ruleset
    // version on the snapshot is what a read uses to know the scan HAD
    // placement at all, which is unanswerable from links alone on a scan with
    // no links.
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      await options.onEvent?.({
        type: 'pages', sequence: 1, batchId: 'pages-1', checksum: 'pages-checksum',
        rows: [page('page:root', 'https://example.com/'), page('page:a', 'https://example.com/a')],
      })
      await options.onEvent?.({
        type: 'edges', sequence: 2, batchId: 'edges-1', checksum: 'edges-checksum',
        rows: [{
          key: 'edge:root-a', from: 'https://example.com/', to: 'https://example.com/a',
          type: 'anchor', classification: 'internal',
          totalOccurrences: 3, followableOccurrences: 3, nofollowOccurrences: 0,
          anchorSummaries: [{ text: 'A', occurrences: 3 }],
          placementOccurrences: { navigation: 2, content: 1, unknown: 0 },
        }],
      })
      const endSummary = summary({ edgesObserved: 1, linkPlacementRulesetVersion: '1.0.0' })
      await options.onEvent?.({ type: 'summary', sequence: 3, batchId: 'summary-1', checksum: 'summary-ok', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId, {})

    const attempt = db.select().from(siteCrawlAttempts).where(eq(siteCrawlAttempts.runId, runId)).get()
    expect(db.select().from(siteCrawlEdges).where(eq(siteCrawlEdges.attemptId, attempt!.id)).get()).toMatchObject({
      placementNavigationOccurrences: 2,
      placementContentOccurrences: 1,
      placementUnknownOccurrences: 0,
      // One content occurrence makes the whole link editorial, whatever the
      // two nav repeats on the same row say.
      isTemplate: false,
      // The fallback rule never ran, so none of its evidence is invented.
      templateRatio: null,
    })
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).get()).toMatchObject({
      linkPlacementRulesetVersion: '1.0.0',
      templateDetection: 'applied-placement',
    })
  })

  it('records a crawl with no placement report as classified by the weaker rule', async () => {
    // A pre-4.7.0 engine image emits no placement. Nothing may be invented for
    // it: the columns stay NULL and the scan says out loud that ubiquity, not
    // the page layout, produced its split.
    vi.mocked(runSiteCrawl).mockImplementation(async (url, options) => emitCompleteGraph(options, true, url))
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId, {})

    const attempt = db.select().from(siteCrawlAttempts).where(eq(siteCrawlAttempts.runId, runId)).get()
    expect(db.select().from(siteCrawlEdges).where(eq(siteCrawlEdges.attemptId, attempt!.id)).get()).toMatchObject({
      placementNavigationOccurrences: null,
      placementContentOccurrences: null,
      placementUnknownOccurrences: null,
    })
    // Two fetched pages is below the ubiquity floor, so this scan could not be
    // classified by either rule, and it reports exactly that.
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).get()).toMatchObject({
      linkPlacementRulesetVersion: null,
      templateDetection: 'unavailable-too-few-pages',
    })
  })

  it('never stores a self-link, so edges agree with the page metrics', async () => {
    // A page linking to itself is not a link to or from another page, and the
    // engine already excludes it from that page's metrics. Storing it made a
    // self-loop appear in BOTH neighbour lists, so the page read one link
    // higher in each direction than its own tiles.
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      await options.onEvent?.({
        type: 'pages', sequence: 1, batchId: 'pages-1', checksum: 'pages-checksum',
        rows: [page('page:root', 'https://example.com/'), page('page:a', 'https://example.com/a')],
      })
      await options.onEvent?.({
        type: 'edges', sequence: 2, batchId: 'edges-1', checksum: 'edges-checksum',
        rows: [
          {
            key: 'edge:root-a', from: 'https://example.com/', to: 'https://example.com/a',
            type: 'anchor', classification: 'internal',
            totalOccurrences: 2, followableOccurrences: 2, nofollowOccurrences: 0,
            anchorSummaries: [{ text: 'A', occurrences: 2 }],
          },
          {
            // The self-link, with no anchor text, exactly as observed.
            key: 'edge:a-a', from: 'https://example.com/a', to: 'https://example.com/a',
            type: 'anchor', classification: 'internal',
            totalOccurrences: 1, followableOccurrences: 1, nofollowOccurrences: 0,
            anchorSummaries: [],
          },
        ],
      })
      await options.onEvent?.({
        type: 'metrics', sequence: 3, batchId: 'metrics-1', checksum: 'metrics-checksum',
        rows: [
          { key: 'page:root', metrics: page('page:root', 'https://example.com/').metrics },
          { key: 'page:a', metrics: page('page:a', 'https://example.com/a').metrics },
        ],
      })
      const endSummary = summary()
      await options.onEvent?.({ type: 'summary', sequence: 4, batchId: 'summary', checksum: 'summary', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId)

    const edges = db.select().from(siteCrawlEdges).where(eq(siteCrawlEdges.runId, runId)).all()
    expect(edges.map((edge) => edge.edgeKey)).toEqual(['edge:root-a'])
    expect(edges.every((edge) => edge.sourceUrl !== edge.targetUrl)).toBe(true)
    // The published graph sample cannot contain one either, so the map is
    // never asked to draw a loop from a node to itself.
    expect(db.select().from(siteCrawlGraphEdges).where(eq(siteCrawlGraphEdges.runId, runId)).all()
      .every((edge) => edge.sourceNodeKey !== edge.targetNodeKey)).toBe(true)

    // The page metrics the engine reported are untouched: importance and depth
    // never counted the self-link, and dropping it changes neither.
    const pageA = db.select().from(siteCrawlPages).where(eq(siteCrawlPages.nodeKey, 'page:a')).get()!
    expect(pageA.depth).toBe(page('page:a', 'https://example.com/a').metrics.shortestFollowableAnchorDepth)
    expect(pageA.linkScoreNormalized).toBe(page('page:a', 'https://example.com/a').metrics.linkScore)
  })

  it('hands the validated effective root to the crawl engine', async () => {
    vi.mocked(resolveSiteAuditRootUrl).mockResolvedValue({
      requestedUrl: 'https://example.com/',
      effectiveUrl: 'https://www.example.com/',
      redirects: [{ status: 301, from: 'https://example.com/', to: 'https://www.example.com/' }],
    })
    vi.mocked(runSiteCrawl).mockImplementation(async (url, options) => emitCompleteGraph(options, true, url))
    const runId = seedRun()

    await executeSiteAudit(db, runId, projectId)

    expect(resolveSiteAuditRootUrl).toHaveBeenCalledWith('https://example.com', expect.objectContaining({
      resolveTarget: expect.any(Function),
    }))
    expect(runSiteCrawl).toHaveBeenCalledWith('https://www.example.com/', expect.any(Object))
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).get()).toMatchObject({
      requestedRootUrl: 'https://example.com/',
      rootUrl: 'https://www.example.com/',
    })
  })

  it('publishes the crawl when ForceAtlas2 times out and records layout unavailability', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => emitCompleteGraph(options))
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId, { graphLayoutTimeoutMs: 1 })

    expect(db.select().from(runs).where(eq(runs.id, runId)).get()?.status).toBe('completed')
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).get()).toBeDefined()
    expect(db.select().from(siteCrawlGraphLayouts).where(eq(siteCrawlGraphLayouts.runId, runId)).get()).toMatchObject({
      state: 'unavailable', layoutVersion: null, failureCode: 'layout-timeout',
      totalNodes: 2, totalEdges: 1, nodeCount: 0, edgeCount: 0,
    })
    expect(db.select().from(siteCrawlGraphNodes).where(eq(siteCrawlGraphNodes.runId, runId)).all()).toEqual([])
  })

  it('publishes an unavailable marker when ready-layout persistence fails', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const result = await emitCompleteGraph(options)
      vi.spyOn(db, 'transaction').mockImplementationOnce(() => {
        throw new Error('forced graph persistence failure')
      })
      return result
    })
    const runId = seedRun()

    await executeSiteAudit(db, runId, projectId)

    expect(db.select().from(runs).where(eq(runs.id, runId)).get()?.status).toBe('completed')
    expect(db.select().from(siteCrawlGraphLayouts).where(eq(siteCrawlGraphLayouts.runId, runId)).get()).toMatchObject({
      state: 'unavailable', failureCode: 'layout-error', totalNodes: 2, totalEdges: 1, nodeCount: 0, edgeCount: 0,
    })
    expect(db.select().from(siteCrawlGraphNodes).where(eq(siteCrawlGraphNodes.runId, runId)).all()).toEqual([])
    expect(db.select().from(siteCrawlGraphEdges).where(eq(siteCrawlGraphEdges.runId, runId)).all()).toEqual([])
  })

  it('centers the terminal home page when the crawl root redirects from apex to www', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const finalRootUrl = 'https://www.example.com/'
      await options.onEvent?.({
        type: 'pages', sequence: 1, batchId: 'redirected-root-pages', checksum: 'redirected-root-pages',
        rows: [
          page('page:redirect-root', 'https://example.com/', {
            finalUrl: finalRootUrl,
            state: 'redirect',
            depth: 0,
            audit: null,
            indexability: { state: 'redirect', reasons: ['redirect'], rulesetVersion: '1.0.0' },
          }),
          page('page:www-root', finalRootUrl, {
            depth: 0,
            provenance: { discoveredFrom: ['https://example.com/'], sitemapSources: [], root: true },
          }),
        ],
      })
      const endSummary = summary({
        finalRootUrl,
        pagesDiscovered: 2,
        pagesFetched: 2,
        pagesObserved: 2,
        edgesObserved: 0,
        auditRollup: { auditedPages: 1, aggregateScore: 88, factors: [] },
      })
      await options.onEvent?.({ type: 'summary', sequence: 2, batchId: 'redirected-root-summary', checksum: 'redirected-root-summary', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()

    await executeSiteAudit(db, runId, projectId)

    expect(db.select().from(siteCrawlGraphNodes).where(and(
      eq(siteCrawlGraphNodes.runId, runId),
      eq(siteCrawlGraphNodes.nodeKey, 'page:www-root'),
    )).get()).toMatchObject({ sampleRank: 0, x: 0, y: 0 })
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).get()).toMatchObject({
      requestedRootUrl: 'https://example.com/',
      rootUrl: 'https://www.example.com/',
    })
  })

  it('stores the share of the score the engine recorded for every factor, never the weight', async () => {
    // Real engine scoring: the root page has an FAQ, so all sixteen core factors
    // apply; the child page has none, so FAQ reports 0 and the others split its points.
    const engineAudit = (url: string, faqScore: number) => {
      const scored = scoreFactors(FACTOR_DEFINITIONS.map((definition) => ({
        ...definition,
        score: definition.id === 'faq-content' ? faqScore : 80,
        findings: [],
        recommendations: [],
      })))
      return { url, finalUrl: url, auditedAt: NOW, overallScore: scored.overallScore, factors: scored.factors, criticalDefects: [] }
    }
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const rows = [
        page('page:root', 'https://example.com/', { audit: engineAudit('https://example.com/', 80) }),
        page('page:a', 'https://example.com/a', { audit: engineAudit('https://example.com/a', 10) }),
      ]
      await options.onEvent?.({ type: 'pages', sequence: 1, batchId: 'pages', checksum: 'pages', rows })
      const endSummary = summary({ auditRollup: { auditedPages: 2, aggregateScore: 80, factors: [] } })
      await options.onEvent?.({ type: 'summary', sequence: 2, batchId: 'summary', checksum: 'summary', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId)

    const factorOf = (factors: unknown, id: string) => (factors as Array<{ id: string }>).find((factor) => factor.id === id)
    const crawlPages = db.select().from(siteCrawlPages).where(eq(siteCrawlPages.runId, runId)).all()
    const crawlRoot = crawlPages.find((row) => row.nodeKey === 'page:root')!.auditFields.factors
    const crawlChild = crawlPages.find((row) => row.nodeKey === 'page:a')!.auditFields.factors
    expect(factorOf(crawlRoot, 'structured-data')).toMatchObject({ weight: 12, sharePct: 10.9, applicable: true })
    expect(factorOf(crawlChild, 'structured-data')).toMatchObject({ weight: 12, sharePct: 11.6, applicable: true })
    expect(factorOf(crawlChild, 'faq-content')).toMatchObject({ weight: 8, sharePct: 0, applicable: false })

    const legacyPages = db.select().from(siteAuditPages).where(eq(siteAuditPages.runId, runId)).all()
    const legacyRoot = legacyPages.find((row) => row.url === 'https://example.com/')!.factors
    const legacyChild = legacyPages.find((row) => row.url === 'https://example.com/a')!.factors
    expect(factorOf(legacyRoot, 'structured-data')).toEqual({ id: 'structured-data', name: 'Structured Data (JSON-LD)', weight: 12, score: 80, sharePct: 10.9 })
    expect(factorOf(legacyChild, 'faq-content')).toEqual({ id: 'faq-content', name: 'FAQ Content', weight: 8, score: 10, sharePct: 0 })
    for (const factors of [legacyRoot, legacyChild]) {
      expect(Number(factors.reduce((total, factor) => total + (factor.sharePct ?? 0), 0).toFixed(6))).toBe(100)
    }

    // Site share: each factor's mean page share. Structured data (10.9 + 11.6) / 2
    // = 11.25 and FAQ (7.2 + 0) / 2 = 3.6; the leftover tenths go by largest
    // remainder, so the stored rollup adds up to exactly 100.
    const averages = db.select().from(siteAuditSnapshots).where(eq(siteAuditSnapshots.runId, runId)).get()!.factorAverages
    expect(factorOf(averages, 'structured-data')).toMatchObject({ weight: 12, sharePct: 11.3 })
    expect(factorOf(averages, 'faq-content')).toMatchObject({ weight: 8, sharePct: 3.6 })
    expect(Number(averages.reduce((total, factor) => total + (factor.sharePct ?? 0), 0).toFixed(6))).toBe(100)
  })

  it('keeps technically indexable HTML in inventory when factor analysis fails', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const rows = [
        page('page:root', 'https://example.com/'),
        page('page:analysis-failed', 'https://example.com/analysis-failed', { audit: null }),
      ]
      await options.onEvent?.({ type: 'pages', sequence: 1, batchId: 'pages', checksum: 'pages', rows })
      const endSummary = summary({ auditRollup: { auditedPages: 1, aggregateScore: 88, factors: [] } })
      await options.onEvent?.({ type: 'summary', sequence: 2, batchId: 'summary', checksum: 'summary', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId)
    const row = db.select().from(siteCrawlPages).where(eq(siteCrawlPages.nodeKey, 'page:analysis-failed')).get()
    expect(row).toMatchObject({ inventoryEligible: true, auditState: 'not-applicable' })
  })

  it('keeps legacy scorecard rows to audited pages and genuine fetch failures', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const audited = page('page:root', 'https://example.com/')
      const fetchError = page('page:fetch-error', 'https://example.com/unreachable', {
        state: 'fetch-error', statusCode: null, audit: null, error: 'timeout',
        indexability: { state: 'unknown', reasons: ['fetch-error'], rulesetVersion: '1.0.0' },
      })
      const robotsBlocked = page('page:robots', 'https://example.com/private', {
        state: 'robots-blocked', statusCode: null, audit: null, error: null,
        indexability: { state: 'blocked', reasons: ['robots-blocked'], rulesetVersion: '1.0.0' },
      })
      const redirect = page('page:redirect', 'https://example.com/old', {
        state: 'redirect', finalUrl: 'https://example.com/new', audit: null, error: null,
        indexability: { state: 'redirect', reasons: ['redirect'], rulesetVersion: '1.0.0' },
      })
      const nonHtml = page('page:pdf', 'https://example.com/brochure.pdf', {
        state: 'non-html', contentType: 'application/pdf', audit: null, error: null,
        indexability: { state: 'non-html', reasons: ['non-html'], rulesetVersion: '1.0.0' },
      })
      const discovered = page('page:depth', 'https://example.com/deep', {
        state: 'discovered', statusCode: null, audit: null, error: null,
        indexability: { state: 'unknown', reasons: ['max-depth'], rulesetVersion: '1.0.0' },
      })
      await options.onEvent?.({
        type: 'pages', sequence: 1, batchId: 'legacy-row-semantics', checksum: 'legacy-row-semantics',
        rows: [audited, fetchError, robotsBlocked, redirect, nonHtml, discovered],
      })
      const endSummary = summary({
        pagesDiscovered: 6,
        pagesFetched: 4,
        pagesObserved: 6,
        auditRollup: { auditedPages: 1, aggregateScore: 88, factors: [] },
      })
      await options.onEvent?.({ type: 'summary', sequence: 2, batchId: 'summary', checksum: 'summary', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()

    await executeSiteAudit(db, runId, projectId)

    expect(db.select().from(siteAuditSnapshots).where(eq(siteAuditSnapshots.runId, runId)).get()).toMatchObject({
      pagesAudited: 1,
      pagesErrored: 1,
    })
    expect(db.select({ url: siteAuditPages.url, status: siteAuditPages.status, overallScore: siteAuditPages.overallScore, error: siteAuditPages.error })
      .from(siteAuditPages)
      .where(eq(siteAuditPages.runId, runId))
      .all()
      .sort((a, b) => a.url.localeCompare(b.url)))
      .toEqual([
        { url: 'https://example.com/', status: 'success', overallScore: 88, error: null },
        { url: 'https://example.com/unreachable', status: 'error', overallScore: 0, error: 'timeout' },
      ])
  })

  it('stores a cross-cutting issue share at wire precision, not a whole percent', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      // One of three audited pages fails Structured Data: 33.333333% affected, which used to be stored as 33.
      const scored = (key: string, url: string, score: number) => {
        const base = page(key, url)
        return { ...base, audit: { ...base.audit, factors: [scoredFactor('sd', 'Structured Data', 12, score)] } }
      }
      await options.onEvent?.({
        type: 'pages', sequence: 1, batchId: 'three-pages', checksum: 'three-pages',
        rows: [scored('page:root', 'https://example.com/', 10), scored('page:a', 'https://example.com/a', 80), scored('page:b', 'https://example.com/b', 80)],
      })
      const endSummary = summary({
        pagesDiscovered: 3,
        pagesFetched: 3,
        pagesObserved: 3,
        auditRollup: { auditedPages: 3, aggregateScore: 57, factors: [{ id: 'sd', name: 'Structured Data', count: 3, averageScore: 57 }] },
      })
      await options.onEvent?.({ type: 'summary', sequence: 2, batchId: 'summary', checksum: 'summary', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()

    await executeSiteAudit(db, runId, projectId)

    const snapshot = db.select().from(siteAuditSnapshots).where(eq(siteAuditSnapshots.runId, runId)).get()
    expect(snapshot?.crossCuttingIssues).toEqual([expect.objectContaining({
      factorId: 'sd', avgScore: 57, affectedPages: 1, totalPages: 3, affectedPct: 33.333333,
    })])
  })

  it('backfills an inbound edge node key when its target page arrives later', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      await options.onEvent?.({
        type: 'pages', sequence: 1, batchId: 'root', checksum: 'root', rows: [page('page:root', 'https://example.com/')],
      })
      await options.onEvent?.({
        type: 'edges', sequence: 2, batchId: 'edge', checksum: 'edge', rows: [{
          key: 'edge:root-a', from: 'https://example.com/', to: 'https://example.com/a', type: 'anchor', classification: 'internal',
          totalOccurrences: 1, followableOccurrences: 1, nofollowOccurrences: 0, anchorSummaries: [{ text: 'A', occurrences: 1 }],
        }],
      })
      await options.onEvent?.({
        type: 'pages', sequence: 3, batchId: 'target', checksum: 'target', rows: [page('page:a', 'https://example.com/a')],
      })
      const endSummary = summary()
      await options.onEvent?.({ type: 'summary', sequence: 4, batchId: 'summary', checksum: 'summary', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId)
    expect(db.select().from(siteCrawlEdges).where(eq(siteCrawlEdges.edgeKey, 'edge:root-a')).get()?.targetNodeKey).toBe('page:a')
  })

  it('prefers the terminal HTML node and rebinds references after a redirect alias arrives first', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const newUrl = 'https://example.com/new'
      await options.onEvent?.({
        type: 'pages', sequence: 1, batchId: 'pages-initial', checksum: 'pages-initial', rows: [
          page('page:root', 'https://example.com/', { canonicalUrl: newUrl }),
          page('page:old', 'https://example.com/old', {
            finalUrl: newUrl,
            state: 'redirect',
            canonicalUrl: null,
            audit: null,
            indexability: { state: 'redirect', reasons: ['redirect'], rulesetVersion: '1.0.0' },
          }),
        ],
      })
      await options.onEvent?.({
        type: 'edges', sequence: 2, batchId: 'edges-to-new', checksum: 'edges-to-new', rows: [{
          key: 'edge:root-new', from: 'https://example.com/', to: newUrl, type: 'anchor', classification: 'internal',
          totalOccurrences: 1, followableOccurrences: 1, nofollowOccurrences: 0, anchorSummaries: [{ text: 'New', occurrences: 1 }],
        }],
      })
      await options.onEvent?.({
        type: 'pages', sequence: 3, batchId: 'page-final', checksum: 'page-final', rows: [page('page:new', newUrl)],
      })
      const endSummary = summary()
      await options.onEvent?.({ type: 'summary', sequence: 4, batchId: 'summary', checksum: 'summary', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId)

    expect(db.select().from(siteCrawlEdges).where(eq(siteCrawlEdges.edgeKey, 'edge:root-new')).get()?.targetNodeKey).toBe('page:new')
    const root = db.select().from(siteCrawlPages).where(eq(siteCrawlPages.nodeKey, 'page:root')).get()!
    expect(root.canonicalNodeKey).toBe('page:new')
    // Canonical identity resolves after the row is first written, and it flips
    // the derived state. The persisted column must follow, not keep the answer
    // insert time could see.
    expect(root.healthState).toBe('hidden')
    expect(root.healthState).toBe(deriveSiteHealthState(root))
  })

  it('persists the derived health state the contract decides for every page', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => emitCompleteGraph(options))
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId)

    const pages = db.select().from(siteCrawlPages).where(eq(siteCrawlPages.runId, runId)).all()
    expect(pages.length).toBeGreaterThan(0)
    for (const page of pages) {
      // Written once, here, by the same function the map and the API filter
      // read, so no consumer has to recompute it and none can drift.
      expect(page.healthState, page.nodeKey).toBe(deriveSiteHealthState(page))
      expect(page.healthState).not.toBeNull()
    }
  })

  it('counts only attempted internal anchor targets for opted-in dead-link checks', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const anchorTarget = page('page:anchor', 'https://example.com/anchor')
      const canonicalTarget = page('page:canonical', 'https://example.com/canonical')
      const redirectTarget = page('page:redirect', 'https://example.com/redirect', {
        state: 'redirect', audit: null,
        indexability: { state: 'redirect', reasons: ['redirect'], rulesetVersion: '1.0.0' },
      })
      const undiscoveredTarget = page('page:discovered', 'https://example.com/discovered', {
        state: 'discovered', audit: null,
        indexability: { state: 'unknown', reasons: [], rulesetVersion: '1.0.0' },
      })
      await options.onEvent?.({
        type: 'pages', sequence: 1, batchId: 'pages', checksum: 'pages',
        rows: [page('page:root', 'https://example.com/'), anchorTarget, canonicalTarget, redirectTarget, undiscoveredTarget],
      })
      await options.onEvent?.({
        type: 'edges', sequence: 2, batchId: 'edges', checksum: 'edges', rows: [
          { key: 'anchor', from: 'https://example.com/', to: anchorTarget.requestedUrl, type: 'anchor', classification: 'internal', totalOccurrences: 1, followableOccurrences: 1, nofollowOccurrences: 0, anchorSummaries: [] },
          { key: 'canonical', from: 'https://example.com/', to: canonicalTarget.requestedUrl, type: 'canonical', classification: 'internal', totalOccurrences: 1, followableOccurrences: 0, nofollowOccurrences: 0, anchorSummaries: [] },
          { key: 'redirect', from: 'https://example.com/', to: redirectTarget.requestedUrl, type: 'redirect', classification: 'internal', totalOccurrences: 1, followableOccurrences: 0, nofollowOccurrences: 0, anchorSummaries: [] },
          { key: 'unfetched-anchor', from: 'https://example.com/', to: undiscoveredTarget.requestedUrl, type: 'anchor', classification: 'internal', totalOccurrences: 1, followableOccurrences: 1, nofollowOccurrences: 0, anchorSummaries: [] },
        ],
      })
      const endSummary = summary({ pagesDiscovered: 5, pagesFetched: 4, pagesObserved: 5, edgesObserved: 4, auditRollup: { auditedPages: 3, aggregateScore: 88, factors: [] } })
      await options.onEvent?.({ type: 'summary', sequence: 3, batchId: 'summary', checksum: 'summary', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'complete', findings: [], unverified: [] } }
    })
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId, { checkDeadLinks: true })

    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).get()?.deadLinksChecked).toBe(1)
  })

  it('keeps a partial snapshot inspectable without replacing the last complete graph', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => emitCompleteGraph(options, true))
    const goodRun = seedRun()
    await executeSiteAudit(db, goodRun, projectId)

    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => emitCompleteGraph(options, false))
    const partialRun = seedRun()
    await executeSiteAudit(db, partialRun, projectId)

    expect(db.select().from(runs).where(eq(runs.id, partialRun)).get()).toMatchObject({ status: 'partial', error: null })
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, partialRun)).get()).toMatchObject({
      complete: false,
      termination: 'max-pages',
      detailsAvailable: true,
    })
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, goodRun)).get()).toBeDefined()
    expect(db.select().from(siteCrawlAttempts).where(eq(siteCrawlAttempts.runId, partialRun)).get()).toMatchObject({ state: 'partial', error: null })
  })

  it('still counts a broken image as attempted, so found never exceeds checked', async () => {
    // Excluding media from the graph must not exclude it from the record of
    // what the crawl attempted. Draining observedPages made a 404 image report
    // "1 found from 0 checked", inverting deadLinksFound <= deadLinksChecked.
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const root = 'https://example.com/'
      const broken = page('page:broken-image', 'https://example.com/i/gone.jpg', {
        state: 'fetch-error', statusCode: 404, contentType: 'text/html', audit: null,
        indexability: { state: 'unknown', reasons: ['fetch-error'], rulesetVersion: '1.0.0' },
      })
      await options.onEvent?.({
        type: 'pages', sequence: 1, batchId: 'pages-1', checksum: 'pages-1',
        rows: [page('page:root', root), broken],
      })
      const endSummary = summary({ rootUrl: root, finalRootUrl: root })
      await options.onEvent?.({ type: 'summary', sequence: 2, batchId: 'summary-1', checksum: 'summary-ok', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId)

    // The broken image is counted as errored even though it is not a graph node.
    const snapshot = db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).get()
    expect(snapshot?.pagesErrored).toBe(1)
    const urls = db.select({ url: siteCrawlPages.url }).from(siteCrawlPages)
      .where(eq(siteCrawlPages.runId, runId)).all().map(row => row.url)
    expect(urls.some(url => url.endsWith('/gone.jpg'))).toBe(false)
  })

  it('keeps image observations out of the persisted graph, but keeps a PDF', async () => {
    // Guards the WIRING. A unit test of isNonPageMedia still passes with the
    // filter removed from registerPageNode, which is the state that shipped
    // 1,518 JPEGs into a real graph.
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const root = 'https://example.com/'
      const image = page('page:image', 'https://example.com/assets/images/hero.jpg', {
        state: 'non-html', contentType: 'image/jpeg', audit: null,
      })
      const pdf = page('page:pdf', 'https://example.com/brochure.pdf', {
        state: 'non-html', contentType: 'application/pdf', audit: null,
      })
      await options.onEvent?.({
        type: 'pages', sequence: 1, batchId: 'pages-1', checksum: 'pages-1',
        rows: [page('page:root', root), image, pdf],
      })
      const endSummary = summary({ rootUrl: root, finalRootUrl: root })
      await options.onEvent?.({ type: 'summary', sequence: 2, batchId: 'summary-1', checksum: 'summary-ok', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId)

    const urls = db.select({ url: siteCrawlPages.url }).from(siteCrawlPages)
      .where(eq(siteCrawlPages.runId, runId)).all().map(row => row.url)
    expect(urls.some(url => url.endsWith('/hero.jpg'))).toBe(false)
    expect(urls.some(url => url.endsWith('/brochure.pdf'))).toBe(true)
    expect(urls.some(url => url === 'https://example.com/')).toBe(true)
  })

  it('publishes a zero-audit terminated crawl as an inspectable partial graph', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const failedPage = page('page:failed', 'https://example.com/unreachable', {
        state: 'fetch-error', statusCode: null, audit: null, error: 'timeout',
        indexability: { state: 'unknown', reasons: ['fetch-error'], rulesetVersion: '1.0.0' },
      })
      await options.onEvent?.({
        type: 'pages', sequence: 1, batchId: 'failed-page', checksum: 'failed-page', rows: [failedPage],
      })
      const endSummary = summary({
        complete: false,
        terminationReason: 'max-duration',
        pagesDiscovered: 1,
        pagesFetched: 1,
        pagesObserved: 1,
        edgesObserved: 0,
        auditRollup: { auditedPages: 0, aggregateScore: null, factors: [] },
      })
      await options.onEvent?.({ type: 'summary', sequence: 2, batchId: 'summary', checksum: 'summary', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'partial', findings: [], unverified: [] } }
    })
    const runId = seedRun()

    await executeSiteAudit(db, runId, projectId)

    const attempt = db.select().from(siteCrawlAttempts).where(eq(siteCrawlAttempts.runId, runId)).get()!
    expect(attempt.error).toContain('No HTTP status was recorded')
    expect(attempt.error).toContain('Check that the site is reachable')
    expect(db.select().from(runs).where(eq(runs.id, runId)).get()).toMatchObject({ status: 'partial', error: attempt.error })
    expect(attempt.state).toBe('partial')
    expect(db.select().from(siteCrawlEventReceipts).where(eq(siteCrawlEventReceipts.attemptId, attempt.id)).all()).toHaveLength(2)
    expect(db.select().from(siteCrawlPages).where(eq(siteCrawlPages.attemptId, attempt.id)).all()).toHaveLength(1)
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).get()).toMatchObject({
      complete: false,
      termination: 'max-duration',
      detailsAvailable: true,
      pagesErrored: 1,
    })
    // A zero-audit traversal has no scorecard; only its historical crawl graph
    // is published, so it cannot create a deceptive latest score of zero.
    expect(db.select().from(siteAuditSnapshots).where(eq(siteAuditSnapshots.runId, runId)).get()).toBeUndefined()
    expect(db.select().from(siteAuditPages).where(eq(siteAuditPages.runId, runId)).all()).toEqual([])
  })

  it('blames the crawl limit, not the homepage, when a scan stops before scoring a page', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const unchecked = page('page:root', 'https://example.com/', { state: 'discovered', statusCode: null, audit: null })
      await options.onEvent?.({ type: 'pages', sequence: 1, batchId: 'unchecked', checksum: 'unchecked', rows: [unchecked] })
      const endSummary = summary({
        complete: false, terminationReason: 'max-duration', pagesDiscovered: 1, pagesFetched: 0, pagesObserved: 1,
        auditRollup: { auditedPages: 0, aggregateScore: null, factors: [] },
      })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'partial', findings: [], unverified: [] } }
    })
    const runId = seedRun()

    await executeSiteAudit(db, runId, projectId)

    const run = db.select().from(runs).where(eq(runs.id, runId)).get()!
    expect(run).toMatchObject({ status: 'partial', error: 'No pages were scored (1 observed) before the scan stopped.' })
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).get()).toMatchObject({ termination: 'max-duration' })
  })

  it.each([
    { name: 'access denial', pages: [
      { state: 'fetch-error', statusCode: 401 }, { state: 'fetch-error', statusCode: 403 },
    ], expected: ['HTTP 401', 'HTTP 403', 'public access'] },
    { name: 'mixed causes', pages: [
      { state: 'fetch-error', statusCode: 429 }, { state: 'fetch-error', statusCode: 503 },
      { state: 'robots-blocked' }, { state: 'non-html' },
    ], expected: ['HTTP 429', 'rate limit', 'HTTP 503', 'server logs', 'robots.txt', 'HTML page'] },
    { name: 'timed out', pages: [{ state: 'fetch-error', errorCode: 'TIMEOUT' }], expected: ['timed out', 'response time'] },
    { name: 'undetermined', pages: [{ state: 'discovered' }], expected: ['No pages were scored', 'homepage and sitemap'] },
  ])('saves observed causes and actions for a scoreless crawl ($name)', async ({ pages, expected }) => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const rows = pages.map((overrides, index) => page(`page:${index}`, `https://example.com/${index}`, {
        audit: null, statusCode: null, ...overrides,
      }))
      await options.onEvent?.({ type: 'pages', sequence: 1, batchId: 'unscored', checksum: 'unscored', rows })
      const endSummary = summary({ pagesObserved: rows.length, auditRollup: { auditedPages: 0, aggregateScore: null, factors: [] } })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()
    await expect(executeSiteAudit(db, runId, projectId)).rejects.toThrow('No pages were scored')
    const run = db.select().from(runs).where(eq(runs.id, runId)).get()!
    for (const fragment of expected) expect(run.error).toContain(fragment)
    expect(db.select().from(siteCrawlAttempts).where(eq(siteCrawlAttempts.runId, runId)).get()).toMatchObject({ state: 'failed', error: run.error })
  })

  it('keeps a completed graph and explains the missing score when only duplicate URL versions were audited', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const copy = page('page:copy', 'https://example.com/offers?sort=new', { canonicalUrl: 'https://example.com/offers' })
      await options.onEvent?.({ type: 'pages', sequence: 1, batchId: 'copy', checksum: 'copy', rows: [copy] })
      const endSummary = summary({
        pagesObserved: 1, pagesDiscovered: 1, pagesFetched: 1,
        auditRollup: { auditedPages: 1, aggregateScore: 88, factors: [] },
      })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId)
    expect(db.select().from(runs).where(eq(runs.id, runId)).get()).toMatchObject({
      status: 'completed', error: expect.stringContaining('canonical page'),
    })
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).get()).toMatchObject({ complete: true })
    expect(db.select().from(siteAuditSnapshots).where(eq(siteAuditSnapshots.runId, runId)).get()).toBeUndefined()
  })

  it.each([
    { name: 'approved extra site', final: 'https://other.example/', sites: ['other.example'], termination: 'max-pages', warning: false, expected: 'HTTP 403', offHost: false },
    { name: 'unapproved port', final: 'https://example.com:8443/', sites: [], termination: 'max-fetches', warning: true, expected: 'from example.com to example.com:8443', offHost: true },
    { name: 'recorded stop reason', final: 'https://other.example/', sites: [], termination: 'root-host-redirect', warning: false, expected: 'from example.com to other.example', offHost: true },
  ])('explains a root redirect from the crawl evidence ($name)', async ({ final, sites, termination, warning, expected, offHost }) => {
    vi.mocked(runSiteCrawl).mockImplementation(async (root, options) => {
      const redirected = page('page:root', root, { state: 'redirect', finalUrl: final, statusCode: 302, audit: null })
      const rows = [redirected]
      if (!offHost) rows.push(page('page:target', final, { state: 'fetch-error', statusCode: 403, audit: null }))
      await options.onEvent?.({ type: 'pages', sequence: 1, batchId: 'root-redirect', checksum: 'root-redirect', rows })
      const endSummary = summary({
        rootUrl: root, finalRootUrl: final, complete: false, terminationReason: termination,
        warnings: warning ? [{ code: 'root-host-redirect', from: root, to: final, message: 'Target outside the crawl scope' }] : [],
        pagesObserved: rows.length, auditRollup: { auditedPages: 0, aggregateScore: null, factors: [] },
      })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId, { sites })
    const run = db.select().from(runs).where(eq(runs.id, runId)).get()!
    expect(run.error).toContain(expected)
    expect(run.error?.includes('off-host')).toBe(offHost)
    expect(run.status).toBe('partial')
    expect(db.select().from(siteAuditSnapshots).where(eq(siteAuditSnapshots.runId, runId)).get()).toBeUndefined()
  })

  it('keeps fetchedAt null for robots-blocked page inserts and upserts', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const robotsPage = (key: string, url: string) => page(key, url, {
        state: 'robots-blocked', statusCode: null, audit: null, error: null,
        indexability: { state: 'blocked', reasons: ['robots-blocked'], rulesetVersion: '1.0.0' },
      })
      const inserted = robotsPage('page:robots-insert', 'https://example.com/robots-insert')
      const upserted = robotsPage('page:robots-upsert', 'https://example.com/robots-upsert')
      await options.onEvent?.({
        type: 'pages', sequence: 1, batchId: 'robots-pages', checksum: 'robots-pages', rows: [inserted, upserted],
      })
      await options.onEvent?.({
        type: 'pages', sequence: 2, batchId: 'robots-upsert', checksum: 'robots-upsert', rows: [upserted],
      })
      const endSummary = summary({
        complete: false,
        terminationReason: 'max-depth',
        pagesDiscovered: 2,
        pagesFetched: 0,
        pagesObserved: 2,
        edgesObserved: 0,
        auditRollup: { auditedPages: 0, aggregateScore: null, factors: [] },
      })
      await options.onEvent?.({ type: 'summary', sequence: 3, batchId: 'summary', checksum: 'summary', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'partial', findings: [], unverified: [] } }
    })
    const runId = seedRun()

    await executeSiteAudit(db, runId, projectId)

    const rows = db.select().from(siteCrawlPages).where(eq(siteCrawlPages.runId, runId)).all()
    expect(rows).toHaveLength(2)
    expect(rows.map((row) => row.fetchedAt)).toEqual([null, null])
  })

  it('preserves the first fetchedAt timestamp when a fetched page is upserted', async () => {
    vi.useFakeTimers()
    const firstFetchedAt = new Date('2026-08-08T01:00:00.000Z')
    const updatedAt = new Date('2026-08-08T02:00:00.000Z')
    vi.setSystemTime(firstFetchedAt)
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const fetched = page('page:root', 'https://example.com/')
      await options.onEvent?.({ type: 'pages', sequence: 1, batchId: 'fetched-first', checksum: 'fetched-first', rows: [fetched] })
      vi.setSystemTime(updatedAt)
      await options.onEvent?.({ type: 'pages', sequence: 2, batchId: 'fetched-update', checksum: 'fetched-update', rows: [fetched] })
      const endSummary = summary({ pagesDiscovered: 1, pagesFetched: 1, pagesObserved: 1, edgesObserved: 0, auditRollup: { auditedPages: 1, aggregateScore: 88, factors: [] } })
      await options.onEvent?.({ type: 'summary', sequence: 3, batchId: 'summary', checksum: 'summary', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()

    await executeSiteAudit(db, runId, projectId)

    expect(db.select().from(siteCrawlPages).where(eq(siteCrawlPages.nodeKey, 'page:root')).get()).toMatchObject({
      fetchedAt: firstFetchedAt.toISOString(),
      updatedAt: updatedAt.toISOString(),
    })
  })

  it('replays matching event receipts without duplicating graph rows and rejects a mismatched replay', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const event = { type: 'pages', sequence: 1, batchId: 'pages-1', checksum: 'same', rows: [page('page:root', 'https://example.com/')] }
      await options.onEvent?.(event)
      await options.onEvent?.(event)
      await expect(options.onEvent?.({ ...event, checksum: 'different' })).rejects.toThrow(/checksum/i)
      const endSummary = summary({ pagesDiscovered: 1, pagesFetched: 1, pagesObserved: 1, edgesObserved: 0, auditRollup: { auditedPages: 1, aggregateScore: 88, factors: [] } })
      await options.onEvent?.({ type: 'summary', sequence: 2, batchId: 'summary', checksum: 'summary', summary: endSummary })
      return { mode: 'summary', summary: endSummary, deadLinks: { state: 'disabled', findings: [], unverified: [] } }
    })
    const runId = seedRun()
    await executeSiteAudit(db, runId, projectId)
    const attempt = db.select().from(siteCrawlAttempts).where(eq(siteCrawlAttempts.runId, runId)).get()!
    expect(db.select().from(siteCrawlPages).where(eq(siteCrawlPages.attemptId, attempt.id)).all()).toHaveLength(1)
    expect(db.select().from(siteCrawlEventReceipts).where(eq(siteCrawlEventReceipts.attemptId, attempt.id)).all()).toHaveLength(2)
  })

  it('keeps a cancelled run cancelled when the engine rejects with its abort signal', async () => {
    const controller = new AbortController()
    controller.abort(new Error('Cancelled by user'))
    vi.mocked(runSiteCrawl).mockImplementation(async () => { throw controller.signal.reason })
    const runId = seedRun()
    await expect(executeSiteAudit(db, runId, projectId, { signal: controller.signal })).rejects.toThrow('Cancelled by user')
    expect(db.select().from(runs).where(eq(runs.id, runId)).get()?.status).toBe('cancelled')
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).get()).toBeUndefined()
  })

  it('keeps a typed AbortError cancelled without relying on its message text', async () => {
    vi.mocked(runSiteCrawl).mockImplementation(async () => { throw new DOMException('operation stopped', 'AbortError') })
    const runId = seedRun()

    await expect(executeSiteAudit(db, runId, projectId)).rejects.toThrow('operation stopped')

    expect(db.select().from(runs).where(eq(runs.id, runId)).get()).toMatchObject({ status: 'cancelled' })
  })

  it('fails an unrelated engine error after the caller aborts', async () => {
    const controller = new AbortController()
    controller.abort(new Error('Cancelled by user'))
    vi.mocked(runSiteCrawl).mockImplementation(async () => { throw new Error('provider connection failed') })
    const runId = seedRun()

    await expect(executeSiteAudit(db, runId, projectId, { signal: controller.signal })).rejects.toThrow('provider connection failed')

    expect(db.select().from(runs).where(eq(runs.id, runId)).get()).toMatchObject({
      status: 'failed',
      error: 'provider connection failed',
    })
    expect(db.select().from(siteCrawlAttempts).where(eq(siteCrawlAttempts.runId, runId)).get()).toMatchObject({
      state: 'failed',
      error: 'provider connection failed',
    })
  })

  it('does not publish audit snapshots when cancellation wins after the crawl completes', async () => {
    const runId = seedRun()
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const result = await emitCompleteGraph(options)
      db.update(runs).set({ status: 'cancelled', finishedAt: NOW }).where(eq(runs.id, runId)).run()
      return result
    })

    await expect(executeSiteAudit(db, runId, projectId)).rejects.toThrow(/cancelled before publication/i)
    expect(db.select().from(runs).where(eq(runs.id, runId)).get()?.status).toBe('cancelled')
    expect(db.select().from(siteCrawlAttempts).where(eq(siteCrawlAttempts.runId, runId)).get()?.state).toBe('cancelled')
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).get()).toBeUndefined()
    expect(db.select().from(siteAuditSnapshots).where(eq(siteAuditSnapshots.runId, runId)).get()).toBeUndefined()
    expect(db.select().from(siteCrawlGraphLayouts).where(eq(siteCrawlGraphLayouts.runId, runId)).all()).toEqual([])
    expect(db.select().from(siteCrawlGraphNodes).where(eq(siteCrawlGraphNodes.runId, runId)).all()).toEqual([])
    expect(db.select().from(siteCrawlGraphEdges).where(eq(siteCrawlGraphEdges.runId, runId)).all()).toEqual([])
  })

  it('keeps the typed cancellation error when graph cleanup loses its storage write', async () => {
    const runId = seedRun()
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const result = await emitCompleteGraph(options)
      db.update(runs).set({ status: 'cancelled', finishedAt: NOW }).where(eq(runs.id, runId)).run()
      return result
    })
    vi.spyOn(db, 'delete').mockImplementationOnce(() => {
      throw new Error('graph cleanup storage failed')
    })

    await expect(executeSiteAudit(db, runId, projectId)).rejects.toThrow(/cancelled before publication/i)
    expect(db.select().from(runs).where(eq(runs.id, runId)).get()?.status).toBe('cancelled')
  })

  it('honors a signal-only cancellation that arrives after the crawl returns', async () => {
    const controller = new AbortController()
    vi.mocked(runSiteCrawl).mockImplementation(async (_url, options) => {
      const result = await emitCompleteGraph(options)
      controller.abort(new Error('cancelled after crawl'))
      return result
    })
    const runId = seedRun()

    await expect(executeSiteAudit(db, runId, projectId, { signal: controller.signal })).rejects.toThrow('cancelled after crawl')

    expect(db.select().from(runs).where(eq(runs.id, runId)).get()?.status).toBe('cancelled')
    expect(db.select().from(siteCrawlAttempts).where(eq(siteCrawlAttempts.runId, runId)).get()?.state).toBe('cancelled')
    expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.runId, runId)).all()).toEqual([])
    expect(db.select().from(siteCrawlGraphLayouts).where(eq(siteCrawlGraphLayouts.runId, runId)).all()).toEqual([])
  })

  describe('telemetry', () => {
    const TELEMETRY_ENV_KEYS = [
      'CANONRY_ANONYMOUS_ID',
      'CANONRY_TELEMETRY_DISABLED',
      'DO_NOT_TRACK',
      'CI',
      'CANONRY_CONFIG_DIR',
    ] as const
    // The canonry.ai collector rejects a larger body with a 400 that
    // fire-and-forget `trackEvent` never surfaces.
    const COLLECTOR_MAX_BODY_BYTES = 2048

    let savedEnv: Partial<Record<(typeof TELEMETRY_ENV_KEYS)[number], string>>
    let configDir: string

    beforeEach(() => {
      savedEnv = {}
      for (const key of TELEMETRY_ENV_KEYS) {
        if (process.env[key] !== undefined) savedEnv[key] = process.env[key]
        delete process.env[key]
      }
      process.env.CANONRY_ANONYMOUS_ID = crypto.randomUUID()
      // An empty config dir is the documented no-config state, where telemetry
      // defaults on. Without it the host's own ~/.canonry/config.yaml decides,
      // and an operator machine with telemetry off makes every assertion vacuous.
      configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-site-audit-telemetry-'))
      process.env.CANONRY_CONFIG_DIR = configDir
    })

    afterEach(() => {
      for (const key of TELEMETRY_ENV_KEYS) {
        const value = savedEnv[key]
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      }
      fs.rmSync(configDir, { recursive: true, force: true })
    })

    async function captureTelemetry(run: () => Promise<void>) {
      const payloads: Array<Record<string, unknown>> = []
      const bodyBytes: number[] = []
      const originalFetch = globalThis.fetch
      globalThis.fetch = async (_url: string | URL | Request, init?: RequestInit) => {
        if (init?.body) {
          bodyBytes.push(Buffer.byteLength(String(init.body)))
          payloads.push(JSON.parse(String(init.body)))
        }
        return new Response(JSON.stringify({ ok: true }))
      }
      try {
        await run()
        await new Promise(resolve => setTimeout(resolve, 30))
        return { payloads, bodyBytes }
      } finally {
        globalThis.fetch = originalFetch
      }
    }

    const byEvent = (payloads: Array<Record<string, unknown>>, event: string) =>
      payloads.filter(payload => payload.event === event)

    it('reports a published crawl and activates the project on its first scored audit only', async () => {
      vi.mocked(runSiteCrawl).mockImplementation(async (url, options) => emitCompleteGraph(options, true, url))

      const { payloads, bodyBytes } = await captureTelemetry(async () => {
        await executeSiteAudit(db, seedRun(), projectId, { maxPages: 500 })
        await executeSiteAudit(db, seedRun(), projectId, { maxPages: 500 })
      })

      const audits = byEvent(payloads, 'site_audit.completed')
      expect(audits).toHaveLength(2)
      expect(audits[0]).not.toHaveProperty('errorCode')
      const { durationMs, ...properties } = audits[0]!.properties as Record<string, unknown>
      expect(durationMs).toEqual(expect.any(Number))
      expect(properties).toEqual({
        status: 'completed',
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        operationKind: 'site-audit',
        diagnostics: { phase: 'persistence' },
        trigger: 'manual',
        domainHash: hashDomain('example.com'),
        complete: true,
        pagesDiscovered: 2,
        pagesFetched: 2,
        pagesAudited: 2,
        pagesErrored: 0,
        aggregateScore: 88,
        pageBudget: 500,
        checkDeadLinks: false,
      })

      const activations = byEvent(payloads, 'activation.completed')
      expect(activations).toHaveLength(1)
      expect(activations[0]!.properties).toEqual({
        flowVersion: 1,
        kind: 'site_health',
        status: 'completed',
        pagesAuditedBucket: '2-3',
      })
      expect(bodyBytes.length).toBe(payloads.length)
      for (const bytes of bodyBytes) expect(bytes).toBeLessThanOrEqual(COLLECTOR_MAX_BODY_BYTES)
    })

    it('reports a budget-terminated crawl as partial with its termination reason', async () => {
      vi.mocked(runSiteCrawl).mockImplementation(async (url, options) => emitCompleteGraph(options, false, url))

      const { payloads } = await captureTelemetry(async () => {
        await executeSiteAudit(db, seedRun(), projectId, { checkDeadLinks: true })
      })

      const [audit] = byEvent(payloads, 'site_audit.completed')
      expect(audit!.properties).toMatchObject({
        status: 'partial',
        complete: false,
        termination: 'max-pages',
        pagesAudited: 2,
        checkDeadLinks: true,
        deadLinksFound: 0,
      })
      expect(byEvent(payloads, 'activation.completed')[0]!.properties).toMatchObject({ kind: 'site_health', status: 'partial' })
    })

    it('reports the failed setup reason while preserving the local error', async () => {
      const message = 'audit-target.example does not resolve'
      const root = await vi.importActual<typeof import('../src/site-audit-root.js')>('../src/site-audit-root.js')
      vi.mocked(resolveSiteAuditRootUrl).mockImplementationOnce((url) => root.resolveSiteAuditRootUrl(url, {
        resolveTarget: async () => ({ ok: false, unresolved: true, message }),
      }))
      const runId = seedRun()
      const { payloads } = await captureTelemetry(async () => {
        await expect(executeSiteAudit(db, runId, projectId)).rejects.toThrow(message)
      })
      expect(runSiteCrawl).not.toHaveBeenCalled()
      const run = db.select().from(runs).where(eq(runs.id, runId)).get()!
      expect(run.error).toContain(message)
      expect(run.error).toContain('DNS')
      expect(db.select().from(siteCrawlAttempts).where(eq(siteCrawlAttempts.runId, runId)).get()?.error).toBe(run.error)
      const audits = byEvent(payloads, 'site_audit.completed')
      expect(audits).toHaveLength(1)
      expect(audits[0]).toMatchObject({ errorCode: 'INTERNAL', properties: {
        status: 'failed', trigger: 'manual', diagnostics: { phase: 'setup' }, setupFailureReason: 'dns', observedPages: 0,
      } })
      expect(JSON.stringify(audits[0])).not.toContain('audit-target.example')
    })

    it.each([
      [new Error('certificate expired'), 'unknown', 'server logs'],
      [Object.assign(new Error('certificate expired'), { code: 'CERT_HAS_EXPIRED' }), 'tls', 'certificate chain'],
      [Object.assign(new Error('reset'), { code: 'ECONNRESET' }), 'network', 'reachable from the Canonry server'],
      [new Error('socket failed', { cause: Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }) }), 'timeout', 'response time'],
    ])('classifies structured setup errors (%s)', async (error, reason, action) => {
      vi.mocked(resolveSiteAuditRootUrl).mockRejectedValueOnce(error)
      const runId = seedRun()
      const { payloads } = await captureTelemetry(async () => {
        await expect(executeSiteAudit(db, runId, projectId)).rejects.toBe(error)
      })
      expect(db.select().from(runs).where(eq(runs.id, runId)).get()?.error).toContain(action)
      expect(byEvent(payloads, 'site_audit.completed')[0]?.properties).toMatchObject({ setupFailureReason: reason })
    })

    it('reports a refused explicit sitemap without its URL', async () => {
      vi.mocked(resolveWebhookTarget).mockResolvedValueOnce({ ok: false, message: '"url" is unavailable' })
      const runId = seedRun()
      const { payloads } = await captureTelemetry(async () => {
        await expect(executeSiteAudit(db, runId, projectId, { sitemapUrl: 'https://custom.example/sitemap.xml' }))
          .rejects.toThrow('sitemapUrl is unavailable')
      })
      expect(db.select().from(runs).where(eq(runs.id, runId)).get()?.error).toContain('automatic sitemap discovery')
      const [audit] = byEvent(payloads, 'site_audit.completed')
      expect(audit?.properties).toMatchObject({ setupFailureReason: 'sitemap_rejected' })
      expect(JSON.stringify(audit)).not.toContain('custom.example')
    })

    it('ignores setup reasons when setup is cancelled', async () => {
      const error = new DOMException('stop', 'AbortError')
      const runId = seedRun()
      vi.mocked(resolveSiteAuditRootUrl).mockRejectedValueOnce(error)
      const { payloads } = await captureTelemetry(async () => {
        await expect(executeSiteAudit(db, runId, projectId)).rejects.toBe(error)
      })
      expect(db.select().from(runs).where(eq(runs.id, runId)).get()).toMatchObject({ status: 'cancelled', error: 'stop' })
      const [audit] = byEvent(payloads, 'site_audit.completed')
      expect(audit).toMatchObject({ errorCode: 'RUN_CANCELLED', properties: { diagnostics: { phase: 'setup' } } })
      expect(audit?.properties).not.toHaveProperty('setupFailureReason')
    })

    it('reports a failed crawl without crawl counts, as INTERNAL with its error class, and does not activate', async () => {
      vi.mocked(runSiteCrawl).mockImplementation(async () => { throw new Error('provider connection failed') })

      const { payloads } = await captureTelemetry(async () => {
        await expect(executeSiteAudit(db, seedRun(), projectId)).rejects.toThrow('provider connection failed')
      })

      const audits = byEvent(payloads, 'site_audit.completed')
      expect(audits).toHaveLength(1)
      expect(audits[0]!.errorCode).toBe('INTERNAL')
      expect(audits[0]!.properties).toMatchObject({ operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), operationKind: 'site-audit', diagnostics: { phase: 'crawl' }, observedPages: 0, observedPageErrors: 0 })
      expect(Object.keys(audits[0]!.properties as object).sort()).toEqual(['diagnostics', 'domainHash', 'durationMs', 'errorName', 'observedPageErrors', 'observedPages', 'operationId', 'operationKind', 'status', 'trigger'])
      expect(audits[0]!.properties).toMatchObject({ status: 'failed', errorName: 'Error' })
      expect(JSON.stringify(audits[0])).not.toContain('provider connection failed')
      expect(byEvent(payloads, 'activation.completed')).toEqual([])
    })

    it('reports a cancelled crawl with RUN_CANCELLED', async () => {
      vi.mocked(runSiteCrawl).mockImplementation(async () => { throw new DOMException('operation stopped', 'AbortError') })

      const { payloads } = await captureTelemetry(async () => {
        await expect(executeSiteAudit(db, seedRun(), projectId)).rejects.toThrow('operation stopped')
      })

      const audits = byEvent(payloads, 'site_audit.completed')
      expect(audits).toHaveLength(1)
      expect(audits[0]!.errorCode).toBe('RUN_CANCELLED')
      expect(audits[0]!.properties).toMatchObject({ status: 'cancelled' })
      expect(byEvent(payloads, 'activation.completed')).toEqual([])
    })
  })
})

describe('isNonPageMedia', () => {
  const at = (requestedUrl: string, contentType: string | null = null) => ({ requestedUrl, contentType })

  it('excludes the image tree that flooded a real crawl', () => {
    // 1,518 of these came from one /assets/images/ directory: 13% of the nodes.
    expect(isNonPageMedia(at('https://example.com/assets/images/004-Model-LR.jpg'))).toBe(true)
    expect(isNonPageMedia(at('https://example.com/assets/images/006_dsc01166-new_993.JPG'))).toBe(true)
  })

  it('keeps a PDF and a text file, which an answer engine can read', () => {
    expect(isNonPageMedia(at('https://example.com/brochure.pdf'))).toBe(false)
    expect(isNonPageMedia(at('https://example.com/robots.txt'))).toBe(false)
  })

  it('keeps ordinary pages, including deep and trailing-slash paths', () => {
    expect(isNonPageMedia(at('https://example.com/'))).toBe(false)
    expect(isNonPageMedia(at('https://example.com/apartments/atlanta-metro/dunwoody-apts/'))).toBe(false)
  })

  it('catches an extensionless media URL by content type', () => {
    expect(isNonPageMedia(at('https://cdn.example.com/media/12345', 'image/webp'))).toBe(true)
    expect(isNonPageMedia(at('https://example.com/video/9', 'video/mp4; codecs=avc1'))).toBe(true)
  })

  it('does not let a query value masquerade as an extension', () => {
    // The PATH decides. A page tagged with an image-looking param is a page.
    expect(isNonPageMedia(at('https://example.com/gallery?utm_content=hero.png'))).toBe(false)
  })

  it('excludes media whose URL carries a query string', () => {
    expect(isNonPageMedia(at('https://example.com/assets/images/hero.jpg?v=2'))).toBe(true)
  })

  it('falls back to the raw string when the URL will not parse', () => {
    expect(isNonPageMedia(at('not-a-url/logo.svg'))).toBe(true)
    expect(isNonPageMedia(at('not-a-url/page'))).toBe(false)
  })
})
