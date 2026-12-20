import crypto from 'node:crypto'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { useSharedRouteFixture } from './route-fixture.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  createClient,
  projects,
  queries as queriesTable,
  competitors,
  runs,
  querySnapshots,
} from '@canonry/canonry-db'
import { visibilityCompareDtoSchema } from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'

/**
 * Route-level coverage for GET /projects/:name/visibility-compare. The shared
 * `probe-exclusion.test.ts` seeds a single month, which cannot exercise a
 * two-month endpoint, so the probe-exclusion invariant for this route is
 * asserted here: a probe run in the `to` month must not enter the counts.
 */
interface Ctx {
  app: ReturnType<typeof Fastify>
  db: ReturnType<typeof createClient>
  projectId: string
  queryId: string
}
let ctx: Ctx

function seedRun(db: Ctx['db'], projectId: string, queryId: string, opts: {
  createdAt: string
  trigger: 'manual' | 'probe'
  mentioned: boolean
  cited: boolean
  status?: 'completed' | 'failed'
}) {
  const runId = crypto.randomUUID()
  db.insert(runs).values({
    id: runId, projectId, kind: 'answer-visibility', status: opts.status ?? 'completed',
    trigger: opts.trigger, createdAt: opts.createdAt, finishedAt: opts.createdAt,
  }).run()
  db.insert(querySnapshots).values({
    id: crypto.randomUUID(), runId, queryId, provider: 'openai', model: 'gpt-5.4',
    citationState: opts.cited ? 'cited' : 'not-cited',
    answerMentioned: opts.mentioned,
    citedDomains: opts.cited ? ['cmp.example.com'] : ['rival.example.com'],
    competitorOverlap: [], recommendedCompetitors: [],
    answerText: 'cmp.example.com and rival are options.',
    rawResponse: '{}', createdAt: opts.createdAt,
  }).run()
}

beforeAll(async () => {
  const db = createTestDatabase()
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  await app.ready()

  const projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId, name: 'cmp', displayName: 'Cmp', canonicalDomain: 'cmp.example.com',
    country: 'US', language: 'en', providers: ['openai'], locations: [],
    createdAt: '2026-05-01T00:00:00.000Z', updatedAt: '2026-05-01T00:00:00.000Z',
  }).run()
  const queryId = crypto.randomUUID()
  db.insert(queriesTable).values({ id: queryId, projectId, query: 'best aeo platform', createdAt: '2026-05-01T00:00:00.000Z' }).run()
  db.insert(competitors).values({ id: crypto.randomUUID(), projectId, domain: 'rival.example.com', createdAt: '2026-05-01T00:00:00.000Z' }).run()

  // May: one real run, mentioned.
  seedRun(db, projectId, queryId, { createdAt: '2026-05-10T12:00:00.000Z', trigger: 'manual', mentioned: true, cited: true })
  // June: one real run (mentioned) + one PROBE run (NOT mentioned) — the probe must be excluded.
  seedRun(db, projectId, queryId, { createdAt: '2026-06-10T12:00:00.000Z', trigger: 'manual', mentioned: true, cited: true })
  seedRun(db, projectId, queryId, { createdAt: '2026-06-11T12:00:00.000Z', trigger: 'probe', mentioned: false, cited: false })
  // A failed sweep keeps the answers it saved, but it is not one of the month's sweeps.
  seedRun(db, projectId, queryId, { createdAt: '2026-06-12T12:00:00.000Z', trigger: 'manual', mentioned: false, cited: false, status: 'failed' })

  ctx = { app, db, projectId, queryId }
})

useSharedRouteFixture(() => ctx)

const get = (url: string) => ctx.app.inject({ method: 'GET', url })

