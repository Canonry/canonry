import * as google from '@canonry/canonry-integration-google'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { Client, InMemoryTransport } from '@modelcontextprotocol/client'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  apiKeys, createClient, gscDailyTotals, gscQueryDailyTotals, gscReportBreakdowns, gscReportDays, gscSearchData, gscSitemaps, projects, runs,
} from '@canonry/canonry-db'
import { apiRoutes, hashApiKey, type ApiRoutesOptions } from '@canonry/canonry-api-routes'
import type { GscSearchAnalyticsRow, GscSitemap } from '@canonry/canonry-integration-google'
import type { ApiClient } from '../src/client.js'
import type { CanonryConfig } from '../src/config.js'
import type { CanonryMcpTool } from '../src/mcp/tool-registry.js'

// Only Google's HTTP calls are replaced. The MCP transport, ApiClient, API
// route, background sync and database are the real ones.
const fetchSearchAnalyticsMock = vi.fn<(token: string, property: string, opts: { startDate: string; endDate: string; dimensions?: string[] }) => Promise<GscSearchAnalyticsRow[]>>()
const fetchGscReportMock = vi.fn<typeof google.fetchGscReport>()
const fetchGscReportBreakdownMock = vi.fn<typeof google.fetchGscReportBreakdown>()
const listSitemapsMock = vi.fn<(token: string, property: string, index?: string) => Promise<GscSitemap[]>>()
beforeEach(() => {
  vi.spyOn(google, 'fetchSearchAnalytics').mockImplementation(fetchSearchAnalyticsMock)
  vi.spyOn(google, 'fetchGscReport').mockImplementation(fetchGscReportMock)
  vi.spyOn(google, 'fetchGscReportBreakdown').mockImplementation(fetchGscReportBreakdownMock)
  vi.spyOn(google, 'listSitemaps').mockImplementation(listSitemapsMock)
  return () => { vi.restoreAllMocks() }
})
const { ApiClient: RealApiClient } = await import('../src/client.js')
const { executeGscSync } = await import('../src/gsc-sync.js')
const { getGoogleConnection } = await import('../src/google-config.js')
const { createCanonryMcpServer } = await import('../src/mcp/server.js')
const { canonryMcpTools } = await import('../src/mcp/tool-registry.js')
const { mcpToAgentTool } = await import('../src/agent/mcp-to-agent-tool.js')

const syncTool = canonryMcpTools.find(candidate => candidate.name === 'canonry_gsc_sync') as CanonryMcpTool

const TOKEN = 'cnry_gsc_sync_fixture_only'
const DOMAIN = 'harborline.example.com'
const PROPERTY = 'sc-domain:harborline.example.com'
// Noon on 2026-11-30 in Google's Pacific reporting calendar.
const NOW = '2026-11-30T20:00:00.000Z'

function testConfig(connected: boolean): CanonryConfig {
  return {
    apiUrl: 'http://127.0.0.1:1',
    database: ':memory:',
    apiKey: TOKEN,
    google: {
      clientId: 'client-id',
      clientSecret: 'client-secret',
      connections: connected ? [{
        domain: DOMAIN,
        connectionType: 'gsc',
        accessToken: 'access-token',
        refreshToken: 'refresh-token',
        tokenExpiresAt: '2026-11-30T21:00:00.000Z',
        propertyId: PROPERTY,
        scopes: ['https://www.googleapis.com/auth/webmasters'],
        createdAt: NOW,
        updatedAt: NOW,
      }] : [],
    },
  } as unknown as CanonryConfig
}

const row = (keys: string[], clicks = 1): GscSearchAnalyticsRow => ({ keys, clicks, impressions: clicks * 10, ctr: 0.1, position: 4.2 })
const sitemap = (pathname: string): GscSitemap => ({
  path: `https://${DOMAIN}${pathname}`, isSitemapsIndex: false, isPending: false, lastSubmitted: '2026-11-01T00:00:00.000Z',
  lastDownloaded: '2026-11-29T00:00:00.000Z', warnings: '0', errors: '0', contents: [{ type: 'web', submitted: '12', indexed: '0' }],
})

