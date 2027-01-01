import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { bingLinkHistoryDtoSchema, type BingLinkHistoryDto, bingIndexingRequestResponseDtoSchema, bingConnectionChanged, bingOAuthNotConfigured, bingSignInEnded, bingSignInNotSaved, RunKinds, RunStatuses } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  bingCrawlStats,
  bingInboundLinks,
  bingKeywordDemand,
  bingLinkedPages,
  bingLinkSyncs,
  bingPageStats,
  bingQueryStats,
  bingSiteSnapshots,
  bingSitemaps,
  bingTrafficDaily,
  createClient,
  projects,
  queries,
  runs,
} from '@canonry/canonry-db'
import { __resetBingThrottleCooldownForTest, BingAuthError } from '@canonry/canonry-integration-bing'
import { bingRoutes } from '../src/bing.js'
import type { BingConnectionRecord, BingConnectionStore } from '../src/bing.js'
import { resolveBingWindow } from '../src/bing-data.js'
import { errorResponseFor } from '../src/error-response.js'

const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../integration-bing/test/fixtures')
const fixture = (name: string): string => fs.readFileSync(path.join(FIXTURES, name), 'utf8')

function buildApp(
  onSyncRequested: (runId: string, projectId: string) => void,
  opts: { apiErrorEnvelope?: boolean; getCredential?: BingConnectionStore['getCredential'] } = {},
) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bing-data-routes-test-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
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
    getCredential: opts.getCredential,
  }
  const app = Fastify()
  app.decorate('db', db)
  // The production handler, for a test that reads an error's details.
  if (opts.apiErrorEnvelope) {
    app.setErrorHandler((error, _request, reply) => {
      const response = errorResponseFor(error)
      return reply.status(response.statusCode).send(response.body)
    })
  }
  app.register(bingRoutes, { bingConnectionStore, onSyncRequested })
  return { app, db, tmpDir, connections }
}

interface BingCall { method: string; url: URL; body: unknown }

function mockBing(responses: Record<string, { status?: number; body: string }>): BingCall[] {
  const calls: BingCall[] = []
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input))
    const method = url.pathname.split('/').pop()!
    calls.push({ method, url, body: init?.body ? JSON.parse(String(init.body)) as unknown : undefined })
    const response = responses[method]
    if (!response) return new Response(`unexpected Bing call ${method}`, { status: 500 })
    return new Response(response.body, { status: response.status ?? 200 })
  }) as typeof globalThis.fetch
  return calls
}

