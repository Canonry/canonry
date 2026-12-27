import { waitForState } from './wait-for-state.js'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import {
  SeoRunStatuses,
  seoTrendDaysSchema,
  seoTrendKeywordSchema,
  seoTrendMetricSchema,
  type AgentViewContext,
  type SeoContext,
  type SeoDomainIntelligence,
  type SeoKeywordMetrics,
  type SeoMarketRankingCounts,
  type SeoMarketRankingRow,
  type SeoMarketRankingSummary,
  type SeoOverview,
  type SeoProfile,
  type SeoProvenance,
  type SeoRankedKeyword,
  type SeoRun,
  type SeoTrends,
} from '@canonry/canonry-contracts'
import { afterEach, expect, test, vi } from 'vitest'
import { SeoDataSection } from '../src/components/project/SeoDataSection.js'
import { AeroViewProvider, useAeroView } from '../src/contexts/aero-view-context.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { createQueryClient } from '../src/queries/query-client.js'
import { pinClockIn2026 } from './date-display.js'

// Pinned west of UTC before any module loads, because the section reads the
// viewer's zone once. Update times must be shown in that zone; under a UTC
// runner a hard-coded 'UTC' would pass unnoticed.
vi.hoisted(() => { process.env.TZ = 'America/New_York' })

// These tests own the browser transport/lifecycle boundary. Provider arithmetic
// and permission enforcement belong to the API tests; no SDK hooks are mocked.
const source: SeoProvenance = {
  provider: 'dataforseo', dataset: 'dataforseo_labs/google/ranked_keywords', engine: 'google',
  locationCode: 2840, languageCode: 'en', device: 'unspecified',
  collectedAt: '2026-10-20T12:00:00Z', sourceUpdatedAt: '2026-10-19 08:15:00 +00:00',
}
const simple: SeoProfile = {
  id: 'simple', name: 'Project search', connectionId: 'managed', revision: 1,
  capabilities: ['ranked-keywords', 'keyword-metrics', 'domain-intelligence'],
  targets: [{ kind: 'domain', value: 'example.com', includeSubdomains: true }],
  keywords: ['example keyword'], locationCode: 2840, languageCode: 'en', limit: 100,
  scope: { kind: 'project' }, createdAt: source.collectedAt, updatedAt: source.collectedAt,
}
const advanced: SeoProfile = {
  ...simple, id: 'advanced', name: 'French property', locationCode: 2250, languageCode: 'fr',
  scope: { kind: 'property', key: 'property-fr', expectedPlanRevision: 7 },
  targets: [{ kind: 'host', value: 'fr.example.com', includeSubdomains: false }],
  capabilities: ['ranked-keywords'],
}
const research: SeoProfile = {
  ...simple, id: 'research', name: 'Organic research', capabilities: ['competitor-discovery', 'keyword-gaps'], keywords: [],
  competitors: [{ kind: 'domain', value: 'rival.com', includeSubdomains: true }],
}
const context: SeoContext = {
  available: true, reason: null, access: { canRun: true, canWrite: true },
  connections: [{
    id: 'managed', label: 'Managed SEO source', provider: 'dataforseo',
    locations: [{ code: 2840, label: 'United States' }, { code: 2250, label: 'France' }],
    capabilities: ['ranked-keywords', 'keyword-metrics', 'domain-intelligence'],
  }],
  scopes: [
    { kind: 'project', key: null, label: 'Entire project', supported: true, reason: null },
    { kind: 'property', key: 'property-fr', label: 'France · fr.example.com', planRevision: 7, supported: true, reason: null },
  ],
}
const saved: SeoRun = {
  id: 'saved-simple', projectId: 'project-id', profileId: 'simple', status: 'completed',
  profileRevision: 1, locationCode: 2840, languageCode: 'en', cancelRequested: false,
  capabilities: simple.capabilities, scope: simple.scope, taskCount: 3, completedTasks: 3, failedTasks: 0,
  createdAt: source.collectedAt, startedAt: source.collectedAt, finishedAt: source.collectedAt, error: null,
}
const ranked: SeoRankedKeyword = {
  target: simple.targets[0], keyword: 'saved keyword', url: 'https://example.com/saved',
  rankOrganic: 4, rankAbsolute: 7, searchVolume: 0, estimatedTraffic: null, cpcUsd: 2.31,
  keywordDifficulty: 43, serpFeatures: ['featured_snippet'], provenance: source,
}
const domain: SeoDomainIntelligence = {
  target: simple.targets[0], organicKeywords: 721, estimatedOrganicTraffic: 98.4,
  estimatedOrganicTrafficValueUsd: null, top1: 0, top2To3: 28, top4To10: 95, top11To20: 120, beyond20: 478,
  provenance: { ...source, dataset: 'dataforseo_labs/google/domain_intelligence' },
}
function overview(profile: SeoProfile, latestRun: SeoRun = { ...saved, id: `saved-${profile.id}`, profileId: profile.id }): SeoOverview {
  const domainIntelligence = profile.capabilities.includes('domain-intelligence')
  return {
    profiles: [profile],
    latestRun,
    evidenceRunId: `saved-${profile.id}`,
    evidenceRun: { ...saved, id: `saved-${profile.id}`, profileId: profile.id, capabilities: profile.capabilities, scope: profile.scope, locationCode: profile.locationCode, languageCode: profile.languageCode },
    status: { available: true, reason: null, capabilities: profile.capabilities, profileCount: 2, latestRunId: latestRun.id, latestRunStatus: latestRun.status, lastCompletedAt: source.collectedAt },
    summary: domainIntelligence ? {
      target: profile.targets[0], organicKeywords: 721, inTop10: 123, estimatedOrganicTraffic: 98.4,
      top1: 0, top2To3: 28, top4To10: 95, top11To20: 120, beyond20: 478, provenance: domain.provenance,
    } : null,
    keywordMetricsCount: Number(profile.capabilities.includes('keyword-metrics')),
    domainIntelligenceCount: Number(domainIntelligence),
    rankedKeywordCount: Number(profile.capabilities.includes('ranked-keywords')),
    marketRankingCount: 0, competitorCount: 0, keywordGapCount: 0,
  }
}
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}
const trendGap = { runId: 'gap', observedAt: '2026-09-20T12:00:00Z', inTop10: null, organicKeywords: null, estimatedOrganicTraffic: null, page1: null }
const firstTrendPoint = { ...trendGap, runId: 'old', observedAt: '2026-07-20T12:00:00Z', inTop10: 0, organicKeywords: 488, estimatedOrganicTraffic: 61.5 }
const lastTrendPoint = { ...trendGap, runId: saved.id, observedAt: source.collectedAt, inTop10: 123, organicKeywords: 721, estimatedOrganicTraffic: 98.4 }
function trendEvidence(url: URL, overrides: Partial<SeoTrends> = {}) {
  const isShort = url.searchParams.get('days') === '30'
  const data: SeoTrends = {
    kind: 'domain', profileId: simple.id, profileRevision: 1, target: simple.targets[0]!, scope: simple.scope, locationCode: 2840, languageCode: 'en',
    days: isShort ? 30 : 180, marketQueryCount: null, points: isShort ? [lastTrendPoint] : [firstTrendPoint, trendGap, lastTrendPoint],
    changes: {
      organicKeywords: null, estimatedOrganicTraffic: null, page1: null,
      inTop10: isShort ? null : { difference: 123, ratio: null, tone: 'better', basis: { type: 'first-in-window', date: '2026-07-20', observedAt: firstTrendPoint.observedAt, label: null } },
    },
    ...overrides,
  }
  return json(data)
}
const rate = (numerator: number, denominator: number) => ({ numerator, denominator, rate: numerator / denominator })
const aiAnswers = {
  selection: { measurement: { completedAt: source.collectedAt } },
  populations: [{
    queryClass: 'non-brand', summary: { answerCount: 24, mentionCoverage: rate(14, 24), citationCoverage: rate(10, 24) },
    comparison: { state: 'available', mentionCoverage: { state: 'available', previous: rate(12, 24), delta: 0.0833 }, citationCoverage: { state: 'unavailable', reason: 'incomplete' } },
    breakdown: { providers: [{ provider: 'openai', queryCount: 8, answerCount: 8, mentionCoverage: rate(6, 8), citationCoverage: rate(5, 8) }] },
  }],
}
/** What the overview borrows from the other pages: nothing, unless a test hands some over. */
type Around = Partial<Record<'visibility' | 'clicks' | 'links' | 'queries' | 'pages', unknown>>
function stubAround(around: Around) {
  const own = globalThis.fetch
  const page = { rows: [], totalMatching: 0, truncated: false, window: { startDate: null, endDate: null, latestDataDate: null, daysSinceLatestData: null } }
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith('/visibility-report')) return json(around.visibility ?? { selection: { measurement: { completedAt: null } }, populations: [] })
    if (url.pathname.endsWith('/gsc/performance/daily')) return json(around.clicks ?? { totals: { clicks: 0, impressions: 0, ctr: 0, position: null, positionDays: 0, days: 0 }, daily: [] })
    if (url.pathname.endsWith('/gsc/query-totals')) return json(around.queries ?? page)
    if (url.pathname.endsWith('/gsc/top-pages')) return json(around.pages ?? page)
    if (url.pathname.endsWith('/trends') && url.searchParams.has('surface')) return json(around.links ?? { project: 'example', surface: 'backlinks', window: null, startDate: null, endDate: null, groups: [] })
    return own(request)
  })
}
const clients: QueryClient[] = []
afterEach(() => {
  cleanup()
  clients.splice(0).forEach(client => client.clear())
  vi.unstubAllGlobals()
  delete window.__CANONRY_CONFIG__
})

function ObserveAeroView({ onContext }: { onContext: (context: AgentViewContext) => void }) {
  const value = useAeroView('example', { view: 'seo' })
  const contextStr = JSON.stringify(value)
  useEffect(() => { onContext(JSON.parse(contextStr) as AgentViewContext) }, [onContext, contextStr])
  return null
}

async function mount(
  profileId: string | null = 'simple', runId?: string, extra: Record<string, string> = {},
  { accountRole, onAeroContext, client = createQueryClient(), around = {} }: { around?: Around; accountRole?: 'admin' | 'viewer'; onAeroContext?: (context: AgentViewContext) => void; client?: QueryClient } = {},
) {
  client.setDefaultOptions({ queries: { retry: false, gcTime: 0, staleTime: Infinity }, mutations: { retry: false } })
  clients.push(client)
  stubAround(around)
  const text = (value: unknown) => typeof value === 'string' && value ? value : undefined
  const root = createRootRoute({
    validateSearch: (search: Record<string, unknown>) => ({
      seoProfileId: text(search.seoProfileId), seoRunId: text(search.seoRunId), seoView: text(search.seoView),
      seoRegion: text(search.seoRegion), seoMarket: text(search.seoMarket),
      seoShow: text(search.seoShow), seoSort: text(search.seoSort), seoQ: text(search.seoQ),
      seoBand: text(search.seoBand), seoGroup: text(search.seoGroup), seoGapKind: text(search.seoGapKind),
      seoTrendDays: seoTrendDaysSchema.safeParse(Number(search.seoTrendDays)).data,
      seoTrendMetric: seoTrendMetricSchema.safeParse(search.seoTrendMetric).data,
      seoTrendKeyword: seoTrendKeywordSchema.safeParse(search.seoTrendKeyword).data,
      seoDemandKeyword: text(search.seoDemandKeyword),
      seoDemandPage: Number(search.seoDemandPage) || undefined,
    }),
  })
  const route = createRoute({ getParentRoute: () => root, path: '/projects/$projectName/seo-data', component: () => <SeoDataSection projectName="example" projectDomain="https://WWW.Example.com/stays/" /> })
  const search = new URLSearchParams()
  if (profileId) search.set('seoProfileId', profileId)
  if (runId) search.set('seoRunId', runId)
  for (const [key, value] of Object.entries(extra)) search.set(key, value)
  const router = createRouter({ routeTree: root.addChildren([route]), history: createMemoryHistory({ initialEntries: [`/projects/example/seo-data?${search}`] }) })
  await router.load()
  render(
    <AccountProvider account={accountRole ? { name: 'operator', role: accountRole } : null}>
      <QueryClientProvider client={client}>
        <AeroViewProvider>
          <RouterProvider router={router} />
          {onAeroContext && <ObserveAeroView onContext={onAeroContext} />}
        </AeroViewProvider>
      </QueryClientProvider>
    </AccountProvider>,
  )
  return { client, router }
}

function selectReport(name: string) {
  fireEvent.click(screen.getByRole('tab', { name, exact: true }))
}

const busy = () => json({ error: { code: 'INTERNAL_ERROR', message: 'Database is busy' } }, 500)

/** A list that did not load says so, never that nothing matches. Try again reads it once `recover` has run. */
async function retryList(what: string, recover: () => void) {
  const alert = (await screen.findByText(`Could not load ${what}: Database is busy`)).closest('[role="alert"]') as HTMLElement
  expect(screen.queryByText(/^No matching/)).toBeNull()
  recover()
  fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
}

