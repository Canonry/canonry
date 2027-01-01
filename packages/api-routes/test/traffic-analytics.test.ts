import crypto from 'node:crypto'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { useSharedRouteFixture } from './route-fixture.js'
import {
  canonicalMeasurementPlanV2Json,
  TrafficSourceStatuses,
  TrafficSourceTypes,
  VerificationStatuses,
  trafficAnalyticsResponseSchema,
  type TrafficAnalyticsResponse,
  type TrafficEventsResponse,
  type TrafficSourceStatus,
} from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  aiReferralEventsHourly,
  aiUserFetchEventsHourly,
  apiKeys,
  crawlerEventsHourly,
  measurementPlans,
  measurementPlanVersions,
  MIGRATION_VERSIONS,
  projects,
  trafficSources,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { hashApiKey } from '../src/auth.js'
import { apiRoutes } from '../src/index.js'
import { measurementPlanV2Fixture } from './measurement-plan-v2-fixture.js'

const NOW = '2026-10-05T12:00:00.000Z'
const DAY_MS = 86_400_000
const READ_KEY = 'cnry_traffic_analytics_reader'

let db: DatabaseClient
let app: ReturnType<typeof Fastify>

function daysAgo(days: number): string {
  return new Date(Date.parse(NOW) - days * DAY_MS).toISOString()
}

function seedProject(name: string): string {
  const id = crypto.randomUUID()
  db.insert(projects).values({
    id, name, displayName: name, canonicalDomain: `${name}.example`,
    country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW,
  }).run()
  return id
}

function seedKey(raw: string, projectId?: string): void {
  db.insert(apiKeys).values({
    id: crypto.randomUUID(), name: raw, keyHash: hashApiKey(raw),
    keyPrefix: raw.slice(0, 9), scopes: ['read'], projectId: projectId ?? null, createdAt: NOW,
  }).run()
}

function seedSource(projectId: string, archived = false, status: TrafficSourceStatus = TrafficSourceStatuses.connected): string {
  const id = crypto.randomUUID()
  db.insert(trafficSources).values({
    id, projectId, sourceType: TrafficSourceTypes['cloud-run'], displayName: 'Stored traffic',
    status: archived ? TrafficSourceStatuses.archived : status,
    configJson: {}, archivedAt: archived ? NOW : null, createdAt: NOW, updatedAt: NOW,
  }).run()
  return id
}

function crawlerRow(projectId: string, sourceId: string, overrides: Partial<typeof crawlerEventsHourly.$inferInsert> = {}): typeof crawlerEventsHourly.$inferInsert {
  return {
    projectId, sourceId, tsHour: daysAgo(1), botId: 'gptbot', operator: 'OpenAI',
    verificationStatus: VerificationStatuses.verified, pathNormalized: '/blog', status: 200,
    hits: 1, createdAt: NOW, updatedAt: NOW, ...overrides,
  }
}

function seedCrawler(projectId: string, sourceId: string, overrides: Partial<typeof crawlerEventsHourly.$inferInsert> = {}): void {
  db.insert(crawlerEventsHourly).values(crawlerRow(projectId, sourceId, overrides)).run()
}

function seedUserFetch(projectId: string, sourceId: string, overrides: Partial<typeof aiUserFetchEventsHourly.$inferInsert> = {}): void {
  db.insert(aiUserFetchEventsHourly).values({
    projectId, sourceId, tsHour: daysAgo(1), botId: 'chatgpt-user', operator: 'OpenAI',
    verificationStatus: VerificationStatuses.claimed_unverified, pathNormalized: '/blog', status: 200,
    hits: 1, createdAt: NOW, updatedAt: NOW, ...overrides,
  }).run()
}

function referralRow(projectId: string, sourceId: string, overrides: Partial<typeof aiReferralEventsHourly.$inferInsert> = {}): typeof aiReferralEventsHourly.$inferInsert {
  return {
    projectId, sourceId, tsHour: daysAgo(1), product: 'ChatGPT', operator: 'OpenAI',
    sourceDomain: 'chatgpt.com', evidenceType: 'utm', landingPathNormalized: '/landing', status: 200,
    sessionsOrHits: 1, paidSessionsOrHits: 0, organicSessionsOrHits: 0,
    createdAt: NOW, updatedAt: NOW, ...overrides,
  }
}

function seedReferral(projectId: string, sourceId: string, overrides: Partial<typeof aiReferralEventsHourly.$inferInsert> = {}): void {
  db.insert(aiReferralEventsHourly).values(referralRow(projectId, sourceId, overrides)).run()
}

async function readAnalytics(name: string, period?: number): Promise<TrafficAnalyticsResponse> {
  const response = await app.inject({
    method: 'GET', url: `/api/v1/projects/${name}/traffic/analytics${period === undefined ? '' : `?period=${period}`}`,
    headers: { authorization: `Bearer ${READ_KEY}` },
  })
  expect(response.statusCode).toBe(200)
  const body = response.json<TrafficAnalyticsResponse>()
  expect(trafficAnalyticsResponseSchema.parse(body)).toEqual(body)
  return body
}

beforeAll(async () => {
  db = createTestDatabase()
  seedKey(READ_KEY)
  app = Fastify()
  app.register(apiRoutes, { db })
  await app.ready()
})

