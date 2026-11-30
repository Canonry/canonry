import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { competitors, createClient, migrate, projects, queries as queriesTable, runs, querySnapshots } from '@canonry/canonry-db'
import type { VisibilityStatsDto } from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'
import { computeVisibilityStats, type VisibilityStatsSnapshotInput } from '../src/visibility-stats.js'

// ============================================================================
// Pure calculation — computeVisibilityStats
// ============================================================================

const Q = [
  { id: 'q1', query: 'best AEO platform' },
  { id: 'q2', query: 'how to optimize for AI search' },
]

function snap(over: Partial<VisibilityStatsSnapshotInput>): VisibilityStatsSnapshotInput {
  return {
    queryId: 'q1',
    queryText: 'best AEO platform',
    provider: 'openai',
    citationState: 'not-cited',
    answerMentioned: null,
    createdAt: '2026-06-01T00:00:00.000Z',
    ...over,
  }
}

describe('computeVisibilityStats (pure)', () => {
  it('counts mentioned only when answerMentioned === true; null is excluded from checked, false is checked-not-mentioned', () => {
    const snapshots = [
      snap({ answerMentioned: true }),
      snap({ answerMentioned: false }),
      snap({ answerMentioned: null }),
    ]
    const { totals, queries } = computeVisibilityStats({ queries: Q, snapshots, groupBy: null })
    // total counts every snapshot; checked excludes the null; mentioned counts only true.
    expect(totals.total).toBe(3)
    expect(totals.checked).toBe(2) // true + false, NOT the null
    expect(totals.mentioned).toBe(1) // only the true
    // mentionRate is over checked (2), NOT total (3): 1/2 = 0.5
    expect(totals.mentionRate).toBe(0.5)
    expect(queries).toHaveLength(1)
    expect(queries[0]!.checked).toBe(2)
    expect(queries[0]!.mentioned).toBe(1)
    expect(queries[0]!.mentionRate).toBe(0.5)
  })

  it('keeps mention (answer text) and cited (source list) independent', () => {
    const snapshots = [
      snap({ citationState: 'cited', answerMentioned: false }), // cited, not mentioned
      snap({ citationState: 'not-cited', answerMentioned: true }), // mentioned, not cited
      snap({ citationState: 'cited', answerMentioned: true }), // both
      snap({ citationState: 'not-cited', answerMentioned: false }), // neither
    ]
    const { totals } = computeVisibilityStats({ queries: Q, snapshots, groupBy: null })
    expect(totals.total).toBe(4)
    expect(totals.checked).toBe(4)
    expect(totals.cited).toBe(2) // independent of mention
    expect(totals.mentioned).toBe(2) // independent of citation
    expect(totals.citedRate).toBe(0.5) // cited / total
    expect(totals.mentionRate).toBe(0.5) // mentioned / checked
  })

  it('citedRate uses total as the denominator (citation is always checked)', () => {
    // 1 cited of 4 total, but only 2 checked for mention.
    const snapshots = [
      snap({ citationState: 'cited', answerMentioned: null }),
      snap({ citationState: 'not-cited', answerMentioned: null }),
      snap({ citationState: 'not-cited', answerMentioned: true }),
      snap({ citationState: 'not-cited', answerMentioned: false }),
    ]
    const { totals } = computeVisibilityStats({ queries: Q, snapshots, groupBy: null })
    expect(totals.cited).toBe(1)
    expect(totals.total).toBe(4)
    expect(totals.citedRate).toBe(0.25) // 1/4 — denominator is total, not checked
    expect(totals.checked).toBe(2)
    expect(totals.mentionRate).toBe(0.5) // 1/2
  })

  it('excludes answers written without retrieval from the cited rate and reports them (#1161)', () => {
    const snapshots = [
      snap({ citationState: 'cited', answerMentioned: true, retrievalStatus: 'used' }),
      snap({ citationState: 'not-cited', answerMentioned: false, retrievalStatus: 'used' }),
      snap({ citationState: 'not-cited', answerMentioned: true, retrievalStatus: 'not-used' }),
      snap({ citationState: 'not-cited', answerMentioned: false, retrievalStatus: 'unknown' }),
    ]
    const { totals } = computeVisibilityStats({ queries: Q, snapshots, groupBy: null })
    // The not-used answer cites nothing by construction, so it leaves the
    // cited numerator AND denominator rather than counting as a searched miss.
    expect(totals.total).toBe(4)
    expect(totals.cited).toBe(1)
    expect(totals.citedRate).toBe(0.33333333) // 1/3 at wire precision, not 1/4
    expect(totals.excludedNoRetrieval).toBe(1)
    // Both rates use the three eligible observations.
    expect(totals.checked).toBe(3)
    expect(totals.mentioned).toBe(1)
    expect(totals.mentionRate).toBe(0.33333333)
  })

  it('returns null rates when every snapshot skipped retrieval (#1161)', () => {
    const snapshots = [
      snap({ citationState: 'not-cited', answerMentioned: true, retrievalStatus: 'not-used' }),
      snap({ citationState: 'not-cited', answerMentioned: false, retrievalStatus: 'not-used' }),
    ]
    const { totals } = computeVisibilityStats({ queries: Q, snapshots, groupBy: null })
    expect(totals.total).toBe(2)
    expect(totals.citedRate).toBeNull()
    expect(totals.excludedNoRetrieval).toBe(2)
    expect(totals.checked).toBe(0)
    expect(totals.mentionRate).toBeNull()
  })

  it('groupBy=provider reports the excluded count per provider and sums to the pooled count (#1161)', () => {
    const snapshots = [
      snap({ provider: 'openai', citationState: 'cited', answerMentioned: true, retrievalStatus: 'used' }),
      snap({ provider: 'openai', citationState: 'not-cited', answerMentioned: false, retrievalStatus: 'not-used' }),
      snap({ provider: 'gemini', citationState: 'not-cited', answerMentioned: true, retrievalStatus: 'not-used' }),
    ]
    const { totals, byProvider } = computeVisibilityStats({ queries: Q, snapshots, groupBy: 'provider' })
    expect(totals.total).toBe(3)
    expect(totals.excludedNoRetrieval).toBe(2)
    const sum = (key: 'total' | 'excludedNoRetrieval') => byProvider!.reduce((acc, p) => acc + (p[key] ?? 0), 0)
    expect(sum('total')).toBe(totals.total)
    expect(sum('excludedNoRetrieval')).toBe(totals.excludedNoRetrieval)
    const openai = byProvider!.find((p) => p.provider === 'openai')!
    expect(openai).toMatchObject({ total: 2, cited: 1, excludedNoRetrieval: 1 })
    expect(openai.citedRate).toBe(1)
    const gemini = byProvider!.find((p) => p.provider === 'gemini')!
    expect(gemini).toMatchObject({ total: 1, cited: 0, excludedNoRetrieval: 1 })
    expect(gemini.citedRate).toBeNull()
  })

  it('leaves answers from an engine without sources out of the cited denominator, never the mention one', () => {
    const snapshots = [
      snap({ provider: 'openai', citationState: 'cited', answerMentioned: true }),
      snap({ provider: 'openai', citationState: 'not-cited', answerMentioned: false }),
      // A local model's answers, stored since this release and before it.
      snap({ provider: 'local', citationState: 'not-measured', retrievalStatus: 'not-applicable', answerMentioned: true }),
      snap({ provider: 'local', citationState: 'not-cited', retrievalStatus: 'not-applicable', answerMentioned: false }),
    ]
    const { totals, byProvider } = computeVisibilityStats({ queries: Q, snapshots, groupBy: 'provider' })
    // 1 cited of the 2 answers that could cite; the mention reads all 4.
    expect(totals).toEqual({ total: 4, citationNotMeasured: 2, checked: 4, mentioned: 2, cited: 1, mentionRate: 0.5, citedRate: 0.5 })
    // The local engine measured no citation at all: its rate is undefined, not 0%.
    expect(byProvider!.map(({ firstObserved: _first, lastObserved: _last, ...counts }) => counts)).toEqual([
      { provider: 'local', total: 2, citationNotMeasured: 2, checked: 2, mentioned: 1, cited: 0, mentionRate: 0.5, citedRate: null },
      { provider: 'openai', total: 2, citationNotMeasured: 0, checked: 2, mentioned: 1, cited: 1, mentionRate: 0.5, citedRate: 0.5 },
    ])
  })

  it('returns null rates when the denominator is zero (rate undefined over no samples)', () => {
    // All unchecked → checked = 0 → mentionRate null. No snapshots at all → all null.
    const allNull = computeVisibilityStats({
      queries: Q,
      snapshots: [snap({ answerMentioned: null }), snap({ answerMentioned: null })],
      groupBy: null,
    })
    expect(allNull.totals.checked).toBe(0)
    expect(allNull.totals.mentionRate).toBeNull()
    expect(allNull.totals.citedRate).toBe(0) // total=2, cited=0 → 0, not null

    const empty = computeVisibilityStats({ queries: Q, snapshots: [], groupBy: null })
    expect(empty.totals.total).toBe(0)
    expect(empty.totals.mentionRate).toBeNull()
    expect(empty.totals.citedRate).toBeNull()
    expect(empty.queries).toHaveLength(0)
  })

  it('groupBy=provider returns per-provider counts that sum to the pooled counts', () => {
    const snapshots = [
      snap({ provider: 'openai', citationState: 'cited', answerMentioned: true }),
      snap({ provider: 'openai', citationState: 'not-cited', answerMentioned: false }),
      snap({ provider: 'gemini', citationState: 'cited', answerMentioned: true }),
      snap({ provider: 'gemini', citationState: 'cited', answerMentioned: null }),
    ]
    const { totals, byProvider, queries } = computeVisibilityStats({ queries: Q, snapshots, groupBy: 'provider' })
    expect(byProvider).toBeDefined()
    // sorted alphabetically: gemini, openai
    expect(byProvider!.map((p) => p.provider)).toEqual(['gemini', 'openai'])

    const sum = (key: 'total' | 'checked' | 'mentioned' | 'cited') =>
      byProvider!.reduce((acc, p) => acc + p[key], 0)
    expect(sum('total')).toBe(totals.total)
    expect(sum('checked')).toBe(totals.checked)
    expect(sum('mentioned')).toBe(totals.mentioned)
    expect(sum('cited')).toBe(totals.cited)

    // per-query providers also sum to the query's pooled counts
    const qEntry = queries[0]!
    expect(qEntry.providers).toBeDefined()
    expect(qEntry.providers!.reduce((a, p) => a + p.cited, 0)).toBe(qEntry.cited)
    expect(qEntry.providers!.reduce((a, p) => a + p.mentioned, 0)).toBe(qEntry.mentioned)

    // gemini: 2 total, 1 checked (the null excluded), 1 mentioned, 2 cited
    const gemini = byProvider!.find((p) => p.provider === 'gemini')!
    expect(gemini).toMatchObject({ total: 2, checked: 1, mentioned: 1, cited: 2 })
    expect(gemini.mentionRate).toBe(1) // 1/1
    expect(gemini.citedRate).toBe(1) // 2/2
  })

  it('attributes snapshots by queryText when queryId is null (post query-replace)', () => {
    const snapshots = [
      snap({ queryId: null, queryText: 'best AEO platform', answerMentioned: true }),
      snap({ queryId: 'q2', queryText: 'how to optimize for AI search', citationState: 'cited' }),
    ]
    const { queries } = computeVisibilityStats({ queries: Q, snapshots, groupBy: null })
    const byText = new Map(queries.map((q) => [q.query, q]))
    expect(byText.get('best AEO platform')!.queryId).toBe('q1') // recovered via text
    expect(byText.get('best AEO platform')!.mentioned).toBe(1)
    expect(byText.get('how to optimize for AI search')!.cited).toBe(1)
  })

  it('drops snapshots that cannot be attributed to any current query', () => {
    const snapshots = [
      snap({ queryId: null, queryText: 'a query that was removed' }),
      snap({ queryId: 'q1', queryText: 'best AEO platform', answerMentioned: true }),
    ]
    const { totals, queries } = computeVisibilityStats({ queries: Q, snapshots, groupBy: null })
    expect(queries).toHaveLength(1) // only the attributable one
    expect(totals.total).toBe(1)
    expect(totals.mentioned).toBe(1)
  })

  it('tracks firstObserved / lastObserved per query and provider', () => {
    const snapshots = [
      snap({ createdAt: '2026-06-03T00:00:00.000Z' }),
      snap({ createdAt: '2026-06-01T00:00:00.000Z' }),
      snap({ createdAt: '2026-06-05T00:00:00.000Z' }),
    ]
    const { queries } = computeVisibilityStats({ queries: Q, snapshots, groupBy: 'provider' })
    expect(queries[0]!.firstObserved).toBe('2026-06-01T00:00:00.000Z')
    expect(queries[0]!.lastObserved).toBe('2026-06-05T00:00:00.000Z')
    expect(queries[0]!.providers![0]!.firstObserved).toBe('2026-06-01T00:00:00.000Z')
    expect(queries[0]!.providers![0]!.lastObserved).toBe('2026-06-05T00:00:00.000Z')
  })

  it('omits provider breakdowns when groupBy is null', () => {
    const { byProvider, queries } = computeVisibilityStats({
      queries: Q,
      snapshots: [snap({ answerMentioned: true })],
      groupBy: null,
    })
    expect(byProvider).toBeUndefined()
    expect(queries[0]!.providers).toBeUndefined()
  })

  it('prefers queryId over queryText when both resolve (fallback ordering)', () => {
    // queryId points at q1 while the denormalized text matches q2 — id wins.
    const snapshots = [
      snap({ queryId: 'q1', queryText: 'how to optimize for AI search', answerMentioned: true }),
    ]
    const { queries } = computeVisibilityStats({ queries: Q, snapshots, groupBy: null })
    expect(queries).toHaveLength(1)
    expect(queries[0]!.queryId).toBe('q1')
    expect(queries[0]!.query).toBe('best AEO platform') // q1's text, not the snapshot's stale text
  })

  it('groupBy=provider with no snapshots returns an empty (defined) breakdown', () => {
    const { byProvider, queries } = computeVisibilityStats({ queries: Q, snapshots: [], groupBy: 'provider' })
    expect(byProvider).toEqual([]) // defined-but-empty, not undefined
    expect(queries).toEqual([])
  })

  it('splits totals by query class and tags each query, when classes are given', () => {
    const queries = [...Q, { id: 'q3', query: 'Acme reviews' }]
    const queryClasses = new Map([['q1', 'non-brand' as const], ['q3', 'branded' as const], ['q2', null]])
    const stats = computeVisibilityStats({
      queries,
      groupBy: null,
      queryClasses,
      snapshots: [
        snap({ queryId: 'q1', answerMentioned: false }),
        snap({ queryId: 'q1', answerMentioned: true, citationState: 'cited' }),
        snap({ queryId: 'q3', queryText: 'Acme reviews', answerMentioned: true, citationState: 'cited' }),
        snap({ queryId: 'q2', queryText: 'how to optimize for AI search', answerMentioned: null }),
      ],
    })
    expect(stats.byQueryClass).toEqual({
      nonBrand: { total: 2, citationNotMeasured: 0, checked: 2, mentioned: 1, cited: 1, mentionRate: 0.5, citedRate: 0.5 },
      branded: { total: 1, citationNotMeasured: 0, checked: 1, mentioned: 1, cited: 1, mentionRate: 1, citedRate: 1 },
      unclassified: { total: 1, citationNotMeasured: 0, checked: 0, mentioned: 0, cited: 0, mentionRate: null, citedRate: 0 },
    })
    // The split adds back up to the pooled totals.
    expect(stats.totals).toMatchObject({ total: 4, checked: 3, mentioned: 2, cited: 2 })
    expect(Object.fromEntries(stats.queries.map((q) => [q.queryId, q.queryClass]))).toEqual({ q1: 'non-brand', q2: null, q3: 'branded' })
  })

  it('leaves the split out when no classes are given', () => {
    const stats = computeVisibilityStats({ queries: Q, groupBy: null, snapshots: [snap({})] })
    expect(stats.byQueryClass).toBeUndefined()
    expect(stats.queries[0]).not.toHaveProperty('queryClass')
  })

  it('rounds rates to the fraction wire precision', () => {
    // 1 of 3 checked → 0.33333… → 0.33333333; 2 of 3 cited → 0.66666… → 0.66666667.
    const snapshots = [
      snap({ citationState: 'cited', answerMentioned: true }),
      snap({ citationState: 'cited', answerMentioned: false }),
      snap({ citationState: 'not-cited', answerMentioned: false }),
    ]
    const { totals } = computeVisibilityStats({ queries: Q, snapshots, groupBy: null })
    expect(totals.mentionRate).toBe(0.33333333) // 1/3
    expect(totals.citedRate).toBe(0.66666667) // 2/3
  })
})