test('SEO opens on Overview trends and keeps detail reads pinned to the selected site and refresh', async () => {
  pinClockIn2026()
  const reads: URL[] = []
  const aeroContexts: AgentViewContext[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    reads.push(url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple, advanced] })
    const profile = url.searchParams.get('profileId') === 'advanced' ? advanced : simple
    if (url.pathname.endsWith('/overview')) return json(overview(profile))
    if (url.pathname.endsWith('/trends')) {
      return profile.id === advanced.id
        ? trendEvidence(url, {
            profileId: advanced.id,
            scope: advanced.scope,
            target: advanced.targets[0]!,
            locationCode: advanced.locationCode,
            languageCode: advanced.languageCode,
            points: [
              { ...firstTrendPoint, organicKeywords: 12, inTop10: 2, estimatedOrganicTraffic: 15 },
              { ...lastTrendPoint, runId: 'saved-advanced', organicKeywords: 20, inTop10: 4, estimatedOrganicTraffic: 30 },
            ],
          })
        : trendEvidence(url)
    }
    if (url.pathname.endsWith('/ranked-keywords')) {
      return json({
        runId: `saved-${profile.id}`,
        total: 1,
        limit: 25,
        offset: 0,
        items: [{ ...ranked, keyword: profile.id === 'advanced' ? 'mot clé français' : 'saved keyword', target: profile.targets[0] }],
      })
    }
    throw new Error(`Unexpected request ${request.method} ${url.pathname}`)
  })

  const { router } = await mount(null, undefined, {}, { onAeroContext: ctx => aeroContexts.push(ctx) })

  await screen.findByText('example.com · Google, United States · Updated Oct 20')
  expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeTruthy()

  // Numbers, then a chart of the updates that measured them.
  const google = screen.getByRole('region', { name: 'On Google' })
  await within(google).findByText('was 488 on Jul 20')
  expect(google.textContent).toContain('Ranked searches721')
  expect(google.textContent).toContain('Estimated visits98was 62 on Jul 20')
  const visits = screen.getByRole('table', { name: 'Estimated visits a month over time' })
  expect(within(visits).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['62', '98'])
  // This source does not split its searches by position, so their total stands in.
  expect(within(screen.getByRole('table', { name: 'Searches you rank for over time' })).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['488', '721'])
  // Nothing on this page speaks of figures the site does not have.
  expect(screen.queryByRole('region', { name: 'In AI answers' })).toBeNull()
  expect(within(google).queryByText('Clicks')).toBeNull()

  // Period menu switches to 30d and shows the single-reading note.
  fireEvent.click(screen.getByRole('button', { name: 'Last 180 days' }))
  fireEvent.click(within(screen.getByRole('menu', { name: 'Time period' })).getByRole('menuitemradio', { name: 'Last 30 days' }))
  await screen.findByText('Too few updates in this period for a chart. Pick a longer one.')
  expect(google.textContent).toContain('Ranked searches721')
  expect(reads.filter(url => url.pathname.endsWith('/trends')).map(url => Object.fromEntries(url.searchParams))).toEqual([
    { profileId: 'simple', days: '180' },
    { profileId: 'simple', days: '30' },
  ])
  await waitForState(() => expect(aeroContexts.at(-1)).toEqual({ view: 'seo', seoProfileId: 'simple', seoView: 'overview' }))

  // Where you rank side rail from overview.summary.
  const rail = screen.getByRole('complementary', { name: 'Where you rank' })
  expect(within(rail).getByText('Top 3')).toBeTruthy()
  expect(within(rail).getByText('28')).toBeTruthy()
  expect(within(rail).getByText('All 721 searches')).toBeTruthy()

  // The searches have a report of their own.
  selectReport('Searches')
  const table = await screen.findByRole('table', { name: 'Searches you rank for' })
  expect(within(table).getByText('saved keyword')).toBeTruthy()
  expect(within(table).getByText('/saved')).toBeTruthy()
  const initialRead = reads.find(url => url.pathname.endsWith('/ranked-keywords') && url.searchParams.get('limit') === '10')!
  expect(Object.fromEntries(initialRead.searchParams)).toEqual({ profileId: 'simple', runId: 'saved-simple', limit: '10', offset: '0', sort: '-traffic', includeSearchConsole: 'true' })

  // Switching sites via Site menu updates seoProfileId and pins reads to the chosen site's profile & run.
  fireEvent.click(screen.getByRole('button', { name: 'example.com' }))
  fireEvent.click(within(screen.getByRole('menu', { name: 'Site' })).getByRole('menuitemradio', { name: 'fr.example.com' }))
  await waitForState(() => expect(router.state.location.search.seoProfileId).toBe('advanced'))
  expect(await screen.findByText('fr.example.com · Google, France · Updated Oct 20')).toBeTruthy()
  // Another site opens on its own overview.
  expect(screen.getByRole('tab', { name: 'Overview', selected: true })).toBeTruthy()
  selectReport('Searches')
  const advancedTable = await screen.findByRole('table', { name: 'Searches you rank for' })
  expect(await within(advancedTable).findByText('mot clé français')).toBeTruthy()
  expect(within(advancedTable).queryByText('saved keyword')).toBeNull()
  const advancedRead = reads.find(url => url.pathname.endsWith('/ranked-keywords') && url.searchParams.get('profileId') === 'advanced')!
  expect(advancedRead.searchParams.get('runId')).toBe('saved-advanced')
})

test('SEO keeps the period menu when a 30d window has no rankings and recovers when returning to 180d', async () => {
  pinClockIn2026()
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple] })
    if (url.pathname.endsWith(`/runs/${saved.id}`)) {
      return json({
        ...saved,
        tasks: [],
        results: { keywordMetrics: [], rankedKeywords: [], domainIntelligence: [], marketRankings: [] },
        resultCounts: { keywordMetrics: 0, rankedKeywords: 0, domainIntelligence: 0, marketRankings: 0 },
        resultsTruncated: false,
      })
    }
    if (url.pathname.endsWith('/overview')) {
      return json({
        ...overview(simple),
        evidenceRun: { ...saved, status: SeoRunStatuses.partial },
        summary: null,
        domainIntelligenceCount: 0,
      })
    }
    if (url.pathname.endsWith('/trends')) {
      const recent = url.searchParams.get('days') === '30'
      const older = { ...firstTrendPoint, inTop10: null, estimatedOrganicTraffic: null, organicKeywords: 488 }
      const next = { ...older, observedAt: '2026-08-20T12:00:00Z', runId: 'august', organicKeywords: 521 }
      return trendEvidence(url, {
        points: recent ? [{ ...trendGap, observedAt: '2026-10-20T12:00:00Z' }] : [{ ...older, estimatedOrganicTraffic: 61.5 }, next, { ...trendGap, observedAt: '2026-10-20T12:00:00Z' }],
        hasRankingReadings: true,
        changes: {
          inTop10: null, page1: null, estimatedOrganicTraffic: null,
          organicKeywords: recent ? null : { difference: 33, ratio: null, tone: 'better', basis: { type: 'first-in-window', date: '2026-07-20', observedAt: older.observedAt, label: null } },
        },
      })
    }
    if (url.pathname.endsWith('/ranked-keywords')) return json({ runId: saved.id, total: 0, limit: 10, offset: 0, items: [] })
    throw new Error(`Unexpected sparse trend request ${request.method} ${url.pathname}`)
  })

  await mount()

  const timeline = await screen.findByRole('table', { name: 'Searches you rank for over time' })
  expect(within(timeline).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['488', '521'])
  expect(screen.getByText('example.com · Google, United States · Updated Oct 20')).toBeTruthy()
  expect(screen.getByText('Partial results')).toBeTruthy()

  // Switch to 30d: no measured reading in window, yet PeriodMenu stays visible.
  fireEvent.click(screen.getByRole('button', { name: 'Last 180 days' }))
  fireEvent.click(within(screen.getByRole('menu', { name: 'Time period' })).getByRole('menuitemradio', { name: 'Last 30 days' }))
  await screen.findByText('Too few updates in this period for a chart. Pick a longer one.')

  const periodTrigger = screen.getByRole('button', { name: 'Last 30 days' })
  fireEvent.click(periodTrigger)
  fireEvent.click(within(screen.getByRole('menu', { name: 'Time period' })).getByRole('menuitemradio', { name: 'Last 180 days' }))
  const recovered = await screen.findByRole('table', { name: 'Searches you rank for over time' })
  expect(within(recovered).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['488', '521'])
})

test('Search demand reads saved keyword metrics, filters locally, and expands/collapses rows across report switches', async () => {
  pinClockIn2026()
  const reads: URL[] = []
  const demand: SeoKeywordMetrics = {
    keyword: 'example keyword', searchVolume: 950, cpcUsd: 1.5, adCompetition: null, keywordDifficulty: 32,
    searchIntent: 'informational', coreKeyword: null,
    monthlySearches: [{ year: 2026, month: 9, searchVolume: 950 }],
    provenance: { ...source, dataset: 'dataforseo_labs/google/keyword_metrics' },
  }
  let failing = true
  const secondSearch: SeoKeywordMetrics = {
    ...demand, keyword: 'solar installer', searchVolume: 25, cpcUsd: null, keywordDifficulty: null, searchIntent: null,
  }
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    reads.push(url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple] })
    if (url.pathname.endsWith(`/runs/${saved.id}`)) {
      return json({
        ...saved,
        tasks: [],
        results: { keywordMetrics: [], rankedKeywords: [], domainIntelligence: [], marketRankings: [] },
        resultCounts: { keywordMetrics: 0, rankedKeywords: 0, domainIntelligence: 0, marketRankings: 0 },
        resultsTruncated: false,
      })
    }
    if (url.pathname.endsWith('/overview')) {
      return json({
        ...overview(simple),
        summary: null,
        domainIntelligenceCount: 0,
        rankedKeywordCount: 1,
        keywordMetricsCount: 27,
      })
    }
    if (url.pathname.endsWith('/trends')) return trendEvidence(url, { points: [trendGap], hasRankingReadings: false })
    if (url.pathname.endsWith('/ranked-keywords')) return json({ runId: saved.id, total: 1, limit: 10, offset: 0, items: [ranked] })
    if (url.pathname.endsWith('/keyword-metrics')) {
      if (failing) return busy()
      const offset = Number(url.searchParams.get('offset'))
      const items = offset === 0
        ? [demand, ...Array.from({ length: 25 }, (_, index) => ({ ...demand, keyword: `solar panel ${index + 1}` })), secondSearch]
        : []
      return json({ runId: saved.id, total: 27, limit: 100, offset, items })
    }
    throw new Error(`Unexpected search demand request ${request.method} ${url.pathname}`)
  })

  const { router } = await mount('simple', saved.id)

  await screen.findByRole('tab', { name: 'Demand' })
  selectReport('Demand')
  await retryList('search demand', () => { failing = false })

  const table = await screen.findByRole('table', { name: '27 searches' })
  expect(await within(table).findByText('example keyword')).toBeTruthy()
  expect((await within(table).findAllByText('$1.50')).length).toBeGreaterThanOrEqual(1)
  expect(within(table).getAllByText('32').length).toBeGreaterThanOrEqual(1)
  expect(within(table).getAllByText('Informational').length).toBeGreaterThanOrEqual(1)

  const read = reads.find(url => url.pathname.endsWith('/keyword-metrics'))!
  expect(Object.fromEntries(read.searchParams)).toMatchObject({ profileId: 'simple', runId: 'saved-simple' })

  // Reveal all 27 rows, see 'Not known' for nulls, then search & switch reports keeping seoRunId.
  fireEvent.click(screen.getByRole('button', { name: 'Show all 27 searches' }))
  expect(within(table).getByText('solar installer')).toBeTruthy()
  expect(within(table).getAllByText('Not known').length).toBeGreaterThanOrEqual(2)

  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a search' }), { target: { value: 'solar installer' } })
  expect(within(table).getByText('solar installer')).toBeTruthy()
  expect(within(table).queryByText('example keyword')).toBeNull()

  selectReport('Searches')
  await screen.findByRole('table', { name: 'Searches you rank for' })
  expect(router.state.location.search.seoRunId).toBe(saved.id)
})

test('a project with only search demand charts it by month and offers rankings only to a reader who can add them', async () => {
  pinClockIn2026()
  let profile: SeoProfile = { ...simple, capabilities: ['keyword-metrics'], targets: [] }
  let mayWrite = false
  let mayRead = true
  const writes: { path: string; body: unknown }[] = []
  const row = (keyword: string, searchVolume: number | null, keywordDifficulty: number | null): SeoKeywordMetrics => ({
    keyword, searchVolume, cpcUsd: null, adCompetition: null, keywordDifficulty, searchIntent: 'commercial', coreKeyword: null, monthlySearches: [], provenance: source,
  })
  const month = (number: number, searchVolume: number) => ({ year: 2026, month: number, searchVolume })
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (request.method !== 'GET') {
      const body = await request.json() as { profile: SeoProfile }
      writes.push({ path: url.pathname, body })
      if (request.method === 'PUT') {
        profile = { ...profile, ...body.profile, revision: 2 }
        return json(profile)
      }
      return json({ token: 'size', profileRevision: profile.revision, profileId: profile.id, taskCount: 3, capabilities: profile.capabilities, availability: 'ready', reason: null, expiresAt: '2026-12-31T00:00:00Z' })
    }
    if (url.pathname.endsWith('/context')) return json({
      ...context, access: { canRun: mayWrite, canWrite: mayWrite },
      connections: context.connections.map(item => ({ ...item, capabilities: mayRead ? item.capabilities : ['keyword-metrics'] })),
    })
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [profile] })
    if (url.pathname.endsWith('/profiles/simple')) return json(profile)
    if (url.pathname.endsWith('/overview')) return json({ ...overview({ ...profile, capabilities: ['keyword-metrics'] }), keywordMetricsCount: 3,
      demand: {
        monthly: { points: [month(7, 1200), month(8, 400), month(9, 910)], searchCount: 2, totalSearchCount: 3, latest: month(9, 910), busiest: month(7, 1200) },
        difficulty: { easy: 1, medium: 0, hard: 1 }, top: [{ keyword: 'busy search', searchVolume: 900, keywordDifficulty: 5 }, { keyword: 'quiet search', searchVolume: 10, keywordDifficulty: 60 }],
      },
    })
    if (url.pathname.endsWith('/keyword-metrics')) return json({
      runId: saved.id, total: 3, limit: 100, offset: 0,
      items: [row('quiet search', 10, 60), row('unknown search', null, null), row('busy search', 900, 5)],
      monthlyDemand: { points: [month(7, 1200), month(8, 400), month(9, 910)], searchCount: 2, totalSearchCount: 3, latest: month(9, 910), busiest: month(7, 1200) },
    })
    throw new Error(`Unexpected demand-only request ${request.method} ${url.pathname}`)
  })

  await mount('simple', undefined, {}, { around: { visibility: aiAnswers, clicks: {
    totals: { clicks: 749, impressions: 11501, ctr: 0.065, position: 8.2, positionDays: 2, days: 2 },
    daily: [{ date: '2026-10-18', clicks: 20, impressions: 300, ctr: 0.06, position: 8 }, { date: '2026-10-19', clicks: 28, impressions: 320, ctr: 0.08, position: 8.4 }],
  }, queries: { rows: [{ query: 'roof cost', clicks: 378, impressions: 900, ctr: 0.4, position: 7.34, days: 9, source: 'google' }], totalMatching: 1, truncated: false } } })
  // The same page without rankings: Search Console and search demand fill it.
  const google = await screen.findByRole('region', { name: 'On Google' })
  await within(google).findByText('749')
  expect(within(google).getAllByRole('term').map(term => term.textContent)).toEqual(['Clicks', 'Impressions', 'Monthly volume', 'Average position'])
  expect(google.textContent).toContain('Monthly volume910in Sep')
  const answers = screen.getByRole('region', { name: 'In AI answers' })
  expect(answers.textContent).toContain('Mentioned58.3%')
  expect(answers.textContent).toContain('8.3 pts')
  expect(within(answers).getByRole('table').textContent).toContain('OpenAI75.0%62.5%')
  expect(within(screen.getByRole('table', { name: 'Monthly volume of your searches' })).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['1,200', '400', '910'])
  expect(within(screen.getByRole('table', { name: 'Clicks from Google each day' })).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['20', '28'])
  expect(within(screen.getByRole('complementary', { name: 'How hard your searches are' })).getAllByRole('listitem').map(item => item.textContent)).toEqual(['Easy1', 'Medium0', 'Hard1'])
  expect(within(screen.getByRole('table', { name: 'Queries people clicked' })).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['roof cost', '378', '7.3'])
  expect(document.body.textContent).not.toMatch(/ranking/i)
  fireEvent.click(screen.getByRole('link', { name: 'All searches' }))
  // The server's months and totals, with the searches they cover.
  expect(await screen.findByRole('img', { name: 'Monthly volume per month' })).toBeTruthy()
  expect(screen.getByText('in Sep 2026, 2 of 3 searches')).toBeTruthy()
  expect(screen.getByText('1,200 searches')).toBeTruthy()
  // What we have not read is not the reader's concern when they cannot change it.
  expect(document.body.textContent).not.toMatch(/ranking/i)
  // Strongest first, a missing value last in either direction.
  const names = () => within(screen.getByRole('table', { name: '3 searches' })).getAllByRole('row').slice(1).map(item => within(item).getAllByRole('cell')[0]!.textContent)
  expect(names()).toEqual(['busy search', 'quiet search', 'unknown search'])
  fireEvent.click(screen.getByRole('button', { name: 'Volume' }))
  expect(names()).toEqual(['quiet search', 'busy search', 'unknown search'])
  fireEvent.click(screen.getByRole('button', { name: 'Difficulty' }))
  expect(names()).toEqual(['quiet search', 'busy search', 'unknown search'])
  cleanup()

  mayWrite = true
  mayRead = false
  await mount()
  await screen.findByRole('complementary', { name: 'How hard your searches are' })
  expect(screen.queryByRole('button', { name: 'Add rankings' })).toBeNull()
  cleanup()

  mayRead = true
  await mount()
  fireEvent.click(await screen.findByRole('button', { name: 'Add rankings' }))
  expect(writes).toEqual([])
  fireEvent.click(within(await screen.findByRole('dialog', { name: 'Add rankings' })).getByRole('button', { name: 'Continue' }))
  // Saved for free with the demand report kept, and the priced panel follows. Nothing has started.
  await screen.findByText('Search demand, Your rankings')
  expect(writes[0]).toMatchObject({
    path: '/api/v1/projects/example/seo/profiles/simple',
    body: { expectedRevision: 1, profile: { capabilities: ['keyword-metrics', 'ranked-keywords', 'domain-intelligence'], targets: [{ kind: 'domain', value: 'example.com', includeSubdomains: true }] } },
  })
  expect(writes.map(write => write.path.split('/').at(-1))).toEqual(['simple', 'refresh-intents'])
  expect(screen.getByText('Google rankings arrive with the next update')).toBeTruthy()
})

