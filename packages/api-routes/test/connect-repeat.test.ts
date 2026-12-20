import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { auditLog } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import type { Ga4CredentialRecord, Ga4CredentialStore } from '../src/ga.js'
import type { BingConnectionRecord, BingConnectionStore } from '../src/bing.js'
import type { GoogleConnectionRecord, GoogleConnectionStore } from '../src/google.js'

// A client that re-sends the same connect in a loop: in October 2026 one
// install re-sent a GA4 connect Google refused about 680 times a day, and an
// unchanged Bing connect alongside it. Each test builds its own app, so check
// memory never leaks between tests.

const KEY_JSON = JSON.stringify({ client_email: 'sa@demo.iam.gserviceaccount.com', private_key: 'fake-key' })

async function buildApp() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'connect-repeat-test-'))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))

  const credentials = new Map<string, Ga4CredentialRecord>()
  const ga4CredentialStore: Ga4CredentialStore = {
    getConnection: (projectName) => credentials.get(projectName),
    upsertConnection: (connection) => {
      credentials.set(connection.projectName, connection)
      return connection
    },
    deleteConnection: (projectName) => credentials.delete(projectName),
  }

  const google = new Map<string, GoogleConnectionRecord>()
  const googleConnectionStore: GoogleConnectionStore = {
    listConnections: (domain) => [...google.values()].filter((c) => c.domain === domain),
    getConnection: (domain, type) => google.get(`${domain}:${type}`),
    upsertConnection: (connection) => {
      google.set(`${connection.domain}:${connection.connectionType}`, connection)
      return connection
    },
    updateConnection: (domain, type, patch) => {
      const existing = google.get(`${domain}:${type}`)
      if (!existing) return undefined
      const next = { ...existing, ...patch }
      google.set(`${domain}:${type}`, next)
      return next
    },
    deleteConnection: (domain, type) => google.delete(`${domain}:${type}`),
  }

  const bing = new Map<string, BingConnectionRecord>()
  const bingConnectionStore: BingConnectionStore = {
    getConnection: (domain) => bing.get(domain),
    upsertConnection: (connection) => {
      bing.set(connection.domain, connection)
      return connection
    },
    updateConnection: (domain, patch) => {
      const existing = bing.get(domain)
      if (!existing) return undefined
      const next = { ...existing, ...patch }
      bing.set(domain, next)
      return next
    },
    deleteConnection: (domain) => bing.delete(domain),
  }

  const app = Fastify()
  app.register(apiRoutes, {
    db,
    skipAuth: true,
    ga4CredentialStore,
    googleConnectionStore,
    getGoogleAuthConfig: () => ({ clientId: 'client-id', clientSecret: 'client-secret' }),
    bingConnectionStore,
  })
  await app.ready()

  const res = await app.inject({
    method: 'PUT',
    url: '/api/v1/projects/test-project',
    payload: { displayName: 'Test Project', canonicalDomain: 'example.com', country: 'US', language: 'en' },
  })
  const projectId = JSON.parse(res.payload).id as string

  const audits = (action: string) =>
    db.select().from(auditLog).where(and(eq(auditLog.projectId, projectId), eq(auditLog.action, action))).all().length

  return { app, tmpDir, projectId, credentials, google, bing, audits }
}

let ctx: Awaited<ReturnType<typeof buildApp>>

beforeEach(async () => {
  ctx = await buildApp()
})

afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await ctx.app.close()
  fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
})

// `inject` sends no canonry user agent, so by default these calls are an API client.
function gaConnect(payload: Record<string, unknown>, headers: Record<string, string> = {}) {
  return ctx.app.inject({ method: 'POST', url: '/api/v1/projects/test-project/ga/connect', payload, headers })
}

function bingConnect(apiKey: string, headers: Record<string, string> = {}) {
  return ctx.app.inject({ method: 'POST', url: '/api/v1/projects/test-project/bing/connect', payload: { apiKey }, headers })
}

