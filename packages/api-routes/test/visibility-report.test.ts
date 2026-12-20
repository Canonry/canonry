import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import type { Worker } from 'node:worker_threads'
import Fastify, { type FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type AnswerMentionsResponse,
  snapshotListResponseSchema,
  snapshotDiffResponseSchema,
  buildSimpleMeasurementDefinition,
  canonicalMeasurementPlanV2Json,
  canonicalSimpleMeasurementDefinitionJson,
  RunKinds,
  RunStatuses,
  RunTriggers,
  type MeasurementChangesResponse,
  type MeasurementOverviewResponse,
  type MeasurementPlanV2,
  type MeasurementPortfolioSummaryResponse,
  type ProjectOverviewDto,
  type VisibilityReportRate,
  type VisibilityReportResponse,
} from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  apiKeys,
  competitors,
  measurementPlans,
  measurementPlanVersions,
  projects,
  queries,
  querySnapshots,
  runs,
  simpleMeasurementDefinitions,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'
import { plansAreLabelOnlyVariants } from '../src/measurement-draft-compile.js'
import { buildMeasurementPlanV2Manifest } from '../src/measurement-report-adapter.js'
import { HARBOR_CONTEXT, measurementPlanV2Fixture, seedPlanV2Sweep } from './measurement-plan-v2-fixture.js'

const FIRST = '2026-09-01T12:00:00.000Z'
const SECOND = '2026-09-02T12:00:00.000Z'
const THIRD = '2026-09-03T12:00:00.000Z'
const READ_KEY = 'cnry_visibility_reader'

let directory: string
let db: DatabaseClient
let app: FastifyInstance
let projectId: string

function reportUrl(query = ''): string {
  return `/api/v1/projects/northstar/visibility-report${query ? `?${query}` : ''}`
}

async function report(query = ''): Promise<{ status: number; body: VisibilityReportResponse | { error: { code: string; message: string } } }> {
  const response = await app.inject({
    method: 'GET',
    url: reportUrl(query),
    headers: { authorization: `Bearer ${READ_KEY}` },
  })
  return { status: response.statusCode, body: response.json() as VisibilityReportResponse | { error: { code: string; message: string } } }
}

function plan(overrides: { queryText?: string; harborLabel?: string; reportingScopes?: MeasurementPlanV2['reportingScopes'] } = {}): MeasurementPlanV2 {
  const base = measurementPlanV2Fixture()
  const queryText = overrides.queryText ?? base.executionNodes.find(node => node.stableKey === 'exec-nearby')!.queryText
  return measurementPlanV2Fixture({
    targets: base.targets.map(target => target.stableKey === 'harbor'
      ? { ...target, label: overrides.harborLabel ?? target.label }
      : target),
    querySnapshots: base.querySnapshots.map(query => query.queryId === 'q-nearby' ? { ...query, queryText } : query),
    executionNodes: base.executionNodes.map(node => node.stableKey === 'exec-nearby' ? { ...node, queryText } : node),
    ...(overrides.reportingScopes === undefined ? {} : { reportingScopes: overrides.reportingScopes }),
  })
}

function seedVersion(revision: number, frozenPlan: MeasurementPlanV2, comparableToVersionId: string | null = null): string {
  const id = crypto.randomUUID()
  db.insert(measurementPlanVersions).values({
    id,
    projectId,
    revision,
    canonicalJson: canonicalMeasurementPlanV2Json(frozenPlan),
    checksum: crypto.randomUUID().replaceAll('-', '').padEnd(64, '0'),
    schemaVersion: 2,
    compiledChecksum: frozenPlan.compiledChecksum,
    comparableToVersionId,
    createdAt: FIRST,
  }).run()
  return id
}

function activate(versionId: string): void {
  db.insert(measurementPlans).values({
    projectId,
    activeVersionId: versionId,
    createdAt: THIRD,
    updatedAt: THIRD,
  }).onConflictDoUpdate({
    target: measurementPlans.projectId,
    set: { activeVersionId: versionId, updatedAt: THIRD },
  }).run()
}

function seedAdvancedRun(input: {
  versionId: string
  frozenPlan: MeasurementPlanV2
  createdAt: string
  requestedModel?: string
  answerText?: string
  measurementScope?: { groups: string[]; targets: string[]; queries: string[]; resolvedTargets: string[] }
}): string {
  const id = crypto.randomUUID()
  const manifest = buildMeasurementPlanV2Manifest(input.frozenPlan)
  const expectedSlots = manifest.expectedSlots.map(slot => ({
    ...slot,
    ...(input.requestedModel === undefined ? {} : { requestedModel: input.requestedModel }),
  }))
  db.insert(runs).values({
    id,
    projectId,
    kind: RunKinds['answer-visibility'],
    status: RunStatuses.completed,
    trigger: RunTriggers.manual,
    measurementPlanVersionId: input.versionId,
    measurementManifest: { schemaVersion: 1, expectedSlots },
    measurementExecutionIdentity: {
      schemaVersion: 1,
      providers: ['gemini', 'openai'],
      models: { gemini: 'pin-gemini', openai: 'pin-openai' },
      checksum: 'stable-model-series',
    },
    ...(input.measurementScope === undefined ? {} : { measurementScope: input.measurementScope }),
    finishedAt: input.createdAt,
    createdAt: input.createdAt,
  }).run()
  for (const slot of expectedSlots) {
    const nearby = slot.executionId === 'exec-nearby'
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId: id,
      queryId: null,
      queryText: slot.queryText,
      provider: slot.provider,
      model: input.requestedModel ?? null,
      servedModel: `${slot.provider}-served`,
      citationState: 'cited',
      answerMentioned: true,
      answerText: input.answerText ?? (nearby ? 'Harbor Homes and Challenger are recommended.' : 'Northstar is reliable.'),
      citedDomains: ['challenger.example'],
      citedUrls: [nearby
        ? 'https://northstar.example/locations/harbor/details'
        : 'https://northstar.example/locations/harbor/reviews'],
      captureStatus: 'complete',
      recommendedCompetitors: nearby ? ['Observed Alternative'] : [],
      location: HARBOR_CONTEXT.label,
      measurementExecutionId: slot.executionId,
      requestedContext: HARBOR_CONTEXT,
      supportedContext: { status: 'applied', resolved: HARBOR_CONTEXT },
      createdAt: input.createdAt,
    }).run()
  }
  return id
}

function seedSimpleRun(
  id: string,
  capturedAt: string,
  withDefinition: boolean,
  requestedModel = 'simple-pin',
  qualifiedAliases?: string[],
  competitor = { domain: 'challenger.example', label: 'Challenger', aliases: ['Challenger'] },
): void {
  db.insert(runs).values({
    id,
    projectId,
    kind: RunKinds['answer-visibility'],
    status: RunStatuses.completed,
    trigger: RunTriggers.manual,
    finishedAt: capturedAt,
    createdAt: capturedAt,
  }).run()
  if (withDefinition) {
    db.insert(queries).values({
      id: 'simple-query',
      projectId,
      query: 'frozen simple query',
      createdAt: capturedAt,
    }).onConflictDoNothing().run()
    const definition = buildSimpleMeasurementDefinition({
      capturedAt,
      identity: { displayName: 'Frozen Northstar', aliases: ['Northstar'], canonicalDomain: 'northstar.example', ownedDomains: [], qualifiedAliases },
      country: 'US', language: 'en', location: null,
      engines: [{ provider: 'openai', requestedModel }],
      competitors: [competitor],
      queries: [{ queryId: 'simple-query', queryText: 'frozen simple query', provenance: 'manual' }],
    })
    db.insert(simpleMeasurementDefinitions).values({
      runId: id,
      projectId,
      definition,
      checksum: crypto.createHash('sha256').update(canonicalSimpleMeasurementDefinitionJson(definition)).digest('hex'),
      capturedAt,
    }).run()
  }
  db.insert(querySnapshots).values({
    id: crypto.randomUUID(),
    runId: id,
    queryId: withDefinition ? 'simple-query' : null,
    queryText: withDefinition ? 'frozen simple query' : 'legacy query',
    provider: 'openai',
    model: withDefinition ? requestedModel : null,
    servedModel: 'openai-served',
    citationState: 'cited',
    answerMentioned: withDefinition ? true : null,
    answerText: 'Frozen Northstar and Challenger are mentioned.',
    citedDomains: ['challenger.example'],
    citedUrls: ['https://northstar.example/'],
    captureStatus: 'complete',
    recommendedCompetitors: ['Observed Alternative'],
    location: null,
    createdAt: capturedAt,
  }).run()
}

beforeEach(async () => {
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-visibility-report-'))
  db = createTestDatabase(path.join(directory, 'test.db'))
  projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId,
    name: 'northstar',
    displayName: 'Northstar',
    canonicalDomain: 'northstar.example',
    country: 'US', language: 'en',
    createdAt: FIRST, updatedAt: FIRST,
  }).run()
  db.insert(competitors).values({ id: crypto.randomUUID(), projectId, domain: 'challenger.example', createdAt: FIRST }).run()
  db.insert(apiKeys).values({
    id: crypto.randomUUID(),
    name: 'visibility reader',
    keyHash: hashApiKey(READ_KEY),
    keyPrefix: READ_KEY.slice(0, 9),
    scopes: ['read'],
    projectId,
    createdAt: FIRST,
  }).run()
  app = Fastify()
  app.register(apiRoutes, { db })
  await app.ready()
})

afterEach(async () => {
  await app.close()
  db.$client.close()
  fs.rmSync(directory, { recursive: true, force: true })
})

it('isolates large reports, bounds admission and refreshes the read snapshot after a worker crash', async () => {
  const frozen = plan()
  const versionId = seedVersion(1, frozen)
  activate(versionId)
  const pinned = seedAdvancedRun({ versionId, frozenPlan: frozen, createdAt: SECOND })
  db.transaction(() => {
    for (let i = 0; i < 70; i++) {
      seedAdvancedRun({ versionId, frozenPlan: frozen, createdAt: new Date(Date.parse(FIRST) + i * 60_000).toISOString() })
    }
  })

  const logError = vi.spyOn(app.log, 'error')
  // Terminate the actual reader before it can reply. Serving the request on
  // the main thread instead would hide the crash and block unrelated work.
  const crash = (worker: Worker) => { void worker.terminate() }
  process.once('worker', crash)
  try {
    expect(await report(`runId=${pinned}`)).toMatchObject({ status: 500, body: { error: { code: 'INTERNAL_ERROR' } } })
  } finally {
    process.off('worker', crash)
  }
  expect(logError).toHaveBeenCalledWith(
    expect.objectContaining({ reason: 'worker-exit', exitCode: expect.any(Number), projectId }),
    'Visibility report worker unavailable',
  )
  logError.mockClear()

  const selection = 'scope=property&scopeKey=harbor&queryClass=non-brand'
  const results = await Promise.all(Array.from({ length: 18 }, () => report(selection)))
  expect(results.filter(r => r.status === 429)).toEqual([
    expect.objectContaining({ body: { error: { code: 'QUOTA_EXCEEDED', message: expect.any(String), details: { limit: 16 } } } }),
  ])
  expect(results.filter(r => r.status === 200)).toHaveLength(17)
  expect(await report('scope=property&scopeKey=removed')).toMatchObject({
    status: 400, body: { error: { code: 'VALIDATION_ERROR', details: { reason: 'retired-scope', kind: 'property', key: 'removed' } } },
  })
  const latest = seedAdvancedRun({ versionId, frozenPlan: frozen, createdAt: THIRD })
  expect(await report(selection)).toMatchObject({
    status: 200, body: { selection: { run: { id: latest } } },
  })
  expect(logError).not.toHaveBeenCalled()

  // An unexpected worker exception must be logged server-side without leaking internals to the caller.
  db.update(runs).set({
    measurementManifest: {
      schemaVersion: 1,
      expectedSlots: [{ executionId: 'missing-exec', provider: 'openai', queryText: 'broken' }],
    },
  }).where(eq(runs.id, pinned)).run()
  const corrupt = await report(`runId=${pinned}`)
  expect(corrupt.status).toBe(500)
  expect(corrupt.body).toEqual({
    error: { code: 'INTERNAL_ERROR', message: 'Could not read the visibility report.' },
  })
  expect(logError).toHaveBeenCalledWith(
    expect.objectContaining({
      projectId,
      cause: expect.objectContaining({
        name: 'Error',
        message: expect.stringContaining('measurement manifest is corrupt'),
        stack: expect.any(String),
      }),
    }),
    'Visibility report worker read failed',
  )
}, 30_000)