test('organic research reads Search competitors and Gaps without write controls or mutations', async () => {
  pinClockIn2026()
  const reads: URL[] = []
  let failing = true
  vi.stubGlobal('fetch', async (request: Request) => {
    expect(request.method).toBe('GET')
    const url = new URL(request.url)
    reads.push(url)
    if (url.pathname.endsWith('/context')) return json({ ...context, access: { canRun: false, canWrite: false } })
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [research] })
    if (url.pathname.endsWith('/overview')) {
      return json({
        ...overview(research),
        summary: null,
        competitorCount: 1,
        keywordGapCount: 38,
        keywordGapCounts: { missing: 0, outranked: 26, shared: 12 },
      })
    }
    if (failing && /\/(?:seo\/competitors|keyword-gaps)$/.test(url.pathname)) return busy()
    if (url.pathname.endsWith('/seo/competitors')) {
      return json({
        runId: 'saved-research',
        total: 1,
        limit: 100,
        offset: 0,
        items: [{
          target: research.targets[0], domain: 'rival.com',
          sharedKeywords: 0, averagePosition: null, organicKeywords: 300, estimatedOrganicTraffic: 1250, provenance: source,
        }],
      })
    }
    if (url.pathname.endsWith('/keyword-gaps')) {
      const [limit, offset] = ['limit', 'offset'].map(name => Number(url.searchParams.get(name)))
      const gap = (keyword: string, kind: string) => ({
        target: research.targets[0], competitor: research.competitors![0], keyword,
        targetRankOrganic: 13, competitorRankOrganic: 4, targetUrl: 'https://example.com/ranking',
        competitorUrl: 'https://rival.com/ranking', searchVolume: 0, keywordDifficulty: null, cpcUsd: null,
        kind, rankGap: 9, provenance: source,
      })
      // Asked for the searches you rank higher on, the server also lists the ones you do not. The twelfth comes late.
      const both = Array.from({ length: 112 }, (_, index) => index < 11 || index === 105 ? gap(`higher ${index + 1}`, 'shared') : gap(`lower ${index + 1}`, 'outranked'))
      return json(url.searchParams.get('kind') === 'shared'
        ? { runId: 'saved-research', total: both.length, limit, offset, items: both.slice(offset, offset! + limit!) }
        : { runId: 'saved-research', total: 26, limit, offset, items: [gap('organic comparison', 'outranked')] })
    }
    throw new Error(`Unexpected research request ${url.pathname}`)
  })

  await mount('research')

  await screen.findByRole('tab', { name: 'Competitors' })
  selectReport('Competitors')
  const competitors = await screen.findByRole('table', { name: 'Rank for the same searches' })
  await retryList('the search competitors', () => { failing = false })
  expect(await within(competitors).findByText('rival.com')).toBeTruthy()
  expect(within(competitors).getByText('0')).toBeTruthy()
  expect(within(competitors).getByText('1,250')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Track' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Update' })).toBeNull()

  failing = true
  selectReport('Gaps')
  const gaps = await screen.findByRole('table', { name: 'Search gaps' })
  await retryList('the keyword gaps', () => { failing = false })
  expect(screen.getByRole('tab', { name: /^They rank higher\s*26$/, selected: true })).toBeTruthy()
  expect((await within(gaps).findAllByText('organic comparison')).length).toBeGreaterThanOrEqual(1)
  expect(within(gaps).getAllByText('13').length).toBeGreaterThanOrEqual(1)
  expect(within(gaps).getAllByText('4').length).toBeGreaterThanOrEqual(1)
  expect(within(gaps).getAllByText('Not known').length).toBeGreaterThanOrEqual(1)
  expect(Object.fromEntries(reads.find(url => url.pathname.endsWith('/keyword-gaps'))!.searchParams)).toEqual({
    profileId: 'research', runId: 'saved-research', kind: 'outranked', sort: '-volume', limit: '10', offset: '0',
  })

  fireEvent.click(screen.getByRole('tab', { name: /^You rank higher\s*12$/ }))
  expect(await screen.findByText('Showing 10 of 12')).toBeTruthy()
  // Nobody knows how many match a search until the whole list is read, so it gives no total before that.
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a search' }), { target: { value: 'higher' } })
  await waitFor(() => expect(screen.queryByText(/^Showing/)).toBeNull())
  fireEvent.click(await screen.findByRole('button', { name: 'Show 100 more' }))
  expect(await within(gaps).findByText('higher 106')).toBeTruthy()
  expect(within(gaps).queryByText(/^lower/)).toBeNull()
  expect(screen.queryByRole('button', { name: /^Show (all|100 more)/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
  expect(screen.getByText('Showing 10 of 12')).toBeTruthy()
})

test.each([SeoRunStatuses.completed, SeoRunStatuses.partial, null])('selected profile freshness uses its %s evidence, never another profile completion', async status => {
  pinClockIn2026()
  const selectedFinishedAt = '2026-10-18T12:00:00Z'
  const selectedOverview = overview(advanced)
  selectedOverview.status.lastCompletedAt = '2026-10-22T12:00:00Z'
  selectedOverview.evidenceRun = status ? { ...saved, id: 'saved-advanced', profileId: advanced.id, scope: advanced.scope, status, finishedAt: selectedFinishedAt } : null
  selectedOverview.evidenceRunId = selectedOverview.evidenceRun?.id ?? null
  selectedOverview.latestRun = selectedOverview.evidenceRun
  selectedOverview.summary = null
  selectedOverview.rankedKeywordCount = status ? 1 : 0
  let release!: () => void
  const slow = new Promise<void>(resolve => { release = resolve })
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple, advanced] })
    if (url.pathname.endsWith('/overview')) {
      await slow
      return json(selectedOverview)
    }
    if (url.pathname.endsWith('/trends')) return trendEvidence(url, { profileId: advanced.id, points: [], hasRankingReadings: false })
    if (url.pathname.endsWith('/ranked-keywords')) return json({ runId: 'saved-advanced', total: 1, limit: 10, offset: 0, items: [ranked] })
    throw new Error(`Unexpected request ${url.pathname}`)
  })

  await mount('advanced')

  // Until the saved results are read, nobody can say when they were updated.
  await screen.findByText('fr.example.com · Google, France')
  release()

  if (status) {
    await screen.findByText('fr.example.com · Google, United States · Updated Oct 18')
    expect(screen.queryByText(/Oct 22/)).toBeNull()
    expect(screen.queryByText('Partial results') !== null).toBe(status === SeoRunStatuses.partial)
  } else {
    await screen.findByRole('heading', { name: 'No search data yet' })
    expect(screen.getByText('fr.example.com · Google, France · Never updated')).toBeTruthy()
  }
})

test.each([
  { hasSavedProfile: false, demo: false, role: 'admin' as const },
  { hasSavedProfile: false, demo: false, role: 'viewer' as const },
  { hasSavedProfile: true, demo: false, role: 'admin' as const },
  { hasSavedProfile: true, demo: true, role: 'admin' as const },
  { hasSavedProfile: true, demo: false, role: 'viewer' as const },
])('unconfigured SEO preserves evidence and gates Update by role and demo ($hasSavedProfile, $demo, $role)', async ({ hasSavedProfile, demo, role }) => {
  pinClockIn2026()
  if (demo) window.__CANONRY_CONFIG__ = { demo: { enabled: true, readOnly: true, sampleData: true } }
  const reason = 'SEO execution is not configured on this host.'
  const writes: string[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    if (request.method !== 'GET') writes.push(request.url)
    const url = new URL(request.url)
    if (url.pathname.endsWith('/context')) {
      return json({
        ...context,
        available: false,
        reason,
        access: { canWrite: role === 'admin', canRun: role === 'admin' },
        connections: [],
        scopes: [{ ...context.scopes[0], supported: false, capabilities: [], reason }],
      })
    }
    if (url.pathname.endsWith('/profiles')) return json({ profiles: hasSavedProfile ? [simple] : [] })
    if (hasSavedProfile && url.pathname.endsWith('/overview')) {
      const value = overview(simple)
      return json({ ...value, status: { ...value.status, available: false, reason, capabilities: [] } })
    }
    if (hasSavedProfile && url.pathname.endsWith('/trends')) return trendEvidence(url)
    if (hasSavedProfile && url.pathname.endsWith('/ranked-keywords')) return json({ runId: saved.id, total: 1, limit: 10, offset: 0, items: [ranked] })
    throw new Error(`Unexpected unconfigured-source request ${request.method} ${url.pathname}`)
  })

  await mount(hasSavedProfile ? simple.id : null, undefined, { seoView: 'searches' }, { accountRole: role })

  if (hasSavedProfile) {
    await screen.findByText('saved keyword')
    expect(screen.getByRole('region', { name: 'SEO' })).toBeTruthy()
    if (demo || role === 'viewer') {
      expect(screen.queryByRole('button', { name: 'Update' })).toBeNull()
    } else {
      fireEvent.click(screen.getByRole('button', { name: 'Update' }))
      const dialog = await screen.findByRole('dialog', { name: 'Update' })
      expect(within(dialog).getByRole('alert').textContent).toBe(reason)
      expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Update' }).disabled).toBe(true)
    }
  } else {
    await screen.findByRole('heading', { name: 'No search data yet' })
    expect(screen.queryByRole('button', { name: 'Update' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Get search data' })).toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
    // An administrator learns what is missing and gets the place to add it. Anyone else learns whom to ask.
    const add = screen.queryByRole('link', { name: 'Add an account' })
    expect(add?.getAttribute('href') ?? null).toBe(role === 'admin' ? '/settings#seo-sources' : null)
    expect(screen.queryByText(/this install has none/) !== null).toBe(role === 'admin')
    expect(screen.queryByText(/An administrator of this project can set it up/) !== null).toBe(role === 'viewer')
    expect(document.body.textContent).not.toContain('SEO execution')
  }
  expect(writes).toEqual([])
})

const DEMO = { demo: { enabled: true, readOnly: true, sampleData: true } }

// The start saves settings and leads to a paid update, so it takes both rights. An update of saved settings takes one.
test.each([
  { who: 'an administrator', start: true, update: true },
  { who: 'an account that is no administrator', accountRole: 'viewer' as const, start: false, update: false },
  { who: 'access without paid checks', access: { canRun: false, canWrite: true }, start: false, update: false },
  { who: 'access without writing', access: { canRun: true, canWrite: false }, start: false, update: true },
  { who: 'an embed', config: { embed: { enabled: true } }, start: false, update: false },
  { who: 'the public demo', config: DEMO, start: false, update: false },
])('$who gets the first start of SEO: $start, an update: $update', async ({ accountRole, access = context.access, config, start, update }) => {
  pinClockIn2026()
  window.__CANONRY_CONFIG__ = config
  let profiles: SeoProfile[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    expect(request.method).toBe('GET')
    const url = new URL(request.url)
    if (url.pathname.endsWith('/context')) return json({ ...context, access })
    if (url.pathname.endsWith('/profiles')) return json({ profiles })
    if (url.pathname.endsWith('/overview')) return json(overview(simple))
    if (url.pathname.endsWith('/trends')) return trendEvidence(url)
    if (url.pathname.endsWith('/ranked-keywords')) return json({ runId: saved.id, total: 1, limit: 10, offset: 0, items: [ranked] })
    throw new Error(`Unexpected request ${request.method} ${url.pathname}`)
  })

  await mount(null, undefined, {}, { accountRole })
  await screen.findByRole('heading', { name: 'No search data yet' })
  expect(screen.queryByRole('button', { name: 'Get search data' }) !== null).toBe(start)
  cleanup()

  profiles = [simple]
  await mount(simple.id, undefined, { seoView: 'searches' }, { accountRole })
  await screen.findByText('saved keyword')
  expect(screen.queryByRole('button', { name: 'Update' }) !== null).toBe(update)
})

test('an install that hides its links to Canonry still leads to its own Settings', async () => {
  window.__CANONRY_CONFIG__ = { dashboard: { showResourceLinks: false } }
  vi.stubGlobal('fetch', async (request: Request) => request.url.endsWith('/context')
    ? json({ ...context, available: false, connections: [] })
    : json({ profiles: [] }))
  await mount(null)
  await screen.findByRole('heading', { name: 'No search data yet' })
  expect(screen.getByText(/this install has none that covers a whole site/)).toBeTruthy()
  expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(['/settings#seo-sources'])
})

test('an ambiguous update retry reuses its idempotencyKey and a failed overview read keeps saved evidence visible', async () => {
  pinClockIn2026()
  const requests: Array<{ url: URL; body: unknown }> = []
  let syncing = false
  let statusReadable = true
  let attempts = 0
  const running: SeoRun = { ...saved, id: 'new-refresh', status: 'running', completedTasks: 0, finishedAt: null }
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    const body: unknown = request.method === 'POST' ? await request.json() : null
    requests.push({ url, body })
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple] })
    if (url.pathname.endsWith(`/runs/${saved.id}`)) {
      return json({
        ...saved,
        tasks: [],
        results: { keywordMetrics: [], rankedKeywords: [], domainIntelligence: [], marketRankings: [] },
        resultCounts: { keywordMetrics: 0, rankedKeywords: 0, domainIntelligence: 0, marketRankings: 0 },
        resultsTruncated: false,
      })
    }
    if (url.pathname.endsWith('/overview')) {
      return statusReadable
        ? json(overview(simple, syncing ? running : saved))
        : json({ error: { code: 'INTERNAL_ERROR', message: 'Refresh status unavailable' } }, 503)
    }
    if (url.pathname.endsWith('/trends')) return trendEvidence(url)
    if (url.pathname.endsWith('/ranked-keywords')) return json({ runId: saved.id, total: 1, limit: 10, offset: 0, items: [ranked] })
    if (url.pathname.endsWith('/refresh-intents')) {
      return json({
        token: 'bounded-intent', expiresAt: '2026-10-23T12:00:00Z',
        profileId: simple.id, profileRevision: 1, taskCount: 3,
        targets: simple.targets, capabilities: simple.capabilities, availability: 'ready', reason: null,
      })
    }
    if (url.pathname.endsWith('/sync')) {
      attempts += 1
      if (attempts === 1) throw new TypeError('Connection interrupted')
      syncing = true
      statusReadable = false
      return json(running)
    }
    throw new Error(`Unexpected request ${request.method} ${url.pathname}`)
  })

  await mount()
  fireEvent.click(await screen.findByRole('button', { name: 'Update' }))
  const dialog = await screen.findByRole('dialog', { name: 'Update' })
  await within(dialog).findByText('3 searches')
  expect(dialog.textContent).toContain('Your rankings')
  expect(dialog.textContent).toContain('Charges may apply')
  expect(attempts).toBe(0)

  fireEvent.click(within(dialog).getByRole('button', { name: 'Update' }))
  expect((await within(dialog).findByRole('alert')).textContent).toContain('Connection interrupted')
  expect((await within(dialog).findByRole('alert')).textContent).toContain('Try again sends the same request, so it never starts a second update.')

  fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }))
  expect((await screen.findByText('Could not load the ranking totals: Refresh status unavailable')).closest('[role="alert"]')).toBeTruthy()
  // Saved evidence stays visible even while status polling fails.
  expect(screen.getAllByText('721').length).toBeGreaterThanOrEqual(1)

  statusReadable = true
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(screen.queryByText(/Refresh status unavailable/)).toBeNull())

  expect(requests.filter(request => request.url.pathname.endsWith('/refresh-intents'))).toHaveLength(1)
  const syncs = requests.filter(request => request.url.pathname.endsWith('/sync'))
  expect(syncs).toHaveLength(2)
  expect(syncs[0]!.body).toEqual(syncs[1]!.body)
  expect(syncs[0]!.body).toEqual({ quoteToken: 'bounded-intent', idempotencyKey: expect.any(String) })
})

