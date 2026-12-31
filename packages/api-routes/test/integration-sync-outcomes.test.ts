import Fastify from 'fastify'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { enablePage, GA4_NO_ACCESS, googleApiOff, GOOGLE_SIGN_IN_ENDED } from '../../contracts/test/fixtures/google-refusals.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import { runs } from '@canonry/canonry-db'
import { RunStatuses } from '@canonry/canonry-contracts'
import { BingApiError } from '@canonry/canonry-integration-bing'
import { GA4ApiError } from '@canonry/canonry-integration-google-analytics'
import { GoogleAuthError } from '@canonry/canonry-integration-google'
import { apiRoutes, credentialFailure, type OutcomeTelemetryEvent } from '../src/index.js'
import type { BingConnectionRecord } from '../src/bing.js'
import type { Ga4CredentialRecord } from '../src/ga.js'
import type { GoogleConnectionRecord } from '../src/google.js'
import { dailyTotals, unknownWindowMetrics } from './ga-sync-fixtures.js'

const NOW = '2026-10-09T12:00:00.000Z'
const CLI = { 'user-agent': 'canonry-cli/7.19.0', 'x-canonry-surface': 'cli', 'x-canonry-agent': 'none' }
const CLI_ATTRIBUTION = { userAgent: 'canonry-cli/7.19.0', surfaceLabel: 'cli', agentLabel: 'none' }
const SCHEDULER = { 'user-agent': 'canonry-cli/7.19.0', 'x-canonry-surface': 'system', 'x-canonry-agent': 'none' }

async function buildApp() {
  const db = createTestDatabase()
  const outcomes: OutcomeTelemetryEvent[] = []
  const googleConnections: GoogleConnectionRecord[] = []
  const bingConnections = new Map<string, BingConnectionRecord>()
  const gaCredentials = new Map<string, Ga4CredentialRecord>()

  const app = Fastify()
  await app.register(apiRoutes, {
    db,
    skipAuth: true,
    onOutcome: (event) => outcomes.push(event),
    getGoogleAuthConfig: () => ({ clientId: 'cid', clientSecret: 'csec' }),
    googleStateSecret: 'test-secret-32-bytes-long-enough!',
    googleConnectionStore: {
      listConnections: (domain) => googleConnections.filter((c) => c.domain === domain),
      getConnection: (domain, type) => googleConnections.find((c) => c.domain === domain && c.connectionType === type),
      upsertConnection: (connection) => {
        googleConnections.push(connection)
        return connection
      },
      updateConnection: (domain, type, patch) => {
        const existing = googleConnections.find((c) => c.domain === domain && c.connectionType === type)
        if (existing) Object.assign(existing, patch)
        return existing
      },
      deleteConnection: () => false,
    },
    bingConnectionStore: {
      getConnection: (domain) => bingConnections.get(domain),
      upsertConnection: (connection) => {
        bingConnections.set(connection.domain, connection)
        return connection
      },
      updateConnection: () => undefined,
      deleteConnection: (domain) => bingConnections.delete(domain),
    },
    ga4CredentialStore: {
      getConnection: (name) => gaCredentials.get(name),
      upsertConnection: (record) => {
        gaCredentials.set(record.projectName, record)
        return record
      },
      deleteConnection: (name) => gaCredentials.delete(name),
    },
  })
  await app.ready()
  await app.inject({
    method: 'PUT',
    url: '/api/v1/projects/harborline',
    payload: { displayName: 'Harborline', canonicalDomain: 'example.com', country: 'US', language: 'en' },
  })
  // The project PUT reports nothing; start each test from an empty sink.
  outcomes.length = 0
  return { app, db, outcomes, googleConnections, bingConnections, gaCredentials }
}

let ctx: Awaited<ReturnType<typeof buildApp>>
const originalFetch = globalThis.fetch

beforeEach(async () => {
  ctx = await buildApp()
})

afterEach(async () => {
  globalThis.fetch = originalFetch
  vi.restoreAllMocks()
  await ctx.app.close()
  ctx.db.$client.close()
})

function gscConnection(scopes: string[], propertyId: string | null = 'sc-domain:example.com'): GoogleConnectionRecord {
  return {
    domain: 'example.com', connectionType: 'gsc', propertyId, accessToken: 'tok', refreshToken: 'rt',
    tokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(), scopes, createdAt: NOW, updatedAt: NOW,
  }
}

