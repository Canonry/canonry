import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryHistory, createRootRoute, createRouter, RouterProvider } from '@tanstack/react-router'

vi.mock('recharts', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  return { ResponsiveContainer: passthrough, ComposedChart: passthrough, Line: () => null, XAxis: () => null,
    // Each drawn scale is marked, so a test can count them.
    YAxis: ({ yAxisId, hide }: { yAxisId?: string; hide?: boolean }) => hide ? null : <span data-y-scale={yAxisId} />, Tooltip: () => null, CartesianGrid: () => null }
})

import { BingSection, bingPositionChange } from '../src/components/project/BingSection.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { PageChoices } from '../src/hooks/use-page-choice.js'
import { pinClockIn2026 } from './date-display.js'

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
  // Starting a sync hands the run to the session-stored run tracker.
  sessionStorage.clear()
})

const SITE = 'https://example.com/'
const SYNCED_AT = '2026-11-04T06:12:00.000Z'

const traffic = {
  rows: [
    { date: '2026-10-30', clicks: 10, impressions: 200, ctr: 0.05 },
    { date: '2026-10-31', clicks: 14, impressions: 220, ctr: 14 / 220 },
  ],
  totals: { clicks: 24, impressions: 420, ctr: 24 / 420 },
  window: { startDate: '2026-10-02', endDate: '2026-10-31' },
  latestAvailableDate: '2026-10-31',
  earliestAvailableDate: '2026-07-01',
  trends: { clicks: null, impressions: null, ctr: null },
  periodComparison: {
    days: 30, basis: 'prior-window', comparable: true,
    prior: { startDate: '2026-09-02', endDate: '2026-10-01', clicks: 16, impressions: 400, ctr: 0.04, position: null, source: 'property-daily' },
    trailing: { startDate: '2026-10-02', endDate: '2026-10-31', clicks: 24, impressions: 420, ctr: 24 / 420, position: null, source: 'property-daily' },
    change: { clicks: 0.5, impressions: 0.05, ctr: null, position: null },
    difference: { clicks: 8, impressions: 20, ctr: 0.01714286, position: null },
  },
}

const weeklyTotals = { clicks: 30, impressions: 500, ctr: 0.06, avgImpressionPosition: 7.4, avgClickPosition: null, weeks: 4 }

function listBody(groupBy: string, key: 'query' | 'page', saved: Array<{ query?: string }>, total = saved.length, search?: string | null) {
  const rows = search ? saved.filter(row => row.query!.includes(search)) : saved
  return {
    groupBy, rows: groupBy === 'week' ? [] : rows,
    weekly: groupBy === 'week' ? [{ date: '2026-10-24', ...weeklyTotals, weeks: 1 }] : [],
    totalMatching: search ? rows.length : total, truncated: total > rows.length, window: traffic.window, latestAvailableDate: '2026-10-31',
    totals: weeklyTotals,
    comparison: { days: 30, prior: { ...weeklyTotals, avgImpressionPosition: 8 }, difference: { clicks: 4, impressions: 20, ctr: 0.004, avgImpressionPosition: -0.6 } },
    [key === 'query' ? 'unusedKey' : 'unusedPage']: undefined,
  }
}

const snapshot = (kind: string, payload: unknown, status = 'ok', error: string | null = null) => ({ kind, status, payload, error, syncedAt: SYNCED_AT })