test('read-only access keeps source evidence available and never exposes write actions or vendor details', async () => {
  pinClockIn2026()
  const methods: string[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    methods.push(request.method)
    const url = new URL(request.url)
    if (url.pathname.endsWith('/context')) {
      return json({
        ...context,
        access: { canRun: false, canWrite: false },
        scopes: [{ ...context.scopes[1], supported: false, reason: 'Exact host cannot be used for domain comparison.' }],
      })
    }
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [advanced] })
    if (url.pathname.endsWith('/overview')) return json(overview(advanced))
    if (url.pathname.endsWith('/trends')) return trendEvidence(url, { profileId: advanced.id, points: [], hasRankingReadings: false })
    if (url.pathname.endsWith('/ranked-keywords')) return json({ runId: 'saved-advanced', total: 1, limit: 10, offset: 0, items: [ranked] })
    throw new Error(`Unexpected request ${request.method} ${url.pathname}`)
  })

  await mount('advanced', undefined, { seoView: 'searches' })

  const table = await screen.findByRole('table', { name: 'Searches you rank for' })
  expect(within(table).getByText('saved keyword')).toBeTruthy()
  expect(within(table).getByText('/saved').getAttribute('title')).toBe(ranked.url)
  expect(screen.queryByRole('button', { name: 'Update' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Get search data' })).toBeNull()
  expect(document.body.textContent).not.toMatch(/request cost|budget|billing|receipt|spend|dataforseo/i)
  expect(methods.every(method => method === 'GET')).toBe(true)
})

test.each([404, 503])('an unavailable refresh (%s) keeps navigation and waits for explicit recovery before loading latest evidence', async status => {
  const reads: URL[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    reads.push(url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple, advanced] })
    if (url.pathname.endsWith('/runs/missing')) {
      return json({
        error: {
          code: status === 404 ? 'NOT_FOUND' : 'SERVICE_UNAVAILABLE',
          message: status === 404 ? 'SEO refresh not found.' : 'Refresh history is temporarily unavailable.',
        },
      }, status)
    }
    if (url.pathname.endsWith('/overview')) return json(overview(simple))
    if (url.pathname.endsWith('/trends')) return trendEvidence(url)
    if (url.pathname.endsWith('/ranked-keywords')) return json({ runId: saved.id, total: 1, limit: 10, offset: 0, items: [ranked] })
    throw new Error(`Unexpected refresh recovery request ${request.method} ${url.pathname}`)
  })

  const { client, router } = await mount(simple.id, 'missing', { seoView: 'searches' })

  await screen.findByRole('button', { name: 'Try again' })
  await waitForState(() => expect(client.isFetching()).toBe(0))
  expect(router.state.location.search.seoRunId).toBe('missing')
  expect(reads.some(url => url.pathname.endsWith('/overview'))).toBe(false)

  fireEvent.click(screen.getByRole('button', { name: 'View latest data' }))
  await screen.findByRole('table', { name: 'Searches you rank for' })
  expect(router.state.location.search.seoRunId).toBeUndefined()
  expect(router.state.location.search.seoProfileId).toBe(simple.id)
  expect(reads.filter(url => url.pathname.endsWith('/overview')).map(url => Object.fromEntries(url.searchParams))).toEqual([{ profileId: 'simple' }])
})

test('editing a profile preserves the datasets and locale of its prior saved evidence', async () => {
  pinClockIn2026()
  const edited: SeoProfile = { ...simple, revision: 2, capabilities: ['domain-intelligence'], locationCode: 2250, languageCode: 'fr' }
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [edited] })
    if (url.pathname.endsWith('/overview')) return json({ ...overview(edited), rankedKeywordCount: 1, evidenceRun: { ...saved, capabilities: ['ranked-keywords'] } })
    if (url.pathname.endsWith('/trends')) return trendEvidence(url, { points: [lastTrendPoint] })
    if (url.pathname.endsWith('/ranked-keywords')) return json({ runId: saved.id, total: 1, limit: 10, offset: 0, items: [ranked] })
    throw new Error(`Unexpected current-profile dataset read ${url.pathname}`)
  })

  await mount('simple', undefined, { seoView: 'searches' })

  const table = await screen.findByRole('table', { name: 'Searches you rank for' })
  expect(within(table).getByText('saved keyword')).toBeTruthy()
  // Header reflects the prior saved evidence's locale (United States 2840), not the edited profile (France 2250).
  expect(screen.getByText('example.com · Google, United States · Updated Oct 20')).toBeTruthy()
})

test('a historical link with seoRunId opens SEO on that refresh evidence and lets the user return to latest', async () => {
  pinClockIn2026()
  const reads: URL[] = []
  const historic: SeoRun = { ...saved, id: 'historic', profileId: advanced.id, scope: advanced.scope, profileRevision: 1, locationCode: 2250, languageCode: 'fr' }
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    reads.push(url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple, advanced] })
    if (url.pathname.endsWith('/runs/historic')) {
      return json({
        ...historic,
        tasks: [],
        results: { keywordMetrics: [], rankedKeywords: [], domainIntelligence: [], marketRankings: [] },
        resultCounts: { keywordMetrics: 0, rankedKeywords: 0, domainIntelligence: 0, marketRankings: 0 },
        resultsTruncated: false,
      })
    }
    if (url.pathname.endsWith('/overview')) return json({ ...overview(advanced, historic), evidenceRunId: historic.id, evidenceRun: historic })
    if (url.pathname.endsWith('/ranked-keywords')) return json({ runId: historic.id, total: 1, limit: 10, offset: 0, items: [ranked] })
    throw new Error(`Unexpected request ${url.pathname}`)
  })

  const { router } = await mount(null, historic.id, { seoView: 'searches' })

  await screen.findByRole('table', { name: 'Searches you rank for' })
  expect(screen.queryByRole('dialog', { name: 'Refresh history' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Update' })).toBeNull()
  expect(reads.find(url => url.pathname.endsWith('/overview'))?.searchParams.get('runId')).toBe('historic')
  expect(reads.find(url => url.pathname.endsWith('/overview'))?.searchParams.get('profileId')).toBe(advanced.id)

  fireEvent.click(screen.getByRole('button', { name: 'View latest data' }))
  await waitForState(() => expect(router.state.location.search.seoRunId).toBeUndefined())
})

const markets: SeoProfile = {
  ...simple, id: 'markets', name: 'Market rankings', capabilities: ['market-rankings'], keywords: [], revision: 2,
  rankings: { locations: [{ key: 'metro', locationCode: 200623, label: 'Dallas-Ft. Worth, TX' }], depth: 50, device: 'mobile', searchText: 'query-without-market-region' },
}
const marketContext: SeoContext = {
  ...context,
  connections: [{ ...context.connections[0]!, capabilities: ['ranked-keywords', 'keyword-metrics', 'domain-intelligence', 'market-rankings'] }],
  scopes: [{ ...context.scopes[0]!, capabilities: ['ranked-keywords', 'keyword-metrics', 'domain-intelligence', 'market-rankings'] }],
}
const marketRun: SeoRun = { ...saved, id: 'saved-markets', profileId: 'markets', status: 'partial', capabilities: ['market-rankings'], scope: markets.scope, taskCount: 10, completedTasks: 8, failedTasks: 2, finishedAt: '2026-10-25T20:00:00Z' }
const marketSource: SeoProvenance = { ...source, dataset: 'dataforseo-serp/google/market-rankings', locationCode: 200623, device: 'mobile' }
const counts = (values: Partial<SeoMarketRankingCounts>): SeoMarketRankingCounts => ({ queries: 0, page1: 0, ranks11To20: 0, ranks21Plus: 0, notRanked: 0, partlyChecked: 0, failed: 0, cancelled: 0, needsWork: 0, rivalAhead: 0, ...values })
const totals = counts({ queries: 18, page1: 2, ranks11To20: 3, ranks21Plus: 1, notRanked: 4, partlyChecked: 6, failed: 2, needsWork: 14, rivalAhead: 5 })
const regions: SeoMarketRankingSummary['groups'] = ['Coast', 'Desert'].map((name, index) => ({
  key: name.toLowerCase(), label: `${name} Metro`, kind: 'region' as const, counts: counts({ queries: 10 + index, ranks11To20: 6 - index, rivalAhead: index * 2 }),
}))
function marketRow(queryText: string, values: Partial<SeoMarketRankingRow> = {}): SeoMarketRankingRow {
  return {
    marketKey: 'harbor', marketLabel: 'Harbor, Coast', regionKey: 'coast', regionLabel: 'Coast Metro', queryId: queryText, queryText, queryClass: 'non-brand',
    searchText: queryText, locationLabel: 'Harbor, TX', target: markets.targets[0]!, rankOrganic: null, rankAbsolute: null, url: null, depth: 50,
    searchStatus: 'completed', outcome: 'not-ranked', rivalAhead: false, competitors: [], topCompetitor: null, rankGap: null, provenance: marketSource, ...values,
  }
}
const marketRows = [
  marketRow('apartments near the harbor', { rankOrganic: 11, rankAbsolute: 14, url: 'https://example.com/harbor', outcome: 'ranks-11-20', rivalAhead: true, topCompetitor: { domain: 'rival.com', rankOrganic: 3 }, rankGap: 8, competitors: [{ domain: 'rival.com', rankOrganic: 3 }, { domain: 'other.com', rankOrganic: 30 }] }),
  marketRow('lofts with parking', { depth: 30, searchStatus: 'partial', outcome: 'partly-checked' }),
  marketRow('pet friendly lofts', { outcome: 'failed', searchStatus: 'failed', depth: 0, provenance: null }),
]

function stubMarkets(summaryFor: (url: URL) => SeoMarketRankingSummary, extra: (request: Request, url: URL) => Promise<Response> | null = () => null) {
  const reads: URL[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    reads.push(url)
    const handled = extra(request, url)
    if (handled) return handled
    if (url.pathname.endsWith('/context')) return json(marketContext)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [markets] })
    if (url.pathname.endsWith('/overview')) return json({ ...overview(markets, marketRun), evidenceRunId: marketRun.id, evidenceRun: marketRun, summary: null, domainIntelligenceCount: 0, rankedKeywordCount: 0, keywordMetricsCount: 0, marketRankingCount: 18 })
    if (url.pathname.endsWith('/market-rankings/summary')) return json(summaryFor(url))
    if (url.pathname.endsWith('/market-rankings')) {
      const items = url.searchParams.get('q') === 'nothing like this' ? [] : marketRows
      return json({ runId: marketRun.id, total: items.length, limit: 10, offset: 0, items })
    }
    throw new Error(`Unexpected request ${request.method} ${url.pathname}`)
  })
  const lastRead = (path: string) => Object.fromEntries(reads.filter(url => url.pathname.endsWith(path)).at(-1)!.searchParams)
  return { reads, lastRead }
}
const summary = (values: Partial<SeoMarketRankingSummary> = {}): SeoMarketRankingSummary => ({ runId: marketRun.id, depth: 50, regionKey: null, marketKey: null, regionLabel: null, marketLabel: null, totals, groups: regions, ...values })

