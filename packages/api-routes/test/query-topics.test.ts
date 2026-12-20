import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { and, eq, sql } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  auditLog,
  createClient,
  measurementPlans,
  measurementPlanVersions,
  projects,
  queries,
  querySnapshots,
  queryTopicMembers,
  queryTopics,
  runs,
  schedules,
} from '@canonry/canonry-db'
import { canonicalMeasurementPlanJson, canonicalMeasurementPlanV2Json, compileMeasurementPlan, QUERY_TOPIC_SORT_ORDER_MAX, type ApplyPreviewDto, type ProjectConfigExport, type QueryTopicListDto } from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'
import { measurementPlanV2Fixture } from './measurement-plan-v2-fixture.js'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn()
})

function buildApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-query-topics-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  const app = Fastify()
  app.register(apiRoutes, { db, skipAuth: true, allowLoopbackWebhooks: true })
  cleanups.push(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
  return { app, db }
}

type Db = ReturnType<typeof createClient>
type App = ReturnType<typeof Fastify>

const NOW = '2026-06-01T00:00:00.000Z'

function seedProject(db: Db, name: string, texts: string[]): string {
  const projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId, name, displayName: 'Harbor Dental', canonicalDomain: 'harbor-dental.example', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW,
  }).run()
  for (const query of texts) db.insert(queries).values({ id: crypto.randomUUID(), projectId, query, createdAt: NOW }).run()
  return projectId
}

function queryRows(db: Db, projectId: string): Array<{ id: string; query: string }> {
  return db.select({ id: queries.id, query: queries.query }).from(queries).where(eq(queries.projectId, projectId)).all()
    .sort((a, b) => a.query.localeCompare(b.query))
}

async function call(app: App, method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: unknown) {
  const res = await app.inject({ method, url: `/api/v1${url}`, ...(payload === undefined ? {} : { payload: payload as object }) })
  return { status: res.statusCode, body: res.json() as never }
}

async function topicList(app: App, project: string): Promise<QueryTopicListDto> {
  const res = await call(app, 'GET', `/projects/${project}/topics`)
  expect(res.status).toBe(200)
  return res.body
}

const TEXTS = ['teeth whitening cost', 'emergency dentist', 'dental implants price', 'Invisalign vs braces']

