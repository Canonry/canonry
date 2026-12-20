import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createClient, measurementPlans, measurementPlanVersions, migrate, projects, queries, querySnapshots, runs } from '@canonry/canonry-db'
import { canonicalMeasurementPlanV2Json, CitationStates, runCompletenessDtoSchema, RunKinds, RunStatuses, RunTriggers, type CitedUrlCaptureStatus, type RunDetailDto } from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'
import { measurementPlanV2Fixture } from './measurement-plan-v2-fixture.js'

const NOW = '2026-10-04T00:00:00.000Z'
const NORTH = { label: 'north', city: 'North City', region: 'North Region', country: 'US' }
const SCOPE = { groups: ['regional'], targets: [], queries: [], resolvedTargets: ['harbor', 'bayside'] }
const IDENTITY = { schemaVersion: 1 as const, providers: ['gemini', 'openai'], models: { gemini: 'frozen-gemini', openai: 'frozen-openai' }, checksum: 'a'.repeat(64), language: 'en' }
const MANIFEST = {
  schemaVersion: 1,
  expectedSlots: [
    { executionId: 'first-north', queryText: 'first query', provider: 'gemini', context: NORTH },
    { executionId: 'first-north', queryText: 'first query', provider: 'openai', context: NORTH },
    { executionId: 'second-north', queryText: 'second query', provider: 'gemini', context: NORTH },
    { executionId: 'second-north', queryText: 'second query', provider: 'openai', context: NORTH },
  ],
}

let tmpDir: string
let db: ReturnType<typeof createClient>
let app: ReturnType<typeof Fastify>

function seedProject(id: string) {
  db.insert(projects).values({ id, name: id, displayName: 'Count Company', canonicalDomain: 'count.example', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW }).run()
}

function seedQuery(id: string, projectId = 'counts-project') {
  db.insert(queries).values({ id, projectId, query: `${id} query`, createdAt: NOW }).run()
}

function seedRun(id: string, advanced = false, projectId = 'counts-project') {
  if (advanced) {
    const plan = measurementPlanV2Fixture()
    const queryId = (value: string) => value === 'q-nearby' ? 'first' : 'second'
    const executionId = (value: string) => value === 'exec-nearby' ? 'first-north' : 'second-north'
    plan.querySnapshots = plan.querySnapshots.map(query => ({ ...query, queryId: queryId(query.queryId), queryText: `${queryId(query.queryId)} query` }))
    plan.assignments = plan.assignments.map(assignment => ({ ...assignment, queryId: queryId(assignment.queryId), executionNodeKey: executionId(assignment.executionNodeKey) }))
    plan.executionNodes = plan.executionNodes.map(node => ({ ...node, stableKey: executionId(node.stableKey), queryId: queryId(node.queryId), queryText: `${queryId(node.queryId)} query`, context: { ...node.context, location: NORTH } }))
    plan.usageEdges = plan.usageEdges.map(edge => ({ ...edge, queryId: queryId(edge.queryId), executionNodeKey: executionId(edge.executionNodeKey) }))
    db.insert(measurementPlanVersions).values({ id: 'frozen-version', projectId, revision: 1, canonicalJson: canonicalMeasurementPlanV2Json(plan), checksum: 'b'.repeat(64), schemaVersion: 2, compiledChecksum: plan.compiledChecksum, createdAt: NOW }).run()
  }
  db.insert(runs).values({
    id, projectId, kind: RunKinds['answer-visibility'], status: RunStatuses.partial,
    trigger: advanced ? RunTriggers.manual : RunTriggers.probe, createdAt: NOW,
    ...(advanced ? { measurementPlanVersionId: 'frozen-version', measurementManifest: MANIFEST, measurementScope: SCOPE, measurementExecutionIdentity: IDENTITY } : {}),
  }).run()
}

