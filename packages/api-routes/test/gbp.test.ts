import crypto from 'node:crypto'
import { describe, it, beforeEach, afterEach, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import Fastify from 'fastify'
import { eq, gte } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects, runs, gbpLocations, gbpDailyMetrics, gbpKeywordImpressions, gbpKeywordMonthly, gbpPlaceActions, gbpLodgingSnapshots, gbpAttributesSnapshots, gbpPlaceDetails, gbpReviews, gbpReviewRatings, auditLog, writeNegativeReviewMaxStars } from '@canonry/canonry-db'
import { AppError, gbpReviewListResponseSchema, shiftIsoCalendarDate, type GbpSummaryDto, type GoogleConnectionType } from '@canonry/canonry-contracts'
import { GBP_LOCATION_DATA_TABLES, googleRoutes, type GoogleRoutesOptions } from '../src/google.js'
import { authPlugin, hashApiKey } from '../src/auth.js'
import * as db from '@canonry/canonry-db'
import { getTableColumns, getTableName, is } from 'drizzle-orm'
import { SQLiteTable } from 'drizzle-orm/sqlite-core'

interface StoredConnection {
  grantId?: string
  domain: string
  connectionType: GoogleConnectionType
  propertyId?: string | null
  sitemapUrl?: string | null
  accessToken?: string
  refreshToken?: string | null
  tokenExpiresAt?: string | null
  scopes?: string[]
  gbpAccountName?: string | null
  createdByProjectId?: string | null
  createdAt: string
  updatedAt: string
}

function buildApp(withAuth = false) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gbp-routes-test-'))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createTestDatabase(dbPath)
  const connections: StoredConnection[] = []

  const app = Fastify()
  app.decorate('db', db)
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.statusCode).send(error.toJSON())
    }
    throw error
  })

  const options: GoogleRoutesOptions = {
    getGoogleAuthConfig: () => ({ clientId: 'client-id', clientSecret: 'client-secret' }),
    googleConnectionStore: {
      listConnections: (domain) => connections.filter(c => c.domain === domain),
      getConnection: (domain, connectionType) => connections.find(c => c.domain === domain && c.connectionType === connectionType),
      upsertConnection: (connection) => {
        const idx = connections.findIndex(c => c.domain === connection.domain && c.connectionType === connection.connectionType)
        if (idx === -1) connections.push(connection)
        else connections[idx] = connection
        return connection
      },
      updateConnection: (domain, connectionType, patch) => {
        const existing = connections.find(c => c.domain === domain && c.connectionType === connectionType)
        if (!existing) return undefined
        Object.assign(existing, patch)
        return existing
      },
      deleteConnection: (domain, connectionType) => {
        const idx = connections.findIndex(c => c.domain === domain && c.connectionType === connectionType)
        if (idx === -1) return false
        connections.splice(idx, 1)
        return true
      },
    },
    googleStateSecret: 'test-secret-32-bytes-long-enough!',
  }
  app.register(async api => {
    if (withAuth) await authPlugin(api)
    await api.register(googleRoutes, options)
  })

  function seedProject(name: string, canonicalDomain: string): string {
    const now = new Date().toISOString()
    const id = crypto.randomUUID()
    db.insert(projects).values({
      id, name,
      displayName: name,
      canonicalDomain,
      country: 'US',
      language: 'en',
      ownedDomains: '[]', tags: '[]', labels: '{}', providers: '[]', locations: '[]',
      defaultLocation: null,
      autoExtractBacklinks: 0,
      configSource: 'cli',
      configRevision: 1,
      createdAt: now, updatedAt: now,
    }).run()
    return id
  }

  function seedGbpConnection(domain: string, accessToken: string, expiresInSeconds = 3600, createdByProjectId: string | null = null) {
    const now = new Date().toISOString()
    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000).toISOString()
    connections.push({
      domain,
      connectionType: 'gbp',
      accessToken,
      refreshToken: 'refresh-token',
      tokenExpiresAt: expiresAt,
      scopes: ['https://www.googleapis.com/auth/business.manage'],
      createdByProjectId,
      createdAt: now,
      updatedAt: now,
    })
  }

  return { app, db, tmpDir, connections, seedProject, seedGbpConnection }
}

describe('shared GBP connection authority', () => {
  const domain = 'hotels.example.com'
  let ctx: ReturnType<typeof buildApp>
  let owner: string
  const headers = (id: string) => ({ authorization: 'Bearer cnry_gbp_' + id })
  beforeEach(async () => {
    ctx = buildApp(true)
    owner = ctx.seedProject('hotels', domain)
    for (const id of ['owner', 'admin']) {
      ctx.db.insert(db.apiKeys).values({
        id, name: id, projectId: id === 'owner' ? owner : null, scopes: ['*'],
        keyHash: hashApiKey('cnry_gbp_' + id), keyPrefix: 'cnry_gbp', createdAt: new Date().toISOString(),
      }).run()
    }
    await ctx.app.ready()
  })
  afterEach(async () => {
    vi.restoreAllMocks()
    await ctx.app.close()
    ctx.db.$client.close()
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
  })

  it.each(['gbp/connection', 'google/connections/gbp'])('limits shared removal via %s to an administrator and retires only the affected evidence', async route => {
    const sibling = ctx.seedProject('sibling', domain)
    const unrelated = ctx.seedProject('unrelated', 'other.example.com')
    const seed = (projectId: string) => ctx.db.insert(gbpDailyMetrics).values({
      id: crypto.randomUUID(), projectId, locationName: 'locations/1', date: '2026-05-01', metric: 'WEBSITE_CLICKS', value: 7, syncRunId: null,
    }).run()
    const stored = () => ctx.db.select().from(gbpDailyMetrics).all().map(row => row.projectId).sort()
    const remove = (id: string, confirmShared?: string) => ctx.app.inject({
      method: 'DELETE', url: '/projects/hotels/' + route, headers: headers(id), query: confirmShared ? { confirmShared } : {},
    })
    seed(sibling)
    seed(unrelated)
    const absent = await remove('owner')
    expect(absent.statusCode).toBe(route === 'gbp/connection' ? 204 : 404)
    if (route !== 'gbp/connection') expect(absent.json().error.code).toBe('NOT_FOUND')
    expect(stored()).toEqual([sibling, unrelated].sort())
    seed(owner)
    ctx.seedGbpConnection(domain, 'original', 3600, owner)
    const refused = await remove('owner')
    expect(refused.statusCode).toBe(403)
    expect(refused.json().error.code).toBe('FORBIDDEN')
    expect(stored()).toEqual([owner, sibling, unrelated].sort())
    expect(ctx.connections).toMatchObject([{ accessToken: 'original' }])
    const preview = await remove('admin')
    expect(preview.statusCode).toBe(400)
    expect(preview.json().error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { reason: 'gbp-shared-disconnect-unconfirmed', affectedProjects: ['hotels', 'sibling'] },
    })
    const confirmation = preview.json().error.details.confirmShared
    const added = ctx.seedProject('additional', domain)
    seed(added)
    const changed = await remove('admin', confirmation)
    expect(changed.statusCode).toBe(400)
    expect(changed.json().error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { reason: 'gbp-shared-disconnect-unconfirmed', affectedProjects: ['additional', 'hotels', 'sibling'] },
    })
    expect(changed.json().error.details.confirmShared).not.toBe(confirmation)
    expect(stored()).toEqual([owner, sibling, added, unrelated].sort())
    expect(ctx.connections).toMatchObject([{ accessToken: 'original' }])
    expect((await remove('admin', changed.json().error.details.confirmShared)).statusCode).toBe(204)
    expect(stored()).toEqual([unrelated])
    expect(ctx.connections).toEqual([])
  })

  it.each(['gbp/connection', 'google/connections/gbp'])('keeps the shared grant when %s evidence cleanup rolls back', async route => {
    const sibling = ctx.seedProject('sibling', domain)
    const unrelated = ctx.seedProject('unrelated', 'other.example.com')
    const seed = (projectId: string) => ctx.db.insert(gbpDailyMetrics).values({
      id: crypto.randomUUID(), projectId, locationName: 'locations/1', date: '2026-05-01', metric: 'WEBSITE_CLICKS', value: 7, syncRunId: null,
    }).run()
    seed(owner)
    seed(sibling)
    seed(unrelated)
    ctx.seedGbpConnection(domain, 'original', 3600, owner)
    const stored = () => ctx.db.select().from(gbpDailyMetrics).all().map(row => row.projectId).sort()
    const remove = (confirmShared?: string) => ctx.app.inject({
      method: 'DELETE', url: '/projects/hotels/' + route, headers: headers('admin'), query: confirmShared ? { confirmShared } : {},
    })
    const preview = await remove()
    expect(preview.statusCode).toBe(400)
    const confirmation = preview.json().error.details.confirmShared

    const transaction = ctx.db.transaction.bind(ctx.db)
    const fail = vi.spyOn(ctx.db, 'transaction').mockImplementation(((fn: (tx: typeof ctx.db) => unknown) => transaction((tx) => {
      const removeRows = tx.delete.bind(tx)
      let failed = false
      tx.delete = ((table: Parameters<typeof tx.delete>[0]) => {
        if (!failed) {
          failed = true
          throw new Error('evidence clear failed')
        }
        return removeRows(table)
      }) as typeof tx.delete
      return fn(tx)
    })) as typeof ctx.db.transaction)

    const failed = await remove(confirmation)
    expect(failed.statusCode).toBe(500)
    expect(failed.json().message).toBe('evidence clear failed')
    fail.mockRestore()
    expect(ctx.connections).toMatchObject([{ accessToken: 'original' }])
    expect(stored()).toEqual([owner, sibling, unrelated].sort())

    expect((await remove(confirmation)).statusCode).toBe(204)
    expect(stored()).toEqual([unrelated])
    expect(ctx.connections).toEqual([])
  })

  it('rechecks shared GBP authorization after the Google token exchange', async () => {
    ctx.seedGbpConnection(domain, 'original', 3600, owner)
    const start = (id: string) => ctx.app.inject({
      method: 'POST', url: '/projects/hotels/google/connect', headers: headers(id), payload: { type: 'gbp' },
    })
    const finish = (authUrl: string) => ctx.app.inject({
      url: '/google/callback', query: { state: new URL(authUrl).searchParams.get('state')!, code: 'exchange' },
    })
    const exchange = () => Response.json({ access_token: 'replacement', refresh_token: 'new-refresh', expires_in: 3600 })
    const answers = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => exchange())
    const grant = ctx.connections[0]!
    for (const change of [
      () => { grant.createdByProjectId = 'deleted' },
      () => { ctx.seedProject('sibling', domain) },
    ]) {
      answers.mockImplementationOnce(async () => {
        change()
        return exchange()
      })
      const initial = await start('owner')
      expect(initial.statusCode).toBe(200)
      const denied = await finish(initial.json().authUrl)
      expect(denied.statusCode).toBe(403)
      expect(denied.body).toContain('that another project made or uses, requires an instance administrator')
      const remove = await ctx.app.inject({ method: 'DELETE', url: '/projects/hotels/gbp/connection', headers: headers('owner') })
      for (const refused of [await start('owner'), remove]) {
        expect(refused.statusCode).toBe(403)
        expect(refused.json().error.code).toBe('FORBIDDEN')
      }
      expect(ctx.connections).toMatchObject([{ accessToken: 'original' }])
      grant.createdByProjectId = owner
    }
    const approved = await start('admin')
    expect(approved.statusCode).toBe(200)
    expect((await finish(approved.json().authUrl)).statusCode).toBe(200)
    expect(ctx.connections).toMatchObject([{ accessToken: 'replacement', createdByProjectId: owner }])
  })
})

