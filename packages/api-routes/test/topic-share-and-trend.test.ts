import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { competitors, createClient, projects, queries as queriesTable } from '@canonry/canonry-db'
import { percentOf, type BrandMetricsDto, type VisibilityStatsDto, type VisibilityStatsShareOfVoice } from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'
import { shareOfVoiceFromLandscape } from '../src/mention-share-inputs.js'
import type { LandscapeShareSource } from '../src/competitor-landscape.js'

/**
 * A topic's own figures: its brand-mention share against tracked competitors,
 * each brand's rank and share, and its trend. The answers name the brand and
 * two competitors in planned proportions, so every count below is known before
 * the route runs:
 *
 *                 Northwind  Harbor  Summit
 *   Therapy           2        3       1     (therapist, anxiety)
 *   Urgent care       1        0       2     (urgent; the branded "hours" query is in it too)
 *   Unassigned        1        0       0     (physical)
 *   whole, non-brand  4        3       3
 *
 * A probe run naming Harbor Health and the branded query's answers must stay
 * out of every non-brand figure.
 */

const BRAND = 'Northwind Clinic'
const HARBOR = 'harbor-health.example'
const SUMMIT = 'summit-care.example'
const Q = {
  therapist: 'best therapist near me',
  anxiety: 'anxiety treatment options',
  urgent: 'urgent care open now',
  physical: 'annual physical cost',
  hours: 'Northwind Clinic hours',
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
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-topic-share-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  const projectId = crypto.randomUUID()
  const now = '2026-05-01T00:00:00.000Z'
  db.insert(projects).values({
    id: projectId, name: 'topic-share', displayName: BRAND, canonicalDomain: 'northwind-clinic.example',
    country: 'US', language: 'en', providers: ['openai'], locations: [], createdAt: now, updatedAt: now,
  }).run()
  for (const [domain, alias] of [[HARBOR, 'Harbor Health'], [SUMMIT, 'Summit Care']] as const) {
    db.insert(competitors).values({ id: crypto.randomUUID(), projectId, domain, aliases: [alias], provenance: 'cli', createdAt: now }).run()
  }
  const queryIds = {} as Record<QueryKey, string>
  for (const key of Object.keys(Q) as QueryKey[]) {
    queryIds[key] = crypto.randomUUID()
    db.insert(queriesTable).values({ id: queryIds[key], projectId, query: Q[key], createdAt: now }).run()
  }
  return { app, db, tmpDir, projectId, queryIds }
}

function insertRun(createdAt: string, trigger = 'manual'): string {
  const id = crypto.randomUUID()
  ctx.db.run(sql`INSERT INTO runs (id, project_id, kind, status, trigger, created_at, finished_at)
    VALUES (${id}, ${ctx.projectId}, 'answer-visibility', 'completed', ${trigger}, ${createdAt}, ${createdAt})`)
  return id
}

/** An answer as a sweep stores it; `mentioned` follows whether the text names the brand. */
function insertAnswer(runId: string, createdAt: string, query: QueryKey, answerText: string, cited = false): void {
  const mentioned = answerText.includes(BRAND) ? 1 : 0
  ctx.db.run(sql`INSERT INTO query_snapshots
    (id, run_id, query_id, query_text, provider, model, citation_state, answer_mentioned, answer_text, cited_domains,
     retrieval_status, competitor_overlap, recommended_competitors, location, created_at)
    VALUES (${crypto.randomUUID()}, ${runId}, ${ctx.queryIds[query]}, ${Q[query]}, 'openai', 'openai-model',
     ${cited ? 'cited' : 'not-cited'}, ${mentioned}, ${answerText}, ${cited ? '["northwind-clinic.example"]' : '[]'},
     'used', '[]', '[]', NULL, ${createdAt})`)
}

function seed(): void {
  const june = '2026-06-10T10:00:00.000Z'
  const july = '2026-07-10T10:00:00.000Z'
  const r1 = insertRun(june)
  insertAnswer(r1, june, 'therapist', 'Northwind Clinic and Harbor Health both take new patients.', true)
  insertAnswer(r1, june, 'anxiety', 'Summit Care and Harbor Health run anxiety programs.')
  insertAnswer(r1, june, 'urgent', 'Summit Care is open late.')
  insertAnswer(r1, june, 'physical', 'Prices vary by plan.')
  insertAnswer(r1, june, 'hours', 'Northwind Clinic is open from 9 to 5.', true)
  const r2 = insertRun(july)
  insertAnswer(r2, july, 'therapist', 'Harbor Health has the most therapists.')
  insertAnswer(r2, july, 'anxiety', 'Northwind Clinic treats anxiety.', true)
  insertAnswer(r2, july, 'urgent', 'Try Summit Care or Northwind Clinic.')
  insertAnswer(r2, july, 'physical', 'Northwind Clinic lists its physical price.')
  insertAnswer(r2, july, 'hours', 'Northwind Clinic hours change on holidays.')
  // A probe run is an operator's test: it must move no figure.
  const probe = insertRun('2026-07-20T10:00:00.000Z', 'probe')
  insertAnswer(probe, '2026-07-20T10:00:00.000Z', 'therapist', 'Harbor Health, Harbor Health, Harbor Health.')
}