test('Tracked queries leads with server outcome counts, header caveat, and filter tabs', async () => {
  pinClockIn2026()
  const { lastRead } = stubMarkets(() => summary())
  await mount('markets', undefined, { seoView: 'tracked' })

  await screen.findByText('example.com · Google, United States · Updated Oct 25')
  expect(screen.getByText('2 searches failed')).toBeTruthy()
  expect(lastRead('/market-rankings/summary')).toEqual({ profileId: 'markets', runId: 'saved-markets' })

  const outcomes = (await screen.findByRole('heading', { name: 'Tracked query outcomes' })).closest('section')!
  const values = within(outcomes).getAllByRole('definition')
  expect(within(outcomes).getAllByRole('term').map((term, index) => [term.textContent, values[index]!.textContent])).toEqual([
    ['On the first page', '2of 16 queries'],
    ['Lower', '4position 11 and below'],
    ['Not found', '4in the first 50'],
    ['Competitor ahead', '5a tracked one is higher'],
    ['Not finished', '82 not read at all'],
  ])
  expect(within(outcomes).getByText('of 16 queries')).toBeTruthy()
  expect(within(outcomes).getByText('position 11 and below')).toBeTruthy()
  expect(within(outcomes).getByText('in the first 50')).toBeTruthy()
  expect(within(outcomes).getByText('a tracked one is higher')).toBeTruthy()
  expect(within(outcomes).getByText('2 not read at all')).toBeTruthy()
  // These counts never chart, so no empty chart sits under them.
  expect(within(outcomes).queryByRole('region')).toBeNull()

  // Count tabs render non-empty outcomes only.
  expect(screen.getByRole('tab', { name: /^All\s*18$/, selected: true })).toBeTruthy()
  expect(screen.getByRole('tab', { name: /^First page\s*2$/ })).toBeTruthy()
  expect(screen.getByRole('tab', { name: /^Lower\s*4$/ })).toBeTruthy()
  expect(screen.getByRole('tab', { name: /^Not found\s*4$/ })).toBeTruthy()
  expect(screen.getByRole('tab', { name: /^Competitor ahead\s*5$/ })).toBeTruthy()

  // When only the first 10 results were read, nobody knows whether it is any lower. A deeper check looked, and says 0.
  // Without a stated depth every rank keeps its count, as in the API's own bands.
  // A search read only in part counts too, with none left unread.
  for (const [depth, ranks11To20, partlyChecked, labels] of [
    [10, 0, 0, ['On the first page', 'Not found', 'Competitor ahead']],
    [10, 1, 0, ['On the first page', 'Lower', 'Not found', 'Competitor ahead']],
    [30, 0, 0, ['On the first page', 'Lower', 'Not found', 'Competitor ahead']],
    [null, 0, 0, ['On the first page', 'Lower', 'Not found', 'Competitor ahead']],
    [30, 0, 3, ['On the first page', 'Lower', 'Not found', 'Competitor ahead', 'Not finished']],
  ] as const) {
    cleanup()
    stubMarkets(() => summary({ depth, totals: counts({ queries: 18, ranks11To20, partlyChecked, notRanked: 18 - ranks11To20 - partlyChecked }) }))
    await mount('markets', undefined, { seoView: 'tracked' })
    const other = (await screen.findByRole('heading', { name: 'Tracked query outcomes' })).closest('section')!
    expect(within(other).queryAllByText(/^in the first/).map(line => line.textContent)).toEqual(depth ? [`in the first ${depth}`] : [])
    expect(within(other).getAllByRole('term').map(term => term.textContent)).toEqual(labels)
  }
})

test('Tracked queries tabs and search box issue exact API reads', async () => {
  pinClockIn2026()
  let failing = false
  const { lastRead } = stubMarkets(() => summary(), (_request, url) => failing && url.pathname.endsWith('/market-rankings') ? Promise.resolve(busy()) : null)
  await mount('markets', undefined, { seoView: 'tracked' })

  const table = await screen.findByRole('table', { name: 'Queries' })
  expect(await within(table).findByText('apartments near the harbor')).toBeTruthy()
  expect(lastRead('/market-rankings')).toEqual({ profileId: 'markets', runId: 'saved-markets', sort: 'rank', limit: '10', offset: '0' })
  expect(within(table).getByText('rival.com')).toBeTruthy()
  expect(within(table).getByText('Not finished')).toBeTruthy()
  expect(within(table).getByText('Not read')).toBeTruthy()

  // The rows of the tab before never stand in for a tab that did not load.
  failing = true
  fireEvent.click(screen.getByRole('tab', { name: /^Lower\s*4$/ }))
  await screen.findByText('Could not load the tracked queries: Database is busy')
  expect(within(table).queryByText('apartments near the harbor')).toBeNull()
  await retryList('the tracked queries', () => { failing = false })
  expect(await within(table).findByText('apartments near the harbor')).toBeTruthy()
  await waitForState(() => expect(lastRead('/market-rankings')).toMatchObject({ outcome: 'lower', offset: '0' }))

  fireEvent.click(screen.getByRole('tab', { name: /^Competitor ahead\s*5$/ }))
  await waitForState(() => expect(lastRead('/market-rankings')).toMatchObject({ outcome: 'rival-ahead', offset: '0' }))

  fireEvent.change(screen.getByRole('searchbox', { name: 'Search queries' }), { target: { value: 'nothing like this' } })
  await screen.findByText('No matching queries')
  expect(lastRead('/market-rankings')).toMatchObject({ outcome: 'rival-ahead', q: 'nothing like this' })
})

test('a saved link reopens the same legacy filter, order and search, and a new filter starts at the first page', async () => {
  pinClockIn2026()
  const pagedRows = Array.from({ length: 10 }, (_, idx) => marketRow(`harbor query ${idx + 1}`))
  const { lastRead } = stubMarkets(() => summary(), (_request, url) => url.pathname.endsWith('/market-rankings')
    ? Promise.resolve(json({
        runId: marketRun.id,
        total: 25,
        limit: Number(url.searchParams.get('limit') ?? 10),
        offset: Number(url.searchParams.get('offset')),
        items: Number(url.searchParams.get('offset')) === 0 ? pagedRows : marketRows,
      }))
    : null)

  await mount('markets', undefined, { seoShow: 'rival-ahead', seoSort: '-rank', seoQ: 'harbor' })

  await screen.findByRole('tab', { name: /^Competitor ahead\s*5$/, selected: true })
  await waitForState(() => expect(lastRead('/market-rankings')).toEqual({ profileId: 'markets', runId: 'saved-markets', outcome: 'rival-ahead', sort: '-rank', q: 'harbor', limit: '10', offset: '0' }))
  expect(screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search queries' }).value).toBe('harbor')

  await screen.findByText('harbor query 1')
  fireEvent.click(screen.getByRole('button', { name: 'Show all 25 queries' }))
  await waitForState(() => expect(lastRead('/market-rankings')).toMatchObject({ outcome: 'rival-ahead', offset: '10' }))

  fireEvent.click(screen.getByRole('tab', { name: /^Not found\s*4$/ }))
  await waitForState(() => expect(lastRead('/market-rankings')).toMatchObject({ outcome: 'not-ranked', offset: '0' }))

  fireEvent.click(screen.getByRole('tab', { name: /^Competitor ahead\s*5$/ }))
  await waitForState(() => expect(lastRead('/market-rankings')).toMatchObject({ outcome: 'rival-ahead', offset: '0' }))
})

test('more rows asked for one list never land in the next one, and Show fewer loses none', async () => {
  pinClockIn2026()
  let answer!: () => void
  let secondPage: Promise<void>
  const reads: string[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    const query = Object.fromEntries(url.searchParams)
    const path = url.pathname.split('/').at(-1)!
    if (path === 'context') return json(marketContext)
    if (path === 'profiles') return json({ profiles: [simple, markets, research] })
    if (path === 'overview') return json({
      ...overview([simple, markets, research].find(profile => profile.id === query.profileId)!),
      ...(query.profileId === 'simple' ? { rankedKeywordCount: 12 } : {}),
      ...(query.profileId === 'markets' ? { marketRankingCount: 18 } : {}),
      ...(query.profileId === 'research' ? { keywordGapCount: 24, keywordGapCounts: { missing: 12, outranked: 12, shared: 0 } } : {}),
    })
    if (path === 'trends') return trendEvidence(url)
    if (path === 'summary') return json(summary())
    // Every list has twelve rows, named after it. The second page answers when the test says so.
    const list = query.band ?? query.outcome ?? query.kind ?? 'first'
    const offset = Number(query.offset)
    if (offset > 0) await secondPage
    if (query.limit !== '1') reads.push(`${list} from ${offset}`)
    const items = Array.from({ length: Math.min(Number(query.limit), 12 - offset) }, (_, index) => {
      const name = `${list} row ${offset + index + 1}`
      if (path === 'market-rankings') return marketRow(name)
      if (path === 'ranked-keywords') return { ...ranked, keyword: name }
      return {
        target: research.targets[0], competitor: research.competitors![0], keyword: name, targetRankOrganic: null, competitorRankOrganic: 4, targetUrl: null,
        competitorUrl: 'https://rival.com/ranking', searchVolume: 0, keywordDifficulty: null, cpcUsd: null, kind: list, rankGap: null, provenance: source,
      }
    })
    return json({
      runId: 'saved', total: 12, limit: Number(query.limit), offset, items,
      ...(path === 'ranked-keywords' ? { totalPages: 0, pages: [], bandCounts: { top3: 0, pos4To10: 0, pos11To20: 12, pos21Plus: 0, unranked: 0 } } : {}),
    })
  })
  const shown = (table: string) => within(screen.getByRole('table', { name: table })).queryAllByText(/ row \d+$/).map(cell => cell.textContent)
  const all = (list: string, count: number) => Array.from({ length: count }, (_, index) => `${list} row ${index + 1}`)

  const views = [
    { profile: 'simple', view: 'searches', table: 'Searches you rank for', first: 'first', more: 'Show all 12 searches', next: '11-20', pick: () => {
      fireEvent.click(screen.getByRole('button', { name: 'Any position' }))
      fireEvent.click(screen.getByRole('menuitemradio', { name: '11 to 20' }))
    } },
    { profile: 'markets', view: 'tracked', table: 'Queries', first: 'first', more: 'Show all 12 queries', next: 'not-ranked', pick: () => { fireEvent.click(screen.getByRole('tab', { name: /^Not found/ })) } },
    { profile: 'research', view: 'gaps', table: 'Search gaps', first: 'missing', more: 'Show all 12 searches', next: 'outranked', pick: () => { fireEvent.click(screen.getByRole('tab', { name: /^They rank higher/ })) } },
  ]
  for (const view of views) {
    secondPage = new Promise(resolve => { answer = resolve })
    reads.length = 0
    await mount(view.profile, undefined, { seoView: view.view })
    await waitFor(() => expect(shown(view.table)).toEqual(all(view.first, 10)))
    fireEvent.click(screen.getByRole('button', { name: view.more }))
    view.pick()
    await waitFor(() => expect(shown(view.table)).toEqual(all(view.next, 10)))
    answer()
    await waitFor(() => expect(reads).toContain(`${view.first} from 10`))
    await act(async () => { await new Promise(resolve => { setTimeout(resolve) }) })
    expect(shown(view.table)).toEqual(all(view.next, 10))

    fireEvent.click(screen.getByRole('button', { name: view.more }))
    await waitFor(() => expect(shown(view.table)).toEqual(all(view.next, 12)))
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(shown(view.table)).toEqual(all(view.next, 10))
    fireEvent.click(screen.getByRole('button', { name: view.more }))
    await waitFor(() => expect(shown(view.table)).toEqual(all(view.next, 12)))
    cleanup()
  }
})

test('a scope with nothing off page 1 opens on every query and omits Place when project-only', async () => {
  pinClockIn2026()
  const projectOnlyRow = marketRow('project query', { marketKey: 'project', marketLabel: 'Project', rankOrganic: 2 })
  const { lastRead } = stubMarkets(
    () => summary({ totals: counts({ queries: 3, page1: 3 }), groups: [] }),
    (_request, url) => url.pathname.endsWith('/market-rankings')
      ? Promise.resolve(json({ runId: marketRun.id, total: 1, limit: 10, offset: 0, items: [projectOnlyRow] }))
      : null,
  )

  await mount('markets', undefined, { seoView: 'tracked' })

  const table = await screen.findByRole('table', { name: 'Queries' })
  expect(await within(table).findByText('project query')).toBeTruthy()
  expect(lastRead('/market-rankings')).toEqual({ profileId: 'markets', runId: 'saved-markets', sort: 'rank', limit: '10', offset: '0' })
  expect(screen.getByRole('tab', { name: /^All\s*3$/, selected: true })).toBeTruthy()
  expect(screen.getByRole('tab', { name: /^First page\s*3$/ })).toBeTruthy()
  expect(within(table).queryByRole('columnheader', { name: 'Place' })).toBeNull()
})

