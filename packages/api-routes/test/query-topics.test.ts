import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it } from 'vitest'
import {
  auditLog,
  createClient,
  measurementPlans,
  measurementPlanVersions,
  migrate,
  projects,
  queries,
  querySnapshots,
  queryTopicMembers,
  queryTopics,
  runs,
  schedules,
} from '@canonry/canonry-db'
import { canonicalMeasurementPlanJson, canonicalMeasurementPlanV2Json, compileMeasurementPlan, type ApplyPreviewDto, type ProjectConfigExport, type QueryTopicListDto } from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'
import { measurementPlanV2Fixture } from './measurement-plan-v2-fixture.js'

const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => {
  for (const fn of cleanups.splice(0)) await fn()
})

function buildApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-query-topics-'))
  const db = createClient(path.join(tmpDir, 'test.db'))
  migrate(db)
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