function mountBing({ address, viewer = false, queries = 1, scopedSetup, synced = true, liveFails = false, embed = false, demo = false, sitemapIndex = false, crawlErrors = 0, trafficSplit = false, readsFail = false, submitFails = false, inspectAnswer = Promise.resolve(), runs = [], readOnlySignIn = false, siteLists, offered = [{ url: SITE, verified: true }, { url: 'https://example.com/other/', verified: true }] }: { address?: string; viewer?: boolean; queries?: number; scopedSetup?: 'new' | 'previous'; synced?: boolean; liveFails?: boolean; embed?: boolean; demo?: boolean; sitemapIndex?: boolean; crawlErrors?: number; trafficSplit?: boolean; readsFail?: boolean; submitFails?: boolean; inspectAnswer?: Promise<void>; runs?: Array<Record<string, unknown>>; readOnlySignIn?: boolean; siteLists?: Array<'fails' | Array<{ url: string; verified: boolean }>>; offered?: Array<{ url: string; verified: boolean }> } = {}) {
  // The project's bing-sync runs, newest first. Starting a sync adds a queued one.
  let syncRuns = runs
  let connected = scopedSetup !== 'new' && !viewer
  // `siteLists`: connected without a site, and what each read of the key's sites answers.
  let siteUrl = scopedSetup || siteLists ? null : SITE
  if (embed) window.__CANONRY_CONFIG__ = { embed: { enabled: true } } as typeof window.__CANONRY_CONFIG__
  if (demo) window.__CANONRY_CONFIG__ = { demo: { enabled: true, readOnly: true, sampleData: true } }
  const requests: Array<{ method: string; path: string; search: URLSearchParams }> = []
  // Most clicks first, as the API sends them. The one with the best position has the fewest clicks.
  const savedQueries = [{ query: 'garage heater', clicks: 6, impressions: 60, ctr: 0.1, avgImpressionPosition: 4.2, avgClickPosition: null, weeks: 3 },
    ...Array.from({ length: Math.min(queries, 500) - 1 }, (_, i) => ({ query: `heater ${i + 2}`, clicks: 5, impressions: 50, ctr: 0.1, avgImpressionPosition: 4 - i / 1000, avgClickPosition: null, weeks: 3 }))]
  const restore = mockFetch((url, init) => {
    const parsed = new URL(url)
    const path = parsed.pathname
    requests.push({ method: init?.method ?? 'GET', path, search: parsed.searchParams })
    if (demo && !/\/bing\/(?:status|coverage|inspections)$/.test(path)) {
      return jsonResponse({ error: { code: 'DEMO_READ_ONLY', message: 'This action is unavailable in the view-only demo.' } }, 403)
    }
    if (path.endsWith('/bing/status')) return jsonResponse({ connected, domain: 'example.com', siteUrl, bingApp: readOnlySignIn ? 'canonry' : null, createdAt: SYNCED_AT, updatedAt: SYNCED_AT })
    if (path === '/api/v1/settings') return jsonResponse({ bing: { configured: false, oauth: { configured: false, oneClick: 'ready', redirectUri: null } } })
    if (path.endsWith('/bing/connect')) {
      expect(JSON.parse(String(init?.body))).toEqual({ apiKey: 'own-key' })
      connected = true
      return jsonResponse({ connected, domain: 'example.com', siteUrl, availableSites: offered })
    }
    if (path.endsWith('/bing/sites')) {
      const answer = siteLists!.shift()!
      return answer === 'fails'
        ? jsonResponse({ error: { code: 'PROVIDER_ERROR', message: 'Bing did not answer in time' } }, 502)
        : jsonResponse({ sites: answer })
    }
    if (path.endsWith('/bing/set-site')) {
      const selected = JSON.parse(String(init?.body)) as { siteUrl: string }
      siteUrl = selected.siteUrl
      return jsonResponse(selected)
    }
    if (path.endsWith('/bing/sync')) {
      const run = { id: 'run-1', projectId: 'p1', kind: 'bing-sync', status: 'queued', trigger: 'manual', createdAt: SYNCED_AT }
      syncRuns = [run, ...syncRuns]
      return jsonResponse(run)
    }
    if (path.endsWith('/sample/runs')) return jsonResponse(syncRuns)
    if (readsFail && (path.endsWith('/bing/traffic') || path.endsWith('/bing/site') || path.endsWith('/bing/sitemaps'))) {
      return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'database is locked' } }, 500)
    }
    if (path.endsWith('/bing/traffic') && trafficSplit) {
      // Too little history for the window before: the window's own halves, 15 days each.
      return jsonResponse({ ...traffic, periodComparison: { ...traffic.periodComparison, days: 15, basis: 'split-window' } })
    }
    if (path.endsWith('/bing/traffic')) {
      return jsonResponse(synced ? traffic : { ...traffic, rows: [], totals: { clicks: 0, impressions: 0, ctr: 0 }, window: { startDate: null, endDate: null }, latestAvailableDate: null, earliestAvailableDate: null, periodComparison: null })
    }
    if (path.endsWith('/bing/queries')) return jsonResponse(listBody(parsed.searchParams.get('groupBy') ?? 'query', 'query', synced ? savedQueries : [], queries, parsed.searchParams.get('query')))
    if (path.endsWith('/bing/pages')) return jsonResponse(listBody(parsed.searchParams.get('groupBy') ?? 'page', 'page', [{ page: `${SITE}pricing/`, clicks: 2, impressions: 30, ctr: 2 / 30, avgImpressionPosition: 6, avgClickPosition: null, weeks: 2 }]))
    if (path.endsWith('/trends')) return jsonResponse({ project: 'sample', surface: 'index-coverage', window: '30d', startDate: null, endDate: null, groups: [] })
    if (path.endsWith('/bing/keyword-demand')) return jsonResponse({ market: { country: 'us', language: 'en-US' }, rows: [{ query: 'garage heater', country: 'us', language: 'en-US', latestWeek: '2026-10-25', latestImpressions: 510, latestBroadImpressions: 900, avgWeeklyImpressions: 480.4, weeks: 26, syncedAt: SYNCED_AT }], history: [] })
    if (path.endsWith('/bing/coverage')) return jsonResponse({ summary: { total: 3, indexed: 2, notIndexed: 1, unknown: 0, percentage: 66.7 }, lastInspectedAt: SYNCED_AT, indexed: [], notIndexed: [{ id: 'n1', url: `${SITE}old/`, httpCode: 404, inIndex: false, lastCrawledDate: null, inIndexDate: null, inspectedAt: SYNCED_AT }], unknown: [] })
    if (path.endsWith('/bing/inspect-url')) return inspectAnswer.then(() => jsonResponse({ id: 'i2', url: `${SITE}new/`, httpCode: 200, inIndex: true, lastCrawledDate: SYNCED_AT, inIndexDate: null, inspectedAt: SYNCED_AT }))
    if (path.endsWith('/bing/inspections')) return jsonResponse([{ id: 'i1', url: `${SITE}pricing/`, httpCode: 200, inIndex: true, lastCrawledDate: SYNCED_AT, inIndexDate: SYNCED_AT, inspectedAt: SYNCED_AT }])
    if (path.endsWith('/bing/crawl-stats')) {
      return jsonResponse(crawlErrors > 0
        ? { rows: [{ date: '2026-10-31', crawledPages: 40, inIndex: 2, crawlErrors, inLinks: 9, code2xx: 35, code301: 1, code302: 0, code4xx: 2, code5xx: 0, allOtherCodes: 0, blockedByRobotsTxt: 0, connectionTimeout: 0, containsMalware: 0, dnsFailures: 0 }], window: traffic.window, latestAvailableDate: '2026-10-31' }
        : { rows: [], window: traffic.window, latestAvailableDate: null })
    }
    if (path.endsWith('/projects/sample/sitemaps')) {
      const row = (url: string, extra: Record<string, unknown> = {}) => ({ url: `${SITE}${url}`, parentUrl: null, isIndex: false, type: 'Sitemap', state: 'ok', statusLabel: 'Success', warnings: null, errors: null, urlCount: 12, submittedAt: SYNCED_AT, lastReadAt: SYNCED_AT, ...extra })
      const sitemaps = sitemapIndex
        ? [row('sitemap_index.xml', { isIndex: true, type: 'Sitemap Index' }), row('page-sitemap.xml', { parentUrl: `${SITE}sitemap_index.xml`, submittedAt: null })]
        : [row('sitemap.xml')]
      return jsonResponse({
        site: { scannedAt: SYNCED_AT, runId: 'scan', sitemaps: [`${SITE}sitemap.xml`, `${SITE}area-sitemap.xml`] },
        google: null,
        bing: synced ? { syncedAt: SYNCED_AT, sitemaps, missing: [{ url: `${SITE}area-sitemap.xml`, foundIn: ['site'] }] } : null,
      })
    }
    if (path.endsWith('/bing/sitemaps') && init?.method === 'POST') {
      if (submitFails) return jsonResponse({ error: { code: 'UPSTREAM_ERROR', message: 'Bing could not accept the sitemap' } }, 502)
      return jsonResponse({ sitemapUrl: (JSON.parse(String(init.body)) as { sitemapUrl: string }).sitemapUrl, accepted: true })
    }
    if (path.endsWith('/bing/sitemaps')) {
      const row = (url: string, extra: Record<string, unknown> = {}) => ({ url: `${SITE}${url}`, parentUrl: null, type: 'Sitemap', status: 'Success', urlCount: 12, fileSize: 0, compressed: false, submittedAt: null, lastCrawledAt: SYNCED_AT, syncedAt: SYNCED_AT, ...extra })
      const list = sitemapIndex
        ? [row('sitemap_index.xml', { type: 'Sitemap Index' }), row('page-sitemap.xml', { parentUrl: `${SITE}sitemap_index.xml` })]
        : [row('sitemap.xml')]
      return jsonResponse(synced ? { syncedAt: SYNCED_AT, sitemaps: list } : { syncedAt: null, sitemaps: [] })
    }
    if (path.endsWith('/bing/site')) {
      return jsonResponse(synced ? { syncedAt: SYNCED_AT, snapshots: [
        snapshot('url-submission-quota', { dailyQuota: 87, monthlyQuota: 2410 }),
        snapshot('blocked-urls', [{ url: `${SITE}old/`, date: '2026-09-02T00:00:00.000Z', daysToExpire: 62, entityType: 'page', requestType: 'full-removal' }, { url: `${SITE}staging/`, date: null, daysToExpire: 17, entityType: 'directory', requestType: 'full-removal' }]),
        snapshot('site-roles', null, 'unauthorized', 'NotAuthorized'),
      ] } : { syncedAt: null, snapshots: [] })
    }
    if (path.endsWith('/bing/query-pages')) {
      return liveFails
        ? jsonResponse({ error: { code: 'PROVIDER_ERROR', message: 'Bing could not read query pages: InvalidParameter' } }, 502)
        : jsonResponse({ query: 'garage heater', rows: [{ date: '2026-10-24', key: `${SITE}pricing/`, clicks: 3, impressions: 40, ctr: 0.075, avgImpressionPosition: 5.5, avgClickPosition: null }] })
    }
    throw new Error(`Unexpected fetch: ${path}`)
  })
  onTestFinished(restore)
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  const section = <BingSection projectName="sample" refreshNonce={0} />
  const router = address && createRouter({
    routeTree: createRootRoute({ component: () => <PageChoices>{section}</PageChoices> }),
    history: createMemoryHistory({ initialEntries: [address] }),
  })
  render(<QueryClientProvider client={client}>{scopedSetup
    ? <AccountProvider account={null} apiKey={{ id: 'key', projectId: 'p1', scopes: ['*'], readOnly: false }}>{section}</AccountProvider>
    : viewer ? <AccountProvider account={null} apiKey={{ id: 'key', projectId: 'p1', scopes: ['read'], readOnly: true }}>{section}</AccountProvider>
      : router ? <RouterProvider router={router as never} /> : section}</QueryClientProvider>)
  return { requests }
}

