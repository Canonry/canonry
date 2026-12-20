import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { and, eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  apiKeys,
  auditLog,
  measurementPlanDrafts,
  measurementQuerySetItems,
  measurementQuerySets,
  projects,
  providerBatches,
  providerBatchRequests,
  queries,
  querySnapshots,
  runs,
  simpleMeasurementDefinitions,
  type DatabaseClient,
} from '@canonry/canonry-db'
import {
  buildSimpleMeasurementDefinition,
  canonicalSimpleMeasurementDefinitionJson,
  CitationStates,
  RunKinds,
  RunStatuses,
  RunTriggers,
} from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'
import { mergeCaseVariantQueries, mergeCaseVariantQueriesEverywhere } from '../src/query-identity.js'
import { selectSentimentSources } from '../src/sentiment-source.js'
import { measurementPlanV2Fixture, publishPlanV2 } from './measurement-plan-v2-fixture.js'

/**
 * ONE TRACKED QUERY PER TEXT, IGNORING CASE AND SURROUNDING SPACES.
 *
 * `queries` is unique on exact text, so `Root canal` and `root canal` could
 * both be stored and every case-insensitive reader mixed their answers. Adds
 * now find the tracked query under any spelling, previews show the merges a
 * replace or apply makes, and pairs stored earlier merge into one row with
 * their history (at startup and hourly), except a pair a measurement holds
 * twice, which the doctor check names.
 */

const ROOT_KEY = 'cnry_case_identity_root'
const PROJECT_ID = 'p-case'
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