function seedSnapshot(input: Pick<typeof querySnapshots.$inferInsert, 'id' | 'runId' | 'queryId' | 'citationState'> & Partial<typeof querySnapshots.$inferInsert>) {
  db.insert(querySnapshots).values({ provider: 'gemini', createdAt: NOW, ...input }).run()
}

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'run-query-counts-'))
  db = createClient(path.join(tmpDir, 'test.db'))
  migrate(db)
  seedProject('counts-project')
  for (const id of ['first', 'second', 'third', 'unobserved']) seedQuery(id)
  app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true })
  await app.ready()
})

afterEach(async () => {
  await app.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('GET /runs/:id observed query counts', () => {
  it('publishes optional nullable query counts with nonnegative integer fields', async () => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/openapi.json' })
    expect(response.statusCode).toBe(200)
    const document = response.json<{
      paths: Record<string, { get?: { responses?: Record<string, { content?: Record<string, { schema?: { $ref?: string } }> }> } }>
      components: { schemas: Record<string, { required?: string[]; properties?: Record<string, unknown> }> }
    }>()
    expect(document.paths['/api/v1/runs/{id}']?.get?.responses?.['200']?.content?.['application/json']?.schema)
      .toEqual({ $ref: '#/components/schemas/RunDetailDto' })
    const runDetail = document.components.schemas.RunDetailDto
    expect(runDetail.required).not.toContain('queryCounts')
    expect(runDetail.properties?.queryCounts).toMatchObject({
      type: 'object',
      nullable: true,
      required: ['totalQueries', 'citedQueries', 'mentionedQueries'],
      properties: {
        totalQueries: { type: 'integer', minimum: 0 },
        citedQueries: { type: 'integer', minimum: 0 },
        mentionedQueries: { type: 'integer', minimum: 0 },
      },
    })
  })

  it.each([false, true])('counts only the requested run and its resolved signals (Advanced=%s)', async advanced => {
    seedRun('requested', advanced)
    seedSnapshot({ id: 'first-mention', runId: 'requested', queryId: 'first', citationState: CitationStates['not-cited'], answerMentioned: null, answerText: 'Count Company is recommended.', requestedContext: NORTH, supportedContext: null })
    seedSnapshot({ id: 'first-citation', runId: 'requested', queryId: 'first', provider: 'openai', citationState: CitationStates.cited, answerMentioned: true, answerText: 'No brand appears here.', requestedContext: NORTH, supportedContext: { status: 'applied', resolved: NORTH } })
    seedSnapshot({ id: 'first-repeat', runId: 'requested', queryId: 'first', citationState: CitationStates.cited, answerMentioned: false, location: 'south' })
    seedSnapshot({ id: 'second-both', runId: 'requested', queryId: 'second', citationState: CitationStates.cited, answerMentioned: true })
    seedSnapshot({ id: 'third-neither', runId: 'requested', queryId: 'third', citationState: CitationStates['not-cited'], answerMentioned: true, answerText: 'No brand appears here.' })

    seedRun('newer')
    db.update(runs).set({ createdAt: '2026-10-05T00:00:00.000Z', trigger: RunTriggers.manual }).where(eq(runs.id, 'newer')).run()
    seedSnapshot({ id: 'newer-poison', runId: 'newer', queryId: 'unobserved', citationState: CitationStates.cited, answerMentioned: true })
    seedProject('foreign-project')
    seedQuery('foreign', 'foreign-project')
    seedRun('foreign-run', false, 'foreign-project')
    seedSnapshot({ id: 'foreign-poison', runId: 'foreign-run', queryId: 'foreign', citationState: CitationStates.cited, answerMentioned: true })

    const response = await app.inject({ method: 'GET', url: '/api/v1/runs/requested' })
    expect(response.statusCode).toBe(200)
    const body = response.json<RunDetailDto>()
    expect(body.id).toBe('requested')
    expect(body.queryCounts).toEqual({ totalQueries: 3, citedQueries: 2, mentionedQueries: 2, citationNotMeasuredQueries: 0 })
    expect(body.snapshots?.map(snapshot => snapshot.id).sort()).toEqual(['first-citation', 'first-mention', 'first-repeat', 'second-both', 'third-neither'])
    expect(body.snapshots?.find(snapshot => snapshot.id === 'first-mention')).toMatchObject({ queryId: 'first', answerMentioned: true, requestedContext: NORTH, supportedContext: null })
    expect(body.snapshots?.find(snapshot => snapshot.id === 'first-citation')).toMatchObject({ queryId: 'first', answerMentioned: false, requestedContext: NORTH, supportedContext: { status: 'applied', resolved: NORTH } })
    expect(body.snapshots?.find(snapshot => snapshot.id === 'third-neither')).toMatchObject({ queryId: 'third', answerMentioned: false })
    if (advanced) {
      expect(body).toMatchObject({ measurementPlanVersionId: 'frozen-version', measurementManifest: MANIFEST, measurementScope: SCOPE, measurementExecutionIdentity: IDENTITY })
    } else {
      expect(body.trigger).toBe(RunTriggers.probe)
      expect(body).not.toHaveProperty('measurementManifest')
    }
  })

  it('returns zero observed queries without turning frozen planned slots into observations', async () => {
    seedRun('empty', true)
    const response = await app.inject({ method: 'GET', url: '/api/v1/runs/empty' })
    expect(response.statusCode).toBe(200)
    expect(response.json()).toMatchObject({ id: 'empty', snapshots: [], queryCounts: { totalQueries: 0, citedQueries: 0, mentionedQueries: 0 }, measurementManifest: MANIFEST, measurementScope: SCOPE })
  })

  it('withholds the whole count when a deleted query leaves an unattributable historical answer', async () => {
    seedRun('historical')
    seedSnapshot({ id: 'retained', runId: 'historical', queryId: 'first', citationState: CitationStates.cited, answerMentioned: true })
    // This project no longer tracks its stored text, so nothing can claim it;
    // another project's query with that text does not count.
    seedSnapshot({ id: 'orphan', runId: 'historical', queryId: 'second', queryText: 'second query', citationState: CitationStates.cited, answerMentioned: true })
    db.delete(queries).where(eq(queries.id, 'second')).run()
    seedProject('other-project')
    db.insert(queries).values({ id: 'other-second', projectId: 'other-project', query: 'second query', createdAt: NOW }).run()

    const response = await app.inject({ method: 'GET', url: '/api/v1/runs/historical' })
    expect(response.statusCode).toBe(200)
    const body = response.json<RunDetailDto>()
    expect(body.queryCounts).toBeNull()
    expect(body.snapshots?.map(snapshot => ({ id: snapshot.id, queryId: snapshot.queryId, answerMentioned: snapshot.answerMentioned })).sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'orphan', queryId: null, answerMentioned: true },
      { id: 'retained', queryId: 'first', answerMentioned: true },
    ])
  })

  it('names the current query for an answer whose query was removed and added back', async () => {
    seedRun('before-readd')
    seedSnapshot({ id: 'live', runId: 'before-readd', queryId: 'first', queryText: 'first query', citationState: CitationStates.cited, answerMentioned: true })
    seedSnapshot({ id: 'readded', runId: 'before-readd', queryId: 'second', queryText: 'second query', citationState: CitationStates['not-cited'], answerMentioned: true })
    // Removing the query clears the answer's link; adding it back makes a new row.
    const route = '/api/v1/projects/counts-project/queries'
    expect((await app.inject({ method: 'DELETE', url: route, payload: { queries: ['second query'] } })).statusCode).toBe(200)
    expect((await app.inject({ method: 'POST', url: route, payload: { queries: ['second query'] } })).statusCode).toBe(200)
    const readdedId = db.select({ id: queries.id }).from(queries).where(eq(queries.query, 'second query')).get()?.id
    expect(readdedId).toBeTruthy()
    expect(readdedId).not.toBe('second')
    expect(db.select({ queryId: querySnapshots.queryId }).from(querySnapshots).where(eq(querySnapshots.id, 'readded')).get()?.queryId).toBeNull()

    const body = (await app.inject({ method: 'GET', url: '/api/v1/runs/before-readd' })).json<RunDetailDto>()
    expect(body.snapshots?.map(snapshot => [snapshot.id, snapshot.queryId, snapshot.query]).sort()).toEqual([
      ['live', 'first', 'first query'],
      ['readded', readdedId, 'second query'],
    ])
    expect(body.queryCounts).toEqual({ totalQueries: 2, citedQueries: 1, mentionedQueries: 2, citationNotMeasuredQueries: 0 })
  })

  it('counts an answer to a removed spelling of a tracked query as that query, once', async () => {
    seedRun('case-variant')
    // A second spelling of `first query`, tracked beside it, answered and then removed.
    db.insert(queries).values({ id: 'first-variant', projectId: 'counts-project', query: 'First Query', createdAt: NOW }).run()
    seedSnapshot({ id: 'tracked', runId: 'case-variant', queryId: 'first', queryText: 'first query', citationState: CitationStates.cited, answerMentioned: true })
    seedSnapshot({ id: 'variant', runId: 'case-variant', queryId: 'first-variant', queryText: 'First Query', citationState: CitationStates['not-cited'], answerMentioned: false })
    db.delete(queries).where(eq(queries.id, 'first-variant')).run()

    const body = (await app.inject({ method: 'GET', url: '/api/v1/runs/case-variant' })).json<RunDetailDto>()
    expect(body.snapshots?.map(snapshot => [snapshot.id, snapshot.queryId, snapshot.query]).sort()).toEqual([
      ['tracked', 'first', 'first query'],
      ['variant', 'first', 'first query'],
    ])
    expect(body.queryCounts).toEqual({ totalQueries: 1, citedQueries: 1, mentionedQueries: 1, citationNotMeasuredQueries: 0 })
  })
})