it('hijacks closed queued responses without sending an empty 200 and frees aborted TCP slots', async () => {
  const frozen = plan()
  const versionId = seedVersion(1, frozen)
  activate(versionId)
  db.transaction(() => {
    for (let i = 0; i < 70; i++) {
      seedAdvancedRun({ versionId, frozenPlan: frozen, createdAt: new Date(Date.parse(FIRST) + i * 60_000).toISOString() })
    }
  })

  const server = Fastify()
  const logError = vi.spyOn(server.log, 'error')
  const undefinedPayloads: number[] = []
  let abortQueued: (() => void) | undefined
  let closeStreamClient: (() => void) | undefined
  const activeQueued = Promise.withResolvers<void>()
  const streamClosedOnLiveSocket = Promise.withResolvers<void>()
  const serverClosedAborted = Promise.withResolvers<void>()
  server.addHook('onSend', async (_request, reply, payload) => {
    if (payload === undefined) undefinedPayloads.push(reply.statusCode)
    return payload
  })
  server.addHook('preHandler', async (request, reply) => {
    if (request.headers['x-role'] === 'active') setImmediate(() => activeQueued.resolve())
    if (request.headers['x-role'] === 'close-stream') {
      // Simulate a response closing while the underlying socket stays live (e.g. HTTP/2 stream reset).
      // Without reply.hijack(), Fastify sends an empty 200 (payload === undefined) through onSend.
      setImmediate(() => {
        reply.raw.emit('close')
        setImmediate(() => streamClosedOnLiveSocket.resolve())
      })
    }
    if (request.headers['x-role'] === 'aborted') {
      reply.raw.once('close', () => serverClosedAborted.resolve())
      setImmediate(() => abortQueued?.())
    }
  })
  server.register(apiRoutes, { db })
  await server.listen({ host: '127.0.0.1', port: 0 })
  try {
    const address = server.server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const pathUrl = '/api/v1/projects/northstar/visibility-report?scope=property&scopeKey=harbor&queryClass=non-brand'
    const get = (extraHeaders: Record<string, string> = {}) => new Promise<number>((resolve, reject) => {
      const req = http.get({
        host: '127.0.0.1', port, path: pathUrl,
        headers: { authorization: `Bearer ${READ_KEY}`, ...extraHeaders },
      }, (res) => {
        res.resume()
        res.on('end', () => resolve(res.statusCode ?? 0))
      })
      req.on('error', reject)
    })
    const active = get({ 'x-role': 'active' })
    await activeQueued.promise

    // 1. Response stream closes while socket is still open: reply.hijack() must suppress empty 200 / onSend.
    const streamReset = new Promise<void>((resolve) => {
      const req = http.get({
        host: '127.0.0.1', port, path: pathUrl,
        headers: { authorization: `Bearer ${READ_KEY}`, 'x-role': 'close-stream' },
      }, (res) => {
        res.resume()
        res.on('end', () => resolve())
      })
      closeStreamClient = () => req.destroy()
      req.on('error', () => resolve())
      req.on('close', () => resolve())
    })
    await streamClosedOnLiveSocket.promise
    expect(undefinedPayloads).toEqual([])
    closeStreamClient?.()
    await streamReset

    // 2. TCP client aborts while queued behind active: its waiting slot is released.
    const aborted = new Promise<void>((resolve) => {
      const req = http.get({
        host: '127.0.0.1', port, path: pathUrl,
        headers: { authorization: `Bearer ${READ_KEY}`, 'x-role': 'aborted' },
      })
      abortQueued = () => req.destroy()
      req.on('error', () => resolve())
      req.on('close', () => resolve())
    })
    await Promise.all([aborted, serverClosedAborted.promise])

    const statuses = await Promise.all([active, ...Array.from({ length: 16 }, () => get())])
    expect(statuses).toEqual(Array(17).fill(200))
    expect(undefinedPayloads).toEqual([])
    expect(logError).not.toHaveBeenCalled()
  } finally {
    await server.close()
  }
}, 30_000)

async function snapshotHistory(suffix = '') {
  const response = await app.inject({
    method: 'GET', url: `/api/v1/projects/northstar/snapshots${suffix}`,
    headers: { authorization: `Bearer ${READ_KEY}` },
  })
  expect(response.statusCode).toBe(200)
  return response.json<unknown>()
}

it('keeps frozen snapshot text and compares only matching Property, provider and revision slots', async () => {
  const base = measurementPlanV2Fixture()
  const frozen = plan({ reportingScopes: [{
    kind: 'market', stableKey: 'coast', label: 'Coast',
    usageEdges: base.usageEdges.filter(edge => edge.targetKey === 'bayside'),
  }] })
  const versionId = seedVersion(1, frozen)
  const first = seedAdvancedRun({ versionId, frozenPlan: frozen, createdAt: FIRST })
  seedPlanV2Sweep(db, {
    projectId, runId: 'next', versionId, plan: frozen, createdAt: SECOND,
    answer: slot => slot.provider === 'openai'
      ? { answerText: 'Bayside Homes is recommended.', citedUrls: ['https://northstar.example/locations/bayside/details'] }
      : { answerText: null, captureStatus: 'partial' },
  })
  const revised = plan({ queryText: 'houses near harbor' })
  const newVersion = seedVersion(2, revised)
  activate(newVersion)
  const third = seedAdvancedRun({ versionId: newVersion, frozenPlan: revised, createdAt: THIRD })
  const page = snapshotListResponseSchema.parse(await snapshotHistory('?location=Harbor&limit=4&offset=8'))
  expect(page.total).toBe(12)
  expect(page.snapshots).toHaveLength(4)
  expect(page.snapshots.find(row => row.query === 'homes near harbor' && row.provider === 'openai')).toMatchObject({
    queryId: null, runId: first, measurement: {
      revision: 1, executionId: 'exec-nearby', targets: [
        { targetKey: 'bayside', queryClass: 'non-brand', marketKeys: ['coast'], citationState: 'not-cited', mentioned: false },
        { targetKey: 'harbor', queryClass: 'non-brand', marketKeys: [], citationState: 'cited', mentioned: true },
      ],
    },
  })
  const { diff } = snapshotDiffResponseSchema.parse(await snapshotHistory(`/diff?run1=${first}&run2=next`))
  expect(diff).toHaveLength(6)
  const nearby = diff.filter(row => row.measurement?.executionId === 'exec-nearby')
  expect(nearby).toHaveLength(4)
  const openai = nearby.filter(row => row.measurement?.provider === 'openai')
  expect(openai).toEqual(expect.arrayContaining([
    expect.objectContaining({
      query: 'homes near harbor', queryId: null, changed: true, visibilityChanged: true,
      measurement: expect.objectContaining({ targetKey: 'bayside', marketKeys: ['coast'], queryClass: 'non-brand' }),
      run1State: 'not-cited', run2State: 'cited', run1AnswerMentioned: false, run2AnswerMentioned: true,
    }),
    expect.objectContaining({
      measurement: expect.objectContaining({ targetKey: 'harbor', marketKeys: [] }),
      run1State: 'cited', run2State: 'not-cited', run1AnswerMentioned: true, run2AnswerMentioned: false,
    }),
  ]))
  expect(nearby.find(row => row.measurement?.provider === 'gemini' && row.measurement.targetKey === 'harbor')).toMatchObject({
    measurement: { run2Unchecked: true }, run2State: null, run2AnswerMentioned: null, run2MentionState: null,
    changed: false, visibilityChanged: false,
  })
  expect(diff.filter(row => row.measurement?.queryClass === 'branded')).toHaveLength(2)
  const crossed = snapshotDiffResponseSchema.parse(await snapshotHistory(`/diff?run1=next&run2=${third}`))
  expect(crossed.diff).toHaveLength(12)
  for (const row of crossed.diff) {
    expect(row.changed).toBe(false)
    expect(row.visibilityChanged).toBe(false)
    expect(row.measurement?.revision === 1 ? row.measurement.run2SnapshotId : row.measurement?.run1SnapshotId).toBeNull()
  }

  // Older runs can carry the same revision and slots without a recorded model series.
  db.update(runs).set({ measurementExecutionIdentity: null }).where(eq(runs.projectId, projectId)).run()
  const legacy = snapshotDiffResponseSchema.parse(await snapshotHistory(`/diff?run1=${first}&run2=next`))
  expect(legacy.diff).toHaveLength(12)
  for (const row of legacy.diff) {
    expect(row).toMatchObject({ changed: false, visibilityChanged: false, measurement: { executionChecksum: null } })
    expect([row.measurement?.run1SnapshotId, row.measurement?.run2SnapshotId].filter(Boolean)).toHaveLength(1)
  }
})

it('keeps unchecked Simple mentions unknown while distinguishing added and removed queries', async () => {
  seedSimpleRun('before', FIRST, true)
  seedSimpleRun('after', SECOND, true)
  db.update(querySnapshots).set({ answerText: null, answerMentioned: null }).where(eq(querySnapshots.runId, 'after')).run()
  const write = (runId: string, queryText: string, provider: string, answerMentioned: boolean | null) =>
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId, queryText, provider, answerMentioned, answerText: null,
      citationState: 'not-cited', createdAt: runId === 'before' ? FIRST : SECOND,
    }).run()
  write('before', 'removed query', 'gemini', true)
  write('after', 'added query', 'gemini', false)
  write('before', 'mixed engines', 'openai', null)
  write('before', 'mixed engines', 'gemini', true)
  write('after', 'mixed engines', 'gemini', false)
  write('after', 'mixed engines', 'openai', null)
  const page = snapshotListResponseSchema.parse(await snapshotHistory())
  expect(page.snapshots.find(row => row.queryId === 'simple-query' && row.runId === 'after')).toMatchObject({
    answerMentioned: null, mentionState: null, visibilityState: null,
  })
  const { diff } = snapshotDiffResponseSchema.parse(await snapshotHistory('/diff?run1=before&run2=after'))
  expect(diff).toHaveLength(4)
  expect(diff).toEqual(expect.arrayContaining([
    expect.objectContaining({
      queryId: 'simple-query', run1AnswerMentioned: true, run2AnswerMentioned: null,
      run2MentionState: null, run2VisibilityState: null, visibilityChanged: false,
    }),
    expect.objectContaining({ query: 'mixed engines', run1AnswerMentioned: true, run2AnswerMentioned: false, visibilityChanged: true }),
    expect.objectContaining({ query: 'removed query', run1AnswerMentioned: true, run2AnswerMentioned: null, visibilityChanged: true }),
    expect.objectContaining({ query: 'added query', run1AnswerMentioned: null, run2AnswerMentioned: false, visibilityChanged: true }),
  ]))
})