describe('GA4 connect, repeated', () => {
  it('answers a property Google refuses with a 403 a client can stop on, and stops asking Google after three refusals', async () => {
    const ga = await import('@canonry/canonry-integration-google-analytics')
    const verify = vi.spyOn(ga, 'verifyConnection').mockRejectedValue(new ga.GA4ApiError('The caller does not have permission', 403))

    const first = await gaConnect({ propertyId: '123', keyJson: KEY_JSON })
    expect(first.statusCode).toBe(403)
    const body = JSON.parse(first.payload)
    expect(body.error.code).toBe('FORBIDDEN')
    expect(body.error.details).toMatchObject({ reason: 'ga4-permission-missing', propertyId: '123', retryable: false })
    expect(body.error.message).toContain('sa@demo.iam.gserviceaccount.com')
    expect(body.error.message).toContain('Property access management')

    await gaConnect({ propertyId: '123', keyJson: KEY_JSON })
    await gaConnect({ propertyId: '123', keyJson: KEY_JSON })
    expect(verify).toHaveBeenCalledTimes(3)

    const replayed = await gaConnect({ propertyId: '123', keyJson: KEY_JSON })
    expect(replayed.statusCode).toBe(403)
    const replayedBody = JSON.parse(replayed.payload)
    expect(replayedBody.error.message).toBe(body.error.message)
    expect(replayedBody.error.details.nextCheckAt).toEqual(expect.any(String))
    expect(verify).toHaveBeenCalledTimes(3)

    // Another property is a new question for Google.
    await gaConnect({ propertyId: '456', keyJson: KEY_JSON })
    expect(verify).toHaveBeenCalledTimes(4)
    expect(ctx.credentials.size).toBe(0)
  })

  it('asks Google again when the backoff runs out, and waits longer each time', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const ga = await import('@canonry/canonry-integration-google-analytics')
    const verify = vi.spyOn(ga, 'verifyConnection').mockRejectedValue(new ga.GA4ApiError('The caller does not have permission', 403))
    const minutes = (n: number) => vi.setSystemTime(Date.now() + n * 60 * 1000)

    for (let i = 0; i < 4; i++) await gaConnect({ propertyId: '123', keyJson: KEY_JSON })
    expect(verify).toHaveBeenCalledTimes(3)
    minutes(5)
    await gaConnect({ propertyId: '123', keyJson: KEY_JSON })
    expect(verify).toHaveBeenCalledTimes(4)
    minutes(5)
    await gaConnect({ propertyId: '123', keyJson: KEY_JSON })
    expect(verify).toHaveBeenCalledTimes(4)
    minutes(5)
    await gaConnect({ propertyId: '123', keyJson: KEY_JSON })
    expect(verify).toHaveBeenCalledTimes(5)
  })

  it('checks again straight away when an operator grants access and retries', async () => {
    const ga = await import('@canonry/canonry-integration-google-analytics')
    const verify = vi.spyOn(ga, 'verifyConnection')
      .mockRejectedValueOnce(new ga.GA4ApiError('The caller does not have permission', 403))
      .mockRejectedValueOnce(new ga.GA4ApiError('The caller does not have permission', 403))
      .mockResolvedValue(true)

    await gaConnect({ propertyId: '123', keyJson: KEY_JSON })
    await gaConnect({ propertyId: '123', keyJson: KEY_JSON })
    expect((await gaConnect({ propertyId: '123', keyJson: KEY_JSON })).statusCode).toBe(200)
    expect(verify).toHaveBeenCalledTimes(3)
    expect(ctx.credentials.get('test-project')?.propertyId).toBe('123')
  })

  it('always checks again for the CLI and the dashboard, while an API client waits', async () => {
    const ga = await import('@canonry/canonry-integration-google-analytics')
    const verify = vi.spyOn(ga, 'verifyConnection').mockRejectedValue(new ga.GA4ApiError('The caller does not have permission', 403))
    const body = { propertyId: '123', keyJson: KEY_JSON }

    for (let i = 0; i < 4; i++) await gaConnect(body)
    expect(verify).toHaveBeenCalledTimes(3)
    await gaConnect(body, { 'user-agent': 'canonry-cli/7.45.2' })
    expect(verify).toHaveBeenCalledTimes(4)
    await gaConnect(body, { 'user-agent': 'Mozilla/5.0 (Macintosh)' })
    expect(verify).toHaveBeenCalledTimes(5)
    await gaConnect(body, { 'x-canonry-surface': 'cli' })
    expect(verify).toHaveBeenCalledTimes(6)
    // A valid label wins over the user agent, as it does for usage telemetry.
    await gaConnect(body, { 'x-canonry-surface': 'api', 'user-agent': 'Mozilla/5.0 (Macintosh)' })
    expect(verify).toHaveBeenCalledTimes(6)
  })

  it('checks a new key file straight away, even while backing off', async () => {
    const ga = await import('@canonry/canonry-integration-google-analytics')
    const verify = vi.spyOn(ga, 'verifyConnection').mockRejectedValue(new ga.GA4ApiError('The caller does not have permission', 403))

    for (let i = 0; i < 4; i++) await gaConnect({ propertyId: '123', keyJson: KEY_JSON })
    expect(verify).toHaveBeenCalledTimes(3)
    const rotatedKey = JSON.stringify({ client_email: 'sa@demo.iam.gserviceaccount.com', private_key: 'rotated-key' })
    await gaConnect({ propertyId: '123', keyJson: rotatedKey })
    expect(verify).toHaveBeenCalledTimes(4)
    const otherAccount = JSON.stringify({ client_email: 'other@demo.iam.gserviceaccount.com', private_key: 'fake-key' })
    await gaConnect({ propertyId: '123', keyJson: otherAccount })
    expect(verify).toHaveBeenCalledTimes(5)
  })

  it('keeps other verification failures a 400 and checks them again every time', async () => {
    const ga = await import('@canonry/canonry-integration-google-analytics')
    const verify = vi.spyOn(ga, 'verifyConnection').mockRejectedValue(new ga.GA4ApiError('Invalid property', 400))

    const first = await gaConnect({ propertyId: '123', keyJson: KEY_JSON })
    expect(first.statusCode).toBe(400)
    expect(JSON.parse(first.payload).error.code).toBe('VALIDATION_ERROR')
    for (let i = 0; i < 4; i++) await gaConnect({ propertyId: '123', keyJson: KEY_JSON })
    expect(verify).toHaveBeenCalledTimes(5)
  })

  // Google rate-limiting the check passes, so it is the provider's 502 (CLI
  // exit 2), not the caller's 400, and never the "add a Viewer, retrying will
  // not help" refusal a 403 rateLimitExceeded used to read as. Nothing replays
  // it: every connect asks Google again.
  it('reports Google rate-limiting the check as a provider rate limit, never a refusal, and checks again every time', async () => {
    const ga = await import('@canonry/canonry-integration-google-analytics')
    const verify = vi.spyOn(ga, 'verifyConnection')
      .mockRejectedValueOnce(new ga.GA4ApiError('GA4 API rate limit exceeded', 429))
      .mockRejectedValue(new ga.GA4ApiError('GA4 API authentication failed — check service account permissions. User Rate Limit Exceeded', 403))

    const first = await gaConnect({ propertyId: '123', keyJson: KEY_JSON })
    expect(first.statusCode).toBe(502)
    expect(JSON.parse(first.payload).error).toEqual({
      code: 'PROVIDER_ERROR',
      message: 'Failed to verify GA4 credentials: Google Analytics is rate-limiting this connection. Try again later.',
      details: { reason: 'provider-rate-limited', upstreamStatus: 429, propertyId: '123' },
    })

    const second = await gaConnect({ propertyId: '123', keyJson: KEY_JSON })
    expect(second.statusCode).toBe(502)
    expect(JSON.parse(second.payload).error.details).toEqual({ reason: 'provider-rate-limited', upstreamStatus: 403, propertyId: '123' })

    for (let i = 0; i < 3; i++) expect((await gaConnect({ propertyId: '123', keyJson: KEY_JSON })).statusCode).toBe(502)
    expect(verify).toHaveBeenCalledTimes(5)
    expect(ctx.credentials.size).toBe(0)
  })

  it('treats an unchanged repeat of a working connection as a no-op', async () => {
    const ga = await import('@canonry/canonry-integration-google-analytics')
    const verify = vi.spyOn(ga, 'verifyConnection').mockResolvedValue(true)

    expect((await gaConnect({ propertyId: '123', keyJson: KEY_JSON })).statusCode).toBe(200)
    const stored = ctx.credentials.get('test-project')
    expect(ctx.audits('ga4.connected')).toBe(1)

    const repeat = await gaConnect({ propertyId: '123', keyJson: KEY_JSON })
    expect(repeat.statusCode).toBe(200)
    expect(JSON.parse(repeat.payload)).toMatchObject({ connected: true, propertyId: '123', authMethod: 'service-account' })
    expect(verify).toHaveBeenCalledTimes(1)
    expect(ctx.credentials.get('test-project')).toBe(stored)
    expect(ctx.audits('ga4.connected')).toBe(1)
  })

  it('backs off an OAuth refusal without refreshing the token or calling Google', async () => {
    const now = new Date().toISOString()
    ctx.google.set('example.com:ga4', {
      domain: 'example.com',
      connectionType: 'ga4',
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      tokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
      createdAt: now,
      updatedAt: now,
    })
    const ga = await import('@canonry/canonry-integration-google-analytics')
    const verify = vi.spyOn(ga, 'verifyConnectionWithToken').mockRejectedValue(new ga.GA4ApiError('The caller does not have permission', 403))

    const first = await gaConnect({ propertyId: '123' })
    expect(first.statusCode).toBe(403)
    expect(JSON.parse(first.payload).error.message).toContain('the connected Google account')
    for (let i = 0; i < 3; i++) expect((await gaConnect({ propertyId: '123' })).statusCode).toBe(403)
    expect(verify).toHaveBeenCalledTimes(3)
    expect(ctx.google.get('example.com:ga4')?.propertyId).toBeUndefined()

    // A new grant (`canonry google connect` again) is a new refresh token: checked straight away.
    ctx.google.set('example.com:ga4', { ...ctx.google.get('example.com:ga4')!, refreshToken: 'refresh-token-2' })
    await gaConnect({ propertyId: '123' })
    expect(verify).toHaveBeenCalledTimes(4)
  })
})

