import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  apiKeys, bingCoverageSnapshots, bingKeywordDemand, bingQueryStats, gscDataWatermarks, gscDailyTotals, gscUrlInspections,
 projects, runs, sitemapListSyncs,
} from '@canonry/canonry-db'
import { apiRoutes, hashApiKey } from '../src/index.js'
import type { GoogleConnectionRecord } from '../src/google.js'
import type { BingConnectionRecord } from '../src/bing.js'

const date = '2026-04-01'
const now = date + 'T00:00:00Z'
const domain = 'example.com'
const oldSite = 'https://example.com/'
const newSite = 'https://example.com/new/'
const sitemap = 'https://example.com/custom-map.xml'

function fixture(skipAuth = true) {
  const db = createTestDatabase()
  const app = Fastify()
  let google: GoogleConnectionRecord | undefined = {
    domain, connectionType: 'gsc', propertyId: oldSite, sitemapUrl: sitemap, accessToken: 'test', refreshToken: 'test',
    tokenExpiresAt: '2099-01-01T00:00:00Z', createdAt: now, updatedAt: now,
  }
  let bing: BingConnectionRecord | undefined = { domain, apiKey: 'test', siteUrl: oldSite, createdAt: now, updatedAt: now }
  app.register(apiRoutes, {
    db, skipAuth, googleStateSecret: 'test-google-state-secret',
    getGoogleAuthConfig: () => ({ clientId: 'test', clientSecret: 'test' }),
    googleConnectionStore: {
      getConnection: () => google,
      listConnections: () => google ? [google] : [],
      upsertConnection: record => google = record,
      updateConnection: (_domain, _type, patch) => google && Object.assign(google, patch),
      deleteConnection: () => {
        google = undefined
        return true
      },
    },
    bingConnectionStore: {
      getConnection: () => bing,
      upsertConnection: record => bing = record,
      updateConnection: (_domain, patch) => bing && Object.assign(bing, patch),
      deleteConnection: () => {
        bing = undefined
        return true
      },
    },
  })
  for (const id of ['owner', 'sibling', 'unrelated']) {
    db.insert(projects).values({ id, name: id, displayName: id, canonicalDomain: id === 'unrelated' ? 'elsewhere.test' : domain, country: 'US', language: 'en', createdAt: now, updatedAt: now }).run()
    db.insert(gscDailyTotals).values({ id, projectId: id, date, clicks: 7, impressions: 9, position: '2', createdAt: now }).run()
    db.insert(gscDataWatermarks).values({ projectId: id, dataThroughDate: date, updatedAt: now }).run()
    db.insert(bingQueryStats).values({ id, projectId: id, date, query: 'old site', clicks: 7, impressions: 9, syncedAt: now }).run()
    db.insert(bingKeywordDemand).values({ id, projectId: id, date, query: 'market demand', country: 'US', language: 'en', impressions: 11, broadImpressions: 15, syncedAt: now }).run()
    for (const engine of ['google', 'bing']) db.insert(sitemapListSyncs).values({ projectId: id, engine, syncedAt: now }).run()
  }
  return { app, db }
}

it('checks shared sitemap authority before discovery and again before saving its result', async () => {
  const { app, db } = fixture(false)
  onTestFinished(async () => {
    vi.restoreAllMocks()
    await app.close()
    db.$client.close()
  })
  const credentials = (id: string, projectId: string | null) => {
    const token = 'cnry_sitemap_' + id
    db.insert(apiKeys).values({
      id, name: id, projectId, scopes: ['*'], keyHash: hashApiKey(token), keyPrefix: token.slice(0, 8), createdAt: now,
    }).run()
    return { authorization: 'Bearer ' + token }
  }
  const limited = credentials('limited', 'owner')
  const admin = credentials('admin', null)
  const base = '/api/v1/projects/owner/google'
  const set = (headers: typeof admin) => app.inject({
    method: 'PUT', url: base + '/connections/gsc/sitemap', headers, payload: { sitemapUrl: 'https://example.com/new.xml' },
  })
  const discover = (headers: typeof admin) => app.inject({ method: 'POST', url: base + '/gsc/discover-sitemaps', headers })
  const saved = async () => (await app.inject({ method: 'GET', url: base + '/connections', headers: admin })).json()[0].sitemapUrl
  const found = 'https://example.com/discovered.xml'
  const fetch = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ sitemap: [{ path: found }] }))
  for (const action of [set, discover]) {
    const refusal = await action(limited)
    expect(refusal.statusCode).toBe(403)
    expect(refusal.json().error.code).toBe('FORBIDDEN')
  }
  expect(fetch).not.toHaveBeenCalled()
  expect(await saved()).toBe(sitemap)
  expect((await set(admin)).statusCode).toBe(200)
  const moveSibling = (canonicalDomain: string) =>
    db.update(projects).set({ canonicalDomain }).where(eq(projects.id, 'sibling')).run()
  moveSibling('elsewhere.test')
  fetch.mockImplementationOnce(async () => {
    moveSibling(domain)
    return Response.json({ sitemap: [{ path: found }] })
  })
  const raced = await discover(limited)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(raced.statusCode).toBe(403)
  expect(raced.json().error.code).toBe('FORBIDDEN')
  expect(await saved()).toBe('https://example.com/new.xml')
  expect(db.select().from(runs).all()).toHaveLength(0)
  const accepted = await discover(admin)
  expect(accepted.statusCode).toBe(200)
  expect(await saved()).toBe(found)
  expect(db.select().from(runs).all()).toMatchObject([{ projectId: 'owner', kind: RunKinds['inspect-sitemap'] }])
})