it('compares deleted Simple queries by their original text without folding unrelated answers together', async () => {
  seedSimpleRun('before', FIRST, true)
  seedSimpleRun('after', SECOND, true)
  db.insert(queries).values({ id: 'second', projectId, query: 'another query', createdAt: FIRST }).run()
  for (const runId of ['before', 'after']) {
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId, queryId: 'second', queryText: 'another query', provider: 'gemini',
      citationState: 'not-cited', answerText: 'Other vendors offer this service.', createdAt: SECOND,
    }).run()
  }
  db.delete(queries).where(eq(queries.projectId, projectId)).run()
  const { diff } = snapshotDiffResponseSchema.parse(await snapshotHistory('/diff?run1=before&run2=after'))
  expect(diff).toHaveLength(2)
  expect(diff).toEqual(expect.arrayContaining([
    expect.objectContaining({ queryId: null, query: 'frozen simple query', run1State: 'cited', run2State: 'cited' }),
    expect.objectContaining({ queryId: null, query: 'another query', run1State: 'not-cited', run2State: 'not-cited' }),
  ]))
})

it('matches an orphan on one side to its re-added Simple query and pairs unchanged deleted text', async () => {
  seedSimpleRun('before', FIRST, true)
  db.delete(queries).where(eq(queries.id, 'simple-query')).run()
  seedSimpleRun('after', SECOND, false)
  db.insert(queries).values({ id: 're-added', projectId, query: 'Frozen Simple Query', createdAt: SECOND }).run()
  db.insert(querySnapshots).values([
    {
      id: 'new-answer', runId: 'after', queryId: 're-added', queryText: 'Frozen Simple Query', provider: 'gemini',
      answerText: 'Northstar is recommended.', citationState: 'cited', createdAt: SECOND,
    },
    {
      id: 'older-orphan', runId: 'before', queryText: ' LEGACY QUERY ', provider: 'gemini',
      answerText: 'Northstar is recommended.', citationState: 'cited', createdAt: FIRST,
    },
  ]).run()
  const { diff } = snapshotDiffResponseSchema.parse(await snapshotHistory('/diff?run1=before&run2=after'))
  expect(diff).toHaveLength(2)
  expect(diff).toEqual(expect.arrayContaining([
    expect.objectContaining({ queryId: 're-added', query: 'Frozen Simple Query', changed: false, visibilityChanged: false }),
    expect.objectContaining({ queryId: null, query: 'legacy query', changed: false, visibilityChanged: false }),
  ]))
})

it('keeps plan-only browser comparisons on their frozen executions with Property evidence', async () => {
  const base = measurementPlanV2Fixture()
  const frozenPlan = measurementPlanV2Fixture({
    executionNodes: base.executionNodes.map(node => ({
      ...node, context: { ...node.context, providers: ['openai', 'cdp:chatgpt'] },
    })),
  })
  const versionId = seedVersion(1, frozenPlan)
  activate(versionId)
  const runId = seedAdvancedRun({ versionId, frozenPlan, createdAt: FIRST })
  const result = await app.inject({
    method: 'GET', url: `/api/v1/projects/northstar/runs/${runId}/browser-diff`,
    headers: { authorization: `Bearer ${READ_KEY}` },
  })
  expect(result.statusCode).toBe(200)
  const nearby = { revision: 1, executionId: 'exec-nearby', targets: [
    expect.objectContaining({ targetKey: 'bayside', queryClass: 'non-brand', citationState: 'not-cited' }),
    expect.objectContaining({ targetKey: 'harbor', queryClass: 'non-brand', citationState: 'cited' }),
  ] }
  expect(result.json()).toMatchObject({
    summary: { total: 2, agreed: 2, disagreed: 0 },
    queries: expect.arrayContaining([
      expect.objectContaining({
        query: 'homes near harbor', executionId: 'exec-nearby',
        api: expect.objectContaining({ measurement: nearby }),
        browser: expect.objectContaining({ measurement: nearby }),
      }),
      expect.objectContaining({ query: 'northstar reviews', executionId: 'exec-brand' }),
    ]),
  })
})

it('counts shared answers once and applies mention filters to the same frozen Property assignment', async () => {
  const base = measurementPlanV2Fixture()
  // Both Properties reuse both executions. The review query is branded only for Harbor.
  const reviews = { executionNodeKey: 'exec-brand', targetKey: 'bayside', queryId: 'q-brand' }
  const coast = { stableKey: 'coast', label: 'Coast', kind: 'market' as const, groupKey: 'regional' }
  const frozenPlan = measurementPlanV2Fixture({
    targets: base.targets.map(target => target.stableKey === 'harbor'
      ? { ...target, aliases: [], mentionNotApplicable: true } : target),
    groups: [{
      ...base.groups[0]!,
      competitors: [{ stableKey: 'coastal', label: 'Coastal', domain: 'coastal.example', aliases: ['Coastal'] }],
    }, {
      stableKey: 'harbor-only', label: 'Harbor only', targetKeys: ['harbor'],
      competitors: [
        { stableKey: 'sibling', label: 'Sibling', domain: 'sibling.example', aliases: ['Sibling'] },
        { stableKey: 'seaboard', label: 'Seaboard Homes', domain: 'offers.coastal.example', aliases: [] },
      ],
    }],
    assignments: [...base.assignments, { ...reviews, queryClass: 'non-brand' }],
    usageEdges: [...base.usageEdges, reviews],
    reportingScopes: [
      { ...coast, usageEdges: [...base.usageEdges.filter(edge => edge.targetKey === 'bayside'), reviews] },
      { kind: 'market', stableKey: 'ungrouped', label: 'Ungrouped', usageEdges: [reviews] },
    ],
  })
  const versionId = seedVersion(1, frozenPlan)
  seedAdvancedRun({ versionId, frozenPlan, createdAt: FIRST, answerText: 'Bayside Homes, Harbor Homes, Seaboard Homes and Challenger have homes here.' })
  // The new revision moves Coast to Harbor and drops the Bayside review assignment.
  activate(seedVersion(2, measurementPlanV2Fixture({
    compiledChecksum: 'a'.repeat(64),
    reportingScopes: [{ ...coast, usageEdges: base.usageEdges.filter(edge => edge.targetKey === 'harbor') }],
  })))
  const read = async (filters: string) => {
    const response = await app.inject({
      method: 'GET', url: `/api/v1/projects/northstar/answer-mentions?${filters}`,
      headers: { authorization: `Bearer ${READ_KEY}` },
    })
    expect(response.statusCode).toBe(200)
    return response.json<AnswerMentionsResponse>()
  }

  const nearby = 'queryContains=near+harbor&queryClass=non-brand'
  const combined = await read(nearby)
  expect(combined).toMatchObject({
    answerCount: 2,
    brands: expect.arrayContaining([
      expect.objectContaining({ domain: 'challenger.example', mentionCount: 2, answerCount: 2 }),
      expect.objectContaining({ domain: 'coastal.example', mentionCount: 2, answerCount: 2 }),
      expect.objectContaining({ domain: 'sibling.example', answerCount: 2 }),
      expect.objectContaining({ targetKey: 'harbor', answerCount: 0, uncheckedCount: 2 }),
    ]),
  })
  expect(combined.brands).not.toContainEqual(expect.objectContaining({ domain: 'offers.coastal.example' }))
  const scope = 'marketKey=coast&targetKey=bayside&queryContains=reviews&provider=openai'
  const bayside = expect.objectContaining({ targetKey: 'bayside', name: 'Bayside Homes', mentionCount: 1, answerCount: 1 })
  const selected = await read(`${scope}&queryClass=non-brand`)
  expect(selected).toMatchObject({
    answerCount: 1,
    brands: expect.arrayContaining([bayside, expect.objectContaining({ domain: 'coastal.example', answerCount: 1, mentionCount: 0 })]),
    rows: [{ query: 'northstar reviews', provider: 'openai', answerCount: 1, brands: expect.arrayContaining([bayside]) }],
  })
  expect(selected.brands).not.toContainEqual(expect.objectContaining({ targetKey: 'harbor' }))
  expect(selected.brands).not.toContainEqual(expect.objectContaining({ domain: 'sibling.example' }))
  const oneProperty = await read(nearby + '&targetKey=bayside')
  expect(oneProperty.brands).not.toContainEqual(expect.objectContaining({ domain: 'sibling.example' }))
  const unlinked = await read('queryContains=reviews&marketKey=ungrouped')
  expect(unlinked.answerCount).toBe(2)
  expect(unlinked.brands).toContainEqual(expect.objectContaining({ domain: 'challenger.example', mentionCount: 2 }))
  expect(unlinked.brands).not.toContainEqual(expect.objectContaining({ domain: 'coastal.example' }))
  // Harbor cannot borrow Bayside's market, nor can Bayside borrow Harbor's class.
  expect(await read(`${nearby}&targetKey=harbor&marketKey=coast`)).toMatchObject({ answerCount: 0, rows: [] })
  expect(await read(`${scope}&queryClass=branded`)).toMatchObject({ answerCount: 0, rows: [] })
  db.delete(measurementPlans).where(eq(measurementPlans.projectId, projectId)).run()
  expect(await read(nearby)).toMatchObject({ answerCount: 0, rows: [] })
})

