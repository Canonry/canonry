import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { and, eq, isNotNull } from 'drizzle-orm'
import Fastify from 'fastify'
import { RunKinds, runKindSchema } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  adsCampaigns,
  adsInsightsDaily,
  backlinkSummaries,
  bingCoverageSnapshots,
  conversionTrackingContracts,
  gaAcquisitionDaily,
  gaAiReferrals,
  gaDailyTotals,
  gaLeadEventsDaily,
  gaTrafficSnapshots,
  gaWindowMetrics,
  gbpDailyMetrics,
  gbpLocations,
  gscAiPageMonths,
  gscDailyTotals,
  gscQueryDailyTotals,
  gscReportBreakdowns,
  gscSurfaceCoverage,
  gscSurfaceDailyTotals,
  insights,
  projects,
  runs,
  siteCrawlFindings,
  siteCrawlGraphNodes,
  siteCrawlSnapshots,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { GA_OVERVIEW_HISTORY_DAYS } from '@canonry/canonry-contracts'
import { apiRoutes } from '@canonry/canonry-api-routes'
import { seedDemoSignals } from '../src/demo/seed-signals.js'
import { demoReadOptions } from '../src/demo/stores.js'
import { createDemoSeedContext } from '../src/demo/types.js'

let db: DatabaseClient
const context = createDemoSeedContext(new Date('2026-09-09T12:00:00.000Z'))