test('Searches and Pages show Where you rank, In AI Visibility notes, Any position menu, sorting, and Pages expansion', async () => {
  pinClockIn2026()
  const reads: URL[] = []
  let failing = true
  const richOverview: SeoOverview = {
    ...overview(simple),
    evidenceRun: { ...saved, capabilities: [...simple.capabilities, ...research.capabilities] },
    rankedKeywordCount: 3,
    competitorCount: 2,
    keywordGapCount: 5,
    summary: { ...overview(simple).summary!, top1: 5, top2To3: 15, top4To10: 40, top11To20: 30, beyond20: 110 },
    rankedKeywordBands: { top3: 1, pos4To10: 1, pos11To20: 1, pos21Plus: 0, unranked: 0 },
    keywordGapCounts: { missing: 3, outranked: 1, shared: 1 },
  }
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    reads.push(url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple] })
    if (url.pathname.endsWith(`/runs/${saved.id}`)) {
      return json({
        ...saved,
        tasks: [],
        results: { keywordMetrics: [], rankedKeywords: [], domainIntelligence: [], marketRankings: [] },
        resultCounts: { keywordMetrics: 0, rankedKeywords: 0, domainIntelligence: 0, marketRankings: 0 },
        resultsTruncated: false,
      })
    }
    if (url.pathname.endsWith('/overview')) return json(richOverview)
    if (url.pathname.endsWith('/trends')) return trendEvidence(url)
    if (url.pathname.endsWith('/ranked-keywords')) {
      if (failing) return busy()
      const band = url.searchParams.get('band')
      const includePages = url.searchParams.get('includePages') === 'true'
      const items = band === '11-20'
        ? [{ ...ranked, keyword: 'aeo guide', url: 'https://example.com/guide', rankOrganic: 12, trackedInAiVisibility: false }]
        : [{ ...ranked, keyword: 'best aeo platform', url: 'https://example.com/platform', rankOrganic: 2, estimatedTraffic: 0.25, trackedInAiVisibility: true }]
      return json({
        runId: saved.id,
        total: items.length,
        limit: 10,
        offset: 0,
        items,
        bandCounts: { top3: 1, pos4To10: 0, pos11To20: 1, pos21Plus: 0, unranked: 0 },
        ...(includePages ? {
          totalPages: 1,
          pages: [{ url: 'https://example.com/platform', keywordCount: 10, top3Count: 1, top10Count: 1, bestRank: 2, totalEstimatedTraffic: 120, topKeyword: 'best aeo platform' }],
        } : {}),
      })
    }
    throw new Error(`Unexpected request ${request.method} ${url.pathname}`)
  })

  await mount('simple')

  // Where you rank rail shows full-domain distribution.
  const rail = await screen.findByRole('complementary', { name: 'Where you rank' })
  expect(within(rail).getByText('20')).toBeTruthy()
  expect(within(rail).getByText('40')).toBeTruthy()
  expect(within(rail).getByText('30')).toBeTruthy()
  expect(within(rail).getByText('110')).toBeTruthy()
  expect(within(rail).getByText('All 200 searches')).toBeTruthy()

  selectReport('Searches')
  // Searches table shows 'In AI Visibility' and 'Under 1' visits for 0.25.
  const table = await screen.findByRole('table', { name: 'Searches you rank for' })
  await screen.findByText('Could not load this list: Database is busy')
  await retryList('this list', () => { failing = false })
  expect(await within(table).findByText('best aeo platform')).toBeTruthy()
  expect(within(table).getByText('In AI Visibility')).toBeTruthy()
  expect(within(table).getByText('Under 1')).toBeTruthy()

  // Any position ActionMenu lists only non-empty bands without counts.
  fireEvent.click(screen.getByRole('button', { name: 'Any position' }))
  const bandMenu = screen.getByRole('menu', { name: 'Position range' })
  expect(within(bandMenu).getAllByRole('menuitemradio').map(item => item.textContent)).toEqual(['Any position', 'Top 3', '11 to 20'])
  fireEvent.click(within(bandMenu).getByRole('menuitemradio', { name: '11 to 20' }))
  await screen.findByText('aeo guide')
  expect(screen.getByRole('button', { name: 'Position 11 to 20' })).toBeTruthy()
  expect(reads.filter(url => url.pathname.endsWith('/ranked-keywords')).at(-1)!.searchParams.get('band')).toBe('11-20')

  // Column sorting preserves focus and sends server sort param.
  const posBtn = within(table).getByRole('button', { name: 'Position' })
  posBtn.focus()
  fireEvent.click(posBtn)
  await waitForState(() => expect(reads.filter(url => url.pathname.endsWith('/ranked-keywords')).at(-1)!.searchParams.get('sort')).toBe('rank'))
  expect(posBtn.closest('th')?.getAttribute('aria-sort')).toBe('ascending')
  expect(document.activeElement).toBe(posBtn)

  // Switching to Pages tab requests includePages=true and expands a page's searches.
  fireEvent.click(screen.getByRole('tab', { name: 'Pages' }))
  const pagesTable = await screen.findByRole('table', { name: 'Pages that rank' })
  expect(within(pagesTable).getByText('/platform')).toBeTruthy()
  fireEvent.click(within(pagesTable).getByRole('button', { name: 'Searches for /platform' }))
  await within(pagesTable).findByText('Position 2')
  expect(within(pagesTable).getByText('Under 1 visits a month')).toBeTruthy()
  expect(within(pagesTable).getByText('and 9 more')).toBeTruthy()
})

test('Searches filters by move on the server, and keeps its other columns behind one menu', async () => {
  pinClockIn2026()
  window.localStorage.clear()
  const asked: Record<string, string>[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple] })
    if (url.pathname.endsWith('/overview')) return json({ ...overview(simple), rankedKeywordCount: 2 })
    if (url.pathname.endsWith('/trends')) return trendEvidence(url)
    if (url.pathname.endsWith('/ranked-keywords')) {
      asked.push(Object.fromEntries(url.searchParams))
      const rows = [
        { ...ranked, keyword: 'climbing', rankOrganic: 2, previousRank: 5, rankChange: 3, searchConsole: { clicks: 12, impressions: 340 }, serpFeatures: ['organic', 'local_pack', 'people_also_ask'] },
        { ...ranked, keyword: 'slipping', rankOrganic: 6, previousRank: 4, rankChange: -2, searchConsole: null },
      ]
      const items = url.searchParams.get('move') === 'down' ? rows.slice(1) : rows
      return json({ runId: saved.id, total: items.length, limit: 10, offset: 0, items, comparedWith: { runId: 'before', observedAt: '2026-09-20T12:00:00Z' }, moveCounts: { up: 1, down: 1, same: 0 }, searchConsoleWindow: { startDate: '2026-09-20', endDate: '2026-10-19' } })
    }
    throw new Error(`Unexpected request ${request.method} ${url.pathname}`)
  })
  await mount('simple', undefined, { seoView: 'searches' })
  const table = await screen.findByRole('table', { name: 'Searches you rank for' })
  const cells = () => within(table).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell').map(cell => cell.textContent))
  await waitFor(() => expect(cells()[0]!.slice(0, 5)).toEqual(['climbing', '2', 'up 3', '0', '']))
  expect(within(table).queryByRole('columnheader', { name: 'Clicks' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Columns 6 of 11' }))
  fireEvent.click(screen.getByRole('menuitem', { name: 'Show every column' }))
  // Search Console reported nothing for the second search, which is not a zero.
  expect(cells().map(row => row.slice(5, 10))).toEqual([
    ['12', '340', '43', '$2.31', 'People also ask, Map and local results'],
    ['', '', '43', '$2.31', 'Featured answer'],
  ])

  fireEvent.click(screen.getByRole('tab', { name: 'Moved down 1' }))
  await waitFor(() => expect(cells().map(row => row[0])).toEqual(['slipping']))
  expect(asked.at(-1)).toMatchObject({ move: 'down', includeSearchConsole: 'true' })
  window.localStorage.clear()
})

test('a failed trend read leaves Where you rank and the Gaps investigation usable', async () => {
  pinClockIn2026()
  const requests: Request[] = []
  const profile: SeoProfile = { ...research, capabilities: [...research.capabilities, 'ranked-keywords'] }
  vi.stubGlobal('fetch', async (request: Request) => {
    requests.push(request)
    const { pathname } = new URL(request.url)
    if (pathname.endsWith('/context')) return json(context)
    if (pathname.endsWith('/profiles')) return json({ profiles: [profile] })
    if (pathname.endsWith('/overview')) {
      return json({
        ...overview(profile),
        summary: null,
        domainIntelligenceCount: 0,
        rankedKeywordCount: 8,
        rankedKeywordBands: { top3: 2, pos4To10: 3, pos11To20: 2, pos21Plus: 1, unranked: 0 },
        keywordGapCount: 6,
        keywordGapCounts: { missing: 2, outranked: 3, shared: 1 },
      })
    }
    if (pathname.endsWith('/trends')) return json({ error: { code: 'INTERNAL_ERROR', message: 'History unavailable' } }, 503)
    if (pathname.endsWith('/ranked-keywords')) return json({ runId: 'saved-research', total: 0, limit: 10, offset: 0, items: [] })
    if (pathname.endsWith('/keyword-gaps')) return json({ runId: 'saved-research', total: 0, limit: 10, offset: 0, items: [] })
    throw new Error(`Unexpected request ${pathname}`)
  })

  await mount('research')

  const rail = await screen.findByRole('complementary', { name: 'Where you rank' })
  expect(within(rail).getByText('All 8 searches')).toBeTruthy()
  expect(await screen.findByText('Could not load the charts')).toBeTruthy()

  selectReport('Gaps')
  const outrankedTab = await screen.findByRole('tab', { name: /^They rank higher\s*3$/ })
  fireEvent.click(outrankedTab)
  await waitForState(() => expect(new URL(requests.at(-1)!.url).searchParams.get('kind')).toBe('outranked'))
  expect(requests.every(request => request.method === 'GET')).toBe(true)
})

test('Update follows the saved scope revision and capabilities while prior evidence stays readable', async () => {
  pinClockIn2026()
  const profile: SeoProfile = { ...advanced, capabilities: ['keyword-metrics', 'ranked-keywords'] }
  const property = context.scopes[1]!
  const connection = context.connections[0]!
  let current = context
  let intents = 0
  const submitted: unknown[] = []
  const writes: string[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const { pathname } = new URL(request.url)
    if (request.method !== 'GET' && !pathname.endsWith('/refresh-intents')) writes.push(pathname)
    if (pathname.endsWith('/context')) return json(current)
    if (pathname.endsWith('/profiles')) return json({ profiles: [profile] })
    if (pathname.endsWith('/refresh-intents')) {
      return json({
        token: `intent-${++intents}`, profileId: profile.id, profileRevision: profile.revision,
        availability: 'ready', reason: null, taskCount: 2, targets: profile.targets, capabilities: profile.capabilities,
        expiresAt: '2026-10-23T12:00:00Z',
      })
    }
    if (pathname.endsWith('/sync')) {
      submitted.push(await request.json())
      return json({ ...saved, profileId: profile.id, profileRevision: profile.revision, scope: profile.scope })
    }
    if (pathname.endsWith('/overview')) return json(overview(profile))
    if (pathname.endsWith('/trends')) return trendEvidence(new URL(request.url), { profileId: profile.id, points: [], hasRankingReadings: false })
    if (pathname.endsWith('/ranked-keywords')) return json({ runId: 'saved-advanced', total: 1, limit: 10, offset: 0, items: [{ ...ranked, target: profile.targets[0] }] })
    throw new Error(`Unexpected request ${pathname}`)
  })

  const { client } = await mount('advanced', undefined, { seoView: 'ranked-keywords' })
  await screen.findByText('saved keyword')

  const cases: [Partial<SeoContext>, string][] = [
    [{ scopes: [context.scopes[0]!] }, 'The part of the project this report covers no longer exists.'],
    [{ scopes: [{ ...property, label: 'Different site', planRevision: 8 }] }, 'The measurement plan changed before this profile updated.'],
    [{ scopes: [{ ...property, capabilities: ['keyword-metrics'] }] }, 'This source and scope no longer support every part of this update.'],
    [{ connections: [{ ...connection, capabilities: ['market-rankings'] }] }, 'This source and scope no longer support every part of this update.'],
  ]

  for (const [patch, reason] of cases) {
    current = { ...context, ...patch }
    await client.refetchQueries({ type: 'active' })
    fireEvent.click(screen.getByRole('button', { name: 'Update' }))
    const dialog = await screen.findByRole('dialog', { name: 'Update' })
    expect(within(dialog).getByRole('alert').textContent).toBe(reason)
    const submit = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Update' })
    expect(submit.disabled).toBe(true)
    fireEvent.click(submit)
    expect(screen.getByText('saved keyword')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitForState(() => expect(screen.queryByRole('dialog')).toBeNull())
  }
  expect(writes).toEqual([])

  // Recover valid scope/capabilities -> Update succeeds with fresh quoteToken and idempotencyKey.
  current = context
  await client.refetchQueries({ type: 'active' })
  fireEvent.click(screen.getByRole('button', { name: 'Update' }))
  const dialog = await screen.findByRole('dialog', { name: 'Update' })
  const submit = within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Update' })
  await waitForState(() => expect(submit.disabled).toBe(false))
  fireEvent.click(submit)
  await waitForState(() => expect(submitted).toEqual([{ quoteToken: 'intent-1', idempotencyKey: expect.any(String) }]))
})

/** The API for a project that has a search data account and no saved search settings yet. */
function firstSetup({ conflict = false, runs = null as SeoRun | null } = {}) {
  let stored: SeoProfile[] = []
  let latest = runs
  let overviewIsBusy = false
  const writes: { method: string; path: string; body: unknown }[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    const path = url.pathname.replace('/api/v1/projects/example/seo', '')
    const body: unknown = request.method === 'GET' ? null : await request.json()
    if (request.method !== 'GET') writes.push({ method: request.method, path, body })
    if (path === '/context') {
      return json({
        ...context,
        connections: [{ ...context.connections[0], capabilities: ['ranked-keywords', 'domain-intelligence', 'competitor-discovery'] }],
        scopes: [{ ...context.scopes[0], planRevision: 4 }],
      })
    }
    if (path === '/profiles') return json({ profiles: stored })
    if (path.startsWith('/profiles/')) {
      if (request.method === 'PUT') {
        if (conflict) {
          stored = [{ ...simple, id: 'rankings', locationCode: 2250 }]
          return json({ error: { code: 'CONFLICT', message: 'This SEO profile changed. Review the current settings before saving again.' } }, 409)
        }
        const input = (body as { profile: SeoProfile }).profile
        stored = [{ ...simple, ...input, id: 'rankings', revision: (stored[0]?.revision ?? 0) + 1 }]
      }
      return json(stored[0])
    }
    if (path === '/overview') {
      if (overviewIsBusy) return busy()
      return json({
        ...overview(stored[0]!), latestRun: latest, evidenceRunId: null, evidenceRun: null, summary: null,
        keywordMetricsCount: 0, domainIntelligenceCount: 0, rankedKeywordCount: 0,
      })
    }
    if (path === '/refresh-intents') {
      return json({
        token: `intent-${stored[0]!.locationCode}`, expiresAt: '2026-10-23T12:00:00Z', profileId: 'rankings', profileRevision: stored[0]!.revision,
        taskCount: stored[0]!.capabilities.length, targets: stored[0]!.targets, capabilities: stored[0]!.capabilities, availability: 'ready', reason: null,
      })
    }
    if (path === '/sync') {
      latest = { ...saved, id: 'first', profileId: 'rankings', status: 'running', taskCount: 3, completedTasks: 1, finishedAt: null }
      return json(latest)
    }
    if (path === '/runs/first') return json(latest)
    throw new Error(`Unexpected request ${request.method} ${url.pathname}`)
  })
  return { writes, loseOverview: () => { overviewIsBusy = true } }
}

