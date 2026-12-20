import crypto from 'node:crypto'
import dns from 'node:dns/promises'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, auditLog, projects, type DatabaseClient } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import { PROJECT_BOUND_CREATE_MESSAGE, hashApiKey } from '../src/auth.js'
import { buildOpenApiDocument } from '../src/openapi.js'
import { USER_SESSION_COOKIE_NAME } from '../src/user-session.js'

const ROOT_KEY = 'cnry_create_root'
const PROJECT_WRITER_KEY = 'cnry_create_projects'
const READ_KEY = 'cnry_create_read'
const USERS_WRITER_KEY = 'cnry_create_users'
const SCOPED_WRITER_KEY = 'cnry_create_scoped'
const GENERAL_WRITER_KEY = 'cnry_create_general'
const ORIGIN = 'http://localhost:4100'
const HOST = 'localhost:4100'

let tmpDir: string
let db: DatabaseClient
let app: ReturnType<typeof Fastify>
let callbackCalls: Array<{ id: string; name: string }>
let createdCallbackCalls: Array<{ id: string; name: string }>
let createdCallbackError: Error | undefined
let existingProjectId: string

function seedKey(name: string, token: string, scopes: string[], projectId?: string): void {
  db.insert(apiKeys).values({
    id: crypto.randomUUID(),
    name,
    keyHash: hashApiKey(token),
    keyPrefix: token.slice(0, 9),
    scopes,
    projectId: projectId ?? null,
    createdAt: new Date().toISOString(),
  }).run()
}

function headersForKey(token: string) {
  return { authorization: `Bearer ${token}` }
}

function createPayload(name: string, overrides: Record<string, unknown> = {}) {
  return {
    name,
    displayName: 'Acme & Co.',
    canonicalDomain: 'https://www.Acme.Example/path?source=onboarding',
    country: 'US',
    language: 'en',
    ...overrides,
  }
}

async function createProject(token: string, name: string, overrides: Record<string, unknown> = {}) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/projects',
    headers: headersForKey(token),
    payload: createPayload(name, overrides),
  })
}

async function createAccount(name: string, password: string, role: 'admin' | 'viewer') {
  return app.inject({
    method: 'POST',
    url: '/api/v1/users',
    headers: headersForKey(ROOT_KEY),
    payload: { name, password, role },
  })
}

async function signIn(name: string, password: string): Promise<string> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/auth/login',
    headers: { origin: ORIGIN, host: HOST },
    payload: { name, password },
  })
  expect(response.statusCode).toBe(200)
  const raw = Array.isArray(response.headers['set-cookie'])
    ? response.headers['set-cookie'][0]!
    : String(response.headers['set-cookie'])
  return decodeURIComponent(raw.split(';')[0]!.split('=')[1]!)
}