// Google's rate limit passes, so every GA4 route answers it as the provider's
// 502 with reason provider-rate-limited (CLI exit 2): never a 400 the caller
// caused, and never a 403 that sends the operator to reconnect.
describe('GA4 rate limits', () => {
  function seedGa4OAuth(tokenExpiresAt: string) {
    const now = new Date().toISOString()
    ctx.google.set('example.com:ga4', {
      domain: 'example.com',
      connectionType: 'ga4',
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      tokenExpiresAt,
      createdAt: now,
      updatedAt: now,
    })
  }

  function listGaProperties() {
    return ctx.app.inject({ method: 'GET', url: '/api/v1/projects/test-project/ga/properties' })
  }

  it('answers a rate-limited property listing as the provider\'s, and a real refusal with the reconnect it always was', async () => {
    seedGa4OAuth(new Date(Date.now() + 60 * 60 * 1000).toISOString())
    const ga = await import('@canonry/canonry-integration-google-analytics')
    const list = vi.spyOn(ga, 'listProperties')
      .mockRejectedValueOnce(new ga.GA4ApiError('Failed to list GA4 properties. Quota exceeded for quota metric', 429))
      .mockRejectedValueOnce(new ga.GA4ApiError('Failed to list GA4 properties. User Rate Limit Exceeded', 403))
      .mockRejectedValueOnce(new ga.GA4ApiError('Failed to list GA4 properties. The caller does not have permission', 403))

    const limited = await listGaProperties()
    expect(limited.statusCode).toBe(502)
    expect(JSON.parse(limited.payload).error).toEqual({
      code: 'PROVIDER_ERROR',
      message: 'Failed to list GA4 properties: Google Analytics is rate-limiting this connection. Try again later.',
      details: { reason: 'provider-rate-limited', upstreamStatus: 429 },
    })

    const limitedAs403 = await listGaProperties()
    expect(limitedAs403.statusCode).toBe(502)
    expect(JSON.parse(limitedAs403.payload).error.details).toEqual({ reason: 'provider-rate-limited', upstreamStatus: 403 })

    const refused = await listGaProperties()
    expect(refused.statusCode).toBe(403)
    expect(JSON.parse(refused.payload).error.details).toMatchObject({ reason: 'ga4-upstream-auth', upstreamStatus: 403 })
    expect(list).toHaveBeenCalledTimes(3)
  })

  it('answers a rate-limited token refresh as the provider\'s, on the property listing and on connect', async () => {
    seedGa4OAuth(new Date(Date.now() - 60 * 1000).toISOString())
    const google = await import('@canonry/canonry-integration-google')
    const refresh = vi.spyOn(google, 'refreshAccessToken')
      .mockRejectedValue(new google.GoogleAuthError('Google OAuth rate limit exceeded', 429))

    const listed = await listGaProperties()
    expect(listed.statusCode).toBe(502)
    expect(JSON.parse(listed.payload).error).toEqual({
      code: 'PROVIDER_ERROR',
      message: 'Failed to list GA4 properties: Google is rate-limiting token refreshes for this connection. Try again later.',
      details: { reason: 'provider-rate-limited', upstreamStatus: 429 },
    })

    const connected = await gaConnect({ propertyId: '123' })
    expect(connected.statusCode).toBe(502)
    expect(JSON.parse(connected.payload).error.details).toEqual({ reason: 'provider-rate-limited', upstreamStatus: 429, propertyId: '123' })
    expect(refresh).toHaveBeenCalledTimes(2)
    expect(ctx.google.get('example.com:ga4')?.propertyId).toBeUndefined()
  })
})