describe('GET /runs/:id query counts by class', () => {
  const counts = (totalQueries: number, citedQueries: number, mentionedQueries: number, citationNotMeasuredQueries: number) =>
    ({ totalQueries, citedQueries, mentionedQueries, citationNotMeasuredQueries })

  it('splits a Simple run by the class each query text carries, adding up to the pooled counts', async () => {
    db.insert(queries).values({ id: 'branded', projectId: 'counts-project', query: 'Count Company reviews', createdAt: NOW }).run()
    seedRun('classified')
    seedSnapshot({ id: 'first-cited', runId: 'classified', queryId: 'first', citationState: CitationStates.cited, answerMentioned: false })
    seedSnapshot({ id: 'second-mentioned', runId: 'classified', queryId: 'second', citationState: CitationStates['not-cited'], answerMentioned: true })
    seedSnapshot({ id: 'branded-local', runId: 'classified', queryId: 'branded', provider: 'local', citationState: CitationStates['not-measured'], answerMentioned: true })

    const response = await app.inject({ method: 'GET', url: '/api/v1/runs/classified' })
    expect(response.statusCode).toBe(200)
    const body = response.json<RunDetailDto>()
    expect(body.queryCounts).toEqual(counts(3, 1, 2, 1))
    expect(body.queryCountsByClass).toEqual({ nonBrand: counts(2, 1, 1, 0), branded: counts(1, 0, 1, 1), unclassifiedQueries: 0 })
  })

  it('splits an Advanced run by the classes its active plan stores, leaving an unassigned query unclassified', async () => {
    seedRun('advanced-classified', true)
    db.insert(measurementPlans).values({ projectId: 'counts-project', activeVersionId: 'frozen-version', createdAt: NOW, updatedAt: NOW }).run()
    // The plan stores `first` as non-brand and `second` as branded, though neither text names the brand. `third` has no assignment.
    seedSnapshot({ id: 'first-answer', runId: 'advanced-classified', queryId: 'first', citationState: CitationStates.cited, answerMentioned: true })
    seedSnapshot({ id: 'second-answer', runId: 'advanced-classified', queryId: 'second', citationState: CitationStates['not-cited'], answerMentioned: true })
    seedSnapshot({ id: 'third-answer', runId: 'advanced-classified', queryId: 'third', citationState: CitationStates.cited, answerMentioned: false })

    const body = (await app.inject({ method: 'GET', url: '/api/v1/runs/advanced-classified' })).json<RunDetailDto>()
    expect(body.queryCounts).toEqual(counts(3, 2, 2, 0))
    expect(body.queryCountsByClass).toEqual({ nonBrand: counts(1, 1, 1, 0), branded: counts(1, 0, 1, 0), unclassifiedQueries: 1 })
  })

  it('counts an Advanced answer whose query was removed and added back, unclassified until a plan assigns the new row', async () => {
    seedRun('advanced-readded', true)
    db.insert(measurementPlans).values({ projectId: 'counts-project', activeVersionId: 'frozen-version', createdAt: NOW, updatedAt: NOW }).run()
    seedSnapshot({ id: 'first-answer', runId: 'advanced-readded', queryId: 'first', queryText: 'first query', citationState: CitationStates.cited, answerMentioned: true })
    seedSnapshot({ id: 'second-answer', runId: 'advanced-readded', queryId: 'second', queryText: 'second query', citationState: CitationStates['not-cited'], answerMentioned: true })
    // The plan stores `second` as branded. Its answer loses that link, and the
    // same text added back is a new row the plan never assigned.
    db.delete(queries).where(eq(queries.id, 'second')).run()
    db.insert(queries).values({ id: 'second-again', projectId: 'counts-project', query: 'second query', createdAt: NOW }).run()

    const body = (await app.inject({ method: 'GET', url: '/api/v1/runs/advanced-readded' })).json<RunDetailDto>()
    expect(body.snapshots?.map(snapshot => [snapshot.id, snapshot.queryId, snapshot.query]).sort()).toEqual([
      ['first-answer', 'first', 'first query'],
      ['second-answer', 'second-again', 'second query'],
    ])
    expect(body.queryCounts).toEqual(counts(2, 1, 2, 0))
    expect(body.queryCountsByClass).toEqual({ nonBrand: counts(1, 1, 1, 0), branded: counts(0, 0, 0, 0), unclassifiedQueries: 1 })
  })

  it('is null, never non-brand, when the project has no usable brand name', async () => {
    db.insert(projects).values({ id: 'nameless', name: 'nameless', displayName: '', canonicalDomain: '', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW }).run()
    seedQuery('nameless-query', 'nameless')
    seedRun('nameless-run', false, 'nameless')
    seedSnapshot({ id: 'nameless-answer', runId: 'nameless-run', queryId: 'nameless-query', citationState: CitationStates.cited, answerMentioned: false })

    const body = (await app.inject({ method: 'GET', url: '/api/v1/runs/nameless-run' })).json<RunDetailDto>()
    expect(body.queryCounts).toEqual(counts(1, 1, 0, 0))
    expect(body.queryCountsByClass).toBeNull()
  })

  it('is null with the pooled counts when a deleted query leaves an unattributable answer', async () => {
    seedRun('orphaned')
    seedSnapshot({ id: 'kept', runId: 'orphaned', queryId: 'first', citationState: CitationStates.cited, answerMentioned: true })
    seedSnapshot({ id: 'lost', runId: 'orphaned', queryId: 'second', citationState: CitationStates.cited, answerMentioned: true })
    db.delete(queries).where(eq(queries.id, 'second')).run()

    const body = (await app.inject({ method: 'GET', url: '/api/v1/runs/orphaned' })).json<RunDetailDto>()
    expect(body.queryCounts).toBeNull()
    expect(body.queryCountsByClass).toBeNull()
  })
})

