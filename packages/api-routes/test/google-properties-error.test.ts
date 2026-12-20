import { describe, it, beforeEach, afterEach, expect, vi } from 'vitest'
import Fastify from 'fastify'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects } from '@canonry/canonry-db'
import { AppError } from '@canonry/canonry-contracts'
import * as google from '@canonry/canonry-integration-google'
import { GoogleApiError, GoogleAuthError } from '@canonry/canonry-integration-google'
import { googleRoutes } from '../src/google.js'

const state = { listError: null as Error | null, refreshError: null as Error | null }

beforeEach(() => {
  vi.spyOn(google, 'listSites').mockImplementation(async () => {
    if (state.listError) throw state.listError
    return []
  })
  vi.spyOn(google, 'refreshAccessToken').mockImplementation(async () => {
    if (state.refreshError) throw state.refreshError
    return { access_token: 'refreshed-token', expires_in: 3600, token_type: 'Bearer', scope: '' }
  })
})
afterEach(() => { vi.restoreAllMocks() })

function buildApp(opts: { tokenExpiresAt?: string } = {}) {
  const db = createTestDatabase()

  const now = new Date().toISOString()
  db.insert(projects).values({
    id: 'proj_1',
    name: 'proxter',
    displayName: 'Proxter',
    canonicalDomain: 'proxter.com',
    ownedDomains: '[]',
    country: 'US',
    language: 'en',
    tags: '[]',
    labels: '{}',
    providers: '["gemini"]',
    locations: '[]',
    defaultLocation: null,
    configSource: 'api',
    configRevision: 1,
    createdAt: now,
    updatedAt: now,
  }).run()

  // A connection whose access token is comfortably unexpired by default, so
  // getValidToken returns it directly and never hits the (mocked-out) refresh
  // path. Pass `tokenExpiresAt` in the past to force the refresh path instead.
  const connection = {
    domain: 'proxter.com',
    connectionType: 'gsc' as const,
    propertyId: 'sc-domain:proxter.com',
    accessToken: 'fresh-access-token',
    refreshToken: 'refresh-token',
    tokenExpiresAt: opts.tokenExpiresAt ?? new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    scopes: ['https://www.googleapis.com/auth/webmasters.readonly'],
    createdAt: now,
    updatedAt: now,
  }

  const app = Fastify()
  app.decorate('db', db)
  // Mirror the production global handler: AppError → its own status + envelope.
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send(error.toJSON())
    }
    throw error
  })

  app.register(googleRoutes, {
    getGoogleAuthConfig: () => ({ clientId: 'client-id', clientSecret: 'client-secret' }),
    googleConnectionStore: {
      listConnections: (domain: string) => (domain === connection.domain ? [connection] : []),
      getConnection: (domain: string, type: string) =>
        domain === connection.domain && type === connection.connectionType ? connection : undefined,
      upsertConnection: (c: typeof connection) => c,
      updateConnection: (_d: string, _t: string, patch: Partial<typeof connection>) => {
        Object.assign(connection, patch)
        return connection
      },
      deleteConnection: () => true,
    },
    googleStateSecret: 'test-secret-32-bytes-long-enough!',
  })
  app.addHook('onClose', async () => { db.$client.close() })
  return { app }
}