test.each(['new', 'previous'] as const)('a scoped writer selects a verified site on a %s Bing connection without account discovery', async scopedSetup => {
  const { requests } = mountBing({ scopedSetup })
  if (scopedSetup === 'new') {
    expect(await screen.findByRole('heading', { name: 'Bing Webmaster Tools is not connected' })).not.toBeNull()
    expect((screen.getByRole('button', { name: 'Connect Bing' }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'own-key' } })
    fireEvent.click(screen.getByRole('button', { name: 'Connect Bing' }))
    const select = await screen.findByRole('combobox', { name: 'Bing site' })
    expect(within(select).queryByRole('option', { name: /other/ })).toBeNull()
    fireEvent.change(select, { target: { value: SITE } })
  } else {
    fireEvent.change(await screen.findByRole('textbox', { name: 'Site address' }), { target: { value: SITE } })
  }
  fireEvent.click(screen.getByRole('button', { name: 'Use this site' }))
  await screen.findByRole('button', { name: /Clicks 24/ })
  expect(requests.some(request => request.path.endsWith('/bing/sites'))).toBe(false)
})

test('an administrator chooses the site after signing in, and a list that did not load is never read as an account without sites', async () => {
  const { requests } = mountBing({ address: '/', siteLists: ['fails', [], [{ url: SITE, verified: true }]] })
  const none = /This Bing account has no verified site/
  expect(await screen.findByRole('heading', { name: 'Choose your Bing site' })).not.toBeNull()
  fireEvent.click(await screen.findByRole('button', { name: 'Choose site' }))
  expect((await screen.findByRole('alert')).textContent).toContain('Bing did not answer in time')
  expect(screen.queryByText(none)).toBeNull()

  // Only Bing's own empty list says that.
  fireEvent.click(screen.getByRole('button', { name: 'Choose site' }))
  expect(await screen.findByText(none)).not.toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()

  // The one verified site is already picked. Choosing it starts the first sync and opens the report.
  fireEvent.click(screen.getByRole('button', { name: 'check again' }))
  expect((await screen.findByRole('combobox', { name: 'Bing site' }) as HTMLSelectElement).value).toBe(SITE)
  fireEvent.click(screen.getByRole('button', { name: 'Connect and sync' }))
  await screen.findByRole('button', { name: /Clicks 24/ })
  expect(requests.filter(request => request.method === 'POST').map(request => request.path)).toEqual(['/api/v1/projects/sample/bing/set-site', '/api/v1/projects/sample/bing/sync'])
})

