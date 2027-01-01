import crypto from 'node:crypto'
import { eq } from 'drizzle-orm'
import Fastify from 'fastify'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { buildMeasurementRunManifest } from '../src/measurement-report-adapter.js'
import { useSharedRouteFixture } from './route-fixture.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  aiReferralEventsHourly,
  aiUserFetchEventsHourly,
  aiUserFetchLikelyFakeHourly,
  crawlerEventsHourly,
  createClient,
  measurementPlans,
  measurementPlanVersions,
  projects,
  queries,
  querySnapshots,
  runs,
  trafficSources,
} from '@canonry/canonry-db'
import {
  AgentTrustReasons,
  aiReferralEngineSchema,
  canonicalMeasurementPlanJson,
  CitationStates,
  CloudflareQueueDrainStopReasons,
  citedUrlHost,
  compileMeasurementPlan,
  effectiveDomains,
  engineReturnsSources,
  hostMatchesAnyDomain,
  RunKinds,
  RunStatuses,
  RunTriggers,
  trafficPagesResponseSchema,
  UNRECORDED_TRAFFIC_PATH,
  type CitationState,
  type CloudflareQueueDrainSummary,
  type TrafficPagesResponse,
} from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'
import { measurementPlanV2Fixture, publishPlanV2, seedPlanV2Sweep } from './measurement-plan-v2-fixture.js'

const SINCE = '2026-10-01T00:00:00.000Z'
const UNTIL = '2026-10-08T00:00:00.000Z'
const WINDOW = `since=${SINCE}&until=${UNTIL}`
const WRITTEN = '2026-10-09T00:00:00.000Z'
const hour = (day: number, h = 5) => `2026-10-${String(day).padStart(2, '0')}T${String(h).padStart(2, '0')}:00:00.000Z`

const NON_BRAND = 'best crm for startups'
const NON_BRAND_2 = 'crm with email sequences'
const BRANDED = 'acme pricing'

