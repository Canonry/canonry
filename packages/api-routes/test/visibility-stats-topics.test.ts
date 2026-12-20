import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, projects, queries as queriesTable } from '@canonry/canonry-db'
import { RatioUnits, roundRatio, type QueryTopicDto, type VisibilityStatsCounts, type VisibilityStatsDto, type VisibilityStatsTopicRow } from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'

/**
 * By-topic visibility rates against a recomputation by hand from the stored
 * rows. The fixture stores answers the way sweeps store them: booleans as
 * 1/0/NULL, `query_text` on every row, a NULL `answer_mentioned` (not checked),
 * an engine without sources stored both ways it has been (`not-measured`, and
 * the older `not-cited` + `retrieval_status = 'not-applicable'`), a row whose
 * query row was replaced (`query_id` NULL, text still tracked), a row whose
 * query was removed and added back in another case (`query_id` NULL, the old
 * spelling), a row of a retired query, three locations, a probe run, a failed
 * run and a run of another kind. Two tracked queries differ only in case
 * ("Root canal" and "root canal"), with detached answers under each spelling
 * and one under a third spelling that matches both. The recomputation reads
 * those rows with plain SQL and applies the rules by hand; it shares no code
 * with the route.
 */

const BRAND = 'Northwind Clinic'
const Q = {
  therapist: 'best therapist near me',
  anxiety: 'anxiety treatment options',
  brandedTherapy: 'Northwind Clinic therapy reviews',
  physical: 'annual physical cost',
  urgent: 'urgent care open now',
  brandedHours: 'Northwind Clinic hours',
  // Tracked at once: the queries table is unique on the exact text.
  rootCanalUpper: 'Root canal',
  rootCanalLower: 'root canal',
} as const
type QueryKey = keyof typeof Q

/** Classes by construction: a query naming the brand is branded. */
const CLASS: Record<QueryKey, 'branded' | 'non-brand'> = {
  therapist: 'non-brand',
  anxiety: 'non-brand',
  brandedTherapy: 'branded',
  physical: 'non-brand',
  urgent: 'non-brand',
  brandedHours: 'branded',
  rootCanalUpper: 'non-brand',
  rootCanalLower: 'non-brand',
}

interface Ctx {
  app: ReturnType<typeof Fastify>
  db: ReturnType<typeof createClient>
  tmpDir: string
  projectId: string
  queryIds: Record<QueryKey, string>
}
let ctx: Ctx

async function buildCtx(): Promise<Ctx> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-topic-stats-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  // The fixture tracks two spellings of one query on purpose. It writes its
  // rows once the server is ready, so nothing the server does at startup
  // (folding case-variant queries into one, say) changes what it stored.
  await app.ready()
  const projectId = crypto.randomUUID()
  const now = '2026-05-01T00:00:00.000Z'
  db.insert(projects).values({
    id: projectId, name: 'topic-stats', displayName: BRAND, canonicalDomain: 'https://www.northwind-clinic.example/',
    country: 'US', language: 'en', providers: ['openai', 'gemini', 'local'], locations: [], createdAt: now, updatedAt: now,
  }).run()
  const queryIds = {} as Record<QueryKey, string>
  for (const key of Object.keys(Q) as QueryKey[]) {
    queryIds[key] = crypto.randomUUID()
    db.insert(queriesTable).values({ id: queryIds[key], projectId, query: Q[key], createdAt: now }).run()
  }
  return { app, db, tmpDir, projectId, queryIds }
}

/** A run row as the queue writes it. */
function insertRun(opts: { createdAt: string; kind?: string; trigger?: string; status?: string }): string {
  const id = crypto.randomUUID()
  ctx.db.run(sql`INSERT INTO runs (id, project_id, kind, status, trigger, created_at, finished_at)
    VALUES (${id}, ${ctx.projectId}, ${opts.kind ?? 'answer-visibility'}, ${opts.status ?? 'completed'}, ${opts.trigger ?? 'manual'}, ${opts.createdAt}, ${opts.createdAt})`)
  return id
}