test('a scoped writer whose key has no site for this project is told about this project only', async () => {
  mountBing({ scopedSetup: 'new', offered: [{ url: 'https://example.com/other/', verified: true }] })
  fireEvent.change(await screen.findByLabelText('API key'), { target: { value: 'own-key' } })
  fireEvent.click(screen.getByRole('button', { name: 'Connect Bing' }))
  expect(await screen.findByText(/^The API key works, but Bing lists no verified site for example\.com\./)).not.toBeNull()
  expect(screen.queryByRole('combobox', { name: 'Bing site' })).toBeNull()
})

test('a reader who cannot connect Bing is told who can, without a form', async () => {
  mountBing({ viewer: true })
  expect(await screen.findByRole('heading', { name: 'Bing Webmaster Tools is not connected' })).not.toBeNull()
  expect(screen.getByText('An administrator of this project can connect it.')).not.toBeNull()
  expect(screen.queryByLabelText('API key')).toBeNull()
  expect(screen.queryByRole('button')).toBeNull()
})

test('a long list says what it leaves out, sorts what it loaded and searches everything saved', async () => {
  const { requests } = mountBing({ queries: 1_240 })
  const table = await screen.findByRole('table', { name: 'Bing queries' })
  const firstColumn = () => within(table).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[0]!.textContent)
  expect(firstColumn()).toHaveLength(10)
  expect(firstColumn()[0]).toBe('garage heater')
  expect(screen.getByText(/The 500 queries with the most clicks of 1,240\. Sorting covers these, and the search covers all\./)).not.toBeNull()
  // A smaller position is a better rank, so the first click puts it on top.
  fireEvent.click(within(table).getByRole('button', { name: /^Avg position/ }))
  expect(firstColumn()[0]).toBe('heater 500')

  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a Bing query' }), { target: { value: 'garage' } })
  await waitFor(() => expect(requests.some(r => r.path.endsWith('/bing/queries') && r.search.get('query') === 'garage')).toBe(true))
  await waitFor(() => expect(firstColumn()).toEqual(['garage heater']))
  expect(screen.getByRole('tab', { name: 'Queries 1' })).not.toBeNull()
})