const FULL_SCOPE = 'https://www.googleapis.com/auth/webmasters'

describe('credential exchange failures', () => {
  it('reads a rejected exchange as invalid credentials unless it was throttled or never answered', () => {
    expect(credentialFailure(new GoogleAuthError('Token refresh failed (400): invalid_grant'))).toEqual({ reasonCode: 'INVALID_CREDENTIALS', errorName: 'GoogleAuthError' })
    expect(credentialFailure(new GA4ApiError('Failed to get access token', 401))).toEqual({ reasonCode: 'INVALID_CREDENTIALS', errorName: 'GA4ApiError' })
    expect(credentialFailure(new GoogleAuthError('Google OAuth rate limit exceeded', 429))).toEqual({ reasonCode: 'RATE_LIMITED', errorName: 'GoogleAuthError' })
    expect(credentialFailure(new TypeError('fetch failed'))).toEqual({ reasonCode: 'NETWORK', errorName: 'TypeError' })
    expect(credentialFailure(Object.assign(new Error('timed out'), { name: 'TimeoutError' }))).toEqual({ reasonCode: 'TIMEOUT', errorName: 'TimeoutError' })
  })
})

describe('search_console sitemap_submit outcome', () => {
  it('reports accepted and failed sitemaps, with a partial batch classified by the refusal', async () => {
    ctx.googleConnections.push(gscConnection([FULL_SCOPE]))
    let call = 0
    globalThis.fetch = async () => (++call === 2 ? new Response('forbidden', { status: 403 }) : new Response(null, { status: 204 }))

    const ok = await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/harborline/google/gsc/sitemaps/submit', headers: CLI,
      payload: { sitemapUrls: ['https://example.com/sitemap.xml'] },
    })
    const partial = await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/harborline/google/gsc/sitemaps/submit', headers: CLI,
      payload: { sitemapUrls: ['https://example.com/a.xml', 'https://example.com/b.xml'] },
    })

    expect(ok.statusCode).toBe(200)
    expect(partial.json().summary).toEqual({ total: 2, accepted: 1, failed: 1 })
    expect(ctx.outcomes).toEqual([
      {
        event: 'feature.completed',
        properties: { feature: 'search_console', operation: 'sitemap_submit', status: 'succeeded', durationBucket: 'under_1s', counts: { urls: 1, failures: 0 } },
        attribution: CLI_ATTRIBUTION,
      },
      {
        event: 'feature.completed',
        properties: {
          feature: 'search_console', operation: 'sitemap_submit', status: 'partial', reasonCode: 'PERMISSION_MISSING',
          errorName: 'GoogleApiError', durationBucket: 'under_1s', counts: { urls: 1, failures: 1 },
        },
        attribution: CLI_ATTRIBUTION,
      },
    ])
  })

  it('reports a refused submission by its reason: read-only scope, no connection', async () => {
    ctx.googleConnections.push(gscConnection(['https://www.googleapis.com/auth/webmasters.readonly']))
    const readOnly = await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/harborline/google/gsc/sitemaps/submit', headers: CLI,
      payload: { sitemapUrls: ['https://example.com/sitemap.xml'] },
    })
    ctx.googleConnections.length = 0
    const notConnected = await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/harborline/google/gsc/sitemaps/submit', headers: CLI,
      payload: { sitemapUrls: ['https://example.com/sitemap.xml'] },
    })

    expect([readOnly.statusCode, notConnected.statusCode]).toEqual([400, 400])
    expect(ctx.outcomes.map((event) => event.properties)).toEqual([
      { feature: 'search_console', operation: 'sitemap_submit', status: 'failed', reasonCode: 'PERMISSION_MISSING', durationBucket: 'under_1s' },
      { feature: 'search_console', operation: 'sitemap_submit', status: 'failed', reasonCode: 'NOT_CONNECTED', durationBucket: 'under_1s' },
    ])
  })
})

