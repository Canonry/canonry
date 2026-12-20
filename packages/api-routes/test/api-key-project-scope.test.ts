import crypto from 'node:crypto'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { beforeAll, describe, expect, it } from 'vitest'
import { useSharedRouteFixture } from './route-fixture.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, auditLog, doctorHealthState, projects, queries, querySnapshots, runs, schedules, type DatabaseClient } from '@canonry/canonry-db'
import { CitationStates, projectOverviewDtoSchema } from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'

/**
 * Project-scoped API keys (#embed-v2 M0). A key with `project_id` set may only
 * touch THAT project — enforced centrally for `/projects/<name>` routes (the
 * auth-plugin URL gate) and per-entity for id-addressed routes (`/runs/:id` via
 * `assertProjectScope`). `GET /projects` is filtered so a scoped key never sees
 * a sibling. A NULL `project_id` key keeps full-instance access (the historical
 * default) byte-for-byte.
 */
let db: DatabaseClient
let app: ReturnType<typeof Fastify>

const NOW = new Date().toISOString()
const ROOT_KEY = 'cnry_roottoken' // wildcard, full instance
const SCOPED_KEY = 'cnry_scopedtoken' // read-only, scoped to project A
const SCOPED_WRITE_KEY = 'cnry_scopedwrite' // full scopes, scoped to project A (exercises the write paths)
const SCOPED_B_KEY = 'cnry_scopedbtoken' // read-only, scoped to project B
let projectAId: string
let projectBId: string
let runAId: string
let runBId: string
let rootKeyId: string
let scopedKeyId: string
let scopedBKeyId: string

function seedKey(name: string, raw: string, scopes: string[], projectId?: string): string {
  const id = crypto.randomUUID()
  db.insert(apiKeys).values({
    id, name, keyHash: hashApiKey(raw), keyPrefix: raw.slice(0, 9),
    scopes, projectId: projectId ?? null, createdAt: NOW,
  }).run()
  return id
}

function seedProject(name: string): string {
  const id = crypto.randomUUID()
  db.insert(projects).values({
    id, name, displayName: name, canonicalDomain: `${name}.example`,
    country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW,
  }).run()
  return id
}

function seedRun(projectId: string): string {
  const id = crypto.randomUUID()
  db.insert(runs).values({
    id, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: NOW, finishedAt: NOW,
  }).run()
  return id
}

function seedQuery(projectId: string, query: string): string {
  const id = crypto.randomUUID()
  db.insert(queries).values({
    id, projectId, query, createdAt: NOW,
  }).run()
  return id
}

function seedSnapshot(runId: string, queryId: string, answerText: string): void {
  db.insert(querySnapshots).values({
    id: crypto.randomUUID(),
    runId,
    queryId,
    queryText: 'example query',
    provider: 'gemini',
    citationState: CitationStates.cited,
    answerMentioned: true,
    answerText,
    createdAt: NOW,
  }).run()
}

function seedAudit(projectId: string, action: string): void {
  db.insert(auditLog).values({
    id: crypto.randomUUID(), projectId, actor: 'api', action,
    entityType: 'project', entityId: projectId, diff: null, createdAt: NOW,
  }).run()
}

beforeAll(async () => {
  db = createTestDatabase()
  projectAId = seedProject('project-a')
  projectBId = seedProject('project-b')
  runAId = seedRun(projectAId)
  runBId = seedRun(projectBId)
  seedSnapshot(runAId, seedQuery(projectAId, 'best project a'), 'project-a private answer')
  seedSnapshot(runBId, seedQuery(projectBId, 'best project b'), 'project-b private answer')
  seedAudit(projectAId, 'project.applied')
  seedAudit(projectBId, 'project.applied')
  rootKeyId = seedKey('root', ROOT_KEY, ['*'])
  scopedKeyId = seedKey('scoped', SCOPED_KEY, ['read', 'embed'], projectAId)
  seedKey('scoped-write', SCOPED_WRITE_KEY, ['*'], projectAId)
  scopedBKeyId = seedKey('scoped-b', SCOPED_B_KEY, ['read'], projectBId)

  app = Fastify()
  app.register(apiRoutes, { db })
  await app.ready()
})