test('SEO starts from an empty page: the settings are saved for free, and the size of the update shows before anything is paid', async () => {
  pinClockIn2026()
  const { writes } = firstSetup()
  await mount(null, undefined, {}, { accountRole: 'admin' })

  fireEvent.click(await screen.findByRole('button', { name: 'Get search data' }))
  const setup = await screen.findByRole('dialog', { name: 'Get search data' })
  expect(within(setup).getByText('example.com')).toBeTruthy()
  // The country is a choice, never a guess from the project.
  const country = within(setup).getByRole<HTMLSelectElement>('combobox', { name: 'Country' })
  expect(country.value).toBe('')
  fireEvent.click(within(setup).getByRole('button', { name: 'Continue' }))
  expect(writes).toEqual([])

  fireEvent.change(country, { target: { value: '2250' } })
  fireEvent.change(within(setup).getByRole('combobox', { name: 'Language' }), { target: { value: 'fr' } })
  fireEvent.click(within(setup).getByRole('checkbox', { name: 'Also find search competitors' }))
  fireEvent.click(within(setup).getByRole('button', { name: 'Continue' }))

  const update = await screen.findByText('Charges may apply').then(note => note.closest<HTMLElement>('[role="dialog"]')!)
  expect(within(update).getByText('3 searches')).toBeTruthy()
  expect(writes.map(write => `${write.method} ${write.path}`)).toEqual(['PUT /profiles/rankings', 'POST /refresh-intents'])
  expect(writes[0]!.body).toEqual({
    expectedRevision: 0,
    profile: {
      name: 'Google rankings', connectionId: 'managed', capabilities: ['ranked-keywords', 'domain-intelligence', 'competitor-discovery'],
      targets: [{ kind: 'domain', value: 'example.com', includeSubdomains: true }], keywords: [],
      locationCode: 2250, languageCode: 'fr', limit: 100, scope: { kind: 'project', expectedPlanRevision: 4 },
    },
  })

  fireEvent.click(within(update).getByRole('button', { name: 'Get search data' }))
  await screen.findByRole('heading', { name: 'Reading search data' })
  expect(screen.getByRole('status').textContent).toBe('1 of 3 searches done. The results appear here when it finishes.')
  expect(screen.queryByRole('button', { name: 'Get search data' })).toBeNull()
})