// ============================================================================
// Route integration — GET /projects/:name/visibility-stats
// ============================================================================

interface Ctx {
  app: ReturnType<typeof Fastify>
  db: ReturnType<typeof createClient>
  tmpDir: string
  projectId: string
  q1: string
  q2: string
}

function iso(daysAgo: number): string {
  return new Date(Date.UTC(2026, 5, 10) - daysAgo * 86_400_000).toISOString()
}

let ctx: Ctx

function seedRun(opts: {
  createdAt: string
  kind?: string
  trigger?: string
  status?: string
  snapshots: Array<{
    queryId: string | null
    queryText: string
    provider: string
    cited: boolean
    mentioned: boolean | null
    answerText?: string | null
    retrievalStatus?: 'used' | 'not-used' | 'unknown' | 'not-applicable' | null
    /** Store the answer as an engine without sources does (`retrieval_status = 'not-applicable'`). */
    noSources?: { citationState: 'not-cited' | 'not-measured' }
  }>
}): string {
  const runId = crypto.randomUUID()
  ctx.db
    .insert(runs)
    .values({
      id: runId,
      projectId: ctx.projectId,
      kind: opts.kind ?? 'answer-visibility',
      status: opts.status ?? 'completed',
      trigger: opts.trigger ?? 'manual',
      createdAt: opts.createdAt,
      finishedAt: opts.createdAt,
    })
    .run()
  for (const s of opts.snapshots) {
    ctx.db
      .insert(querySnapshots)
      .values({
        id: crypto.randomUUID(),
        runId,
        queryId: s.queryId,
        queryText: s.queryText,
        provider: s.provider,
        citationState: s.noSources?.citationState ?? (s.cited ? 'cited' : 'not-cited'),
        answerMentioned: s.mentioned,
        answerText: s.answerText ?? null,
        retrievalStatus: s.noSources ? 'not-applicable' : s.retrievalStatus ?? null,
        citedDomains: [],
        competitorOverlap: [],
        recommendedCompetitors: [],
        createdAt: opts.createdAt,
      })
      .run()
  }
  return runId
}

