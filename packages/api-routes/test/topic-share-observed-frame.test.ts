import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, domainClassifications, projects, queries as queriesTable } from '@canonry/canonry-db'
import type { VisibilityStatsDto, VisibilityStatsShareOfVoice } from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'

/**
 * Topic share of voice when the project tracks no competitor, so the frame is
 * the OBSERVED one: discovery's direct competitors, each published only when it
 * is named in at least 3 answers, and only when 3 of them clear that floor.
 *
 * The floor belongs to the whole read. Harbor Health is named in 2 Therapy
 * answers and 2 Urgent care answers: 4 in the whole read, so it is in the
 * frame, but 2 in either topic. Counting each topic with its own floor dropped
 * it from both, so the topics no longer summed to the whole and each topic
 * compared against a different set of competitors.
 *
 *                 Northwind  Harbor  Summit  Lakeside
 *   Therapy           1        2       3        0     (therapist, anxiety)
 *   Urgent care       1        2       0        3     (urgent, walk-in)
 *   Unassigned        1        0       0        0     (physical)
 *   whole, non-brand  3        4       3        3
 */

const BRAND = 'Northwind Clinic'
const HARBOR = 'harbor-health.example'
const SUMMIT = 'summit-care.example'
const LAKESIDE = 'lakeside-medical.example'
const Q = {
  therapist: 'best therapist near me',
  anxiety: 'anxiety treatment options',
  urgent: 'urgent care open now',
  walkIn: 'walk in clinic nearby',
  physical: 'annual physical cost',
} as const
type QueryKey = keyof typeof Q

interface Ctx {
  app: ReturnType<typeof Fastify>
  db: ReturnType<typeof createClient>
  tmpDir: string
  projectId: string
  queryIds: Record<QueryKey, string>
}
let ctx: Ctx

function buildCtx(): Ctx {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-topic-observed-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  const projectId = crypto.randomUUID()
  const now = '2026-05-01T00:00:00.000Z'
  db.insert(projects).values({
    id: projectId, name: 'topic-observed', displayName: BRAND, canonicalDomain: 'northwind-clinic.example',
    country: 'US', language: 'en', providers: ['openai'], locations: [], createdAt: now, updatedAt: now,
  }).run()
  // No tracked competitor: discovery's direct competitors are the frame.
  for (const domain of [HARBOR, SUMMIT, LAKESIDE]) {
    db.insert(domainClassifications).values({
      id: crypto.randomUUID(), projectId, domain, competitorType: 'direct-competitor', hits: 3, updatedAt: now,
    }).run()
  }
  const queryIds = {} as Record<QueryKey, string>
  for (const key of Object.keys(Q) as QueryKey[]) {
    queryIds[key] = crypto.randomUUID()
    db.insert(queriesTable).values({ id: queryIds[key], projectId, query: Q[key], createdAt: now }).run()
  }
  return { app, db, tmpDir, projectId, queryIds }
}

function insertRun(createdAt: string): string {
  const id = crypto.randomUUID()
  ctx.db.run(sql`INSERT INTO runs (id, project_id, kind, status, trigger, created_at, finished_at)
    VALUES (${id}, ${ctx.projectId}, 'answer-visibility', 'completed', 'manual', ${createdAt}, ${createdAt})`)
  return id
}

function insertAnswer(runId: string, createdAt: string, query: QueryKey, answerText: string): void {
  const mentioned = answerText.includes(BRAND) ? 1 : 0
  ctx.db.run(sql`INSERT INTO query_snapshots
    (id, run_id, query_id, query_text, provider, model, citation_state, answer_mentioned, answer_text, cited_domains,
     retrieval_status, competitor_overlap, recommended_competitors, location, created_at)
    VALUES (${crypto.randomUUID()}, ${runId}, ${ctx.queryIds[query]}, ${Q[query]}, 'openai', 'openai-model',
     'not-cited', ${mentioned}, ${answerText}, '[]', 'used', '[]', '[]', NULL, ${createdAt})`)
}