describe('stored evidence after selecting a search property', () => {
  let context: ReturnType<typeof fixture>
  beforeEach(async () => {
    context = fixture()
    await context.app.ready()
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await context.app.close()
    context.db.$client.close()
  })

  it.each(['google', 'bing'] as const)('replacing the %s site waits for a shared sync and clears only evidence from the former site', async engine => {
    const { app, db } = context
    const isGoogle = engine === 'google'
    const select = (site: string) => isGoogle
      ? app.inject({ method: 'PUT', url: '/api/v1/projects/owner/google/connections/gsc/property', payload: { propertyId: site } })
      : app.inject({ method: 'POST', url: '/api/v1/projects/owner/bing/set-site', payload: { siteUrl: site } })
    const table = isGoogle ? gscDailyTotals : bingQueryStats
    const storedProjects = () => db.select({ id: table.projectId }).from(table).orderBy(table.projectId).all().map(row => row.id)
    db.insert(runs).values({ id: 'active', projectId: 'sibling', kind: isGoogle ? RunKinds['gsc-sync'] : RunKinds['bing-sync'], status: RunStatuses.running, trigger: RunTriggers.manual, createdAt: now }).run()
    expect((await select('https://EXAMPLE.com')).statusCode).toBe(200)
    expect((await select(newSite)).statusCode).toBe(409)
    expect(storedProjects()).toEqual(['owner', 'sibling', 'unrelated'])
    db.update(runs).set({ status: RunStatuses.completed }).where(eq(runs.id, 'active')).run()
    expect((await select(newSite)).statusCode).toBe(200)
    expect(storedProjects()).toEqual(['unrelated'])
    expect(db.select().from(sitemapListSyncs).where(eq(sitemapListSyncs.engine, engine)).all().map(row => row.projectId)).toEqual(['unrelated'])
    expect(db.select().from(sitemapListSyncs).where(eq(sitemapListSyncs.engine, isGoogle ? 'bing' : 'google')).all()).toHaveLength(3)
    expect(db.select().from(gscDataWatermarks).all()).toHaveLength(isGoogle ? 1 : 3)
    expect(db.select().from(bingKeywordDemand).all()).toHaveLength(3)
  })

  it('keeps Bing history through a disconnect, continues it on the same site and clears it on another', async () => {
    const { app, db } = context
    const bing = '/api/v1/projects/owner/bing'
    const stored = () => db.select({ id: bingQueryStats.projectId }).from(bingQueryStats).orderBy(bingQueryStats.projectId).all().map(row => row.id)
    const disconnect = async () => (await app.inject({ method: 'DELETE', url: `${bing}/disconnect` })).statusCode
    const kept = async (project: string) => (await app.inject({ method: 'GET', url: `/api/v1/projects/${project}/bing/status` })).json().keptHistory
    const coverage = async () => (await app.inject({ method: 'GET', url: '/api/v1/projects/owner/overview' })).json().scores.indexCoverage.value
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ d: [{ Url: oldSite, IsVerified: true }] }))
    const connect = async (siteUrl: string) => {
      expect((await app.inject({ method: 'POST', url: `${bing}/connect`, payload: { apiKey: 'another key' } })).statusCode).toBe(200)
      return (await app.inject({ method: 'POST', url: `${bing}/set-site`, payload: { siteUrl } })).statusCode
    }
    db.insert(bingCoverageSnapshots).values({ id: 'c', projectId: 'owner', date, indexed: 3, notIndexed: 1, unknown: 0, createdAt: now }).run()
    expect([await kept('owner'), await coverage()]).toEqual([null, '75.0%'])

    expect(await disconnect()).toBe(204)
    expect(stored()).toEqual(['owner', 'sibling', 'unrelated'])
    // Both projects shared the site. Its coverage and sitemap list are no longer today's.
    for (const project of ['owner', 'sibling']) expect(await kept(project)).toMatchObject({ siteUrl: oldSite })
    expect([await kept('unrelated'), await coverage()]).toEqual([null, 'No data'])
    expect(db.select().from(sitemapListSyncs).where(eq(sitemapListSyncs.engine, 'bing')).all().map(row => row.projectId)).toEqual(['unrelated'])

    expect(await connect('https://EXAMPLE.com')).toBe(200)
    expect(stored()).toEqual(['owner', 'sibling', 'unrelated'])
    expect([await kept('owner'), await kept('sibling'), await coverage()]).toEqual([null, null, '75.0%'])

    expect(await disconnect()).toBe(204)
    expect(await connect(newSite)).toBe(200)
    expect(stored()).toEqual(['unrelated'])
    expect([await kept('owner'), await coverage()]).toEqual([null, 'No data'])

    // Search Console still clears on disconnect, as its setup guide says.
    expect((await app.inject({ method: 'DELETE', url: '/api/v1/projects/owner/google/connections/gsc' })).statusCode).toBe(204)
    expect(db.select().from(gscDailyTotals).all().map(row => row.projectId)).toEqual(['unrelated'])
  })

  it('keeps a platform profile out of the shared website selection and consent flow', async () => {
    const { app, db } = context
    const base = '/api/v1/projects/owner/google'
    const profile = 'sc-creator-profile:youtube.com/channel/UC38IQsAvIsxxjztdMZQtwHA'
    const select = (propertyId: string) => app.inject({ method: 'PUT', url: base + '/connections/gsc/property', payload: { propertyId } })
    const connect = (propertyId: string) => app.inject({ method: 'POST', url: base + '/connect', payload: { type: 'gsc', propertyId } })
    for (const action of [select, connect]) {
      const blocked = await action(profile)
      expect(blocked.statusCode).toBe(400)
      expect(blocked.json().error.code).toBe('VALIDATION_ERROR')
      expect((await action(oldSite)).statusCode).toBe(200)
    }
    expect(db.select().from(gscDailyTotals).all()).toHaveLength(3)
    expect((await app.inject({ method: 'GET', url: base + '/connections' })).json()).toMatchObject([{ propertyId: oldSite, sitemapUrl: sitemap }])
  })

  it('discards a single URL inspection returned after the Google property changed', async () => {
    const { app, db } = context
    const started = Promise.withResolvers<void>()
    const result = Promise.withResolvers<Response>()
    vi.spyOn(globalThis, 'fetch').mockImplementation(() => {
      started.resolve()
      return result.promise
    })
    const inspection = app.inject({ method: 'POST', url: '/api/v1/projects/owner/google/gsc/inspect', payload: { url: oldSite } }).then(response => response)
    await started.promise
    expect((await app.inject({ method: 'PUT', url: '/api/v1/projects/owner/google/connections/gsc/property', payload: { propertyId: newSite } })).statusCode).toBe(200)
    result.resolve(Response.json({ inspectionResult: { indexStatusResult: { verdict: 'PASS' } } }))
    expect((await inspection).statusCode).toBe(409)
    expect(db.select().from(gscUrlInspections).all()).toEqual([])
  })

  it('never queues a sitemap discovered for a previous property', async () => {
    const { app, db } = context
    const base = '/api/v1/projects/owner/google'
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => {
      const change = await app.inject({ method: 'PUT', url: base + '/connections/gsc/property', payload: { propertyId: newSite } })
      expect(change.statusCode).toBe(200)
      return Response.json({ sitemap: [{ path: sitemap }] })
    })
    const response = await app.inject({ method: 'POST', url: base + '/gsc/discover-sitemaps' })
    expect(response.statusCode).toBe(409)
    expect(response.json().error.code).toBe('OPERATION_IN_PROGRESS')
    expect(db.select().from(runs).all()).toHaveLength(0)
    expect((await app.inject({ method: 'GET', url: base + '/connections' })).json()).toMatchObject([{ propertyId: newSite, sitemapUrl: null }])
  })

  it('keeps an authorized sitemap across Google consent and drops it when the selected property excludes it', async () => {
    const { app } = context
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ access_token: 'fresh', refresh_token: 'fresh', expires_in: 3600 }))
    const projectUrl = '/api/v1/projects/owner/google'
    const start = await app.inject({ method: 'POST', url: projectUrl + '/connect', payload: { type: 'gsc' } })
    const authorization = start.json<{ authUrl: string; redirectUri: string }>()
    const state = new URL(authorization.authUrl).searchParams.get('state')!
    const callback = new URL(authorization.redirectUri)
    callback.search = new URLSearchParams({ state, code: 'test' }).toString()
    expect((await app.inject({ method: 'GET', url: callback.pathname + callback.search })).statusCode).toBe(200)
    expect((await app.inject({ method: 'GET', url: projectUrl + '/connections' })).json()).toMatchObject([{ propertyId: oldSite, sitemapUrl: sitemap }])
    const select = (propertyId: string) => app.inject({ method: 'PUT', url: projectUrl + '/connections/gsc/property', payload: { propertyId } })
    expect((await select('sc-domain:example.com')).json()).toMatchObject({ sitemapUrl: sitemap })
    expect((await select(newSite)).json()).toMatchObject({ sitemapUrl: null })
  })
})