useSharedRouteFixture(() => ({ app, db }))

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('GET /projects/:name/traffic/analytics', () => {
  test.each([false, true])('no active traffic source returns null (archived: %s)', async archived => {
    const projectId = seedProject('no-source')
    if (archived) {
      const sourceId = seedSource(projectId, true)
      seedCrawler(projectId, sourceId, { hits: 100 })
    }
    expect(await readAnalytics('no-source')).toEqual({ activity: null })
  })

  test.each([TrafficSourceStatuses.connected, TrafficSourceStatuses.paused, TrafficSourceStatuses.error])('a never-synced %s source without events preserves the same empty evidence payload', async status => {
    seedSource(seedProject('connected'), false, status)
    const { activity } = await readAnalytics('connected')
    const zero = { current: 0, prior: 0, deltaPct: null }
    expect(activity).toEqual({
      windowStart: daysAgo(30), windowEnd: NOW, coverageStart: null, priorWindowComplete: false, aiReferralCountingChangedAt: null, aiUserFetchCountingChangedAt: null, hasData: false,
      verifiedCrawlerHits: zero, unverifiedCrawlerHits: zero, aiUserFetchHits: zero, aiUserFetchLikelyFakeHits: 0,
      referralArrivals: zero, referralRedirects: 0,
      referralArrivalsByClass: { paid: zero, organic: zero, unclassified: zero },
      referralArrivalsClassSummary: '', byOperator: [], topCrawledPaths: [],
      referralProducts: [], dailyTrend: [], topReferralLandingPaths: [],
    })
  })

  test('prior-only qualified evidence remains data while current totals stay zero', async () => {
    const projectId = seedProject('prior-only')
    const sourceId = seedSource(projectId, false, TrafficSourceStatuses.paused)
    seedCrawler(projectId, sourceId, { tsHour: daysAgo(45), hits: 7 })
    seedUserFetch(projectId, sourceId, { tsHour: daysAgo(45), hits: 11 })
    seedReferral(projectId, sourceId, { tsHour: daysAgo(45), sessionsOrHits: 13, paidSessionsOrHits: 3, organicSessionsOrHits: 4 })
    const { activity } = await readAnalytics('prior-only')
    expect(activity!.hasData).toBe(true)
    expect(activity!.coverageStart).toBe(daysAgo(45))
    expect(activity!.priorWindowComplete).toBe(false)
    expect(activity!.verifiedCrawlerHits).toEqual({ current: 0, prior: 7, deltaPct: null })
    expect(activity!.aiUserFetchHits).toEqual({ current: 0, prior: 11, deltaPct: null })
    expect(activity!.referralArrivals).toEqual({ current: 0, prior: 13, deltaPct: null })
    expect(activity!.byOperator).toEqual([
      { operator: 'OpenAI', verifiedHits: 0, unverifiedHits: 0, userFetchHits: 0, referralArrivals: 0, deltaPct: null },
    ])
    expect(activity!.dailyTrend).toEqual([])
  })

  test('out-of-window observations establish recording onset without establishing window data', async () => {
    const projectId = seedProject('older-only')
    const sourceId = seedSource(projectId)
    seedCrawler(projectId, sourceId, { tsHour: daysAgo(65), hits: 7 })
    seedUserFetch(projectId, sourceId, { tsHour: daysAgo(65), hits: 11 })
    seedReferral(projectId, sourceId, { tsHour: daysAgo(65), sessionsOrHits: 13 })
    const { activity } = await readAnalytics('older-only')
    expect(activity!.hasData).toBe(false)
    expect(activity!.coverageStart).toBe(daysAgo(65))
    expect(activity!.priorWindowComplete).toBe(true)
    expect(activity!.verifiedCrawlerHits).toEqual({ current: 0, prior: 0, deltaPct: null })
    expect(activity!.byOperator).toEqual([])
  })

  test('referral changes are unavailable while the prior window holds the older count', async () => {
    const projectId = seedProject('older-count')
    const sourceId = seedSource(projectId)
    seedCrawler(projectId, sourceId, { tsHour: daysAgo(70), hits: 5 })
    seedCrawler(projectId, sourceId, { tsHour: daysAgo(2), hits: 10 })
    seedReferral(projectId, sourceId, { tsHour: daysAgo(40), sessionsOrHits: 90, organicSessionsOrHits: 90 })
    seedReferral(projectId, sourceId, { tsHour: daysAgo(2), sessionsOrHits: 9, organicSessionsOrHits: 9 })
    const markOlderCountUntil = (until: string | null) => db.update(trafficSources)
      .set({ aiReferralOlderCountUntil: until }).where(eq(trafficSources.id, sourceId)).run()

    // The older count ended 20 days ago: inside the 30-day prior window.
    markOlderCountUntil(daysAgo(20))
    const crossing = (await readAnalytics('older-count', 30)).activity!
    expect(crossing.aiReferralCountingChangedAt).toBe(daysAgo(20))
    expect(crossing.priorWindowComplete).toBe(true)
    expect(crossing.referralArrivals).toEqual({ current: 9, prior: 90, deltaPct: null })
    expect(crossing.referralArrivalsByClass.organic).toEqual({ current: 9, prior: 90, deltaPct: null })
    expect(crossing.verifiedCrawlerHits, 'crawler changes are unaffected').toEqual({ current: 10, prior: 0, deltaPct: null })

    // It ended before the prior window began: both windows use the current rule.
    markOlderCountUntil(daysAgo(65))
    const after = (await readAnalytics('older-count', 30)).activity!
    expect(after.aiReferralCountingChangedAt).toBe(daysAgo(65))
    expect(after.referralArrivals).toEqual({ current: 9, prior: 90, deltaPct: -90 })

    markOlderCountUntil(null)
    expect((await readAnalytics('older-count', 30)).activity!.aiReferralCountingChangedAt).toBeNull()
  })

  test('AI user fetch changes are unavailable while the prior window holds the browser-agent older count', async () => {
    const projectId = seedProject('agent-older-count')
    const sourceId = seedSource(projectId)
    seedCrawler(projectId, sourceId, { tsHour: daysAgo(70), hits: 5 })
    // Google-Agent's every request counted 40 days ago; its page loads only now.
    seedUserFetch(projectId, sourceId, { tsHour: daysAgo(40), botId: 'google-agent', operator: 'Google', pathNormalized: '/assets/app.js', hits: 80 })
    seedUserFetch(projectId, sourceId, { tsHour: daysAgo(2), botId: 'google-agent', operator: 'Google', pathNormalized: '/pricing', hits: 4 })
    seedReferral(projectId, sourceId, { tsHour: daysAgo(40), sessionsOrHits: 10, organicSessionsOrHits: 10 })
    seedReferral(projectId, sourceId, { tsHour: daysAgo(2), sessionsOrHits: 5, organicSessionsOrHits: 5 })
    const markOlderCountUntil = (until: string | null) => db.update(trafficSources)
      .set({ aiUserFetchOlderCountUntil: until }).where(eq(trafficSources.id, sourceId)).run()

    // Page loads alone counted from 20 days ago: inside the 30-day prior window.
    markOlderCountUntil(daysAgo(20))
    const crossing = (await readAnalytics('agent-older-count', 30)).activity!
    expect(crossing.aiUserFetchCountingChangedAt).toBe(daysAgo(20))
    expect(crossing.priorWindowComplete).toBe(true)
    expect(crossing.aiUserFetchHits).toEqual({ current: 4, prior: 80, deltaPct: null })
    expect(crossing.referralArrivals, 'referral changes are unaffected').toEqual({ current: 5, prior: 10, deltaPct: -50 })
    expect(crossing.aiReferralCountingChangedAt).toBeNull()

    // It changed before the prior window began: both windows count page loads only.
    markOlderCountUntil(daysAgo(65))
    const after = (await readAnalytics('agent-older-count', 30)).activity!
    expect(after.aiUserFetchCountingChangedAt).toBe(daysAgo(65))
    expect(after.aiUserFetchHits).toEqual({ current: 4, prior: 80, deltaPct: -95 })

    markOlderCountUntil(null)
    expect((await readAnalytics('agent-older-count', 30)).activity!.aiUserFetchCountingChangedAt).toBeNull()
  })

  /**
   * v222 marks where a source's older browser-agent count ended: the end of
   * its last such hour. A project whose only Google-Agent hour is 100 days old,
   * on a source archived since, keeps the 30-day change and the fitted trend
   * of the AI user fetches every agent shares, here ChatGPT-User at a flat 50
   * a day. Marking the upgrade time instead withheld both for weeks.
   */
  test('a months-old browser-agent hour leaves the 30-day AI user fetch change and trend intact', async () => {
    const projectId = seedProject('months-old-agent')
    const live = seedSource(projectId)
    db.transaction(() => {
      for (let day = 1; day <= 60; day++) seedUserFetch(projectId, live, { tsHour: daysAgo(day), hits: 50 })
    })
    const archived = seedSource(projectId, true)
    seedUserFetch(projectId, archived, { tsHour: daysAgo(100), botId: 'google-agent', operator: 'Google', pathNormalized: '/assets/app.js', hits: 20 })
    MIGRATION_VERSIONS.find(version => version.version === 222)!.run!(db)
    // The end of the Google-Agent hour, 2026-06-27T12:00Z.
    const changedAt = '2026-06-27T13:00:00.000Z'

    const { activity } = await readAnalytics('months-old-agent', 30)
    expect(activity!.aiUserFetchCountingChangedAt).toBe(changedAt)
    expect(activity!.priorWindowComplete).toBe(true)
    // Days 1 to 30 back, then days 31 to 60 back.
    expect(activity!.aiUserFetchHits).toEqual({ current: 1500, prior: 1500, deltaPct: 0 })

    const response = await app.inject({
      method: 'GET', url: `/api/v1/projects/months-old-agent/traffic/events?since=${daysAgo(30)}&granularity=day&limit=1`,
      headers: { authorization: `Bearer ${READ_KEY}` },
    })
    expect(response.statusCode).toBe(200)
    const { series } = response.json<TrafficEventsResponse>()
    expect(series.aiUserFetchCountingChangedAt).toBe(changedAt)
    // 31 day buckets: the first holds only the window's last 12 hours and the
    // newest is still running, so the fit takes the 29 whole days between.
    expect(series.trends.aiUserFetchHits).toEqual({ slope: 0, intercept: 50, r2: 1, start: 50, end: 50, n: 29, startIndex: 1, endIndex: 29 })
  })

  test.each([7, 14, 30, 90, 180])('period=%s selects that exact window and its equal-length prior', async period => {
    const projectId = seedProject('window')
    const sourceId = seedSource(projectId)
    seedReferral(projectId, sourceId, { tsHour: daysAgo(period * 2), status: 301 })
    seedCrawler(projectId, sourceId, { tsHour: daysAgo(period - 1), hits: 10 })
    seedCrawler(projectId, sourceId, { tsHour: daysAgo(period + 1), hits: 5 })
    const { activity } = await readAnalytics('window', period)
    expect(activity!.windowStart).toBe(daysAgo(period))
    expect(activity!.windowEnd).toBe(NOW)
    expect(activity!.coverageStart).toBe(daysAgo(period * 2))
    expect(activity!.priorWindowComplete).toBe(true)
    expect(activity!.verifiedCrawlerHits).toEqual({ current: 10, prior: 5, deltaPct: 100 })
    expect(activity!.dailyTrend.reduce((sum, day) => sum + day.verifiedCrawlerHits, 0)).toBe(10)
  })

  test('partial prior recording preserves raw totals without reporting growth for flat hourly traffic', async () => {
    const projectId = seedProject('partial-recording')
    const sourceId = seedSource(projectId)
    db.transaction(() => {
      for (let hour = 0; hour < 240; hour++) {
        const tsHour = daysAgo(hour / 24)
        seedCrawler(projectId, sourceId, { tsHour, hits: 10 })
        seedCrawler(projectId, sourceId, { tsHour, hits: 20, verificationStatus: VerificationStatuses.claimed_unverified })
        seedUserFetch(projectId, sourceId, { tsHour, hits: 30 })
        seedReferral(projectId, sourceId, { tsHour, sessionsOrHits: 40, paidSessionsOrHits: 10, organicSessionsOrHits: 20 })
      }
    })
    const { activity } = await readAnalytics('partial-recording', 7)
    expect(activity!.coverageStart).toBe(daysAgo(239 / 24))
    expect(activity!.priorWindowComplete).toBe(false)
    // The inclusive current boundary contains 169 hourly rows; only 71 prior
    // rows were recorded. Comparing their totals would claim +138.028169%.
    expect(activity!.verifiedCrawlerHits).toEqual({ current: 1690, prior: 710, deltaPct: null })
    expect(activity!.unverifiedCrawlerHits).toEqual({ current: 3380, prior: 1420, deltaPct: null })
    expect(activity!.aiUserFetchHits).toEqual({ current: 5070, prior: 2130, deltaPct: null })
    expect(activity!.referralArrivals).toEqual({ current: 6760, prior: 2840, deltaPct: null })
    expect(activity!.referralArrivalsByClass).toEqual({
      paid: { current: 1690, prior: 710, deltaPct: null },
      organic: { current: 3380, prior: 1420, deltaPct: null },
      unclassified: { current: 1690, prior: 710, deltaPct: null },
    })
    expect(activity!.byOperator).toEqual([
      { operator: 'OpenAI', verifiedHits: 1690, unverifiedHits: 3380, userFetchHits: 5070, referralArrivals: 6760, deltaPct: null },
    ])
    expect(activity!.dailyTrend.reduce((sum, day) => sum + day.verifiedCrawlerHits, 0)).toBe(1690)
  })

  test.each([
    ['crawler', seedCrawler], ['user-fetch', seedUserFetch], ['referral', seedReferral],
  ] as const)('recording onset includes the earliest %s observation without borrowing sibling coverage', async (_kind, seedEarliest) => {
    const projectId = seedProject('coverage-scope')
    const sourceId = seedSource(projectId)
    seedCrawler(projectId, sourceId, { tsHour: daysAgo(45) })
    seedUserFetch(projectId, sourceId, { tsHour: daysAgo(45) })
    seedReferral(projectId, sourceId, { tsHour: daysAgo(45) })
    seedEarliest(projectId, sourceId, { tsHour: daysAgo(60) })
    const sibling = seedProject('older-sibling')
    seedCrawler(sibling, seedSource(sibling), { tsHour: daysAgo(365) })
    const short = await readAnalytics('coverage-scope', 7)
    const long = await readAnalytics('coverage-scope', 90)
    expect(short.activity).toMatchObject({ coverageStart: daysAgo(60), priorWindowComplete: true })
    expect(long.activity).toMatchObject({ coverageStart: daysAgo(60), priorWindowComplete: false })
  })

  test('operator growth compares all-unverified crawler totals in both fully recorded windows', async () => {
    const projectId = seedProject('unverified-growth')
    const sourceId = seedSource(projectId)
    seedReferral(projectId, sourceId, { tsHour: daysAgo(60), status: 301 })
    seedCrawler(projectId, sourceId, { tsHour: daysAgo(45), hits: 100, verificationStatus: VerificationStatuses.claimed_unverified })
    seedCrawler(projectId, sourceId, { hits: 200, verificationStatus: VerificationStatuses.claimed_unverified })
    const { activity } = await readAnalytics('unverified-growth')
    expect(activity!.coverageStart).toBe(daysAgo(60))
    expect(activity!.priorWindowComplete).toBe(true)
    expect(activity!.verifiedCrawlerHits).toEqual({ current: 0, prior: 0, deltaPct: null })
    expect(activity!.unverifiedCrawlerHits).toEqual({ current: 200, prior: 100, deltaPct: 100 })
    expect(activity!.byOperator).toEqual([
      { operator: 'OpenAI', verifiedHits: 0, unverifiedHits: 200, userFetchHits: 0, referralArrivals: 0, deltaPct: 100 },
    ])
  })

  test('mixed verification tiers use their combined crawler denominator for operator growth', async () => {
    const projectId = seedProject('mixed-growth')
    const sourceId = seedSource(projectId)
    seedReferral(projectId, sourceId, { tsHour: daysAgo(60), status: 301 })
    seedCrawler(projectId, sourceId, { tsHour: daysAgo(45), hits: 90 })
    seedCrawler(projectId, sourceId, { tsHour: daysAgo(45), hits: 10, verificationStatus: VerificationStatuses.claimed_unverified })
    seedCrawler(projectId, sourceId, { hits: 10 })
    seedCrawler(projectId, sourceId, { hits: 190, verificationStatus: VerificationStatuses.claimed_unverified })
    const { activity } = await readAnalytics('mixed-growth')
    expect(activity!.priorWindowComplete).toBe(true)
    expect(activity!.verifiedCrawlerHits).toEqual({ current: 10, prior: 90, deltaPct: -88.888889 })
    expect(activity!.unverifiedCrawlerHits).toEqual({ current: 190, prior: 10, deltaPct: 1800 })
    // Verified traffic shrank, but combined crawler traffic doubled: 200/100.
    expect(activity!.byOperator).toEqual([
      { operator: 'OpenAI', verifiedHits: 10, unverifiedHits: 190, userFetchHits: 0, referralArrivals: 0, deltaPct: 100 },
    ])
  })

  test('ranked paths aggregate repeated rows before selecting the top ten without reducing totals', async () => {
    const projectId = seedProject('ranked-cutoff')
    const sourceId = seedSource(projectId)
    for (let hits = 1; hits <= 12; hits++) {
      seedCrawler(projectId, sourceId, { pathNormalized: `/rank-${hits}`, hits })
      seedReferral(projectId, sourceId, { landingPathNormalized: `/rank-${hits}`, sessionsOrHits: hits, paidSessionsOrHits: hits })
    }
    for (const days of [1, 2]) {
      seedCrawler(projectId, sourceId, { tsHour: daysAgo(days), pathNormalized: '/aggregate-winner', hits: 7 })
      seedReferral(projectId, sourceId, { tsHour: daysAgo(days), landingPathNormalized: '/aggregate-winner', sessionsOrHits: 7, paidSessionsOrHits: 7 })
    }
    const { activity } = await readAnalytics('ranked-cutoff')
    const ranked = [{ path: '/aggregate-winner', hits: 14 }, ...Array.from({ length: 9 }, (_, index) => ({ path: `/rank-${12 - index}`, hits: 12 - index }))]
    expect(activity!.topCrawledPaths).toEqual(ranked.map(row => ({ path: row.path, verifiedHits: row.hits, unverifiedHits: 0, distinctOperators: 1 })))
    expect(activity!.topReferralLandingPaths).toEqual(ranked.map(row => ({ path: row.path, arrivals: row.hits, distinctProducts: 1 })))
    expect(activity!.topCrawledPaths.reduce((sum, row) => sum + row.verifiedHits, 0)).toBe(86)
    expect(activity!.topReferralLandingPaths.reduce((sum, row) => sum + row.arrivals, 0)).toBe(86)
    expect(activity!.verifiedCrawlerHits.current).toBe(92)
    expect(activity!.referralArrivals.current).toBe(92)
    expect(activity!.byOperator[0]!.verifiedHits).toBe(92)
    expect(activity!.byOperator[0]!.referralArrivals).toBe(92)
    expect(activity!.referralProducts).toEqual([{ product: 'ChatGPT', arrivals: 92, distinctLandingPaths: 13 }])
    expect(activity!.dailyTrend.reduce((sum, day) => sum + day.referralArrivals, 0)).toBe(92)
  })

  test('more than 5000 hourly detail rows contribute to every aggregate before ranking', async () => {
    const projectId = seedProject('large-history')
    const sourceId = seedSource(projectId)
    // 600 observed hours × 10 paths: realistic hourly rows across a 25-day window.
    db.transaction(() => {
      for (let hour = 1; hour <= 600; hour++) {
        const tsHour = new Date(Date.parse(NOW) - hour * 3_600_000).toISOString()
        const crawlers = Array.from({ length: 10 }, (_, index) => crawlerRow(projectId, sourceId, {
          tsHour, pathNormalized: `/page-${index}`,
          operator: ['OpenAI', 'Anthropic', 'Google'][index % 3]!,
          verificationStatus: index % 2 === 0 ? VerificationStatuses.verified : VerificationStatuses.claimed_unverified,
        }))
        const referrals = Array.from({ length: 10 }, (_, index) => referralRow(projectId, sourceId, {
          tsHour, landingPathNormalized: `/page-${index}`,
          product: index % 2 === 0 ? 'ChatGPT' : 'Claude',
          operator: index % 2 === 0 ? 'OpenAI' : 'Anthropic',
          sourceDomain: index % 2 === 0 ? 'chatgpt.com' : 'claude.ai',
          paidSessionsOrHits: index % 3 === 0 ? 1 : 0,
          organicSessionsOrHits: index % 3 === 1 ? 1 : 0,
        }))
        db.insert(crawlerEventsHourly).values(crawlers).run()
        db.insert(aiReferralEventsHourly).values(referrals).run()
      }
    })
    const detail = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/large-history/traffic/events?kind=crawler&limit=5000&since=${daysAgo(30)}`,
      headers: { authorization: `Bearer ${READ_KEY}` },
    })
    expect(detail.statusCode).toBe(200)
    const details = detail.json<TrafficEventsResponse>()
    expect(details.eventRows).toEqual({ total: 6000, returned: 5000, truncated: true, nextCursor: expect.any(String) })

    const { activity } = await readAnalytics('large-history')
    expect(activity!.verifiedCrawlerHits).toEqual({ current: 3000, prior: 0, deltaPct: null })
    expect(activity!.unverifiedCrawlerHits).toEqual({ current: 3000, prior: 0, deltaPct: null })
    expect(activity!.referralArrivals.current).toBe(6000)
    expect(activity!.byOperator).toEqual([
      { operator: 'OpenAI', verifiedHits: 1200, unverifiedHits: 1200, userFetchHits: 0, referralArrivals: 3000, deltaPct: null },
      { operator: 'Google', verifiedHits: 1200, unverifiedHits: 600, userFetchHits: 0, referralArrivals: 0, deltaPct: null },
      { operator: 'Anthropic', verifiedHits: 600, unverifiedHits: 1200, userFetchHits: 0, referralArrivals: 3000, deltaPct: null },
    ])
    expect(activity!.topCrawledPaths).toHaveLength(10)
    for (let index = 0; index < 10; index++) {
      expect(activity!.topCrawledPaths.find(row => row.path === `/page-${index}`)).toEqual({
        path: `/page-${index}`, verifiedHits: index % 2 === 0 ? 600 : 0,
        unverifiedHits: index % 2 === 1 ? 600 : 0, distinctOperators: 1,
      })
      expect(activity!.topReferralLandingPaths.find(row => row.path === `/page-${index}`)).toEqual({
        path: `/page-${index}`, arrivals: 600, distinctProducts: 1,
      })
    }
    expect(activity!.referralProducts.slice().sort((a, b) => a.product.localeCompare(b.product))).toEqual([
      { product: 'ChatGPT', arrivals: 3000, distinctLandingPaths: 5 },
      { product: 'Claude', arrivals: 3000, distinctLandingPaths: 5 },
    ])
    expect(activity!.referralArrivalsByClass).toEqual({
      paid: { current: 2400, prior: 0, deltaPct: null },
      organic: { current: 1800, prior: 0, deltaPct: null },
      unclassified: { current: 1800, prior: 0, deltaPct: null },
    })
    expect(activity!.dailyTrend.reduce((sum, day) => sum + day.verifiedCrawlerHits, 0)).toBe(3000)
    expect(activity!.dailyTrend.reduce((sum, day) => sum + day.unverifiedCrawlerHits, 0)).toBe(3000)
    expect(activity!.dailyTrend.reduce((sum, day) => sum + day.referralArrivals, 0)).toBe(6000)
  })

  test('adjacent windows count their shared boundary once and exclude older or future evidence', async () => {
    const projectId = seedProject('boundaries')
    const sourceId = seedSource(projectId)
    const start = daysAgo(7)
    const priorStart = daysAgo(14)
    const immediatelyBefore = new Date(Date.parse(start) - 1).toISOString()
    for (const [tsHour, hits] of [[NOW, 2], [start, 10], [priorStart, 3], [immediatelyBefore, 3], [daysAgo(15), 1000], [daysAgo(-1), 1000]] as const) {
      seedCrawler(projectId, sourceId, { tsHour, hits })
    }
    seedCrawler(projectId, sourceId, { tsHour: start, hits: 6, verificationStatus: VerificationStatuses.claimed_unverified })
    seedCrawler(projectId, sourceId, { tsHour: immediatelyBefore, hits: 3, verificationStatus: VerificationStatuses.claimed_unverified })
    seedUserFetch(projectId, sourceId, { tsHour: start, hits: 2 })
    seedUserFetch(projectId, sourceId, { tsHour: priorStart, hits: 4 })
    for (const tsHour of [NOW, start, priorStart]) {
      seedReferral(projectId, sourceId, { tsHour, sessionsOrHits: 9, paidSessionsOrHits: 3, organicSessionsOrHits: 4 })
    }
    const { activity } = await readAnalytics('boundaries', 7)
    expect(activity!.verifiedCrawlerHits).toEqual({ current: 12, prior: 6, deltaPct: 100 })
    expect(activity!.unverifiedCrawlerHits).toEqual({ current: 6, prior: 3, deltaPct: 100 })
    expect(activity!.aiUserFetchHits).toEqual({ current: 2, prior: 4, deltaPct: -50 })
    expect(activity!.referralArrivals).toEqual({ current: 18, prior: 9, deltaPct: 100 })
    expect(activity!.referralArrivalsByClass).toEqual({
      paid: { current: 6, prior: 3, deltaPct: 100 },
      organic: { current: 8, prior: 4, deltaPct: 100 },
      unclassified: { current: 4, prior: 2, deltaPct: 100 },
    })
    expect(activity!.byOperator).toEqual([
      { operator: 'OpenAI', verifiedHits: 12, unverifiedHits: 6, userFetchHits: 2, referralArrivals: 18, deltaPct: 100 },
    ])
    expect(activity!.dailyTrend.reduce((sum, day) => sum + day.verifiedCrawlerHits, 0)).toBe(12)
    expect(activity!.dailyTrend.reduce((sum, day) => sum + day.userFetchHits, 0)).toBe(2)
    expect(activity!.dailyTrend.reduce((sum, day) => sum + day.referralArrivals, 0)).toBe(18)
  })

  test('claimed and unknown crawler identities stay separate from verified hits in ranked paths', async () => {
    const projectId = seedProject('crawler-trust')
    const sourceId = seedSource(projectId)
    seedCrawler(projectId, sourceId, { pathNormalized: '/verified', hits: 30 })
    seedCrawler(projectId, sourceId, { pathNormalized: '/claimed', hits: 50, verificationStatus: VerificationStatuses.claimed_unverified })
    seedCrawler(projectId, sourceId, { pathNormalized: '/unknown', hits: 7, operator: 'Other', verificationStatus: VerificationStatuses.unknown_ai_like })
    const { activity } = await readAnalytics('crawler-trust')
    expect(activity!.verifiedCrawlerHits.current).toBe(30)
    expect(activity!.unverifiedCrawlerHits.current).toBe(57)
    expect(activity!.topCrawledPaths).toEqual([
      { path: '/claimed', verifiedHits: 0, unverifiedHits: 50, distinctOperators: 1 },
      { path: '/verified', verifiedHits: 30, unverifiedHits: 0, distinctOperators: 1 },
      { path: '/unknown', verifiedHits: 0, unverifiedHits: 7, distinctOperators: 1 },
    ])
    expect(activity!.byOperator.find(row => row.operator === 'Other')).toEqual({
      operator: 'Other', verifiedHits: 0, unverifiedHits: 7, userFetchHits: 0, referralArrivals: 0, deltaPct: null,
    })
  })

  test('landed referrals exclude only Location redirects and subresources, with independent class counts', async () => {
    const projectId = seedProject('referral-signals')
    const sourceId = seedSource(projectId)
    const arrivals = [
      { status: 200, sessionsOrHits: 10, paidSessionsOrHits: 3, organicSessionsOrHits: 5 },
      { status: 304, sessionsOrHits: 4, organicSessionsOrHits: 4 },
      { status: 300, sessionsOrHits: 1 },
      { status: 404, sessionsOrHits: 2, paidSessionsOrHits: 2 },
      { status: 500, sessionsOrHits: 3, organicSessionsOrHits: 3 },
      { status: 299, sessionsOrHits: 1 },
      { status: 400, sessionsOrHits: 2 },
    ]
    // Keep the page that differs from the framework directory by one character.
    arrivals.forEach((row, index) => seedReferral(projectId, sourceId, {
      ...row, landingPathNormalized: index === 0 ? '/anext/static/guide' : `/landing-${index}`,
    }))
    for (const status of [301, 302, 303, 307, 308]) {
      seedReferral(projectId, sourceId, { status, sessionsOrHits: 7, paidSessionsOrHits: 7, landingPathNormalized: `/hop-${status}` })
    }
    seedReferral(projectId, sourceId, { landingPathNormalized: '/_next/static/guide', sessionsOrHits: 100, organicSessionsOrHits: 100 })
    seedReferral(projectId, sourceId, { landingPathNormalized: '/favicon.svg', status: 301, sessionsOrHits: 100, paidSessionsOrHits: 100 })
    const { activity } = await readAnalytics('referral-signals')
    expect(activity!.referralArrivals).toEqual({ current: 23, prior: 0, deltaPct: null })
    expect(activity!.referralRedirects).toBe(35)
    expect(activity!.referralArrivalsByClass).toEqual({
      paid: { current: 5, prior: 0, deltaPct: null },
      organic: { current: 12, prior: 0, deltaPct: null },
      unclassified: { current: 6, prior: 0, deltaPct: null },
    })
    expect(activity!.referralArrivalsClassSummary).toBe('Paid 5 · Organic 12 · Unclassified 6')
    expect(activity!.referralProducts).toEqual([{ product: 'ChatGPT', arrivals: 23, distinctLandingPaths: 7 }])
    expect(activity!.topReferralLandingPaths.reduce((sum, row) => sum + row.arrivals, 0)).toBe(23)
    expect(activity!.dailyTrend).toEqual([{ date: daysAgo(1).slice(0, 10), verifiedCrawlerHits: 0, unverifiedCrawlerHits: 0, userFetchHits: 0, referralArrivals: 23 }])
    expect(activity!.byOperator[0]!.referralArrivals).toBe(23)
  })

  test('redirect-only evidence remains data with zero landed arrivals', async () => {
    const projectId = seedProject('only-hops')
    seedReferral(projectId, seedSource(projectId), { status: 301, sessionsOrHits: 120 })
    const { activity } = await readAnalytics('only-hops')
    expect(activity!.hasData).toBe(true)
    expect(activity!.referralRedirects).toBe(120)
    expect(activity!.referralArrivals.current).toBe(0)
    expect(activity!.referralProducts).toEqual([])
    expect(activity!.topReferralLandingPaths).toEqual([])
  })

  test.each([false, true])('project traffic remains available and isolated for Simple/Advanced (Advanced: %s)', async advanced => {
    const projectId = seedProject('portfolio')
    if (advanced) {
      const plan = measurementPlanV2Fixture()
      const versionId = crypto.randomUUID()
      db.insert(measurementPlanVersions).values({
        id: versionId, projectId, revision: 1, canonicalJson: canonicalMeasurementPlanV2Json(plan),
        checksum: 'a'.repeat(64), schemaVersion: 2, compiledChecksum: plan.compiledChecksum, createdAt: NOW,
      }).run()
      db.insert(measurementPlans).values({ projectId, activeVersionId: versionId, createdAt: NOW, updatedAt: NOW }).run()
    }
    seedCrawler(projectId, seedSource(projectId), { hits: 17 })
    const sibling = seedProject('sibling')
    seedCrawler(sibling, seedSource(sibling), { hits: 999 })
    const { activity } = await readAnalytics('portfolio')
    expect(activity!.verifiedCrawlerHits.current).toBe(17)
    expect(activity!.topCrawledPaths).toEqual([{ path: '/blog', verifiedHits: 17, unverifiedHits: 0, distinctOperators: 1 }])
  })

  test('stored analytics allow a project-scoped reader and deny unauthenticated or sibling reads', async () => {
    const projectId = seedProject('owned')
    seedCrawler(projectId, seedSource(projectId), { hits: 7 })
    seedProject('foreign')
    const scopedKey = 'cnry_traffic_analytics_scoped'
    seedKey(scopedKey, projectId)
    const owned = await app.inject({ method: 'GET', url: '/api/v1/projects/owned/traffic/analytics', headers: { authorization: `Bearer ${scopedKey}` } })
    expect(owned.statusCode).toBe(200)
    expect(owned.json<TrafficAnalyticsResponse>().activity!.verifiedCrawlerHits.current).toBe(7)
    const foreign = await app.inject({ method: 'GET', url: '/api/v1/projects/foreign/traffic/analytics', headers: { authorization: `Bearer ${scopedKey}` } })
    expect(foreign.statusCode).toBe(403)
    expect(foreign.json<{ error: { code: string } }>().error.code).toBe('FORBIDDEN')
    const anonymous = await app.inject({ method: 'GET', url: '/api/v1/projects/owned/traffic/analytics' })
    expect(anonymous.statusCode).toBe(401)
    expect(anonymous.json<{ error: { code: string } }>().error.code).toBe('AUTH_REQUIRED')
  })

  test('unknown projects and invalid periods return structured errors', async () => {
    const missing = await app.inject({ method: 'GET', url: '/api/v1/projects/missing/traffic/analytics', headers: { authorization: `Bearer ${READ_KEY}` } })
    expect(missing.statusCode).toBe(404)
    expect(missing.json<{ error: { code: string } }>().error.code).toBe('NOT_FOUND')
    seedProject('invalid-period')
    const invalid = await app.inject({ method: 'GET', url: '/api/v1/projects/invalid-period/traffic/analytics?period=31', headers: { authorization: `Bearer ${READ_KEY}` } })
    expect(invalid.statusCode).toBe(400)
    expect(invalid.json<{ error: { code: string } }>().error.code).toBe('VALIDATION_ERROR')
  })

  test.each(['report', 'report.html'])('the retired %s endpoint is absent', async suffix => {
    seedProject('retired-report')
    const response = await app.inject({
      method: 'GET', url: `/api/v1/projects/retired-report/${suffix}`,
      headers: { authorization: `Bearer ${READ_KEY}` },
    })
    expect(response.statusCode).toBe(404)
  })

  test('analytics register under a configured reverse-proxy base path', async () => {
    const projectId = seedProject('prefixed')
    seedCrawler(projectId, seedSource(projectId), { hits: 11 })
    const prefixedApp = Fastify()
    prefixedApp.register(apiRoutes, { db, routePrefix: '/canonry/api/v1' })
    try {
      await prefixedApp.ready()
      const response = await prefixedApp.inject({
        method: 'GET', url: '/canonry/api/v1/projects/prefixed/traffic/analytics',
        headers: { authorization: `Bearer ${READ_KEY}` },
      })
      expect(response.statusCode).toBe(200)
      expect(response.json<TrafficAnalyticsResponse>().activity!.verifiedCrawlerHits.current).toBe(11)
    } finally {
      await prefixedApp.close()
    }
  })
})