describe('query topic routes', () => {
  it('creates topics, rejects a duplicate name in any case or spacing, and reserves Unassigned', async () => {
    const { app: app, db: db } = buildApp()
    seedProject(db, 'dental', TEXTS)
    const created = await call(app, 'POST', '/projects/dental/topics', { name: '  Cosmetic   dentistry ', description: '  Looks  ' })
    expect(created.status).toBe(201)
    expect(created.body).toMatchObject({ name: 'Cosmetic dentistry', description: 'Looks', sortOrder: 0, queries: [] })

    const duplicate = await call(app, 'POST', '/projects/dental/topics', { name: 'COSMETIC DENTISTRY' })
    expect(duplicate.status).toBe(409)
    expect(duplicate.body).toMatchObject({ error: { code: 'ALREADY_EXISTS' } })

    // The name rules themselves are the contracts schema's; this proves the route applies them.
    for (const name of [' unassigned ', '   ']) {
      expect((await call(app, 'POST', '/projects/dental/topics', { name })).status).toBe(400)
    }
    expect((await call(app, 'POST', '/projects/dental/topics', { name: 'Emergencies' })).body).toMatchObject({ sortOrder: 1 })

    const list = await topicList(app, 'dental')
    expect(list.topics.map(topic => topic.name)).toEqual(['Cosmetic dentistry', 'Emergencies'])
    expect(list.unassigned).toEqual([...TEXTS].sort((a, b) => a.localeCompare(b)))
    expect((await call(app, 'GET', '/projects/missing/topics')).status).toBe(404)
  })

  it('assigns, moves and unassigns queries by text, one topic per query, and reports what changed', async () => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'dental', TEXTS)
    await call(app, 'POST', '/projects/dental/topics', { name: 'Cosmetic' })
    await call(app, 'POST', '/projects/dental/topics', { name: 'Urgent' })

    const first = await call(app, 'PUT', '/projects/dental/topic-assignments', { topic: 'cosmetic', queries: ['TEETH WHITENING COST', ' Invisalign vs braces ', 'teeth whitening cost'] })
    expect(first.status).toBe(200)
    expect(first.body).toMatchObject({ topic: { name: 'Cosmetic' }, unchanged: [] })
    expect((first.body as { changed: unknown[] }).changed).toEqual([
      { query: 'teeth whitening cost', from: null },
      { query: 'Invisalign vs braces', from: null },
    ])

    const again = await call(app, 'PUT', '/projects/dental/topic-assignments', { topic: 'Cosmetic', queries: ['teeth whitening cost'] })
    expect(again.body).toMatchObject({ changed: [], unchanged: ['teeth whitening cost'] })

    const moved = await call(app, 'PUT', '/projects/dental/topic-assignments', { topic: 'Urgent', queries: ['teeth whitening cost', 'emergency dentist'] })
    expect((moved.body as { changed: Array<{ query: string; from: { name: string } | null }> }).changed.map(change => [change.query, change.from?.name ?? null]))
      .toEqual([['teeth whitening cost', 'Cosmetic'], ['emergency dentist', null]])

    const list = await topicList(app, 'dental')
    expect(list.topics.map(topic => [topic.name, topic.queries])).toEqual([
      ['Cosmetic', ['Invisalign vs braces']],
      ['Urgent', ['emergency dentist', 'teeth whitening cost']],
    ])
    expect(list.unassigned).toEqual(['dental implants price'])

    const cleared = await call(app, 'PUT', '/projects/dental/topic-assignments', { topic: null, queries: ['emergency dentist', 'dental implants price'] })
    expect(cleared.body).toMatchObject({ topic: null, changed: [{ query: 'emergency dentist', from: { name: 'Urgent' } }], unchanged: ['dental implants price'] })

    // An untracked query is refused and nothing is written.
    const before = db.select().from(queryTopicMembers).where(eq(queryTopicMembers.projectId, projectId)).all()
    const untracked = await call(app, 'PUT', '/projects/dental/topic-assignments', { topic: 'Cosmetic', queries: ['dental implants price', 'root canal'] })
    expect(untracked.status).toBe(400)
    expect(untracked.body).toMatchObject({ error: { code: 'VALIDATION_ERROR', details: { untrackedQueries: ['root canal'] } } })
    expect(db.select().from(queryTopicMembers).where(eq(queryTopicMembers.projectId, projectId)).all()).toEqual(before)

    expect((await call(app, 'PUT', '/projects/dental/topic-assignments', { topic: 'Ortho', queries: ['emergency dentist'] })).status).toBe(404)
    expect((await call(app, 'PUT', '/projects/dental/topic-assignments', { topic: 'Cosmetic', queries: [] })).status).toBe(400)
  })

  it('renames, describes and reorders a topic in place, by name or id', async () => {
    const { app, db } = buildApp()
    seedProject(db, 'dental', TEXTS)
    const cosmetic = (await call(app, 'POST', '/projects/dental/topics', { name: 'Cosmetic', description: 'Smiles' })).body as { id: string }
    await call(app, 'POST', '/projects/dental/topics', { name: 'Urgent' })
    await call(app, 'PUT', '/projects/dental/topic-assignments', { topic: 'Cosmetic', queries: ['teeth whitening cost'] })

    const renamed = await call(app, 'PATCH', '/projects/dental/topics/cosmetic', { name: 'Cosmetic dentistry' })
    expect(renamed.status).toBe(200)
    expect(renamed.body).toMatchObject({ id: cosmetic.id, name: 'Cosmetic dentistry', description: 'Smiles', queries: ['teeth whitening cost'] })

    expect((await call(app, 'PATCH', '/projects/dental/topics/Urgent', { name: 'COSMETIC DENTISTRY' })).status).toBe(409)
    // A case-only rename of the same topic is allowed.
    expect((await call(app, 'PATCH', `/projects/dental/topics/${cosmetic.id}`, { name: 'cosmetic dentistry' })).body).toMatchObject({ name: 'cosmetic dentistry' })
    expect((await call(app, 'PATCH', `/projects/dental/topics/${cosmetic.id}`, { description: null })).body).toMatchObject({ description: null })
    expect((await call(app, 'PATCH', '/projects/dental/topics/Urgent', { sortOrder: 0 })).status).toBe(200)
    expect((await call(app, 'PATCH', `/projects/dental/topics/${cosmetic.id}`, { sortOrder: 5 })).status).toBe(200)
    expect((await topicList(app, 'dental')).topics.map(topic => topic.name)).toEqual(['Urgent', 'cosmetic dentistry'])

    expect((await call(app, 'PATCH', '/projects/dental/topics/Urgent', {})).status).toBe(400)
    expect((await call(app, 'PATCH', '/projects/dental/topics/Urgent', { name: 'Unassigned' })).status).toBe(400)
    expect((await call(app, 'PATCH', '/projects/dental/topics/Nope', { name: 'X' })).status).toBe(404)
  })

  it('bounds sortOrder, and a topic created after one at the bound shares it instead of overflowing', async () => {
    const { app, db } = buildApp()
    seedProject(db, 'dental', TEXTS)
    await call(app, 'POST', '/projects/dental/topics', { name: 'Cosmetic' })
    for (const sortOrder of [QUERY_TOPIC_SORT_ORDER_MAX + 1, Number.MAX_SAFE_INTEGER]) {
      const refused = await call(app, 'PATCH', '/projects/dental/topics/Cosmetic', { sortOrder })
      expect(refused.status, String(sortOrder)).toBe(400)
      expect(refused.body).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    }
    expect((await call(app, 'PATCH', '/projects/dental/topics/Cosmetic', { sortOrder: QUERY_TOPIC_SORT_ORDER_MAX })).status).toBe(200)
    const next = await call(app, 'POST', '/projects/dental/topics', { name: 'Urgent' })
    expect(next.status).toBe(201)
    expect(next.body).toMatchObject({ name: 'Urgent', sortOrder: QUERY_TOPIC_SORT_ORDER_MAX })
    // A tie orders by name.
    expect((await topicList(app, 'dental')).topics.map(topic => [topic.name, topic.sortOrder]))
      .toEqual([['Cosmetic', QUERY_TOPIC_SORT_ORDER_MAX], ['Urgent', QUERY_TOPIC_SORT_ORDER_MAX]])
  })

  it('deletes a topic: its queries return to Unassigned and no query row or answer is touched', async () => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'dental', TEXTS)
    const runId = crypto.randomUUID()
    db.insert(runs).values({ id: runId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW }).run()
    const whitening = queryRows(db, projectId).find(row => row.query === 'teeth whitening cost')!
    db.insert(querySnapshots).values({ id: crypto.randomUUID(), runId, queryId: whitening.id, queryText: whitening.query, provider: 'openai', citationState: 'cited', answerMentioned: true, createdAt: NOW }).run()

    await call(app, 'POST', '/projects/dental/topics', { name: 'Cosmetic' })
    await call(app, 'PUT', '/projects/dental/topic-assignments', { topic: 'Cosmetic', queries: ['teeth whitening cost', 'Invisalign vs braces'] })
    const rowsBefore = queryRows(db, projectId)
    const snapshotsBefore = db.select().from(querySnapshots).all()

    const deleted = await call(app, 'DELETE', '/projects/dental/topics/COSMETIC')
    expect(deleted.status).toBe(200)
    expect(deleted.body).toMatchObject({ deleted: { name: 'Cosmetic' }, unassigned: ['Invisalign vs braces', 'teeth whitening cost'] })
    expect((await topicList(app, 'dental')).topics).toEqual([])
    expect(db.select().from(queryTopicMembers).all()).toEqual([])
    expect(queryRows(db, projectId)).toEqual(rowsBefore)
    expect(db.select().from(querySnapshots).all()).toEqual(snapshotsBefore)
    expect((await call(app, 'DELETE', '/projects/dental/topics/Cosmetic')).status).toBe(404)

    const actions = db.select({ action: auditLog.action }).from(auditLog).where(eq(auditLog.projectId, projectId)).all().map(row => row.action)
    expect(actions).toEqual(['query-topic.created', 'query-topic.assigned', 'query-topic.deleted'])
  })

  it('keeps a query\'s topic when the query is removed and added again, and never touches query rows', async () => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'dental', TEXTS)
    await call(app, 'POST', '/projects/dental/topics', { name: 'Urgent' })
    const rowsBefore = queryRows(db, projectId)
    await call(app, 'PUT', '/projects/dental/topic-assignments', { topic: 'Urgent', queries: ['emergency dentist'] })
    expect(queryRows(db, projectId)).toEqual(rowsBefore)

    expect((await call(app, 'DELETE', '/projects/dental/queries', { queries: ['emergency dentist'] })).status).toBe(200)
    const gone = await topicList(app, 'dental')
    expect(gone.topics[0]!.queries).toEqual([])
    expect(gone.unassigned).not.toContain('emergency dentist')

    expect((await call(app, 'POST', '/projects/dental/queries', { queries: ['Emergency Dentist'] })).status).toBe(200)
    const back = await topicList(app, 'dental')
    expect(back.topics[0]!.queries).toEqual(['Emergency Dentist'])
  })

  it('is Simple-only: an Advanced portfolio can list and delete topics, but not create, change or read them by topic', async () => {
    const { app, db } = buildApp()
    const projectId = seedProject(db, 'dental', TEXTS)
    await call(app, 'POST', '/projects/dental/topics', { name: 'Cosmetic' })
    await call(app, 'POST', '/projects/dental/topics', { name: 'Urgent' })
    const plan = measurementPlanV2Fixture()
    db.insert(measurementPlanVersions).values({ id: 'version', projectId, revision: 1, schemaVersion: 2, canonicalJson: canonicalMeasurementPlanV2Json(plan), checksum: 'a'.repeat(64), compiledChecksum: plan.compiledChecksum, createdAt: NOW }).run()
    db.insert(measurementPlans).values({ projectId, activeVersionId: 'version', createdAt: NOW, updatedAt: NOW }).run()

    for (const [method, url, payload] of [
      ['POST', '/projects/dental/topics', { name: 'Ortho' }],
      ['PATCH', '/projects/dental/topics/Cosmetic', { name: 'Cosmetic dentistry' }],
      ['PUT', '/projects/dental/topic-assignments', { topic: 'Cosmetic', queries: ['teeth whitening cost'] }],
      ['GET', '/projects/dental/visibility-stats?groupBy=topic', undefined],
      ['GET', '/projects/dental/visibility-stats?topic=Cosmetic', undefined],
    ] as const) {
      const res = await call(app, method, url, payload)
      expect(res.status, `${method} ${url}`).toBe(400)
      expect(res.body).toMatchObject({ error: { code: 'VALIDATION_ERROR', message: expect.stringContaining('Simple projects only') } })
    }
    // The plain read is unaffected.
    expect((await call(app, 'GET', '/projects/dental/visibility-stats')).status).toBe(200)
    expect((await topicList(app, 'dental')).topics.map(topic => topic.name)).toEqual(['Cosmetic', 'Urgent'])
    expect((await call(app, 'DELETE', '/projects/dental/topics/Urgent')).status).toBe(200)
    // The export leaves topics out, so it still applies.
    const exported = (await call(app, 'GET', '/projects/dental/export')).body as ProjectConfigExport
    expect(exported.spec.topics).toBeUndefined()
  })
})

