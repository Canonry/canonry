import crypto from 'node:crypto'
import { describe, it, beforeEach, afterEach, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, runs, gbpDailyMetrics, gbpKeywordImpressions, gbpLocations } from '@canonry/canonry-db'
import { AppError, shiftIsoCalendarDate } from '@canonry/canonry-contracts'
import { googleRoutes } from '../src/google.js'

function buildApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gbp-perf-test-'))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createTestDatabase(dbPath)

  let lastSyncCall: { runId: string; projectId: string; opts: unknown } | null = null

  const app = Fastify()
  app.decorate('db', db)
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) return reply.status(error.statusCode).send(error.toJSON())
    throw error
  })
  app.register(googleRoutes, {
    getGoogleAuthConfig: () => ({ clientId: 'id', clientSecret: 'secret' }),
    googleConnectionStore: {
      listConnections: () => [],
      getConnection: (domain, type) => type === 'gbp'
        ? { domain, connectionType: 'gbp', accessToken: 'tok', refreshToken: 'r', createdAt: 'x', updatedAt: 'x' }
        : undefined,
      upsertConnection: (c) => c,
      updateConnection: () => undefined,
      deleteConnection: () => true,
    },
    googleStateSecret: 'test-secret-32-bytes-long-enough!',
    onGbpSyncRequested: (runId, projectId, opts) => { lastSyncCall = { runId, projectId, opts } },
  })

  function seedProject(name: string, canonicalDomain: string): string {
    const now = new Date().toISOString()
    const id = crypto.randomUUID()
    db.insert(projects).values({
      id, name, displayName: name, canonicalDomain, country: 'US', language: 'en',
      ownedDomains: '[]', tags: '[]', labels: '{}', providers: '[]', locations: '[]',
      defaultLocation: null, autoExtractBacklinks: 0, configSource: 'cli', configRevision: 1,
      createdAt: now, updatedAt: now,
    }).run()
    return id
  }

  return { app, db, tmpDir, seedProject, getLastSyncCall: () => lastSyncCall }
}

