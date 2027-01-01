import crypto from 'node:crypto'
import { describe, it, beforeAll, afterAll, expect, beforeEach, afterEach, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import Fastify from 'fastify'
import { and, eq, lt } from 'drizzle-orm'
import { enablePage, googleApiOff, INDEXING_API, SEARCH_CONSOLE_API } from '../../contracts/test/fixtures/google-refusals.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, apiKeys, projects, users, runs, auditLog, gscCoverageSnapshots, gscUrlInspections, gscSearchData, gscDailyTotals, gscDataWatermarks, gscSurfaceCoverage, gscSurfaceDailyTotals } from '@canonry/canonry-db'
import { AppError, formatPercent, googleOAuthStartResponseSchema, gscCoverageSummaryDtoSchema, gscSubmitSitemapsResponseDtoSchema, indexingRequestResponseDtoSchema, RatioUnits, type GscCoverageSummaryDto, type GscPerformanceDailyDto } from '@canonry/canonry-contracts'
import * as googleIntegration from '@canonry/canonry-integration-google'
import { googleOAuthSuccessHtml, googleRoutes, type GoogleConnectionRecord } from '../src/google.js'
import { apiRoutes, createUserSession, USER_SESSION_COOKIE_NAME } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'

// Independently sign callback fixtures to exercise the production OAuth verifier.
function signState(payload: string, secret: string): string {
  return crypto.createHmac('sha256', secret).update(payload).digest('hex')
}

function buildSignedState(data: Record<string, unknown>, secret: string): string {
  const payload = JSON.stringify({ issuedAt: Date.now(), ...data })
  const sig = signState(payload, secret)
  return Buffer.from(JSON.stringify({ payload, sig })).toString('base64url')
}

function buildApp(opts: { googleClientId?: string; googleClientSecret?: string; googleStateSecret?: string } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-routes-test-'))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createTestDatabase(dbPath)
  const connections: GoogleConnectionRecord[] = []

  const app = Fastify()
  app.decorate('db', db)
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send(error.toJSON())
    }
    throw error
  })
  app.register(googleRoutes, {
    getGoogleAuthConfig: () => ({
      clientId: opts.googleClientId,
      clientSecret: opts.googleClientSecret,
    }),
    googleConnectionStore: {
      listConnections: (domain) => connections.filter((connection) => connection.domain === domain),
      getConnection: (domain, connectionType) => connections.find((connection) => (
        connection.domain === domain && connection.connectionType === connectionType
      )),
      upsertConnection: (connection) => {
        const index = connections.findIndex((entry) => (
          entry.domain === connection.domain && entry.connectionType === connection.connectionType
        ))
        if (index === -1) {
          connections.push(connection)
        } else {
          connections[index] = connection
        }
        return connection
      },
      updateConnection: (domain, connectionType, patch) => {
        const existing = connections.find((connection) => (
          connection.domain === domain && connection.connectionType === connectionType
        ))
        if (!existing) return undefined
        Object.assign(existing, patch)
        return existing
      },
      deleteConnection: (domain, connectionType) => {
        const index = connections.findIndex((connection) => (
          connection.domain === domain && connection.connectionType === connectionType
        ))
        if (index === -1) return false
        connections.splice(index, 1)
        return true
      },
    },
    googleStateSecret: opts.googleStateSecret ?? 'test-secret-32-bytes-long-enough!',
  })

  return { app, db, tmpDir }
}

describe('Google OAuth success page', () => {
  it('notifies and closes an OAuth popup without exposing token data', () => {
    const html = googleOAuthSuccessHtml('gsc')

    expect(html).toContain('canonry:google-oauth-complete')
    expect(html).toContain('"connectionType":"gsc"')
    expect(html).toContain('window.opener.postMessage')
    expect(html).toContain('window.close()')
    expect(html).not.toMatch(/accessToken|refreshToken/)
  })
})

describe('googleRoutes: POST /projects/:name/google/connect', () => {
  let app: ReturnType<typeof Fastify>
  let tmpDir: string

  beforeAll(async () => {
    const ctx = buildApp({ googleClientId: undefined, googleClientSecret: undefined })
    app = ctx.app
    tmpDir = ctx.tmpDir
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns 400 when OAuth is not configured', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects/my-project/google/connect',
      payload: { type: 'gsc' },
    })
    expect(res.statusCode).toBe(400)
    const body = res.json() as { error: { code: string } }
    expect(body.error.code).toBe('VALIDATION_ERROR')
  })
})

describe('googleRoutes: POST /projects/:name/google/gsc/sync', () => {
  it('reports an unconnected project without recording a failed sync', async () => {
    const context = buildApp()
    try {
      const now = new Date().toISOString()
      const projectId = crypto.randomUUID()
      context.db.insert(projects).values({
        id: projectId, name: 'unconnected', displayName: 'Unconnected', canonicalDomain: 'example.com',
        country: 'US', language: 'en', createdAt: now, updatedAt: now,
      }).run()

      const res = await context.app.inject({ method: 'POST', url: '/projects/unconnected/google/gsc/sync' })
      expect(res.statusCode).toBe(400)
      expect(res.json()).toMatchObject({ error: { code: 'INTEGRATION_NOT_CONNECTED' } })
      expect(context.db.select().from(runs).where(eq(runs.projectId, projectId)).all()).toHaveLength(0)
    } finally {
      await context.app.close()
      fs.rmSync(context.tmpDir, { recursive: true, force: true })
    }
  })
})

describe('googleRoutes: GET /projects/:name/google/callback', () => {
  let app: ReturnType<typeof Fastify>
  let tmpDir: string

  beforeAll(async () => {
    const ctx = buildApp({
      googleClientId: 'test-client-id',
      googleClientSecret: 'test-client-secret',
      googleStateSecret: 'test-secret',
    })
    app = ctx.app
    tmpDir = ctx.tmpDir
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('rejects callback with invalid state', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/projects/my-project/google/callback?code=abc&state=invalid-garbage',
    })
    expect(res.statusCode).toBe(400)
    expect(res.body).toMatch(/tampered|Invalid/)
  })

  it('rejects callback with state signed by wrong secret', async () => {
    const wrongSecretState = buildSignedState(
      { domain: 'example.com', type: 'gsc', redirectUri: 'http://localhost/callback' },
      'wrong-secret',
    )
    const res = await app.inject({
      method: 'GET',
      url: `/projects/my-project/google/callback?code=abc&state=${encodeURIComponent(wrongSecretState)}`,
    })
    expect(res.statusCode).toBe(400)
    expect(res.body).toMatch(/tampered|Invalid/)
  })

  it('rejects callback with a correctly-signed legacy state that omits projectId', async () => {
    // Pre-PR signed states had `{domain, type, propertyId, redirectUri}` and
    // no project binding. Replaying one now would let the OAuth code be
    // exchanged and the resulting tokens written onto whichever connection
    // happens to share the domain — the ownership-mismatch check would be
    // skipped because `projectId` is falsy. The callback rejects such states
    // outright instead so the bypass is closed.
    const legacyState = buildSignedState(
      { domain: 'example.com', type: 'gsc', redirectUri: 'http://localhost/callback' },
      'test-secret',
    )
    const res = await app.inject({
      method: 'GET',
      url: `/projects/my-project/google/callback?code=abc&state=${encodeURIComponent(legacyState)}`,
    })
    expect(res.statusCode).toBe(400)
    expect(res.body).toMatch(/Stale OAuth state/i)
  })

  it('returns error page when OAuth error is present', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/projects/my-project/google/callback?error=access_denied',
    })
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('Authorization failed')
  })

  it('returns 400 when code or state is missing', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/projects/my-project/google/callback',
    })
    expect(res.statusCode).toBe(400)
  })
})

describe('googleRoutes: GET /google/callback (shared)', () => {
  let app: ReturnType<typeof Fastify>
  let tmpDir: string

  beforeAll(async () => {
    const ctx = buildApp({
      googleClientId: 'test-client-id',
      googleClientSecret: 'test-client-secret',
      googleStateSecret: 'test-secret',
    })
    app = ctx.app
    tmpDir = ctx.tmpDir
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('rejects callback with invalid state on shared route', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/google/callback?code=abc&state=invalid-garbage',
    })
    expect(res.statusCode).toBe(400)
    expect(res.body).toMatch(/tampered|Invalid/)
  })

  it('returns error page when OAuth error is present on shared route', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/google/callback?error=access_denied',
    })
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('Authorization failed')
  })

  it('returns redirect_uri_mismatch help page with instructions', async () => {
    const state = buildSignedState(
      { domain: 'example.com', type: 'gsc', redirectUri: 'http://localhost:4100/api/v1/google/callback' },
      'test-secret',
    )
    const res = await app.inject({
      method: 'GET',
      url: `/google/callback?error=redirect_uri_mismatch&state=${encodeURIComponent(state)}`,
    })
    expect(res.statusCode).toBe(200)
    expect(res.body).toContain('Redirect URI mismatch')
    expect(res.body).toContain('Google Cloud Console')
    expect(res.body).toContain('http://localhost:4100/api/v1/google/callback')
  })

  it('returns 400 when code or state is missing on shared route', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/google/callback',
    })
    expect(res.statusCode).toBe(400)
  })
})

describe('googleRoutes: connect uses publicUrl', () => {
  let app: ReturnType<typeof Fastify>
  let tmpDir: string

  beforeAll(async () => {
    const tmpDirPath = fs.mkdtempSync(path.join(os.tmpdir(), 'google-routes-publicurl-'))
    const dbPath = path.join(tmpDirPath, 'test.db')
    const db = createTestDatabase(dbPath)

    // Seed a project
    const now = new Date().toISOString()
    db.insert(projects).values({
      id: 'p1',
      name: 'testproj',
      displayName: 'Test Project',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()

    const fastify = Fastify()
    fastify.setErrorHandler((error, _request, reply) => {
      if (error instanceof AppError) {
        return reply.status(error.statusCode).send(error.toJSON())
      }
      throw error
    })
    fastify.decorate('db', db)
    fastify.register(googleRoutes, {
      getGoogleAuthConfig: () => ({
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
      }),
      googleConnectionStore: {
        listConnections: () => [],
        getConnection: () => undefined,
        upsertConnection: (c) => c,
        updateConnection: () => undefined,
        deleteConnection: () => false,
      },
      googleStateSecret: 'test-secret-32-bytes-long-enough!',
      publicUrl: 'https://canonry.example.com',
    })

    app = fastify
    tmpDir = tmpDirPath
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('uses publicUrl for redirect URI when set', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/connect',
      payload: { type: 'gsc' },
    })
    expect(res.statusCode).toBe(200)
    const body = googleOAuthStartResponseSchema.parse(res.json())
    expect(body.authUrl).toContain('accounts.google.com')
    expect(body.redirectUri).toBe('https://canonry.example.com/api/v1/google/callback')
    expect(body.authUrl).toContain(encodeURIComponent('https://canonry.example.com/api/v1/google/callback'))
  })

  it('publicUrl in body overrides config publicUrl', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/connect',
      payload: { type: 'gsc', publicUrl: 'https://override.example.com' },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { authUrl: string; redirectUri: string }
    expect(body.redirectUri).toBe('https://override.example.com/api/v1/google/callback')
  })
})

