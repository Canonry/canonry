import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { and, eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import {
  apiKeys,
  auditLog,
  createClient,
  measurementQuerySetItems,
  measurementQuerySets,
  migrate,
  projects,
  providerBatches,
  providerBatchRequests,
  queries,
  querySnapshots,
  runs,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { CitationStates, RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'
import { mergeCaseVariantQueries, mergeCaseVariantQueriesEverywhere } from '../src/query-identity.js'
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
  const db = createClient(path.join(dir, 'test.db'))
  migrate(db)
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
