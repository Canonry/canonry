import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { bingQueryStats, bingUrlInspections, bingCoverageSnapshots, createClient, projects, runs } from '@canonry/canonry-db'
import { bingRoutes, __resetBingCrawlIssuesCacheForTest } from '../src/bing.js'
import type { BingConnectionRecord, BingConnectionStore } from '../src/bing.js'
import { createOutcomeEmitter, type OutcomeTelemetryEvent } from '../src/outcome-telemetry.js'

function buildApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bing-routes-test-'))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createTestDatabase(dbPath)

  const connections = new Map<string, BingConnectionRecord>()
  const bingConnectionStore: BingConnectionStore = {
    getConnection: (domain) => connections.get(domain),
    upsertConnection: (connection) => {
      connections.set(connection.domain, connection)
      return connection
    },
    updateConnection: (domain, patch) => {
      const existing = connections.get(domain)
      if (!existing) return undefined
      const next = { ...existing, ...patch }
      connections.set(domain, next)
      return next
    },
    deleteConnection: (domain) => connections.delete(domain),
  }

  const app = Fastify()
  const events: OutcomeTelemetryEvent[] = []
  app.decorate('emitOutcome', createOutcomeEmitter(event => events.push(event)))
  app.decorate('db', db)
  app.register(bingRoutes, { bingConnectionStore })

  return { app, db, tmpDir, connections, events }
}