async function call(method: 'GET' | 'POST' | 'PUT', url: string, payload?: unknown): Promise<{ status: number; body: unknown }> {
  const res = await ctx.app.inject({ method, url: `/api/v1/projects/topic-share${url}`, ...(payload === undefined ? {} : { payload }) })
  return { status: res.statusCode, body: res.json() as unknown }
}

async function makeTopics(): Promise<void> {
  expect((await call('POST', '/topics', { name: 'Therapy' })).status).toBe(201)
  expect((await call('POST', '/topics', { name: 'Urgent care' })).status).toBe(201)
  expect((await call('PUT', '/topic-assignments', { topic: 'Therapy', queries: [Q.therapist, Q.anxiety] })).status).toBe(200)
  expect((await call('PUT', '/topic-assignments', { topic: 'Urgent care', queries: [Q.urgent, Q.hours] })).status).toBe(200)
}

const share = (sov: VisibilityStatsShareOfVoice | undefined) => ({
  projectMentions: sov?.projectMentions,
  competitorMentions: sov?.competitorMentions,
  percent: sov?.percent,
  projectRank: sov?.projectRank,
  perCompetitor: sov?.perCompetitor,
})

beforeEach(async () => {
  ctx = buildCtx()
  await ctx.app.ready()
  seed()
  await makeTopics()
})

afterEach(async () => {
  await ctx.app.close()
  fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
})

describe('each topic row carries its own share of voice', () => {
  it('counts every row from the same read, so the rows sum to the whole', async () => {
    const res = await call('GET', '/visibility-stats?groupBy=topic&shareOfVoice=1')
    expect(res.status).toBe(200)
    const dto = res.body as VisibilityStatsDto
    const rows = dto.byTopic!.rows
    expect(rows.map(row => row.name)).toEqual(['Therapy', 'Urgent care', 'Unassigned'])
    expect(dto.byTopic!.queryClass).toBe('non-brand')

    // Therapy: Northwind 2, Harbor 3, Summit 1 of 6 mentions.
    expect(share(rows[0]!.shareOfVoice)).toEqual({
      projectMentions: 2, competitorMentions: 4, percent: 33.333333, projectRank: 2,
      perCompetitor: [
        { domain: HARBOR, mentions: 3, share: 50, rank: 1 },
        { domain: SUMMIT, mentions: 1, share: 16.666667, rank: 3 },
      ],
    })
    // Urgent care: the branded "hours" query sits in it but its answers stay out.
    expect(rows[1]!.otherClassQueryCount).toBe(1)
    expect(share(rows[1]!.shareOfVoice)).toEqual({
      projectMentions: 1, competitorMentions: 2, percent: 33.333333, projectRank: 2,
      perCompetitor: [{ domain: SUMMIT, mentions: 2, share: 66.666667, rank: 1 }],
    })
    // Unassigned: one Northwind mention, no competitor named.
    expect(share(rows[2]!.shareOfVoice)).toEqual({
      projectMentions: 1, competitorMentions: 0, percent: 100, projectRank: 1, perCompetitor: [],
    })

    // The whole read: Northwind 4, Harbor 3, Summit 3. The tie shares rank 2.
    expect(share(dto.shareOfVoice)).toEqual({
      projectMentions: 4, competitorMentions: 6, percent: 40, projectRank: 1,
      perCompetitor: [
        { domain: HARBOR, mentions: 3, share: 30, rank: 2 },
        { domain: SUMMIT, mentions: 3, share: 30, rank: 2 },
      ],
    })
    const sum = (pick: (sov: VisibilityStatsShareOfVoice) => number) => rows.reduce((total, row) => total + pick(row.shareOfVoice!), 0)
    expect(sum(sov => sov.projectMentions)).toBe(dto.shareOfVoice!.projectMentions)
    expect(sum(sov => sov.competitorMentions)).toBe(dto.shareOfVoice!.competitorMentions)
    expect(sum(sov => sov.snapshotsWithAnswerText)).toBe(dto.shareOfVoice!.snapshotsWithAnswerText)
  })

  it('reads the same whole with or without the topic rows', async () => {
    const plain = (await call('GET', '/visibility-stats?shareOfVoice=1')).body as VisibilityStatsDto
    const byTopic = (await call('GET', '/visibility-stats?groupBy=topic&shareOfVoice=1')).body as VisibilityStatsDto
    expect(byTopic.shareOfVoice).toEqual(plain.shareOfVoice)
  })

  it('leaves the rows alone unless the read asks for share of voice', async () => {
    const dto = (await call('GET', '/visibility-stats?groupBy=topic')).body as VisibilityStatsDto
    expect(dto.byTopic!.rows.every(row => row.shareOfVoice === undefined)).toBe(true)
    expect(dto.shareOfVoice).toBeUndefined()
  })

  it('narrows the share to one topic with topic=', async () => {
    const dto = (await call('GET', '/visibility-stats?topic=therapy&shareOfVoice=1')).body as VisibilityStatsDto
    expect(dto.topic).toMatchObject({ name: 'Therapy', membership: 'current' })
    expect(share(dto.shareOfVoice)).toMatchObject({ projectMentions: 2, competitorMentions: 4, percent: 33.333333, projectRank: 2 })
  })

  it('reads the branded class on request, never pooled with non-brand', async () => {
    const dto = (await call('GET', '/visibility-stats?groupBy=topic&shareOfVoice=1&queryClass=branded')).body as VisibilityStatsDto
    const urgent = dto.byTopic!.rows.find(row => row.name === 'Urgent care')!
    expect(urgent.queryCount).toBe(1)
    expect(urgent.shareOfVoice).toMatchObject({ queryClass: 'branded', projectMentions: 2, competitorMentions: 0 })
    expect(dto.byTopic!.rows.find(row => row.name === 'Therapy')!.shareOfVoice).toMatchObject({ projectMentions: 0, competitorMentions: 0, percent: null, projectRank: null })
  })
})