interface StoredAnswer {
  query: QueryKey | { text: string }
  /** Store `query_id` NULL with the text kept, as a replaced query row leaves it. */
  detached?: boolean
  provider: 'openai' | 'gemini' | 'local'
  citation: 'cited' | 'not-cited' | 'not-measured'
  retrievalStatus?: 'used' | 'not-used' | 'not-applicable' | null
  /** 1, 0, or NULL (not checked), as the column stores it. */
  mentioned: 1 | 0 | null
  location?: string | null
}

/** A `query_snapshots` row with the columns a sweep writes, booleans as integers. */
function insertAnswer(runId: string, createdAt: string, answer: StoredAnswer): void {
  const text = typeof answer.query === 'string' ? Q[answer.query] : answer.query.text
  const queryId = typeof answer.query === 'string' && !answer.detached ? ctx.queryIds[answer.query] : null
  ctx.db.run(sql`INSERT INTO query_snapshots
    (id, run_id, query_id, query_text, provider, model, citation_state, answer_mentioned, answer_text, cited_domains,
     retrieval_status, competitor_overlap, recommended_competitors, location, created_at)
    VALUES (${crypto.randomUUID()}, ${runId}, ${queryId}, ${text}, ${answer.provider}, ${`${answer.provider}-model`},
     ${answer.citation}, ${answer.mentioned}, ${'An answer.'}, ${answer.citation === 'cited' ? '["northwind-clinic.example"]' : '[]'},
     ${answer.retrievalStatus === undefined ? 'used' : answer.retrievalStatus}, ${'[]'}, ${'[]'}, ${answer.location ?? null}, ${createdAt})`)
}

function seedHistory(): void {
  const r1 = insertRun({ createdAt: '2026-06-01T10:00:00.000Z' })
  for (const answer of [
    { query: 'therapist', provider: 'openai', citation: 'cited', mentioned: 1, location: 'nyc' },
    { query: 'therapist', provider: 'gemini', citation: 'not-cited', mentioned: 0, location: 'nyc' },
    { query: 'therapist', provider: 'local', citation: 'not-measured', retrievalStatus: 'not-applicable', mentioned: 1, location: 'nyc' },
    { query: 'anxiety', provider: 'openai', citation: 'not-cited', mentioned: null, location: 'boston' },
    { query: 'anxiety', provider: 'gemini', citation: 'cited', mentioned: 1, location: 'boston' },
    // An engine without sources, stored the older way.
    { query: 'anxiety', provider: 'local', citation: 'not-cited', retrievalStatus: 'not-applicable', mentioned: 0, location: 'boston' },
    { query: 'brandedTherapy', provider: 'openai', citation: 'cited', mentioned: 1 },
    { query: 'brandedTherapy', provider: 'gemini', citation: 'not-cited', mentioned: 1 },
    { query: 'physical', provider: 'openai', citation: 'not-cited', mentioned: 0 },
    { query: 'physical', provider: 'gemini', citation: 'not-cited', mentioned: null, retrievalStatus: null },
    { query: 'urgent', provider: 'openai', citation: 'cited', mentioned: 0 },
    { query: 'brandedHours', provider: 'gemini', citation: 'cited', mentioned: 1 },
    // Detached answers under each of two tracked spellings: each stays with
    // the query of exactly its text, never with the other spelling.
    { query: 'rootCanalUpper', detached: true, provider: 'openai', citation: 'cited', mentioned: 1 },
    { query: 'rootCanalLower', detached: true, provider: 'gemini', citation: 'not-cited', mentioned: 0 },
    // Asked before the query was removed and added back in lower case: no
    // query_id and the old spelling. It is the same query, so it stays in the
    // query's topic, which is keyed by normalized text too.
    { query: { text: 'Annual Physical Cost' }, provider: 'gemini', citation: 'cited', mentioned: 1 },
  ] satisfies StoredAnswer[]) insertAnswer(r1, '2026-06-01T10:05:00.000Z', answer)

  const r2 = insertRun({ createdAt: '2026-06-08T10:00:00.000Z', trigger: 'scheduled', status: 'partial' })
  for (const answer of [
    { query: 'therapist', provider: 'openai', citation: 'not-cited', mentioned: 1, location: 'boston' },
    // Its query row was replaced: no query_id, text still tracked.
    { query: 'anxiety', detached: true, provider: 'openai', citation: 'cited', mentioned: 1 },
    { query: 'anxiety', provider: 'gemini', citation: 'not-cited', mentioned: null, retrievalStatus: 'not-used' },
    { query: 'physical', provider: 'openai', citation: 'cited', mentioned: 1 },
    { query: 'urgent', provider: 'gemini', citation: 'not-cited', mentioned: null },
    { query: 'brandedHours', provider: 'openai', citation: 'not-cited', mentioned: 0 },
    { query: 'rootCanalUpper', detached: true, provider: 'local', citation: 'not-measured', retrievalStatus: 'not-applicable', mentioned: 1 },
    { query: 'rootCanalLower', provider: 'openai', citation: 'cited', mentioned: null },
    // A third spelling matches both tracked spellings with case ignored and
    // exactly neither: attributed to no query, so in no read.
    { query: { text: 'ROOT CANAL' }, provider: 'openai', citation: 'cited', mentioned: 1 },
    // A query no longer tracked: in no read.
    { query: { text: 'retired query' }, provider: 'openai', citation: 'cited', mentioned: 1 },
  ] satisfies StoredAnswer[]) insertAnswer(r2, '2026-06-08T10:05:00.000Z', answer)

  // Never counted: a probe, a failed run, and a run of another kind.
  const probe = insertRun({ createdAt: '2026-06-09T10:00:00.000Z', trigger: 'probe' })
  const failed = insertRun({ createdAt: '2026-06-10T10:00:00.000Z', status: 'failed' })
  const other = insertRun({ createdAt: '2026-06-11T10:00:00.000Z', kind: 'gsc-sync' })
  for (const runId of [probe, failed, other]) {
    for (const query of Object.keys(Q) as QueryKey[]) {
      insertAnswer(runId, '2026-06-09T10:05:00.000Z', { query, provider: 'openai', citation: 'cited', mentioned: 1 })
    }
  }
}