describe('GET /runs/:id provider failures', () => {
  const failures = { 'openrouter:google/gemini-3.8-flash': { message: 'OpenRouter request failed (HTTP 402): Insufficient credits.', failedQueries: 2, stopped: true } }

  it.each([
    { status: RunStatuses.queued, shown: true },
    { status: RunStatuses.running, shown: true },
    { status: RunStatuses.partial, shown: false },
    { status: RunStatuses.failed, shown: false },
  ])('reports engines failing so far only while the run is active ($status)', async ({ status, shown }) => {
    db.insert(runs).values({ id: `failing-${status}`, projectId: 'counts-project', kind: RunKinds['answer-visibility'], status, trigger: RunTriggers.manual, providerFailures: failures, createdAt: NOW }).run()
    const body = (await app.inject({ method: 'GET', url: `/api/v1/runs/failing-${status}` })).json<RunDetailDto>()
    // A finished run reports its failures in error, never twice.
    expect(body.providerFailures).toEqual(shown ? failures : null)
  })

  it('is null for a running run with no failures yet', async () => {
    db.insert(runs).values({ id: 'quiet-running', projectId: 'counts-project', kind: RunKinds['answer-visibility'], status: RunStatuses.running, trigger: RunTriggers.manual, createdAt: NOW }).run()
    const body = (await app.inject({ method: 'GET', url: '/api/v1/runs/quiet-running' })).json<RunDetailDto>()
    expect(body.providerFailures).toBeNull()
  })
})

