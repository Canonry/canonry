import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  apiKeys,
  createClient,
  measurementPlanDrafts,
  measurementPlans,
  measurementPlanVersions,
  measurementQuerySetItems,
  measurementQuerySets,
  projects,
  queries,
  querySnapshots,
  runs,
} from '@canonry/canonry-db'
import {
  RunStatuses,
  canonicalMeasurementPlanJson,
  canonicalMeasurementPlanV2Json,
  compileMeasurementPlan,
} from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'
import { measurementPlanV2Fixture } from './measurement-plan-v2-fixture.js'

const cleanups: Array<() => Promise<void>> = []
const NOW = '2026-08-30T12:00:00.000Z'

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup()
})

function buildApp(skipAuth = true) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'query-legacy-mutation-guard-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth })
  cleanups.push(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
  return { app, db }
}

function seedProject(db: ReturnType<typeof createClient>, name: string, displayName = name): string {
  const id = crypto.randomUUID()
  db.insert(projects).values({
    id,
    name,
    displayName,
    canonicalDomain: `${name}.example`,
    country: 'US',
    language: 'en',
    createdAt: NOW,
    updatedAt: NOW,
  }).run()
  return id
}

function seedQuery(
  db: ReturnType<typeof createClient>,
  projectId: string,
  query: string,
  id = crypto.randomUUID(),
): string {
  db.insert(queries).values({ id, projectId, query, provenance: 'test', createdAt: NOW }).run()
  return id
}

function seedSnapshot(
  db: ReturnType<typeof createClient>,
  projectId: string,
  queryId: string,
  queryText: string | null,
): string {
  const runId = crypto.randomUUID()
  const id = crypto.randomUUID()
  db.insert(runs).values({
    id: runId,
    projectId,
    kind: 'answer-visibility',
    status: 'completed',
    trigger: 'manual',
    createdAt: NOW,
    finishedAt: NOW,
  }).run()
  db.insert(querySnapshots).values({
    id,
    runId,
    queryId,
    queryText,
    provider: 'openai',
    citationState: 'cited',
    citedDomains: [],
    competitorOverlap: [],
    recommendedCompetitors: [],
    createdAt: NOW,
  }).run()
  return id
}

function activateV1Plan(db: ReturnType<typeof createClient>, projectId: string, assignedQueryId: string): void {
  const plan = compileMeasurementPlan({
    schemaVersion: 1,
    targets: [{
      stableKey: 'legacy-target',
      label: 'Legacy target',
      urls: [{ kind: 'host', host: 'legacy.example' }],
      aliases: ['Legacy target'],
    }],
    groups: [],
    targetQuerySelections: [{ targetKey: 'legacy-target', queryIds: [assignedQueryId] }],
  }, {
    canonicalDomain: 'legacy.example',
    ownedDomains: [],
    brandNames: ['Legacy'],
    trackedQueries: [{ id: assignedQueryId, query: 'Frozen legacy wording' }],
    locations: [],
    defaultContext: null,
    expectedSnapshots: 1,
  })
  const versionId = crypto.randomUUID()
  db.insert(measurementPlanVersions).values({
    id: versionId,
    projectId,
    revision: 1,
    schemaVersion: 1,
    canonicalJson: canonicalMeasurementPlanJson(plan),
    checksum: 'a'.repeat(64),
    createdAt: NOW,
  }).run()
  db.insert(measurementPlans).values({ projectId, activeVersionId: versionId, createdAt: NOW, updatedAt: NOW }).run()
}

