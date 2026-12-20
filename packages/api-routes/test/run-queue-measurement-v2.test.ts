import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  canonicalMeasurementPlanV2Json,
  measurementPlanV2ChecksumJson,
  parseMeasurementRunManifestV1,
  parseStoredMeasurementExecutionIdentity,
  type LocationContext,
  type MeasurementPlanV2,
  type MeasurementV2ExecutionNode,
} from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  measurementPlans,
  measurementPlanVersions,
  projects,
  queries,
  runs,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { assertMeasurementRunStampable, queueRunIfProjectIdle } from '../src/run-queue.js'
import { apiRoutes } from '../src/index.js'

const NOW = '2026-08-01T00:00:00.000Z'
const NORTH: LocationContext = { label: 'north-city', city: 'North City', region: 'NC', country: 'US' }
const SOUTH: LocationContext = { label: 'south-city', city: 'South City', region: 'SC', country: 'US' }
const PLACEHOLDER_CHECKSUM = '0'.repeat(64)

interface NodeSpec {
  key: string
  queryId: string
  queryText: string
  providers: string[]
  models?: Record<string, string>
  location: LocationContext | null
}

interface PlanSpec {
  targets: string[]
  groups?: Array<{ key: string; targetKeys: string[] }>
  nodes: NodeSpec[]
  /** Target → the execution node that answers for it. One node may serve many. */
  assignments: Array<{ targetKey: string; nodeKey: string }>
}

function executionNode(spec: NodeSpec): MeasurementV2ExecutionNode {
  return {
    stableKey: spec.key,
    queryId: spec.queryId,
    queryText: spec.queryText,
    context: { providers: spec.providers, models: spec.models ?? {}, location: spec.location },
    expectedSnapshots: spec.providers.length,
  }
}

/** A published v2 revision, checksummed exactly the way the publish path will. */
function v2Plan(spec: PlanSpec): MeasurementPlanV2 {
  const nodesByKey = new Map(spec.nodes.map(node => [node.key, node]))
  const draft: MeasurementPlanV2 = {
    schemaVersion: 2,
    identities: {
      projectBrand: { canonicalHost: 'example.com', ownedHosts: ['example.com'], names: ['Planned Co'] },
    },
    targets: spec.targets.map(key => ({
      stableKey: key,
      label: key,
      aliases: [key],
      urlMatchers: [{ kind: 'prefix', host: 'example.com', pathPrefix: `/${key}`, pathCase: 'insensitive' }],
      mentionNotApplicable: false,
      discoveryIdentity: null,
    })),
    groups: (spec.groups ?? []).map(group => ({
      stableKey: group.key,
      label: group.key,
      targetKeys: group.targetKeys,
      competitors: [],
    })),
    querySnapshots: [...new Map(spec.nodes.map(node => [node.queryId, {
      queryId: node.queryId,
      queryText: node.queryText,
      provenance: { source: 'manual' as const, sourceId: null, capturedAt: NOW },
    }])).values()],
    assignments: spec.assignments.map(assignment => ({
      targetKey: assignment.targetKey,
      queryId: nodesByKey.get(assignment.nodeKey)!.queryId,
      queryClass: 'non-brand',
      executionNodeKey: assignment.nodeKey,
    })),
    executionNodes: spec.nodes.map(executionNode),
    usageEdges: spec.assignments.map(assignment => ({
      executionNodeKey: assignment.nodeKey,
      targetKey: assignment.targetKey,
      queryId: nodesByKey.get(assignment.nodeKey)!.queryId,
    })),
    compiledChecksum: PLACEHOLDER_CHECKSUM,
  }
  const compiledChecksum = crypto.createHash('sha256').update(measurementPlanV2ChecksumJson(draft)).digest('hex')
  return { ...draft, compiledChecksum }
}

function publishV2(db: DatabaseClient, projectId: string, plan: MeasurementPlanV2, revision: number): string {
  const canonicalJson = canonicalMeasurementPlanV2Json(plan)
  const versionId = crypto.randomUUID()
  db.insert(measurementPlanVersions).values({
    id: versionId,
    projectId,
    revision,
    canonicalJson,
    checksum: crypto.createHash('sha256').update(canonicalJson).digest('hex'),
    schemaVersion: 2,
    compiledChecksum: plan.compiledChecksum,
    createdAt: NOW,
  }).run()
  db.insert(measurementPlans).values({ projectId, activeVersionId: versionId, createdAt: NOW, updatedAt: NOW })
    .onConflictDoUpdate({
      target: measurementPlans.projectId,
      set: { activeVersionId: versionId, updatedAt: NOW },
    })
    .run()
  return versionId
}

