import Fastify from 'fastify'
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { useSharedRouteFixture } from './route-fixture.js'
import { and, eq } from 'drizzle-orm'
import {
  calendarDateRange,
  ga4StatusDtoSchema,
  gaAcquisitionResponseSchema,
  gaMeasurementAnalysisDtoSchema,
  gaOverviewResponseSchema,
  gaSearchLandingPagesResponseSchema,
  gaTrafficResponseSchema,
  RunKinds,
  RunStatuses,
} from '@canonry/canonry-contracts'
import type { GaOverviewWindow } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  archivedConnectionHistory, auditLog, gaMeasurementSyncStates, gaSearchLandingPages, gaSearchLandingWindows, gaSyncCoverage, gaTrafficSnapshots, projects, runs,
} from '@canonry/canonry-db'
import type { GA4DateRange, GA4WindowMetrics, GA4WindowMetricsPeriod } from '@canonry/canonry-integration-google-analytics'
import { apiRoutes } from '../src/index.js'
import type { OutcomeTelemetryEvent } from '../src/outcome-telemetry.js'
import type { Ga4CredentialRecord, Ga4CredentialStore } from '../src/ga.js'
import type { GoogleConnectionRecord, GoogleConnectionStore } from '../src/google.js'
import { dailyTotals } from './ga-sync-fixtures.js'

// GA4 rows carry no property, so a project's GA tables only ever hold one
// property's: every write that moves a project to another property, or to
// none, puts them away until that property is selected again. These tests sync
// one property into every GA table, make each such write, and read everything back.

const PROJECT = 'switching'
const BYSTANDER = 'bystander'
const DOMAIN = 'example.com'
const SIGN_IN_SERVICE = 'https://sign-in.example'
const OLD_PROPERTY = '111111'
const NEW_PROPERTY = '222222'
const CLIENT_EMAIL = 'ga@test.iam.gserviceaccount.com'

function daysAgo(days: number): string {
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
  // One OAuth connection per domain and type, keyed like the real store.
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
  const outcomes: OutcomeTelemetryEvent[] = []
  app.register(apiRoutes, {
    db,
    skipAuth: true,
    onOutcome: event => { outcomes.push(event) },
    ga4CredentialStore,
    googleConnectionStore,
    getGoogleAuthConfig: () => ({ clientId: 'test-client-id', clientSecret: 'test-client-secret' }),
    googleSignInService: SIGN_IN_SERVICE,
    // The Google routes register only with a state secret.
    googleStateSecret: 'test-state-secret',
  })
  return { app, db, credentials, googleConnections, outcomes }
}

type Context = ReturnType<typeof buildApp> & { projectId: string; bystanderId: string }

async function createProject(app: ReturnType<typeof buildApp>['app'], name: string, canonicalDomain = DOMAIN): Promise<string> {
  const response = await app.inject({
    method: 'PUT',
    url: `/api/v1/projects/${name}`,
    // A lead event, so the sync fills the lead table too.
    payload: {
      displayName: name,
      canonicalDomain,
      country: 'US',
      language: 'en',
      measurement: { marketingHosts: [], brandTerms: [], leadEventNames: ['generate_lead'] },
    },
  })
  expect(response.statusCode, response.body).toBe(201)
  return (JSON.parse(response.body) as { id: string }).id
}

function connectServiceAccount(ctx: Context, project: string, propertyId: string): void {
  const now = new Date().toISOString()
  ctx.credentials.set(project, { projectName: project, propertyId, clientEmail: CLIENT_EMAIL, privateKey: 'fake-key', createdAt: now, updatedAt: now })
}

/** The domain's OAuth `ga4` connection, live (unexpired) and on `propertyId`. */
function connectOAuth(ctx: Context, propertyId: string | null, over: Partial<GoogleConnectionRecord> = {}): void {
  const now = new Date().toISOString()
  ctx.googleConnections.set(`${DOMAIN}:ga4`, {
    domain: DOMAIN,
    connectionType: 'ga4',
    propertyId,
    accessToken: 'fake-access-token',
    // Each setup represents a new connection, outside any earlier verification cache.
    refreshToken: crypto.randomUUID(),
    tokenExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    createdAt: now,
    updatedAt: now,
    ...over,
  })
}

/** GA4's totals for a window and the period before it, both ending inside the synced days. */
function windowMetrics(windowKey: GaOverviewWindow): GA4WindowMetrics {
  const days = Number.parseInt(windowKey, 10)
  const period = (start: number, end: number): GA4WindowMetricsPeriod => ({
    startDate: daysAgo(start),
    endDate: daysAgo(end),
    activeUsers: 9,
    newUsers: 4,
    totalUsers: 9,
    sessions: 12,
    organicSessions: 5,
    views: 20,
    eventCount: 40,
    keyEvents: 1,
    engagementRate: 0.6,
    bounceRate: 0.4,
    engagementSeconds: 300,
  })
  return { windowKey, current: period(days, 1), previous: period(2 * days, days + 1) }
}

/** Every GA4 request a sync makes, each answered with a row, so a sync fills every GA table. */
async function mockGa4() {
  const ga = await import('@canonry/canonry-integration-google-analytics')
  vi.spyOn(ga, 'getAccessToken').mockResolvedValue('fake-token')
  vi.spyOn(ga, 'fetchAggregateSummary').mockResolvedValue({
    periodStart: daysAgo(30), periodEnd: daysAgo(1), totalSessions: 12, totalOrganicSessions: 5, totalUsers: 9,
  })
  vi.spyOn(ga, 'fetchWindowSummary').mockImplementation(async (_token, _property, windowKey) => ({
    windowKey, periodStart: daysAgo(30), periodEnd: daysAgo(1), totalSessions: 12, totalOrganicSessions: 5, totalDirectSessions: 3, totalUsers: 9,
  }))
  vi.spyOn(ga, 'fetchDailyTotals').mockResolvedValue(dailyTotals([
    { date: daysAgo(1), sessions: 12, users: 9, engagementRate: 0.6, newUsers: 4 },
  ]))
  vi.spyOn(ga, 'fetchWindowMetrics').mockImplementation(async (_token, _property, windowKey) => windowMetrics(windowKey))
  vi.spyOn(ga, 'fetchTrafficByLandingPage').mockResolvedValue([
    { date: daysAgo(1), landingPage: '/', sessions: 12, organicSessions: 5, directSessions: 3, users: 9 },
  ])
  vi.spyOn(ga, 'fetchAiReferrals').mockResolvedValue([
    { date: daysAgo(1), source: 'chatgpt.com', medium: 'referral', trafficClass: 'organic', channelGroup: 'Referral', landingPage: '/', sessions: 2, users: 2, sourceDimension: 'session' },
  ])
  vi.spyOn(ga, 'fetchSocialReferrals').mockResolvedValue([
    { date: daysAgo(1), source: 'facebook.com', medium: 'social', channelGroup: 'Organic Social', sessions: 1, users: 1 },
  ])
  vi.spyOn(ga, 'fetchAcquisitionByChannel').mockResolvedValue({
    startDate: daysAgo(90),
    endDate: daysAgo(1),
    rows: [{ date: daysAgo(1), channelGroup: 'Organic Search', source: 'google', medium: 'organic', hostName: DOMAIN, landingPage: '/', sessions: 5 }],
  })
  vi.spyOn(ga, 'fetchLeadEvents').mockResolvedValue({
    startDate: daysAgo(90),
    endDate: daysAgo(1),
    attributionScope: 'landing-page',
    rows: [{ date: daysAgo(1), eventName: 'generate_lead', channelGroup: 'Organic Search', source: 'google', medium: 'organic', hostName: DOMAIN, landingPage: '/', eventCount: 1 }],
  })
  vi.spyOn(ga, 'fetchSearchLandingPages').mockResolvedValue({
    status: 'ready',
    windows: [{
      window: '28d',
      periodStart: daysAgo(28),
      periodEnd: daysAgo(1),
      timeZone: 'America/New_York',
      total: { clicks: 9, impressions: 300, ctr: 0.03, averagePosition: 4.2, activeUsers: 7 },
      rows: [{ landingPage: '/', clicks: 9, impressions: 300, ctr: 0.03, averagePosition: 4.2, activeUsers: 7 }],
      reportRowCount: 1,
      rowsCapped: false,
      subjectToThresholding: false,
      dataLossFromOtherRow: false,
    }],
  })
  vi.spyOn(ga, 'fetchPageMetrics').mockResolvedValue({
    windows: [{
      window: '30d',
      periodStart: daysAgo(30),
      periodEnd: daysAgo(1),
      timeZone: 'America/New_York',
      total: { sessions: 12, activeUsers: 9, views: 20, engagementSeconds: 300 },
      rows: [{ pagePath: '/', sessions: 12, activeUsers: 9, views: 20, engagementSeconds: 300 }],
      reportRowCount: 1,
      rowsCapped: false,
      subjectToThresholding: false,
      dataLossFromOtherRow: false,
    }],
  })
  vi.spyOn(ga, 'verifyConnection').mockResolvedValue(true)
  vi.spyOn(ga, 'verifyConnectionWithToken').mockResolvedValue(true)
}

