import { waitForState } from './wait-for-state.js'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { SeoRunStatuses, seoTrendDaysSchema, seoTrendKeywordSchema, seoTrendMetricSchema, type AgentViewContext, type ScheduleDto, type SeoContext, type SeoDomainIntelligence, type SeoKeywordMetrics, type SeoMarketRankingCounts, type SeoMarketRankingRow, type SeoMarketRankingSummary, type SeoOverview, type SeoProfile, type SeoProfileInput, type SeoProvenance, type SeoRankedKeyword, type SeoRun, type SeoTrends } from '@canonry/canonry-contracts'
import { SeoDataSection } from '../src/components/project/SeoDataSection.js'
import { AeroViewProvider, useAeroView } from '../src/contexts/aero-view-context.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { createQueryClient } from '../src/queries/query-client.js'
import { pinClockIn2026 } from './date-display.js'

// Pinned west of UTC before any module loads, because the section reads the
// viewer's zone once. Refresh and collection times must be shown in that
// zone; under a UTC runner a hard-coded 'UTC' would pass unnoticed.
vi.hoisted(() => { process.env.TZ = 'America/New_York' })

// These tests own the browser transport/lifecycle boundary. Provider arithmetic
// and permission enforcement belong to the API tests; no SDK hooks are mocked.
const source: SeoProvenance = {
  provider: 'dataforseo', dataset: 'dataforseo_labs/google/ranked_keywords', engine: 'google',
  locationCode: 2840, languageCode: 'en', device: 'unspecified',
  // DataForSEO's own update time, in its own format.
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
  connections: [{ id: 'managed', label: 'Managed SEO source', provider: 'dataforseo', locations: [{ code: 2840, label: 'United States' }], capabilities: ['ranked-keywords', 'keyword-metrics', 'domain-intelligence'] }],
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
  estimatedOrganicTrafficValueUsd: null, top1: 0, top2To3: 28, top4To10: 95, top11To20: null,
  provenance: { ...source, dataset: 'dataforseo_labs/google/domain_intelligence' },
}
function overview(profile: SeoProfile, latestRun: SeoRun = { ...saved, id: `saved-${profile.id}`, profileId: profile.id }): SeoOverview {
  const domainIntelligence = profile.capabilities.includes('domain-intelligence')
  return {
    profiles: [profile], latestRun, evidenceRunId: `saved-${profile.id}`, evidenceRun: { ...saved, id: `saved-${profile.id}`, profileId: profile.id, capabilities: profile.capabilities, scope: profile.scope, locationCode: profile.locationCode, languageCode: profile.languageCode },
    status: { available: true, reason: null, capabilities: profile.capabilities, profileCount: 2, latestRunId: latestRun.id, latestRunStatus: latestRun.status, lastCompletedAt: source.collectedAt },
    summary: domainIntelligence ? { target: profile.targets[0], organicKeywords: 721, inTop10: 123, estimatedOrganicTraffic: 98.4, provenance: domain.provenance } : null,
    keywordMetricsCount: Number(profile.capabilities.includes('keyword-metrics')),
    domainIntelligenceCount: Number(domainIntelligence),
    rankedKeywordCount: Number(profile.capabilities.includes('ranked-keywords')),
    marketRankingCount: 0, competitorCount: 0, keywordGapCount: 0,
  }
}
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}
function domainEvidence() {
  return json({ runId: saved.id, total: 1, limit: 25, offset: 0, items: [domain] })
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
function rankedTrendEvidence(url: URL) {
  const keyword = url.searchParams.get('keyword') ?? 'mot clé français'
  const alternate = keyword === 'autre recherche'
  return trendEvidence(url, {
    kind: 'ranked', profileId: advanced.id, scope: advanced.scope, target: advanced.targets[0]!, locationCode: advanced.locationCode,
    languageCode: advanced.languageCode, keyword, rankedKeywords: ['mot clé français', 'autre recherche'], hasRankingReadings: true,
    points: [
      { ...trendGap, runId: firstTrendPoint.runId, observedAt: firstTrendPoint.observedAt, rankOrganic: alternate ? 21 : 9 },
      { ...trendGap, rankOrganic: alternate ? 11 : null },
      { ...trendGap, runId: lastTrendPoint.runId, observedAt: lastTrendPoint.observedAt, rankOrganic: alternate ? 1 : 4 },
    ],
    changes: {
      organicKeywords: null, inTop10: null, estimatedOrganicTraffic: null, page1: null,
      rankOrganic: { difference: alternate ? -20 : -5, ratio: null, tone: 'better', basis: { type: 'first-in-window', date: '2026-07-20', observedAt: firstTrendPoint.observedAt, label: null } },
    },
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
  // Observe the same effective view the prompt bar would copy into the next turn.
  const context = JSON.stringify(value)
  useEffect(() => { onContext(JSON.parse(context) as AgentViewContext) }, [onContext, context])
  return null
}

async function mount(profileId: string | null = 'simple', runId?: string, extra: Record<string, string> = {}, { accountRole, onAeroContext }: { accountRole?: 'admin' | 'viewer'; onAeroContext?: (context: AgentViewContext) => void } = {}) {
  const client = createQueryClient()
  client.setDefaultOptions({ queries: { retry: false, gcTime: 0, staleTime: Infinity }, mutations: { retry: false } })
  clients.push(client)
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

async function openEvidence(name: string) {
  fireEvent.click(await screen.findByRole('tab', { name, exact: true }))
}

function openDataDetails() {
  const summary = screen.getByText('Data details', { selector: 'summary' })
  fireEvent.click(summary)
  return within(summary.closest('details')!)
}

async function openProfileEditor(action: 'Edit profile' | 'New profile') {
  const opener = await screen.findByRole('button', { name: 'Manage profiles' })
  fireEvent.click(opener)
  const menu = await screen.findByRole('menu', { name: 'SEO profile actions' })
  fireEvent.click(within(menu).getByRole('menuitem', { name: action }))
  return opener
}

test('SEO opens on comparable ranking trends and keeps detail reads pinned to their profile and refresh', async () => {
  const reads: URL[] = []
  const aeroContexts: AgentViewContext[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    reads.push(url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple, advanced] })
    const profile = url.searchParams.get('profileId') === 'advanced' ? advanced : simple
    if (url.pathname.endsWith('/overview')) return json(overview(profile))
    if (url.pathname.endsWith('/trends')) return profile.id === advanced.id ? rankedTrendEvidence(url) : trendEvidence(url)
    if (url.pathname.endsWith('/domain-intelligence')) return domainEvidence()
    if (url.pathname.endsWith('/ranked-keywords')) return json({ runId: `saved-${profile.id}`, total: 1, limit: 25, offset: 0, items: [{ ...ranked, keyword: profile.id === 'advanced' ? 'mot clé français' : 'saved keyword', target: profile.targets[0] }] })
    throw new Error(`Unexpected request ${request.method} ${url.pathname}`)
  })
  const { router } = await mount(null, undefined, {}, { onAeroContext: context => aeroContexts.push(context) })
  await screen.findByRole('heading', { name: 'Organic search performance' })
  expect(screen.getByRole('tab', { name: 'Overview', selected: true })).not.toBeNull()
  expect(screen.queryByRole('button', { name: 'Activity', exact: true })).toBeNull()
  expect(screen.getByRole('tab', { name: /In the top 10 123.*since Jul 20/, selected: true })).toBeTruthy()
  const timeline = screen.getByRole('table', { name: /In the top 10 per refresh/ })
  expect(within(timeline).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['0', 'Not recorded', '123'])
  fireEvent.click(screen.getByRole('tab', { name: /Estimated organic traffic 98.4/ }))
  expect(within(await screen.findByRole('table', { name: /Estimated organic traffic per refresh/ })).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['61.5', 'Not recorded', '98.4'])
  const rangeGroup = screen.getByRole('group', { name: 'SEO trend range' })
  fireEvent.click(within(rangeGroup).getByRole('button', { name: '30d' }))
  await screen.findByText('One saved reading in this range. Choose a longer range to see a trend.')
  expect(screen.getByRole('button', { name: /^About this chart\..*Reading from Oct 20/ })).toBeTruthy()
  expect(within(screen.getByRole('table', { name: /Estimated organic traffic per refresh/ })).getByRole('cell').textContent).toEqual('98.4')
  expect(reads.filter(url => url.pathname.endsWith('/trends')).map(url => Object.fromEntries(url.searchParams))).toEqual([{ profileId: 'simple', days: '180' }, { profileId: 'simple', days: '30' }])
  await waitForState(() => expect(aeroContexts.at(-1)).toEqual({ view: 'seo', seoProfileId: 'simple', seoTrend: { days: 30, metric: 'estimatedOrganicTraffic' } }))
  fireEvent.click(await screen.findByRole('button', { name: 'Latest rankings' }))
  const chartData = await screen.findByRole('table', { name: 'Organic positions in the top 20' })
  const countsByPosition = within(chartData).getAllByRole('row').slice(1)
  expect(countsByPosition.map(row => [within(row).getByRole('rowheader').textContent, within(row).getByRole('cell').textContent])).toEqual([
    ['1', '0'], ['2 to 3', '28'], ['4 to 10', '95'], ['11 to 20', 'Not supplied'],
  ])
  expect(within(countsByPosition[3]!).getByText('Not supplied')).not.toBeNull()
  const domainRead = reads.find(url => url.pathname.endsWith('/domain-intelligence'))!
  expect(Object.fromEntries(domainRead.searchParams)).toMatchObject({ profileId: 'simple', runId: 'saved-simple' })
  expect(screen.getByText('123')).not.toBeNull()
  expect(screen.getByText('721')).not.toBeNull()
  await openEvidence('Searches you rank for')
  const table = await screen.findByRole('table', { name: 'Searches you rank for, from the selected refresh' })
  expect(within(table).getByText('saved keyword')).not.toBeNull()
  expect(within(table).getByText('0')).not.toBeNull()
  expect(within(table).getByText('Not supplied')).not.toBeNull()
  const initial = reads.find(url => url.pathname.endsWith('/ranked-keywords'))!
  expect(initial.pathname).toBe('/api/v1/projects/example/seo/ranked-keywords')
  expect(Object.fromEntries(initial.searchParams)).toEqual({ profileId: 'simple', runId: 'saved-simple', limit: '25', offset: '0' })

  const profileSelect = screen.getByRole('combobox', { name: 'SEO profile' })
  profileSelect.focus()
  fireEvent.change(profileSelect, { target: { value: 'advanced' } })
  await waitForState(() => expect(router.state.location.search.seoProfileId).toBe('advanced'))
  expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'SEO profile' }))
  expect(router.state.location.search.seoTrendDays).toBeUndefined()
  const rankedTimeline = await screen.findByRole('table', { name: /Organic position per refresh.*mot clé français/ })
  expect(within(rankedTimeline).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['9', 'Not recorded', '4'])
  const keyword = screen.getByRole('combobox', { name: 'Search to chart' })
  keyword.focus()
  fireEvent.change(keyword, { target: { value: 'autre recherche' } })
  const alternateTimeline = await screen.findByRole('table', { name: /Organic position per refresh.*autre recherche/ })
  expect(within(alternateTimeline).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['21', '11', '1'])
  expect(document.activeElement).toBe(keyword)
  expect(reads.find(url => url.pathname.endsWith('/trends') && url.searchParams.has('keyword'))?.searchParams.get('keyword')).toBe('autre recherche')
  await waitForState(() => expect(aeroContexts.at(-1)).toEqual({ view: 'seo', seoProfileId: 'advanced', seoTrend: { days: 180, metric: 'rankOrganic', keyword: 'autre recherche' } }))
  await openEvidence('Searches you rank for')
  const advancedTable = await screen.findByRole('table', { name: 'Searches you rank for, from the selected refresh' })
  expect(within(advancedTable).getByText('mot clé français')).not.toBeNull()
  expect(within(advancedTable).queryByText('saved keyword')).toBeNull()
  expect(screen.getByText('Property · France · fr.example.com')).toBeTruthy()
  const details = openDataDetails()
  expect(details.getByText('fr.example.com · exact host')).toBeTruthy()
  expect(details.getByText('Saved evidence: property · property-fr · plan revision 7. Location 2250 · fr · profile revision 1.')).toBeTruthy()
  const advancedRead = reads.find(url => url.pathname.endsWith('/ranked-keywords') && url.searchParams.get('profileId') === 'advanced')!
  expect(advancedRead.searchParams.get('runId')).toBe('saved-advanced')
})