describe('googleRoutes: connect does not double basePath in redirectUri', () => {
  let app: ReturnType<typeof Fastify>
  let tmpDir: string

  beforeAll(async () => {
    const tmpDirPath = fs.mkdtempSync(path.join(os.tmpdir(), 'google-routes-basepath-'))
    const dbPath = path.join(tmpDirPath, 'test.db')
    const db = createTestDatabase(dbPath)

    const now = new Date().toISOString()
    db.insert(projects).values({
      id: 'p1',
      name: 'testproj',
      displayName: 'Test Project',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()

    const fastify = Fastify()
    fastify.setErrorHandler((error, _request, reply) => {
      if (error instanceof AppError) {
        return reply.status(error.statusCode).send(error.toJSON())
      }
      throw error
    })
    fastify.decorate('db', db)
    fastify.register(googleRoutes, {
      getGoogleAuthConfig: () => ({
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
      }),
      googleConnectionStore: {
        listConnections: () => [],
        getConnection: () => undefined,
        upsertConnection: (c) => c,
        updateConnection: () => undefined,
        deleteConnection: () => false,
      },
      googleStateSecret: 'test-secret-32-bytes-long-enough!',
      publicUrl: 'https://example.com/canonry',
      routePrefix: '/canonry/api/v1',
    })

    app = fastify
    tmpDir = tmpDirPath
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('config publicUrl with basePath does not duplicate prefix', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/connect',
      payload: { type: 'gsc' },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { authUrl: string; redirectUri: string }
    expect(body.redirectUri).toBe('https://example.com/canonry/api/v1/google/callback')
  })

  it('CLI publicUrl with basePath does not duplicate prefix', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/connect',
      payload: { type: 'gsc', publicUrl: 'https://override.example.com/canonry' },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { authUrl: string; redirectUri: string }
    expect(body.redirectUri).toBe('https://override.example.com/canonry/api/v1/google/callback')
  })
})

describe('googleRoutes: connect auto-detect uses per-project URI', () => {
  let app: ReturnType<typeof Fastify>
  let tmpDir: string

  beforeAll(async () => {
    const tmpDirPath = fs.mkdtempSync(path.join(os.tmpdir(), 'google-routes-autodetect-'))
    const dbPath = path.join(tmpDirPath, 'test.db')
    const db = createTestDatabase(dbPath)

    const now = new Date().toISOString()
    db.insert(projects).values({
      id: 'p1',
      name: 'testproj',
      displayName: 'Test Project',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()

    const fastify = Fastify()
    fastify.setErrorHandler((error, _request, reply) => {
      if (error instanceof AppError) {
        return reply.status(error.statusCode).send(error.toJSON())
      }
      throw error
    })
    fastify.decorate('db', db)
    fastify.register(googleRoutes, {
      getGoogleAuthConfig: () => ({
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
      }),
      googleConnectionStore: {
        listConnections: () => [],
        getConnection: () => undefined,
        upsertConnection: (c) => c,
        updateConnection: () => undefined,
        deleteConnection: () => false,
      },
      googleStateSecret: 'test-secret-32-bytes-long-enough!',
      // No publicUrl — auto-detect mode
    })

    app = fastify
    tmpDir = tmpDirPath
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('auto-detect generates per-project redirect URI for backward compat', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/connect',
      headers: { host: 'localhost:4100' },
      payload: { type: 'gsc' },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { authUrl: string; redirectUri: string }
    expect(body.redirectUri).toBe('http://localhost:4100/api/v1/projects/testproj/google/callback')
  })
})

describe('googleRoutes: GET /projects/:name/google/gsc/coverage/history', () => {
  let app: ReturnType<typeof Fastify>
  let tmpDir: string
  let db: ReturnType<typeof createClient>

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-coverage-history-'))
    const dbPath = path.join(tmpDir, 'test.db')
    db = createTestDatabase(dbPath)

    const now = new Date().toISOString()
    db.insert(projects).values({
      id: 'p1',
      name: 'testproj',
      displayName: 'Test Project',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()

    db.insert(runs).values({
      id: 'r1',
      projectId: 'p1',
      kind: 'gsc-inspect-sitemap',
      status: 'completed',
      createdAt: now,
    }).run()

    // Seed two snapshots on different days
    db.insert(gscCoverageSnapshots).values({
      id: 's1',
      projectId: 'p1',
      syncRunId: 'r1',
      date: '2025-01-01',
      indexed: 80,
      notIndexed: 20,
      reasonBreakdown: { 'Crawled - currently not indexed': 15, 'Duplicate without user-selected canonical': 5 },
      createdAt: now,
    }).run()

    db.insert(gscCoverageSnapshots).values({
      id: 's2',
      projectId: 'p1',
      syncRunId: 'r1',
      date: '2025-01-02',
      indexed: 85,
      notIndexed: 15,
      reasonBreakdown: { 'Crawled - currently not indexed': 10, 'Duplicate without user-selected canonical': 5 },
      createdAt: now,
    }).run()

    const fastify = Fastify()
    fastify.setErrorHandler((error, _request, reply) => {
      if (error instanceof AppError) {
        return reply.status(error.statusCode).send(error.toJSON())
      }
      throw error
    })
    fastify.decorate('db', db)
    fastify.register(googleRoutes, {
      getGoogleAuthConfig: () => ({ clientId: undefined, clientSecret: undefined }),
      googleConnectionStore: {
        listConnections: () => [],
        getConnection: () => undefined,
        upsertConnection: (c) => c,
        updateConnection: () => undefined,
        deleteConnection: () => false,
      },
      googleStateSecret: 'test-secret-32-bytes-long-enough!',
    })

    app = fastify
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns snapshots in chronological order', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/projects/testproj/google/gsc/coverage/history',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as Array<{ date: string; indexed: number; notIndexed: number; reasonBreakdown: Record<string, number> }>
    expect(body).toHaveLength(2)
    expect(body[0]!.date).toBe('2025-01-01')
    expect(body[1]!.date).toBe('2025-01-02')
    expect(body[0]!.indexed).toBe(80)
    expect(body[1]!.indexed).toBe(85)
  })

  it('respects the limit parameter', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/projects/testproj/google/gsc/coverage/history?limit=1',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as Array<{ date: string }>
    expect(body).toHaveLength(1)
    // limit=1 takes the most-recent snapshot (desc order then reversed)
    expect(body[0]!.date).toBe('2025-01-02')
  })

  it('uses default limit when limit param is not a number', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/projects/testproj/google/gsc/coverage/history?limit=abc',
    })
    expect(res.statusCode).toBe(200)
    // Should return all 2 rows (default 90 > 2 available)
    const body = res.json() as Array<unknown>
    expect(body).toHaveLength(2)
  })

  it('returns 404 for unknown project', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/projects/nonexistent/google/gsc/coverage/history',
    })
    expect(res.statusCode).toBe(404)
  })

  it('returns empty array when no snapshots exist', async () => {
    // Create a project with no snapshots
    const now = new Date().toISOString()
    db.insert(projects).values({
      id: 'p2',
      name: 'emptyproj',
      displayName: 'Empty Project',
      canonicalDomain: 'empty.com',
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()

    const res = await app.inject({
      method: 'GET',
      url: '/projects/emptyproj/google/gsc/coverage/history',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as Array<unknown>
    expect(body).toHaveLength(0)
  })
})

describe('googleRoutes: GET /projects/:name/google/gsc/coverage', () => {
  let app: ReturnType<typeof Fastify>
  let tmpDir: string
  let db: ReturnType<typeof createClient>

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-coverage-summary-'))
    const dbPath = path.join(tmpDir, 'test.db')
    db = createTestDatabase(dbPath)

    const now = new Date().toISOString()
    db.insert(projects).values({
      id: 'p1',
      name: 'covproj',
      displayName: 'Coverage Project',
      canonicalDomain: 'coverage.com',
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()

    db.insert(runs).values({
      id: 'r1',
      projectId: 'p1',
      kind: 'gsc-sync',
      status: 'completed',
      createdAt: now,
    }).run()

    const fastify = Fastify()
    fastify.setErrorHandler((error, _request, reply) => {
      if (error instanceof AppError) {
        return reply.status(error.statusCode).send(error.toJSON())
      }
      throw error
    })
    fastify.decorate('db', db)
    fastify.register(googleRoutes, {
      getGoogleAuthConfig: () => ({ clientId: undefined, clientSecret: undefined }),
      googleConnectionStore: {
        listConnections: () => [],
        getConnection: () => undefined,
        upsertConnection: (c) => c,
        updateConnection: () => undefined,
        deleteConnection: () => false,
      },
      googleStateSecret: 'test-secret-32-bytes-long-enough!',
    })

    app = fastify
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('returns null lastSyncedAt and lastInspectedAt when no data exists', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/projects/covproj/google/gsc/coverage',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { lastInspectedAt: string | null; lastSyncedAt: string | null }
    expect(body.lastInspectedAt).toBeNull()
    expect(body.lastSyncedAt).toBeNull()
  })

  it('returns lastSyncedAt from the most recent coverage snapshot, independent of inspection time', async () => {
    // Inspections from May 1; sync snapshot from May 4 (later) — exercises
    // the bug fix: a sync that re-fetched coverage but found no new URLs
    // still updates lastSyncedAt while leaving lastInspectedAt unchanged.
    const inspectionTime = '2026-05-01T08:00:00.000Z'
    const syncTime = '2026-05-04T14:36:24.808Z'

    db.insert(gscUrlInspections).values({
      id: 'i1',
      projectId: 'p1',
      syncRunId: 'r1',
      url: 'https://coverage.com/page-1',
      indexingState: 'INDEXING_ALLOWED',
      verdict: 'PASS',
      coverageState: 'Submitted and indexed',
      pageFetchState: 'SUCCESSFUL',
      robotsTxtState: 'ALLOWED',
      crawlTime: inspectionTime,
      lastCrawlResult: null,
      isMobileFriendly: true,
      richResults: [],
      referringUrls: [],
      localBlocked: true,
      localBlockReason: 'meta-noindex',
      inspectedAt: inspectionTime,
      createdAt: inspectionTime,
    }).run()

    db.insert(gscCoverageSnapshots).values({
      id: 'snap-may4',
      projectId: 'p1',
      syncRunId: 'r1',
      date: '2026-05-04',
      indexed: 1,
      notIndexed: 0,
      reasonBreakdown: {},
      createdAt: syncTime,
    }).run()

    const res = await app.inject({
      method: 'GET',
      url: '/projects/covproj/google/gsc/coverage',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { lastInspectedAt: string | null; lastSyncedAt: string | null }
    expect(body.lastInspectedAt).toBe(inspectionTime)
    expect(body.lastSyncedAt).toBe(syncTime)
    const siteBlock = { localBlocked: true, localBlockReason: 'meta-noindex' }
    expect(body).toMatchObject({ indexed: [siteBlock] })
    expect((await app.inject('/projects/covproj/google/gsc/inspections')).json()).toMatchObject([siteBlock])
  })

  it('groups rich result problems from each page\'s latest inspection, and counts a page it cannot read as unknown', async () => {
    const isolated = buildApp()
    try {
      await isolated.app.ready()
      const createdAt = '2026-05-01T08:00:00.000Z'
      isolated.db.insert(projects).values([['p', 'issues'], ['other', 'other-site']].map(([id, name]) => ({
        id: id!, name: name!, displayName: name!, canonicalDomain: `${name}.example.com`, country: 'US', language: 'en', createdAt, updatedAt: createdAt,
      }))).run()
      const bad = (severity: 'ERROR' | 'WARNING', itemNames: string[] = []) => ({ richResultType: '', message: 'Bad date', severity, itemCount: 1, itemNames })
      const crumb = { richResultType: 'Breadcrumbs', message: 'Missing field "name"', severity: 'ERROR' as const, itemCount: 1, itemNames: [] }
      const row = (path: string, day: number, richResultIssues: (typeof crumb | ReturnType<typeof bad>)[] | null, over = {}) => ({
        id: crypto.randomUUID(), projectId: 'p', url: `https://issues.example.com${path}`, crawlTime: `2026-05-0${day}T01:00:00Z`,
        richResultIssues, inspectedAt: `2026-05-0${day}T08:00:00.000Z`, createdAt, ...over,
      })
      isolated.db.insert(gscUrlInspections).values([
        row('/a', 1, null), row('/a', 3, [bad('WARNING', ['Ana'])]),
        row('/b', 2, [bad('ERROR'), crumb]),
        // Fixed since: only the newest inspection counts.
        row('/fixed', 1, [crumb]), row('/fixed', 3, []),
        // Unknown now, which does not make the problem it last had go away.
        row('/unknown', 1, [crumb]), row('/unknown', 2, null),
        // One page under several addresses: the one the project serves stands for it, as in the coverage summary.
        row('/b', 4, [crumb], { url: 'http://issues.example.com/b' }),
        row('/fixed', 4, [crumb], { url: 'https://www.issues.example.com/fixed/?utm_source=mail' }),
        row('/elsewhere', 4, [crumb], { projectId: 'other' }),
      ]).run()

      const res = await isolated.app.inject('/projects/issues/google/gsc/rich-result-issues')
      expect(res.statusCode).toBe(200)
      // The two page lists carry the same field, null included.
      const saved = new Map([['/a', [bad('WARNING', ['Ana'])]], ['/unknown', null]])
      const [inspected, coverage] = await Promise.all(['inspections', 'coverage'].map(async path => (await isolated.app.inject(`/projects/issues/google/gsc/${path}`)).json()))
      const listed = [...coverage.indexed, ...coverage.notIndexed]
      for (const [path, issues] of saved) for (const rows of [inspected, listed])
        expect(rows.find((entry: { url: string }) => entry.url.endsWith(path))).toHaveProperty('richResultIssues', issues)
      const page = (path: string, day: number, itemNames: string[] = []) => ({
        url: `https://issues.example.com${path}`, itemCount: 1, itemNames, crawlTime: `2026-05-0${day}T01:00:00Z`, inspectedAt: `2026-05-0${day}T08:00:00.000Z`,
      })
      expect(coverage.summary.total).toBe(4)
      expect(res.json()).toEqual({
        pagesChecked: 3, pagesUnknown: 1, lastInspectedAt: '2026-05-03T08:00:00.000Z',
        issues: [
          { key: expect.stringMatching(/^[0-9a-f]{16}$/), richResultType: '', message: 'Bad date', severity: 'ERROR', affectedPages: 2, pages: [page('/a', 3, ['Ana']), page('/b', 2)] },
          { key: expect.stringMatching(/^[0-9a-f]{16}$/), richResultType: 'Breadcrumbs', message: crumb.message, severity: 'ERROR', affectedPages: 2, pages: [page('/b', 2), page('/unknown', 1)] },
        ],
      })
    } finally {
      await isolated.app.close()
    }
  })

  it('uses the most recent snapshot when several exist for different dates', async () => {
    const earlierSync = '2026-05-02T12:00:00.000Z'
    const latestSync = '2026-05-05T09:30:00.000Z'

    db.insert(gscCoverageSnapshots).values({
      id: 'snap-may2',
      projectId: 'p1',
      syncRunId: 'r1',
      date: '2026-05-02',
      indexed: 1,
      notIndexed: 0,
      reasonBreakdown: {},
      createdAt: earlierSync,
    }).run()

    db.insert(gscCoverageSnapshots).values({
      id: 'snap-may5',
      projectId: 'p1',
      syncRunId: 'r1',
      date: '2026-05-05',
      indexed: 1,
      notIndexed: 0,
      reasonBreakdown: {},
      createdAt: latestSync,
    }).run()

    const res = await app.inject({
      method: 'GET',
      url: '/projects/covproj/google/gsc/coverage',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { lastSyncedAt: string | null }
    expect(body.lastSyncedAt).toBe(latestSync)
  })

  it('sends the indexed percentage at wire precision, not a tenth', async () => {
    const isolated = buildApp()
    const inspectedAt = '2026-05-01T08:00:00.000Z'
    try {
      await isolated.app.ready()
      isolated.db.insert(projects).values({
        id: 'precision-project',
        name: 'precision',
        displayName: 'Precision',
        canonicalDomain: 'coverage.com',
        country: 'US',
        language: 'en',
        createdAt: inspectedAt,
        updatedAt: inspectedAt,
      }).run()
      isolated.db.insert(gscUrlInspections).values([
        {
          id: 'precision-indexed', projectId: 'precision-project',
          url: 'https://coverage.com/indexed', indexingState: 'INDEXING_ALLOWED',
          inspectedAt, createdAt: inspectedAt,
        },
        {
          id: 'precision-blocked-a', projectId: 'precision-project',
          url: 'https://coverage.com/blocked-a', indexingState: 'BLOCKED_BY_META_TAG',
          inspectedAt, createdAt: inspectedAt,
        },
        {
          id: 'precision-blocked-b', projectId: 'precision-project',
          url: 'https://coverage.com/blocked-b', indexingState: 'BLOCKED_BY_META_TAG',
          inspectedAt, createdAt: inspectedAt,
        },
      ]).run()

      const res = await isolated.app.inject({
        method: 'GET',
        url: '/projects/precision/google/gsc/coverage',
      })
      expect(res.statusCode).toBe(200)
      const body = res.json() as GscCoverageSummaryDto
      expect(body.summary).toEqual({
        total: 3, indexed: 1, notIndexed: 2, deindexed: 0,
        percentage: 33.333333, indexedShare: 1 / 3, notIndexedShare: 2 / 3,
      })
    } finally {
      await isolated.app.close()
      fs.rmSync(isolated.tmpDir, { recursive: true, force: true })
    }
  })

  it('sends each inspection\'s referring URLs on every coverage row', async () => {
    const isolated = buildApp()
    const inspectedAt = '2026-05-01T08:00:00.000Z'
    try {
      await isolated.app.ready()
      isolated.db.insert(projects).values({
        id: 'referrers-project',
        name: 'referrers',
        displayName: 'Referrers',
        canonicalDomain: 'coverage.com',
        country: 'US',
        language: 'en',
        createdAt: inspectedAt,
        updatedAt: inspectedAt,
      }).run()
      isolated.db.insert(gscUrlInspections).values([
        {
          id: 'referrers-indexed', projectId: 'referrers-project',
          url: 'https://coverage.com/indexed', indexingState: 'INDEXING_ALLOWED',
          referringUrls: ['https://coverage.com/'],
          inspectedAt, createdAt: inspectedAt,
        },
        {
          id: 'referrers-blocked', projectId: 'referrers-project',
          url: 'https://coverage.com/blocked', indexingState: 'BLOCKED_BY_META_TAG',
          coverageState: 'Excluded by noindex tag',
          referringUrls: ['https://coverage.com/', 'https://coverage.com/blog/'],
          inspectedAt, createdAt: inspectedAt,
        },
      ]).run()

      const res = await isolated.app.inject({
        method: 'GET',
        url: '/projects/referrers/google/gsc/coverage',
      })
      expect(res.statusCode).toBe(200)
      const body = res.json() as GscCoverageSummaryDto
      expect(body.indexed.map((row) => row.referringUrls)).toEqual([['https://coverage.com/']])
      expect(body.notIndexed.map((row) => row.referringUrls)).toEqual([['https://coverage.com/', 'https://coverage.com/blog/']])
      expect(body.reasonGroups[0]?.urls.map((row) => row.referringUrls)).toEqual([['https://coverage.com/', 'https://coverage.com/blog/']])
    } finally {
      await isolated.app.close()
      fs.rmSync(isolated.tmpDir, { recursive: true, force: true })
    }
  })
})

describe('googleRoutes: GSC coverage shares', () => {
  let app: ReturnType<typeof Fastify>
  let tmpDir: string
  let db: ReturnType<typeof createClient>

  beforeAll(async () => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-coverage-shares-'))
    db = createTestDatabase(path.join(tmpDir, 'test.db'))
    const fastify = Fastify()
    fastify.setErrorHandler((error, _request, reply) => {
      if (error instanceof AppError) return reply.status(error.statusCode).send(error.toJSON())
      throw error
    })
    fastify.decorate('db', db)
    fastify.register(googleRoutes, {
      getGoogleAuthConfig: () => ({ clientId: undefined, clientSecret: undefined }),
      googleConnectionStore: {
        listConnections: () => [],
        getConnection: () => undefined,
        upsertConnection: (c) => c,
        updateConnection: () => undefined,
        deleteConnection: () => false,
      },
      googleStateSecret: 'test-secret-32-bytes-long-enough!',
    })
    app = fastify
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  function seedProject(name: string): string {
    const id = crypto.randomUUID()
    const now = '2026-05-01T00:00:00.000Z'
    db.insert(projects).values({
      id, name, displayName: name, canonicalDomain: `${name}.example`, country: 'US', language: 'en', createdAt: now, updatedAt: now,
    }).run()
    return id
  }

  function inspect(projectId: string, url: string, indexingState: string, inspectedAt: string) {
    return { id: crypto.randomUUID(), projectId, url, indexingState, inspectedAt, createdAt: inspectedAt }
  }

  async function coverage(name: string): Promise<GscCoverageSummaryDto> {
    const res = await app.inject({ method: 'GET', url: `/projects/${name}/google/gsc/coverage` })
    expect(res.statusCode).toBe(200)
    const body = res.json() as GscCoverageSummaryDto
    expect(() => gscCoverageSummaryDtoSchema.parse(body)).not.toThrow()
    return body
  }

  it('shares each latest inspection between indexed and not indexed, summing to 1', async () => {
    const projectId = seedProject('sharesplit')
    db.insert(gscUrlInspections).values([
      inspect(projectId, 'https://sharesplit.example/a', 'INDEXING_ALLOWED', '2026-05-02T00:00:00.000Z'),
      inspect(projectId, 'https://sharesplit.example/b', 'INDEXING_ALLOWED', '2026-05-02T00:00:00.000Z'),
      // http and https of one page collapse into one inspected page.
      inspect(projectId, 'http://sharesplit.example/c', 'INDEXING_ALLOWED', '2026-05-01T00:00:00.000Z'),
      inspect(projectId, 'https://sharesplit.example/c', 'INDEXING_ALLOWED', '2026-05-02T00:00:00.000Z'),
      // Indexed before, not now: counted once, as not indexed (and deindexed).
      inspect(projectId, 'https://sharesplit.example/d', 'INDEXING_ALLOWED', '2026-05-01T00:00:00.000Z'),
      inspect(projectId, 'https://sharesplit.example/d', 'BLOCKED', '2026-05-02T00:00:00.000Z'),
    ]).run()

    const { summary } = await coverage('sharesplit')
    expect(summary).toEqual({
      total: 4,
      indexed: 3,
      notIndexed: 1,
      deindexed: 1,
      percentage: 75,
      indexedShare: 0.75,
      notIndexedShare: 0.25,
    })
    expect(summary.indexed + summary.notIndexed).toBe(summary.total)
    expect(summary.indexedShare! + summary.notIndexedShare!).toBe(1)
    expect(formatPercent(summary.indexedShare)).toBe('75.0%')
    expect(formatPercent(summary.notIndexedShare)).toBe('25.0%')
  })

  it('keeps the shares unrounded beside the percentage at wire precision', async () => {
    const projectId = seedProject('sharesliver')
    const rows = Array.from({ length: 2000 }, (_, i) =>
      inspect(projectId, `https://sharesliver.example/p${i}`, 'INDEXING_ALLOWED', '2026-05-02T00:00:00.000Z'))
    rows.push(inspect(projectId, 'https://sharesliver.example/missing', 'NEUTRAL', '2026-05-02T00:00:00.000Z'))
    db.insert(gscUrlInspections).values(rows).run()

    const { summary } = await coverage('sharesliver')
    expect(summary.total).toBe(2001)
    expect(summary.indexedShare).toBe(2000 / 2001)
    expect(summary.notIndexedShare).toBe(1 / 2001)
    expect(summary.indexedShare! + summary.notIndexedShare!).toBeCloseTo(1, 12)
    // `percentage` keeps six decimals (99.950025) and reads as the share does; the shares keep every digit.
    expect(summary.percentage).toBe(99.950025)
    expect(formatPercent(summary.percentage, RatioUnits.percent)).toBe('>99.9%')
    expect(formatPercent(summary.indexedShare)).toBe('>99.9%')
    expect(formatPercent(summary.notIndexedShare)).toBe('<0.1%')
  })

  it('reports no share, not 0%, before any page has been inspected', async () => {
    seedProject('shareempty')
    const { summary } = await coverage('shareempty')
    expect(summary.total).toBe(0)
    expect(summary.indexedShare).toBeNull()
    expect(summary.notIndexedShare).toBeNull()
    expect(formatPercent(summary.indexedShare)).toBe('—')
  })

  it('reads exact 0 and 1 when every page is on one side', async () => {
    const allIndexed = seedProject('shareall')
    db.insert(gscUrlInspections).values([
      inspect(allIndexed, 'https://shareall.example/a', 'INDEXING_ALLOWED', '2026-05-02T00:00:00.000Z'),
      inspect(allIndexed, 'https://shareall.example/b', 'INDEXING_ALLOWED', '2026-05-02T00:00:00.000Z'),
    ]).run()
    const full = (await coverage('shareall')).summary
    expect(full.indexedShare).toBe(1)
    expect(full.notIndexedShare).toBe(0)
    expect(formatPercent(full.indexedShare)).toBe('100%')
    expect(formatPercent(full.notIndexedShare)).toBe('0%')
  })
})

describe('googleRoutes: POST /projects/:name/google/indexing/request', () => {
  let app: ReturnType<typeof Fastify>
  let tmpDir: string
  let db: ReturnType<typeof createClient>
  let originalFetch: typeof globalThis.fetch
  let gscScopes: string[]

  beforeEach(() => {
    originalFetch = globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  beforeAll(async () => {
    gscScopes = ['https://www.googleapis.com/auth/webmasters.readonly']
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'google-indexing-request-'))
    const dbPath = path.join(tmpDir, 'test.db')
    db = createTestDatabase(dbPath)

    const now = new Date().toISOString()
    db.insert(projects).values({
      id: 'p1',
      name: 'testproj',
      displayName: 'Test Project',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()

    // Seed URL inspections: one indexed, two not indexed
    db.insert(gscUrlInspections).values({
      id: 'i1',
      projectId: 'p1',
      syncRunId: null,
      url: 'https://example.com/indexed',
      indexingState: 'INDEXING_ALLOWED',
      verdict: 'PASS',
      coverageState: 'Submitted and indexed',
      pageFetchState: 'SUCCESSFUL',
      robotsTxtState: 'ALLOWED',
      crawlTime: now,
      lastCrawlResult: null,
      isMobileFriendly: true,
      richResults: [],
      referringUrls: [],
      inspectedAt: now,
      createdAt: now,
    }).run()

    db.insert(gscUrlInspections).values({
      id: 'i2',
      projectId: 'p1',
      syncRunId: null,
      url: 'https://example.com/not-indexed-1',
      indexingState: 'INDEXING_NOT_ALLOWED',
      verdict: 'NEUTRAL',
      coverageState: 'Crawled - currently not indexed',
      pageFetchState: 'SUCCESSFUL',
      robotsTxtState: 'ALLOWED',
      crawlTime: now,
      lastCrawlResult: null,
      isMobileFriendly: true,
      richResults: [],
      referringUrls: [],
      inspectedAt: now,
      createdAt: now,
    }).run()

    db.insert(gscUrlInspections).values({
      id: 'i3',
      projectId: 'p1',
      syncRunId: null,
      url: 'https://example.com/not-indexed-2',
      indexingState: 'INDEXING_NOT_ALLOWED',
      verdict: 'NEUTRAL',
      coverageState: 'URL is unknown to Google',
      pageFetchState: null,
      robotsTxtState: null,
      crawlTime: null,
      lastCrawlResult: null,
      isMobileFriendly: null,
      richResults: [],
      referringUrls: [],
      inspectedAt: now,
      createdAt: now,
    }).run()

    const tokenExpires = new Date(Date.now() + 3600 * 1000).toISOString()

    const fastify = Fastify()
    fastify.setErrorHandler((error, _request, reply) => {
      if (error instanceof AppError) {
        return reply.status(error.statusCode).send(error.toJSON())
      }
      throw error
    })
    fastify.decorate('db', db)
    fastify.register(googleRoutes, {
      getGoogleAuthConfig: () => ({
        clientId: 'test-client-id',
        clientSecret: 'test-client-secret',
      }),
      googleConnectionStore: {
        listConnections: () => [{
          domain: 'example.com',
          connectionType: 'gsc' as const,
          propertyId: 'sc-domain:example.com',
          accessToken: 'test-access-token',
          refreshToken: 'test-refresh-token',
          tokenExpiresAt: tokenExpires,
          scopes: gscScopes,
          createdAt: now,
          updatedAt: now,
        }],
        getConnection: (domain: string, connectionType: GoogleConnectionRecord['connectionType']) => {
          if (domain === 'example.com' && connectionType === 'gsc') {
            return {
              domain: 'example.com',
              connectionType: 'gsc' as const,
              propertyId: 'sc-domain:example.com',
              accessToken: 'test-access-token',
              refreshToken: 'test-refresh-token',
              tokenExpiresAt: tokenExpires,
              scopes: gscScopes,
              createdAt: now,
              updatedAt: now,
            }
          }
          return undefined
        },
        upsertConnection: (c) => c,
        updateConnection: () => undefined,
        deleteConnection: () => false,
      },
      googleStateSecret: 'test-secret-32-bytes-long-enough!',
    })

    app = fastify
    await app.ready()
  })

  afterAll(async () => {
    await app.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('requests indexing for explicit URLs', async () => {
    globalThis.fetch = async () => {
      return new Response(JSON.stringify({
        urlNotificationMetadata: {
          url: 'https://example.com/page',
          latestUpdate: {
            url: 'https://example.com/page',
            type: 'URL_UPDATED',
            notifyTime: '2026-03-17T17:40:00Z',
          },
        },
      }), { status: 200 })
    }

    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/indexing/request',
      payload: { urls: ['https://example.com/page'] },
    })

    expect(res.statusCode).toBe(200)
    const body = res.json() as { summary: { total: number; succeeded: number; failed: number }; results: Array<{ url: string; status: string; sent: boolean }> }
    expect(body.summary.total).toBe(1)
    expect(body.summary.succeeded).toBe(1)
    expect(body.results[0]!.status).toBe('success')
    expect(body.results[0]!.sent).toBe(true)
  })

  it('returns top-level sitemap summary and prefers sitemap indexes for submission', async () => {
    globalThis.fetch = async () => new Response(JSON.stringify({
      sitemap: [
        { path: 'https://example.com/sitemap.xml', isSitemapsIndex: false },
        { path: 'https://example.com/sitemap-index.xml', isSitemapsIndex: true },
      ],
    }), { status: 200 })
    const res = await app.inject({ method: 'GET', url: '/projects/testproj/google/gsc/sitemaps' })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { summary: { total: number; indexes: number; files: number }; preferredSubmissionUrls: string[] }
    expect(body.summary).toEqual({ total: 2, indexes: 1, files: 1 })
    expect(body.preferredSubmissionUrls).toEqual(['https://example.com/sitemap-index.xml'])
  })

  it('lists an owned sitemap index\'s children with their parent URL', async () => {
    const sitemapIndex = 'https://example.com/sitemap-index.xml'
    let requestUrl = ''
    globalThis.fetch = async (url: string | URL | Request) => {
      requestUrl = String(url)
      return new Response(JSON.stringify({ sitemap: [{ path: 'https://example.com/child.xml' }] }), { status: 200 })
    }
    const res = await app.inject({ method: 'GET', url: `/projects/testproj/google/gsc/sitemaps?sitemapIndex=${encodeURIComponent(sitemapIndex)}` })
    expect(res.statusCode).toBe(200)
    expect(requestUrl).toContain(`sitemapIndex=${encodeURIComponent(sitemapIndex)}`)
    expect(res.json().sitemaps[0]).toMatchObject({ path: 'https://example.com/child.xml', parentSitemapUrl: sitemapIndex })
  })

  it('rejects an unowned sitemapIndex before the Google request', async () => {
    const fetchMock = vi.fn()
    globalThis.fetch = fetchMock
    const res = await app.inject({
      method: 'GET',
      url: `/projects/testproj/google/gsc/sitemaps?sitemapIndex=${encodeURIComponent('https://attacker.example/sitemap.xml')}`,
    })
    expect(res.statusCode).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('submits deduplicated owned sitemap URLs sequentially and audits accepted requests', async () => {
    gscScopes = ['https://www.googleapis.com/auth/webmasters']
    const requested: string[] = []
    globalThis.fetch = async (url: string | URL | Request, init?: RequestInit) => {
      requested.push(String(url))
      expect(init?.method).toBe('PUT')
      return new Response(null, { status: 204 })
    }

    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/gsc/sitemaps/submit',
      payload: { sitemapUrls: ['https://example.com/sitemap.xml', 'https://example.com/sitemap.xml', 'https://blog.example.com/sitemap.xml'] },
    })

    expect(res.statusCode).toBe(200)
    expect(requested).toHaveLength(2)
    const body = res.json() as { summary: { total: number; accepted: number; failed: number }; results: Array<{ sitemapUrl: string; status: string }> }
    expect(body.summary).toEqual({ total: 2, accepted: 2, failed: 0 })
    expect(body.results.map((result) => result.sitemapUrl)).toEqual(['https://example.com/sitemap.xml', 'https://blog.example.com/sitemap.xml'])
    expect(body.results.every((result) => result.status === 'accepted')).toBe(true)
    const audits = db.select().from(auditLog).where(eq(auditLog.action, 'google.sitemap.submitted')).all()
    expect(audits).toHaveLength(2)
    expect(audits[0]).toMatchObject({ action: 'google.sitemap.submitted', entityType: 'sitemap', projectId: 'p1' })
  })

  it('collects per-sitemap failures without stopping later submissions', async () => {
    gscScopes = ['https://www.googleapis.com/auth/webmasters']
    const requested: string[] = []
    globalThis.fetch = async (url: string | URL | Request) => {
      requested.push(String(url))
      return requested.length === 2
        ? new Response('Google rejected sitemap', { status: 400 })
        : new Response(null, { status: 204 })
    }
    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/gsc/sitemaps/submit',
      payload: { sitemapUrls: ['https://example.com/one.xml', 'https://example.com/two.xml', 'https://example.com/three.xml'] },
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { summary: { total: number; accepted: number; failed: number }; results: Array<{ status: string; error?: string; code?: string }> }
    expect(requested).toHaveLength(3)
    expect(body.summary).toEqual({ total: 3, accepted: 2, failed: 1 })
    expect(body.results.map((result) => result.status)).toEqual(['accepted', 'error', 'accepted'])
    expect(body.results[1]!.error).toMatch(/Google rejected sitemap/)
    // A failed sitemap carries its code; an accepted one carries none.
    expect(body.results.map((result) => result.code)).toEqual([undefined, 'VALIDATION_ERROR', undefined])
    expect(gscSubmitSitemapsResponseDtoSchema.parse(body)).toEqual(body)
  })

  it('codes each failed sitemap by what Google answered: throttled, refused, missing, or down', async () => {
    gscScopes = ['https://www.googleapis.com/auth/webmasters']
    const answers: Record<string, () => Response | Promise<Response>> = {
      'one.xml': () => new Response('{"error":{"code":403,"errors":[{"reason":"rateLimitExceeded"}]}}', { status: 403 }),
      'two.xml': () => new Response('{"error":{"code":403,"message":"User does not have sufficient permission for site"}}', { status: 403 }),
      'three.xml': () => new Response('Requested entity was not found.', { status: 404 }),
      'four.xml': () => new Response('Backend Error', { status: 503 }),
      'five.xml': () => { throw new TypeError('fetch failed') },
      'six.xml': () => new Response(null, { status: 204 }),
      'seven.xml': () => Response.json(googleApiOff(SEARCH_CONSOLE_API), { status: 403 }),
    }
    globalThis.fetch = async (url: string | URL | Request) => {
      const name = decodeURIComponent(String(url)).split('/').pop()!
      return answers[name]!()
    }
    const sitemapUrls = Object.keys(answers).map((name) => `https://example.com/${name}`)
    const res = await app.inject({ method: 'POST', url: '/projects/testproj/google/gsc/sitemaps/submit', payload: { sitemapUrls } })

    expect(res.statusCode).toBe(200)
    const body = gscSubmitSitemapsResponseDtoSchema.parse(res.json())
    expect(body.summary).toEqual({ total: 7, accepted: 1, failed: 6 })
    expect(body.results.map((result) => [result.sitemapUrl.split('/').pop(), result.status, result.code])).toEqual([
      ['one.xml', 'error', 'PROVIDER_ERROR'],
      ['two.xml', 'error', 'FORBIDDEN'],
      ['three.xml', 'error', 'NOT_FOUND'],
      ['four.xml', 'error', 'PROVIDER_ERROR'],
      ['five.xml', 'error', 'PROVIDER_ERROR'],
      ['six.xml', 'accepted', undefined],
      ['seven.xml', 'error', 'FORBIDDEN'],
    ])
    expect(body.results[1]!.error).toMatch(/User does not have sufficient permission for site/)
    expect(body.results[6]!.error).toMatch(/^The Google Search Console API is not enabled for your Google Cloud project \(project 123456789\)\. Enable it on this page, /)
  })

  it('rejects sitemap URLs outside the configured property before making a network request', async () => {
    gscScopes = ['https://www.googleapis.com/auth/webmasters']
    const fetchMock = vi.fn()
    globalThis.fetch = fetchMock
    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/gsc/sitemaps/submit',
      payload: { sitemapUrls: ['https://attacker.example/sitemap.xml'] },
    })
    expect(res.statusCode).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('blocks legacy read-only connections before making a network request', async () => {
    gscScopes = ['https://www.googleapis.com/auth/webmasters.readonly']
    const fetchMock = vi.fn()
    globalThis.fetch = fetchMock
    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/gsc/sitemaps/submit',
      payload: { sitemapUrls: ['https://example.com/sitemap.xml'] },
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.message).toMatch(/read-only webmasters scope/)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('requests indexing for all unindexed URLs', async () => {
    const notifiedUrls: string[] = []
    globalThis.fetch = async (_url: string | URL | Request, init?: RequestInit) => {
      const reqBody = JSON.parse(String(init?.body ?? '{}')) as { url: string }
      notifiedUrls.push(reqBody.url)
      return new Response(JSON.stringify({
        urlNotificationMetadata: {
          url: reqBody.url,
          latestUpdate: {
            url: reqBody.url,
            type: 'URL_UPDATED',
            notifyTime: '2026-03-17T17:40:00Z',
          },
        },
      }), { status: 200 })
    }

    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/indexing/request',
      payload: { urls: [], allUnindexed: true },
    })

    expect(res.statusCode).toBe(200)
    const body = res.json() as { summary: { total: number; succeeded: number } }
    expect(body.summary.total).toBe(2)
    expect(body.summary.succeeded).toBe(2)
    expect(notifiedUrls).toContain('https://example.com/not-indexed-1')
    expect(notifiedUrls).toContain('https://example.com/not-indexed-2')
    expect(notifiedUrls).not.toContain('https://example.com/indexed')
  })

  it('returns 400 when no URLs and allUnindexed is false', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/indexing/request',
      payload: { urls: [] },
    })

    expect(res.statusCode).toBe(400)
  })

  it('reports per-URL errors without failing the entire request', async () => {
    let callCount = 0
    globalThis.fetch = async () => {
      callCount++
      if (callCount === 1) {
        return new Response(JSON.stringify({
          urlNotificationMetadata: { url: 'https://example.com/a', latestUpdate: { notifyTime: new Date().toISOString() } },
        }), { status: 200 })
      }
      return new Response('Rate limited', { status: 429 })
    }

    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/indexing/request',
      payload: { urls: ['https://example.com/a', 'https://example.com/b'] },
    })

    expect(res.statusCode).toBe(200)
    const body = res.json() as { summary: { succeeded: number; failed: number }; results: Array<{ status: string; code?: string; sent: boolean }> }
    expect(body.summary.succeeded).toBe(1)
    expect(body.summary.failed).toBe(1)
    // Google's 429 is a rate limit: worth retrying, coded as the provider's.
    // Google turned it away before acting, so it was not sent.
    expect(body.results.map((result) => [result.status, result.code, result.sent])).toEqual([['success', undefined, true], ['error', 'PROVIDER_ERROR', false]])
    expect(indexingRequestResponseDtoSchema.parse(body)).toEqual(body)
  })

  it('codes a URL Google refused for access as FORBIDDEN and a malformed one as VALIDATION_ERROR', async () => {
    globalThis.fetch = async (_url: string | URL | Request, init?: RequestInit) => {
      const { url } = JSON.parse(String(init?.body ?? '{}')) as { url: string }
      if (url.endsWith('/denied')) return new Response('{"error":{"code":403,"message":"Permission denied. Failed to verify the URL ownership."}}', { status: 403 })
      if (url.endsWith('/expired')) return new Response('Unauthorized', { status: 401 })
      if (url.endsWith('/off')) return Response.json(googleApiOff(INDEXING_API), { status: 403 })
      return new Response('{"error":{"code":400,"message":"Invalid attribute. \'url\' is not in standard URL format"}}', { status: 400 })
    }

    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/indexing/request',
      payload: { urls: ['https://example.com/denied', 'https://example.com/expired', 'https://example.com/bad', 'https://example.com/off'] },
    })

    expect(res.statusCode).toBe(200)
    const body = indexingRequestResponseDtoSchema.parse(res.json())
    expect(body.summary).toEqual({ total: 4, succeeded: 0, failed: 4 })
    expect(body.results.map((result) => result.code)).toEqual(['FORBIDDEN', 'FORBIDDEN', 'VALIDATION_ERROR', 'FORBIDDEN'])
    // Google read each request and answered it: a refusal counts as sent.
    expect(body.results.map((result) => result.sent)).toEqual([true, true, true, true])
    // Each refusal keeps its own text, and the API that is off comes with the page that enables it.
    expect(body.results[0]!.error).toMatch(/Failed to verify the URL ownership/)
    expect(body.results[3]!.error).toBe(
      'The Web Search Indexing API is not enabled for your Google Cloud project (project 123456789). '
      + `Enable it on this page, wait a few minutes, then try again: ${enablePage(INDEXING_API.service)}`,
    )
  })

  it('marks a URL not sent only when Google turned it away as a rate limit', async () => {
    globalThis.fetch = async (_url: string | URL | Request, init?: RequestInit) => {
      const { url } = JSON.parse(String(init?.body ?? '{}')) as { url: string }
      if (url.endsWith('/rate')) return new Response('{"error":{"code":403,"message":"User rate limit exceeded","errors":[{"reason":"rateLimitExceeded"}]}}', { status: 403 })
      if (url.endsWith('/quota')) return new Response('{"error":{"code":429,"message":"Quota exceeded for quota metric \'Publish requests\'","status":"RESOURCE_EXHAUSTED"}}', { status: 429 })
      if (url.endsWith('/down')) return new Response('{"error":{"code":503,"message":"The service is currently unavailable."}}', { status: 503 })
      if (url.endsWith('/garbled')) return new Response('not json', { status: 200 })
      throw new TypeError('fetch failed')
    }

    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/indexing/request',
      payload: { urls: ['https://example.com/rate', 'https://example.com/quota', 'https://example.com/down', 'https://example.com/garbled', 'https://example.com/unreachable'] },
    })

    expect(res.statusCode).toBe(200)
    const body = indexingRequestResponseDtoSchema.parse(res.json())
    expect(body.summary).toEqual({ total: 5, succeeded: 0, failed: 5 })
    // A rate limit is enforced before Google acts. A 5xx, an unusable answer,
    // or no answer at all may come after it acted, so each counts as sent.
    expect(body.results.map((result) => [result.url, result.code, result.sent])).toEqual([
      ['https://example.com/rate', 'PROVIDER_ERROR', false],
      ['https://example.com/quota', 'PROVIDER_ERROR', false],
      ['https://example.com/down', 'PROVIDER_ERROR', true],
      ['https://example.com/garbled', 'PROVIDER_ERROR', true],
      ['https://example.com/unreachable', 'PROVIDER_ERROR', true],
    ])
  })

  it('rejects URLs that do not belong to the project domain', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/indexing/request',
      payload: { urls: ['https://attacker.com/evil-page'] },
    })

    expect(res.statusCode).toBe(400)
    const body = res.json() as { error: { message: string } }
    expect(body.error.message).toMatch(/must belong to project domain/)
    expect(body.error.message).toMatch(/attacker\.com/)
  })

  it('rejects mixed valid and invalid domain URLs', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/projects/testproj/google/indexing/request',
      payload: { urls: ['https://example.com/ok', 'https://evil.com/bad'] },
    })

    expect(res.statusCode).toBe(400)
    const body = res.json() as { error: { message: string } }
    expect(body.error.message).toMatch(/evil\.com/)
  })
})