// ── config as code ──────────────────────────────────────────────────────────

const config = (spec: Record<string, unknown>) => ({
  apiVersion: 'canonry/v1',
  kind: 'Project',
  metadata: { name: 'clinic' },
  spec: { displayName: 'Harbor Dental', canonicalDomain: 'harbor-dental.example', country: 'US', language: 'en', ...spec },
})

describe('topics through apply and export', () => {
  it('round-trips through apply and export without re-creating query rows or resuming a paused schedule', async () => {
    const { app, db } = buildApp()
    const first = await call(app, 'POST', '/apply', config({
      queries: TEXTS,
      topics: [
        { name: 'Cosmetic', description: 'Smiles', queries: ['teeth whitening cost', 'INVISALIGN VS BRACES'] },
        { name: 'Urgent', queries: ['emergency dentist'] },
      ],
      schedule: { preset: 'daily' },
    }))
    expect(first.status).toBe(200)
    const projectId = (first.body as { id: string }).id
    db.update(schedules).set({ enabled: false }).where(eq(schedules.projectId, projectId)).run()

    const list = await topicList(app, 'clinic')
    expect(list.topics.map(topic => [topic.name, topic.description, topic.sortOrder, topic.queries])).toEqual([
      ['Cosmetic', 'Smiles', 0, ['Invisalign vs braces', 'teeth whitening cost']],
      ['Urgent', null, 1, ['emergency dentist']],
    ])
    expect(list.unassigned).toEqual(['dental implants price'])

    const exported = (await call(app, 'GET', '/projects/clinic/export')).body as ProjectConfigExport
    expect(exported.spec.topics).toEqual([
      { name: 'Cosmetic', description: 'Smiles', queries: ['Invisalign vs braces', 'teeth whitening cost'] },
      { name: 'Urgent', queries: ['emergency dentist'] },
    ])

    const rowsBefore = queryRows(db, projectId)
    const topicIdsBefore = db.select({ id: queryTopics.id }).from(queryTopics).all()
    const preview = (await call(app, 'POST', '/apply/preview', exported)).body as ApplyPreviewDto
    expect(preview.topics).toEqual({ managed: true, added: [], removed: [], changed: [], assignments: [] })
    expect(preview.changed).toBe(false)
    expect((await call(app, 'POST', '/apply', exported)).status).toBe(200)
    expect(queryRows(db, projectId)).toEqual(rowsBefore)
    expect(db.select({ id: queryTopics.id }).from(queryTopics).all()).toEqual(topicIdsBefore)
    expect(db.select({ enabled: schedules.enabled }).from(schedules).where(eq(schedules.projectId, projectId)).get()).toEqual({ enabled: false })
  })

  it('applies an unchanged export as a no-op: positions with a gap and a tie, an empty topic, a dormant member', async () => {
    const { app, db } = buildApp()
    // Build the state through the routes, as an operator would.
    expect((await call(app, 'POST', '/apply', config({ queries: TEXTS }))).status).toBe(200)
    const projectId = db.select({ id: projects.id }).from(projects).get()!.id
    for (const body of [{ name: 'Cosmetic', description: 'Smiles' }, { name: 'Urgent' }, { name: 'Pediatric' }]) {
      expect((await call(app, 'POST', '/projects/clinic/topics', body)).status).toBe(201)
    }
    // Cosmetic and the empty Pediatric tie at 5 (shown by name), after Urgent at 1.
    expect((await call(app, 'PATCH', '/projects/clinic/topics/Cosmetic', { sortOrder: 5 })).status).toBe(200)
    expect((await call(app, 'PATCH', '/projects/clinic/topics/Pediatric', { sortOrder: 5 })).status).toBe(200)
    await call(app, 'PUT', '/projects/clinic/topic-assignments', { topic: 'Cosmetic', queries: ['teeth whitening cost', 'Invisalign vs braces'] })
    await call(app, 'PUT', '/projects/clinic/topic-assignments', { topic: 'Urgent', queries: ['emergency dentist', 'dental implants price'] })
    // A member whose query is no longer tracked stays dormant in its topic.
    expect((await call(app, 'DELETE', '/projects/clinic/queries', { queries: ['dental implants price'] })).status).toBe(200)

    const topicState = () => db.select({ id: queryTopics.id, name: queryTopics.name, description: queryTopics.description, sortOrder: queryTopics.sortOrder, updatedAt: queryTopics.updatedAt })
      .from(queryTopics).where(eq(queryTopics.projectId, projectId)).all().sort((a, b) => a.name.localeCompare(b.name))
    const memberState = () => db.select({ queryKey: queryTopicMembers.queryKey, topicId: queryTopicMembers.topicId, createdAt: queryTopicMembers.createdAt })
      .from(queryTopicMembers).where(eq(queryTopicMembers.projectId, projectId)).all().sort((a, b) => a.queryKey.localeCompare(b.queryKey))
    expect(topicState().map(topic => [topic.name, topic.sortOrder])).toEqual([['Cosmetic', 5], ['Pediatric', 5], ['Urgent', 1]])

    const exported = (await call(app, 'GET', '/projects/clinic/export')).body as ProjectConfigExport
    expect(exported.spec.topics).toEqual([
      { name: 'Urgent', queries: ['emergency dentist'] },
      { name: 'Cosmetic', description: 'Smiles', queries: ['Invisalign vs braces', 'teeth whitening cost'] },
      { name: 'Pediatric', queries: [] },
    ])

    const rowsBefore = queryRows(db, projectId)
    const topicsBefore = topicState()
    const membersBefore = memberState()
    expect(membersBefore).toHaveLength(4)
    const preview = (await call(app, 'POST', '/apply/preview', exported)).body as ApplyPreviewDto
    expect(preview.changed).toBe(false)
    expect(preview.topics).toEqual({ managed: true, added: [], removed: [], changed: [], assignments: [] })
    expect((await call(app, 'POST', '/apply', exported)).status).toBe(200)

    expect(queryRows(db, projectId)).toEqual(rowsBefore)
    expect(topicState()).toEqual(topicsBefore)
    expect(memberState()).toEqual(membersBefore)
    const audits = db.select({ diff: auditLog.diff }).from(auditLog)
      .where(and(eq(auditLog.projectId, projectId), eq(auditLog.action, 'query-topics.replaced'))).all()
    expect(audits.map(row => JSON.parse(row.diff!))).toEqual([{ topics: ['Urgent', 'Cosmetic', 'Pediatric'], added: [], removed: [], queriesMoved: 0, assignments: [] }])
    expect((await call(app, 'GET', '/projects/clinic/export')).body).toEqual(exported)

    // Reordering the list is a change: the topics take their positions in it.
    const reordered = { ...exported, spec: { ...exported.spec, topics: [exported.spec.topics![2]!, exported.spec.topics![0]!, exported.spec.topics![1]!] } }
    const reorderPreview = (await call(app, 'POST', '/apply/preview', reordered)).body as ApplyPreviewDto
    expect(reorderPreview.topics.changed.map(change => [change.name, change.before.sortOrder, change.after.sortOrder])).toEqual([
      ['Pediatric', 5, 0],
      ['Cosmetic', 5, 2],
    ])
    expect((await call(app, 'POST', '/apply', reordered)).status).toBe(200)
    expect((await topicList(app, 'clinic')).topics.map(topic => [topic.name, topic.sortOrder])).toEqual([['Pediatric', 0], ['Urgent', 1], ['Cosmetic', 2]])
  })

  it('applies an export that lists two case spellings of one query under their topic', async () => {
    const { app, db } = buildApp()
    expect((await call(app, 'POST', '/apply', config({ queries: TEXTS }))).status).toBe(200)
    const projectId = db.select({ id: projects.id }).from(projects).get()!.id
    // Two spellings stored as separate rows (the queries table is unique on
    // the exact text), written once the server is ready so that neither an
    // add route nor anything the server does at startup folds them into one.
    for (const query of ['Root canal', 'root canal']) {
      db.insert(queries).values({ id: crypto.randomUUID(), projectId, query, createdAt: NOW }).run()
    }
    await call(app, 'POST', '/projects/clinic/topics', { name: 'Restorative' })
    // One membership key holds both rows.
    await call(app, 'PUT', '/projects/clinic/topic-assignments', { topic: 'Restorative', queries: ['root canal'] })
    const topicId = db.select({ id: queryTopics.id }).from(queryTopics).get()!.id

    const exported = (await call(app, 'GET', '/projects/clinic/export')).body as ProjectConfigExport
    expect([...exported.spec.queries].sort()).toEqual([...TEXTS, 'Root canal', 'root canal'].sort())
    expect(exported.spec.topics).toEqual([{ name: 'Restorative', queries: ['root canal', 'Root canal'] }])

    const preview = await call(app, 'POST', '/apply/preview', exported)
    expect(preview.status, JSON.stringify(preview.body)).toBe(200)
    expect((preview.body as ApplyPreviewDto).topics).toEqual({ managed: true, added: [], removed: [], changed: [], assignments: [] })
    const spellingIds = queryRows(db, projectId).filter(row => row.query.toLowerCase() === 'root canal').map(row => row.id)
    expect(spellingIds).toHaveLength(2)
    expect((await call(app, 'POST', '/apply', exported)).status).toBe(200)

    // spec.queries reconciles by normalized text, as it does with no topics:
    // the two spellings become one row, which keeps one of their ids. The
    // topic keeps its id, and the remaining row stays in it.
    const kept = queryRows(db, projectId).filter(row => row.query.toLowerCase() === 'root canal')
    expect(kept).toHaveLength(1)
    expect(spellingIds).toContain(kept[0]!.id)
    expect((await topicList(app, 'clinic')).topics.map(topic => [topic.id, topic.name, topic.queries])).toEqual([[topicId, 'Restorative', [kept[0]!.query]]])
    const second = (await call(app, 'GET', '/projects/clinic/export')).body as ProjectConfigExport
    expect(second.spec.topics).toEqual([{ name: 'Restorative', queries: [kept[0]!.query] }])

    // From there an unchanged export is a fixed point.
    const rowsBefore = queryRows(db, projectId)
    const again = (await call(app, 'POST', '/apply/preview', second)).body as ApplyPreviewDto
    expect(again.changed).toBe(false)
    expect((await call(app, 'POST', '/apply', second)).status).toBe(200)
    expect(queryRows(db, projectId)).toEqual(rowsBefore)
    expect((await call(app, 'GET', '/projects/clinic/export')).body).toEqual(second)
  })

  it('audits the queries each apply moved, against membership before it: deleting a populated topic counts its queries', async () => {
    const { app, db } = buildApp()
    const audits = () => db.select({ diff: auditLog.diff }).from(auditLog).where(eq(auditLog.action, 'query-topics.replaced')).orderBy(sql`rowid`).all()
      .map(row => JSON.parse(row.diff!) as { queriesMoved: number; removed: string[]; assignments: Array<{ query: string; from: string | null; to: string | null }> })

    await call(app, 'POST', '/apply', config({
      queries: TEXTS,
      topics: [{ name: 'Cosmetic', queries: ['teeth whitening cost', 'Invisalign vs braces'] }, { name: 'Urgent', queries: ['emergency dentist'] }],
    }))
    expect(audits()[0]).toMatchObject({ queriesMoved: 3, removed: [] })
    expect(audits()[0]!.assignments).toEqual([
      { query: 'emergency dentist', from: null, to: 'Urgent' },
      { query: 'Invisalign vs braces', from: null, to: 'Cosmetic' },
      { query: 'teeth whitening cost', from: null, to: 'Cosmetic' },
    ])

    // Cosmetic is deleted with two queries in it: one returns to Unassigned, one moves to Urgent.
    await call(app, 'POST', '/apply', config({ queries: TEXTS, topics: [{ name: 'Urgent', queries: ['emergency dentist', 'Invisalign vs braces'] }] }))
    expect(audits()[1]).toEqual({
      topics: ['Urgent'], added: [], removed: ['Cosmetic'], queriesMoved: 2,
      assignments: [
        { query: 'Invisalign vs braces', from: 'Cosmetic', to: 'Urgent' },
        { query: 'teeth whitening cost', from: 'Cosmetic', to: null },
      ],
    })

    // topics: [] clears the populated Urgent: both of its queries count.
    await call(app, 'POST', '/apply', config({ queries: TEXTS, topics: [] }))
    expect(audits()[2]).toEqual({
      topics: [], added: [], removed: ['Urgent'], queriesMoved: 2,
      assignments: [
        { query: 'emergency dentist', from: 'Urgent', to: null },
        { query: 'Invisalign vs braces', from: 'Urgent', to: null },
      ],
    })

    // Nothing left to move.
    await call(app, 'POST', '/apply', config({ queries: TEXTS, topics: [] }))
    expect(audits()[3]).toEqual({ topics: [], added: [], removed: [], queriesMoved: 0, assignments: [] })
    expect(audits()).toHaveLength(4)
  })

  it('previews and applies topic changes: added, removed, renamed in place, and moved queries', async () => {
    const { app, db } = buildApp()
    await call(app, 'POST', '/apply', config({
      queries: TEXTS,
      topics: [
        { name: 'Cosmetic', queries: ['teeth whitening cost'] },
        { name: 'Urgent', queries: ['emergency dentist'] },
      ],
    }))
    const projectId = db.select({ id: projects.id }).from(projects).get()!.id
    const rowsBefore = queryRows(db, projectId)
    const cosmeticId = db.select({ id: queryTopics.id }).from(queryTopics).where(eq(queryTopics.name, 'Cosmetic')).get()!.id
    const next = config({
      queries: TEXTS,
      topics: [
        { name: 'Restorative', queries: ['dental implants price', 'emergency dentist'] },
        { name: 'cosmetic', description: 'Smiles', queries: ['teeth whitening cost', 'Invisalign vs braces'] },
      ],
    })

    const preview = (await call(app, 'POST', '/apply/preview', next)).body as ApplyPreviewDto
    expect(preview.changed).toBe(true)
    expect(preview.topics.managed).toBe(true)
    expect(preview.topics.added).toEqual(['Restorative'])
    expect(preview.topics.removed).toEqual(['Urgent'])
    expect(preview.topics.changed).toEqual([{
      name: 'cosmetic',
      before: { name: 'Cosmetic', description: null, sortOrder: 0 },
      after: { name: 'cosmetic', description: 'Smiles', sortOrder: 1 },
    }])
    expect(preview.topics.assignments).toEqual(expect.arrayContaining([
      { query: 'dental implants price', from: null, to: 'Restorative' },
      { query: 'emergency dentist', from: 'Urgent', to: 'Restorative' },
      { query: 'Invisalign vs braces', from: null, to: 'cosmetic' },
    ]))
    expect(preview.topics.assignments).toHaveLength(3)
    expect(preview.queries).toMatchObject({ added: [], removed: [] })
    // The preview wrote nothing.
    expect((await topicList(app, 'clinic')).topics.map(topic => topic.name)).toEqual(['Cosmetic', 'Urgent'])

    expect((await call(app, 'POST', '/apply', next)).status).toBe(200)
    const list = await topicList(app, 'clinic')
    expect(list.topics.map(topic => [topic.name, topic.queries])).toEqual([
      ['Restorative', ['dental implants price', 'emergency dentist']],
      ['cosmetic', ['Invisalign vs braces', 'teeth whitening cost']],
    ])
    expect(list.topics[1]!.id).toBe(cosmeticId)
    expect(list.unassigned).toEqual([])
    expect(queryRows(db, projectId)).toEqual(rowsBefore)
    const audit = db.select({ action: auditLog.action }).from(auditLog).where(eq(auditLog.projectId, projectId)).all().map(row => row.action)
    expect(audit.filter(action => action === 'query-topics.replaced')).toHaveLength(2)
  })

  it('leaves topics alone when the spec has no topics key, and clears them with topics: []', async () => {
    const { app } = buildApp()
    await call(app, 'POST', '/apply', config({ queries: TEXTS, topics: [{ name: 'Cosmetic', queries: ['teeth whitening cost'] }] }))
    const untouched = await call(app, 'POST', '/apply', config({ queries: TEXTS }))
    expect(untouched.status).toBe(200)
    expect((await topicList(app, 'clinic')).topics.map(topic => topic.queries)).toEqual([['teeth whitening cost']])

    const preview = (await call(app, 'POST', '/apply/preview', config({ queries: TEXTS, topics: [] }))).body as ApplyPreviewDto
    expect(preview.topics).toMatchObject({ managed: true, removed: ['Cosmetic'], assignments: [{ query: 'teeth whitening cost', from: 'Cosmetic', to: null }] })
    await call(app, 'POST', '/apply', config({ queries: TEXTS, topics: [] }))
    expect((await topicList(app, 'clinic')).topics).toEqual([])
  })

  it('keeps a topic for a query the apply removes, so adding it back restores it, and previews that', async () => {
    const { app } = buildApp()
    await call(app, 'POST', '/apply', config({ queries: TEXTS }))
    await call(app, 'POST', '/projects/clinic/topics', { name: 'Urgent' })
    await call(app, 'PUT', '/projects/clinic/topic-assignments', { topic: 'Urgent', queries: ['emergency dentist'] })

    await call(app, 'POST', '/apply', config({ queries: TEXTS.filter(text => text !== 'emergency dentist') }))
    expect((await topicList(app, 'clinic')).topics[0]!.queries).toEqual([])

    const back = config({ queries: TEXTS })
    const preview = (await call(app, 'POST', '/apply/preview', back)).body as ApplyPreviewDto
    expect(preview.topics).toMatchObject({ managed: false, added: [], removed: [], assignments: [{ query: 'emergency dentist', from: null, to: 'Urgent' }] })
    await call(app, 'POST', '/apply', back)
    expect((await topicList(app, 'clinic')).topics[0]!.queries).toEqual(['emergency dentist'])
  })

  it('refuses a topic query that is not tracked, a query under two topics, and a repeated topic name', async () => {
    const { app } = buildApp()
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ queries: TEXTS, topics: [{ name: 'Cosmetic', queries: ['root canal'] }] }, 'spec.topics.0.queries.0'],
      [{ queries: TEXTS, topics: [{ name: 'A', queries: ['emergency dentist'] }, { name: 'B', queries: ['Emergency Dentist'] }] }, 'spec.topics.1.queries.0'],
      [{ queries: TEXTS, topics: [{ name: 'Cosmetic' }, { name: ' COSMETIC ' }] }, 'spec.topics.1.name'],
      [{ queries: TEXTS, topics: [{ name: 'Unassigned' }] }, 'spec.topics.0.name'],
    ]
    for (const [spec, issuePath] of cases) {
      const res = await call(app, 'POST', '/apply', config(spec))
      expect(res.status).toBe(400)
      expect((res.body as { error: { details: { issues: Array<{ path: string }> } } }).error.details.issues.map(issue => issue.path)).toContain(issuePath)
    }

    // Without a queries key the stored queries are the set: checked inside the apply.
    await call(app, 'POST', '/apply', config({ queries: TEXTS }))
    const stored = await call(app, 'POST', '/apply', config({ topics: [{ name: 'Cosmetic', queries: ['root canal'] }] }))
    expect(stored.status).toBe(400)
    expect(stored.body).toMatchObject({ error: { details: { issues: [{ path: 'spec.topics.0.queries.0' }] } } })
    expect((await topicList(app, 'clinic')).topics).toEqual([])
    const ok = await call(app, 'POST', '/apply', config({ topics: [{ name: 'Cosmetic', queries: ['TEETH WHITENING COST'] }] }))
    expect(ok.status).toBe(200)
    expect((await topicList(app, 'clinic')).topics[0]!.queries).toEqual(['teeth whitening cost'])
  })

  it('refuses topics on an Advanced portfolio', async () => {
    const { app, db } = buildApp()
    await call(app, 'POST', '/apply', config({ queries: TEXTS }))
    const projectId = db.select({ id: projects.id }).from(projects).get()!.id
    const plan = measurementPlanV2Fixture()
    db.insert(measurementPlanVersions).values({ id: 'version', projectId, revision: 1, schemaVersion: 2, canonicalJson: canonicalMeasurementPlanV2Json(plan), checksum: 'a'.repeat(64), compiledChecksum: plan.compiledChecksum, createdAt: NOW }).run()
    db.insert(measurementPlans).values({ projectId, activeVersionId: 'version', createdAt: NOW, updatedAt: NOW }).run()
    const res = await call(app, 'POST', '/apply', config({ topics: [{ name: 'Cosmetic', queries: ['teeth whitening cost'] }] }))
    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({ error: { message: expect.stringContaining('Simple projects only') } })
  })

  it('treats a legacy v1 portfolio as Simple, as every other read does, so it gets topics', async () => {
    const { app, db } = buildApp()
    await call(app, 'POST', '/apply', config({ queries: TEXTS }))
    const projectId = db.select({ id: projects.id }).from(projects).get()!.id
    const tracked = db.select({ id: queries.id, query: queries.query }).from(queries).where(eq(queries.projectId, projectId)).all()
    const plan = compileMeasurementPlan({
      schemaVersion: 1,
      targets: [{ stableKey: 'site', label: 'Harbor Dental', urls: [{ kind: 'host', host: 'harbor-dental.example' }], aliases: ['Harbor Dental site'] }],
      groups: [],
      targetQuerySelections: [{ targetKey: 'site', queryIds: tracked.map(query => query.id) }],
    }, {
      canonicalDomain: 'harbor-dental.example', ownedDomains: [], brandNames: ['Harbor Dental'], trackedQueries: tracked,
      locations: [], defaultContext: null, expectedSnapshots: 1,
    })
    db.insert(measurementPlanVersions).values({ id: 'version', projectId, revision: 1, schemaVersion: 1, canonicalJson: canonicalMeasurementPlanJson(plan), checksum: 'a'.repeat(64), createdAt: NOW }).run()
    db.insert(measurementPlans).values({ projectId, activeVersionId: 'version', createdAt: NOW, updatedAt: NOW }).run()

    const res = await call(app, 'POST', '/apply', config({ topics: [{ name: 'Cosmetic', queries: ['teeth whitening cost'] }] }))
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect((await topicList(app, 'clinic')).topics.map(topic => [topic.name, topic.queries])).toEqual([['Cosmetic', ['teeth whitening cost']]])
    const stats = await call(app, 'GET', '/projects/clinic/visibility-stats?groupBy=topic')
    expect(stats.status).toBe(200)
  })
})