test('SEO picks an available organic trend and keeps the range picker when recent refreshes have no rankings', async () => {
  pinClockIn2026()
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple] })
    if (url.pathname.endsWith('/overview')) return json({ ...overview(simple), evidenceRun: { ...saved, status: SeoRunStatuses.partial }, summary: null, rankedKeywordCount: 0, domainIntelligenceCount: 0 })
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
    if (url.pathname.endsWith('/keyword-metrics')) return json({ runId: saved.id, total: 0, limit: 25, offset: 0, items: [] })
    throw new Error(`Unexpected sparse trend request ${request.method} ${url.pathname}`)
  })
  await mount()
  const timeline = await screen.findByRole('table', { name: /Ranked searches per refresh/ })
  expect(within(timeline).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['488', '521', 'Not recorded'])
  const sync = screen.getByText(/^Last refresh/)
  expect(sync.querySelector('time')?.dateTime).toBe(saved.finishedAt)
  expect(sync.querySelector('time')?.title).toBe('Oct 20, 8:00 AM EDT')
  const chartHelp = screen.getByRole('button', { name: /^About this chart\./ })
  expect(chartHelp.getAttribute('aria-label')).toContain('Data through Aug 20.')
  expect(screen.queryByText(/Data through|comparable refreshes/)).toBeNull()
  fireEvent.focus(chartHelp)
  expect(screen.getByText(/Data through Aug 20\./)).toBeTruthy()
  fireEvent.blur(chartHelp)
  fireEvent.click(screen.getByRole('tab', { name: /^Estimated organic traffic/ }))
  await screen.findByRole('button', { name: /^About this chart\..*Data through Jul 20/ })
  expect(screen.getByText(/^Last refresh/)).toBe(sync)
  fireEvent.click(screen.getByRole('tab', { name: /^Ranked searches/ }))
  await screen.findByRole('button', { name: /^About this chart\..*Data through Aug 20\./ })
  const range = screen.getByRole('group', { name: 'SEO trend range' })
  const btn30 = within(range).getByRole('button', { name: '30d' })
  btn30.focus()
  fireEvent.click(btn30)
  await screen.findByText('No comparable readings in this range. Choose a longer range.')
  expect(screen.queryByRole('button', { name: /Data through/ })).toBeNull()
  expect(document.activeElement).toBe(btn30)
  expect(screen.getByRole('group', { name: 'SEO trend range' })).toBe(range)
  fireEvent.click(within(range).getByRole('button', { name: '180d' }))
  const recovered = await screen.findByRole('table', { name: /Ranked searches per refresh/ })
  expect(within(recovered).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['488', '521', 'Not recorded'])
})

test('monthly demand keeps the selected search, page and saved refresh through report navigation', async () => {
  const reads: URL[] = []
  const demand: SeoKeywordMetrics = {
    keyword: 'example keyword', searchVolume: 950, cpcUsd: null, adCompetition: null, keywordDifficulty: null,
    searchIntent: null, coreKeyword: null,
    monthlySearches: [
      { year: 2026, month: 7, searchVolume: 70 },
      { year: 2026, month: 8, searchVolume: 0 },
      { year: 2026, month: 9, searchVolume: null },
    ],
    provenance: { ...source, dataset: 'dataforseo_labs/google/keyword_metrics' },
  }
  const secondSearch: SeoKeywordMetrics = {
    ...demand, keyword: 'solar installer', searchVolume: 25,
    monthlySearches: [{ year: 2026, month: 9, searchVolume: 25 }],
  }
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    reads.push(url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple] })
    if (url.pathname.endsWith('/overview')) return json({ ...overview(simple), summary: { target: simple.targets[0], organicKeywords: null, inTop10: null, estimatedOrganicTraffic: null, provenance: domain.provenance }, rankedKeywordCount: 0, keywordMetricsCount: 27 })
    if (url.pathname.endsWith('/trends')) return trendEvidence(url, { points: [trendGap], hasRankingReadings: false })
    if (url.pathname.endsWith('/domain-intelligence')) return json({
      runId: saved.id, total: 1, limit: 20, offset: 0,
      items: [{ ...domain, organicKeywords: null, top1: null, top2To3: null, top4To10: null, top11To20: null, estimatedOrganicTraffic: null }],
    })
    if (url.pathname.endsWith('/runs/saved-simple')) return json(saved)
    if (url.pathname.endsWith('/keyword-metrics')) {
      const offset = Number(url.searchParams.get('offset'))
      return json({ runId: saved.id, total: 27, limit: 25, offset, items: offset === 25
        ? [{ ...demand, keyword: 'rooftop solar' }, secondSearch]
        : [demand, ...Array.from({ length: 24 }, (_, index) => ({ ...demand, keyword: `solar panel ${index + 1}` }))] })
    }
    throw new Error(`Unexpected search demand request ${request.method} ${url.pathname}`)
  })
  const { router } = await mount()
  const chartData = await screen.findByRole('table', { name: 'Monthly search demand' })
  const readings = within(chartData).getAllByRole('row').slice(1)
  expect(readings.map(row => [within(row).getByRole('rowheader').textContent, within(row).getByRole('cell').textContent])).toEqual([
    ['Jul 2026', '70'], ['Aug 2026', '0'], ['Sep 2026', 'Not supplied'],
  ])
  expect(within(readings[2]!).getByText('Not supplied')).not.toBeNull()
  const read = reads.find(url => url.pathname.endsWith('/keyword-metrics'))!
  expect(Object.fromEntries(read.searchParams)).toMatchObject({ profileId: 'simple', runId: 'saved-simple' })

  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  const { value } = await screen.findByRole<HTMLOptionElement>('option', { name: 'solar installer' })
  fireEvent.change(screen.getByRole('combobox', { name: 'Search to chart' }), { target: { value } })
  await screen.findByRole('row', { name: 'Sep 2026 25' })
  await openEvidence('Search demand')
  await screen.findByRole('table', { name: 'Search demand from the selected refresh' })
  await act(async () => { router.history.back() })
  const selectedData = await screen.findByRole('table', { name: 'Monthly search demand' })
  expect(within(selectedData).getByRole('row', { name: 'Sep 2026 25' })).not.toBeNull()
  expect(within(selectedData).queryByRole('row', { name: 'Jul 2026 70' })).toBeNull()
  expect(router.state.location.search).toMatchObject({ seoDemandKeyword: 'solar installer', seoDemandPage: 2, seoRunId: saved.id })
  await act(async () => { await router.navigate({ to: '/projects/$projectName/seo-data', params: { projectName: 'example' }, search: previous => ({ ...previous, seoDemandKeyword: 'unavailable search' }) }) })
  await screen.findByRole('heading', { name: 'Saved search unavailable' })
  expect(screen.queryByRole('table', { name: 'Monthly search demand' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Show available searches' }))
  await screen.findByRole('row', { name: 'Jul 2026 70' })
})

test('organic research reads saved evidence and filters gap pages without starting a refresh', async () => {
  const reads: URL[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    expect(request.method).toBe('GET')
    const url = new URL(request.url)
    reads.push(url)
    if (url.pathname.endsWith('/context')) return json({ ...context, access: { canRun: false, canWrite: false } })
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [research] })
    if (url.pathname.endsWith('/overview')) return json({ ...overview(research), summary: null, competitorCount: 1, keywordGapCount: 26 })
    if (url.pathname.endsWith('/competitors')) return json({ runId: 'saved-research', total: 1, limit: 25, offset: 0, items: [{ target: research.targets[0], domain: 'rival.com', sharedKeywords: 0, averagePosition: null, organicKeywords: 300, estimatedOrganicTraffic: 1250, provenance: source }] })
    if (url.pathname.endsWith('/keyword-gaps')) return json({ runId: 'saved-research', total: url.searchParams.get('kind') === 'missing' ? 0 : 26, limit: 25, offset: Number(url.searchParams.get('offset')), items: url.searchParams.get('kind') === 'missing' ? [] : [{ target: research.targets[0], competitor: research.competitors![0], keyword: 'organic comparison', targetRankOrganic: 13, competitorRankOrganic: 4, targetUrl: 'https://example.com/ranking', competitorUrl: 'https://rival.com/ranking', searchVolume: 0, keywordDifficulty: null, cpcUsd: null, kind: 'outranked', rankGap: 9, provenance: source }] })
    throw new Error(`Unexpected research request ${url.pathname}`)
  })
  const { router } = await mount('research')
  await openEvidence('Organic competitors')
  const competitors = await screen.findByRole('table', { name: 'Organic competitors, from the selected refresh' })
  expect(within(competitors).getByText('rival.com')).not.toBeNull()
  expect(within(competitors).getByText('0')).not.toBeNull()
  expect(within(competitors).getByText('Not supplied')).not.toBeNull()
  expect(screen.queryByRole('button', { name: 'Review refresh' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Manage profiles' })).toBeNull()
  for (const [label, sort] of [['Competitor', 'domain'], ['Shared searches', 'shared'], ['Avg. position', 'position'], ['Est. organic traffic', 'traffic']]) {
    const button = within(competitors).getByRole('button', { name: label, exact: true })
    for (const [value, direction] of [[sort, 'ascending'], [`-${sort}`, 'descending']]) {
      button.focus()
      fireEvent.click(button)
      await waitForState(() => expect(reads.at(-1)!.searchParams.get('sort')).toBe(value))
      expect(button.closest('th')?.getAttribute('aria-sort')).toBe(direction)
      expect(document.activeElement).toBe(button)
    }
  }
  fireEvent.click(screen.getByRole('tab', { name: 'Search gaps', exact: true }))
  const gaps = await screen.findByRole('table', { name: 'Search gaps, from the selected refresh' })
  expect(within(gaps).getByText('+9')).not.toBeNull()
  expect(within(gaps).getByRole('link', { name: 'https://rival.com/ranking', hidden: true })).not.toBeNull()
  expect(Object.fromEntries(reads.find(url => url.pathname.endsWith('/keyword-gaps'))!.searchParams)).toEqual({ profileId: 'research', runId: 'saved-research', limit: '25', offset: '0' })
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  await waitForState(() => expect(reads.at(-1)!.searchParams.get('offset')).toBe('25'))
  for (const [label, sort] of [['Search', 'keyword'], ['Comparison', 'kind'], ['Your rank', 'target-rank'], ['Competitor rank', 'competitor-rank'], ['Rank gap', 'rank-gap'], ['Monthly searches', 'volume']]) {
    const button = within(gaps).getByRole('button', { name: label, exact: true })
    for (const [value, direction] of [[sort, 'ascending'], [`-${sort}`, 'descending']]) {
      button.focus()
      fireEvent.click(button)
      await waitForState(() => expect(reads.at(-1)!.searchParams.get('sort')).toBe(value))
      expect(Object.fromEntries(reads.at(-1)!.searchParams)).toEqual({ profileId: 'research', runId: 'saved-research', limit: '25', offset: '0', sort: value })
      expect(button.closest('th')?.getAttribute('aria-sort')).toBe(direction)
      expect(document.activeElement).toBe(button)
    }
  }
  fireEvent.change(screen.getByRole('combobox', { name: 'Comparison' }), { target: { value: 'missing' } })
  await screen.findByRole('heading', { name: 'No matching comparisons' })
  expect(Object.fromEntries(reads.at(-1)!.searchParams)).toEqual({ profileId: 'research', runId: 'saved-research', limit: '25', offset: '0', kind: 'missing', sort: '-volume' })
  fireEvent.change(screen.getByRole('combobox', { name: 'Comparison' }), { target: { value: 'shared' } })
  await screen.findByText('organic comparison')
  expect(reads.at(-1)!.searchParams.get('kind')).toBe('shared')
  expect(reads.at(-1)!.searchParams.get('sort')).toBe('-volume')
  expect(router.state.location.search).toMatchObject({ seoGapKind: 'shared', seoSort: '-volume' })
  fireEvent.change(screen.getByRole('combobox', { name: 'Rows per page' }), { target: { value: '10' } })
  await waitFor(() => expect(reads.at(-1)!.searchParams.get('limit')).toBe('10'))
  const jump = screen.getByRole('spinbutton', { name: 'Go to page' })
  await waitFor(() => expect(jump.matches(':enabled')).toBe(true))
  fireEvent.change(jump, { target: { value: '3' } })
  fireEvent.click(screen.getByRole('button', { name: 'Go' }))
  await waitFor(() => expect(Object.fromEntries(reads.at(-1)!.searchParams)).toEqual({ profileId: 'research', runId: 'saved-research', sort: '-volume', kind: 'shared', limit: '10', offset: '20' }))
})

test('research profile editor saves explicit comparison domains and respects narrower scope capabilities', async () => {
  const writes: SeoProfileInput[] = []
  const configured = { ...context, connections: [{ ...context.connections[0]!, capabilities: research.capabilities }], scopes: [
    { ...context.scopes[0]!, capabilities: research.capabilities },
    { ...context.scopes[1]!, capabilities: ['keyword-metrics'], reason: 'Domain research requires project scope.' },
  ] }
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (request.method === 'PUT') { const { profile: input } = await request.json() as { profile: SeoProfileInput }; writes.push(input); return json({ ...research, ...input, revision: 2 }) }
    if (url.pathname.endsWith('/context')) return json(configured)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [research] })
    if (url.pathname.endsWith('/overview')) return json({ ...overview(research), summary: null })
    if (url.pathname.endsWith('/competitors')) return json({ runId: 'saved-research', total: 0, limit: 25, offset: 0, items: [] })
    throw new Error(`Unexpected editor request ${request.method} ${url.pathname}`)
  })
  await mount('research')
  await openProfileEditor('Edit profile')
  const form = screen.getByRole('form', { name: 'Edit SEO profile' })
  const comparisons = within(form).getByRole<HTMLTextAreaElement>('textbox', { name: /^Comparison domains/ })
  expect(comparisons.value).toBe('rival.com')
  fireEvent.change(comparisons, { target: { value: 'rival.com\nsecond.com' } })
  fireEvent.change(within(form).getByRole('spinbutton', { name: /^Result limit/ }), { target: { value: '50' } })
  fireEvent.click(within(form).getByRole('button', { name: 'Save profile' }))
  await waitForState(() => expect(writes).toHaveLength(1))
  expect(writes[0]).toMatchObject({ capabilities: research.capabilities, limit: 50, scope: { kind: 'project' }, competitors: [{ kind: 'domain', value: 'rival.com', includeSubdomains: true }, { kind: 'domain', value: 'second.com', includeSubdomains: true }] })
  await waitFor(() => expect(screen.queryByRole('form')).toBeNull())
  await openProfileEditor('Edit profile')
  fireEvent.change(screen.getByRole('combobox', { name: /^Measurement scope/ }), { target: { value: 'property:property-fr' } })
  expect(screen.queryByRole('checkbox', { name: 'Search gaps' })).toBeNull()
  expect(screen.queryByRole('checkbox', { name: 'Organic competitors' })).toBeNull()
  expect(screen.queryByRole('textbox', { name: /^Comparison domains/ })).toBeNull()
})