async function call(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
  const res = await ctx.app.inject({ method, url: `/api/v1/projects/topic-stats${url}`, ...(payload === undefined ? {} : { payload }) })
  return { status: res.statusCode, body: res.json() as never }
}

async function setUpTopics(): Promise<void> {
  for (const name of ['Mental health', 'Primary care']) {
    expect((await call('POST', '/topics', { name })).status).toBe(201)
  }
  expect((await call('PUT', '/topic-assignments', { topic: 'Mental health', queries: [Q.therapist, Q.anxiety.toUpperCase(), Q.brandedTherapy] })).status).toBe(200)
  // One membership holds both spellings: it is keyed by normalized text.
  expect((await call('PUT', '/topic-assignments', { topic: 'primary care', queries: [Q.physical, 'ROOT CANAL'] })).status).toBe(200)
}

// ── the recomputation by hand ───────────────────────────────────────────────

interface RawRow { run_id: string; query_id: string | null; query_text: string | null; provider: string; citation_state: string; retrieval_status: string | null; answer_mentioned: number | null }

interface Tally { total: number; checked: number; mentioned: number; cited: number; citationMeasured: number }
const emptyTally = (): Tally => ({ total: 0, checked: 0, mentioned: 0, cited: 0, citationMeasured: 0 })

/**
 * Every stored answer the per-query read counts, with the query it belongs to:
 * answer-visibility runs that completed (fully or partly) and are not probes;
 * attributed by `query_id`, else to the tracked query with exactly its text,
 * else to the one tracked query whose text matches it trimmed and lowercased.
 * An answer two tracked queries match that way belongs to neither.
 */
function storedAnswersByQuery(): Array<{ key: QueryKey; row: RawRow }> {
  const rows = ctx.db.all(sql`SELECT s.run_id, s.query_id, s.query_text, s.provider, s.citation_state, s.retrieval_status, s.answer_mentioned
    FROM query_snapshots s JOIN runs r ON r.id = s.run_id
    WHERE r.project_id = ${ctx.projectId} AND r.kind = 'answer-visibility' AND r.trigger <> 'probe' AND r.status IN ('completed', 'partial')`) as RawRow[]
  const tracked = ctx.db.all(sql`SELECT id, query FROM queries WHERE project_id = ${ctx.projectId}`) as Array<{ id: string; query: string }>
  const keyOf = (text: string) => (Object.keys(Q) as QueryKey[]).find(key => Q[key] === text)!
  return rows.flatMap((row) => {
    const byId = tracked.find(query => query.id === row.query_id)
    const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()
    const exact = row.query_text === null ? undefined : tracked.find(query => query.query === row.query_text)
    const caseIgnored = row.query_text === null ? [] : tracked.filter(query => same(query.query, row.query_text!))
    const owner = byId ?? exact ?? (caseIgnored.length === 1 ? caseIgnored[0] : undefined)
    return owner ? [{ key: keyOf(owner.query), row }] : []
  })
}