describe('GET /projects/:name/google/properties — upstream Google failure mapping', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app']

  beforeEach(async () => {
    state.listError = null
    state.refreshError = null
    const built = await buildApp()
    app = built.app
    await app.ready()
  })

  afterEach(async () => {
    await app.close()
  })

  async function getProperties() {
    return app.inject({ method: 'GET', url: '/projects/proxter/google/properties' })
  }

  // The bug: a Google 403 (API not enabled) reached the dashboard, whose
  // response interceptor treated ANY 403 as session expiry → the operator was
  // booted the instant they connected Search Console. The backend half of the
  // fix keeps it a FORBIDDEN (correct + non-retryable) but lifts the GCP project
  // number + enable link into structured `details` so the UI can remediate; the
  // frontend half (separate) stops logging out on a 403. The invariant enforced
  // here is that this is NEVER a 401 (the only status that means "session
  // invalid, re-login") and that config errors are non-retryable 403s.
  it('maps a Google 403 (API not enabled) to 403 FORBIDDEN with structured remediation', async () => {
    state.listError = new GoogleApiError(
      'GSC API error (403): {"error":{"status":"PERMISSION_DENIED","message":"Google Search Console API has not been used in project 729411988784 before or it is disabled. Enable it by visiting https://console.developers.google.com/apis/api/searchconsole.googleapis.com/overview?project=729411988784 then retry.","errors":[{"reason":"accessNotConfigured"}]}}',
      403,
    )
    const res = await getProperties()
    expect(res.statusCode).toBe(403)
    const body = res.json() as { error: { code: string; message: string; details?: Record<string, unknown> } }
    expect(body.error.code).toBe('FORBIDDEN')
    expect(body.error.message).toMatch(/not enabled/i)
    // The dashboard reads these to render the one-click "Action needed" banner.
    expect(body.error.details).toMatchObject({
      reason: 'gsc-api-disabled',
      projectNumber: '729411988784',
      enableUrl: 'https://console.developers.google.com/apis/api/searchconsole.googleapis.com/overview?project=729411988784',
      indexingApiUrl: 'https://console.developers.google.com/apis/api/indexing.googleapis.com/overview?project=729411988784',
    })
  })

  it('maps a Google 403 (no property access) to 403 FORBIDDEN with a reconnect hint', async () => {
    state.listError = new GoogleApiError('GSC API error (403): {"error":{"message":"User does not have sufficient permission"}}', 403)
    const res = await getProperties()
    expect(res.statusCode).toBe(403)
    const body = res.json() as { error: { code: string; message: string; details?: Record<string, unknown> } }
    expect(body.error.code).toBe('FORBIDDEN')
    expect(body.error.message).toMatch(/does not have access/i)
    expect(body.error.details).toMatchObject({ reason: 'gsc-no-property-access' })
  })

  it('maps a Google 401 (token revoked) to 403 FORBIDDEN, never 401', async () => {
    state.listError = new GoogleApiError('Access token expired or revoked', 401)
    const res = await getProperties()
    // The critical invariant: NOT 401, so the dashboard never reads this as a
    // canonry session expiry and never boots the operator.
    expect(res.statusCode).toBe(403)
    const body = res.json() as { error: { code: string; message: string; details?: Record<string, unknown> } }
    expect(body.error.code).toBe('FORBIDDEN')
    expect(body.error.message).toMatch(/expired or was revoked/i)
    expect(body.error.details).toMatchObject({ reason: 'gsc-reconnect' })
  })

  // Google's limit, not the caller's: a 502, so the CLI exits 2 (retry later).
  // A 429 would read as QUOTA_EXCEEDED, exit 1: the caller's own mistake.
  it('maps a Google 429 to 502 PROVIDER_ERROR with reason provider-rate-limited', async () => {
    state.listError = new GoogleApiError('Google API rate limit exceeded', 429)
    const res = await getProperties()
    expect(res.statusCode).toBe(502)
    const body = res.json() as { error: { code: string; message: string; details?: Record<string, unknown> } }
    expect(body.error.code).toBe('PROVIDER_ERROR')
    expect(body.error.details).toEqual({ reason: 'provider-rate-limited', upstreamStatus: 429 })
    expect(body.error.message).toMatch(/rate-limiting this connection/i)
  })

  // Google answers some throttles with 403. Read as an access problem, the
  // operator was told to reconnect an account that works.
  it('maps a Google 403 rateLimitExceeded to 502 PROVIDER_ERROR, not a reconnect', async () => {
    state.listError = new GoogleApiError(
      'GSC API error (403): {"error":{"code":403,"message":"User Rate Limit Exceeded","errors":[{"reason":"rateLimitExceeded"}]}}',
      403,
    )
    const res = await getProperties()
    expect(res.statusCode).toBe(502)
    const body = res.json() as { error: { code: string; details?: Record<string, unknown> } }
    expect(body.error.code).toBe('PROVIDER_ERROR')
    expect(body.error.details).toEqual({ reason: 'provider-rate-limited', upstreamStatus: 403 })
  })

  it('maps a transient Google 5xx to 502 PROVIDER_ERROR (retryable)', async () => {
    state.listError = new GoogleApiError('GSC API error (500): backend unavailable', 500)
    const res = await getProperties()
    expect(res.statusCode).toBe(502)
    expect((res.json() as { error: { code: string } }).error.code).toBe('PROVIDER_ERROR')
  })

  // The reason marks a limit answered below 500. A 5xx is an outage even when
  // its text mentions a rate limit, so it keeps its upstream status and no reason.
  it('keeps a 5xx that mentions a rate limit a plain PROVIDER_ERROR, without the reason', async () => {
    state.listError = new GoogleApiError('GSC API error (503): rate limit exceeded on the backend', 503)
    const res = await getProperties()
    expect(res.statusCode).toBe(502)
    const body = res.json() as { error: { code: string; details?: Record<string, unknown> } }
    expect(body.error.code).toBe('PROVIDER_ERROR')
    expect(body.error.details).toEqual({ upstreamStatus: 503 })
  })

  it('returns the property list unchanged on success', async () => {
    state.listError = null
    const res = await getProperties()
    expect(res.statusCode).toBe(200)
    expect(res.json()).toEqual({ sites: [] })
  })
})