describe('GET /projects/:name/traffic/pages', () => {
  let db: ReturnType<typeof createClient>
  let app: ReturnType<typeof Fastify>
  let projectId: string
  let queryIds: Record<string, string>

  function crawler(path: string, botId: string, hits: number, opts: { status?: number; verified?: boolean; tsHour?: string; sourceId?: string; operator?: string } = {}) {
    db.insert(crawlerEventsHourly).values({
      projectId, sourceId: opts.sourceId ?? 'edge', tsHour: opts.tsHour ?? hour(2), botId, operator: opts.operator ?? 'Op',
      verificationStatus: opts.verified === false ? 'claimed_unverified' : 'verified',
      pathNormalized: path, status: opts.status ?? 200, hits, createdAt: WRITTEN, updatedAt: WRITTEN,
    }).run()
  }
  function userFetch(path: string, hits: number, status = 200, tsHour = hour(3), sourceId = 'edge', bot = { botId: 'openai-chatgpt-user', operator: 'OpenAI' }) {
    db.insert(aiUserFetchEventsHourly).values({
      projectId, sourceId, tsHour, botId: bot.botId, operator: bot.operator, verificationStatus: 'verified',
      pathNormalized: path, status, hits, createdAt: WRITTEN, updatedAt: WRITTEN,
    }).run()
  }
  // Organic unless told otherwise; `{ paid: 0, organic: 0 }` is a row stored before the paid/organic split.
  function referral(
    path: string, hits: number, status = 200, tsHour = hour(4), sourceId = 'edge', split = { paid: 0, organic: hits },
    from = { product: 'ChatGPT', operator: 'OpenAI', sourceDomain: 'chatgpt.com' },
  ) {
    db.insert(aiReferralEventsHourly).values({
      projectId, sourceId, tsHour, product: from.product, operator: from.operator, sourceDomain: from.sourceDomain, evidenceType: 'referer',
      landingPathNormalized: path, status, sessionsOrHits: hits, paidSessionsOrHits: split.paid, organicSessionsOrHits: split.organic,
      createdAt: WRITTEN, updatedAt: WRITTEN,
    }).run()
  }
  function sweep(createdAt: string, trigger: 'manual' | 'probe' = 'manual'): string {
    const id = crypto.randomUUID()
    db.insert(runs).values({ id, projectId, kind: 'answer-visibility', status: 'completed', trigger, createdAt, finishedAt: createdAt }).run()
    return id
  }
  // Stored as a sweep stores it: the cited hosts, and the citation state the
  // engine and the project's domains at that moment give (never measured for
  // an engine without sources, cited when one link is the project's own).
  function answer(runId: string, query: string | null, provider: string, citedUrls: string[], opts: { measurementExecutionId?: string; captureStatus?: 'complete' | 'partial' | null; citationState?: CitationState } = {}) {
    const citedDomains = [...new Set(citedUrls.flatMap((url) => citedUrlHost(url) ?? []))]
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get()!
    const citesOwnSite = citedDomains.some((host) => hostMatchesAnyDomain(host, effectiveDomains(project)))
    const citationState = !engineReturnsSources(provider)
      ? CitationStates['not-measured']
      : citesOwnSite ? CitationStates.cited : CitationStates['not-cited']
    db.insert(querySnapshots).values({
      id: crypto.randomUUID(), runId, queryId: query === null ? null : queryIds[query]!, provider,
      measurementExecutionId: opts.measurementExecutionId,
      citationState: opts.citationState ?? citationState, retrievalStatus: 'used',
      citedDomains, citedUrls, captureStatus: opts.captureStatus === undefined ? 'complete' : opts.captureStatus,
      answerMentioned: false, answerText: 'Several CRMs fit a small team.', createdAt: WRITTEN,
    }).run()
  }
  async function read(query: string) {
    return app.inject({ method: 'GET', url: `/api/v1/projects/acme/traffic/pages?${query}` })
  }
  async function readBody(query: string): Promise<TrafficPagesResponse> {
    const response = await read(query)
    expect(response.statusCode).toBe(200)
    return trafficPagesResponseSchema.parse(response.json())
  }
  const zeroHops = { aiCrawler: 0, searchEngineCrawler: 0, aiUserFetch: 0, aiReferral: 0 }
  const noArrivals = { aiReferralArrivals: 0, aiReferralOrganicArrivals: 0, aiReferralPaidArrivals: 0, aiReferralUnknownArrivals: 0 }

  beforeAll(async () => {
    db = createTestDatabase()
    projectId = crypto.randomUUID()
    // The canonical domain as project upserts store it: a full URL with www.
    db.insert(projects).values({
      id: projectId, name: 'acme', displayName: 'Acme', canonicalDomain: 'https://www.acme.example', ownedDomains: ['acme.dev'],
      country: 'US', language: 'en', providers: ['gemini', 'openai'], createdAt: WRITTEN, updatedAt: WRITTEN,
    }).run()
    queryIds = {}
    for (const query of [NON_BRAND, NON_BRAND_2, BRANDED]) {
      const id = crypto.randomUUID()
      db.insert(queries).values({ id, projectId, query, createdAt: WRITTEN }).run()
      queryIds[query] = id
    }
    db.insert(trafficSources).values({ id: 'edge', projectId, sourceType: 'cloud-run', displayName: 'Cloud Run', status: 'connected', lastSyncedAt: '2026-10-07T00:00:00.000Z', createdAt: WRITTEN, updatedAt: WRITTEN }).run()
    app = Fastify()
    await app.register(apiRoutes, { db, skipAuth: true })
    await app.ready()
  })
  useSharedRouteFixture(() => ({ app, db }))

  function seedSite() {
    // /pricing, stored once with and once without its trailing slash.
    crawler('/pricing', 'openai-gptbot', 10, { tsHour: SINCE })
    crawler('/pricing', 'openai-gptbot', 3, { verified: false })
    crawler('/pricing', 'openai-gptbot', 2, { status: 301 })
    crawler('/pricing', 'googlebot', 7)
    crawler('/pricing', 'bingbot', 1, { status: 304, verified: false })
    crawler('/pricing', 'googlebot', 1, { status: 308 })
    crawler('/pricing/', 'anthropic-claudebot', 5)
    // Before the window: never counted.
    crawler('/pricing', 'openai-gptbot', 100, { tsHour: '2026-09-30T23:00:00.000Z' })
    crawler('/blog/:id/launch', 'openai-gptbot', 2)
    crawler('/robots.txt', 'openai-gptbot', 4)
    // Only ever answered with a redirect: a row of hops.
    crawler('/old-page', 'openai-gptbot', 3, { status: 301 })
    userFetch('/pricing', 4)
    userFetch('/pricing', 1, 302)
    referral('/pricing', 6)
    referral('/pricing', 2, 301)
    referral('/pricing', 1, 304)
    referral('/pricing', 1, 0)
    referral('/pricing', 1, 404)
    // A script fetched with an AI referrer: neither an arrival nor a hop.
    referral('/assets/app.js', 9)

    const inWindow = sweep('2026-10-02T12:00:00.000Z')
    // Three links to /pricing, written three ways, and one off-site: one credit.
    answer(inWindow, NON_BRAND, 'gemini', [
      'https://www.acme.example/pricing/?utm_source=chatgpt.com', 'https://acme.example/pricing', 'https://acme.example/pricing?plan=team',
      'https://shared.example.com/pricing',
    ])
    answer(inWindow, BRANDED, 'openai', ['https://acme.example/pricing#plans'])
    answer(inWindow, BRANDED, 'perplexity', ['https://acme.example/pricing'], { captureStatus: 'partial' })
    answer(inWindow, NON_BRAND_2, 'claude', ['https://acme.dev/blog/2024/launch/'])
    // Cites only another site: in the population, on no row.
    answer(inWindow, NON_BRAND, 'openai', ['https://competitor.example/crm'])
    // An answer whose query text is gone has no class.
    answer(inWindow, null, 'gemini', ['https://acme.example/pricing'])
    // Local returns no sources; a pre-capture answer has unknown pages.
    answer(inWindow, NON_BRAND, 'local', ['https://acme.example/pricing'])
    answer(inWindow, BRANDED, 'gemini', ['https://acme.example/pricing'], { captureStatus: null })
    answer(sweep('2026-09-30T12:00:00.000Z'), NON_BRAND, 'gemini', ['https://acme.example/pricing'])
    return inWindow
  }

  it('joins each page across link and path forms, splits cited answers by class, and counts hops and search engines apart', async () => {
    const inWindow = seedSite()
    const body = await readBody(WINDOW)

    expect(body.pages).toEqual([
      {
        path: '/pricing', pathClass: 'content',
        aiCrawlerHits: 18, aiCrawlerVerifiedHits: 15, searchEngineCrawlerHits: 8, aiUserFetchHits: 4,
        aiReferralArrivals: 9, aiReferralOrganicArrivals: 9, aiReferralPaidArrivals: 0, aiReferralUnknownArrivals: 0,
        redirectHops: { aiCrawler: 2, searchEngineCrawler: 1, aiUserFetch: 1, aiReferral: 2 },
        citedAnswers: { nonBrand: 1, branded: 2, unclassified: 1 }, citedHosts: ['acme.example'],
      },
      {
        path: '/blog/:id/launch', pathClass: 'content',
        aiCrawlerHits: 2, aiCrawlerVerifiedHits: 2, searchEngineCrawlerHits: 0, aiUserFetchHits: 0, ...noArrivals,
        redirectHops: zeroHops, citedAnswers: { nonBrand: 1, branded: 0, unclassified: 0 }, citedHosts: ['acme.dev'],
      },
      {
        path: '/robots.txt', pathClass: 'robots',
        aiCrawlerHits: 4, aiCrawlerVerifiedHits: 4, searchEngineCrawlerHits: 0, aiUserFetchHits: 0, ...noArrivals,
        redirectHops: zeroHops, citedAnswers: { nonBrand: 0, branded: 0, unclassified: 0 }, citedHosts: [],
      },
      {
        path: '/old-page', pathClass: 'content',
        aiCrawlerHits: 0, aiCrawlerVerifiedHits: 0, searchEngineCrawlerHits: 0, aiUserFetchHits: 0, ...noArrivals,
        redirectHops: { ...zeroHops, aiCrawler: 3 }, citedAnswers: { nonBrand: 0, branded: 0, unclassified: 0 }, citedHosts: [],
      },
    ])
    expect(body.traffic).toEqual({
      aiCrawlerHits: 24, aiCrawlerVerifiedHits: 21, searchEngineCrawlerHits: 8, aiUserFetchHits: 4,
      aiReferralArrivals: 9, aiReferralOrganicArrivals: 9, aiReferralPaidArrivals: 0, aiReferralUnknownArrivals: 0,
      redirectHops: { aiCrawler: 5, searchEngineCrawler: 1, aiUserFetch: 1, aiReferral: 2 },
      coverageStart: '2026-09-30T23:00:00.000Z', recordedThrough: '2026-10-07T00:00:00.000Z',
      // One source, read through Oct 7: the last day of the window is not read yet.
      allSourcesRecordedThrough: '2026-10-07T00:00:00.000Z', sourcesNeverSynced: 0, partialFrom: '2026-10-07T00:00:00.000Z',
      aiReferralCountingChangedAt: null, aiUserFetchCountingChangedAt: null,
    })
    expect(body.citations).toEqual({
      latestRun: { id: inWindow, createdAt: '2026-10-02T12:00:00.000Z' },
      runCount: 1,
      sweepsWithPages: 1,
      // The population, every class apart: rows count only own pages.
      answers: { nonBrand: 3, branded: 2, unclassified: 1 },
      answersPagesNotCaptured: 1,
      answersPagesIncomplete: 1,
      answersInBothClasses: 0,
      citedHosts: ['acme.dev', 'acme.example'],
    })
    expect(body.scope).toEqual({ mode: 'simple', planRevision: null, queryClassBasis: 'brand-names', unavailableDimensions: [], engine: null })
    // Through the end of the hour that holds until.
    expect(body.window).toEqual({ since: SINCE, until: '2026-10-08T01:00:00.000Z' })
    expect(body).toMatchObject({ total: 4, returned: 4, truncated: false, nextCursor: null })

    // The split is a partition of what the events read counts for the same window.
    const events = (await app.inject({ method: 'GET', url: `/api/v1/projects/acme/traffic/events?${WINDOW}` })).json()
    const { traffic } = body
    expect(traffic.aiCrawlerHits! + traffic.searchEngineCrawlerHits! + traffic.redirectHops.aiCrawler! + traffic.redirectHops.searchEngineCrawler!)
      .toBe(events.totals.crawlerHits)
    expect(traffic.aiUserFetchHits! + traffic.redirectHops.aiUserFetch!).toBe(events.totals.aiUserFetchHits)
    expect(traffic.aiReferralArrivals).toBe(events.totals.aiReferralLandedHits)
    expect(traffic.redirectHops.aiReferral).toBe(events.totals.aiReferralRedirectedHits)
  })

  it('reads traffic and cited answers over the same whole hours', async () => {
    // The hour holding since started before it: its traffic and a sweep in it are both left out.
    crawler('/edge', 'openai-gptbot', 1, { tsHour: '2026-10-01T00:00:00.000Z' })
    answer(sweep('2026-10-01T00:45:00.000Z'), NON_BRAND, 'gemini', ['https://acme.example/early'])
    crawler('/edge', 'openai-gptbot', 2, { tsHour: '2026-10-01T01:00:00.000Z' })
    answer(sweep('2026-10-01T01:15:00.000Z'), NON_BRAND, 'gemini', ['https://acme.example/edge'])
    // The hour holding until is read whole: its traffic and a sweep later in it.
    crawler('/edge', 'openai-gptbot', 4, { tsHour: '2026-10-07T23:00:00.000Z' })
    answer(sweep('2026-10-07T23:50:00.000Z'), NON_BRAND, 'gemini', ['https://acme.example/late'])
    crawler('/edge', 'openai-gptbot', 8, { tsHour: '2026-10-08T00:00:00.000Z' })
    answer(sweep('2026-10-08T00:00:00.000Z'), NON_BRAND, 'gemini', ['https://acme.example/next'])
    const rows = (body: TrafficPagesResponse) => body.pages.map((row) => [row.path, row.aiCrawlerHits, row.citedAnswers?.nonBrand])

    const midHour = await readBody('since=2026-10-01T00:30:00.000Z&until=2026-10-07T23:30:00.000Z')
    expect(midHour.window).toEqual({ since: '2026-10-01T01:00:00.000Z', until: '2026-10-08T00:00:00.000Z' })
    expect(rows(midHour)).toEqual([['/edge', 6, 1], ['/late', 0, 1]])
    expect(midHour.citations.runCount).toBe(2)

    // A date-only until reads through the end of that day.
    const days = await readBody('since=2026-10-01&until=2026-10-07')
    expect(days.window).toEqual({ since: '2026-10-01T00:00:00.000Z', until: '2026-10-08T00:00:00.000Z' })
    expect(rows(days)).toEqual([['/edge', 7, 1], ['/early', 0, 1], ['/late', 0, 1]])

    // A timestamp until on the hour reads that hour, as the events read does.
    const onTheHour = await readBody(WINDOW)
    expect(onTheHour.window).toEqual({ since: SINCE, until: '2026-10-08T01:00:00.000Z' })
    expect(rows(onTheHour)).toEqual([['/edge', 15, 1], ['/early', 0, 1], ['/late', 0, 1], ['/next', 0, 1]])
    const events = (await app.inject({ method: 'GET', url: `/api/v1/projects/acme/traffic/events?${WINDOW}` })).json()
    expect(onTheHour.traffic.aiCrawlerHits).toBe(events.totals.crawlerHits)
  })

  it('reads user fetches and arrivals over the same whole hours as crawler hits', async () => {
    // The hour before the window, its first and last hours, and the hour after it: 1, 2, 4 and 8, so each sum names its hours.
    for (const [tsHour, hits] of [['2026-10-01T00:00:00.000Z', 1], ['2026-10-01T01:00:00.000Z', 2], ['2026-10-07T23:00:00.000Z', 4], ['2026-10-08T00:00:00.000Z', 8]] as const) {
      userFetch('/edge', hits, 200, tsHour)
      referral('/edge', hits * 16, 200, tsHour)
    }
    const body = await readBody('since=2026-10-01T00:30:00.000Z&until=2026-10-07T23:30:00.000Z')
    expect(body.window).toEqual({ since: '2026-10-01T01:00:00.000Z', until: '2026-10-08T00:00:00.000Z' })
    expect(body.pages.map((row) => [row.path, row.aiUserFetchHits, row.aiReferralArrivals])).toEqual([['/edge', 6, 96]])
    expect([body.traffic.aiUserFetchHits, body.traffic.aiReferralArrivals]).toEqual([6, 96])
  })

  it('orders rows by the figure asked for, then the cited order, then path', async () => {
    seedSite()
    userFetch('/robots.txt', 6)
    referral('/old-page', 1)
    const paths = async (sort: string) => (await readBody(`${WINDOW}&sort=${sort}`)).pages.map((page) => page.path)
    // Non-brand cited answers first; arrivals break the tie at zero.
    expect(await paths('cited')).toEqual(['/pricing', '/blog/:id/launch', '/old-page', '/robots.txt'])
    expect(await paths('user-fetches')).toEqual(['/robots.txt', '/pricing', '/blog/:id/launch', '/old-page'])
    expect(await paths('crawls')).toEqual(['/pricing', '/robots.txt', '/blog/:id/launch', '/old-page'])
    expect(await paths('arrivals')).toEqual(['/pricing', '/old-page', '/blog/:id/launch', '/robots.txt'])
  })

  it('counts paid AI clicks apart from organic arrivals, and ranks arrivals by the organic ones', async () => {
    // 400 ad clicks and 10 visitors an answer sent; 50 organic arrivals on /about.
    referral('/pricing', 410, 200, hour(4), 'edge', { paid: 400, organic: 10 })
    referral('/about', 50)
    // Stored before arrivals were split: arrivals, but neither paid nor organic.
    referral('/legacy', 7, 200, hour(4), 'edge', { paid: 0, organic: 0 })
    // Paid tags on a redirect hop make no paid arrival.
    referral('/pricing', 5, 302, hour(4), 'edge', { paid: 5, organic: 0 })

    const body = await readBody(`${WINDOW}&sort=arrivals`)
    expect(body.pages.map((row) => [
      row.path, row.aiReferralArrivals, row.aiReferralOrganicArrivals, row.aiReferralPaidArrivals, row.aiReferralUnknownArrivals,
    ])).toEqual([
      ['/about', 50, 50, 0, 0],
      ['/pricing', 410, 10, 400, 0],
      ['/legacy', 7, 0, 0, 7],
    ])
    expect(body.traffic).toMatchObject({
      aiReferralArrivals: 467, aiReferralOrganicArrivals: 60, aiReferralPaidArrivals: 400, aiReferralUnknownArrivals: 7,
      redirectHops: { aiReferral: 5 },
    })
    // The cited order breaks ties on organic arrivals too.
    expect((await readBody(WINDOW)).pages.map((row) => row.path)).toEqual(['/about', '/pricing', '/legacy'])

    // The same split the events read makes for the window.
    const events = (await app.inject({ method: 'GET', url: `/api/v1/projects/acme/traffic/events?${WINDOW}` })).json()
    expect([body.traffic.aiReferralOrganicArrivals, body.traffic.aiReferralPaidArrivals, body.traffic.aiReferralUnknownArrivals])
      .toEqual([events.totals.aiReferralOrganicHits, events.totals.aiReferralPaidHits, events.totals.aiReferralUnknownHits])
  })

  it('narrows by page, path class and own site, and refuses a site that is not the project\'s', async () => {
    // A shared-site prefix counts for citations, but its paths have no first-party traffic.
    db.update(projects).set({ ownedUrlPrefixes: ['shared.example.com/pricing'] }).where(eq(projects.id, projectId)).run()
    seedSite()
    crawler('/pricing-old', 'openai-gptbot', 1)
    crawler('/pricing/annual', 'openai-gptbot', 1)

    const page = await readBody(`${WINDOW}&path=${encodeURIComponent('/pricing/')}`)
    expect(page.filters.path).toBe('/pricing')
    expect(page.pages.map((row) => row.path)).toEqual(['/pricing', '/pricing/annual'])
    expect(page.traffic.aiCrawlerHits).toBe(19)
    expect(page.pages.find(row => row.path === '/pricing')?.citedHosts).toEqual(['acme.example'])
    // The population is never narrowed by a page filter.
    expect(page.citations.answers).toEqual({ nonBrand: 3, branded: 2, unclassified: 1 })

    const robots = await readBody(`${WINDOW}&pathClass=robots`)
    expect(robots.pages.map((row) => row.path)).toEqual(['/robots.txt'])
    expect(robots.filters.pathClasses).toEqual(['robots'])

    // Cited pages of acme.dev only: /pricing keeps its traffic, loses its citations.
    const dev = await readBody(`${WINDOW}&domain=acme.dev`)
    expect(dev.filters.domain).toBe('acme.dev')
    expect(dev.pages.find((row) => row.path === '/pricing')?.citedAnswers).toEqual({ nonBrand: 0, branded: 0, unclassified: 0 })
    expect(dev.pages.find((row) => row.path === '/blog/:id/launch')?.citedAnswers).toEqual({ nonBrand: 1, branded: 0, unclassified: 0 })
    expect(dev.citations.citedHosts).toEqual(['acme.dev'])

    const refused = await read(`${WINDOW}&domain=shared.example.com`)
    expect(refused.statusCode).toBe(400)
    const remediation = 'Pass one of those sites, or leave "domain" out. For another site\'s cited pages, use `canonry citations urls acme --domain shared.example.com`.'
    expect(refused.json()).toMatchObject({
      error: {
        code: 'VALIDATION_ERROR',
        message: `"domain" must be one of this project's own sites (acme.example, acme.dev) or a subdomain of one: traffic is first-party, so another site's pages have none here. ${remediation}`,
        details: { reason: 'not-own-domain', remediation, domain: 'shared.example.com', ownDomains: ['acme.example', 'acme.dev'] },
      },
    })
    // A project with no site of its own is not told to pass one.
    db.update(projects).set({ displayName: '', canonicalDomain: '', ownedDomains: [] }).run()
    const none = await read(`${WINDOW}&domain=competitor.example`)
    expect(none.statusCode).toBe(400)
    expect(none.json().error).toMatchObject({
      message: '"domain" must be one of this project\'s own sites, and it has none: traffic is first-party, so another site\'s pages have none here. '
        + 'Leave "domain" out. For another site\'s cited pages, use `canonry citations urls acme --domain competitor.example`.',
      details: { reason: 'not-own-domain', ownDomains: [] },
    })
  })

  it('reads one traffic source, leaving cited answers whole, and refuses a source the project does not have', async () => {
    seedSite()
    db.insert(trafficSources).values({ id: 'vercel', projectId, sourceType: 'vercel', displayName: 'Vercel', status: 'connected', lastSyncedAt: '2026-10-07T00:00:00.000Z', createdAt: WRITTEN, updatedAt: WRITTEN }).run()
    // Every table has rows from the other source, and in each the other
    // source's first hour is the earliest, at a different hour per table.
    crawler('/pricing', 'openai-gptbot', 50, { sourceId: 'vercel' })
    crawler('/pricing', 'openai-gptbot', 1, { sourceId: 'vercel', tsHour: '2026-09-29T00:00:00.000Z' })
    userFetch('/pricing', 20, 200, hour(3), 'vercel')
    userFetch('/pricing', 1, 200, '2026-09-28T00:00:00.000Z', 'vercel')
    referral('/pricing', 30, 200, hour(4), 'vercel')
    referral('/pricing', 1, 200, '2026-09-27T00:00:00.000Z', 'vercel')

    const all = await readBody(WINDOW)
    expect(all.traffic).toMatchObject({ aiCrawlerHits: 74, aiUserFetchHits: 24, aiReferralArrivals: 39, coverageStart: '2026-09-27T00:00:00.000Z' })
    const edge = await readBody(`${WINDOW}&sourceId=edge`)
    expect(edge.traffic).toMatchObject({ aiCrawlerHits: 24, aiUserFetchHits: 4, aiReferralArrivals: 9, coverageStart: '2026-09-30T23:00:00.000Z' })
    expect(edge.pages.find((row) => row.path === '/pricing')).toMatchObject({ aiCrawlerHits: 18, aiUserFetchHits: 4, aiReferralArrivals: 9 })
    expect(edge.filters.sourceId).toBe('edge')
    expect(edge.pages.find((row) => row.path === '/pricing')?.citedAnswers).toEqual({ nonBrand: 1, branded: 2, unclassified: 1 })

    const unknown = await read(`${WINDOW}&sourceId=missing`)
    expect(unknown.statusCode).toBe(404)
    expect(unknown.json()).toMatchObject({ error: { code: 'NOT_FOUND' } })
  })

  // Each bot and referrer under the operator its rule names, as the classifier stores them.
  function seedEngines() {
    crawler('/pricing', 'openai-gptbot', 10, { operator: 'OpenAI' })
    crawler('/pricing', 'openai-gptbot', 3, { operator: 'OpenAI', verified: false })
    crawler('/pricing', 'openai-gptbot', 2, { operator: 'OpenAI', status: 301 })
    // The demo seed writes operators in lower case: still OpenAI's rows.
    crawler('/blog/:id/launch', 'openai-gptbot', 2, { operator: 'openai' })
    crawler('/pricing', 'googlebot', 7, { operator: 'Google' })
    crawler('/pricing', 'googlebot', 1, { operator: 'Google', status: 308 })
    crawler('/pricing', 'google-cloudvertexbot', 4, { operator: 'Google' })
    crawler('/pricing', 'bingbot', 5, { operator: 'Microsoft' })
    crawler('/pricing/', 'anthropic-claudebot', 6, { operator: 'Anthropic' })
    userFetch('/pricing', 4)
    userFetch('/pricing', 1, 302)
    userFetch('/pricing', 3, 200, hour(3), 'edge', { botId: 'google-agent', operator: 'Google' })
    referral('/pricing', 6)
    referral('/pricing', 2, 301)
    referral('/pricing', 3, 200, hour(4), 'edge', { paid: 0, organic: 3 }, { product: 'Gemini', operator: 'Google', sourceDomain: 'gemini.google.com' })
    referral('/pricing', 2, 200, hour(4), 'edge', { paid: 0, organic: 2 }, { product: 'Copilot', operator: 'Microsoft', sourceDomain: 'copilot.microsoft.com' })
    // Edge counted arrivals and browser-agent fetches another way before these dates.
    db.update(trafficSources).set({ aiReferralOlderCountUntil: '2026-10-03T00:00:00.000Z', aiUserFetchOlderCountUntil: '2026-10-02T00:00:00.000Z' })
      .where(eq(trafficSources.id, 'edge')).run()

    // ChatGPT answers through the API and through a browser session of its app.
    const first = sweep('2026-10-02T12:00:00.000Z')
    answer(first, NON_BRAND, 'openai', ['https://acme.example/pricing'])
    answer(first, BRANDED, 'cdp:chatgpt', ['https://acme.example/pricing', 'https://acme.dev/blog/2024/launch/'])
    answer(first, NON_BRAND, 'gemini', ['https://acme.example/pricing'])
    answer(first, NON_BRAND_2, 'perplexity', ['https://acme.dev/blog/2024/launch/'])
    // A later sweep holds no ChatGPT answer.
    const second = sweep('2026-10-03T12:00:00.000Z')
    answer(second, NON_BRAND, 'gemini', ['https://acme.example/pricing'])
    answer(second, NON_BRAND_2, 'claude', ['https://acme.example/pricing'])
    // A hosted answer service returns the answer ChatGPT's app shows a visitor
    // (cloro:chatgpt): ChatGPT's too. Its Google AI Mode route answers as no engine.
    const third = sweep('2026-10-04T12:00:00.000Z')
    answer(third, NON_BRAND_2, 'cloro:chatgpt', ['https://acme.example/pricing'])
    answer(third, NON_BRAND, 'cloro:aimode', ['https://acme.example/pricing'])
    return { first, second, third }
  }

  it('narrows both halves to one answer engine: its operator\'s rows and its sweep providers\' answers', async () => {
    const { second, third } = seedEngines()

    // Every engine: GPTBot 15 (one row stored as `openai`), Vertex 4 and ClaudeBot 6 are AI crawling; Googlebot 7 and Bingbot 5 are search engines.
    const all = await readBody(WINDOW)
    expect(all.filters.engine).toBeNull()
    expect(all.scope.engine).toBeNull()
    expect(all.traffic).toMatchObject({ aiCrawlerHits: 25, searchEngineCrawlerHits: 12, aiUserFetchHits: 7, aiReferralArrivals: 11 })
    expect(all.citations).toMatchObject({ runCount: 3, answers: { nonBrand: 7, branded: 1, unclassified: 0 } })

    // ChatGPT: OpenAI's bots and referrals, and the answers of openai, cdp:chatgpt and cloro:chatgpt.
    // OpenAI runs no search-engine crawler, so that figure is not measured.
    const chatgpt = await readBody(`${WINDOW}&engine=chatgpt`)
    expect(chatgpt.filters.engine).toBe('chatgpt')
    expect(chatgpt.scope.engine).toEqual({ label: 'ChatGPT', operator: 'OpenAI', sweepProviders: ['openai', 'cdp:chatgpt', 'cloro:chatgpt', 'dataforseo:chatgpt'] })
    expect(chatgpt.pages).toEqual([
      {
        path: '/pricing', pathClass: 'content',
        aiCrawlerHits: 13, aiCrawlerVerifiedHits: 10, searchEngineCrawlerHits: null, aiUserFetchHits: 4,
        aiReferralArrivals: 6, aiReferralOrganicArrivals: 6, aiReferralPaidArrivals: 0, aiReferralUnknownArrivals: 0,
        redirectHops: { aiCrawler: 2, searchEngineCrawler: null, aiUserFetch: 1, aiReferral: 2 },
        citedAnswers: { nonBrand: 2, branded: 1, unclassified: 0 }, citedHosts: ['acme.example'],
      },
      {
        path: '/blog/:id/launch', pathClass: 'content',
        aiCrawlerHits: 2, aiCrawlerVerifiedHits: 2, searchEngineCrawlerHits: null, aiUserFetchHits: 0, ...noArrivals,
        redirectHops: { aiCrawler: 0, searchEngineCrawler: null, aiUserFetch: 0, aiReferral: 0 },
        citedAnswers: { nonBrand: 0, branded: 1, unclassified: 0 }, citedHosts: ['acme.dev'],
      },
    ])
    expect(chatgpt.traffic).toMatchObject({
      aiCrawlerHits: 15, aiCrawlerVerifiedHits: 12, searchEngineCrawlerHits: null, aiUserFetchHits: 4,
      aiReferralArrivals: 6, aiReferralOrganicArrivals: 6, aiReferralPaidArrivals: 0, aiReferralUnknownArrivals: 0,
      redirectHops: { aiCrawler: 2, searchEngineCrawler: null, aiUserFetch: 1, aiReferral: 2 },
      // The source counted referrals the older way before 10-03, but OpenAI's all came later;
      // only browser agents' fetches were counted another way, and OpenAI runs none.
      aiReferralCountingChangedAt: null, aiUserFetchCountingChangedAt: null,
    })
    // Only the sweeps that hold a ChatGPT answer: the second holds none.
    expect(chatgpt.citations).toMatchObject({
      latestRun: { id: third, createdAt: '2026-10-04T12:00:00.000Z' }, runCount: 2, sweepsWithPages: 2,
      answers: { nonBrand: 2, branded: 1, unclassified: 0 },
    })

    // Gemini: Google's rows, Googlebot still a search engine, and gemini's answers in both sweeps.
    const gemini = await readBody(`${WINDOW}&engine=gemini`)
    expect(gemini.scope.engine).toEqual({ label: 'Gemini', operator: 'Google', sweepProviders: ['gemini', 'cloro:gemini', 'dataforseo:gemini'] })
    expect(gemini.pages).toEqual([
      {
        path: '/pricing', pathClass: 'content',
        aiCrawlerHits: 4, aiCrawlerVerifiedHits: 4, searchEngineCrawlerHits: 7, aiUserFetchHits: 3,
        aiReferralArrivals: 3, aiReferralOrganicArrivals: 3, aiReferralPaidArrivals: 0, aiReferralUnknownArrivals: 0,
        redirectHops: { aiCrawler: 0, searchEngineCrawler: 1, aiUserFetch: 0, aiReferral: 0 },
        citedAnswers: { nonBrand: 2, branded: 0, unclassified: 0 }, citedHosts: ['acme.example'],
      },
    ])
    // Google's referral and Google-Agent hours all came after the source's markers, so neither note applies.
    expect(gemini.traffic).toMatchObject({ aiReferralCountingChangedAt: null, aiUserFetchCountingChangedAt: null })
    expect(gemini.citations).toMatchObject({ latestRun: { id: second }, runCount: 2, sweepsWithPages: 2, answers: { nonBrand: 2, branded: 0, unclassified: 0 } })

    // Every referrer rule names one engine's operator, and every provider here but cloro:aimode
    // answers as one engine: the engines' arrivals add up to the unfiltered read's, and so do
    // their cited answers, less the AI Mode answer.
    const engines = await Promise.all(aiReferralEngineSchema.options.map((engine) => readBody(`${WINDOW}&engine=${engine}`)))
    const sum = (figure: (body: TrafficPagesResponse) => number | null) => engines.reduce((total, body) => total + (figure(body) ?? 0), 0)
    expect([sum((body) => body.traffic.aiReferralArrivals), sum((body) => body.traffic.redirectHops.aiReferral)]).toEqual([11, 2])
    expect([sum((body) => body.citations.answers.nonBrand), sum((body) => body.citations.answers.branded)]).toEqual([6, 1])
  })

  it('leaves a half null, never 0, where nothing stands for the engine', async () => {
    seedEngines()
    // A signature-only browser can have history on an archived Worker. A
    // Cloud Run log in the same project cannot identify that browser.
    db.insert(trafficSources).values({
      id: 'signed', projectId, sourceType: 'cloudflare', displayName: 'Worker', status: 'paused', createdAt: WRITTEN, updatedAt: WRITTEN,
    }).run()
    async function grok(sourceId?: string) {
      const scope = sourceId ? `&sourceId=${sourceId}` : ''
      return (await readBody(`${WINDOW}&engine=grok${scope}`)).traffic.aiUserFetchHits
    }
    expect(await grok()).toBeNull()
    // A lifetime first report alone cannot establish the current coverage period.
    db.update(trafficSources).set({
      status: 'connected', createdAt: SINCE, lastSyncedAt: hour(5), lastWorkerVersion: '1.2.0+page-views', webBotAuthFirstReportedAt: SINCE,
    }).where(eq(trafficSources.id, 'signed')).run()
    crawler('/shop', 'xai-grok-bot', 3, { operator: 'xAI', sourceId: 'signed' })
    crawler('/pricing', 'xai-grok-bot', 1, { operator: 'xAI', sourceId: 'signed', tsHour: hour(5) })
    const unknown = await readBody(`${WINDOW}&engine=grok&limit=1`)
    expect(unknown.traffic.aiUserFetchHits).toBeNull()
    expect(unknown.nextCursor).not.toBeNull()
    db.update(trafficSources).set({
      webBotAuthCoverageStartedAt: hour(4, 5), lastSyncedAt: '2026-10-04T05:01:00.000Z',
    }).where(eq(trafficSources.id, 'signed')).run()
    // A minute inside a month establishes neither empty fetches nor empty hops.
    const month = await readBody(`since=${SINCE}&until=2026-10-30&engine=grok`)
    expect(month.traffic.aiUserFetchHits).toBeNull()
    expect(month.traffic).toMatchObject({ webBotAuthCoverage: 'partial', aiCrawlerHits: 4, redirectHops: { aiUserFetch: null } })
    expect(month.pages.map(page => [page.aiUserFetchHits, page.redirectHops.aiUserFetch])).toEqual([[null, null], [null, null]])
    const changed = await read(`engine=grok&limit=1&cursor=${encodeURIComponent(unknown.nextCursor!)}`)
    expect(changed.statusCode).toBe(400)
    expect(changed.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', details: { reason: 'evidence-changed' } } })
    // The last hour requested ends exactly at the first report. Ordinary
    // crawler counts stay measured even when signature-only fetches do not.
    const earlier = `since=${SINCE}&until=${hour(4, 4)}&engine=grok&sourceId=signed`
    const before = await readBody(earlier)
    const unmeasured = { aiCrawlerHits: 3, aiUserFetchHits: null, redirectHops: { aiUserFetch: null } }
    expect(before.traffic).toMatchObject({ ...unmeasured, webBotAuthCoverage: 'unmeasured' })
    expect(before.pages).toMatchObject([{ path: '/shop', ...unmeasured }])
    // Even a millisecond of missing coverage rules out a zero. Move the
    // report back to the exact start while holding the delivery end fixed.
    const reportAt = (at: string) => db.update(trafficSources).set({
      webBotAuthCoverageStartedAt: at, lastSyncedAt: hour(8, 1),
    }).where(eq(trafficSources.id, 'signed')).run()
    reportAt('2026-10-01T00:00:00.001Z')
    expect(await grok()).toBeNull()
    reportAt(SINCE)
    const covered = await readBody(`${WINDOW}&engine=grok&sourceId=signed`)
    expect(covered.traffic).toMatchObject({ webBotAuthCoverage: 'full', aiUserFetchHits: 0, redirectHops: { aiUserFetch: 0 } })
    expect(covered.pages.map(page => [page.aiUserFetchHits, page.redirectHops.aiUserFetch])).toEqual([[0, 0], [0, 0]])
    // Today is still open: delivery through 00:00 UTC today is enough.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-10-07T17:16:00.000Z'))
      const deliveredAt = (at: string) => db.update(trafficSources).set({ lastSyncedAt: at }).where(eq(trafficSources.id, 'signed')).run()
      deliveredAt('2026-10-06T23:59:59.999Z')
      expect(await grok()).toBeNull()
      deliveredAt(hour(7, 0))
      expect(await grok()).toBe(0)
      // A window inside today still needs a delivery inside it.
      const today = async () => (await readBody(`since=${hour(7, 10)}&engine=grok`)).traffic.aiUserFetchHits
      expect(await today()).toBeNull()
      deliveredAt(hour(7, 11))
      expect(await today()).toBe(0)
    } finally { vi.useRealTimers() }
    db.update(trafficSources).set({ lastWorkerVersion: '1.1.0+page-views' }).where(eq(trafficSources.id, 'signed')).run()
    expect((await readBody(`${WINDOW}&engine=grok`)).traffic).toMatchObject({ webBotAuthCoverage: 'unmeasured', aiUserFetchHits: null })
    db.update(trafficSources).set({ status: 'archived', lastWorkerVersion: '1.2.0' }).where(eq(trafficSources.id, 'signed')).run()
    expect(await grok()).toBeNull()
    // A delayed event proves its own count, not zeros on other paths or hops.
    userFetch('/delayed', 2, 200, hour(3), 'signed', { botId: 'xai-grok-browser', operator: 'xAI' })
    const delayed = await readBody(earlier)
    expect(delayed.traffic).toMatchObject({ aiUserFetchHits: 2, redirectHops: { aiUserFetch: null } })
    expect(delayed.pages.find(row => row.path === '/shop')).toMatchObject(unmeasured)
    expect((await readBody(`${earlier}&path=/shop`)).traffic).toMatchObject(unmeasured)
    expect(await grok()).toBe(2)
    expect(await grok('edge')).toBeNull()

    // A reset advanced lastSyncedAt into the window but the last actual pull
    // was before it. Only a new pull can establish a measured zero.
    db.insert(trafficSources).values({
      id: 'queue', projectId, sourceType: 'cloudflare', displayName: 'Worker queue', status: 'connected',
      configJson: { deliveryMode: 'queue-pull', queueId: 'queue-1' }, lastWorkerVersion: '1.2.0',
      createdAt: '2026-09-01T00:00:00.000Z', updatedAt: hour(5), lastSyncedAt: hour(5),
      webBotAuthCoverageStartedAt: '2026-09-30T22:00:00.000Z',
      queueBacklogCount: 0, queueBacklogObservedAt: '2026-09-30T23:00:00.000Z',
    }).run()
    expect(await grok('queue')).toBeNull()
    // A pull at the end of the window can still leave half an hour pending.
    db.update(trafficSources).set({ lastSyncedAt: hour(8, 1), queueBacklogObservedAt: hour(8, 1) }).where(eq(trafficSources.id, 'queue')).run()
    expect((await readBody(`${WINDOW}&engine=grok&sourceId=queue`)).traffic).toMatchObject({ webBotAuthCoverage: 'partial', aiUserFetchHits: null })
    const drained = '2026-10-08T01:30:00.000Z'
    db.update(trafficSources).set({ lastSyncedAt: drained, queueBacklogObservedAt: drained }).where(eq(trafficSources.id, 'queue')).run()
    expect(await grok('queue')).toBe(0)

    // A Microsoft row of a kind no rule gives Microsoft now (an AI crawler an older rule knew):
    // AI crawling is not measured for Copilot, so it adds no row and no figure.
    crawler('/legacy', 'microsoft-retired-bot', 4, { operator: 'Microsoft' })
    crawler('/legacy-search', 'googlebot', 4, { operator: 'OpenAI' })
    userFetch('/legacy-fetch', 5, 200, hour(3), 'edge', { botId: 'microsoft-retired-fetch', operator: 'Microsoft' })
    referral('/legacy-referral', 7, 200, hour(4), 'edge', { paid: 0, organic: 7 }, { product: 'DeepSeek', operator: 'DeepSeek', sourceDomain: 'chat.deepseek.com' })
    const chatgpt = await readBody(`${WINDOW}&engine=chatgpt`)
    expect(chatgpt.traffic).toMatchObject({ aiCrawlerHits: 15, searchEngineCrawlerHits: null })
    expect(chatgpt.pages.map(row => row.path)).toEqual(['/pricing', '/blog/:id/launch'])
    // Copilot: Bingbot and Copilot's referrals are Microsoft's, but no sweep provider answers as Copilot.
    const copilot = await readBody(`${WINDOW}&engine=copilot`)
    expect(copilot.scope.engine).toEqual({ label: 'Copilot', operator: 'Microsoft', sweepProviders: [] })
    expect(copilot.pages).toEqual([{
      path: '/pricing', pathClass: 'content',
      aiCrawlerHits: null, aiCrawlerVerifiedHits: null, searchEngineCrawlerHits: 5, aiUserFetchHits: null,
      aiReferralArrivals: 2, aiReferralOrganicArrivals: 2, aiReferralPaidArrivals: 0, aiReferralUnknownArrivals: 0,
      redirectHops: { aiCrawler: null, searchEngineCrawler: 0, aiUserFetch: null, aiReferral: 0 },
      citedAnswers: null, citedHosts: [],
    }])
    expect(copilot.citations).toMatchObject({ latestRun: null, runCount: 0, sweepsWithPages: 0, answers: { nonBrand: 0, branded: 0, unclassified: 0 } })

    // DeepSeek runs one crawler and sends no referral the rules know: its crawling is a measured 0
    // here, every other figure is not measured, and with no cited answer there is no row.
    const deepseek = await readBody(`${WINDOW}&engine=deepseek`)
    expect(deepseek.scope.engine).toEqual({ label: 'DeepSeek', operator: 'DeepSeek', sweepProviders: [] })
    // Neither counting note applies: DeepSeek has no figure an older rule counted.
    expect(deepseek.traffic).toMatchObject({
      aiCrawlerHits: 0, aiCrawlerVerifiedHits: 0, searchEngineCrawlerHits: null, aiUserFetchHits: null,
      aiReferralArrivals: null, aiReferralOrganicArrivals: null, aiReferralPaidArrivals: null, aiReferralUnknownArrivals: null,
      redirectHops: { aiCrawler: 0, searchEngineCrawler: null, aiUserFetch: null, aiReferral: null },
      aiReferralCountingChangedAt: null, aiUserFetchCountingChangedAt: null,
    })
    expect([deepseek.total, deepseek.pages]).toEqual([0, []])
  })

  it('counts the answers of both Meta AI routes under meta-ai: muse and cloro:meta-ai', async () => {
    const run = sweep('2026-10-02T12:00:00.000Z')
    // cloro's Meta AI route returns the answer meta.ai shows a visitor; Muse answers through the Meta Model API.
    answer(run, NON_BRAND, 'cloro:meta-ai', ['https://acme.example/pricing'])
    answer(run, NON_BRAND_2, 'muse', ['https://acme.example/home'])
    const cited = (body: TrafficPagesResponse) => body.pages.map((row) => [row.path, row.citedAnswers]).sort()
    const both = [['/home', { nonBrand: 1, branded: 0, unclassified: 0 }], ['/pricing', { nonBrand: 1, branded: 0, unclassified: 0 }]]

    expect(cited(await readBody(WINDOW))).toEqual(both)
    const metaAi = await readBody(`${WINDOW}&engine=meta-ai`)
    expect(metaAi.scope.engine).toEqual({ label: 'Meta AI', operator: 'Meta', sweepProviders: ['muse', 'cloro:meta-ai'] })
    expect(cited(metaAi)).toEqual(both)
    expect(metaAi.citations).toMatchObject({ runCount: 1, answers: { nonBrand: 2, branded: 0, unclassified: 0 } })
  })

  it('binds the engine into the cursor, and refuses an engine it does not know', async () => {
    seedEngines()
    const first = await readBody(`${WINDOW}&engine=chatgpt&limit=1`)
    expect(first.pages.map((row) => row.path)).toEqual(['/pricing'])
    const cursor = encodeURIComponent(first.nextCursor!)
    expect((await readBody(`engine=chatgpt&limit=1&cursor=${cursor}`)).pages.map((row) => row.path)).toEqual(['/blog/:id/launch'])
    // Another engine, or none, is another read.
    const unfiltered = encodeURIComponent((await readBody(`${WINDOW}&limit=1`)).nextCursor!)
    for (const query of [`limit=1&cursor=${cursor}`, `engine=gemini&limit=1&cursor=${cursor}`, `engine=chatgpt&limit=1&cursor=${unfiltered}`]) {
      const response = await read(query)
      expect(response.statusCode, query).toBe(400)
      expect(response.json(), query).toMatchObject({
        error: { code: 'VALIDATION_ERROR', message: '"cursor" belongs to a read with different filters. Pass the nextCursor of the previous page with the same filters.' },
      })
    }

    for (const engine of ['bing', 'ChatGPT', 'openai']) {
      const response = await read(`${WINDOW}&engine=${engine}`)
      expect(response.statusCode, engine).toBe(400)
      expect(response.json(), engine).toMatchObject({
        error: { code: 'VALIDATION_ERROR', message: '"engine" must be one of: chatgpt, perplexity, gemini, claude, copilot, grok, deepseek, meta-ai, phind, you-com' },
      })
    }
  })

  it('continues a cursor issued before the engine filter existed', async () => {
    crawler('/a', 'openai-gptbot', 3)
    crawler('/b', 'openai-gptbot', 2)
    // Captured from #1702 at 8b94bd888 with these two rows and no sweeps.
    const released = 'eyJ2IjoxLCJ3IjpbIjIwMjYtMTAtMDFUMDA6MDA6MDAuMDAwWiIsIjIwMjYtMTAtMDhUMDE6MDA6MDAuMDAwWiJdLCJlIjoiNDhjY2M1Y2U2NGI0NThmYSIsImMiOiJleUoySWpveExDSnZabVp6WlhRaU9qRXNJbU5vWldOcklqb2lOakEwT0RVNU16ZG1ZMll4TldFMlpDSjkifQ'
    const second = await readBody(`limit=1&cursor=${released}`)
    expect(second.pages.map(row => row.path)).toEqual(['/b'])
    expect(second.nextCursor).toBeNull()
  })

  it('says from which hour a source that stopped syncing leaves the figures partial', async () => {
    // edge was read through Oct 7; vercel stopped syncing on Oct 2 at 13:20.
    db.insert(trafficSources).values({
      id: 'vercel', projectId, sourceType: 'vercel', displayName: 'Vercel', status: 'connected',
      lastSyncedAt: '2026-10-02T13:20:00.000Z', createdAt: WRITTEN, updatedAt: WRITTEN,
    }).run()
    crawler('/pricing', 'openai-gptbot', 3)
    const traffic = async (query: string) => (await readBody(query)).traffic

    // Hits after 13:00 that day can be missing vercel's share: not measured zeros.
    expect(await traffic(WINDOW)).toMatchObject({
      recordedThrough: '2026-10-07T00:00:00.000Z', allSourcesRecordedThrough: '2026-10-02T13:20:00.000Z', partialFrom: '2026-10-02T13:00:00.000Z',
    })
    // One source selected: its own sync, here before the hour holding until.
    expect(await traffic(`${WINDOW}&sourceId=edge`)).toMatchObject({
      allSourcesRecordedThrough: '2026-10-07T00:00:00.000Z', partialFrom: '2026-10-07T00:00:00.000Z',
    })
    // A window that every source has read through is whole.
    expect(await traffic('since=2026-10-01&until=2026-10-01')).toMatchObject({ partialFrom: null })
    // A source that stopped before the window leaves all of it partial.
    db.update(trafficSources).set({ lastSyncedAt: '2026-09-20T00:00:00.000Z' }).where(eq(trafficSources.id, 'vercel')).run()
    expect(await traffic(WINDOW)).toMatchObject({ allSourcesRecordedThrough: '2026-09-20T00:00:00.000Z', partialFrom: SINCE })
    // A paused source is not expected to report, so it holds nothing back.
    db.update(trafficSources).set({ status: 'paused' }).where(eq(trafficSources.id, 'vercel')).run()
    expect(await traffic(WINDOW)).toMatchObject({ allSourcesRecordedThrough: '2026-10-07T00:00:00.000Z', partialFrom: '2026-10-07T00:00:00.000Z' })
  })

  it('leaves the window partial from where a selected source that never synced should have started reading', async () => {
    // edge was read through Oct 7, 23:30. A WordPress site, which has no sync
    // point until its first sync, was connected Sep 1 and its syncs have failed ever since.
    db.update(trafficSources).set({ lastSyncedAt: '2026-10-07T23:30:00.000Z' }).where(eq(trafficSources.id, 'edge')).run()
    db.insert(trafficSources).values({
      id: 'wp', projectId, sourceType: 'wordpress', displayName: 'WordPress', status: 'error',
      lastSyncedAt: null, createdAt: '2026-09-01T00:00:00.000Z', updatedAt: WRITTEN,
    }).run()
    crawler('/pricing', 'openai-gptbot', 3)
    const DAYS = 'since=2026-10-01&until=2026-10-07'
    const traffic = async (query: string) => {
      const body = await readBody(query)
      return [body.traffic.recordedThrough, body.traffic.allSourcesRecordedThrough, body.traffic.sourcesNeverSynced, body.traffic.partialFrom]
    }
    const setSource = (id: string, values: Partial<typeof trafficSources.$inferInsert>) => db.update(trafficSources).set(values).where(eq(trafficSources.id, id)).run()
    const edgeAlone = ['2026-10-07T23:30:00.000Z', '2026-10-07T23:30:00.000Z', 0, '2026-10-07T23:00:00.000Z']

    // wp has read none of the window: every hour of it can miss wp's traffic.
    expect(await traffic(DAYS)).toEqual(['2026-10-07T23:30:00.000Z', '2026-10-07T23:30:00.000Z', 1, SINCE])
    // Read alone, it has no sync point at all, and still leaves the whole window partial.
    expect(await traffic(`${DAYS}&sourceId=wp`)).toEqual([null, null, 1, SINCE])
    // Neither a read of edge alone nor a paused wp waits on wp.
    expect(await traffic(`${DAYS}&sourceId=edge`)).toEqual(edgeAlone)
    setSource('wp', { status: 'paused' })
    expect(await traffic(DAYS)).toEqual(edgeAlone)
    // Picked by sourceId, a paused or archived wp is the whole selection, and it still has read nothing.
    expect(await traffic(`${DAYS}&sourceId=wp`)).toEqual([null, null, 1, SINCE])
    setSource('wp', { status: 'archived' })
    expect(await traffic(DAYS)).toEqual(edgeAlone)
    expect(await traffic(`${DAYS}&sourceId=wp`)).toEqual([null, null, 1, SINCE])
    setSource('wp', { status: 'paused' })

    // A Cloud Run source that collects only from its connection (startFromNow)
    // reads nothing before it: connected Oct 5 10:20, it has not synced yet.
    db.insert(trafficSources).values({
      id: 'run', projectId, sourceType: 'cloud-run', displayName: 'Cloud Run, new service', status: 'connected',
      lastSyncedAt: null, configJson: { startFromNow: true }, createdAt: '2026-10-05T10:20:00.000Z', updatedAt: WRITTEN,
    }).run()
    expect(await traffic(DAYS)).toEqual(['2026-10-07T23:30:00.000Z', '2026-10-07T23:30:00.000Z', 1, '2026-10-05T10:00:00.000Z'])
    // Connected after the window, it should have read none of it: edge alone leaves its last hour partial.
    setSource('run', { createdAt: '2026-10-09T00:00:00.000Z' })
    expect(await traffic(DAYS)).toEqual(edgeAlone)
    // Once it syncs past the window, edge's sync alone leaves the last hour partial.
    setSource('run', { createdAt: '2026-10-05T10:20:00.000Z', lastSyncedAt: '2026-10-08T01:00:00.000Z' })
    expect(await traffic(DAYS)).toEqual(['2026-10-08T01:00:00.000Z', '2026-10-07T23:30:00.000Z', 0, '2026-10-07T23:00:00.000Z'])
  })

  it('does not wait on a Worker that pushes its events as they happen, which never syncs', async () => {
    db.update(trafficSources).set({ lastSyncedAt: '2026-10-07T23:30:00.000Z' }).where(eq(trafficSources.id, 'edge')).run()
    db.insert(trafficSources).values({
      id: 'worker', projectId, sourceType: 'cloudflare', displayName: 'Worker', status: 'connected',
      lastSyncedAt: null, configJson: { deliveryMode: 'direct-push' }, createdAt: '2026-09-01T00:00:00.000Z', updatedAt: WRITTEN,
    }).run()
    crawler('/pricing', 'openai-gptbot', 3)
    expect((await readBody('since=2026-10-01&until=2026-10-07')).traffic).toMatchObject({ sourcesNeverSynced: 0, partialFrom: '2026-10-07T23:00:00.000Z' })
  })

  it('says when each source began counting arrivals and user fetches the current way', async () => {
    db.insert(trafficSources).values({
      id: 'vercel', projectId, sourceType: 'vercel', displayName: 'Vercel', status: 'connected',
      lastSyncedAt: '2026-10-07T00:00:00.000Z', aiUserFetchOlderCountUntil: '2026-10-04T06:00:00.000Z', createdAt: WRITTEN, updatedAt: WRITTEN,
    }).run()
    db.update(trafficSources).set({ aiReferralOlderCountUntil: '2026-10-03T00:00:00.000Z', aiUserFetchOlderCountUntil: '2026-10-02T00:00:00.000Z' })
      .where(eq(trafficSources.id, 'edge')).run()
    const changedAt = async (query: string) => {
      const { aiReferralCountingChangedAt, aiUserFetchCountingChangedAt } = (await readBody(query)).traffic
      return { aiReferralCountingChangedAt, aiUserFetchCountingChangedAt }
    }
    // Project-wide, the latest change of any source: hours before it hold some older counts.
    expect(await changedAt(WINDOW)).toEqual({ aiReferralCountingChangedAt: '2026-10-03T00:00:00.000Z', aiUserFetchCountingChangedAt: '2026-10-04T06:00:00.000Z' })
    expect(await changedAt(`${WINDOW}&sourceId=edge`)).toEqual({ aiReferralCountingChangedAt: '2026-10-03T00:00:00.000Z', aiUserFetchCountingChangedAt: '2026-10-02T00:00:00.000Z' })
    expect(await changedAt(`${WINDOW}&sourceId=vercel`)).toEqual({ aiReferralCountingChangedAt: null, aiUserFetchCountingChangedAt: '2026-10-04T06:00:00.000Z' })

    // Under an engine, each source's marker covers every operator at once, so a note reads the
    // end of the operator's own last hour before the source's marker: its referrals, and its
    // browser agents' fetches, counted or judged likely fake.
    const googleAgent = { botId: 'google-agent', operator: 'Google' }
    const gemini = { product: 'Gemini', operator: 'Google', sourceDomain: 'gemini.google.com' }
    userFetch('/pricing', 2, 200, hour(1), 'edge', googleAgent)
    db.insert(aiUserFetchLikelyFakeHourly).values({
      projectId, sourceId: 'vercel', tsHour: hour(4, 3), botId: 'google-agent', operator: 'Google',
      reason: AgentTrustReasons['scanner-burst'], hits: 9, createdAt: WRITTEN, updatedAt: WRITTEN,
    }).run()
    // Not old counts: a fetcher that is no browser agent, and the hour that starts at the marker.
    userFetch('/pricing', 1, 200, hour(4, 5), 'vercel', { botId: 'google-gemini-notebook', operator: 'Google' })
    userFetch('/pricing', 1, 200, hour(4, 6), 'vercel', googleAgent)
    userFetch('/pricing', 1, 200, hour(4, 5), 'vercel', { botId: 'claude-agent', operator: 'Anthropic' })
    // Before vercel's marker, after edge's own: counted the current way.
    userFetch('/pricing', 1, 200, hour(3), 'edge', { botId: 'claude-agent', operator: 'Anthropic' })
    referral('/pricing', 3, 200, hour(2), 'edge', { paid: 0, organic: 3 }, gemini)
    referral('/pricing', 4, 200, hour(4), 'edge')
    // vercel has no referral marker, so its referrals were all counted the current way.
    referral('/pricing', 5, 200, hour(2), 'vercel')
    expect(await changedAt(WINDOW)).toEqual({ aiReferralCountingChangedAt: '2026-10-03T00:00:00.000Z', aiUserFetchCountingChangedAt: '2026-10-04T06:00:00.000Z' })
    expect(await changedAt(`${WINDOW}&engine=gemini`)).toEqual({ aiReferralCountingChangedAt: '2026-10-02T06:00:00.000Z', aiUserFetchCountingChangedAt: '2026-10-04T04:00:00.000Z' })
    expect(await changedAt(`${WINDOW}&engine=gemini&sourceId=edge`)).toEqual({ aiReferralCountingChangedAt: '2026-10-02T06:00:00.000Z', aiUserFetchCountingChangedAt: '2026-10-01T06:00:00.000Z' })
    expect(await changedAt(`${WINDOW}&engine=gemini&sourceId=vercel`)).toEqual({ aiReferralCountingChangedAt: null, aiUserFetchCountingChangedAt: '2026-10-04T04:00:00.000Z' })
    expect(await changedAt(`${WINDOW}&engine=claude`)).toEqual({ aiReferralCountingChangedAt: null, aiUserFetchCountingChangedAt: '2026-10-04T06:00:00.000Z' })
    expect(await changedAt(`${WINDOW}&engine=claude&sourceId=edge`)).toEqual({ aiReferralCountingChangedAt: null, aiUserFetchCountingChangedAt: null })
    expect(await changedAt(`${WINDOW}&engine=chatgpt`)).toEqual({ aiReferralCountingChangedAt: null, aiUserFetchCountingChangedAt: null })
  })

  it('counts every classic search-engine crawler apart from AI crawling', async () => {
    // Powers of two, so the sum names exactly the bots counted.
    for (const [botId, hits] of [['googlebot', 1], ['bingbot', 2], ['duckduckbot', 4], ['yandexbot', 8], ['baiduspider', 16]] as const) {
      crawler('/pricing', botId, hits)
    }
    crawler('/pricing', 'openai-gptbot', 32)
    const body = await readBody(WINDOW)
    expect(body.traffic).toMatchObject({ aiCrawlerHits: 32, searchEngineCrawlerHits: 31 })
    expect(body.pages).toEqual([expect.objectContaining({ path: '/pricing', aiCrawlerHits: 32, searchEngineCrawlerHits: 31 })])
  })

  it('joins one page however its path is percent-encoded, in the filter too', async () => {
    crawler('/caf%C3%A9', 'openai-gptbot', 3)
    crawler('/caf%c3%a9/', 'anthropic-claudebot', 2)
    // Two links to the page, one raw and one with lower-case escapes: one credit.
    answer(sweep('2026-10-02T12:00:00.000Z'), NON_BRAND, 'gemini', ['https://acme.example/café', 'https://acme.example/caf%c3%a9?ref=x'])

    const body = await readBody(`${WINDOW}&path=${encodeURIComponent('/café')}`)
    expect(body.filters.path).toBe('/caf%C3%A9')
    expect(body.pages.map((row) => [row.path, row.aiCrawlerHits, row.citedAnswers?.nonBrand])).toEqual([['/caf%C3%A9', 5, 1]])
  })

  it('joins one page however its path escapes characters a link may carry raw', async () => {
    // Logs keep a request's path as the client sent it: a browser sends ~ and ' raw,
    // a tool that escapes every symbol does not.
    crawler('/~team', 'openai-gptbot', 3)
    crawler('/%7Eteam', 'anthropic-claudebot', 2)
    crawler("/what's-new", 'openai-gptbot', 4)
    answer(sweep('2026-10-02T12:00:00.000Z'), NON_BRAND, 'gemini', ['https://acme.example/%7eteam/', 'https://acme.example/what%27s-new'])

    const body = await readBody(WINDOW)
    expect(body.pages.map((row) => [row.path, row.aiCrawlerHits, row.citedAnswers?.nonBrand])).toEqual([
      ['/~team', 5, 1],
      ["/what's-new", 4, 1],
    ])
    expect((await readBody(`${WINDOW}&path=%2F%257Eteam`)).filters.path).toBe('/~team')
  })

  it('keeps hits whose page was never recorded as their own row, joined to no cited page', async () => {
    crawler(UNRECORDED_TRAFFIC_PATH, 'openai-gptbot', 6)
    crawler('/pricing', 'openai-gptbot', 1)
    answer(sweep('2026-10-02T12:00:00.000Z'), NON_BRAND, 'gemini', ['https://acme.example/pricing'])

    const body = await readBody(WINDOW)
    expect(body.pages.map((row) => [row.path, row.pathClass, row.aiCrawlerHits, row.citedAnswers?.nonBrand])).toEqual([
      ['/pricing', 'content', 1, 1],
      [UNRECORDED_TRAFFIC_PATH, 'other', 6, 0],
    ])
    expect(body.traffic.aiCrawlerHits).toBe(7)
    // "/" is every page, and an unrecorded path is no page.
    expect((await readBody(`${WINDOW}&path=/`)).pages.map((row) => row.path)).toEqual(['/pricing'])
  })

  it('reads a window with nothing stored as unmeasured, not as zero traffic', async () => {
    const body = await readBody(WINDOW)
    expect(body).toMatchObject({ total: 0, returned: 0, truncated: false, nextCursor: null, pages: [] })
    expect(body.traffic.coverageStart).toBeNull()
    expect(body.citations).toMatchObject({ latestRun: null, runCount: 0, answers: { nonBrand: 0, branded: 0, unclassified: 0 } })
    expect(body.scope.queryClassBasis).toBe('brand-names')
  })

  it('gives a row no cited figure when no answer in the window had its pages captured', async () => {
    crawler('/pricing', 'openai-gptbot', 2)
    // No sweep in the window: no page's citations were measured.
    expect((await readBody(WINDOW)).pages.map((row) => [row.path, row.citedAnswers])).toEqual([['/pricing', null]])

    // A sweep whose answers predate page capture, or come from an engine that returns no sources.
    const run = sweep('2026-10-02T12:00:00.000Z')
    answer(run, NON_BRAND, 'gemini', ['https://acme.example/pricing'], { captureStatus: null })
    answer(run, NON_BRAND, 'local', ['https://acme.example/pricing'])
    const unmeasured = await readBody(WINDOW)
    expect(unmeasured.citations).toMatchObject({ runCount: 1, sweepsWithPages: 0, answersPagesNotCaptured: 1 })
    expect(unmeasured.pages.map((row) => row.citedAnswers)).toEqual([null])

    // One answer with captured pages, citing another site: every row is measured, at 0.
    answer(run, NON_BRAND, 'openai', ['https://competitor.example/crm'])
    expect((await readBody(WINDOW)).pages.map((row) => row.citedAnswers)).toEqual([{ nonBrand: 0, branded: 0, unclassified: 0 }])
  })

  it('counts every answer as unclassified, with no class figure, when the project has no brand name or site', async () => {
    // Any own domain is a brand name, so only a project without one cannot classify.
    db.update(projects).set({ displayName: '', canonicalDomain: '', ownedDomains: [] }).run()
    crawler('/pricing', 'openai-gptbot', 2)
    const run = sweep('2026-10-02T12:00:00.000Z')
    answer(run, NON_BRAND, 'gemini', ['https://acme.example/pricing'])
    answer(run, BRANDED, 'openai', ['https://acme.example/pricing'])
    const body = await readBody(WINDOW)
    expect(body.scope.queryClassBasis).toBe('unavailable')
    // No own site, so no link joins a page; the answers still count, apart.
    expect(body.pages).toEqual([expect.objectContaining({
      path: '/pricing', aiCrawlerHits: 2, citedAnswers: { nonBrand: null, branded: null, unclassified: 0 }, citedHosts: [],
    })])
    expect(body.citations.answers).toEqual({ nonBrand: null, branded: null, unclassified: 2 })
  })

  it('ranks pages by unclassified cited answers when the project cannot classify', async () => {
    publishV1PlanSweep([NON_BRAND, BRANDED])
    // The project then lost its brand name and sites: nothing classes an answer, but
    // the plan's sweep still joins on the site the plan froze.
    db.update(projects).set({ displayName: '', canonicalDomain: '', ownedDomains: [] }).run()
    referral('/locations/lakeside', 5)
    crawler('/locations/lakeside', 'openai-gptbot', 9)
    const ranked = async (sort: string) => (await readBody(`${WINDOW}&sort=${sort}`)).pages.map((row) => [row.path, row.citedAnswers?.unclassified])
    const cited = await readBody(WINDOW)
    expect(cited.scope.queryClassBasis).toBe('unavailable')
    // Cited answers lead even unclassified, ahead of the arrivals and crawler hits of a page no answer cites.
    expect(await ranked('cited')).toEqual([['/locations/harbor', 2], ['/locations/lakeside', 0]])
    expect(await ranked('arrivals')).toEqual([['/locations/lakeside', 0], ['/locations/harbor', 2]])
  })

  it('pages with a cursor that keeps the first page\'s window and filters', async () => {
    seedSite()
    const all = (await readBody(WINDOW)).pages.map((row) => row.path)
    const first = await readBody(`${WINDOW}&limit=3`)
    expect(first).toMatchObject({ total: 4, returned: 3, truncated: true })
    const cursor = encodeURIComponent(first.nextCursor!)
    // since and until may be left out: the cursor carries them.
    const second = await readBody(`limit=3&cursor=${cursor}`)
    expect(second.window).toEqual(first.window)
    expect(second).toMatchObject({ total: 4, returned: 1, truncated: false, nextCursor: null })
    expect([...first.pages, ...second.pages].map((row) => row.path)).toEqual(all)

    const otherSort = await read(`${WINDOW}&sort=crawls&cursor=${cursor}`)
    expect(otherSort.statusCode).toBe(400)
    expect(otherSort.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    // A bound that names other hours than the cursor's window is refused, the
    // response's own exclusive window.until among them; one naming the same hours is not.
    for (const bounds of ['since=2026-10-02T00:00:00.000Z', 'until=2026-10-09T00:00:00.000Z', `until=${first.window.until}`]) {
      const refused = await read(`${bounds}&cursor=${cursor}`)
      expect(refused.statusCode, bounds).toBe(400)
      expect(refused.json().error, bounds).toMatchObject({
        code: 'VALIDATION_ERROR', message: '"cursor" keeps the first page\'s window. Leave "since" and "until" out, or repeat the first page\'s values.',
      })
    }
    for (const bounds of [WINDOW, 'until=2026-10-08T00:30:00.000Z', 'since=2026-09-30T23:30:00.000Z']) {
      expect((await read(`${bounds}&cursor=${cursor}`)).statusCode, bounds).toBe(200)
    }
  })

  it('refuses a cursor issued for other filters, even filters that select the same rows', async () => {
    for (const path of ['/a', '/b', '/c']) crawler(path, 'openai-gptbot', 1)
    answer(sweep('2026-10-02T12:00:00.000Z'), NON_BRAND, 'gemini', ['https://acme.example/a'])
    const unfiltered = await readBody(`${WINDOW}&limit=2`)
    const rows = (body: TrafficPagesResponse) => body.pages.map((row) => [row.path, row.aiCrawlerHits, row.citedAnswers, row.citedHosts])
    // Each selects the rows no filter selects, in the same order, so only the cursor's filter check tells them apart.
    for (const filter of ['sourceId=edge', 'domain=acme.example', 'path=%2F', 'pathClass=content', 'sort=crawls']) {
      const filtered = await readBody(`${WINDOW}&limit=2&${filter}`)
      expect(rows(filtered), filter).toEqual(rows(unfiltered))
      const refused = await read(`${WINDOW}&limit=2&${filter}&cursor=${encodeURIComponent(unfiltered.nextCursor!)}`)
      expect(refused.statusCode, filter).toBe(400)
      expect(refused.json().error, filter).toMatchObject({
        code: 'VALIDATION_ERROR', message: '"cursor" belongs to a read with different filters. Pass the nextCursor of the previous page with the same filters.',
      })
      // The cursor issued with that filter pages it.
      const next = await readBody(`${WINDOW}&limit=2&${filter}&cursor=${encodeURIComponent(filtered.nextCursor!)}`)
      expect(next.pages.map((row) => row.path), filter).toEqual(['/c'])
    }
  })

  it('refuses a cursor once the traffic or sweeps in its window changed, and only then', async () => {
    seedSite()
    const first = await readBody(`${WINDOW}&limit=2`)
    const cursor = encodeURIComponent(first.nextCursor!)
    // Hits after the window and a newer sync time change no row of this read.
    crawler('/pricing', 'openai-gptbot', 5, { tsHour: '2026-10-09T00:00:00.000Z' })
    db.update(trafficSources).set({ lastSyncedAt: '2026-10-09T01:00:00.000Z' }).run()
    expect((await read(`limit=2&cursor=${cursor}`)).statusCode).toBe(200)

    // More hits in an hour the window holds: the rows the offsets index changed.
    // Every source was read past the window, so no other window would have kept them out.
    crawler('/robots.txt', 'anthropic-claudebot', 40)
    const refused = await read(`limit=2&cursor=${cursor}`)
    expect(refused.statusCode).toBe(400)
    expect(refused.json()).toMatchObject({
      error: {
        code: 'VALIDATION_ERROR',
        message: 'The traffic, sweeps or query classing in this window, or the project\'s own sites, changed after the first page, so the offsets in "cursor" no longer match the rows. Read the first page again without "cursor".',
        details: { reason: 'evidence-changed', remediation: 'Read the first page again without "cursor".', pagingUntil: null },
      },
    })

    // So is a sweep that completed in the window after the first page.
    const again = await readBody(`${WINDOW}&limit=2`)
    answer(sweep('2026-10-05T12:00:00.000Z'), NON_BRAND, 'gemini', ['https://competitor.example/crm'])
    const late = await read(`limit=2&cursor=${encodeURIComponent(again.nextCursor!)}`)
    expect(late.statusCode).toBe(400)
    expect(late.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', details: { reason: 'evidence-changed' } } })
  })

  it('refuses a cursor once the rows would be classed another way', async () => {
    for (const path of ['/a', '/b', '/c']) crawler(path, 'openai-gptbot', 1)
    // An answer with no class under any basis, citing another site: no count moves when the basis does.
    answer(sweep('2026-10-02T12:00:00.000Z'), null, 'gemini', ['https://competitor.example/crm'])
    const first = await readBody(`${WINDOW}&limit=2`)
    expect(first.pages.map((row) => row.citedAnswers)).toEqual([{ nonBrand: 0, branded: 0, unclassified: 0 }, { nonBrand: 0, branded: 0, unclassified: 0 }])

    // Without brand names or sites, the next rows would read null classes beside page 1's zeros.
    db.update(projects).set({ displayName: '', canonicalDomain: '', ownedDomains: [] }).where(eq(projects.id, projectId)).run()
    const refused = await read(`limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`)
    expect(refused.statusCode).toBe(400)
    expect(refused.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', details: { reason: 'evidence-changed' } } })
    expect((await readBody(`${WINDOW}&limit=2`)).scope.queryClassBasis).toBe('unavailable')
  })

  it('refuses a cursor once a change to the project\'s own sites moves a cited page, and only then', async () => {
    seedSite()
    // Sorted by crawls, so a change to the cited answers moves no row's place.
    const first = await readBody(`${WINDOW}&limit=2&sort=crawls`)
    expect(first.pages.map((row) => row.path)).toEqual(['/pricing', '/robots.txt'])
    const cursor = encodeURIComponent(first.nextCursor!)
    // A site no answer cites moves no row.
    db.update(projects).set({ ownedDomains: ['acme.dev', 'acme.io'] }).where(eq(projects.id, projectId)).run()
    expect((await read(`limit=2&sort=crawls&cursor=${cursor}`)).statusCode).toBe(200)

    // Sweeps of no plan read the current sites: without acme.dev, the answer citing it credits no page.
    db.update(projects).set({ ownedDomains: [] }).where(eq(projects.id, projectId)).run()
    const refused = await read(`limit=2&sort=crawls&cursor=${cursor}`)
    expect(refused.statusCode).toBe(400)
    expect(refused.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', details: { reason: 'evidence-changed' } } })
    const launch = (await readBody(`${WINDOW}&limit=10`)).pages.find((row) => row.path === '/blog/:id/launch')
    expect(launch?.citedAnswers).toEqual({ nonBrand: 0, branded: 0, unclassified: 0 })
  })

  it('pages a window that ends before partialFrom while a slower source keeps syncing, as the refusal advises', async () => {
    // vercel was read through Oct 5 12:30; the 12:00 hour and later can still fill in.
    db.insert(trafficSources).values({
      id: 'vercel', projectId, sourceType: 'vercel', displayName: 'Vercel', status: 'connected',
      lastSyncedAt: '2026-10-05T12:30:00.000Z', createdAt: WRITTEN, updatedAt: WRITTEN,
    }).run()
    for (const path of ['/a', '/b', '/c']) crawler(path, 'openai-gptbot', 1, { tsHour: hour(3) })

    // A window that ends at the newest sync still holds hours vercel has not read.
    const newest = await readBody('since=2026-10-01&until=2026-10-07T00:00:00.000Z&limit=2')
    expect([newest.traffic.partialFrom, newest.pagingUntil]).toEqual(['2026-10-05T12:00:00.000Z', '2026-10-05T11:00:00.000Z'])
    crawler('/a', 'openai-gptbot', 5, { tsHour: '2026-10-06T08:00:00.000Z', sourceId: 'vercel' })
    const refused = await read(`limit=2&cursor=${encodeURIComponent(newest.nextCursor!)}`)
    expect(refused.statusCode).toBe(400)
    expect(refused.json().error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: {
        reason: 'evidence-changed', pagingUntil: '2026-10-05T11:00:00.000Z',
        remediation: 'Read the first page again without "cursor". To page while sources sync, read it with "since" 2026-10-01T00:00:00.000Z '
          + 'and "until" 2026-10-05T11:00:00.000Z: that window ends before the hours they are still filling in.',
      },
    })

    // That until, an hour before partialFrom, reads only hours every source has read.
    const settled = await readBody(`since=2026-10-01&until=${encodeURIComponent(newest.pagingUntil!)}&limit=2`)
    expect(settled.window.until).toBe('2026-10-05T12:00:00.000Z')
    expect(settled.traffic.partialFrom).toBeNull()
    crawler('/b', 'openai-gptbot', 5, { tsHour: '2026-10-05T12:00:00.000Z', sourceId: 'vercel' })
    const next = await readBody(`limit=2&cursor=${encodeURIComponent(settled.nextCursor!)}`)
    expect([...settled.pages, ...next.pages].map((row) => row.path)).toEqual(['/a', '/b', '/c'])
  })

  it('names an until that keeps syncs out of the window, and pages that window while a Worker writes to the current hour', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-10-05T10:30:00.000Z'))
      // edge was read through 10:20; a Worker pushes its events as they happen.
      db.update(trafficSources).set({ lastSyncedAt: '2026-10-05T10:20:00.000Z' }).where(eq(trafficSources.id, 'edge')).run()
      db.insert(trafficSources).values({
        id: 'worker', projectId, sourceType: 'cloudflare', displayName: 'Worker', status: 'connected',
        lastSyncedAt: null, configJson: { deliveryMode: 'direct-push' }, createdAt: '2026-09-01T00:00:00.000Z', updatedAt: WRITTEN,
      }).run()
      for (const path of ['/a', '/b', '/c']) crawler(path, 'openai-gptbot', 1, { tsHour: '2026-10-03T05:00:00.000Z' })

      const first = await readBody('limit=2')
      expect(first.window).toEqual({ since: '2026-09-05T11:00:00.000Z', until: '2026-10-05T11:00:00.000Z' })
      // Sources are still filling in 10:00, so the window to page ends before it.
      expect([first.traffic.partialFrom, first.pagingUntil]).toEqual(['2026-10-05T10:00:00.000Z', '2026-10-05T09:00:00.000Z'])
      // The same window read in one page has nothing to page.
      expect((await readBody('limit=10')).pagingUntil).toBeNull()

      // The Worker writes into the current hour between pages.
      crawler('/a', 'openai-gptbot', 1, { tsHour: '2026-10-05T10:00:00.000Z', sourceId: 'worker' })
      const refused = await read(`limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`)
      expect(refused.statusCode).toBe(400)
      const remediation = 'Read the first page again without "cursor". To page while sources sync, read it with "since" 2026-09-05T11:00:00.000Z '
        + 'and "until" 2026-10-05T09:00:00.000Z: that window ends before the hours they are still filling in.'
      expect(refused.json().error).toMatchObject({
        code: 'VALIDATION_ERROR',
        message: `The traffic, sweeps or query classing in this window, or the project's own sites, changed after the first page, so the offsets in "cursor" no longer match the rows. ${remediation}`,
        details: { reason: 'evidence-changed', remediation, pagingUntil: '2026-10-05T09:00:00.000Z' },
      })

      // That window holds no hour a sync still writes: the Worker's next row changes no page.
      const pinned = await readBody(`since=${encodeURIComponent(first.window.since)}&until=${encodeURIComponent(first.pagingUntil!)}&limit=2`)
      expect(pinned.window).toEqual({ since: '2026-09-05T11:00:00.000Z', until: '2026-10-05T10:00:00.000Z' })
      expect(pinned.pagingUntil).toBeNull()
      crawler('/b', 'openai-gptbot', 1, { tsHour: '2026-10-05T10:00:00.000Z', sourceId: 'worker' })
      const next = await readBody(`limit=2&cursor=${encodeURIComponent(pinned.nextCursor!)}`)
      expect([...pinned.pages, ...next.pages].map((row) => row.path)).toEqual(['/a', '/b', '/c'])
      expect(next).toMatchObject({ nextCursor: null, pagingUntil: null })

      // With edge paused nothing selected has a sync point: only the current hour is still filling in.
      db.update(trafficSources).set({ status: 'paused' }).where(eq(trafficSources.id, 'edge')).run()
      const workerOnly = await readBody('limit=2')
      expect([workerOnly.traffic.partialFrom, workerOnly.pagingUntil]).toEqual([null, '2026-10-05T09:00:00.000Z'])
      // A source that never synced leaves every hour unread: no window inside this one is out of reach.
      db.insert(trafficSources).values({
        id: 'wp', projectId, sourceType: 'wordpress', displayName: 'WordPress', status: 'error',
        lastSyncedAt: null, createdAt: '2026-09-01T00:00:00.000Z', updatedAt: WRITTEN,
      }).run()
      const unread = await readBody('limit=2')
      expect([unread.traffic.partialFrom, unread.pagingUntil]).toEqual(['2026-09-05T11:00:00.000Z', null])
    } finally {
      vi.useRealTimers()
    }
  })

  it('holds a queue\'s hours back from its last pull, so the window to page is out of reach of its next one', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-10-05T10:10:00.000Z'))
      // edge was read through 10:05. The Worker's queue was last pulled at
      // 10:00:01 and left nothing waiting, as a sync that keeps up does.
      db.update(trafficSources).set({ lastSyncedAt: '2026-10-05T10:05:00.000Z' }).where(eq(trafficSources.id, 'edge')).run()
      db.insert(trafficSources).values({
        id: 'queue', projectId, sourceType: 'cloudflare', displayName: 'Worker queue', status: 'connected',
        lastSyncedAt: '2026-10-05T10:00:01.000Z', queueBacklogObservedAt: '2026-10-05T10:00:01.000Z', queueBacklogCount: 0, configJson: { deliveryMode: 'queue-pull', queueId: 'queue-1' },
        createdAt: '2026-09-01T00:00:00.000Z', updatedAt: WRITTEN,
      }).run()
      for (const path of ['/a', '/b', '/c']) crawler(path, 'openai-gptbot', 1, { tsHour: '2026-10-03T05:00:00.000Z' })

      // Its next pull can still bring requests made in the half hour before its last one.
      const first = await readBody('limit=2')
      expect([first.traffic.allSourcesRecordedThrough, first.traffic.partialFrom, first.pagingUntil])
        .toEqual(['2026-10-05T10:00:01.000Z', '2026-10-05T09:00:00.000Z', '2026-10-05T08:00:00.000Z'])

      // The 10:30 pull brings a request made at 09:59:58, which the Worker
      // queued once the site answered, after 10:00:01. Its hour is outside the
      // window to page, so the next page reads.
      const pinned = await readBody(`since=${encodeURIComponent(first.window.since)}&until=${encodeURIComponent(first.pagingUntil!)}&limit=2`)
      expect(pinned.window.until).toBe('2026-10-05T09:00:00.000Z')
      vi.setSystemTime(new Date('2026-10-05T10:31:00.000Z'))
      crawler('/b', 'openai-gptbot', 1, { tsHour: '2026-10-05T09:00:00.000Z', sourceId: 'queue' })
      db.update(trafficSources).set({ lastSyncedAt: '2026-10-05T10:30:02.000Z', queueBacklogObservedAt: '2026-10-05T10:30:02.000Z' }).where(eq(trafficSources.id, 'queue')).run()
      const next = await readBody(`limit=2&cursor=${encodeURIComponent(pinned.nextCursor!)}`)
      expect([...pinned.pages, ...next.pages].map((row) => row.path)).toEqual(['/a', '/b', '/c'])

      // Half an hour to the millisecond: a pull at 10:29:59.999 can still
      // bring a request made in the 09:00 hour, one at 10:30 cannot.
      db.update(trafficSources).set({ lastSyncedAt: '2026-10-05T10:29:59.999Z', queueBacklogObservedAt: '2026-10-05T10:29:59.999Z' }).where(eq(trafficSources.id, 'queue')).run()
      expect((await readBody('limit=2')).traffic.partialFrom).toBe('2026-10-05T09:00:00.000Z')
      db.update(trafficSources).set({ lastSyncedAt: '2026-10-05T10:30:00.000Z', queueBacklogObservedAt: '2026-10-05T10:30:00.000Z' }).where(eq(trafficSources.id, 'queue')).run()
      expect((await readBody('limit=2')).traffic.partialFrom).toBe('2026-10-05T10:00:00.000Z')
      // A Worker that pushes as it goes leaves nothing waiting, whatever its stored counts: only edge's sync holds the window back.
      db.update(trafficSources).set({ configJson: { deliveryMode: 'direct-push' } }).where(eq(trafficSources.id, 'queue')).run()
      expect((await readBody('limit=2')).traffic).toMatchObject({ allSourcesRecordedThrough: '2026-10-05T10:05:00.000Z', partialFrom: '2026-10-05T10:00:00.000Z' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads a queue only through its last empty pull while a drain leaves requests waiting', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    // A Queue sync as the drain stores it: the run finishes at its last pull,
    // and the source keeps that pull and the backlog the pull reported.
    const queueSync = (finishedAt: string, drain: Partial<CloudflareQueueDrainSummary> & Pick<CloudflareQueueDrainSummary, 'stopReason'>) => {
      const summary: CloudflareQueueDrainSummary = {
        type: 'cloudflare-queue', queueId: 'queue-1', pulls: 1, emptyPulls: 0, messagesPulled: 0, messagesAcknowledged: 0, poisonMessages: 0,
        skippedUnleasedMessages: 0, acceptedEvents: 0, duplicateEvents: 0, backlogAtFirstPull: 0, backlogAtLastPull: 0,
        elapsedMs: 60_000, ...drain,
      }
      const id = crypto.randomUUID()
      const startedAt = new Date(Date.parse(finishedAt) - summary.elapsedMs).toISOString()
      const status = summary.stopReason === CloudflareQueueDrainStopReasons.error ? RunStatuses.partial : RunStatuses.completed
      db.insert(runs).values({
        id, projectId, kind: RunKinds['traffic-sync'], status, trigger: RunTriggers.scheduled,
        sourceId: 'queue', startedAt, createdAt: startedAt, finishedAt, syncSummary: summary,
      }).run()
      setQueue({ lastSyncedAt: finishedAt, queueBacklogCount: summary.backlogAtLastPull })
      db.update(trafficSources).set({ lastSyncedAt: finishedAt }).where(eq(trafficSources.id, 'edge')).run()
      return { id, summary }
    }
    const setQueue = (fields: { lastSyncedAt?: string; queueBacklogCount?: number | null }) => {
      db.update(trafficSources).set({ ...fields, ...(fields.lastSyncedAt ? { queueBacklogObservedAt: fields.lastSyncedAt } : {}) }).where(eq(trafficSources.id, 'queue')).run()
    }
    const restop = (run: { id: string; summary: CloudflareQueueDrainSummary }, drain: Partial<CloudflareQueueDrainSummary>) => {
      const summary = { ...run.summary, ...drain }
      const status = summary.stopReason === CloudflareQueueDrainStopReasons.error ? RunStatuses.partial : RunStatuses.completed
      db.update(runs).set({ syncSummary: summary, status }).where(eq(runs.id, run.id)).run()
      setQueue({ queueBacklogCount: summary.backlogAtLastPull })
    }
    const holdBack = async () => {
      const body = await readBody('limit=2')
      return [body.traffic.partialFrom, body.pagingUntil]
    }
    try {
      db.insert(trafficSources).values({
        id: 'queue', projectId, sourceType: 'cloudflare', displayName: 'Worker queue', status: 'connected',
        configJson: { deliveryMode: 'queue-pull', queueId: 'queue-1' }, createdAt: '2026-09-01T00:00:00.000Z', updatedAt: WRITTEN,
      }).run()
      for (const path of ['/a', '/b', '/c']) crawler(path, 'openai-gptbot', 1, { tsHour: '2026-10-03T05:00:00.000Z' })

      // The 09:30 sync emptied the queue.
      vi.setSystemTime(new Date('2026-10-05T09:30:01.000Z'))
      queueSync('2026-10-05T09:30:01.000Z', {
        stopReason: CloudflareQueueDrainStopReasons['backlog-empty'], pulls: 2, messagesPulled: 12, messagesAcknowledged: 12, backlogAtFirstPull: 12,
      })
      // At 10:30 Cloudflare answered both pulls empty while 70 requests made
      // since 09:35 waited, under a full batch, so the sync left them all.
      vi.setSystemTime(new Date('2026-10-05T10:30:01.000Z'))
      const early = queueSync('2026-10-05T10:30:01.000Z', {
        stopReason: CloudflareQueueDrainStopReasons['empty-pulls'], pulls: 2, emptyPulls: 2, backlogAtFirstPull: 70, backlogAtLastPull: 70,
      })
      vi.setSystemTime(new Date('2026-10-05T10:40:00.000Z'))
      // They can have waited since the 09:30:01 pull found the queue empty: from half an hour before it.
      const first = await readBody('limit=2')
      expect([first.traffic.allSourcesRecordedThrough, first.traffic.partialFrom, first.pagingUntil])
        .toEqual(['2026-10-05T10:30:01.000Z', '2026-10-05T09:00:00.000Z', '2026-10-05T08:00:00.000Z'])
      // So can those left by a pull that returned only entries without a lease, or by a failed write.
      for (const stopReason of [CloudflareQueueDrainStopReasons['unleased-only'], CloudflareQueueDrainStopReasons.error]) {
        restop(early, { stopReason })
        expect(await holdBack(), stopReason).toEqual(['2026-10-05T09:00:00.000Z', '2026-10-05T08:00:00.000Z'])
      }
      restop(early, { stopReason: CloudflareQueueDrainStopReasons['empty-pulls'] })

      // The 11:00 sync brings the request made at 09:35 and empties the
      // queue. Its hour is outside the window to page, so the next page reads.
      const pinned = await readBody(`since=${encodeURIComponent(first.window.since)}&until=${encodeURIComponent(first.pagingUntil!)}&limit=2`)
      vi.setSystemTime(new Date('2026-10-05T11:00:01.000Z'))
      crawler('/b', 'openai-gptbot', 1, { tsHour: '2026-10-05T09:00:00.000Z', sourceId: 'queue' })
      queueSync('2026-10-05T11:00:01.000Z', {
        stopReason: CloudflareQueueDrainStopReasons['backlog-empty'], pulls: 2, messagesPulled: 70, messagesAcknowledged: 70, backlogAtFirstPull: 70,
      })
      const next = await readBody(`limit=2&cursor=${encodeURIComponent(pinned.nextCursor!)}`)
      expect([...pinned.pages, ...next.pages].map((row) => row.path)).toEqual(['/a', '/b', '/c'])
      vi.setSystemTime(new Date('2026-10-05T11:20:00.000Z'))
      expect(await holdBack()).toEqual(['2026-10-05T10:00:00.000Z', '2026-10-05T09:00:00.000Z'])

      // A sync that took every request waiting when it began and pulled until
      // its deadline left up to 1,000 that arrived while it ran: only the half
      // hour before its last pull is held back.
      vi.setSystemTime(new Date('2026-10-05T11:34:01.000Z'))
      const deadline = queueSync('2026-10-05T11:34:01.000Z', {
        stopReason: CloudflareQueueDrainStopReasons.deadline, elapsedMs: 240_000, pulls: 600, messagesPulled: 52_000,
        messagesAcknowledged: 52_000, backlogAtFirstPull: 300, backlogAtLastPull: 1_000,
      })
      expect(await holdBack()).toEqual(['2026-10-05T11:00:00.000Z', '2026-10-05T10:00:00.000Z'])
      restop(deadline, { stopReason: CloudflareQueueDrainStopReasons['batch-cap'] })
      expect(await holdBack()).toEqual(['2026-10-05T11:00:00.000Z', '2026-10-05T10:00:00.000Z'])
      restop(deadline, { stopReason: CloudflareQueueDrainStopReasons['empty-pulls'] })
      expect(await holdBack()).toEqual(['2026-10-05T11:00:00.000Z', '2026-10-05T10:00:00.000Z'])
      // Left more than that, or ran out of time before taking all that waited
      // when it began: what is left can have waited since the 11:00:01 empty pull.
      restop(deadline, { stopReason: CloudflareQueueDrainStopReasons.deadline, backlogAtLastPull: 1_001 })
      expect(await holdBack()).toEqual(['2026-10-05T10:00:00.000Z', '2026-10-05T09:00:00.000Z'])
      restop(deadline, { backlogAtFirstPull: 52_001, backlogAtLastPull: 1_000 })
      expect(await holdBack()).toEqual(['2026-10-05T10:00:00.000Z', '2026-10-05T09:00:00.000Z'])
      // Pulling as many as waited when it began took them all.
      restop(deadline, { backlogAtFirstPull: 52_000 })
      expect(await holdBack()).toEqual(['2026-10-05T11:00:00.000Z', '2026-10-05T10:00:00.000Z'])
      // A sync still draining has moved the last pull, and has not finished.
      vi.setSystemTime(new Date('2026-10-05T11:37:00.000Z'))
      db.insert(runs).values({
        id: crypto.randomUUID(), projectId, kind: RunKinds['traffic-sync'], status: RunStatuses.running, trigger: RunTriggers.scheduled,
        sourceId: 'queue', startedAt: '2026-10-05T11:35:00.000Z', createdAt: '2026-10-05T11:35:00.000Z',
      }).run()
      setQueue({ lastSyncedAt: '2026-10-05T11:36:01.000Z', queueBacklogCount: 400 })
      expect(await holdBack()).toEqual(['2026-10-05T10:00:00.000Z', '2026-10-05T09:00:00.000Z'])

      // Configured retention is no proof that older requests expired. The
      // last known empty pull remains the bound even after fourteen days.
      vi.setSystemTime(new Date('2026-10-20T10:00:01.000Z'))
      queueSync('2026-10-20T10:00:01.000Z', {
        stopReason: CloudflareQueueDrainStopReasons.deadline, elapsedMs: 240_000, pulls: 600, messagesPulled: 52_000,
        messagesAcknowledged: 52_000, backlogAtFirstPull: 300_000, backlogAtLastPull: 248_000,
      })
      expect(await holdBack()).toEqual(['2026-10-05T10:00:00.000Z', '2026-10-05T09:00:00.000Z'])
      // A queue reconnected to another Cloudflare queue since its last pull
      // has no backlog recorded: its last empty pull says nothing of the new one.
      vi.setSystemTime(new Date('2026-10-20T10:30:01.000Z'))
      queueSync('2026-10-20T10:30:01.000Z', {
        stopReason: CloudflareQueueDrainStopReasons['backlog-empty'], pulls: 2, messagesPulled: 80, messagesAcknowledged: 80, backlogAtFirstPull: 80,
      })
      expect(await holdBack()).toEqual(['2026-10-20T10:00:00.000Z', '2026-10-20T09:00:00.000Z'])
      setQueue({ queueBacklogCount: null })
      const unknown = await readBody('since=2026-10-01&until=2026-10-20T10:30:00Z&limit=2')
      expect([unknown.traffic.partialFrom, unknown.pagingUntil]).toEqual(['2026-10-01T00:00:00.000Z', null])
    } finally {
      vi.useRealTimers()
    }
  })

  it('pins a default window that ends now across pages, even once the next hour begins', async () => {
    // Page 1 is read a second before an hour ends, page 2 a second after it.
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(new Date('2026-10-05T10:59:59.000Z'))
      for (const path of ['/a', '/b', '/c']) crawler(path, 'openai-gptbot', 1, { tsHour: '2026-10-03T10:00:00.000Z' })
      const first = await readBody('limit=2')
      expect(first.window).toEqual({ since: '2026-09-05T11:00:00.000Z', until: '2026-10-05T11:00:00.000Z' })
      vi.setSystemTime(new Date('2026-10-05T11:00:01.000Z'))
      const second = await readBody(`limit=2&cursor=${encodeURIComponent(first.nextCursor!)}`)
      expect(second.window).toEqual(first.window)
      expect([...first.pages, ...second.pages].map((row) => row.path)).toEqual(['/a', '/b', '/c'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('reads whole hours before 1970 as it reads them after', async () => {
    // Instants before 1970 are negative; rounding toward zero would move both bounds an hour on.
    expect((await readBody('since=1969-12-31T20:30:00.000Z&until=1969-12-31T22:30:00.000Z')).window)
      .toEqual({ since: '1969-12-31T21:00:00.000Z', until: '1969-12-31T23:00:00.000Z' })
    expect((await readBody('since=1969-12-31T23:30:00.000Z&until=1970-01-01T00:30:00.000Z')).window)
      .toEqual({ since: '1970-01-01T00:00:00.000Z', until: '1970-01-01T01:00:00.000Z' })
  })

  it('reads since and until only as ISO dates or timestamps with a zone, and an offset as a zone', async () => {
    crawler('/pricing', 'openai-gptbot', 2, { tsHour: '2026-10-05T03:00:00.000Z' })
    for (const [name, value] of [
      ['since', '1'],
      ['until', '12'],
      ['since', '2026-02-30'],
      ['since', '2026-10-05T05:00:00'],
      ['until', '2026-10-05T05:00'],
      ['until', '+275760-09-13T00:00:00.000Z'],
      ['since', '-000001-06-01T00:00:00.000Z'],
    ] as const) {
      const response = await read(`${name}=${encodeURIComponent(value)}`)
      expect(response.statusCode, value).toBe(400)
      expect(response.json(), value).toMatchObject({
        error: { code: 'VALIDATION_ERROR', message: `"${name}" must be an ISO-8601 date such as 2026-10-01, or a timestamp with seconds and a zone such as 2026-10-01T05:00:00Z` },
      })
    }
    // 05:00 at +02:00 is 03:00 UTC.
    expect(await readBody(`since=${encodeURIComponent('2026-10-05T05:00:00+02:00')}&until=${encodeURIComponent('2026-10-05T05:30:00+02:00')}`)).toMatchObject({
      window: { since: '2026-10-05T03:00:00.000Z', until: '2026-10-05T04:00:00.000Z' }, traffic: { aiCrawlerHits: 2 },
    })
  })

  it('refuses a window that holds no whole hour, and reads one that holds one', async () => {
    crawler('/pricing', 'openai-gptbot', 9, { tsHour: '2026-10-05T05:00:00.000Z' })
    // The first whole hour from 05:10 is 06:00, where the hour that holds 05:50 ends.
    // So it is from a tenth of a millisecond past 05:00, in UTC or another zone,
    // or from any later digit. Bounds in one millisecond are in order, so the
    // window is empty, not reversed.
    for (const query of [
      'since=2026-10-05T05:10:00.000Z&until=2026-10-05T05:50:00.000Z', 'since=2026-10-05T05:10:00.000Z&until=2026-10-05T05:10:00.000Z',
      'since=2026-10-05T05:00:00.0001Z&until=2026-10-05T05:30:00Z', `since=${encodeURIComponent('2026-10-05T07:00:00.0001+02:00')}&until=2026-10-05T05:30:00Z`,
      'since=2026-10-05T05:00:00.00001Z&until=2026-10-05T05:30:00Z',
      'since=2026-10-05T05:00:00.0001Z&until=2026-10-05T05:00:00.0001Z', 'since=2026-10-05T05:00:00.00011Z&until=2026-10-05T05:00:00.00012Z',
    ]) {
      const response = await read(query)
      expect(response.statusCode, query).toBe(400)
      expect(response.json(), query).toMatchObject({
        error: {
          code: 'VALIDATION_ERROR',
          message: '"since" and "until" hold no whole hour: the window starts at the first hour at or after "since" and ends with the hour that holds "until". Pass a "since" at the start of its hour, or a later "until".',
        },
      })
    }
    // Reversed bounds are refused as reversed, by a millisecond as by an hour.
    for (const query of ['since=2026-10-05T06:00:00Z&until=2026-10-05T05:00:00Z', 'since=2026-10-05T05:00:00.0011Z&until=2026-10-05T05:00:00.0001Z']) {
      const response = await read(query)
      expect(response.statusCode, query).toBe(400)
      expect(response.json(), query).toMatchObject({ error: { code: 'VALIDATION_ERROR', message: '"since" must be ≤ "until"' } })
    }
    // From 05:00 the 05:00 hour is whole, however many zero digits follow; 05:10 to 06:20 holds the 06:00 hour.
    for (const since of ['2026-10-05T05:00:00.000Z', '2026-10-05T05:00:00.000000Z']) {
      expect(await readBody(`since=${since}&until=2026-10-05T05:50:00.000Z`), since).toMatchObject({
        window: { since: '2026-10-05T05:00:00.000Z', until: '2026-10-05T06:00:00.000Z' }, traffic: { aiCrawlerHits: 9 },
      })
    }
    expect((await readBody('since=2026-10-05T05:10:00.000Z&until=2026-10-05T06:20:00.000Z')).window)
      .toEqual({ since: '2026-10-05T06:00:00.000Z', until: '2026-10-05T07:00:00.000Z' })
  })

  it('refuses a window outside the years 0000 to 9999, where hours stop sorting as text, and reads one at its edge', async () => {
    crawler('/pricing', 'openai-gptbot', 2)
    for (const query of [
      // Written +010000-…, which sorts before every stored hour, so the window would read as empty.
      `since=${SINCE}&until=9999-12-31`,
      // The default 30 days would start before year 0000.
      'until=0000-01-02T00:00:00.000Z',
    ]) {
      const response = await read(query)
      expect(response.statusCode, query).toBe(400)
      expect(response.json(), query).toMatchObject({
        error: { code: 'VALIDATION_ERROR', message: '"since" and "until" must give a window inside the years 0000 to 9999.' },
      })
    }
    // The last hours a window can hold, and a window that spans them with stored traffic in it.
    expect((await readBody('since=9999-12-31T00:00:00.000Z&until=9999-12-31T22:00:00.000Z')).window)
      .toEqual({ since: '9999-12-31T00:00:00.000Z', until: '9999-12-31T23:00:00.000Z' })
    expect((await readBody('since=0000-01-01T00:00:00.000Z&until=9999-12-31T22:00:00.000Z')).traffic.aiCrawlerHits).toBe(2)
  })

  it.each([
    ['an unknown parameter', `${WINDOW}&kind=crawler`],
    ['a since that is not a date', 'since=yesterday'],
    ['a window that ends before it starts', `since=${UNTIL}&until=${SINCE}`],
    ['an unknown path class', `${WINDOW}&pathClass=content,pages`],
    ['an unknown sort', `${WINDOW}&sort=answers`],
    ['a path that is not a path', `${WINDOW}&path=pricing`],
    ['a cursor from another read', `${WINDOW}&cursor=bm90LWEtY3Vyc29y`],
  ])('refuses %s', async (_label, query) => {
    const response = await read(query)
    expect(response.statusCode).toBe(400)
    expect(response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
  })

  // A v1 plan published while northstar.example was the project's site, and a sweep of it.
  function publishV1PlanSweep(basket: string[]) {
    db.update(projects).set({ canonicalDomain: 'https://northstar.example', ownedDomains: [], displayName: 'Northstar' }).run()
    const legacy = compileMeasurementPlan({
      schemaVersion: 1,
      targets: [{ stableKey: 'harbor', label: 'Harbor Homes', urls: [{ kind: 'prefix', host: 'northstar.example', pathPrefix: '/locations/harbor', pathCase: 'insensitive' }], aliases: ['Harbor Homes'] }],
      groups: [],
      targetQuerySelections: [{ targetKey: 'harbor', queryIds: basket.map(query => queryIds[query]!) }],
    }, {
      canonicalDomain: 'northstar.example', ownedDomains: [], brandNames: ['Northstar'],
      trackedQueries: basket.map(query => ({ id: queryIds[query]!, query })), locations: [], defaultContext: null, expectedSnapshots: 1,
    })
    expect(legacy.effectiveOwnedHosts).toEqual(['northstar.example'])
    const versionId = crypto.randomUUID()
    db.insert(measurementPlanVersions).values({
      id: versionId, projectId, revision: 1, schemaVersion: 1, canonicalJson: canonicalMeasurementPlanJson(legacy), checksum: 'a'.repeat(64), createdAt: WRITTEN,
    }).run()
    db.insert(measurementPlans).values({ projectId, activeVersionId: versionId, createdAt: WRITTEN, updatedAt: WRITTEN }).run()
    const planSweep = sweep('2026-10-03T00:00:00.000Z')
    const measurementManifest = buildMeasurementRunManifest(legacy, ['gemini'])
    db.update(runs).set({ measurementPlanVersionId: versionId, measurementManifest }).where(eq(runs.id, planSweep)).run()
    for (const slot of measurementManifest.expectedSlots) {
      const page = slot.queryText === NON_BRAND ? '/locations/harbor/' : '/locations/harbor'
      answer(planSweep, slot.queryText, slot.provider, ['https://northstar.example' + page], { measurementExecutionId: slot.executionId })
    }
  }

  it('joins a v1 plan\'s sweeps on the sites that plan froze as the project\'s own', async () => {
    publishV1PlanSweep([NON_BRAND])
    // Then the site moved: northstar.example is no longer one of the project's domains.
    db.update(projects).set({ canonicalDomain: 'https://www.northstar.com' }).run()
    crawler('/locations/harbor', 'openai-gptbot', 3)

    const body = await readBody(WINDOW)
    expect(body.scope).toMatchObject({ mode: 'advanced', planRevision: 1 })
    expect(body.pages.map((row) => [row.path, row.aiCrawlerHits, row.citedAnswers, row.citedHosts])).toEqual([
      ['/locations/harbor', 3, { nonBrand: 1, branded: 0, unclassified: 0 }, ['northstar.example']],
    ])
  })

  it('reads an Advanced portfolio project-wide, classing cited answers by the plan\'s frozen assignments and own sites', async () => {
    // The project's site moved after the plan was published: the plan froze northstar.example as its own.
    db.update(projects).set({ canonicalDomain: 'https://www.northstar.com', ownedDomains: [], displayName: 'Northstar' }).run()
    const base = measurementPlanV2Fixture()
    expect(base.identities.projectBrand.ownedHosts).toEqual(['northstar.example'])
    // The branded basket is also assigned non-brand to the second Property.
    const plan = measurementPlanV2Fixture({
      assignments: [...base.assignments, { targetKey: 'bayside', queryId: 'q-brand', queryClass: 'non-brand', executionNodeKey: 'exec-brand' }],
      usageEdges: [...base.usageEdges, { executionNodeKey: 'exec-brand', targetKey: 'bayside', queryId: 'q-brand' }],
    })
    const versionId = publishPlanV2(db, projectId, plan, WRITTEN)
    seedPlanV2Sweep(db, {
      projectId, runId: 'advanced-run', versionId, plan, createdAt: '2026-10-03T00:00:00.000Z',
      answer: ({ executionId, provider }) => ({
        answerText: 'Harbor Homes and Bayside Homes are both well reviewed.',
        // The plan did not own northstar.com, so its /careers is another site's page in this sweep.
        citedUrls: executionId === 'exec-brand'
          ? ['https://northstar.example/locations/harbor/', 'https://www.northstar.com/careers']
          : provider === 'openai' ? ['https://northstar.example/locations/bayside?utm_source=openai'] : [],
      }),
    })
    // A sweep run before any plan reads the project's site as it is now.
    const prePlan = sweep('2026-10-02T00:00:00.000Z')
    answer(prePlan, NON_BRAND, 'gemini', ['https://northstar.com/about', 'https://northstar.example/locations/bayside'])
    crawler('/locations/harbor', 'openai-gptbot', 3)

    const body = await readBody(WINDOW)
    expect(body.scope).toEqual({ mode: 'advanced', planRevision: 1, queryClassBasis: 'plan-assignments', unavailableDimensions: ['property', 'target', 'market'], engine: null })
    expect(body.pages.map((row) => [row.path, row.aiCrawlerHits, row.citedAnswers, row.citedHosts])).toEqual([
      // Both engines answered the branded basket: each answer counts under both classes.
      ['/locations/harbor', 3, { nonBrand: 2, branded: 2, unclassified: 0 }, ['northstar.example']],
      ['/locations/bayside', 0, { nonBrand: 1, branded: 0, unclassified: 0 }, ['northstar.example']],
      // The pre-plan sweep has no frozen assignment, so its answer has no class.
      ['/about', 0, { nonBrand: 0, branded: 0, unclassified: 1 }, ['northstar.com']],
    ])
    expect(body.citations).toMatchObject({
      runCount: 2, answers: { nonBrand: 4, branded: 2, unclassified: 1 }, answersInBothClasses: 2, citedHosts: ['northstar.com', 'northstar.example'],
    })

    // Either site narrows the cited half; a site neither the plan nor the project owns is refused.
    expect((await readBody(`${WINDOW}&domain=northstar.example`)).pages.map((row) => [row.path, row.citedAnswers?.nonBrand])).toEqual([
      ['/locations/harbor', 2], ['/locations/bayside', 1],
    ])
    const refused = await read(`${WINDOW}&domain=competitor.example`)
    expect(refused.statusCode).toBe(400)
    expect(refused.json()).toMatchObject({
      error: { code: 'VALIDATION_ERROR', details: { reason: 'not-own-domain', ownDomains: ['northstar.com', 'northstar.example'] } },
    })
  })

  it('narrows an Advanced portfolio to one engine, keeping the plan\'s frozen classes and own sites', async () => {
    db.update(projects).set({ canonicalDomain: 'https://www.northstar.com', ownedDomains: [], displayName: 'Northstar' }).run()
    // The branded basket is also assigned non-brand to the second Property.
    const base = measurementPlanV2Fixture()
    const plan = measurementPlanV2Fixture({
      assignments: [...base.assignments, { targetKey: 'bayside', queryId: 'q-brand', queryClass: 'non-brand', executionNodeKey: 'exec-brand' }],
      usageEdges: [...base.usageEdges, { executionNodeKey: 'exec-brand', targetKey: 'bayside', queryId: 'q-brand' }],
    })
    const versionId = publishPlanV2(db, projectId, plan, WRITTEN)
    // openai and gemini answer each execution; only openai cites a page for the nearby query.
    seedPlanV2Sweep(db, {
      projectId, runId: 'advanced-run', versionId, plan, createdAt: '2026-10-03T00:00:00.000Z',
      answer: ({ executionId, provider }) => ({
        answerText: 'Harbor Homes and Bayside Homes are both well reviewed.',
        citedUrls: executionId === 'exec-brand'
          ? ['https://northstar.example/locations/harbor/']
          : provider === 'openai' ? ['https://northstar.example/locations/bayside'] : [],
      }),
    })
    // A sweep run before any plan holds gemini and claude answers only, on the project's site as it is now.
    const prePlan = sweep('2026-10-02T00:00:00.000Z')
    answer(prePlan, NON_BRAND, 'gemini', ['https://northstar.com/about'])
    answer(prePlan, NON_BRAND, 'claude', ['https://northstar.com/about'])
    crawler('/locations/harbor', 'openai-gptbot', 3, { operator: 'OpenAI' })
    crawler('/locations/harbor', 'googlebot', 2, { operator: 'Google' })
    crawler('/locations/harbor', 'anthropic-claudebot', 6, { operator: 'Anthropic' })
    crawler('/locations/harbor', 'bingbot', 4, { operator: 'Microsoft' })
    const rows = (body: TrafficPagesResponse) => body.pages.map((row) => [row.path, row.aiCrawlerHits, row.searchEngineCrawlerHits, row.citedAnswers, row.citedHosts])

    const chatgpt = await readBody(`${WINDOW}&engine=chatgpt`)
    expect(chatgpt.scope).toEqual({
      mode: 'advanced', planRevision: 1, queryClassBasis: 'plan-assignments', unavailableDimensions: ['property', 'target', 'market'],
      engine: { label: 'ChatGPT', operator: 'OpenAI', sweepProviders: ['openai', 'cdp:chatgpt', 'cloro:chatgpt', 'dataforseo:chatgpt'] },
    })
    expect(rows(chatgpt)).toEqual([
      // openai's branded answer counts under both classes the plan assigns its query.
      ['/locations/harbor', 3, null, { nonBrand: 1, branded: 1, unclassified: 0 }, ['northstar.example']],
      ['/locations/bayside', 0, null, { nonBrand: 1, branded: 0, unclassified: 0 }, ['northstar.example']],
    ])
    // The pre-plan sweep holds no ChatGPT answer.
    expect(chatgpt.citations).toMatchObject({
      runCount: 1, answers: { nonBrand: 2, branded: 1, unclassified: 0 }, answersInBothClasses: 1, citedHosts: ['northstar.example'],
    })

    const gemini = await readBody(`${WINDOW}&engine=gemini`)
    expect(rows(gemini)).toEqual([
      ['/locations/harbor', 0, 2, { nonBrand: 1, branded: 1, unclassified: 0 }, ['northstar.example']],
      // The pre-plan sweep has no frozen assignment, so its answer has no class.
      ['/about', 0, 0, { nonBrand: 0, branded: 0, unclassified: 1 }, ['northstar.com']],
    ])
    // gemini's nearby answer cites nothing but is in the population.
    expect(gemini.citations).toMatchObject({
      runCount: 2, answers: { nonBrand: 2, branded: 1, unclassified: 1 }, answersInBothClasses: 1, citedHosts: ['northstar.com', 'northstar.example'],
    })

    // The plan froze northstar.example as the project's own in the window, whichever engine is
    // read: Claude's only sweep is the pre-plan one, and no sweep answers as Copilot.
    const claudeSite = await readBody(`${WINDOW}&engine=claude&domain=northstar.example`)
    expect(claudeSite.filters.domain).toBe('northstar.example')
    expect(rows(claudeSite)).toEqual([['/locations/harbor', 6, null, { nonBrand: 0, branded: 0, unclassified: 0 }, []]])
    expect(claudeSite.citations).toMatchObject({ runCount: 1, citedHosts: [] })
    const copilotSite = await readBody(`${WINDOW}&engine=copilot&domain=northstar.example`)
    expect(rows(copilotSite)).toEqual([['/locations/harbor', null, 4, null, []]])
    // Two partial Workers cannot establish full coverage by combining the
    // first one's start with the second one's end. Verified hits still count.
    const worker = {
      projectId, sourceType: 'cloudflare', status: 'connected', lastWorkerVersion: '1.2.0',
      createdAt: SINCE, updatedAt: WRITTEN,
    } as const
    db.insert(trafficSources).values([
      { ...worker, id: 'early', displayName: 'Early', webBotAuthCoverageStartedAt: SINCE, lastSyncedAt: hour(3) },
      { ...worker, id: 'late', displayName: 'Late', webBotAuthCoverageStartedAt: hour(5), lastSyncedAt: hour(8, 1) },
    ]).run()
    userFetch('/locations/harbor', 1, 200, hour(2), 'early', { botId: 'xai-grok-browser', operator: 'xAI' })
    crawler('/locations/bayside', 'xai-grok-bot', 2, { operator: 'xAI', sourceId: 'late', tsHour: hour(6) })
    const grok = await readBody(`${WINDOW}&engine=grok`)
    expect(grok.scope).toMatchObject({ mode: 'advanced', planRevision: 1, unavailableDimensions: ['property', 'target', 'market'] })
    expect(grok.traffic).toMatchObject({ webBotAuthCoverage: 'partial', aiUserFetchHits: 1, aiCrawlerHits: 2, redirectHops: { aiUserFetch: null } })
    expect(grok.pages.map(row => [row.path, row.aiUserFetchHits])).toEqual([['/locations/harbor', 1], ['/locations/bayside', null]])
    // A site neither the plan nor the project owns is still refused under an engine.
    for (const engine of ['claude', 'copilot']) {
      const refused = await read(`${WINDOW}&engine=${engine}&domain=competitor.example`)
      expect(refused.statusCode).toBe(400)
      expect(refused.json()).toMatchObject({
        error: { code: 'VALIDATION_ERROR', details: { reason: 'not-own-domain', ownDomains: ['northstar.com', 'northstar.example'] } },
      })
    }
  })
})