function activateV2Plan(db: ReturnType<typeof createClient>, projectId: string, assignedQueryId = 'q-nearby'): string {
  const base = measurementPlanV2Fixture()
  const plan = measurementPlanV2Fixture({
    querySnapshots: base.querySnapshots.filter(snapshot => snapshot.queryId === 'q-nearby').map(snapshot => ({
      ...snapshot,
      queryId: assignedQueryId,
    })),
    assignments: base.assignments.filter(assignment => assignment.queryId === 'q-nearby').map(assignment => ({
      ...assignment,
      queryId: assignedQueryId,
    })),
    executionNodes: base.executionNodes.filter(node => node.queryId === 'q-nearby').map(node => ({
      ...node,
      queryId: assignedQueryId,
    })),
    usageEdges: base.usageEdges.filter(edge => edge.queryId === 'q-nearby').map(edge => ({
      ...edge,
      queryId: assignedQueryId,
    })),
  })
  const versionId = crypto.randomUUID()
  db.insert(measurementPlanVersions).values({
    id: versionId,
    projectId,
    revision: 1,
    schemaVersion: 2,
    canonicalJson: canonicalMeasurementPlanV2Json(plan),
    checksum: 'b'.repeat(64),
    compiledChecksum: plan.compiledChecksum,
    createdAt: NOW,
  }).run()
  db.insert(measurementPlans).values({ projectId, activeVersionId: versionId, createdAt: NOW, updatedAt: NOW }).run()
  return versionId
}

function seedDraft(db: ReturnType<typeof createClient>, projectId: string, assignedQueryId: string): void {
  db.insert(measurementPlanDrafts).values({
    id: crypto.randomUUID(),
    projectId,
    schemaVersion: 2,
    authoringJson: JSON.stringify({
      defaultContext: { providers: ['openai'], locations: [] },
      targets: [{
        stableKey: 'draft-target',
        label: 'Draft target',
        status: 'included',
        aliases: [],
        urlMatchers: ['https://draft.example'],
        source: 'manual',
      }],
      assignments: [{
        targetKey: 'draft-target',
        queryId: assignedQueryId,
        queryClass: 'non-brand',
        classificationSource: 'operator',
      }],
      groups: [],
    }),
    createdBy: 'test',
    updatedBy: 'test',
    createdAt: NOW,
    updatedAt: NOW,
  }).run()
}

function applyBody(name: string, queryTexts: string[], overrides: Record<string, unknown> = {}) {
  return {
    apiVersion: 'canonry/v1',
    kind: 'Project',
    metadata: { name },
    spec: {
      displayName: name,
      canonicalDomain: `${name}.example`,
      country: 'US',
      language: 'en',
      queries: queryTexts,
      ...overrides,
    },
  }
}