function tallyAnswer(tally: Tally, row: RawRow): void {
  tally.total++
  // Not checked (NULL) is in neither side of the mention rate.
  if (row.answer_mentioned !== null) tally.checked++
  if (row.answer_mentioned === 1) tally.mentioned++
  // An engine without sources measured no citation: in neither side of the cited rate.
  const notMeasured = row.provider === 'local'
    || row.citation_state === 'not-measured'
    || (row.citation_state === 'not-cited' && row.retrieval_status === 'not-applicable')
  if (!notMeasured) {
    tally.citationMeasured++
    if (row.citation_state === 'cited') tally.cited++
  }
}

function expectedRow(tally: Tally) {
  return {
    total: tally.total,
    citationNotMeasured: tally.total - tally.citationMeasured,
    citationMeasured: tally.citationMeasured,
    checked: tally.checked,
    mentioned: tally.mentioned,
    cited: tally.cited,
    mentionRate: tally.checked === 0 ? null : roundRatio(tally.mentioned / tally.checked, RatioUnits.fraction),
    citedRate: tally.citationMeasured === 0 ? null : roundRatio(tally.cited / tally.citationMeasured, RatioUnits.fraction),
  }
}

/** Expected by-topic rows for one class: overall and per engine. */
function recompute(topicOf: Record<QueryKey, string>, queryClass: 'branded' | 'non-brand') {
  const rows = new Map<string, { tally: Tally; byProvider: Map<string, Tally> }>()
  for (const { key, row } of storedAnswersByQuery()) {
    if (CLASS[key] !== queryClass) continue
    const entry = rows.get(topicOf[key]) ?? { tally: emptyTally(), byProvider: new Map<string, Tally>() }
    rows.set(topicOf[key], entry)
    tallyAnswer(entry.tally, row)
    const provider = entry.byProvider.get(row.provider) ?? emptyTally()
    entry.byProvider.set(row.provider, provider)
    tallyAnswer(provider, row)
  }
  return rows
}

function countsOf(row: VisibilityStatsTopicRow) {
  const { topicId: _id, name: _name, queryCount: _q, otherClassQueryCount: _o, firstObserved: _f, lastObserved: _l, providers: _p, ...counts } = row
  return counts
}

const plain = ({ total, citationNotMeasured, checked, mentioned, cited, mentionRate, citedRate }: VisibilityStatsCounts) =>
  ({ total, citationNotMeasured, checked, mentioned, cited, mentionRate, citedRate })