test.each([SeoRunStatuses.completed, SeoRunStatuses.partial, null])('selected profile freshness uses its %s evidence, never another profile completion', async status => {
  const selectedFinishedAt = '2026-10-18T12:00:00Z'
  const selectedOverview = overview(advanced)
  selectedOverview.status.lastCompletedAt = '2026-10-22T12:00:00Z'
  selectedOverview.evidenceRun = status ? { ...saved, id: 'saved-advanced', profileId: advanced.id, scope: advanced.scope, status, finishedAt: selectedFinishedAt } : null
  selectedOverview.evidenceRunId = selectedOverview.evidenceRun?.id ?? null
  selectedOverview.latestRun = selectedOverview.evidenceRun
  selectedOverview.summary = null
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple, advanced] })
    if (url.pathname.endsWith('/overview')) return json(selectedOverview)
    if (url.pathname.endsWith('/trends')) return trendEvidence(url, { kind: 'ranked', profileId: advanced.id, points: [], hasRankingReadings: false })
    if (url.pathname.endsWith('/ranked-keywords')) return json({ runId: 'saved-advanced', total: 0, limit: 25, offset: 0, items: [] })
    throw new Error(`Unexpected request ${url.pathname}`)
  })
  await mount('advanced')
  if (status) await openEvidence('Searches you rank for')
  await screen.findByRole('heading', { name: status ? 'No results returned' : 'No SEO results yet' })
  if (status) {
    const freshness = screen.getByText(/^Last refresh/)
    expect(freshness.querySelector('time')?.getAttribute('datetime')).toBe(selectedFinishedAt)
    expect(freshness.querySelector('time')?.textContent).toBe('Oct 18')
    // A partial refresh with no failed task says so in a caveat, the sentence in its tooltip.
    expect(screen.queryByRole('button', { name: 'Partial results: some tasks returned only part of their results or did not run. Open Refresh history for details.' }) !== null).toBe(status === SeoRunStatuses.partial)
  } else {
    expect(screen.getByText('No saved results')).not.toBeNull()
    expect(screen.queryByText(/^Last refresh/)).toBeNull()
  }
})

test.each([
  { hasSavedProfile: false, demo: false, role: 'admin' as const },
  { hasSavedProfile: false, demo: false, role: 'viewer' as const },
  { hasSavedProfile: true, demo: false, role: 'admin' as const },
  { hasSavedProfile: true, demo: true, role: 'admin' as const },
])('unconfigured SEO preserves evidence and offers role-appropriate host setup outside demos ($hasSavedProfile, $demo, $role)', async ({ hasSavedProfile, demo, role }) => {
  if (demo) window.__CANONRY_CONFIG__ = { demo: { enabled: true, readOnly: true, sampleData: true } }
  const reason = 'SEO execution is not configured on this host.'
  const scheduleRequests: URL[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith('/schedule')) scheduleRequests.push(url)
    if (url.pathname.endsWith('/context')) return json({ ...context, available: false, reason, access: { canWrite: role === 'admin', canRun: role === 'admin' }, connections: [], scopes: [{ ...context.scopes[0], supported: false, capabilities: [], reason }] })
    if (url.pathname.endsWith('/profiles')) return json({ profiles: hasSavedProfile ? [simple] : [] })
    if (hasSavedProfile && url.pathname.endsWith('/overview')) {
      const value = overview(simple)
      return json({ ...value, status: { ...value.status, available: false, reason, capabilities: [] } })
    }
    if (hasSavedProfile && url.pathname.endsWith('/trends')) return trendEvidence(url)
    if (hasSavedProfile && url.pathname.endsWith('/domain-intelligence')) return domainEvidence()
    if (hasSavedProfile && url.pathname.endsWith('/ranked-keywords')) return json({ runId: saved.id, total: 1, limit: 25, offset: 0, items: [ranked] })
    throw new Error(`Unexpected unconfigured-source request ${request.method} ${url.pathname}`)
  })
  await mount(hasSavedProfile ? simple.id : null, undefined, {}, { accountRole: role })
  if (hasSavedProfile) {
    await openEvidence('Searches you rank for')
    await screen.findByText('saved keyword')
    expect(scheduleRequests).toEqual([])
    expect(screen.getByRole('region', { name: 'SEO', exact: true })).toBeTruthy()
    if (demo) {
      expect(screen.queryByRole('button', { name: 'Review refresh' })).toBeNull()
      expect(screen.queryByText(reason)).toBeNull()
      expect(screen.queryByRole('link', { name: 'SEO setup guide' })).toBeNull()
      expect(screen.getByText(/Fictional demo data/)).toBeTruthy()
    } else {
      expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Review refresh' }).disabled).toBe(true)
      expect(screen.getAllByText(reason).length).toBeGreaterThan(0)
    }
  } else {
    await screen.findByRole('heading', { name: 'Configure an SEO data provider' })
    if (role === 'admin') {
      expect(screen.getByText('SEO sources are configured on the Canonry server.')).toBeTruthy()
      expect(screen.getByRole('link', { name: 'SEO setup guide' }).getAttribute('href')).toBe('https://github.com/Canonry/canonry/blob/main/docs/seo-data.md#host-configuration')
    } else {
      expect(screen.getByText('Ask your Canonry administrator to connect an SEO data source.')).toBeTruthy()
      expect(screen.queryByRole('link', { name: 'SEO setup guide' })).toBeNull()
    }
    expect(screen.queryByRole('combobox', { name: 'SEO profile' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Review refresh' })).toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
  }
  expect(screen.queryByRole('button', { name: 'New profile' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Manage profiles' })).toBeNull()
})

test('a configured source with an unavailable Advanced scope shows the plan recovery instruction', async () => {
  const reason = 'Publish a current Advanced Measurement plan first.'
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith('/context')) return json({ ...context, scopes: [{ ...context.scopes[0], supported: false, capabilities: [], reason }] })
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [] })
    throw new Error(`Unexpected unavailable-scope request ${request.method} ${url.pathname}`)
  })
  await mount(null)
  await screen.findByRole('heading', { name: 'SEO scope unavailable' })
  expect(screen.getByText(reason)).not.toBeNull()
  expect(screen.queryByRole('heading', { name: 'Configure an SEO data provider' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'New profile' })).toBeNull()
})

test.each(['Edit profile', 'New profile'] as const)('%s restores its opener after closing or cancelling the editor', async action => {
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple] })
    if (url.pathname.endsWith('/overview')) return json(overview(simple))
    if (url.pathname.endsWith('/trends')) return trendEvidence(url)
    if (url.pathname.endsWith('/domain-intelligence')) return domainEvidence()
    throw new Error(`Unexpected editor request ${request.method} ${url.pathname}`)
  })
  await mount()
  await screen.findByRole('tab', { name: 'Overview', selected: true })
  expect(screen.queryByRole('combobox', { name: 'SEO profile' })).toBeNull()
  for (const closeAction of ['Close profile editor', 'Cancel']) {
    const opener = await openProfileEditor(action)
    const form = await screen.findByRole('form', { name: action === 'Edit profile' ? 'Edit SEO profile' : 'New SEO profile' })
    await waitFor(() => expect(document.activeElement).toBe(within(form).getByRole('textbox', { name: 'Profile name' })))
    const close = within(form).getByRole('button', { name: closeAction })
    close.focus()
    fireEvent.click(close)
    await waitFor(() => expect(document.activeElement).toBe(opener))
    expect(screen.queryByRole('form')).toBeNull()
  }
})