describe('legacy query catalog mutation guard', () => {
  it('rejects a v1 frozen raw-text relabel before catalog, snapshot, or query-set writes', async () => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'legacy')
    const queryId = seedQuery(db, projectId, 'Frozen legacy wording', 'legacy-assigned')
    const snapshotId = seedSnapshot(db, projectId, queryId, 'Wording captured with the answer')
    const setId = crypto.randomUUID()
    const itemId = crypto.randomUUID()
    db.insert(measurementQuerySets).values({ id: setId, projectId, name: 'Legacy set', description: null, createdAt: NOW, updatedAt: NOW }).run()
    db.insert(measurementQuerySetItems).values({ id: itemId, querySetId: setId, queryId, position: 1, createdAt: NOW }).run()
    activateV1Plan(db, projectId, queryId)
    await app.ready()

    const preview = await app.inject({
      method: 'POST',
      url: '/api/v1/projects/legacy/queries/replace-preview',
      payload: { queries: ['frozen legacy wording'] },
    })
    expect(preview.statusCode).toBe(400)

    const response = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/legacy/queries',
      payload: { queries: ['frozen legacy wording'] },
    })

    expect(response.statusCode).toBe(400)
    // The refusal names the query and what holds it. A v1 plan holds every
    // query it measures and the query workspace refuses it, so the way out is
    // a republished (v2) setup, then the change in Queries; each CLI step
    // names the file it reads.
    const remediation = "The published plan uses schema v1, which holds every query it measures, so republish the setup first: choose Republish setup under Advanced measurement in the project's Settings, publish it, then make this change in Queries. "
      + 'From the CLI: republish with `canonry measurement-plan advanced legacy draft-action <action.json>` (the create, compile-preview and publish actions, in turn), '
      + 'then preview and commit the change with `canonry measurement-plan advanced legacy query-preview <change.json>` and `canonry measurement-plan advanced legacy query-commit <change.json>`. '
      + 'The change file holds the removals or edits and expectedWorkspaceVersion (the workspaceVersion from `canonry measurement-plan advanced legacy query-workspace`); for the commit, add the previewToken and reviewedAt the preview returns.'
    expect(response.json()).toEqual({ error: {
      code: 'VALIDATION_ERROR',
      message: `This query is assigned to the published measurement plan: "Frozen legacy wording". ${remediation}`,
      details: {
        displayToOperator: true,
        reason: 'query-assigned-to-measurement',
        queries: [{ queryId, query: 'Frozen legacy wording', heldBy: ['plan'] }],
        heldCount: 1,
        planSchemaVersion: 1,
        remediation,
      },
    } })
    // The query workspace that a v2 plan would use refuses this plan, which is why the step is to republish first.
    const workspace = await app.inject({ method: 'GET', url: '/api/v1/projects/legacy/query-tracking' })
    expect(workspace.statusCode).toBe(400)
    expect(workspace.json().error.message).toMatch(/requires a schema-v2 measurement plan/)
    expect(db.select().from(queries).where(eq(queries.id, queryId)).get()).toMatchObject({ query: 'Frozen legacy wording' })
    expect(db.select().from(querySnapshots).where(eq(querySnapshots.id, snapshotId)).get())
      .toMatchObject({ queryId, queryText: 'Wording captured with the answer' })
    expect(db.select().from(measurementQuerySetItems).where(eq(measurementQuerySetItems.id, itemId)).get())
      .toMatchObject({ queryId, position: 1 })

    // Surrounding spaces are trimmed, as an add trims them, so the stored
    // spelling sent with spaces is no relabel and the replace changes nothing.
    const padded = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/legacy/queries',
      payload: { queries: ['  Frozen legacy wording  '] },
    })
    expect(padded.statusCode, padded.body).toBe(200)
    expect(db.select().from(queries).where(eq(queries.id, queryId)).get()).toMatchObject({ query: 'Frozen legacy wording' })
    expect(db.select().from(querySnapshots).where(eq(querySnapshots.id, snapshotId)).get())
      .toMatchObject({ queryId, queryText: 'Wording captured with the answer' })
  })

  it('keeps active-v2 no-ops idempotent and allows cleanup of a truly unassigned catalog query', async () => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'advanced')
    const assignedId = seedQuery(db, projectId, 'homes near harbor', 'q-nearby')
    const unassignedId = seedQuery(db, projectId, 'catalog-only question', 'catalog-only')
    const planVersionId = activateV2Plan(db, projectId, assignedId)
    db.insert(runs).values({
      id: crypto.randomUUID(),
      projectId,
      kind: 'answer-visibility',
      status: RunStatuses.queued,
      trigger: 'manual',
      measurementPlanVersionId: planVersionId,
      createdAt: NOW,
    }).run()
    await app.ready()

    const noop = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/advanced/queries',
      payload: { queries: ['homes near harbor', 'catalog-only question'] },
    })
    expect(noop.statusCode).toBe(200)
    expect(db.select().from(queries).where(eq(queries.id, assignedId)).get()).toMatchObject({ query: 'homes near harbor' })
    expect(db.select().from(queries).where(eq(queries.id, unassignedId)).get()).toMatchObject({ query: 'catalog-only question' })

    const removed = await app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/advanced/queries',
      payload: { queries: ['catalog-only question'] },
    })
    expect(removed.statusCode).toBe(200)
    expect(db.select().from(queries).where(eq(queries.id, assignedId)).get()).toBeDefined()
    expect(db.select().from(queries).where(eq(queries.id, unassignedId)).get()).toBeUndefined()
  })

  it('blocks unassigned cleanup when a queued planless run predates a newly active v2 plan', async () => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'late-plan')
    const assignedId = seedQuery(db, projectId, 'homes near harbor', 'q-nearby')
    const unassignedId = seedQuery(db, projectId, 'catalog-only question', 'catalog-only')
    const runId = crypto.randomUUID()
    db.insert(runs).values({
      id: runId,
      projectId,
      kind: 'answer-visibility',
      status: RunStatuses.queued,
      trigger: 'manual',
      createdAt: NOW,
    }).run()
    activateV2Plan(db, projectId, assignedId)
    await app.ready()

    const response = await app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/late-plan/queries',
      payload: { queries: ['catalog-only question'] },
    })

    expect(response.statusCode).toBe(409)
    // The caller never asked for a run: the refusal says the queries are locked by one, and how to get past it.
    expect(response.json()).toEqual({ error: {
      code: 'RUN_IN_PROGRESS',
      message: `Tracked queries for 'late-plan' can't change while sweep ${runId} is queued or running. Wait for it to finish or cancel it, then retry. From the CLI: \`canonry run show ${runId}\`, or \`canonry run cancel late-plan ${runId}\`.`,
      details: {
        projectName: 'late-plan',
        kind: 'answer-visibility',
        activeRunId: runId,
        reason: 'queries-locked-by-run',
        remediation: `Wait for it to finish or cancel it, then retry. From the CLI: \`canonry run show ${runId}\`, or \`canonry run cancel late-plan ${runId}\`.`,
      },
    } })
    expect(db.select().from(queries).where(eq(queries.id, unassignedId)).get()).toBeDefined()
  })

  it('rejects a mixed v2 keyword delete atomically, leaving the unassigned row and its evidence untouched', async () => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'alias-delete')
    const assignedId = seedQuery(db, projectId, 'homes near harbor', 'q-nearby')
    const unassignedId = seedQuery(db, projectId, 'catalog-only question', 'catalog-only')
    const snapshotId = seedSnapshot(db, projectId, unassignedId, null)
    activateV2Plan(db, projectId, assignedId)
    await app.ready()

    const response = await app.inject({
      method: 'DELETE',
      url: '/api/v1/projects/alias-delete/keywords',
      payload: { keywords: ['homes near harbor', 'catalog-only question'] },
    })

    expect(response.statusCode).toBe(400)
    // Only the assigned query is named: the unassigned one in the same request is not what blocks it.
    // A v2 plan changes in the query workspace, which rewrites the query and the plan together.
    expect(response.json().error).toMatchObject({
      message: 'This query is assigned to the published measurement plan: "homes near harbor". Make this change in Queries, which updates the query and the plan together. '
        + 'From the CLI: preview and commit the change with `canonry measurement-plan advanced alias-delete query-preview <change.json>` and `canonry measurement-plan advanced alias-delete query-commit <change.json>`. '
        + 'The change file holds the removals or edits and expectedWorkspaceVersion (the workspaceVersion from `canonry measurement-plan advanced alias-delete query-workspace`); for the commit, add the previewToken and reviewedAt the preview returns.',
      details: { queries: [{ queryId: assignedId, query: 'homes near harbor', heldBy: ['plan'] }], heldCount: 1, planSchemaVersion: 2 },
    })
    expect(db.select().from(queries).where(eq(queries.id, assignedId)).get()).toBeDefined()
    expect(db.select().from(queries).where(eq(queries.id, unassignedId)).get()).toBeDefined()
    expect(db.select().from(querySnapshots).where(eq(querySnapshots.id, snapshotId)).get())
      .toMatchObject({ queryId: unassignedId, queryText: null })
  })

  it('rejects an active-v2 keyword replacement that would remove its assigned catalog row', async () => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'alias-replace')
    const assignedId = seedQuery(db, projectId, 'homes near harbor', 'q-nearby')
    const unassignedId = seedQuery(db, projectId, 'catalog-only question', 'catalog-only')
    activateV2Plan(db, projectId, assignedId)
    await app.ready()

    const response = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/alias-replace/keywords',
      payload: { keywords: ['catalog-only question'] },
    })

    expect(response.statusCode).toBe(400)
    expect(db.select().from(queries).where(eq(queries.id, assignedId)).get()).toBeDefined()
    expect(db.select().from(queries).where(eq(queries.id, unassignedId)).get()).toBeDefined()
  })

  it('blocks a draft-assigned query by the single-row delete endpoint while allowing no inference from draft existence alone', async () => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'draft')
    const assignedId = seedQuery(db, projectId, 'Draft-managed wording', 'draft-assigned')
    const unassignedId = seedQuery(db, projectId, 'Draft catalog cleanup', 'draft-unassigned')
    seedDraft(db, projectId, assignedId)
    await app.ready()

    const protectedDelete = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/draft/queries/${assignedId}`,
    })
    expect(protectedDelete.statusCode).toBe(400)
    expect(protectedDelete.json().error).toMatchObject({
      message: 'This query is assigned to the measurement draft: "Draft-managed wording". Remove its assignments from the measurement draft, or discard the draft, then retry: '
        + "choose Continue setup under Advanced measurement in the project's Settings. "
        + 'From the CLI: `canonry measurement-plan advanced draft draft-action <action.json>` with the remove-assignment or discard action and the etag that `canonry measurement-plan advanced draft draft` returns.',
      details: { reason: 'query-assigned-to-measurement', queries: [{ queryId: assignedId, query: 'Draft-managed wording', heldBy: ['draft'] }], planSchemaVersion: null },
    })
    expect(db.select().from(queries).where(eq(queries.id, assignedId)).get()).toBeDefined()

    const cleanup = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/draft/queries/${unassignedId}`,
    })
    expect(cleanup.statusCode).toBe(204)
    expect(db.select().from(queries).where(eq(queries.id, unassignedId)).get()).toBeUndefined()
  })

  it('names Republish setup for a draft opened over a schema v1 plan, the button the dashboard shows there', async () => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'legacy-draft')
    const planQueryId = seedQuery(db, projectId, 'Frozen legacy wording', 'legacy-assigned')
    // Added after the v1 publish, so only the draft holds it.
    const draftQueryId = seedQuery(db, projectId, 'Drafted later', 'drafted-later')
    activateV1Plan(db, projectId, planQueryId)
    seedDraft(db, projectId, draftQueryId)
    await app.ready()

    const response = await app.inject({ method: 'DELETE', url: `/api/v1/projects/legacy-draft/queries/${draftQueryId}` })
    expect(response.statusCode).toBe(400)
    expect(response.json().error).toMatchObject({
      message: 'This query is assigned to the measurement draft: "Drafted later". Remove its assignments from the measurement draft, or discard the draft, then retry: '
        + "choose Republish setup under Advanced measurement in the project's Settings. "
        + 'From the CLI: `canonry measurement-plan advanced legacy-draft draft-action <action.json>` with the remove-assignment or discard action and the etag that `canonry measurement-plan advanced legacy-draft draft` returns.',
      details: { queries: [{ queryId: draftQueryId, query: 'Drafted later', heldBy: ['draft'] }], planSchemaVersion: 1 },
    })
  })

  it.each(['/api/v1/apply', '/api/v1/apply/preview'])('%s rolls back earlier config writes when the incoming query set would change an active plan', async url => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'apply-guard', 'Original name')
    const assignedId = seedQuery(db, projectId, 'homes near harbor', 'q-nearby')
    activateV2Plan(db, projectId, assignedId)
    await app.ready()

    const response = await app.inject({
      method: 'POST',
      url,
      payload: applyBody('apply-guard', ['replacement catalog wording'], {
        displayName: 'Changed name',
        canonicalDomain: 'changed.example',
      }),
    })

    expect(response.statusCode).toBe(400)
    expect(db.select().from(projects).where(eq(projects.id, projectId)).get())
      .toMatchObject({ displayName: 'Original name', canonicalDomain: 'apply-guard.example' })
    expect(db.select().from(queries).where(eq(queries.id, assignedId)).get())
      .toMatchObject({ query: 'homes near harbor' })
  })

  it('preserves frozen snapshot wording while filling only missing text during declarative replacement', async () => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'evidence')
    const queryId = seedQuery(db, projectId, 'Old wording')
    const frozenId = seedSnapshot(db, projectId, queryId, 'Wording when captured')
    const missingId = seedSnapshot(db, projectId, queryId, null)
    await app.ready()

    const response = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/evidence/queries',
      payload: { queries: [] },
    })
    expect(response.statusCode).toBe(200)
    expect(db.select().from(querySnapshots).where(eq(querySnapshots.id, frozenId)).get())
      .toMatchObject({ queryId: null, queryText: 'Wording when captured' })
    expect(db.select().from(querySnapshots).where(eq(querySnapshots.id, missingId)).get())
      .toMatchObject({ queryId: null, queryText: 'Old wording' })
  })

  it('preserves frozen snapshot wording while filling only missing text during direct deletion', async () => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'delete-evidence')
    const queryId = seedQuery(db, projectId, 'Deleted wording')
    const frozenId = seedSnapshot(db, projectId, queryId, 'Wording when captured')
    const missingId = seedSnapshot(db, projectId, queryId, null)
    await app.ready()

    const response = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/delete-evidence/queries/${queryId}`,
    })
    expect(response.statusCode).toBe(204)
    expect(db.select().from(querySnapshots).where(eq(querySnapshots.id, frozenId)).get())
      .toMatchObject({ queryId: null, queryText: 'Wording when captured' })
    expect(db.select().from(querySnapshots).where(eq(querySnapshots.id, missingId)).get())
      .toMatchObject({ queryId: null, queryText: 'Deleted wording' })
  })

  it('keeps a simple no-op allowed during an active run but rejects a real catalog change', async () => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'simple-active')
    const queryId = seedQuery(db, projectId, 'Simple wording')
    db.insert(runs).values({
      id: crypto.randomUUID(),
      projectId,
      kind: 'answer-visibility',
      status: RunStatuses.queued,
      trigger: 'manual',
      createdAt: NOW,
    }).run()
    await app.ready()

    const noop = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/simple-active/queries',
      payload: { queries: ['Simple wording'] },
    })
    expect(noop.statusCode).toBe(200)
    expect(db.select().from(queries).where(eq(queries.id, queryId)).get()).toBeDefined()

    const changed = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/simple-active/queries',
      payload: { queries: ['Changed wording'] },
    })
    expect(changed.statusCode).toBe(409)
    expect(changed.json()).toMatchObject({ error: { code: 'RUN_IN_PROGRESS' } })
    expect(db.select().from(queries).where(eq(queries.id, queryId)).get()).toMatchObject({ query: 'Simple wording' })
  })

  it('retains the global read-only write gate before the single-query guard runs', async () => {
    const { app, db } = buildApp(false)
    const token = 'cnry_legacy_query_guard_reader'
    db.insert(apiKeys).values({
      id: crypto.randomUUID(),
      name: 'reader',
      keyHash: hashApiKey(token),
      keyPrefix: token.slice(0, 9),
      scopes: ['read'],
      createdAt: NOW,
    }).run()
    const projectId = seedProject(db, 'readonly')
    const queryId = seedQuery(db, projectId, 'Read-only query')
    await app.ready()

    const response = await app.inject({
      method: 'DELETE',
      url: `/api/v1/projects/readonly/queries/${queryId}`,
      headers: { authorization: `Bearer ${token}` },
    })
    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({ error: { code: 'FORBIDDEN' } })
    expect(db.select().from(queries).where(eq(queries.id, queryId)).get()).toBeDefined()
  })

  it('rejects additions-only replacements while a planless run is queued', async () => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'queued-addition')
    seedQuery(db, projectId, 'Existing question')
    db.insert(runs).values({
      id: crypto.randomUUID(), projectId, kind: 'answer-visibility',
      status: RunStatuses.queued, trigger: 'manual', createdAt: NOW,
    }).run()
    await app.ready()
    const response = await app.inject({
      method: 'PUT', url: '/api/v1/projects/queued-addition/queries',
      payload: { queries: ['Existing question', 'New question'] },
    })
    expect(response.statusCode).toBe(409)
    expect(db.select().from(queries).where(eq(queries.projectId, projectId)).all())
      .toMatchObject([{ query: 'Existing question' }])
  })

  it('fills missing historical text before duplicate collapse and casing-only relabels', async () => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'historical-duplicates')
    const keptId = seedQuery(db, projectId, 'Original QUESTION')
    const duplicateId = seedQuery(db, projectId, 'Original question')
    const keptSnapshot = seedSnapshot(db, projectId, keptId, null)
    const duplicateSnapshot = seedSnapshot(db, projectId, duplicateId, null)
    await app.ready()
    const response = await app.inject({
      method: 'PUT', url: '/api/v1/projects/historical-duplicates/queries',
      payload: { queries: ['original question'] },
    })
    expect(response.statusCode).toBe(200)
    expect(db.select().from(querySnapshots).where(eq(querySnapshots.id, keptSnapshot)).get())
      .toMatchObject({ queryText: 'Original QUESTION' })
    expect(db.select().from(querySnapshots).where(eq(querySnapshots.id, duplicateSnapshot)).get())
      .toMatchObject({ queryText: 'Original question' })
  })
})