describe('GET /projects/:name/visibility-stats?groupBy=topic', () => {
  beforeEach(async () => {
    ctx = await buildCtx()
    seedHistory()
  })
  afterEach(async () => {
    await ctx.app.close()
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
  })

  const TOPIC_OF: Record<QueryKey, string> = {
    therapist: 'Mental health', anxiety: 'Mental health', brandedTherapy: 'Mental health',
    physical: 'Primary care', urgent: 'Unassigned', brandedHours: 'Unassigned',
    rootCanalUpper: 'Primary care', rootCanalLower: 'Primary care',
  }

  it('matches a recomputation by hand from the stored rows, overall and per engine (non-brand by default)', async () => {
    await setUpTopics()
    const { status, body } = await call('GET', '/visibility-stats?groupBy=topic')
    expect(status).toBe(200)
    const stats = body as VisibilityStatsDto
    expect(stats.groupBy).toBe('topic')
    expect(stats.window.runCount).toBe(2) // the probe, failed and other-kind runs are out
    expect(stats.byTopic!.membership).toBe('current')
    expect(stats.byTopic!.queryClass).toBe('non-brand')
    expect(stats.byTopic!.rows.map(row => row.name)).toEqual(['Mental health', 'Primary care', 'Unassigned'])

    const expected = recompute(TOPIC_OF, 'non-brand')
    for (const row of stats.byTopic!.rows) {
      const hand = expected.get(row.name)!
      expect(countsOf(row)).toEqual(expectedRow(hand.tally))
      expect(row.providers.map(({ firstObserved: _f, lastObserved: _l, provider, ...counts }) => ({ provider, ...counts })))
        .toEqual([...hand.byProvider.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([provider, tally]) => ({ provider, ...expectedRow(tally) })))
    }

    // The exact figures, so a shared mistake in both readings still fails.
    const mental = stats.byTopic!.rows[0]!
    expect(mental).toMatchObject({
      queryCount: 2, otherClassQueryCount: 1,
      total: 9, checked: 7, mentioned: 5, citationMeasured: 7, citationNotMeasured: 2, cited: 3,
      mentionRate: roundRatio(5 / 7, RatioUnits.fraction), citedRate: roundRatio(3 / 7, RatioUnits.fraction),
      firstObserved: '2026-06-01T10:05:00.000Z', lastObserved: '2026-06-08T10:05:00.000Z',
    })
    // Primary care: the physical query's 4 answers (one stored under its old
    // spelling) and 2 under each root canal spelling; the answer under a third
    // spelling, which matches both, is not counted.
    expect(stats.byTopic!.rows[1]).toMatchObject({ queryCount: 3, otherClassQueryCount: 0, total: 8, checked: 6, mentioned: 4, cited: 4, citationMeasured: 7, citationNotMeasured: 1, mentionRate: roundRatio(4 / 6, RatioUnits.fraction), citedRate: roundRatio(4 / 7, RatioUnits.fraction) })
    expect(stats.byTopic!.rows[2]).toMatchObject({ topicId: null, queryCount: 1, otherClassQueryCount: 1, total: 2, checked: 1, mentioned: 0, cited: 1, citationMeasured: 2, mentionRate: 0, citedRate: 0.5 })
  })

  it('keeps each detached answer with the query of exactly its text when two tracked queries differ only in case', async () => {
    await setUpTopics()
    const stats = (await call('GET', '/visibility-stats?groupBy=topic')).body as VisibilityStatsDto
    const row = (query: string) => {
      const found = stats.queries.find(entry => entry.query === query)!
      return { total: found.total, checked: found.checked, mentioned: found.mentioned, cited: found.cited, citationNotMeasured: found.citationNotMeasured, mentionRate: found.mentionRate, citedRate: found.citedRate }
    }
    expect(row('Root canal')).toEqual({ total: 2, checked: 2, mentioned: 2, cited: 1, citationNotMeasured: 1, mentionRate: 1, citedRate: 1 })
    expect(row('root canal')).toEqual({ total: 2, checked: 1, mentioned: 0, cited: 1, citationNotMeasured: 0, mentionRate: 0, citedRate: 0.5 })
    // Both stored rows under the shared key are in one topic, as listed.
    const list = (await call('GET', '/topics')).body as { topics: QueryTopicDto[] }
    expect(list.topics[1]).toMatchObject({ name: 'Primary care', queries: [Q.physical, 'root canal', 'Root canal'] })
    // The ROOT CANAL answer is in no read: the totals hold every attributed answer and nothing else.
    const attributed = storedAnswersByQuery()
    expect(attributed.some(({ row: stored }) => stored.query_text === 'ROOT CANAL')).toBe(false)
    expect(stats.totals.total).toBe(attributed.length)
  })

  it('partitions the class: the rows add up to byQueryClass, and each row to its queries\' own rows', async () => {
    await setUpTopics()
    const stats = (await call('GET', '/visibility-stats?groupBy=topic')).body as VisibilityStatsDto
    const rows = stats.byTopic!.rows
    const sum = (key: 'total' | 'checked' | 'mentioned' | 'cited' | 'citationNotMeasured') => rows.reduce((acc, row) => acc + row[key], 0)
    const nonBrand = stats.byQueryClass!.nonBrand
    expect({ total: sum('total'), checked: sum('checked'), mentioned: sum('mentioned'), cited: sum('cited'), citationNotMeasured: sum('citationNotMeasured') })
      .toEqual({ total: nonBrand.total, checked: nonBrand.checked, mentioned: nonBrand.mentioned, cited: nonBrand.cited, citationNotMeasured: nonBrand.citationNotMeasured })

    // The per-query read in the same response, summed over each topic's non-brand queries.
    for (const row of rows) {
      const members = (Object.keys(Q) as QueryKey[]).filter(key => TOPIC_OF[key] === row.name && CLASS[key] === 'non-brand').map(key => Q[key])
      const queryRows = stats.queries.filter(query => members.includes(query.query))
      expect(queryRows.every(query => query.queryClass === 'non-brand')).toBe(true)
      const add = (key: 'total' | 'checked' | 'mentioned' | 'cited' | 'citationNotMeasured') => queryRows.reduce((acc, query) => acc + query[key], 0)
      expect({ total: row.total, checked: row.checked, mentioned: row.mentioned, cited: row.cited, citationNotMeasured: row.citationNotMeasured })
        .toEqual({ total: add('total'), checked: add('checked'), mentioned: add('mentioned'), cited: add('cited'), citationNotMeasured: add('citationNotMeasured') })
    }
  })

  it('never pools branded into the default: queryClass=branded reads only branded queries, against the same recomputation', async () => {
    await setUpTopics()
    const stats = (await call('GET', '/visibility-stats?groupBy=topic&queryClass=branded')).body as VisibilityStatsDto
    expect(stats.byTopic!.queryClass).toBe('branded')
    const expected = recompute(TOPIC_OF, 'branded')
    const [mental, primary, unassigned] = stats.byTopic!.rows
    expect(countsOf(mental!)).toEqual(expectedRow(expected.get('Mental health')!.tally))
    expect(countsOf(unassigned!)).toEqual(expectedRow(expected.get('Unassigned')!.tally))
    expect(mental).toMatchObject({ queryCount: 1, otherClassQueryCount: 2, total: 2, mentioned: 2, checked: 2, mentionRate: 1 })
    // A topic with no query in the class reads as no data, never as 0%.
    expect(primary).toMatchObject({ queryCount: 0, otherClassQueryCount: 3, total: 0, mentionRate: null, citedRate: null, firstObserved: null, lastObserved: null, providers: [] })
    // The non-brand figures are unchanged by asking for branded.
    const nonBrand = (await call('GET', '/visibility-stats?groupBy=topic')).body as VisibilityStatsDto
    expect(nonBrand.byTopic!.rows[0]!.mentionRate).toBe(roundRatio(5 / 7, RatioUnits.fraction))
  })

  it('reads history through current membership: a moved query takes its whole history with it', async () => {
    await setUpTopics()
    expect((await call('PUT', '/topic-assignments', { topic: 'Mental health', queries: [Q.physical] })).status).toBe(200)
    const stats = (await call('GET', '/visibility-stats?groupBy=topic')).body as VisibilityStatsDto
    const moved: Record<QueryKey, string> = { ...TOPIC_OF, physical: 'Mental health' }
    const expected = recompute(moved, 'non-brand')
    expect(countsOf(stats.byTopic!.rows[0]!)).toEqual(expectedRow(expected.get('Mental health')!.tally))
    expect(stats.byTopic!.rows[0]!.queryCount).toBe(3)
    // Primary care keeps only the root canal spellings and their answers.
    expect(stats.byTopic!.rows[1]).toMatchObject({ name: 'Primary care', queryCount: 2, total: 4 })
    expect(countsOf(stats.byTopic!.rows[1]!)).toEqual(expectedRow(expected.get('Primary care')!.tally))
  })

  it('narrows every figure to one topic with topic=, and echoes it', async () => {
    await setUpTopics()
    const { status, body } = await call('GET', '/visibility-stats?topic=MENTAL%20HEALTH&groupBy=topic')
    expect(status).toBe(200)
    const stats = body as VisibilityStatsDto
    expect(stats.topic).toMatchObject({ name: 'Mental health', membership: 'current' })
    expect(stats.queries.map(query => query.query).sort()).toEqual([Q.anxiety, Q.brandedTherapy, Q.therapist].sort())
    expect(stats.byTopic!.rows.map(row => row.name)).toEqual(['Mental health'])
    // The legacy totals pool the topic's classes; byQueryClass splits them.
    expect(plain(stats.byQueryClass!.nonBrand)).toEqual(plain({ ...countsOf(stats.byTopic!.rows[0]!) }))
    const expected = recompute(TOPIC_OF, 'branded').get('Mental health')!.tally
    expect(plain(stats.byQueryClass!.branded)).toEqual(plain(expectedRow(expected)))

    const unassigned = (await call('GET', '/visibility-stats?topic=unassigned')).body as VisibilityStatsDto
    expect(unassigned.topic).toEqual({ topicId: null, name: 'Unassigned', membership: 'current' })
    expect(unassigned.queries.map(query => query.query).sort()).toEqual([Q.brandedHours, Q.urgent].sort())
    expect(unassigned.byTopic).toBeUndefined()
    const unassignedRows = (await call('GET', '/visibility-stats?topic=Unassigned&groupBy=topic')).body as VisibilityStatsDto
    expect(unassignedRows.byTopic!.rows.map(row => [row.name, row.queryCount, row.total])).toEqual([['Unassigned', 1, 2]])

    expect((await call('GET', '/visibility-stats?topic=Oncology')).status).toBe(404)
  })

  it('lists every topic, even with no answers yet, and an all-zero Unassigned row once every query has a topic', async () => {
    await setUpTopics()
    await call('POST', '/topics', { name: 'Pediatrics' })
    await call('PUT', '/topic-assignments', { topic: 'Primary care', queries: [Q.urgent, Q.brandedHours] })
    const stats = (await call('GET', '/visibility-stats?groupBy=topic')).body as VisibilityStatsDto
    expect(stats.byTopic!.rows.map(row => row.name)).toEqual(['Mental health', 'Primary care', 'Pediatrics', 'Unassigned'])
    expect(stats.byTopic!.rows[2]).toMatchObject({ topicId: expect.any(String), queryCount: 0, total: 0, mentionRate: null })
    expect(stats.byTopic!.rows[3]).toMatchObject({ topicId: null, queryCount: 0, otherClassQueryCount: 0, total: 0 })
  })

  it('reports pooled, never non-brand, for a project with no usable brand name, and counts every query', async () => {
    ctx.db.update(projects).set({ displayName: '', canonicalDomain: '' }).run()
    await setUpTopics()
    const stats = (await call('GET', '/visibility-stats?groupBy=topic&queryClass=non-brand')).body as VisibilityStatsDto
    expect(stats.byTopic!.queryClass).toBe('pooled')
    const tallies = new Map<string, Tally>()
    for (const { key, row } of storedAnswersByQuery()) {
      const tally = tallies.get(TOPIC_OF[key]) ?? emptyTally()
      tallies.set(TOPIC_OF[key], tally)
      tallyAnswer(tally, row)
    }
    for (const row of stats.byTopic!.rows) {
      expect(countsOf(row)).toEqual(expectedRow(tallies.get(row.name)!))
      expect(row.otherClassQueryCount).toBe(0)
    }
    expect(stats.byTopic!.rows.map(row => row.queryCount)).toEqual([3, 3, 2])
    // Nothing is classed, so the rows partition every answer.
    expect(stats.byTopic!.rows.reduce((sum, row) => sum + row.total, 0)).toBe(stats.totals.total)
    expect(plain(stats.byQueryClass!.unclassified)).toEqual(plain(stats.totals))
  })

  it('refuses groupBy values it does not know', async () => {
    expect((await call('GET', '/visibility-stats?groupBy=topics')).status).toBe(400)
  })

  it('works before any topic exists: every query is Unassigned', async () => {
    const stats = (await call('GET', '/visibility-stats?groupBy=topic')).body as VisibilityStatsDto
    expect(stats.byTopic!.rows.map(row => row.name)).toEqual(['Unassigned'])
    expect(plain(stats.byTopic!.rows[0]!)).toEqual(plain(stats.byQueryClass!.nonBrand))
  })

  it('topic list reads each topic\'s queries by their current text, sorted by text', async () => {
    await setUpTopics()
    const list = (await call('GET', '/topics')).body as { topics: QueryTopicDto[]; unassigned: string[] }
    expect(list.topics.map(topic => [topic.name, topic.queries])).toEqual([
      ['Mental health', [Q.anxiety, Q.therapist, Q.brandedTherapy]],
      ['Primary care', [Q.physical, 'root canal', 'Root canal']],
    ])
    expect(list.unassigned).toEqual([Q.brandedHours, Q.urgent])
  })
})