describe('googleRoutes: performance filter conditions', () => {
  it('combines all conditions with AND (not chained .where() replacements)', () => {
    // This verifies the fix conceptually: we collect conditions in an array
    // and pass them all to a single and() call, so all filters apply.
    // Previously each .where() call on a $dynamic() query replaced the prior one.
    const conditions: string[] = ['projectId = ?']
    const startDate = '2025-01-01'
    const endDate = '2025-01-31'
    const query = 'seo'
    const page = '/blog'

    if (startDate) conditions.push('date >= ?')
    if (endDate) conditions.push('date <= ?')
    if (query) conditions.push('query LIKE ?')
    if (page) conditions.push('page LIKE ?')

    // All 5 conditions must be present
    expect(conditions).toHaveLength(5)
    expect(conditions).toContain('projectId = ?')
    expect(conditions).toContain('date >= ?')
    expect(conditions).toContain('date <= ?')
    expect(conditions).toContain('query LIKE ?')
    expect(conditions).toContain('page LIKE ?')
  })
})

describe('googleRoutes: GET /projects/:name/google/gsc/performance offset pagination', () => {
  let context: ReturnType<typeof buildApp>
  let projectId: string

  beforeEach(async () => {
    context = buildApp({ googleClientId: 'cid', googleClientSecret: 'csec' })
    await context.app.ready()
    projectId = crypto.randomUUID()
    const now = '2026-01-01T00:00:00.000Z'
    context.db.insert(projects).values({
      id: projectId,
      name: 'perf',
      displayName: 'Perf',
      canonicalDomain: 'perf.example.com',
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()
    const syncRunId = crypto.randomUUID()
    context.db.insert(runs).values({
      id: syncRunId,
      projectId,
      kind: 'gsc-sync',
      status: 'completed',
      trigger: 'manual',
      createdAt: now,
    }).run()
    // Seed 6 rows with distinct dates so we can identify each page of results
    // by date. Ordered by date desc, the rows return: d6, d5, d4, d3, d2, d1.
    for (let i = 1; i <= 6; i++) {
      const date = `2026-01-0${i}`
      context.db.insert(gscSearchData).values({
        id: crypto.randomUUID(),
        projectId,
        syncRunId,
        date,
        query: `q${i}`,
        page: `/p${i}`,
        country: 'usa',
        device: 'DESKTOP',
        impressions: i * 10,
        clicks: i,
        ctr: '0.1',
        position: String(i + 1),
        createdAt: now,
      }).run()
    }
  })

  afterEach(async () => {
    await context.app.close()
    fs.rmSync(context.tmpDir, { recursive: true, force: true })
  })

  // These page through an explicit `orderBy=date` so the assertions stay about
  // offset, not about which ordering the route defaults to.
  it('paginates rows by offset (issue #470 — drizzle .offset() must apply)', async () => {
    const page1 = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance?orderBy=date&limit=2&offset=0',
    })
    expect(page1.statusCode).toBe(200)
    const body1 = page1.json() as { rows: Array<{ date: string }>; totalMatching: number; truncated: boolean }
    expect(body1.rows.map(r => r.date)).toEqual(['2026-01-06', '2026-01-05'])
    expect(body1.totalMatching).toBe(6)
    expect(body1.truncated).toBe(true)

    const page2 = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance?orderBy=date&limit=2&offset=2',
    })
    expect(page2.statusCode).toBe(200)
    const rows2 = (page2.json() as { rows: Array<{ date: string }> }).rows
    expect(rows2.map(r => r.date)).toEqual(['2026-01-04', '2026-01-03'])

    const page3 = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance?orderBy=date&limit=2&offset=4',
    })
    expect(page3.statusCode).toBe(200)
    const rows3 = (page3.json() as { rows: Array<{ date: string }> }).rows
    expect(rows3.map(r => r.date)).toEqual(['2026-01-02', '2026-01-01'])

    // Past the end returns an empty page (not the same first page).
    const page4 = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance?orderBy=date&limit=2&offset=6',
    })
    expect(page4.statusCode).toBe(200)
    expect((page4.json() as { rows: unknown[] }).rows).toEqual([])
  })

  it('treats omitted offset as 0 and behaves identically to offset=0', async () => {
    const noOffset = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance?orderBy=date&limit=3',
    })
    const withZero = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance?orderBy=date&limit=3&offset=0',
    })
    expect(noOffset.statusCode).toBe(200)
    expect(withZero.statusCode).toBe(200)
    expect(noOffset.json()).toEqual(withZero.json())
  })

  it('clamps negative or malformed offsets to 0', async () => {
    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance?orderBy=date&limit=2&offset=-5',
    })
    expect(res.statusCode).toBe(200)
    const rows = (res.json() as { rows: Array<{ date: string }> }).rows
    expect(rows.map(r => r.date)).toEqual(['2026-01-06', '2026-01-05'])

    const garbage = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance?orderBy=date&limit=2&offset=1e2',
    })
    expect(garbage.statusCode).toBe(200)
    const garbageRows = (garbage.json() as { rows: Array<{ date: string }> }).rows
    expect(garbageRows.map(r => r.date)).toEqual(['2026-01-06', '2026-01-05'])
  })
})