test('the search chart draws one figure at a time, on one scale', async () => {
  // Bing has no such figure, so the chart starts on clicks.
  mountBing({ address: '/?bingShow=nothing-like-it' })
  const clicks = await screen.findByRole('button', { name: /^Clicks 24/ })
  const impressions = screen.getByRole('button', { name: /^Impressions 420/ })
  const scales = () => [...document.querySelectorAll('[data-y-scale]')].map(axis => axis.getAttribute('data-y-scale'))
  expect(clicks.getAttribute('aria-pressed')).toBe('true')
  expect(impressions.getAttribute('aria-pressed')).toBe('false')
  expect(scales()).toEqual(['clicks'])
  // Pressing another figure draws it in place of the last one.
  fireEvent.click(impressions)
  await waitFor(() => expect(impressions.getAttribute('aria-pressed')).toBe('true'))
  expect(clicks.getAttribute('aria-pressed')).toBe('false')
  expect(scales()).toEqual(['impressions'])
})

test('the search figures show the API totals and its comparison, position from the weekly read', async () => {
  const { requests } = mountBing()
  expect(await screen.findByRole('button', { name: 'Clicks 24, up 50.0% vs prior 30 days, an improvement' })).not.toBeNull()
  expect(screen.getByRole('button', { name: 'Impressions 420, up 5.0% vs prior 30 days, an improvement' })).not.toBeNull()
  // A smaller position is a better rank, so the API's -0.6 reads as an improvement.
  expect(await screen.findByRole('button', { name: 'Avg position 7.4, down 0.6 vs prior 30 days, an improvement' })).not.toBeNull()
  expect(requests.find((r) => r.path.endsWith('/bing/traffic'))!.search.get('window')).toBe('30d')
  expect(requests.some((r) => r.path.endsWith('/bing/queries') && r.search.get('groupBy') === 'week')).toBe(true)
  expect(screen.getAllByText('vs prior 30 days')).toHaveLength(1)
  // Nothing on mount asks Bing live.
  expect(requests.some((r) => r.path.endsWith('/bing/query-pages') || r.path.endsWith('/bing/page-queries'))).toBe(false)

  fireEvent.click(await screen.findByRole('button', { name: 'garage heater' }))
  const sheet = within(await screen.findByRole('dialog', { name: 'garage heater' }))
  fireEvent.click(sheet.getByRole('button', { name: 'Load pages from Bing' }))
  expect(await sheet.findByText('from Bing, by week')).not.toBeNull()
  expect(sheet.getAllByTitle(`${SITE}pricing/`)).toHaveLength(1)
})

test('each figure keeps its own basis when position was compared over a different period', async () => {
  mountBing({ trafficSplit: true })
  await screen.findByRole('button', { name: 'Avg position 7.4, down 0.6 vs prior 30 days, an improvement' })
  // No shared label: clicks, impressions and CTR name their 15 days, position its 30.
  expect(screen.getAllByText('vs prior 15 days')).toHaveLength(3)
  expect(screen.getByText('vs prior 30 days')).not.toBeNull()
})

