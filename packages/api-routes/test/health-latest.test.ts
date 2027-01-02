import crypto from 'node:crypto'
import Fastify from 'fastify'
import { beforeAll, expect, test } from 'vitest'
import { useSharedRouteFixture } from './route-fixture.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, projects, healthSnapshots } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import type { HealthSnapshotDto } from '@canonry/canonry-contracts'

function buildApp() {
  const db = createTestDatabase()
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  return { app, db }
}

function insertProject(db: ReturnType<typeof createClient>, name: string) {
  const id = crypto.randomUUID()
  db.insert(projects).values({
    id,
    name,
    displayName: name,
    canonicalDomain: `${name}.example.com`,
    country: 'US',
    language: 'en',
    locations: '[]',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }).run()
  return id
}

let ctx: ReturnType<typeof buildApp>

beforeAll(async () => {
  ctx = buildApp()
  await ctx.app.ready()
})

useSharedRouteFixture(() => ctx)

test('returns 200 with no-data sentinel when no health snapshot exists', async () => {
  const projectId = insertProject(ctx.db, 'fresh')

  const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/fresh/health/latest' })
  expect(res.statusCode).toBe(200)
  const body = JSON.parse(res.body) as HealthSnapshotDto
  expect(body).toEqual({
    id: `no-data:${projectId}`,
    projectId,
    runId: null,
    overallCitedRate: 0,
    overallMentionRate: 0,
    totalPairs: 0,
    citedPairs: 0,
    citationNotMeasuredPairs: 0,
    excludedNoRetrievalPairs: 0,
    mentionedPairs: 0,
    providerBreakdown: {},
    createdAt: '',
    status: 'no-data',
    reason: 'no-runs-yet',
  })
})

test('returns 200 with status:"ready" when a snapshot exists', async () => {
  const projectId = insertProject(ctx.db, 'has-data')
  ctx.db.insert(healthSnapshots).values({
    id: 'snap-1',
    projectId,
    runId: null,
    overallCitedRate: 0.42,
    overallMentionRate: 0.3,
    totalPairs: 10,
    citedPairs: 4,
    mentionedPairs: 3,
    providerBreakdown: { gemini: { citedRate: 0.5, mentionRate: 0.3, cited: 5, mentioned: 3, total: 10 } },
    createdAt: '2026-04-27T00:00:00Z',
  }).run()

  const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/has-data/health/latest' })
  expect(res.statusCode).toBe(200)
  const body = JSON.parse(res.body) as HealthSnapshotDto
  expect(body.status).toBe('ready')
  expect(body.reason).toBeUndefined()
  expect(body.overallCitedRate).toBe(0.42)
  expect(body.citedPairs).toBe(4)
  expect(body.totalPairs).toBe(10)
  // Mention is surfaced alongside cited, never in place of it.
  expect(body.overallMentionRate).toBe(0.3)
  expect(body.mentionedPairs).toBe(3)
  expect(body.providerBreakdown).toEqual({ gemini: { citedRate: 0.5, mentionRate: 0.3, cited: 5, mentioned: 3, total: 10, citationNotMeasured: 0, excludedNoRetrieval: 0 } })
})

test('reads a snapshot none of whose pairs carried sources as not measured, never 0%', async () => {
  const projectId = insertProject(ctx.db, 'local-only')
  // A Local-only run: the NOT NULL rate column stored 0, and the breakdown
  // says every pair's engine returned no sources.
  ctx.db.insert(healthSnapshots).values({
    id: 'snap-local',
    projectId,
    runId: null,
    overallCitedRate: '0',
    overallMentionRate: '0.4',
    totalPairs: 5,
    citedPairs: 0,
    mentionedPairs: 2,
    providerBreakdown: { local: { citedRate: null, mentionRate: 0.4, cited: 0, mentioned: 2, total: 5, citationNotMeasured: 5 } },
    createdAt: '2026-11-01T00:00:00Z',
  }).run()

  const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/local-only/health/latest' })
  const body = JSON.parse(res.body) as HealthSnapshotDto
  expect(body.overallCitedRate).toBeNull()
  expect(body.citationNotMeasuredPairs).toBe(5)
  expect(body.citedPairs).toBe(0)
  // Mention is measured on the same answers and unaffected.
  expect(body.overallMentionRate).toBe(0.4)
  expect(body.mentionedPairs).toBe(2)
  expect(body.providerBreakdown.local).toEqual({ citedRate: null, mentionRate: 0.4, cited: 0, mentioned: 2, total: 5, citationNotMeasured: 5, excludedNoRetrieval: 0 })
})