function openDb(): DatabaseClient {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-case-identity-'))
  const db = createTestDatabase(path.join(dir, 'test.db'))
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  const now = '2026-11-01T00:00:00.000Z'
  db.insert(projects).values({ id: PROJECT_ID, name: 'case', displayName: 'Case', canonicalDomain: 'case.example', country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
  db.insert(apiKeys).values({ id: crypto.randomUUID(), name: 'root', keyHash: hashApiKey(ROOT_KEY), keyPrefix: ROOT_KEY.slice(0, 9), scopes: ['*'], createdAt: now }).run()
  return db
}

async function startApp(db: DatabaseClient) {
  const app = Fastify()
  app.register(apiRoutes, { db })
  await app.ready()
  cleanups.push(() => app.close())
  return app
}

const headers = { authorization: `Bearer ${ROOT_KEY}` }

function seedQuery(db: DatabaseClient, id: string, query: string, createdAt: string): void {
  db.insert(queries).values({ id, projectId: PROJECT_ID, query, provenance: 'cli', createdAt }).run()
}

function seedRun(db: DatabaseClient, status: (typeof RunStatuses)[keyof typeof RunStatuses] = RunStatuses.completed): string {
  const id = crypto.randomUUID()
  db.insert(runs).values({ id, projectId: PROJECT_ID, kind: RunKinds['answer-visibility'], status, trigger: RunTriggers.manual, createdAt: '2026-11-02T00:00:00.000Z' }).run()
  return id
}

function seedSnapshot(db: DatabaseClient, runId: string, queryId: string, queryText: string | null): void {
  db.insert(querySnapshots).values({
    id: crypto.randomUUID(), runId, queryId, queryText, provider: 'gemini', citationState: CitationStates.cited, createdAt: '2026-11-02T00:00:00.000Z',
  }).run()
}

const storedQueries = (db: DatabaseClient) => db.select({ id: queries.id, query: queries.query }).from(queries)
  .where(eq(queries.projectId, PROJECT_ID)).all().sort((left, right) => left.query.localeCompare(right.query))
const snapshotsOf = (db: DatabaseClient, queryId: string) => db.select().from(querySnapshots).where(eq(querySnapshots.queryId, queryId)).all()

describe('adding a query in another spelling', () => {
  it('finds the tracked query, stores nothing again, and audits what it matched', async () => {
    const db = openDb()
    const app = await startApp(db)
    seedQuery(db, 'q-root', 'Root canal', '2026-11-01T00:00:00.000Z')

    const response = await app.inject({ method: 'POST', url: '/api/v1/projects/case/queries', headers, payload: { queries: ['root canal', ' ROOT CANAL ', 'Crowns', 'crowns', '   '] } })
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json().map((row: { query: string }) => row.query).sort()).toEqual(['Crowns', 'Root canal'])
    expect(storedQueries(db).map(row => row.query)).toEqual(['Crowns', 'Root canal'])
    const audit = db.select().from(auditLog).where(eq(auditLog.action, 'queries.appended')).all()
    expect(audit).toHaveLength(1)
    expect(JSON.parse(audit[0]!.diff!)).toEqual({
      added: ['Crowns'],
      alreadyTracked: [
        { query: 'root canal', trackedAs: 'Root canal' },
        { query: 'ROOT CANAL', trackedAs: 'Root canal' },
        { query: 'crowns', trackedAs: 'Crowns' },
      ],
    })

    const keywords = await app.inject({ method: 'POST', url: '/api/v1/projects/case/keywords', headers, payload: { keywords: ['CROWNS', 'Implants'] } })
    expect(keywords.statusCode, keywords.body).toBe(200)
    expect(storedQueries(db).map(row => row.query)).toEqual(['Crowns', 'Implants', 'Root canal'])
  })
})

describe('removing a query named in another spelling', () => {
  const deletedAudits = (db: DatabaseClient) => db.select().from(auditLog).where(eq(auditLog.action, 'queries.deleted')).all()
    .map(row => JSON.parse(row.diff!))

  it('removes the stored spelling, audits it, and removes nothing for a text it does not track', async () => {
    const db = openDb()
    const app = await startApp(db)
    seedQuery(db, 'q-root', 'Root canal', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-crowns', 'Crowns', '2026-11-01T00:00:01.000Z')
    seedQuery(db, 'q-implants', 'Implants', '2026-11-01T00:00:02.000Z')

    const response = await app.inject({ method: 'DELETE', url: '/api/v1/projects/case/queries', headers, payload: { queries: ['root canal', ' ROOT CANAL ', 'veneers'] } })
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json().map((row: { query: string }) => row.query).sort()).toEqual(['Crowns', 'Implants'])
    expect(storedQueries(db).map(row => row.query)).toEqual(['Crowns', 'Implants'])
    expect(deletedAudits(db)).toEqual([{ deleted: ['Root canal'] }])

    // A text that names nothing tracked removes nothing and audits nothing.
    const none = await app.inject({ method: 'DELETE', url: '/api/v1/projects/case/queries', headers, payload: { queries: ['root canal'] } })
    expect(none.statusCode, none.body).toBe(200)
    expect(storedQueries(db).map(row => row.query)).toEqual(['Crowns', 'Implants'])
    expect(deletedAudits(db)).toHaveLength(1)

    const keywords = await app.inject({ method: 'DELETE', url: '/api/v1/projects/case/keywords', headers, payload: { keywords: ['CROWNS'] } })
    expect(keywords.statusCode, keywords.body).toBe(200)
    expect(keywords.json().map((row: { keyword: string }) => row.keyword)).toEqual(['Implants'])
    expect(storedQueries(db).map(row => row.query)).toEqual(['Implants'])
    expect(deletedAudits(db)).toEqual([{ deleted: ['Root canal'] }, { deleted: ['Crowns'] }])
  })

  // Advanced: a query the published plan holds cannot be removed from the
  // basket, and naming it in another spelling now reaches that refusal
  // instead of removing nothing.
  it('refuses a query an Advanced plan holds in any spelling, and removes one it does not hold', async () => {
    const db = openDb()
    const app = await startApp(db)
    publishPlanV2(db, PROJECT_ID, measurementPlanV2Fixture(), '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-nearby', 'homes near harbor', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-brand', 'northstar reviews', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-stray', 'Harbor Rentals', '2026-11-01T00:00:00.000Z')

    const held = await app.inject({ method: 'DELETE', url: '/api/v1/projects/case/queries', headers, payload: { queries: ['HOMES NEAR HARBOR'] } })
    expect(held.statusCode, held.body).toBe(400)
    // The refusal names the stored query that the other spelling reached.
    expect(held.json().error.details).toMatchObject({
      reason: 'query-assigned-to-measurement',
      queries: [{ queryId: 'q-nearby', query: 'homes near harbor', heldBy: ['plan'] }],
      heldCount: 1,
    })
    const unheld = await app.inject({ method: 'DELETE', url: '/api/v1/projects/case/keywords', headers, payload: { keywords: ['harbor rentals'] } })
    expect(unheld.statusCode, unheld.body).toBe(200)
    expect(storedQueries(db).map(row => row.query)).toEqual(['homes near harbor', 'northstar reviews'])
    expect(deletedAudits(db)).toEqual([{ deleted: ['Harbor Rentals'] }])
  })

  it('refuses a text that is not a string instead of failing on it', async () => {
    const db = openDb()
    const app = await startApp(db)
    seedQuery(db, 'q-root', 'Root canal', '2026-11-01T00:00:00.000Z')
    for (const [url, payload] of [
      ['/api/v1/projects/case/queries', { queries: ['root canal', 7] }],
      ['/api/v1/projects/case/keywords', { keywords: [null] }],
    ] as const) {
      const response = await app.inject({ method: 'DELETE', url, headers, payload })
      expect(response.statusCode, response.body).toBe(400)
      expect(response.json().error.code).toBe('VALIDATION_ERROR')
    }
    expect(storedQueries(db).map(row => row.query)).toEqual(['Root canal'])
  })
})

describe('a run scoped to a query named in another spelling', () => {
  // Simple: run-trigger-scoped.test.ts. Advanced: the run names the tracked
  // spelling, which is the text the published plan measures.
  it('measures the execution an Advanced plan holds under the tracked spelling', async () => {
    const db = openDb()
    const app = await startApp(db)
    const versionId = publishPlanV2(db, PROJECT_ID, measurementPlanV2Fixture(), '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-nearby', 'homes near harbor', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-brand', 'northstar reviews', '2026-11-01T00:00:00.000Z')

    const response = await app.inject({ method: 'POST', url: '/api/v1/projects/case/runs', headers, payload: { queries: [' Homes Near Harbor '] } })
    expect(response.statusCode, response.body).toBe(201)
    const run = db.select().from(runs).where(eq(runs.id, response.json().id)).get()!
    expect(run.queries).toEqual(['homes near harbor'])
    expect(run.measurementPlanVersionId).toBe(versionId)
    expect(run.measurementScope).toEqual({ groups: [], targets: [], queries: ['homes near harbor'], resolvedTargets: [] })
  })
})

describe('previews of a replace or an apply', () => {
  it('report a stored case variant that the write merges, and a kept query it respells', async () => {
    const db = openDb()
    const app = await startApp(db)
    // Seeded after startup, so the startup merge has not folded the pair yet.
    seedQuery(db, 'q-root', 'Root canal', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-root-lower', 'root canal', '2026-11-02T00:00:00.000Z')
    seedQuery(db, 'q-crowns', 'Crowns', '2026-11-01T00:00:00.000Z')

    const replace = await app.inject({ method: 'POST', url: '/api/v1/projects/case/queries/replace-preview', headers, payload: { queries: ['Root canal', 'crowns'] } })
    expect(replace.statusCode, replace.body).toBe(200)
    expect(replace.json().diff).toEqual({
      added: [],
      removed: [],
      unchanged: ['Root canal', 'Crowns'],
      merged: [{ query: 'root canal', into: 'Root canal' }],
      respelled: [{ from: 'Crowns', to: 'crowns' }],
    })
    expect(replace.json().snapshotImpact).toEqual({ affectedQueries: 0, snapshotsDetached: 0 })

    const apply = await app.inject({
      method: 'POST',
      url: '/api/v1/apply/preview',
      headers,
      payload: { apiVersion: 'canonry/v1', kind: 'Project', metadata: { name: 'case' }, spec: { displayName: 'Case', canonicalDomain: 'case.example', country: 'US', language: 'en', queries: ['Root canal', 'Crowns'] } },
    })
    expect(apply.statusCode, apply.body).toBe(200)
    expect(apply.json().queries).toEqual({
      managed: true, added: [], removed: [], merged: [{ query: 'root canal', into: 'Root canal' }], respelled: [], unchangedCount: 2, snapshotsDetached: 0,
    })
    expect(apply.json().changed).toBe(true)
    // A preview writes nothing.
    expect(storedQueries(db)).toHaveLength(3)
  })

  // Sent in the dropped row's spelling, the kept row takes that spelling. The
  // merge still names the kept row by its stored spelling, so the entry never
  // reads "root canal" merges into "root canal".
  it('name the kept query by its stored spelling when it takes the dropped one', async () => {
    const db = openDb()
    const app = await startApp(db)
    seedQuery(db, 'q-root', 'Root canal', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-root-lower', 'root canal', '2026-11-02T00:00:00.000Z')

    const replace = await app.inject({ method: 'POST', url: '/api/v1/projects/case/queries/replace-preview', headers, payload: { queries: ['root canal'] } })
    expect(replace.statusCode, replace.body).toBe(200)
    expect(replace.json().diff).toMatchObject({
      merged: [{ query: 'root canal', into: 'Root canal' }],
      respelled: [{ from: 'Root canal', to: 'root canal' }],
    })

    const apply = await app.inject({
      method: 'POST',
      url: '/api/v1/apply/preview',
      headers,
      payload: { apiVersion: 'canonry/v1', kind: 'Project', metadata: { name: 'case' }, spec: { displayName: 'Case', canonicalDomain: 'case.example', country: 'US', language: 'en', queries: ['root canal'] } },
    })
    expect(apply.statusCode, apply.body).toBe(200)
    expect(apply.json().queries).toMatchObject({
      merged: [{ query: 'root canal', into: 'Root canal' }],
      respelled: [{ from: 'Root canal', to: 'root canal' }],
    })
  })
})

describe('merging stored case-variant pairs', () => {
  it('merges a pair into its earliest row at startup, moving every reference, and does nothing the second time', async () => {
    const db = openDb()
    seedQuery(db, 'q-root', 'Root canal', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-root-lower', 'root canal', '2026-11-02T00:00:00.000Z')
    seedQuery(db, 'q-root-spaced', ' ROOT CANAL ', '2026-11-03T00:00:00.000Z')
    const runId = seedRun(db)
    seedSnapshot(db, runId, 'q-root', 'Root canal')
    seedSnapshot(db, runId, 'q-root', 'Root canal')
    seedSnapshot(db, runId, 'q-root-lower', 'root canal')
    seedSnapshot(db, runId, 'q-root-lower', null)
    seedSnapshot(db, runId, 'q-root-spaced', ' ROOT CANAL ')
    const now = '2026-11-04T00:00:00.000Z'
    db.insert(measurementQuerySets).values([
      { id: 'set-later-only', projectId: PROJECT_ID, name: 'Later only', createdAt: now, updatedAt: now },
      { id: 'set-both', projectId: PROJECT_ID, name: 'Both', createdAt: now, updatedAt: now },
    ]).run()
    db.insert(measurementQuerySetItems).values([
      { id: 'item-later', querySetId: 'set-later-only', queryId: 'q-root-lower', position: 0, createdAt: now },
      { id: 'item-both-kept', querySetId: 'set-both', queryId: 'q-root', position: 0, createdAt: now },
      { id: 'item-both-later', querySetId: 'set-both', queryId: 'q-root-spaced', position: 1, createdAt: now },
    ]).run()
    db.insert(providerBatches).values({
      id: 'batch-1', projectId: PROJECT_ID, runId, provider: 'openai', model: 'gpt-test', status: 'ended', requestCount: 1,
      quotaScope: 'project', quotaPeriod: '2026-11', quotaReserved: 1, deadlineAt: now, createdAt: now, updatedAt: now,
    }).run()
    db.insert(providerBatchRequests).values({ id: 'req-1', batchId: 'batch-1', executionId: 'exec-1', queryId: 'q-root-lower', queryText: 'root canal', requestedModel: 'gpt-test' }).run()

    await startApp(db)

    expect(storedQueries(db)).toEqual([{ id: 'q-root', query: 'Root canal' }])
    expect(snapshotsOf(db, 'q-root')).toHaveLength(5)
    // A merged spelling stays on its answers as their recorded wording.
    expect(snapshotsOf(db, 'q-root').map(row => row.queryText).sort()).toEqual([' ROOT CANAL ', 'Root canal', 'Root canal', 'root canal', 'root canal'])
    expect(db.select().from(measurementQuerySetItems).all().map(item => [item.querySetId, item.queryId]).sort())
      .toEqual([['set-both', 'q-root'], ['set-later-only', 'q-root']])
    expect(db.select().from(providerBatchRequests).get()?.queryId).toBe('q-root')
    const audit = db.select().from(auditLog).where(eq(auditLog.action, 'queries.merged')).all()
    expect(audit).toHaveLength(1)
    expect(audit[0]).toMatchObject({ projectId: PROJECT_ID, actor: 'system', entityId: 'q-root' })
    expect(JSON.parse(audit[0]!.diff!)).toEqual({ kept: 'Root canal', merged: ['root canal', ' ROOT CANAL '], snapshotsMoved: 3, reason: 'case-variant' })

    expect(mergeCaseVariantQueriesEverywhere(db, () => { throw new Error('no project should fail') })).toEqual({ projects: 0, merged: 0 })
    expect(db.select().from(auditLog).where(eq(auditLog.action, 'queries.merged')).all()).toHaveLength(1)
  })

  it('keeps the row a published plan holds, and leaves a group the plan holds twice', () => {
    const db = openDb()
    const plan = measurementPlanV2Fixture({
      querySnapshots: [
        { queryId: 'q-nearby', queryText: 'homes near harbor', provenance: { source: 'manual', sourceId: null, capturedAt: '2026-07-01T00:00:00.000Z' } },
        { queryId: 'q-brand', queryText: 'northstar reviews', provenance: { source: 'manual', sourceId: null, capturedAt: '2026-07-01T00:00:00.000Z' } },
        { queryId: 'q-brand-upper', queryText: 'Northstar Reviews', provenance: { source: 'manual', sourceId: null, capturedAt: '2026-07-01T00:00:00.000Z' } },
      ],
    })
    publishPlanV2(db, PROJECT_ID, plan, '2026-11-01T00:00:00.000Z')
    // The earliest spelling is not the held one: the held row is kept anyway.
    seedQuery(db, 'q-nearby-stray', 'Homes Near Harbor', '2026-10-01T00:00:00.000Z')
    seedQuery(db, 'q-nearby', 'homes near harbor', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-brand', 'northstar reviews', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-brand-upper', 'Northstar Reviews', '2026-11-02T00:00:00.000Z')
    const runId = seedRun(db)
    seedSnapshot(db, runId, 'q-nearby-stray', 'Homes Near Harbor')

    const result = db.transaction(tx => mergeCaseVariantQueries(tx, PROJECT_ID))
    expect(result.merged).toEqual([{ kept: { id: 'q-nearby', query: 'homes near harbor' }, merged: [{ id: 'q-nearby-stray', query: 'Homes Near Harbor' }], snapshotsMoved: 1 }])
    expect(result.unmerged).toEqual([{ spellings: ['northstar reviews', 'Northstar Reviews'], reason: 'measurement' }])
    expect(storedQueries(db).map(row => row.id).sort()).toEqual(['q-brand', 'q-brand-upper', 'q-nearby'])
    expect(snapshotsOf(db, 'q-nearby')).toHaveLength(1)
  })

  // Startup and every hour: a project whose basket holds no pair never takes
  // a write lock, and pairs are found by the merge's own key, which folds
  // case beyond ASCII (SQLite's LOWER does not).
  it('reads every basket once and takes a write lock only for a project that stores a pair', () => {
    const db = openDb()
    const now = '2026-11-01T00:00:00.000Z'
    db.insert(projects).values([
      { id: 'p-clean', name: 'clean', displayName: 'Clean', canonicalDomain: 'clean.example', country: 'US', language: 'en', createdAt: now, updatedAt: now },
      { id: 'p-accents', name: 'accents', displayName: 'Accents', canonicalDomain: 'accents.example', country: 'DE', language: 'de', createdAt: now, updatedAt: now },
    ]).run()
    db.insert(queries).values([
      { id: 'q-clean', projectId: 'p-clean', query: 'Crowns', provenance: 'cli', createdAt: now },
      { id: 'q-accents', projectId: 'p-accents', query: 'Zahnärzte Köln', provenance: 'cli', createdAt: now },
      { id: 'q-accents-upper', projectId: 'p-accents', query: 'ZAHNÄRZTE KÖLN', provenance: 'cli', createdAt: '2026-11-02T00:00:00.000Z' },
    ]).run()
    const transaction = vi.spyOn(db, 'transaction')
    const failed: string[] = []

    expect(mergeCaseVariantQueriesEverywhere(db, projectId => { failed.push(projectId) })).toEqual({ projects: 1, merged: 1 })
    expect(transaction).toHaveBeenCalledTimes(1)
    expect(db.select({ id: queries.id }).from(queries).where(eq(queries.projectId, 'p-accents')).all()).toEqual([{ id: 'q-accents' }])

    transaction.mockClear()
    expect(mergeCaseVariantQueriesEverywhere(db, projectId => { failed.push(projectId) })).toEqual({ projects: 0, merged: 0 })
    expect(transaction).not.toHaveBeenCalled()
    expect(failed).toEqual([])
  })

  it('waits while a sweep is queued or running, since it writes snapshots against the ids it started with', () => {
    const db = openDb()
    seedQuery(db, 'q-root', 'Root canal', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-root-lower', 'root canal', '2026-11-02T00:00:00.000Z')
    const sweep = seedRun(db, RunStatuses.queued)

    expect(db.transaction(tx => mergeCaseVariantQueries(tx, PROJECT_ID))).toEqual({
      merged: [], unmerged: [{ spellings: ['Root canal', 'root canal'], reason: 'sweep' }],
    })
    expect(storedQueries(db)).toHaveLength(2)

    db.update(runs).set({ status: RunStatuses.completed }).where(eq(runs.id, sweep)).run()
    expect(db.transaction(tx => mergeCaseVariantQueries(tx, PROJECT_ID)).merged).toHaveLength(1)
    expect(storedQueries(db)).toEqual([{ id: 'q-root', query: 'Root canal' }])
  })
})

describe('a replace that folds stored spellings together', () => {
  // "root canal" is stored first, and "Root canal" sorts first in the
  // unique text index, so only an explicit order keeps the earliest row.
  function seedLowerFirst(db: DatabaseClient): void {
    seedQuery(db, 'q-lower', 'root canal', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-upper', 'Root canal', '2026-11-02T00:00:00.000Z')
  }

  it('keeps the row the startup merge keeps and moves everything that names the other', async () => {
    const merged = openDb()
    seedLowerFirst(merged)
    expect(merged.transaction(tx => mergeCaseVariantQueries(tx, PROJECT_ID)).merged.map(group => group.kept.id)).toEqual(['q-lower'])

    const db = openDb()
    const app = await startApp(db)
    seedLowerFirst(db)
    const runId = seedRun(db)
    seedSnapshot(db, runId, 'q-upper', 'Root canal')
    const now = '2026-11-04T00:00:00.000Z'
    db.insert(measurementQuerySets).values({ id: 'set-1', projectId: PROJECT_ID, name: 'Set', createdAt: now, updatedAt: now }).run()
    db.insert(measurementQuerySetItems).values({ id: 'item-upper', querySetId: 'set-1', queryId: 'q-upper', position: 0, createdAt: now }).run()
    db.insert(providerBatches).values({
      id: 'batch-1', projectId: PROJECT_ID, runId, provider: 'openai', model: 'gpt-test', status: 'ended', requestCount: 1,
      quotaScope: 'project', quotaPeriod: '2026-11', quotaReserved: 1, deadlineAt: now, createdAt: now, updatedAt: now,
    }).run()
    db.insert(providerBatchRequests).values({ id: 'req-1', batchId: 'batch-1', executionId: 'exec-1', queryId: 'q-upper', queryText: 'Root canal', requestedModel: 'gpt-test' }).run()

    const preview = await app.inject({ method: 'POST', url: '/api/v1/projects/case/queries/replace-preview', headers, payload: { queries: ['Root canal'] } })
    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.json().diff).toEqual({
      added: [], removed: [], unchanged: ['root canal'],
      merged: [{ query: 'Root canal', into: 'root canal' }],
      respelled: [{ from: 'root canal', to: 'Root canal' }],
    })

    const replace = await app.inject({ method: 'PUT', url: '/api/v1/projects/case/queries', headers, payload: { queries: ['Root canal'] } })
    expect(replace.statusCode, replace.body).toBe(200)
    expect(storedQueries(db)).toEqual([{ id: 'q-lower', query: 'Root canal' }])
    expect(snapshotsOf(db, 'q-lower').map(row => row.queryText)).toEqual(['Root canal'])
    expect(db.select().from(measurementQuerySetItems).all().map(item => [item.id, item.queryId])).toEqual([['item-upper', 'q-lower']])
    expect(db.select().from(providerBatchRequests).get()?.queryId).toBe('q-lower')
  })

  it('keeps the later spelling a draft holds, so the replace goes through', async () => {
    const db = openDb()
    const app = await startApp(db)
    seedQuery(db, 'q-upper', 'Root canal', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-lower', 'root canal', '2026-11-02T00:00:00.000Z')
    seedDraftHolding(db, 'q-lower')
    const runId = seedRun(db)
    seedSnapshot(db, runId, 'q-upper', 'Root canal')

    const replace = await app.inject({ method: 'PUT', url: '/api/v1/projects/case/queries', headers, payload: { queries: ['root canal'] } })
    expect(replace.statusCode, replace.body).toBe(200)
    expect(storedQueries(db)).toEqual([{ id: 'q-lower', query: 'root canal' }])
    expect(snapshotsOf(db, 'q-lower').map(row => row.queryText)).toEqual(['Root canal'])
  })

  it('stores the texts it is sent trimmed and ignores a blank one', async () => {
    const db = openDb()
    const app = await startApp(db)
    seedQuery(db, 'q-root', 'Root canal', '2026-11-01T00:00:00.000Z')
    const payload = { queries: ['  Root canal  ', ' Implants ', '   '] }

    const preview = await app.inject({ method: 'POST', url: '/api/v1/projects/case/queries/replace-preview', headers, payload })
    expect(preview.statusCode, preview.body).toBe(200)
    expect(preview.json().diff).toEqual({ added: ['Implants'], removed: [], unchanged: ['Root canal'], merged: [], respelled: [] })
    expect(preview.json().proposed).toEqual(['Root canal', 'Implants'])

    const replace = await app.inject({ method: 'PUT', url: '/api/v1/projects/case/queries', headers, payload })
    expect(replace.statusCode, replace.body).toBe(200)
    expect(storedQueries(db)).toEqual([{ id: expect.any(String), query: 'Implants' }, { id: 'q-root', query: 'Root canal' }])
  })
})

/** A completed Simple sweep that froze `asked` and stored one OpenAI answer to each. */
function seedFrozenSweep(db: DatabaseClient, runId: string, createdAt: string, asked: Array<{ queryId: string; queryText: string; mentioned: boolean }>): void {
  db.insert(runs).values({ id: runId, projectId: PROJECT_ID, kind: RunKinds['answer-visibility'], status: RunStatuses.completed, trigger: RunTriggers.manual, createdAt, finishedAt: createdAt }).run()
  const definition = buildSimpleMeasurementDefinition({
    capturedAt: createdAt,
    identity: { displayName: 'Case', aliases: [], canonicalDomain: 'case.example', ownedDomains: [] },
    country: 'US',
    language: 'en',
    location: null,
    engines: [{ provider: 'openai', requestedModel: 'gpt-test' }],
    competitors: [],
    queries: asked.map(query => ({ queryId: query.queryId, queryText: query.queryText, provenance: 'manual' })),
  })
  db.insert(simpleMeasurementDefinitions).values({
    runId, projectId: PROJECT_ID, definition, capturedAt: createdAt,
    checksum: crypto.createHash('sha256').update(canonicalSimpleMeasurementDefinitionJson(definition)).digest('hex'),
  }).run()
  for (const query of asked) {
    db.insert(querySnapshots).values({
      id: `${runId}:${query.queryId}`, runId, queryId: query.queryId, queryText: query.queryText, provider: 'openai', model: 'gpt-test',
      citationState: CitationStates['not-cited'], answerMentioned: query.mentioned,
      answerText: query.mentioned ? 'Case is a good choice.' : 'Others are good choices.', citedDomains: [], createdAt,
    }).run()
  }
}

/** What each reader of the frozen sweep shows: the report's rows, the overview, the month's sweep check and the sentiment selection. */
async function frozenReads(app: Awaited<ReturnType<typeof startApp>>, db: DatabaseClient) {
  const report = await app.inject({ method: 'GET', url: '/api/v1/projects/case/visibility-report', headers })
  expect(report.statusCode, report.body).toBe(200)
  const overview = await app.inject({ method: 'GET', url: '/api/v1/projects/case/overview', headers })
  expect(overview.statusCode, overview.body).toBe(200)
  const sweeps = await app.inject({ method: 'GET', url: '/api/v1/projects/case/doctor?check=report.sweeps&reportMonth=2026-11', headers })
  expect(sweeps.statusCode, sweeps.body).toBe(200)
  type Rate = { numerator: number | null; denominator: number | null; rate: number | null }
  type Population = { queryClass: string; summary: { answerCount: number; mentionCoverage: Rate }; queries: { items: Array<{ queryId: string | null; query: string; answerCount: number; mentionCoverage: Rate; sourceSnapshotIds: string[] }> } }
  const populations = report.json().populations as Population[]
  return {
    rows: populations.flatMap(population => population.queries.items.map(row => ({
      queryClass: population.queryClass, queryId: row.queryId, query: row.query, answers: row.answerCount, mentioned: row.mentionCoverage, answerIds: row.sourceSnapshotIds,
    }))).sort((left, right) => String(left.queryId).localeCompare(String(right.queryId))),
    summaries: populations.map(population => ({ queryClass: population.queryClass, answers: population.summary.answerCount, mentioned: population.summary.mentionCoverage })),
    overview: overview.json().mentionCoverage,
    sweeps: sweeps.json().checks[0].details.months[0].runs,
    sentiment: selectSentimentSources(db, PROJECT_ID, { runId: 'sweep-1', queryClass: 'non-brand' }).assessments
      .map(assessment => ({ answerId: assessment.snapshotId, queryKeys: assessment.edges.map(edge => edge.queryKey) }))
      .sort((left, right) => left.answerId.localeCompare(right.answerId)),
  }
}

// What each reader of sweep-1 shows when it asked both spellings: "Root
// canal" named the brand and "root canal" did not.
const BOTH_SPELLINGS_ASKED = {
  rows: [
    { queryClass: 'non-brand', queryId: 'q-lower', query: 'root canal', answers: 1, mentioned: { numerator: 0, denominator: 1, rate: 0 }, answerIds: ['sweep-1:q-lower'] },
    { queryClass: 'non-brand', queryId: 'q-upper', query: 'Root canal', answers: 1, mentioned: { numerator: 1, denominator: 1, rate: 1 }, answerIds: ['sweep-1:q-upper'] },
  ],
  sweeps: [{ runId: 'sweep-1', planVersionId: null, complete: true, reason: 'frozen-simple', expected: 2, answered: 2, providers: ['openai'] }],
  sentiment: [{ answerId: 'sweep-1:q-lower', queryKeys: ['q-lower'] }, { answerId: 'sweep-1:q-upper', queryKeys: ['q-upper'] }],
}

describe('a sweep frozen before its spellings merged', () => {
  // A Simple sweep freezes the queries it asked, and each answer keeps the
  // text it was asked with. Merging moves an answer's id to the kept
  // spelling, so the readers of the frozen sweep find each answer's slot by
  // that text: every figure stays as it was before the merge.
  it('reads the same after the startup merge, and history shows the kept query with both answers', async () => {
    const db = openDb()
    // Started before the pair is stored, so this start merges nothing.
    const app = await startApp(db)
    seedQuery(db, 'q-upper', 'Root canal', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-lower', 'root canal', '2026-11-02T00:00:00.000Z')
    seedFrozenSweep(db, 'sweep-1', '2026-11-03T00:00:00.000Z', [
      { queryId: 'q-upper', queryText: 'Root canal', mentioned: true },
      { queryId: 'q-lower', queryText: 'root canal', mentioned: false },
    ])
    const before = await frozenReads(app, db)
    expect(before).toMatchObject(BOTH_SPELLINGS_ASKED)
    expect(before.summaries).toContainEqual({ queryClass: 'non-brand', answers: 2, mentioned: { numerator: 1, denominator: 2, rate: 0.5 } })

    const restarted = await startApp(db)
    expect(storedQueries(db)).toEqual([{ id: 'q-upper', query: 'Root canal' }])
    expect(snapshotsOf(db, 'q-upper').map(row => [row.id, row.queryText]).sort()).toEqual([['sweep-1:q-lower', 'root canal'], ['sweep-1:q-upper', 'Root canal']])
    expect(await frozenReads(restarted, db)).toEqual(before)

    // History reads follow the kept query: both answers, one per engine and run.
    const stats = await restarted.inject({ method: 'GET', url: '/api/v1/projects/case/visibility-stats', headers })
    expect(stats.statusCode, stats.body).toBe(200)
    expect(stats.json().queries).toMatchObject([{ queryId: 'q-upper', query: 'Root canal', total: 2, mentioned: 1, mentionRate: 0.5 }])
    const timeline = await restarted.inject({ method: 'GET', url: '/api/v1/projects/case/timeline', headers })
    expect(timeline.statusCode, timeline.body).toBe(200)
    const [kept, ...others] = timeline.json() as Array<{ query: string; runs: unknown[]; providerRuns: Record<string, unknown[]>; modelRuns: Record<string, unknown[]> }>
    expect(others).toEqual([])
    const oneEntry = [{ runId: 'sweep-1', citationState: 'not-cited', mentionState: 'mentioned', mentionTransition: 'new' }]
    expect(kept).toMatchObject({ query: 'Root canal', runs: oneEntry, providerRuns: { openai: oneEntry }, modelRuns: { 'openai:gpt-test': oneEntry } })
    expect(kept!.providerRuns.openai).toHaveLength(1)
    expect(kept!.modelRuns['openai:gpt-test']).toHaveLength(1)
  })

  it('reads the same when the kept spelling is a later row the draft holds, which the sweep never asked', async () => {
    const db = openDb()
    const app = await startApp(db)
    seedQuery(db, 'q-lower', 'root canal', '2026-11-01T00:00:00.000Z')
    seedFrozenSweep(db, 'sweep-1', '2026-11-03T00:00:00.000Z', [{ queryId: 'q-lower', queryText: 'root canal', mentioned: true }])
    seedQuery(db, 'q-upper', 'Root canal', '2026-11-05T00:00:00.000Z')
    seedDraftHolding(db, 'q-upper')
    const before = await frozenReads(app, db)
    expect(before.rows).toEqual([
      { queryClass: 'non-brand', queryId: 'q-lower', query: 'root canal', answers: 1, mentioned: { numerator: 1, denominator: 1, rate: 1 }, answerIds: ['sweep-1:q-lower'] },
    ])
    expect(before.sweeps).toMatchObject([{ runId: 'sweep-1', complete: true, expected: 1, answered: 1 }])
    expect(before.sentiment).toEqual([{ answerId: 'sweep-1:q-lower', queryKeys: ['q-lower'] }])

    const restarted = await startApp(db)
    expect(storedQueries(db)).toEqual([{ id: 'q-upper', query: 'Root canal' }])
    expect(snapshotsOf(db, 'q-upper').map(row => row.id)).toEqual(['sweep-1:q-lower'])
    expect(await frozenReads(restarted, db)).toEqual(before)
  })

  it('reads the same after a replace folds one spelling into the other', async () => {
    const db = openDb()
    const app = await startApp(db)
    seedQuery(db, 'q-upper', 'Root canal', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-lower', 'root canal', '2026-11-02T00:00:00.000Z')
    seedFrozenSweep(db, 'sweep-1', '2026-11-03T00:00:00.000Z', [
      { queryId: 'q-upper', queryText: 'Root canal', mentioned: true },
      { queryId: 'q-lower', queryText: 'root canal', mentioned: false },
    ])
    const before = await frozenReads(app, db)
    expect(before).toMatchObject(BOTH_SPELLINGS_ASKED)

    const replace = await app.inject({ method: 'PUT', url: '/api/v1/projects/case/queries', headers, payload: { queries: ['root canal'] } })
    expect(replace.statusCode, replace.body).toBe(200)
    // The earliest row is kept and takes the spelling sent; its answers keep theirs.
    expect(storedQueries(db)).toEqual([{ id: 'q-upper', query: 'root canal' }])
    expect(snapshotsOf(db, 'q-upper').map(row => [row.id, row.queryText]).sort()).toEqual([['sweep-1:q-lower', 'root canal'], ['sweep-1:q-upper', 'Root canal']])
    expect(await frozenReads(app, db)).toEqual(before)
  })
})

function seedDraftHolding(db: DatabaseClient, queryId: string): void {
  const now = '2026-11-05T00:00:00.000Z'
  db.insert(measurementPlanDrafts).values({
    id: crypto.randomUUID(),
    projectId: PROJECT_ID,
    schemaVersion: 2,
    authoringJson: JSON.stringify({
      defaultContext: { providers: ['openai'], locations: [] },
      targets: [{ stableKey: 'draft-target', label: 'Draft target', status: 'included', aliases: [], urlMatchers: ['https://draft.example'], source: 'manual' }],
      assignments: [{ targetKey: 'draft-target', queryId, queryClass: 'non-brand', classificationSource: 'operator' }],
      groups: [],
    }),
    createdBy: 'test',
    updatedBy: 'test',
    createdAt: now,
    updatedAt: now,
  }).run()
}

describe('doctor: queries.identity.case-variants', () => {
  const check = async (db: DatabaseClient) => {
    const app = await startApp(db)
    const response = await app.inject({ method: 'GET', url: '/api/v1/projects/case/doctor?check=queries.identity.case-variants', headers })
    expect(response.statusCode, response.body).toBe(200)
    return response.json().checks[0] as { status: string; code: string; summary: string; remediation?: string | null }
  }

  it('is ok when every query is stored once', async () => {
    const db = openDb()
    seedQuery(db, 'q-root', 'Root canal', '2026-11-01T00:00:00.000Z')
    expect(await check(db)).toMatchObject({ status: 'ok', code: 'queries.identity.unique' })
  })

  it('says a pair a sweep held back merges on its own', async () => {
    const db = openDb()
    seedQuery(db, 'q-root', 'Root canal', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-root-lower', 'root canal', '2026-11-02T00:00:00.000Z')
    seedRun(db, RunStatuses.running)
    expect(await check(db)).toMatchObject({
      status: 'warn',
      code: 'queries.identity.case-variants-pending',
      summary: '1 query is tracked in more than one spelling and will merge within the hour, once no sweep is running: "Root canal" / "root canal".',
      remediation: 'Nothing to do: each merges into one row with all its answers.',
    })
  })

  it('names a group the measurement holds twice, with the step that frees it', async () => {
    const db = openDb()
    publishPlanV2(db, PROJECT_ID, measurementPlanV2Fixture({
      querySnapshots: [
        { queryId: 'q-nearby', queryText: 'homes near harbor', provenance: { source: 'manual', sourceId: null, capturedAt: '2026-07-01T00:00:00.000Z' } },
        { queryId: 'q-brand', queryText: 'northstar reviews', provenance: { source: 'manual', sourceId: null, capturedAt: '2026-07-01T00:00:00.000Z' } },
        { queryId: 'q-brand-upper', queryText: 'Northstar Reviews', provenance: { source: 'manual', sourceId: null, capturedAt: '2026-07-01T00:00:00.000Z' } },
      ],
    }), '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-brand', 'northstar reviews', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-brand-upper', 'Northstar Reviews', '2026-11-02T00:00:00.000Z')
    expect(await check(db)).toMatchObject({
      status: 'warn',
      code: 'queries.identity.case-variants-held',
      remediation: 'In Queries, keep one spelling of each and remove the others from the measurement setup; they then merge within the hour. From the CLI: `canonry measurement-plan advanced case query-preview <change.json>`, then `canonry measurement-plan advanced case query-commit <change.json>`.',
    })
  })

  it('says when the measurement setup cannot be read to check a pair', async () => {
    const db = openDb()
    seedQuery(db, 'q-root', 'Root canal', '2026-11-01T00:00:00.000Z')
    seedQuery(db, 'q-root-lower', 'root canal', '2026-11-02T00:00:00.000Z')
    const versionId = publishPlanV2(db, PROJECT_ID, measurementPlanV2Fixture(), '2026-11-01T00:00:00.000Z')
    db.run(`UPDATE measurement_plan_versions SET canonical_json = '{"broken":' WHERE id = '${versionId}'`)
    expect(await check(db)).toMatchObject({
      status: 'warn',
      code: 'queries.identity.case-variants-unchecked',
      remediation: 'Check the measurement setup with `canonry measurement-plan show case`; the spellings merge once the plan and draft read cleanly.',
    })
    expect(db.select().from(queries).where(and(eq(queries.projectId, PROJECT_ID))).all()).toHaveLength(2)
  })
})