test('a failed load says so instead of claiming there is no data yet', async () => {
  const { requests } = mountBing({ readsFail: true })
  expect(await screen.findByText('Could not load Bing data: database is locked')).not.toBeNull()
  expect(screen.queryByText(/INTERNAL_ERROR/)).toBeNull()
  const failed = () => requests.filter(r => /\/bing\/(?:traffic|site|sitemaps)$/.test(r.path)).length
  const before = failed()
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(failed()).toBe(before + 3))
  expect(screen.queryByRole('heading', { name: 'No Bing search data yet' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Sync Bing data now' })).toBeNull()
})

test('a row opens on its own stored weeks and asks Bing only on request', async () => {
  pinClockIn2026()
  const { requests } = mountBing({ liveFails: true })
  const row = await screen.findByRole('button', { name: 'garage heater' })
  fireEvent.click(row)
  await waitFor(() => expect(requests.some((r) => r.path.endsWith('/bing/queries') && r.search.get('match') === 'exact' && r.search.get('query') === 'garage heater' && r.search.get('groupBy') === 'week')).toBe(true))
  const weeks = await screen.findByRole('table', { name: 'By week' })
  expect(within(weeks).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['Oct 24', '30', '500', '7.4'])
  expect(requests.some((r) => r.path.endsWith('/bing/query-pages'))).toBe(false)

  fireEvent.click(screen.getByRole('button', { name: 'Load pages from Bing' }))
  expect(await screen.findByText(/^Bing refused this read: .*InvalidParameter.* Nothing was stored\.$/)).not.toBeNull()
  expect(requests.filter((r) => r.path.endsWith('/bing/query-pages'))).toHaveLength(1)
  expect(screen.getByRole('button', { name: 'Try again' })).not.toBeNull()
  // Closing the sheet leads back to the row it was opened from.
  fireEvent.click(screen.getByRole('button', { name: 'Close' }))
  await waitFor(() => expect(document.activeElement).toBe(row))
})

test('before the first sync the tab offers a sync and keeps index coverage', async () => {
  const { requests } = mountBing({ synced: false })
  const button = await screen.findByRole('button', { name: 'Sync Bing data now' })
  expect(screen.getByRole('heading', { name: 'No Bing search data yet' })).not.toBeNull()
  expect(screen.getByRole('heading', { name: 'Index and crawl' })).not.toBeNull()
  expect(screen.queryByRole('heading', { name: 'Search performance' })).toBeNull()
  fireEvent.click(button)
  await waitFor(() => expect(requests.some((r) => r.method === 'POST' && r.path.endsWith('/bing/sync'))).toBe(true))
  expect(await screen.findByRole('button', { name: 'Sync running…' })).not.toBeNull()
})

const syncRun = (status: string, extra: Record<string, unknown> = {}) => ({ id: `run-${status}`, projectId: 'p1', kind: 'bing-sync', status, trigger: 'manual', createdAt: SYNCED_AT, ...extra })

test('a sync started earlier still reads as running after leaving the tab and coming back', async () => {
  // A fresh mount is what returning to the tab looks like: the card has no
  // memory of the click, so the server's run has to say it.
  mountBing({ synced: false, runs: [syncRun('running')] })
  const button = await screen.findByRole('button', { name: 'Sync running…' })
  expect((button as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText('Bing sync running. Search data appears here when it finishes.')).not.toBeNull()
})

test('a failed sync says why and offers it again', async () => {
  mountBing({ synced: false, runs: [syncRun('failed', { finishedAt: SYNCED_AT, error: { message: 'Bing throttled this account' } })] })
  expect(await screen.findByText('Last sync failed: Bing throttled this account')).not.toBeNull()
  expect((screen.getByRole('button', { name: 'Try the sync again' }) as HTMLButtonElement).disabled).toBe(false)
})

test('a sync that finished after the data was read loads the new data', async () => {
  // Finished "after" this mount read Bing's data, as when it ends while the tab is elsewhere.
  const { requests } = mountBing({ synced: false, runs: [syncRun('completed', { finishedAt: new Date(Date.now() + 60_000).toISOString() })] })
  await screen.findByRole('button', { name: 'Sync Bing data now' })
  await waitFor(() => expect(requests.filter((r) => r.method === 'GET' && r.path.endsWith('/bing/site')).length).toBeGreaterThan(1))
})

test('site settings list one value per setting and open a setting to its rows', async () => {
  pinClockIn2026()
  mountBing()
  expect(await screen.findByText(/^Bing is keeping 2 URLs out of its results, which also keeps them out of Copilot answers\./)).not.toBeNull()
  // The message leads to the rows it is about, and has nothing left to say there.
  fireEvent.click(screen.getByRole('button', { name: 'See them in Site settings' }))
  expect(screen.getByRole('tab', { name: 'Site settings' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.queryByText(/^Bing is keeping/)).toBeNull()
  const settings = within(await screen.findByRole('list', { name: 'Bing site settings' }))
  await waitFor(() => expect(settings.getByText('Owner key needed')).not.toBeNull())
  expect(settings.getByRole('button', { name: /only to the site owner key/ })).not.toBeNull()
  expect(settings.getByText('87 today \u00b7 2,410 this month')).not.toBeNull()
  // A setting the last sync never read says so, not a zero.
  expect(settings.getAllByText('Not read yet').length).toBeGreaterThan(0)
  // Each setting is a list item; a disclosure sits inside one, never as one.
  for (const item of settings.getAllByRole('listitem')) expect(item.tagName).toBe('DIV')
  const blocked = settings.getByText('Blocked URLs').closest('details') as HTMLDetailsElement
  expect(within(blocked).getByText('2')).not.toBeNull()
  expect(within(blocked).queryByText('Full removal')).toBeNull()
  blocked.open = true
  blocked.dispatchEvent(new Event('toggle'))
  await waitFor(() => expect(within(blocked).getAllByText('Full removal')).toHaveLength(2))
  expect(within(blocked).getByText('Sep 2')).not.toBeNull()
})

test('a sitemap index starts closed and opens on its sitemaps', async () => {
  mountBing({ sitemapIndex: true })
  fireEvent.click(await screen.findByRole('tab', { name: 'Sitemaps' }))
  const toggle = await screen.findByRole('button', { name: 'Show the sitemaps in /sitemap_index.xml' })
  expect(screen.getByText('Index \u00b7 1 sitemap')).not.toBeNull()
  expect(screen.queryByTitle(`${SITE}page-sitemap.xml`)).toBeNull()
  fireEvent.click(toggle)
  expect(await screen.findByTitle(`${SITE}page-sitemap.xml`)).not.toBeNull()
  expect(screen.getByRole('button', { name: 'Hide the sitemaps in /sitemap_index.xml' })).not.toBeNull()
})

test('a sitemap Bing is missing comes first, with a one-click add', async () => {
  const { requests } = mountBing()
  fireEvent.click(await screen.findByRole('tab', { name: 'Sitemaps' }))
  const add = await screen.findByRole('button', { name: 'Add to Bing' })
  const row = add.closest('tr') as HTMLElement
  expect(within(row).getByText('Missing')).not.toBeNull()
  expect(within(row).getByText('on your site')).not.toBeNull()
  expect(screen.getByText('1 missing')).not.toBeNull()
  fireEvent.click(add)
  await waitFor(() => expect(requests.some((r) => r.method === 'POST' && r.path.endsWith('/bing/sitemaps'))).toBe(true))
  expect(await within(row).findByRole('button', { name: 'Sent' })).not.toBeNull()
  expect(within(row).getByText('shows after the next sync')).not.toBeNull()
  expect(screen.queryByText('1 missing')).toBeNull()
})

test('a sitemap Bing refuses stays missing, so it can be added again', async () => {
  const { requests } = mountBing({ submitFails: true })
  fireEvent.click(await screen.findByRole('tab', { name: 'Sitemaps' }))
  const add = await screen.findByRole('button', { name: 'Add to Bing' })
  const row = add.closest('tr') as HTMLElement
  fireEvent.click(add)
  await waitFor(() => expect(requests.some((r) => r.method === 'POST' && r.path.endsWith('/bing/sitemaps'))).toBe(true))
  await waitFor(() => expect((within(row).getByRole('button', { name: 'Add to Bing' }) as HTMLButtonElement).disabled).toBe(false))
  expect(within(row).getByText('Missing')).not.toBeNull()
  expect(within(row).queryByText('Sent')).toBeNull()
  expect(screen.getByText('1 missing')).not.toBeNull()
})

test('the built-in sign-in, which only reads, offers nothing to submit', async () => {
  mountBing({ readOnlySignIn: true })
  fireEvent.click(await screen.findByRole('tab', { name: 'Index and crawl' }))
  await screen.findByTitle(`${SITE}old/`)
  expect(screen.queryByRole('button', { name: /^Submit/ })).toBeNull()
  expect(screen.getByRole('button', { name: /built-in sign-in is read-only\. Connect with an API key to submit pages/ })).not.toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: 'Sitemaps' }))
  expect((await screen.findByRole('button', { name: 'Add to Bing' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByRole('button', { name: /built-in sign-in is read-only\. Connect with an API key to submit sitemaps/ })).not.toBeNull()
})

test('crawl figures live in Crawl by day, and the errors lead there', async () => {
  pinClockIn2026()
  mountBing({ crawlErrors: 3 })
  fireEvent.click(await screen.findByRole('tab', { name: 'Index and crawl' }))
  expect(await screen.findByText(/^Bingbot got errors from 3 URLs on Oct 31\./)).not.toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'See the crawl by day' }))
  const crawl = await screen.findByRole('table', { name: 'Crawl by day' })
  expect(within(crawl).getAllByRole('columnheader').map(head => head.textContent)).toEqual(['Day', 'Crawled', 'In the index', 'Errors', '4xx', '5xx', 'Inbound links'])
  const day = within(crawl).getByRole('button', { name: 'Oct 31' })
  expect(within(day.closest('tr')!).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['Oct 31', '40', '2', '3', '2', '0', '9'])
  // The day opens on every count Bing reports.
  fireEvent.click(day)
  const sheet = within(await screen.findByRole('dialog', { name: 'Crawl on Oct 31' }))
  expect(sheet.getAllByRole('term').map(term => `${term.textContent} ${term.nextElementSibling!.textContent}`)).toEqual([
    'Crawled 40', 'In the index 2', 'Errors 3', 'Answered 2xx 35', 'Moved (301) 1', 'Moved for now (302) 0', 'Answered 4xx 2', 'Answered 5xx 0',
    'Other answers 0', 'Blocked by robots.txt 0', 'Timeouts 0', 'DNS failures 0', 'Malware 0', 'Inbound links 9',
  ])
})

test('an embed shows the stored data with no live reads or writes', async () => {
  mountBing({ embed: true })
  fireEvent.click(await screen.findByRole('button', { name: 'garage heater' }))
  expect(await screen.findByText('Not available here.')).not.toBeNull()
  expect(screen.queryByRole('button', { name: /Load pages from Bing/ })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Submit all to Bing' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Inspect URLs' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull()
})

test('the public demo shows saved coverage and inspections without unsupported reads or actions', async () => {
  const { requests } = mountBing({ demo: true })
  expect(await screen.findByTitle(`${SITE}old/`)).not.toBeNull()
  expect(screen.getByRole('heading', { name: 'Index coverage' })).not.toBeNull()
  expect(screen.getByRole('button', { name: 'This demo includes saved index coverage and URL inspections.' })).not.toBeNull()
  expect(screen.queryByRole('tab', { name: 'Crawl by day' })).toBeNull()
  expect(screen.queryByRole('button', { name: /Submit/ })).toBeNull()
  fireEvent.click(await screen.findByRole('tab', { name: 'Inspections 1' }))
  expect(await screen.findByTitle(`${SITE}pricing/`)).not.toBeNull()
  expect(screen.queryByRole('textbox', { name: 'URL to inspect' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Disconnect', hidden: true })).toBeNull()
  expect(screen.queryByRole('button', { name: /Retry|Sync Bing data now/ })).toBeNull()
  expect(screen.queryByText(/Could not load Bing|DEMO_READ_ONLY/)).toBeNull()
  expect(requests.map(({ method, path }) => `${method} ${path}`).sort()).toEqual([
    'GET /api/v1/projects/sample/bing/coverage',
    'GET /api/v1/projects/sample/bing/inspections',
    'GET /api/v1/projects/sample/bing/status',
  ])
})

test('the position change follows the API difference, and says when there is none', () => {
  expect(bingPositionChange(null)).toEqual({ kind: 'note', text: 'No comparison period' })
  const base = { days: 30, prior: weeklyTotals, difference: { clicks: 0, impressions: 0, ctr: 0, avgImpressionPosition: 1.25 } }
  expect(bingPositionChange(base)).toEqual({ kind: 'delta', amount: '1.3', direction: 'up', tone: 'worse', basis: 'vs prior 30 days' })
  expect(bingPositionChange({ ...base, difference: { ...base.difference, avgImpressionPosition: 0 } })).toMatchObject({ direction: 'flat', tone: 'neutral' })
  expect(bingPositionChange({ ...base, difference: { ...base.difference, avgImpressionPosition: null } })).toEqual({ kind: 'note', text: 'No position in the prior 30 days' })
})

test('each Bing tab group takes one tab stop and switches its list from the keyboard', async () => {
  const answer = Promise.withResolvers<void>()
  const { requests } = mountBing({ inspectAnswer: answer.promise })

  const queries = await screen.findByRole('tab', { name: 'Queries 1' })
  const pages = screen.getByRole('tab', { name: 'Pages 1' })
  expect([queries.tabIndex, pages.tabIndex]).toEqual([0, -1])
  expect(await within(screen.getByRole('tabpanel', { name: 'Queries 1' })).findByRole('button', { name: 'garage heater' })).not.toBeNull()
  queries.focus()
  fireEvent.keyDown(queries, { key: 'ArrowRight' })
  expect(document.activeElement).toBe(pages)
  expect([queries.tabIndex, pages.tabIndex]).toEqual([-1, 0])
  expect(await within(screen.getByRole('tabpanel', { name: 'Pages 1' })).findByTitle(`${SITE}pricing/`)).not.toBeNull()

  fireEvent.click(await screen.findByRole('tab', { name: 'Index and crawl' }))
  const notIndexed = await screen.findByRole('tab', { name: 'Not indexed 1' })
  const lists = within(screen.getByRole('tablist', { name: 'Bing index and crawl lists' })).getAllByRole('tab')
  expect(lists.map(tab => [tab.textContent, tab.tabIndex])).toEqual([
    ['Not indexed 1', 0], ['Status unknown 0', -1], ['Indexed 0', -1], ['Inspections 1', -1], ['Crawl by day', -1],
  ])
  expect(await within(screen.getByRole('tabpanel', { name: 'Not indexed 1' })).findByTitle(`${SITE}old/`)).not.toBeNull()
  notIndexed.focus()
  fireEvent.keyDown(notIndexed, { key: 'End' })
  const crawl = screen.getByRole('tab', { name: 'Crawl by day' })
  expect(document.activeElement).toBe(crawl)
  expect(await within(screen.getByRole('tabpanel', { name: 'Crawl by day' })).findByText('No crawl stats stored yet.')).not.toBeNull()
  fireEvent.keyDown(crawl, { key: 'ArrowLeft' })
  expect(document.activeElement).toBe(screen.getByRole('tab', { name: 'Inspections 1' }))
  expect(await within(screen.getByRole('tabpanel', { name: 'Inspections 1' })).findByTitle(`${SITE}pricing/`)).not.toBeNull()
  // Bing can hold a check for up to a minute, so the button says so and takes no second click.
  const url = screen.getByRole('textbox', { name: 'URL to inspect' })
  fireEvent.change(url, { target: { value: `${SITE}new/` } })
  fireEvent.click(screen.getByRole('button', { name: 'Inspect URL' }))
  expect(((await screen.findByRole('button', { name: 'Inspecting…' })) as HTMLButtonElement).disabled).toBe(true)
  fireEvent.keyDown(url, { key: 'Enter' })
  answer.resolve()
  expect(await screen.findByText(`${SITE}new/`)).not.toBeNull()
  expect(requests.filter(request => request.path.endsWith('/bing/inspect-url'))).toHaveLength(1)
  crawl.focus()
  fireEvent.keyDown(crawl, { key: 'ArrowLeft' })
  fireEvent.keyDown(document.activeElement!, { key: 'Home' })
  expect(document.activeElement).toBe(notIndexed)
})