test('reads a snapshot whose every answer skipped its web search as unavailable, with the count kept', async () => {
  const projectId = insertProject(ctx.db, 'all-skipped')
  ctx.db.insert(healthSnapshots).values({
    id: 'snap-skipped', projectId, runId: null, overallCitedRate: '0', overallMentionRate: '0', totalPairs: 2, citedPairs: 0, mentionedPairs: 0,
    providerBreakdown: { claude: { citedRate: null, mentionRate: null, cited: 0, mentioned: 0, total: 2, citationNotMeasured: 0, excludedNoRetrieval: 2 } },
    createdAt: '2026-12-01T00:00:00Z',
  }).run()
  const body = JSON.parse((await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/all-skipped/health/latest' })).body) as HealthSnapshotDto
  expect(body).toMatchObject({
    overallCitedRate: null, overallMentionRate: null, totalPairs: 2, excludedNoRetrievalPairs: 2, citationNotMeasuredPairs: 0,
    providerBreakdown: { claude: { mentionRate: null, excludedNoRetrieval: 2 } },
  })
})

test('coalesces a legacy row with NULL mention columns to 0 instead of crashing', async () => {
  const projectId = insertProject(ctx.db, 'legacy-row')
  // Simulate a row persisted before the v80 mention migration: the mention
  // columns are NULL and the providerBreakdown JSON has no mention keys.
  ctx.db.insert(healthSnapshots).values({
    id: 'legacy-1',
    projectId,
    runId: null,
    overallCitedRate: 0.6,
    overallMentionRate: null,
    totalPairs: 10,
    citedPairs: 6,
    mentionedPairs: null,
    // Cast: this is intentionally the OLD JSON shape with no mention keys.
    providerBreakdown: { gemini: { citedRate: 0.6, cited: 6, total: 10 } } as never,
    createdAt: '2026-04-20T00:00:00Z',
  }).run()

  const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/legacy-row/health/latest' })
  expect(res.statusCode).toBe(200)
  const body = JSON.parse(res.body) as HealthSnapshotDto
  expect(body.status).toBe('ready')
  // Cited fields read through unchanged.
  expect(body.overallCitedRate).toBe(0.6)
  expect(body.citedPairs).toBe(6)
  // Missing mention data reads back as 0 (NULL→0), not NaN/null/undefined.
  expect(body.overallMentionRate).toBe(0)
  expect(body.mentionedPairs).toBe(0)
  // Written before not-measured pairs were counted: read as stored, never recomputed.
  expect(body.citationNotMeasuredPairs).toBe(0)
  expect(body.providerBreakdown.gemini).toEqual({ citedRate: 0.6, mentionRate: 0, cited: 6, mentioned: 0, total: 10, citationNotMeasured: 0, excludedNoRetrieval: 0 })
})

test('still returns 404 when the project itself does not exist', async () => {
  const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/missing/health/latest' })
  expect(res.statusCode).toBe(404)
  expect(JSON.parse(res.body).error.code).toBe('NOT_FOUND')
})

test('selects the latest analyzed fan-out while a newer sweep awaits health and an older run was reanalyzed', async () => {
  const { runs } = await import('@canonry/canonry-db')
  const projectId = insertProject(ctx.db, 'multi-loc-health')
  const createdAt = '2026-05-13T17:23:20.060Z'
  const flRunId = '00000000-0000-0000-0000-0000000000ff'
  const miRunId = 'ffffffff-ffff-ffff-ffff-ffffffffff00'

  // Two runs, one per location, same `createdAt`. The next sweep has no
  // analysis yet. An older sweep was reanalyzed after both locations.
  ctx.db.insert(runs).values([
    { id: 'pending', projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: '2026-05-14T10:00:00Z' },
    { id: 'older', projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: '2026-05-12T10:00:00Z' },
    { id: flRunId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: 'florida',  createdAt, finishedAt: createdAt },
    { id: miRunId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: 'michigan', createdAt, finishedAt: createdAt },
  ]).run()

  // florida: 6 of 10 pairs cited, 4 mentioned. michigan: 2 of 10 cited, 1 mentioned.
  // Project-level aggregate: cited 8/20 (40%), mentioned 5/20 (25%).
  ctx.db.insert(healthSnapshots).values([
    { id: 'reanalysis', projectId, runId: 'older', overallCitedRate: '1', totalPairs: 1, citedPairs: 1, createdAt: '2026-05-14T10:30:00Z' },
    {
      id: 'snap-fl',
      projectId,
      runId: flRunId,
      overallCitedRate: '0.6',
      overallMentionRate: '0.4',
      totalPairs: 10,
      citedPairs: 6,
      mentionedPairs: 4,
      providerBreakdown: { gemini: { citedRate: 0.6, mentionRate: 0.4, cited: 6, mentioned: 4, total: 10 } },
      createdAt,
    },
    {
      id: 'snap-mi',
      projectId,
      runId: miRunId,
      overallCitedRate: '0.2',
      overallMentionRate: '0.1',
      totalPairs: 10,
      citedPairs: 2,
      mentionedPairs: 1,
      providerBreakdown: { gemini: { citedRate: 0.2, mentionRate: 0.1, cited: 2, mentioned: 1, total: 10 } },
      createdAt,
    },
  ]).run()

  const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/multi-loc-health/health/latest' })
  expect(res.statusCode).toBe(200)
  const body = JSON.parse(res.body) as HealthSnapshotDto

  // Sums across both locations:
  expect(body.totalPairs).toBe(20)
  expect(body.citedPairs).toBe(8)
  expect(body.overallCitedRate).toBeCloseTo(0.4, 5)

  // Mention sums independently of cited: 4 + 1 = 5 over 20 = 25%.
  expect(body.mentionedPairs).toBe(5)
  expect(body.overallMentionRate).toBeCloseTo(0.25, 5)

  // Per-provider breakdown also aggregated — cited AND mention merged.
  expect(body.providerBreakdown.gemini?.total).toBe(20)
  expect(body.providerBreakdown.gemini?.cited).toBe(8)
  expect(body.providerBreakdown.gemini?.citedRate).toBeCloseTo(0.4, 5)
  expect(body.providerBreakdown.gemini?.mentioned).toBe(5)
  expect(body.providerBreakdown.gemini?.mentionRate).toBeCloseTo(0.25, 5)

  expect(body.id).toBe(`group:${miRunId},${flRunId}`)
})

test('aggregates a fan-out group over the pairs whose sources were checked (mixed engines)', async () => {
  const { runs } = await import('@canonry/canonry-db')
  const projectId = insertProject(ctx.db, 'multi-loc-local')
  const createdAt = '2026-11-02T10:00:00.000Z'
  ctx.db.insert(runs).values([
    { id: 'run-fl', projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: 'florida', createdAt, finishedAt: createdAt },
    { id: 'run-mi', projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: 'michigan', createdAt, finishedAt: createdAt },
  ]).run()
  // Each location has four measured and four unmeasured pairs, and Michigan
  // six more of which five skipped their web search. A stored
  // provider name matching a prototype key must survive both aggregation steps.
  ctx.db.insert(healthSnapshots).values([
    {
      id: 'snap-fl', projectId, runId: 'run-fl', overallCitedRate: '0.5', overallMentionRate: '0.5', totalPairs: 8, citedPairs: 2, mentionedPairs: 4,
      providerBreakdown: {
        gemini: { citedRate: 0.5, mentionRate: 0.25, cited: 2, mentioned: 1, total: 4, citationNotMeasured: 0 },
        local: { citedRate: null, mentionRate: 0.75, cited: 0, mentioned: 3, total: 4, citationNotMeasured: 4 },
      },
      createdAt,
    },
    {
      id: 'snap-mi', projectId, runId: 'run-mi', overallCitedRate: '0.4', overallMentionRate: '0.2222', totalPairs: 14, citedPairs: 2, mentionedPairs: 2,
      providerBreakdown: {
        gemini: { citedRate: 0.25, mentionRate: 0, cited: 1, mentioned: 0, total: 4, citationNotMeasured: 0 },
        ['__proto__']: { citedRate: null, mentionRate: 0.25, cited: 0, mentioned: 1, total: 4, citationNotMeasured: 4 },
        claude: { citedRate: 1, mentionRate: 1, cited: 1, mentioned: 1, total: 4, citationNotMeasured: 0, excludedNoRetrieval: 3 },
        openai: { citedRate: null, mentionRate: null, cited: 0, mentioned: 0, total: 2, citationNotMeasured: 0, excludedNoRetrieval: 2 },
      },
      createdAt,
    },
  ]).run()

  const body = JSON.parse((await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/multi-loc-local/health/latest' })).body) as HealthSnapshotDto
  // Cited: 4 of the 9 checked pairs, excluding both sourceless engines and
  // the five answers written without a web search.
  expect(body.totalPairs).toBe(22)
  expect(body.excludedNoRetrievalPairs).toBe(5)
  expect(body.citedPairs).toBe(4)
  expect(body.citationNotMeasuredPairs).toBe(8)
  expect(body.overallCitedRate).toBe(4 / 9)
  // Mention: 6 of the 17 searched pairs.
  expect(body.mentionedPairs).toBe(6)
  expect(body.overallMentionRate).toBe(6 / 17)
  expect(body.providerBreakdown.claude).toMatchObject({ citedRate: 1, mentionRate: 1, total: 4 })
  expect(body.providerBreakdown.openai).toMatchObject({ citedRate: null, mentionRate: null, total: 2 })
  expect(body.providerBreakdown.gemini).toEqual({ citedRate: 0.375, mentionRate: 0.125, cited: 3, mentioned: 1, total: 8, citationNotMeasured: 0, excludedNoRetrieval: 0 })
  expect(body.providerBreakdown.local).toEqual({ citedRate: null, mentionRate: 0.75, cited: 0, mentioned: 3, total: 4, citationNotMeasured: 4, excludedNoRetrieval: 0 })
  expect(body.providerBreakdown['__proto__']).toEqual({ citedRate: null, mentionRate: 0.25, cited: 0, mentioned: 1, total: 4, citationNotMeasured: 4, excludedNoRetrieval: 0 })
})