describe('search_console inspect outcome', () => {
  it('reports a single inspection, an expired token and an unselected property', async () => {
    ctx.googleConnections.push(gscConnection([FULL_SCOPE]))
    globalThis.fetch = async () => new Response(JSON.stringify({ inspectionResult: {
      indexStatusResult: { verdict: 'PASS', lastCrawlTime: NOW },
      richResultsResult: { detectedItems: [{ richResultType: '', items: [{ name: 'Ana', issues: [{ issueMessage: 'Bad date', severity: 'WARNING' }] }] }] },
    } }), { status: 200 })
    const inspected = await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/harborline/google/gsc/inspect', headers: CLI, payload: { url: 'https://example.com/a' },
    })
    // A malformed answer is saved as unknown. It does not fail the inspection.
    globalThis.fetch = async () => Response.json({ inspectionResult: { richResultsResult: { detectedItems: {} } } })
    const malformed = await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/harborline/google/gsc/inspect', headers: CLI, payload: { url: 'https://example.com/b' },
    })
    globalThis.fetch = async () => new Response('', { status: 401 })
    const expired = await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/harborline/google/gsc/inspect', headers: CLI, payload: { url: 'https://example.com/a' },
    })
    ctx.googleConnections[0]!.propertyId = null
    const unselected = await ctx.app.inject({
      method: 'POST', url: '/api/v1/projects/harborline/google/gsc/inspect', headers: CLI, payload: { url: 'https://example.com/a' },
    })

    expect([inspected.statusCode, malformed.statusCode, expired.statusCode, unselected.statusCode]).toEqual([200, 200, 403, 400])
    expect(malformed.json()).toMatchObject({ richResults: [], richResultIssues: null })
    // The answer and the saved row both keep the problem Google named.
    const problem = { richResultType: '', message: 'Bad date', severity: 'WARNING' }
    expect(inspected.json()).toMatchObject({ richResultIssues: [{ ...problem, itemCount: 1, itemNames: ['Ana'] }] })
    const grouped = await ctx.app.inject({ url: '/api/v1/projects/harborline/google/gsc/rich-result-issues', headers: CLI })
    expect(grouped.json()).toMatchObject({ pagesChecked: 1, issues: [{ ...problem, affectedPages: 1, pages: [{ url: 'https://example.com/a', crawlTime: NOW }] }] })
    const succeeded = { feature: 'search_console', operation: 'inspect', status: 'succeeded', durationBucket: 'under_1s', counts: { urls: 1 } }
    expect(ctx.outcomes.map((event) => event.properties)).toEqual([
      succeeded,
      succeeded,
      { feature: 'search_console', operation: 'inspect', status: 'failed', reasonCode: 'INVALID_CREDENTIALS', errorName: 'GoogleApiError', durationBucket: 'under_1s' },
      { feature: 'search_console', operation: 'inspect', status: 'failed', reasonCode: 'PROPERTY_NOT_FOUND', durationBucket: 'under_1s' },
    ])
  })
})