test('profile editing clears unsupported datasets when Advanced scope narrows and saves only the allowed selection', async () => {
  const hostScope = { ...context.scopes[1]!, capabilities: ['keyword-metrics', 'ranked-keywords'] as SeoProfile['capabilities'] }
  const pathScope = { ...hostScope, key: 'property-docs', label: 'Documentation path', capabilities: ['keyword-metrics'] as SeoProfile['capabilities'], reason: 'This scope supports explicit keyword metrics only.' }
  let current = simple
  const writes: unknown[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (request.method === 'PUT') {
      const { profile: input } = await request.json() as { profile: SeoProfileInput }
      writes.push(input)
      current = { ...simple, ...input, revision: 2 }
      return json(current)
    }
    if (url.pathname.endsWith('/context')) return json({ ...context, scopes: [context.scopes[0], hostScope, pathScope] })
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [current] })
    if (url.pathname.endsWith('/overview')) return json({ ...overview(current), evidenceRun: saved, summary: overview(simple).summary })
    if (url.pathname.endsWith('/trends')) return trendEvidence(url)
    if (url.pathname.endsWith('/domain-intelligence')) return domainEvidence()
    throw new Error(`Unexpected request ${url.pathname}`)
  })
  await mount()
  await screen.findByRole('tab', { name: 'Overview', selected: true })
  await openProfileEditor('Edit profile')
  const form = screen.getByRole('form', { name: 'Edit SEO profile' })
  const dataset = (label: string) => within(form).getByRole<HTMLInputElement>('checkbox', { name: label })
  fireEvent.change(within(form).getByRole('combobox', { name: 'Measurement scope' }), { target: { value: 'property:property-fr' } })
  expect(within(form).queryByRole('checkbox', { name: 'Domain comparison' })).toBeNull()
  expect(dataset('Searches you rank for').checked).toBe(true)
  fireEvent.change(within(form).getByRole('combobox', { name: 'Measurement scope' }), { target: { value: 'property:property-docs' } })
  expect(within(form).queryByRole('checkbox', { name: 'Searches you rank for' })).toBeNull()
  expect(dataset('Search demand').checked).toBe(true)
  expect(within(form).getByText('This scope supports explicit keyword metrics only.')).not.toBeNull()
  fireEvent.click(within(form).getByRole('button', { name: 'Save profile' }))
  await waitForState(() => expect(writes).toHaveLength(1))
  expect(writes[0]).toMatchObject({ capabilities: ['keyword-metrics'], keywords: ['example keyword'], scope: { kind: 'property', key: 'property-docs', expectedPlanRevision: 7 } })
  await waitFor(() => expect(document.activeElement?.textContent).toBe(`SEO profile: ${simple.name}`))
  expect(screen.queryByRole('form', { name: 'Edit SEO profile' })).toBeNull()
})

test.each(['project', 'path Property'])('a new keyword-only profile for %s saves without unrelated target fields', async scopeLabel => {
  const pathScope: SeoContext['scopes'][number] = { kind: 'property', key: 'docs', label: 'Documentation path', planRevision: 7, supported: true, capabilities: ['keyword-metrics'], reason: 'Supports explicit keyword metrics only.' }
  let created: SeoProfile | undefined
  const writes: SeoProfileInput[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (request.method === 'PUT') {
      const { profile: input } = await request.json() as { profile: SeoProfileInput }
      writes.push(input)
      created = { ...input, id: url.pathname.split('/').at(-1)!, revision: 1, createdAt: source.collectedAt, updatedAt: source.collectedAt }
      return json(created)
    }
    if (url.pathname.endsWith('/context')) return json({ ...context, scopes: [context.scopes[0], pathScope] })
    if (url.pathname.endsWith('/profiles')) return json({ profiles: created ? [created] : [] })
    if (created && url.pathname.endsWith('/overview')) return json({
      status: { available: true, reason: null, capabilities: ['keyword-metrics'], profileCount: 1, latestRunId: null, latestRunStatus: null, lastCompletedAt: null },
      profiles: [created], latestRun: null, evidenceRun: null, evidenceRunId: null, summary: null,
      keywordMetricsCount: 0, domainIntelligenceCount: 0, rankedKeywordCount: 0, marketRankingCount: 0, competitorCount: 0, keywordGapCount: 0,
    } satisfies SeoOverview)
    throw new Error(`Unexpected profile creation request ${request.method} ${url.pathname}`)
  })
  await mount(null)
  fireEvent.click(await screen.findByRole('button', { name: 'New profile' }))
  const form = screen.getByRole('form', { name: 'New SEO profile' })
  fireEvent.change(within(form).getByRole('textbox', { name: 'Profile name' }), { target: { value: 'Keyword research' } })
  if (scopeLabel === 'path Property') {
    fireEvent.change(within(form).getByRole('combobox', { name: 'Measurement scope' }), { target: { value: 'property:docs' } })
  }
  for (const label of ['Searches you rank for', 'Domain comparison']) {
    const checkbox = within(form).queryByRole<HTMLInputElement>('checkbox', { name: label })
    if (checkbox?.checked) fireEvent.click(checkbox)
  }
  const keywords = within(form).getByRole<HTMLInputElement>('checkbox', { name: 'Search demand' })
  if (!keywords.checked) fireEvent.click(keywords)
  expect(within(form).queryByRole('group', { name: 'Sites to measure' })).toBeNull()
  expect(within(form).queryByRole('spinbutton', { name: 'Ranked searches per target' })).toBeNull()
  fireEvent.change(within(form).getByRole('textbox', { name: /^Searches/ }), { target: { value: 'solar installer\nhome solar cost' } })
  fireEvent.change(within(form).getByRole('combobox', { name: 'Search location' }), { target: { value: '2840' } })
  fireEvent.click(within(form).getByRole('button', { name: 'Save profile' }))
  await waitForState(() => expect(writes).toHaveLength(1))
  expect(writes[0]).toMatchObject({
    name: 'Keyword research', capabilities: ['keyword-metrics'], targets: [], keywords: ['solar installer', 'home solar cost'], locationCode: 2840, languageCode: 'en',
    scope: scopeLabel === 'path Property' ? { kind: 'property', key: 'docs', expectedPlanRevision: 7 } : { kind: 'project' },
  })
  await waitFor(() => expect(document.activeElement?.textContent).toBe('SEO profile: Keyword research'))
})

test('a stale profile keeps the draft, merges a saved limit and requires an explicit choice on a later overlapping edit', async () => {
  let current = simple
  const puts: { expectedRevision: number; profile: SeoProfileInput }[] = []
  const posts: string[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (request.method === 'POST') posts.push(url.pathname)
    if (request.method === 'PUT') {
      puts.push(await request.json() as typeof puts[number])
      if (puts.length < 3) {
        current = { ...current, revision: current.revision + 1, limit: 50, name: puts.length === 1 ? simple.name : 'Other name', keywords: puts.length === 1 ? simple.keywords : ['new saved search'] }
        return json({ error: { code: 'CONFLICT', message: 'Profile changed', details: { currentRevision: current.revision } } }, 409)
      }
      current = { ...current, ...puts[2]!.profile, revision: 4 }
      return json(current)
    }
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [current] })
    if (url.pathname.endsWith('/profiles/simple')) return json(current)
    if (url.pathname.endsWith('/overview')) return json(overview(current))
    if (url.pathname.endsWith('/trends')) return trendEvidence(url)
    throw new Error(`Unexpected profile request ${request.method} ${url.pathname}`)
  })
  await mount()
  await openProfileEditor('Edit profile')
  const name = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Profile name' })
  const save = () => fireEvent.click(screen.getByRole('button', { name: 'Save profile' }))
  fireEvent.change(name(), { target: { value: 'Local name' } })
  save()
  expect((await screen.findByRole('alert')).textContent).toContain('This profile changed')
  expect(screen.getByText('Result limit').nextElementSibling?.textContent).toBe('50')
  expect(name().value).toBe('Local name')
  fireEvent.click(screen.getByRole('button', { name: 'Review combined changes' }))
  expect(screen.getByRole<HTMLInputElement>('spinbutton', { name: 'Ranked searches per target' }).value).toBe('50')
  expect(name().value).toBe('Local name')
  expect(puts).toHaveLength(1)
  fireEvent.click(screen.getByRole('checkbox', { name: 'Search demand' }))
  save()
  const resolution = await screen.findByRole('combobox', { name: 'Resolve Profile name' })
  const combine = screen.getByRole<HTMLButtonElement>('button', { name: 'Review combined changes' })
  expect(combine.disabled).toBe(true)
  fireEvent.change(resolution, { target: { value: 'mine' } })
  expect(combine.disabled).toBe(true)
  fireEvent.change(screen.getByRole('combobox', { name: 'Resolve report settings' }), { target: { value: 'saved' } })
  fireEvent.click(combine)
  save()
  await waitFor(() => expect(screen.queryByRole('form')).toBeNull())
  expect(puts[1]!.profile.keywords).toEqual([])
  expect(puts[2]!.profile).toMatchObject({ capabilities: simple.capabilities, keywords: ['new saved search'] })
  expect(puts.map(write => [write.expectedRevision, write.profile.name, write.profile.limit])).toEqual([
    [1, 'Local name', 100], [2, 'Local name', 50], [3, 'Local name', 50],
  ])
  expect(posts).toEqual([])
})

test('new profile distinguishes identical group and market names, keeps its location and submits only active reports', async () => {
  const sharedScope = { key: 'coast', label: 'Coast', supported: true, planRevision: 7, reason: null }
  const writes: unknown[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (request.method === 'PUT') {
      writes.push(await request.json())
      return json({ error: { code: 'VALIDATION_ERROR', message: 'Profile name already used' } }, 400)
    }
    if (url.pathname.endsWith('/context')) return json({ ...context, scopes: [context.scopes[0], ...['group', 'market'].map(kind => ({ ...sharedScope, kind }))] })
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [] })
    throw new Error(`Unexpected profile request ${url.pathname}`)
  })
  await mount(null)
  fireEvent.click(await screen.findByRole('button', { name: 'New profile' }))
  expect(screen.queryByRole('button', { name: 'New profile' })).toBeNull()
  fireEvent.change(screen.getByRole('textbox', { name: 'Profile name' }), { target: { value: 'Coastal searches' } })
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Target 1' }).value).toBe('example.com')
  const location = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Search location' })
  expect(location.value).toBe('')
  fireEvent.change(location, { target: { value: '2840' } })
  const scope = screen.getByRole('combobox', { name: 'Measurement scope' })
  for (const label of ['Group · Coast', 'Market · Coast', 'Project · Entire project']) {
    fireEvent.change(scope, { target: { value: within(scope).getByRole<HTMLOptionElement>('option', { name: label }).value } })
    expect(location.value).toBe('2840')
  }
  const demand = screen.getByRole('checkbox', { name: 'Search demand' })
  const save = screen.getByRole('button', { name: 'Save profile' })
  fireEvent.click(demand)
  const long = 'hotel with waterfront dining and a pool near the old town'
  fireEvent.change(screen.getByRole('textbox', { name: /^Searches/ }), { target: { value: long } })
  fireEvent.click(save)
  expect(screen.getByRole('alert').textContent).toContain('line 1')
  expect(writes).toEqual([])
  fireEvent.click(demand)
  expect(screen.queryByRole('alert')).toBeNull()
  fireEvent.click(demand)
  expect(screen.getByRole<HTMLTextAreaElement>('textbox', { name: /^Searches/ }).value).toBe(long)
  fireEvent.click(demand)
  fireEvent.click(save)
  await waitFor(() => expect(writes).toHaveLength(1))
  expect(writes[0]).toMatchObject({ expectedRevision: 0, profile: { name: 'Coastal searches', keywords: [], locationCode: 2840, capabilities: ['ranked-keywords'], targets: simple.targets } })
})