function seed(options: { queryIds?: string[]; projectProviders?: string[] } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-run-queue-v2-'))
  onTestFinished(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))

  const projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId,
    name: 'planned',
    displayName: 'Planned Co',
    canonicalDomain: 'example.com',
    country: 'US',
    language: 'en',
    providers: options.projectProviders ?? [],
    locations: [NORTH, SOUTH],
    createdAt: NOW,
    updatedAt: NOW,
  }).run()
  for (const [index, queryId] of (options.queryIds ?? ['q-1']).entries()) {
    db.insert(queries).values({ id: queryId, projectId, query: `widget question ${index}`, createdAt: NOW }).run()
  }
  return { db, projectId }
}

function queuedRun(db: DatabaseClient, runId: string) {
  return db.select().from(runs).where(eq(runs.id, runId)).get()!
}

function queue(db: DatabaseClient, projectId: string, params: Parameters<typeof queueRunIfProjectIdle>[1] | Record<string, unknown> = {}) {
  const result = queueRunIfProjectIdle(db, { projectId, ...params } as Parameters<typeof queueRunIfProjectIdle>[1])
  if (result.conflict) throw new Error('unexpected conflict')
  return result.runId
}

describe('a published v2 revision at queue time', () => {
  it('preserves distinct direct and OpenRouter slots and pins route models over instance defaults', () => {
    const { db, projectId } = seed()
    const providers = ['gemini', 'openrouter:google/gemini-2.5-flash', 'openrouter:anthropic/claude-sonnet-4.6']
    publishV2(db, projectId, v2Plan({
      targets: ['widgets'],
      nodes: [{ key: 'exec-routes', queryId: 'q-1', queryText: 'widget question 0', providers, location: NORTH }],
      assignments: [{ targetKey: 'widgets', nodeKey: 'exec-routes' }],
    }), 1)
    const row = queuedRun(db, queue(db, projectId, { runnableProviders: ['gemini', 'openrouter'], providerModels: { gemini: 'gemini-2.5-flash', openrouter: 'openai/gpt-5' } }))
    expect(parseMeasurementRunManifestV1(row.measurementManifest).expectedSlots.map(slot => [slot.provider, slot.requestedModel])).toEqual([
      ['gemini', 'gemini-2.5-flash'],
      ['openrouter:anthropic/claude-sonnet-4.6', 'anthropic/claude-sonnet-4.6'],
      ['openrouter:google/gemini-2.5-flash', 'google/gemini-2.5-flash'],
    ])
    expect(parseStoredMeasurementExecutionIdentity(row.measurementExecutionIdentity).models).toEqual({
      gemini: 'gemini-2.5-flash',
      'openrouter:anthropic/claude-sonnet-4.6': 'anthropic/claude-sonnet-4.6',
      'openrouter:google/gemini-2.5-flash': 'google/gemini-2.5-flash',
    })
  })

  it.each([
    { entry: 'manual', url: '/api/v1/projects/planned/runs', statusCode: 201 },
    { entry: 'bulk', url: '/api/v1/runs', statusCode: 207 },
  ])('launches an OpenRouter-only Advanced plan through the $entry route when the simple roster is empty', async ({ entry, url, statusCode }) => {
    const { db, projectId } = seed({ projectProviders: [] })
    const route = 'openrouter:google/gemini-2.5-flash'
    const versionId = publishV2(db, projectId, v2Plan({
      targets: ['widgets'],
      nodes: [{ key: 'exec-route', queryId: 'q-1', queryText: 'widget question 0', providers: [route], location: NORTH }],
      assignments: [{ targetKey: 'widgets', nodeKey: 'exec-route' }],
    }), 1)
    const app = Fastify()
    onTestFinished(() => app.close())
    app.register(apiRoutes, {
      db,
      skipAuth: true,
      getRunnableProviderNames: () => ['openrouter'],
      getEffectiveProviderModels: () => ({ openrouter: 'openai/gpt-5' }),
      onRunCreated: () => {},
    })

    const response = await app.inject({ method: 'POST', url })

    expect(response.statusCode, response.body).toBe(statusCode)
    const created = entry === 'manual' ? response.json() : response.json()[0]
    expect(created).toMatchObject({ status: 'queued' })
    const row = queuedRun(db, created.id)
    expect(row.measurementPlanVersionId).toBe(versionId)
    expect(parseMeasurementRunManifestV1(row.measurementManifest).expectedSlots).toEqual([
      expect.objectContaining({ provider: route, requestedModel: 'google/gemini-2.5-flash' }),
    ])
  })

  it.each(['simple', 'advanced'].flatMap(portfolio =>
    ['manual', 'batch'].flatMap(entry => ['queued', 'running'].map(status => ({ portfolio, entry, status }))),
  ))('$portfolio $entry sweeps coexist with a $status audit and still reject duplicate sweeps', async ({ portfolio, entry, status }) => {
    const { db, projectId } = seed({ projectProviders: ['openai'] })
    const versionId = portfolio === 'advanced'
      ? publishV2(db, projectId, v2Plan({
        targets: ['north-branch', 'south-branch'],
        groups: [{ key: 'region', targetKeys: ['north-branch', 'south-branch'] }],
        nodes: [
          { key: 'exec-north', queryId: 'q-1', queryText: 'widget question 0', providers: ['openai'], location: NORTH },
          { key: 'exec-south', queryId: 'q-1', queryText: 'widget question 0', providers: ['openai'], location: SOUTH },
        ],
        assignments: [
          { targetKey: 'north-branch', nodeKey: 'exec-north' },
          { targetKey: 'south-branch', nodeKey: 'exec-south' },
        ],
      }), 1)
      : null
    db.insert(runs).values({ id: 'audit', projectId, kind: 'site-audit', status, createdAt: NOW }).run()

    const app = Fastify()
    onTestFinished(() => app.close())
    const dispatched: string[] = []
    app.register(apiRoutes, {
      db, skipAuth: true, getRunnableProviderNames: () => ['openai'],
      onRunCreated: (id) => { dispatched.push(id) },
    })
    const url = entry === 'manual' ? '/api/v1/projects/planned/runs' : '/api/v1/runs'
    const first = await app.inject({ method: 'POST', url })
    expect(first.statusCode).toBe(entry === 'manual' ? 201 : 207)
    const created = entry === 'manual' ? first.json() : first.json()[0]
    const row = queuedRun(db, created.id)
    expect(row).toMatchObject({ kind: 'answer-visibility', status: 'queued', measurementPlanVersionId: versionId })
    expect(row.queryBasketRevision).toBe(1)
    if (versionId) {
      const slots = parseMeasurementRunManifestV1(row.measurementManifest).expectedSlots
      expect(slots).toHaveLength(2)
      expect(slots.map(slot => slot.executionId).sort()).toEqual(['exec-north', 'exec-south'])
      expect(slots.map(slot => slot.context?.label).sort()).toEqual(['north-city', 'south-city'])
      expect(slots.every(slot => slot.provider === 'openai')).toBe(true)
    } else {
      expect(row.measurementManifest).toBeNull()
    }

    const second = await app.inject({ method: 'POST', url })
    if (entry === 'manual') {
      expect(second.statusCode).toBe(409)
      expect(second.json()).toMatchObject({ error: {
        code: 'RUN_IN_PROGRESS',
        message: expect.stringContaining('answer-visibility'),
        details: { projectName: 'planned', kind: 'answer-visibility', activeRunId: row.id },
      } })
    } else {
      expect(second.statusCode).toBe(207)
      expect(second.json()[0]).toMatchObject({ status: 'conflict', error: 'run_in_progress' })
    }
    expect(dispatched).toEqual([row.id])
    expect(db.select().from(runs).all()).toHaveLength(2)
    expect(queuedRun(db, 'audit').status).toBe(status)
  })

  it('materializes the manifest from the revision\'s own execution nodes and frozen engines', () => {
    // The project row names an engine the revision does not run. A v2 revision
    // freezes provider configuration, so the plan wins.
    const { db, projectId } = seed({ projectProviders: ['gemini'] })
    publishV2(db, projectId, v2Plan({
      targets: ['north-branch', 'south-branch'],
      nodes: [
        { key: 'exec-north', queryId: 'q-1', queryText: 'widget question 0', providers: ['openai'], models: { openai: 'gpt-planned' }, location: NORTH },
        { key: 'exec-south', queryId: 'q-1', queryText: 'widget question 0', providers: ['openai'], models: { openai: 'gpt-planned' }, location: SOUTH },
      ],
      assignments: [
        { targetKey: 'north-branch', nodeKey: 'exec-north' },
        { targetKey: 'south-branch', nodeKey: 'exec-south' },
      ],
    }), 1)

    const row = queuedRun(db, queue(db, projectId))
    const manifest = parseMeasurementRunManifestV1(row.measurementManifest)

    expect(manifest.expectedSlots).toHaveLength(2)
    expect(manifest.expectedSlots.map(slot => slot.provider)).toEqual(['openai', 'openai'])
    expect(manifest.expectedSlots.map(slot => slot.executionId).sort()).toEqual(['exec-north', 'exec-south'])
    expect(manifest.expectedSlots.map(slot => slot.context?.label).sort()).toEqual(['north-city', 'south-city'])
    // Requested model identity: what the revision froze, not what the instance
    // happens to point the engine at today.
    expect(manifest.expectedSlots.every(slot => slot.requestedModel === 'gpt-planned')).toBe(true)
  })

  it('pins the version that was active at queue time and records the frozen execution identity', () => {
    const { db, projectId } = seed()
    const firstVersionId = publishV2(db, projectId, v2Plan({
      targets: ['north-branch'],
      nodes: [{ key: 'exec-north', queryId: 'q-1', queryText: 'widget question 0', providers: ['openai'], models: { openai: 'gpt-planned' }, location: NORTH }],
      assignments: [{ targetKey: 'north-branch', nodeKey: 'exec-north' }],
    }), 1)

    const runId = queue(db, projectId)

    // A later revision must never rewrite what an already-queued run measures.
    publishV2(db, projectId, v2Plan({
      targets: ['north-branch'],
      nodes: [{ key: 'exec-later', queryId: 'q-1', queryText: 'widget question 0', providers: ['gemini'], location: SOUTH }],
      assignments: [{ targetKey: 'north-branch', nodeKey: 'exec-later' }],
    }), 2)

    const row = queuedRun(db, runId)
    expect(row.measurementPlanVersionId).toBe(firstVersionId)
    expect(parseMeasurementRunManifestV1(row.measurementManifest).expectedSlots.map(slot => slot.executionId))
      .toEqual(['exec-north'])

    const identity = parseStoredMeasurementExecutionIdentity(row.measurementExecutionIdentity)
    expect(identity.providers).toEqual(['openai'])
    expect(identity.models).toEqual({ openai: 'gpt-planned' })
  })

  it('runs one provider request per execution node however many Properties reuse it', () => {
    // The reuse case the model exists for: one question, one context, one
    // engine, shared by every Property in a portfolio.
    const { db, projectId } = seed()
    const targets = Array.from({ length: 194 }, (_, index) => `property-${String(index + 1).padStart(3, '0')}`)
    publishV2(db, projectId, v2Plan({
      targets,
      nodes: [{ key: 'exec-shared', queryId: 'q-1', queryText: 'widget question 0', providers: ['openai', 'gemini'], location: NORTH }],
      assignments: targets.map(targetKey => ({ targetKey, nodeKey: 'exec-shared' })),
    }), 1)

    const manifest = parseMeasurementRunManifestV1(queuedRun(db, queue(db, projectId)).measurementManifest)

    expect(manifest.expectedSlots).toHaveLength(2)
    expect(manifest.expectedSlots.map(slot => slot.provider)).toEqual(['gemini', 'openai'])
  })

  it('collapses two nodes that describe the same question, place and engine configuration', () => {
    // A duplicate node buys a second provider call and inflates the
    // denominator every rate in the revision is taken over.
    const { db, projectId } = seed()
    publishV2(db, projectId, v2Plan({
      targets: ['north-branch', 'south-branch'],
      nodes: [
        { key: 'exec-a', queryId: 'q-1', queryText: 'widget question 0', providers: ['openai'], models: { openai: 'gpt-planned' }, location: NORTH },
        { key: 'exec-b', queryId: 'q-1', queryText: 'widget question 0', providers: ['openai'], models: { openai: 'gpt-planned' }, location: NORTH },
      ],
      assignments: [
        { targetKey: 'north-branch', nodeKey: 'exec-a' },
        { targetKey: 'south-branch', nodeKey: 'exec-b' },
      ],
    }), 1)

    const manifest = parseMeasurementRunManifestV1(queuedRun(db, queue(db, projectId)).measurementManifest)

    expect(manifest.expectedSlots).toHaveLength(1)
    expect(manifest.expectedSlots[0]!.executionId).toBe('exec-a')
  })

  it('records the instance model pointer when the revision froze none', () => {
    const { db, projectId } = seed()
    publishV2(db, projectId, v2Plan({
      targets: ['north-branch'],
      nodes: [{ key: 'exec-north', queryId: 'q-1', queryText: 'widget question 0', providers: ['openai'], location: NORTH }],
      assignments: [{ targetKey: 'north-branch', nodeKey: 'exec-north' }],
    }), 1)

    const row = queuedRun(db, queue(db, projectId, { providerModels: { openai: 'gpt-instance' } }))

    expect(parseMeasurementRunManifestV1(row.measurementManifest).expectedSlots[0]!.requestedModel).toBe('gpt-instance')
    expect(parseStoredMeasurementExecutionIdentity(row.measurementExecutionIdentity).models).toEqual({ openai: 'gpt-instance' })
  })

  describe('an engine whose frozen ids were retired', () => {
    function mixedRevision(db: DatabaseClient, projectId: string, provider: string, north: string, south: string) {
      publishV2(db, projectId, v2Plan({
        targets: ['north-branch', 'south-branch'],
        nodes: [
          { key: 'exec-north', queryId: 'q-1', queryText: 'widget question 0', providers: [provider], models: { [provider]: north }, location: NORTH },
          { key: 'exec-south', queryId: 'q-1', queryText: 'widget question 0', providers: [provider], models: { [provider]: south }, location: SOUTH },
        ],
        assignments: [
          { targetKey: 'north-branch', nodeKey: 'exec-north' },
          { targetKey: 'south-branch', nodeKey: 'exec-south' },
        ],
      }), 1)
      return queuedRun(db, queue(db, projectId))
    }
    // What the run queue stamped for this revision before the switch: a
    // mixed-model engine was left out of the identity entirely.
    const preSwitchChecksum = (provider: string) => crypto.createHash('sha256')
      .update(JSON.stringify({ models: {}, providers: [provider], schemaVersion: 1 })).digest('hex')

    it('starts a new series for a mixed-model revision that froze sonar and sonar-pro', () => {
      const { db, projectId } = seed()
      const row = mixedRevision(db, projectId, 'perplexity', 'sonar', 'sonar-pro')

      const identity = parseStoredMeasurementExecutionIdentity(row.measurementExecutionIdentity)
      expect(identity.models).toEqual({ perplexity: 'fast + low' })
      expect(identity.checksum).not.toBe(preSwitchChecksum('perplexity'))
      // The slots keep the revision's frozen ids: the revision is immutable.
      expect(parseMeasurementRunManifestV1(row.measurementManifest).expectedSlots.map(slot => slot.requestedModel))
        .toEqual(['sonar', 'sonar-pro'])
    })

    it('records the one engine a retired id and its replacement both run on', () => {
      const { db, projectId } = seed()
      const row = mixedRevision(db, projectId, 'perplexity', 'sonar', 'fast')
      expect(parseStoredMeasurementExecutionIdentity(row.measurementExecutionIdentity).models).toEqual({ perplexity: 'fast' })
    })

    it('leaves a mixed-model engine with no retired id out, so its series does not break', () => {
      const { db, projectId } = seed()
      const identity = parseStoredMeasurementExecutionIdentity(mixedRevision(db, projectId, 'openai', 'gpt-a', 'gpt-b').measurementExecutionIdentity)
      expect(identity.models).toEqual({})
      expect(identity.checksum).toBe(preSwitchChecksum('openai'))
    })
  })

  it('refuses a run that asks for engines the revision was not published with', () => {
    const { db, projectId } = seed()
    publishV2(db, projectId, v2Plan({
      targets: ['north-branch'],
      nodes: [{ key: 'exec-north', queryId: 'q-1', queryText: 'widget question 0', providers: ['openai'], location: NORTH }],
      assignments: [{ targetKey: 'north-branch', nodeKey: 'exec-north' }],
    }), 1)

    expect(() => queueRunIfProjectIdle(db, { projectId, providers: ['gemini'] }))
      .toThrow(/openai/)
    expect(db.select().from(runs).all()).toHaveLength(0)
  })
})