describe('GBP performance routes (Phase 2)', () => {
  let ctx: ReturnType<typeof buildApp>

  beforeEach(async () => {
    ctx = buildApp()
    await ctx.app.ready()
  })
  afterEach(async () => {
    await ctx.app.close()
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
  })

  describe('POST /gbp/sync', () => {
    it('creates a gbp-sync run and fires the callback', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      const res = await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/sync', payload: { daysOfMetrics: 30 } })
      expect(res.statusCode).toBe(200)
      const body = res.json() as { runId: string; status: string }
      expect(body.status).toBe('running')

      const run = ctx.db.select().from(runs).where(eq(runs.id, body.runId)).get()
      expect(run?.kind).toBe('gbp-sync')
      expect(run?.projectId).toBe(projectId)

      const call = ctx.getLastSyncCall()
      expect(call?.runId).toBe(body.runId)
      expect(call?.opts).toMatchObject({ daysOfMetrics: 30 })
    })

  })

  describe('GET /gbp/metrics', () => {
    function seedHotels(): string {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      const now = new Date().toISOString()
      ctx.db.insert(gbpLocations).values(['locations/1', 'locations/2'].map(locationName => ({
        id: crypto.randomUUID(), projectId, accountName: 'accounts/1', locationName, displayName: locationName, selected: true, createdAt: now, updatedAt: now,
      }))).run()
      return projectId
    }

    it('returns stored daily metrics with totals shape', async () => {
      const projectId = seedHotels()
      for (const [date, metric, value] of [
        ['2026-05-01', 'WEBSITE_CLICKS', 10],
        ['2026-05-02', 'WEBSITE_CLICKS', 5],
        ['2026-05-01', 'CALL_CLICKS', 2],
      ] as const) {
        ctx.db.insert(gbpDailyMetrics).values({
          id: crypto.randomUUID(), projectId, locationName: 'locations/1', date, metric, value, syncRunId: null,
        }).run()
      }
      const res = await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/metrics' })
      expect(res.statusCode).toBe(200)
      const body = res.json() as { metrics: unknown[]; total: number }
      expect(body.total).toBe(3)
    })

    it('filters by metric', async () => {
      const projectId = seedHotels()
      ctx.db.insert(gbpDailyMetrics).values({ id: crypto.randomUUID(), projectId, locationName: 'locations/1', date: '2026-05-01', metric: 'WEBSITE_CLICKS', value: 10, syncRunId: null }).run()
      ctx.db.insert(gbpDailyMetrics).values({ id: crypto.randomUUID(), projectId, locationName: 'locations/1', date: '2026-05-01', metric: 'CALL_CLICKS', value: 2, syncRunId: null }).run()
      const res = await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/metrics?metric=WEBSITE_CLICKS' })
      const body = res.json() as { metrics: { metric: string }[]; total: number }
      expect(body.total).toBe(1)
      expect(body.metrics[0]!.metric).toBe('WEBSITE_CLICKS')
    })

    it('returns the newest 30 stored days, or further back with days', async () => {
      const projectId = seedHotels()
      // The second location's newest day is 40 days behind the first's.
      ctx.db.insert(gbpDailyMetrics).values([['locations/1', '2026-05-31'], ['locations/2', '2026-04-21']].flatMap(([locationName, newest]) => Array.from({ length: 45 }, (_, i) => ({
        id: crypto.randomUUID(), projectId, locationName: locationName!, date: shiftIsoCalendarDate(newest!, -i), metric: 'WEBSITE_CLICKS', value: 1, syncRunId: null,
      })))).run()
      const read = (query: string) => ctx.app.inject({ method: 'GET', url: `/projects/hotels/gbp/metrics${query}` })
      const span = async (query: string) => {
        const { metrics, total } = (await read(query)).json() as { metrics: { date: string }[]; total: number }
        return { total, from: metrics.at(-1)?.date, to: metrics[0]?.date }
      }

      expect(await span('')).toEqual({ total: 30, from: '2026-05-02', to: '2026-05-31' })
      expect(await span('?days=40')).toEqual({ total: 40, from: '2026-04-22', to: '2026-05-31' })
      expect(await span('?locationName=locations/2')).toEqual({ total: 30, from: '2026-03-23', to: '2026-04-21' })
      for (const days of ['0', '1.5', 'all', '3661']) {
        const refused = await read(`?days=${days}`)
        expect(refused.statusCode).toBe(400)
        expect(refused.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', message: '"days" must be an integer from 1 to 3660' } })
      }
    })
  })

  describe('GET /gbp/keywords', () => {
    it('computes thresholdedPct and sorts exact values first', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      // 1 exact + 3 thresholded → 75% thresholded.
      const rows = [
        { keyword: 'hotels', valueCount: 10939, valueThreshold: null },
        { keyword: 'a', valueCount: null, valueThreshold: 15 },
        { keyword: 'b', valueCount: null, valueThreshold: 15 },
        { keyword: 'c', valueCount: null, valueThreshold: 15 },
      ]
      for (const r of rows) {
        ctx.db.insert(gbpKeywordImpressions).values({
          id: crypto.randomUUID(), projectId, locationName: 'locations/1', periodStart: '2025-06', periodEnd: '2026-05',
          keyword: r.keyword, valueCount: r.valueCount, valueThreshold: r.valueThreshold, syncRunId: null,
        }).run()
      }
      const res = await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/keywords' })
      expect(res.statusCode).toBe(200)
      const body = res.json() as { keywords: { keyword: string; valueCount: number | null }[]; total: number; thresholdedPct: number }
      expect(body.total).toBe(4)
      expect(body.thresholdedPct).toBe(75)
      // Exact-value keyword sorts first.
      expect(body.keywords[0]!.keyword).toBe('hotels')
      expect(body.keywords[0]!.valueCount).toBe(10939)
    })

    it('sends thresholdedPct at wire precision, not a whole percent', async () => {
      const projectId = ctx.seedProject('thirds', 'thirds.example.com')
      // 2 exact + 1 thresholded → 33.333333%, which used to arrive as 33.
      const rows = [
        { keyword: 'x', valueCount: 40, valueThreshold: null },
        { keyword: 'y', valueCount: 20, valueThreshold: null },
        { keyword: 'z', valueCount: null, valueThreshold: 15 },
      ]
      for (const r of rows) {
        ctx.db.insert(gbpKeywordImpressions).values({
          id: crypto.randomUUID(), projectId, locationName: 'locations/1', periodStart: '2025-06', periodEnd: '2026-05',
          keyword: r.keyword, valueCount: r.valueCount, valueThreshold: r.valueThreshold, syncRunId: null,
        }).run()
      }
      const res = await ctx.app.inject({ method: 'GET', url: '/projects/thirds/gbp/keywords' })
      expect(res.statusCode).toBe(200)
      const body = res.json() as { total: number; thresholdedPct: number }
      expect(body).toMatchObject({ total: 3, thresholdedPct: 33.333333 })
    })

    it('returns thresholdedPct=0 for an empty project', async () => {
      ctx.seedProject('empty', 'empty.example.com')
      const res = await ctx.app.inject({ method: 'GET', url: '/projects/empty/gbp/keywords' })
      const body = res.json() as { total: number; thresholdedPct: number }
      expect(body.total).toBe(0)
      expect(body.thresholdedPct).toBe(0)
    })
  })
})