describe('a topic trend from analytics/metrics', () => {
  async function metrics(query: string): Promise<BrandMetricsDto> {
    const res = await call('GET', `/analytics/metrics?window=all${query}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    return res.body as BrandMetricsDto
  }

  it('narrows every rate to the topic, and echoes it', async () => {
    const therapy = await metrics('&topic=Therapy')
    expect(therapy.topic).toMatchObject({ name: 'Therapy', membership: 'current' })
    // Therapy holds 4 answers, 2 naming Northwind and 2 citing it; the probe is out.
    expect(therapy.overall).toMatchObject({ total: 4, mentionedCount: 2, cited: 2 })
    expect(therapy.buckets.reduce((total, bucket) => total + bucket.total, 0)).toBe(4)
    const plain = await metrics('')
    expect(plain.topic).toBeUndefined()
    expect(plain.overall.total).toBe(10)
  })

  it('partitions the class: topics plus Unassigned sum to the whole', async () => {
    const whole = await metrics('&queryClass=non-brand')
    const parts = await Promise.all(['Therapy', 'Urgent%20care', 'Unassigned'].map(topic => metrics(`&queryClass=non-brand&topic=${topic}`)))
    expect(parts.map(part => part.overall.total)).toEqual([4, 2, 2])
    expect(parts.reduce((total, part) => total + part.overall.total, 0)).toBe(whole.overall.total)
    expect(parts.reduce((total, part) => total + part.overall.mentionedCount, 0)).toBe(whole.overall.mentionedCount)
    expect(parts.reduce((total, part) => total + part.overall.cited, 0)).toBe(whole.overall.cited)
  })

  it('refuses a topic that does not exist', async () => {
    const res = await call('GET', '/analytics/metrics?topic=Pediatrics')
    expect(res.status).toBe(404)
  })

  it('refuses an empty topic instead of reading the whole project', async () => {
    for (const read of ['/analytics/metrics?topic=', '/analytics/metrics?topic=%20%20', '/visibility-stats?topic=', '/visibility-stats?groupBy=topic&topic=%20']) {
      const res = await call('GET', read)
      expect(res.status, read).toBe(400)
      expect((res.body as { error: { code: string; message: string } }).error, read).toMatchObject({ code: 'VALIDATION_ERROR', message: expect.stringContaining('"topic"') })
    }
  })
})

describe('a name match sentiment judged wrong-subject', () => {
  /**
   * As the sentiment completion stores it: the namesake's answer still writes
   * the brand's name, `answer_mentioned` is false and `mention_identity` says
   * why. Every topic read must count the answer and never the mention.
   */
  function insertNamesakeAnswer(query: QueryKey): void {
    const at = '2026-08-10T10:00:00.000Z'
    const runId = insertRun(at)
    ctx.db.run(sql`INSERT INTO query_snapshots
      (id, run_id, query_id, query_text, provider, model, citation_state, answer_mentioned, mention_identity, answer_text, cited_domains,
       retrieval_status, competitor_overlap, recommended_competitors, location, created_at)
      VALUES (${crypto.randomUUID()}, ${runId}, ${ctx.queryIds[query]}, ${Q[query]}, 'openai', 'openai-model',
       'not-cited', 0, 'wrong-subject', ${`${BRAND}, a veterinary practice in another country, treats pets.`}, '[]',
       'used', '[]', '[]', NULL, ${at})`)
  }

  it('counts the answer, never the mention, in the topic row, topic= and the topic trend', async () => {
    const before = (await call('GET', '/visibility-stats?groupBy=topic&shareOfVoice=1')).body as VisibilityStatsDto
    const therapyBefore = before.byTopic!.rows.find(row => row.name === 'Therapy')!
    expect(therapyBefore).toMatchObject({ total: 4, checked: 4, mentioned: 2 })
    insertNamesakeAnswer('therapist')

    const dto = (await call('GET', '/visibility-stats?groupBy=topic&shareOfVoice=1')).body as VisibilityStatsDto
    const therapy = dto.byTopic!.rows.find(row => row.name === 'Therapy')!
    expect(therapy).toMatchObject({ total: 5, checked: 5, mentioned: 2, mentionRate: 0.4 })
    // The share frame reads the text again: the name is there, the verdict keeps it out.
    expect(share(therapy.shareOfVoice)).toEqual(share(therapyBefore.shareOfVoice))
    expect(therapy.shareOfVoice!.snapshotsWithAnswerText).toBe(therapyBefore.shareOfVoice!.snapshotsWithAnswerText + 1)
    expect(dto.shareOfVoice!.projectMentions).toBe(before.shareOfVoice!.projectMentions)

    const narrowed = (await call('GET', '/visibility-stats?topic=Therapy&shareOfVoice=1')).body as VisibilityStatsDto
    expect(narrowed.totals).toMatchObject({ total: 5, checked: 5, mentioned: 2 })
    expect(share(narrowed.shareOfVoice)).toEqual(share(therapy.shareOfVoice))

    const trend = (await call('GET', '/analytics/metrics?window=all&topic=Therapy')).body as BrandMetricsDto
    expect(trend.overall).toMatchObject({ total: 5, mentionedCount: 2, cited: 2 })
  })
})

describe('rank and share from one landscape count', () => {
  const source = (project: number, competitorsMentions: number[], percent: number | null = 1): LandscapeShareSource => {
    const credits = project + competitorsMentions.reduce((total, mentions) => total + mentions, 0)
    return {
      basis: 'tracked', availability: 'measured', reason: null, scope: { kind: 'project' },
      project: { shareOfVoice: percent === null ? null : percentOf(project, credits), mentionCount: project },
      evidence: { mentionCredits: credits, answeredResults: 20 },
      comparison: competitorsMentions.map((mentions, index) => ({ domain: `c${index}.example`, mentions })),
    }
  }

  it('ranks by competition order: equal mentions share a rank and the next one skips', () => {
    const sov = shareOfVoiceFromLandscape(source(5, [9, 5, 2, 0]), 'non-brand')
    expect(sov.projectRank).toBe(2)
    expect(sov.perCompetitor.map(c => [c.domain, c.rank])).toEqual([['c0.example', 1], ['c1.example', 2], ['c2.example', 4]])
    // A competitor with no mention is not listed but still in the frame.
    expect(sov.competitorCount).toBe(4)
  })

  it('gives shares that sum to 100 with the project', () => {
    const sov = shareOfVoiceFromLandscape(source(2, [3, 1]), 'non-brand')
    expect(sov.percent).toBe(33.333333)
    expect(sov.perCompetitor.map(c => c.share)).toEqual([50, 16.666667])
    expect(sov.percent! + sov.perCompetitor.reduce((total, c) => total + c.share!, 0)).toBeCloseTo(100, 5)
  })

  it('leaves rank and share null whenever percent is', () => {
    const sov = shareOfVoiceFromLandscape(source(2, [3], null), 'pooled')
    expect(sov.percent).toBeNull()
    expect(sov.projectRank).toBeNull()
    expect(sov.perCompetitor).toEqual([{ domain: 'c0.example', mentions: 3, share: null, rank: null }])
  })
})