describe('GBP routes (Phase 1)', () => {
  let ctx: ReturnType<typeof buildApp>
  let fetchSpy: ReturnType<typeof vi.fn>
  let origFetch: typeof globalThis.fetch

  beforeEach(async () => {
    ctx = buildApp()
    await ctx.app.ready()
    origFetch = globalThis.fetch
    fetchSpy = vi.fn()
    globalThis.fetch = fetchSpy as unknown as typeof globalThis.fetch
  })

  afterEach(async () => {
    globalThis.fetch = origFetch
    await ctx.app.close()
    fs.rmSync(ctx.tmpDir, { recursive: true, force: true })
  })

  function mockGoogleResponses(opts: {
    accounts?: Array<{ name: string; accountName?: string }>
    locations?: Array<{
      name: string; title?: string; websiteUri?: string
      categories?: { primaryCategory?: { displayName?: string }; additionalCategories?: Array<{ displayName?: string }> }
      profile?: { description?: string }
      serviceArea?: Record<string, unknown>
      regularHours?: Record<string, unknown>
      phoneNumbers?: { primaryPhone?: string }
      openInfo?: { status?: string; openingDate?: { year?: number; month?: number; day?: number } }
      metadata?: { placeId?: string; mapsUri?: string }
    }>
  }) {
    fetchSpy.mockImplementation((url: string) => {
      // Route on the exact hostname, not a substring of the full URL — a
      // substring match would also accept a wrong host that merely carries the
      // API domain in its path (e.g. evil.example/mybusinessbusinessinformation.googleapis.com),
      // masking a production bug where the client builds a URL against the wrong host.
      let hostname: string
      try {
        hostname = new URL(url).hostname
      } catch {
        throw new Error(`Unexpected fetch URL: ${url}`)
      }
      if (hostname === 'mybusinessaccountmanagement.googleapis.com') {
        return Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify({ accounts: opts.accounts ?? [] }) })
      }
      if (hostname === 'mybusinessbusinessinformation.googleapis.com') {
        return Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify({ locations: opts.locations ?? [] }) })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    })
  }

  // Account-aware mock: routes the locations call by the account in its request
  // path ("…/accounts/{n}/locations") so account-selection tests can return a
  // different location set per account.
  function mockAccountsAndLocations(opts: {
    accounts: Array<{ name: string; accountName?: string }>
    locationsByAccount: Record<string, Array<{ name: string; title?: string }>>
  }) {
    fetchSpy.mockImplementation((url: string) => {
      let parsed: URL
      try { parsed = new URL(url) } catch { throw new Error(`Unexpected fetch URL: ${url}`) }
      if (parsed.hostname === 'mybusinessaccountmanagement.googleapis.com') {
        return Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify({ accounts: opts.accounts }) })
      }
      if (parsed.hostname === 'mybusinessbusinessinformation.googleapis.com') {
        const account = parsed.pathname.match(/(accounts\/[^/]+)\/locations/)?.[1] ?? ''
        return Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify({ locations: opts.locationsByAccount[account] ?? [] }) })
      }
      throw new Error(`Unexpected fetch URL: ${url}`)
    })
  }

  describe('POST /gbp/locations/discover', () => {
    it.each(['disconnect', 'reconnect'])('discards an in-flight location response after %s', async change => {
      const domain = 'hotels.example.com'
      ctx.seedProject('hotels', domain)
      ctx.seedGbpConnection(domain, 'original')
      const original = ctx.connections[0]!
      original.grantId = 'first'
      original.gbpAccountName = 'accounts/123'
      const discover = () => ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: {} })
      fetchSpy.mockImplementationOnce(async () => {
        const removed = await ctx.app.inject({ method: 'DELETE', url: '/projects/hotels/gbp/connection' })
        expect(removed.statusCode).toBe(204)
        if (change === 'reconnect') {
          // Reconsent can retain the owner, creation timestamp and refresh token.
          ctx.connections.push({ ...original, grantId: 'second', gbpAccountName: 'accounts/456' })
        }
        return Response.json({ locations: [{ name: 'locations/retired', title: 'Previous account' }] })
      })
      const stale = await discover()
      expect(stale.statusCode).toBe(409)
      expect(stale.json().error.code).toBe('OPERATION_IN_PROGRESS')
      expect(ctx.db.select().from(gbpLocations).all()).toEqual([])
      if (change === 'reconnect') expect(ctx.connections[0]?.gbpAccountName).toBe('accounts/456')
      else ctx.seedGbpConnection(domain, 'new')
      mockGoogleResponses({
        accounts: [{ name: 'accounts/456' }],
        locations: [{ name: 'locations/current', title: 'Current account' }],
      })
      const retry = await discover()
      expect(retry.statusCode).toBe(200)
      expect(retry.json().locations).toMatchObject([{ locationName: 'locations/current' }])
    })

    it('uses the current owned domains when discovery returns', async () => {
      const domain = 'hotels.example.com'
      const id = ctx.seedProject('hotels', domain)
      ctx.seedGbpConnection(domain, 'original')
      ctx.connections[0]!.gbpAccountName = 'accounts/123'
      ctx.db.update(projects).set({ ownedDomains: ['sold.example'] }).where(eq(projects.id, id)).run()
      fetchSpy.mockImplementationOnce(async () => {
        ctx.db.update(projects).set({ ownedDomains: [] }).where(eq(projects.id, id)).run()
        return Response.json({ locations: [
          { name: 'locations/sold', websiteUri: 'https://sold.example/' },
          { name: 'locations/kept', websiteUri: 'https://hotels.example.com/' },
        ] })
      })
      const res = await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: { selectAllNew: true } })
      expect(res.statusCode).toBe(200)
      expect(res.json().locations).toEqual(expect.arrayContaining([
        expect.objectContaining({ locationName: 'locations/sold', selected: false, websiteMatchesProject: false }),
        expect.objectContaining({ locationName: 'locations/kept', selected: true, websiteMatchesProject: true }),
      ]))
    })

    it('discovers locations and persists them with default selection=true', async () => {
      ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      mockGoogleResponses({
        accounts: [{ name: 'accounts/123', accountName: 'Hotel Group' }],
        locations: [
          { name: 'locations/1', title: 'Hotel One', websiteUri: 'https://one.hotels.example.com', categories: { primaryCategory: { displayName: 'Hotel' } } },
          { name: 'locations/2', title: 'Hotel Two', categories: { primaryCategory: { displayName: 'Resort' } } },
        ],
      })

      const res = await ctx.app.inject({
        method: 'POST',
        url: '/projects/hotels/gbp/locations/discover',
        payload: {},
      })

      expect(res.statusCode).toBe(200)
      const body = res.json() as { locations: Array<{ locationName: string; selected: boolean; displayName: string }>; totalDiscovered: number; totalSelected: number }
      expect(body.totalDiscovered).toBe(2)
      expect(body.totalSelected).toBe(2)
      expect(body.locations.map(l => l.locationName).sort()).toEqual(['locations/1', 'locations/2'])
      expect(body.locations.every(l => l.selected)).toBe(true)
    })

    it('leaves a new location on another business\'s website unselected, even with selectAllNew', async () => {
      ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      mockGoogleResponses({
        accounts: [{ name: 'accounts/123' }],
        locations: [
          { name: 'locations/1', title: 'Hotel One', websiteUri: 'https://www.hotels.example.com/' },
          { name: 'locations/2', title: 'Other Business', websiteUri: 'https://other-business.example/' },
          { name: 'locations/3', title: 'No Website' },
        ],
      })

      const res = await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: { selectAllNew: true } })

      const body = res.json() as { totalSelected: number; locations: Array<{ locationName: string; selected: boolean; websiteMatchesProject: boolean | null }> }
      const state = Object.fromEntries(body.locations.map(l => [l.locationName, [l.selected, l.websiteMatchesProject]]))
      expect(state).toEqual({ 'locations/1': [true, true], 'locations/2': [false, false], 'locations/3': [true, null] })
      expect(body.totalSelected).toBe(2)
    })

    it('persists the Maps placeId + mapsUri from location metadata (#648)', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      mockGoogleResponses({
        accounts: [{ name: 'accounts/123' }],
        locations: [
          { name: 'locations/1', title: 'Hotel One', metadata: { placeId: 'ChIJoneplaceid', mapsUri: 'https://maps.google.com/?cid=1' } },
          { name: 'locations/2', title: 'Off-Maps Location' }, // no metadata → null
        ],
      })

      await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: {} })

      const rows = ctx.db.select().from(gbpLocations).where(eq(gbpLocations.projectId, projectId)).all()
      const one = rows.find(r => r.locationName === 'locations/1')!
      const two = rows.find(r => r.locationName === 'locations/2')!
      expect(one.placeId).toBe('ChIJoneplaceid')
      expect(one.mapsUri).toBe('https://maps.google.com/?cid=1')
      expect(two.placeId).toBeNull()
      expect(two.mapsUri).toBeNull()
    })

    it('persists the owner-content profile fields and surfaces them on the DTO', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      mockGoogleResponses({
        accounts: [{ name: 'accounts/123' }],
        locations: [{
          name: 'locations/1', title: 'Acme Coatings',
          categories: {
            primaryCategory: { displayName: 'Roofing contractor' },
            additionalCategories: [{ displayName: 'Insulation contractor' }, { displayName: 'Waterproofing service' }],
          },
          profile: { description: 'Commercial roof restoration and protective coatings.' },
          serviceArea: { businessType: 'CUSTOMER_LOCATION_ONLY' },
          regularHours: { periods: [{ openDay: 'MONDAY' }] },
          phoneNumbers: { primaryPhone: '(248) 555-0142' },
          openInfo: { status: 'OPEN', openingDate: { year: 2021, month: 12, day: 1 } },
        }],
      })

      const res = await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: {} })
      expect(res.statusCode).toBe(200)

      // The DB row carries the structured owner content (JSON columns parsed back).
      const row = ctx.db.select().from(gbpLocations).where(eq(gbpLocations.projectId, projectId)).all()[0]!
      expect(row.additionalCategories).toEqual(['Insulation contractor', 'Waterproofing service'])
      expect(row.description).toBe('Commercial roof restoration and protective coatings.')
      expect(row.serviceArea).toEqual({ businessType: 'CUSTOMER_LOCATION_ONLY' })
      expect(row.regularHours).toEqual({ periods: [{ openDay: 'MONDAY' }] })
      expect(row.primaryPhone).toBe('(248) 555-0142')
      expect(row.openStatus).toBe('OPEN')
      expect(row.openingDate).toBe('2021-12-01')

      // And the public location DTO surfaces them.
      const dto = (res.json() as { locations: Array<Record<string, unknown>> }).locations[0]!
      expect(dto.additionalCategories).toEqual(['Insulation contractor', 'Waterproofing service'])
      expect(dto.description).toBe('Commercial roof restoration and protective coatings.')
      expect(dto.primaryPhone).toBe('(248) 555-0142')
      expect(dto.openStatus).toBe('OPEN')
    })

    it('refreshes placeId on re-discover when Google later assigns one', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      // First discover: location not yet on Maps.
      mockGoogleResponses({ accounts: [{ name: 'accounts/123' }], locations: [{ name: 'locations/1', title: 'Hotel One' }] })
      await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: {} })
      expect(ctx.db.select().from(gbpLocations).where(eq(gbpLocations.projectId, projectId)).get()!.placeId).toBeNull()

      // Re-discover after Google assigns a Place ID.
      mockGoogleResponses({ accounts: [{ name: 'accounts/123' }], locations: [{ name: 'locations/1', title: 'Hotel One', metadata: { placeId: 'ChIJlater' } }] })
      await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: {} })
      expect(ctx.db.select().from(gbpLocations).where(eq(gbpLocations.projectId, projectId)).get()!.placeId).toBe('ChIJlater')
    })

    it('re-discover refreshes owner-content fields and clears ones Google no longer returns', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      // First discover: a location with full owner content.
      mockGoogleResponses({
        accounts: [{ name: 'accounts/123' }],
        locations: [{
          name: 'locations/1', title: 'Acme Coatings',
          categories: { primaryCategory: { displayName: 'Roofing contractor' }, additionalCategories: [{ displayName: 'Insulation contractor' }] },
          profile: { description: 'Original description.' },
          serviceArea: { businessType: 'CUSTOMER_LOCATION_ONLY' },
          phoneNumbers: { primaryPhone: '(248) 555-0142' },
          openInfo: { status: 'OPEN' },
        }],
      })
      await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: {} })

      // Re-discover: description + open state CHANGED; additionalCategories,
      // serviceArea, and phone REMOVED. Owner content is sync-not-merge (the
      // last Google response wins), so removed fields must clear, not linger.
      mockGoogleResponses({
        accounts: [{ name: 'accounts/123' }],
        locations: [{
          name: 'locations/1', title: 'Acme Coatings',
          categories: { primaryCategory: { displayName: 'Roofing contractor' } },
          profile: { description: 'Updated description.' },
          openInfo: { status: 'CLOSED_TEMPORARILY' },
        }],
      })
      await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: {} })

      const row = ctx.db.select().from(gbpLocations).where(eq(gbpLocations.projectId, projectId)).get()!
      // Changed fields refreshed:
      expect(row.description).toBe('Updated description.')
      expect(row.openStatus).toBe('CLOSED_TEMPORARILY')
      // Removed fields cleared:
      expect(row.additionalCategories).toEqual([])
      expect(row.serviceArea).toBeNull()
      expect(row.primaryPhone).toBeNull()
    })

    it('surfaces a pre-migration NULL owner-content row through the DTO defaults', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      // A row written before migration v81 — the 7 owner-content columns are NULL.
      const now = new Date().toISOString()
      ctx.db.insert(gbpLocations).values({
        id: 'loc-legacy', projectId, accountName: 'accounts/123', locationName: 'locations/9',
        displayName: 'Legacy Location', selected: true, createdAt: now, updatedAt: now,
      }).run()

      const res = await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/locations' })
      expect(res.statusCode).toBe(200)
      const dto = (res.json() as { locations: Array<Record<string, unknown>> }).locations.find(l => l.locationName === 'locations/9')!
      // The non-nullable array contract coalesces a NULL column to []; the rest stay null.
      expect(dto.additionalCategories).toEqual([])
      expect(dto.description).toBeNull()
      expect(dto.serviceArea).toBeNull()
      expect(dto.regularHours).toBeNull()
      expect(dto.primaryPhone).toBeNull()
      expect(dto.openStatus).toBeNull()
      expect(dto.openingDate).toBeNull()
    })

    it('respects selectAllNew=false for newly-discovered locations', async () => {
      ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      mockGoogleResponses({
        accounts: [{ name: 'accounts/123' }],
        locations: [{ name: 'locations/1', title: 'Hotel One' }],
      })

      const res = await ctx.app.inject({
        method: 'POST',
        url: '/projects/hotels/gbp/locations/discover',
        payload: { selectAllNew: false },
      })

      expect(res.statusCode).toBe(200)
      const body = res.json() as { totalSelected: number }
      expect(body.totalSelected).toBe(0)
    })

    it('preserves existing selection state on re-discover (idempotency)', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      mockGoogleResponses({
        accounts: [{ name: 'accounts/123' }],
        locations: [{ name: 'locations/1', title: 'Hotel One' }],
      })

      // First discover — selected=true by default
      await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: {} })
      // Manually deselect
      ctx.db.update(gbpLocations)
        .set({ selected: false, updatedAt: new Date().toISOString() })
        .where(eq(gbpLocations.projectId, projectId))
        .run()

      // Re-discover with selectAllNew=true should NOT overwrite the deselected location
      const res = await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: { selectAllNew: true } })
      expect(res.statusCode).toBe(200)
      const body = res.json() as { locations: Array<{ selected: boolean }>; totalSelected: number }
      expect(body.totalSelected).toBe(0)
      expect(body.locations[0]!.selected).toBe(false)
    })

    it('returns 400 when no accounts are visible (instead of an unhandled crash)', async () => {
      ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      mockGoogleResponses({ accounts: [] })

      const res = await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: {} })
      expect(res.statusCode).toBe(400)
      expect(res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    })

    it('maps the 0-QPM access-form gate to a 429 QUOTA_EXCEEDED error (no retry)', async () => {
      ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      // `quota_limit_value: "0"` is the access-form gate. gbpFetchGet must
      // NOT retry this — the project hasn't been approved by Google, and
      // retrying just burns time. We verify that by mocking ONCE: if the
      // retry kicked in, the second fetch would resolve to undefined and
      // crash the test instead of producing a clean QUOTA_EXCEEDED.
      fetchSpy.mockResolvedValueOnce({
        ok: false,
        status: 429,
        text: async () => JSON.stringify({
          error: {
            code: 429,
            message: "Quota exceeded for quota metric 'Requests'",
            status: 'RESOURCE_EXHAUSTED',
            details: [{
              reason: 'RATE_LIMIT_EXCEEDED',
              metadata: { quota_limit_value: '0', quota_unit: '1/min/{project}' },
            }],
          },
        }),
      })

      const res = await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: {} })
      expect(res.statusCode).toBe(429)
      expect(res.json()).toMatchObject({ error: { code: 'QUOTA_EXCEEDED' } })
      // The message must call out the access-form gate, not generic rate limiting.
      expect((res.json() as { error: { message: string } }).error.message).toMatch(/access form pending approval/i)
      // Single call — no retry burn.
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    })

    // The per-minute cap passes, so once the retries run out it is the
    // provider's 502 (CLI exit 2), unlike the gate above (429, exit 1).
    it('maps a per-minute cap that outlasts the retries to a 502 provider rate limit', async () => {
      ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      // No jitter, so the five backoff sleeps take no time.
      const random = vi.spyOn(Math, 'random').mockReturnValue(0)
      fetchSpy.mockResolvedValue({
        ok: false,
        status: 429,
        text: async () => JSON.stringify({
          error: {
            code: 429,
            message: "Quota exceeded for quota metric 'Requests'",
            status: 'RESOURCE_EXHAUSTED',
            details: [{
              reason: 'RATE_LIMIT_EXCEEDED',
              metadata: { quota_limit_value: '300', quota_unit: '1/min/{project}' },
            }],
          },
        }),
      })

      try {
        const res = await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: {} })
        expect(res.statusCode).toBe(502)
        expect(res.json()).toEqual({
          error: {
            code: 'PROVIDER_ERROR',
            message: 'Google Business Profile API rate limit exceeded (300 QPM cap). Retries exhausted; try again shortly.',
            details: { reason: 'provider-rate-limited', upstreamStatus: 429, quotaLimitValue: 300 },
          },
        })
        // The first call and five retries.
        expect(fetchSpy).toHaveBeenCalledTimes(6)
      } finally {
        random.mockRestore()
      }
    })

    it('writes an audit log entry on successful discover', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      mockGoogleResponses({
        accounts: [{ name: 'accounts/123' }],
        locations: [{ name: 'locations/1', title: 'Hotel One' }],
      })

      await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: {} })

      const logs = ctx.db.select().from(auditLog).where(eq(auditLog.projectId, projectId)).all() as { action: string }[]
      expect(logs.some(l => l.action === 'gbp.locations.discovered')).toBe(true)
    })
  })

  describe('PUT /gbp/locations/:locationName/selection', () => {
    it('toggles selection and writes audit log', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      mockGoogleResponses({
        accounts: [{ name: 'accounts/123' }],
        locations: [{ name: 'locations/1', title: 'Hotel One' }],
      })
      await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: {} })

      const res = await ctx.app.inject({
        method: 'PUT',
        url: `/projects/hotels/gbp/locations/${encodeURIComponent('locations/1')}/selection`,
        payload: { selected: false },
      })
      expect(res.statusCode).toBe(200)
      expect(res.json()).toMatchObject({ locationName: 'locations/1', selected: false })

      const logs = ctx.db.select().from(auditLog).where(eq(auditLog.projectId, projectId)).all() as { action: string }[]
      expect(logs.some(l => l.action === 'gbp.location.deselected')).toBe(true)
    })

    // One row on every synced GBP surface for a project's location.
    function seedLocationData(projectId: string, locationName: string): void {
      ctx.db.insert(gbpDailyMetrics).values({ id: crypto.randomUUID(), projectId, locationName, date: '2026-05-01', metric: 'WEBSITE_CLICKS', value: 7, syncRunId: null }).run()
      ctx.db.insert(gbpKeywordImpressions).values({ id: crypto.randomUUID(), projectId, locationName, periodStart: '2025-06', periodEnd: '2026-05', keyword: 'hotel', valueCount: 100, valueThreshold: null, syncRunId: null }).run()
      ctx.db.insert(gbpKeywordMonthly).values({ id: crypto.randomUUID(), projectId, locationName, month: '2026-04', keyword: 'hotel', valueCount: 100, valueThreshold: null, syncRunId: null, syncedAt: '2026-05-01T00:00:00Z' }).run()
      ctx.db.insert(gbpPlaceActions).values({ id: crypto.randomUUID(), projectId, locationName, placeActionLinkName: `${locationName}/placeActionLinks/x`, placeActionType: 'BOOK', uri: 'https://book.example', isPreferred: true, providerType: 'MERCHANT', syncRunId: null }).run()
      ctx.db.insert(gbpLodgingSnapshots).values({ id: crypto.randomUUID(), projectId, locationName, contentHash: 'h1', attributes: {}, populatedGroupCount: 0, syncedAt: '2026-05-01T00:00:00Z', syncRunId: null }).run()
      ctx.db.insert(gbpAttributesSnapshots).values({ id: crypto.randomUUID(), projectId, locationName, contentHash: 'a1', attributes: [], attributeCount: 0, syncedAt: '2026-05-01T00:00:00Z', syncRunId: null }).run()
      ctx.db.insert(gbpPlaceDetails).values({ id: crypto.randomUUID(), projectId, locationName, placeId: `place-${locationName}`, contentHash: 'p1', tier: 'atmosphere', attributes: {}, syncedAt: '2026-05-01T00:00:00Z', syncRunId: null }).run()
      ctx.db.insert(gbpReviews).values({ id: crypto.randomUUID(), projectId, locationName, origin: 'gbp', reviewName: `accounts/123/${locationName}/reviews/r`, starRating: 1, updateTime: '2026-05-01T00:00:00.000Z', firstSeenAt: '2026-05-01T00:00:00.000Z', lastSeenAt: '2026-05-01T00:00:00.000Z', alertState: 'sent' }).run()
      ctx.db.insert(gbpReviewRatings).values({ id: crypto.randomUUID(), projectId, locationName, origin: 'gbp', rating: 4.1, reviewCount: 9, firstObservedAt: '2026-05-01T00:00:00.000Z', observedAt: '2026-05-01T00:00:00.000Z', alertState: 'baseline' }).run()
    }

    // Rows per synced surface for a project's location, in a fixed table order.
    function countLocationData(projectId: string, locationName: string): number[] {
      return [gbpDailyMetrics, gbpKeywordImpressions, gbpKeywordMonthly, gbpPlaceActions, gbpLodgingSnapshots, gbpAttributesSnapshots, gbpPlaceDetails, gbpReviews, gbpReviewRatings]
        .map(table => ctx.db.select().from(table).all().filter(row => row.projectId === projectId && row.locationName === locationName).length)
    }

    async function discoverTwoLocations(projectName: string, domain: string): Promise<string> {
      const projectId = ctx.seedProject(projectName, domain)
      ctx.seedGbpConnection(domain, 'valid-access-token')
      mockGoogleResponses({
        accounts: [{ name: 'accounts/123' }],
        locations: [{ name: 'locations/1', title: 'Hotel One' }, { name: 'locations/2', title: 'Other Business' }],
      })
      await ctx.app.inject({ method: 'POST', url: `/projects/${projectName}/gbp/locations/discover`, payload: {} })
      return projectId
    }

    function setSelection(projectName: string, locationName: string, selected: boolean) {
      return ctx.app.inject({
        method: 'PUT',
        url: `/projects/${projectName}/gbp/locations/${encodeURIComponent(locationName)}/selection`,
        payload: { selected },
      })
    }

    it('deselecting clears that location\'s synced data and keeps the location, its sibling and other projects', async () => {
      const projectId = await discoverTwoLocations('hotels', 'hotels.example.com')
      const otherProjectId = ctx.seedProject('other', 'other.example.com')
      seedLocationData(projectId, 'locations/1')
      seedLocationData(projectId, 'locations/2')
      // Another project tracking the same Google location keeps its copy.
      seedLocationData(otherProjectId, 'locations/2')

      const res = await setSelection('hotels', 'locations/2', false)

      expect(res.statusCode).toBe(200)
      expect(res.json()).toMatchObject({ locationName: 'locations/2', selected: false })
      expect(countLocationData(projectId, 'locations/2')).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0])
      expect(countLocationData(projectId, 'locations/1')).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1])
      expect(countLocationData(otherProjectId, 'locations/2')).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1])
      // The location row stays, so it can be selected again.
      const rows = ctx.db.select().from(gbpLocations).where(eq(gbpLocations.projectId, projectId)).all()
      expect(rows.map(r => [r.locationName, Boolean(r.selected)]).sort()).toEqual([['locations/1', true], ['locations/2', false]])
      const log = ctx.db.select().from(auditLog).where(eq(auditLog.projectId, projectId)).all()
        .find(l => l.action === 'gbp.location.deselected') as { entityId: string; diff: string | null } | undefined
      expect(log?.entityId).toBe('locations/2')
      expect(JSON.parse(log?.diff ?? 'null')).toEqual({ clearedLocationData: true })
    })

    it('a repeat deselect clears data an earlier deselect left behind', async () => {
      const projectId = await discoverTwoLocations('hotels', 'hotels.example.com')
      await setSelection('hotels', 'locations/2', false)
      // Rows stored for a location that was already deselected, as before this clearing existed.
      seedLocationData(projectId, 'locations/2')

      const res = await setSelection('hotels', 'locations/2', false)

      expect(res.statusCode).toBe(200)
      expect(countLocationData(projectId, 'locations/2')).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0])
    })

    it('selecting keeps stored data', async () => {
      const projectId = await discoverTwoLocations('hotels', 'hotels.example.com')
      await setSelection('hotels', 'locations/2', false)
      seedLocationData(projectId, 'locations/2')

      const res = await setSelection('hotels', 'locations/2', true)

      expect(res.json()).toMatchObject({ selected: true })
      expect(countLocationData(projectId, 'locations/2')).toEqual([1, 1, 1, 1, 1, 1, 1, 1, 1])
    })

    it('flags a location whose website is not one of the project\'s domains', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      ctx.db.update(projects).set({ ownedDomains: ['hotels-booking.example'] }).where(eq(projects.id, projectId)).run()
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      mockGoogleResponses({
        accounts: [{ name: 'accounts/123' }],
        locations: [
          { name: 'locations/1', title: 'Hotel One', websiteUri: 'https://www.hotels.example.com/' },
          { name: 'locations/2', title: 'Other Business', websiteUri: 'https://other-business.example/' },
          { name: 'locations/3', title: 'Booking Site', websiteUri: 'http://book.hotels-booking.example/rooms' },
          { name: 'locations/4', title: 'No Website' },
        ],
      })
      await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: { selectAllNew: false } })

      const list = await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/locations' })
      const flags = Object.fromEntries(list.json().locations.map((l: { locationName: string; websiteMatchesProject: boolean | null }) => [l.locationName, l.websiteMatchesProject]))
      expect(flags).toEqual({ 'locations/1': true, 'locations/2': false, 'locations/3': true, 'locations/4': null })

      const selected = await setSelection('hotels', 'locations/2', true)
      expect(selected.json()).toMatchObject({ selected: true, websiteMatchesProject: false, websiteDomain: 'other-business.example' })
    })

    it('clears every table keyed by location: a new one must join GBP_LOCATION_DATA_TABLES', () => {
      const tablesWithLocation = Object.values(db)
        .filter((value): value is SQLiteTable => is(value, SQLiteTable))
        .filter(table => 'locationName' in getTableColumns(table) && 'projectId' in getTableColumns(table))
        .map(table => getTableName(table))
        .filter(name => name !== 'gbp_locations')
        .sort()
      expect(GBP_LOCATION_DATA_TABLES.map(table => getTableName(table)).sort()).toEqual(tablesWithLocation)
    })

    it('returns 404 for an unknown location', async () => {
      ctx.seedProject('hotels', 'hotels.example.com')
      const res = await ctx.app.inject({
        method: 'PUT',
        url: `/projects/hotels/gbp/locations/${encodeURIComponent('locations/does-not-exist')}/selection`,
        payload: { selected: true },
      })
      expect(res.statusCode).toBe(404)
    })
  })

  describe('DELETE /gbp/connection', () => {
    it.each(['gbp/connection', 'google/connections/gbp'])('removes the connection and all discovered locations via %s', async route => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      mockGoogleResponses({
        accounts: [{ name: 'accounts/123' }],
        locations: [
          { name: 'locations/1' },
          { name: 'locations/2' },
        ],
      })
      await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: {} })

      // Seed synced performance data across every GBP surface so we can prove
      // disconnect clears the whole footprint, not just the location rows.
      ctx.db.insert(gbpDailyMetrics).values({ id: crypto.randomUUID(), projectId, locationName: 'locations/1', date: '2026-05-01', metric: 'WEBSITE_CLICKS', value: 7, syncRunId: null }).run()
      ctx.db.insert(gbpKeywordImpressions).values({ id: crypto.randomUUID(), projectId, locationName: 'locations/1', periodStart: '2025-06', periodEnd: '2026-05', keyword: 'hotel', valueCount: 100, valueThreshold: null, syncRunId: null }).run()
      ctx.db.insert(gbpKeywordMonthly).values({ id: crypto.randomUUID(), projectId, locationName: 'locations/1', month: '2026-04', keyword: 'hotel', valueCount: 100, valueThreshold: null, syncRunId: null, syncedAt: '2026-05-01T00:00:00Z' }).run()
      ctx.db.insert(gbpPlaceActions).values({ id: crypto.randomUUID(), projectId, locationName: 'locations/1', placeActionLinkName: 'locations/1/placeActionLinks/x', placeActionType: 'BOOK', uri: 'https://book.example', isPreferred: true, providerType: 'MERCHANT', syncRunId: null }).run()
      ctx.db.insert(gbpLodgingSnapshots).values({ id: crypto.randomUUID(), projectId, locationName: 'locations/1', contentHash: 'h1', attributes: {}, populatedGroupCount: 0, syncedAt: '2026-05-01T00:00:00Z', syncRunId: null }).run()
      ctx.db.insert(gbpAttributesSnapshots).values({ id: crypto.randomUUID(), projectId, locationName: 'locations/1', contentHash: 'a1', attributes: [{ name: 'attributes/has_wheelchair_accessible_entrance', valueType: 'BOOL', values: [true], unsetValues: [], uris: [] }], attributeCount: 1, syncedAt: '2026-05-01T00:00:00Z', syncRunId: null }).run()
      ctx.db.insert(gbpPlaceDetails).values({ id: crypto.randomUUID(), projectId, locationName: 'locations/1', placeId: 'ChIJlocation1', contentHash: 'p1', tier: 'atmosphere', attributes: { servesBreakfast: true }, syncedAt: '2026-05-01T00:00:00Z', syncRunId: null }).run()
      ctx.db.insert(gbpReviews).values({ id: crypto.randomUUID(), projectId, locationName: 'locations/1', origin: 'gbp', reviewName: 'accounts/123/locations/1/reviews/r', starRating: 2, updateTime: '2026-05-01T00:00:00.000Z', firstSeenAt: '2026-05-01T00:00:00.000Z', lastSeenAt: '2026-05-01T00:00:00.000Z', alertState: 'sent' }).run()
      ctx.db.insert(gbpReviewRatings).values({ id: crypto.randomUUID(), projectId, locationName: 'locations/1', origin: 'gbp', rating: 4.1, reviewCount: 9, firstObservedAt: '2026-05-01T00:00:00.000Z', observedAt: '2026-05-01T00:00:00.000Z', alertState: 'baseline' }).run()

      // Sanity: both locations persisted
      expect(ctx.db.select().from(gbpLocations).where(eq(gbpLocations.projectId, projectId)).all().length).toBe(2)
      // Sanity: connection exists
      expect(ctx.connections.find(c => c.domain === 'hotels.example.com' && c.connectionType === 'gbp')).toBeDefined()

      const res = await ctx.app.inject({ method: 'DELETE', url: '/projects/hotels/' + route })
      expect(res.statusCode).toBe(204)

      // gbp_locations rows for the project are gone
      expect(ctx.db.select().from(gbpLocations).where(eq(gbpLocations.projectId, projectId)).all().length).toBe(0)
      // Synced performance data is gone too — no stale rows survive a disconnect.
      expect(ctx.db.select().from(gbpDailyMetrics).where(eq(gbpDailyMetrics.projectId, projectId)).all().length).toBe(0)
      expect(ctx.db.select().from(gbpKeywordImpressions).where(eq(gbpKeywordImpressions.projectId, projectId)).all().length).toBe(0)
      expect(ctx.db.select().from(gbpKeywordMonthly).where(eq(gbpKeywordMonthly.projectId, projectId)).all().length).toBe(0)
      expect(ctx.db.select().from(gbpPlaceActions).where(eq(gbpPlaceActions.projectId, projectId)).all().length).toBe(0)
      expect(ctx.db.select().from(gbpLodgingSnapshots).where(eq(gbpLodgingSnapshots.projectId, projectId)).all().length).toBe(0)
      // Owner attributes and Places listing snapshots too, or /gbp/attributes and /gbp/places keep serving them.
      expect(ctx.db.select().from(gbpAttributesSnapshots).where(eq(gbpAttributesSnapshots.projectId, projectId)).all().length).toBe(0)
      expect(ctx.db.select().from(gbpPlaceDetails).where(eq(gbpPlaceDetails.projectId, projectId)).all().length).toBe(0)
      // Reviews and their rating history go too, so a reconnect starts from a fresh baseline.
      expect(ctx.db.select().from(gbpReviews).where(eq(gbpReviews.projectId, projectId)).all().length).toBe(0)
      expect(ctx.db.select().from(gbpReviewRatings).where(eq(gbpReviewRatings.projectId, projectId)).all().length).toBe(0)
      // Connection store entry is gone
      expect(ctx.connections.find(c => c.domain === 'hotels.example.com' && c.connectionType === 'gbp')).toBeUndefined()
    })

    it.each(['gbp/connection', 'google/connections/gbp'])('refuses to remove another project’s connection via %s and clears nothing, until that project is deleted', async route => {
      const ownerId = ctx.seedProject('hotels', 'hotels.example.com')
      const otherId = ctx.seedProject('hotels-rival', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token', 3600, ownerId)
      for (const projectId of [ownerId, otherId]) {
        ctx.db.insert(gbpDailyMetrics).values({ id: crypto.randomUUID(), projectId, locationName: 'locations/1', date: '2026-05-01', metric: 'WEBSITE_CLICKS', value: 7, syncRunId: null }).run()
      }

      const res = await ctx.app.inject({ method: 'DELETE', url: '/projects/hotels-rival/' + route })

      expect(res.statusCode).toBe(400)
      expect(res.json().error.code).toBe('VALIDATION_ERROR')
      expect(res.json().error.message).toBe('This Google GBP connection is owned by a different project. Disconnect from the owning project instead.')
      // The shared connection survives, and neither project's synced data was cleared.
      expect(ctx.connections.find(c => c.domain === 'hotels.example.com' && c.connectionType === 'gbp')).toBeDefined()
      expect(ctx.db.select().from(gbpDailyMetrics).where(eq(gbpDailyMetrics.projectId, ownerId)).all().length).toBe(1)
      expect(ctx.db.select().from(gbpDailyMetrics).where(eq(gbpDailyMetrics.projectId, otherId)).all().length).toBe(1)
      const logs = ctx.db.select().from(auditLog).where(eq(auditLog.projectId, otherId)).all() as { action: string }[]
      expect(logs.map(l => l.action)).not.toContain('gbp.disconnected')

      const connect = await ctx.app.inject({ method: 'POST', url: '/projects/hotels-rival/google/connect', payload: { type: 'gbp' } })
      expect(connect.json().error.message).toBe('This Google GBP connection is owned by a different project. Connect again from that project instead.')

      // Nobody else can remove what a deleted project left behind.
      ctx.db.delete(projects).where(eq(projects.id, ownerId)).run()
      expect((await ctx.app.inject({ method: 'DELETE', url: '/projects/hotels-rival/' + route })).statusCode).toBe(204)
      expect(ctx.connections).toEqual([])
    })

    it('requires fresh approval after the owner reconnects the same shared domain', async () => {
      const ownerId = ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedProject('hotels-rival', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token', 3600, ownerId)
      const remove = (confirmShared?: string) => ctx.app.inject({
        method: 'DELETE', url: '/projects/hotels/gbp/connection',
        query: confirmShared ? { confirmShared } : {},
      })
      const grant = ctx.connections[0]!
      grant.grantId = 'first'
      const preview = await remove()
      expect(preview.statusCode).toBe(400)
      expect(preview.json().error.code).toBe('VALIDATION_ERROR')
      const original = preview.json().error.details.confirmShared
      grant.grantId = 'replacement'
      const stale = await remove(original)
      expect(stale.statusCode).toBe(400)
      expect(stale.json().error).toMatchObject({ code: 'VALIDATION_ERROR', details: { reason: 'gbp-shared-disconnect-unconfirmed' } })
      expect(ctx.connections[0]?.grantId).toBe('replacement')
      expect((await remove(stale.json().error.details.confirmShared)).statusCode).toBe(204)
      expect(ctx.connections.find(c => c.domain === 'hotels.example.com' && c.connectionType === 'gbp')).toBeUndefined()
    })
  })

  describe('account selection (per project)', () => {
    it('reports a missing GBP connection on account discovery and sync without creating work', async () => {
      ctx.seedProject('hotels', 'hotels.example.com')

      for (const request of [
        { method: 'GET' as const, url: '/projects/hotels/gbp/accounts' },
        { method: 'POST' as const, url: '/projects/hotels/gbp/sync' },
      ]) {
        const res = await ctx.app.inject(request)
        expect(res.statusCode).toBe(400)
        expect(res.json()).toMatchObject({
          error: {
            code: 'INTEGRATION_NOT_CONNECTED',
            message: 'No GBP connection found for this project. Connect Google Business Profile from the project. From the CLI: `canonry gbp connect hotels`.',
            details: { reason: 'integration-not-connected', integration: 'gbp', remediation: 'Connect Google Business Profile from the project. From the CLI: `canonry gbp connect hotels`.' },
          },
        })
      }
      expect(ctx.db.select().from(runs).all()).toHaveLength(0)
      expect(fetchSpy).not.toHaveBeenCalled()
    })

    it('reports a rejected Google token as a reconnect error rather than a Canonry auth error', async () => {
      ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'rejected-google-token')
      fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({
        error: { code: 401, status: 'UNAUTHENTICATED', message: 'Invalid authentication credentials.' },
      }), { status: 401, headers: { 'content-type': 'application/json' } }))

      const res = await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/accounts' })

      expect(res.statusCode).toBe(403)
      expect(res.json()).toMatchObject({
        error: {
          code: 'FORBIDDEN',
          message: expect.stringMatching(/Reconnect Google Business Profile/),
          details: { reason: 'gbp-reconnect', upstreamStatus: 401 },
        },
      })
    })

    it('GET /gbp/accounts lists the accounts the connection can access', async () => {
      ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      mockAccountsAndLocations({
        accounts: [{ name: 'accounts/1', accountName: 'Hotel Group' }, { name: 'accounts/2', accountName: 'Other Biz' }],
        locationsByAccount: {},
      })
      const res = await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/accounts' })
      expect(res.statusCode).toBe(200)
      const body = res.json() as { accounts: { name: string; accountName: string | null }[]; total: number }
      expect(body.total).toBe(2)
      expect(body.accounts.map((a) => a.name)).toEqual(['accounts/1', 'accounts/2'])
      expect(body.accounts[0]!.accountName).toBe('Hotel Group')
    })

    it('discovers locations under an explicitly requested account (not just the first)', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      mockAccountsAndLocations({
        accounts: [{ name: 'accounts/1' }, { name: 'accounts/2' }],
        locationsByAccount: { 'accounts/2': [{ name: 'locations/9', title: 'Niche Hotel' }] },
      })
      const res = await ctx.app.inject({
        method: 'POST', url: '/projects/hotels/gbp/locations/discover',
        payload: { accountName: 'accounts/2' },
      })
      expect(res.statusCode).toBe(200)
      const rows = ctx.db.select().from(gbpLocations).where(eq(gbpLocations.projectId, projectId)).all()
      expect(rows.map((r) => r.locationName)).toEqual(['locations/9'])
      expect(rows.every((r) => r.accountName === 'accounts/2')).toBe(true)
    })

    it('rejects an account the connection cannot access', async () => {
      ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      mockAccountsAndLocations({ accounts: [{ name: 'accounts/1' }], locationsByAccount: {} })
      const res = await ctx.app.inject({
        method: 'POST', url: '/projects/hotels/gbp/locations/discover',
        payload: { accountName: 'accounts/999' },
      })
      expect(res.statusCode).toBe(400)
    })

    it('requires switchAccount to repoint a project, then clears the old account footprint', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      ctx.seedGbpConnection('hotels.example.com', 'valid-access-token')
      mockAccountsAndLocations({
        accounts: [{ name: 'accounts/1' }, { name: 'accounts/2' }],
        locationsByAccount: { 'accounts/1': [{ name: 'locations/1' }], 'accounts/2': [{ name: 'locations/2' }] },
      })
      // Initial discover under accounts/1, plus a synced metric for its location.
      await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: { accountName: 'accounts/1' } })
      ctx.db.insert(gbpDailyMetrics).values({ id: crypto.randomUUID(), projectId, locationName: 'locations/1', date: '2026-05-01', metric: 'WEBSITE_CLICKS', value: 5, syncRunId: null }).run()
      ctx.db.insert(gbpKeywordMonthly).values({ id: crypto.randomUUID(), projectId, locationName: 'locations/1', month: '2026-04', keyword: 'hotel', valueCount: 50, valueThreshold: null, syncRunId: null, syncedAt: '2026-05-01T00:00:00Z' }).run()

      // Re-pointing at accounts/2 without opting in is rejected; old data survives.
      const blocked = await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: { accountName: 'accounts/2' } })
      expect(blocked.statusCode).toBe(400)
      expect(ctx.db.select().from(gbpLocations).where(eq(gbpLocations.projectId, projectId)).all().map((r) => r.locationName)).toEqual(['locations/1'])
      expect(ctx.db.select().from(gbpDailyMetrics).where(eq(gbpDailyMetrics.projectId, projectId)).all().length).toBe(1)
      expect(ctx.db.select().from(gbpKeywordMonthly).where(eq(gbpKeywordMonthly.projectId, projectId)).all().length).toBe(1)

      // With switchAccount the old account's locations + data are replaced.
      const switched = await ctx.app.inject({ method: 'POST', url: '/projects/hotels/gbp/locations/discover', payload: { accountName: 'accounts/2', switchAccount: true } })
      expect(switched.statusCode).toBe(200)
      const rows = ctx.db.select().from(gbpLocations).where(eq(gbpLocations.projectId, projectId)).all()
      expect(rows.map((r) => r.locationName)).toEqual(['locations/2'])
      expect(rows.every((r) => r.accountName === 'accounts/2')).toBe(true)
      expect(ctx.db.select().from(gbpDailyMetrics).where(eq(gbpDailyMetrics.projectId, projectId)).all().length).toBe(0)
      expect(ctx.db.select().from(gbpKeywordMonthly).where(eq(gbpKeywordMonthly.projectId, projectId)).all().length).toBe(0)
    })
  })

  describe('GET /gbp/summary scope', () => {
    it('covers only selected locations and reports a matching locationCount', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      const now = new Date().toISOString()
      // One selected location, one deselected — both carry synced metrics.
      for (const [loc, selected] of [['locations/1', true], ['locations/2', false]] as const) {
        ctx.db.insert(gbpLocations).values({
          id: crypto.randomUUID(), projectId, accountName: 'accounts/1', locationName: loc, displayName: loc,
          selected, createdAt: now, updatedAt: now,
        }).run()
      }
      ctx.db.insert(gbpDailyMetrics).values({ id: crypto.randomUUID(), projectId, locationName: 'locations/1', date: '2026-05-10', metric: 'WEBSITE_CLICKS', value: 10, syncRunId: null }).run()
      ctx.db.insert(gbpDailyMetrics).values({ id: crypto.randomUUID(), projectId, locationName: 'locations/2', date: '2026-05-10', metric: 'WEBSITE_CLICKS', value: 99, syncRunId: null }).run()

      const res = await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/summary' })
      expect(res.statusCode).toBe(200)
      const body = res.json() as { scope: { locationCount: number }; performance: { totals: Record<string, number> } }
      // The deselected location's 99 clicks must NOT count; only the selected 10.
      expect(body.performance.totals.WEBSITE_CLICKS).toBe(10)
      expect(body.scope.locationCount).toBe(1)
    })

    it('reads the newest 30 stored days, so older kept days change neither the totals nor the last active day', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      const now = new Date().toISOString()
      ctx.db.insert(gbpLocations).values({
        id: crypto.randomUUID(), projectId, accountName: 'accounts/1', locationName: 'locations/1', displayName: 'One',
        selected: true, createdAt: now, updatedAt: now,
      }).run()
      // 60 stored days: 2 clicks a day in the newest 30, and 100 a day before that.
      ctx.db.insert(gbpDailyMetrics).values(Array.from({ length: 60 }, (_, i) => ({
        id: crypto.randomUUID(), projectId, locationName: 'locations/1', date: shiftIsoCalendarDate('2026-05-31', -i),
        metric: 'WEBSITE_CLICKS', value: i < 30 ? 2 : 100, syncRunId: null,
      }))).run()
      const summary = async () => (await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/summary' })).json() as GbpSummaryDto

      const active = await summary()
      expect(active.performance.totals).toEqual({ WEBSITE_CLICKS: 60 })
      expect(active.timeseries).toHaveLength(30)

      // 30 quiet days read as quiet, not as the busy days stored before them.
      ctx.db.update(gbpDailyMetrics).set({ value: 0 }).where(gte(gbpDailyMetrics.date, '2026-05-02')).run()
      const quiet = await summary()
      expect(quiet.performance).toEqual({ totals: { WEBSITE_CLICKS: 0 }, recent7d: {}, prior7d: {}, deltaPct: {}, window28: null })
      expect(quiet.freshness).toEqual({ dataThroughDate: null, latestStoredDate: '2026-05-31', pendingDays: 0 })
    })

    it('reports owner-content profile completeness over the selected locations only', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      const now = new Date().toISOString()
      // Selected location with rich owner content.
      ctx.db.insert(gbpLocations).values({
        id: crypto.randomUUID(), projectId, accountName: 'accounts/1', locationName: 'locations/1', displayName: 'Acme Coatings',
        additionalCategories: ['Insulation contractor', 'Waterproofing service'], description: 'Roof restoration.',
        serviceArea: { businessType: 'CUSTOMER_LOCATION_ONLY' }, regularHours: { periods: [] }, primaryPhone: '(248) 555-0142', openStatus: 'OPEN',
        selected: true, createdAt: now, updatedAt: now,
      }).run()
      // DESELECTED location, also rich — must NOT count toward completeness.
      ctx.db.insert(gbpLocations).values({
        id: crypto.randomUUID(), projectId, accountName: 'accounts/1', locationName: 'locations/2', displayName: 'Other',
        additionalCategories: ['Event venue'], description: 'Should not count.', primaryPhone: '(000) 000-0000', openStatus: 'CLOSED_PERMANENTLY',
        selected: false, createdAt: now, updatedAt: now,
      }).run()

      const res = await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/summary' })
      expect(res.statusCode).toBe(200)
      const pc = (res.json() as { profileCompleteness: Record<string, number> }).profileCompleteness
      expect(pc.locationCount).toBe(1)               // only the selected location
      expect(pc.withSecondaryCategories).toBe(1)
      expect(pc.secondaryCategoryTotal).toBe(2)
      expect(pc.withDescription).toBe(1)
      expect(pc.withServiceArea).toBe(1)
      expect(pc.withHours).toBe(1)
      expect(pc.withPrimaryPhone).toBe(1)
      expect(pc.permanentlyClosed).toBe(0)           // the deselected permanently-closed one is excluded
    })

    it('an explicit ?locationName= scopes completeness to that location regardless of selection', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      const now = new Date().toISOString()
      // A DESELECTED location with owner content — addressable by explicit ?locationName.
      ctx.db.insert(gbpLocations).values({
        id: crypto.randomUUID(), projectId, accountName: 'accounts/1', locationName: 'locations/2', displayName: 'Deselected',
        additionalCategories: ['Event venue'], description: 'Reachable by explicit location.', primaryPhone: '(323) 555-0187', openStatus: 'OPEN',
        selected: false, createdAt: now, updatedAt: now,
      }).run()

      const res = await ctx.app.inject({ method: 'GET', url: `/projects/hotels/gbp/summary?locationName=${encodeURIComponent('locations/2')}` })
      expect(res.statusCode).toBe(200)
      const pc = (res.json() as { profileCompleteness: Record<string, number> }).profileCompleteness
      // Explicit location is honored even though it is deselected — matches the
      // per-location scope the rest of the summary uses.
      expect(pc.locationCount).toBe(1)
      expect(pc.withSecondaryCategories).toBe(1)
      expect(pc.withDescription).toBe(1)
      expect(pc.withPrimaryPhone).toBe(1)
    })
  })

  describe('GET /gbp/places (#648)', () => {
    const mk = (projectId: string, id: string, loc: string, syncedAt: string, attrs: Record<string, unknown>, tier = 'atmosphere') =>
      ({ id, projectId, locationName: loc, placeId: `ChIJ${loc}`, contentHash: id, tier, attributes: attrs, syncedAt, syncRunId: null })

    it('returns the latest Place Details snapshot per location with derived amenities', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      ctx.db.insert(gbpPlaceDetails).values([
        mk(projectId, 'p_old', 'locations/1', '2026-05-01T00:00:00.000Z', { servesBreakfast: false }),
        mk(projectId, 'p_new', 'locations/1', '2026-05-20T00:00:00.000Z', { servesBreakfast: true, allowsDogs: true }),
        mk(projectId, 'p_2', 'locations/2', '2026-05-10T00:00:00.000Z', { parkingOptions: { freeParkingLot: true } }),
      ]).run()

      const res = await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/places' })
      expect(res.statusCode).toBe(200)
      const body = res.json() as { places: Array<{ locationName: string; placeId: string; tier: string; amenities: string[]; syncedAt: string }>; total: number }
      expect(body.total).toBe(2)
      const one = body.places.find((p) => p.locationName === 'locations/1')!
      // Latest snapshot wins; amenities are derived server-side (not in the row).
      expect(one.syncedAt).toBe('2026-05-20T00:00:00.000Z')
      expect(one.amenities).toEqual(['breakfast', 'pet-friendly'])
      expect(one.tier).toBe('atmosphere')
      expect(body.places.find((p) => p.locationName === 'locations/2')!.amenities).toEqual(['parking'])
    })

    it('filters to a single location via ?locationName', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      ctx.db.insert(gbpPlaceDetails).values([
        mk(projectId, 'a', 'locations/1', '2026-05-01T00:00:00.000Z', {}),
        mk(projectId, 'b', 'locations/2', '2026-05-01T00:00:00.000Z', {}),
      ]).run()
      const res = await ctx.app.inject({ method: 'GET', url: `/projects/hotels/gbp/places?locationName=${encodeURIComponent('locations/1')}` })
      const body = res.json() as { total: number; places: Array<{ locationName: string }> }
      expect(body.total).toBe(1)
      expect(body.places[0]!.locationName).toBe('locations/1')
    })

    it('returns an empty list for a project with no Places snapshots', async () => {
      ctx.seedProject('hotels', 'hotels.example.com')
      const res = await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/places' })
      expect(res.json()).toEqual({ places: [], total: 0 })
    })
  })
  describe('GET /gbp/reviews', () => {
    function seedReviews(projectId: string) {
      const now = new Date().toISOString()
      ctx.db.insert(gbpLocations).values([
        { id: 'l1', projectId, accountName: 'accounts/1', locationName: 'locations/1', displayName: 'Bayport', selected: true, reviewsAccess: 'unavailable', reviewsAccessReason: 'SERVICE_DISABLED', reviewsCheckedAt: now, createdAt: now, updatedAt: now },
        { id: 'l2', projectId, accountName: 'accounts/1', locationName: 'locations/2', displayName: 'Anchor', selected: true, reviewsAccess: 'ok', reviewsCheckedAt: now, createdAt: now, updatedAt: now },
        { id: 'l3', projectId, accountName: 'accounts/1', locationName: 'locations/3', displayName: 'Closed', selected: false, createdAt: now, updatedAt: now },
      ]).run()
      ctx.db.insert(gbpReviewRatings).values([
        // locations/1 lost v4 access: the Places row is the one still advancing.
        { id: 'g1', projectId, locationName: 'locations/1', origin: 'gbp', rating: 4.3, reviewCount: 50, firstObservedAt: '2026-04-01T00:00:00.000Z', observedAt: '2026-04-01T00:00:00.000Z', alertState: 'baseline' },
        { id: 'p1', projectId, locationName: 'locations/1', origin: 'places', rating: 4.2, reviewCount: 55, firstObservedAt: '2026-05-01T00:00:00.000Z', observedAt: '2026-05-20T00:00:00.000Z', alertState: 'none' },
        { id: 'g2', projectId, locationName: 'locations/2', origin: 'gbp', rating: 4.9, reviewCount: 12, firstObservedAt: '2026-05-01T00:00:00.000Z', observedAt: '2026-05-21T00:00:00.000Z', alertState: 'baseline' },
      ]).run()
      const review = (id: string, locationName: string, origin: 'gbp' | 'places', starRating: number | null, updateTime: string, extra: Record<string, unknown> = {}) => ({
        id, projectId, locationName, origin, reviewName: `${locationName}/reviews/${id}`, starRating, comment: `Comment ${id}`,
        reviewerName: null, createTime: updateTime, updateTime, firstSeenAt: updateTime, lastSeenAt: now, alertState: 'none' as const, ...extra,
      })
      ctx.db.insert(gbpReviews).values([
        review('a', 'locations/2', 'gbp', 5, '2026-05-02T00:00:00.000Z'),
        review('b', 'locations/2', 'gbp', 2, '2026-05-03T00:00:00.000Z', { replyComment: 'Sorry.', alertState: 'sent' }),
        review('c', 'locations/1', 'places', 1, '2026-05-04T00:00:00.000Z', { reviewUri: 'https://www.google.com/maps/reviews/c', alertState: 'pending' }),
        review('d', 'locations/1', 'places', null, '2026-05-01T00:00:00.000Z'),
      ]).run()
    }

    it('lists reviews newest first with the server-derived fields, and each selected location\'s state', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      seedReviews(projectId)

      const res = await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/reviews' })
      expect(res.statusCode).toBe(200)
      const body = gbpReviewListResponseSchema.parse(res.json())
      expect(body.total).toBe(4)
      expect(body.reviews.map((r) => [r.reviewName.split('/').at(-1), r.negative, r.replied])).toEqual([
        ['c', true, null],
        ['b', true, true],
        ['a', false, false],
        ['d', false, null],
      ])
      expect(body.reviews[0]).toMatchObject({ origin: 'places', alertState: 'pending', reviewUri: 'https://www.google.com/maps/reviews/c' })
      expect(body.locations).toEqual([
        {
          locationName: 'locations/2', displayName: 'Anchor', reviewsAccess: 'ok', reviewsAccessReason: null,
          reviewsCheckedAt: expect.any(String), rating: 4.9, reviewCount: 12, ratingOrigin: 'gbp', ratingObservedAt: '2026-05-21T00:00:00.000Z',
        },
        {
          locationName: 'locations/1', displayName: 'Bayport', reviewsAccess: 'unavailable', reviewsAccessReason: 'SERVICE_DISABLED',
          reviewsCheckedAt: expect.any(String), rating: 4.2, reviewCount: 55, ratingOrigin: 'places', ratingObservedAt: '2026-05-20T00:00:00.000Z',
        },
      ])
    })

    it('filters to negative reviews, one location, and a limit, counting the total before the limit', async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      seedReviews(projectId)

      const negative = (await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/reviews?negative=true&limit=1' })).json() as { total: number; reviews: Array<{ reviewName: string }> }
      expect(negative.total).toBe(2)
      expect(negative.reviews.map((r) => r.reviewName)).toEqual(['locations/1/reviews/c'])

      const one = (await ctx.app.inject({ method: 'GET', url: `/projects/hotels/gbp/reviews?locationName=${encodeURIComponent('locations/3')}` })).json() as { total: number; locations: Array<{ locationName: string; reviewsAccess: string | null }> }
      // An unselected location can still be asked for by name.
      expect(one.locations).toMatchObject([{ locationName: 'locations/3', reviewsAccess: null }])
      expect(one.total).toBe(0)
    })

    it('rejects a malformed limit or flag', async () => {
      ctx.seedProject('hotels', 'hotels.example.com')
      for (const query of ['limit=0', 'limit=501', 'limit=abc', 'negative=maybe']) {
        const res = await ctx.app.inject({ method: 'GET', url: `/projects/hotels/gbp/reviews?${query}` })
        expect(res.statusCode, query).toBe(400)
      }
    })

    it('returns empty lists before any sync', async () => {
      ctx.seedProject('hotels', 'hotels.example.com')
      const res = await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/reviews' })
      expect(res.json()).toEqual({ negativeMaxStars: 3, locations: [], reviews: [], total: 0 })
    })

    it("applies the project's own threshold to the negative flag and filter", async () => {
      const projectId = ctx.seedProject('hotels', 'hotels.example.com')
      seedReviews(projectId)
      writeNegativeReviewMaxStars(ctx.db, projectId, 1, new Date().toISOString())

      const body = gbpReviewListResponseSchema.parse((await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/reviews?negative=true' })).json())
      expect(body.negativeMaxStars).toBe(1)
      expect(body.total).toBe(1)
      expect(body.reviews.map((r) => [r.reviewName.split('/').at(-1), r.starRating, r.negative])).toEqual([['c', 1, true]])

      const all = gbpReviewListResponseSchema.parse((await ctx.app.inject({ method: 'GET', url: '/projects/hotels/gbp/reviews' })).json())
      expect(all.reviews.find((r) => r.reviewName.endsWith('/b'))).toMatchObject({ starRating: 2, negative: false })
    })
  })

  describe('GET /gbp/reviews with a review stored by both sources', () => {
    // A listing read through the Places fallback before Business Profile access
    // arrived keeps those Places rows next to the full v4 list: the same review
    // twice under two names. Seen live: 30 stored rows for 25 reviews.
    function seed(projectId: string, access: 'ok' | 'unavailable') {
      const now = new Date().toISOString()
      ctx.db.insert(gbpLocations).values({
        id: 'loc', projectId, accountName: 'accounts/1', locationName: 'locations/1', displayName: 'Roofing',
        selected: true, reviewsAccess: access, reviewsCheckedAt: now, createdAt: now, updatedAt: now,
      }).run()
      ctx.db.insert(gbpReviewRatings).values([
        { id: 'rp', projectId, locationName: 'locations/1', origin: 'places', rating: 4.9, reviewCount: 5, firstObservedAt: '2026-09-01T00:00:00.000Z', observedAt: '2026-09-01T00:00:00.000Z', alertState: 'baseline' },
        { id: 'rg', projectId, locationName: 'locations/1', origin: 'gbp', rating: 4.9, reviewCount: 4, firstObservedAt: '2026-10-01T00:00:00.000Z', observedAt: '2026-10-20T00:00:00.000Z', alertState: 'baseline' },
      ]).run()
      const row = (id: string, origin: 'gbp' | 'places', reviewerName: string | null, createTime: string | null, starRating: number) => ({
        id, projectId, locationName: 'locations/1', origin, reviewName: `${origin}/${id}`, starRating, comment: `Comment ${id}`,
        reviewerName, createTime, updateTime: createTime ?? '2026-05-01T00:00:00.000Z', firstSeenAt: now, lastSeenAt: now, alertState: 'baseline' as const,
      })
      ctx.db.insert(gbpReviews).values([
        row('ann', 'gbp', 'Ann Lee', '2026-05-02T10:00:00.123Z', 5),
        row('ben', 'gbp', 'Ben Ortiz', '2026-05-03T09:30:00.000Z', 2),
        row('dee', 'gbp', null, '2026-05-05T08:00:00.000Z', 4),
        // Places names the same reviews differently, with other casing, spacing and precision.
        row('ann-copy', 'places', '  ann lee ', '2026-05-02T10:00:00.987654Z', 5),
        row('ben-copy', 'places', 'Ben Ortiz', '2026-05-03T09:30:00Z', 2),
        // Only Places saw these: a later review, and one with no reviewer to match on.
        row('cal', 'places', 'Cal Reyes', '2026-05-04T12:00:00.000Z', 1),
        row('dee-copy', 'places', null, '2026-05-05T08:00:00.000Z', 4),
      ]).run()
    }
    const list = async (query = '') => gbpReviewListResponseSchema.parse(
      (await ctx.app.inject({ method: 'GET', url: `/projects/roofing/gbp/reviews${query}` })).json(),
    )
    const ids = (body: { reviews: Array<{ reviewName: string }> }) => body.reviews.map((r) => r.reviewName)

    it('lists only the Business Profile reviews while v4 covers the location', async () => {
      seed(ctx.seedProject('roofing', 'roofing.example.com'), 'ok')
      const body = await list()
      expect(body.total).toBe(3)
      expect(ids(body)).toEqual(['gbp/dee', 'gbp/ben', 'gbp/ann'])
      const negative = await list('?negative=true')
      expect(negative.total).toBe(1)
      expect(ids(negative)).toEqual(['gbp/ben'])
    })

    it('drops only the Places copies of stored v4 reviews once v4 stops covering the location', async () => {
      seed(ctx.seedProject('roofing', 'roofing.example.com'), 'unavailable')
      const body = await list()
      // 3 v4 reviews + Cal (only Places saw it) + the Places review with no reviewer, which is never taken for a copy.
      expect(body.total).toBe(5)
      expect(ids(body)).toEqual(['gbp/dee', 'places/dee-copy', 'places/cal', 'gbp/ben', 'gbp/ann'])
      const negative = await list('?negative=true')
      expect(negative.total).toBe(2)
      expect(ids(negative)).toEqual(['places/cal', 'gbp/ben'])
    })

    it('counts the total before the limit cuts the page', async () => {
      seed(ctx.seedProject('roofing', 'roofing.example.com'), 'unavailable')
      const page = await list('?limit=2')
      expect(page.total).toBe(5)
      expect(ids(page)).toEqual(['gbp/dee', 'places/dee-copy'])
    })
  })
})