function seed(): void {
  const june = '2026-06-10T10:00:00.000Z'
  const july = '2026-07-10T10:00:00.000Z'
  const r1 = insertRun(june)
  insertAnswer(r1, june, 'therapist', 'Harbor Health and Summit Care both take new patients.')
  insertAnswer(r1, june, 'anxiety', 'Summit Care runs anxiety programs.')
  insertAnswer(r1, june, 'urgent', 'Harbor Health and Lakeside Medical are open late.')
  insertAnswer(r1, june, 'walkIn', 'Lakeside Medical takes walk-ins.')
  insertAnswer(r1, june, 'physical', 'Prices vary by plan.')
  const r2 = insertRun(july)
  insertAnswer(r2, july, 'therapist', 'Northwind Clinic has therapists.')
  insertAnswer(r2, july, 'anxiety', 'Harbor Health and Summit Care treat anxiety.')
  insertAnswer(r2, july, 'urgent', 'Try Lakeside Medical or Northwind Clinic.')
  insertAnswer(r2, july, 'walkIn', 'Harbor Health takes walk-ins.')
  insertAnswer(r2, july, 'physical', 'Northwind Clinic lists its physical price.')
}

async function call(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown): Promise<{ status: number; body: unknown }> {
  const res = await ctx.app.inject({ method, url: `/api/v1/projects/topic-observed${url}`, ...(payload === undefined ? {} : { payload }) })
  return { status: res.statusCode, body: res.json() as unknown }
}

const frame = (sov: VisibilityStatsShareOfVoice | undefined) => ({
  basis: sov?.basis,
  availability: sov?.availability,
  reason: sov?.reason,
  competitorCount: sov?.competitorCount,
})
const counts = (sov: VisibilityStatsShareOfVoice | undefined) => ({
  projectMentions: sov?.projectMentions,
  competitorMentions: sov?.competitorMentions,
  snapshotsWithAnswerText: sov?.snapshotsWithAnswerText,
  percent: sov?.percent,
  projectRank: sov?.projectRank,
  perCompetitor: sov?.perCompetitor,
})

beforeEach(async () => {
  ctx = buildCtx()
  await ctx.app.ready()
  seed()
  expect((await call('POST', '/topics', { name: 'Therapy' })).status).toBe(201)
  expect((await call('POST', '/topics', { name: 'Urgent care' })).status).toBe(201)
  expect((await call('PUT', '/topic-assignments', { topic: 'Therapy', queries: [Q.therapist, Q.anxiety] })).status).toBe(200)
  expect((await call('PUT', '/topic-assignments', { topic: 'Urgent care', queries: [Q.urgent, Q.walkIn] })).status).toBe(200)
})

afterEach(async () => {
  await ctx.app.close()
  fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
})

