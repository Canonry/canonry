import Fastify from 'fastify'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { useSharedRouteFixture } from './route-fixture.js'
import { and, eq } from 'drizzle-orm'
import { canonicalMeasurementPlanV2Json, gaSearchLandingPagesResponseSchema, ga4SyncResponseDtoSchema, RunStatuses } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  gaAcquisitionDaily,
  gaMeasurementSyncStates,
  gaSearchLandingPages,
  gaSearchLandingWindows,
  gscDailyTotals,
  measurementPlans,
  measurementPlanVersions,
  runs,
} from '@canonry/canonry-db'
import { GA4ApiError } from '@canonry/canonry-integration-google-analytics'
import type { GA4SearchLandingReport, GA4SearchLandingWindowReport, fetchSearchLandingPages } from '@canonry/canonry-integration-google-analytics'
import { apiRoutes } from '../src/index.js'
import type { Ga4CredentialRecord, Ga4CredentialStore } from '../src/ga.js'
import type { GoogleConnectionRecord, GoogleConnectionStore } from '../src/google.js'
import { dailyTotals, unknownWindowMetrics } from './ga-sync-fixtures.js'
import { measurementPlanV2Fixture } from './measurement-plan-v2-fixture.js'

const PROJECT = 'search-landing'

function dateDaysAgo(days: number): string {
  const date = new Date()
  date.setUTCDate(date.getUTCDate() - days)
  return date.toISOString().slice(0, 10)
}

function buildApp() {
  const db = createTestDatabase()
  const credentials = new Map<string, Ga4CredentialRecord>()
  const ga4CredentialStore: Ga4CredentialStore = {
    getConnection: projectName => credentials.get(projectName),
    upsertConnection: connection => {
      credentials.set(connection.projectName, connection)
      return connection
    },
    deleteConnection: projectName => credentials.delete(projectName),
  }
  // The domain's OAuth connections, keyed `${domain}:${type}` like the real store.
  const googleConnections = new Map<string, GoogleConnectionRecord>()
  const googleConnectionStore: GoogleConnectionStore = {
    listConnections: domain => [...googleConnections.values()].filter(connection => connection.domain === domain),
    getConnection: (domain, type) => googleConnections.get(`${domain}:${type}`),
    upsertConnection: connection => {
      googleConnections.set(`${connection.domain}:${connection.connectionType}`, connection)
      return connection
    },
    updateConnection: (domain, type, patch) => {
      const existing = googleConnections.get(`${domain}:${type}`)
      if (!existing) return undefined
      const updated = { ...existing, ...patch }
      googleConnections.set(`${domain}:${type}`, updated)
      return updated
    },
    deleteConnection: (domain, type) => googleConnections.delete(`${domain}:${type}`),
  }
  const app = Fastify()
  app.register(apiRoutes, {
    db,
    skipAuth: true,
    ga4CredentialStore,
    googleConnectionStore,
    getGoogleAuthConfig: () => ({ clientId: 'test-client-id', clientSecret: 'test-client-secret' }),
  })
  return { app, db, credentials, googleConnections }
}

/** A live (unexpired) OAuth `ga4` connection for example.com on `propertyId`. */
function oauthConnection(propertyId: string | null): GoogleConnectionRecord {
  const now = new Date().toISOString()
  return {
    domain: 'example.com',
    connectionType: 'ga4',
    propertyId,
    accessToken: 'fake-access-token',
    refreshToken: 'fake-refresh-token',
    tokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    createdAt: now,
    updatedAt: now,
  }
}

type Context = ReturnType<typeof buildApp> & { projectId: string }

async function seedProject(ctx: ReturnType<typeof buildApp>, name = PROJECT, connect = true): Promise<string> {
  const response = await ctx.app.inject({
    method: 'PUT',
    url: `/api/v1/projects/${name}`,
    payload: { displayName: 'Search Landing', canonicalDomain: 'example.com', country: 'US', language: 'en' },
  })
  expect(response.statusCode).toBe(201)
  if (connect) {
    const now = new Date().toISOString()
    ctx.credentials.set(name, {
      projectName: name,
      propertyId: '123456',
      clientEmail: 'ga@test.iam.gserviceaccount.com',
      privateKey: 'fake-key',
      createdAt: now,
      updatedAt: now,
    })
  }
  return (JSON.parse(response.body) as { id: string }).id
}

/**
 * Four windows whose rows deliberately do NOT add up to their Total, as in
 * GA4's report (only the top pages are listed, the Total covers every page): a
 * read that summed rows would disagree with every expectation here. All values
 * are synthetic.
 */