beforeEach(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-project-create-'))
  db = createTestDatabase(path.join(tmpDir, 'test.db'))

  const now = new Date().toISOString()
  existingProjectId = crypto.randomUUID()
  db.insert(projects).values({
    id: existingProjectId,
    name: 'existing',
    displayName: 'Existing',
    canonicalDomain: 'existing.example',
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()

  seedKey('root', ROOT_KEY, ['*'])
  seedKey('project-writer', PROJECT_WRITER_KEY, ['projects.write'])
  seedKey('reader', READ_KEY, ['read'])
  seedKey('account-writer', USERS_WRITER_KEY, ['users.write'])
  seedKey('scoped-project-writer', SCOPED_WRITER_KEY, ['*'], existingProjectId)
  seedKey('general-writer', GENERAL_WRITER_KEY, ['write'])

  callbackCalls = []
  createdCallbackCalls = []
  createdCallbackError = undefined
  app = Fastify()
  app.register(apiRoutes, {
    db,
    onProjectUpserted: (id, name) => callbackCalls.push({ id, name }),
    onProjectCreated: (id, name) => {
      if (createdCallbackError) throw createdCallbackError
      createdCallbackCalls.push({ id, name })
    },
  })
  await app.ready()
})

afterEach(async () => {
  await app.close()
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('POST /projects', () => {
  it('documents the create-only operation with typed request and response schemas', () => {
    const operation = buildOpenApiDocument().paths?.['/api/v1/projects']?.post
    expect(operation?.requestBody?.content?.['application/json']?.schema).toEqual({
      $ref: '#/components/schemas/ProjectCreateRequest',
    })
    expect(operation?.responses?.['201']?.content?.['application/json']?.schema).toEqual({
      $ref: '#/components/schemas/ProjectDto',
    })
    expect(operation?.responses?.['409']).toBeDefined()
  })

  it('creates once with normalized name and canonical domain, then audits and notifies once', async () => {
    const response = await createProject(ROOT_KEY, '  Acmé & Co.  ')

    expect(response.statusCode).toBe(201)
    expect(response.json()).toMatchObject({
      name: 'acme-co',
      displayName: 'Acme & Co.',
      canonicalDomain: 'acme.example',
    })

    const created = db.select().from(projects).where(eq(projects.name, 'acme-co')).get()!
    expect(callbackCalls).toEqual([{ id: created.id, name: 'acme-co' }])
    expect(createdCallbackCalls).toEqual([{ id: created.id, name: 'acme-co' }])
    const createdAudit = db.select().from(auditLog).where(and(
      eq(auditLog.projectId, created.id),
      eq(auditLog.action, 'project.created'),
    )).all()
    expect(createdAudit).toHaveLength(1)
  })

  it('keeps the committed create successful when its post-commit callback fails', async () => {
    createdCallbackError = new Error('schedule seed failed')

    const response = await createProject(ROOT_KEY, 'callback-failure')

    expect(response.statusCode).toBe(201)
    expect(db.select().from(projects).where(eq(projects.name, 'callback-failure')).get()).toBeTruthy()
  })

  it('returns a typed 409 for a normalized-name collision without mutating the existing project', async () => {
    expect((await createProject(ROOT_KEY, 'Acme Co')).statusCode).toBe(201)
    const conflict = await createProject(ROOT_KEY, ' acme---co ')

    expect(conflict.statusCode).toBe(409)
    expect(conflict.json()).toMatchObject({ error: { code: 'ALREADY_EXISTS' } })
    expect(db.select().from(projects).where(eq(projects.name, 'acme-co')).get()).toMatchObject({
      displayName: 'Acme & Co.',
      canonicalDomain: 'acme.example',
      configRevision: 1,
    })
    expect(callbackCalls).toHaveLength(1)
    expect(db.select().from(auditLog).where(eq(auditLog.action, 'project.created')).all()).toHaveLength(1)
  })

  it('allows distinct projects to share a canonical domain', async () => {
    expect((await createProject(ROOT_KEY, 'First Site')).statusCode).toBe(201)
    const second = await createProject(ROOT_KEY, 'Same Site, Different Name', {
      canonicalDomain: 'http://acme.example/another-path',
    })

    expect(second.statusCode).toBe(201)
    expect(second.json()).toMatchObject({
      name: 'same-site-different-name',
      canonicalDomain: 'acme.example',
    })
    expect(db.select().from(projects).where(eq(projects.canonicalDomain, 'acme.example')).all()).toHaveLength(2)
    expect(callbackCalls).toHaveLength(2)
    expect(db.select().from(auditLog).where(eq(auditLog.action, 'project.created')).all()).toHaveLength(2)
  })

  it('rejects an unparseable canonical domain before writing any project', async () => {
    const response = await createProject(ROOT_KEY, 'Bad Host', { canonicalDomain: 'not a hostname' })
    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    expect(db.select().from(projects).where(eq(projects.name, 'bad-host')).get()).toBeUndefined()
  })

  it('allows only an unscoped projects.write/root key and refuses read-only, unrelated, and project-scoped keys', async () => {
    expect((await createProject(PROJECT_WRITER_KEY, 'Project Writer')).statusCode).toBe(201)
    expect((await createProject(ROOT_KEY, 'Root Writer', { canonicalDomain: 'root.example' })).statusCode).toBe(201)

    for (const [token, name] of [
      [READ_KEY, 'Read Only'],
      [USERS_WRITER_KEY, 'Unrelated Writer'],
      [SCOPED_WRITER_KEY, 'Scoped Writer'],
    ] as const) {
      const response = await createProject(token, name)
      expect(response.statusCode, name).toBe(403)
      expect(response.json()).toMatchObject({ error: { code: 'FORBIDDEN' } })
    }
  })

  it('allows an administrator session and refuses a viewer session', async () => {
    const adminPassword = 'an-admin-password-long-enough'
    const viewerPassword = 'a-viewer-password-long-enough'
    expect((await createAccount('owner', adminPassword, 'admin')).statusCode).toBe(201)
    expect((await createAccount('viewer', viewerPassword, 'viewer')).statusCode).toBe(201)

    const adminSession = await signIn('owner', adminPassword)
    const adminResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { cookie: `${USER_SESSION_COOKIE_NAME}=${adminSession}`, origin: ORIGIN, host: HOST },
      payload: createPayload('Administrator Project'),
    })
    expect(adminResponse.statusCode).toBe(201)

    const viewerSession = await signIn('viewer', viewerPassword)
    const viewerResponse = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      headers: { cookie: `${USER_SESSION_COOKIE_NAME}=${viewerSession}`, origin: ORIGIN, host: HOST },
      payload: createPayload('Viewer Project'),
    })
    expect(viewerResponse.statusCode).toBe(403)
    expect(viewerResponse.json()).toMatchObject({ error: { code: 'FORBIDDEN' } })
  })
})