describe('topic share of voice against observed competitors', () => {
  it('measures the whole read against the three observed competitors', async () => {
    const dto = (await call('GET', '/visibility-stats?shareOfVoice=1')).body as VisibilityStatsDto
    expect(frame(dto.shareOfVoice)).toEqual({ basis: 'observed', availability: 'measured', reason: null, competitorCount: 3 })
    // 3 of 13 brand mentions: Northwind 3, Harbor 4, Summit 3, Lakeside 3.
    expect(counts(dto.shareOfVoice)).toEqual({
      projectMentions: 3, competitorMentions: 10, snapshotsWithAnswerText: 10, percent: 23.076923, projectRank: 2,
      perCompetitor: [
        { domain: HARBOR, mentions: 4, share: 30.769231, rank: 1 },
        { domain: LAKESIDE, mentions: 3, share: 23.076923, rank: 2 },
        { domain: SUMMIT, mentions: 3, share: 23.076923, rank: 2 },
      ],
    })
  })

  it('counts every topic against the whole read\'s competitors, so the topics sum to the whole', async () => {
    const res = await call('GET', '/visibility-stats?groupBy=topic&shareOfVoice=1')
    expect(res.status).toBe(200)
    const dto = res.body as VisibilityStatsDto
    const rows = dto.byTopic!.rows
    expect(rows.map(row => row.name)).toEqual(['Therapy', 'Urgent care', 'Unassigned'])

    // One frame for every row: the whole read's three observed competitors.
    for (const row of rows) {
      expect(frame(row.shareOfVoice), row.name).toEqual({ basis: 'observed', availability: 'measured', reason: null, competitorCount: 3 })
    }
    // Therapy: Northwind 1, Harbor 2, Summit 3 of 6 mentions.
    expect(counts(rows[0]!.shareOfVoice)).toEqual({
      projectMentions: 1, competitorMentions: 5, snapshotsWithAnswerText: 4, percent: 16.666667, projectRank: 3,
      perCompetitor: [
        { domain: SUMMIT, mentions: 3, share: 50, rank: 1 },
        { domain: HARBOR, mentions: 2, share: 33.333333, rank: 2 },
      ],
    })
    // Urgent care: Northwind 1, Harbor 2, Lakeside 3 of 6 mentions.
    expect(counts(rows[1]!.shareOfVoice)).toEqual({
      projectMentions: 1, competitorMentions: 5, snapshotsWithAnswerText: 4, percent: 16.666667, projectRank: 3,
      perCompetitor: [
        { domain: LAKESIDE, mentions: 3, share: 50, rank: 1 },
        { domain: HARBOR, mentions: 2, share: 33.333333, rank: 2 },
      ],
    })
    // Unassigned: one Northwind mention, no competitor named.
    expect(counts(rows[2]!.shareOfVoice)).toEqual({
      projectMentions: 1, competitorMentions: 0, snapshotsWithAnswerText: 2, percent: 100, projectRank: 1, perCompetitor: [],
    })

    const sum = (pick: (sov: VisibilityStatsShareOfVoice) => number) => rows.reduce((total, row) => total + pick(row.shareOfVoice!), 0)
    expect([sum(sov => sov.projectMentions), sum(sov => sov.competitorMentions), sum(sov => sov.snapshotsWithAnswerText)]).toEqual([3, 10, 10])
    expect([dto.shareOfVoice!.projectMentions, dto.shareOfVoice!.competitorMentions, dto.shareOfVoice!.snapshotsWithAnswerText]).toEqual([3, 10, 10])
    // Harbor's 4 whole-read mentions are its 2 + 2 topic mentions.
    const harbor = (sov: VisibilityStatsShareOfVoice | undefined) => sov?.perCompetitor.find(row => row.domain === HARBOR)?.mentions ?? 0
    expect(rows.map(row => harbor(row.shareOfVoice))).toEqual([2, 2, 0])
    expect(harbor(dto.shareOfVoice)).toBe(4)
  })

  it('narrows to one topic with topic= and reads the same figures as that topic\'s row', async () => {
    const byTopic = (await call('GET', '/visibility-stats?groupBy=topic&shareOfVoice=1')).body as VisibilityStatsDto
    for (const [topic, index] of [['Therapy', 0], ['Urgent%20care', 1], ['Unassigned', 2]] as const) {
      const narrowed = (await call('GET', `/visibility-stats?topic=${topic}&shareOfVoice=1`)).body as VisibilityStatsDto
      // The whole read's frame, not one picked from this topic's answers alone.
      expect(frame(narrowed.shareOfVoice), topic).toEqual({ basis: 'observed', availability: 'measured', reason: null, competitorCount: 3 })
      expect(narrowed.shareOfVoice, topic).toEqual(byTopic.byTopic!.rows[index]!.shareOfVoice)
      const narrowedRows = (await call('GET', `/visibility-stats?groupBy=topic&topic=${topic}&shareOfVoice=1`)).body as VisibilityStatsDto
      expect(narrowedRows.byTopic!.rows.map(row => row.shareOfVoice), topic).toEqual([byTopic.byTopic!.rows[index]!.shareOfVoice])
      expect(narrowedRows.shareOfVoice, topic).toEqual(byTopic.byTopic!.rows[index]!.shareOfVoice)
    }
  })
})
