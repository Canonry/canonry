import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { getApiV1ProjectsByNameTrafficSourcesQueryKey } from '@canonry/canonry-api-client/react-query'

import { heyClient } from '../src/api.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { preloadShellDetails } from '../src/App.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'
import { pinClockIn2026 } from './date-display.js'

beforeAll(async () => {
  await preloadShellDetails()
}, 60_000)
afterEach(cleanup)

const sources = [
  { id: 'origin', displayName: 'Origin logs', status: 'paused', config: { deliveryMode: 'queue-pull' } },
  { id: 'edge', displayName: 'Edge logs', status: 'connected', config: {} },
].map(source => ({ ...source, sourceType: 'cloudflare', lastSyncedAt: '2026-10-30T23:00:00.000Z', lastError: null }))

async function openTab(state: 'configured' | 'new' | 'quiet' | 'empty' | 'error' | 'global', viewer = false, pages: { path: string; aiCrawlerHits: number; aiUserFetchHits: number; aiReferralArrivals: number }[] = []) {
  const fixture = createDashboardFixture()
  const project = fixture.dashboard.projects[0]!.project
  const traffic = `/api/v1/projects/${encodeURIComponent(project.name)}/traffic`
  const dailyReads: URLSearchParams[] = []
  // A new source has sent nothing yet. A quiet one has, but not in this period.
  const silent = state === 'new' || state === 'quiet'
  const listed = state === 'new' ? sources.map(source => ({ ...source, lastSyncedAt: null })) : sources
  onTestFinished(mockFetch(url => {
    const { pathname, searchParams } = new URL(url, 'http://localhost')
    if (pathname === '/api/v1/projects') return jsonResponse([project])
    if (pathname === '/api/v1/status') return jsonResponse({ projects: [] })
    if (pathname === `/api/v1/projects/${encodeURIComponent(project.name)}/notes`) return jsonResponse({ notes: [] })
    if (pathname === `/api/v1/projects/${encodeURIComponent(project.name)}`) return jsonResponse(project)
    if (pathname === traffic + '/status') {
      if (state === 'error') return jsonResponse({ error: { message: 'Traffic sources temporarily unavailable' } }, 503)
      if (state === 'empty') return jsonResponse({ sources: [] })
      return jsonResponse({ sources: listed.map(source => ({
        ...source, latestRun: null, totals24h: {
          crawlerHits: 147, crawlerContentHits: 137, crawlerInfraHits: 10,
          crawlerSegments: { content: 137, sitemap: 7, robots: 3, asset: 0, other: 0 },
          aiUserFetchHits: 35, aiUserFetchLikelyFakeHits: 0, aiReferralHits: 50,
          aiReferralLandedHits: 46, aiReferralRedirectedHits: 4, sampleCount: 0,
        },
      })) })
    }
    if (pathname === traffic + '/sources') return state === 'error'
      ? jsonResponse({ error: { message: 'Traffic sources temporarily unavailable' } }, 503)
      : jsonResponse({ sources: state === 'empty' ? [] : listed })
    if (pathname === traffic + '/pages') {
      return jsonResponse({ pages, total: pages.length && pages.length + 40, nextCursor: pages.length ? 'more' : null, traffic: { aiCrawlerHits: 137, aiCrawlerVerifiedHits: 100 } })
    }
    const hits = silent ? 0 : 137
    const defaultTotals = {
      crawlerHits: hits, crawlerContentHits: hits, crawlerInfraHits: 0,
      crawlerSegments: { content: hits, sitemap: 0, robots: 0, asset: 0, other: 0 },
      aiUserFetchHits: 0, aiUserFetchLikelyFakeHits: 0, aiReferralHits: 0,
      aiReferralLandedHits: 0, aiReferralRedirectedHits: 0, sampleCount: 0,
    }
    if (pathname === traffic + '/events') {
      if (searchParams.get('granularity') === 'day') {
        dailyReads.push(searchParams)
        const points = Array.from({ length: 31 }, (_, i) => ({
          bucket: new Date(Date.UTC(2026, 9, i + 1)).toISOString().slice(0, 10),
          crawlerHits: i === 0 ? hits : 0, crawlerContentHits: i === 0 ? hits : 0,
          aiUserFetchHits: 0, aiReferralHits: 0, aiReferralLandedHits: 0, measured: i < 30,
        }))
        return jsonResponse({
          windowStart: '2026-10-01T15:30:00.000Z', windowEnd: '2026-10-31T15:30:00.000Z',
          series: {
            points,
            granularity: 'day',
            coverageStart: '2026-10-01T15:30:00.000Z',
            recordedThrough: '2026-10-30T23:00:00.000Z',
            partialBuckets: ['2026-10-01'],
          },
          totals: defaultTotals, eventRows: { total: 0, returned: 0, truncated: false }, events: [],
        })
      }
      return jsonResponse({
        series: { points: [], coverageStart: '2026-10-01T15:30:00.000Z' },
        totals: defaultTotals,
        eventRows: { total: 0, returned: 0, truncated: false },
        events: [],
        groups: { entries: [], returned: 0, total: 0, truncated: false },
      })
    }
    const source = listed.find(item => pathname === traffic + '/sources/' + item.id)
    if (source) {
      const content = source.id === 'edge' ? 137 : 246
      const totals = { ...defaultTotals, crawlerHits: content, crawlerContentHits: content, crawlerSegments: { content, sitemap: 0, robots: 0, asset: 0, other: 0 } }
      return jsonResponse({ ...source, totals24h: totals, latestRun: null })
    }
    return jsonResponse({ error: { message: 'Unavailable' } }, 503)
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (state === 'configured') {
    // An operator can connect sources outside the browser between tab visits.
    const key = getApiV1ProjectsByNameTrafficSourcesQueryKey({ client: heyClient, path: { name: project.name } })
    client.setQueryData(key, { sources: [] }, { updatedAt: 1 })
  }
  onTestFinished(() => client.clear())
  const router = createAppRouter(client, { initialEntries: [state === 'global' ? '/traffic' : `/projects/${encodeURIComponent(project.name)}/history`] })
  await router.load()
  // A desktop screen, so the app draws its sidebar and the page shows its own title.
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  render(<AccountProvider account={viewer ? { name: 'Client', role: 'viewer' } : null}>
    <QueryClientProvider client={client}><DashboardProvider value={fixture}>
      <RouterProvider router={router} />
    </DashboardProvider></QueryClientProvider>
  </AccountProvider>)
  if (state !== 'global') fireEvent.click(within(await screen.findByRole('navigation', { name: 'Project sections' })).getByRole('link', { name: 'Server traffic' }))
  return { project: project.name, domain: project.canonicalDomain, dailyReads }
}

test('Traffic sources separates crawler types, excludes redirected referrals and links to the displayed source', async () => {
  const { project } = await openTab('global')
  const table = await screen.findByRole('table', { name: /Server traffic sources/ })
  const headers = within(table).getAllByRole('columnheader')
  const row = within(table).getByRole('row', { name: /Edge logs/ })
  const cells = within(row).getAllByRole('cell')
  const count = (name: string) => cells[headers.indexOf(within(table).getByRole('columnheader', { name }))]?.textContent
  expect(count('Content crawls')).toBe('137')
  expect(count('Infrastructure crawls')).toBe('10')
  expect(count('AI user fetches')).toBe('35')
  expect(count('AI referral sessions')).toBe('46')
  const view = within(row).getByRole('link', { name: /View/ })
  expect(view.getAttribute('href')).toBe(`/traffic/${encodeURIComponent(project)}/edge`)

  // Its Worker sends the requests, so its page has nothing to sync.
  fireEvent.click(view)
  expect(await screen.findByText(/sends requests as they happen, so there is nothing to sync/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull()
})

test('Server traffic keeps partial days within the chart window and allows measured zero but not a stalled day', async () => {
  pinClockIn2026()
  const { dailyReads, domain } = await openTab('configured')
  const chartTable = await screen.findByRole('table', { name: 'Content crawls per day' })
  // The report's line stands under the page's one title, so the page names its site once.
  expect(screen.getByRole('heading', { level: 1, name: 'Server traffic' })).toBeTruthy()
  expect(screen.getByText(new RegExp(`^${domain.replaceAll('.', '\\.')} · Cloudflare logs`)).closest('h1 + .page-subtitle')).toBeTruthy()
  expect(screen.getByRole('region', { name: 'Server traffic' }).textContent).not.toContain(domain)
  expect(screen.getByRole('button', { name: 'Last 30 days' })).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  const valueFor = (header: string) => within(within(chartTable).getByRole('rowheader', { name: header }).closest('tr') as HTMLElement).getByRole('cell').textContent
  expect(valueFor('Oct 1 · Partial')).toBe('137')
  expect(valueFor('Oct 2')).toBe('0')
  expect(valueFor('Oct 31')).toBe('Not measured')
  expect(dailyReads.some(q => q.get('granularity') === 'day' && q.has('since') && q.has('until'))).toBe(true)
  expect(await screen.findByRole('heading', { name: 'Connected sources' })).toBeTruthy()
  // Canonry reads one from a Cloudflare Queue. The other's Worker sends its requests, so nothing syncs it.
  const source = (name: string) => within(screen.getByRole('heading', { level: 3, name }).parentElement!)
  expect(source('Origin logs').getByRole('button', { name: 'Sync now' })).toBeTruthy()
  expect(source('Edge logs').queryByRole('button')).toBeNull()

  // Which logs feed the page, and their settings, are the operator's. A client gets the time they were read.
  cleanup()
  await openTab('configured', true)
  await screen.findByRole('table', { name: 'Content crawls per day' })
  expect(await screen.findByText(/^Last synced Oct 30/)).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Connected sources' })).toBeNull()
  expect(screen.queryByText(/Edge logs|Origin logs/)).toBeNull()
})

test('a period without requests says when something last arrived, and never that a Worker has to sync', async () => {
  pinClockIn2026()
  await openTab('new')
  expect((await screen.findByRole('heading', { name: 'No requests in the last 30 days' })).parentElement!.textContent).toContain('Nothing has arrived from Cloudflare yet')

  cleanup()
  await openTab('quiet')
  expect((await screen.findByRole('heading', { name: 'No requests in the last 30 days' })).parentElement!.textContent).toMatch(/Last update from Cloudflare: Oct 30/)
})

test('the pages list ranks the strongest page first and sorts by any column', async () => {
  const page = (path: string, aiCrawlerHits: number, aiUserFetchHits: number, aiReferralArrivals: number) => ({ path, aiCrawlerHits, aiUserFetchHits, aiReferralArrivals })
  await openTab('configured', false, [page('/about', 3, 0, 5), page('/care', 3, 8, 0), page('/visit', 9, 1, 1), page('/zen', 0, 0, 0)])
  const table = await screen.findByRole('table', { name: '' })
  const paths = () => within(table).getAllByRole('row').slice(1).map(row => row.querySelector('td')!.textContent)
  const sorted = () => within(table).getAllByRole('columnheader').filter(header => header.hasAttribute('aria-sort')).map(header => [header.textContent, header.getAttribute('aria-sort')])
  const note = () => screen.queryByText(/Sorted within the 4 pages read so far/)

  // Two pages tie on crawls, so the one AI companies and their readers used more comes first.
  await waitFor(() => expect(paths()).toEqual(['/visit', '/care', '/about', '/zen']))
  expect(sorted()).toEqual([['Read by crawlers', 'descending']])
  // The server ranked these pages by AI companies' crawlers alone, and the column counts search engines' too.
  expect(note()).toBeTruthy()

  fireEvent.click(within(table).getByRole('button', { name: 'Arrivals' }))
  expect(paths()).toEqual(['/about', '/visit', '/care', '/zen'])
  expect(note()).toBeTruthy()
  fireEvent.click(within(table).getByRole('button', { name: 'Arrivals' }))
  expect(sorted()).toEqual([['Arrivals', 'ascending']])
  fireEvent.click(within(table).getByRole('button', { name: 'Page' }))
  expect(paths()).toEqual(['/about', '/care', '/visit', '/zen'])

  // The server ranks pages opened for an answer by the number in the table, so that order covers every page.
  fireEvent.click(screen.getByRole('tab', { name: /^Pages opened for an answer/ }))
  await waitFor(() => expect(paths()).toEqual(['/care', '/visit', '/about', '/zen']))
  expect(sorted()).toEqual([['Opened for an answer', 'descending']])
  expect(note()).toBeNull()
  fireEvent.click(within(table).getByRole('button', { name: 'Opened for an answer' }))
  expect(sorted()).toEqual([['Opened for an answer', 'ascending']])
  expect(note()).toBeTruthy()
})

test('a project without sources says so, and opens setup only when the operator asks', async () => {
  await openTab('empty')
  const connect = await screen.findByRole('button', { name: 'Connect server logs' })
  expect(screen.queryByRole('dialog')).toBeNull()
  fireEvent.click(connect)
  const dialog = await screen.findByRole('dialog', { name: 'Connect a traffic source' })
  fireEvent.keyDown(dialog, { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(screen.getByRole('button', { name: 'Connect server logs' })).toBeTruthy()
})

test('a viewer sees the empty state without a setup prompt', async () => {
  await openTab('empty', true)
  expect(await screen.findByText(/server logs are not connected/i)).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByRole('button', { name: /connect server logs|connect a source/i })).toBeNull()
})

test('a failed source read reports the failure without opening setup', async () => {
  await openTab('error')
  const section = await screen.findByRole('region', { name: 'Server traffic' })
  expect((await within(section).findByRole('alert')).textContent).toContain('Could not load traffic sources')
  expect(screen.queryByRole('dialog')).toBeNull()
})