describe('bing inspect outcome', () => {
  function connectBing(siteUrl: string | null = 'https://example.com/') {
    ctx.bingConnections.set('example.com', { domain: 'example.com', apiKey: 'bing-key', siteUrl, createdAt: NOW, updatedAt: NOW })
  }

  it('reports a single inspection and a throttled one as rate limited', async () => {
    connectBing()
    const bing = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bing, 'getCrawlIssues').mockResolvedValue([])
    const getUrlInfo = vi.spyOn(bing, 'getUrlInfo').mockResolvedValue({ Url: 'https://example.com/a', HttpStatus: 200, DocumentSize: 1024 })
    await ctx.app.inject({ method: 'POST', url: '/api/v1/projects/harborline/bing/inspect-url', headers: CLI, payload: { url: 'https://example.com/a' } })
    getUrlInfo.mockRejectedValue(new BingApiError('Bing API error (400): {"ErrorCode":5}', 400, 5))
    const throttled = await ctx.app.inject({ method: 'POST', url: '/api/v1/projects/harborline/bing/inspect-url', headers: CLI, payload: { url: 'https://example.com/a' } })

    expect(throttled.statusCode).toBeGreaterThanOrEqual(400)
    expect(ctx.outcomes).toEqual([
      {
        event: 'feature.completed',
        properties: { feature: 'bing', operation: 'inspect', operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), operationKind: 'url-inspection', status: 'succeeded', durationBucket: 'under_1s', counts: { urls: 1 }, diagnostics: { phase: 'persistence', remainingWork: 0 } },
        attribution: CLI_ATTRIBUTION,
      },
      {
        event: 'feature.completed',
        properties: { feature: 'bing', operation: 'inspect', operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), operationKind: 'url-inspection', status: 'failed', reasonCode: 'RATE_LIMITED', errorName: 'BingApiError', durationBucket: 'under_1s', diagnostics: { phase: 'provider-request', httpStatus: 400, retryCount: 0, remainingWork: 1 } },
        attribution: CLI_ATTRIBUTION,
      },
    ])
  })

  it('reports a missing connection and a missing site by reason', async () => {
    const notConnected = await ctx.app.inject({ method: 'POST', url: '/api/v1/projects/harborline/bing/inspect-url', headers: CLI, payload: { url: 'https://example.com/a' } })
    connectBing(null)
    const noSite = await ctx.app.inject({ method: 'POST', url: '/api/v1/projects/harborline/bing/inspect-url', headers: CLI, payload: { url: 'https://example.com/a' } })

    expect([notConnected.statusCode, noSite.statusCode]).toEqual([400, 400])
    expect(ctx.outcomes.map((event) => event.properties)).toEqual([
      { feature: 'bing', operation: 'inspect', operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), operationKind: 'url-inspection', status: 'failed', reasonCode: 'NOT_CONNECTED', errorName: 'AppError', durationBucket: 'under_1s', diagnostics: { phase: 'setup', httpStatus: 400 } },
      { feature: 'bing', operation: 'inspect', operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), operationKind: 'url-inspection', status: 'failed', reasonCode: 'PROPERTY_NOT_FOUND', durationBucket: 'under_1s', diagnostics: { phase: 'setup', httpStatus: 400 } },
    ])
  })
})