describe('GET /runs/:id planned answers', () => {
  it('reports the answers a sweep planned once it recorded them, and omits the field before then', async () => {
    db.insert(runs).values([
      { id: 'planned', projectId: 'counts-project', kind: RunKinds['answer-visibility'], status: RunStatuses.running, trigger: RunTriggers.manual, plannedAnswers: 6, createdAt: NOW },
      { id: 'unplanned', projectId: 'counts-project', kind: RunKinds['answer-visibility'], status: RunStatuses.queued, trigger: RunTriggers.manual, createdAt: NOW },
    ]).run()
    const planned = (await app.inject({ method: 'GET', url: '/api/v1/runs/planned' })).json<RunDetailDto>()
    expect(planned.plannedAnswers).toBe(6)
    const unplanned = (await app.inject({ method: 'GET', url: '/api/v1/runs/unplanned' })).json<RunDetailDto>()
    expect(unplanned).not.toHaveProperty('plannedAnswers')
  })
})

describe('GET /runs/:id/completeness capture status counts', () => {
  // [answer id, query, provider, capture status]; null is an answer stored before capture status existed.
  const ANSWERS: Array<[string, string, string, CitedUrlCaptureStatus | null]> = [
    ['g1', 'first', 'gemini', 'complete'], ['g2', 'second', 'gemini', 'complete'], ['g3', 'third', 'gemini', 'partial'], ['g4', 'unobserved', 'gemini', 'failed'],
    ['o1', 'first', 'openai', 'complete'], ['o2', 'second', 'openai', null],
    ['p1', 'first', 'perplexity', 'unsupported'],
  ]

  it.each([false, true])('counts the stored answers of one run per provider, with or without a plan (Advanced=%s)', async advanced => {
    seedRun('counted', advanced)
    db.insert(runs).values([
      { id: 'other', projectId: 'counts-project', kind: RunKinds['answer-visibility'], status: RunStatuses.completed, trigger: RunTriggers.manual, createdAt: NOW },
      { id: 'empty', projectId: 'counts-project', kind: RunKinds['answer-visibility'], status: RunStatuses.completed, trigger: RunTriggers.manual, createdAt: NOW },
    ]).run()
    for (const [id, queryId, provider, captureStatus] of ANSWERS) {
      seedSnapshot({ id, runId: 'counted', queryId, provider, captureStatus, citationState: CitationStates['not-cited'] })
    }
    seedSnapshot({ id: 'elsewhere', runId: 'other', queryId: 'first', captureStatus: 'failed', citationState: CitationStates['not-cited'] })
    const read = async (runId: string) => runCompletenessDtoSchema.parse((await app.inject({ method: 'GET', url: `/api/v1/runs/${runId}/completeness` })).json())

    const counted = await read('counted')
    expect(counted.planned).toBe(advanced)
    expect(counted.capture).toEqual({
      answers: 7,
      byProvider: [
        { provider: 'gemini', answers: 4, complete: 2, partial: 1, failed: 1, unsupported: 0, notRecorded: 0 },
        { provider: 'openai', answers: 2, complete: 1, partial: 0, failed: 0, unsupported: 0, notRecorded: 1 },
        { provider: 'perplexity', answers: 1, complete: 0, partial: 0, failed: 0, unsupported: 1, notRecorded: 0 },
      ],
    })
    expect((await read('empty')).capture).toEqual({ answers: 0, byProvider: [] })
  })
})
