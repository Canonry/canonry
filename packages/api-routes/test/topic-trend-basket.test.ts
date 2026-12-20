import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, projects, queries as queriesTable } from '@canonry/canonry-db'
import type { BrandMetricsDto } from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'
import { ensureCurrentQueryBasketRevision } from '../src/query-basket.js'

/**
 * A topic trend keeps a query's place after the query leaves tracking. Its
 * topic is still recorded (a dormant member row), and a query that never had
 * one is Unassigned, so `topic=` reads can place every basket change and every
 * kept answer:
 *
 *   revision 1  therapist (Therapy), urgent (Urgent care), physical + flu (Unassigned)
 *   revision 2  + massage, assigned to Therapy
 *   revision 3  - massage, - flu (a remove-only revision)
 *
 * Between the removal and the next sweep the latest revision still holds
 * massage and flu, so their answers stay on the whole trend; the topics must
 * still sum to it.
 */

const BRAND = 'Northwind Clinic'
const Q = {
  therapist: 'best therapist near me',
  massage: 'massage therapy prices',
  urgent: 'urgent care open now',
  physical: 'annual physical cost',
  flu: 'flu shot walk in',
} as const
type QueryKey = keyof typeof Q

interface Ctx {
  app: ReturnType<typeof Fastify>
  db: ReturnType<typeof createClient>
  tmpDir: string
  projectId: string
  queryIds: Partial<Record<QueryKey, string>>
}
let ctx: Ctx

function buildCtx(): Ctx {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-topic-basket-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  const projectId = crypto.randomUUID()
  const now = '2026-05-01T00:00:00.000Z'
  db.insert(projects).values({
    id: projectId, name: 'topic-basket', displayName: BRAND, canonicalDomain: 'northwind-clinic.example',
    country: 'US', language: 'en', providers: ['openai'], locations: [], createdAt: now, updatedAt: now,
  }).run()
  return { app, db, tmpDir, projectId, queryIds: {} }
}

function track(key: QueryKey, createdAt: string): void {
  const id = crypto.randomUUID()
  ctx.queryIds[key] = id
  ctx.db.insert(queriesTable).values({ id, projectId: ctx.projectId, query: Q[key], createdAt }).run()
}

/** A sweep as the queue starts one: mint the basket revision, stamp the run, store one answer per tracked query. */
function sweep(at: string, answered: readonly QueryKey[]): void {
  const basket = ensureCurrentQueryBasketRevision(ctx.db, ctx.projectId, at)!
  const runId = crypto.randomUUID()
  ctx.db.run(sql`INSERT INTO runs (id, project_id, kind, status, trigger, query_basket_revision, created_at, finished_at)
    VALUES (${runId}, ${ctx.projectId}, 'answer-visibility', 'completed', 'manual', ${basket.revision}, ${at}, ${at})`)
  for (const key of answered) {
    ctx.db.run(sql`INSERT INTO query_snapshots
      (id, run_id, query_id, query_text, provider, model, citation_state, answer_mentioned, answer_text, cited_domains,
       retrieval_status, competitor_overlap, recommended_competitors, location, created_at)
      VALUES (${crypto.randomUUID()}, ${runId}, ${ctx.queryIds[key]!}, ${Q[key]}, 'openai', 'openai-model',
       'cited', 1, ${`${BRAND} answers ${Q[key]}.`}, '["northwind-clinic.example"]', 'used', '[]', '[]', NULL, ${at})`)
  }
}

async function call(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: unknown): Promise<{ status: number; body: unknown }> {
  const res = await ctx.app.inject({ method, url: `/api/v1/projects/topic-basket${url}`, ...(payload === undefined ? {} : { payload }) })
  return { status: res.statusCode, body: res.json() as unknown }
}

async function metrics(topic?: string): Promise<BrandMetricsDto> {
  const res = await call('GET', `/analytics/metrics?window=all${topic === undefined ? '' : `&topic=${encodeURIComponent(topic)}`}`)
  expect(res.status, JSON.stringify(res.body)).toBe(200)
  return res.body as BrandMetricsDto
}

const changes = (dto: BrandMetricsDto) => dto.basketChanges.map(change => ({ revision: change.revision, added: change.added, removed: change.removed }))
const TOPICS = ['Therapy', 'Urgent care', 'Unassigned'] as const