describe('Bing connect, repeated', () => {
  it('treats the stored key re-sent as a no-op and lists its sites without calling Bing again', async () => {
    const now = new Date().toISOString()
    ctx.bing.set('example.com', {
      domain: 'example.com',
      apiKey: 'key-1',
      siteUrl: 'https://example.com/',
      createdByProjectId: ctx.projectId,
      createdAt: now,
      updatedAt: now,
    })
    const stored = ctx.bing.get('example.com')
    const bingModule = await import('@canonry/canonry-integration-bing')
    const getSites = vi.spyOn(bingModule, 'getSites').mockResolvedValue([{ Url: 'https://example.com/', IsVerified: true }])

    for (let i = 0; i < 2; i++) {
      const res = await bingConnect('key-1')
      expect(res.statusCode).toBe(200)
      expect(JSON.parse(res.payload)).toEqual({
        connected: true,
        domain: 'example.com',
        siteUrl: 'https://example.com/',
        availableSites: [{ url: 'https://example.com/', verified: true }],
      })
    }
    expect(getSites).toHaveBeenCalledTimes(1)
    expect(ctx.bing.get('example.com')).toBe(stored)
    expect(ctx.audits('bing.connected')).toBe(0)

    // The dashboard always gets a fresh site list.
    expect((await bingConnect('key-1', { 'user-agent': 'Mozilla/5.0 (Macintosh)' })).statusCode).toBe(200)
    expect(getSites).toHaveBeenCalledTimes(2)
    expect(ctx.audits('bing.connected')).toBe(0)

    // A new key is checked and stored.
    expect((await bingConnect('key-2')).statusCode).toBe(200)
    expect(getSites).toHaveBeenCalledTimes(3)
    expect(ctx.bing.get('example.com')?.apiKey).toBe('key-2')
    expect(ctx.audits('bing.connected')).toBe(1)
  })
})