function buildCtx(): Ctx {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-vis-stats-'))
  const db = createClient(path.join(tmpDir, 'test.db'))
  migrate(db)
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })

  const projectId = crypto.randomUUID()
  db.insert(projects)
    .values({
      id: projectId,
      name: 'vis-stats',
      displayName: 'Vis Stats',
      canonicalDomain: 'brand.example.com',
      country: 'US',
      language: 'en',
      providers: ['openai', 'gemini'],
      locations: [],
      createdAt: iso(30),
      updatedAt: iso(30),
    })
    .run()

  const q1 = crypto.randomUUID()
  const q2 = crypto.randomUUID()
  db.insert(queriesTable).values({ id: q1, projectId, query: 'best AEO platform', createdAt: iso(30) }).run()
  db.insert(queriesTable).values({ id: q2, projectId, query: 'AI search optimization', createdAt: iso(30) }).run()

  return { app, db, tmpDir, projectId, q1, q2 }
}

async function getStats(qs = ''): Promise<{ status: number; body: VisibilityStatsDto & { error?: unknown } }> {
  const res = await ctx.app.inject({ method: 'GET', url: `/api/v1/projects/vis-stats/visibility-stats${qs}` })
  return { status: res.statusCode, body: res.json() }
}

describe('GET /projects/:name/visibility-stats', () => {
  beforeEach(() => {
    ctx = buildCtx()
  })
  afterEach(async () => {
    await ctx.app.close()
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
  })

  it('aggregates across multiple runs into a per-query sample', async () => {
    seedRun({
      createdAt: iso(5),
      snapshots: [
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: true, mentioned: true },
      ],
    })
    seedRun({
      createdAt: iso(3),
      snapshots: [
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: false },
      ],
    })
    const { status, body } = await getStats()
    expect(status).toBe(200)
    expect(body.project).toBe('vis-stats')
    expect(body.window.runCount).toBe(2)
    expect(body.groupBy).toBeUndefined() // omitted (not null) when no breakdown requested
    const q = body.queries.find((x) => x.query === 'best AEO platform')!
    expect(q.total).toBe(2)
    expect(q.checked).toBe(2)
    expect(q.cited).toBe(1)
    expect(q.mentioned).toBe(1)
    expect(q.citedRate).toBe(0.5)
    expect(q.mentionRate).toBe(0.5)
  })

  it('excludes stored not-used answers from the cited rate through the endpoint (#1161)', async () => {
    seedRun({
      createdAt: iso(5),
      snapshots: [
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: true, mentioned: true, retrievalStatus: 'used' },
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: true, retrievalStatus: 'not-used' },
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: false, retrievalStatus: 'unknown' },
      ],
    })
    const { status, body } = await getStats()
    expect(status).toBe(200)
    // The stored not-used row leaves the cited denominator; the unknown row stays.
    expect(body.totals).toMatchObject({ total: 3, cited: 1, citedRate: 0.5, excludedNoRetrieval: 1 })
    expect(body.totals.checked).toBe(2)
    expect(body.totals.mentioned).toBe(1)
    expect(body.totals.mentionRate).toBe(0.5)
    const q = body.queries.find((x) => x.query === 'best AEO platform')!
    expect(q).toMatchObject({ total: 3, cited: 1, citedRate: 0.5, excludedNoRetrieval: 1 })
  })

  it('splits the totals by query class from the project\'s brand names, whatever queryClass asks', async () => {
    const branded = crypto.randomUUID()
    ctx.db.insert(queriesTable).values({ id: branded, projectId: ctx.projectId, query: 'Vis Stats reviews', createdAt: iso(30) }).run()
    seedRun({
      createdAt: iso(2),
      snapshots: [
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: false },
        { queryId: ctx.q2, queryText: 'AI search optimization', provider: 'openai', cited: true, mentioned: true },
        { queryId: branded, queryText: 'Vis Stats reviews', provider: 'openai', cited: true, mentioned: true },
      ],
    })
    for (const qs of ['', '?queryClass=branded']) {
      const { status, body } = await getStats(qs)
      expect(status).toBe(200)
      // queryClass scopes share of voice only: the pooled totals and the split are the same either way.
      expect(body.totals).toMatchObject({ total: 3, mentioned: 2 })
      expect(body.byQueryClass).toEqual({
        nonBrand: { total: 2, citationNotMeasured: 0, checked: 2, mentioned: 1, cited: 1, mentionRate: 0.5, citedRate: 0.5 },
        branded: { total: 1, citationNotMeasured: 0, checked: 1, mentioned: 1, cited: 1, mentionRate: 1, citedRate: 1 },
        unclassified: { total: 0, citationNotMeasured: 0, checked: 0, mentioned: 0, cited: 0, mentionRate: null, citedRate: null },
      })
      expect(body.queries.find((q) => q.query === 'Vis Stats reviews')?.queryClass).toBe('branded')
      expect(body.queries.find((q) => q.query === 'best AEO platform')?.queryClass).toBe('non-brand')
    }
  })

  it('returns an empty, well-formed payload when there are no runs', async () => {
    const { status, body } = await getStats()
    expect(status).toBe(200)
    expect(body.window.runCount).toBe(0)
    expect(body.queries).toEqual([])
    expect(body.totals).toMatchObject({ total: 0, citationNotMeasured: 0, checked: 0, mentioned: 0, cited: 0, mentionRate: null, citedRate: null })
  })

  it('filters by since/until on run createdAt', async () => {
    seedRun({ createdAt: iso(10), snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: true, mentioned: true }] })
    seedRun({ createdAt: iso(2), snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: false }] })
    // window that includes only the recent (iso(2)) run
    const { body } = await getStats(`?since=${encodeURIComponent(iso(4))}`)
    expect(body.window.runCount).toBe(1)
    expect(body.window.since).toBe(iso(4))
    const q = body.queries[0]!
    expect(q.total).toBe(1)
    expect(q.cited).toBe(0) // only the not-cited recent run
  })

  it('includes runs from the whole UTC day when until is a date-only value', async () => {
    // Mid-afternoon run: a bare-midnight `until` bound would wrongly drop it.
    seedRun({
      createdAt: '2026-06-08T15:30:00.000Z',
      snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: true, mentioned: true }],
    })
    // A date-only `until` on the SAME day must include the afternoon run.
    const included = await getStats('?until=2026-06-08')
    expect(included.body.window.runCount).toBe(1)
    expect(included.body.totals.cited).toBe(1)
    // The prior day still excludes it.
    const excluded = await getStats('?until=2026-06-07')
    expect(excluded.body.window.runCount).toBe(0)
  })

  it('treats the date-only until bound as the exact end of the UTC day', async () => {
    // Last representable instant of the day — must be included.
    seedRun({
      createdAt: '2026-06-08T23:59:59.999Z',
      snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: true, mentioned: true }],
    })
    // First instant of the next day — must be excluded.
    seedRun({
      createdAt: '2026-06-09T00:00:00.000Z',
      snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: false }],
    })
    const { body } = await getStats('?until=2026-06-08')
    expect(body.window.runCount).toBe(1)
    expect(body.totals.total).toBe(1)
    expect(body.totals.cited).toBe(1)
  })

  it('lastRuns selects the most recent N answer-visibility runs', async () => {
    seedRun({ createdAt: iso(9), snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: true, mentioned: true }] })
    seedRun({ createdAt: iso(6), snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: true, mentioned: true }] })
    seedRun({ createdAt: iso(1), snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: false }] })
    const { body } = await getStats('?lastRuns=2')
    expect(body.window.lastRuns).toBe(2)
    expect(body.window.runCount).toBe(2)
    const q = body.queries[0]!
    // last 2 runs = iso(6) cited + iso(1) not-cited → 1 of 2 cited
    expect(q.total).toBe(2)
    expect(q.cited).toBe(1)
  })

  it('lastRuns larger than the available run count returns every run', async () => {
    seedRun({ createdAt: iso(4), snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: true, mentioned: true }] })
    seedRun({ createdAt: iso(2), snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: false }] })
    const { body } = await getStats('?lastRuns=10')
    expect(body.window.lastRuns).toBe(10)
    expect(body.window.runCount).toBe(2) // only 2 exist — no overflow
    expect(body.queries[0]!.total).toBe(2)
  })

  it('groupBy=provider returns per-provider counts that sum to pooled (route level)', async () => {
    seedRun({
      createdAt: iso(2),
      snapshots: [
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: true, mentioned: true },
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'gemini', cited: false, mentioned: false },
      ],
    })
    const { body } = await getStats('?groupBy=provider')
    expect(body.groupBy).toBe('provider')
    expect(body.byProvider).toBeDefined()
    const pooledCited = body.byProvider!.reduce((a, p) => a + p.cited, 0)
    expect(pooledCited).toBe(body.totals.cited)
    expect(body.totals.cited).toBe(1)
  })

  it('groupBy=provider with no runs returns groupBy + an empty byProvider', async () => {
    const { body } = await getStats('?groupBy=provider')
    expect(body.groupBy).toBe('provider')
    expect(body.byProvider).toEqual([]) // present-but-empty, not omitted
    expect(body.queries).toEqual([])
  })

  it('excludes non-answer-visibility runs (e.g. gsc-sync) from the run set', async () => {
    seedRun({ createdAt: iso(2), kind: 'gsc-sync', snapshots: [] })
    const { body } = await getStats()
    expect(body.window.runCount).toBe(0)
  })

  it('excludes queued/failed runs (only completed/partial count)', async () => {
    seedRun({ createdAt: iso(2), status: 'failed', snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: true, mentioned: true }] })
    const { body } = await getStats()
    expect(body.window.runCount).toBe(0)
  })

  it('rejects combining lastRuns with since/until, with a descriptive message', async () => {
    const { status, body } = await getStats(`?lastRuns=2&since=${encodeURIComponent(iso(5))}`)
    expect(status).toBe(400)
    const err = body.error as { code: string; message: string }
    expect(err.code).toBe('VALIDATION_ERROR')
    expect(err.message).toMatch(/cannot be combined/i)
  })

  it('rejects invalid params with VALIDATION_ERROR + a message naming the offending param', async () => {
    const cases: Array<{ qs: string; match: RegExp }> = [
      { qs: '?groupBy=model', match: /groupBy/ },
      { qs: '?since=not-a-date', match: /since/ },
      { qs: '?until=not-a-date', match: /until/ },
      { qs: '?lastRuns=0', match: /lastRuns/ },
      { qs: '?lastRuns=-3', match: /lastRuns/ },
      { qs: '?lastRuns=2.5', match: /lastRuns/ },
      // until strictly before since (iso(2) is newer than iso(5)) → range error
      { qs: `?since=${encodeURIComponent(iso(2))}&until=${encodeURIComponent(iso(5))}`, match: /on or after/i },
    ]
    for (const { qs, match } of cases) {
      const { status, body } = await getStats(qs)
      expect(status, qs).toBe(400)
      const err = body.error as { code: string; message: string }
      expect(err.code, qs).toBe('VALIDATION_ERROR')
      expect(err.message, qs).toMatch(match)
    }
  })

  it('404s for an unknown project', async () => {
    const res = await ctx.app.inject({ method: 'GET', url: '/api/v1/projects/nope/visibility-stats' })
    expect(res.statusCode).toBe(404)
  })

  // ── Share of voice (opt-in) ──────────────────────────────────────────────

  function seedCompetitor(domain: string): void {
    ctx.db
      .insert(competitors)
      .values({ id: crypto.randomUUID(), projectId: ctx.projectId, domain, createdAt: iso(30) })
      .run()
  }

  it('shareOfVoice pools project vs competitor brand mentions across the window', async () => {
    seedCompetitor('rival.com') // brandLabelFromDomain('rival.com') = "rival"
    // Both sides scan the stored answer text against the current identities.
    seedRun({
      createdAt: iso(5),
      snapshots: [
        // project mention only
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: true, answerText: 'We recommend Vis Stats for AEO.' },
        // competitor mention only
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'gemini', cited: false, mentioned: false, answerText: 'Try rival instead.' },
        // both
        { queryId: ctx.q2, queryText: 'AI search optimization', provider: 'openai', cited: false, mentioned: true, answerText: 'Both Vis Stats and rival are options.' },
      ],
    })

    const { status, body } = await getStats('?shareOfVoice=1')
    expect(status).toBe(200)
    const sov = body.shareOfVoice
    expect(sov).toBeDefined()
    expect(sov!.projectMentions).toBe(2)
    expect(sov!.competitorMentions).toBe(2) // "rival" appears in two answers
    expect(sov!.snapshotsWithAnswerText).toBe(3)
    expect(sov!.percent).toBe(50) // 2 / (2 + 2)
    expect(sov!.perCompetitor).toEqual([{ domain: 'rival.com', mentions: 2 }])
  })

  it('shareOfVoice uses the same current-query attribution as the stats totals', async () => {
    seedCompetitor('rival.com')
    seedRun({
      createdAt: iso(5),
      snapshots: [
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: true, answerText: 'Vis Stats is the answer.' },
        // This old query row is in the same run window, but it is not part of
        // the current query basket. It must not pollute the competitive SoV
        // numerator/denominator when the stats totals drop it.
        { queryId: null, queryText: 'retired query', provider: 'openai', cited: false, mentioned: false, answerText: 'rival is the answer.' },
      ],
    })

    const { status, body } = await getStats('?shareOfVoice=1')
    expect(status).toBe(200)
    expect(body.totals.total).toBe(1)
    expect(body.shareOfVoice!.projectMentions).toBe(1)
    expect(body.shareOfVoice!.competitorMentions).toBe(0)
    expect(body.shareOfVoice!.percent).toBe(100)
  })

  it('classifies shareOfVoice from the current query text when snapshot text is stale', async () => {
    seedCompetitor('rival.com')
    const brandedQueryId = crypto.randomUUID()
    ctx.db.insert(queriesTable).values({
      id: brandedQueryId,
      projectId: ctx.projectId,
      query: 'is Vis Stats any good',
      createdAt: iso(30),
    }).run()
    seedRun({
      createdAt: iso(5),
      snapshots: [{
        queryId: brandedQueryId,
        // Stale denormalized text says non-brand; the current id says branded.
        queryText: 'best AEO platform',
        provider: 'openai',
        cited: false,
        mentioned: false,
        answerText: 'rival is the pick.',
      }],
    })

    const currentCompetitive = await getStats('?shareOfVoice=1')
    expect(currentCompetitive.body.shareOfVoice).toMatchObject({
      queryClass: 'non-brand',
      percent: null,
      projectMentions: 0,
      competitorMentions: 0,
      snapshotsWithAnswerText: 0,
    })

    const currentBranded = await getStats('?shareOfVoice=1&queryClass=branded')
    expect(currentBranded.body.shareOfVoice).toMatchObject({
      queryClass: 'branded',
      percent: 0,
      projectMentions: 0,
      competitorMentions: 1,
      snapshotsWithAnswerText: 1,
    })
  })

  it('shareOfVoice is null (not 0) when no competitors are configured', async () => {
    seedRun({
      createdAt: iso(5),
      snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: true, answerText: 'Vis Stats is great.' }],
    })
    const { body } = await getStats('?shareOfVoice=1')
    expect(body.shareOfVoice).toBeDefined()
    expect(body.shareOfVoice).toMatchObject({
      queryClass: 'non-brand',
      percent: null,
      competitorCount: 0,
      projectMentions: 1,
      competitorMentions: 0,
      snapshotsWithAnswerText: 1,
    })
  })

  it('keeps an empty classifiable window non-brand and returns null for 0/0', async () => {
    seedCompetitor('rival.com')
    const { body } = await getStats('?shareOfVoice=1')
    expect(body.shareOfVoice).toMatchObject({
      queryClass: 'non-brand',
      percent: null,
      competitorCount: 1,
      projectMentions: 0,
      competitorMentions: 0,
      snapshotsWithAnswerText: 0,
    })
  })

  it('returns null rather than 0% when a non-brand answer names nobody', async () => {
    seedCompetitor('rival.com')
    seedRun({
      createdAt: iso(5),
      snapshots: [{
        queryId: ctx.q1,
        queryText: 'best AEO platform',
        provider: 'openai',
        cited: false,
        mentioned: false,
        answerText: 'Compare fit, support, and implementation time.',
      }],
    })
    const { body } = await getStats('?shareOfVoice=1')
    expect(body.shareOfVoice).toMatchObject({
      queryClass: 'non-brand',
      percent: null,
      projectMentions: 0,
      competitorMentions: 0,
      snapshotsWithAnswerText: 1,
    })
  })

  it('shareOfVoice is omitted from the response unless requested', async () => {
    seedRun({
      createdAt: iso(5),
      snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: true, answerText: 'brand' }],
    })
    const { body } = await getStats('')
    expect(body.shareOfVoice).toBeUndefined()
  })

  it('reads stored answers without sources as not measured and leaves a probe run out', async () => {
    seedRun({
      createdAt: iso(5),
      snapshots: [
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: true, mentioned: true },
        // Stored before `not-measured` existed: not-cited with no retrieval step.
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'local', cited: false, mentioned: true, noSources: { citationState: 'not-cited' } },
      ],
    })
    // A probe never enters the figures, however its answers were stored.
    seedRun({
      createdAt: iso(4),
      trigger: 'probe',
      snapshots: [
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: false },
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'local', cited: false, mentioned: false, noSources: { citationState: 'not-measured' } },
      ],
    })
    const { status, body } = await getStats('?groupBy=provider')
    expect(status).toBe(200)
    expect(body.window.runCount).toBe(1)
    expect(body.totals).toEqual({ total: 2, citationNotMeasured: 1, checked: 2, mentioned: 2, cited: 1, mentionRate: 1, citedRate: 1 })
    expect(body.byProvider!.find(entry => entry.provider === 'local')).toMatchObject({ total: 1, citationNotMeasured: 1, cited: 0, citedRate: null, mentionRate: 1 })
  })

  it('shareOfVoice excludes probe runs', async () => {
    seedCompetitor('rival.com')
    seedRun({ createdAt: iso(5), snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: true, answerText: 'Vis Stats' }] })
    // a probe run naming only the competitor must NOT count toward SoV
    seedRun({ createdAt: iso(4), trigger: 'probe', snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: false, answerText: 'rival rival rival' }] })
    const { body } = await getStats('?shareOfVoice=1')
    expect(body.shareOfVoice!.projectMentions).toBe(1)
    expect(body.shareOfVoice!.competitorMentions).toBe(0) // the probe's "rival" is excluded
    expect(body.shareOfVoice!.percent).toBe(100)
  })

  it('shareOfVoice defaults to non-brand and says so; branded is reachable but never pooled in', async () => {
    seedCompetitor('rival.com')
    // 'Vis Stats' is the project display name, so this query is branded.
    const branded = crypto.randomUUID()
    ctx.db.insert(queriesTable).values({ id: branded, projectId: ctx.projectId, query: 'is Vis Stats any good', createdAt: iso(30) }).run()
    seedRun({
      createdAt: iso(5),
      snapshots: [
        // Branded: the project is named, the competitor is not. 2 snapshots.
        { queryId: branded, queryText: 'is Vis Stats any good', provider: 'openai', cited: false, mentioned: true, answerText: 'Vis Stats is a solid pick.' },
        { queryId: branded, queryText: 'is Vis Stats any good', provider: 'gemini', cited: false, mentioned: true, answerText: 'Vis Stats does AEO.' },
        // Non-brand: the competitor wins both, the project is named in neither.
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: false, answerText: 'rival is the pick.' },
        { queryId: ctx.q1, queryText: 'best AEO platform', provider: 'gemini', cited: false, mentioned: false, answerText: 'rival again.' },
      ],
    })

    const { body } = await getStats('?shareOfVoice=1')
    const sov = body.shareOfVoice!
    expect(sov.queryClass).toBe('non-brand')
    expect(sov.projectMentions).toBe(0)
    expect(sov.competitorMentions).toBe(2)
    expect(sov.percent).toBe(0)
    // Pooled, this same run would have read 2 of 4 = 50% — the exact inversion.

    const brandedRes = await getStats('?shareOfVoice=1&queryClass=branded')
    const brandedSov = brandedRes.body.shareOfVoice!
    expect(brandedSov.queryClass).toBe('branded')
    expect(brandedSov.projectMentions).toBe(2)
    expect(brandedSov.competitorMentions).toBe(0)
    expect(brandedSov.percent).toBe(100)

    // The two classes never share a denominator: neither response is the sum.
    expect(sov.snapshotsWithAnswerText).toBe(2)
    expect(brandedSov.snapshotsWithAnswerText).toBe(2)
  })

  it('rejects a queryClass the split does not define, including "all"', async () => {
    seedCompetitor('rival.com')
    seedRun({ createdAt: iso(5), snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: false, mentioned: true, answerText: 'brand' }] })
    for (const qs of ['?shareOfVoice=1&queryClass=all', '?shareOfVoice=1&queryClass=pooled', '?shareOfVoice=1&queryClass=nonbrand']) {
      const { status, body } = await getStats(qs)
      expect(status, qs).toBe(400)
      expect((body.error as { code: string }).code, qs).toBe('VALIDATION_ERROR')
    }
  })

  // ── month window ─────────────────────────────────────────────────────────

  it('month=YYYY-MM pools only that calendar month and echoes the resolved bounds', async () => {
    seedRun({ createdAt: '2026-06-15T12:00:00.000Z', snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: true, mentioned: true }] })
    seedRun({ createdAt: '2026-05-20T12:00:00.000Z', snapshots: [{ queryId: ctx.q1, queryText: 'best AEO platform', provider: 'openai', cited: true, mentioned: true }] })

    const { status, body } = await getStats('?month=2026-06')
    expect(status).toBe(200)
    expect(body.window.runCount).toBe(1) // only the June run
    expect(body.totals.total).toBe(1)
    expect(body.window.since).toBe('2026-06-01T00:00:00.000Z')
    expect(body.window.until).toBe('2026-06-30T23:59:59.999Z')
  })

  it('rejects month combined with other window params, and a malformed month', async () => {
    const bad = [
      { qs: '?month=2026-06&since=2026-06-01', match: /month/i },
      { qs: '?month=2026-06&lastRuns=3', match: /month/i },
      { qs: '?month=2026-13', match: /between 01 and 12/i },
      { qs: '?month=June', match: /YYYY-MM/i },
    ]
    for (const { qs, match } of bad) {
      const { status, body } = await getStats(qs)
      expect(status, qs).toBe(400)
      expect((body.error as { message: string }).message, qs).toMatch(match)
    }
  })
})