useSharedRouteFixture(() => ({ app, db }))

function authed(method: 'GET' | 'POST', url: string, token: string, body?: unknown) {
  return app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(body !== undefined ? { payload: body } : {}) })
}

describe('project-scoped API keys', () => {
  it('limits project reads to the key’s own project and conceals unknown names', async () => {
    const read = (name: string, key = SCOPED_KEY) => authed('GET', `/api/v1/projects/${name}`, key)
    expect((await read('project-a')).statusCode).toBe(200)
    const sibling = await read('project-b')
    expect([sibling.statusCode, sibling.json().error.code]).toEqual([403, 'FORBIDDEN'])
    const unknown = await read('not-a-real-project')
    expect([unknown.statusCode, unknown.json().error.code]).toEqual([403, 'FORBIDDEN'])
    expect((await read('project-b', ROOT_KEY)).statusCode).toBe(200)
  })

  it('only reports a future enabled visibility check for this dashboard project', async () => {
    const read = async () => {
      const response = await app.inject({
        method: 'GET', url: '/api/v1/projects/project-a/overview',
        headers: { authorization: `Bearer ${SCOPED_KEY}`, 'x-canonry-embed-tabs': 'overview' },
      })
      expect(response.statusCode, response.body).toBe(200)
      return projectOverviewDtoSchema.parse(response.json()).nextVisibilityCheckAt
    }
    const next = new Date(Date.now() + 7 * 86_400_000).toISOString()
    const earlier = new Date(Date.now() + 86_400_000).toISOString()
    const weekly = { kind: 'answer-visibility', cronExpr: '11 8 * * 3', createdAt: NOW, updatedAt: NOW }
    db.insert(schedules).values([
      { ...weekly, id: 'other', projectId: projectBId, nextRunAt: earlier },
      { ...weekly, id: 'health', projectId: projectAId, kind: 'doctor', cronExpr: '0 0 * * *', nextRunAt: earlier },
    ]).run()
    expect(await read()).toBeNull()
    db.insert(schedules).values({ ...weekly, id: 'weekly', projectId: projectAId, nextRunAt: next }).run()
    expect(await read()).toBe(next)
    db.update(schedules).set({ enabled: false }).where(eq(schedules.id, 'weekly')).run()
    expect(await read()).toBeNull()
    db.update(schedules).set({ enabled: true, nextRunAt: NOW }).where(eq(schedules.id, 'weekly')).run()
    expect(await read()).toBeNull()
  })

  it('an overview embed reads its own summary while project and tab boundaries still refuse other reads', async () => {
    const read = (project: string, token: string, tabs = 'overview') => app.inject({
      method: 'GET', url: `/api/v1/projects/${project}/overview-summary`,
      headers: { authorization: `Bearer ${token}`, 'x-canonry-embed-tabs': tabs },
    })
    const own = await read('project-a', SCOPED_KEY)
    expect(own.statusCode, own.body).toBe(200)
    expect(own.json()).toMatchObject({ project: { id: projectAId } })
    const sibling = await read('project-b', SCOPED_KEY)
    expect(sibling.statusCode).toBe(403)
    expect(sibling.json()).toMatchObject({ error: { code: 'FORBIDDEN' } })
    const allowedSibling = await read('project-b', SCOPED_B_KEY)
    expect(allowedSibling.statusCode, allowedSibling.body).toBe(200)
    expect(allowedSibling.json()).toMatchObject({ project: { id: projectBId } })
    const restrictedTab = await read('project-a', SCOPED_KEY, 'agent-readiness')
    expect(restrictedTab.statusCode).toBe(403)
    expect(restrictedTab.json()).toMatchObject({ error: { code: 'FORBIDDEN' } })
  })

  it('limits results export to the key’s own project', async () => {
    expect((await authed('GET', '/api/v1/projects/project-a/results/export', SCOPED_KEY)).statusCode).toBe(200)
    const denied = await authed('GET', '/api/v1/projects/project-b/results/export', SCOPED_KEY)
    expect([denied.statusCode, denied.json().error.code]).toEqual([403, 'FORBIDDEN'])
  })

  it('a scoped read-only key can read its own bounded technical crawl surface but not a sibling', async () => {
    expect((await authed('GET', '/api/v1/projects/project-a/technical-aeo/crawl/pages?limit=1', SCOPED_KEY)).statusCode).toBe(200)
    expect((await authed('GET', '/api/v1/projects/project-a/technical-aeo/crawl/pages/audit?nodeKey=home', SCOPED_KEY)).statusCode).toBe(200)
    expect((await authed('GET', '/api/v1/projects/project-b/technical-aeo/internal-links?limit=1', SCOPED_KEY)).statusCode).toBe(403)
  })

  it('lists the key’s own project, or both projects for a full-instance key', async () => {
    const names = async (key: string) => {
      const res = await authed('GET', '/api/v1/projects', key)
      expect(res.statusCode).toBe(200)
      return (res.json() as Array<{ name: string }>).map(p => p.name).sort()
    }
    expect(await names(SCOPED_KEY)).toEqual(['project-a'])
    expect(await names(ROOT_KEY)).toEqual(['project-a', 'project-b'])
  })

  it('status uses the real auth plugin, respects scoped keys, and does not mutate stored health', async () => {
    const checkedAt = new Date(Date.now() - 60_000).toISOString()
    db.insert(doctorHealthState).values({ projectId: projectAId, status: 'warn', code: 'stored.warn', summary: 'stored health', checkedAt, notifiedAt: null, failingSignature: null }).run()
    const before = db.select().from(doctorHealthState).where(eq(doctorHealthState.projectId, projectAId)).get()
    expect((await authed('GET', '/api/v1/status?project=project-a', SCOPED_KEY)).statusCode).toBe(200)
    expect((await authed('GET', '/api/v1/status?project=project-b', SCOPED_KEY)).statusCode).toBe(403)
    expect((await authed('GET', '/api/v1/status', ROOT_KEY)).statusCode).toBe(200)
    const after = db.select().from(doctorHealthState).where(eq(doctorHealthState.projectId, projectAId)).get()
    expect(after).toEqual(before)
  })

  it('checks the owning project even when a run is addressed directly', async () => {
    const read = (runId: string, key = SCOPED_KEY) => authed('GET', `/api/v1/runs/${runId}`, key)
    const denied = await read(runBId)
    expect([denied.statusCode, denied.json().error.code]).toEqual([403, 'FORBIDDEN'])
    expect((await read(runAId)).statusCode).toBe(200)
    expect((await read(runBId, ROOT_KEY)).statusCode).toBe(200)
    const sibling = await read(`${runBId}/completeness`)
    expect([sibling.statusCode, sibling.json().error.code]).toEqual([403, 'FORBIDDEN'])
    expect((await read(`${runAId}/completeness`)).statusCode).toBe(200)
  })

  it('conceals a sibling run in a project snapshot diff', async () => {
    const diff = (id: string) => authed('GET', `/api/v1/projects/project-a/snapshots/diff?run1=${runAId}&run2=${id}`, SCOPED_KEY)
    const denied = await diff(runBId)
    expect([denied.statusCode, denied.json().error.code]).toEqual([404, 'NOT_FOUND'])
    const allowed = await diff(runAId)
    expect(allowed.statusCode).toBe(200)
    expect(allowed.body).not.toContain('project-b private answer')
  })

  it('GET /keys returns ONLY same-project scoped keys for a scoped key', async () => {
    const res = await authed('GET', '/api/v1/keys', SCOPED_KEY)
    expect(res.statusCode).toBe(200)
    const keys = (res.json() as { keys: Array<{ id: string; projectId: string | null }> }).keys
    expect(new Set(keys.map(key => key.projectId))).toEqual(new Set([projectAId]))
    expect(keys.map(key => key.id)).not.toContain(rootKeyId)
    expect(keys.map(key => key.id)).not.toContain(scopedBKeyId)
  })

  it('POST /keys with a valid projectId mints a scoped key', async () => {
    const res = await authed('POST', '/api/v1/keys', ROOT_KEY, { name: 'embed-a', scopes: ['read', 'embed'], projectId: projectAId })
    expect(res.statusCode).toBe(200)
    expect((res.json() as { projectId: string }).projectId).toBe(projectAId)
  })

  it('POST /keys with an unknown projectId is rejected (404)', async () => {
    const res = await authed('POST', '/api/v1/keys', ROOT_KEY, { name: 'bad', projectId: 'does-not-exist' })
    expect(res.statusCode).toBe(404)
  })

  it('GET /keys/self surfaces the scoped projectId', async () => {
    const res = await authed('GET', '/api/v1/keys/self', SCOPED_KEY)
    expect((res.json() as { projectId: string | null }).projectId).toBe(projectAId)
  })

  // --- global aggregation endpoints (NOT under the /projects/:name URL gate) ---

  it.each([
    '/api/v1/runs',
    '/api/v1/runs?excludeKind=bing-inspect',
    '/api/v1/projects/project-a/runs?excludeKind=bing-inspect',
    '/api/v1/runs?excludeKinds=bing-inspect&excludeKinds=traffic-sync',
    '/api/v1/projects/project-a/runs?excludeKinds=bing-inspect,traffic-sync',
  ])('%s returns ONLY the scoped project\'s runs', async (route) => {
    const res = await authed('GET', route, SCOPED_KEY)
    expect(res.statusCode).toBe(200)
    const pids = new Set((res.json() as Array<{ projectId: string }>).map(r => r.projectId))
    expect(pids).toEqual(new Set([projectAId]))
  })

  it('GET /runs/attention lists ONLY the scoped project\'s jobs, and every project\'s for a full-instance key', async () => {
    db.update(runs).set({ status: 'failed' }).run()
    const scoped = await authed('GET', '/api/v1/runs/attention', SCOPED_KEY)
    expect(scoped.statusCode).toBe(200)
    expect((scoped.json() as { items: Array<{ run: { id: string } }> }).items.map(item => item.run.id)).toEqual([runAId])
    const root = await authed('GET', '/api/v1/runs/attention', ROOT_KEY)
    expect(new Set((root.json() as { items: Array<{ run: { id: string } }> }).items.map(item => item.run.id))).toEqual(new Set([runAId, runBId]))
  })

  it('GET /runs returns ALL projects\' runs for a full-instance key', async () => {
    const res = await authed('GET', '/api/v1/runs', ROOT_KEY)
    const pids = new Set((res.json() as Array<{ projectId: string }>).map(r => r.projectId))
    expect(pids).toEqual(new Set([projectAId, projectBId]))
  })

  it('limits history to the key’s own project except for full-instance keys', async () => {
    const projectIds = async (key: string) => {
      const res = await authed('GET', '/api/v1/history', key)
      expect(res.statusCode).toBe(200)
      return new Set((res.json() as Array<{ projectId: string }>).map(r => r.projectId))
    }
    expect(await projectIds(SCOPED_KEY)).toEqual(new Set([projectAId]))
    expect(await projectIds(ROOT_KEY)).toEqual(new Set([projectAId, projectBId]))
  })

  it('POST /runs (batch) triggers ONLY the scoped project for a scoped write key', async () => {
    const res = await authed('POST', '/api/v1/runs', SCOPED_WRITE_KEY, { kind: 'answer-visibility' })
    expect(res.statusCode).toBe(207)
    const pids = new Set((res.json() as Array<{ projectId: string }>).map(r => r.projectId))
    expect(pids).toEqual(new Set([projectAId]))
  })

  it('restricts config application to the key’s own project', async () => {
    const apply = (name: string) => authed('POST', '/api/v1/apply', SCOPED_WRITE_KEY, {
      apiVersion: 'canonry/v1', kind: 'Project', metadata: { name },
      spec: { displayName: `Updated ${name}`, canonicalDomain: `${name}.example`, country: 'US', language: 'en' },
    })
    const denied = await apply('project-b')
    expect([denied.statusCode, denied.json().error.code]).toEqual([403, 'FORBIDDEN'])
    expect((await apply('project-a')).statusCode).toBe(200)
    expect(db.select({ displayName: projects.displayName }).from(projects).where(eq(projects.id, projectAId)).get())
      .toEqual({ displayName: 'Updated project-a' })
    expect(db.select({ displayName: projects.displayName }).from(projects).where(eq(projects.id, projectBId)).get())
      .toEqual({ displayName: 'project-b' })
  })

  it('restricts revocation to keys belonging to the same project', async () => {
    const revoke = (id: string) => authed('POST', `/api/v1/keys/${id}/revoke`, SCOPED_WRITE_KEY)
    const root = await revoke(rootKeyId)
    expect([root.statusCode, root.json().error.code]).toEqual([403, 'FORBIDDEN'])
    const sibling = await revoke(scopedBKeyId)
    expect([sibling.statusCode, sibling.json().error.code]).toEqual([403, 'FORBIDDEN'])
    const own = await revoke(scopedKeyId)
    expect(own.statusCode).toBe(200)
    expect(own.json().revokedAt).not.toBeNull()
  })

  it('prevents a scoped writer from minting an unscoped key or one for another project', async () => {
    const payload = { name: 'embed', scopes: ['*'] }
    const denied = await authed('POST', '/api/v1/keys', SCOPED_WRITE_KEY, payload)
    expect([denied.statusCode, denied.json().error.code]).toEqual([403, 'FORBIDDEN'])
    const sibling = await authed('POST', '/api/v1/keys', SCOPED_WRITE_KEY, { ...payload, projectId: projectBId })
    expect([sibling.statusCode, sibling.json().error.code]).toEqual([403, 'FORBIDDEN'])
    const own = await authed('POST', '/api/v1/keys', SCOPED_WRITE_KEY, { ...payload, projectId: projectAId })
    expect(own.statusCode).toBe(200)
    expect(own.json()).toMatchObject({ projectId: projectAId, scopes: ['*'], readOnly: false })
    const reader = await authed('POST', '/api/v1/keys', SCOPED_WRITE_KEY, { name: 'viewer', scopes: ['read'], projectId: projectAId })
    expect(reader.statusCode).toBe(200)
    expect(reader.json()).toMatchObject({ projectId: projectAId, scopes: ['read'], readOnly: true })
  })

  /**
   * These routes enumerate an UPSTREAM principal's account tree, so the
   * response names every client on the instance regardless of the project in
   * the URL. A key narrowed to one project must be refused BEFORE any upstream
   * call, or the project boundary leaks sibling metadata.
   */
  it.each([
    ['Bing sites', '/api/v1/projects/project-a/bing/sites'],
    ['GA4 properties', '/api/v1/projects/project-a/ga/properties'],
  ])('%s is FORBIDDEN for a project-scoped key', async (_label, path) => {
    const res = await authed('GET', path, SCOPED_KEY)
    expect(res.statusCode).toBe(403)
    expect(res.json()).toMatchObject({ error: { code: 'FORBIDDEN' } })
  })
})