function readyReport(variant: 'first' | 'second' = 'first'): Extract<GA4SearchLandingReport, { status: 'ready' }> {
  const window = (key: '7d' | '28d' | '90d' | '180d', periodStart: string): GA4SearchLandingWindowReport => ({
    window: key,
    periodStart,
    periodEnd: '2026-10-07',
    timeZone: 'America/Los_Angeles',
    total: { clicks: 837, impressions: 41422, ctr: 0.020206653469170971, averagePosition: 7.31567765921491, activeUsers: 1093 },
    rows: variant === 'first'
      ? [
          { landingPage: '/contact', clicks: 21, impressions: 1190, ctr: 0.017647058823529412, averagePosition: 6.469747899159664, activeUsers: 18 },
          { landingPage: '/', clicks: 612, impressions: 13940, ctr: 0.043902439024390241, averagePosition: 7.2103299856527974, activeUsers: 734 },
          // Ties on clicks: impressions break them, then the landing page.
          { landingPage: '/guides/page-1', clicks: 31, impressions: 4875, ctr: 0.0063589743589743588, averagePosition: 8.3099487179487177, activeUsers: 40 },
          { landingPage: '/about', clicks: 31, impressions: 2430, ctr: 0.012757201646090535, averagePosition: 4.9201646090534981, activeUsers: 28 },
          { landingPage: '/b-tied', clicks: 2, impressions: 26, ctr: 0.076923076923076927, averagePosition: 6.1923076923076925, activeUsers: 2 },
          { landingPage: '/a-tied', clicks: 2, impressions: 26, ctr: 0.076923076923076927, averagePosition: 6.1923076923076925, activeUsers: 0 },
          { landingPage: '/members?ref=newsletter', clicks: 0, impressions: 0, ctr: null, averagePosition: null, activeUsers: 4 },
        ]
      : [
          { landingPage: '/pricing', clicks: 57, impressions: 3120, ctr: 0.01826923076923077, averagePosition: 5.1301282051282051, activeUsers: 71 },
        ],
    reportRowCount: variant === 'first' ? 87 : 1,
    rowsCapped: variant === 'first' && key === '90d',
    subjectToThresholding: key === '7d',
    dataLossFromOtherRow: false,
  })
  return {
    status: 'ready',
    windows: [window('7d', '2026-10-01'), window('28d', '2026-09-10'), window('90d', '2026-07-10'), window('180d', '2026-04-11')],
  }
}

async function mockGa(searchLanding: typeof fetchSearchLandingPages) {
  const ga = await import('@canonry/canonry-integration-google-analytics')
  vi.spyOn(ga, 'getAccessToken').mockResolvedValue('fake-token')
  vi.spyOn(ga, 'fetchAggregateSummary').mockResolvedValue({
    periodStart: dateDaysAgo(29), periodEnd: dateDaysAgo(0), totalSessions: 10, totalOrganicSessions: 4, totalUsers: 8,
  })
  vi.spyOn(ga, 'fetchWindowSummary').mockImplementation(async (_token, _property, windowKey) => ({
    windowKey, periodStart: dateDaysAgo(29), periodEnd: dateDaysAgo(0), totalSessions: 10, totalOrganicSessions: 4, totalDirectSessions: 2, totalUsers: 8,
  }))
  const daily = vi.spyOn(ga, 'fetchDailyTotals').mockResolvedValue(dailyTotals())
  const windowMetrics = vi.spyOn(ga, 'fetchWindowMetrics').mockImplementation(async (_token, _property, windowKey) => unknownWindowMetrics(windowKey))
  vi.spyOn(ga, 'fetchTrafficByLandingPage').mockResolvedValue([])
  const ai = vi.spyOn(ga, 'fetchAiReferrals').mockResolvedValue([])
  const social = vi.spyOn(ga, 'fetchSocialReferrals').mockResolvedValue([])
  vi.spyOn(ga, 'fetchAcquisitionByChannel').mockResolvedValue({
    startDate: dateDaysAgo(90),
    endDate: dateDaysAgo(0),
    rows: [{ date: dateDaysAgo(1), channelGroup: 'Organic Search', source: 'google', medium: 'organic', hostName: 'example.com', landingPage: '/', sessions: 3 }],
  })
  vi.spyOn(ga, 'fetchLeadEvents').mockResolvedValue({ startDate: dateDaysAgo(90), endDate: dateDaysAgo(0), attributionScope: 'landing-page', rows: [] })
  const searchLandingSpy = vi.spyOn(ga, 'fetchSearchLandingPages').mockImplementation(searchLanding)
  return { searchLandingSpy, ai, social, windowMetrics, daily }
}

async function sync(ctx: Context, payload: Record<string, unknown> = { days: 30 }) {
  const response = await ctx.app.inject({ method: 'POST', url: `/api/v1/projects/${PROJECT}/ga/sync`, payload })
  return response
}

async function read(ctx: Context, query = '', project = PROJECT) {
  const response = await ctx.app.inject({ method: 'GET', url: `/api/v1/projects/${project}/ga/search-landing-pages${query}` })
  return response
}

function stateOf(ctx: Context) {
  return ctx.db.select().from(gaMeasurementSyncStates).where(eq(gaMeasurementSyncStates.projectId, ctx.projectId)).get()
}