const DAY = 86_400_000
/** The tables that hold a row a day, by the report that fills them. */
const DAILY_TABLES = {
  traffic: 'ga_traffic_snapshots',
  ai: 'ga_ai_referrals',
  social: 'ga_social_referrals',
  acquisition: 'ga_acquisition_daily',
  leads: 'ga_lead_events_daily',
}
type DailyReport = keyof typeof DAILY_TABLES

/** Each daily report with the same value. */
function each<T>(value: T): Record<DailyReport, T> {
  return { traffic: value, ai: value, social: value, acquisition: value, leads: value }
}

/**
 * GA4 on a property with visits every day, as of now: a daily report answers one
 * row for each day it is asked for. Answers those ranges in order, in days ago:
 * `30..0` is from 30 days ago through today. `before` runs ahead of an answer,
 * and what it throws is the answer.
 */
async function dailyGa4(before: (report: DailyReport, range: string, days: number) => Promise<unknown> | void = () => {}) {
  vi.restoreAllMocks()
  await mockGa4()
  const ga = await import('@canonry/canonry-integration-google-analytics')
  const asked: Record<DailyReport, string[]> = { traffic: [], ai: [], social: [], acquisition: [], leads: [] }
  const today = Date.parse(daysAgo(0))
  const answer = async <T>(report: DailyReport, { startDate, endDate }: GA4DateRange, row: (date: string) => T): Promise<T[]> => {
    const range = [startDate, endDate].map(date => (today - Date.parse(date)) / DAY).join('..')
    asked[report].push(range)
    const dates = calendarDateRange(startDate, endDate)
    await before(report, range, dates.length)
    return dates.map(row)
  }
  const page = { channelGroup: 'Referral', landingPage: '/', hostName: DOMAIN }
  vi.mocked(ga.fetchAggregateSummary).mockImplementation(async (_token, _property, days) => ({
    periodStart: daysAgo(days!), periodEnd: daysAgo(0), totalSessions: 12, totalOrganicSessions: 5, totalUsers: 9,
  }))
  vi.mocked(ga.fetchDailyTotals).mockImplementation(async (_token, _property, _days, options) => dailyTotals(
    calendarDateRange(options!.dateRange!.startDate, options!.dateRange!.endDate)
      .map(date => ({ date, sessions: 12, users: 9, engagementRate: 0.6, newUsers: 4 }))))
  vi.mocked(ga.fetchTrafficByLandingPage).mockImplementation((_token, _property, _days, range) => answer('traffic', range!, date => (
    { date, landingPage: '/', sessions: 12, organicSessions: 5, directSessions: 3, users: 9 })))
  vi.mocked(ga.fetchAiReferrals).mockImplementation((_token, _property, _days, range) => answer('ai', range!, date => (
    { ...page, date, source: 'chatgpt.com', medium: 'referral', trafficClass: 'organic', sessions: 2, users: 2, sourceDimension: 'session' })))
  vi.mocked(ga.fetchSocialReferrals).mockImplementation((_token, _property, _days, range) => answer('social', range!, date => (
    { date, source: 'facebook.com', medium: 'social', channelGroup: 'Organic Social', sessions: 1, users: 1 })))
  vi.mocked(ga.fetchAcquisitionByChannel).mockImplementation(async (_token, _property, _days, options) => ({
    ...options!.dateRange!,
    rows: await answer('acquisition', options!.dateRange!, date => ({ ...page, date, source: 'chatgpt.com', medium: 'referral', sessions: 5 })),
  }))
  vi.mocked(ga.fetchLeadEvents).mockImplementation(async (_token, _property, _names, _days, range) => ({
    ...range!,
    attributionScope: 'landing-page',
    rows: await answer('leads', range!, date => ({ ...page, date, source: 'chatgpt.com', medium: 'referral', eventName: 'generate_lead', eventCount: 1 })),
  }))
  return asked
}

/** The day of each row of each daily report, oldest first. */
function storedDays(ctx: Context, where = '1'): Record<DailyReport, string[]> {
  return Object.fromEntries(Object.entries(DAILY_TABLES).map(([report, table]) => [report, ctx.db.$client
    .prepare(`SELECT date FROM ${table} WHERE project_id = ? AND ${where} ORDER BY date`).pluck().all(ctx.projectId)])) as Record<DailyReport, string[]>
}

/** Every daily report holds each day once, from its first through today, and none older than two weeks as it was while filling. */
function expectWhole(ctx: Context): void {
  for (const [report, days] of Object.entries(storedDays(ctx))) expect(days, report).toEqual(calendarDateRange(days[0]!, daysAgo(0)))
  expect(ctx.db.$client.prepare('SELECT component, date FROM ga_sync_coverage WHERE project_id = ? AND NOT settled AND date < ?')
    .all(ctx.projectId, daysAgo(13))).toEqual([])
}

/** Move the clock without a timer: only `Date` is fake. */
function startClock(now: string): (days: number) => void {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(now) })
  onTestFinished(() => { vi.useRealTimers() })
  return days => { vi.setSystemTime(Date.now() + days * DAY) }
}

async function sync(ctx: Context, project: string, payload: { days: number; only?: string } = { days: 30 }): Promise<void> {
  const response = await ctx.app.inject({ method: 'POST', url: `/api/v1/projects/${project}/ga/sync`, payload })
  expect(response.statusCode).toBe(200)
}

/**
 * The rows each `ga_*` table holds for the project. The tables come from the
 * schema itself, so a GA table added later is checked too. `ga_connections`
 * is left out: a legacy connection record that no sync writes.
 */
