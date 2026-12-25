import Fastify from 'fastify'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { apiKeys, projects, users, type DatabaseClient } from '@canonry/canonry-db'
import { createTestDatabase } from '../../db/test/fixture.js'
import { formatPercent, googleConnectionDtoSchema, gscReportDtoSchema } from '@canonry/canonry-contracts'
import { apiRoutes, createUserSession, USER_SESSION_COOKIE_NAME } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'
import type { GoogleConnectionRecord } from '../src/google.js'

const now = '2026-12-09T00:00:00Z'
const siteUrl = 'sc-creator-profile:tiktok.com/user/xyz'
const website = 'sc-domain:example.com'
const dates = { startDate: '2026-05-18', endDate: '2026-11-30' }
let connection: GoogleConnectionRecord = {
  domain: 'example.com', connectionType: 'gsc', createdByProjectId: 'owner', propertyId: website, accessToken: 'access', refreshToken: 'refresh',
  tokenExpiresAt: '2099-01-01T00:00:00Z', createdAt: now, updatedAt: now,
}
let db: DatabaseClient
const app = Fastify()
const root = { authorization: 'Bearer cnry_report_root' }
const sessions: Record<string, string> = {}
function report(options: Record<string, string>, headers: Record<string, string> = root) {
  return app.inject({ method: 'GET', url: '/api/v1/projects/owner/google/gsc/report', query: { ...dates, ...options }, headers })
}

