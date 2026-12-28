import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDemoServer } from '../src/demo-server.js'
import { gscAiPerformanceDtoSchema, gscPerformanceDailyDtoSchema, gscReportDtoSchema, gscSiteListResponseDtoSchema, runsAttentionDtoSchema, seoContextSchema, seoProfileListSchema, seoOverviewSchema, seoRunDetailSchema, seoKeywordMetricsListSchema, seoMarketRankingListSchema, seoRankedKeywordListSchema, seoCompetitorListSchema, seoKeywordGapListSchema, trafficPagesResponseSchema, aiReferralEngineSchema } from '@canonry/canonry-contracts'

const dir = mkdtempSync(join(tmpdir(), 'canonry-demo-integration-'))
// The sample is seeded relative to this instant, so its dates stay fixed.
const NOW = new Date('2026-12-09T18:00:00.000Z')
let app: Awaited<ReturnType<typeof createDemoServer>>
const network = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('Demo must not use the network'))
beforeAll(async () => {
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'index.html'), '<!doctype html><html><head></head><body><div id="root"></div></body></html>')
  app = await createDemoServer({ assetsDir: dir, now: NOW })
}, 20000)
afterEach(() => { vi.useRealTimers() })
afterAll(async () => { await app?.close(); network.mockRestore(); rmSync(dir, { recursive: true, force: true }) })