describe('ga4 sync outcome', () => {
  function dateDaysAgo(days: number): string {
    const date = new Date()
    date.setUTCDate(date.getUTCDate() - days)
    return date.toISOString().slice(0, 10)
  }

  async function mockGa(options: { rows?: boolean; acquisition?: Error } = {}) {
    const ga = await import('@canonry/canonry-integration-google-analytics')
    const withData = options.rows ?? true
    vi.spyOn(ga, 'getAccessToken').mockResolvedValue('ga-token')
    vi.spyOn(ga, 'fetchAggregateSummary').mockResolvedValue({
      periodStart: dateDaysAgo(30), periodEnd: dateDaysAgo(1), totalSessions: 80, totalOrganicSessions: 30, totalUsers: 55,
    })
    vi.spyOn(ga, 'fetchWindowSummary').mockImplementation(async (_token, _property, windowKey) => ({
      windowKey, periodStart: dateDaysAgo(30), periodEnd: dateDaysAgo(1), totalSessions: 1, totalOrganicSessions: 0, totalDirectSessions: 0, totalUsers: 1,
    }))
    vi.spyOn(ga, 'fetchDailyTotals').mockImplementation(async (_t, _p, _days, options) => {
      const range = options?.dateRange ?? { startDate: dateDaysAgo(360), endDate: dateDaysAgo(0) }
      const rows = withData && dateDaysAgo(2) >= range.startDate && dateDaysAgo(2) <= range.endDate
        ? [{ date: dateDaysAgo(2), sessions: 50, users: 33, engagementRate: 0.6, newUsers: 20 }] : []
      return { ...dailyTotals(rows), ...range }
    })
    vi.spyOn(ga, 'fetchWindowMetrics').mockImplementation(async (_token, _property, windowKey) => {
      const report = unknownWindowMetrics(windowKey)
      return { ...report, current: { ...report.current, startDate: dateDaysAgo(180), endDate: dateDaysAgo(1) }, previous: { ...report.previous, startDate: dateDaysAgo(360), endDate: dateDaysAgo(181) } }
    })
    vi.spyOn(ga, 'fetchTrafficByLandingPage').mockResolvedValue(withData
      ? [
          { date: dateDaysAgo(2), landingPage: '/a', sessions: 30, organicSessions: 10, users: 20 },
          { date: dateDaysAgo(2), landingPage: '/b', sessions: 20, organicSessions: 5, users: 13 },
        ]
      : [])
    vi.spyOn(ga, 'fetchAiReferrals').mockResolvedValue([])
    vi.spyOn(ga, 'fetchSocialReferrals').mockResolvedValue(withData
      ? [{ date: dateDaysAgo(2), source: 'facebook.com', medium: 'social', sessions: 4, users: 3, channelGroup: 'Organic Social' }]
      : [])
    vi.spyOn(ga, 'fetchSearchLandingPages').mockResolvedValue({ status: 'ready', windows: [] })
    vi.spyOn(ga, 'fetchPageMetrics').mockResolvedValue({ windows: [] })
    vi.spyOn(ga, 'fetchLeadEvents').mockResolvedValue({ startDate: dateDaysAgo(90), endDate: dateDaysAgo(0), attributionScope: 'landing-page', rows: [] })
    const acquisition = vi.spyOn(ga, 'fetchAcquisitionByChannel')
    if (options.acquisition) acquisition.mockRejectedValue(options.acquisition)
    else acquisition.mockResolvedValue({ startDate: dateDaysAgo(90), endDate: dateDaysAgo(0), rows: [] })
  }

  function connectGa() {
    ctx.gaCredentials.set('harborline', {
      projectName: 'harborline', propertyId: '999888', clientEmail: 'sa@example.iam.gserviceaccount.com', privateKey: 'k', createdAt: NOW, updatedAt: NOW,
    })
  }

  function connectGoogleAccount({ madeBy, expiresIn }: { madeBy?: string; expiresIn: number }) {
    ctx.googleConnections.push({
      domain: 'example.com', connectionType: 'ga4', propertyId: '999888', accessToken: 'tok', refreshToken: 'rt', createdByProjectId: madeBy,
      tokenExpiresAt: new Date(Date.now() + expiresIn).toISOString(), scopes: [], createdAt: NOW, updatedAt: NOW,
    })
  }

  it('reports every stored row, and a data-refresh request with the scheduler label', async () => {
    connectGa()
    await mockGa()

    const res = await ctx.app.inject({ method: 'POST', url: '/api/v1/projects/harborline/ga/sync', headers: SCHEDULER, payload: { days: 30 } })

    expect(res.statusCode).toBe(200)
    expect(ctx.outcomes).toEqual([{
      event: 'feature.completed',
      // Landing-page rows, daily totals and social referrals.
      properties: { feature: 'ga4', operation: 'sync', status: 'succeeded', durationBucket: 'under_1s', counts: { rows: 4 } },
      attribution: { userAgent: 'canonry-cli/7.19.0', surfaceLabel: 'system', agentLabel: 'none' },
    }])
  })

  it('reports a property without traffic as skipped and a failed measurement component as partial', async () => {
    connectGa()
    await mockGa({ rows: false })
    await ctx.app.inject({ method: 'POST', url: '/api/v1/projects/harborline/ga/sync', headers: CLI, payload: {} })
    vi.restoreAllMocks()
    await mockGa({ acquisition: new GA4ApiError('GA4 API error (403)', 403) })
    await ctx.app.inject({ method: 'POST', url: '/api/v1/projects/harborline/ga/sync', headers: CLI, payload: {} })

    expect(ctx.outcomes.map((event) => event.properties)).toEqual([
      { feature: 'ga4', operation: 'sync', status: 'skipped', reasonCode: 'NO_DATA', durationBucket: 'under_1s', counts: { rows: 0 } },
      {
        feature: 'ga4', operation: 'sync', status: 'partial', reasonCode: 'PERMISSION_MISSING', errorName: 'GA4ApiError',
        durationBucket: 'under_1s', counts: { rows: 4 },
      },
    ])
  })

  it('reports a missing connection, an unselected property and a property Google no longer knows', async () => {
    await ctx.app.inject({ method: 'POST', url: '/api/v1/projects/harborline/ga/sync', headers: CLI, payload: {} })
    ctx.googleConnections.push({
      domain: 'example.com', connectionType: 'ga4', propertyId: null, accessToken: 'tok', refreshToken: 'rt',
      tokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(), scopes: [], createdAt: NOW, updatedAt: NOW,
    })
    const unselected = await ctx.app.inject({ method: 'POST', url: '/api/v1/projects/harborline/ga/sync', headers: CLI, payload: {} })
    // Canonry's own refusal names the run that stores it, like Google's.
    const refused = ctx.db.select().from(runs).get()
    expect(refused?.error).toMatch(/^GA4 property ID not set\. /)
    expect(unselected.json().error).toMatchObject({ code: 'VALIDATION_ERROR', message: refused?.error, details: { runId: refused?.id } })
    connectGa()
    await mockGa()
    const ga = await import('@canonry/canonry-integration-google-analytics')
    vi.spyOn(ga, 'fetchAggregateSummary').mockRejectedValue(new GA4ApiError('GA4 API error (404)', 404))
    await ctx.app.inject({ method: 'POST', url: '/api/v1/projects/harborline/ga/sync', headers: CLI, payload: {} })

    expect(ctx.outcomes.map((event) => event.properties)).toEqual([
      { feature: 'ga4', operation: 'sync', status: 'failed', reasonCode: 'NOT_CONNECTED', errorName: 'AppError', durationBucket: 'under_1s' },
      { feature: 'ga4', operation: 'sync', status: 'failed', reasonCode: 'PROPERTY_NOT_FOUND', errorName: 'AppError', durationBucket: 'under_1s' },
      { feature: 'ga4', operation: 'sync', status: 'failed', reasonCode: 'PROPERTY_NOT_FOUND', errorName: 'GA4ApiError', durationBucket: 'under_1s' },
    ])
  })

  const API_OFF = 'he Google Analytics Data API is not enabled for your Google Cloud project (project 123456789). '
    + `Enable it on this page, wait a few minutes, then try again: ${enablePage('analyticsdata.googleapis.com')}`
  const RECONNECT = 'Reconnect Google Analytics 4 from the project. From the CLI: `canonry google connect harborline --type ga4`. The saved data and property stay.'
  const SIGN_IN_ENDED = `he Google sign-in ended. ${RECONNECT}`
  const ENDED_ELSEWHERE = 'he Google sign-in ended. Reconnect Google Analytics 4 from the project that made the connection, which is another project with this domain. '
    + 'From the CLI: `canonry google connect <project> --type ga4`. The saved data and property stay.'
  const APP_REFUSED = 'he stored Google credentials are no longer valid (token refresh failed: invalid_client). '
    + `If you use your own Google app, make sure that its client ID and secret are correct. ${RECONNECT}`
  const UNAUTHENTICATED = { error: { code: 401, message: 'Request had invalid authentication credentials.', status: 'UNAUTHENTICATED' } }
  const refusedReport = (body: object) => `GA4 API authentication failed — check service account permissions. ${JSON.stringify(body)}`

  // A 401 would end the dashboard's own session, and "An unexpected error
  // occurred" would leave nothing to act on. The stored error is what
  // `canonry runs`, the doctor and the alerts show.
  it.each([
    {
      cause: 'an API that is off', upstream: 403, body: googleApiOff(), status: 403, code: 'FORBIDDEN', reason: 'ga4-api-disabled',
      message: `GA4 sync failed: t${API_OFF}`, stored: `T${API_OFF}`, reasonCode: 'PERMISSION_MISSING',
    },
    {
      cause: 'a sign-in that ended', refresh: true, upstream: 400, body: GOOGLE_SIGN_IN_ENDED, status: 403, code: 'FORBIDDEN', reason: 'ga4-reconnect',
      message: `GA4 sync failed: t${SIGN_IN_ENDED}`, stored: `T${SIGN_IN_ENDED}`, reasonCode: 'INVALID_CREDENTIALS',
    },
    {
      cause: 'a sign-in that ended and another project made', refresh: true, elsewhere: true, upstream: 400, body: GOOGLE_SIGN_IN_ENDED,
      status: 403, code: 'FORBIDDEN', reason: 'ga4-reconnect',
      message: `GA4 sync failed: t${ENDED_ELSEWHERE}`, stored: `T${ENDED_ELSEWHERE}`, reasonCode: 'INVALID_CREDENTIALS',
    },
    {
      cause: 'a Google app that Google refuses', refresh: true, upstream: 401, body: { error: 'invalid_client' }, status: 403, code: 'FORBIDDEN', reason: 'ga4-reconnect',
      message: `GA4 sync failed: t${APP_REFUSED}`, stored: `T${APP_REFUSED}`, reasonCode: 'INVALID_CREDENTIALS',
    },
    {
      cause: 'a token Google rejects', upstream: 401, body: UNAUTHENTICATED, status: 403, code: 'FORBIDDEN', reason: 'ga4-upstream-auth',
      message: expect.stringMatching(/^GA4 sync failed: the connected Google account was rejected by Google \(401\)\. Reconnect Google Analytics 4 /),
      stored: refusedReport(UNAUTHENTICATED), reasonCode: 'INVALID_CREDENTIALS',
    },
    {
      // The key is this project's own, so the project that made the sign-in has no part in it.
      cause: 'a key Google rejects, beside a sign-in another project made', key: true, elsewhere: true, upstream: 401, body: UNAUTHENTICATED,
      status: 403, code: 'FORBIDDEN', reason: 'ga4-upstream-auth',
      message: expect.stringContaining(' Reconnect Google Analytics 4 from the project. From the CLI: `canonry ga connect harborline --property-id <id> --key-file <path>` '),
      stored: refusedReport(UNAUTHENTICATED), reasonCode: 'INVALID_CREDENTIALS',
    },
    {
      cause: 'an account without access', upstream: 403, body: GA4_NO_ACCESS, status: 403, code: 'FORBIDDEN', reason: undefined,
      message: refusedReport(GA4_NO_ACCESS), stored: refusedReport(GA4_NO_ACCESS), reasonCode: 'PERMISSION_MISSING',
    },
  ])('answers and stores the cause of a sync Google refuses: $cause', async ({ refresh, key, elsewhere, upstream, body, status, code, reason, message, stored, reasonCode }) => {
    const madeBy = elsewhere ? (await ctx.app.inject({
      method: 'PUT', url: '/api/v1/projects/sibling', payload: { displayName: 'Sibling', canonicalDomain: 'example.com', country: 'US', language: 'en' },
    })).json<{ id: string }>().id : undefined
    connectGoogleAccount({ madeBy, expiresIn: refresh ? -60_000 : 3_600_000 })
    if (key) {
      connectGa()
      vi.spyOn(await import('@canonry/canonry-integration-google-analytics'), 'getAccessToken').mockResolvedValue('key-token')
    }
    globalThis.fetch = async () => Response.json(body, { status: upstream })

    const res = await ctx.app.inject({ method: 'POST', url: '/api/v1/projects/harborline/ga/sync', headers: CLI, payload: {} })

    const run = ctx.db.select().from(runs).where(eq(runs.kind, 'ga-sync')).get()
    expect(run).toMatchObject({ status: 'failed', error: stored })
    expect(res.statusCode).toBe(status)
    expect(res.json().error).toMatchObject({ code, message })
    expect(res.json().error.details?.reason).toBe(reason)
    if (reason) expect(res.json().error.details.runId).toBe(run?.id)
    expect(ctx.outcomes.map((event) => event.properties)).toMatchObject([{ feature: 'ga4', operation: 'sync', status: 'failed', reasonCode }])
  })

  it('keeps the end of a run that stopped while Google answered, and still turns Google\'s 401 into a refusal', async () => {
    connectGoogleAccount({ expiresIn: 3_600_000 })
    globalThis.fetch = async (input) => {
      if (String(input).includes('analyticsdata')) {
        ctx.db.update(runs).set({ status: RunStatuses.failed, error: 'Interrupted by a restart', finishedAt: NOW }).where(eq(runs.kind, 'ga-sync')).run()
      }
      return Response.json(UNAUTHENTICATED, { status: 401 })
    }

    const res = await ctx.app.inject({ method: 'POST', url: '/api/v1/projects/harborline/ga/sync', headers: CLI, payload: {} })

    const run = ctx.db.select().from(runs).get()
    expect(run).toMatchObject({ status: 'failed', error: 'Interrupted by a restart' })
    expect(res.statusCode).toBe(403)
    expect(res.json().error).toMatchObject({ code: 'FORBIDDEN', details: { reason: 'ga4-upstream-auth', runId: run?.id } })
  })
})