test('an ambiguous refresh retry reuses its identity and a failed status read keeps saved evidence visible', async () => {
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
    if (url.pathname.endsWith('/overview')) return statusReadable ? json(overview(simple, syncing ? running : saved))
      : json({ error: { code: 'INTERNAL_ERROR', message: 'Refresh status unavailable' } }, 503)
    if (url.pathname.endsWith('/trends')) return trendEvidence(url)
    if (url.pathname.endsWith('/refresh-intents')) return json({ token: 'bounded-intent', expiresAt: '2026-10-23T12:00:00Z', profileId: simple.id, profileRevision: 1, taskCount: 3, targets: simple.targets, capabilities: simple.capabilities, availability: 'ready', reason: null })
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
  await screen.findByRole('heading', { name: 'Organic search performance' })
  fireEvent.click(screen.getByRole('button', { name: 'Review refresh' }))
  const review = await screen.findByRole('dialog', { name: 'Review refresh' })
  expect(review.textContent).toContain('3 planned provider requests. Charges may apply.')
  expect(review.textContent).toContain('Managed SEO source')
  expect(review.textContent).toContain('example.com · includes subdomains')
  expect(review.textContent).toContain('United States · 2840')
  expect(attempts).toBe(0)
  fireEvent.click(within(review).getByRole('button', { name: 'Confirm refresh' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Connection interrupted')
  fireEvent.click(screen.getByRole('button', { name: 'Retry refresh' }))
  expect((await screen.findByText('Refresh status unavailable')).closest('[role="alert"]')).not.toBeNull()
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh in progress' }).disabled).toBe(true)
  expect(screen.getByRole('heading', { name: 'Organic search performance' })).not.toBeNull()
  expect(screen.getByText('721')).not.toBeNull()
  statusReadable = true
  fireEvent.click(screen.getByRole('button', { name: 'Retry', exact: true }))
  await waitFor(() => expect(screen.queryByText('Refresh status unavailable')).toBeNull())
  expect(requests.filter(request => request.url.pathname.endsWith('/refresh-intents'))).toHaveLength(1)
  const syncs = requests.filter(request => request.url.pathname.endsWith('/sync'))
  expect(syncs).toHaveLength(2)
  expect(syncs[0].body).toEqual(syncs[1].body)
  expect(syncs[0].body).toEqual({ quoteToken: 'bounded-intent', idempotencyKey: expect.any(String) })
  expect(requests.filter(({ url }) => url.pathname.endsWith('/trends')).map(({ url }) => url.searchParams.get('profileId'))).toEqual(['simple'])
})

test('read-only access keeps source evidence available, exposes scope refusal, and cannot create or refresh', async () => {
  pinClockIn2026()
  const methods: string[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    methods.push(request.method)
    const url = new URL(request.url)
    if (url.pathname.endsWith('/context')) return json({ ...context, access: { canRun: false, canWrite: false }, scopes: [{ ...context.scopes[1], supported: false, reason: 'Exact host cannot be used for domain comparison.' }] })
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [advanced] })
    if (url.pathname.endsWith('/overview')) return json(overview(advanced))
    if (url.pathname.endsWith('/trends')) return rankedTrendEvidence(url)
    if (url.pathname.endsWith('/ranked-keywords')) return json({ runId: 'saved-advanced', total: 1, limit: 25, offset: 0, items: [ranked] })
    throw new Error(`Unexpected request ${request.method} ${url.pathname}`)
  })
  await mount('advanced')
  await openEvidence('Searches you rank for')
  const table = await screen.findByRole('table', { name: 'Searches you rank for, from the selected refresh' })
  expect(within(table).getByText('saved keyword')).not.toBeNull()
  expect(within(table).getByRole('columnheader', { name: 'Ranking page' })).toBeTruthy()
  expect(within(table).getByRole('cell', { name: ranked.url! })).toBeTruthy()
  expect(screen.getByText('Exact host cannot be used for domain comparison.')).not.toBeNull()
  expect(screen.queryByRole('button', { name: 'Review refresh' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'New profile' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Manage profiles' })).toBeNull()
  const trigger = within(table).getByRole('button', { name: 'Details for saved keyword', expanded: false })
  fireEvent.click(trigger)
  const evidence = document.getElementById(trigger.getAttribute('aria-controls')!)!
  expect(within(table).getByRole('row', { name: /\$2\.31/ })).toBe(evidence)
  expect(evidence.querySelector('td')?.colSpan).toBe(within(table).getAllByRole('columnheader').length)
  // The dataset is named by its kind; the vendor behind the host's source never reaches the client.
  expect(within(evidence).getByText('Dataset').nextElementSibling!.textContent).toBe('Searches you rank for')
  expect(within(evidence).getByText('Source updated').nextElementSibling!.textContent).toBe('Oct 19')
  expect(within(evidence).getByText('Collected').nextElementSibling!.textContent).toBe('Oct 20, 8:00 AM EDT')
  fireEvent.click(trigger)
  expect(within(table).queryByRole('row', { name: /\$2\.31/ })).toBeNull()
  expect(document.body.textContent).not.toMatch(/request cost|budget|billing|receipt|spend|dataforseo/i)
  expect(methods.every(method => method === 'GET')).toBe(true)
})

test('an unavailable saved profile never silently falls back to another scope', async () => {
  const reads: string[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    reads.push(url.pathname)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple] })
    throw new Error(`Unexpected scope read ${url.pathname}`)
  })
  const { client } = await mount('deleted-profile')
  await screen.findByRole('heading', { name: 'Profile unavailable' })
  await waitForState(() => expect(client.isFetching()).toBe(0))
  expect(reads.some(path => path.endsWith('/overview'))).toBe(false)
  expect(screen.queryByRole('button', { name: 'Review refresh' })).toBeNull()
})

test.each([404, 503])('an unavailable refresh (%s) keeps navigation and waits for explicit recovery before loading latest evidence', async status => {
  const reads: URL[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    reads.push(url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple, advanced] })
    if (url.pathname.endsWith('/runs/missing')) return json({ error: { code: status === 404 ? 'NOT_FOUND' : 'SERVICE_UNAVAILABLE', message: status === 404 ? 'SEO refresh not found.' : 'Refresh history is temporarily unavailable.' } }, status)
    if (url.pathname.endsWith('/overview')) return json(overview(simple))
    if (url.pathname.endsWith('/trends')) return trendEvidence(url)
    throw new Error(`Unexpected refresh recovery request ${request.method} ${url.pathname}`)
  })
  const { client, router } = await mount(simple.id, 'missing')
  await screen.findByRole('button', { name: 'Retry' })
  await waitForState(() => expect(client.isFetching()).toBe(0))
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'SEO profile' }).value).toBe(simple.id)
  expect(router.state.location.search.seoRunId).toBe('missing')
  expect(reads.some(url => url.pathname.endsWith('/overview'))).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'View latest data' }))
  await screen.findByRole('heading', { name: 'Organic search performance' })
  expect(router.state.location.search.seoRunId).toBeUndefined()
  expect(router.state.location.search.seoProfileId).toBe(simple.id)
  expect(reads.filter(url => url.pathname.endsWith('/overview')).map(url => Object.fromEntries(url.searchParams))).toEqual([{ profileId: 'simple' }])
})

test('editing a profile preserves the datasets and locale of its prior saved evidence', async () => {
  const edited: SeoProfile = { ...simple, revision: 2, capabilities: ['domain-intelligence'], locationCode: 2250, languageCode: 'fr' }
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [edited] })
    if (url.pathname.endsWith('/overview')) return json({ ...overview(edited), evidenceRun: { ...saved, capabilities: ['ranked-keywords'] } })
    if (url.pathname.endsWith('/trends')) return trendEvidence(url, { kind: 'ranked', hasRankingReadings: true, keyword: 'saved keyword', rankedKeywords: ['saved keyword'], points: [{ ...lastTrendPoint, rankOrganic: ranked.rankOrganic }] })
    if (url.pathname.endsWith('/ranked-keywords')) return json({ runId: saved.id, total: 1, limit: 25, offset: 0, items: [ranked] })
    throw new Error(`Unexpected current-profile dataset read ${url.pathname}`)
  })
  await mount()
  await openEvidence('Searches you rank for')
  const table = await screen.findByRole('table', { name: 'Searches you rank for, from the selected refresh' })
  expect(within(table).getByText('saved keyword')).not.toBeNull()
  expect(screen.getByRole('tab', { name: 'Searches you rank for' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.queryByRole('tab', { name: 'Domain comparison' })).toBeNull()
  expect(screen.getByRole('status').textContent).toContain('Showing results from earlier profile settings.')
  const details = openDataDetails()
  expect(details.getByText(/^Current profile source: .*Location 2250 · fr\.$/)).toBeTruthy()
  expect(details.getByText('Saved evidence: project. Location 2840 · en · profile revision 1.')).toBeTruthy()
})