/** Search Console as Google answers each of the sync's reports, for the days it is asked about. */
function googleAnswers(): void {
  const report = (dimensions: string | undefined) => {
    switch (dimensions) {
      case 'date':
        return [row(['2026-11-26']), row(['2026-11-27'])]
      case 'date,query':
        // A row without a query is not stored, so it is not counted either.
        return [row(['2026-11-26', 'harborline hotel']), row(['2026-11-27', 'harborline hotel']), row(['2026-11-27', ''])]
      default:
        return [
          row(['harborline hotel', `https://${DOMAIN}/`, 'usa', 'MOBILE', '2026-11-26']),
          row(['harborline hotel', `https://${DOMAIN}/`, 'usa', 'MOBILE', '2026-11-27']),
          row(['harborline rooms', `https://${DOMAIN}/rooms`, 'usa', 'DESKTOP', '2026-11-27']),
        ]
    }
  }
  fetchSearchAnalyticsMock.mockImplementation(async (_token, _property, opts) =>
    report(opts.dimensions?.join(',')).filter(({ keys }) => keys.some(key => key >= opts.startDate && key <= opts.endDate)))
  fetchGscReportMock.mockResolvedValue({ rows: [{ keys: ['2026-11-27'], clicks: 1, impressions: 6, ctr: 1 / 6 }] })
  fetchGscReportBreakdownMock.mockImplementation(async (_token, _property, { dimension, endDate }) =>
    [{ date: endDate, value: { page: `https://${DOMAIN}/`, country: 'usa', device: 'MOBILE' }[dimension], clicks: 1, impressions: 6, position: null }])
  listSitemapsMock.mockResolvedValue([sitemap('/sitemap.xml'), sitemap('/news.xml')])
}

let db: ReturnType<typeof createClient>
let app: ReturnType<typeof Fastify>
let mcp: Client
let server: ReturnType<typeof createCanonryMcpServer>
let api: ApiClient
let syncs: Promise<unknown>[]

async function start(connected: boolean): Promise<void> {
  const config = testConfig(connected)
  db = createTestDatabase()
  db.insert(projects).values({ id: 'proj-harborline', name: 'harborline', displayName: 'Harborline', canonicalDomain: DOMAIN, country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW }).run()
  db.insert(apiKeys).values({ id: 'writer', name: 'Writer', keyHash: hashApiKey(TOKEN), keyPrefix: TOKEN.slice(0, 9), scopes: ['*'], createdAt: NOW }).run()
  syncs = []
  app = Fastify()
  await app.register(apiRoutes, {
    db,
    routePrefix: '/api/v1',
    // Without a state secret the Google routes are not registered at all.
    googleStateSecret: 'gsc-sync-test-state-secret',
    googleConnectionStore: {
      getConnection: (domain: string, type: 'gsc' | 'ga4' | 'gbp') => getGoogleConnection(config, domain, type),
    } as unknown as NonNullable<ApiRoutesOptions['googleConnectionStore']>,
    // As the local server does: the route queues the run and the sync runs in the background.
    onGscSyncRequested: (runId, projectId, opts) => {
      syncs.push(executeGscSync(db, runId, projectId, { ...opts, config, saveConfigPatch: () => {} }).catch(() => {}))
    },
  })
  await app.ready()
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const url = new URL(request.url)
    const response = await app.inject({
      method: request.method as 'GET' | 'POST',
      url: `${url.pathname}${url.search}`,
      headers: Object.fromEntries(request.headers.entries()),
      ...(request.method === 'GET' ? {} : { payload: await request.text() }),
    })
    return new Response(response.body, { status: response.statusCode, headers: { 'content-type': 'application/json' } })
  }))
  api = new RealApiClient('https://fixture.invalid', TOKEN, { skipProbe: true })
  server = createCanonryMcpServer({ eager: true, clientFactory: () => api })
  mcp = new Client({ name: 'gsc-sync-test', version: '1' })
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair()
  await server.connect(serverTransport)
  await mcp.connect(clientTransport)
}

async function callSync(args: Record<string, unknown>) {
  const result = await mcp.callTool({ name: 'canonry_gsc_sync', arguments: { project: 'harborline', ...args } })
  return { isError: result.isError === true, body: result.structuredContent as Record<string, unknown> }
}