function day(offset: number): string {
  const d = new Date('2026-10-01T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + offset)
  return d.toISOString().slice(0, 10)
}

describe('Bing data routes', () => {
  let app: ReturnType<typeof Fastify>
  let db: ReturnType<typeof createClient>
  let tmpDir: string
  let connections: Map<string, BingConnectionRecord>
  let projectId: string
  let originalFetch: typeof globalThis.fetch
  const onSyncRequested = vi.fn()

  beforeAll(async () => {
    const ctx = buildApp(onSyncRequested)
    app = ctx.app
    db = ctx.db
    tmpDir = ctx.tmpDir
    connections = ctx.connections
    await app.ready()
    projectId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(projects).values({
      id: projectId, name: 'test-project', displayName: 'Test Project', canonicalDomain: 'example.com',
      ownedDomains: '[]', country: 'US', language: 'en', tags: '[]', labels: '{}', providers: '[]',
      locations: '[]', defaultLocation: null, configSource: 'cli', configRevision: 1, createdAt: now, updatedAt: now,
    }).run()
  })

  beforeEach(() => {
    originalFetch = globalThis.fetch
    __resetBingThrottleCooldownForTest()
    onSyncRequested.mockReset()
    for (const table of [bingTrafficDaily, bingQueryStats, bingPageStats, bingCrawlStats, bingSitemaps, bingSiteSnapshots, bingKeywordDemand, bingLinkSyncs, bingLinkedPages, bingInboundLinks, queries, runs]) {
      db.delete(table).run()
    }
    connections.clear()
    connections.set('example.com', { domain: 'example.com', apiKey: 'test-key', siteUrl: 'https://example.com/', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' })
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  const get = async (url: string) => app.inject({ method: 'GET', url })

  describe('POST /bing/sync', () => {
    it('queues a bing-sync run and hands it to the executor', async () => {
      const res = await app.inject({ method: 'POST', url: '/projects/test-project/bing/sync' })
      expect(res.statusCode).toBe(200)
      const run = res.json<{ id: string; kind: string; status: string }>()
      expect(run).toMatchObject({ kind: RunKinds['bing-sync'], status: 'queued' })
      expect(onSyncRequested).toHaveBeenCalledWith(run.id, projectId)
    })

    it('distinguishes an unconnected project from a missing site and writes no run row', async () => {
      const connected = connections.get('example.com')!
      connections.delete('example.com')
      const unconnected = await app.inject({ method: 'POST', url: '/projects/test-project/bing/sync' })
      expect(unconnected.statusCode).toBe(400)
      expect(unconnected.json<{ code: string }>().code).toBe('INTEGRATION_NOT_CONNECTED')

      connections.set('example.com', { ...connected, siteUrl: null })
      const res = await app.inject({ method: 'POST', url: '/projects/test-project/bing/sync' })
      expect(res.statusCode).toBe(400)
      // This bare app has no API error handler, so Fastify's default envelope carries the message.
      expect(res.json<{ code: string }>().code).toBe('VALIDATION_ERROR')
      expect(res.json<{ message: string }>().message).toMatch(/set-site/)
      expect(db.select().from(runs).all()).toHaveLength(0)
      expect(onSyncRequested).not.toHaveBeenCalled()
    })
  })

  describe('POST /bing/sitemaps', () => {
    const post = (body: unknown) => app.inject({ method: 'POST', url: '/projects/test-project/bing/sitemaps', payload: body as Record<string, unknown> })

    it('asks Bing to read the sitemap for the selected site', async () => {
      const calls = mockBing({ SubmitFeed: { body: fixture('SubmitFeed.json') } })
      const res = await post({ sitemapUrl: 'https://example.com/sitemap.xml' })
      expect(res.statusCode).toBe(200)
      expect(res.json()).toEqual({ sitemapUrl: 'https://example.com/sitemap.xml', accepted: true })
      expect(calls.map((c) => [c.method, c.body])).toEqual([['SubmitFeed', { siteUrl: 'https://example.com/', feedUrl: 'https://example.com/sitemap.xml' }]])
    })

    it('refuses a bad URL or a project with no Bing site before calling Bing', async () => {
      const calls = mockBing({})
      expect((await post({ sitemapUrl: 'not a url' })).statusCode).toBe(400)
      expect((await post({})).statusCode).toBe(400)
      connections.set('example.com', { ...connections.get('example.com')!, siteUrl: null })
      expect((await post({ sitemapUrl: 'https://example.com/sitemap.xml' })).statusCode).toBe(400)
      expect(calls).toEqual([])
    })

    it('reports a Bing refusal as an upstream error that names the sitemap', async () => {
      mockBing({ SubmitFeed: { status: 400, body: JSON.stringify({ ErrorCode: 7, Message: 'ERROR!!! InvalidUrl' }) } })
      const res = await post({ sitemapUrl: 'https://example.com/missing.xml' })
      expect(res.statusCode).toBe(502)
      expect(res.json<{ message: string }>().message).toMatch(/^Bing could not accept the sitemap: /)
    })
  })

  describe('GET /bing/traffic', () => {
    beforeEach(() => {
      db.insert(bingTrafficDaily).values(Array.from({ length: 31 }, (_, i) => ({
        id: crypto.randomUUID(), projectId, date: day(i), clicks: i, impressions: 10 * i, syncRunId: null, syncedAt: '2026-11-03T00:00:00Z',
      }))).run()
    })

    it('defaults to 28 days ending at the newest stored day, with totals', async () => {
      const body = (await get('/projects/test-project/bing/traffic')).json<{ rows: Array<{ date: string }>; totals: { clicks: number; impressions: number; ctr: number }; window: { startDate: string; endDate: string }; latestAvailableDate: string; earliestAvailableDate: string }>()
      expect(body.window).toEqual({ startDate: '2026-10-04', endDate: '2026-10-31' })
      expect(body.rows).toHaveLength(28)
      expect(body.rows[0]!.date).toBe('2026-10-04')
      const expectedClicks = Array.from({ length: 28 }, (_, i) => i + 3).reduce((a, b) => a + b, 0)
      expect(body.totals).toEqual({ clicks: expectedClicks, impressions: expectedClicks * 10, ctr: 0.1 })
      expect(body.latestAvailableDate).toBe('2026-10-31')
      expect(body.earliestAvailableDate).toBe('2026-10-01')
    })

    it('honours explicit bounds and rejects a backwards range', async () => {
      const body = (await get('/projects/test-project/bing/traffic?startDate=2026-10-01&endDate=2026-10-02')).json<{ rows: unknown[]; totals: { clicks: number } }>()
      expect(body.rows).toHaveLength(2)
      expect(body.totals.clicks).toBe(1)
      expect((await get('/projects/test-project/bing/traffic?startDate=2026-10-05&endDate=2026-10-01')).statusCode).toBe(400)
      expect((await get('/projects/test-project/bing/traffic?days=0')).statusCode).toBe(400)
    })

    interface PeriodTotals { startDate: string; endDate: string; clicks: number; impressions: number; ctr: number | null; position: number | null }
    interface TrafficBody {
      rows: Array<{ date: string }>
      window: { startDate: string | null; endDate: string | null }
      trends: { clicks: { slope: number; n: number; startIndex: number } | null; ctr: { n: number } | null }
      periodComparison: {
        days: number; basis: string; comparable: boolean; prior: PeriodTotals; trailing: PeriodTotals
        change: { clicks: number | null; impressions: number | null; ctr: number | null; position: number | null }
        difference: { clicks: number | null; ctr: number | null; position: number | null }
      } | null
    }

    // Day i (Oct 1 + i) has i clicks and 10i impressions, so every period sum is checkable by hand.
    it('compares a window with the stored window before it', async () => {
      const body = (await get('/projects/test-project/bing/traffic?window=7d')).json<TrafficBody>()
      expect(body.window).toEqual({ startDate: '2026-10-25', endDate: '2026-10-31' })
      expect(body.rows).toHaveLength(7)
      const comparison = body.periodComparison!
      expect(comparison).toMatchObject({ days: 7, basis: 'prior-window', comparable: true })
      // Trailing Oct 25-31 is days 24..30 (189 clicks); prior Oct 18-24 is days 17..23 (140).
      expect(comparison.trailing).toMatchObject({ startDate: '2026-10-25', endDate: '2026-10-31', clicks: 189, impressions: 1890, position: null })
      expect(comparison.prior).toMatchObject({ startDate: '2026-10-18', endDate: '2026-10-24', clicks: 140, impressions: 1400 })
      expect(comparison.change.clicks).toBeCloseTo(0.35, 10)
      expect(comparison.change.impressions).toBeCloseTo(0.35, 10)
      expect(comparison.change.ctr).toBe(0)
      expect(comparison.change.position).toBeNull()
      expect(comparison.difference).toMatchObject({ clicks: 49, ctr: 0, position: null })
    })

    it('splits the window when the stored days do not reach the window before it', async () => {
      const body = (await get('/projects/test-project/bing/traffic?window=30d')).json<TrafficBody>()
      expect(body.window).toEqual({ startDate: '2026-10-02', endDate: '2026-10-31' })
      // Sep 2 to Oct 1 was never synced, so the window's own halves are compared: Oct 17-31 (days 16..30) vs Oct 2-16 (days 1..15).
      expect(body.periodComparison).toMatchObject({
        days: 15,
        basis: 'split-window',
        trailing: { startDate: '2026-10-17', clicks: 345 },
        prior: { startDate: '2026-10-02', endDate: '2026-10-16', clicks: 120 },
      })
    })

    it('never counts days before the first sync as zero traffic', async () => {
      const ninety = (await get('/projects/test-project/bing/traffic?window=90d')).json<TrafficBody>()
      const all = (await get('/projects/test-project/bing/traffic?window=all')).json<TrafficBody>()
      expect(ninety.window.startDate).toBe('2026-08-03')
      expect(all.window).toEqual({ startDate: null, endDate: '2026-10-31' })
      for (const body of [ninety, all]) {
        expect(body.rows).toHaveLength(31)
        // Split over the stored Oct 1-31 only; the odd oldest day drops out.
        expect(body.periodComparison).toMatchObject({ basis: 'split-window', days: 15, prior: { startDate: '2026-10-02', clicks: 120 }, trailing: { clicks: 345 } })
        // Clicks rise by exactly one a day from the first stored day; August zeros would bend the line.
        expect(body.trends.clicks!.n).toBe(31)
        expect(body.trends.clicks!.slope).toBeCloseTo(1, 10)
        // Oct 1 has no impressions, so it has no CTR to fit.
        expect(body.trends.ctr!.n).toBe(30)
      }
    })

    it('fits a missing day inside the stored range as a zero day', async () => {
      db.delete(bingTrafficDaily).where(eq(bingTrafficDaily.date, '2026-10-15')).run()
      const body = (await get('/projects/test-project/bing/traffic?window=all')).json<TrafficBody>()
      expect(body.rows).toHaveLength(30)
      expect(body.trends.clicks!.n).toBe(31)
      // Day 14 drops from 14 clicks to 0. Least squares over x = 0..30 (mean 15, Sxx 2480)
      // moves the slope by (14 - 15) * (0 - 14) / 2480; a skipped day would leave n at 30.
      // The fit rounds to six significant digits.
      expect(body.trends.clicks!.slope).toBeCloseTo(1 + 14 / 2480, 4)
    })

    it('rejects an unknown window or one combined with other bounds', async () => {
      expect((await get('/projects/test-project/bing/traffic?window=14d')).statusCode).toBe(400)
      expect((await get('/projects/test-project/bing/traffic?window=7d&days=3')).statusCode).toBe(400)
      expect((await get('/projects/test-project/bing/traffic?window=7d&startDate=2026-10-01')).statusCode).toBe(400)
    })
  })

  it('returns an empty traffic read before the first sync', async () => {
    const body = (await get('/projects/test-project/bing/traffic')).json<{ rows: unknown[]; latestAvailableDate: string | null; window: unknown }>()
    expect(body).toMatchObject({
      rows: [], latestAvailableDate: null, window: { startDate: null, endDate: null },
      trends: { clicks: null, impressions: null, ctr: null }, periodComparison: null,
    })
  })

  describe('GET /bing/queries and /bing/pages', () => {
    beforeEach(() => {
      const base = { projectId, avgClickPosition: null, syncRunId: null, syncedAt: '2026-11-03T00:00:00Z' }
      db.insert(bingQueryStats).values([
        { ...base, id: crypto.randomUUID(), date: '2026-10-03', query: 'garage heater', clicks: 1, impressions: 10, avgImpressionPosition: 2 },
        { ...base, id: crypto.randomUUID(), date: '2026-10-10', query: 'garage heater', clicks: 2, impressions: 20, avgImpressionPosition: 4 },
        { ...base, id: crypto.randomUUID(), date: '2026-10-17', query: 'garage heater', clicks: 3, impressions: 30, avgImpressionPosition: 6 },
        { ...base, id: crypto.randomUUID(), date: '2026-10-10', query: 'shop heater', clicks: 5, impressions: 5, avgImpressionPosition: null },
        { ...base, id: crypto.randomUUID(), date: '2026-08-01', query: 'old query', clicks: 50, impressions: 500, avgImpressionPosition: 1 },
      ]).run()
      db.insert(bingPageStats).values([
        { ...base, id: crypto.randomUUID(), date: '2026-10-10', page: 'https://example.com/', clicks: 9, impressions: 90, avgImpressionPosition: 1.5 },
        { ...base, id: crypto.randomUUID(), date: '2026-10-17', page: 'https://example.com/pricing/', clicks: 1, impressions: 40, avgImpressionPosition: 8 },
      ]).run()
    })

    it('sums weekly buckets per query inside the window with impression-weighted position', async () => {
      const body = (await get('/projects/test-project/bing/queries?startDate=2026-10-01&endDate=2026-10-31')).json<{ groupBy: string; rows: Array<Record<string, unknown>>; totalMatching: number; truncated: boolean }>()
      expect(body.groupBy).toBe('query')
      expect(body.totalMatching).toBe(2)
      expect(body.truncated).toBe(false)
      expect(body.rows[0]).toEqual({ query: 'garage heater', clicks: 6, impressions: 60, ctr: 0.1, avgImpressionPosition: 4.67, avgClickPosition: null, weeks: 3 })
      expect(body.rows[1]).toMatchObject({ query: 'shop heater', clicks: 5, avgImpressionPosition: null, weeks: 1 })
    })

    it('groups by week, filters by substring, and pages', async () => {
      const weekly = (await get('/projects/test-project/bing/queries?startDate=2026-10-01&endDate=2026-10-31&groupBy=week')).json<{ weekly: Array<{ date: string; clicks: number; impressions: number }>; rows: unknown[] }>()
      expect(weekly.rows).toEqual([])
      expect(weekly.weekly.map((w) => [w.date, w.clicks, w.impressions])).toEqual([['2026-10-03', 1, 10], ['2026-10-10', 7, 25], ['2026-10-17', 3, 30]])

      const filtered = (await get('/projects/test-project/bing/queries?startDate=2026-10-01&query=shop')).json<{ rows: Array<{ query: string }> }>()
      expect(filtered.rows.map((r) => r.query)).toEqual(['shop heater'])

      const paged = (await get('/projects/test-project/bing/queries?startDate=2026-10-01&endDate=2026-10-31&limit=1')).json<{ rows: unknown[]; truncated: boolean; totalMatching: number }>()
      expect(paged).toMatchObject({ truncated: true, totalMatching: 2 })
      expect(paged.rows).toHaveLength(1)

      expect((await get('/projects/test-project/bing/queries?groupBy=page')).statusCode).toBe(400)
    })

    it('anchors the default window at the newest stored week', async () => {
      const body = (await get('/projects/test-project/bing/queries')).json<{ window: { startDate: string; endDate: string }; rows: Array<{ query: string }> }>()
      expect(body.window).toEqual({ startDate: '2026-09-20', endDate: '2026-10-17' })
      expect(body.rows.map((r) => r.query)).not.toContain('old query')
    })

    it('reads pages the same way', async () => {
      const body = (await get('/projects/test-project/bing/pages?startDate=2026-10-01')).json<{ groupBy: string; rows: Array<{ page: string; clicks: number }> }>()
      expect(body.groupBy).toBe('page')
      expect(body.rows.map((r) => [r.page, r.clicks])).toEqual([['https://example.com/', 9], ['https://example.com/pricing/', 1]])
    })

    interface ListBody {
      rows: Array<{ query: string }>
      weekly: Array<{ date: string; clicks: number; impressions: number }>
      totals: { clicks: number; impressions: number; ctr: number; avgImpressionPosition: number | null; weeks: number } | null
      comparison: { days: number; prior: { clicks: number; impressions: number; avgImpressionPosition: number | null; weeks: number }; difference: { clicks: number; impressions: number; ctr: number; avgImpressionPosition: number | null } } | null
    }

    it('sums every matching query before paging and compares with the window before', async () => {
      db.insert(bingQueryStats).values({ projectId, avgClickPosition: null, syncRunId: null, syncedAt: '2026-11-03T00:00:00Z', id: crypto.randomUUID(), date: '2026-09-12', query: 'garage heater', clicks: 4, impressions: 40, avgImpressionPosition: 8 }).run()
      // Default window Sep 20-Oct 17 (28 days); the window before it is Aug 23-Sep 19.
      const body = (await get('/projects/test-project/bing/queries?limit=1')).json<ListBody>()
      expect(body.rows).toHaveLength(1)
      // Garage (1+2+3 clicks, positions 2/4/6 weighted 10/20/30) plus shop (5 clicks, no position).
      expect(body.totals).toEqual({ clicks: 11, impressions: 65, ctr: 11 / 65, avgImpressionPosition: 4.67, avgClickPosition: null, weeks: 3 })
      expect(body.comparison).toEqual({
        days: 28,
        prior: { clicks: 4, impressions: 40, ctr: 0.1, avgImpressionPosition: 8, avgClickPosition: null, weeks: 1 },
        difference: { clicks: 7, impressions: 25, ctr: 0.06923077, avgImpressionPosition: -3.33 },
      })
    })

    it('leaves the comparison out for an open window or one the stored weeks do not reach', async () => {
      const all = (await get('/projects/test-project/bing/queries?window=all')).json<ListBody>()
      expect(all.totals).toMatchObject({ clicks: 61, impressions: 565 })
      expect(all.comparison).toBeNull()
      const wide = (await get('/projects/test-project/bing/queries?startDate=2026-08-01&endDate=2026-10-31')).json<ListBody>()
      expect(wide.totals).toMatchObject({ clicks: 61 })
      expect(wide.comparison).toBeNull()
      const empty = (await get('/projects/test-project/bing/queries?startDate=2026-09-01&endDate=2026-09-30')).json<ListBody>()
      expect(empty).toMatchObject({ totals: null, comparison: null })
    })

    it('matches one whole query or page with match=exact, never as a pattern', async () => {
      const weeks = (await get(`/projects/test-project/bing/queries?startDate=2026-10-01&query=${encodeURIComponent('garage heater')}&match=exact&groupBy=week`)).json<ListBody>()
      expect(weeks.weekly.map((w) => [w.date, w.clicks, w.impressions])).toEqual([['2026-10-03', 1, 10], ['2026-10-10', 2, 20], ['2026-10-17', 3, 30]])
      expect(weeks.totals).toMatchObject({ clicks: 6, impressions: 60 })
      expect((await get('/projects/test-project/bing/queries?startDate=2026-10-01&query=heater&match=exact')).json<ListBody>().rows).toEqual([])
      expect((await get(`/projects/test-project/bing/queries?startDate=2026-10-01&query=${encodeURIComponent('garage%')}&match=exact`)).json<ListBody>().rows).toEqual([])
      const page = (await get(`/projects/test-project/bing/pages?startDate=2026-10-01&page=${encodeURIComponent('https://example.com/')}&match=exact`)).json<{ rows: Array<{ page: string }> }>()
      expect(page.rows.map((r) => r.page)).toEqual(['https://example.com/'])
      expect((await get('/projects/test-project/bing/queries?query=heater&match=fuzzy')).statusCode).toBe(400)
    })
  })

  it('returns stored crawl stats newest first without storage columns', async () => {
    db.insert(bingCrawlStats).values([
      { id: crypto.randomUUID(), projectId, date: '2026-10-30', crawledPages: 31, inIndex: 26, crawlErrors: 2, inLinks: 5, code2xx: 29, code301: 40, syncedAt: '2026-11-03T00:00:00Z' },
      { id: crypto.randomUUID(), projectId, date: '2026-10-31', crawledPages: 12, inIndex: 26, crawlErrors: 0, syncedAt: '2026-11-03T00:00:00Z' },
    ]).run()
    const body = (await get('/projects/test-project/bing/crawl-stats')).json<{ rows: Array<Record<string, unknown>> }>()
    expect(body.rows.map((r) => r.date)).toEqual(['2026-10-31', '2026-10-30'])
    expect(body.rows[1]).toMatchObject({ crawledPages: 31, code301: 40, inLinks: 5, dnsFailures: 0 })
    expect(body.rows[0]).not.toHaveProperty('id')
    expect(body.rows[0]).not.toHaveProperty('syncRunId')
  })

  it('lists stored sitemaps with top-level submissions first', async () => {
    const base = { projectId, status: 'Success', urlCount: 1, fileSize: 0, compressed: false, submittedAt: null, lastCrawledAt: null, syncRunId: null, syncedAt: '2026-11-03T00:00:00Z' }
    db.insert(bingSitemaps).values([
      { ...base, id: crypto.randomUUID(), url: 'https://example.com/a-child.xml', parentUrl: 'https://example.com/sitemap_index.xml', type: 'Sitemap' },
      { ...base, id: crypto.randomUUID(), url: 'https://example.com/sitemap_index.xml', parentUrl: null, type: 'Sitemap Index' },
    ]).run()
    const body = (await get('/projects/test-project/bing/sitemaps')).json<{ sitemaps: Array<{ url: string }>; syncedAt: string }>()
    expect(body.sitemaps.map((s) => s.url)).toEqual(['https://example.com/sitemap_index.xml', 'https://example.com/a-child.xml'])
    expect(body.syncedAt).toBe('2026-11-03T00:00:00Z')
  })

  it('returns stored site settings, filters by kind, and rejects an unknown kind', async () => {
    db.insert(bingSiteSnapshots).values([
      { id: crypto.randomUUID(), projectId, kind: 'url-submission-quota', status: 'ok', payload: { dailyQuota: 100, monthlyQuota: 2700 }, error: null, syncRunId: null, syncedAt: '2026-11-03T00:00:00Z' },
      { id: crypto.randomUUID(), projectId, kind: 'site-roles', status: 'unauthorized', payload: null, error: 'owner-only', syncRunId: null, syncedAt: '2026-11-03T00:00:00Z' },
    ]).run()
    const all = (await get('/projects/test-project/bing/site')).json<{ snapshots: Array<{ kind: string; status: string; payload: unknown }> }>()
    expect(all.snapshots.map((s) => [s.kind, s.status])).toEqual([['url-submission-quota', 'ok'], ['site-roles', 'unauthorized']])
    const one = (await get('/projects/test-project/bing/site?kind=url-submission-quota')).json<{ snapshots: Array<{ payload: unknown }> }>()
    expect(one.snapshots).toEqual([expect.objectContaining({ payload: { dailyQuota: 100, monthlyQuota: 2700 } })])
    expect((await get('/projects/test-project/bing/site?kind=nope')).statusCode).toBe(400)
  })

  it('lists demand for every tracked query, read or not, and one query history', async () => {
    db.insert(queries).values([
      { id: crypto.randomUUID(), projectId, query: 'garage heater', createdAt: '2026-01-01T00:00:00Z' },
      { id: crypto.randomUUID(), projectId, query: 'never read', createdAt: '2026-01-01T00:00:00Z' },
    ]).run()
    const base = { projectId, query: 'garage heater', country: 'us', language: 'en-US', syncRunId: null, syncedAt: '2026-11-02T00:00:00Z' }
    db.insert(bingKeywordDemand).values([
      { ...base, id: crypto.randomUUID(), date: '2026-10-18', impressions: 100, broadImpressions: 150 },
      { ...base, id: crypto.randomUUID(), date: '2026-10-25', impressions: 120, broadImpressions: 170 },
      // Another market is not mixed in.
      { ...base, id: crypto.randomUUID(), country: 'gb', language: 'en-GB', date: '2026-10-25', impressions: 9, broadImpressions: 9 },
    ]).run()
    const body = (await get('/projects/test-project/bing/keyword-demand?query=garage%20heater')).json<{ market: unknown; rows: Array<Record<string, unknown>>; history: Array<{ date: string }> }>()
    expect(body.market).toEqual({ country: 'us', language: 'en-US' })
    expect(body.rows[0]).toMatchObject({ query: 'garage heater', latestWeek: '2026-10-25', latestImpressions: 120, avgWeeklyImpressions: 110, weeks: 2 })
    expect(body.rows[1]).toMatchObject({ query: 'never read', latestWeek: null, avgWeeklyImpressions: null, weeks: 0 })
    expect(body.history.map((w) => w.date)).toEqual(['2026-10-18', '2026-10-25'])
  })

  // A tracked query answers to any spelling, as an add does. Rows stored under
  // the exact text asked for still win, so a row left under a spelling that
  // merged away stays readable by that spelling, as the row list names it.
  it('reads one query history by the tracked query named in another spelling', async () => {
    db.insert(queries).values({ id: crypto.randomUUID(), projectId, query: 'Garage Heater', createdAt: '2026-01-01T00:00:00Z' }).run()
    const base = { projectId, country: 'us', language: 'en-US', syncRunId: null, syncedAt: '2026-11-02T00:00:00Z' }
    db.insert(bingKeywordDemand).values([
      { ...base, id: crypto.randomUUID(), query: 'Garage Heater', date: '2026-10-25', impressions: 120, broadImpressions: 170 },
      { ...base, id: crypto.randomUUID(), query: 'garage heater', date: '2026-10-11', impressions: 80, broadImpressions: 90 },
    ]).run()
    const history = async (text: string) => (await get(`/projects/test-project/bing/keyword-demand?query=${encodeURIComponent(text)}`))
      .json<{ history: Array<{ date: string; impressions: number; broadImpressions: number }> }>().history
    expect(await history('GARAGE HEATER')).toEqual([{ date: '2026-10-25', impressions: 120, broadImpressions: 170 }])
    expect(await history(' Garage Heater ')).toEqual([{ date: '2026-10-25', impressions: 120, broadImpressions: 170 }])
    expect(await history('garage heater')).toEqual([{ date: '2026-10-11', impressions: 80, broadImpressions: 90 }])
    expect(await history('garage heaters')).toEqual([])
  })

  describe('live reads', () => {
    it('reads pages for a query from Bing and maps the overloaded Query field', async () => {
      const calls = mockBing({ GetQueryPageStats: { body: fixture('GetQueryPageStats.json') } })
      const res = await get('/projects/test-project/bing/query-pages?query=garage%20heater')
      expect(res.statusCode).toBe(200)
      const body = res.json<{ query: string; rows: Array<{ key: string; date: string; avgClickPosition: number | null }> }>()
      expect(body.query).toBe('garage heater')
      expect(body.rows[0]!.key).toMatch(/^https:\/\/example\.com\//)
      expect(body.rows[0]!.date).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      expect(body.rows[0]!.avgClickPosition).toBeNull()
      expect(calls[0]!.url.searchParams.get('query')).toBe('garage heater')
      expect((await get('/projects/test-project/bing/query-pages')).statusCode).toBe(400)
    })

    it('switches query-history to weekly rows with position when a page is given', async () => {
      mockBing({
        GetQueryTrafficStats: { body: fixture('GetQueryTrafficStats.json') },
        GetQueryPageDetailStats: { body: fixture('GetQueryPageDetailStats.json') },
      })
      const daily = (await get('/projects/test-project/bing/query-history?query=heater')).json<{ granularity: string; rows: Array<{ position: number | null }> }>()
      expect(daily.granularity).toBe('day')
      expect(daily.rows[0]!.position).toBeNull()
      const weekly = (await get('/projects/test-project/bing/query-history?query=heater&page=https%3A%2F%2Fexample.com%2F')).json<{ granularity: string; rows: Array<{ position: number | null; clicks: number }> }>()
      expect(weekly.granularity).toBe('week')
      expect(weekly.rows.some((r) => r.position === 1 && r.clicks === 70)).toBe(true)
    })

    it('researches a keyword with three Bing reads in the project market', async () => {
      const calls = mockBing({
        GetKeyword: { body: fixture('GetKeyword.json') },
        GetKeywordStats: { body: fixture('GetKeywordStats.json') },
        GetRelatedKeywords: { body: fixture('GetRelatedKeywords.json') },
      })
      const body = (await get('/projects/test-project/bing/keywords?keyword=standing%20desk&startDate=2026-09-01&endDate=2026-10-31')).json<{
        market: unknown; window: unknown; volume: unknown; history: Array<{ date: string }>; related: Array<{ impressions: number }>
      }>()
      expect(body.market).toEqual({ country: 'us', language: 'en-US' })
      expect(body.window).toEqual({ startDate: '2026-09-01', endDate: '2026-10-31' })
      expect(body.volume).toEqual({ impressions: 3829, broadImpressions: 6355 })
      expect(body.history.map((w) => w.date)).toEqual([...body.history.map((w) => w.date)].sort())
      expect(body.related.map((r) => r.impressions)).toEqual([...body.related.map((r) => r.impressions)].sort((a, b) => b - a))
      expect(calls.map((c) => c.method)).toEqual(['GetKeyword', 'GetKeywordStats', 'GetRelatedKeywords'])
    })

    it('tells new, lost and unread links apart from the stored list without calling Bing', async () => {
      const calls = mockBing({})
      const read = async (query = '') => (await get(`/projects/test-project/bing/link-history${query}`)).json<BingLinkHistoryDto>()
      expect(await read()).toMatchObject({ syncedAt: null, linkedPages: 0, live: 0, lost: 0, links: [] })
      const page = 'https://example.com/a'
      db.insert(bingLinkSyncs).values({ projectId, firstSyncedAt: '2026-09-01T00:00:00Z', syncedAt: '2026-11-20T00:00:00Z' }).run()
      db.insert(bingLinkedPages).values([
        { projectId, url: page, linkCount: 2, firstListedAt: '2026-09-01T00:00:00Z', linksReadAt: '2026-11-20T00:00:00Z', linksReadCount: 2 },
        { projectId, url: 'https://example.com/b', linkCount: 5, firstListedAt: '2026-11-20T00:00:00Z' },
        { projectId, url: 'https://example.com/c', linkCount: 0, firstListedAt: '2026-09-01T00:00:00Z', linksReadAt: '2026-10-05T00:00:00Z', linksReadCount: 0 },
      ]).run()
      const link = (sourceUrl: string, firstSeenAt: string | null, lostAt: string | null, url = page) => ({ projectId, url, sourceUrl, anchorText: null, firstSeenAt, lastSeenAt: '2026-11-20T00:00:00Z', lostAt })
      db.insert(bingInboundLinks).values([
        link('https://old.example/', null, null), link('https://new.example/', '2026-11-20T00:00:00Z', null),
        link('https://gone.example/', null, '2026-10-05T00:00:00Z', 'https://example.com/c'),
        link('https://brief.example/', '2026-10-05T00:00:00Z', '2026-11-13T00:00:00Z'),
      ]).run()
      const all = bingLinkHistoryDtoSchema.parse(await read())
      expect(all).toMatchObject({ linkedPages: 2, waitingPages: 1, live: 2, lost: 2, total: 4, months: [{ month: '2026-10', gained: 1, lost: 1 }, { month: '2026-11', gained: 1, lost: 1 }] })
      const sources = (body: BingLinkHistoryDto) => body.links.map(row => new URL(row.sourceUrl).hostname.split('.')[0])
      expect(sources(all)).toEqual(['new', 'brief', 'gone', 'old'])
      expect(sources(await read('?status=lost'))).toEqual(['brief', 'gone'])
      expect(sources(await read('?status=live&since=2026-11-01'))).toEqual(['new'])
      expect(await read(`?url=${encodeURIComponent('https://example.com/c')}`)).toMatchObject({ total: 1, live: 2 })
      expect(await read('?limit=1&offset=1')).toMatchObject({ total: 4, links: [{ sourceUrl: 'https://brief.example/' }] })
      for (const query of ['?status=new', '?since=2026-11']) expect((await get(`/projects/test-project/bing/link-history${query}`)).statusCode, query).toBe(400)
      expect(calls).toEqual([])
    })

    it('reads link counts, or the links to one page', async () => {
      const calls = mockBing({ GetLinkCounts: { body: fixture('GetLinkCounts.json') }, GetUrlLinks: { body: fixture('GetUrlLinks.json') } })
      expect((await get('/projects/test-project/bing/links')).json()).toEqual({ url: null, page: 0, totalPages: 0, rows: [] })
      expect((await get('/projects/test-project/bing/links?url=https%3A%2F%2Fexample.com%2F&page=2')).json()).toMatchObject({ url: 'https://example.com/', page: 2 })
      expect(calls.map((c) => c.method)).toEqual(['GetLinkCounts', 'GetUrlLinks'])
    })

    it('reports an owner-only refusal as an upstream error, not a caller error', async () => {
      mockBing({ GetFetchedUrls: { status: 400, body: '{"ErrorCode":14,"Message":"ERROR!!! NotAuthorized"}' } })
      const res = await get('/projects/test-project/bing/fetched-urls')
      expect(res.statusCode).toBe(502)
      expect(res.json<{ code: string; message: string }>()).toMatchObject({ code: 'PROVIDER_ERROR', message: expect.stringMatching(/owner-only/) })
    })
  })

  describe('a failure, as the API answers it', () => {
    let enveloped: ReturnType<typeof buildApp>
    /** What the connection calls Bing with, in place of its API key. */
    let signIn: BingConnectionStore['getCredential']

    beforeAll(async () => {
      enveloped = buildApp(vi.fn(), { apiErrorEnvelope: true, getCredential: project => signIn?.(project) })
      await enveloped.app.ready()
      const now = new Date().toISOString()
      enveloped.db.insert(projects).values({
        id: crypto.randomUUID(), name: 'test-project', displayName: 'Test Project', canonicalDomain: 'example.com',
        ownedDomains: '[]', country: 'US', language: 'en', tags: '[]', labels: '{}', providers: '[]',
        locations: '[]', defaultLocation: null, configSource: 'cli', configRevision: 1, createdAt: now, updatedAt: now,
      }).run()
      enveloped.connections.set('example.com', { domain: 'example.com', apiKey: 'test-key', siteUrl: 'https://example.com/', createdAt: now, updatedAt: now })
    })

    beforeEach(() => { signIn = undefined })

    afterAll(async () => {
      await enveloped.app.close()
      fs.rmSync(enveloped.tmpDir, { recursive: true, force: true })
    })

    // Bing's own refusals of a sign-in are 400s and 401s. None of them may
    // reach a caller, who would take the 401 for the end of their own session.
    it('says on every route how to replace a sign-in that ended, and calls Bing with nothing', async () => {
      const calls = mockBing({})
      signIn = ({ name }) => {
        const ended = () => bingSignInEnded(name)
        return { accountKey: 'account', accessToken: async () => { throw ended() }, ended }
      }
      const route = '/projects/test-project/bing'
      const requests = [
        { method: 'GET', url: `${route}/sites` },
        { method: 'GET', url: `${route}/fetched-urls` },
        { method: 'POST', url: `${route}/sitemaps`, payload: { sitemapUrl: 'https://example.com/sitemap.xml' } },
        { method: 'POST', url: `${route}/inspect-url`, payload: { url: 'https://example.com/a' } },
        { method: 'POST', url: `${route}/request-indexing`, payload: { urls: ['https://example.com/a', 'https://example.com/b'] } },
      ] as const
      const remediation = 'Sign in again. From the CLI: `canonry bing connect test-project --sign-in`.'
      const message = `The Bing sign-in ended. ${remediation}`
      for (const request of requests) {
        const answer = await enveloped.app.inject(request)
        expect(answer.statusCode, request.url).toBe(400)
        expect(answer.json(), request.url).toEqual({
          error: { code: 'VALIDATION_ERROR', message, details: { reason: 'bing-sign-in-ended', remediation } },
        })
      }
      expect(calls).toEqual([])
      expect(enveloped.db.select().from(runs).all()).toMatchObject([{ kind: RunKinds['bing-inspect'], status: RunStatuses.failed, error: message }])
    })

    it('marks URLs as not sent when the sign-in stopped working after the quota read, and sends nothing when it did before', async () => {
      const causes = [
        { error: new BingAuthError('Bing refused the sign-in request (503)', 503, true, '0'), code: 'PROVIDER_ERROR', says: 'could not be renewed' },
        { error: bingSignInEnded('test-project'), code: 'VALIDATION_ERROR', says: '--sign-in' },
        { error: bingOAuthNotConfigured(), code: 'VALIDATION_ERROR', says: '--client-id' },
        { error: bingConnectionChanged(), code: 'VALIDATION_ERROR', says: 'Try again.' },
        { error: bingSignInNotSaved(), code: 'PROVIDER_ERROR', says: 'config.yaml' },
      ]
      for (const { error, code, says } of causes) {
        let works = 1
        signIn = () => ({ accountKey: 'account', accessToken: async () => { if (works-- > 0) return 'token'; throw error }, ended: () => error })
        const submit = () => enveloped.app.inject({
          method: 'POST', url: '/projects/test-project/bing/request-indexing', payload: { urls: ['https://example.com/a', 'https://example.com/b'] },
        })
        const calls = mockBing({ GetUrlSubmissionQuota: { body: '{"d":{"DailyQuota":100,"MonthlyQuota":1000}}' } })
        const answer = await submit()
        expect(answer.statusCode).toBe(200)
        const { results } = bingIndexingRequestResponseDtoSchema.parse(answer.json())
        expect(results).toMatchObject(['a', 'b'].map(page => ({
          url: `https://example.com/${page}`, status: 'error', code, sent: false, error: expect.stringContaining(says),
        })))
        expect(calls.map(call => call.method)).toEqual(['GetUrlSubmissionQuota'])

        // Now it fails for the quota read already. One refusal says it once, except that Bing being away blocks nothing.
        const refused = await submit()
        if (error instanceof BingAuthError) expect(refused.statusCode).toBe(200)
        else expect([refused.statusCode, refused.json()]).toEqual([error.statusCode, error.toJSON()])
        expect(calls).toHaveLength(1)
      }
    })

    // A throttle passes, so once the client's retries run out the API answers
    // it as the provider's 502 with reason provider-rate-limited (CLI exit 2),
    // not the QUOTA_EXCEEDED 429 (exit 1) it used to be.
    it('answers a live read Bing throttled with its 400 ThrottleHost, after the client retried it', async () => {
      let calls = 0
      // Retry-After: 0 keeps the client's throttle retries instant.
      globalThis.fetch = (async () => {
        calls++
        return new Response('{"ErrorCode":5,"Message":"ERROR!!! ThrottleHost"}', { status: 400, headers: { 'Retry-After': '0' } })
      }) as typeof globalThis.fetch

      const res = await enveloped.app.inject({ method: 'GET', url: '/projects/test-project/bing/fetched-urls' })

      expect(res.statusCode).toBe(502)
      expect(res.json()).toEqual({
        error: {
          code: 'PROVIDER_ERROR',
          message: 'Bing is throttling the account this key belongs to, so it did not read Fetch as Bingbot history. Try again later.',
          details: { reason: 'provider-rate-limited', detail: expect.stringContaining('ThrottleHost') },
        },
      })
      expect(calls).toBeGreaterThan(1)
    })

    it('answers a sitemap submission Bing throttled with a 429 the same way', async () => {
      globalThis.fetch = (async () => new Response('Too Many Requests', { status: 429, headers: { 'Retry-After': '0' } })) as typeof globalThis.fetch

      const res = await enveloped.app.inject({
        method: 'POST',
        url: '/projects/test-project/bing/sitemaps',
        payload: { sitemapUrl: 'https://example.com/sitemap.xml' },
      })

      expect(res.statusCode).toBe(502)
      expect(res.json()).toMatchObject({
        error: {
          code: 'PROVIDER_ERROR',
          message: 'Bing is throttling the account this key belongs to, so it did not accept the sitemap. Try again later.',
          details: { reason: 'provider-rate-limited' },
        },
      })
    })
  })

  describe('request-indexing quota', () => {
    it('submits only what Bing will accept and reports the rest with the reason', async () => {
      const calls = mockBing({
        GetUrlSubmissionQuota: { body: '{"d":{"__type":"UrlSubmissionQuota:#Microsoft.Bing.Webmaster.Api","DailyQuota":1,"MonthlyQuota":5}}' },
        SubmitUrl: { body: '{"d":null}' },
      })
      const res = await app.inject({
        method: 'POST',
        url: '/projects/test-project/bing/request-indexing',
        payload: { urls: ['https://example.com/a', 'https://example.com/b', 'https://example.com/c'] },
      })
      expect(res.statusCode).toBe(200)
      const body = res.json<{ summary: { total: number; succeeded: number; failed: number }; results: Array<{ url: string; status: string; error?: string }>; quota: unknown }>()
      expect(body.quota).toEqual({ dailyQuota: 1, monthlyQuota: 5 })
      expect(body.summary).toEqual({ total: 3, succeeded: 1, failed: 2 })
      expect(body.results.find((r) => r.url === 'https://example.com/a')?.status).toBe('success')
      expect(body.results.find((r) => r.url === 'https://example.com/c')?.error).toMatch(/1 more URL submission/)
      expect(calls.map((c) => c.method)).toEqual(['GetUrlSubmissionQuota', 'SubmitUrl'])
      expect(calls[1]!.body).toEqual({ siteUrl: 'https://example.com/', url: 'https://example.com/a' })
      // Spent allowance lifts when the quota resets: coded like a rate limit, never as the URL's fault.
      // Canonry held b and c back, so they were never sent and can be asked for again.
      expect(bingIndexingRequestResponseDtoSchema.parse(body).results.map((r) => [r.url, r.code, r.sent])).toEqual([
        ['https://example.com/b', 'PROVIDER_ERROR', false],
        ['https://example.com/c', 'PROVIDER_ERROR', false],
        ['https://example.com/a', undefined, true],
      ])
    })

    it('still submits when the quota cannot be read', async () => {
      const calls = mockBing({
        GetUrlSubmissionQuota: { status: 400, body: '{"ErrorCode":8,"Message":"ERROR!!! InvalidParameter"}' },
        SubmitUrlbatch: { body: '{"d":null}' },
      })
      const res = await app.inject({
        method: 'POST',
        url: '/projects/test-project/bing/request-indexing',
        payload: { urls: ['https://example.com/a', 'https://example.com/b'] },
      })
      expect(res.json<{ summary: { succeeded: number }; quota: unknown }>()).toMatchObject({ summary: { succeeded: 2 }, quota: null })
      expect(calls.map((c) => c.method)).toEqual(['GetUrlSubmissionQuota', 'SubmitUrlbatch'])
    })
  })

  describe('request-indexing per-URL codes', () => {
    /** Bing through the real client: the quota read answers, the submission answers `submit`. */
    function bingSubmissionAnswers(submit: () => Response): string[] {
      const methods: string[] = []
      globalThis.fetch = (async (input: string | URL | Request) => {
        const method = new URL(String(input)).pathname.split('/').pop()!
        methods.push(method)
        if (method === 'GetUrlSubmissionQuota') return new Response('{"d":{"DailyQuota":100,"MonthlyQuota":1000}}')
        return submit()
      }) as typeof globalThis.fetch
      return methods
    }

    async function requestIndexing(urls: string[]) {
      const res = await app.inject({ method: 'POST', url: '/projects/test-project/bing/request-indexing', payload: { urls } })
      expect(res.statusCode).toBe(200)
      return bingIndexingRequestResponseDtoSchema.parse(res.json())
    }

    it('codes a URL Bing throttled with its 400 ThrottleHost answer as PROVIDER_ERROR, after the client retried it', async () => {
      // Retry-After: 0 keeps the client's throttle retries instant.
      const methods = bingSubmissionAnswers(() => new Response('{"ErrorCode":5,"Message":"ERROR!!! ThrottleHost"}', { status: 400, headers: { 'Retry-After': '0' } }))

      const body = await requestIndexing(['https://example.com/a', 'https://example.com/b'])

      expect(body.summary).toEqual({ total: 2, succeeded: 0, failed: 2 })
      expect(body.results.map((r) => [r.url, r.code])).toEqual([['https://example.com/a', 'PROVIDER_ERROR'], ['https://example.com/b', 'PROVIDER_ERROR']])
      expect(body.results[0]!.error).toContain('ThrottleHost')
      expect(methods.filter((m) => m === 'SubmitUrlbatch').length).toBeGreaterThan(1)
      // Bing turns a throttled request away before acting, so neither URL was sent.
      expect(body.results.map((r) => r.sent)).toEqual([false, false])
    })

    it('codes a throttle Bing named only by its ErrorCode as PROVIDER_ERROR', async () => {
      bingSubmissionAnswers(() => new Response('{"ErrorCode":4}', { status: 400, headers: { 'Retry-After': '0' } }))

      const body = await requestIndexing(['https://example.com/a'])

      expect(body.results[0]).toMatchObject({ status: 'error', code: 'PROVIDER_ERROR', error: 'Bing API error (400): {"ErrorCode":4}', sent: false })
    })

    it('refuses every URL unsent while the throttle cooldown is open, without calling Bing', async () => {
      const methods = bingSubmissionAnswers(() => new Response('{"ErrorCode":5,"Message":"ERROR!!! ThrottleHost"}', { status: 400, headers: { 'Retry-After': '0' } }))
      // Still throttled after every retry: the cooldown opens for the whole key.
      await requestIndexing(['https://example.com/a'])
      methods.length = 0

      const body = await requestIndexing(['https://example.com/b', 'https://example.com/c'])

      expect(body.results.map((r) => [r.url, r.status, r.code, r.sent])).toEqual([
        ['https://example.com/b', 'error', 'PROVIDER_ERROR', false],
        ['https://example.com/c', 'error', 'PROVIDER_ERROR', false],
      ])
      expect(body.results[0]!.error).toContain('throttle cooldown')
      expect(methods).toEqual([])
    })

    it('codes a refused API key as FORBIDDEN, without retrying it', async () => {
      const methods = bingSubmissionAnswers(() => new Response('Unauthorized', { status: 401 }))

      const body = await requestIndexing(['https://example.com/a'])

      expect(body.results[0]).toMatchObject({ status: 'error', code: 'FORBIDDEN', error: 'Bing API key is invalid or unauthorized', sent: true })
      expect(methods).toEqual(['GetUrlSubmissionQuota', 'SubmitUrl'])
    })

    it('codes a 400 that is not a throttle as VALIDATION_ERROR and a Bing 5xx as PROVIDER_ERROR', async () => {
      bingSubmissionAnswers(() => new Response('{"ErrorCode":8,"Message":"ERROR!!! InvalidParameter"}', { status: 400 }))
      expect((await requestIndexing(['https://example.com/a'])).results[0]).toMatchObject({ code: 'VALIDATION_ERROR', sent: true })

      bingSubmissionAnswers(() => new Response('Service Unavailable', { status: 503 }))
      expect((await requestIndexing(['https://example.com/a'])).results[0]).toMatchObject({ code: 'PROVIDER_ERROR', sent: true })
    })

    it('counts a 5xx as sent even when it also asks to slow down, and never replays the submission', async () => {
      // A 5xx may come after Bing acted, so it is sent whatever its body says.
      const methods = bingSubmissionAnswers(() => new Response('Too Many Requests', { status: 503, headers: { 'Retry-After': '0' } }))

      const body = await requestIndexing(['https://example.com/a'])

      expect(body.results[0]).toMatchObject({ status: 'error', code: 'PROVIDER_ERROR', sent: true })
      expect(methods).toEqual(['GetUrlSubmissionQuota', 'SubmitUrl'])
    })

    it('counts a submission Bing never answered as sent', async () => {
      const methods = bingSubmissionAnswers(() => {
        throw new TypeError('fetch failed')
      })

      const body = await requestIndexing(['https://example.com/a', 'https://example.com/b'])

      expect(body.results.map((r) => [r.url, r.code, r.sent])).toEqual([
        ['https://example.com/a', 'PROVIDER_ERROR', true],
        ['https://example.com/b', 'PROVIDER_ERROR', true],
      ])
      expect(methods).toEqual(['GetUrlSubmissionQuota', 'SubmitUrlbatch'])
    })

    it('codes a URL Bing failed on its own side as PROVIDER_ERROR, though Bing answered InternalError and UnknownError with 400', async () => {
      for (const answer of ['{"ErrorCode":1,"Message":"ERROR!!! InternalError"}', '{"ErrorCode":2,"Message":"ERROR!!! UnknownError"}']) {
        bingSubmissionAnswers(() => new Response(answer, { status: 400 }))
        expect((await requestIndexing(['https://example.com/a', 'https://example.com/b'])).results.map((r) => [r.url, r.status, r.code, r.error, r.sent])).toEqual([
          ['https://example.com/a', 'error', 'PROVIDER_ERROR', `Bing API error (400): ${answer}`, true],
          ['https://example.com/b', 'error', 'PROVIDER_ERROR', `Bing API error (400): ${answer}`, true],
        ])
      }
    })

    it('leaves every URL Bing took without a code, and marks it sent', async () => {
      bingSubmissionAnswers(() => new Response('{"d":null}'))

      const body = await requestIndexing(['https://example.com/a', 'https://example.com/b'])

      expect(body.summary).toEqual({ total: 2, succeeded: 2, failed: 0 })
      expect(body.results.every((r) => r.status === 'success' && !('code' in r) && r.sent === true)).toBe(true)
    })
  })
})

describe('resolveBingWindow', () => {
  it('anchors a span at the newest stored day and lets explicit bounds win', () => {
    expect(resolveBingWindow({}, '2026-10-31')).toEqual({ startDate: '2026-10-04', endDate: '2026-10-31' })
    expect(resolveBingWindow({ days: '7', endDate: '2026-10-10' }, '2026-10-31')).toEqual({ startDate: '2026-10-04', endDate: '2026-10-10' })
    expect(resolveBingWindow({ startDate: '2026-09-01' }, '2026-10-31')).toEqual({ startDate: '2026-09-01', endDate: null })
    expect(resolveBingWindow({}, null)).toEqual({ startDate: null, endDate: null })
    expect(() => resolveBingWindow({ startDate: '2026-13-01' }, null)).toThrow(/YYYY-MM-DD/)
  })

  it('reads a named window back from the newest stored day', () => {
    expect(resolveBingWindow({ window: '7d' }, '2026-10-31')).toEqual({ startDate: '2026-10-25', endDate: '2026-10-31' })
    expect(resolveBingWindow({ window: '90d' }, '2026-10-31')).toEqual({ startDate: '2026-08-03', endDate: '2026-10-31' })
    expect(resolveBingWindow({ window: 'all' }, '2026-10-31')).toEqual({ startDate: null, endDate: '2026-10-31' })
    expect(resolveBingWindow({ window: '30d' }, null)).toEqual({ startDate: null, endDate: null })
    expect(() => resolveBingWindow({ window: '2w' }, '2026-10-31')).toThrow(/7d, 30d, 90d or all/)
  })
})