function gaRowCounts(ctx: Context, projectId: string): Record<string, number> {
  const tables = ctx.db.$client
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'ga_*' AND name <> 'ga_connections' ORDER BY name`)
    .all() as Array<{ name: string }>
  return Object.fromEntries(tables.map(({ name }) => {
    const row = ctx.db.$client.prepare(`SELECT count(*) AS count FROM "${name}" WHERE project_id = ?`).get(projectId) as { count: number }
    return [name, row.count]
  }))
}

/** Every row of the project in every `ga_*` table. */
function gaRows(ctx: Context, projectId: string): Record<string, unknown[]> {
  return Object.fromEntries(Object.keys(gaRowCounts(ctx, projectId)).map(name => [name, ctx.db.$client
    .prepare(`SELECT * FROM "${name}" WHERE project_id = ?`).all(projectId)
    .map(row => JSON.stringify(row)).sort()]))
}

/** Row counts after a sync, which filled every GA table, so a later 0 proves the rows left. */
function syncedRowCounts(ctx: Context, projectId: string): Record<string, number> {
  const counts = gaRowCounts(ctx, projectId)
  expect(Object.keys(counts)).toEqual(expect.arrayContaining([
    'ga_acquisition_daily', 'ga_daily_totals', 'ga_lead_events_daily', 'ga_measurement_sync_state', 'ga_traffic_window_summaries', 'ga_window_metrics',
  ]))
  expect(Object.entries(counts).filter(([, count]) => count === 0)).toEqual([])
  return counts
}

function emptied(counts: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.keys(counts).map(table => [table, 0]))
}

/**
 * What the project's GA reads report: the stored-data reads always, and the
 * reads that need a connection while it has one.
 */
async function gaReads(ctx: Context, project: string) {
  const get = async (url: string): Promise<unknown> => {
    const response = await ctx.app.inject({ method: 'GET', url: `/api/v1/projects/${project}/ga/${url}` })
    expect(response.statusCode, url).toBe(200)
    return JSON.parse(response.body)
  }
  const status = ga4StatusDtoSchema.parse(await get('status'))
  const acquisition = gaAcquisitionResponseSchema.parse(await get('acquisition'))
  const analysis = gaMeasurementAnalysisDtoSchema.parse(await get('measurement-analysis'))
  const landing = gaSearchLandingPagesResponseSchema.parse(await get('search-landing-pages'))
  const stored = {
    // The property the project resolves to; null without a GA connection.
    propertyId: status.propertyId,
    lastSyncedAt: status.lastSyncedAt,
    acquisition: { status: acquisition.status, sessions: acquisition.totalSessions },
    leads: analysis.leads.status,
    engagement: analysis.engagement.status,
    searchLanding: { status: landing.status, clicks: landing.total?.organicGoogleSearchClicks ?? null },
  }
  if (!status.connected) return stored
  const traffic = gaTrafficResponseSchema.parse(await get('traffic'))
  const overview = gaOverviewResponseSchema.parse(await get('overview?window=30d'))
  return {
    ...stored,
    trafficSessions: traffic.totalSessions,
    overview: {
      syncedAt: overview.syncedAt,
      sessions: overview.totals.sessions,
      daysWithSessions: overview.days.filter(day => (day.values.sessions ?? 0) > 0).length,
    },
  }
}

/** The reads of a project on `OLD_PROPERTY` after one sync. */
const SYNCED = {
  propertyId: OLD_PROPERTY,
  lastSyncedAt: expect.any(String),
  acquisition: { status: 'ready', sessions: 5 },
  leads: 'ready',
  engagement: 'ready',
  searchLanding: { status: 'ready', clicks: 9 },
  trafficSessions: 12,
  overview: { syncedAt: expect.any(String), sessions: 12, daysWithSessions: 1 },
}

/** The reads of a project with no GA data, on `propertyId` or with no GA connection. */
function neverSynced(propertyId: string | null) {
  const stored = {
    propertyId,
    lastSyncedAt: null,
    acquisition: { status: 'never-synced', sessions: 0 },
    leads: 'never-synced',
    engagement: 'unavailable',
    searchLanding: { status: 'never-synced', clicks: null },
  }
  if (propertyId === null) return stored
  return { ...stored, trafficSessions: 0, overview: { syncedAt: null, sessions: null, daysWithSessions: 0 } }
}

function historyMovedAudits(ctx: Context, projectId: string) {
  return ctx.db.select({ actor: auditLog.actor, entityId: auditLog.entityId, diff: auditLog.diff })
    .from(auditLog)
    .where(and(eq(auditLog.projectId, projectId), eq(auditLog.action, 'ga4.history-moved')))
    .all()
    .map(entry => ({ ...entry, diff: JSON.parse(entry.diff ?? 'null') as unknown }))
}

function total(counts: Record<string, number>): number {
  return Object.values(counts).reduce((sum, count) => sum + count, 0)
}

function serviceAccountKey(privateKey = 'fake-key'): string {
  return JSON.stringify({ client_email: CLIENT_EMAIL, private_key: privateKey })
}

async function gaConnect(ctx: Context, project: string, payload: Record<string, unknown>): Promise<number> {
  return (await ctx.app.inject({ method: 'POST', url: `/api/v1/projects/${project}/ga/connect`, payload })).statusCode
}

async function googleDisconnectGa4(ctx: Context): Promise<number> {
  return (await ctx.app.inject({ method: 'DELETE', url: `/api/v1/projects/${PROJECT}/google/connections/ga4` })).statusCode
}

/** Google's OAuth flow as the browser completes it: start it, then return to the callback with its signed state. */
async function googleOAuthCallback(ctx: Context, payload: { type: string; propertyId: string }): Promise<number> {
  const google = await import('@canonry/canonry-integration-google')
  vi.spyOn(google, 'exchangeCode').mockResolvedValue({
    access_token: 'new-access-token', refresh_token: 'new-refresh-token', expires_in: 3600, token_type: 'Bearer',
  })
  const started = await ctx.app.inject({ method: 'POST', url: `/api/v1/projects/${PROJECT}/google/connect`, payload })
  expect(started.statusCode).toBe(200)
  const state = new URL((JSON.parse(started.body) as { authUrl: string }).authUrl).searchParams.get('state') ?? ''
  return (await ctx.app.inject({ method: 'GET', url: `/api/v1/google/callback?code=test-code&state=${encodeURIComponent(state)}` })).statusCode
}

describe('GA4 data belongs to one property', () => {
  let ctx: Context

  beforeAll(async () => {
    const base = buildApp()
    await base.app.ready()
    const projectId = await createProject(base.app, PROJECT)
    // On another domain, with its own service account: no write below concerns it.
    const bystanderId = await createProject(base.app, BYSTANDER, 'example.org')
    ctx = { ...base, projectId, bystanderId }
  })

  useSharedRouteFixture(() => ctx)

  beforeEach(async () => {
    ctx.credentials.clear()
    ctx.googleConnections.clear()
    ctx.outcomes.length = 0
    connectServiceAccount(ctx, BYSTANDER, OLD_PROPERTY)
    await mockGa4()
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  async function review() {
    const status = await ctx.app.inject(`/api/v1/projects/${PROJECT}/ga/status`)
    expect(status.statusCode).toBe(200)
    const { revision } = ga4StatusDtoSchema.parse(status.json())
    return revision
  }

  it('protects newly synced sibling reports from a stale OAuth picker and disconnect behind a service account', async () => {
    const sibling = await createProject(ctx.app, 'sibling')
    connectOAuth(ctx, null)
    const expectedRevision = await review()
    expect(await gaConnect(ctx, 'sibling', { propertyId: OLD_PROPERTY })).toBe(200)
    await sync(ctx, 'sibling')
    const before = syncedRowCounts(ctx, sibling)
    const select = await ctx.app.inject({
      method: 'POST', url: `/api/v1/projects/${PROJECT}/ga/connect`, payload: { propertyId: NEW_PROPERTY, expectedRevision },
    })
    expect(select.statusCode).toBe(409)
    expect(select.json().error).toMatchObject({ code: 'CONFLICT', details: { reason: 'ga4-connection-changed' } })
    expect(gaRowCounts(ctx, sibling)).toEqual(before)
    expect(historyMovedAudits(ctx, sibling)).toEqual([])
    connectServiceAccount(ctx, PROJECT, '333333')
    const covered = await review()
    expect(await gaConnect(ctx, PROJECT, { propertyId: NEW_PROPERTY, expectedRevision: covered })).toBe(200)
    expect(gaRowCounts(ctx, sibling)).toEqual(emptied(before))

    const remove = (revision: string | undefined) => ctx.app.inject({
      method: 'DELETE', url: `/api/v1/projects/${PROJECT}/ga/disconnect?expectedRevision=${revision}`,
    })
    const stale = await remove(covered)
    expect(stale.statusCode).toBe(409)
    expect(stale.json().error).toMatchObject({ code: 'CONFLICT', details: { reason: 'ga4-connection-changed' } })
    expect(ctx.credentials.get(PROJECT)?.propertyId).toBe('333333')
    expect(ctx.googleConnections.get(DOMAIN + ':ga4')?.propertyId).toBe(NEW_PROPERTY)
    expect((await remove(await review())).statusCode).toBe(204)
    expect(ctx.credentials.has(PROJECT)).toBe(false)
    expect(ctx.googleConnections.has(DOMAIN + ':ga4')).toBe(false)
  })

  it('preserves rotated credentials with identical public metadata until the replacement is reviewed', async () => {
    connectServiceAccount(ctx, PROJECT, OLD_PROPERTY)
    connectOAuth(ctx, OLD_PROPERTY)
    const remove = (revision: string | undefined) => ctx.app.inject({
      method: 'DELETE', url: `/api/v1/projects/${PROJECT}/ga/disconnect?expectedRevision=${revision}`,
    })
    const account = ctx.credentials.get(PROJECT)!
    const grant = ctx.googleConnections.get(DOMAIN + ':ga4')!
    const beforeKeyRotation = await review()
    ctx.credentials.set(PROJECT, { ...account, privateKey: 'rotated-private-key' })
    const beforeGrantRotation = await review()
    ctx.googleConnections.set(DOMAIN + ':ga4', { ...grant, refreshToken: 'rotated-refresh-token' })
    const current = await ctx.app.inject(`/api/v1/projects/${PROJECT}/ga/status`)
    expect(current.body).not.toMatch(/rotated-private-key|rotated-refresh-token|fake-access-token/)
    expect(beforeKeyRotation).not.toBe(beforeGrantRotation)
    for (const old of [beforeKeyRotation, beforeGrantRotation]) {
      const stale = await remove(old)
      expect(stale.statusCode).toBe(409)
      expect(stale.json().error).toMatchObject({ code: 'CONFLICT', details: { reason: 'ga4-connection-changed' } })
    }
    expect(ctx.credentials.get(PROJECT)?.privateKey).toBe('rotated-private-key')
    expect(ctx.googleConnections.get(DOMAIN + ':ga4')?.refreshToken).toBe('rotated-refresh-token')
    expect((await remove(ga4StatusDtoSchema.parse(current.json()).revision)).statusCode).toBe(204)
  })

  it.each(['service account', 'OAuth'])('rechecks %s approval after provider verification yields to a replacement', async method => {
    const ga = await import('@canonry/canonry-integration-google-analytics')
    const service = method === 'service account'
    if (!service) connectOAuth(ctx, null)
    const replace = async () => {
      connectServiceAccount(ctx, PROJECT, OLD_PROPERTY)
      return true
    }
    if (service) vi.mocked(ga.verifyConnection).mockImplementationOnce(replace)
    else vi.mocked(ga.verifyConnectionWithToken).mockImplementationOnce(replace)
    const save = async () => ctx.app.inject({
      method: 'POST', url: `/api/v1/projects/${PROJECT}/ga/connect`,
      payload: { propertyId: NEW_PROPERTY, ...(service && { keyJson: serviceAccountKey() }), expectedRevision: await review() },
    })
    const stale = await save()
    expect(stale.statusCode).toBe(409)
    expect(stale.json().error).toMatchObject({ code: 'CONFLICT', details: { reason: 'ga4-connection-changed' } })
    expect(ctx.credentials.get(PROJECT)?.propertyId).toBe(OLD_PROPERTY)
    if (!service) expect(ctx.googleConnections.get(DOMAIN + ':ga4')?.propertyId).toBeNull()
    expect((await save()).statusCode).toBe(200)
    expect((service ? ctx.credentials.get(PROJECT) : ctx.googleConnections.get(DOMAIN + ':ga4'))?.propertyId).toBe(NEW_PROPERTY)
  })

  it('refuses to publish a stale OAuth token or property after another Google account reconnects', async () => {
    let release!: (value: Response) => void
    let entered!: () => void
    const waiting = new Promise<void>(resolve => { entered = resolve })
    vi.stubGlobal('fetch', async () => {
      entered()
      return new Promise<Response>(resolve => { release = resolve })
    })
    onTestFinished(() => { vi.unstubAllGlobals() })
    connectOAuth(ctx, null, { googleApp: 'canonry', grantId: 'old-grant', refreshToken: 'old-refresh', tokenExpiresAt: new Date(0).toISOString() })
    const request = ctx.app.inject({ method: 'POST', url: `/api/v1/projects/${PROJECT}/ga/connect`, payload: { propertyId: OLD_PROPERTY } })
    await waiting
    connectOAuth(ctx, NEW_PROPERTY, { googleApp: 'own', grantId: 'new-grant', accessToken: 'new-access', refreshToken: 'new-refresh' })
    release(Response.json({ access_token: 'stale-access', expires_in: 3600, token_type: 'Bearer' }))
    const failed = await request
    expect(failed.statusCode).toBe(409)
    expect(ctx.googleConnections.get(`${DOMAIN}:ga4`)).toMatchObject({ googleApp: 'own', grantId: 'new-grant', accessToken: 'new-access', propertyId: NEW_PROPERTY })

    const ga = await import('@canonry/canonry-integration-google-analytics')
    let verifyEntered!: () => void
    let finishVerification!: (value: boolean) => void
    const verifying = new Promise<void>(resolve => { verifyEntered = resolve })
    vi.spyOn(ga, 'verifyConnectionWithToken').mockImplementationOnce(async () => {
      verifyEntered()
      return new Promise<boolean>(resolve => { finishVerification = resolve })
    })
    const selection = ctx.app.inject({ method: 'POST', url: `/api/v1/projects/${PROJECT}/ga/connect`, payload: { propertyId: OLD_PROPERTY } })
    await verifying
    connectOAuth(ctx, NEW_PROPERTY, { googleApp: 'canonry', grantId: 'third-grant', accessToken: 'third-access', refreshToken: 'third-refresh' })
    finishVerification(true)
    expect((await selection).statusCode).toBe(409)
    expect(ctx.googleConnections.get(`${DOMAIN}:ga4`)).toMatchObject({ googleApp: 'canonry', grantId: 'third-grant', accessToken: 'third-access', propertyId: NEW_PROPERTY })
  })

  it("renews a built-in sign-in through Canonry's service, though an own app is saved", async () => {
    const asked: { url: string; form: Record<string, string> }[] = []
    let answer = () => Response.json({ access_token: 'renewed', expires_in: 3600, token_type: 'Bearer' })
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      asked.push({ url, form: Object.fromEntries(new URLSearchParams(init.body as string)) })
      return answer()
    })
    onTestFinished(() => { vi.unstubAllGlobals() })
    const expired = { googleApp: 'canonry' as const, refreshToken: 'built-in-refresh', tokenExpiresAt: new Date(0).toISOString() }
    connectOAuth(ctx, null, expired)
    expect(await gaConnect(ctx, PROJECT, { propertyId: OLD_PROPERTY })).toBe(200)
    expect(asked).toEqual([{ url: `${SIGN_IN_SERVICE}/google/token`, form: { grant_type: 'refresh_token', refresh_token: 'built-in-refresh' } }])
    expect(ctx.googleConnections.get(`${DOMAIN}:ga4`)).toMatchObject({ accessToken: 'renewed', googleApp: 'canonry', propertyId: OLD_PROPERTY })

    // The service being down says nothing about the sign-in, so the connection stays.
    answer = () => Response.json({ error: 'temporarily_unavailable' }, { status: 503 })
    connectOAuth(ctx, OLD_PROPERTY, { ...expired, refreshToken: 'built-in-refresh-2' })
    const down = await ctx.app.inject(`/api/v1/projects/${PROJECT}/ga/properties`)
    expect(down.json().error.code).toBe('PROVIDER_ERROR')
    expect(ctx.googleConnections.has(`${DOMAIN}:ga4`)).toBe(true)
  })

  it.each([
    ['returns late', false],
    // A cancelled run cannot be marked failed, so the provider error is not the answer.
    ['fails after the cancel', true],
  ] as const)('preserves cancellation when a GA4 report %s and admits a subsequent sync', async (_case, fails) => {
    connectServiceAccount(ctx, PROJECT, OLD_PROPERTY)
    const ga = await import('@canonry/canonry-integration-google-analytics')
    const fetching = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    vi.mocked(ga.fetchAggregateSummary).mockImplementationOnce(async () => {
      fetching.resolve()
      await release.promise
      if (fails) throw new Error('GA4 Data API error (503): backend unavailable')
      return { periodStart: daysAgo(30), periodEnd: daysAgo(1), totalSessions: 12, totalOrganicSessions: 5, totalUsers: 9 }
    })
    const request = ctx.app.inject({ method: 'POST', url: `/api/v1/projects/${PROJECT}/ga/sync`, payload: { days: 30 } }).then(res => res)
    await fetching.promise
    const active = ctx.db.select().from(runs).where(and(
      eq(runs.projectId, ctx.projectId), eq(runs.kind, RunKinds['ga-sync']), eq(runs.status, RunStatuses.running),
    )).get()!
    const before = gaRowCounts(ctx, ctx.projectId)
    const cancel = await ctx.app.inject({ method: 'POST', url: `/api/v1/runs/${active.id}/cancel` })
    const cancelled = ctx.db.select().from(runs).where(eq(runs.id, active.id)).get()
    release.resolve()
    const result = await request
    expect(cancel.statusCode).toBe(200)
    expect(cancelled?.status).toBe(RunStatuses.cancelled)
    expect(result.statusCode).toBe(409)
    expect(result.json()).toMatchObject({ error: { code: 'RUN_CANCELLED', details: { runId: active.id, reason: 'cancelled' } } })
    // The generated SDK types its errors from the spec, so the answer is declared there.
    const spec = (await ctx.app.inject({ method: 'GET', url: '/api/v1/openapi.json' })).json<{ paths: Record<string, { post?: { responses: Record<string, unknown> } }> }>()
    expect(spec.paths['/api/v1/projects/{name}/ga/sync']?.post?.responses).toHaveProperty(String(result.statusCode))
    expect(ctx.db.select().from(runs).where(eq(runs.id, active.id)).get()).toEqual(cancelled)
    expect(ga.fetchTrafficByLandingPage).not.toHaveBeenCalled()
    expect(gaRowCounts(ctx, ctx.projectId)).toEqual(before)
    // The cancelled sync's one outcome says it was cancelled, never that it failed.
    expect(ctx.outcomes.filter(row => row.properties.feature === 'ga4').map(row => row.properties)).toEqual([
      expect.objectContaining({ operation: 'sync', status: 'cancelled', reasonCode: 'CANCELLED_BY_USER' }),
    ])

    await sync(ctx, PROJECT)
    expect(ga.fetchTrafficByLandingPage).toHaveBeenCalled()
    expect(await gaReads(ctx, PROJECT)).toEqual(SYNCED)
  })

  it('puts away every row the syncs stored on ga disconnect, and brings them back with the property', async () => {
    connectServiceAccount(ctx, PROJECT, OLD_PROPERTY)
    connectOAuth(ctx, OLD_PROPERTY)
    await sync(ctx, PROJECT)
    await sync(ctx, BYSTANDER)
    const before = syncedRowCounts(ctx, ctx.projectId)
    const rows = gaRows(ctx, ctx.projectId)
    const bystander = syncedRowCounts(ctx, ctx.bystanderId)
    expect(await gaReads(ctx, PROJECT)).toEqual(SYNCED)

    const response = await ctx.app.inject({ method: 'DELETE', url: `/api/v1/projects/${PROJECT}/ga/disconnect` })

    expect(response.statusCode).toBe(204)
    expect(gaRowCounts(ctx, ctx.projectId)).toEqual(emptied(before))
    expect(await gaReads(ctx, PROJECT)).toEqual(neverSynced(null))
    expect(gaRowCounts(ctx, ctx.bystanderId)).toEqual(bystander)

    // Another property starts empty, and never sees what was put away.
    expect(await gaConnect(ctx, PROJECT, { propertyId: NEW_PROPERTY, keyJson: serviceAccountKey() })).toBe(200)
    expect(await gaReads(ctx, PROJECT)).toEqual(neverSynced(NEW_PROPERTY))
    expect(await gaConnect(ctx, PROJECT, { propertyId: OLD_PROPERTY, keyJson: serviceAccountKey() })).toBe(200)
    expect(gaRows(ctx, ctx.projectId)).toEqual(rows)
    expect(await gaReads(ctx, PROJECT)).toEqual(SYNCED)
    expect(gaRowCounts(ctx, ctx.bystanderId)).toEqual(bystander)
    expect(historyMovedAudits(ctx, ctx.projectId).map(entry => entry.diff)).toEqual([
      { previousPropertyId: OLD_PROPERTY, propertyId: null, archived: total(before), restored: 0 },
      { previousPropertyId: NEW_PROPERTY, propertyId: OLD_PROPERTY, archived: 0, restored: total(before) },
    ])
  })

  it('puts away the rows of a removed service account when the project reads on through a shared sign-in', async () => {
    connectOAuth(ctx, OLD_PROPERTY)
    ctx.googleConnections.get(`${DOMAIN}:ga4`)!.createdByProjectId = await createProject(ctx.app, 'sibling')
    await sync(ctx, PROJECT)
    const signInRows = gaRows(ctx, ctx.projectId)
    expect(await gaConnect(ctx, PROJECT, { propertyId: NEW_PROPERTY, keyJson: serviceAccountKey() })).toBe(200)
    await sync(ctx, PROJECT)
    const ownRows = gaRows(ctx, ctx.projectId)
    const disconnect = async () => expect((await ctx.app.inject({ method: 'DELETE', url: `/api/v1/projects/${PROJECT}/ga/disconnect` })).statusCode).toBe(204)

    await disconnect()
    expect(gaRows(ctx, ctx.projectId)).toEqual(signInRows)
    expect(await gaConnect(ctx, PROJECT, { propertyId: NEW_PROPERTY, keyJson: serviceAccountKey() })).toBe(200)
    expect(gaRows(ctx, ctx.projectId)).toEqual(ownRows)

    // Both read the same property: the rows stay.
    expect(await gaConnect(ctx, PROJECT, { propertyId: OLD_PROPERTY, keyJson: serviceAccountKey() })).toBe(200)
    await disconnect()
    expect(gaRows(ctx, ctx.projectId)).toEqual(signInRows)
    expect(historyMovedAudits(ctx, ctx.projectId)).toHaveLength(4)
  })

  it('keeps rows stored before syncs recorded their property, and takes it from the connection', async () => {
    const forgetProperty = () => { for (const table of [gaSyncCoverage, gaSearchLandingPages, gaSearchLandingWindows]) ctx.db.delete(table).run() }
    connectServiceAccount(ctx, PROJECT, OLD_PROPERTY)
    await sync(ctx, PROJECT)
    ctx.db.update(gaTrafficSnapshots).set({ date: '2026-01-01' }).where(eq(gaTrafficSnapshots.projectId, ctx.projectId)).run()
    const old = gaRows(ctx, ctx.projectId).ga_traffic_snapshots!
    forgetProperty()
    await dailyGa4()
    await sync(ctx, PROJECT)
    expect(gaRows(ctx, ctx.projectId).ga_traffic_snapshots).toEqual(expect.arrayContaining(old))

    const before = syncedRowCounts(ctx, ctx.projectId)
    forgetProperty()
    const rows = gaRows(ctx, ctx.projectId)
    expect((await ctx.app.inject({ method: 'DELETE', url: `/api/v1/projects/${PROJECT}/ga/disconnect` })).statusCode).toBe(204)
    expect(gaRowCounts(ctx, ctx.projectId)).toEqual(emptied(before))
    expect(await gaConnect(ctx, PROJECT, { propertyId: OLD_PROPERTY, keyJson: serviceAccountKey() })).toBe(200)
    expect(gaRows(ctx, ctx.projectId)).toEqual(rows)
  })

  it('puts away rows of another property before a sync stores its own, when no request moved them', async () => {
    connectServiceAccount(ctx, PROJECT, OLD_PROPERTY)
    await sync(ctx, PROJECT)
    const rows = gaRows(ctx, ctx.projectId)

    // A hand-edited config, or a connection saved by a request that then failed.
    connectServiceAccount(ctx, PROJECT, NEW_PROPERTY)
    await sync(ctx, PROJECT)
    const properties = ctx.db.$client.prepare('SELECT DISTINCT property_id FROM ga_sync_coverage WHERE project_id = ?').pluck()
    expect(properties.all(ctx.projectId)).toEqual([NEW_PROPERTY])
    expect(syncedRowCounts(ctx, ctx.projectId)).toEqual(Object.fromEntries(Object.entries(rows).map(([name, stored]) => [name, stored.length])))
    expect(Object.values(gaRows(ctx, ctx.projectId)).flat().filter(row => Object.values(rows).flat().includes(row))).toEqual([])

    expect(await gaConnect(ctx, PROJECT, { propertyId: OLD_PROPERTY, keyJson: serviceAccountKey() })).toBe(200)
    expect(gaRows(ctx, ctx.projectId)).toEqual(rows)
  })

  it('brings back what was kept before a sync, when no request selected the property again', async () => {
    connectServiceAccount(ctx, PROJECT, OLD_PROPERTY)
    await sync(ctx, PROJECT)
    const coverage = gaRows(ctx, ctx.projectId).ga_sync_coverage!
    expect((await ctx.app.inject({ method: 'DELETE', url: `/api/v1/projects/${PROJECT}/ga/disconnect` })).statusCode).toBe(204)

    connectServiceAccount(ctx, PROJECT, OLD_PROPERTY)
    await sync(ctx, PROJECT)
    // The days this sync did not read again are the ones that were kept, and
    // nothing stays behind for a later disconnect to replace.
    const kept = gaRows(ctx, ctx.projectId).ga_sync_coverage!.filter(row => coverage.includes(row))
    expect(kept).not.toEqual([])
    expect(ctx.db.select().from(archivedConnectionHistory).all()).toEqual([])
  })

  it('reads the days it missed after time away, and each day once more when GA4 has settled it', async () => {
    const pass = startClock('2026-06-01T12:00:00Z')
    /** Syncs `later` days later, and answers the ranges each daily report asked for. */
    const syncAfter = async (later: number, payload?: { days: number; only?: string }) => {
      pass(later)
      const asked = await dailyGa4()
      await sync(ctx, PROJECT, payload)
      return asked
    }
    connectServiceAccount(ctx, PROJECT, OLD_PROPERTY)
    expect(await syncAfter(0)).toEqual({ ...each(['30..0']), acquisition: ['180..0'], leads: ['180..0'] })
    // Day to day: the last two weeks, and the day that just left them, also when a sync asks for less.
    expect(await syncAfter(1)).toEqual(each(['14..0']))
    expect(await syncAfter(1, { days: 7 })).toEqual(each(['7..0', '14..14']))
    expectWhole(ctx)

    // Away for as long as a sync goes back: no day is unread, but the last two weeks were read while they were filling.
    expect((await ctx.app.inject({ method: 'DELETE', url: `/api/v1/projects/${PROJECT}/ga/disconnect` })).statusCode).toBe(204)
    expect(await gaConnect(ctx, PROJECT, { propertyId: OLD_PROPERTY, keyJson: serviceAccountKey() })).toBe(200)
    expect(await syncAfter(30)).toEqual(each(['30..0', '43..37', '36..31']))
    expectWhole(ctx)
    expect(await syncAfter(1)).toEqual(each(['14..0']))
    expect(await syncAfter(80)).toEqual(each(['30..0', '93..87', '86..80', '79..73', '72..66', '65..59', '58..52', '51..45', '44..38', '37..31']))
    expectWhole(ctx)
    const aiMonths = async (startDate: string, endDate: string) => {
      const { months, trend } = (await ctx.app.inject({
        method: 'GET', url: `/api/v1/projects/${PROJECT}/ga/ai-referral-daily?startDate=${startDate}&endDate=${endDate}`,
      })).json<{ months: Array<{ month: string; sessions: number | null; complete: boolean }>; trend: unknown }>()
      return { months: months.map(({ month, sessions, complete }) => [month, sessions, complete]), trend }
    }
    // Each report catches up from its own last day. Until then its days are unread, whatever the others read.
    await syncAfter(40, { days: 30, only: 'traffic' })
    expect((await aiMonths('2026-08-01', '2026-10-31')).months).toEqual([['2026-08', 62, true], ['2026-09', 44, false], ['2026-10', null, false]])
    const missed = ['30..0', '54..48', '47..41', '40..34', '33..31']
    expect(await syncAfter(1)).toEqual({ ...each(['14..0']), ai: missed, social: missed })
    expectWhole(ctx)

    // Back after more than a year. GA4 detail goes back 180 days, daily totals 360.
    expect((await syncAfter(400)).ai.slice(0, 2)).toEqual(['30..0', '180..174'])
    expect(storedDays(ctx).ai).toEqual([...calendarDateRange('2026-05-02', '2026-11-02'), ...calendarDateRange('2027-06-10', '2027-12-07')])
    // The site had visits on the days between, but no sync asked which of them came from AI.
    expect(await aiMonths('2026-10-01', '2027-08-31')).toMatchObject({
      months: [
        ['2026-10', 62, true], ['2026-11', 4, false], ['2026-12', null, false], ['2027-01', null, false], ['2027-02', null, false],
        ['2027-03', null, false], ['2027-04', null, false], ['2027-05', null, false], ['2027-06', 42, false], ['2027-07', 62, true], ['2027-08', 62, true],
      ],
      trend: { start: 2, end: 2 },
    })
  })

  it.each([
    {
      name: 'GA4 fails',
      during: () => { throw new Error('GA4 Data API error (503): backend unavailable') },
      status: 200, run: RunStatuses.completed, outcome: 'partial',
    },
    {
      name: 'the sync is cancelled',
      during: (c: Context, runId: string) => c.app.inject({ method: 'POST', url: `/api/v1/runs/${runId}/cancel` }).then(),
      status: 409, run: RunStatuses.cancelled, outcome: 'cancelled',
    },
    {
      name: 'the project moves to another property',
      during: (c: Context) => gaConnect(c, PROJECT, { propertyId: NEW_PROPERTY, keyJson: serviceAccountKey() }),
      status: 400, run: RunStatuses.failed, outcome: 'failed',
    },
  ])('saves the days of a busy property, then the ones it missed week by week, until $name', async ({ during, status, run, outcome }) => {
    const pass = startClock('2026-06-01T12:00:00Z')
    // Two months of this property are more rows than GA4 gives for one report.
    const busy = (days: number) => { if (days > 31) throw new Error('GA4 report truncated: page limit (50) reached before all rows were fetched') }
    const latestRun = () => ctx.db.$client.prepare('SELECT id, status FROM runs WHERE project_id = ? ORDER BY rowid DESC LIMIT 1')
      .get(ctx.projectId) as { id: string; status: string }
    connectServiceAccount(ctx, PROJECT, OLD_PROPERTY)
    await dailyGa4()
    await sync(ctx, PROJECT)

    pass(60)
    await dailyGa4((report, range, days) => {
      busy(days)
      if (report === 'ai' && range === '66..60') return during(ctx, latestRun().id)
    })
    const response = await ctx.app.inject({ method: 'POST', url: `/api/v1/projects/${PROJECT}/ga/sync`, payload: { days: 30 } })
    expect(response.statusCode, response.body).toBe(status)
    expect(response.json<{ missedDays?: unknown }>().missedDays).toEqual(status === 200
      ? { startDate: daysAgo(66), endDate: daysAgo(31), error: 'GA4 Data API error (503): backend unavailable' }
      : undefined)
    const { id, status: ended } = latestRun()
    expect(ended).toBe(run)
    expect(ctx.outcomes.findLast(event => event.properties.operation === 'sync')?.properties.status).toBe(outcome)
    // Another property never sees them. For this one, all that came before is saved, and of that week no report.
    if (run === RunStatuses.failed) expect(storedDays(ctx)).toEqual(each([]))
    expect(await gaConnect(ctx, PROJECT, { propertyId: OLD_PROPERTY, keyJson: serviceAccountKey() })).toBe(200)
    expect(storedDays(ctx, `sync_run_id = '${id}'`)).toEqual(each([
      ...calendarDateRange(daysAgo(73), daysAgo(67)), ...calendarDateRange(daysAgo(30), daysAgo(0)),
    ]))

    pass(1)
    const asked = await dailyGa4((_report, _range, days) => busy(days))
    await sync(ctx, PROJECT)
    expect(asked.ai.slice(0, 2)).toEqual(['14..0', '67..61'])
    expectWhole(ctx)
  })

  it('catches up on channel sessions and lead events only together, because lead rates divide one by the other', async () => {
    const pass = startClock('2026-06-01T12:00:00Z')
    connectServiceAccount(ctx, PROJECT, OLD_PROPERTY)
    await dailyGa4()
    await sync(ctx, PROJECT)
    const caughtUp = each(['30..0', '73..67', '66..60', '59..53', '52..46', '45..39', '38..32', '31..31'])
    for (const failing of ['acquisition', 'leads'] as const) {
      pass(60)
      const asked = await dailyGa4(report => { if (report === failing) throw new Error('GA4 Data API error (503): backend unavailable') })
      await sync(ctx, PROJECT)
      expect(asked, failing).toEqual({ ...caughtUp, acquisition: ['30..0'], leads: ['30..0'] })
      pass(1)
      await dailyGa4()
      await sync(ctx, PROJECT)
      expectWhole(ctx)
    }
    // A project that counts no lead events has no rate to spoil, and asks for none, even if its stored state names an empty list.
    ctx.db.update(projects).set({ measurement: { marketingHosts: [], brandTerms: [], leadEventNames: [] } }).where(eq(projects.id, ctx.projectId)).run()
    ctx.db.update(gaMeasurementSyncStates).set({ leadEventNames: [] }).run()
    pass(60)
    const asked = await dailyGa4()
    await sync(ctx, PROJECT)
    expect(asked).toEqual({ ...caughtUp, leads: [] })
  })

  it('goes on from the days an older version read, which recorded neither them nor their property', async () => {
    const pass = startClock('2026-06-01T12:00:00Z')
    connectServiceAccount(ctx, PROJECT, OLD_PROPERTY)
    await dailyGa4()
    await sync(ctx, PROJECT)
    ctx.db.delete(gaSyncCoverage).run()

    pass(60)
    const asked = await dailyGa4()
    await sync(ctx, PROJECT)
    expect(asked.traffic.slice(0, 2)).toEqual(['30..0', '73..67'])
    expectWhole(ctx)

    // Only the landing-page snapshot names the property now, and the connection already names another one.
    ctx.db.delete(gaSyncCoverage).run()
    const rows = gaRows(ctx, ctx.projectId)
    connectServiceAccount(ctx, PROJECT, NEW_PROPERTY)
    await sync(ctx, PROJECT)
    expect(await gaConnect(ctx, PROJECT, { propertyId: OLD_PROPERTY, keyJson: serviceAccountKey() })).toBe(200)
    expect(gaRows(ctx, ctx.projectId)).toEqual(rows)
  })

  it.each([
    { name: 'a service account', connect: connectServiceAccount, key: { keyJson: serviceAccountKey() } },
    { name: 'a Google sign-in', connect: (c: Context, _project: string, propertyId: string) => connectOAuth(c, propertyId), key: {} },
  ])('finishes a move that failed when $name connects the same property again', async ({ connect, key }) => {
    connect(ctx, PROJECT, OLD_PROPERTY)
    await sync(ctx, PROJECT)
    const before = syncedRowCounts(ctx, ctx.projectId)
    const rows = gaRows(ctx, ctx.projectId)
    ctx.db.$client.exec("CREATE TRIGGER full_disk BEFORE INSERT ON archived_connection_history BEGIN SELECT RAISE(ABORT, 'disk full'); END")
    expect(await gaConnect(ctx, PROJECT, { propertyId: NEW_PROPERTY, ...key })).toBe(500)
    // The connection names the new property, and the rows are still the old one's: no sync stores beside them.
    const refused = await ctx.app.inject({ method: 'POST', url: `/api/v1/projects/${PROJECT}/ga/sync`, payload: { days: 30 } })
    expect(refused.statusCode).toBe(500)
    expect(ctx.db.select({ status: runs.status, error: runs.error }).from(runs)
      .where(eq(runs.id, refused.json<{ error: { details: { runId: string } } }>().error.details.runId)).get())
      .toEqual({ status: RunStatuses.failed, error: expect.stringContaining('archived_connection_history') })
    expect(gaRows(ctx, ctx.projectId)).toEqual(rows)
    ctx.db.$client.exec('DROP TRIGGER full_disk')

    expect(await gaConnect(ctx, PROJECT, { propertyId: NEW_PROPERTY, ...key })).toBe(200)
    expect(gaRowCounts(ctx, ctx.projectId)).toEqual(emptied(before))
    expect(await gaConnect(ctx, PROJECT, { propertyId: OLD_PROPERTY, ...key })).toBe(200)
    expect(gaRows(ctx, ctx.projectId)).toEqual(rows)
  })

  it.each([
    {
      name: 'a service-account connect to another property',
      connect: (c: Context) => connectServiceAccount(c, PROJECT, OLD_PROPERTY),
      write: (c: Context, propertyId: string) => gaConnect(c, PROJECT, { propertyId, keyJson: serviceAccountKey() }),
      status: 200,
      propertyId: NEW_PROPERTY,
      actor: 'api',
    },
    {
      name: 'an OAuth property selection (ga connect)',
      connect: (c: Context) => connectOAuth(c, OLD_PROPERTY),
      write: (c: Context, propertyId: string) => gaConnect(c, PROJECT, { propertyId }),
      status: 200,
      propertyId: NEW_PROPERTY,
      actor: 'api',
    },
    {
      name: 'a property set on the OAuth connection',
      connect: (c: Context) => connectOAuth(c, OLD_PROPERTY),
      write: async (c: Context, propertyId: string) => (await c.app.inject({
        method: 'PUT',
        url: `/api/v1/projects/${PROJECT}/google/connections/ga4/property`,
        payload: { propertyId },
      })).statusCode,
      status: 200,
      propertyId: NEW_PROPERTY,
      actor: 'api',
    },
    {
      name: 'an OAuth callback that names another property',
      connect: (c: Context) => connectOAuth(c, OLD_PROPERTY),
      write: (c: Context, propertyId: string) => googleOAuthCallback(c, { type: 'ga4', propertyId }),
      status: 200,
      propertyId: NEW_PROPERTY,
      actor: 'oauth',
    },
    {
      name: 'removing the OAuth connection (google disconnect --type ga4)',
      connect: (c: Context) => connectOAuth(c, OLD_PROPERTY),
      write: googleDisconnectGa4,
      status: 204,
      propertyId: null,
      actor: 'api',
    },
  ])('puts away the old property\'s rows after $name, and brings back exactly them with it', async (move) => {
    move.connect(ctx)
    await sync(ctx, PROJECT)
    await sync(ctx, BYSTANDER)
    const before = syncedRowCounts(ctx, ctx.projectId)
    const oldRows = gaRows(ctx, ctx.projectId)
    const bystander = syncedRowCounts(ctx, ctx.bystanderId)
    expect(await gaReads(ctx, PROJECT)).toEqual(SYNCED)

    expect(await move.write(ctx, NEW_PROPERTY)).toBe(move.status)

    expect(gaRowCounts(ctx, ctx.projectId)).toEqual(emptied(before))
    expect(await gaReads(ctx, PROJECT)).toEqual(neverSynced(move.propertyId))
    expect(historyMovedAudits(ctx, ctx.projectId)).toEqual([{
      actor: move.actor,
      entityId: move.propertyId,
      diff: { previousPropertyId: OLD_PROPERTY, propertyId: move.propertyId, archived: total(before), restored: 0 },
    }])

    // Without a property there is nothing to sync. Its connection comes back as it was made.
    const select = move.propertyId ? move.write : (c: Context, propertyId: string) => googleOAuthCallback(c, { type: 'ga4', propertyId })
    if (move.propertyId) await sync(ctx, PROJECT)
    const newRows = gaRows(ctx, ctx.projectId)
    expect(await select(ctx, OLD_PROPERTY)).toBe(200)
    expect(gaRows(ctx, ctx.projectId)).toEqual(oldRows)
    expect(await gaReads(ctx, PROJECT)).toEqual(SYNCED)
    expect(await select(ctx, NEW_PROPERTY)).toBe(200)
    expect(gaRows(ctx, ctx.projectId)).toEqual(newRows)
    expect(gaRowCounts(ctx, ctx.bystanderId)).toEqual(bystander)
  })

  it.each([
    {
      name: 'a service-account reconnect to the same property with a rotated key',
      connect: (c: Context) => connectServiceAccount(c, PROJECT, OLD_PROPERTY),
      write: (c: Context) => gaConnect(c, PROJECT, { propertyId: OLD_PROPERTY, keyJson: serviceAccountKey('rotated-key') }),
      status: 200,
    },
    {
      name: 'an OAuth property change the project\'s service account overrides',
      connect: (c: Context) => {
        connectServiceAccount(c, PROJECT, OLD_PROPERTY)
        connectOAuth(c, OLD_PROPERTY)
      },
      write: (c: Context) => gaConnect(c, PROJECT, { propertyId: NEW_PROPERTY }),
      status: 200,
    },
    {
      name: 'removing the OAuth connection the project\'s service account overrides',
      connect: (c: Context) => {
        connectServiceAccount(c, PROJECT, OLD_PROPERTY)
        connectOAuth(c, OLD_PROPERTY)
      },
      write: googleDisconnectGa4,
      status: 204,
    },
  ])('keeps the rows after $name', async (stay) => {
    stay.connect(ctx)
    await sync(ctx, PROJECT)
    const before = syncedRowCounts(ctx, ctx.projectId)

    expect(await stay.write(ctx)).toBe(stay.status)

    expect(gaRowCounts(ctx, ctx.projectId)).toEqual(before)
    expect(await gaReads(ctx, PROJECT)).toEqual(SYNCED)
    expect(historyMovedAudits(ctx, ctx.projectId)).toEqual([])
  })

  it.each([
    {
      name: 'an OAuth property selection',
      write: (c: Context) => gaConnect(c, PROJECT, { propertyId: NEW_PROPERTY }),
      status: 200,
      propertyId: NEW_PROPERTY,
    },
    {
      name: 'ga disconnect',
      write: async (c: Context) => (await c.app.inject({ method: 'DELETE', url: `/api/v1/projects/${PROJECT}/ga/disconnect` })).statusCode,
      status: 204,
      propertyId: null,
    },
  ])('moves the rows of another project on the domain that $name moves, and keeps one its service account pins', async (write) => {
    // All three share the domain's OAuth connection with PROJECT. Only `pinned`
    // has its own service account, and `unsynced` never synced.
    const siblingId = await createProject(ctx.app, 'sibling')
    const pinnedId = await createProject(ctx.app, 'pinned')
    const unsyncedId = await createProject(ctx.app, 'unsynced')
    connectOAuth(ctx, OLD_PROPERTY)
    connectServiceAccount(ctx, 'pinned', OLD_PROPERTY)
    for (const project of [PROJECT, 'sibling', 'pinned']) await sync(ctx, project)
    const sibling = syncedRowCounts(ctx, siblingId)
    const siblingRows = gaRows(ctx, siblingId)
    const pinned = syncedRowCounts(ctx, pinnedId)

    // PROJECT made the sign-in. Another project removes only its own service account, and never the sign-in or its rows.
    const signIn = ctx.googleConnections.get(`${DOMAIN}:ga4`)!
    signIn.createdByProjectId = ctx.projectId
    connectServiceAccount(ctx, 'unsynced', NEW_PROPERTY)
    const disconnect = () => ctx.app.inject({ method: 'DELETE', url: '/api/v1/projects/unsynced/ga/disconnect' })
    // The sibling's rows come from an older property. A write to the sign-in puts them away, this one does not touch it.
    const storedFrom = (propertyId: string) => ctx.db.update(gaSyncCoverage).set({ propertyId }).where(eq(gaSyncCoverage.projectId, siblingId)).run()
    storedFrom('older-property')
    expect((await disconnect()).statusCode).toBe(204)
    expect(syncedRowCounts(ctx, siblingId)).toEqual(sibling)
    storedFrom(OLD_PROPERTY)
    expect(ctx.credentials.has('unsynced')).toBe(false)
    const refused = await disconnect()
    expect(refused.statusCode).toBe(400)
    expect(refused.json().error.message).toContain('This Google GA4 connection is owned by a different project.')
    expect(ctx.googleConnections.get(`${DOMAIN}:ga4`)).toBe(signIn)
    expect(syncedRowCounts(ctx, siblingId)).toEqual(sibling)

    expect(await write.write(ctx)).toBe(write.status)

    expect(gaRowCounts(ctx, siblingId)).toEqual(emptied(sibling))
    expect(historyMovedAudits(ctx, siblingId)).toEqual([{
      actor: 'api',
      entityId: write.propertyId,
      diff: { previousPropertyId: OLD_PROPERTY, propertyId: write.propertyId, archived: total(sibling), restored: 0 },
    }])
    expect(await googleOAuthCallback(ctx, { type: 'ga4', propertyId: OLD_PROPERTY })).toBe(200)
    expect(gaRows(ctx, siblingId)).toEqual(siblingRows)
    expect(gaRowCounts(ctx, pinnedId)).toEqual(pinned)
    expect(historyMovedAudits(ctx, pinnedId)).toEqual([])
    // Its property moved too, but it had no rows to put away.
    expect(historyMovedAudits(ctx, unsyncedId)).toEqual([])
  })
})
