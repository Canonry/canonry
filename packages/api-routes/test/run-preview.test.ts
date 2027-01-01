import crypto from 'node:crypto'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  canonicalMeasurementPlanV2Json, describeMeasurementExecutionIdentity, parseMeasurementRunManifestV1, runPreviewDtoSchema,
  RunKinds, RunTriggers, type RunPreviewDto,
} from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  apiKeys, auditLog, measurementPlanDrafts, measurementPlans, measurementPlanVersions,
 projects, queries, runs,
} from '@canonry/canonry-db'
import { apiRoutes, queueRunIfProjectIdle } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'
import { MEASUREMENT_PLAN_WRITE_SCOPE } from '../src/measurement-plan.js'
import { HARBOR_CONTEXT, measurementPlanV2Fixture } from './measurement-plan-v2-fixture.js'

const AT = '2026-09-01T12:00:00.000Z'
const READ = 'cnry_sweep_preview_read'
const WRITE = 'cnry_sweep_preview_write'
const EMPTY_DRAFT = JSON.stringify({ defaultContext: { providers: ['openai'], locations: [] }, targets: [], assignments: [], groups: [] })

async function harness(providers = ['openai', 'gemini']) {
  const db = createTestDatabase()
  const dispatched: string[] = []
  const requestErrors: string[] = []
  let available = providers
  const app = Fastify()
  app.addHook('onError', async (_request, _reply, error) => { requestErrors.push(error.message) })
  app.register(apiRoutes, {
    db, getRunnableProviderNames: () => available,
    getEffectiveProviderModels: () => ({ openai: 'gpt-5', gemini: 'gemini-2.5-flash', ['__proto__']: 'custom-default' }),
    onRunCreated: (id: string) => { dispatched.push(id) },
  })
  await app.ready()
  onTestFinished(async () => { await app.close(); db.$client.close() })
  for (const name of ['northstar', 'other']) db.insert(projects).values({
    id: name, name, displayName: 'Northstar', canonicalDomain: 'northstar.example',
    country: 'US', language: 'en', providers,
    locations: [HARBOR_CONTEXT], defaultLocation: HARBOR_CONTEXT.label,
    createdAt: AT, updatedAt: AT,
  }).run()
  for (const [key, scopes] of [[READ, ['read']], [WRITE, ['read', 'runs.write']]] as const) db.insert(apiKeys).values({
    id: crypto.randomUUID(), name: key, keyHash: hashApiKey(key), keyPrefix: key.slice(0, 9), scopes: [...scopes], projectId: 'northstar', createdAt: AT,
  }).run()
  db.insert(queries).values([
    { id: 'generic-a', projectId: 'northstar', query: 'best nearby service', createdAt: AT },
    { id: 'generic-b', projectId: 'northstar', query: 'find a local service', createdAt: AT },
    { id: 'branded', projectId: 'northstar', query: 'is Northstar reliable', createdAt: AT },
  ]).run()
  const preview = async (name = 'northstar') => app.inject({ method: 'GET', url: `/api/v1/projects/${name}/run-preview`, headers: { authorization: `Bearer ${READ}` } })
  const launch = async (payload: Record<string, unknown> = {}) => app.inject({ method: 'POST', url: '/api/v1/projects/northstar/runs', payload, headers: { authorization: `Bearer ${WRITE}` } })
  return { app, db, preview, launch, dispatched, requestErrors, setAvailable: (value: string[]) => { available = value } }
}

