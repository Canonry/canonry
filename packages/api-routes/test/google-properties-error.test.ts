import { describe, it, beforeEach, afterEach, expect, vi } from 'vitest'
import Fastify from 'fastify'
import { googleApiOff, SEARCH_CONSOLE_API } from '../../contracts/test/fixtures/google-refusals.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects } from '@canonry/canonry-db'
import { AppError } from '@canonry/canonry-contracts'
import * as google from '@canonry/canonry-integration-google'
import { GoogleApiError, GoogleAuthError } from '@canonry/canonry-integration-google'
import { googleRoutes } from '../src/google.js'

const state = { listError: null as Error | null, refreshError: null as Error | null }

const RECONNECT_HERE = 'Reconnect Google Search Console from the project. From the CLI: `canonry google connect proxter`. The saved data and property stay.'
const RECONNECT_ELSEWHERE = 'Reconnect Google Search Console from the project that made the connection, which is another project with this domain. '
  + 'From the CLI: `canonry google connect <project>`. The saved data and property stay.'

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

function buildApp(opts: { tokenExpiresAt?: string; madeBy?: string } = {}) {
  const db = createTestDatabase()

  const now = new Date().toISOString()
  // Two projects of one domain, which share its connection.
  for (const [id, name] of [['proj_1', 'proxter'], ['proj_2', 'sibling']] as const) db.insert(projects).values({
    id,
    name,
    displayName: name,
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
    scopes: ['https://www.googleapis.com/auth/webmasters'],
    createdByProjectId: opts.madeBy ?? 'proj_1',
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
  return { app, connection }
}

describe('GET /projects/:name/google/properties — upstream Google failure mapping', () => {
  let app: ReturnType<typeof buildApp>['app']
  let connection: ReturnType<typeof buildApp>['connection']

  beforeEach(async () => {
    state.listError = null
    state.refreshError = null
    ;({ app, connection } = buildApp())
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
    // As the client builds it from Google's answer. A Retry-After must not turn it into a rate limit.
    state.listError = new GoogleApiError(`GSC API error (403): ${JSON.stringify(googleApiOff(SEARCH_CONSOLE_API))}`, 403, '30')
    const res = await getProperties()
    expect(res.statusCode).toBe(403)
    const body = res.json() as { error: { code: string; message: string; details?: Record<string, unknown> } }
    expect(body.error.code).toBe('FORBIDDEN')
    const enableUrl = 'https://console.developers.google.com/apis/api/searchconsole.googleapis.com/overview?project=123456789'
    const remediation = `Enable it on this page, wait a few minutes, then try again: ${enableUrl}`
    expect(body.error.message).toBe(
      `Failed to list Search Console properties: the Google Search Console API is not enabled for your Google Cloud project (project 123456789). ${remediation}`,
    )
    // The dashboard reads these to render the one-click "Action needed" banner.
    expect(body.error.details).toEqual({
      reason: 'gsc-api-disabled',
      upstreamStatus: 403,
      projectNumber: '123456789',
      enableUrl,
      indexingApiUrl: 'https://console.developers.google.com/apis/api/indexing.googleapis.com/overview?project=123456789',
      remediation,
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

  it.each([['proj_1', RECONNECT_HERE], ['proj_2', RECONNECT_ELSEWHERE], ['a deleted project', RECONNECT_HERE]])('maps a Google 401 (token revoked) to 403 FORBIDDEN, never 401, when %s made the connection', async (madeBy, remediation) => {
    connection.createdByProjectId = madeBy
    state.listError = new GoogleApiError('Access token expired or revoked', 401)
    const res = await getProperties()
    // The critical invariant: NOT 401, so the dashboard never reads this as a
    // canonry session expiry and never boots the operator.
    expect(res.statusCode).toBe(403)
    expect(res.json()).toEqual({ error: {
      code: 'FORBIDDEN',
      message: `Failed to list Search Console properties: the Google connection has expired or was revoked. ${remediation}`,
      details: { reason: 'gsc-reconnect', upstreamStatus: 401, remediation },
    } })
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

// Every live Search Console call renews the sign-in first, so each route can be the one that finds it refused.
const LIVE_ROUTES = [
  { method: 'GET', url: 'properties', context: 'Failed to list Search Console properties' },
  { method: 'GET', url: 'gsc/report?startDate=2026-12-01&endDate=2026-12-02', context: 'Failed to read Search Console performance' },
  { method: 'POST', url: 'gsc/inspect', payload: { url: 'https://proxter.com/' }, context: 'Failed to inspect URL in Search Console' },
  { method: 'GET', url: 'gsc/sitemaps', context: 'Failed to list Search Console sitemaps' },
  { method: 'POST', url: 'gsc/sitemaps/submit', payload: { sitemapUrls: ['https://proxter.com/sitemap.xml'] }, context: 'Failed to authorize Search Console sitemap submission' },
  { method: 'POST', url: 'gsc/discover-sitemaps', payload: {}, context: 'Failed to discover Search Console sitemaps' },
  { method: 'POST', url: 'indexing/request', payload: { urls: ['https://proxter.com/'] }, context: 'Failed to request indexing' },
] as const

describe('live Search Console routes — credential refresh failure mapping', () => {
  let app: ReturnType<typeof buildApp>['app']
  let connection: ReturnType<typeof buildApp>['connection']

  beforeEach(async () => {
    state.listError = null
    state.refreshError = null
    // An already-expired token forces getValidToken down the refresh path, so
    // whatever `state.refreshError` holds is what the route has to map.
    ;({ app, connection } = buildApp({ tokenExpiresAt: new Date(Date.now() - 60_000).toISOString() }))
    await app.ready()
  })

  afterEach(async () => {
    await app.close()
  })

  async function getProperties() {
    return app.inject({ method: 'GET', url: '/projects/proxter/google/properties' })
  }

  // Regression guard: refreshAccessToken throws a GoogleAuthError WITHOUT a
  // statusCode for a refused refresh (it only sets one for 429), so the mapper
  // must recover the status from the message and answer a non-retryable 403,
  // never a retryable 502 and never a 401.
  it.each([
    { cause: 'a sign-in that ended', madeBy: 'proj_1', status: 400, code: 'invalid_grant', said: 'the Google sign-in ended.', remediation: RECONNECT_HERE },
    { cause: 'a sign-in that ended and another project made', madeBy: 'proj_2', status: 400, code: 'invalid_grant', said: 'the Google sign-in ended.', remediation: RECONNECT_ELSEWHERE },
    {
      cause: 'a Google app that Google refuses', madeBy: 'proj_1', status: 401, code: 'invalid_client',
      said: 'the stored Google credentials are no longer valid (token refresh failed: invalid_client).',
      remediation: `If you use your own Google app, make sure that its client ID and secret are correct. ${RECONNECT_HERE}`,
    },
  ])('answers 403 FORBIDDEN gsc-reconnect with the repair on every route for $cause', async ({ madeBy, status, code, said, remediation }) => {
    connection.createdByProjectId = madeBy
    state.refreshError = new GoogleAuthError(`Token refresh failed (${status}): ${code}`, undefined, code)
    for (const { context, url, ...request } of LIVE_ROUTES) {
      const res = await app.inject({ ...request, url: `/projects/proxter/google/${url}` })
      expect({ context, status: res.statusCode, body: res.json() }).toEqual({
        context, status: 403,
        body: { error: { code: 'FORBIDDEN', message: `${context}: ${said} ${remediation}`, details: { reason: 'gsc-reconnect', upstreamStatus: status, remediation } } },
      })
    }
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