describe('populated demo integration', () => {
  it.each(['summit-roofing', 'harbor-resorts'])('keeps %s Google report scope, dates and totals independent of its page without live calls', async name => {
    const base = `/api/v1/projects/${name}/google`
    const properties = await app.inject(`${base}/properties`)
    expect(properties.statusCode, properties.body).toBe(200)
    const { sites } = gscSiteListResponseDtoSchema.parse(properties.json())
    expect(sites[0]!.siteUrl).toBe(`sc-domain:${name}.example`)
    const platform = sites.find(site => site.platformProperty?.platform === 'youtube')!
    expect(platform.siteUrl).toContain(`${name}-demo`)
    const report = async (extra: Record<string, string> = {}) => {
      const query = new URLSearchParams({ startDate: '2026-12-01', endDate: '2026-12-06', view: 'dashboard', dimension: 'page', limit: '3', ...extra })
      const response = await app.inject(`${base}/gsc/report?${query}`)
      expect(response.statusCode, response.body).toBe(200)
      return gscReportDtoSchema.parse(response.json())
    }
    const [website, secondPage, youtube, overall] = await Promise.all([
      report(), report({ offset: '3' }), report({ siteUrl: platform.siteUrl }), report({ scope: 'overall', dimension: 'query' }),
    ])
    expect(website.siteUrl).toBe(`sc-domain:${name}.example`)
    expect(website.rows.every(row => row.key!.startsWith(`https://${name}.example/`) && row.position === null)).toBe(true)
    expect(website.nextOffset).toBe(3)
    expect(secondPage.rows.some(row => website.rows.some(first => first.key === row.key))).toBe(false)
    expect(secondPage.dashboard).toEqual(website.dashboard)
    const dashboard = website.dashboard!
    expect(dashboard.daily).toHaveLength(6)
    expect(dashboard.daily.map(row => row.date)).toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06'])
    expect(dashboard.totals!.clicks).toBe(dashboard.daily.reduce((sum, row) => sum + row.clicks, 0))
    expect(dashboard.totals!.impressions).toBe(dashboard.daily.reduce((sum, row) => sum + row.impressions, 0))
    expect(dashboard.totals!.clicks).toBeGreaterThan(website.rows.reduce((sum, row) => sum + row.clicks, 0))
    expect(dashboard.totals!.ctr).toBeCloseTo(dashboard.totals!.clicks / dashboard.totals!.impressions, 5)
    expect(dashboard.clickShare).toBeCloseTo(dashboard.totals!.clicks / overall.dashboard!.totals!.clicks, 5)
    expect(dashboard.impressionShare).toBeCloseTo(dashboard.totals!.impressions / overall.dashboard!.totals!.impressions, 5)
    expect(overall.rows.every(row => row.position !== null)).toBe(true)
    expect(youtube.siteUrl).toBe(platform.siteUrl)
    expect(youtube.rows.every(row => row.key!.startsWith(`https://youtube.example/${name}-demo/`))).toBe(true)
    expect(youtube.dashboard!.totals!.clicks).toBeLessThan(dashboard.totals!.clicks)
    const day = await report({ startDate: '2026-12-06', dimension: 'date' })
    const { date: _date, ...lastDay } = dashboard.daily[5]!
    expect(day.dashboard!.totals).toEqual(lastDay)
    expect(day.rows).toHaveLength(1)
    expect(day.nextOffset).toBeNull()
    const empty = await report({ startDate: '2026-12-07', endDate: '2026-12-09' })
    expect(empty).toMatchObject({ rows: [], nextOffset: null, dashboard: { totals: null, daily: [], overall: null, clickShare: null, impressionShare: null } })
    expect(network).not.toHaveBeenCalled()
  })
  it.each(['summit-roofing', 'harbor-resorts'])('serves the saved report on AI features for %s with the figures of its other Search Console pages', async name => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(NOW)
    const read = async (path: string) => {
      const response = await app.inject(`/api/v1/projects/${name}/google/gsc/${path}`)
      expect(response.statusCode, response.body).toBe(200)
      return response.json()
    }
    const saved = async (query = '') => gscAiPerformanceDtoSchema.parse(await read(`ai-performance?window=7d${query}`))
    const daily = gscPerformanceDailyDtoSchema.parse(await read('performance/daily?window=7d'))
    const [ai, all] = [await saved(), await saved('&scope=overall')]
    expect(ai.siteUrl).toBe(`sc-domain:${name}.example`)
    expect(ai.dashboard.daily).toHaveLength(7)
    // Overview shows the same part of the same search traffic, and the Performance tab all of it.
    const { clicks, impressions } = ai.dashboard.totals!
    expect(daily.generativeAi!.totals).toMatchObject({ clicks, impressions })
    expect(all.dashboard.totals).toMatchObject({ clicks: daily.totals.clicks, impressions: daily.totals.impressions })
    expect(ai.dashboard.overall).toEqual(all.dashboard.totals)
    expect(ai.dashboard.impressionShare).toBeCloseTo(impressions / daily.totals.impressions, 5)
    // Every page, country and device adds up to the period.
    for (const query of ['', '&dimension=country', '&dimension=device', '&type=discover', '&type=webMultimodal&scope=overall']) {
      const { rows, dashboard, totalRows } = await saved(query)
      expect(rows.length, query).toBe(totalRows)
      expect(rows.reduce((sum, row) => sum + row.clicks, 0), query).toBe(dashboard.totals!.clicks)
      expect(rows.reduce((sum, row) => sum + row.impressions, 0), query).toBe(dashboard.totals!.impressions)
    }
    expect((await saved('&scope=overall&dimension=query')).rows.length).toBeGreaterThan(0)
    expect(network).not.toHaveBeenCalled()
  })
  it('refuses unsupported AI evidence and another project’s platform while keeping valid Google reads available', async () => {
    const base = '/api/v1/projects/summit-roofing/google/gsc/report'
    const params = new URLSearchParams({ startDate: '2026-12-01', endDate: '2026-12-06', dimension: 'query' })
    const aiQueries = await app.inject(`${base}?${params}`)
    expect(aiQueries.statusCode).toBe(400)
    expect(aiQueries.json().error.code).toBe('VALIDATION_ERROR')
    params.set('scope', 'overall')
    expect((await app.inject(`${base}?${params}`)).statusCode).toBe(200)
    params.set('siteUrl', 'sc-creator-profile:youtube.example/harbor-resorts-demo')
    const otherProject = await app.inject(`${base}?${params}`)
    expect(otherProject.statusCode).toBe(400)
    expect(otherProject.json().error.code).toBe('VALIDATION_ERROR')
    params.set('siteUrl', 'sc-creator-profile:youtube.example/summit-roofing-demo')
    expect((await app.inject(`${base}?${params}`)).statusCode).toBe(200)
    const mutation = await app.inject({ method: 'POST', url: `${base}?${params}` })
    expect(mutation.statusCode).toBe(403)
    expect(mutation.json().error.code).toBe('DEMO_READ_ONLY')
    const missing = await app.inject(`/api/v1/projects/not-a-demo/google/gsc/report?${params}`)
    expect(missing.statusCode).toBe(404)
    expect(missing.json().error.code).toBe('NOT_FOUND')
    expect(network).not.toHaveBeenCalled()
  })
  it.each(['summit-roofing', 'harbor-resorts'])('serves saved SEO evidence for %s while keeping refreshes closed', async name => {
    const read = async (path: string) => {
      const response = await app.inject(`/api/v1/projects/${name}/seo/${path}`)
      expect(response.statusCode, response.body).toBe(200)
      return response.json()
    }
    const context = seoContextSchema.parse(await read('context'))
    expect(context.access).toEqual({ canRun: false, canWrite: false })
    expect(context.available).toBe(false)
    const { profiles } = seoProfileListSchema.parse(await read('profiles'))
    const advanced = name === 'harbor-resorts'
    expect(profiles).toHaveLength(advanced ? 20 : 1)
    expect(profiles[0]!.scope.kind).toBe('project')
    const overview = seoOverviewSchema.parse(await read('overview?profileId=all-site'))
    expect(overview).toMatchObject({ keywordMetricsCount: advanced ? 12 : 15, rankedKeywordCount: advanced ? 12 : 15, domainIntelligenceCount: 1, competitorCount: 2, keywordGapCount: advanced ? 28 : 42, summary: { organicKeywords: advanced ? 3240 : 486, inTop10: advanced ? 1222 : 176, estimatedOrganicTraffic: advanced ? 18400 : 2750 } })
    const run = seoRunDetailSchema.parse(await read(`runs/${overview.evidenceRunId}`))
    expect(run).toMatchObject({ status: 'completed', failedTasks: 0, profileId: 'all-site' })
    const ranked = seoRankedKeywordListSchema.parse(await read(`ranked-keywords?profileId=all-site&runId=${run.id}&limit=2&offset=1`))
    expect(ranked).toMatchObject({ total: advanced ? 12 : 15, offset: 1, limit: 2 })
    expect(ranked.items.map(item => item.rankOrganic)).toEqual([3, 4])
    expect(ranked.items.every(item => new URL(item.url!).hostname === `${name}.example`)).toBe(true)
    const expectedCompetitors = advanced ? ['coastal-stays.example', 'seaside-collection.example'] : ['everlast-roofing.example', 'roofcraft.example']
    const competitors = seoCompetitorListSchema.parse(await read(`competitors?profileId=all-site&runId=${run.id}`))
    expect(competitors.items.map(item => item.domain).sort()).toEqual(expectedCompetitors)
    expect(competitors.items.every(item => item.target.value === `${name}.example`)).toBe(true)
    expect(run.tasks.flatMap(task => task.comparison ? [`${task.comparison.competitor.value}:${task.comparison.mode}`] : []).sort()).toEqual(expectedCompetitors.flatMap(domain => [`${domain}:missing`, `${domain}:shared`]))
    const gaps = seoKeywordGapListSchema.parse(await read(`keyword-gaps?profileId=all-site&runId=${run.id}&limit=100`))
    expect([...new Set(gaps.items.map(item => item.kind))].sort()).toEqual(['missing', 'outranked', 'shared'])
    const allRanked = seoRankedKeywordListSchema.parse(await read(`ranked-keywords?profileId=all-site&runId=${run.id}&limit=100`))
    for (const gap of gaps.items) {
      expect(gap.target.value).toBe(`${name}.example`)
      expect(expectedCompetitors).toContain(gap.competitor.value)
      expect(new URL(gap.competitorUrl!).hostname).toBe(gap.competitor.value)
      expect(gap.provenance.collectedAt).toBe(run.finishedAt)
      if (gap.kind === 'missing') {
        expect([gap.targetRankOrganic, gap.targetUrl, gap.rankGap]).toEqual([null, null, null])
        expect(allRanked.items.some(item => item.keyword === gap.keyword)).toBe(false)
      } else {
        const target = allRanked.items.find(item => item.keyword === gap.keyword)!
        expect([gap.targetRankOrganic, gap.targetUrl]).toEqual([target.rankOrganic, target.url])
        expect(gap.rankGap).toBe(target.rankOrganic! - gap.competitorRankOrganic)
        expect(gap.kind).toBe(gap.rankGap! > 0 ? 'outranked' : 'shared')
      }
    }
    if (advanced) {
      // 3 markets x 4 non-brand queries; each market's last query is outside the checked results.
      expect(seoOverviewSchema.parse(await read('overview?profileId=market-rankings')).marketRankingCount).toBe(12)
      const markets = seoMarketRankingListSchema.parse(await read('market-rankings?profileId=market-rankings&limit=100'))
      expect(markets.total).toBe(12)
      expect([...new Set(markets.items.map(item => item.marketLabel))]).toEqual(['Coastal Maine market', 'Key West market', 'Pacific Northwest market'])
      expect(markets.items.filter(item => item.rankOrganic === null)).toHaveLength(3)
      expect(markets.items.every(item => item.queryClass === 'non-brand' && item.provenance.device === 'mobile')).toBe(true)
      const keyWest = seoMarketRankingListSchema.parse(await read('market-rankings?profileId=market-rankings&marketKey=market-key-west'))
      // Rows read in search-text order within a market.
      expect(keyWest.items.map(item => [item.searchText.split(' for ')[1], item.rankOrganic, item.locationLabel])).toEqual([['family suites', 7, 'Key West, FL'], ['oceanfront pools', 3, 'Key West, FL'], ['spa weekends', 14, 'Key West, FL'], ['sunset dining', null, 'Key West, FL']])
    }
    for (const profile of profiles.filter(item => item.scope.kind !== 'project')) {
      expect(profile.scope.expectedPlanRevision).toBe(2)
      expect(context.scopes.some(scope => scope.kind === profile.scope.kind && scope.key === profile.scope.key)).toBe(true)
      const scoped = seoOverviewSchema.parse(await read(`overview?profileId=${profile.id}`))
      expect(scoped.summary).toBeNull()
      expect(scoped.rankedKeywordCount).toBe(0)
      expect([scoped.competitorCount, scoped.keywordGapCount]).toEqual([0, 0])
      expect(scoped.keywordMetricsCount).toBe(profile.scope.kind === 'property' ? 1 : 4)
      const demand = seoKeywordMetricsListSchema.parse(await read(`keyword-metrics?profileId=${profile.id}`))
      expect(demand.items.map(item => item.keyword)).toEqual(profile.keywords)
      expect(seoCompetitorListSchema.parse(await read(`competitors?profileId=${profile.id}`)).items).toEqual([])
      expect(seoKeywordGapListSchema.parse(await read(`keyword-gaps?profileId=${profile.id}`)).items).toEqual([])
    }
    for (const [method, path, payload] of [
      ['PUT', 'profiles/all-site', {}], ['POST', 'refresh-intents', { profileId: 'all-site' }],
      ['POST', 'sync', {}], ['POST', `runs/${run.id}/cancel`, {}],
    ] as const) {
      const response = await app.inject({ method, url: `/api/v1/projects/${name}/seo/${path}`, payload })
      expect(response.statusCode).toBe(403)
      expect(response.json().error.code).toBe('DEMO_READ_ONLY')
    }
    expect((await app.inject(`/api/v1/seo/operator/tasks/${run.tasks[0]!.id}`)).statusCode).toBe(403)
    expect(network).not.toHaveBeenCalled()
  })
  it.each(['summit-roofing', 'harbor-resorts'])('serves populated feature reads for %s without any provider call', async name => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-09T18:00:00.000Z'))
    const paths = [
      'overview', 'visibility-report', 'traffic/analytics', 'queries', 'runs', 'google/connections',
      'google/gsc/performance/daily?window=7d', 'bing/status', 'bing/performance', 'bing/coverage',
      'ga/status', 'ga/traffic', 'ga/ai-referral-history',
      'technical-aeo/crawl', 'technical-aeo/graph', 'gbp/summary',
      'backlinks/summary', 'ads/summary', 'conversion-tracking/contracts', 'content/targets', 'history',
    ]
    for (const path of paths) {
      const response = await app.inject(`/api/v1/projects/${name}/${path}`)
      expect(response.statusCode, `${name}/${path}: ${response.body.slice(0, 200)}`).toBe(200)
    }
    expect((await app.inject(`/api/v1/projects/${name}/bing/performance`)).json().length).toBeGreaterThan(0)
    expect((await app.inject(`/api/v1/projects/${name}/ga/status`)).json().connected).toBe(true)
    expect(network).not.toHaveBeenCalled()
  })
  it.each(['summit-roofing', 'harbor-resorts'])('populates traffic, page health and stored research for %s', async name => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-09T18:00:00.000Z'))
    const read = async (path: string) => {
      const response = await app.inject(`/api/v1/projects/${name}/${path}`)
      expect(response.statusCode, response.body).toBe(200)
      return response.json()
    }
    expect((await read('traffic/sources')).sources.length).toBeGreaterThan(0)
    expect(JSON.stringify(await read('traffic/events'))).toContain('gptbot')
    // Per page, over the same window as the events read: both halves join, and the split reconciles.
    const window = 'since=2026-11-09T18:00:00.000Z&until=2026-12-09T18:00:00.000Z'
    const pages = trafficPagesResponseSchema.parse(await read(`traffic/pages?${window}`))
    const { totals } = await read(`traffic/events?${window}`)
    expect(pages.scope).toEqual(name === 'harbor-resorts'
      ? { mode: 'advanced', planRevision: 2, queryClassBasis: 'plan-assignments', unavailableDimensions: ['property', 'target', 'market'], engine: null }
      : { mode: 'simple', planRevision: null, queryClassBasis: 'brand-names', unavailableDimensions: [], engine: null })
    expect(totals.crawlerHits).toBeGreaterThan(0)
    expect(totals.aiReferralLandedHits).toBeGreaterThan(0)
    const { traffic } = pages
    expect(traffic.aiCrawlerHits + traffic.searchEngineCrawlerHits + traffic.redirectHops.aiCrawler + traffic.redirectHops.searchEngineCrawler).toBe(totals.crawlerHits)
    expect(traffic.aiReferralArrivals).toBe(totals.aiReferralLandedHits)
    expect(pages.pages.some(row => (row.citedAnswers?.nonBrand ?? 0) > 0) && pages.pages.some(row => (row.citedAnswers?.branded ?? 0) > 0)).toBe(true)
    // One engine at a time. Each sample request and each sweep belongs to one engine, so the
    // engines' traffic and cited answers add up to the unfiltered read's.
    expect(traffic.aiCrawlerHits).toBeGreaterThan(0)
    expect(traffic.aiUserFetchHits).toBe(totals.aiUserFetchHits)
    const engines = await Promise.all(aiReferralEngineSchema.options.map(async engine =>
      trafficPagesResponseSchema.parse(await read(`traffic/pages?${window}&engine=${engine}`))))
    for (const kind of ['aiCrawlerHits', 'aiUserFetchHits', 'aiReferralArrivals'] as const) {
      expect(engines.reduce((sum, body) => sum + (body.traffic[kind] ?? 0), 0), kind).toBe(traffic[kind])
    }
    for (const cls of ['nonBrand', 'branded', 'unclassified'] as const) {
      expect(engines.reduce((sum, body) => sum + (body.citations.answers[cls] ?? 0), 0), cls).toBe(pages.citations.answers[cls] ?? 0)
    }
    expect(JSON.stringify(await read('technical-aeo/pages'))).toContain('overallScore')
    expect(JSON.stringify(await read('research/runs'))).toContain('completed')
    const discoveries = await read('discover/sessions')
    expect(discoveries).toHaveLength(1)
    expect((await read(`discover/sessions/${discoveries[0].id}`)).probes).toHaveLength(2)
    expect(network).not.toHaveBeenCalled()
  })
  it('keeps stored Bing reads and conversion assessment view-only', async () => {
    const history = '/api/v1/projects/summit-roofing/bing/coverage/history'
    const before = (await app.inject(history)).json()
    await app.inject('/api/v1/projects/summit-roofing/bing/coverage')
    expect((await app.inject(history)).json()).toEqual(before)
    const contracts = (await app.inject('/api/v1/projects/summit-roofing/conversion-tracking/contracts')).json()
    const integrity = await app.inject(`/api/v1/projects/summit-roofing/conversion-tracking/contracts/${contracts[0].id}/integrity`)
    expect(integrity.statusCode, integrity.body).toBe(200)
    expect(integrity.json().assessment.contract.id).toBe(contracts[0].id)
    expect(network).not.toHaveBeenCalled()
  })
  // The public demo's Overview reads Activity here; every seeded job finished.
  it('answers Overview Activity with no job needing attention', async () => {
    const response = await app.inject('/api/v1/runs/attention')
    expect(response.statusCode, response.body).toBe(200)
    expect(runsAttentionDtoSchema.parse(response.json()).items).toEqual([])
    expect(network).not.toHaveBeenCalled()
  })
  it('denies webhook secret exports to the public demo viewer', async () => {
    const normal = await app.inject('/api/v1/projects/summit-roofing/export')
    expect(normal.statusCode).toBe(200)
    const secret = await app.inject('/api/v1/projects/summit-roofing/export?includeSecrets=true')
    expect(secret.statusCode).toBe(403)
    expect(secret.json().error.code).toBe('FORBIDDEN')
    expect(network).not.toHaveBeenCalled()
  })
  it.each(['report', 'report.html'])('retires the dedicated %s endpoint', async endpoint => {
    const response = await app.inject(`/api/v1/projects/harbor-resorts/${endpoint}`)
    expect(response.statusCode).toBe(403)
    expect(response.json().error.code).toBe('DEMO_READ_ONLY')
    expect(response.headers['content-disposition']).toBeUndefined()
    expect(network).not.toHaveBeenCalled()
  })
  it('serves a legacy Report document URL so the SPA can redirect to AI Visibility', async () => {
    const response = await app.inject('/projects/harbor-resorts/report')
    expect(response.statusCode).toBe(200)
    expect(response.headers['content-type']).toContain('text/html')
    expect(response.body).toContain('id="root"')
    expect(response.headers['content-disposition']).toBeUndefined()
    expect(network).not.toHaveBeenCalled()
  })
})