describe('Bing routes', () => {
  let app: ReturnType<typeof buildApp>['app']
  let db: ReturnType<typeof createClient>
  let tmpDir: string
  let connections: Map<string, BingConnectionRecord>
  let projectId: string
  let events: OutcomeTelemetryEvent[]

  beforeAll(async () => {
    const ctx = buildApp()
    app = ctx.app
    db = ctx.db
    tmpDir = ctx.tmpDir
    connections = ctx.connections
    events = ctx.events
    await app.ready()

    projectId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(projects).values({
      id: projectId,
      name: 'test-project',
      displayName: 'Test Project',
      canonicalDomain: 'example.com',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: [],
      locations: [],
      defaultLocation: null,
      configSource: 'cli',
      configRevision: 1,
      createdAt: now,
      updatedAt: now,
    }).run()
  })

  beforeEach(async () => {
    db.delete(bingUrlInspections).run()
    db.delete(bingCoverageSnapshots).run()
    connections.clear()
    events.length = 0
    __resetBingCrawlIssuesCacheForTest()

    const now = new Date().toISOString()
    connections.set('example.com', {
      domain: 'example.com',
      apiKey: 'test-key',
      siteUrl: 'https://example.com/',
      createdAt: now,
      updatedAt: now,
    })

    // Default: no crawl issues. Individual tests override with mockResolvedValue.
    const bingModule = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bingModule, 'getCrawlIssues').mockResolvedValue([])
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('maps HttpStatus into httpCode and leaves inIndex null when Bing returns no crawl or discovery signals', async () => {
    const bingModule = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bingModule, 'getUrlInfo').mockResolvedValue({
      Url: 'https://example.com/page',
      HttpStatus: 200,
      DocumentSize: 0,
      IsPage: true,
    })

    const res = await app.inject({
      method: 'POST',
      url: '/projects/test-project/bing/inspect-url',
      payload: { url: 'https://example.com/page' },
    })

    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      url: string
      httpCode: number | null
      inIndex: boolean | null
      documentSize: number | null
    }
    expect(body.url).toBe('https://example.com/page')
    expect(body.httpCode).toBe(200)
    expect(body.inIndex).toBeNull()
    expect(body.documentSize).toBe(0)

    const rows = db.select().from(bingUrlInspections).all()
    expect(rows).toHaveLength(1)
    expect(rows[0]!.httpCode).toBe(200)
    expect(rows[0]!.inIndex).toBeNull()
    expect(rows[0]!.syncRunId).toBeTruthy()

    const inspectRuns = db.select().from(runs)
      .where(eq(runs.kind, RunKinds['bing-inspect']))
      .all()
    expect(inspectRuns).toHaveLength(1)
    expect(inspectRuns[0]!.status).toBe(RunStatuses.completed)
    expect(inspectRuns[0]!.trigger).toBe(RunTriggers.manual)
    expect(rows[0]!.syncRunId).toBe(inspectRuns[0]!.id)
    expect(events).toMatchObject([{ event: 'feature.completed', properties: {
      operationKind: 'url-inspection', operationId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      status: 'succeeded', counts: { urls: 1 }, diagnostics: { phase: 'persistence', remainingWork: 0 },
    } }])
    expect(JSON.stringify(events)).not.toContain('https://example.com/page')
  })

  it('reports a Bing 400 throttle with its real status and unresolved inspection, without provider text', async () => {
    const bingModule = await import('@canonry/canonry-integration-bing')
    const error = new bingModule.BingApiError('private account ThrottleHost', 400, 5, '600')
    error.retryCount = 3
    vi.spyOn(bingModule, 'getUrlInfo').mockRejectedValue(error)
    const response = await app.inject({ method: 'POST', url: '/projects/test-project/bing/inspect-url', payload: { url: 'https://example.com/page' } })
    // The caller is told to retry (502); the telemetry keeps Bing's own 400.
    expect(response.statusCode).toBe(502)
    expect(response.json<{ code: string; message: string }>()).toMatchObject({ code: 'PROVIDER_ERROR', message: 'private account ThrottleHost' })
    expect(events).toMatchObject([{ event: 'feature.completed', properties: {
      operationKind: 'url-inspection', status: 'failed', reasonCode: 'RATE_LIMITED',
      diagnostics: { phase: 'provider-request', httpStatus: 400, retryCount: 3, retryAfterBucket: '5m_to_30m', remainingWork: 1 },
    } }])
    expect(JSON.stringify(events)).not.toMatch(/private account|example.com/)
  })

  describe('inspect-url refusals', () => {
    // Bing's own ErrorCode values, as the client parses them from the body:
    // 1 InternalError, 2 UnknownError, 4 ThrottleUser, 5 ThrottleHost,
    // 7 InvalidUrl, 14 NotAuthorized.
    async function inspectFailing(error: Error) {
      const bingModule = await import('@canonry/canonry-integration-bing')
      vi.spyOn(bingModule, 'getUrlInfo').mockRejectedValueOnce(error)
      const response = await app.inject({ method: 'POST', url: '/projects/test-project/bing/inspect-url', payload: { url: 'https://example.com/page' } })
      return { status: response.statusCode, body: response.json<{ code?: string; message: string }>() }
    }

    it('refuses a throttle in every form Bing sends it as PROVIDER_ERROR (502), so `bing refresh` exits 2', async () => {
      const { BingApiError } = await import('@canonry/canonry-integration-bing')
      const throttles = [
        new BingApiError('Bing API error (400): {"ErrorCode":5,"Message":"ERROR!!! ThrottleHost"}', 400, 5),
        // Named only by its code: the message carries no throttle marker.
        new BingApiError('Bing API error (400): {"ErrorCode":4}', 400, 4),
        new BingApiError('Bing API rate limit exceeded', 429, null, '30'),
      ]
      for (const error of throttles) {
        expect(await inspectFailing(error)).toEqual({ status: 502, body: expect.objectContaining({ code: 'PROVIDER_ERROR', message: error.message }) })
      }
    })

    it('refuses a failure on Bing\'s side as PROVIDER_ERROR (502), though Bing answered InternalError and UnknownError with 400', async () => {
      const { BingApiError } = await import('@canonry/canonry-integration-bing')
      const faults = [
        new BingApiError('Bing API error (400): {"ErrorCode":1,"Message":"ERROR!!! InternalError"}', 400, 1),
        new BingApiError('Bing API error (400): {"ErrorCode":2,"Message":"ERROR!!! UnknownError"}', 400, 2),
        new BingApiError('Bing API error (503): Service Unavailable', 503),
      ]
      for (const error of faults) {
        expect(await inspectFailing(error)).toEqual({ status: 502, body: expect.objectContaining({ code: 'PROVIDER_ERROR', message: error.message }) })
      }
    })

    it('leaves a request Bing refused with its own status, so the caller fixes it (exit 1)', async () => {
      const { BingApiError } = await import('@canonry/canonry-integration-bing')
      expect(await inspectFailing(new BingApiError('Bing API error (400): {"ErrorCode":7,"Message":"ERROR!!! InvalidUrl"}', 400, 7)))
        .toMatchObject({ status: 400, body: { message: 'Bing API error (400): {"ErrorCode":7,"Message":"ERROR!!! InvalidUrl"}' } })
      expect(await inspectFailing(new BingApiError('Bing API error (400): {"ErrorCode":14,"Message":"ERROR!!! NotAuthorized"}', 400, 14)))
        .toMatchObject({ status: 400 })
      expect(await inspectFailing(new BingApiError('Bing API key is invalid or unauthorized', 401)))
        .toMatchObject({ status: 401, body: { message: 'Bing API key is invalid or unauthorized' } })
    })
  })

  it('derives indexed=true from positive DocumentSize', async () => {
    const bingModule = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bingModule, 'getUrlInfo').mockResolvedValue({
      Url: 'https://example.com/indexed',
      HttpStatus: 200,
      DocumentSize: 4096,
      AnchorCount: 7,
      DiscoveryDate: '2026-03-01T10:00:00Z',
      LastCrawledDate: '2026-03-15T10:00:00Z',
    })

    const res = await app.inject({
      method: 'POST',
      url: '/projects/test-project/bing/inspect-url',
      payload: { url: 'https://example.com/indexed' },
    })

    expect(res.statusCode).toBe(200)
    const body = res.json() as { inIndex: boolean | null; httpCode: number | null }
    expect(body.httpCode).toBe(200)
    expect(body.inIndex).toBe(true)
  })

  it('derives indexed=true from LastCrawledDate when DocumentSize=0 and HttpStatus is missing/zero', async () => {
    // Regression for issue #342: Bing's modern GetUrlInfo often returns
    // DocumentSize=0 and an absent or zero HttpStatus for URLs that are clearly
    // indexed in the Bing UI, as long as LastCrawledDate/DiscoveryDate are set.
    const lastCrawledMs = new Date('2026-03-12T17:37:29Z').getTime()
    const discoveryMs = new Date('2026-03-12T07:00:00Z').getTime()
    const bingModule = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bingModule, 'getUrlInfo').mockResolvedValue({
      Url: 'https://example.com/indexed-zero-size',
      HttpStatus: 0,
      DocumentSize: 0,
      LastCrawledDate: `/Date(${lastCrawledMs})/`,
      DiscoveryDate: `/Date(${discoveryMs})/`,
    })

    const res = await app.inject({
      method: 'POST',
      url: '/projects/test-project/bing/inspect-url',
      payload: { url: 'https://example.com/indexed-zero-size' },
    })

    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      inIndex: boolean | null
      httpCode: number | null
      lastCrawledDate: string | null
    }
    expect(body.httpCode).toBe(0)
    expect(body.inIndex).toBe(true)
    expect(body.lastCrawledDate).toBe('2026-03-12T17:37:29.000Z')
  })

  it('derives indexed=false when a crawled URL returned a 4xx HttpStatus', async () => {
    const lastCrawledMs = new Date('2026-03-20T10:00:00Z').getTime()
    const bingModule = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bingModule, 'getUrlInfo').mockResolvedValue({
      Url: 'https://example.com/broken',
      HttpStatus: 404,
      DocumentSize: 0,
      LastCrawledDate: `/Date(${lastCrawledMs})/`,
    })

    const res = await app.inject({
      method: 'POST',
      url: '/projects/test-project/bing/inspect-url',
      payload: { url: 'https://example.com/broken' },
    })

    expect(res.statusCode).toBe(200)
    const body = res.json() as { inIndex: boolean | null; httpCode: number | null }
    expect(body.httpCode).toBe(404)
    expect(body.inIndex).toBe(false)
  })

  it('derives indexed=false when Bing has discovered a URL but not yet crawled it', async () => {
    const discoveryMs = new Date('2026-03-18T07:00:00Z').getTime()
    const bingModule = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bingModule, 'getUrlInfo').mockResolvedValue({
      Url: 'https://example.com/discovered-only',
      HttpStatus: 0,
      DocumentSize: 0,
      DiscoveryDate: `/Date(${discoveryMs})/`,
    })

    const res = await app.inject({
      method: 'POST',
      url: '/projects/test-project/bing/inspect-url',
      payload: { url: 'https://example.com/discovered-only' },
    })

    expect(res.statusCode).toBe(200)
    const body = res.json() as { inIndex: boolean | null; lastCrawledDate: string | null; discoveryDate: string | null }
    expect(body.inIndex).toBe(false)
    expect(body.lastCrawledDate).toBeNull()
    expect(body.discoveryDate).toBe('2026-03-18T07:00:00.000Z')
  })

  it('demotes an indexed URL to not-indexed when GetCrawlIssues flags a blocking issue', async () => {
    const lastCrawledMs = new Date('2026-03-20T10:00:00Z').getTime()
    const bingModule = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bingModule, 'getUrlInfo').mockResolvedValue({
      Url: 'https://example.com/blocked',
      HttpStatus: 200,
      DocumentSize: 2048,
      LastCrawledDate: `/Date(${lastCrawledMs})/`,
    })
    vi.spyOn(bingModule, 'getCrawlIssues').mockResolvedValue([
      { Url: 'https://example.com/blocked', HttpCode: 200, Date: '2026-03-20', IssueType: 'Blocked' },
    ])

    const res = await app.inject({
      method: 'POST',
      url: '/projects/test-project/bing/inspect-url',
      payload: { url: 'https://example.com/blocked' },
    })

    expect(res.statusCode).toBe(200)
    const body = res.json() as { inIndex: boolean | null }
    expect(body.inIndex).toBe(false)
  })

  it('keeps indexed classification when GetCrawlIssues only flags SEO-only concerns', async () => {
    const lastCrawledMs = new Date('2026-03-20T10:00:00Z').getTime()
    const bingModule = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bingModule, 'getUrlInfo').mockResolvedValue({
      Url: 'https://example.com/seo-warn',
      HttpStatus: 200,
      DocumentSize: 2048,
      LastCrawledDate: `/Date(${lastCrawledMs})/`,
    })
    vi.spyOn(bingModule, 'getCrawlIssues').mockResolvedValue([
      { Url: 'https://example.com/seo-warn', HttpCode: 200, Date: '2026-03-20', IssueType: 'SeoIssues' },
    ])

    const res = await app.inject({
      method: 'POST',
      url: '/projects/test-project/bing/inspect-url',
      payload: { url: 'https://example.com/seo-warn' },
    })

    expect(res.statusCode).toBe(200)
    const body = res.json() as { inIndex: boolean | null }
    expect(body.inIndex).toBe(true)
  })

  it('keeps indexed classification when GetCrawlIssues lookup fails', async () => {
    const lastCrawledMs = new Date('2026-03-20T10:00:00Z').getTime()
    const bingModule = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bingModule, 'getUrlInfo').mockResolvedValue({
      Url: 'https://example.com/ok',
      HttpStatus: 200,
      DocumentSize: 2048,
      LastCrawledDate: `/Date(${lastCrawledMs})/`,
    })
    vi.spyOn(bingModule, 'getCrawlIssues').mockRejectedValue(new Error('rate limited'))

    const res = await app.inject({
      method: 'POST',
      url: '/projects/test-project/bing/inspect-url',
      payload: { url: 'https://example.com/ok' },
    })

    expect(res.statusCode).toBe(200)
    const body = res.json() as { inIndex: boolean | null }
    expect(body.inIndex).toBe(true)
  })

  it('caches GetCrawlIssues across sequential inspections within the TTL', async () => {
    const lastCrawledMs = new Date('2026-03-20T10:00:00Z').getTime()
    const bingModule = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bingModule, 'getUrlInfo').mockImplementation(async (_apiKey, _siteUrl, url) => ({
      Url: url,
      HttpStatus: 200,
      DocumentSize: 1024,
      LastCrawledDate: `/Date(${lastCrawledMs})/`,
    }))
    const crawlIssuesSpy = vi.spyOn(bingModule, 'getCrawlIssues').mockResolvedValue([])

    await app.inject({ method: 'POST', url: '/projects/test-project/bing/inspect-url', payload: { url: 'https://example.com/a' } })
    await app.inject({ method: 'POST', url: '/projects/test-project/bing/inspect-url', payload: { url: 'https://example.com/b' } })
    await app.inject({ method: 'POST', url: '/projects/test-project/bing/inspect-url', payload: { url: 'https://example.com/c' } })

    expect(crawlIssuesSpy).toHaveBeenCalledTimes(1)
  })

  it('coverage includes unknown rows in total for percentage calculation', async () => {
    const now = new Date().toISOString()
    db.insert(bingUrlInspections).values([
      {
        id: crypto.randomUUID(),
        projectId,
        url: 'https://example.com/indexed',
        httpCode: 200,
        inIndex: true,
        lastCrawledDate: '2026-03-15T10:00:00Z',
        inIndexDate: null,
        inspectedAt: '2026-03-20T10:00:00Z',
        createdAt: now,
        documentSize: 2048,
        anchorCount: null,
        discoveryDate: null,
      },
      {
        id: crypto.randomUUID(),
        projectId,
        url: 'https://example.com/not-indexed',
        httpCode: 404,
        inIndex: false,
        lastCrawledDate: null,
        inIndexDate: null,
        inspectedAt: '2026-03-20T11:00:00Z',
        createdAt: now,
        documentSize: 0,
        anchorCount: null,
        discoveryDate: null,
        localBlocked: true,
        localBlockReason: 'robots-disallow',
      },
      {
        id: crypto.randomUUID(),
        projectId,
        url: 'https://example.com/unknown',
        httpCode: 200,
        inIndex: null,
        lastCrawledDate: '2026-03-20T09:00:00Z',
        inIndexDate: null,
        inspectedAt: '2026-03-20T12:00:00Z',
        createdAt: now,
        documentSize: 0,
        anchorCount: 3,
        discoveryDate: '2026-03-18T09:00:00Z',
      },
      // An inconclusive later answer keeps Bing's earlier verdict, but not the site's earlier setting.
      {
        id: crypto.randomUUID(), projectId, url: 'https://example.com/indexed', httpCode: 200, inIndex: null,
        inspectedAt: '2026-03-20T13:00:00Z', createdAt: now, localBlocked: true, localBlockReason: 'meta-noindex',
      },
    ]).run()

    const res = await app.inject({
      method: 'GET',
      url: '/projects/test-project/bing/coverage',
    })

    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      summary: { total: number; indexed: number; notIndexed: number; unknown: number; percentage: number }
      indexed: Array<{ url: string }>
      notIndexed: Array<{ url: string }>
      unknown: Array<{ url: string }>
    }
    // 1 of 3 is 33.333333 at the percent wire precision, not a tenth.
    expect(body.summary).toEqual({
      total: 3,
      indexed: 1,
      notIndexed: 1,
      unknown: 1,
      percentage: 33.333333,
    })
    expect(body.indexed).toMatchObject([{ url: 'https://example.com/indexed', localBlocked: true, localBlockReason: 'meta-noindex' }])
    const blocked = { url: 'https://example.com/not-indexed', localBlocked: true, localBlockReason: 'robots-disallow' }
    expect(body.notIndexed).toMatchObject([blocked])
    expect(body.unknown.map((row) => row.url)).toEqual(['https://example.com/unknown'])

    const inspections = await app.inject('/projects/test-project/bing/inspections?limit=1.5')
    expect(inspections.json<Array<{ url: string }>>().map(row => row.url)).toEqual([
      'https://example.com/indexed', 'https://example.com/unknown', 'https://example.com/not-indexed', 'https://example.com/indexed',
    ])
    expect(inspections.json()).toMatchObject([{ localBlocked: true }, { localBlocked: null, localBlockReason: null }, blocked, { localBlocked: null }])
  })

  it('performance returns stored weekly query rows newest first, without calling Bing', async () => {
    const bingModule = await import('@canonry/canonry-integration-bing')
    const live = vi.spyOn(bingModule, 'getQueryStats')
    const base = { projectId, syncRunId: null, syncedAt: '2026-11-03T00:00:00Z' }
    db.insert(bingQueryStats).values([
      { ...base, id: crypto.randomUUID(), date: '2026-10-10', query: 'older week', clicks: 5, impressions: 100, avgClickPosition: 3, avgImpressionPosition: 4 },
      { ...base, id: crypto.randomUUID(), date: '2026-10-17', query: 'no impressions', clicks: 0, impressions: 0, avgClickPosition: null, avgImpressionPosition: null },
      { ...base, id: crypto.randomUUID(), date: '2026-10-17', query: 'impression position only', clicks: 2, impressions: 40, avgClickPosition: null, avgImpressionPosition: 6 },
    ]).run()

    const res = await app.inject({ method: 'GET', url: '/projects/test-project/bing/performance?limit=1foo' })

    expect(res.statusCode).toBe(200)
    const body = res.json() as Array<{ query: string; date: string; ctr: number; averagePosition: number }>
    expect(body.map((row) => row.query)).toEqual(['impression position only', 'no impressions', 'older week'])
    expect(body[0]).toMatchObject({ date: '2026-10-17', ctr: 0.05, averagePosition: 6 })
    expect(body[1]).toMatchObject({ ctr: 0, averagePosition: 0 })
    expect(body[2]).toMatchObject({ averagePosition: 3 })
    expect(live).not.toHaveBeenCalled()
    db.delete(bingQueryStats).run()
  })

  it('allUnindexed submits URLs with not-indexed or unknown status', async () => {
    const now = new Date().toISOString()
    db.insert(bingUrlInspections).values([
      {
        id: crypto.randomUUID(),
        projectId,
        url: 'https://example.com/not-indexed',
        httpCode: 404,
        inIndex: false,
        lastCrawledDate: null,
        inIndexDate: null,
        inspectedAt: '2026-03-20T11:00:00Z',
        createdAt: now,
        documentSize: 0,
        anchorCount: null,
        discoveryDate: null,
      },
      {
        id: crypto.randomUUID(),
        projectId,
        url: 'https://example.com/unknown',
        httpCode: 200,
        inIndex: null,
        lastCrawledDate: '2026-03-20T09:00:00Z',
        inIndexDate: null,
        inspectedAt: '2026-03-20T12:00:00Z',
        createdAt: now,
        documentSize: 0,
        anchorCount: null,
        discoveryDate: null,
      },
    ]).run()

    const bingModule = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bingModule, 'getUrlSubmissionQuota').mockResolvedValue({ DailyQuota: 10, MonthlyQuota: 100 })
    const submitUrlBatchSpy = vi.spyOn(bingModule, 'submitUrlBatch').mockResolvedValue()

    const res = await app.inject({
      method: 'POST',
      url: '/projects/test-project/bing/request-indexing',
      payload: { allUnindexed: true },
    })

    expect(res.statusCode).toBe(200)
    expect(submitUrlBatchSpy).toHaveBeenCalledTimes(1)
    const submittedUrls = submitUrlBatchSpy.mock.calls[0]![2] as string[]
    expect(submittedUrls).toContain('https://example.com/not-indexed')
    expect(submittedUrls).toContain('https://example.com/unknown')
    expect(submittedUrls).not.toContain('https://example.com/indexed')
  })

  it('coverage endpoint saves a daily snapshot', async () => {
    const now = new Date().toISOString()
    const runId = crypto.randomUUID()
    db.insert(runs).values({
      id: runId,
      projectId,
      kind: RunKinds['bing-inspect'],
      status: RunStatuses.completed,
      trigger: RunTriggers.manual,
      startedAt: now,
      finishedAt: now,
      createdAt: now,
    }).run()
    db.insert(bingUrlInspections).values([
      {
        id: crypto.randomUUID(),
        projectId,
        url: 'https://example.com/indexed',
        httpCode: 200,
        inIndex: true,
        lastCrawledDate: '2026-03-15T10:00:00Z',
        inIndexDate: null,
        inspectedAt: '2026-03-20T10:00:00Z',
        syncRunId: runId,
        createdAt: now,
        documentSize: 2048,
        anchorCount: null,
        discoveryDate: null,
      },
      {
        id: crypto.randomUUID(),
        projectId,
        url: 'https://example.com/not-indexed',
        httpCode: 404,
        inIndex: false,
        lastCrawledDate: null,
        inIndexDate: null,
        inspectedAt: '2026-03-20T11:00:00Z',
        syncRunId: runId,
        createdAt: now,
        documentSize: 0,
        anchorCount: null,
        discoveryDate: null,
      },
    ]).run()

    const res = await app.inject({
      method: 'GET',
      url: '/projects/test-project/bing/coverage',
    })
    expect(res.statusCode).toBe(200)

    const snapshots = db.select().from(bingCoverageSnapshots).all()
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]!.indexed).toBe(1)
    expect(snapshots[0]!.notIndexed).toBe(1)
    expect(snapshots[0]!.unknown).toBe(0)
    expect(snapshots[0]!.date).toBe(new Date().toISOString().split('T')[0])
    expect(snapshots[0]!.syncRunId).toBe(runId)
  })

  it('coverage-history returns snapshots in descending date order', async () => {
    const now = new Date().toISOString()
    db.insert(bingCoverageSnapshots).values([
      { id: crypto.randomUUID(), projectId, date: '2026-03-18', indexed: 5, notIndexed: 2, unknown: 1, createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-19', indexed: 6, notIndexed: 1, unknown: 0, createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-20', indexed: 7, notIndexed: 1, unknown: 0, createdAt: now },
    ]).run()

    const res = await app.inject({
      method: 'GET',
      url: '/projects/test-project/bing/coverage/history?limit=1&limit=2',
    })

    expect(res.statusCode).toBe(200)
    const body = res.json() as Array<{ date: string; indexed: number; notIndexed: number; unknown: number }>
    expect(body).toHaveLength(3)
    expect(body[0]!.date).toBe('2026-03-20')
    expect(body[0]!.indexed).toBe(7)
    expect(body[2]!.date).toBe('2026-03-18')
    expect(body[2]!.indexed).toBe(5)
  })

  it('inspect-sitemap creates a queued run and invokes the callback with the sitemap URL', async () => {
    const callback = vi.fn()

    const inspectApp = Fastify()
    inspectApp.decorate('db', db)
    inspectApp.register(bingRoutes, {
      bingConnectionStore: {
        getConnection: () => connections.get('example.com'),
        upsertConnection: (c) => { connections.set(c.domain, c); return c },
        updateConnection: (d, p) => {
          const e = connections.get(d); if (!e) return undefined
          const n = { ...e, ...p }; connections.set(d, n); return n
        },
        deleteConnection: (d) => connections.delete(d),
      },
      onInspectSitemapRequested: callback,
    })
    await inspectApp.ready()

    try {
      const res = await inspectApp.inject({
        method: 'POST',
        url: '/projects/test-project/bing/inspect-sitemap',
        payload: { sitemapUrl: 'https://example.com/custom-sitemap.xml' },
      })

      expect(res.statusCode).toBe(200)
      const body = res.json() as { id: string; kind: string; status: string }
      expect(body.kind).toBe(RunKinds['bing-inspect-sitemap'])
      expect(body.status).toBe(RunStatuses.queued)

      expect(callback).toHaveBeenCalledTimes(1)
      const [runIdArg, projectIdArg, optsArg] = callback.mock.calls[0]!
      expect(runIdArg).toBe(body.id)
      expect(projectIdArg).toBe(projectId)
      expect(optsArg).toEqual({ sitemapUrl: 'https://example.com/custom-sitemap.xml' })

      const stored = db.select().from(runs).where(eq(runs.id, body.id)).get()
      expect(stored?.kind).toBe(RunKinds['bing-inspect-sitemap'])
      expect(stored?.status).toBe(RunStatuses.queued)
      expect(stored?.trigger).toBe(RunTriggers.manual)
    } finally {
      await inspectApp.close()
    }
  })

  it('inspect-sitemap rejects with 400 when no Bing site is configured', async () => {
    connections.set('example.com', {
      domain: 'example.com',
      apiKey: 'test-key',
      siteUrl: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })

    const inspectApp = Fastify()
    inspectApp.decorate('db', db)
    inspectApp.register(bingRoutes, {
      bingConnectionStore: {
        getConnection: () => connections.get('example.com'),
        upsertConnection: (c) => { connections.set(c.domain, c); return c },
        updateConnection: (d, p) => {
          const e = connections.get(d); if (!e) return undefined
          const n = { ...e, ...p }; connections.set(d, n); return n
        },
        deleteConnection: (d) => connections.delete(d),
      },
      onInspectSitemapRequested: vi.fn(),
    })
    await inspectApp.ready()

    try {
      const res = await inspectApp.inject({
        method: 'POST',
        url: '/projects/test-project/bing/inspect-sitemap',
        payload: {},
      })
      expect(res.statusCode).toBe(400)
    } finally {
      await inspectApp.close()
    }
  })

  it('refuses bing/connect when a connection for the same domain is owned by another project (takeover defense)', async () => {
    // Seed an existing connection owned by `test-project`. Then create a
    // rogue project pointed at the same canonical_domain and attempt to
    // connect from it — the route must refuse rather than overwrite the
    // legitimate refresh credentials.
    connections.set('example.com', {
      domain: 'example.com',
      apiKey: 'legit-key',
      siteUrl: 'https://example.com/',
      createdByProjectId: projectId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })

    const rogueId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(projects).values({
      id: rogueId,
      name: 'rogue-project',
      displayName: 'Rogue',
      canonicalDomain: 'example.com',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: [],
      locations: [],
      defaultLocation: null,
      configSource: 'cli',
      configRevision: 1,
      createdAt: now,
      updatedAt: now,
    }).run()

    try {
      const bingModule = await import('@canonry/canonry-integration-bing')
      vi.spyOn(bingModule, 'getSites').mockResolvedValue([])

      const res = await app.inject({
        method: 'POST',
        url: '/projects/rogue-project/bing/connect',
        payload: { apiKey: 'attacker-key' },
      })
      expect(res.statusCode).toBe(400)
      // Test harness uses just `bingRoutes` (no apiRoutes global handler), so
      // Fastify renders AppError via its default formatter. The message ride
      // unmolested either way — that's what we assert.
      expect(res.payload).toMatch(/owned by another project/)
      const selection = await app.inject({
        method: 'POST',
        url: '/projects/rogue-project/bing/set-site',
        payload: { siteUrl: 'https://elsewhere.example/' },
      })
      expect(selection.statusCode).toBe(400)
      expect(connections.get('example.com')!.siteUrl).toBe('https://example.com/')
      // Legitimate connection unchanged.
      expect(connections.get('example.com')!.apiKey).toBe('legit-key')
      expect(connections.get('example.com')!.createdByProjectId).toBe(projectId)
    } finally {
      db.delete(projects).where(eq(projects.id, rogueId)).run()
    }
  })

  it('refuses bing/disconnect when the connection is owned by another project (takeover defense)', async () => {
    connections.set('example.com', {
      domain: 'example.com',
      apiKey: 'legit-key',
      siteUrl: 'https://example.com/',
      createdByProjectId: projectId,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    })

    const rogueId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(projects).values({
      id: rogueId,
      name: 'rogue-disconnect',
      displayName: 'Rogue',
      canonicalDomain: 'example.com',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      tags: [],
      labels: {},
      providers: [],
      locations: [],
      defaultLocation: null,
      configSource: 'cli',
      configRevision: 1,
      createdAt: now,
      updatedAt: now,
    }).run()

    try {
      const res = await app.inject({
        method: 'DELETE',
        url: '/projects/rogue-disconnect/bing/disconnect',
      })
      expect(res.statusCode).toBe(400)
      expect(res.payload).toMatch(/owned by a different project/)
      // Connection NOT deleted.
      expect(connections.has('example.com')).toBe(true)
    } finally {
      db.delete(projects).where(eq(projects.id, rogueId)).run()
    }
  })

  it('coverage-history respects limit parameter', async () => {
    const now = new Date().toISOString()
    db.insert(bingCoverageSnapshots).values([
      { id: crypto.randomUUID(), projectId, date: '2026-03-18', indexed: 5, notIndexed: 2, unknown: 1, createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-19', indexed: 6, notIndexed: 1, unknown: 0, createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-20', indexed: 7, notIndexed: 1, unknown: 0, createdAt: now },
    ]).run()

    const res = await app.inject({
      method: 'GET',
      url: '/projects/test-project/bing/coverage/history?limit=2',
    })

    expect(res.statusCode).toBe(200)
    const body = res.json() as Array<{ date: string }>
    expect(body).toHaveLength(2)
    expect(body[0]!.date).toBe('2026-03-20')
    expect(body[1]!.date).toBe('2026-03-19')
  })
})