describe('canonry_gsc_sync through the real API route', () => {
  /** What a sync says of the AI performance reports: all 194 days since May 18, or null for the one Google did not give. */
  const aiPerformance = (missing?: string) => ['web', 'webMultimodal', 'discover'].flatMap(type =>
    ['generativeAi', 'overall'].map(scope => ({ scope, type, days: `${scope} ${type}` === missing ? null : 194 })))

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(NOW))
    fetchSearchAnalyticsMock.mockReset()
    fetchGscReportMock.mockReset()
    fetchGscReportBreakdownMock.mockReset()
    listSitemapsMock.mockReset()
  })
  afterEach(async () => {
    await Promise.allSettled([mcp?.close(), server?.close()])
    await Promise.all(syncs)
    await app?.close()
    db?.$client.close()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('returns a receipt without polling when the caller will check progress separately', async () => {
    await start(true)
    googleAnswers()
    const { isError, body } = await callSync({ days: 7, wait: false })
    expect(isError).toBe(false)
    expect(body).toMatchObject({ id: expect.any(String), projectId: 'proj-harborline', kind: 'gsc-sync', status: 'running' })
    expect(vi.mocked(fetch).mock.calls.map(([input]) => (input as Request).method)).toEqual(['POST'])
  })

  it('waits for the sync it starts and returns the finished run with what it stored', async () => {
    await start(true)
    googleAnswers()

    const { isError, body } = await callSync({ days: 7 })

    expect(isError).toBe(false)
    // 7 days plus Google's 3-day reporting lag, ending today on its calendar.
    const summary = { type: 'gsc', days: 7, startDate: '2026-11-20', endDate: '2026-11-30', searchRows: 3, dailyTotals: 2, queryTotals: 2, aiPerformance: aiPerformance(), sitemaps: 2, surfaceDays: 2, dataThroughDate: '2026-11-27' }
    expect(body).toEqual({
      id: expect.any(String), projectId: 'proj-harborline', kind: 'gsc-sync', status: 'completed', trigger: 'manual',
      createdAt: NOW, startedAt: NOW, finishedAt: NOW, syncSummary: summary,
    })
    // The route's sync asked Google for the requested window, once per report,
    // and checked its run before each page.
    const runCheck = expect.any(Function)
    expect(fetchSearchAnalyticsMock.mock.calls.map(([, property, opts]) => [property, opts])).toEqual([
      [PROPERTY, { startDate: '2026-11-20', endDate: '2026-11-30', beforeRequest: runCheck }],
      [PROPERTY, { startDate: '2026-11-20', endDate: '2026-11-30', dimensions: ['date'], beforeRequest: runCheck }],
      [PROPERTY, { startDate: '2026-11-20', endDate: '2026-11-30', dimensions: ['date', 'query'], beforeRequest: runCheck }],
    ])
    // The summary counts what is now stored, not what Google sent.
    const runId = String(body.id)
    expect(db.select().from(runs).where(eq(runs.id, runId)).get()?.syncSummary).toEqual(summary)
    expect(db.select().from(gscSearchData).where(eq(gscSearchData.syncRunId, runId)).all()).toHaveLength(3)
    expect(db.select().from(gscDailyTotals).all()).toHaveLength(2)
    // The AI figures and all traffic of three search types. Discover has no devices.
    expect(db.select().from(gscReportDays).all()).toHaveLength(6 * 194)
    expect(db.select().from(gscReportBreakdowns).all()).toHaveLength(2 * (3 + 3 + 2))
    expect(db.select().from(gscQueryDailyTotals).where(eq(gscQueryDailyTotals.syncRunId, runId)).all()).toHaveLength(2)
    expect(db.select().from(gscSitemaps).where(eq(gscSitemaps.syncRunId, runId)).all()).toHaveLength(2)
  })

  it('reports an unreadable sitemap list and an unreadable AI performance report as null and keeps the sync completed', async () => {
    await start(true)
    googleAnswers()
    fetchGscReportMock.mockImplementation(async (_token, _property, { scope, type }) => {
      if (`${scope} ${type}` === 'overall web') throw new google.GoogleApiError('Search Console returned 503', 503)
      return {}
    })
    listSitemapsMock.mockRejectedValue(new Error('Search Console sitemaps.list returned 503'))

    const { isError, body } = await callSync({ full: true })

    expect(isError).toBe(false)
    // A full sync asks for the 480 days Search Console keeps.
    expect(body).toMatchObject({
      status: 'completed',
      syncSummary: { type: 'gsc', days: 480, startDate: '2025-08-04', endDate: '2026-11-30', searchRows: 3, dailyTotals: 2, queryTotals: 2, aiPerformance: aiPerformance('overall web'), sitemaps: null, surfaceDays: 2, dataThroughDate: '2026-11-27' },
    })
  })

  it('returns the run\'s reason when the sync fails after it was queued', async () => {
    await start(true)
    fetchSearchAnalyticsMock.mockRejectedValue(new Error('Search Console API error 403: User does not have sufficient permission for site'))

    const { isError, body } = await callSync({})

    expect(isError).toBe(true)
    const runId = db.select({ id: runs.id }).from(runs).get()?.id
    expect(body).toEqual({
      error: {
        code: 'GOOGLE_SYNC_FAILED',
        message: 'Search Console sync failed: Search Console API error 403: User does not have sufficient permission for site',
        details: { project: 'harborline', runId, status: 'failed' },
      },
    })
  })

  it('tells an MCP caller to connect Search Console with a tool and starts nothing', async () => {
    await start(false)

    const { isError, body } = await callSync({ days: 30 })

    expect(isError).toBe(true)
    expect(body).toEqual({
      error: {
        code: 'INTEGRATION_NOT_CONNECTED',
        message: 'Search Console is not connected for project "harborline". Connect it with canonry_gsc_connect, then select its site with canonry_gsc_properties and canonry_gsc_set_property.',
        // The route's reason survives; its CLI step is replaced by the tool step the message gives.
        details: {
          httpStatus: 400,
          project: 'harborline',
          reason: 'integration-not-connected',
          integration: 'gsc',
          remediation: 'Connect it with canonry_gsc_connect, then select its site with canonry_gsc_properties and canonry_gsc_set_property.',
        },
      },
    })
    expect(db.select().from(runs).all()).toEqual([])
    expect(fetchSearchAnalyticsMock).not.toHaveBeenCalled()
  })

  it('refuses days with full in built-in Aero, which skips the input schema', async () => {
    await start(true)
    googleAnswers()
    const aero = mcpToAgentTool(syncTool, { client: api, projectName: 'harborline' })

    await expect(aero.execute('call-1', { days: 7, full: true })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'Pass days or full, not both: full re-reads all 16 months and ignores days.',
    })
    expect(db.select().from(runs).all()).toEqual([])
  })
})