describe('GET /visibility-compare', () => {
  it('excludes probe and failed runs from the compared counts', async () => {
    const res = await get('/api/v1/projects/cmp/visibility-compare?from=2026-05&to=2026-06')
    expect(res.statusCode).toBe(200)
    const dto = JSON.parse(res.payload)
    const mentionRate = dto.metrics.find((m: { key: string }) => m.key === 'mention-rate')
    // June has 1 real (mentioned) + 1 probe and 1 failed run (not mentioned). If either
    // leaked in, checked=2 and point=0.5. Both excluded => checked=1, point=1.
    expect(mentionRate.to.denominator).toBe(1)
    expect(mentionRate.to.point).toBe(1)
    expect(dto.to.runCount).toBe(1) // neither the probe nor the failed run is counted
  })

  it('counts a tracked shared host in Simple cited share only for a co-cited sibling', async () => {
    const { db } = ctx
    const ownedUrlPrefixes = ['github.com/acme/tools']
    const repo = 'https://github.com/Acme/tools/releases?utm_source=openai'
    db.update(projects).set({ ownedUrlPrefixes }).run()
    db.update(runs).set({ citationOwnership: { domains: ['cmp.example.com'], ownedUrlPrefixes } }).run()
    db.update(competitors).set({ domain: 'github.com' }).run()
    for (const [createdAt, citedUrls] of [
      ['2026-05-10T12:00:00.000Z', [repo]],
      ['2026-06-10T12:00:00.000Z', [repo, 'https://github.com/acme/tools-fork']],
    ] as const) {
      db.update(querySnapshots).set({
        citedDomains: ['github.com'], citedUrls: [...citedUrls], captureStatus: 'complete',
        answerText: 'Cmp publishes installation instructions on GitHub.',
      }).where(eq(querySnapshots.createdAt, createdAt)).run()
    }

    const response = await get('/api/v1/projects/cmp/visibility-compare?from=2026-05&to=2026-06')
    expect(response.statusCode, response.body).toBe(200)
    const dto = visibilityCompareDtoSchema.parse(response.json())
    expect(dto.metrics.find(metric => metric.key === 'cited-share-of-voice')).toMatchObject({
      queryClass: 'non-brand',
      from: { numerator: 1, denominator: 1, point: 1 },
      to: { numerator: 1, denominator: 2, point: 0.5 },
    })
  })

  it('echoes the month windows and marks low run counts', async () => {
    const dto = JSON.parse((await get('/api/v1/projects/cmp/visibility-compare?from=2026-05&to=2026-06')).payload)
    expect(dto.from.month).toBe('2026-05')
    expect(dto.to.month).toBe('2026-06')
    expect(dto.from.since).toBe('2026-05-01T00:00:00.000Z')
    expect(dto.from.lowRunCount).toBe(true) // 1 sweep < 5
    expect(dto.basket).toMatchObject({ queryCount: 1, providers: ['openai'] })
    expect(dto.continuity).toMatchObject({ status: 'comparable', comparedProviders: ['openai'] })
  })

  it('reads cited share of voice over the non-brand query only, through stored brand names', async () => {
    // "Cmp pricing" names the project (display name "Cmp"); every answer to it
    // cites the project's own site. The non-brand query is cited once a month
    // against two Rival citations. Pooled, the project would lead 4 to 2.
    const branded = crypto.randomUUID()
    ctx.db.insert(queriesTable).values({ id: branded, projectId: ctx.projectId, query: 'Cmp pricing', createdAt: '2026-05-01T00:00:00.000Z' }).run()
    for (const month of ['2026-05', '2026-06']) {
      for (const day of [12, 13, 14]) seedRun(ctx.db, ctx.projectId, branded, { createdAt: `${month}-${day}T12:00:00.000Z`, trigger: 'manual', mentioned: true, cited: true })
      for (const day of [15, 16]) seedRun(ctx.db, ctx.projectId, ctx.queryId, { createdAt: `${month}-${day}T12:00:00.000Z`, trigger: 'manual', mentioned: true, cited: false })
    }
    const res = await get('/api/v1/projects/cmp/visibility-compare?from=2026-05&to=2026-06')
    expect(res.statusCode).toBe(200)
    const dto = visibilityCompareDtoSchema.parse(JSON.parse(res.payload))
    const metric = (key: string) => dto.metrics.find(m => m.key === key)!
    expect(metric('cited-share-of-voice')).toMatchObject({
      queryClass: 'non-brand',
      from: { numerator: 1, denominator: 3, point: 0.3333 },
      to: { numerator: 1, denominator: 3, point: 0.3333 },
    })
    // The class rates count the same project citations: 3 branded + 1 non-brand = the 4 pooled.
    expect(metric('cited-rate-branded').from).toMatchObject({ numerator: 3, denominator: 3 })
    expect(metric('cited-rate-non-brand').from).toMatchObject({ numerator: 1, denominator: 3 })
    expect(metric('cited-rate')).toMatchObject({ queryClass: 'all', from: { numerator: 4, denominator: 6 } })
  })

  it('rejects missing or mis-ordered months', async () => {
    expect((await get('/api/v1/projects/cmp/visibility-compare?to=2026-06')).statusCode).toBe(400)
    expect((await get('/api/v1/projects/cmp/visibility-compare?from=2026-05')).statusCode).toBe(400)
    expect((await get('/api/v1/projects/cmp/visibility-compare?from=2026-06&to=2026-05')).statusCode).toBe(400)
    expect((await get('/api/v1/projects/cmp/visibility-compare?from=2026-06&to=2026-06')).statusCode).toBe(400)
    expect((await get('/api/v1/projects/cmp/visibility-compare?from=bad&to=2026-06')).statusCode).toBe(400)
  })
})
