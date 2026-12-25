/**
 * Check each Aero route directly, where a global method gate cannot mask a
 * missing administrator check. Then exercise the production auth plugin with
 * real session cookies and API keys under both viewer research settings.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import Fastify, { type FastifyInstance } from 'fastify'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, users, type DatabaseClient } from '@canonry/canonry-db'
import { AppError, describeError } from '@canonry/canonry-contracts'
import { hashUserPassword, type AuthPrincipal } from '@canonry/canonry-api-routes'
import { createServer } from '../src/server.js'
import { registerAgentRoutes } from '../src/agent/agent-routes.js'
import { SessionRegistry } from '../src/agent/session-registry.js'
import type { ApiClient } from '../src/client.js'
import type { CanonryConfig } from '../src/config.js'

const ORIGIN = 'http://localhost:4100'
const HOST = 'localhost:4100'
const ADMIN_PASSWORD = 'a-long-enough-admin-password'
const VIEWER_PASSWORD = 'a-long-enough-viewer-password'

// Pin what the caller reads independently of the production error constants.
const ADMIN_ONLY = 'Only an administrator account can use this.'
const NARROW_KEY = 'This API key is narrower than the install, so it cannot use an administrator surface.'

// The third column is the authorized result. Empty inputs reach validation
// without starting a provider turn. The missing conversation proves that
// authorization precedes lookup, and deleting it is an idempotent success.
type Route = readonly [method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, status: 200 | 400 | 404, payload?: Record<string, string>]
const AGENT_ROUTES: readonly Route[] = [
  ['GET', '/projects/acme/agent/conversations', 200],
  ['GET', '/projects/acme/agent/conversations/missing', 404],
  ['POST', '/projects/acme/agent/conversations', 400, {}],
  ['POST', '/projects/acme/agent/conversations/missing/resume', 404],
  ['DELETE', '/projects/acme/agent/conversations/missing', 200],
  ['GET', '/projects/acme/agent/transcript', 200],
  ['GET', '/projects/acme/agent/providers', 200],
  ['GET', '/projects/acme/agent/memory', 200],
  ['DELETE', '/projects/acme/agent/transcript', 200],
  ['POST', '/projects/acme/agent/prompt', 400, { prompt: '' }],
  ['PUT', '/projects/acme/agent/memory', 400, {}],
  ['DELETE', '/projects/acme/agent/memory', 400, {}],
]

async function checkRoutes(
  app: FastifyInstance,
  access: 'allowed' | 'viewer' | 'narrow' | 'read-only',
  headers?: Record<string, string>,
) {
  for (const [method, routePath, status, payload] of AGENT_ROUTES) {
    const url = headers ? `/api/v1${routePath}` : routePath
    const label = `${method} ${url}`
    const res = await app.inject({ method, url, headers, payload })
    if (access === 'allowed') {
      expect.soft(res.statusCode, label).toBe(status)
      if (status === 400) expect.soft(res.json<unknown>(), label).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
      if (status === 404) {
        expect.soft(res.json<unknown>(), label).toMatchObject({
          error: { code: 'NOT_FOUND', message: "conversation 'missing' not found" },
        })
      }
      continue
    }

    expect.soft(res.statusCode, label).toBe(403)
    // The real server can reject viewer and read-only writes at its method
    // gate. Bare routes and project-bound keys must give the specific reason.
    if (headers && method !== 'GET' && access !== 'narrow') {
      expect.soft(res.json<unknown>(), label).toMatchObject({ error: { code: 'FORBIDDEN' } })
    } else {
      const message = access === 'viewer' ? ADMIN_ONLY : NARROW_KEY
      expect.soft(res.json<unknown>(), label).toEqual({ error: { code: 'FORBIDDEN', message } })
    }
    if (method === 'GET' && routePath.endsWith('/transcript')) expect.soft(res.body, label).not.toContain('messages')
  }
}

function stubClient(): ApiClient {
  return {} as unknown as ApiClient
}

function stubConfig(): CanonryConfig {
  return {
    apiUrl: ORIGIN,
    database: ':memory:',
    apiKey: 'cnry_test',
    providers: { claude: { apiKey: 'anthropic-key' } },
  } as CanonryConfig
}

function principalFor(role: 'admin' | 'viewer'): AuthPrincipal {
  return {
    kind: 'user',
    id: `${role}-user`,
    name: role,
    // What `scopesForRole` hands a signed-in person of this role.
    scopes: role === 'admin' ? ['*'] : ['read'],
    projectId: null,
    role,
    viaCookie: true,
  }
}

// Neither key has a role. A role-only check would admit both to the
// operator's transcript and tools.
const READ_ONLY_KEY_PRINCIPAL: AuthPrincipal = {
  kind: 'api-key',
  id: 'reader',
  name: 'reader',
  scopes: ['read'],
  projectId: null,
  viaCookie: false,
}

const PROJECT_KEY_PRINCIPAL: AuthPrincipal = {
  kind: 'api-key',
  id: 'project-key',
  name: 'project-key',
  scopes: ['*'],
  projectId: 'proj_acme',
  viaCookie: false,
}

describe('every Aero route carries the administrator gate itself', () => {
  let tmpDir: string
  let db: DatabaseClient
  let app: FastifyInstance
  let principal: AuthPrincipal | undefined

  beforeEach(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-agent-admin-route-'))
    db = createTestDatabase(path.join(tmpDir, 'test.db'))
    const now = new Date().toISOString()
    db.insert(projects).values({
      id: 'proj_acme',
      name: 'acme',
      displayName: 'acme',
      canonicalDomain: 'acme.example.com',
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()

    app = Fastify()
    app.setErrorHandler((error, _req, reply) => {
      if (error instanceof AppError) return reply.status(error.statusCode).send(error.toJSON())
      return reply.status(500).send({ error: { code: 'INTERNAL_ERROR', message: describeError(error) } })
    })
    // Stand in for the auth plugin, WITHOUT its method-based write gate, so
    // each route has to refuse the viewer by itself.
    app.addHook('onRequest', async (request) => {
      request.principal = principal
    })
    registerAgentRoutes(app, {
      db,
      sessionRegistry: new SessionRegistry({ db, client: stubClient(), config: stubConfig() }),
    })
    await app.ready()
  })

  afterEach(async () => {
    principal = undefined
    await app.close()
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('refuses a viewer on every route', async () => {
    principal = principalFor('viewer')
    await checkRoutes(app, 'viewer')
  })

  it('serves an administrator on every route', async () => {
    principal = principalFor('admin')
    await checkRoutes(app, 'allowed')
  })

  it('serves an install-key caller on every route', async () => {
    principal = { kind: 'api-key', id: 'root', name: 'root', scopes: ['*'], projectId: null, viaCookie: false }
    await checkRoutes(app, 'allowed')
  })

  it.each([
    ['a read-only key', READ_ONLY_KEY_PRINCIPAL],
    ['a project-scoped key', PROJECT_KEY_PRINCIPAL],
    ['an admin-delegated read-only key', {
      ...READ_ONLY_KEY_PRINCIPAL,
      delegatedUser: { id: 'admin', name: 'admin', role: 'admin' },
    } satisfies AuthPrincipal],
    ['an admin-delegated project key', {
      ...PROJECT_KEY_PRINCIPAL,
      delegatedUser: { id: 'admin', name: 'admin', role: 'admin' },
    } satisfies AuthPrincipal],
    ['an admin OAuth grant limited to read', {
      ...principalFor('admin'), scopes: ['read'], viaCookie: false,
    } satisfies AuthPrincipal],
  ])('refuses %s on every route', async (_label, narrowKey) => {
    principal = narrowKey
    await checkRoutes(app, 'narrow')
  })

  it('allows a full-instance wildcard key delegated by an administrator', async () => {
    principal = {
      ...READ_ONLY_KEY_PRINCIPAL,
      scopes: ['*'],
      delegatedUser: { id: 'admin', name: 'admin', role: 'admin' },
    }
    expect((await app.inject('/projects/acme/agent/memory')).statusCode).toBe(200)
  })

  it('refuses a viewer before it looks the project up', async () => {
    principal = principalFor('viewer')
    // A project that does not exist. A 404 here would mean the refusal can be
    // used to probe which projects an install has.
    const res = await app.inject('/projects/does-not-exist/agent/transcript')
    expect(res.statusCode).toBe(403)
    expect(res.json<unknown>()).toEqual({ error: { code: 'FORBIDDEN', message: ADMIN_ONLY } })
  })
})

describe.each([
  ['viewer research off', false],
  ['viewer research on', true],
])('Aero on a real server (%s)', (_label, allowViewers) => {
  let tmpDir: string
  let db: DatabaseClient
  let app: Awaited<ReturnType<typeof createServer>>
  let apiKey: string

  async function addAccount(name: string, role: 'admin' | 'viewer', password: string): Promise<void> {
    db.insert(users).values({
      id: crypto.randomUUID(),
      name,
      nameKey: name.toLowerCase(),
      passwordHash: await hashUserPassword(password),
      role,
      createdAt: new Date().toISOString(),
    }).run()
  }

  async function signIn(name: string, password: string) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: { origin: ORIGIN, host: HOST },
      payload: { name, password },
    })
    expect(res.statusCode).toBe(200)
    const cookie = res.cookies.map(({ name: n, value }) => `${n}=${value}`).join('; ')
    // Satisfy the same-origin write check for both account roles.
    return { cookie, origin: ORIGIN, host: HOST }
  }

  // The project has no transcript or notes. Both accepted DELETEs are
  // no-ops, so each caller sees the same empty project in this mode.
  beforeAll(async () => {
    vi.stubEnv('CANONRY_AGENT_DISABLED', undefined)
    vi.stubEnv('CANONRY_AGENT_ALLOW_VIEWERS', undefined)
    vi.stubEnv('CANONRY_RESEARCH_ALLOW_VIEWERS', undefined)
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-agent-admin-server-'))
    const dbPath = path.join(tmpDir, 'test.db')
    db = createTestDatabase(dbPath)
    apiKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
    app = await createServer({
      config: {
        apiUrl: ORIGIN,
        database: dbPath,
        apiKey,
        providers: {},
        research: { allowViewers },
      } as CanonryConfig,
      db,
      logger: false,
    })

    const seeded = await app.inject({
      method: 'PUT',
      url: '/api/v1/projects/acme',
      headers: { authorization: `Bearer ${apiKey}` },
      payload: { displayName: 'acme', canonicalDomain: 'acme.example.com', country: 'US', language: 'en' },
    })
    expect(seeded.statusCode).toBe(201)

    await addAccount('owner', 'admin', ADMIN_PASSWORD)
    await addAccount('analyst', 'viewer', VIEWER_PASSWORD)
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    await app.close()
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('refuses a signed-in viewer on every route', async () => {
    await checkRoutes(app, 'viewer', await signIn('analyst', VIEWER_PASSWORD))
  })

  it('serves a signed-in administrator on every route', async () => {
    await checkRoutes(app, 'allowed', await signIn('owner', ADMIN_PASSWORD))
  })

  it.each([
    { name: 'read-only', scopes: ['read'], bound: false },
    { name: 'project wildcard', scopes: ['*'], bound: true },
    { name: 'project SEO', scopes: ['seo.write'], bound: true },
    { name: 'project research and ads', scopes: ['research.run', 'ads.write'], bound: true },
  ])('refuses a $name key on every route', async ({ name, scopes, bound }) => {
    // A project-bound key must receive the same explanation even when it
    // already holds the wildcard that a generic scope refusal recommends.
    const projectId = db.select().from(projects).all()[0]!.id
    const minted = await app.inject({
      method: 'POST',
      url: '/api/v1/keys',
      headers: { authorization: `Bearer ${apiKey}` },
      payload: { name, scopes, ...(bound ? { projectId } : {}) },
    })
    expect(minted.statusCode).toBe(200)
    const { key } = minted.json<{ key: string }>()
    await checkRoutes(app, bound ? 'narrow' : 'read-only', { authorization: `Bearer ${key}` })
  })

  it('serves the install root key on every route', async () => {
    await checkRoutes(app, 'allowed', { authorization: `Bearer ${apiKey}` })
  })
})