describe('a slice of a published v2 revision', () => {
  function seedSliceable(options: { northProvider?: string; southProvider?: string } = {}) {
    const { db, projectId } = seed({ queryIds: ['q-1', 'q-2'] })
    publishV2(db, projectId, v2Plan({
      targets: ['north-branch', 'south-branch'],
      groups: [{ key: 'metro-group', targetKeys: ['south-branch'] }],
      nodes: [
        { key: 'exec-north', queryId: 'q-1', queryText: 'widget question 0', providers: [options.northProvider ?? 'openai'], location: NORTH },
        { key: 'exec-south', queryId: 'q-2', queryText: 'widget question 1', providers: [options.southProvider ?? 'openai'], location: SOUTH },
      ],
      assignments: [
        { targetKey: 'north-branch', nodeKey: 'exec-north' },
        { targetKey: 'south-branch', nodeKey: 'exec-south' },
      ],
    }), 1)
    return { db, projectId }
  }

  it.each([
    { selection: 'group', payload: { measurementScope: { groups: ['metro-group'] } } },
    { selection: 'target', payload: { measurementScope: { targets: ['south-branch'] } } },
    { selection: 'query', payload: { queries: ['widget question 1'] } },
  ])('preflights the $selection slice against its own providers', async ({ payload }) => {
    const { db } = seedSliceable({ northProvider: 'openai', southProvider: 'claude' })
    const app = Fastify()
    onTestFinished(() => app.close())
    app.register(apiRoutes, {
      db,
      skipAuth: true,
      getRunnableProviderNames: () => ['openai'],
      onRunCreated: () => {},
    })

    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/planned/runs',
      payload,
    })

    expect(response.statusCode, response.body).toBe(503)
    expect(response.json()).toMatchObject({
      error: {
        code: 'NO_PROVIDER',
        details: {
          availableProviders: ['openai'],
          selectedProviders: ['claude'],
          selectionSource: 'project',
        },
      },
    })
    expect(db.select().from(runs).all()).toEqual([])
  })

  it('narrows to the group members, records the scope and keeps the run a probe', () => {
    const { db, projectId } = seedSliceable()

    const row = queuedRun(db, queue(db, projectId, { measurementScope: { groups: ['metro-group'] } }))

    expect(row.measurementScope).toEqual({ groups: ['metro-group'], targets: [], queries: [], resolvedTargets: ['south-branch'] })
    expect(row.trigger).toBe('probe')
    // A spot check measures a subset, so labelling it with the full basket
    // would let it read as though the whole set had been measured.
    expect(row.queryBasketRevision).toBeNull()
    expect(parseMeasurementRunManifestV1(row.measurementManifest).expectedSlots.map(slot => slot.executionId))
      .toEqual(['exec-south'])
  })

  it('names back a group the pinned revision does not contain', () => {
    const { db, projectId } = seedSliceable()

    expect(() => queueRunIfProjectIdle(db, { projectId, measurementScope: { groups: ['west-region'] } }))
      .toThrow(/"west-region"/)
    expect(db.select().from(runs).all()).toHaveLength(0)
  })

  it('measures only the questions a query list names', () => {
    const { db, projectId } = seedSliceable()

    const row = queuedRun(db, queue(db, projectId, { queries: ['widget question 1'] }))

    expect(row.measurementScope).toEqual({ groups: [], targets: [], queries: ['widget question 1'], resolvedTargets: [] })
    expect(parseMeasurementRunManifestV1(row.measurementManifest).expectedSlots.map(slot => slot.executionId))
      .toEqual(['exec-south'])
  })

  it('names back a question the pinned revision does not measure', () => {
    const { db, projectId } = seedSliceable()

    expect(() => queueRunIfProjectIdle(db, { projectId, queries: ['widget question 9'] }))
      .toThrow(/"widget question 9"/)
    expect(db.select().from(runs).all()).toHaveLength(0)
  })
})

describe('no active revision', () => {
  it('refuses a target-scoped run rather than sweeping everything', () => {
    const { db, projectId } = seed()

    expect(() => queueRunIfProjectIdle(db, { projectId, measurementScope: { targets: ['north-branch'] } }))
      .toThrow(/no published measurement plan/i)
    expect(db.select().from(runs).all()).toHaveLength(0)
  })
})

describe('the preflight check', () => {
  it('validates a v2 revision without queueing any work', () => {
    // Publishing and reviewing must never start a run: the preflight the batch
    // trigger uses runs the same checks and writes nothing.
    const { db, projectId } = seed()
    publishV2(db, projectId, v2Plan({
      targets: ['north-branch'],
      nodes: [{ key: 'exec-north', queryId: 'q-1', queryText: 'widget question 0', providers: ['openai'], location: NORTH }],
      assignments: [{ targetKey: 'north-branch', nodeKey: 'exec-north' }],
    }), 1)

    assertMeasurementRunStampable(db, { projectId })

    expect(db.select().from(runs).all()).toHaveLength(0)
  })
})