beforeAll(async () => {
  db = createTestDatabase()
  const now = context.now.toISOString()
  for (const project of [context.simple, context.portfolio]) {
    db.insert(projects).values({
      id: project.id,
      name: project.name,
      displayName: project.displayName,
      canonicalDomain: project.domain,
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()
  }
  await seedDemoSignals(db, context)
})

afterAll(() => { db.$client.close() })

describe('seedDemoSignals', () => {
  it('stores valid jobs and attributes each integration snapshot to its own refresh job', () => {
    const jobs = db.select().from(runs).all()
    for (const job of jobs) expect(() => runKindSchema.parse(job.kind), job.id).not.toThrow()
    const jobsById = new Map(jobs.map(job => [job.id, job]))

    for (const project of [context.simple, context.portfolio]) {
      const evidence = [
        [db.select().from(gscQueryDailyTotals).where(eq(gscQueryDailyTotals.projectId, project.id)).get()!.syncRunId, RunKinds['gsc-sync']],
        [db.select().from(bingCoverageSnapshots).where(eq(bingCoverageSnapshots.projectId, project.id)).get()!.syncRunId, RunKinds['bing-inspect-sitemap']],
        [db.select().from(gaDailyTotals).where(eq(gaDailyTotals.projectId, project.id)).get()!.syncRunId, RunKinds['ga-sync']],
        [db.select().from(gaAiReferrals).where(eq(gaAiReferrals.projectId, project.id)).get()!.syncRunId, RunKinds['ga-sync']],
        [db.select().from(gbpDailyMetrics).where(eq(gbpDailyMetrics.projectId, project.id)).get()!.syncRunId, RunKinds['gbp-sync']],
        [db.select().from(adsInsightsDaily).where(eq(adsInsightsDaily.projectId, project.id)).get()!.syncRunId, RunKinds['ads-sync']],
      ] as const
      for (const [runId, kind] of evidence) {
        expect(jobsById.get(runId!)).toMatchObject({ projectId: project.id, kind })
      }
    }
  })

  it('stores broad synthetic signals and serves them through representative read routes', async () => {

    for (const project of [context.simple, context.portfolio]) {
      const where = eq(gscDailyTotals.projectId, project.id)
      const searchDays = new Map(db.select().from(gscDailyTotals).where(where).all().map(total => [total.date, total]))
      expect(searchDays.size).toBe(14)
      // The days with their pages, countries and devices: the AI figures and all traffic beside them.
      const detailed = db.select().from(gscSurfaceCoverage).where(and(eq(gscSurfaceCoverage.projectId, project.id), isNotNull(gscSurfaceCoverage.detailedFrom))).all()
      expect(detailed.map(row => [row.detailedFrom, row.detailedThrough])).toEqual(Array(6).fill([[...searchDays.keys()][0], [...searchDays.keys()].at(-1)]))
      const reportDays = db.select().from(gscSurfaceDailyTotals).where(eq(gscSurfaceDailyTotals.projectId, project.id)).all()
        .filter(row => detailed.some(({ scope, type }) => row.scope === scope && row.type === type))
      const allTraffic = new Map(reportDays.filter(row => row.scope === 'overall').map(row => [`${row.type} ${row.date}`, row]))
      // All web traffic of the report on AI features is the site's search traffic, day by day.
      expect([...searchDays.values()].map(({ date, clicks, impressions }) => ({ ...allTraffic.get(`web ${date}`), date, clicks, impressions })))
        .toEqual([...searchDays.keys()].map(date => allTraffic.get(`web ${date}`)))
      // Google's AI features are a part of each day of each search type, never more than it.
      const aiDays = reportDays.filter(row => row.scope === 'generativeAi')
      expect(aiDays).toHaveLength(3 * 14)
      expect(aiDays.filter(ai => ai.impressions >= allTraffic.get(`${ai.type} ${ai.date}`)!.impressions || ai.clicks >= allTraffic.get(`${ai.type} ${ai.date}`)!.clicks)).toEqual([])
      // The pages, countries and devices behind a day add up to it. Discover has no devices.
      const parts: Record<string, { clicks: number; impressions: number }> = {}
      for (const row of db.select().from(gscReportBreakdowns).where(eq(gscReportBreakdowns.projectId, project.id)).all()) {
        const sum = parts[`${row.scope} ${row.type} ${row.date} ${row.dimension}`] ??= { clicks: 0, impressions: 0 }
        sum.clicks += row.clicks
        sum.impressions += row.impressions
      }
      expect(parts).toEqual(Object.fromEntries(reportDays.flatMap(({ scope, type, date, clicks, impressions }) =>
        ['page', 'country', ...(type === 'discover' ? [] : ['device'])].map(dimension => [`${scope} ${type} ${date} ${dimension}`, { clicks, impressions }]))))
      // The AI pages of the months are the same figures again.
      const sumOf = (rows: Array<{ impressions: number }>) => rows.reduce((sum, row) => sum + row.impressions, 0)
      expect(sumOf(db.select().from(gscAiPageMonths).where(eq(gscAiPageMonths.projectId, project.id)).all())).toBe(sumOf(aiDays))
      expect(db.select().from(bingCoverageSnapshots).where(eq(bingCoverageSnapshots.projectId, project.id)).all().length).toBeGreaterThan(1)
      // Every daily total a sync keeps, so each overview window has its previous period.
      expect(db.select().from(gaDailyTotals).where(eq(gaDailyTotals.projectId, project.id)).all()).toHaveLength(GA_OVERVIEW_HISTORY_DAYS)
      // Both periods of each overview window.
      expect(db.select().from(gaWindowMetrics).where(eq(gaWindowMetrics.projectId, project.id)).all()).toHaveLength(8)
      expect(db.select().from(gaAiReferrals).where(eq(gaAiReferrals.projectId, project.id)).all().length).toBeGreaterThan(1)
      // Every visit counted by source is one of the site's visits, or a channel's share would pass 100%.
      const visitsBySource = new Map<string, number>()
      for (const row of db.select().from(gaAcquisitionDaily).where(eq(gaAcquisitionDaily.projectId, project.id)).all()) {
        visitsBySource.set(row.date, (visitsBySource.get(row.date) ?? 0) + row.sessions)
      }
      // Two 30-day periods, so no channel's conversions read "Was 0" beside months of visits.
      expect(visitsBySource.size).toBe(60)
      const siteVisits = db.select().from(gaTrafficSnapshots).where(eq(gaTrafficSnapshots.projectId, project.id)).all()
      expect(siteVisits.filter(day => visitsBySource.get(day.date)! > day.sessions || day.directSessions! < 0)).toEqual([])
      // The channels split the same visits the overview counts, and conversions are some of its key events.
      const overviewDays = new Map(db.select().from(gaDailyTotals).where(eq(gaDailyTotals.projectId, project.id)).all().map(day => [day.date, day]))
      expect(siteVisits.filter(day => day.sessions !== overviewDays.get(day.date)!.sessions)).toEqual([])
      const conversions = db.select().from(gaLeadEventsDaily).where(eq(gaLeadEventsDaily.projectId, project.id)).all()
      const latestStart = siteVisits.map(day => day.date).sort()[30]!
      for (const inPeriod of [(date: string) => date < latestStart, (date: string) => date >= latestStart]) {
        const counted = conversions.filter(row => inPeriod(row.date)).reduce((sum, row) => sum + row.eventCount, 0)
        const keyEvents = siteVisits.filter(day => inPeriod(day.date)).reduce((sum, day) => sum + overviewDays.get(day.date)!.keyEvents!, 0)
        expect(counted).toBeGreaterThan(0)
        expect(counted).toBeLessThan(keyEvents)
      }
      expect(db.select().from(siteCrawlSnapshots).where(eq(siteCrawlSnapshots.projectId, project.id)).get()?.complete).toBe(true)
      expect(db.select().from(siteCrawlGraphNodes).where(eq(siteCrawlGraphNodes.projectId, project.id)).all().length).toBeGreaterThan(2)
      expect(db.select().from(siteCrawlFindings).where(eq(siteCrawlFindings.projectId, project.id)).all().length).toBeGreaterThan(1)
      const categories = db.select().from(gbpLocations).where(eq(gbpLocations.projectId, project.id)).all()
      const campaign = db.select().from(adsCampaigns).where(eq(adsCampaigns.projectId, project.id)).get()?.name
      expect(categories.map(row => row.primaryCategoryDisplayName)).toEqual([
        project === context.simple ? 'Roofing contractor' : 'Resort hotel',
      ])
      expect(campaign).toMatch(project === context.simple ? /roof/i : /resort/i)
      if (project === context.simple) expect(campaign).not.toMatch(/travel|resort/i)
      expect(db.select().from(backlinkSummaries).where(eq(backlinkSummaries.projectId, project.id)).all()).toHaveLength(1)
      expect(db.select().from(adsInsightsDaily).where(eq(adsInsightsDaily.projectId, project.id)).all().length).toBeGreaterThan(2)
      expect(db.select().from(conversionTrackingContracts).where(eq(conversionTrackingContracts.projectId, project.id)).all()).toHaveLength(1)
      const storedInsights = db.select().from(insights).where(eq(insights.projectId, project.id)).all()
      if (project === context.portfolio) {
        expect(storedInsights.length).toBeGreaterThan(1)
        expect(storedInsights.every((insight) => insight.title.length > 12)).toBe(true)
      } else {
        // The simple project's insights come from its stored sweeps, not from signals.
        expect(storedInsights).toHaveLength(0)
      }
    }

    const app = Fastify()
    app.register(apiRoutes, {
      db,
      skipAuth: true,
      googleStateSecret: 'test-only-google-state-secret-32b',
      // The demo server's GA4 connection: the Search Console landing-page read
      // presents only a snapshot of the property the project resolves to.
      ga4CredentialStore: demoReadOptions(db, context).ga4CredentialStore,
      assessConversionTrackingIntegrity: async ({ contract }) => ({ contract, status: 'statically-consistent', findings: [], evaluatedAt: context.now.toISOString() }),
    })
    await app.ready()
    try {
      const gsc = await app.inject({ method: 'GET', url: `/api/v1/projects/${context.simple.name}/google/gsc/performance/daily?window=7d` })
      expect(gsc.statusCode).toBe(200)
      expect(JSON.parse(gsc.payload)).toMatchObject({ totals: { days: 7 } })
      expect(JSON.parse(gsc.payload).totals.clicks).toBeGreaterThan(0)

      // GA4's Search Console landing-page report: the Total is GA4's own figure,
      // never the sum of the two sample rows.
      const searchLanding = await app.inject({ method: 'GET', url: `/api/v1/projects/${context.simple.name}/ga/search-landing-pages` })
      expect(searchLanding.statusCode).toBe(200)
      const searchLandingBody = JSON.parse(searchLanding.payload)
      expect(searchLandingBody).toMatchObject({ status: 'ready', window: '28d', windowStart: '2026-08-12', windowEnd: '2026-09-08', windowDays: 28, totalRows: 2, reportRowCount: 24, rowsCapped: true })
      expect(searchLandingBody.total.organicGoogleSearchClicks).toBe(560)
      expect(searchLandingBody.rows.map((row: { landingPage: string }) => row.landingPage)).toEqual(['/', '/services/'])
      expect(searchLandingBody.rows.reduce((sum: number, row: { organicGoogleSearchClicks: number }) => sum + row.organicGoogleSearchClicks, 0)).toBe(426)

      for (const [project, clicks] of [[context.simple, 3360], [context.portfolio, 3960]] as const) {
        const history = await app.inject({ method: 'GET', url: `/api/v1/projects/${project.name}/ga/search-landing-pages?window=180d` })
        expect(history.statusCode).toBe(200)
        expect(JSON.parse(history.payload)).toMatchObject({
          status: 'ready', window: '180d', windowStart: '2026-03-13', windowEnd: '2026-09-08', windowDays: 180,
          total: { organicGoogleSearchClicks: clicks }, totalRows: 2, reportRowCount: 24, rowsCapped: true,
        })
      }

      const crawl = await app.inject({ method: 'GET', url: `/api/v1/projects/${context.simple.name}/technical-aeo/crawl` })
      expect(crawl.statusCode).toBe(200)
      expect(JSON.parse(crawl.payload)).toMatchObject({ hasCrawlData: true, complete: true, detailsAvailable: true })
      const graph = await app.inject({ method: 'GET', url: `/api/v1/projects/${context.simple.name}/technical-aeo/graph` })
      expect(graph.statusCode).toBe(200)
      expect(JSON.parse(graph.payload)).toMatchObject({ totalNodes: 205, totalEdges: 4269, sampled: false, layout: { state: 'ready' } })
      expect(JSON.parse(graph.payload).nodes).toHaveLength(205)

      const ads = await app.inject({ method: 'GET', url: `/api/v1/projects/${context.simple.name}/ads/summary` })
      expect(ads.statusCode).toBe(200)
      expect(JSON.parse(ads.payload)).toMatchObject({ connected: true, campaignCount: 1, totals: { conversions: expect.any(Number) } })
      expect(JSON.parse(ads.payload).totals.impressions).toBeGreaterThan(0)
      const contracts = await app.inject({ method: 'GET', url: `/api/v1/projects/${context.simple.name}/conversion-tracking/contracts` })
      expect(contracts.statusCode).toBe(200)
      expect(JSON.parse(contracts.payload)).toMatchObject([{ name: 'Sample lead', eventName: 'generate_lead' }])
      const integrity = await app.inject({ method: 'GET', url: `/api/v1/projects/${context.simple.name}/conversion-tracking/contracts/demo-signals-${context.simple.id}-conversion/integrity` })
      expect(integrity.statusCode).toBe(200)
      expect(JSON.parse(integrity.payload)).toMatchObject({ assessment: { status: 'statically-consistent', contract: { name: 'Sample lead' } } })
    } finally {
      await app.close()
    }
  })
})