describe('GA4 Search Console landing pages', () => {
  let ctx: Context

  let initialCredential: Ga4CredentialRecord

  beforeAll(async () => {
    const base = buildApp()
    await base.app.ready()
    ctx = { ...base, projectId: await seedProject(base) }
    initialCredential = ctx.credentials.get(PROJECT)!
  })

  useSharedRouteFixture(() => ctx)

  beforeEach(() => {
    ctx.credentials.clear()
    ctx.credentials.set(PROJECT, { ...initialCredential })
    ctx.googleConnections.clear()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('stores every window from a sync and reads GA4\'s Total, never the row sum', async () => {
    const { searchLandingSpy } = await mockGa(async () => readyReport())

    const response = await sync(ctx)

    expect(response.statusCode).toBe(200)
    expect(searchLandingSpy).toHaveBeenCalledWith('fake-token', '123456', expect.objectContaining({ windows: ['7d', '28d', '90d', '180d'], now: expect.any(Date) }))
    const syncBody = ga4SyncResponseDtoSchema.parse(JSON.parse(response.body))
    expect(syncBody.measurement.searchLandingPages).toEqual({
      status: 'ready',
      windows: [
        { window: '7d', rowCount: 7, reportRowCount: 87, rowsCapped: false },
        { window: '28d', rowCount: 7, reportRowCount: 87, rowsCapped: false },
        { window: '90d', rowCount: 7, reportRowCount: 87, rowsCapped: true },
        { window: '180d', rowCount: 7, reportRowCount: 87, rowsCapped: false },
      ],
      rowCount: 28,
    })
    expect(syncBody.syncedComponents).toBeUndefined()
    const storedWindows = ctx.db.select().from(gaSearchLandingWindows).all()
    expect(storedWindows).toHaveLength(4)
    // Each window names the GA4 property it was read from.
    expect(storedWindows.map(window => window.propertyId)).toEqual(['123456', '123456', '123456', '123456'])
    expect(ctx.db.select().from(gaSearchLandingPages).all()).toHaveLength(28)
    const state = stateOf(ctx)
    expect(state).toMatchObject({ searchLandingStatus: 'ready', searchLandingError: null })
    expect(state?.searchLandingSyncedAt).toBe(state?.searchLandingAttemptedAt)

    // Default window is 28d, GA4's own default "Last 28 days".
    const readResponse = await read(ctx)
    expect(readResponse.statusCode).toBe(200)
    const body = gaSearchLandingPagesResponseSchema.parse(JSON.parse(readResponse.body))
    expect(body).toMatchObject({
      source: 'ga4-search-console-link',
      status: 'ready',
      error: null,
      window: '28d',
      windowStart: '2026-09-10',
      windowEnd: '2026-10-07',
      windowDays: 28,
      timeZone: 'America/Los_Angeles',
      subjectToThresholding: false,
      dataLossFromOtherRow: false,
      reportRowCount: 87,
      rowsCapped: false,
      totalRows: 7,
      limit: 50,
      offset: 0,
    })
    expect(body.syncedAt).toBe(state?.searchLandingSyncedAt)
    // GA4's Total, with CTR at fraction wire precision (8 decimals).
    expect(body.total).toEqual({
      organicGoogleSearchClicks: 837,
      organicGoogleSearchImpressions: 41422,
      organicGoogleSearchClickThroughRate: 0.02020665,
      organicGoogleSearchAveragePosition: 7.31567765921491,
      activeUsers: 1093,
    })
    // The stored rows sum to 699 clicks and 826 active users: not the Total.
    expect(body.rows.reduce((sum, row) => sum + row.organicGoogleSearchClicks, 0)).toBe(699)
    expect(body.rows.reduce((sum, row) => sum + row.activeUsers, 0)).toBe(826)

    // Clicks, then impressions (both descending), then landing page.
    expect(body.rows.map(row => row.landingPage)).toEqual(['/', '/guides/page-1', '/about', '/contact', '/a-tied', '/b-tied', '/members?ref=newsletter'])
    expect(body.rows[0]).toEqual({
      landingPage: '/',
      organicGoogleSearchClicks: 612,
      organicGoogleSearchImpressions: 13940,
      organicGoogleSearchClickThroughRate: 0.04390244,
      organicGoogleSearchAveragePosition: 7.2103299856527974,
      activeUsers: 734,
    })
    // No impressions: undefined ratios stay null on the wire, never 0.
    expect(body.rows.at(-1)).toEqual({
      landingPage: '/members?ref=newsletter',
      organicGoogleSearchClicks: 0,
      organicGoogleSearchImpressions: 0,
      organicGoogleSearchClickThroughRate: null,
      organicGoogleSearchAveragePosition: null,
      activeUsers: 4,
    })

    const sevenDay = gaSearchLandingPagesResponseSchema.parse(JSON.parse((await read(ctx, '?window=7d')).body))
    expect(sevenDay).toMatchObject({ window: '7d', windowStart: '2026-10-01', windowDays: 7, subjectToThresholding: true })
    const ninetyDay = gaSearchLandingPagesResponseSchema.parse(JSON.parse((await read(ctx, '?window=90d')).body))
    expect(ninetyDay).toMatchObject({ window: '90d', windowStart: '2026-07-10', windowDays: 90, rowsCapped: true, reportRowCount: 87, totalRows: 7 })
    const sixMonth = gaSearchLandingPagesResponseSchema.parse(JSON.parse((await read(ctx, '?window=180d')).body))
    expect(sixMonth).toMatchObject({ window: '180d', windowStart: '2026-04-11', windowDays: 180, totalRows: 7, total: { organicGoogleSearchClicks: 837, activeUsers: 1093 } })
  })

  describe('reuse of native window reports', () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-10-08T15:00:00.000Z'))
    })

    // This provider stub only answers requested windows. The real sync decides
    // which windows to request, writes them and decides whether to reuse them.
    async function mockCurrentReports() {
      const mocks = await mockGa(async (_token, _property, options) => ({
        status: 'ready',
        windows: readyReport().windows.filter(window => options?.windows?.includes(window.window)).map(window => ({
          ...window,
          periodStart: dateDaysAgo(Number(window.window.slice(0, -1))),
          periodEnd: dateDaysAgo(1),
          timeZone: options?.timeZone ?? null,
        })),
      }))
      mocks.windowMetrics.mockImplementation(async (_token, _property, window) => ({ ...unknownWindowMetrics(window), timeZone: 'UTC' }))
      return mocks
    }

    function storedSearch() {
      return {
        windows: ctx.db.select().from(gaSearchLandingWindows).where(eq(gaSearchLandingWindows.projectId, ctx.projectId)).all(),
        pages: ctx.db.select().from(gaSearchLandingPages).where(eq(gaSearchLandingPages.projectId, ctx.projectId)).all(),
      }
    }

    function removeWindow(window: '180d') {
      ctx.db.delete(gaSearchLandingPages).where(and(eq(gaSearchLandingPages.projectId, ctx.projectId), eq(gaSearchLandingPages.windowKey, window))).run()
      ctx.db.delete(gaSearchLandingWindows).where(and(eq(gaSearchLandingWindows.projectId, ctx.projectId), eq(gaSearchLandingWindows.windowKey, window))).run()
    }

    it('reuses fresh reports with original values and provenance, fetching only missing windows after run deletion', async () => {
      const { searchLandingSpy } = await mockCurrentReports()
      expect((await sync(ctx)).statusCode).toBe(200)
      const initial = storedSearch()
      const syncedAt = stateOf(ctx)?.searchLandingSyncedAt
      expect(initial.windows).toHaveLength(4)

      vi.setSystemTime(new Date('2026-10-08T15:30:00.000Z'))
      const repeated = await sync(ctx, { only: 'search-landing' })
      expect(repeated.statusCode).toBe(200)
      expect(searchLandingSpy).toHaveBeenCalledTimes(1)
      expect(storedSearch()).toEqual(initial)
      expect(stateOf(ctx)).toMatchObject({ searchLandingSyncedAt: syncedAt, searchLandingAttemptedAt: '2026-10-08T15:30:00.000Z' })
      expect(ga4SyncResponseDtoSchema.parse(JSON.parse(repeated.body)).measurement.searchLandingPages)
        .toEqual({ status: 'ready', windows: [], rowCount: 0 })
      expect(ga4SyncResponseDtoSchema.parse(JSON.parse(repeated.body)).syncedComponents).toEqual(['traffic', 'summary'])

      // An upgrade or deleted snapshot can leave just the new window missing.
      removeWindow('180d')
      const retained = storedSearch()
      expect((await sync(ctx)).statusCode).toBe(200)
      expect(searchLandingSpy).toHaveBeenLastCalledWith('fake-token', '123456', {
        windows: ['180d'], now: new Date('2026-10-08T15:30:00.000Z'), timeZone: 'UTC',
      })
      const filled = storedSearch()
      expect(filled.windows.filter(window => window.windowKey !== '180d')).toEqual(retained.windows)
      expect(filled.pages.filter(page => page.windowKey !== '180d')).toEqual(retained.pages)
      const newWindow = filled.windows.find(window => window.windowKey === '180d')!
      expect(newWindow).toMatchObject({ periodStart: '2026-04-11', periodEnd: '2026-10-07', totalActiveUsers: 1093, totalClicks: 837 })
      expect(newWindow.syncRunId).not.toBe(initial.windows[0]!.syncRunId)

      ctx.db.delete(runs).where(eq(runs.id, newWindow.syncRunId!)).run()
      expect(storedSearch()).toEqual(retained)
      expect((await sync(ctx)).statusCode).toBe(200)
      expect(searchLandingSpy).toHaveBeenCalledTimes(3)
      expect(searchLandingSpy.mock.calls.at(-1)?.[2]?.windows).toEqual(['180d'])
      expect(storedSearch().windows).toHaveLength(4)
    })

    it.each(['expired', 'new-day', 'time-zone', 'unknown-time-zone', 'property', 'definition', 'prior-failure'] as const)('refreshes native reports when %s invalidates reuse', async reason => {
        if (reason === 'new-day') vi.setSystemTime(new Date('2026-10-08T23:45:00.000Z'))
        const { searchLandingSpy, windowMetrics } = await mockCurrentReports()
        expect((await sync(ctx)).statusCode).toBe(200)
        const previousRun = storedSearch().windows[0]!.syncRunId
        vi.setSystemTime(new Date(reason === 'expired' ? '2026-10-08T16:00:00.000Z' : reason === 'new-day' ? '2026-10-09T00:15:00.000Z' : '2026-10-08T15:30:00.000Z'))
        if (reason === 'time-zone' || reason === 'unknown-time-zone') {
          windowMetrics.mockImplementation(async (_token, _property, window) => ({ ...unknownWindowMetrics(window), timeZone: reason === 'time-zone' ? 'America/New_York' : undefined }))
        } else if (reason === 'property') {
          ctx.credentials.set(PROJECT, { ...ctx.credentials.get(PROJECT)!, propertyId: '654321' })
        } else if (reason === 'definition') {
          ctx.db.update(gaSearchLandingWindows).set({ reportDefinition: 'search-landing-v1' }).where(eq(gaSearchLandingWindows.projectId, ctx.projectId)).run()
        } else if (reason === 'prior-failure') {
          ctx.db.update(gaMeasurementSyncStates).set({ searchLandingStatus: 'error', searchLandingError: 'previous provider failure' }).where(eq(gaMeasurementSyncStates.projectId, ctx.projectId)).run()
        }

        expect((await sync(ctx)).statusCode).toBe(200)
        expect(searchLandingSpy).toHaveBeenCalledTimes(2)
        expect(searchLandingSpy.mock.calls.at(-1)?.[2]?.windows).toEqual(['7d', '28d', '90d', '180d'])
        const fresh = storedSearch()
        expect(fresh.windows).toHaveLength(4)
        expect(fresh.windows.every(window => window.syncRunId !== previousRun)).toBe(true)
        expect(stateOf(ctx)?.searchLandingStatus).toBe('ready')
        if (reason === 'new-day') expect(fresh.windows.find(window => window.windowKey === '180d')).toMatchObject({ periodStart: '2026-04-12', periodEnd: '2026-10-08' })
        if (reason === 'property') expect(fresh.windows.map(window => window.propertyId)).toEqual(['654321', '654321', '654321', '654321'])
      })

    it('keeps earlier Advanced portfolio windows after a failed missing-window fetch and retries instead of treating it as covered', async () => {
      const plan = measurementPlanV2Fixture()
      const now = new Date().toISOString()
      ctx.db.insert(measurementPlanVersions).values({ id: 'advanced-search-plan', projectId: ctx.projectId, revision: 1, canonicalJson: canonicalMeasurementPlanV2Json(plan), checksum: '1'.repeat(64), schemaVersion: 2, compiledChecksum: plan.compiledChecksum, createdAt: now }).run()
      ctx.db.insert(measurementPlans).values({ projectId: ctx.projectId, activeVersionId: 'advanced-search-plan', createdAt: now, updatedAt: now }).run()
      const { searchLandingSpy } = await mockCurrentReports()
      expect((await sync(ctx)).statusCode).toBe(200)
      removeWindow('180d')
      const retained = storedSearch()
      vi.setSystemTime(new Date('2026-10-08T15:30:00.000Z'))
      searchLandingSpy.mockRejectedValueOnce(new GA4ApiError('Search report unavailable', 503))
      const failed = await sync(ctx)
      expect(failed.statusCode).toBe(200)
      expect(ga4SyncResponseDtoSchema.parse(JSON.parse(failed.body)).measurement.searchLandingPages?.status).toBe('error')
      expect(searchLandingSpy.mock.calls.at(-1)?.[2]?.windows).toEqual(['180d'])
      expect(storedSearch()).toEqual(retained)

      expect((await sync(ctx)).statusCode).toBe(200)
      expect(searchLandingSpy.mock.calls.at(-1)?.[2]?.windows).toEqual(['7d', '28d', '90d', '180d'])
      expect(storedSearch().windows).toHaveLength(4)
      const recovered = gaSearchLandingPagesResponseSchema.parse(JSON.parse((await read(ctx, '?window=180d')).body))
      expect(recovered).toMatchObject({ status: 'ready', windowDays: 180, total: { organicGoogleSearchClicks: 837, activeUsers: 1093 }, totalRows: 7 })
    })

    it('refuses to mark reused reports ready if their run is deleted during provider work', async () => {
      const { searchLandingSpy, daily } = await mockCurrentReports()
      expect((await sync(ctx)).statusCode).toBe(200)
      const originalRun = storedSearch().windows[0]!.syncRunId!
      vi.setSystemTime(new Date('2026-10-08T15:30:00.000Z'))
      let notifyPaused!: () => void
      let resume!: () => void
      const paused = new Promise<void>(resolve => { notifyPaused = resolve })
      const resumed = new Promise<void>(resolve => { resume = resolve })
      daily.mockImplementationOnce(async () => {
        notifyPaused()
        await resumed
        return dailyTotals()
      })

      const pending = sync(ctx)
      await paused
      ctx.db.delete(runs).where(eq(runs.id, originalRun)).run()
      resume()
      const response = await pending

      expect(response.statusCode).toBe(200)
      expect(searchLandingSpy).toHaveBeenCalledTimes(1)
      expect(ga4SyncResponseDtoSchema.parse(JSON.parse(response.body)).measurement.searchLandingPages).toEqual({
        status: 'error', windows: [], rowCount: 0,
        error: 'Search landing snapshots changed during sync; retry to refresh the missing windows',
      })
      expect(storedSearch()).toEqual({ windows: [], pages: [] })
      expect(stateOf(ctx)?.searchLandingStatus).toBe('error')
    })
  })

  describe('Search Console link check', () => {
    /** GA4 lists pages with active users but no Google search data, as for a property with no Search Console link. */
    function zeroSearchReport(): GA4SearchLandingReport {
      const report = readyReport()
      return {
        ...report,
        windows: report.windows.map(window => ({
          ...window,
          total: { clicks: 0, impressions: 0, ctr: null, averagePosition: null, activeUsers: 87 },
          rows: window.rows.map(row => ({ ...row, clicks: 0, impressions: 0, ctr: null, averagePosition: null })),
        })),
      }
    }
    function searchConsoleDay(date: string, impressions: number) {
      ctx.db.insert(gscDailyTotals).values({
        id: `gsc-${date}`, projectId: ctx.projectId, date, clicks: Math.floor(impressions / 50), impressions,
        position: '9', createdAt: new Date().toISOString(),
      }).run()
    }
    async function link() {
      const body = gaSearchLandingPagesResponseSchema.parse(JSON.parse((await read(ctx)).body))
      return body.searchConsoleLink
    }

    it('reads not-linked when GA4 has no search data and Search Console has impressions for the same days', async () => {
      await mockGa(async () => zeroSearchReport())
      await sync(ctx)
      // Inside the 28d window (2026-09-10 to 2026-10-07), and one day outside it that must not count.
      searchConsoleDay('2026-09-20', 1200)
      searchConsoleDay('2026-10-07', 142)
      searchConsoleDay('2026-10-08', 999)

      expect(await link()).toEqual({ state: 'not-linked', searchConsoleImpressions: 1342 })
    })

    it('reads no-search-data when Search Console also recorded no impressions', async () => {
      await mockGa(async () => zeroSearchReport())
      await sync(ctx)
      searchConsoleDay('2026-09-20', 0)

      expect(await link()).toEqual({ state: 'no-search-data', searchConsoleImpressions: 0 })
    })

    it('reads unknown when Canonry has no Search Console data for those days', async () => {
      await mockGa(async () => zeroSearchReport())
      await sync(ctx)
      searchConsoleDay('2026-10-20', 500)

      expect(await link()).toEqual({ state: 'unknown', searchConsoleImpressions: null })
    })

    it('reads has-data when GA4 reports search data, and null before any snapshot', async () => {
      expect(await link()).toBeNull()
      await mockGa(async () => readyReport())
      await sync(ctx)
      searchConsoleDay('2026-09-20', 1200)

      expect(await link()).toEqual({ state: 'has-data', searchConsoleImpressions: 1200 })
    })
  })

  it('pages rows with limit and offset while totalRows counts the whole window', async () => {
    await mockGa(async () => readyReport())
    expect((await sync(ctx)).statusCode).toBe(200)

    const first = gaSearchLandingPagesResponseSchema.parse(JSON.parse((await read(ctx, '?window=28d&limit=2')).body))
    expect(first).toMatchObject({ totalRows: 7, limit: 2, offset: 0 })
    expect(first.rows.map(row => row.landingPage)).toEqual(['/', '/guides/page-1'])

    const later = gaSearchLandingPagesResponseSchema.parse(JSON.parse((await read(ctx, '?limit=2&offset=4')).body))
    expect(later).toMatchObject({ totalRows: 7, limit: 2, offset: 4 })
    expect(later.rows.map(row => row.landingPage)).toEqual(['/a-tied', '/b-tied'])
    // The Total never depends on the page.
    expect(later.total?.organicGoogleSearchClicks).toBe(837)

    const past = gaSearchLandingPagesResponseSchema.parse(JSON.parse((await read(ctx, '?offset=50')).body))
    expect(past).toMatchObject({ totalRows: 7, rows: [] })
  })

  it('replaces the whole snapshot on the next sync', async () => {
    const { searchLandingSpy } = await mockGa(async () => readyReport())
    expect((await sync(ctx)).statusCode).toBe(200)
    searchLandingSpy.mockImplementation(async () => readyReport('second'))

    expect((await sync(ctx)).statusCode).toBe(200)

    expect(ctx.db.select().from(gaSearchLandingPages).all().map(row => row.landingPage)).toEqual(['/pricing', '/pricing', '/pricing', '/pricing'])
    expect(ctx.db.select().from(gaSearchLandingWindows).all()).toHaveLength(4)
    const body = gaSearchLandingPagesResponseSchema.parse(JSON.parse((await read(ctx)).body))
    expect(body).toMatchObject({ totalRows: 1, reportRowCount: 1, rowsCapped: false })
  })

  it('records an error, keeps the last good snapshot and still completes the sync and the other components', async () => {
    const { searchLandingSpy } = await mockGa(async () => readyReport())
    expect((await sync(ctx)).statusCode).toBe(200)
    const before = stateOf(ctx)
    searchLandingSpy.mockRejectedValue(new GA4ApiError('GA4 API error (500): backend error', 500))

    const response = await sync(ctx)

    expect(response.statusCode).toBe(200)
    const syncBody = ga4SyncResponseDtoSchema.parse(JSON.parse(response.body))
    expect(syncBody.measurement.searchLandingPages).toEqual({
      status: 'error',
      windows: [],
      rowCount: 0,
      error: 'GA4 API error (500): backend error',
    })
    expect(syncBody.measurement.acquisition).toMatchObject({ status: 'ready', rowCount: 1 })
    expect(ctx.db.select().from(gaAcquisitionDaily).where(eq(gaAcquisitionDaily.projectId, ctx.projectId)).all()).toHaveLength(1)
    const syncRuns = ctx.db.select().from(runs).where(eq(runs.projectId, ctx.projectId)).all()
    expect(syncRuns.map(run => run.status)).toEqual([RunStatuses.completed, RunStatuses.completed])

    const state = stateOf(ctx)
    expect(state).toMatchObject({ searchLandingStatus: 'error', searchLandingError: 'GA4 API error (500): backend error' })
    // The snapshot's own time is unchanged; only the attempt moved.
    expect(state?.searchLandingSyncedAt).toBe(before?.searchLandingSyncedAt)
    expect(state?.searchLandingAttemptedAt).not.toBe(before?.searchLandingAttemptedAt)

    const body = gaSearchLandingPagesResponseSchema.parse(JSON.parse((await read(ctx)).body))
    expect(body).toMatchObject({
      status: 'error',
      error: 'GA4 API error (500): backend error',
      syncedAt: before?.searchLandingSyncedAt,
      attemptedAt: state?.searchLandingAttemptedAt,
      windowStart: '2026-09-10',
      totalRows: 7,
    })
    expect(body.total?.organicGoogleSearchClicks).toBe(837)
  })

  it('records unavailable with Google\'s message and keeps the previous snapshot', async () => {
    const { searchLandingSpy } = await mockGa(async () => readyReport())
    expect((await sync(ctx)).statusCode).toBe(200)
    const reason = 'GA4 API error (400): Field organicGoogleSearchClicks is not available for this property.'
    searchLandingSpy.mockResolvedValue({ status: 'unavailable', reason })

    const response = await sync(ctx)

    expect(response.statusCode).toBe(200)
    expect(ga4SyncResponseDtoSchema.parse(JSON.parse(response.body)).measurement.searchLandingPages)
      .toEqual({ status: 'unavailable', windows: [], rowCount: 0, error: reason })
    const body = gaSearchLandingPagesResponseSchema.parse(JSON.parse((await read(ctx)).body))
    expect(body).toMatchObject({ status: 'unavailable', error: reason, totalRows: 7 })
    expect(body.total?.organicGoogleSearchClicks).toBe(837)
  })

  it('drops the snapshot of a previous property instead of keeping it as the last good one', async () => {
    const { searchLandingSpy } = await mockGa(async () => readyReport())
    expect((await sync(ctx)).statusCode).toBe(200)
    // The project is pointed at another GA4 property, one with no Search Console link.
    const connection = ctx.credentials.get(PROJECT)!
    ctx.credentials.set(PROJECT, { ...connection, propertyId: '654321' })
    const reason = 'GA4 returned no Search Console rows (NO_LINK)'
    searchLandingSpy.mockResolvedValue({ status: 'unavailable', reason })

    expect((await sync(ctx)).statusCode).toBe(200)

    expect(searchLandingSpy).toHaveBeenLastCalledWith('fake-token', '654321', expect.objectContaining({ windows: ['7d', '28d', '90d', '180d'] }))
    expect(ctx.db.select().from(gaSearchLandingWindows).all()).toEqual([])
    expect(ctx.db.select().from(gaSearchLandingPages).all()).toEqual([])
    expect(stateOf(ctx)).toMatchObject({ searchLandingStatus: 'unavailable', searchLandingError: reason, searchLandingSyncedAt: null })
    const body = gaSearchLandingPagesResponseSchema.parse(JSON.parse((await read(ctx)).body))
    expect(body).toMatchObject({ status: 'unavailable', error: reason, syncedAt: null, total: null, totalRows: 0, rows: [] })
  })

  it('reads another property\'s snapshot as never-synced, without writing, until the project points back at it', async () => {
    await mockGa(async () => readyReport())
    expect((await sync(ctx)).statusCode).toBe(200)
    const before = stateOf(ctx)
    // Pointed at another property outside the connect route (config edit),
    // and not synced since.
    const connection = ctx.credentials.get(PROJECT)!
    ctx.credentials.set(PROJECT, { ...connection, propertyId: '654321' })

    for (const window of ['7d', '28d', '90d', '180d']) {
      const body = gaSearchLandingPagesResponseSchema.parse(JSON.parse((await read(ctx, `?window=${window}`)).body))
      expect(body).toEqual({
        source: 'ga4-search-console-link',
        status: 'never-synced',
        error: null,
        syncedAt: null,
        attemptedAt: null,
        window,
        windowStart: null,
        windowEnd: null,
        windowDays: null,
        timeZone: null,
        subjectToThresholding: false,
        dataLossFromOtherRow: false,
        total: null,
        reportRowCount: null,
        rowsCapped: false,
        totalRows: 0,
        limit: 50,
        offset: 0,
        rows: [],
        searchConsoleLink: null,
      })
    }

    // The GET wrote nothing: the snapshot and its state are untouched.
    expect(ctx.db.select().from(gaSearchLandingWindows).all()).toHaveLength(4)
    expect(ctx.db.select().from(gaSearchLandingPages).all()).toHaveLength(28)
    expect(stateOf(ctx)).toEqual(before)

    // Pointed back at the property it was read from, it is current again.
    ctx.credentials.set(PROJECT, connection)
    const current = gaSearchLandingPagesResponseSchema.parse(JSON.parse((await read(ctx)).body))
    expect(current).toMatchObject({ status: 'ready', totalRows: 7, reportRowCount: 87 })
    expect(current.total?.organicGoogleSearchClicks).toBe(837)
  })

  it('resolves the current property like the sync: service account first, then OAuth', async () => {
    await mockGa(async () => readyReport())
    expect((await sync(ctx)).statusCode).toBe(200)

    // The service account names the snapshot's property, so a different OAuth
    // property does not make the snapshot stale.
    ctx.googleConnections.set('example.com:ga4', oauthConnection('777777'))
    expect(JSON.parse((await read(ctx)).body)).toMatchObject({ status: 'ready', totalRows: 7 })

    // Without the service account the OAuth connection decides.
    ctx.credentials.delete(PROJECT)
    expect(JSON.parse((await read(ctx)).body)).toMatchObject({ status: 'never-synced', total: null, totalRows: 0, rows: [] })
    ctx.googleConnections.set('example.com:ga4', oauthConnection('123456'))
    expect(JSON.parse((await read(ctx)).body)).toMatchObject({ status: 'ready', totalRows: 7 })

    // With no connection at all, no property is current.
    ctx.googleConnections.clear()
    expect(JSON.parse((await read(ctx)).body)).toMatchObject({ status: 'never-synced', total: null, totalRows: 0, rows: [] })
  })

  // Connect and disconnect clear the snapshot with the rest of the project's
  // GA data: ga-property-data.test.ts.

  it('starts unavailable without a snapshot when the first attempt is refused', async () => {
    await mockGa(async () => ({ status: 'unavailable', reason: 'GA4 returned no Search Console rows (NO_LINK)' }))

    expect((await sync(ctx)).statusCode).toBe(200)

    const body = gaSearchLandingPagesResponseSchema.parse(JSON.parse((await read(ctx)).body))
    expect(body).toMatchObject({
      status: 'unavailable',
      error: 'GA4 returned no Search Console rows (NO_LINK)',
      syncedAt: null,
      total: null,
      rows: [],
      totalRows: 0,
      windowStart: null,
      windowDays: null,
    })
    expect(body.attemptedAt).not.toBeNull()
  })

  it('refreshes only the snapshot slice with only=search-landing and skips it for other slices', async () => {
    const { searchLandingSpy, ai, social } = await mockGa(async () => readyReport())

    const scoped = await sync(ctx, { days: 30, only: 'search-landing' })
    expect(scoped.statusCode).toBe(200)
    const scopedBody = ga4SyncResponseDtoSchema.parse(JSON.parse(scoped.body))
    expect(scopedBody.syncedComponents).toEqual(['traffic', 'summary', 'search-landing'])
    expect(scopedBody.measurement.searchLandingPages?.status).toBe('ready')
    expect(searchLandingSpy).toHaveBeenCalledTimes(1)
    expect(ai).not.toHaveBeenCalled()
    expect(social).not.toHaveBeenCalled()

    const attempted = stateOf(ctx)?.searchLandingAttemptedAt
    const other = await sync(ctx, { days: 30, only: 'social' })
    expect(other.statusCode).toBe(200)
    const otherBody = ga4SyncResponseDtoSchema.parse(JSON.parse(other.body))
    expect(otherBody.syncedComponents).toEqual(['traffic', 'summary', 'social'])
    expect(otherBody.measurement.searchLandingPages).toBeUndefined()
    expect(searchLandingSpy).toHaveBeenCalledTimes(1)
    expect(stateOf(ctx)?.searchLandingAttemptedAt).toBe(attempted)

    const invalid = await sync(ctx, { only: 'landing' })
    expect(invalid.statusCode).toBe(400)
    expect(invalid.body).toContain('traffic, ai, social, search-landing')
  })

  it('leaves search-landing out of syncedComponents when only=search-landing did not store a snapshot', async () => {
    const { searchLandingSpy } = await mockGa(async () => readyReport())
    searchLandingSpy.mockRejectedValue(new GA4ApiError('GA4 API error (500): backend error', 500))

    const failed = await sync(ctx, { days: 30, only: 'search-landing' })

    expect(failed.statusCode).toBe(200)
    const failedBody = ga4SyncResponseDtoSchema.parse(JSON.parse(failed.body))
    expect(failedBody.syncedComponents).toEqual(['traffic', 'summary'])
    expect(failedBody.measurement.searchLandingPages).toMatchObject({ status: 'error', error: 'GA4 API error (500): backend error' })

    searchLandingSpy.mockResolvedValue({ status: 'unavailable', reason: 'GA4 returned no Search Console rows (NO_LINK)' })
    const refused = ga4SyncResponseDtoSchema.parse(JSON.parse((await sync(ctx, { days: 30, only: 'search-landing' })).body))
    expect(refused.syncedComponents).toEqual(['traffic', 'summary'])
    expect(refused.measurement.searchLandingPages?.status).toBe('unavailable')
  })

  it('reads never-synced with no Total and no rows, without a GA connection', async () => {
    await seedProject(ctx, 'unconnected', false)

    const response = await read(ctx, '', 'unconnected')

    expect(response.statusCode).toBe(200)
    expect(gaSearchLandingPagesResponseSchema.parse(JSON.parse(response.body))).toEqual({
      source: 'ga4-search-console-link',
      status: 'never-synced',
      error: null,
      syncedAt: null,
      attemptedAt: null,
      window: '28d',
      windowStart: null,
      windowEnd: null,
      windowDays: null,
      timeZone: null,
      subjectToThresholding: false,
      dataLossFromOtherRow: false,
      total: null,
      reportRowCount: null,
      rowsCapped: false,
      totalRows: 0,
      limit: 50,
      offset: 0,
      rows: [],
      searchConsoleLink: null,
    })
  })

  it.each([
    ['?window=30d', 'Invalid window "30d". Must be one of: 7d, 28d, 90d, 180d.'],
    ['?limit=0', '"limit" must be an integer between 1 and 1000'],
    ['?limit=1001', '"limit" must be an integer between 1 and 1000'],
    ['?limit=2.0000000000000001', '"limit" must be an integer between 1 and 1000'],
    ['?offset=-1', '"offset" must be a non-negative integer'],
  ])('rejects %s', async (query, message) => {
    const response = await read(ctx, query)
    expect(response.statusCode).toBe(400)
    expect(JSON.parse(response.body)).toMatchObject({ error: { code: 'VALIDATION_ERROR', message } })
  })

  it('404s an unknown project', async () => {
    expect((await read(ctx, '', 'missing')).statusCode).toBe(404)
  })

  it('publishes the read with its typed response schema in the OpenAPI document', async () => {
    const response = await ctx.app.inject({ method: 'GET', url: '/api/v1/openapi.json' })
    expect(response.statusCode).toBe(200)
    const spec = JSON.parse(response.body) as {
      paths: Record<string, { get?: { parameters?: Array<{ name: string; schema?: Record<string, unknown> }>; responses: Record<string, unknown> } }>
    }
    const operation = spec.paths['/api/v1/projects/{name}/ga/search-landing-pages']?.get
    expect(operation?.parameters?.map(parameter => parameter.name)).toEqual(['name', 'window', 'limit', 'offset'])
    expect(operation?.parameters?.find(parameter => parameter.name === 'window')?.schema).toMatchObject({ enum: ['7d', '28d', '90d', '180d'], default: '28d' })
    expect(operation?.responses['200']).toMatchObject({
      content: { 'application/json': { schema: { $ref: '#/components/schemas/GaSearchLandingPagesResponse' } } },
    })
    // The sync body's `only` carries the contract enum, so the generated SDK types it.
    const syncSpec = (spec.paths['/api/v1/projects/{name}/ga/sync'] as unknown as {
      post: { requestBody: { content: { 'application/json': { schema: { properties: { only: Record<string, unknown> } } } } } }
    }).post
    expect(syncSpec.requestBody.content['application/json'].schema.properties.only)
      .toMatchObject({ type: 'string', enum: ['traffic', 'ai', 'social', 'search-landing'] })
  })
})