describe('stored manual sweep preview', () => {
  it('projects saved Simple defaults and classes without dispatching or writing, then launches with the same location', async () => {
    const { db, preview, launch, dispatched } = await harness(['openai', 'gemini', 'constructor', '__proto__'])
    const response = await preview()
    expect(response.statusCode, response.body).toBe(200)
    const body = runPreviewDtoSchema.parse(response.json())
    expect(body).toEqual({
      previewToken: expect.stringMatching(/^[a-f0-9]{64}$/),
      mode: 'simple', revision: null, queryCount: 3, assignmentCount: null,
      plannedQueries: expect.arrayContaining([
        { id: 'generic-a', query: 'best nearby service' },
        { id: 'generic-b', query: 'find a local service' },
        { id: 'branded', query: 'is Northstar reliable' },
      ]),
      unassignedQueries: [],
      queryClasses: [
        { queryClass: 'non-brand', queryCount: 2, assignmentCount: null },
        { queryClass: 'branded', queryCount: 1, assignmentCount: null },
        { queryClass: 'unknown', queryCount: 0, assignmentCount: null },
      ],
      requestCount: 12, expectedRequestCount: 12,
      engines: [
        { provider: '__proto__', models: ['custom-default'], requestCount: 3, expectedRequestCount: 3, available: true },
        { provider: 'constructor', models: [], requestCount: 3, expectedRequestCount: 3, available: true },
        { provider: 'gemini', models: ['gemini-2.5-flash'], requestCount: 3, expectedRequestCount: 3, available: true },
        { provider: 'openai', models: ['gpt-5'], requestCount: 3, expectedRequestCount: 3, available: true },
      ],
      locations: [{ location: HARBOR_CONTEXT.label, requestCount: 12 }],
      admission: { refused: false, retryAfter: null, providers: {} }, activeRunId: null, canStart: true, blockedReason: null,
    })
    expect(db.select().from(runs).all()).toEqual([])
    expect(db.select().from(auditLog).all()).toEqual([])
    expect(dispatched).toEqual([])
    const started = await launch({ previewToken: body.previewToken })
    expect(started.statusCode, started.body).toBe(201)
    expect(started.json()).toMatchObject({ location: HARBOR_CONTEXT.label, kind: RunKinds['answer-visibility'] })
    expect(dispatched).toEqual([started.json().id])
    expect((await preview()).json()).toMatchObject({ canStart: false, blockedReason: 'run-in-progress', activeRunId: started.json().id })
  })

  it('keeps unavailable engines in the planned total and never lets a project key inspect another project', async () => {
    const { preview, setAvailable } = await harness()
    setAvailable(['openai'])
    const body = (await preview()).json<RunPreviewDto>()
    expect(body).toMatchObject({ requestCount: 3, expectedRequestCount: 6, canStart: true })
    expect(body.engines).toContainEqual({ provider: 'gemini', models: ['gemini-2.5-flash'], requestCount: 0, expectedRequestCount: 3, available: false })
    expect((await preview('other')).statusCode).toBe(403)
    setAvailable([])
    expect((await preview()).json()).toMatchObject({ requestCount: 0, expectedRequestCount: 6, canStart: false, blockedReason: 'no-provider' })
  })

  it('deduplicates equivalent Advanced requests while retaining every assignment and its frozen class', async () => {
    const { db, preview, launch, setAvailable, requestErrors } = await harness()
    setAvailable(['openai', 'gemini', 'constructor'])
    const base = measurementPlanV2Fixture()
    const nearby = base.executionNodes[0]!
    nearby.context.providers = ['openai', 'constructor']
    const reusedNode = 'exec-nearby-reused'
    const plan = measurementPlanV2Fixture({
      executionNodes: [...base.executionNodes, { ...nearby, stableKey: reusedNode }],
      assignments: base.assignments.map(assignment => assignment.targetKey === 'bayside'
        ? { ...assignment, executionNodeKey: reusedNode, queryClass: 'branded' }
        : assignment),
      usageEdges: base.usageEdges.map(edge => edge.targetKey === 'bayside' ? { ...edge, executionNodeKey: reusedNode } : edge),
    })
    db.insert(measurementPlanVersions).values({ id: 'v4', projectId: 'northstar', revision: 4, schemaVersion: 2, canonicalJson: canonicalMeasurementPlanV2Json(plan), checksum: 'a'.repeat(64), compiledChecksum: plan.compiledChecksum, createdAt: AT }).run()
    db.insert(measurementPlans).values({ projectId: 'northstar', activeVersionId: 'v4', createdAt: AT, updatedAt: AT }).run()
    // Advanced measures frozen assignments even after the live query library changes.
    db.delete(queries).where(eq(queries.projectId, 'northstar')).run()
    db.insert(queries).values([
      { id: 'q-nearby', projectId: 'northstar', query: 'homes near harbor', createdAt: AT },
      { id: 'q-extra', projectId: 'northstar', query: 'harbor movers', createdAt: AT },
    ]).run()
    const response = await preview()
    expect(response.statusCode, [response.body, ...requestErrors].join('\n')).toBe(200)
    const body = response.json<RunPreviewDto>()
    expect(body).toMatchObject({ mode: 'advanced', revision: 4, queryCount: 2, assignmentCount: 3, requestCount: 4, expectedRequestCount: 4, canStart: true })
    expect(body.plannedQueries).toEqual([
      { id: 'q-brand', query: 'northstar reviews' },
      { id: 'q-nearby', query: 'homes near harbor' },
    ])
    expect(body.unassignedQueries).toEqual([{ id: 'q-extra', query: 'harbor movers' }])
    expect(body.engines).toContainEqual({ provider: 'constructor', models: [], requestCount: 1, expectedRequestCount: 1, available: true })
    expect(body.queryClasses).toEqual([
      { queryClass: 'non-brand', queryCount: 1, assignmentCount: 1 },
      { queryClass: 'branded', queryCount: 2, assignmentCount: 2 },
      { queryClass: 'unknown', queryCount: 0, assignmentCount: 0 },
    ])
    const started = await launch()
    expect(started.statusCode, started.body).toBe(201)
    const row = db.select().from(runs).where(eq(runs.id, started.json().id)).get()!
    expect(row.measurementPlanVersionId).toBe('v4')
    expect(describeMeasurementExecutionIdentity(row.measurementExecutionIdentity!)).toBe('constructor, gemini on gemini-2.5-flash, openai on gpt-5')
    expect(parseMeasurementRunManifestV1(row.measurementManifest).expectedSlots).toHaveLength(4)
    expect(row.location).toBeNull()
  })

  it('refuses stale Advanced approval before dispatch when another operator publishes more requests', async () => {
    const { db, preview, launch, dispatched } = await harness()
    const full = measurementPlanV2Fixture()
    const first = measurementPlanV2Fixture({
      executionNodes: full.executionNodes.map(node => ({ ...node, context: { ...node.context, providers: ['openai'] }, expectedSnapshots: 1 })),
      compiledChecksum: 'd'.repeat(64),
    })
    for (const [revision, plan] of [[4, first], [5, full]] as const) {
      db.insert(measurementPlanVersions).values({
        id: 'v' + revision, projectId: 'northstar', revision, schemaVersion: 2, canonicalJson: canonicalMeasurementPlanV2Json(plan),
        checksum: String(revision).repeat(64), compiledChecksum: plan.compiledChecksum, createdAt: AT,
      }).run()
    }
    db.insert(measurementPlans).values({ projectId: 'northstar', activeVersionId: 'v4', createdAt: AT, updatedAt: AT }).run()
    const reviewed = (await preview()).json<RunPreviewDto>()
    expect(reviewed).toMatchObject({ revision: 4, requestCount: 2, canStart: true })

    db.update(measurementPlans).set({ activeVersionId: 'v5' }).where(eq(measurementPlans.projectId, 'northstar')).run()
    const stale = await launch({ previewToken: reviewed.previewToken })
    expect(stale.statusCode).toBe(409)
    expect(stale.json()).toMatchObject({ error: { code: 'CONFLICT', details: { reason: 'run-preview-changed' } } })
    expect(db.select().from(runs).all()).toEqual([])
    expect(dispatched).toEqual([])

    const refreshed = (await preview()).json<RunPreviewDto>()
    expect(refreshed).toMatchObject({ revision: 5, requestCount: 4, canStart: true })
    const accepted = await launch({ previewToken: refreshed.previewToken })
    expect(accepted.statusCode).toBe(201)
    expect(dispatched).toEqual([accepted.json().id])
    expect(db.select().from(runs).get()?.measurementPlanVersionId).toBe('v5')
  })

  it('protects Simple approval against changed availability and location fan-out', async () => {
    const { preview, launch, dispatched, setAvailable } = await harness()
    setAvailable(['openai'])
    const { previewToken } = (await preview()).json<RunPreviewDto>()
    const expanded = await launch({ previewToken, allLocations: true })
    expect(expanded.statusCode).toBe(400)
    expect(expanded.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    setAvailable(['openai', 'gemini'])
    const changed = await launch({ previewToken })
    expect(changed.statusCode).toBe(409)
    expect(changed.json()).toMatchObject({ error: { code: 'CONFLICT', details: { reason: 'run-preview-changed' } } })
    expect(dispatched).toEqual([])
    setAvailable(['openai'])
    expect((await launch({ previewToken })).statusCode).toBe(201)
    expect(dispatched).toHaveLength(1)
  })

  it('blocks an edited, unpublished Advanced draft in both the preview and launch instead of running the Simple library', async () => {
    const { app, db, preview, launch, dispatched } = await harness()
    // ETag version 2: an operator has edited the seeded draft at least once.
    db.insert(measurementPlanDrafts).values({
      id: 'draft', projectId: 'northstar', authoringJson: EMPTY_DRAFT, etagVersion: 2, createdBy: 'test', updatedBy: 'test', createdAt: AT, updatedAt: AT,
    }).run()
    const setup = await app.inject({ method: 'GET', url: '/api/v1/projects/northstar/measurement-setup', headers: { authorization: `Bearer ${READ}` } })
    expect(setup.json()).toMatchObject({ mode: 'draft-only', requiresPublication: true })
    expect((await preview()).json()).toMatchObject({ mode: 'advanced', revision: null, requestCount: 0, canStart: false, blockedReason: 'unpublished-plan' })
    const started = await launch()
    expect(started.statusCode).toBe(400)
    expect(started.json()).toMatchObject({ error: { message: 'Publish the Advanced Measurement draft before starting a sweep.' } })
    expect(db.select().from(runs).all()).toEqual([])
    expect(dispatched).toEqual([])
  })

  it('keeps measuring as Simple when Advanced setup was only opened', async () => {
    const { app, db, preview, launch, dispatched } = await harness()
    // Opening Advanced setup creates a seeded draft at ETag version 1; nothing has been set up yet.
    db.insert(measurementPlanDrafts).values({
      id: 'opened', projectId: 'northstar', authoringJson: EMPTY_DRAFT, createdBy: 'test', updatedBy: 'test', createdAt: AT, updatedAt: AT,
    }).run()
    const setup = await app.inject({ method: 'GET', url: '/api/v1/projects/northstar/measurement-setup', headers: { authorization: `Bearer ${READ}` } })
    expect(setup.json()).toMatchObject({ mode: 'draft-only', requiresPublication: false })
    expect((await preview()).json()).toMatchObject({ mode: 'simple', revision: null, queryCount: 3, requestCount: 6, canStart: true, blockedReason: null })
    const started = await launch()
    expect(started.statusCode, started.body).toBe(201)
    expect(db.select().from(runs).where(eq(runs.id, started.json().id)).get()?.measurementPlanVersionId).toBeNull()
    expect(dispatched).toEqual([started.json().id])
  })

  it('lets a schedule keep measuring while an edited draft holds manual sweeps', async () => {
    const { db, launch } = await harness()
    db.insert(measurementPlanDrafts).values({
      id: 'draft', projectId: 'northstar', authoringJson: EMPTY_DRAFT, etagVersion: 3, createdBy: 'test', updatedBy: 'test', createdAt: AT, updatedAt: AT,
    }).run()
    expect((await launch()).statusCode).toBe(400)
    const scheduled = queueRunIfProjectIdle(db, {
      projectId: 'northstar', kind: RunKinds['answer-visibility'], trigger: RunTriggers.scheduled, createdAt: AT,
      runnableProviders: ['openai', 'gemini'], providerModels: { openai: 'gpt-5', gemini: 'gemini-2.5-flash' },
    })
    expect(scheduled.conflict).toBe(false)
    if (scheduled.conflict || scheduled.refused) throw new Error('scheduled sweep was not queued')
    const row = db.select().from(runs).where(eq(runs.id, scheduled.runId)).get()
    expect(row).toMatchObject({ trigger: RunTriggers.scheduled, kind: RunKinds['answer-visibility'], measurementPlanVersionId: null })
    expect(db.select().from(runs).all()).toHaveLength(1)
  })

  it('returns to Simple after deactivation while keeping an unfinished Advanced edit', async () => {
    const { app, db, preview, launch, requestErrors } = await harness()
    const plan = measurementPlanV2Fixture()
    db.insert(measurementPlanVersions).values({ id: 'published', projectId: 'northstar', revision: 1, schemaVersion: 2, canonicalJson: canonicalMeasurementPlanV2Json(plan), checksum: 'a'.repeat(64), compiledChecksum: plan.compiledChecksum, createdAt: AT }).run()
    db.insert(measurementPlans).values({ projectId: 'northstar', activeVersionId: 'published', createdAt: AT, updatedAt: AT }).run()
    db.insert(measurementPlanDrafts).values({
      id: 'retained-edit', projectId: 'northstar', baseActiveVersionId: 'published', baseActiveRevision: 1,
      authoringJson: EMPTY_DRAFT, createdBy: 'test', updatedBy: 'test', createdAt: AT, updatedAt: AT,
    }).run()
    db.update(apiKeys).set({ scopes: ['read', 'runs.write', MEASUREMENT_PLAN_WRITE_SCOPE] }).where(eq(apiKeys.keyHash, hashApiKey(WRITE))).run()
    const deactivated = await app.inject({
      method: 'POST', url: '/api/v1/projects/northstar/measurement-plan/actions/deactivate',
      headers: { authorization: `Bearer ${WRITE}`, 'idempotency-key': 'deactivate-preview' }, payload: { expectedActiveRevision: 1 },
    })
    expect(deactivated.statusCode, [deactivated.body, ...requestErrors].join('\n')).toBe(200)
    expect(db.select({ id: measurementPlanDrafts.id }).from(measurementPlanDrafts).all()).toEqual([{ id: 'retained-edit' }])
    const setup = await app.inject({ method: 'GET', url: '/api/v1/projects/northstar/measurement-setup', headers: { authorization: `Bearer ${READ}` } })
    expect(setup.json()).toMatchObject({ mode: 'draft-only', requiresPublication: false })
    expect((await preview()).json()).toMatchObject({ mode: 'simple', revision: null, queryCount: 3, requestCount: 6, canStart: true, blockedReason: null })
    const started = await launch()
    expect(started.statusCode, started.body).toBe(201)
    expect(db.select().from(runs).where(eq(runs.id, started.json().id)).get()?.measurementPlanVersionId).toBeNull()
  })

  it('keeps an empty basket distinct from a measured zero', async () => {
    const { db, preview } = await harness()
    db.delete(queries).where(eq(queries.projectId, 'northstar')).run()
    expect((await preview()).json()).toMatchObject({ queryCount: 0, expectedRequestCount: 0, requestCount: 0, canStart: false, blockedReason: 'no-queries' })
  })
})