test.each(['advanced', 'simple'])('a historical link preserves its refresh identity or refuses a mismatched %s profile', async profileId => {
  const reads: URL[] = []
  const historic = { ...saved, id: 'historic', profileId: advanced.id, scope: advanced.scope, profileRevision: 1, locationCode: 2250, languageCode: 'fr' }
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    reads.push(url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple, advanced] })
    if (url.pathname.endsWith('/runs/historic')) return json({ ...historic, tasks: [], results: { keywordMetrics: [], rankedKeywords: [], domainIntelligence: [], marketRankings: [] }, resultCounts: { keywordMetrics: 0, rankedKeywords: 0, domainIntelligence: 0, marketRankings: 0 }, resultsTruncated: false })
    if (url.pathname.endsWith('/overview')) return json({ ...overview(advanced, historic), evidenceRunId: historic.id, evidenceRun: historic })
    if (url.pathname.endsWith('/runs')) return json({ runs: [historic] })
    throw new Error(`Unexpected request ${url.pathname}`)
  })
  await mount(profileId, historic.id, { seoSort: '-rank' })
  if (profileId === 'simple') {
    await screen.findByRole('heading', { name: 'Refresh belongs to another profile' })
    expect(reads.some(url => url.pathname.endsWith('/overview'))).toBe(false)
  } else {
    const history = await screen.findByRole('dialog', { name: 'Refresh history' })
    await within(history).findByRole('button', { name: 'View saved data' })
    expect(within(history).getByRole('button', { name: 'View latest data' })).not.toBeNull()
    expect(screen.queryByRole('button', { name: 'Activity', exact: true, hidden: true })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Review refresh' })).toBeNull()
    await waitForState(() => expect(reads.find(url => url.pathname.endsWith('/overview'))?.searchParams.get('runId')).toBe('historic'))
  }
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

test.each([false, true])('a market-only source directs profile creation to the CLI or API (saved profile: %s)', async hasProfile => {
  const capabilities: SeoProfile['capabilities'] = ['market-rankings']
  vi.stubGlobal('fetch', async (request: Request) => {
    const path = new URL(request.url).pathname
    if (path.endsWith('/context')) return json({ ...marketContext, connections: [{ ...marketContext.connections[0], capabilities }], scopes: [{ ...marketContext.scopes[0], capabilities }] })
    if (path.endsWith('/profiles')) return json({ profiles: hasProfile ? [markets] : [] })
    if (path.endsWith('/overview')) return json({ ...overview(markets), evidenceRunId: null, evidenceRun: null, latestRun: null })
    if (path.endsWith('/schedule')) return json({}, 404)
    throw new Error(`Unexpected market profile request ${request.method} ${path}`)
  })
  await mount(hasProfile ? markets.id : null)
  if (!hasProfile) {
    expect(await screen.findByText('Set up market rankings with the CLI or API.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'New profile' })).toBeNull()
    return
  }

  fireEvent.click(await screen.findByRole('button', { name: 'Manage profiles' }))
  const menu = await screen.findByRole('menu', { name: 'SEO profile actions' })
  expect(within(menu).queryByRole('menuitem', { name: 'New profile' })).toBeNull()
  fireEvent.click(within(menu).getByRole('menuitem', { name: 'Edit profile' }))
  const form = await screen.findByRole('form', { name: 'Edit SEO profile' })
  expect(within(form).getByRole<HTMLInputElement>('checkbox', { name: 'Market rankings' }).checked).toBe(true)
})

// The saved refresh ran under revision 1; two of its ten searches failed.
const marketRun: SeoRun = { ...saved, id: 'saved-markets', profileId: 'markets', status: 'partial', capabilities: ['market-rankings'], scope: markets.scope, taskCount: 10, completedTasks: 8, failedTasks: 2, finishedAt: '2026-10-25T20:00:00Z' }
const nextRefresh: ScheduleDto = { id: 'seo-schedule', projectId: 'project-id', kind: 'seo-sync', cronExpr: '', recurrence: { everyDays: 14, startDate: '2026-11-08', time: '09:00' }, timezone: 'UTC', enabled: true, providers: [], nextRunAt: '2026-11-08T09:00:00.000Z', createdAt: source.collectedAt, updatedAt: source.collectedAt }
const marketSource: SeoProvenance = { ...source, dataset: 'dataforseo-serp/google/market-rankings', locationCode: 200623, device: 'mobile' }
const counts = (values: Partial<SeoMarketRankingCounts>): SeoMarketRankingCounts => ({ queries: 0, page1: 0, ranks11To20: 0, ranks21Plus: 0, notRanked: 0, partlyChecked: 0, failed: 0, cancelled: 0, needsWork: 0, rivalAhead: 0, ...values })
// Every figure differs, so a value shown under the wrong label fails.
const totals = counts({ queries: 18, page1: 2, ranks11To20: 3, ranks21Plus: 1, notRanked: 4, partlyChecked: 6, failed: 2, needsWork: 14, rivalAhead: 5 })
const regions: SeoMarketRankingSummary['groups'] = ['Coast', 'Desert', 'Lake', 'Mountain', 'Prairie', 'Valley'].map((name, index) => ({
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

/** A market-rankings profile's reads; `summaryFor` answers each summary request, and every read is recorded. */
function stubMarkets(summaryFor: (url: URL) => SeoMarketRankingSummary, extra: (request: Request, url: URL) => Promise<Response> | null = () => null) {
  const reads: URL[] = []
  const writes: unknown[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    if (request.method === 'PUT') { writes.push(await request.json()); return json({ ...markets, revision: 3 }) }
    reads.push(url)
    const handled = extra(request, url)
    if (handled) return handled
    if (url.pathname.endsWith('/context')) return json(marketContext)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [markets] })
    if (url.pathname.endsWith('/schedule')) return json(nextRefresh)
    if (url.pathname.endsWith('/overview')) return json({ ...overview(markets, marketRun), evidenceRunId: marketRun.id, evidenceRun: marketRun, summary: null, marketRankingCount: 18 })
    if (url.pathname.endsWith('/trends')) return trendEvidence(url, {
      kind: 'market', profileId: markets.id, target: markets.targets[0]!, locationCode: null, marketQueryCount: 18,
      points: [{ ...firstTrendPoint, organicKeywords: null, inTop10: null, estimatedOrganicTraffic: null, page1: 8 }, { ...trendGap, runId: marketRun.id, observedAt: marketRun.finishedAt! }],
      changes: { organicKeywords: null, inTop10: null, estimatedOrganicTraffic: null, page1: null },
    })
    if (url.pathname.endsWith('/market-rankings/summary')) return json(summaryFor(url))
    if (url.pathname.endsWith('/market-rankings')) {
      const items = url.searchParams.get('q') === 'nothing like this' ? [] : marketRows
      return json({ runId: marketRun.id, total: items.length, limit: 10, offset: 0, items })
    }
    throw new Error(`Unexpected request ${request.method} ${url.pathname}`)
  })
  const lastRead = (path: string) => Object.fromEntries(reads.filter(url => url.pathname.endsWith(path)).at(-1)!.searchParams)
  return { reads, writes, lastRead }
}
const summary = (values: Partial<SeoMarketRankingSummary> = {}): SeoMarketRankingSummary => ({ runId: marketRun.id, depth: 50, regionKey: null, marketKey: null, regionLabel: null, marketLabel: null, totals, groups: regions, ...values })

test('market rankings lead with the refresh, then server counts by outcome and the regions to open', async () => {
  const { lastRead } = stubMarkets(url => url.searchParams.get('regionKey') === 'coast'
    ? summary({ regionKey: 'coast', regionLabel: 'Coast Metro', totals: counts({ queries: 3, ranks11To20: 1, notRanked: 1, failed: 1, needsWork: 2, rivalAhead: 1 }), groups: [
      { key: 'harbor', label: 'Harbor, Coast', kind: 'market', counts: counts({ queries: 2, ranks11To20: 1, notRanked: 1, needsWork: 2, rivalAhead: 1 }) },
      { key: 'bayside', label: 'Bayside, Coast', kind: 'market', counts: counts({ queries: 1, failed: 1 }) },
    ] })
    : summary())
  const { router } = await mount('markets')
  await screen.findByRole('heading', { name: 'Google rankings over time' })
  expect(within(screen.getByRole('region', { name: 'Google rankings over time', exact: true })).getByRole('button', { name: /^About this chart\..*Data through Jul 20/ })).toBeTruthy()
  fireEvent.click(await screen.findByRole('button', { name: 'Latest rankings' }))
  const chartData = await screen.findByRole('table', { name: 'Google rank across markets' })
  expect(within(chartData).getByRole('row', { name: 'Not in top 50 4' })).not.toBeNull()
  fireEvent.click(await screen.findByRole('button', { name: 'Open Market rankings' }))
  const figures = await screen.findByRole('region', { name: 'Google rank' })
  expect(router.state.location.search.seoView).toBe('market-rankings')
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Market rankings', selected: true }))
  // The caption names what the rank figures leave out, so they reconcile with the total.
  expect(within(figures).getByText('18 queries · 6 partly checked · 2 failed')).not.toBeNull()
  const freshness = screen.getByText(/^Last refresh/)
  expect(freshness.querySelector('time')?.dateTime).toBe('2026-10-25T20:00:00Z')
  expect(screen.queryByText(/Next scheduled refresh/)).toBeNull()
  expect(screen.getByRole('button', { name: /^About refreshes\..*Next scheduled refresh Nov 8/ })).toBeTruthy()
  expect(screen.getByRole('button', { name: '2 searches failed: 2 of 10 searches in this refresh returned no results. Their queries show as Failed.' })).not.toBeNull()
  expect(lastRead('/schedule')).toEqual({ kind: 'seo-sync' })
  const values = within(figures).getAllByRole('definition')
  expect(within(figures).getAllByRole('term').map((term, index) => [term.textContent, values[index]!.textContent])).toEqual([
    ['Page 1', '2'], ['11-20', '3'], ['21-50', '1'], ['Not in top 50', '4'], ['Rival ahead', '5'],
  ])
  expect(lastRead('/market-rankings/summary')).toEqual({ profileId: 'markets', runId: 'saved-markets' })

  // Regions arrive in the API's order, five at a time; a header re-sorts them.
  const regionTable = screen.getByRole('table', { name: 'Google rank by region' })
  const regionNames = () => within(regionTable).getAllByRole('rowheader').map(cell => cell.textContent)
  expect(regionNames()).toEqual(['Coast Metro', 'Desert Metro', 'Lake Metro', 'Mountain Metro', 'Prairie Metro'])
  expect(within(within(regionTable).getAllByRole('row')[1]!).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['10', '0', '6', '0', '0', '0', ''])
  expect(screen.getByText('1 to 5 of 6 regions')).not.toBeNull()
  fireEvent.click(screen.getAllByRole('button', { name: 'Next' })[0]!)
  expect(regionNames()).toEqual(['Valley Metro'])
  fireEvent.click(within(regionTable).getByRole('button', { name: 'Rival ahead' }))
  expect(regionNames()).toEqual(['Valley Metro', 'Prairie Metro', 'Mountain Metro', 'Lake Metro', 'Desert Metro'])
  expect(within(regionTable).getByRole('button', { name: 'Rival ahead' }).closest('th')!.getAttribute('aria-sort')).toBe('descending')

  // Opening a region puts it in the URL and reads its markets.
  fireEvent.click(within(regionTable).getByRole('link', { name: 'Desert Metro' }))
  await waitForState(() => expect(router.state.location.search).toMatchObject({ seoProfileId: 'markets', seoRegion: 'desert' }))
  fireEvent.click(await screen.findByRole('link', { name: 'All markets' }))
  await waitForState(() => expect(router.state.location.search.seoRegion).toBeUndefined())
  await router.navigate({ to: '/projects/$projectName/seo-data', params: { projectName: 'example' }, search: { seoProfileId: 'markets', seoRegion: 'coast' } })
  const trail = await screen.findByRole('navigation', { name: 'Market rankings scope' })
  expect(within(trail).getByText('Coast Metro').getAttribute('aria-current')).toBe('page')
  const marketTable = screen.getByRole('table', { name: 'Google rank by market' })
  expect(within(marketTable).getAllByRole('rowheader').map(cell => cell.textContent)).toEqual(['Harbor, Coast', 'Bayside, Coast'])
  expect(screen.getByText('3 queries · 1 failed')).not.toBeNull()
  await waitForState(() => expect(lastRead('/market-rankings')).toMatchObject({ regionKey: 'coast', outcome: 'needs-work' }))
  fireEvent.click(within(marketTable).getByRole('link', { name: 'Harbor, Coast' }))
  await waitForState(() => expect(router.state.location.search).toMatchObject({ seoRegion: 'coast', seoMarket: 'harbor' }))
})

test('queries open on what needs work, closest to page 1, and every filter, order and search is an API read kept in the URL', async () => {
  const { lastRead } = stubMarkets(() => summary())
  const { router } = await mount('markets')
  await openEvidence('Market rankings')
  const table = await screen.findByRole('table', { name: 'Queries: Needs work' })
  const historyLength = router.history.length
  expect(lastRead('/market-rankings')).toEqual({ profileId: 'markets', runId: 'saved-markets', outcome: 'needs-work', sort: 'rank', limit: '10', offset: '0' })
  const show = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Ranking filter' })
  // Not searched has no rows, so it is not offered.
  expect([...show.options].map(option => option.textContent)).toEqual(['Needs work (14)', 'Page 1 (2)', '11-20 (3)', '21-50 (1)', 'Not in top 50 (4)', 'Rival ahead (5)', 'Partly checked (6)', 'Failed (2)', 'All (18)'])
  // A settled result is announced once, politely.
  const announced = () => screen.getAllByRole('status').map(status => status.textContent)
  expect(announced()).toContain('3 queries: Needs work')

  const [ranked, partial, failed] = within(table).getAllByRole('row').slice(1)
  expect(within(ranked!).getAllByRole('cell')[0]!.textContent).toBe('11')
  expect(within(ranked!).getAllByRole('cell')[1]!.textContent).toBe('rival.comAhead')
  expect(within(ranked!).getAllByRole('cell')[2]!.textContent).toBe('3')
  expect(within(ranked!).getAllByRole('cell')[3]!.textContent).toBe('+8')
  expect(within(partial!).getAllByRole('cell')[0]!.textContent).toBe('Not in top 30')
  expect(within(partial!).getByRole('button', { name: 'Only the top 30 of 50 results came back for this search, so ranks past 30 are unknown.' })).not.toBeNull()
  expect(within(partial!).getAllByRole('cell')[1]!.textContent).toBe('None in top 30')
  expect(within(failed!).getByRole('button', { name: 'Failed: the source returned no results for this search in this refresh.' })).not.toBeNull()
  expect(within(failed!).getAllByRole('cell')[1]!.textContent).toBe('No result')
  // Details open in a full-width row under the query, the ranking page first and linked.
  const open = (row: HTMLElement, query: string) => {
    const button = within(row).getByRole('button', { name: new RegExp(`^Details\\s*for ${query} in Harbor, Coast$`) })
    fireEvent.click(button)
    expect(button.getAttribute('aria-expanded')).toBe('true')
    const details = document.getElementById(button.getAttribute('aria-controls')!)!
    expect(details.querySelector('td')!.getAttribute('colspan')).toBe('6')
    return details
  }
  const rankedDetails = open(ranked!, 'apartments near the harbor')
  expect(within(rankedDetails).getByRole('link', { name: 'https://example.com/harbor' }).getAttribute('href')).toBe('https://example.com/harbor')
  expect(within(rankedDetails).getByText('Searched as').nextElementSibling!.textContent).toBe('“apartments near the harbor” from Harbor, TX')
  expect(within(rankedDetails).getByText('Position on the page, counting maps and other blocks').nextElementSibling!.textContent).toBe('14')
  expect([...within(rankedDetails).getByText('Tracked competitors in these results').nextElementSibling!.children].map(item => item.textContent)).toEqual(['rival.com', '#3', 'other.com', '#30'])
  expect(within(rankedDetails).getByText('Dataset').nextElementSibling!.textContent).toBe('Market rankings')
  const failedDetails = open(failed!, 'pet friendly lofts')
  expect(within(failedDetails).getByText('Ranking page').nextElementSibling!.textContent).toBe('No result: the search failed')
  expect(within(failedDetails).queryByText('Dataset')).toBeNull()
  expect(within(open(partial!, 'lofts with parking')).getByText('Results checked').nextElementSibling!.textContent).toBe('Top 30 of 50')

  fireEvent.click(within(table).getByRole('button', { name: 'Google rank' }))
  await waitForState(() => expect(lastRead('/market-rankings')).toMatchObject({ sort: '-rank', outcome: 'needs-work' }))
  expect(within(table).getByRole('button', { name: 'Google rank' }).closest('th')!.getAttribute('aria-sort')).toBe('descending')
  fireEvent.change(show, { target: { value: 'failed' } })
  await waitForState(() => expect(lastRead('/market-rankings')).toMatchObject({ outcome: 'failed', sort: '-rank', offset: '0' }))
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a query' }), { target: { value: 'nothing like this' } })
  await screen.findByRole('heading', { name: 'No queries match' })
  expect(lastRead('/market-rankings')).toMatchObject({ outcome: 'failed', q: 'nothing like this' })
  expect(announced()).toContain('No queries match')
  // The investigation is in the URL, without a history entry per change.
  await waitForState(() => expect(router.state.location.search).toMatchObject({ seoProfileId: 'markets', seoShow: 'failed', seoSort: '-rank', seoQ: 'nothing like this' }))
  expect(router.history.length).toBe(historyLength)
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
  await screen.findByRole('table', { name: 'Queries: All' })
  expect(lastRead('/market-rankings')).toEqual({ profileId: 'markets', runId: 'saved-markets', sort: '-rank', limit: '10', offset: '0' })
  expect(screen.getByRole<HTMLInputElement>('searchbox', { name: 'Find a query' }).value).toBe('')
  await waitForState(() => expect(router.state.location.search).toMatchObject({ seoShow: 'all', seoSort: '-rank' }))
  expect('seoQ' in router.state.location.search).toBe(false)
  // Filtering re-renders the view in place; the region table above it stays a single table.
  expect(screen.getAllByRole('table', { name: 'Google rank by region' })).toHaveLength(1)
})

test('a saved link reopens the same filter, order and search, and a new filter starts at the first page', async () => {
  const { lastRead } = stubMarkets(() => summary(), (_request, url) => url.pathname.endsWith('/market-rankings')
    ? Promise.resolve(json({ runId: marketRun.id, total: 25, limit: 10, offset: Number(url.searchParams.get('offset')), items: marketRows }))
    : null)
  await mount('markets', undefined, { seoShow: 'rival-ahead', seoSort: '-rank', seoQ: 'harbor' })
  await screen.findByRole('table', { name: 'Queries: Rival ahead' })
  expect(lastRead('/market-rankings')).toEqual({ profileId: 'markets', runId: 'saved-markets', outcome: 'rival-ahead', sort: '-rank', q: 'harbor', limit: '10', offset: '0' })
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Ranking filter' }).value).toBe('rival-ahead')
  expect(screen.getByRole<HTMLInputElement>('searchbox', { name: 'Find a query' }).value).toBe('harbor')
  fireEvent.click(screen.getAllByRole('button', { name: 'Next' }).at(-1)!)
  await waitForState(() => expect(lastRead('/market-rankings')).toMatchObject({ outcome: 'rival-ahead', offset: '10' }))
  fireEvent.change(screen.getByRole('combobox', { name: 'Ranking filter' }), { target: { value: 'failed' } })
  await waitForState(() => expect(lastRead('/market-rankings')).toMatchObject({ outcome: 'failed', offset: '0' }))
  // Returning to the earlier filter starts over too, rather than reopening its old page.
  fireEvent.change(screen.getByRole('combobox', { name: 'Ranking filter' }), { target: { value: 'rival-ahead' } })
  await waitForState(() => expect(lastRead('/market-rankings')).toMatchObject({ outcome: 'rival-ahead', offset: '0' }))
  expect(screen.getByText('1 to 3 of 25 queries')).not.toBeNull()
})

test('a scope with nothing off page 1 opens on every query', async () => {
  const { lastRead } = stubMarkets(() => summary({ totals: counts({ queries: 3, page1: 3 }), groups: [] }))
  await mount('markets')
  await openEvidence('Market rankings')
  await screen.findByRole('table', { name: 'Queries: All' })
  expect(lastRead('/market-rankings')).toEqual({ profileId: 'markets', runId: 'saved-markets', sort: 'rank', limit: '10', offset: '0' })
  expect(screen.getByRole<HTMLSelectElement>('combobox', { name: 'Ranking filter' }).value).toBe('all')
  // A lone market would only repeat the queries, so there is no table of groups to open.
  expect(screen.queryByRole('table', { name: /^Google rank by/ })).toBeNull()
})

test('market-rankings refresh history counts searches, and editing the profile keeps its search settings', async () => {
  pinClockIn2026()
  const search = (id: string, status: SeoRun['status'], error: string | null, searchText: string, retried = false) => ({ id, capability: 'market-rankings' as const, target: markets.targets[0]!, status, error, remoteTaskId: null, searchText, locationLabel: 'Dallas-Ft. Worth, TX', retried })
  const { writes } = stubMarkets(() => summary(), (_request, url) => {
    if (url.pathname.endsWith('/runs/saved-markets')) return Promise.resolve(json({ ...marketRun, tasks: [search('t1', 'completed', null, 'best apartments in Dallas'), search('t2', 'failed', 'The source refused this search.', 'cheap apartments Dallas', true), search('t3', 'completed', null, 'pet friendly apartments Dallas')], results: { keywordMetrics: [], rankedKeywords: [], domainIntelligence: [], marketRankings: [] }, resultCounts: { keywordMetrics: 0, rankedKeywords: 0, domainIntelligence: 0, marketRankings: 8 }, resultsTruncated: false }))
    if (url.pathname.endsWith('/runs')) return Promise.resolve(json({ runs: [marketRun] }))
    return null
  })
  await mount('markets')
  await screen.findByRole('heading', { name: 'Google rankings over time' })
  // The saved refresh searched from each market's location, never the profile's one location code.
  const dataDetails = openDataDetails()
  expect(dataDetails.getByText(/^Current profile source: .*Market locations · en\.$/)).toBeTruthy()
  expect(dataDetails.getByText('Saved evidence: project. Market locations · en · profile revision 1.')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toContain('Showing results from earlier profile settings.')

  const historyButton = screen.getByRole('button', { name: 'Refresh history' })
  fireEvent.click(historyButton)
  const history = await screen.findByRole('dialog', { name: 'Refresh history' })
  expect(await within(history).findByText('8 of 10 searches completed · 2 failed')).not.toBeNull()
  expect(within(history).getByRole('list', { name: 'SEO refreshes' }).querySelector('time')?.textContent).toBe('Oct 20, 8:00 AM EDT')
  fireEvent.click(within(history).getByRole('button', { name: /^Details\s*for refresh saved-markets$/ }))
  const details = await within(history).findByText('The source refused this search.')
  const panel = details.closest('[id="seo-run-saved-markets"]') as HTMLElement
  expect(within(panel).getByText('Profile revision 1 · Market locations · en')).not.toBeNull()
  expect(within(panel).getAllByRole('listitem')).toHaveLength(1)
  // The failed search is named by what was searched and where, not by the target every search shares, and says it was already retried.
  expect(within(panel).getByText('Market rankings · “cheap apartments Dallas” from Dallas-Ft. Worth, TX · retried once')).not.toBeNull()
  fireEvent.click(within(history).getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(document.activeElement).toBe(historyButton))

  await openProfileEditor('Edit profile')
  const form = screen.getByRole('form', { name: 'Edit SEO profile' })
  // Market rankings keep their own profile and report one target, so other datasets and a second target are unavailable.
  expect(within(form).queryByRole('checkbox', { name: 'Search demand' })).toBeNull()
  expect(within(form).getByText('Market rankings use their own profile.')).toBeTruthy()
  expect(within(form).getByRole<HTMLInputElement>('checkbox', { name: 'Market rankings' }).checked).toBe(true)
  expect(within(form).getByRole<HTMLButtonElement>('button', { name: 'Add target' }).disabled).toBe(true)
  fireEvent.change(within(form).getByRole('textbox', { name: 'Profile name' }), { target: { value: 'Markets by metro' } })
  fireEvent.click(within(form).getByRole('button', { name: 'Save profile' }))
  await waitForState(() => expect(writes).toHaveLength(1))
  expect(writes[0]).toMatchObject({ expectedRevision: 2, profile: { name: 'Markets by metro', capabilities: ['market-rankings'], targets: markets.targets, rankings: markets.rankings } })
  await waitFor(() => expect(form.isConnected).toBe(false))
  await openProfileEditor('New profile')
  const created = screen.getByRole('form', { name: 'New SEO profile' })
  // Market-rankings setup (locations, depth, device) is not in the web editor yet.
  expect(within(created).queryByRole('checkbox', { name: 'Market rankings' })).toBeNull()
  expect(within(created).getByText('Set up market rankings with the CLI or API.')).toBeTruthy()
})

test('SEO overview shows rank distribution, ranked searches preview with AI Visibility badges, and By page / band filtering on Searches you rank for', async () => {
  const reads: URL[] = []
  const richOverview: SeoOverview = {
    ...overview(simple),
    evidenceRun: { ...saved, capabilities: [...simple.capabilities, ...research.capabilities] },
    rankedKeywordCount: 3,
    competitorCount: 2,
    keywordGapCount: 5,
    summary: { ...overview(simple).summary!, top1: 5, top2To3: 15, top4To10: 40, top11To20: 30, beyond20: 110 },
    rankedKeywordBands: { top3: 1, pos4To10: 1, pos11To20: 1, pos21Plus: 0, unranked: 0 },
    keywordGapCounts: { missing: 3, outranked: 1, shared: 1 },
    topRankedKeywords: [
      { keyword: 'best aeo platform', url: 'https://example.com/platform', rankOrganic: 2, searchVolume: 900, estimatedTraffic: 120, trackedInAiVisibility: true },
    ],
    closeToPage1Keywords: [
      { keyword: 'aeo guide', url: 'https://example.com/guide', rankOrganic: 12, searchVolume: 400, estimatedTraffic: 18, trackedInAiVisibility: false },
    ],
  }
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    reads.push(url)
    if (url.pathname.endsWith('/context')) return json(context)
    if (url.pathname.endsWith('/profiles')) return json({ profiles: [simple] })
    if (url.pathname.endsWith('/overview')) return json(richOverview)
    if (url.pathname.endsWith('/trends')) return trendEvidence(url)
    if (url.pathname.endsWith('/ranked-keywords')) {
      const band = url.searchParams.get('band')
      const includePages = url.searchParams.get('includePages') === 'true'
      const items = band === '21-plus' ? [] : band === '11-20'
        ? [{ ...ranked, keyword: 'aeo guide', url: 'https://example.com/guide', rankOrganic: 12, trackedInAiVisibility: false }]
        : [{ ...ranked, keyword: 'best aeo platform', url: 'https://example.com/platform', rankOrganic: 2, trackedInAiVisibility: true }]
      return json({
        runId: saved.id, total: items.length, limit: 25, offset: 0, items,
        bandCounts: { top3: 1, pos4To10: 0, pos11To20: 1, pos21Plus: 0, unranked: 0 },
        ...(includePages ? { totalPages: 1, pages: [{ url: 'https://example.com/platform', keywordCount: 2, top3Count: 1, top10Count: 1, bestRank: 2, totalEstimatedTraffic: 120, topKeyword: 'best aeo platform' }] } : {}),
      })
    }
    throw new Error(`Unexpected request ${request.method} ${url.pathname}`)
  })

  const { router } = await mount('simple')
  // Overview surfaces server-computed whole-domain distribution bar (read-only) + ranked searches preview without extra fetches.
  await screen.findByRole('heading', { name: 'Current Google rank distribution' })
  expect(screen.getByRole('img', { name: /Domain Google rank distribution: Position 1: 5, Positions 2 to 3: 15, Positions 4 to 10: 40, Positions 11 to 20: 30, Positions 21\+: 110/ })).toBeTruthy()
  // Whole-domain summary counts are not clickable filters into the bounded saved-searches list.
  expect(screen.queryByRole('button', { name: /Position 1/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /Positions 2 to 3/ })).toBeNull()
  // Saved-search bands link with exact saved counts.
  expect(screen.getByRole('button', { name: 'Top 3 (1)' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Positions 11 to 20 (1)' })).toBeTruthy()
  const preview = screen.getByRole('table', { name: 'Searches you rank for preview' })
  expect(within(preview).getByText('best aeo platform')).toBeTruthy()
  expect(within(preview).getByText('AI Visibility')).toBeTruthy()
  // The server's shared filter includes outranked rows, so the disjoint count cannot open it.
  expect(screen.getByText('You lead or tie').parentElement?.textContent).toMatch(/^You lead or tie\s*1$/)
  expect(screen.queryByRole('button', { name: /You lead or tie/ })).toBeNull()
  expect(screen.getByRole('button', { name: 'View all 3 saved searches' })).toBeTruthy()

  fireEvent.click(screen.getByRole('radio', { name: 'Close to page 1 (11 to 20)' }))
  expect(within(preview).getByText('aeo guide')).toBeTruthy()

  // Only the selected position band will open.
  expect(screen.queryByRole('button', { name: /View all/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'View 1 saved search in positions 11 to 20' }))
  const table = await screen.findByRole('table', { name: 'Searches you rank for, from the selected refresh' })
  expect(within(table).getByText('aeo guide')).toBeTruthy()
  expect(reads.filter(url => url.pathname.endsWith('/ranked-keywords')).at(-1)!.searchParams.get('band')).toBe('11-20')

  // Sorting preserves focus and sends server sort param.
  const posBtn = within(table).getByRole('button', { name: 'Position', exact: true })
  posBtn.focus()
  fireEvent.click(posBtn)
  await waitForState(() => expect(reads.filter(url => url.pathname.endsWith('/ranked-keywords')).at(-1)!.searchParams.get('sort')).toBe('rank'))
  expect(posBtn.closest('th')?.getAttribute('aria-sort')).toBe('ascending')
  expect(document.activeElement).toBe(posBtn)

  // Switching to By page requests includePages=true and clicking a page filters By search by that URL.
  fireEvent.click(screen.getByRole('radio', { name: 'By page', exact: true }))
  const pagesTable = await screen.findByRole('table', { name: 'Ranking pages grouped from saved searches' })
  expect(reads.filter(url => url.pathname.endsWith('/ranked-keywords')).at(-1)!.searchParams.get('includePages')).toBe('true')
  fireEvent.click(within(pagesTable).getByRole('button', { name: 'Find searches or URLs containing https://example.com/platform' }))
  await waitForState(() => expect(reads.filter(url => url.pathname.endsWith('/ranked-keywords')).at(-1)!.searchParams.get('q')).toBe('https://example.com/platform'))
  const input = screen.getByRole('searchbox', { name: 'Find a search or URL' })
  expect(document.activeElement).toBe(input)
  expect(router.state.location.search).toMatchObject({ seoQ: 'https://example.com/platform', seoBand: '11-20', seoSort: 'rank' })
  await act(async () => { router.history.back() })
  expect(await screen.findByRole('table', { name: 'Ranking pages grouped from saved searches' })).toBeTruthy()
  expect(router.state.location.search).toMatchObject({ seoBand: '11-20', seoSort: 'rank' })
  expect(router.state.location.search.seoQ).toBeUndefined()
  await act(async () => { router.history.forward() })
  expect(await screen.findByRole('table', { name: 'Searches you rank for, from the selected refresh' })).toBeTruthy()
  expect((input as HTMLInputElement).value).toBe('https://example.com/platform')
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
  await waitForState(() => expect(Object.fromEntries(reads.at(-1)!.searchParams)).toEqual({ profileId: 'simple', runId: saved.id, limit: '25', offset: '0', sort: 'rank' }))
  expect(router.state.location.search.seoBand).toBeUndefined()
  expect(router.state.location.search.seoQ).toBeUndefined()
  expect(document.activeElement).toBe(input)
  fireEvent.change(screen.getByRole('combobox', { name: 'Position band' }), { target: { value: '21-plus' } })
  expect(await screen.findByText('0 saved searches in positions 21+')).toBeTruthy()
  expect(screen.getByText(/This refresh saved no searches in this band/)).toBeTruthy()
})

test('a failed trend read leaves the saved rank bands and the exact gap investigation usable', async () => {
  const requests: Request[] = []
  const profile: SeoProfile = { ...research, capabilities: [...research.capabilities, 'ranked-keywords'] }
  vi.stubGlobal('fetch', async (request: Request) => {
    requests.push(request)
    const { pathname } = new URL(request.url)
    if (pathname.endsWith('/context')) return json(context)
    if (pathname.endsWith('/profiles')) return json({ profiles: [profile] })
    if (pathname.endsWith('/schedule')) return json({}, 404)
    if (pathname.endsWith('/overview')) return json({
      ...overview(profile), rankedKeywordCount: 8, rankedKeywordBands: { top3: 2, pos4To10: 3, pos11To20: 2, pos21Plus: 1, unranked: 0 },
      keywordGapCount: 6, keywordGapCounts: { missing: 2, outranked: 3, shared: 1 },
    })
    if (pathname.endsWith('/trends')) return json({ error: { code: 'INTERNAL_ERROR', message: 'History unavailable' } }, 503)
    if (pathname.endsWith('/keyword-gaps')) return json({ runId: 'saved-research', total: 0, limit: 25, offset: 0, items: [] })
    throw new Error(`Unexpected request ${pathname}`)
  })
  await mount('research')
  await screen.findByText('History unavailable')
  expect(screen.getByRole('img', { name: /Saved searches rank distribution: Top 3: 2, Positions 4 to 10: 3/ })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /^Competitor ahead\s*3$/ }))
  await screen.findByRole('heading', { name: 'No matching comparisons' })
  expect(Object.fromEntries(new URL(requests.at(-1)!.url).searchParams)).toEqual({ profileId: 'research', runId: 'saved-research', kind: 'outranked', limit: '25', offset: '0' })
  expect(requests.every(request => request.method === 'GET')).toBe(true)
})

test('refresh follows the saved scope revision and all reports while prior evidence stays readable', async () => {
  const profile: SeoProfile = { ...advanced, capabilities: ['keyword-metrics', 'ranked-keywords'] }
  const property = context.scopes[1]!
  const connection = context.connections[0]!
  let current = context
  let currentProfile = profile
  let intents = 0
  const submitted: unknown[] = []
  const writes: string[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const { pathname } = new URL(request.url)
    if (request.method !== 'GET') writes.push(pathname)
    if (pathname.endsWith('/context')) return json(current)
    if (pathname.endsWith('/profiles')) return json({ profiles: [currentProfile] })
    if (pathname.endsWith('/refresh-intents')) return json({
      token: `intent-${++intents}`, profileId: currentProfile.id, profileRevision: currentProfile.revision,
      availability: 'ready', reason: null, taskCount: 2, targets: currentProfile.targets, capabilities: currentProfile.capabilities, expiresAt: '2026-10-23T12:00:00Z',
    })
    if (pathname.endsWith('/sync')) {
      submitted.push(await request.json())
      return json({ ...saved, profileId: currentProfile.id, profileRevision: currentProfile.revision, scope: currentProfile.scope })
    }
    if (pathname.endsWith('/schedule')) return json(nextRefresh)
    if (pathname.endsWith('/overview')) return json(overview(profile))
    if (pathname.endsWith('/ranked-keywords')) return json({ runId: 'saved-advanced', total: 1, limit: 25, offset: 0, items: [{ ...ranked, target: profile.targets[0] }] })
    throw new Error(`Unexpected request ${pathname}`)
  })
  const { client } = await mount('advanced', undefined, { seoView: 'ranked-keywords' })
  await screen.findByText('saved keyword')
  const refresh = () => screen.getByRole<HTMLButtonElement>('button', { name: 'Review refresh' })
  expect(refresh().disabled).toBe(false)
  const cases: [Partial<SeoContext>, string][] = [
    [{ scopes: [context.scopes[0]!] }, 'The saved measurement scope is no longer available.'],
    [{ scopes: [{ ...property, label: 'Different site', planRevision: 8 }] }, 'The measurement plan changed. Review the profile scope before refreshing.'],
    [{ scopes: [{ ...property, capabilities: ['keyword-metrics'] }] }, 'This source and scope no longer support every report in the profile.'],
    [{ connections: [{ ...connection, capabilities: ['market-rankings'] }] }, 'This source and scope no longer support every report in the profile.'],
  ]
  for (const [patch, reason] of cases) {
    current = { ...context, ...patch }
    await client.refetchQueries({ type: 'active' })
    await screen.findByText(reason)
    expect(refresh().disabled).toBe(true)
    expect(screen.queryByText('Different site')).toBeNull()
    expect(screen.queryByRole('button', { name: /Next scheduled refresh/ })).toBeNull()
    fireEvent.click(refresh())
    expect(screen.getByText('saved keyword')).toBeTruthy()
    current = context
    await client.refetchQueries({ type: 'active' })
    await waitForState(() => expect(refresh().disabled).toBe(false))
  }
  expect(writes).toEqual([])

  // Another tab saved a different scope while this tab still shows revision 1.
  currentProfile = { ...profile, name: 'Updated property', revision: 2, scope: { kind: 'property', key: 'property-ca', expectedPlanRevision: 8 } }
  current = { ...context, scopes: [{ ...property, key: 'property-ca', planRevision: 8, label: 'Canada' }] }
  fireEvent.click(refresh())
  await screen.findByText('Updated property')
  await waitForState(() => expect(refresh().disabled).toBe(false))
  expect(submitted).toEqual([])
  fireEvent.click(refresh())
  const review = await screen.findByRole('dialog', { name: 'Review refresh' })
  expect(review.textContent).toContain('Property · Canada')
  fireEvent.click(within(review).getByRole('button', { name: 'Cancel' }))
  await waitForState(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(submitted).toEqual([])
  fireEvent.click(refresh())
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm refresh' }))
  await waitForState(() => expect(submitted).toEqual([{ quoteToken: 'intent-3', idempotencyKey: expect.any(String) }]))
})