beforeEach(async () => {
  ctx = buildCtx()
  await ctx.app.ready()
  for (const key of ['therapist', 'urgent', 'physical', 'flu'] as const) track(key, '2026-05-01T00:00:00.000Z')
  expect((await call('POST', '/topics', { name: 'Therapy' })).status).toBe(201)
  expect((await call('POST', '/topics', { name: 'Urgent care' })).status).toBe(201)
  expect((await call('PUT', '/topic-assignments', { topic: 'Therapy', queries: [Q.therapist] })).status).toBe(200)
  expect((await call('PUT', '/topic-assignments', { topic: 'Urgent care', queries: [Q.urgent] })).status).toBe(200)
  sweep('2026-06-01T10:00:00.000Z', ['therapist', 'urgent', 'physical', 'flu'])
  track('massage', '2026-06-10T00:00:00.000Z')
  expect((await call('PUT', '/topic-assignments', { topic: 'Therapy', queries: [Q.massage] })).status).toBe(200)
  sweep('2026-06-15T10:00:00.000Z', ['therapist', 'massage', 'urgent', 'physical', 'flu'])
  // Both leave tracking. Massage keeps its recorded topic; flu never had one.
  expect((await call('DELETE', '/queries', { queries: [Q.massage, Q.flu] })).status).toBe(200)
})

afterEach(async () => {
  await ctx.app.close()
  fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
})

describe('a topic trend after a query leaves tracking', () => {
  it('still partitions the trend while the latest revision holds the removed queries', async () => {
    const whole = await metrics()
    // 4 answers in June 1, 5 in June 15: the removed queries' answers stay on the trend.
    expect(whole.referenceBasketRevision).toBe(2)
    expect(whole.overall.total).toBe(9)
    const parts = await Promise.all(TOPICS.map(topic => metrics(topic)))
    // Therapy: therapist x2 + massage x1. Urgent care: urgent x2. Unassigned: physical x2 + flu x2.
    expect(parts.map(part => part.overall.total)).toEqual([3, 2, 4])
    expect(parts.reduce((total, part) => total + part.overall.total, 0)).toBe(whole.overall.total)
    expect(parts.reduce((total, part) => total + part.overall.mentionedCount, 0)).toBe(whole.overall.mentionedCount)
    expect(parts.reduce((total, part) => total + part.overall.cited, 0)).toBe(whole.overall.cited)
  })

  it('places every basket change, a remove-only revision included, under the topic it belonged to', async () => {
    sweep('2026-07-01T10:00:00.000Z', ['therapist', 'urgent', 'physical'])
    const whole = await metrics()
    expect(whole.referenceBasketRevision).toBe(3)
    expect(changes(whole)).toEqual([
      { revision: 2, added: [Q.massage], removed: [] },
      { revision: 3, added: [], removed: [Q.flu, Q.massage] },
    ])
    const [therapy, urgent, unassigned] = await Promise.all(TOPICS.map(topic => metrics(topic)))
    expect(changes(therapy!)).toEqual([
      { revision: 2, added: [Q.massage], removed: [] },
      { revision: 3, added: [], removed: [Q.massage] },
    ])
    expect(changes(urgent!)).toEqual([])
    expect(changes(unassigned!)).toEqual([{ revision: 3, added: [], removed: [Q.flu] }])
    // Every key the whole read lists appears under exactly one topic.
    const keys = (dto: BrandMetricsDto, side: 'added' | 'removed') => dto.basketChanges.flatMap(change => change[side].map(key => `${change.revision}:${key}`)).sort()
    for (const side of ['added', 'removed'] as const) {
      expect([therapy!, urgent!, unassigned!].flatMap(dto => keys(dto, side)).sort()).toEqual(keys(whole, side))
    }
    // The trend itself still partitions once the removed queries leave the basket.
    const parts = [therapy!, urgent!, unassigned!].map(dto => dto.overall.total)
    expect(parts).toEqual([3, 3, 3])
    expect(parts.reduce((total, part) => total + part, 0)).toBe(whole.overall.total)
  })

  it('keeps a removed query in its recorded topic: re-adding it rejoins, deleting the topic returns it to Unassigned', async () => {
    sweep('2026-07-01T10:00:00.000Z', ['therapist', 'urgent', 'physical'])
    // A topic write takes tracked queries only, so the recorded topic stays as it was.
    expect((await call('PUT', '/topic-assignments', { topic: 'Urgent care', queries: [Q.massage] })).status).toBe(400)
    // Re-added, massage is in Therapy again, and the next revision adds it there.
    track('massage', '2026-07-05T00:00:00.000Z')
    sweep('2026-07-10T10:00:00.000Z', ['therapist', 'massage', 'urgent', 'physical'])
    expect(changes(await metrics('Therapy'))).toEqual([
      { revision: 2, added: [Q.massage], removed: [] },
      { revision: 3, added: [], removed: [Q.massage] },
      { revision: 4, added: [Q.massage], removed: [] },
    ])
    // Deleting the topic returns its queries to Unassigned, history and all.
    expect((await call('DELETE', '/topics/Therapy')).status).toBe(200)
    expect(changes(await metrics('Unassigned'))).toEqual([
      { revision: 2, added: [Q.massage], removed: [] },
      { revision: 3, added: [], removed: [Q.flu, Q.massage] },
      { revision: 4, added: [Q.massage], removed: [] },
    ])
  })
})