test('a change of country keeps the update open and prices it again', async () => {
  pinClockIn2026()
  const { writes } = firstSetup()
  await mount(null, undefined, {}, { accountRole: 'admin' })
  fireEvent.click(await screen.findByRole('button', { name: 'Get search data' }))
  fireEvent.change(await screen.findByRole('combobox', { name: 'Country' }), { target: { value: '2840' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByText('2 searches')

  fireEvent.change(screen.getByRole('combobox', { name: 'Country' }), { target: { value: '2250' } })
  await waitFor(() => expect(writes.map(write => write.path)).toEqual(['/profiles/rankings', '/refresh-intents', '/profiles/rankings', '/refresh-intents']))
  await screen.findByText('2 searches')
  const update = screen.getByRole('dialog', { name: 'Get search data' })
  fireEvent.click(within(update).getByRole('button', { name: 'Get search data' }))
  await screen.findByRole('heading', { name: 'Reading search data' })
  expect(writes.at(-1)!.body).toMatchObject({ quoteToken: 'intent-2250' })
})

test('settings that somebody else saved in the meantime are shown, not replaced', async () => {
  pinClockIn2026()
  const { writes } = firstSetup({ conflict: true })
  await mount(null, undefined, {}, { accountRole: 'admin' })
  fireEvent.click(await screen.findByRole('button', { name: 'Get search data' }))
  fireEvent.change(await screen.findByRole('combobox', { name: 'Country' }), { target: { value: '2840' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByText('example.com · Google, France · Never updated')
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(writes).toHaveLength(1)
})

test('the priced panel opens by itself once, right after the setup', async () => {
  pinClockIn2026()
  firstSetup()
  const { router } = await mount(null, undefined, {}, { accountRole: 'admin' })
  fireEvent.click(await screen.findByRole('button', { name: 'Get search data' }))
  fireEvent.change(await screen.findByRole('combobox', { name: 'Country' }), { target: { value: '2840' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByText('2 searches')
  fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Get search data' }))
  await screen.findByRole('heading', { name: 'Reading search data' })

  // The notice about the update links to it, and the page leads back. Neither asks for a second one.
  await act(() => router.navigate({ to: '/projects/$projectName/seo-data', params: { projectName: 'example' }, search: { seoProfileId: 'rankings', seoRunId: 'first' } }))
  const back = await screen.findByRole('button', { name: 'View latest data' })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(back)
  await waitFor(() => expect(screen.queryByRole('button', { name: 'View latest data' })).toBeNull())
  await screen.findByRole('heading', { name: 'Reading search data' })
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('the first purchase waits while the server cannot say whether an update runs', async () => {
  pinClockIn2026()
  const { writes, loseOverview } = firstSetup()
  await mount(null, undefined, {}, { accountRole: 'admin' })
  fireEvent.click(await screen.findByRole('button', { name: 'Get search data' }))
  fireEvent.change(await screen.findByRole('combobox', { name: 'Country' }), { target: { value: '2840' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByText('2 searches')

  loseOverview()
  const panel = within(screen.getByRole('dialog', { name: 'Get search data' }))
  fireEvent.click(panel.getByRole('button', { name: 'Get search data' }))
  expect((await panel.findByRole('alert')).textContent).toBe('Could not check for an update in progress: Database is busy')
  expect(writes.map(write => write.path)).toEqual(['/profiles/rankings', '/refresh-intents'])
})

test('a first update that failed says why beside the way to try again', async () => {
  pinClockIn2026()
  firstSetup({ runs: { ...saved, id: 'first', profileId: 'rankings', status: 'failed', error: 'The daily budget is used up.', failedTasks: 2, completedTasks: 0 } })
  await mount(null, undefined, {}, { accountRole: 'admin' })
  fireEvent.click(await screen.findByRole('button', { name: 'Get search data' }))
  fireEvent.change(await screen.findByRole('combobox', { name: 'Country' }), { target: { value: '2840' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  await screen.findByText('2 searches')
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
  expect(await screen.findByText('Last update failed. The daily budget is used up.')).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Get search data' })).toBeTruthy()
})

const refused = (message: string, reason?: string) => json({ error: { code: 'VALIDATION_ERROR', message, details: reason ? { reason } : undefined } }, 400)
const interrupted = () => { throw new TypeError('Connection interrupted') }

/** An answer that arrives when the test lets it. */
function held() {
  let release = () => {}
  const arrived = new Promise<void>(resolve => { release = resolve })
  return { release: () => release(), answer: async (usual: () => Response) => { await arrived; return usual() } }
}

/** The API of a project with saved search settings. Revisions, prices and starts follow the server's rules. */
function savedSettings(others: SeoProfile[] = []) {
  let profile = simple
  let latest = saved
  const sent: { route: string; body: Record<string, unknown> }[] = []
  /** The country of every update that was paid for, by idempotency key. */
  const paid = new Map<unknown, number>()
  /** One other answer for a route. It gets the usual one, which a lost answer still sets in motion. */
  const once: Record<string, (usual: () => Response) => Response | Promise<Response>> = {}
  const change = (values: Partial<SeoProfile>) => { profile = { ...profile, ...values, revision: profile.revision + 1, updatedAt: '2026-10-21T12:00:00Z' } }
  const run = () => { latest = { ...saved, id: `run-${paid.size}`, status: 'running', completedTasks: 1, finishedAt: null } }
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    const path = url.pathname.replace('/api/v1/projects/example/seo', '')
    const route = `${request.method} ${path}`
    const body = request.method === 'GET' ? {} : await request.json() as Record<string, unknown>
    if (request.method !== 'GET') sent.push({ route, body })
    const usual = () => {
      switch (route) {
        case 'GET /context': return json(context)
        case 'GET /profiles': return json({ profiles: [profile, ...others] })
        case 'GET /profiles/simple': return json(profile)
        case 'PUT /profiles/simple': {
          if (body.expectedRevision !== profile.revision) return json({ error: { code: 'CONFLICT', message: 'This SEO profile changed. Review the current settings before saving again.' } }, 409)
          change(body.profile as SeoProfile)
          return json(profile)
        }
        case 'GET /overview': return json(overview(simple, latest))
        case 'POST /refresh-intents': return json({
          token: `price ${sent.length} of revision ${profile.revision}`, expiresAt: '2026-10-23T12:00:00Z', profileId: profile.id, profileRevision: profile.revision,
          taskCount: 3, targets: profile.targets, capabilities: profile.capabilities, availability: 'ready', reason: null,
        })
        case 'POST /sync': {
          if (paid.has(body.idempotencyKey)) return json(latest)
          if (!String(body.quoteToken).endsWith(`of revision ${profile.revision}`)) return refused('This SEO profile or measurement scope changed. Create a new refresh intent.')
          paid.set(body.idempotencyKey, profile.locationCode)
          run()
          return json(latest, 202)
        }
        case 'GET /runs/saved-simple': return json(saved)
        case 'GET /trends': return trendEvidence(url)
        case 'GET /ranked-keywords': return json({ runId: saved.id, total: 1, limit: 10, offset: 0, items: [ranked] })
        default: throw new Error(`Unexpected request ${route}`)
      }
    }
    const other = once[route]
    delete once[route]
    return other ? other(usual) : usual()
  })
  return {
    once, change, run,
    finish: () => { latest = { ...saved, id: 'finished-elsewhere' } },
    deleteRun: () => { latest = saved },
    paidCountries: () => [...paid.values()],
    bodies: (route: string) => sent.filter(request => request.route === route).map(request => request.body),
  }
}

async function openUpdate() {
  fireEvent.click(await screen.findByRole('button', { name: 'Update' }))
  const panel = within(await screen.findByRole('dialog', { name: 'Update' }))
  return {
    ...panel,
    country: () => panel.getByRole<HTMLSelectElement>('combobox', { name: 'Country' }),
    press: (name: string) => fireEvent.click(panel.getByRole('button', { name })),
    alert: async () => (await panel.findByRole('alert')).textContent,
  }
}

test('a country that could not be saved changes neither the country nor what Update buys', async () => {
  pinClockIn2026()
  const api = savedSettings()
  await mount()
  const panel = await openUpdate()
  await panel.findByText('3 searches')

  api.once['PUT /profiles/simple'] = busy
  fireEvent.change(panel.country(), { target: { value: '2250' } })
  expect(await panel.alert()).toBe('Could not save the country and language: Database is busy')
  expect(panel.country().value).toBe('2840')

  // Somebody else saves at the same moment: their settings stand, and the size is read for those.
  api.once['PUT /profiles/simple'] = usual => { api.change({ languageCode: 'fr' }); return usual() }
  fireEvent.change(panel.country(), { target: { value: '2250' } })
  await waitFor(async () => expect(await panel.alert()).toBe('Could not save the country and language: This SEO profile changed. Review the current settings before saving again.'))
  expect(panel.country().value).toBe('2840')
  expect(panel.getByRole<HTMLSelectElement>('combobox', { name: 'Language' }).value).toBe('fr')

  panel.press('Update')
  await waitFor(() => expect(api.paidCountries()).toEqual([2840]))
})

test('a new country is not for sale until its own size is known', async () => {
  pinClockIn2026()
  const api = savedSettings()
  await mount()
  const panel = await openUpdate()
  await panel.findByText('3 searches')

  const save = held()
  api.once['PUT /profiles/simple'] = save.answer
  api.once['POST /refresh-intents'] = busy
  fireEvent.change(panel.country(), { target: { value: '2250' } })
  // The size on screen was one of the United States.
  expect(panel.country().value).toBe('2250')
  expect(panel.queryByText('3 searches')).toBeNull()
  expect(panel.getByRole<HTMLButtonElement>('button', { name: 'Update' }).disabled).toBe(true)
  save.release()
  expect(await panel.alert()).toBe('Could not check the size of this update: Database is busy')
  expect(panel.country().value).toBe('2250')
  expect(panel.queryByText('3 searches')).toBeNull()
  expect(panel.queryByRole('button', { name: 'Update' })).toBeNull()

  panel.press('Check again')
  await panel.findByText('3 searches')
  panel.press('Update')
  await waitFor(() => expect(api.paidCountries()).toEqual([2250]))
})

test('settings changed elsewhere are shown before a size is named for them', async () => {
  pinClockIn2026()
  const api = savedSettings()
  await mount('simple', undefined, { seoView: 'searches' })
  await screen.findByText('saved keyword')
  api.change({ locationCode: 2250 })

  // The size is one of France by now. While the page still names the United States, it has nothing to sell.
  api.once['GET /profiles'] = busy
  const panel = await openUpdate()
  expect(await panel.alert()).toBe('The search settings changed elsewhere, and the new ones could not be read.')
  expect(panel.queryByRole('button', { name: 'Update' })).toBeNull()
  panel.press('Check again')
  await waitFor(() => expect(panel.country().value).toBe('2250'))
  await panel.findByText('3 searches')
  panel.press('Update')
  await waitFor(() => expect(api.paidCountries()).toEqual([2250]))
  expect(api.bodies('POST /sync')).toHaveLength(1)
})

test('a start without an answer stays the same start after Cancel, on another page and on the next visit', async () => {
  pinClockIn2026()
  const api = savedSettings()
  const { client, router } = await mount()
  let panel = await openUpdate()
  await panel.findByText('3 searches')
  api.once['POST /sync'] = interrupted
  panel.press('Update')
  expect(await panel.alert()).toBe('Connection interrupted. Try again sends the same request, so it never starts a second update.')

  const unchanged = async () => {
    panel = await openUpdate()
    expect(await panel.alert()).toBe('Connection interrupted. Try again sends the same request, so it never starts a second update.')
    // Another country would make it another start.
    expect(panel.country().disabled).toBe(true)
    expect(panel.getByText('3 searches')).toBeTruthy()
  }
  panel.press('Cancel')
  await unchanged()
  panel.press('Cancel')
  await act(() => router.navigate({ to: '/projects/$projectName/seo-data', params: { projectName: 'example' }, search: { seoProfileId: 'simple', seoRunId: saved.id } }))
  fireEvent.click(await screen.findByRole('button', { name: 'View latest data' }))
  await unchanged()
  cleanup()
  await mount('simple', undefined, {}, { client })
  await unchanged()

  panel.press('Try again')
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(api.paidCountries()).toEqual([2840])
  expect(api.bodies('POST /refresh-intents')).toHaveLength(1)
  const [first, second, ...others] = api.bodies('POST /sync')
  expect(second).toEqual(first)
  expect(others).toEqual([])

  // The answer ends it, also for a reader who deletes that update and wants another.
  api.deleteRun()
  panel = await openUpdate()
  await waitFor(() => expect(panel.getByRole<HTMLButtonElement>('button', { name: 'Update' }).disabled).toBe(false))
  expect(panel.getByText('3 searches')).toBeTruthy()
})

test('a page that answers in place of a start leaves it open, and the next press sends the same one', async () => {
  pinClockIn2026()
  const api = savedSettings()
  await mount()
  const panel = await openUpdate()
  await panel.findByText('3 searches')
  api.once['POST /sync'] = () => new Response('<!doctype html><title>Sign in to the network</title>', { headers: { 'content-type': 'text/html' } })
  panel.press('Update')
  expect(await panel.alert()).toBe('Another page answered in place of Canonry. Try again sends the same request, so it never starts a second update.')
  panel.press('Try again')
  await waitFor(() => expect(api.paidCountries()).toEqual([2840]))
  const [first, second] = api.bodies('POST /sync')
  expect(second).toEqual(first)
})

test('a start on its way is still that start when the panel opens again', async () => {
  pinClockIn2026()
  const api = savedSettings()
  await mount()
  let panel = await openUpdate()
  await panel.findByText('3 searches')
  const start = held()
  api.once['POST /sync'] = start.answer
  panel.press('Update')
  await panel.findByRole('button', { name: 'Starting…' })
  panel.press('Cancel')
  panel = await openUpdate()
  expect(panel.getByRole<HTMLButtonElement>('button', { name: 'Starting…' }).disabled).toBe(true)
  start.release()
  await waitFor(() => expect(api.paidCountries()).toEqual([2840]))
  expect(api.bodies('POST /sync')).toHaveLength(1)
})

test('a start that arrived although its answer was lost shows as running and is not offered again', async () => {
  pinClockIn2026()
  const api = savedSettings()
  await mount()
  const panel = await openUpdate()
  await panel.findByText('3 searches')
  api.once['POST /sync'] = usual => { usual(); return interrupted() }
  panel.press('Update')
  await panel.findByText('An update is running. Start the next one when it has finished.')
  expect(panel.queryByRole('alert')).toBeNull()
  expect(panel.queryByRole('button', { name: 'Try again' })).toBeNull()
  expect(panel.getByRole<HTMLButtonElement>('button', { name: 'Update' }).disabled).toBe(true)
  expect(api.paidCountries()).toEqual([2840])
})

test('an update that somebody else started is seen before a second one can start', async () => {
  pinClockIn2026()
  const api = savedSettings()
  await mount('simple', undefined, { seoView: 'searches' })
  await screen.findByText('saved keyword')
  api.run()
  api.once['GET /overview'] = busy
  const panel = await openUpdate()
  expect(await panel.alert()).toBe('Could not check for an update in progress: Database is busy')
  expect(panel.queryByRole('button', { name: 'Update' })).toBeNull()

  const newest = held()
  api.once['GET /overview'] = newest.answer
  panel.press('Check again')
  await waitFor(() => expect(panel.getByRole<HTMLButtonElement>('button', { name: 'Update' }).disabled).toBe(true))
  expect(panel.queryByText('3 searches')).toBeNull()
  newest.release()
  await panel.findByText('An update is running. Start the next one when it has finished.')
  expect(panel.getByRole<HTMLButtonElement>('button', { name: 'Update' }).disabled).toBe(true)
  expect(api.bodies('POST /sync')).toEqual([])
})

test('a press on Update looks for one that another tab started since the panel opened', async () => {
  pinClockIn2026()
  const api = savedSettings()
  await mount()
  let panel = await openUpdate()
  await panel.findByText('3 searches')

  // One came and went in between, so the reader sees its results before paying for more.
  api.finish()
  panel.press('Update')
  expect(await panel.alert()).toBe('Another update has just finished, so nothing was started. Press Update if you still want a new one.')

  // The newest update could not be read. That is no permission to pay.
  await waitFor(() => expect(panel.getByRole<HTMLButtonElement>('button', { name: 'Update' }).disabled).toBe(false))
  api.once['GET /overview'] = busy
  panel.press('Update')
  await waitFor(async () => expect(await panel.alert()).toBe('Could not check for an update in progress: Database is busy'))
  panel.press('Check again')
  await waitFor(() => expect(panel.getByRole<HTMLButtonElement>('button', { name: 'Update' }).disabled).toBe(false))

  // Cancel takes the press back while it still looks.
  const newest = held()
  api.once['GET /overview'] = newest.answer
  panel.press('Update')
  panel.press('Cancel')
  newest.release()
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  panel = await openUpdate()
  await panel.findByText('3 searches')

  api.run()
  panel.press('Update')
  await panel.findByText('An update is running. Start the next one when it has finished.')
  expect(api.bodies('POST /sync')).toEqual([])
})

test.each([
  ['an old update', { seoProfileId: 'simple', seoRunId: saved.id }],
  ['another site', { seoProfileId: 'advanced', seoRunId: undefined }],
])('Back from an open update panel to %s, and forward again, opens no panel', async (_page, before) => {
  pinClockIn2026()
  const api = savedSettings([advanced])
  const { router } = await mount(before.seoProfileId, before.seoRunId)
  await screen.findByRole('heading', { name: 'SEO' })
  await act(() => router.navigate({ to: '/projects/$projectName/seo-data', params: { projectName: 'example' }, search: { seoProfileId: 'simple' } }))
  const panel = await openUpdate()
  await panel.findByText('3 searches')

  const arrivedAt = (page: { seoProfileId?: string; seoRunId?: string }) => waitFor(() => {
    const { seoProfileId, seoRunId } = router.state.location.search
    expect({ seoProfileId, seoRunId }).toEqual(page)
  })
  act(() => router.history.back())
  await arrivedAt(before)
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  act(() => router.history.forward())
  await arrivedAt({ seoProfileId: 'simple' })
  await screen.findByRole('button', { name: 'Update' })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(api.bodies('POST /sync')).toEqual([])
})

test('a refused start is not sent again: the size is checked first', async () => {
  pinClockIn2026()
  const api = savedSettings()
  await mount()
  const panel = await openUpdate()
  await panel.findByText('3 searches')

  // A size counts for five minutes. The server also refuses it when the settings behind it changed.
  api.once['POST /sync'] = () => refused('Create a new SEO refresh intent.')
  panel.press('Update')
  expect(await panel.alert()).toBe('Nothing was started, because the size was out of date. It has been checked again.')
  // Some refusals would meet the next press too, so they stay in the server's words.
  api.once['POST /sync'] = () => refused("This refresh's estimated cost is more than is left of this project's monthly SEO budget.", 'seo-budget-exhausted')
  panel.press('Update')
  await waitFor(async () => expect(await panel.alert()).toBe("This refresh's estimated cost is more than is left of this project's monthly SEO budget."))

  await waitFor(() => expect(panel.getByRole<HTMLButtonElement>('button', { name: 'Update' }).disabled).toBe(false))
  panel.press('Update')
  await waitFor(() => expect(api.paidCountries()).toEqual([2840]))
  const starts = api.bodies('POST /sync')
  expect(new Set(starts.map(start => start.quoteToken)).size).toBe(3)
  expect(new Set(starts.map(start => start.idempotencyKey)).size).toBe(3)
})

test('Overview shows positions, the results page, moves, pages and competitors, and each list opens its report', async () => {
  pinClockIn2026()
  const profile: SeoProfile = { ...research, capabilities: [...research.capabilities, 'ranked-keywords', 'domain-intelligence'] }
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [profile] })
    if (url.pathname.endsWith('/overview')) {
      return json({
        ...overview(profile),
        summary: { ...overview(simple).summary!, estimatedOrganicTrafficValueUsd: 4200 },
        rankedKeywordCount: 9,
        rankedKeywordBands: { top3: 2, pos4To10: 3, pos11To20: 4, pos21Plus: 0, unranked: 0 },
        topRankedKeywords: [
          { keyword: 'climbing', url: null, rankOrganic: 2, searchVolume: 2400, estimatedTraffic: null, trackedInAiVisibility: false, previousRank: 5, rankChange: 3 },
          { keyword: 'seen first now', url: null, rankOrganic: 4, searchVolume: null, estimatedTraffic: null, trackedInAiVisibility: false, previousRank: null, rankChange: null },
        ],
        rankingsComparedWith: { runId: 'before', observedAt: '2026-09-20T12:00:00Z' },
        resultsFeatures: [{ feature: 'questions', searchCount: 6 }, { feature: 'local', searchCount: 3 }],
        topCompetitors: [{ domain: 'rival.com', label: 'Rival', sharedSearches: 214, aheadOfYou: 118 }],
        keywordGapCount: 3,
        keywordGapCounts: { missing: 1, outranked: 2, shared: 0 },
        aiAnswers: { checkedAt: source.collectedAt, total: 1, items: [{ keyword: 'asked everywhere', rankOrganic: 3, answerCount: 8, mentionedCount: 1, standing: 'google-only' }] },
      } satisfies SeoOverview)
    }
    if (url.pathname.endsWith('/trends')) return trendEvidence(url, { points: [
      { ...firstTrendPoint, positionBands: { top3: 20, pos4To10: 80, pos11To20: 90, pos21Plus: 298 } }, trendGap,
      { ...lastTrendPoint, positionBands: { top3: 28, pos4To10: 95, pos11To20: 120, pos21Plus: 478 } },
    ] })
    if (url.pathname.endsWith('/ranked-keywords')) {
      return json({
        runId: 'saved-research', total: 9, limit: 1, offset: 0, items: [ranked], totalPages: 2,
        pages: [
          { url: 'https://example.com/small', keywordCount: 6, top3Count: 0, top10Count: 1, bestRank: 4, totalEstimatedTraffic: 5, topKeyword: 'a' },
          { url: 'https://example.com/big', keywordCount: 3, top3Count: 1, top10Count: 1, bestRank: 1, totalEstimatedTraffic: 80, topKeyword: 'b' },
        ],
      })
    }
    throw new Error(`Unexpected request ${request.method} ${url.pathname}`)
  })

  const { router } = await mount('research')

  expect(await screen.findByText('$4,200')).toBeTruthy()
  const answers = await screen.findByRole('table', { name: 'On Google and in AI answers' })
  expect(within(answers).getByText('asked everywhere').closest('tr')!.textContent).toBe('asked everywhere31 of 8On page one, rarely in AI answers')
  expect(within(screen.getByRole('table', { name: 'Searches by position' })).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['20', '80', '90', '298', '28', '95', '120', '478'])
  expect(within(screen.getByRole('complementary', { name: 'Also on the results page' })).getAllByRole('listitem').map(item => item.textContent)).toEqual(['People also ask6', 'Map and local results3'])
  // A search the update before did not hold shows no move, and nothing calls it new.
  expect(within(screen.getByRole('table', { name: 'Top searches' })).getAllByRole('row').slice(1).map(row => row.textContent)).toEqual(['climbing2up 32,400', 'seen first now4Not known'])
  expect(screen.getByText('Change since Sep 20')).toBeTruthy()
  expect(within(screen.getByRole('table', { name: 'Competitors on Google' })).getAllByRole('row').slice(1).map(row => row.textContent)).toEqual(['Rival214118'])
  const pages = screen.getByRole('table', { name: 'Best pages' })
  await waitFor(() => expect(within(pages).getAllByRole('row').slice(1).map(row => row.querySelector('td')!.textContent)).toEqual(['/big', '/small']))

  fireEvent.click(screen.getByRole('link', { name: 'All 721 searches' }))
  await waitFor(() => expect(router.state.location.search).toMatchObject({ seoProfileId: 'research', seoView: 'searches' }))
  expect(await screen.findByRole('button', { name: 'Any position' })).toBeTruthy()
})

test.each([
  ['ranks', {}, 'Overview'],
  ['ranked-keywords', {}, 'Searches'],
  ['ranks', { seoGroup: 'pages' }, 'Pages'],
  ['ranks', { seoBand: '11-20' }, 'Searches'],
  ['nothing-known', {}, 'Overview'],
])('an older address with the view %s %o opens %s', async (seoView, extra, tab) => {
  pinClockIn2026()
  savedSettings()
  await mount('simple', undefined, { seoView, ...extra })
  expect(await screen.findByRole('tab', { name: tab, selected: true })).toBeTruthy()
})

test('after a change of source the earlier readings are a line of their own and no change is stated across it', async () => {
  pinClockIn2026()
  const api = savedSettings()
  api.once['GET /trends'] = () => json({
    kind: 'domain', profileId: simple.id, profileRevision: 2, target: simple.targets[0]!, scope: simple.scope, locationCode: 2840, languageCode: 'en',
    days: 180, marketQueryCount: null, points: [lastTrendPoint], source: { connectionId: 'managed', label: 'Managed SEO source' },
    earlierSources: [{ connectionId: 'before', label: 'Former account', points: [firstTrendPoint] }],
    changes: { organicKeywords: null, inTop10: null, estimatedOrganicTraffic: null, page1: null },
  } satisfies SeoTrends)
  await mount()
  await screen.findByText('This report changed source. Earlier readings are from Former account. Two sources count differently, so they are not compared.')
  const table = screen.getByRole('table', { name: 'Searches you rank for over time' })
  expect(within(table).getAllByRole('columnheader').map(cell => cell.textContent)).toEqual(['Update', 'Managed SEO source', 'Former account'])
  expect(within(table).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell').map(cell => cell.textContent))).toEqual([['Not recorded', '488'], ['721', 'Not recorded']])
  expect(screen.queryByText(/^was /)).toBeNull()
})

test.each([
  ['an older update', false],
  ['the latest update', true],
])('visits whose numbers disagree in %s stay off the chart, and the page says why', async (_name, latest) => {
  pinClockIn2026()
  const api = savedSettings()
  const leftOut = { estimatedOrganicTraffic: null, estimatedTrafficDisagrees: true as const }
  const middle = { ...firstTrendPoint, runId: 'middle', observedAt: '2026-09-20T12:00:00Z', organicKeywords: 600, estimatedOrganicTraffic: 80 }
  if (latest) api.once['GET /overview'] = () => json({ ...overview(simple), summary: { ...overview(simple).summary!, ...leftOut } } satisfies SeoOverview)
  api.once['GET /trends'] = () => trendEvidence(new URL('http://localhost/trends'), {
    points: latest ? [firstTrendPoint, middle, { ...lastTrendPoint, ...leftOut }] : [firstTrendPoint, { ...middle, ...leftOut }, lastTrendPoint],
  })
  await mount()
  expect(await screen.findByText(`${latest ? 'Oct 20' : 'Sep 20'} is left out because the provider's numbers didn't agree.`)).toBeTruthy()
  const values = (name: string) => within(screen.getByRole('table', { name })).getAllByRole('cell').map(cell => cell.textContent)
  expect(values('Estimated visits a month over time')).toEqual(latest ? ['62', '80'] : ['62', '98'])
  expect(values('Searches you rank for over time')).toEqual(['488', '600', '721'])
  const figure = screen.getByText('Estimated visits').closest('div')!
  expect(figure.textContent).toBe(latest ? "Estimated visitsLeft outthe provider's numbers didn't agree" : 'Estimated visits98was 62 on Jul 20')
})