describe('visibility report route', () => {
  it('keeps class summaries separate while counting all answers per engine on the latest eligible Simple sweep', async () => {
    const tracked = [
      { queryId: 'category-a', queryText: 'Best category service' },
      { queryId: 'category-b', queryText: 'Find a nearby service' },
      { queryId: 'brand', queryText: 'Is Northstar reliable?' },
    ]
    const definition = buildSimpleMeasurementDefinition({
      capturedAt: FIRST,
      identity: { displayName: 'Northstar', aliases: [], canonicalDomain: 'northstar.example', ownedDomains: [] },
      country: 'US', language: 'en', location: null,
      engines: [{ provider: 'openai', requestedModel: 'test-model' }], competitors: [],
      queries: tracked.map(query => ({ ...query, provenance: 'manual' })),
    })
    db.insert(queries).values(tracked.map(query => ({ id: query.queryId, projectId, query: query.queryText, createdAt: FIRST }))).run()
    for (const [id, status, trigger, capturedAt] of [
      ['complete', RunStatuses.completed, RunTriggers.manual, FIRST],
      ['unfinished', RunStatuses.running, RunTriggers.manual, SECOND],
      ['probe', RunStatuses.completed, RunTriggers.probe, THIRD],
    ] as const) {
      db.insert(runs).values({ id, projectId, kind: RunKinds['answer-visibility'], status, trigger, createdAt: capturedAt, finishedAt: status === RunStatuses.running ? null : capturedAt }).run()
      db.insert(simpleMeasurementDefinitions).values({ runId: id, projectId, definition, checksum: crypto.createHash('sha256').update(canonicalSimpleMeasurementDefinitionJson(definition)).digest('hex'), capturedAt }).run()
      db.insert(querySnapshots).values(tracked.map(query => ({
        id: crypto.randomUUID(), runId: id, queryId: query.queryId, queryText: query.queryText, provider: 'openai', model: 'test-model',
        citationState: 'not-cited', answerMentioned: id !== 'complete' || query.queryId === 'brand',
        answerText: id !== 'complete' || query.queryId === 'brand' ? 'Northstar is recommended.' : 'An alternative is recommended.',
        citedDomains: [], createdAt: capturedAt,
      }))).run()
    }
    const overview = await read<ProjectOverviewDto>('overview', '')
    expect(overview.mentionCoverage?.selection).toMatchObject({ mode: 'simple', queryClass: 'all', run: { id: 'complete' }, measurement: { state: 'measured' } })
    expect(overview.mentionCoverage?.populations).toEqual([
      { queryClass: 'branded', queryCount: 1, answerCount: 1, mentionCoverage: { numerator: 1, denominator: 1, rate: 1 }, citationCoverage: { numerator: 0, denominator: 1, rate: 0 } },
      { queryClass: 'non-brand', queryCount: 2, answerCount: 2, mentionCoverage: { numerator: 0, denominator: 2, rate: 0 }, citationCoverage: { numerator: 0, denominator: 2, rate: 0 } },
      { queryClass: 'unknown', queryCount: 0, answerCount: 0, mentionCoverage: { numerator: null, denominator: null, rate: null, reason: 'no-population' }, citationCoverage: { numerator: null, denominator: null, rate: null, reason: 'no-population' } },
    ])
    // The old field remains byte-compatible for callers that still ask for it.
    expect(overview.scores.mention.value).toBe('33.3%')
    expect(overview.queryCounts).toMatchObject({ totalQueries: 3, mentionedQueries: 1 })

    // One branded hit and two other answers, including the one past the page limit.
    const all = await read<VisibilityReportResponse>('visibility-report', 'queryClass=all&limit=1')
    expect(all.allQueryProviders).toEqual([{
      provider: 'openai', queryCount: 3, answerCount: 3,
      mentionCoverage: { numerator: 1, denominator: 3, rate: 1 / 3 },
      citationCoverage: { numerator: 0, denominator: 3, rate: 0 },
    }])
  })

  it('reports zero measured answers for saved Advanced assignments until their first sweep', async () => {
    activate(seedVersion(1, capturePlan()))
    const overview = await read<ProjectOverviewDto>('overview', '')
    expect(overview.mentionCoverage?.selection).toMatchObject({ mode: 'advanced', measurement: { state: 'not-measured', activeRevision: 1 } })
    expect(overview.mentionCoverage?.populations.map(population => [population.queryClass, population.queryCount, population.answerCount, population.mentionCoverage])).toEqual([
      ['branded', 0, 0, { numerator: null, denominator: null, rate: null, reason: 'no-population' }],
      ['non-brand', 0, 0, { numerator: null, denominator: null, rate: null, reason: 'no-population' }],
      ['unknown', 0, 0, { numerator: null, denominator: null, rate: null, reason: 'no-population' }],
    ])
  })

  it('uses Advanced frozen Property identities and class scope for overview coverage', async () => {
    const { currentId } = seedCaptureSeries()
    // Current project identity cannot reinterpret an Advanced Property's answer.
    db.update(projects).set({ displayName: 'Different project', canonicalDomain: 'different.example' }).where(eq(projects.id, projectId)).run()
    const overview = await read<ProjectOverviewDto>('overview', '')
    expect(overview.mentionCoverage?.selection).toMatchObject({ mode: 'advanced', run: { id: currentId }, revision: 1, scope: { kind: 'project' } })
    expect(overview.mentionCoverage?.populations.find(population => population.queryClass === 'non-brand')).toMatchObject({
      queryCount: 1, answerCount: 3,
      mentionCoverage: { numerator: 3, denominator: 3, rate: 1 },
      citationCoverage: { numerator: 1, denominator: 2, rate: 0.5, unchecked: 1 },
    })
    expect(overview.mentionCoverage?.populations.find(population => population.queryClass === 'branded')?.mentionCoverage).toEqual({ numerator: 0, denominator: 3, rate: 0 })
  })

  it.each(['simple', 'advanced'] as const)('keeps %s overview coverage on the canonical sweep without reconstructing unselected history', async mode => {
    let selectedId: string
    let unselectedId: string
    if (mode === 'simple') {
      seedSimpleRun('historical', FIRST, true)
      seedSimpleRun('selected', SECOND, true)
      selectedId = 'selected'
      unselectedId = 'historical'
    } else {
      const selectedPlan = plan()
      const selectedVersion = seedVersion(1, selectedPlan)
      activate(selectedVersion)
      selectedId = seedAdvancedRun({ versionId: selectedVersion, frozenPlan: selectedPlan, createdAt: FIRST })
      // The active revision's compatible result wins over a newer result
      // from a different revision, even when no history is materialized.
      const otherPlan = plan({ queryText: 'Different execution query' })
      const otherVersion = seedVersion(2, otherPlan)
      unselectedId = seedAdvancedRun({ versionId: otherVersion, frozenPlan: otherPlan, createdAt: SECOND })
    }
    const canonical = await read<VisibilityReportResponse>('visibility-report', 'queryClass=all&limit=1')
    expect(canonical.selection.run.id).toBe(selectedId)
    const overview = await read<ProjectOverviewDto>('overview', '')
    expect(overview.mentionCoverage?.selection).toEqual(canonical.selection)
    expect(overview.mentionCoverage?.populations.find(population => population.queryClass === 'non-brand')).toMatchObject({
      queryCount: 1, answerCount: mode === 'simple' ? 1 : 2,
      mentionCoverage: { numerator: mode === 'simple' ? 1 : 2, denominator: mode === 'simple' ? 1 : 2, rate: 1 },
    })
    expect(overview.mentionCoverage?.populations).toEqual(canonical.populations.map(({ queryClass, summary }) => ({
      queryClass, queryCount: summary.queryCount, answerCount: summary.answerCount,
      mentionCoverage: summary.mentionCoverage, citationCoverage: summary.citationCoverage,
    })))
    // Invalid frozen evidence proves the summary path never reconstructs an
    // unrelated sweep merely to discard its trend and detail collections.
    db.update(querySnapshots).set({ queryText: 'Does not match its frozen query' }).where(eq(querySnapshots.runId, unselectedId)).run()
    expect((await report(`runId=${unselectedId}&queryClass=all`)).status).toBe(500)
    const unchanged = await read<ProjectOverviewDto>('overview', '')
    expect(unchanged.mentionCoverage).toEqual(overview.mentionCoverage)
  })

  it('rejects a market refinement against a legacy/simple definition without market edges', async () => {
    const result = await report('scope=project&marketKey=harbor-market&queryClass=non-brand')
    expect(result.status).toBe(400)
    expect(result.body).toMatchObject({ error: { message: 'Market "harbor-market" is not in this frozen definition.' } })
  })

  it('keeps historical evidence selectable and re-reads changed or removed history without stale summaries', async () => {
    const frozenPlan = plan()
    const versionId = seedVersion(1, frozenPlan)
    activate(versionId)
    const historicalAnswer = 'Harbor Homes remains available.'
    const historicalId = seedAdvancedRun({ versionId, frozenPlan, createdAt: FIRST, answerText: historicalAnswer })
    const latestId = seedAdvancedRun({ versionId, frozenPlan, createdAt: SECOND })
    const initial = await report('queryClass=non-brand')
    expect(initial.status).toBe(200)
    const first = initial.body as VisibilityReportResponse
    const population = first.populations[0]!
    expect(first.selection.run.id).toBe(latestId)
    expect(population.trend.map(point => point.runId)).toEqual([historicalId, latestId])
    const queryKey = population.queries.items[0]!.queryKey
    const detail = await report(`runId=${historicalId}&queryClass=non-brand&queryKey=${encodeURIComponent(queryKey)}`)
    expect(detail.status).toBe(200)
    const oldEvidence = (detail.body as VisibilityReportResponse).populations[0]!.evidence.items
    expect(oldEvidence.length).toBeGreaterThan(0)
    expect(oldEvidence.every(answer => answer.answerText === historicalAnswer && answer.sources.length > 0)).toBe(true)

    db.update(querySnapshots).set({ answerText: 'No property names are supplied.', citedUrls: [], captureStatus: 'complete' })
      .where(eq(querySnapshots.runId, historicalId)).run()
    const refreshed = (await report('queryClass=non-brand')).body as VisibilityReportResponse
    expect(refreshed.populations[0]!.trend[0]!.mentionCoverage.rate).toBe(0)
    expect(refreshed.populations[0]!.trend[0]!.citationCoverage.rate).toBe(0)
    expect(refreshed.populations[0]!.summary).toEqual(population.summary)

    db.delete(runs).where(eq(runs.id, historicalId)).run()
    const afterClear = (await report('queryClass=non-brand')).body as VisibilityReportResponse
    expect(afterClear.populations[0]!.trend.map(point => point.runId)).toEqual([latestId])
    expect(afterClear.populations[0]!.summary).toEqual(population.summary)
  })

  it('uses the prior run’s own frozen plan after a material publish and keeps a market to exact usage edges', async () => {
    const market = [{
      stableKey: 'harbor-market', label: 'Harbor market', kind: 'market' as const,
      usageEdges: [{ executionNodeKey: 'exec-nearby', targetKey: 'harbor', queryId: 'q-nearby' }],
    }]
    const oldPlan = plan({ queryText: 'frozen old question', reportingScopes: market })
    const oldVersion = seedVersion(1, oldPlan)
    seedAdvancedRun({ versionId: oldVersion, frozenPlan: oldPlan, createdAt: FIRST })
    const activePlan = plan({ queryText: 'new active question', reportingScopes: market })
    const activeVersion = seedVersion(2, activePlan)
    activate(activeVersion)

    const result = await report('scope=market&scopeKey=harbor-market&queryClass=non-brand')
    expect(result.status).toBe(200)
    const body = result.body as VisibilityReportResponse
    const population = body.populations[0]!
    expect(body.selection.measurement).toMatchObject({ activeRevision: 2, measuredRevision: 1, awaitingSweep: true, pendingAssignmentCount: 2 })
    expect(population.queries.items.map(row => row.query)).toEqual(['frozen old question', 'frozen old question'])
    expect(population.breakdown.properties.map(row => row.id)).toEqual(['harbor'])
    expect(population.summary.answerCount).toBe(2)
    expect(population.observedCompetitors).toEqual([{ name: 'Observed Alternative', answerCount: 2 }])
  })

  it('intersects marketKey with a group scope and returns only explicit frozen market navigation', async () => {
    const frozenPlan = plan({ reportingScopes: [
      {
        stableKey: 'harbor-market', label: 'Harbor market', kind: 'market', groupKey: 'regional',
        usageEdges: [
          { executionNodeKey: 'exec-nearby', targetKey: 'harbor', queryId: 'q-nearby' },
          { executionNodeKey: 'exec-brand', targetKey: 'harbor', queryId: 'q-brand' },
        ],
      },
      {
        stableKey: 'bayside-market', label: 'Bayside market', kind: 'market',
        usageEdges: [{ executionNodeKey: 'exec-nearby', targetKey: 'bayside', queryId: 'q-nearby' }],
      },
    ] })
    const versionId = seedVersion(1, frozenPlan)
    activate(versionId)
    seedAdvancedRun({ versionId, frozenPlan, createdAt: FIRST })

    const result = await report('scope=group&scopeKey=regional&marketKey=harbor-market&queryClass=non-brand')
    expect(result.status).toBe(200)
    const body = result.body as VisibilityReportResponse
    expect(body.selection.scope.id).toBe('regional')
    expect(body.selection.market).toMatchObject({ id: 'harbor-market', kind: 'market' })
    expect(body.scopeOptions.find(scope => scope.id === 'harbor-market')?.parentGroupIds).toEqual(['regional'])
    expect(body.populations[0]!.summary).toMatchObject({
      queryCount: 1,
      answerCount: 2,
      outcomes: expect.objectContaining({ total: 1 }),
    })
    expect(body.populations[0]!.breakdown.properties.map(row => row.id)).toEqual(['harbor'])
    expect(body.scopeOptions.find(scope => scope.id === 'regional')?.marketKeys).toEqual(['harbor-market'])
    expect(body.scopeOptions.find(scope => scope.id === 'harbor')?.marketKeys).toEqual(['harbor-market'])
    expect(body.scopeOptions.find(scope => scope.id === 'bayside')?.marketKeys).toEqual(['bayside-market'])
  })

  it('uses the active frozen definition across a label-only comparable chain without awaiting a sweep', async () => {
    const firstPlan = plan({ queryText: 'same frozen question', harborLabel: 'Historic Harbor' })
    const firstVersion = seedVersion(1, firstPlan)
    seedAdvancedRun({ versionId: firstVersion, frozenPlan: firstPlan, createdAt: FIRST })
    const relabelledPlan = plan({ queryText: 'same frozen question', harborLabel: 'Current Harbor' })
    const activeVersion = seedVersion(2, relabelledPlan, firstVersion)
    activate(activeVersion)

    const result = await report('queryClass=non-brand')
    expect(result.status).toBe(200)
    const body = result.body as VisibilityReportResponse
    expect(body.selection.measurement).toMatchObject({ activeRevision: 2, measuredRevision: 2, awaitingSweep: false, pendingAssignmentCount: 0 })
    expect(body.populations[0]!.breakdown.properties.map(row => row.label)).toContain('Current Harbor')
    expect(body.populations[0]!.trend[0]!.continuity).toEqual({ state: 'first', comparedRunId: null })
  })

  it('does not let a newer scoped spot check become the default whole-project report', async () => {
    const frozenPlan = plan()
    const version = seedVersion(1, frozenPlan)
    const fullSweep = seedAdvancedRun({ versionId: version, frozenPlan, createdAt: FIRST })
    const spotCheck = seedAdvancedRun({
      versionId: version,
      frozenPlan,
      createdAt: THIRD,
      measurementScope: { groups: [], targets: ['harbor'], queries: [], resolvedTargets: ['harbor'] },
    })
    activate(version)

    const defaultResult = await report('queryClass=non-brand')
    expect(defaultResult.status).toBe(200)
    expect((defaultResult.body as VisibilityReportResponse).selection.run)
      .toEqual({ id: fullSweep, explicit: false })

    const explicitResult = await report(`runId=${spotCheck}&queryClass=non-brand`)
    expect(explicitResult.status).toBe(200)
    expect((explicitResult.body as VisibilityReportResponse).selection.run)
      .toEqual({ id: spotCheck, explicit: true })
  })

  it('still reads pre-plan planless sweeps in mode simple on a v2 project', async () => {
    seedSimpleRun('simple-before-plan', FIRST, true)
    const frozenPlan = plan()
    const version = seedVersion(1, frozenPlan)
    const advancedRun = seedAdvancedRun({ versionId: version, frozenPlan, createdAt: SECOND })
    activate(version)

    // The latest planless sweep, a date window over the pre-plan history, and a
    // pinned pre-plan run all answer 200 in simple mode, as before the plan.
    for (const query of [
      'mode=simple&queryClass=non-brand',
      `mode=simple&queryClass=non-brand&from=${FIRST}&to=${FIRST}`,
      'mode=simple&runId=simple-before-plan&queryClass=non-brand',
    ]) {
      const result = await report(query)
      expect(result.status, query).toBe(200)
      const body = result.body as VisibilityReportResponse
      expect(body.selection.mode, query).toBe('simple')
      expect(body.selection.run.id, query).toBe('simple-before-plan')
      expect(body.selection.measurement.state, query).toBe('measured')
    }

    // The default and the advanced read are unchanged.
    for (const query of ['queryClass=non-brand', 'mode=advanced&queryClass=non-brand']) {
      const result = await report(query)
      expect(result.status).toBe(200)
      expect((result.body as VisibilityReportResponse).selection.run.id).toBe(advancedRun)
    }
  })

  it('refuses mode simple on a v2 project with no planless sweep instead of answering not measured', async () => {
    const frozenPlan = plan()
    const version = seedVersion(1, frozenPlan)
    const advancedRun = seedAdvancedRun({ versionId: version, frozenPlan, createdAt: SECOND })
    activate(version)

    const refused = await report('mode=simple&queryClass=non-brand')
    expect(refused.status).toBe(400)
    expect(refused.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    expect((refused.body as { error: { message: string } }).error.message).toContain('mode "advanced"')

    // An explicit date window is a read of pre-plan history, so an empty one
    // stays an honest "not measured" rather than an error.
    const windowed = await report(`mode=simple&queryClass=non-brand&from=${FIRST}&to=${THIRD}`)
    expect(windowed.status).toBe(200)
    expect((windowed.body as VisibilityReportResponse).selection.measurement.state).toBe('not-measured')

    // The default read is unchanged.
    const auto = await report('queryClass=non-brand')
    expect(auto.status).toBe(200)
    expect((auto.body as VisibilityReportResponse).selection.run.id).toBe(advancedRun)
  })

  it('does not turn a project-level legacy mention boolean into Property-level advanced evidence', async () => {
    const frozenPlan = plan()
    const version = seedVersion(1, frozenPlan)
    const runId = seedAdvancedRun({ versionId: version, frozenPlan, createdAt: FIRST })
    activate(version)
    db.update(querySnapshots).set({ answerText: null, answerMentioned: true })
      .where(eq(querySnapshots.runId, runId)).run()

    const result = await report('queryClass=non-brand')
    expect(result.status).toBe(200)
    expect((result.body as VisibilityReportResponse).populations[0]!.summary.mentionCoverage)
      .toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
  })

  it('keeps frozen simple identities, query text, requested-model pin, and observed competitors while legacy stays unknown', async () => {
    seedSimpleRun('simple-frozen', SECOND, true)
    seedSimpleRun('simple-legacy', THIRD, false)
    db.update(projects).set({ displayName: 'Live Rename', aliases: ['Live'] }).where(eq(projects.id, projectId)).run()

    const frozen = await report('mode=simple&runId=simple-frozen&queryClass=non-brand')
    expect(frozen.status).toBe(200)
    const frozenBody = frozen.body as VisibilityReportResponse
    expect(frozenBody.selection.provenance.kind).toBe('frozen-simple')
    expect(frozenBody.populations[0]!.queries.items[0]!.query).toBe('frozen simple query')
    expect(frozenBody.populations[0]!.breakdown.properties[0]!.label).toBe('Frozen Northstar')
    expect(frozenBody.populations[0]!.competitorAvailability).toEqual({ state: 'available' })
    expect(frozenBody.populations[0]!.competitors.map(row => row.domain)).toEqual(['challenger.example'])
    expect(frozenBody.populations[0]!.observedCompetitors).toEqual([{ name: 'Observed Alternative', answerCount: 1 }])

    const legacy = await report('mode=simple&runId=simple-legacy&queryClass=all')
    expect(legacy.status).toBe(200)
    const legacyBody = legacy.body as VisibilityReportResponse
    expect(legacyBody.selection.provenance.kind).toBe('legacy-simple')
    expect(legacyBody.populations.map(population => population.queryClass)).toEqual(['branded', 'non-brand', 'unknown'])
    const unknown = legacyBody.populations[2]!
    expect(unknown.summary.mentionCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' })
    expect(unknown.competitorAvailability).toEqual({ state: 'unavailable', reason: 'frozen-competitor-identity-missing' })
    expect(unknown.observedCompetitors).toEqual([{ name: 'Observed Alternative', answerCount: 1 }])
  })

  it('treats an empty frozen Simple answer as a measured non-mention', async () => {
    seedSimpleRun('simple-empty-answer', SECOND, true)
    db.update(querySnapshots).set({ answerText: '', answerMentioned: true })
      .where(eq(querySnapshots.runId, 'simple-empty-answer')).run()

    const result = await report('mode=simple&runId=simple-empty-answer&queryClass=non-brand')
    expect(result.status).toBe(200)
    expect((result.body as VisibilityReportResponse).populations[0]!.summary.mentionCoverage)
      .toEqual({ numerator: 0, denominator: 1, rate: 0 })
  })

  it('reads frozen Simple project and competitor mentions from the answer prose, not its citation chips', async () => {
    // Shape of an OpenAI web-search answer: both brands appear only in the
    // inline source chips, which are citations.
    seedSimpleRun('simple-chips', SECOND, true)
    db.update(querySnapshots).set({
      answerText: 'Rates start at $40 an hour. ([northstar.example](https://northstar.example/pricing?utm_source=chatgpt.com), [Challenger](https://challenger.example/rates?utm_source=chatgpt.com))',
      answerMentioned: true,
    }).where(eq(querySnapshots.runId, 'simple-chips')).run()

    const result = await report('mode=simple&runId=simple-chips&queryClass=non-brand')
    expect(result.status).toBe(200)
    const population = (result.body as VisibilityReportResponse).populations[0]!
    expect(population.summary.mentionCoverage).toEqual({ numerator: 0, denominator: 1, rate: 0 })
    const challenger = population.competitors.find(row => row.domain === 'challenger.example')!
    expect(challenger.mentionCoverage).toEqual({ numerator: 0, denominator: 1, rate: 0 })
    expect(challenger.citationCoverage).toEqual({ numerator: 1, denominator: 1, rate: 1 })
  })

  it('does not count a frozen Simple name match that sentiment judged wrong-subject', async () => {
    // As the sentiment completion stores it: the name still matches the text.
    seedSimpleRun('simple-namesake', SECOND, true)
    db.update(querySnapshots).set({ answerMentioned: false, mentionIdentity: 'wrong-subject' })
      .where(eq(querySnapshots.runId, 'simple-namesake')).run()

    const result = await report('mode=simple&runId=simple-namesake&queryClass=non-brand')
    expect(result.status).toBe(200)
    expect((result.body as VisibilityReportResponse).populations[0]!.summary.mentionCoverage)
      .toEqual({ numerator: 0, denominator: 1, rate: 0 })
  })

  it('compares semantically identical frozen simple captures and breaks only at a requested-model change', async () => {
    seedSimpleRun('simple-first', FIRST, true)
    seedSimpleRun('simple-second', SECOND, true)
    seedSimpleRun('simple-model-change', THIRD, true, 'simple-pin-v2')

    const result = await report('mode=simple&queryClass=non-brand')
    expect(result.status).toBe(200)
    const trend = (result.body as VisibilityReportResponse).populations[0]!.trend
    expect(trend.map(point => point.continuity)).toEqual([
      { state: 'first', comparedRunId: null },
      { state: 'comparable', comparedRunId: 'simple-first' },
      { state: 'model-changed', comparedRunId: 'simple-second' },
    ])
  })

  it('keeps simple captures that differ only in their sentiment-only qualified aliases on one definition', async () => {
    seedSimpleRun('simple-first', FIRST, true)
    seedSimpleRun('simple-qualified', SECOND, true, 'simple-pin', ['Northstar'])
    const stored = db.select().from(simpleMeasurementDefinitions).all()
    expect(stored.map(row => row.definition.identity.qualifiedAliases)).toEqual([undefined, ['Northstar']])

    const result = await report('mode=simple&queryClass=non-brand')
    expect(result.status).toBe(200)
    const population = (result.body as VisibilityReportResponse).populations[0]!
    expect(population.trend.map(point => point.continuity)).toEqual([
      { state: 'first', comparedRunId: null },
      { state: 'comparable', comparedRunId: 'simple-first' },
    ])
    expect(population.trend.map(point => point.runId)).toEqual(['simple-first', 'simple-qualified'])
  })

  it('compares sweeps whose frozen competitors differ only in their names, as auto-detected names do after each sweep', async () => {
    seedSimpleRun('simple-first', FIRST, true)
    seedSimpleRun('simple-auto-name', SECOND, true, 'simple-pin', undefined, {
      domain: 'challenger.example', label: 'Challenger', aliases: ['Challenger', 'Challenger Labs'],
    })
    const stored = db.select().from(simpleMeasurementDefinitions).all()
    expect(stored.map(row => row.definition.competitors?.[0]?.aliases)).toEqual([['Challenger'], ['Challenger', 'Challenger Labs']])

    const result = await report('mode=simple&queryClass=non-brand')
    expect(result.status).toBe(200)
    const population = (result.body as VisibilityReportResponse).populations[0]!
    expect(population.trend.map(point => point.continuity)).toEqual([
      { state: 'first', comparedRunId: null },
      { state: 'comparable', comparedRunId: 'simple-first' },
    ])
    expect(population.comparison).toMatchObject({ state: 'available', previousRun: { id: 'simple-first' } })
  })

  it('rejects malformed selection cursors and missing scope keys, while a scoped read-only key can read only its own project', async () => {
    const frozenPlan = plan()
    const version = seedVersion(1, frozenPlan)
    seedAdvancedRun({ versionId: version, frozenPlan, createdAt: FIRST })
    activate(version)

    const malformed = await report('queryClass=non-brand&cursor=not-a-cursor')
    expect(malformed.status).toBe(400)
    const missingScope = await report('scope=market&queryClass=non-brand')
    expect(missingScope.status).toBe(400)
    expect((await report()).status).toBe(200)
    const sibling = await app.inject({ method: 'GET', url: '/api/v1/projects/not-northstar/visibility-report', headers: { authorization: `Bearer ${READ_KEY}` } })
    expect(sibling.statusCode).toBe(403)
  })

  it('fails closed when a frozen advanced query text or requested model pin is corrupt', async () => {
    const frozenPlan = plan({ queryText: 'pin exact question' })
    const version = seedVersion(1, frozenPlan)
    const runId = seedAdvancedRun({ versionId: version, frozenPlan, createdAt: FIRST, requestedModel: 'requested-pin' })
    activate(version)
    const initial = await report(`runId=${runId}&queryClass=non-brand`)
    expect(initial.status).toBe(200)

    db.update(querySnapshots).set({ model: 'wrong-model' }).where(eq(querySnapshots.runId, runId)).run()
    const mismatchedModel = await report(`runId=${runId}&queryClass=non-brand`)
    expect(mismatchedModel.status).toBe(500)

    db.update(querySnapshots).set({ model: 'requested-pin', queryText: 'wrong question' }).where(eq(querySnapshots.runId, runId)).run()
    const mismatchedQuery = await report(`runId=${runId}&queryClass=non-brand`)
    expect(mismatchedQuery.status).toBe(500)
  })
})

describe('visibility report hierarchy scopes', () => {
  it('uses current navigation parents with comparable saved evidence and preserves historical topology', async () => {
    const firstPlan = measurementPlanV2Fixture({
      groups: [
        { stableKey: 'metro', label: 'Metro', targetKeys: ['harbor', 'bayside'], competitors: [] },
        { stableKey: 'submarket', label: 'Submarket', targetKeys: ['harbor'], competitors: [] },
      ],
    })
    const firstVersion = seedVersion(1, firstPlan)
    const runId = seedAdvancedRun({ versionId: firstVersion, frozenPlan: firstPlan, createdAt: FIRST })
    activate(firstVersion)
    const before = await report('scope=group&scopeKey=submarket&queryClass=non-brand')
    expect(before.status).toBe(200)

    const nestedPlan = measurementPlanV2Fixture({
      ...firstPlan,
      groups: firstPlan.groups.map(group => group.stableKey === 'submarket'
        ? { ...group, parentGroupKey: 'metro' } : group),
    })
    activate(seedVersion(2, nestedPlan, plansAreLabelOnlyVariants(firstPlan, nestedPlan) ? firstVersion : null))
    const result = await report('scope=group&scopeKey=submarket&queryClass=non-brand')
    expect(result.status).toBe(200)
    const body = result.body as VisibilityReportResponse
    expect(body.selection.run).toEqual({ id: runId, explicit: false })
    expect(body.selection.measurement).toMatchObject({ activeRevision: 2, measuredRevision: 2, awaitingSweep: false, pendingAssignmentCount: 0 })
    expect(body.populations[0]!.summary).toEqual((before.body as VisibilityReportResponse).populations[0]!.summary)
    expect(body.scopeOptions.find(scope => scope.id === 'submarket')?.parentGroupIds).toEqual(['metro'])

    const historical = await report('revision=1&scope=group&scopeKey=submarket&queryClass=non-brand')
    expect(historical.status).toBe(200)
    expect((historical.body as VisibilityReportResponse).scopeOptions.find(scope => scope.id === 'submarket')?.parentGroupIds).toBeUndefined()
  })

  it('returns explicit frozen group parents and every property membership without inferred hierarchy', async () => {
    const frozenPlan = measurementPlanV2Fixture({
      groups: [
        { stableKey: 'metro', label: 'Metro', targetKeys: ['harbor', 'bayside'], competitors: [] },
        { stableKey: 'submarket', label: 'Submarket', parentGroupKey: 'metro', targetKeys: ['harbor'], competitors: [] },
      ],
    })
    activate(seedVersion(1, frozenPlan))
    const result = await report('queryClass=non-brand')
    expect(result.status).toBe(200)
    const scopes = (result.body as VisibilityReportResponse).scopeOptions
    expect(scopes.find(scope => scope.id === 'metro')?.parentGroupIds).toBeUndefined()
    expect(scopes.find(scope => scope.id === 'submarket')?.parentGroupIds).toEqual(['metro'])
    expect(scopes.find(scope => scope.id === 'harbor')?.parentGroupIds).toEqual(['metro', 'submarket'])
    expect(scopes.find(scope => scope.id === 'bayside')?.parentGroupIds).toEqual(['metro'])
  })
})

// ── Citation coverage with incomplete source capture ────────────────────────
//
// Three engines answer each query, so one answer can be left out of a rate
// while others are still checked. `CITING` answers capture Harbor's page and
// the tracked competitor; the rest capture nothing. An answer saved with
// `captureStatus: 'partial'` is unchecked: it leaves both sides of every
// citation rate, even when it captured a positive.
const CAPTURE_PROVIDERS = ['claude', 'gemini', 'openai'] as const
const CITING = new Set(['exec-nearby:openai', 'exec-nearby:gemini', 'exec-brand:openai', 'exec-brand:gemini'])
/** One unchecked non-brand answer (a captured positive) and two unchecked branded answers. */
const UNCHECKED = ['exec-nearby:gemini', 'exec-brand:gemini', 'exec-brand:claude'] as const
const EVIDENCE_INCOMPLETE: VisibilityReportRate = { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' }

function capturePlan(): MeasurementPlanV2 {
  const base = measurementPlanV2Fixture()
  return measurementPlanV2Fixture({
    executionNodes: base.executionNodes.map(node => ({
      ...node,
      context: { ...node.context, providers: [...CAPTURE_PROVIDERS] },
      expectedSnapshots: CAPTURE_PROVIDERS.length,
    })),
    reportingScopes: [{
      stableKey: 'bayside-market', label: 'Bayside market', kind: 'market',
      usageEdges: [{ executionNodeKey: 'exec-nearby', targetKey: 'bayside', queryId: 'q-nearby' }],
    }],
  })
}

function seedCaptureRun(input: {
  versionId: string
  frozenPlan: MeasurementPlanV2
  createdAt: string
  unchecked?: readonly string[]
  /**
   * Answers stored the way a sweep stored a local model's answer before
   * `not-measured` existed: `not-cited`, no retrieval step, no URL capture and
   * an empty raw source list.
   */
  noSources?: readonly string[]
  /** Answers whose captured links name Harbor; defaults to `CITING`. */
  citing?: ReadonlySet<string>
  status?: typeof RunStatuses[keyof typeof RunStatuses]
}): string {
  const id = crypto.randomUUID()
  const manifest = buildMeasurementPlanV2Manifest(input.frozenPlan)
  db.insert(runs).values({
    id,
    projectId,
    kind: RunKinds['answer-visibility'],
    status: input.status ?? RunStatuses.completed,
    trigger: RunTriggers.manual,
    measurementPlanVersionId: input.versionId,
    measurementManifest: manifest,
    measurementExecutionIdentity: {
      schemaVersion: 1,
      providers: [...CAPTURE_PROVIDERS],
      models: { claude: 'pin-claude', gemini: 'pin-gemini', openai: 'pin-openai' },
      checksum: 'capture-series',
    },
    finishedAt: input.createdAt,
    createdAt: input.createdAt,
  }).run()
  for (const slot of manifest.expectedSlots) {
    const key = `${slot.executionId}:${slot.provider}`
    const noSources = input.noSources?.includes(key) === true
    const cites = !noSources && (input.citing ?? CITING).has(key)
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(),
      runId: id,
      queryId: null,
      queryText: slot.queryText,
      provider: slot.provider,
      servedModel: `${slot.provider}-served`,
      citationState: cites ? 'cited' : 'not-cited',
      answerMentioned: true,
      answerText: slot.executionId === 'exec-nearby' ? 'Harbor Homes and Challenger are recommended.' : 'Northstar is reliable.',
      citedDomains: cites ? ['northstar.example', 'challenger.example'] : [],
      citedUrls: cites ? ['https://northstar.example/locations/harbor/details'] : [],
      captureStatus: input.unchecked?.includes(key) ? 'partial' : 'complete',
      ...(noSources ? {
        retrievalStatus: 'not-applicable' as const,
        citedUrls: null,
        captureStatus: 'unsupported' as const,
        rawResponse: JSON.stringify({ groundingSources: [], searchQueries: [], apiResponse: {} }),
      } : {}),
      recommendedCompetitors: [],
      location: HARBOR_CONTEXT.label,
      measurementExecutionId: slot.executionId,
      requestedContext: HARBOR_CONTEXT,
      supportedContext: { status: 'applied', resolved: HARBOR_CONTEXT },
      createdAt: input.createdAt,
    }).run()
  }
  return id
}

/** A complete previous sweep and a current one with the `UNCHECKED` answers. */
function seedCaptureSeries(): { previousId: string; currentId: string } {
  const frozenPlan = capturePlan()
  const versionId = seedVersion(1, frozenPlan)
  activate(versionId)
  const previousId = seedCaptureRun({ versionId, frozenPlan, createdAt: FIRST })
  const currentId = seedCaptureRun({ versionId, frozenPlan, createdAt: SECOND, unchecked: UNCHECKED })
  return { previousId, currentId }
}

async function read<T>(route: string, query: string): Promise<T> {
  const response = await app.inject({
    method: 'GET',
    url: `/api/v1/projects/northstar/${route}?${query}`,
    headers: { authorization: `Bearer ${READ_KEY}` },
  })
  expect(response.statusCode, response.body).toBe(200)
  return response.json() as T
}

function population(body: VisibilityReportResponse, queryClass: 'branded' | 'non-brand' | 'unknown') {
  return body.populations.find(row => row.queryClass === queryClass)!
}

it.each(['simple', 'advanced'] as const)('counts a tracked shared host in %s competitor coverage only for a co-cited sibling', async mode => {
  const github = { domain: 'github.com', label: 'GitHub', aliases: ['GitHub'] }
  const ownedUrlPrefixes = ['github.com/acme/tools']
  db.update(projects).set({ ownedUrlPrefixes }).run()
  db.update(competitors).set({ domain: github.domain }).run()
  if (mode === 'simple') {
    seedSimpleRun('simple-owned', FIRST, true, undefined, undefined, github)
  } else {
    const frozenPlan = measurementPlanV2Fixture({
      groups: [{ ...measurementPlanV2Fixture().groups[0]!, competitors: [{ stableKey: 'github', ...github }] }],
    })
    const versionId = seedVersion(1, frozenPlan)
    activate(versionId)
    seedAdvancedRun({ versionId, frozenPlan, createdAt: FIRST })
  }
  db.update(runs).set({ citationOwnership: { domains: ['northstar.example'], ownedUrlPrefixes } }).run()
  const repo = 'https://github.com/Acme/tools/releases?utm_source=openai'
  const query = `mode=${mode}&provider=openai&queryClass=non-brand`
  for (const [urls, hits] of [
    [[repo], 0],
    [[repo, 'https://github.com/acme/tools-fork'], 1],
  ] as const) {
    db.update(querySnapshots).set({
      citedDomains: [github.domain], citedUrls: [...urls],
      answerText: 'Northstar publishes installation instructions on GitHub.',
    }).run()
    const result = population(await read<VisibilityReportResponse>('visibility-report', query), 'non-brand')
    expect(result.competitors).toEqual([{
      domain: github.domain,
      answerCount: 1,
      mentionCoverage: { numerator: 1, denominator: 1, rate: 1 },
      citationCoverage: { numerator: hits, denominator: 1, rate: hits },
    }])
  }
})

describe('visibility report citation coverage with incomplete source capture', () => {
  it('leaves a saved unchecked answer out of both sides of every citation rate and counts it beside the rate', async () => {
    const { previousId, currentId } = seedCaptureSeries()

    const body = await read<VisibilityReportResponse>('visibility-report', 'queryClass=non-brand')
    expect(body.selection.run).toEqual({ id: currentId, explicit: false })
    const nonBrand = population(body, 'non-brand')
    // Openai cites Harbor, claude cites nothing, gemini's capture is incomplete:
    // 1 of the 2 checked answers, though gemini captured a Harbor link too.
    const checked = { numerator: 1, denominator: 2, rate: 0.5, unchecked: 1 }
    expect(nonBrand.summary).toMatchObject({ answerCount: 3, citationCoverage: checked })
    // Mention is a separate signal: the unchecked answer still counts for it.
    expect(nonBrand.summary.mentionCoverage).toEqual({ numerator: 3, denominator: 3, rate: 1 })
    // Bayside is cited in no checked answer, and the unchecked one may hold the
    // citation nobody read: its outcome is unknown, never "neither".
    expect(nonBrand.summary.outcomes).toEqual({ bothSignals: 1, mentionedOnly: 0, citedOnly: 0, neither: 0, notMeasured: 1, total: 2 })
    expect(nonBrand.breakdown.properties.map(row => [row.id, row.citationCoverage])).toEqual([
      ['bayside', { numerator: 0, denominator: 2, rate: 0, unchecked: 1 }],
      ['harbor', checked],
    ])
    expect(nonBrand.breakdown.groups.map(row => [row.id, row.citationCoverage])).toEqual([['regional', checked]])
    expect(nonBrand.trend.map(point => [point.runId, point.citationCoverage])).toEqual([
      [previousId, { numerator: 2, denominator: 3, rate: 2 / 3 }],
      [currentId, checked],
    ])
    expect(nonBrand.comparison).toMatchObject({
      state: 'available',
      citationCoverage: { state: 'available', previous: { numerator: 2, denominator: 3, rate: 2 / 3 }, delta: 1 / 2 - 2 / 3 },
    })
    // Every query row holds one engine's answer, so the unchecked one is a row
    // with nothing checked: unavailable, not a zero. The other rows are exact.
    expect(nonBrand.queries.items.map(row => [row.provider, row.citationCoverage])).toEqual([
      ['claude', { numerator: 0, denominator: 1, rate: 0 }],
      ['gemini', EVIDENCE_INCOMPLETE],
      ['openai', { numerator: 1, denominator: 1, rate: 1 }],
    ])
    // The gemini row still says what its saved link cited, beside the rate it
    // stays out of; the fully saved rows carry nothing.
    expect(nonBrand.queries.items.map(row => [row.provider, row.uncheckedSources])).toEqual([
      ['claude', undefined],
      ['gemini', { answers: 1, citedAnswers: 1, citedTargetKeys: ['harbor'] }],
      ['openai', undefined],
    ])
    // Bayside's mention was measured; its citation is unknown only because of
    // that answer, so the summary says why it reads not measured.
    expect(nonBrand.summary.notMeasuredUnchecked).toBe(1)
    expect(nonBrand.competitors).toEqual([{
      domain: 'challenger.example',
      answerCount: 3,
      mentionCoverage: { numerator: 3, denominator: 3, rate: 1 },
      citationCoverage: checked,
    }])

    // A market reads its own edges under the same rule.
    const market = population(await read<VisibilityReportResponse>('visibility-report', 'scope=market&scopeKey=bayside-market&queryClass=non-brand'), 'non-brand')
    const baysideChecked = { numerator: 0, denominator: 2, rate: 0, unchecked: 1 }
    expect(market.summary.citationCoverage).toEqual(baysideChecked)
    expect(market.breakdown.properties.map(row => [row.id, row.citationCoverage])).toEqual([['bayside', baysideChecked]])
    // In the market only Bayside is assigned, so the saved Harbor link credits
    // none of this row's Properties.
    expect(market.queries.items.find(row => row.provider === 'gemini')!.uncheckedSources)
      .toEqual({ answers: 1, citedAnswers: 0, citedTargetKeys: [] })
  })

  it('reports the same checked rate on the Advanced overview, portfolio and changes reads', async () => {
    seedCaptureSeries()
    const checked = { state: 'available', value: 0.5, numerator: 1, denominator: 2, unchecked: 1 }
    const baysideChecked = { state: 'available', value: 0, numerator: 0, denominator: 2, unchecked: 1 }
    const report = population(await read<VisibilityReportResponse>('visibility-report', 'queryClass=non-brand'), 'non-brand')

    const overview = await read<MeasurementOverviewResponse>('measurement-overview', 'scope=all&queryClass=non-brand')
    expect(overview.metrics.citationCoverage).toEqual(checked)
    expect(overview.outcomes).toEqual(report.summary.outcomes)
    const harbor = overview.properties.items.find(row => row.targetKey === 'harbor')!
    expect(harbor.citationCoverage).toEqual(checked)
    expect(overview.properties.items.find(row => row.targetKey === 'bayside')!.citationCoverage).toEqual(baysideChecked)
    // One engine's split holds one answer each: gemini's has nothing checked.
    expect(harbor.providers.map(row => [row.provider, row.citationCoverage])).toEqual([
      ['claude', { state: 'available', value: 0, numerator: 0, denominator: 1 }],
      ['gemini', { state: 'unavailable', reason: 'evidence_incomplete' }],
      ['openai', { state: 'available', value: 1, numerator: 1, denominator: 1 }],
    ])

    const portfolio = await read<MeasurementPortfolioSummaryResponse>('measurement-portfolio-summary', 'queryClass=non-brand')
    expect(portfolio.metrics.citationCoverage).toEqual(checked)
    expect(portfolio.markets.map(row => [row.groupKey, row.citationCoverage])).toEqual([['regional', checked]])
    expect(portfolio.mentionRanking.strongest.map(row => [row.targetKey, row.citationCoverage])).toEqual([
      ['harbor', checked],
      ['bayside', baysideChecked],
    ])

    const changes = await read<MeasurementChangesResponse>('measurement-changes', 'queryClass=non-brand')
    if (changes.comparison.state !== 'available') throw new Error('Expected a comparable measurement run.')
    expect(changes.comparison.metrics.citationCoverage).toEqual({
      state: 'available',
      previous: { state: 'available', value: 2 / 3, numerator: 2, denominator: 3 },
      current: checked,
      delta: 1 / 2 - 2 / 3,
    })
    expect(changes.comparison.changedProperties.find(row => row.targetKey === 'harbor')).toMatchObject({
      citationAnswersDelta: -1,
      denominatorChanged: true,
      citationCoverage: { state: 'available', current: checked },
    })
  })

  it('never lets a link captured only on an unchecked answer decide a Property outcome, on either surface', async () => {
    const frozenPlan = capturePlan()
    const versionId = seedVersion(1, frozenPlan)
    activate(versionId)
    // Harbor's only captured link is on gemini's answer, whose capture is incomplete.
    seedCaptureRun({ versionId, frozenPlan, createdAt: SECOND, unchecked: ['exec-nearby:gemini'], citing: new Set(['exec-nearby:gemini']) })
    const report = population(await read<VisibilityReportResponse>('visibility-report', 'queryClass=non-brand'), 'non-brand')
    // The rate leaves gemini out, so Harbor is cited in 0 of 2 checked answers...
    expect(report.breakdown.properties.find(row => row.id === 'harbor')!.citationCoverage).toEqual({ numerator: 0, denominator: 2, rate: 0, unchecked: 1 })
    // ...and its outcome is unknown, not cited: the same link the rate refuses never counts here either.
    expect(report.summary.outcomes).toEqual({ bothSignals: 0, mentionedOnly: 0, citedOnly: 0, neither: 0, notMeasured: 2, total: 2 })
    const overview = await read<MeasurementOverviewResponse>('measurement-overview', 'scope=all&queryClass=non-brand')
    expect(overview.outcomes).toEqual(report.summary.outcomes)
  })

  it('keeps each query class to its own unchecked answers', async () => {
    seedCaptureSeries()
    // Branded: openai cites Harbor; gemini (a captured positive) and claude are unchecked.
    const body = await read<VisibilityReportResponse>('visibility-report', 'queryClass=all')
    expect(body.populations.map(row => [row.queryClass, row.summary.citationCoverage])).toEqual([
      ['branded', { numerator: 1, denominator: 1, rate: 1, unchecked: 2 }],
      ['non-brand', { numerator: 1, denominator: 2, rate: 0.5, unchecked: 1 }],
      ['unknown', { numerator: null, denominator: null, rate: null, reason: 'no-population' }],
    ])
    expect(population(body, 'branded').competitors.map(row => row.citationCoverage))
      .toEqual([{ numerator: 1, denominator: 1, rate: 1, unchecked: 2 }])

    const branded = await read<MeasurementOverviewResponse>('measurement-overview', 'scope=all&queryClass=branded')
    expect(branded.metrics.citationCoverage).toEqual({ state: 'available', value: 1, numerator: 1, denominator: 1, unchecked: 2 })

    const changes = await read<MeasurementChangesResponse>('measurement-changes', 'queryClass=all')
    if (changes.comparison.state !== 'available') throw new Error('Expected a comparable measurement run.')
    // The pooled block reads all six answers; each class beside it reads only its own.
    expect(changes.comparison.metrics.citationCoverage).toMatchObject({
      current: { state: 'available', value: 2 / 3, numerator: 2, denominator: 3, unchecked: 3 },
    })
    expect(changes.comparison.metricsByClass?.branded.citationCoverage).toMatchObject({
      current: { state: 'available', value: 1, numerator: 1, denominator: 1, unchecked: 2 },
    })
    expect(changes.comparison.metricsByClass?.nonBrand.citationCoverage).toMatchObject({
      current: { state: 'available', value: 0.5, numerator: 1, denominator: 2, unchecked: 1 },
    })
  })

  it('stays evidence-incomplete when no answer could be checked', async () => {
    const frozenPlan = capturePlan()
    const versionId = seedVersion(1, frozenPlan)
    activate(versionId)
    seedCaptureRun({ versionId, frozenPlan, createdAt: FIRST, unchecked: [...CITING, 'exec-nearby:claude', 'exec-brand:claude'] })

    const nonBrand = population(await read<VisibilityReportResponse>('visibility-report', 'queryClass=non-brand'), 'non-brand')
    expect(nonBrand.summary.citationCoverage).toEqual(EVIDENCE_INCOMPLETE)
    expect(nonBrand.breakdown.properties.map(row => row.citationCoverage)).toEqual([EVIDENCE_INCOMPLETE, EVIDENCE_INCOMPLETE])
    expect(nonBrand.competitors.map(row => row.citationCoverage)).toEqual([EVIDENCE_INCOMPLETE])
    expect(nonBrand.summary.mentionCoverage).toEqual({ numerator: 3, denominator: 3, rate: 1 })
    const overview = await read<MeasurementOverviewResponse>('measurement-overview', 'scope=all&queryClass=non-brand')
    expect(overview.metrics.citationCoverage).toEqual({ state: 'unavailable', reason: 'evidence_incomplete' })
    const portfolio = await read<MeasurementPortfolioSummaryResponse>('measurement-portfolio-summary', 'queryClass=non-brand')
    expect(portfolio.metrics.citationCoverage).toEqual({ state: 'unavailable', reason: 'evidence_incomplete' })
  })

  it('still withholds the rate for a missing answer beside an unchecked one', async () => {
    const frozenPlan = capturePlan()
    const versionId = seedVersion(1, frozenPlan)
    activate(versionId)
    const runId = seedCaptureRun({ versionId, frozenPlan, createdAt: FIRST, unchecked: UNCHECKED, status: RunStatuses.partial })
    // Claude's non-brand answer was never saved.
    const claude = db.select().from(querySnapshots).where(eq(querySnapshots.runId, runId)).all()
      .find(row => row.measurementExecutionId === 'exec-nearby' && row.provider === 'claude')!
    db.delete(querySnapshots).where(eq(querySnapshots.id, claude.id)).run()

    const nonBrand = population(await read<VisibilityReportResponse>('visibility-report', `queryClass=non-brand&runId=${runId}`), 'non-brand')
    expect(nonBrand.summary.answerCount).toBe(2)
    expect(nonBrand.summary.citationCoverage).toEqual(EVIDENCE_INCOMPLETE)
    expect(nonBrand.breakdown.properties.map(row => row.citationCoverage)).toEqual([EVIDENCE_INCOMPLETE, EVIDENCE_INCOMPLETE])
    expect(nonBrand.breakdown.groups.map(row => row.citationCoverage)).toEqual([EVIDENCE_INCOMPLETE])
    expect(nonBrand.competitors.map(row => row.citationCoverage)).toEqual([EVIDENCE_INCOMPLETE])
    const portfolio = await read<MeasurementPortfolioSummaryResponse>('measurement-portfolio-summary', `queryClass=non-brand&runId=${runId}`)
    expect(portfolio.metrics.citationCoverage).toEqual({ state: 'unavailable', reason: 'evidence_incomplete' })
  })

  it('never leaves a Simple answer out: its citation state comes from stored cited domains, not URL capture', async () => {
    seedSimpleRun('simple-frozen', SECOND, true)
    seedSimpleRun('simple-legacy', THIRD, false)
    db.update(querySnapshots).set({ captureStatus: 'partial', citedUrls: null }).run()

    const frozen = population(await read<VisibilityReportResponse>('visibility-report', 'mode=simple&runId=simple-frozen&queryClass=non-brand'), 'non-brand')
    expect(frozen.summary.citationCoverage).toEqual({ numerator: 1, denominator: 1, rate: 1 })
    expect(frozen.competitors.map(row => [row.domain, row.citationCoverage]))
      .toEqual([['challenger.example', { numerator: 1, denominator: 1, rate: 1 }]])
    const legacy = population(await read<VisibilityReportResponse>('visibility-report', 'mode=simple&runId=simple-legacy&queryClass=all'), 'unknown')
    expect(legacy.summary.citationCoverage).toEqual({ numerator: 1, denominator: 1, rate: 1 })
  })
})

describe('visibility report multi-location Simple sweeps', () => {
  const TRACKED = [
    { queryId: 'category-a', queryText: 'Best category service' },
    { queryId: 'category-b', queryText: 'Find a nearby service' },
  ]
  const BERLIN = { label: 'Berlin', city: 'Berlin', region: 'BE', country: 'DE' }
  const MUNICH = { label: 'Munich', city: 'Munich', region: 'BY', country: 'DE' }

  /** One location's run of an `--all-locations` sweep: sibling runs share `createdAt`. */
  function seedLocationRun(id: string, capturedAt: string, location: typeof BERLIN, mentioned: readonly string[]): void {
    db.insert(queries).values(TRACKED.map(query => ({ id: query.queryId, projectId, query: query.queryText, createdAt: FIRST }))).onConflictDoNothing().run()
    const definition = buildSimpleMeasurementDefinition({
      capturedAt,
      identity: { displayName: 'Northstar', aliases: [], canonicalDomain: 'northstar.example', ownedDomains: [] },
      country: 'US', language: 'en', location,
      engines: [{ provider: 'openai', requestedModel: 'test-model' }], competitors: [],
      queries: TRACKED.map(query => ({ ...query, provenance: 'manual' })),
    })
    db.insert(runs).values({ id, projectId, kind: RunKinds['answer-visibility'], status: RunStatuses.completed, trigger: RunTriggers.manual, location: location.label, createdAt: capturedAt, finishedAt: capturedAt }).run()
    db.insert(simpleMeasurementDefinitions).values({ runId: id, projectId, definition, checksum: crypto.createHash('sha256').update(canonicalSimpleMeasurementDefinitionJson(definition)).digest('hex'), capturedAt }).run()
    db.insert(querySnapshots).values(TRACKED.map(query => ({
      id: crypto.randomUUID(), runId: id, queryId: query.queryId, queryText: query.queryText, provider: 'openai', model: 'test-model',
      citationState: 'not-cited', answerMentioned: mentioned.includes(query.queryId),
      answerText: mentioned.includes(query.queryId) ? 'Northstar is recommended.' : 'An alternative is recommended.',
      citedDomains: [], location: location.label, createdAt: capturedAt,
    }))).run()
  }

  function seedTwoSweeps(): void {
    seedLocationRun('sweep1-berlin', FIRST, BERLIN, [])
    seedLocationRun('sweep1-munich', FIRST, MUNICH, ['category-a'])
    seedLocationRun('sweep2-berlin', SECOND, BERLIN, ['category-a'])
    seedLocationRun('sweep2-munich', SECOND, MUNICH, ['category-a', 'category-b'])
  }

  it('reads an all-locations sweep as one result and compares it with the sweep before it, not a sibling', async () => {
    seedTwoSweeps()
    const whole = await read<VisibilityReportResponse>('visibility-report', 'queryClass=non-brand')
    expect(whole.selection.run.id).toBe('sweep2-munich')
    // Berlin 1 of 2 plus Munich 2 of 2: one sweep of two locations, two queries, four answers.
    expect(population(whole, 'non-brand').summary).toMatchObject({
      queryCount: 2, answerCount: 4, mentionCoverage: { numerator: 3, denominator: 4, rate: 0.75 },
    })
    expect(population(whole, 'non-brand').comparison).toMatchObject({
      state: 'available',
      previousRun: { id: 'sweep1-munich', createdAt: FIRST },
      mentionCoverage: { state: 'available', previous: { numerator: 1, denominator: 4, rate: 0.25 }, delta: 0.5 },
    })

    const overview = await read<ProjectOverviewDto>('overview', '')
    expect(overview.mentionCoverage?.populations.find(row => row.queryClass === 'non-brand')).toMatchObject({
      queryCount: 2, answerCount: 4, mentionCoverage: { numerator: 3, denominator: 4, rate: 0.75 },
    })
  })

  it('reads one location from its own runs, whichever sibling has the newest id', async () => {
    seedTwoSweeps()
    const berlin = await read<VisibilityReportResponse>('visibility-report', 'queryClass=non-brand&location=Berlin')
    expect(berlin.selection.run.id).toBe('sweep2-berlin')
    expect(population(berlin, 'non-brand').summary).toMatchObject({ queryCount: 2, answerCount: 2, mentionCoverage: { numerator: 1, denominator: 2, rate: 0.5 } })
    expect(population(berlin, 'non-brand').comparison).toMatchObject({
      state: 'available',
      previousRun: { id: 'sweep1-berlin' },
      mentionCoverage: { previous: { numerator: 0, denominator: 2, rate: 0 }, delta: 0.5 },
    })
    const munich = await read<VisibilityReportResponse>('visibility-report', 'queryClass=non-brand&location=Munich')
    expect(population(munich, 'non-brand').summary).toMatchObject({ mentionCoverage: { numerator: 2, denominator: 2, rate: 1 } })
  })

  it('keeps the latest sweep that measured a location when a newer sweep skipped it', async () => {
    seedTwoSweeps()
    seedLocationRun('sweep3-berlin', THIRD, BERLIN, ['category-a', 'category-b'])
    const munich = await read<VisibilityReportResponse>('visibility-report', 'queryClass=non-brand&location=Munich')
    expect(munich.selection.run.id).toBe('sweep2-munich')
    expect(population(munich, 'non-brand').summary).toMatchObject({ answerCount: 2, mentionCoverage: { numerator: 2, denominator: 2, rate: 1 } })
    const overview = await read<ProjectOverviewDto>('overview', 'location=Munich')
    expect(overview.mentionCoverage?.populations.find(row => row.queryClass === 'non-brand')).toMatchObject({
      answerCount: 2, mentionCoverage: { numerator: 2, denominator: 2, rate: 1 },
    })
    // Unfiltered, the newest sweep is the Berlin-only one.
    const latest = await read<VisibilityReportResponse>('visibility-report', 'queryClass=non-brand')
    expect(latest.selection.run.id).toBe('sweep3-berlin')
    expect(population(latest, 'non-brand').summary).toMatchObject({ answerCount: 2, mentionCoverage: { numerator: 2, denominator: 2, rate: 1 } })
  })
})

describe('visibility report beside an engine that returns no sources', () => {
  it('reads the same stored answers as not measured on the report, overview and portfolio reads', async () => {
    const frozenPlan = capturePlan()
    const versionId = seedVersion(1, frozenPlan)
    activate(versionId)
    seedCaptureRun({ versionId, frozenPlan, createdAt: SECOND, noSources: ['exec-nearby:gemini', 'exec-brand:gemini'] })

    // Openai cites Harbor, claude cites nothing, gemini returned no sources:
    // 1 of the 2 answers that could cite, with gemini counted on its own.
    const nonBrand = population(await read<VisibilityReportResponse>('visibility-report', 'queryClass=non-brand'), 'non-brand')
    const checked = { numerator: 1, denominator: 2, rate: 0.5, citationNotMeasured: 1 }
    expect(nonBrand.summary).toMatchObject({ answerCount: 3, citationCoverage: checked })
    expect(nonBrand.summary.mentionCoverage).toEqual({ numerator: 3, denominator: 3, rate: 1 })
    // Unlike a partly saved list, no sources cannot hide a citation: both
    // Properties have a measured citation outcome, and none reads not measured.
    expect(nonBrand.summary.outcomes).toMatchObject({ bothSignals: 1, notMeasured: 0, total: 2 })
    expect(nonBrand.summary).not.toHaveProperty('notMeasuredUnchecked')
    expect(nonBrand.queries.items.map(row => [row.provider, row.citationCoverage, row.uncheckedSources])).toEqual([
      ['claude', { numerator: 0, denominator: 1, rate: 0 }, undefined],
      ['gemini', { numerator: null, denominator: null, rate: null, reason: 'citation-not-measured' }, undefined],
      ['openai', { numerator: 1, denominator: 1, rate: 1 }, undefined],
    ])

    const wire = { state: 'available', value: 0.5, numerator: 1, denominator: 2, citationNotMeasured: 1 }
    const overview = await read<MeasurementOverviewResponse>('measurement-overview', 'scope=all&queryClass=non-brand')
    expect(overview.metrics.citationCoverage).toEqual(wire)
    expect(overview.outcomes).toEqual(nonBrand.summary.outcomes)
    expect(overview.properties.items.find(row => row.targetKey === 'harbor')!.providers.map(row => [row.provider, row.citationCoverage])).toEqual([
      ['claude', { state: 'available', value: 0, numerator: 0, denominator: 1 }],
      ['gemini', { state: 'unavailable', reason: 'citation_not_measured' }],
      ['openai', { state: 'available', value: 1, numerator: 1, denominator: 1 }],
    ])
    const portfolio = await read<MeasurementPortfolioSummaryResponse>('measurement-portfolio-summary', 'queryClass=non-brand')
    expect(portfolio.metrics.citationCoverage).toEqual(wire)
  })

  it('reads a Simple run of the same stored answer as not measured, as the Advanced path does', async () => {
    seedSimpleRun('simple-local', THIRD, false)
    db.update(querySnapshots).set({
      provider: 'local', citationState: 'not-cited', retrievalStatus: 'not-applicable', answerMentioned: true,
      citedDomains: [], citedUrls: null, captureStatus: 'unsupported',
    }).run()

    const legacy = population(await read<VisibilityReportResponse>('visibility-report', 'mode=simple&runId=simple-local&queryClass=all'), 'unknown')
    expect(legacy.summary.citationCoverage).toEqual({ numerator: null, denominator: null, rate: null, reason: 'citation-not-measured' })
    expect(legacy.summary.mentionCoverage).toEqual({ numerator: 1, denominator: 1, rate: 1 })
    expect(legacy.summary.notMeasuredNoSources).toBe(1)
  })
})