beforeAll(async () => {
  db = createTestDatabase()
  db.insert(projects).values({ id: 'owner', name: 'owner', displayName: 'Owner', canonicalDomain: connection.domain,
    country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
  for (const [id, scopes, projectId] of [['root', ['*'], null], ['project', ['*'], 'owner'], ['reader', ['read'], null]] as const) {
    const token = 'cnry_report_' + id
    db.insert(apiKeys).values({ id, name: id, keyHash: hashApiKey(token), keyPrefix: token.slice(0, 9), scopes: [...scopes], projectId, createdAt: now }).run()
  }
  for (const role of ['viewer', 'admin'] as const) {
    db.insert(users).values({ id: role, name: role, nameKey: role, role, passwordHash: 'unused', createdAt: now }).run()
    sessions[role] = USER_SESSION_COOKIE_NAME + '=' + createUserSession(db, role)
  }
  await app.register(apiRoutes, {
    db, googleStateSecret: 'test-google-state-secret',
    getGoogleAuthConfig: () => ({ clientId: 'test', clientSecret: 'test' }),
    googleConnectionStore: {
      getConnection: (domain, type) => domain === connection.domain && type === 'gsc' ? connection : undefined,
      listConnections: () => [connection], upsertConnection: record => Object.assign(connection, record),
      updateConnection: (_domain, _type, patch) => Object.assign(connection, patch),
      deleteConnection: () => false,
    },
  })
})
afterEach(() => { vi.restoreAllMocks() })
afterAll(async () => {
  try {
    await app.close()
  } finally {
    db?.$client.close()
  }
})

describe('live Google Search Console reports', () => {
  it('admits only full-instance administrators before calling Google for a platform profile', async () => {
    const google = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}))
    for (const headers of [
      { authorization: 'Bearer cnry_report_project' }, { authorization: 'Bearer cnry_report_reader' }, { cookie: sessions.viewer! },
    ]) {
      const response = await report({ siteUrl }, headers)
      expect(response.statusCode, response.body).toBe(403)
      expect(response.json().error.code).toBe('FORBIDDEN')
    }
    const stored = await report({ siteUrl }, { ...root, 'x-canonry-stored-only': '1' })
    expect(stored.statusCode).toBe(403)
    expect(stored.json().error.code).toBe('STORED_ONLY_REFUSED')
    expect(google).not.toHaveBeenCalled()
    for (const headers of [root, { cookie: sessions.admin! }]) {
      const response = await report({ siteUrl }, headers)
      expect(response.statusCode, response.body).toBe(200)
      expect(response.headers['x-canonry-access']).toBe('live')
      expect(response.json()).toMatchObject({ siteUrl, rows: [], nextOffset: null })
    }
    expect(google).toHaveBeenCalledTimes(2)
  })

  it('reads the requested platform page and then the original website, keeping totals and scopes separate', async () => {
    const google = vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(Response.json({ responseAggregationType: 'byPage', rows: [
        { keys: ['2026-10-01'], clicks: 0, impressions: 27, ctr: 0 },
        { keys: ['2026-10-02'], clicks: 3, impressions: 12, ctr: 0.25 },
      ] }))
      .mockResolvedValueOnce(Response.json({ rows: [{ clicks: 7, impressions: 20, ctr: 0.35, position: 2.1 }] }))
    const page = await report({ siteUrl, limit: '1', offset: '2' })
    expect(page.statusCode, page.body).toBe(200)
    expect(gscReportDtoSchema.parse(page.json())).toEqual({
      ...dates, siteUrl, scope: 'generativeAi', type: 'web', dimension: 'date', limit: 1, offset: 2, nextOffset: 3,
      responseAggregationType: 'byPage', rows: [{ key: '2026-10-01', clicks: 0, impressions: 27, ctr: 0, position: null }],
    })
    expect(String(google.mock.calls[0]![0])).toContain(encodeURIComponent(siteUrl))
    expect(JSON.parse(String(google.mock.calls[0]![1]?.body))).toMatchObject({ scope: 'generativeAi', dimensions: ['date'], rowLimit: 2, startRow: 2 })
    const total = await report({ scope: 'overall', dimension: 'total', limit: '1' })
    expect(total.json()).toMatchObject({
      siteUrl: website, scope: 'overall', nextOffset: null,
      rows: [{ key: null, clicks: 7, impressions: 20, ctr: 0.35, position: 2.1 }],
    })
    expect(String(google.mock.calls[1]![0])).toContain(encodeURIComponent(website))
  })

  it('keeps AI totals and the full calendar independent of paged platform URLs and compares matching Google totals', async () => {
    const range = { startDate: '2026-11-01', endDate: '2026-11-03', type: 'webMultimodal' }
    const requests: unknown[] = []
    const google = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, options) => {
      const request = JSON.parse(String(options?.body))
      requests.push({ ...request, url: String(url) })
      if (request.dimensions[0] === 'page') return Response.json({ responseAggregationType: 'byPage', rows: [
        { keys: ['https://www.tiktok.com/@publisher/video/762354930102'], clicks: 2, impressions: 80, ctr: 0.025 },
        { keys: ['https://www.tiktok.com/@publisher/video/762354930103'], clicks: 1, impressions: 50, ctr: 0.02 },
      ] })
      if (request.dimensions[0] === 'date') return Response.json({ responseAggregationType: 'byProperty', rows: [
        { keys: ['2026-11-03'], clicks: 6, impressions: 120, ctr: 0.05 },
        { keys: ['2026-11-01'], clicks: 0, impressions: 80, ctr: 0 },
      ] })
      return Response.json({ responseAggregationType: 'byProperty', rows: [
        request.scope === 'overall' ? { clicks: 11, impressions: 400, ctr: 0.0275, position: 7.4 }
          : { clicks: 6, impressions: 200, ctr: 0.03 },
      ] })
    })
    const response = await report({ ...range, siteUrl, view: 'dashboard', dimension: 'page', limit: '1', offset: '1' })
    expect(response.statusCode, response.body).toBe(200)
    expect(google).toHaveBeenCalledTimes(4)
    for (const request of requests) expect(request).toMatchObject({ ...range, url: expect.stringContaining(encodeURIComponent(siteUrl)) })
    expect(requests).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'generativeAi', dimensions: ['page'], startRow: 1, rowLimit: 2 }),
      expect.objectContaining({ scope: 'generativeAi', dimensions: ['date'], startRow: 0 }),
      expect.objectContaining({ scope: 'generativeAi', dimensions: [], startRow: 0 }),
      expect.objectContaining({ scope: 'overall', dimensions: [], startRow: 0 }),
    ]))
    const data = gscReportDtoSchema.parse(response.json())
    expect(data.rows).toEqual([{ key: 'https://www.tiktok.com/@publisher/video/762354930102', clicks: 2, impressions: 80, ctr: 0.025, position: null }])
    expect(data.nextOffset).toBe(2)
    expect(data.dashboard).toEqual({
      totals: { clicks: 6, impressions: 200, ctr: 0.03, position: null },
      daily: [
        { date: '2026-11-01', clicks: 0, impressions: 80, ctr: 0, position: null },
        { date: '2026-11-03', clicks: 6, impressions: 120, ctr: 0.05, position: null },
      ],
      overall: { clicks: 11, impressions: 400, ctr: 0.0275, position: 7.4 },
      clickShare: 0.54545455, impressionShare: 0.5,
    })
    expect(formatPercent(data.dashboard!.clickShare, 'fraction')).toBe('54.5%')
  })

  it.each([
    ['zero clicks and all impressions', 0, 12, 2, 12, 'byProperty', 0, 1],
    ['zero denominator', 0, 12, 0, 48, 'byProperty', null, 0.25],
    ['inconsistent counts', 3, 20, 2, 19, 'byProperty', null, null],
    ['different grouping', 1, 12, 2, 13, 'byPage', null, null],
    ['unavailable comparison', 1, 12, 2, 13, null, null, null],
  ] as const)('reports AI shares without inventing data for %s', async (_, clicks, impressions, allClicks, allImpressions, grouping, clickShare, impressionShare) => {
    const google = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
      const request = JSON.parse(String(options?.body))
      if (request.scope === 'overall') return grouping
        ? Response.json({ responseAggregationType: grouping, rows: [{ clicks: allClicks, impressions: allImpressions, ctr: allClicks / allImpressions }] })
        : Response.json({ error: { message: 'No access' } }, { status: 403 })
      if (request.dimensions.length) return Response.json({})
      return Response.json({ responseAggregationType: 'byProperty', rows: [{ clicks, impressions, ctr: clicks / impressions }] })
    })
    const result = await report({ view: 'dashboard', dimension: 'total' })
    expect(result.statusCode, result.body).toBe(200)
    expect(result.json()).toMatchObject({ rows: [{ clicks, impressions }], dashboard: {
      totals: { clicks, impressions }, daily: [], overall: grouping ? { clicks: allClicks, impressions: allImpressions } : null,
      clickShare, impressionShare,
    } })
    expect(google).toHaveBeenCalledTimes(3)
  })

  it('reuses complete daily and overall reads for a paged overall dashboard and leaves missing totals absent', async () => {
    const google = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
      const request = JSON.parse(String(options?.body))
      return Response.json(request.dimensions.length ? { rows: [
        { keys: ['2026-08-05'], clicks: 4, impressions: 50, ctr: 0.08, position: 6 },
        { keys: ['2026-08-06'], clicks: 8, impressions: 100, ctr: 0.08, position: 4 },
      ] } : {})
    })
    const response = await report({ view: 'dashboard', scope: 'overall', offset: '1', limit: '1' })
    expect(response.json()).toMatchObject({
      rows: [{ key: '2026-08-06', clicks: 8 }], nextOffset: null,
      dashboard: { totals: null, overall: null, clickShare: null, impressionShare: null, daily: [{ position: 6 }, { position: 4 }] },
    })
    expect(google).toHaveBeenCalledTimes(2)
  })

  it.each([{}, { view: 'dashboard' }] as Record<string, string>[])('rejects duplicate, impossible and out-of-window days for %j', async options => {
    let second = '2026-11-03'
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, options) => {
      const request = JSON.parse(String(options?.body))
      return Response.json(request.dimensions.length ? { rows: [
        { keys: ['2026-11-01'], clicks: 4, impressions: 50, ctr: 0.08 },
        { keys: [second], clicks: 6, impressions: 50, ctr: 0.12 },
      ] } : {})
    })
    expect((await report(options)).statusCode).toBe(200)
    for (second of ['2026-11-01', '2026-09-31', '2026-12-01']) {
      const response = await report(options)
      expect(response.statusCode, response.body).toBe(502)
      expect(response.json().error.code).toBe('PROVIDER_ERROR')
    }
  })

  it.each(['reconnect', 'parallel refresh'])('keeps the winning Google credentials after a %s', async event => {
    const before = { ...connection }
    const grantId = '46804183-3624-4c3e-ace8-b985772db34a'
    const started = Promise.withResolvers<void>()
    const refreshed = Promise.withResolvers<Response>()
    const google = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(() => {
      started.resolve()
      return refreshed.promise
    }).mockResolvedValueOnce(Response.json({ access_token: 'new-access', expires_in: 3600 }))
      .mockImplementation(async () => Response.json({}))
    try {
      connection.grantId = grantId
      connection.tokenExpiresAt = '2020-01-01T00:00:00Z'
      const pending = report({}).then(response => response)
      await started.promise
      if (event === 'reconnect') {
        const start = await app.inject({ method: 'POST', url: '/api/v1/projects/owner/google/connect', headers: root, payload: { type: 'gsc' } })
        expect(start.statusCode, start.body).toBe(200)
        const { authUrl, redirectUri } = start.json()
        const callback = new URL(redirectUri)
        callback.search = new URLSearchParams({ state: new URL(authUrl).searchParams.get('state')!, code: 'test' }).toString()
        const connected = await app.inject({ method: 'GET', url: callback.pathname + callback.search })
        expect(connected.statusCode, connected.body).toBe(200)
      } else {
        expect((await report({})).statusCode).toBe(200)
      }
      expect(connection.refreshToken).toBe(before.refreshToken)
      refreshed.resolve(Response.json({ access_token: 'stale-access', expires_in: 3600 }))
      const late = await pending
      if (event === 'reconnect') {
        expect(late.statusCode, late.body).toBe(409)
        expect(late.json().error.code).toBe('OPERATION_IN_PROGRESS')
        expect(google).toHaveBeenCalledTimes(2)
        expect((await report({})).statusCode).toBe(200)
      } else {
        expect(late.statusCode, late.body).toBe(200)
        expect(google).toHaveBeenCalledTimes(4)
      }
      expect(connection.accessToken).toBe('new-access')
      for (const [, init] of google.mock.calls.slice(2)) expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer new-access')
      const connections = await app.inject({ method: 'GET', url: '/api/v1/projects/owner/google/connections', headers: root })
      expect(connections.statusCode, connections.body).toBe(200)
      const [saved] = connections.json()
      const dto = googleConnectionDtoSchema.parse(saved)
      expect(dto.propertyId).toBe(website)
      expect(dto.grantId).toBe(connection.grantId)
      if (event === 'reconnect') expect(dto.grantId).not.toBe(grantId)
      else expect(dto.grantId).toBe(grantId)
      expect(saved).not.toHaveProperty('accessToken')
      expect(saved).not.toHaveProperty('refreshToken')
    } finally {
      connection = before
    }
  })

  it('rejects unavailable dates, invalid breakdowns and arbitrary website overrides before any upstream call', async () => {
    const google = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({}))
    for (const options of [
      { startDate: '2026-05-17' }, { endDate: '2026-02-30' }, { startDate: '2026-12-01' },
      { siteUrl: 'sc-domain:another.example' }, { siteUrl: 'sc-creator-profile:' }, { query: 'best hotels' },
      { dimension: 'query' }, { type: 'news' }, { limit: '1e2' }, { offset: '-1' },
      { view: 'chart' }, { view: 'dashboard', startDate: '2020-01-01', scope: 'overall' },
    ]) {
      const response = await report(options)
      expect(response.statusCode, response.body).toBe(400)
      expect(response.json().error.code).toBe('VALIDATION_ERROR')
    }
    expect(google).not.toHaveBeenCalled()
    const overall = await report({ startDate: '2026-05-17', type: 'news', scope: 'overall', dimension: 'query' })
    expect(overall.statusCode, overall.body).toBe(200)
    expect(google).toHaveBeenCalledOnce()
  })
})