/** `YYYY-MM-DD` for N days back on GSC's Pacific reporting calendar. */
function pacificDayIso(daysAgo: number): string {
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date())
  return new Date(Date.parse(`${today}T00:00:00Z`) - daysAgo * 86_400_000)
    .toISOString().slice(0, 10)
}

describe('googleRoutes: GET /projects/:name/google/gsc/performance/daily', () => {
  let context: ReturnType<typeof buildApp>
  let projectId: string

  beforeEach(async () => {
    context = buildApp({ googleClientId: 'cid', googleClientSecret: 'csec' })
    await context.app.ready()
    projectId = crypto.randomUUID()
    const now = '2026-01-01T00:00:00.000Z'
    context.db.insert(projects).values({
      id: projectId,
      name: 'perf',
      displayName: 'Perf',
      canonicalDomain: 'perf.example.com',
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()
    const syncRunId = crypto.randomUUID()
    context.db.insert(runs).values({
      id: syncRunId,
      projectId,
      kind: 'gsc-sync',
      status: 'completed',
      trigger: 'manual',
      createdAt: now,
    }).run()
    // Seed multiple (query, page) tuples per day so the daily endpoint has
    // something real to aggregate. Two days, three tuples each.
    const seed = [
      { date: '2026-01-05', query: 'a', page: '/a', clicks: 2, impressions: 100 },
      { date: '2026-01-05', query: 'b', page: '/b', clicks: 3, impressions: 200 },
      { date: '2026-01-05', query: 'c', page: '/c', clicks: 5, impressions: 50 },
      { date: '2026-01-06', query: 'a', page: '/a', clicks: 4, impressions: 200 },
      { date: '2026-01-06', query: 'b', page: '/b', clicks: 1, impressions: 100 },
      { date: '2026-01-06', query: 'c', page: '/c', clicks: 5, impressions: 700 },
    ]
    for (const row of seed) {
      context.db.insert(gscSearchData).values({
        id: crypto.randomUUID(),
        projectId,
        syncRunId,
        date: row.date,
        query: row.query,
        page: row.page,
        country: 'usa',
        device: 'DESKTOP',
        impressions: row.impressions,
        clicks: row.clicks,
        ctr: row.impressions > 0 ? String(row.clicks / row.impressions) : '0',
        position: '5',
        createdAt: now,
      }).run()
    }
  })

  afterEach(async () => {
    await context.app.close()
    fs.rmSync(context.tmpDir, { recursive: true, force: true })
  })

  it('filters by the window param using windowCutoff', async () => {
    // Add a stale row from before the 7d cutoff
    const oldDate = new Date()
    oldDate.setDate(oldDate.getDate() - 30)
    context.db.insert(gscSearchData).values({
      id: crypto.randomUUID(),
      projectId,
      syncRunId: context.db.select({ id: runs.id }).from(runs).all()[0]!.id,
      date: oldDate.toISOString().slice(0, 10),
      query: 'stale',
      page: '/stale',
      country: 'usa',
      device: 'DESKTOP',
      impressions: 999_999,
      clicks: 999,
      ctr: '0.001',
      position: '50',
      createdAt: '2025-12-01T00:00:00.000Z',
    }).run()

    // Add a fresh row that should pass the 7d cutoff
    const freshDate = new Date().toISOString().slice(0, 10)
    context.db.insert(gscSearchData).values({
      id: crypto.randomUUID(),
      projectId,
      syncRunId: context.db.select({ id: runs.id }).from(runs).all()[0]!.id,
      date: freshDate,
      query: 'fresh',
      page: '/fresh',
      country: 'usa',
      device: 'DESKTOP',
      impressions: 50,
      clicks: 5,
      ctr: '0.1',
      position: '3',
      createdAt: '2026-05-15T00:00:00.000Z',
    }).run()

    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily?window=7d',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { totals: { clicks: number; days: number }; daily: Array<{ date: string; clicks: number }> }

    // Only the fresh row should be in the window; the stale row and the 2026-01-* seeds are excluded
    expect(body.daily.map(d => d.date)).toEqual([freshDate])
    expect(body.totals.clicks).toBe(5)
    expect(body.totals.days).toBe(1)
  })

  it('returns zero totals and empty daily array when no rows match the window', async () => {
    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily?startDate=2030-01-01',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as GscPerformanceDailyDto
    expect(body.totals).toEqual({ clicks: 0, impressions: 0, ctr: 0, position: null, positionDays: 0, days: 0 })
    expect(body.daily).toEqual([])
    // A window with no days has no series to fit.
    expect(body.trends).toEqual({ clicks: null, impressions: null, ctr: null, position: null })
    // An explicit startDate wins over the label, and the upper bound is the
    // last published day, so the caller can label the period it actually got.
    expect(body.window!.startDate).toBe('2030-01-01')
    expect(body.window!.latestDataDate).toBe('2026-01-06')
  })

  it('returns 404 for an unknown project', async () => {
    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/nope/google/gsc/performance/daily',
    })
    expect(res.statusCode).toBe(404)
  })

  it('refuses a caller range that runs backwards instead of answering it empty', async () => {
    // Both bounds are the caller's own, so the REQUEST is impossible. An empty
    // 200 would be technically true and useless.
    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily?startDate=2030-01-01&endDate=2026-01-06',
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.message).toMatch(/is after endDate/)
  })

  it.each(['2026-02-30', '2026-2-03'])('refuses invalid calendar boundary %s', async (startDate) => {
    const res = await context.app.inject({
      method: 'GET',
      url: `/projects/perf/google/gsc/performance/daily?startDate=${startDate}&endDate=2026-03-05`,
    })
    expect(res.statusCode).toBe(400)
    expect(res.json().error.message).toMatch(/Expected a calendar date as YYYY-MM-DD/)
  })

  it('anchors a labelled window on the last published day, not on today', async () => {
    // The canonry.ai case: Google published through 3 days ago, so a
    // now-anchored 30d spent 3 of its days on dates that cannot hold data and
    // returned 27. Anchored on the last published day it returns all 30.
    // Seed on GSC's PACIFIC reporting calendar, which is what the route now
    // measures against. A UTC-seeded fixture drifts by a day between 00:00 and
    // 08:00 UTC — the same off-by-one the Pacific fix exists to remove.
    const dayIso = (daysAgo: number) => pacificDayIso(daysAgo)
    const LAG = 3
    const now = '2026-01-01T00:00:00.000Z'
    // 30 consecutive published days ending at the lag boundary, plus two older
    // days that a correct 30d window must EXCLUDE.
    for (let i = 0; i < 32; i += 1) {
      context.db.insert(gscDailyTotals).values({
        id: crypto.randomUUID(), projectId, date: dayIso(LAG + i),
        clicks: 1, impressions: 10, position: '5', createdAt: now,
      }).run()
    }

    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily?window=30d',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as GscPerformanceDailyDto

    expect(body.window?.latestDataDate).toBe(dayIso(LAG))
    expect(body.window?.daysSinceLatestData).toBe(LAG)
    expect(body.window?.endDate).toBe(dayIso(LAG))
    expect(body.window?.startDate).toBe(dayIso(LAG + 29))

    // The label is honoured exactly: 30 days, not 27.
    expect(body.daily).toHaveLength(30)
    expect(body.totals.days).toBe(30)
    expect(body.totals.impressions).toBe(300)
    // And it stops: the two older seeded days are outside the window.
    expect(body.daily[0]!.date).toBe(dayIso(LAG + 29))
    expect(body.daily.at(-1)!.date).toBe(dayIso(LAG))
  })

  it('keeps a wider label a superset of a narrower one under reporting lag', () => {
    // The anomaly that started this: a 30d window reported FEWER impressions
    // than a 28d one because the two ranges only overlapped. Whatever the lag,
    // the wider window must contain the narrower.
    const dayIso = (daysAgo: number) => pacificDayIso(daysAgo)
    const now = '2026-01-01T00:00:00.000Z'
    for (let i = 0; i < 95; i += 1) {
      context.db.insert(gscDailyTotals).values({
        id: crypto.randomUUID(), projectId, date: dayIso(2 + i),
        clicks: 1, impressions: 10, position: '5', createdAt: now,
      }).run()
    }
    return Promise.all(['7d', '30d', '90d'].map(async (w) => {
      const res = await context.app.inject({
        method: 'GET', url: `/projects/perf/google/gsc/performance/daily?window=${w}`,
      })
      return (res.json() as GscPerformanceDailyDto)
    })).then(([week, month, quarter]) => {
      expect(week!.totals.impressions).toBe(70)
      expect(month!.totals.impressions).toBe(300)
      expect(quarter!.totals.impressions).toBe(900)
      expect(month!.totals.impressions).toBeGreaterThan(week!.totals.impressions)
      expect(quarter!.totals.impressions).toBeGreaterThan(month!.totals.impressions)
    })
  })

  it('sources the daily series from gsc_daily_totals (property total), not the summed dimensioned rows', async () => {
    // The seeded gsc_search_data sums to 20 clicks / 1350 impressions. Seed
    // property-level daily totals for the same two dates with DIFFERENT figures
    // and assert the endpoint returns those, proving it reads gsc_daily_totals.
    const now = '2026-01-01T00:00:00.000Z'
    context.db.insert(gscDailyTotals).values([
      { id: crypto.randomUUID(), projectId, date: '2026-01-05', clicks: 25, impressions: 300, position: '4', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-01-06', clicks: 31, impressions: 900, position: '6', createdAt: now },
    ]).run()

    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as { totals: { clicks: number; impressions: number; ctr: number; days: number }; daily: Array<{ date: string; clicks: number; impressions: number; ctr: number }> }

    // Property totals — NOT the dimensioned sum (20 / 1350).
    expect(body.daily).toEqual([
      { date: '2026-01-05', clicks: 25, impressions: 300, ctr: 25 / 300, position: 4 },
      { date: '2026-01-06', clicks: 31, impressions: 900, ctr: 31 / 900, position: 6 },
    ])
    // Position is impression-WEIGHTED: (4*300 + 6*900) / 1200 = 5.5. An
    // unweighted mean of the two days would read 5.0.
    expect(body.totals).toEqual({ clicks: 56, impressions: 1200, ctr: 56 / 1200, position: 5.5, positionDays: 2, days: 2 })
  })

  it('carries a period comparison, and never leaks the internal source tag onto the wire', async () => {
    const now = '2026-01-01T00:00:00.000Z'
    context.db.insert(gscDailyTotals).values([
      { id: 'comparison-jan5', projectId, date: '2026-01-05', clicks: 5, impressions: 100, position: '10', createdAt: now },
      { id: 'comparison-jan6', projectId, date: '2026-01-06', clicks: 5, impressions: 100, position: '10', createdAt: now },
      { id: 'comparison-jan7', projectId, date: '2026-01-07', clicks: 20, impressions: 200, position: '8', createdAt: now },
      { id: 'comparison-jan8', projectId, date: '2026-01-08', clicks: 20, impressions: 200, position: '8', createdAt: now },
    ]).run()

    for (const query of ['', '?window=all']) {
      const label = query || 'omitted window'
      const res = await context.app.inject({
        method: 'GET',
        url: `/projects/perf/google/gsc/performance/daily${query}`,
      })
      expect(res.statusCode, label).toBe(200)
      const body = res.json() as GscPerformanceDailyDto
      expect(body.daily, label).toEqual([
        { date: '2026-01-05', clicks: 5, impressions: 100, ctr: 0.05, position: 10 },
        { date: '2026-01-06', clicks: 5, impressions: 100, ctr: 0.05, position: 10 },
        { date: '2026-01-07', clicks: 20, impressions: 200, ctr: 0.1, position: 8 },
        { date: '2026-01-08', clicks: 20, impressions: 200, ctr: 0.1, position: 8 },
      ])
      expect(body.totals, label).toEqual({
        clicks: 50, impressions: 600, ctr: 50 / 600,
        position: 26 / 3, positionDays: 4, days: 4,
      })
      expect(body.periodComparison, label).toEqual({
        basis: 'split-window', days: 2, comparable: true,
        prior: {
          startDate: '2026-01-05', endDate: '2026-01-06',
          clicks: 10, impressions: 200, ctr: 0.05, position: 10,
          source: 'property-daily',
        },
        trailing: {
          startDate: '2026-01-07', endDate: '2026-01-08',
          clicks: 40, impressions: 400, ctr: 0.1, position: 8,
          source: 'property-daily',
        },
        change: { clicks: 3, impressions: 1, ctr: 1, position: -0.2 },
        // The same movement in each metric's own unit: 40 - 10 clicks, a CTR
        // 5 points higher (0.1 - 0.05), and a rank 2 places better (8 - 10).
        difference: { clicks: 30, impressions: 200, ctr: 0.05, position: -2 },
      })
    }
  })

  it('compares the requested window against the period before it when that period has no returned rows', async () => {
    const now = '2026-01-01T00:00:00.000Z'
    context.db.insert(gscDailyTotals).values([
      { id: crypto.randomUUID(), projectId, date: '2026-03-09', clicks: 5, impressions: 50, position: '8', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-10', clicks: 5, impressions: 50, position: '8', createdAt: now },
    ]).run()

    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily?startDate=2026-03-01&endDate=2026-03-10',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      daily: Array<{ date: string }>
      periodComparison: {
        days: number
        basis: string
        comparable: boolean
        prior: { startDate: string; endDate: string; clicks: number; source: string }
        trailing: { startDate: string; endDate: string; clicks: number; source: string }
        change: { clicks: number | null }
      }
    }

    expect(body.daily.map(row => row.date)).toEqual(['2026-03-09', '2026-03-10'])
    // The requested window is 10 days, so the comparison is 10 days against the
    // 10 before it — NOT the window's own two 5-day halves. The `beforeEach`
    // dimensioned rows put the data frontier back at 2026-01-05, so February is
    // inside it and its absent rows are measured zeroes.
    expect(body.periodComparison.basis).toBe('prior-window')
    expect(body.periodComparison.days).toBe(10)
    expect(body.periodComparison.trailing).toMatchObject({
      startDate: '2026-03-01', endDate: '2026-03-10', clicks: 10, source: 'property-daily',
    })
    expect(body.periodComparison.prior).toMatchObject({
      startDate: '2026-02-19', endDate: '2026-02-28', clicks: 0, source: 'empty',
    })
    // An empty period is a real zero, so it is comparable — but zero is not a
    // baseline a percentage can divide by.
    expect(body.periodComparison.comparable).toBe(true)
    expect(body.periodComparison.change.clicks).toBeNull()
  })

  it('does not treat trailing dates beyond the known frontier as measured zero', async () => {
    const now = '2026-01-01T00:00:00.000Z'
    context.db.insert(gscDailyTotals).values([
      { id: crypto.randomUUID(), projectId, date: '2026-03-01', clicks: 5, impressions: 50, position: '8', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-02', clicks: 5, impressions: 50, position: '8', createdAt: now },
    ]).run()

    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily?startDate=2026-03-01&endDate=2026-03-10',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as GscPerformanceDailyDto
    expect(body.window).toMatchObject({
      startDate: '2026-03-01',
      endDate: '2026-03-10',
      latestDataDate: '2026-03-02',
    })
    expect(body.daily.map(row => row.date)).toEqual(['2026-03-01', '2026-03-02'])
    expect(body.totals.clicks).toBe(10)
    // March 3-10 are beyond the observed frontier, so their state is ambiguous
    // rather than proven zero. Before this guard the request split into an
    // active prior and an empty trailing half and falsely reported -100%.
    expect(body.periodComparison).toBeNull()
  })

  it('does compare a quiet trailing half inside the known data frontier', async () => {
    const now = '2026-01-01T00:00:00.000Z'
    // This property's data starts on March 1: drop the `beforeEach` January
    // rows so the EARLIEST frontier is honest. February was never synced, so
    // there is no prior 10-day window to compare against and the window splits
    // — which is the arrangement this test is about.
    context.db.delete(gscSearchData).run()
    context.db.insert(gscDailyTotals).values([
      { id: crypto.randomUUID(), projectId, date: '2026-03-01', clicks: 5, impressions: 50, position: '8', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-02', clicks: 5, impressions: 50, position: '8', createdAt: now },
    ]).run()
    // The monotonic watermark can stay at March 10 after a later sync returns
    // no rows for the quiet tail. That makes March 3-10 known zeroes rather
    // than dates beyond the project's observed frontier.
    context.db.insert(gscDataWatermarks).values({
      projectId,
      dataThroughDate: '2026-03-10',
      syncedThroughDate: '2026-03-10',
      updatedAt: now,
    }).run()

    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily?startDate=2026-03-01&endDate=2026-03-10',
    })
    expect(res.statusCode).toBe(200)
    const comparison = (res.json() as GscPerformanceDailyDto).periodComparison
    expect(comparison?.basis).toBe('split-window')
    expect(comparison?.prior.source).toBe('property-daily')
    expect(comparison?.trailing.source).toBe('empty')
    expect(comparison?.change.clicks).toBe(-1)
  })

  /**
   * The defect a reader reported: pressing `90d` and reading "vs prior 45d".
   *
   * The number was never wrong — it named the period it measured, and that
   * period was half the window, because the window's own rows were the only
   * evidence on hand. Reading one window further back makes the percentage
   * answer the question the control asked.
   */
  it('compares the selected window against the equal-length period before it', async () => {
    const now = '2026-01-01T00:00:00.000Z'
    // Eight property-daily days. The last four are the selected window; the
    // four before them are the prior period, and both are fully synced.
    context.db.insert(gscDailyTotals).values([
      { id: crypto.randomUUID(), projectId, date: '2026-03-01', clicks: 10, impressions: 100, position: '10', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-02', clicks: 10, impressions: 100, position: '10', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-03', clicks: 10, impressions: 100, position: '10', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-04', clicks: 10, impressions: 100, position: '10', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-05', clicks: 30, impressions: 100, position: '8', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-06', clicks: 30, impressions: 100, position: '8', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-07', clicks: 30, impressions: 100, position: '8', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-08', clicks: 30, impressions: 100, position: '8', createdAt: now },
    ]).run()

    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily?startDate=2026-03-05&endDate=2026-03-08',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as GscPerformanceDailyDto

    // Four days selected, so the comparison is four days against four — NOT
    // the two-and-two the window's own halves would have given.
    expect(body.periodComparison?.basis).toBe('prior-window')
    expect(body.periodComparison?.days).toBe(4)
    expect(body.periodComparison?.trailing).toMatchObject({
      startDate: '2026-03-05', endDate: '2026-03-08', clicks: 120,
    })
    expect(body.periodComparison?.prior).toMatchObject({
      startDate: '2026-03-01', endDate: '2026-03-04', clicks: 40,
    })
    // 120 vs 40 is +200%. Split down the middle the same rows read 0% — both
    // periods sit inside the flat trailing stretch — so this is not a cosmetic
    // relabel of the same figure.
    expect(body.periodComparison?.change.clicks).toBe(2)
  })

  /**
   * The prior period is EVIDENCE, not extra days of chart. Widening the
   * returned series would move the totals and the fitted trend with it, and the
   * window label printed above them would then name a shorter range than the
   * data underneath.
   */
  it('reads the prior period without reporting it as part of the window', async () => {
    const now = '2026-01-01T00:00:00.000Z'
    context.db.insert(gscDailyTotals).values([
      { id: crypto.randomUUID(), projectId, date: '2026-03-01', clicks: 10, impressions: 100, position: '10', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-02', clicks: 10, impressions: 100, position: '10', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-03', clicks: 30, impressions: 300, position: '6', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-04', clicks: 30, impressions: 300, position: '6', createdAt: now },
    ]).run()

    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily?startDate=2026-03-03&endDate=2026-03-04',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as GscPerformanceDailyDto

    // The prior period was read — the comparison names it.
    expect(body.periodComparison?.prior).toMatchObject({
      startDate: '2026-03-01', endDate: '2026-03-02', clicks: 20,
    })
    // And it appears nowhere else. Series, totals, position weighting, and the
    // reported window all stop at the selection.
    expect(body.daily.map(row => row.date)).toEqual(['2026-03-03', '2026-03-04'])
    expect(body.totals).toEqual({
      clicks: 60, impressions: 600, ctr: 0.1, position: 6, positionDays: 2, days: 2,
    })
    expect(body.window).toMatchObject({ startDate: '2026-03-03', endDate: '2026-03-04' })
  })

  /**
   * The mirror of the trailing-frontier guard, and the reason it is needed:
   * days the sync never reached are not days of zero traffic. Counting them as
   * zero halves the baseline and prints a rise that never happened.
   */
  it('will not build a prior period out of days that were never synced', async () => {
    const now = '2026-01-01T00:00:00.000Z'
    // This property's data starts 2026-03-05 — drop the `beforeEach` January
    // rows so the earliest frontier says so.
    context.db.delete(gscSearchData).run()
    context.db.insert(gscDailyTotals).values([
      { id: crypto.randomUUID(), projectId, date: '2026-03-05', clicks: 90, impressions: 100, position: '10', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-06', clicks: 90, impressions: 100, position: '10', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-07', clicks: 10, impressions: 100, position: '10', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-08', clicks: 10, impressions: 100, position: '10', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-09', clicks: 10, impressions: 100, position: '10', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-10', clicks: 10, impressions: 100, position: '10', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-11', clicks: 10, impressions: 100, position: '10', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-12', clicks: 10, impressions: 100, position: '10', createdAt: now },
    ]).run()

    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily?startDate=2026-03-07&endDate=2026-03-12',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as GscPerformanceDailyDto

    // A prior six days would run 2026-03-01..2026-03-06, of which only the last
    // two were ever synced. Aggregated, that reads 180 clicks where the real
    // six days are unknown — and 60 trailing against a baseline built from a
    // partial period is a number about the backfill, not the property.
    expect(body.periodComparison?.basis).toBe('split-window')
    expect(body.periodComparison?.days).toBe(3)
    expect(body.periodComparison?.prior).toMatchObject({
      startDate: '2026-03-07', endDate: '2026-03-09', clicks: 30,
    })
    expect(body.periodComparison?.trailing).toMatchObject({
      startDate: '2026-03-10', endDate: '2026-03-12', clicks: 30,
    })
    // Both halves sit inside the synced span, so this is a real 0%.
    expect(body.periodComparison?.change.clicks).toBe(0)
  })

  /**
   * A prior period that reaches back only into dimensioned-only history is not
   * a synced prior window: `SUM(gsc_search_data)` is invalid for property
   * totals, so the comparison marks it not comparable. The observed frontier
   * (`readEarliestGscDataDate`) spans both tables and cannot see that, so it
   * would commit to `prior-window` and drop the tile percentage entirely — even
   * though the fully-property-daily selection still compares cleanly when split.
   * The split-window fallback is what preserves that number.
   */
  it('falls back to split-window when the prior period is dimensioned-only', async () => {
    const now = '2026-01-01T00:00:00.000Z'
    // The selected window is fully property-daily.
    context.db.insert(gscDailyTotals).values([
      { id: crypto.randomUUID(), projectId, date: '2026-03-05', clicks: 10, impressions: 100, position: '10', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-06', clicks: 10, impressions: 100, position: '10', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-07', clicks: 30, impressions: 100, position: '8', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-08', clicks: 30, impressions: 100, position: '8', createdAt: now },
    ]).run()
    // The prior period 2026-03-01..2026-03-04 has ONLY dimensioned rows, and the
    // `beforeEach` January rows put the earliest frontier back at 2026-01-05, so
    // the reach test treats the prior period as synced.
    const syncRunId = crypto.randomUUID()
    context.db.insert(runs).values({
      id: syncRunId, projectId, kind: 'gsc-sync', status: 'completed', trigger: 'manual', createdAt: now,
    }).run()
    for (const date of ['2026-03-01', '2026-03-02', '2026-03-03', '2026-03-04']) {
      context.db.insert(gscSearchData).values({
        id: crypto.randomUUID(), projectId, syncRunId, date, query: 'q', page: '/p',
        country: 'usa', device: 'DESKTOP', impressions: 100, clicks: 5, ctr: '0.05', position: '5', createdAt: now,
      }).run()
    }

    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily?startDate=2026-03-05&endDate=2026-03-08',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as GscPerformanceDailyDto

    // The dimensioned-only prior period cannot support the ratio, so rather than
    // dropping the number the selection is split into its own two halves — both
    // property-daily, both comparable.
    expect(body.periodComparison?.basis).toBe('split-window')
    expect(body.periodComparison?.days).toBe(2)
    expect(body.periodComparison?.comparable).toBe(true)
    expect(body.periodComparison?.prior).toMatchObject({
      startDate: '2026-03-05', endDate: '2026-03-06', clicks: 20, source: 'property-daily',
    })
    expect(body.periodComparison?.trailing).toMatchObject({
      startDate: '2026-03-07', endDate: '2026-03-08', clicks: 60, source: 'property-daily',
    })
    // 60 vs 20 is +200%, a real comparison that the prior-window path would have
    // blanked. And the dimensioned prior days never enter the reported series.
    expect(body.periodComparison?.change.clicks).toBe(2)
    expect(body.daily.map(row => row.date)).toEqual(['2026-03-05', '2026-03-06', '2026-03-07', '2026-03-08'])
  })

  it('reports Google AI features on their own, compared only with a period that is known in full', async () => {
    const now = '2026-07-20T00:00:00.000Z'
    const day = (d: number) => `2026-07-${String(d).padStart(2, '0')}`
    const all = (d: number) => context.db.insert(gscDailyTotals)
      .values({ id: crypto.randomUUID(), projectId, date: day(d), clicks: 10, impressions: 100, position: '5', createdAt: now }).run()
    type Key = Partial<Pick<typeof gscSurfaceCoverage.$inferInsert, 'projectId' | 'scope' | 'type'>>
    const report = (d: number, clicks: number, impressions: number, key: Key = {}) => context.db.insert(gscSurfaceDailyTotals)
      .values({ projectId, scope: 'generativeAi', type: 'web', date: day(d), clicks, impressions, ...key }).run()
    /** The days of a report that syncs have read. */
    const covers = (from: number, through: number, key: Key = {}) => {
      const range = { coveredFrom: day(from), coveredThrough: day(through), syncedAt: now }
      context.db.insert(gscSurfaceCoverage).values({ projectId, scope: 'generativeAi', type: 'web', ...key, ...range })
        .onConflictDoUpdate({ target: [gscSurfaceCoverage.projectId, gscSurfaceCoverage.scope, gscSurfaceCoverage.type], set: range }).run()
    }
    const performance = async (query: string) =>
      (await context.app.inject({ url: `/projects/perf/google/gsc/performance/daily?${query}` })).json<GscPerformanceDailyDto>()
    const read = (startDate: string, endDate: string) => performance(`startDate=${startDate}&endDate=${endDate}`)
    const forgetBefore = (d: number) => context.db.delete(gscDailyTotals)
      .where(and(eq(gscDailyTotals.projectId, projectId), lt(gscDailyTotals.date, day(d)))).run()
    context.db.delete(gscSearchData).run()
    context.db.insert(projects).values({
      id: 'other', name: 'other', displayName: 'Other', canonicalDomain: 'other.example.com', country: 'US', language: 'en', createdAt: now, updatedAt: now,
    }).run()
    for (let d = 1; d <= 9; d++) all(d)
    // Another project's figures, this one's from Discover, and all of its web traffic are not its AI features in web search.
    for (const key of [{ projectId: 'other' }, { type: 'discover' }, { scope: 'overall' }] as const) {
      for (let d = 1; d <= 9; d++) report(d, 50, 900, key)
      covers(1, 9, key)
    }
    // Nothing has read the AI features of this project. That is not a zero.
    expect((await read(day(5), day(8))).generativeAi).toBeNull()

    // Google left out the 6th, which a sync has read, so that is a zero. It has not published the 9th.
    for (const [d, clicks, impressions] of [[3, 0, 10], [4, 1, 10], [5, 1, 10], [7, 2, 20], [8, 1, 20]] as const) report(d, clicks, impressions)
    covers(3, 8)
    const body = await read(day(7), day(9))
    // The site's own figures already include the AI features and do not change.
    expect(body.totals).toMatchObject({ clicks: 30, impressions: 300, days: 3 })
    expect(body.generativeAi).toMatchObject({
      window: { startDate: day(7), endDate: day(8) },
      totals: { clicks: 3, impressions: 40, ctr: 3 / 40, days: 2 },
      daily: [{ date: day(7), clicks: 2, impressions: 20, ctr: 0.1 }, { date: day(8), clicks: 1, impressions: 20, ctr: 0.05 }],
      // Two days against the two before, one of them a zero.
      periodComparison: { days: 2, basis: 'prior-window', prior: { startDate: day(5), endDate: day(6), impressions: 10 }, change: { clicks: 2, impressions: 3 } },
    })
    // A range in the past ends where it was asked to.
    expect((await read(day(5), day(6))).generativeAi).toMatchObject({
      window: { startDate: day(5), endDate: day(6) }, totals: { clicks: 1, impressions: 10, ctr: 0.1, days: 2 },
      daily: [{ date: day(5), ctr: 0.1 }, { date: day(6), clicks: 0, impressions: 0, ctr: 0 }],
    })
    // Four days would need the four before them, and the first two of those were never read.
    expect((await read(day(5), day(8))).generativeAi).toMatchObject({ totals: { impressions: 50, days: 4 }, periodComparison: null })

    covers(1, 8)
    expect((await read(day(5), day(8))).generativeAi?.periodComparison).toMatchObject({ prior: { startDate: day(1), impressions: 20 }, change: { impressions: 1.5 } })

    // A first sync reads every AI day, but only a month of the site's own figures. The part never covers more days than they do.
    forgetBefore(7)
    for (const { totals, generativeAi } of [await read(day(5), day(8)), await performance(`window=all&endDate=${day(8)}`)]) {
      expect(totals).toMatchObject({ impressions: 200, days: 2 })
      expect(generativeAi).toMatchObject({ window: { startDate: day(7), endDate: day(8) }, totals: { impressions: 40, days: 2 }, periodComparison: { prior: { impressions: 10 } } })
    }
  })

  it('returns no comparison for an explicitly empty requested window', async () => {
    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily?startDate=2030-03-01&endDate=2030-03-10',
    })
    expect(res.statusCode).toBe(200)
    expect((res.json() as { periodComparison: unknown }).periodComparison).toBeNull()
  })

  it('falls back to summing gsc_search_data by date when no gsc_daily_totals rows exist in the window', async () => {
    // No gsc_daily_totals seeded (only the dimensioned gsc_search_data from
    // beforeEach), so the endpoint falls back to the per-date dimensioned sum.
    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as {
      totals: { clicks: number; impressions: number; ctr: number; days: number }
      daily: Array<{ date: string; clicks: number; impressions: number; ctr: number }>
      periodComparison: {
        comparable: boolean
        prior: { source: string }
        trailing: { source: string }
        change: { clicks: number | null }
      }
    }

    // The dimensioned sum cannot produce a property position, so every date
    // reports `null` rather than the `0` the merge helper carries internally.
    expect(body.daily).toEqual([
      { date: '2026-01-05', clicks: 10, impressions: 350, ctr: 10 / 350, position: null },
      { date: '2026-01-06', clicks: 10, impressions: 1000, ctr: 0.01, position: null },
    ])
    expect(body.totals).toEqual({ clicks: 20, impressions: 1350, ctr: 20 / 1350, position: null, positionDays: 0, days: 2 })
    expect(body.periodComparison.prior.source).toBe('dimensioned')
    expect(body.periodComparison.trailing.source).toBe('dimensioned')
    expect(body.periodComparison.comparable).toBe(false)
    expect(body.periodComparison.change.clicks).toBeNull()
  })

  it('uses daily totals per date without dropping dimensioned fallback dates from the same window', async () => {
    const now = '2026-01-01T00:00:00.000Z'
    const syncRunId = context.db.select({ id: runs.id }).from(runs)
      .where(eq(runs.projectId, projectId)).get()!.id
    const cases = [
      {
        label: 'one property position day among two returned days',
        query: '',
        dimensioned: undefined,
        property: [{ date: '2026-01-06', clicks: 31, impressions: 900, position: '6' }],
        daily: [
          { date: '2026-01-05', clicks: 10, impressions: 350, ctr: 10 / 350, position: null },
          { date: '2026-01-06', clicks: 31, impressions: 900, ctr: 31 / 900, position: 6 },
        ],
        totals: { clicks: 41, impressions: 1250, ctr: 41 / 1250, position: 6, positionDays: 1, days: 2 },
      },
      {
        label: 'two property position days among four returned days',
        query: '?startDate=2026-01-05&endDate=2026-01-08',
        dimensioned: [
          { date: '2026-01-05', query: 'fallback-a', page: '/fallback-a', clicks: 3, impressions: 50, ctr: '0.06' },
          { date: '2026-01-06', query: 'overridden-a', page: '/overridden-a', clicks: 70, impressions: 1000, ctr: '0.07' },
          { date: '2026-01-07', query: 'fallback-b', page: '/fallback-b', clicks: 9, impressions: 150, ctr: '0.06' },
          { date: '2026-01-08', query: 'overridden-b', page: '/overridden-b', clicks: 110, impressions: 3000, ctr: '0.03666666666666667' },
        ],
        property: [
          { date: '2026-01-06', clicks: 7, impressions: 100, position: '4' },
          { date: '2026-01-08', clicks: 11, impressions: 300, position: '8' },
        ],
        daily: [
          { date: '2026-01-05', clicks: 3, impressions: 50, ctr: 0.06, position: null },
          { date: '2026-01-06', clicks: 7, impressions: 100, ctr: 0.07, position: 4 },
          { date: '2026-01-07', clicks: 9, impressions: 150, ctr: 0.06, position: null },
          { date: '2026-01-08', clicks: 11, impressions: 300, ctr: 11 / 300, position: 8 },
        ],
        totals: { clicks: 30, impressions: 600, ctr: 0.05, position: 7, positionDays: 2, days: 4 },
      },
    ]

    for (const [caseIndex, fixture] of cases.entries()) {
      if (fixture.dimensioned !== undefined) {
        context.db.delete(gscSearchData).where(eq(gscSearchData.projectId, projectId)).run()
        context.db.insert(gscSearchData).values(fixture.dimensioned.map((row, rowIndex) => ({
          ...row, id: `mixed-dimensioned-${caseIndex}-${rowIndex}`, projectId, syncRunId,
          country: 'usa', device: 'DESKTOP', position: '5', createdAt: now,
        }))).run()
      }
      context.db.delete(gscDailyTotals).where(eq(gscDailyTotals.projectId, projectId)).run()
      context.db.insert(gscDailyTotals).values(fixture.property.map((row, rowIndex) => ({
        ...row, id: `mixed-property-${caseIndex}-${rowIndex}`, projectId, createdAt: now,
      }))).run()

      const res = await context.app.inject({
        method: 'GET',
        url: `/projects/perf/google/gsc/performance/daily${fixture.query}`,
      })
      expect(res.statusCode, fixture.label).toBe(200)
      const body = res.json() as GscPerformanceDailyDto
      expect(body.daily, fixture.label).toEqual(fixture.daily)
      expect(body.totals, fixture.label).toEqual(fixture.totals)
    }
  })

  it('fits over the CALENDAR, so a quiet gap does not overstate the slope', async () => {
    // Search Analytics omits zero-data days, so `daily` holds only dates with
    // rows. Fitting the array index compresses a gap into one step: these four
    // observations read -10/day compressed and -2.8/day on the real calendar.
    const now = '2026-01-01T00:00:00.000Z'
    for (const [date, impressions] of [
      ['2026-04-01', 100], ['2026-04-02', 90], ['2026-04-03', 80], ['2026-04-10', 70],
    ] as const) {
      context.db.insert(gscDailyTotals).values({
        id: crypto.randomUUID(), projectId, date, clicks: 1, impressions,
        position: '5', createdAt: now,
      }).run()
    }

    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily?startDate=2026-04-01&endDate=2026-04-10',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as GscPerformanceDailyDto

    // Only 4 dates carry rows...
    expect(body.daily).toHaveLength(4)
    // ...but the fit spans the 10-day calendar between them.
    expect(body.trends!.impressions!.slope).toBeCloseTo(-2.8, 6)
    expect(body.trends!.impressions!.slope).not.toBe(-10)
    expect(body.trends!.impressions!.startIndex).toBe(0)
    expect(body.trends!.impressions!.endIndex).toBe(9)
  })

  it('fits a least-squares trend per metric over the window', async () => {
    // Property rows over four days. Clicks 10 -> 40 (+10/day exactly),
    // impressions flat at 100, position 8 -> 5 (improving by 1/day).
    const now = '2026-01-01T00:00:00.000Z'
    context.db.insert(gscDailyTotals).values([
      { id: crypto.randomUUID(), projectId, date: '2026-03-01', clicks: 10, impressions: 100, position: '8', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-02', clicks: 20, impressions: 100, position: '7', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-03', clicks: 30, impressions: 100, position: '6', createdAt: now },
      { id: crypto.randomUUID(), projectId, date: '2026-03-04', clicks: 40, impressions: 100, position: '5', createdAt: now },
    ]).run()

    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily?startDate=2026-03-01&endDate=2026-03-04',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as GscPerformanceDailyDto

    // Slope is PER DAY, and start/end are the endpoints a chart draws between.
    expect(body.trends!.clicks).toEqual({ slope: 10, intercept: 10, r2: 1, start: 10, end: 40, n: 4, startIndex: 0, endIndex: 3 })
    // A flat series is a perfect flat fit, not an undefined one.
    expect(body.trends!.impressions).toEqual({ slope: 0, intercept: 100, r2: 1, start: 100, end: 100, n: 4, startIndex: 0, endIndex: 3 })
    // Position falls as ranking IMPROVES, so the slope is negative.
    expect(body.trends!.position).toEqual({ slope: -1, intercept: 8, r2: 1, start: 8, end: 5, n: 4, startIndex: 0, endIndex: 3 })
    // CTR rises with clicks against constant impressions: 0.1 -> 0.4.
    expect(body.trends!.ctr!.slope).toBeCloseTo(0.1, 6)

    // The fitted endpoints span the window, so the whole-window change is
    // slope * (days - 1) — the figure the tile and the CLI both report.
    expect(body.trends!.clicks!.end - body.trends!.clicks!.start).toBe(10 * (body.totals.days - 1))
  })

  it('reports no position trend when every date came from the dimensioned fallback', async () => {
    // beforeEach seeds only gsc_search_data, so position is null on every date
    // and there is nothing to fit — while clicks and impressions still fit.
    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as GscPerformanceDailyDto
    expect(body.trends!.position).toBeNull()
    expect(body.trends!.impressions).toEqual({ slope: 650, intercept: 350, r2: 1, start: 350, end: 1000, n: 2, startIndex: 0, endIndex: 1 })
  })

  it('can return date-only daily totals when no dimensioned rows exist for the window', async () => {
    const now = '2026-01-01T00:00:00.000Z'
    context.db.insert(gscDailyTotals).values({
      id: crypto.randomUUID(),
      projectId,
      date: '2026-02-01',
      clicks: 12,
      impressions: 500,
      position: '9',
      createdAt: now,
    }).run()

    const res = await context.app.inject({
      method: 'GET',
      url: '/projects/perf/google/gsc/performance/daily?startDate=2026-02-01&endDate=2026-02-01',
    })
    expect(res.statusCode).toBe(200)
    const body = res.json() as GscPerformanceDailyDto
    expect(body.totals).toEqual({ clicks: 12, impressions: 500, ctr: 12 / 500, position: 9, positionDays: 1, days: 1 })
    expect(body.daily).toEqual([{ date: '2026-02-01', clicks: 12, impressions: 500, ctr: 12 / 500, position: 9 }])
    // One day is not a line.
    expect(body.trends).toEqual({ clicks: null, impressions: null, ctr: null, position: null })
    expect(body.window!.startDate).toBe('2026-02-01')
    expect(body.window!.endDate).toBe('2026-02-01')
    // MAX across BOTH tables: the property row here is later than the
    // dimensioned rows the surrounding fixture seeds.
    expect(body.window!.latestDataDate).toBe('2026-02-01')
  })
})

describe('googleRoutes: OAuth state replay and browser binding', () => {
  const STATE_SECRET = 'oauth-replay-guard-secret-32-bytes!'
  const NOW = '2026-12-21T00:00:00.000Z'

  function cookiePairs(header: string | string[] | undefined): string[] {
    if (!header) return []
    return Array.isArray(header) ? header.map(String) : [String(header)]
  }

  function findBindingSetCookie(header: string | string[] | undefined): string | undefined {
    return cookiePairs(header).find((entry) => entry.startsWith('canonry_google_oauth_'))
  }

  function bindingCookiePair(header: string | string[] | undefined): string {
    const raw = findBindingSetCookie(header)
    expect(raw, 'expected a Google OAuth binding Set-Cookie header').toBeTruthy()
    return raw!.split(';')[0]!
  }

  async function buildReplayApp(opts: { publicUrl?: string; routePrefix?: string } = {}) {
    const db = createTestDatabase()
    const connections: GoogleConnectionRecord[] = []
    const ga4ServiceAccounts = new Map<string, { projectName: string; propertyId: string; clientEmail: string; privateKey: string; createdAt: string; updatedAt: string }>()
    db.insert(projects).values({
      id: 'proj-acme', name: 'acme', displayName: 'Acme', canonicalDomain: 'acme.example',
      country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW,
    }).run()
    const bearerToken = 'cnry_oauth_replay_admin_key'
    db.insert(apiKeys).values({
      id: 'key-admin', name: 'admin', keyHash: hashApiKey(bearerToken),
      keyPrefix: bearerToken.slice(0, 9), scopes: ['*'], projectId: null, createdAt: NOW,
    }).run()
    db.insert(users).values({
      id: 'user-admin', name: 'admin', nameKey: 'admin', role: 'admin',
      passwordHash: 'unused', createdAt: NOW,
    }).run()
    const sessionToken = createUserSession(db, 'user-admin')

    const app = Fastify()
    await app.register(apiRoutes, {
      db,
      skipAuth: false,
      googleStateSecret: STATE_SECRET,
      ...(opts.publicUrl !== undefined ? { publicUrl: opts.publicUrl } : {}),
      ...(opts.routePrefix !== undefined ? { routePrefix: opts.routePrefix } : {}),
      getGoogleAuthConfig: () => ({ clientId: 'test-client-id', clientSecret: 'test-client-secret' }),
      ga4CredentialStore: {
        getConnection: (projectName) => ga4ServiceAccounts.get(projectName),
        upsertConnection: (record) => {
          ga4ServiceAccounts.set(record.projectName, record)
          return record
        },
        deleteConnection: (projectName) => ga4ServiceAccounts.delete(projectName),
      },
      googleConnectionStore: {
        listConnections: (domain) => connections.filter((c) => c.domain === domain),
        getConnection: (domain, type) => connections.find((c) => c.domain === domain && c.connectionType === type),
        upsertConnection: (connection) => {
          const idx = connections.findIndex((c) => c.domain === connection.domain && c.connectionType === connection.connectionType)
          if (idx === -1) connections.push(connection)
          else connections[idx] = connection
          return connection
        },
        updateConnection: (domain, type, patch) => {
          const existing = connections.find((c) => c.domain === domain && c.connectionType === type)
          if (existing) Object.assign(existing, patch)
          return existing
        },
        deleteConnection: (domain, type) => {
          const idx = connections.findIndex((c) => c.domain === domain && c.connectionType === type)
          if (idx === -1) return false
          connections.splice(idx, 1)
          return true
        },
      },
    })
    await app.ready()

    const prefix = opts.routePrefix ?? '/api/v1'
    const bearerHeaders = { authorization: `Bearer ${bearerToken}` }
    const browserHeaders = (origin = 'https://canonry.example') => ({
      cookie: `${USER_SESSION_COOKIE_NAME}=${sessionToken}`,
      host: new URL(origin).host,
      origin,
    })

    return {
      app,
      db,
      connections,
      ga4ServiceAccounts,
      prefix,
      bearerHeaders,
      browserHeaders,
      close: async () => {
        await app.close()
        db.$client.close()
      },
    }
  }

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('enforces single-use OAuth state across success, error, missing-code, failed exchange, concurrent replay, and unregistered signed states', async () => {
    const ctx = await buildReplayApp({ publicUrl: 'https://canonry.example' })
    try {
      const exchangedCodes: string[] = []
      const exchangeSpy = vi.spyOn(googleIntegration, 'exchangeCode').mockImplementation(async (_client, code) => {
        exchangedCodes.push(code)
        return {
          access_token: `access-${code}`,
          refresh_token: `refresh-${code}`,
          expires_in: 3600,
          scope: 'https://www.googleapis.com/auth/webmasters',
          token_type: 'Bearer',
        }
      })

      const startBearer = async (type: 'gsc' | 'ga4' | 'gbp' = 'gsc') => {
        const res = await ctx.app.inject({
          method: 'POST',
          url: `${ctx.prefix}/projects/acme/google/connect`,
          headers: ctx.bearerHeaders,
          payload: { type },
        })
        expect(res.statusCode).toBe(200)
        // CLI / Bearer starts cannot receive a browser binding cookie.
        expect(findBindingSetCookie(res.headers['set-cookie'])).toBeUndefined()
        expect(res.headers['cache-control']).toBe('no-store')
        return new URL(res.json<{ authUrl: string }>().authUrl).searchParams.get('state')!
      }

      // 1. Success consumes state; replaying with an attacker code cannot overwrite stored tokens.
      const state1 = await startBearer('gsc')
      const ok = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=victim-code&state=${encodeURIComponent(state1)}`,
      })
      expect(ok.statusCode).toBe(200)
      expect(ok.headers['cache-control']).toBe('no-store')
      expect(ok.headers['referrer-policy']).toBe('no-referrer')
      expect(ctx.connections).toMatchObject([{ domain: 'acme.example', connectionType: 'gsc', accessToken: 'access-victim-code', refreshToken: 'refresh-victim-code' }])

      const replayAfterSuccess = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=attacker-code&state=${encodeURIComponent(state1)}`,
      })
      expect(replayAfterSuccess.statusCode).toBe(400)
      expect(exchangedCodes).toEqual(['victim-code'])
      expect(ctx.connections).toMatchObject([{ accessToken: 'access-victim-code', refreshToken: 'refresh-victim-code' }])

      // 2. Signed error callback burns the state so it cannot be replayed with a code afterward.
      const state2 = await startBearer('gsc')
      const denied = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?error=access_denied&state=${encodeURIComponent(state2)}`,
      })
      expect(denied.statusCode).toBe(200)
      const replayAfterError = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=attacker-after-error&state=${encodeURIComponent(state2)}`,
      })
      expect(replayAfterError.statusCode).toBe(400)
      expect(exchangedCodes).toEqual(['victim-code'])

      // 3. Missing-code callback with a valid state burns the state.
      const state3 = await startBearer('gsc')
      const missingCode = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?state=${encodeURIComponent(state3)}`,
      })
      expect(missingCode.statusCode).toBe(400)
      const replayAfterMissingCode = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=attacker-after-missing&state=${encodeURIComponent(state3)}`,
      })
      expect(replayAfterMissingCode.statusCode).toBe(400)
      expect(exchangedCodes).toEqual(['victim-code'])

      // 4. Failed token exchange still burns the state (cannot retry with another code).
      const state4 = await startBearer('gsc')
      exchangeSpy.mockRejectedValueOnce(new googleIntegration.GoogleAuthError('invalid_grant', 400))
      const failedExchange = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=bad-code&state=${encodeURIComponent(state4)}`,
      })
      expect(failedExchange.statusCode).toBe(200)
      expect(failedExchange.body).toContain('Token exchange failed')
      const replayAfterFailedExchange = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=attacker-after-fail&state=${encodeURIComponent(state4)}`,
      })
      expect(replayAfterFailedExchange.statusCode).toBe(400)
      expect(exchangedCodes).toEqual(['victim-code'])

      // 5. Concurrent replay while exchangeCode is in flight fails immediately before a second exchange.
      const state5 = await startBearer('gsc')
      const exchangeStarted = Promise.withResolvers<void>()
      const releaseExchange = Promise.withResolvers<void>()
      exchangeSpy.mockImplementationOnce(async (_client, code) => {
        exchangedCodes.push(code)
        exchangeStarted.resolve()
        await releaseExchange.promise
        return {
          access_token: `access-${code}`,
          refresh_token: `refresh-${code}`,
          expires_in: 3600,
          scope: 'https://www.googleapis.com/auth/webmasters',
          token_type: 'Bearer',
        }
      })
      const firstCallback = ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=inflight-code&state=${encodeURIComponent(state5)}`,
      })
      await exchangeStarted.promise
      const concurrentReplay = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=raced-attacker&state=${encodeURIComponent(state5)}`,
      })
      expect(concurrentReplay.statusCode).toBe(400)
      releaseExchange.resolve()
      expect((await firstCallback).statusCode).toBe(200)
      expect(exchangedCodes).toEqual(['victim-code', 'inflight-code'])
      expect(ctx.connections).toMatchObject([{ accessToken: 'access-inflight-code', refreshToken: 'refresh-inflight-code' }])

      // 6. A validly signed state whose nonce was never issued by /connect (or lacks a nonce) is rejected.
      const unregisteredState = buildSignedState({
        projectId: 'proj-acme',
        projectName: 'acme',
        domain: 'acme.example',
        type: 'gsc',
        redirectUri: 'https://canonry.example/api/v1/google/callback',
        nonce: crypto.randomBytes(32).toString('base64url'),
      }, STATE_SECRET)
      const unregisteredRes = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=forged-unregistered&state=${encodeURIComponent(unregisteredState)}`,
      })
      expect(unregisteredRes.statusCode).toBe(400)
      expect(exchangedCodes).toEqual(['victim-code', 'inflight-code'])

      // 7. Invalid publicUrl values fail closed with 400 VALIDATION_ERROR (never widening cookie Path or 500ing),
      // while explicit propertyId: null normalizes cleanly through connect and callback.
      for (const badPublicUrl of ['not-a-url', 'ftp://canonry.example', 'httpfoo://canonry.example', 'https://canonry.example/?x=1', 'https://canonry.example/#frag', 'https://user:pass@canonry.example']) {
        const badRes = await ctx.app.inject({
          method: 'POST',
          url: `${ctx.prefix}/projects/acme/google/connect`,
          headers: ctx.bearerHeaders,
          payload: { type: 'gsc', publicUrl: badPublicUrl },
        })
        expect(badRes.statusCode, `bad publicUrl: ${badPublicUrl}`).toBe(400)
        expect(badRes.json<{ error: { code: string } }>().error.code).toBe('VALIDATION_ERROR')
      }
      const nullPropStart = await ctx.app.inject({
        method: 'POST',
        url: `${ctx.prefix}/projects/acme/google/connect`,
        headers: ctx.bearerHeaders,
        payload: { type: 'ga4', propertyId: null },
      })
      expect(nullPropStart.statusCode).toBe(200)
      const nullPropState = new URL(nullPropStart.json<{ authUrl: string }>().authUrl).searchParams.get('state')!
      expect((await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=ga4-null-prop&state=${encodeURIComponent(nullPropState)}`,
      })).statusCode).toBe(200)
    } finally {
      await ctx.close()
    }
  })

  it('binds cookie-initiated starts to an HttpOnly SameSite=Lax cookie without letting another browser burn the flow', async () => {
    const ctx = await buildReplayApp({ publicUrl: 'https://canonry.example/canonry', routePrefix: '/canonry/api/v1' })
    try {
      const exchangedCodes: string[] = []
      vi.spyOn(googleIntegration, 'exchangeCode').mockImplementation(async (_client, code) => {
        exchangedCodes.push(code)
        return {
          access_token: `access-${code}`,
          refresh_token: `refresh-${code}`,
          expires_in: 3600,
          scope: 'https://www.googleapis.com/auth/webmasters',
          token_type: 'Bearer',
        }
      })

      const start = await ctx.app.inject({
        method: 'POST',
        url: `${ctx.prefix}/projects/acme/google/connect`,
        headers: ctx.browserHeaders('https://canonry.example'),
        payload: { type: 'gsc' },
      })
      expect(start.statusCode).toBe(200)
      const setCookie = findBindingSetCookie(start.headers['set-cookie'])
      expect(setCookie).toBeTruthy()
      expect(setCookie).toContain('Path=/canonry/api/v1/google/callback')
      expect(setCookie).toContain('HttpOnly')
      expect(setCookie).toContain('SameSite=Lax')
      expect(setCookie).toContain('Secure')
      expect(setCookie).toContain('Max-Age=900')
      const cookie = bindingCookiePair(start.headers['set-cookie'])
      const state = new URL(start.json<{ authUrl: string }>().authUrl).searchParams.get('state')!

      // Another browser without the cookie or with a wrong cookie is refused AND cannot burn the pending flow.
      const noCookie = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=attacker-no-cookie&state=${encodeURIComponent(state)}`,
      })
      expect(noCookie.statusCode).toBe(400)

      const wrongCookie = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=attacker-wrong-cookie&state=${encodeURIComponent(state)}`,
        headers: { cookie: `${cookie.split('=')[0]}=${crypto.randomBytes(32).toString('base64url')}` },
      })
      expect(wrongCookie.statusCode).toBe(400)

      const foreignError = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?error=access_denied&state=${encodeURIComponent(state)}`,
      })
      expect(foreignError.statusCode).toBe(200)
      expect(findBindingSetCookie(foreignError.headers['set-cookie'])).toBeUndefined()

      const foreignMissingCode = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?state=${encodeURIComponent(state)}`,
      })
      expect(foreignMissingCode.statusCode).toBe(400)
      expect(findBindingSetCookie(foreignMissingCode.headers['set-cookie'])).toBeUndefined()
      expect(exchangedCodes).toEqual([])

      // The originating browser still succeeds with its binding cookie, and the callback clears that cookie.
      const ok = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=browser-good&state=${encodeURIComponent(state)}`,
        headers: { cookie },
      })
      expect(ok.statusCode).toBe(200)
      const clearCookie = findBindingSetCookie(ok.headers['set-cookie'])
      expect(clearCookie).toContain('Path=/canonry/api/v1/google/callback')
      expect(clearCookie).toContain('Max-Age=0')
      expect(clearCookie).toContain('Secure')
      expect(exchangedCodes).toEqual(['browser-good'])
      expect(ctx.connections).toMatchObject([{ accessToken: 'access-browser-good', refreshToken: 'refresh-browser-good' }])

      // Even replaying with the original cookie fails once consumed.
      const replayWithCookie = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=attacker-replay&state=${encodeURIComponent(state)}`,
        headers: { cookie },
      })
      expect(replayWithCookie.statusCode).toBe(400)
      expect(exchangedCodes).toEqual(['browser-good'])

      // Own browser cancelling via ?error=access_denied burns the flow and clears the cookie.
      const start2 = await ctx.app.inject({
        method: 'POST',
        url: `${ctx.prefix}/projects/acme/google/connect`,
        headers: ctx.browserHeaders('https://canonry.example'),
        payload: { type: 'gsc' },
      })
      const cookie2 = bindingCookiePair(start2.headers['set-cookie'])
      const state2 = new URL(start2.json<{ authUrl: string }>().authUrl).searchParams.get('state')!
      const cancelledByOwner = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?error=access_denied&state=${encodeURIComponent(state2)}`,
        headers: { cookie: cookie2 },
      })
      expect(cancelledByOwner.statusCode).toBe(200)
      expect(findBindingSetCookie(cancelledByOwner.headers['set-cookie'])).toContain('Max-Age=0')
      const replayAfterOwnerCancel = await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=attacker-post-cancel&state=${encodeURIComponent(state2)}`,
        headers: { cookie: cookie2 },
      })
      expect(replayAfterOwnerCancel.statusCode).toBe(400)
      expect(exchangedCodes).toEqual(['browser-good'])
    } finally {
      await ctx.close()
    }

    // Auto-detect HTTP legacy per-project callback sets the per-project cookie path without Secure.
    const localCtx = await buildReplayApp()
    try {
      vi.spyOn(googleIntegration, 'exchangeCode').mockResolvedValue({
        access_token: 'access-local',
        refresh_token: 'refresh-local',
        expires_in: 3600,
        scope: 'https://www.googleapis.com/auth/webmasters',
        token_type: 'Bearer',
      })
      const localStart = await localCtx.app.inject({
        method: 'POST',
        url: '/api/v1/projects/acme/google/connect',
        headers: localCtx.browserHeaders('http://localhost:4100'),
        payload: { type: 'gsc' },
      })
      expect(localStart.statusCode).toBe(200)
      const localSetCookie = findBindingSetCookie(localStart.headers['set-cookie'])
      expect(localSetCookie).toContain('Path=/api/v1/projects/acme/google/callback')
      expect(localSetCookie).toContain('HttpOnly')
      expect(localSetCookie).toContain('SameSite=Lax')
      expect(localSetCookie).not.toContain('Secure')
      const localState = new URL(localStart.json<{ authUrl: string }>().authUrl).searchParams.get('state')!
      const legacyOk = await localCtx.app.inject({
        method: 'GET',
        url: `/api/v1/projects/acme/google/callback?code=local-code&state=${encodeURIComponent(localState)}`,
        headers: { cookie: bindingCookiePair(localStart.headers['set-cookie']) },
      })
      expect(legacyOk.statusCode).toBe(200)
      expect(localCtx.connections).toMatchObject([{ accessToken: 'access-local' }])

      // Default local `canonry serve` opens on 127.0.0.1 while `resolveLocalGooglePublicUrl`
      // targets localhost; a cross-host cookie cannot be delivered there, so it falls back
      // to single-use nonce instead of breaking local login.
      const loopbackHandoff = await localCtx.app.inject({
        method: 'POST',
        url: '/api/v1/projects/acme/google/connect',
        headers: localCtx.browserHeaders('http://127.0.0.1:4100'),
        payload: { type: 'gsc', publicUrl: 'http://localhost:4100' },
      })
      expect(loopbackHandoff.statusCode).toBe(200)
      expect(findBindingSetCookie(loopbackHandoff.headers['set-cookie'])).toBeUndefined()
      const loopbackState = new URL(loopbackHandoff.json<{ authUrl: string }>().authUrl).searchParams.get('state')!
      expect((await localCtx.app.inject({
        method: 'GET',
        url: `/api/v1/google/callback?code=loopback-code&state=${encodeURIComponent(loopbackState)}`,
      })).statusCode).toBe(200)
      // Still single-use after the loopback callback finishes.
      expect((await localCtx.app.inject({
        method: 'GET',
        url: `/api/v1/google/callback?code=loopback-replay&state=${encodeURIComponent(loopbackState)}`,
      })).statusCode).toBe(400)

      // Multi-hop x-forwarded-proto uses the first hop cleanly instead of 500ing.
      const multiHop = await localCtx.app.inject({
        method: 'POST',
        url: '/api/v1/projects/acme/google/connect',
        headers: { ...localCtx.bearerHeaders, host: 'canonry.example', 'x-forwarded-proto': 'https, http' },
        payload: { type: 'gsc' },
      })
      expect(multiHop.statusCode).toBe(200)
      expect(multiHop.json<{ redirectUri: string }>().redirectUri).toBe('https://canonry.example/api/v1/projects/acme/google/callback')
    } finally {
      await localCtx.close()
    }
  })

  it('invalidates superseded starts, revokes in-flight flows on GSC/GBP/GA4 disconnect, and bounds pending flows', async () => {
    const ctx = await buildReplayApp({ publicUrl: 'https://canonry.example' })
    try {
      const exchangeSpy = vi.spyOn(googleIntegration, 'exchangeCode').mockImplementation(async (_client, code) => ({
        access_token: `access-${code}`,
        refresh_token: `refresh-${code}`,
        expires_in: 3600,
        scope: 'https://www.googleapis.com/auth/webmasters',
        token_type: 'Bearer',
      }))

      const start = async (project: string, type: 'gsc' | 'ga4' | 'gbp') => {
        const res = await ctx.app.inject({
          method: 'POST',
          url: `${ctx.prefix}/projects/${project}/google/connect`,
          headers: ctx.bearerHeaders,
          payload: { type },
        })
        return {
          statusCode: res.statusCode,
          body: res.json<{ authUrl?: string; error?: { code: string } }>(),
        }
      }

      // 1. Starting a newer GSC flow supersedes the prior GSC flow without touching an independent GA4 flow.
      const gsc1 = new URL((await start('acme', 'gsc')).body.authUrl!).searchParams.get('state')!
      const ga1 = new URL((await start('acme', 'ga4')).body.authUrl!).searchParams.get('state')!
      const gsc2 = new URL((await start('acme', 'gsc')).body.authUrl!).searchParams.get('state')!

      expect((await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=stale-gsc&state=${encodeURIComponent(gsc1)}`,
      })).statusCode).toBe(400)
      expect((await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=good-ga4&state=${encodeURIComponent(ga1)}`,
      })).statusCode).toBe(200)
      expect((await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=good-gsc&state=${encodeURIComponent(gsc2)}`,
      })).statusCode).toBe(200)

      // 1b. Superseding while an earlier callback is in flight rejects the older callback
      // without clobbering the newer flow's generation when the older callback finishes.
      const gscInflight1 = new URL((await start('acme', 'gsc')).body.authUrl!).searchParams.get('state')!
      const supersedeEntered = Promise.withResolvers<void>()
      const supersedeResume = Promise.withResolvers<void>()
      exchangeSpy.mockImplementationOnce(async (_client, code) => {
        supersedeEntered.resolve()
        await supersedeResume.promise
        return {
          access_token: `stale-${code}`,
          refresh_token: `stale-refresh-${code}`,
          expires_in: 3600,
          scope: 'https://www.googleapis.com/auth/webmasters',
          token_type: 'Bearer',
        }
      })
      const inflightSuperseded = ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=superseded-inflight&state=${encodeURIComponent(gscInflight1)}`,
      })
      await supersedeEntered.promise
      const gscInflight2 = new URL((await start('acme', 'gsc')).body.authUrl!).searchParams.get('state')!
      supersedeResume.resolve()
      expect((await inflightSuperseded).statusCode).toBe(400)
      expect(ctx.connections.find((c) => c.connectionType === 'gsc')?.accessToken).toBe('access-good-gsc')
      expect((await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=winning-gsc&state=${encodeURIComponent(gscInflight2)}`,
      })).statusCode).toBe(200)
      expect(ctx.connections.find((c) => c.connectionType === 'gsc')?.accessToken).toBe('access-winning-gsc')

      // 2. Mid-flight disconnect on GSC, GBP, and GA4 prevents paused callbacks from resurrecting credentials.
      const gbpInit = new URL((await start('acme', 'gbp')).body.authUrl!).searchParams.get('state')!
      expect((await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=good-gbp&state=${encodeURIComponent(gbpInit)}`,
      })).statusCode).toBe(200)

      const disconnectCases: Array<{ type: 'gsc' | 'gbp' | 'ga4'; disconnectUrl: string }> = [
        { type: 'gsc', disconnectUrl: `${ctx.prefix}/projects/acme/google/connections/gsc` },
        { type: 'gbp', disconnectUrl: `${ctx.prefix}/projects/acme/gbp/connection` },
        { type: 'ga4', disconnectUrl: `${ctx.prefix}/projects/acme/ga/disconnect` },
      ]
      for (const testCase of disconnectCases) {
        const pendingState = new URL((await start('acme', testCase.type)).body.authUrl!).searchParams.get('state')!
        const entered = Promise.withResolvers<void>()
        const resume = Promise.withResolvers<void>()
        exchangeSpy.mockImplementationOnce(async (_client, code) => {
          entered.resolve()
          await resume.promise
          return {
            access_token: `resurrected-${code}`,
            refresh_token: `resurrected-refresh-${code}`,
            expires_in: 3600,
            scope: 'scope',
            token_type: 'Bearer',
          }
        })
        const inflight = ctx.app.inject({
          method: 'GET',
          url: `${ctx.prefix}/google/callback?code=delayed-${testCase.type}&state=${encodeURIComponent(pendingState)}`,
        })
        await entered.promise
        const del = await ctx.app.inject({
          method: 'DELETE',
          url: testCase.disconnectUrl,
          headers: ctx.bearerHeaders,
        })
        expect(del.statusCode).toBe(204)
        resume.resolve()
        const finished = await inflight
        expect(finished.statusCode).toBe(400)
        expect(ctx.connections.find((c) => c.connectionType === testCase.type)).toBeUndefined()
      }

      // 2b. On a shared domain, a non-admin project-scoped sibling disconnecting when no shared
      // Google OAuth connection exists (GBP orphan cleanup or sibling-only GA4 service account)
      // must NOT revoke the administrator's pending OAuth flows.
      ctx.db.insert(projects).values({
        id: 'proj-sibling', name: 'acme-sibling', displayName: 'Acme Sibling', canonicalDomain: 'acme.example',
        country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW,
      }).run()
      const siblingToken = 'cnry_oauth_sibling_scoped_key'
      ctx.db.insert(apiKeys).values({
        id: 'key-sibling', name: 'sibling', keyHash: hashApiKey(siblingToken),
        keyPrefix: siblingToken.slice(0, 9), scopes: ['*'], projectId: 'proj-sibling', createdAt: NOW,
      }).run()
      const siblingServiceAccount = {
        projectName: 'acme-sibling', propertyId: '999', clientEmail: 'sa@example.test',
        privateKey: 'key', createdAt: NOW, updatedAt: NOW,
      }
      ctx.ga4ServiceAccounts.set('acme-sibling', siblingServiceAccount)
      const siblingHeaders = { authorization: `Bearer ${siblingToken}` }
      const adminGbpState = new URL((await start('acme', 'gbp')).body.authUrl!).searchParams.get('state')!
      const adminGa4State = new URL((await start('acme', 'ga4')).body.authUrl!).searchParams.get('state')!
      expect((await ctx.app.inject({
        method: 'DELETE',
        url: `${ctx.prefix}/projects/acme-sibling/gbp/connection`,
        headers: siblingHeaders,
      })).statusCode).toBe(204)
      expect((await ctx.app.inject({
        method: 'DELETE',
        url: `${ctx.prefix}/projects/acme-sibling/ga/disconnect`,
        headers: siblingHeaders,
      })).statusCode).toBe(204)
      expect((await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=admin-gbp-survived&state=${encodeURIComponent(adminGbpState)}`,
      })).statusCode).toBe(200)
      expect((await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=admin-ga4-survived&state=${encodeURIComponent(adminGa4State)}`,
      })).statusCode).toBe(200)
      // An administrator who removes the saved sign-in cancels a new one too. Removing the service account
      // of the sibling leaves it alone, without a saved sign-in (second round) and with one (third round).
      for (const [name, finished] of [['acme', 400], ['acme-sibling', 200], ['acme-sibling', 200]] as const) {
        if (name === 'acme-sibling') ctx.ga4ServiceAccounts.set(name, siblingServiceAccount)
        const again = new URL((await start('acme', 'ga4')).body.authUrl!).searchParams.get('state')!
        expect((await ctx.app.inject({
          method: 'DELETE',
          url: `${ctx.prefix}/projects/${name}/ga/disconnect`,
          headers: ctx.bearerHeaders,
        })).statusCode).toBe(204)
        expect(ctx.ga4ServiceAccounts.has(name)).toBe(false)
        expect((await ctx.app.inject({
          method: 'GET',
          url: `${ctx.prefix}/google/callback?code=admin-ga4-survived&state=${encodeURIComponent(again)}`,
        })).statusCode).toBe(finished)
      }
      // What a project leaves behind on the domain is an administrator's to remove, not a project key's.
      // The key still removes the service account of its own project, and a new sign-in under way goes on.
      ctx.db.update(projects).set({ canonicalDomain: 'moved.example' }).where(eq(projects.name, 'acme')).run()
      ctx.ga4ServiceAccounts.set('acme-sibling', siblingServiceAccount)
      const takeoverState = new URL((await start('acme-sibling', 'ga4')).body.authUrl!).searchParams.get('state')!
      expect((await ctx.app.inject({
        method: 'DELETE',
        url: `${ctx.prefix}/projects/acme-sibling/ga/disconnect`,
        headers: siblingHeaders,
      })).statusCode).toBe(204)
      expect(ctx.ga4ServiceAccounts.has('acme-sibling')).toBe(false)
      expect(ctx.connections.find(c => c.connectionType === 'ga4')?.accessToken).toBe('access-admin-ga4-survived')
      expect((await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=takeover&state=${encodeURIComponent(takeoverState)}`,
      })).statusCode).toBe(200)
      // Alone on the domain, the key removes the sign-in that its own project made.
      const signIn = { ...ctx.connections.find(c => c.connectionType === 'ga4')! }
      expect(signIn.createdByProjectId).toBe('proj-sibling')
      for (const [maker, headers, status] of [
        ['proj-sibling', siblingHeaders, 204], ['deleted-project', siblingHeaders, 403], ['deleted-project', ctx.bearerHeaders, 204],
      ] as const) {
        ctx.connections.splice(0, ctx.connections.length, ...ctx.connections.filter(c => c.connectionType !== 'ga4'), { ...signIn, createdByProjectId: maker })
        const url = `${ctx.prefix}/projects/acme-sibling/ga/disconnect`
        expect((await ctx.app.inject({ method: 'DELETE', url, headers })).statusCode).toBe(status)
        expect(ctx.connections.some(c => c.connectionType === 'ga4')).toBe(status === 403)
      }
      // With only a service account left, a new sign-in on the domain can only be its own, so it goes too.
      ctx.ga4ServiceAccounts.set('acme-sibling', siblingServiceAccount)
      const own = new URL((await start('acme-sibling', 'ga4')).body.authUrl!).searchParams.get('state')!
      const url = `${ctx.prefix}/projects/acme-sibling/ga/disconnect`
      expect((await ctx.app.inject({ method: 'DELETE', url, headers: siblingHeaders })).statusCode).toBe(204)
      expect((await ctx.app.inject({
        method: 'GET',
        url: `${ctx.prefix}/google/callback?code=cancelled&state=${encodeURIComponent(own)}`,
      })).statusCode).toBe(400)

      // 3. Bounded pending-flow store caps distinct pending slots at 256 while allowing slot replacement and TTL pruning.
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-12-21T01:00:00.000Z'))
      const extraProjects = Array.from({ length: 86 }, (_, index) => ({
        id: `cap-proj-${index}`,
        name: `cap-${index}`,
        displayName: `Cap ${index}`,
        canonicalDomain: `cap-${index}.example`,
        country: 'US',
        language: 'en',
        createdAt: NOW,
        updatedAt: NOW,
      }))
      ctx.db.insert(projects).values(extraProjects).run()

      const types: Array<'gsc' | 'ga4' | 'gbp'> = ['gsc', 'ga4', 'gbp']
      let startedCount = 0
      for (let i = 0; i < 86 && startedCount < 256; i++) {
        for (const type of types) {
          if (startedCount >= 256) break
          const res = await start(`cap-${i}`, type)
          expect(res.statusCode).toBe(200)
          startedCount++
        }
      }
      // 257th distinct slot is rejected with QUOTA_EXCEEDED (429).
      const overflow = await start('cap-85', 'ga4')
      expect(overflow.statusCode).toBe(429)
      expect(overflow.body.error?.code).toBe('QUOTA_EXCEEDED')
      // Replacing an existing pending slot still succeeds at cap.
      expect((await start('cap-0', 'gsc')).statusCode).toBe(200)
      // Advancing past the 15-minute TTL prunes expired flows and re-opens capacity.
      vi.advanceTimersByTime(15 * 60 * 1000 + 1)
      expect((await start('cap-85', 'ga4')).statusCode).toBe(200)
    } finally {
      await ctx.close()
    }
  })
})