describe('canonry_gsc_sync waiting', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('stops waiting after ten minutes and names the run, which keeps going on the server', async () => {
    vi.useFakeTimers()
    const running = { id: 'run-slow', projectId: 'proj-harborline', kind: 'gsc-sync', status: 'running', trigger: 'manual', createdAt: NOW }
    const gscSync = vi.fn(async () => running)
    const client = { gscSync, getRun: vi.fn(async () => running) } as unknown as ApiClient

    let settled = false
    const outcome = syncTool.handler(client, { project: 'harborline', full: true }).then(() => 'resolved', (error: unknown) => error)
      .finally(() => { settled = true })
    await vi.advanceTimersByTimeAsync(9 * 60 * 1000)
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2 * 60 * 1000)

    expect(settled).toBe(true)
    expect(await outcome).toMatchObject({
      code: 'GOOGLE_SYNC_TIMEOUT',
      message: 'Search Console sync run-slow is still running after 10 minutes. It keeps running on the server: read it with canonry_run_get rather than starting another sync.',
      details: { project: 'harborline', runId: 'run-slow', status: 'running' },
    })
    expect(gscSync).toHaveBeenCalledOnce()
    expect(client.getRun).toHaveBeenCalled()
    expect(vi.mocked(client.getRun).mock.calls.length).toBeLessThanOrEqual(45)
  })
})