// projects.write "grants creation of a project at the install boundary". The
// upsert and config-as-code routes can create one too, so they ask for the
// same grant; updating a project that exists is not gated by it.
describe('every route that creates a project asks for projects.write', () => {
  const spec = { displayName: 'Acme', canonicalDomain: 'acme.example', country: 'US', language: 'en' }
  const upsert = (headers: Record<string, string>, name: string, overrides: Record<string, unknown> = {}) =>
    app.inject({ method: 'PUT', url: `/api/v1/projects/${name}`, headers, payload: { ...spec, ...overrides } })
  const apply = (token: string, name: string, preview = false) => app.inject({
    method: 'POST',
    url: preview ? '/api/v1/apply/preview' : '/api/v1/apply',
    headers: headersForKey(token),
    payload: { apiVersion: 'canonry/v1', kind: 'Project', metadata: { name }, spec },
  })
  const stored = (name: string) => db.select().from(projects).where(eq(projects.name, name)).get()
  const refusal = { error: { code: 'FORBIDDEN', message: 'This action requires the "projects.write" scope on your API key.' } }

  it('PUT /projects/:name creates only with projects.write or *, and a general write key still updates', async () => {
    const refused = await upsert(headersForKey(GENERAL_WRITER_KEY), 'general-new')
    expect(refused.statusCode).toBe(403)
    expect(refused.json()).toEqual(refusal)
    expect(stored('general-new')).toBeUndefined()

    expect((await upsert(headersForKey(PROJECT_WRITER_KEY), 'writer-new')).statusCode).toBe(201)
    expect((await upsert(headersForKey(ROOT_KEY), 'root-new')).statusCode).toBe(201)

    const update = await upsert(headersForKey(GENERAL_WRITER_KEY), 'existing', { displayName: 'Existing, renamed', canonicalDomain: 'existing.example' })
    expect(update.statusCode).toBe(200)
    expect(stored('existing')?.displayName).toBe('Existing, renamed')
  })

  it('POST /apply creates only with projects.write or *, preview included, and a general write key still applies to an existing project', async () => {
    for (const preview of [false, true]) {
      const refused = await apply(GENERAL_WRITER_KEY, 'general-apply', preview)
      expect(refused.statusCode, preview ? 'preview' : 'commit').toBe(403)
      expect(refused.json()).toEqual(refusal)
    }
    expect(stored('general-apply')).toBeUndefined()

    expect((await apply(PROJECT_WRITER_KEY, 'writer-apply')).statusCode).toBe(200)
    expect(stored('writer-apply')).toBeDefined()
    expect((await apply(GENERAL_WRITER_KEY, 'existing')).statusCode).toBe(200)
  })

  // The URL gate checks a project-bound key against a project that exists when
  // the request arrives. If that project is deleted before the handler runs,
  // the upsert sees no project and would create one with the key's wildcard.
  it('refuses a project-bound key whose project is deleted after the auth gate, so no route creates it again', async () => {
    const raced = Fastify()
    // preHandler runs after the auth gate (onRequest) and before the handler: the race window.
    raced.addHook('preHandler', async () => {
      db.delete(projects).where(eq(projects.id, existingProjectId)).run()
    })
    raced.register(apiRoutes, { db })
    await raced.ready()
    // Deleting the project also deletes its key (ON DELETE CASCADE), so each
    // request starts from a fresh project and key.
    const restore = () => {
      const now = new Date().toISOString()
      db.insert(projects).values({ id: existingProjectId, name: 'existing', displayName: 'Existing', canonicalDomain: 'existing.example', country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
      seedKey('scoped-project-writer', SCOPED_WRITER_KEY, ['*'], existingProjectId)
    }
    try {
      const upserted = await raced.inject({ method: 'PUT', url: '/api/v1/projects/existing', headers: headersForKey(SCOPED_WRITER_KEY), payload: spec })
      expect(upserted.statusCode).toBe(403)
      expect(upserted.json()).toEqual({ error: { code: 'FORBIDDEN', message: PROJECT_BOUND_CREATE_MESSAGE } })
      expect(stored('existing')).toBeUndefined()

      restore()
      const applied = await raced.inject({
        method: 'POST',
        url: '/api/v1/apply',
        headers: headersForKey(SCOPED_WRITER_KEY),
        payload: { apiVersion: 'canonry/v1', kind: 'Project', metadata: { name: 'existing' }, spec },
      })
      expect(applied.statusCode).toBe(403)
      expect(applied.json()).toMatchObject({ error: { code: 'FORBIDDEN' } })
      expect(stored('existing')).toBeUndefined()
    } finally {
      await raced.close()
    }
  })

  it('PUT /projects/:name lets an administrator session create, as POST /projects does', async () => {
    const password = 'an-admin-password-long-enough'
    expect((await createAccount('owner', password, 'admin')).statusCode).toBe(201)
    const session = await signIn('owner', password)
    const created = await upsert({ cookie: `${USER_SESSION_COOKIE_NAME}=${session}`, origin: ORIGIN, host: HOST }, 'admin-new')
    expect(created.statusCode).toBe(201)
  })
})

// POST /apply resolves each notification webhook's host (an outbound DNS
// query) before it writes. Who may apply the spec is decided before that, so
// a caller the gates refuse never makes the server look anything up, and
// decided again after it, because the lookup's await lets another request
// delete the project in the meantime.
describe('POST /apply decides who may apply before it resolves webhook hosts', () => {
  const hook = { channel: 'webhook', url: 'https://hooks.acme.example/canonry', events: ['run.completed'] }
  const spec = { displayName: 'Acme', canonicalDomain: 'acme.example', country: 'US', language: 'en', notifications: [hook] }
  const applyWithHook = (token: string, name: string, preview = false) => app.inject({
    method: 'POST',
    url: preview ? '/api/v1/apply/preview' : '/api/v1/apply',
    headers: headersForKey(token),
    payload: { apiVersion: 'canonry/v1', kind: 'Project', metadata: { name }, spec },
  })
  const stored = (name: string) => db.select().from(projects).where(eq(projects.name, name)).get()
  let lookups: string[]
  let duringLookup: (() => void) | undefined

  beforeEach(() => {
    lookups = []
    duringLookup = undefined
    vi.spyOn(dns, 'resolve4').mockImplementation(async (hostname: string) => {
      lookups.push(hostname)
      duringLookup?.()
      return ['93.184.216.34']
    })
    vi.spyOn(dns, 'resolve6').mockImplementation(async (hostname: string) => {
      lookups.push(hostname)
      return []
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('looks up the webhook host for a caller the gates let through', async () => {
    const applied = await applyWithHook(PROJECT_WRITER_KEY, 'hooked')
    expect(applied.statusCode).toBe(200)
    expect(lookups).toEqual(['hooks.acme.example', 'hooks.acme.example'])
  })

  it('refuses a key without projects.write a new project before any lookup, preview included', async () => {
    for (const preview of [false, true]) {
      const refused = await applyWithHook(GENERAL_WRITER_KEY, 'general-hooked', preview)
      expect(refused.statusCode, preview ? 'preview' : 'commit').toBe(403)
      expect(refused.json()).toEqual({ error: { code: 'FORBIDDEN', message: 'This action requires the "projects.write" scope on your API key.' } })
    }
    expect(lookups).toEqual([])
    expect(stored('general-hooked')).toBeUndefined()
  })

  it('refuses a project-bound key a spec for another project before any lookup', async () => {
    const refused = await applyWithHook(SCOPED_WRITER_KEY, 'sibling-hooked')
    expect(refused.statusCode).toBe(403)
    expect(refused.json()).toEqual({ error: { code: 'FORBIDDEN', message: 'This API key is scoped to a single project and cannot apply this config.' } })
    expect(lookups).toEqual([])
    expect(stored('sibling-hooked')).toBeUndefined()
  })

  it('refuses a key without settings.write a change to model overrides before any lookup', async () => {
    db.update(projects).set({ providerModels: { openai: 'gpt-5-nano' } }).where(eq(projects.id, existingProjectId)).run()
    // The spec states no overrides, so applying it would clear the stored one.
    const refused = await applyWithHook(GENERAL_WRITER_KEY, 'existing')
    expect(refused.statusCode).toBe(403)
    expect(refused.json()).toEqual({ error: { code: 'FORBIDDEN', message: 'This action requires the "settings.write" scope on your API key.' } })
    expect(lookups).toEqual([])
    expect(stored('existing')?.providerModels).toEqual({ openai: 'gpt-5-nano' })
  })

  it('decides again after the lookup, so a project deleted meanwhile is not created by a key without projects.write', async () => {
    duringLookup = () => {
      db.delete(projects).where(eq(projects.id, existingProjectId)).run()
    }
    const raced = await applyWithHook(GENERAL_WRITER_KEY, 'existing')
    expect(lookups).toEqual(['hooks.acme.example', 'hooks.acme.example'])
    expect(raced.statusCode).toBe(403)
    expect(raced.json()).toEqual({ error: { code: 'FORBIDDEN', message: 'This action requires the "projects.write" scope on your API key.' } })
    expect(stored('existing')).toBeUndefined()
  })
})