describe('GET /projects/:name/google/properties — credential refresh failure mapping', () => {
  let app: Awaited<ReturnType<typeof buildApp>>['app']

  beforeEach(async () => {
    state.listError = null
    state.refreshError = null
    // An already-expired token forces getValidToken down the refresh path, so
    // whatever `state.refreshError` holds is what the route has to map.
    const built = await buildApp({ tokenExpiresAt: new Date(Date.now() - 60_000).toISOString() })
    app = built.app
    await app.ready()
  })

  afterEach(async () => {
    await app.close()
  })

  async function getProperties() {
    return app.inject({ method: 'GET', url: '/projects/proxter/google/properties' })
  }

  // Regression guard: a revoked refresh token comes back as 400 invalid_grant.
  // refreshAccessToken throws a GoogleAuthError WITHOUT a statusCode for that
  // case (it only sets one for 429) — exactly as the real module does — so the
  // mapper must recover 400 from the message and classify it as a non-retryable
  // reconnect (403 gsc-reconnect) rather than a retryable 502, and never a 401.
  it('maps a revoked refresh token (GoogleAuthError 400, no statusCode) to 403 FORBIDDEN gsc-reconnect', async () => {
    state.refreshError = new GoogleAuthError('Token refresh failed (400): invalid_grant')
    const res = await getProperties()
    expect(res.statusCode).toBe(403)
    const body = res.json() as { error: { code: string; message: string; details?: Record<string, unknown> } }
    expect(body.error.code).toBe('FORBIDDEN')
    expect(body.error.message).toMatch(/no longer valid/i)
    expect(body.error.details).toMatchObject({ reason: 'gsc-reconnect', upstreamStatus: 400 })
  })

  it('maps an OAuth 429 refresh rate-limit to 502 PROVIDER_ERROR with reason provider-rate-limited', async () => {
    state.refreshError = new GoogleAuthError('Google OAuth rate limit exceeded', 429)
    const res = await getProperties()
    expect(res.statusCode).toBe(502)
    const body = res.json() as { error: { code: string; details?: Record<string, unknown> } }
    expect(body.error.code).toBe('PROVIDER_ERROR')
    expect(body.error.details).toEqual({ reason: 'provider-rate-limited', upstreamStatus: 429 })
  })

  it('maps a transient OAuth 5xx refresh failure (no statusCode) to 502 PROVIDER_ERROR (retryable)', async () => {
    state.refreshError = new GoogleAuthError('Token refresh failed (503): backend error')
    const res = await getProperties()
    expect(res.statusCode).toBe(502)
    expect((res.json() as { error: { code: string } }).error.code).toBe('PROVIDER_ERROR')
  })
})