describe('demo traffic on a demo that has run for days', () => {
  const STARTED = new Date('2026-12-01T10:30:00.000Z')
  let demo: Awaited<ReturnType<typeof createDemoServer>>
  beforeAll(async () => { demo = await createDemoServer({ assetsDir: dir, now: STARTED }) }, 20000)
  afterEach(() => { vi.useRealTimers() })
  afterAll(async () => { await demo?.close() })

  it('keeps Server traffic, Journeys and Agent requests filled up to the clock and counting the same requests', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    const read = async (name: string, path: string) => {
      const response = await demo.inject(`/api/v1/projects/${name}/${path}`)
      expect(response.statusCode, response.body).toBe(200)
      return response.json()
    }
    for (const [time, synced] of [
      // Still the hour it started in: the seeded traffic stands.
      ['2026-12-01T10:50:00.000Z', STARTED.toISOString()],
      // Two days on, the first read stores the hours the clock passed.
      ['2026-12-03T10:45:00.000Z', '2026-12-03T10:45:00.000Z'],
      // Later in the same hour, nothing moves. The next hour, it moves again.
      ['2026-12-03T10:55:00.000Z', '2026-12-03T10:45:00.000Z'],
      ['2026-12-03T11:05:00.000Z', '2026-12-03T11:05:00.000Z'],
    ] as const) {
      vi.setSystemTime(new Date(time))
      // The seven days up to the clock's hour.
      const until = new Date(`${time.slice(0, 13)}:00:00.000Z`)
      const week = `since=${new Date(until.getTime() - 7 * 86_400_000).toISOString()}&until=${until.toISOString()}`
      for (const name of ['summit-roofing', 'harbor-resorts']) {
        const at = `${name} at ${time}`
        const { totals } = await read(name, `traffic/events?${week}`)
        // 3 + h % 4 crawler hits in each hour h since the epoch: 756 in any 168 hours, each stored once.
        expect(totals.crawlerHits, at).toBe(756)
        expect(totals.aiReferralLandedHits, at).toBeGreaterThan(0)
        // No partial source: the page would warn that it sends no page views.
        expect(await read(name, `journeys/summary?${week}`), at).toMatchObject({ aiVisits: totals.aiReferralLandedHits, partialSources: [] })
        expect(totals.aiUserFetchHits, at).toBeGreaterThan(0)
        expect(await read(name, `traffic/agent-journeys?${week}`), at).toMatchObject({ observedRequests: totals.aiUserFetchHits, coverage: { recordingEnabled: true } })
        const sources = (await read(name, 'traffic/sources')).sources as Array<{ lastSyncedAt: string; updatedAt: string }>
        expect(sources.map(source => [source.lastSyncedAt, source.updatedAt]), at).toEqual([[synced, synced]])
      }
    }
  })
})
