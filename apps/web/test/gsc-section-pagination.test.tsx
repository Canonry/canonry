import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

vi.mock('recharts', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  return {
    ResponsiveContainer: passthrough,
    ComposedChart: passthrough,
    Line: () => null,
    XAxis: () => null,
    YAxis: () => null,
    Tooltip: () => null,
    CartesianGrid: () => null,
  }
})

import { GscSection } from '../src/components/project/GscSection.js'
import { invalidateProjectQueryDomain } from '../src/queries/query-invalidation.js'
import type { ApiGscPerformanceRow } from '../src/api.js'
import { choose } from './menu.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

afterEach(() => {
  cleanup()
})

/** Reads the reports also make, which have nothing saved in these tests. */
function emptyRead(path: string): Response | undefined {
  if (path.includes('/google/gsc/query-totals')) return jsonResponse({ rows: [], totalMatching: 0, truncated: false, window: { startDate: null, endDate: null } })
  if (path.includes('/google/gsc/top-pages')) return jsonResponse({ rows: [], totals: null, totalsSource: 'property-daily', rankedFrom: null, rankedThrough: null })
  if (path.split('?')[0]?.endsWith('/trends')) return jsonResponse({ project: 'test-project', surface: 'index-coverage', window: '30d', startDate: null, endDate: null, groups: [] })
  if (path.endsWith('/test-project/sitemaps')) return jsonResponse({ site: { scannedAt: null, runId: null, sitemaps: [] }, google: null, bing: null })
  return undefined
}

function performanceRows(count: number, start = 0): ApiGscPerformanceRow[] {
  return Array.from({ length: count }, (_, index) => {
    const row = start + index
    return {
      date: '2026-07-25',
      query: `search query ${String(row).padStart(3, '0')}`,
      page: `https://example.com/page-${String(row).padStart(3, '0')}`,
      clicks: count - index,
      impressions: count * 10 - index,
      ctr: 0.1,
      position: 2.5,
    }
  })
}

function renderSection() {
  const stored = performanceRows(531).map((row, index) => {
    if (index < 503) return row
    if (index < 520) return { ...row, query: 'unrelated term' }
    return { ...row, page: 'https://example.com/about' }
  })
  const restoreFetch = mockFetch((url) => {
    const path = pathOf(url)
    if (path.split('?')[0]?.endsWith('/runs')) return jsonResponse([])
    if (path === '/api/v1/settings') {
      return jsonResponse({
        providers: [],
        providerCatalog: [],
        google: { configured: true },
        bing: { configured: false },
      })
    }
    if (path.endsWith('/google/connections')) {
      return jsonResponse([{
        id: 'gsc-1',
        domain: 'example.com',
        connectionType: 'gsc',
        propertyId: 'sc-domain:example.com',
        sitemapUrl: 'https://example.com/sitemap.xml',
        scopes: [],
        createdAt: '2026-07-01T00:00:00.000Z',
        updatedAt: '2026-07-25T00:00:00.000Z',
      }])
    }
    if (path.includes('/google/properties')) {
      return jsonResponse({ sites: [{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' }] })
    }
    if (path.includes('/google/gsc/performance/daily')) {
      // Mirrors the real response shape, `window` included — the endpoint
      // always returns it, and a mock that omits a field the component reads
      // is a mock that cannot catch a crash on it.
      return jsonResponse({
        totals: { clicks: 0, impressions: 0, ctr: 0, days: 0 },
        daily: [],
        window: { startDate: null, endDate: null, latestDataDate: null, daysSinceLatestData: null },
      })
    }
    if (path.includes('/google/gsc/performance')) {
      const query = new URL(url).searchParams
      // The route returns a page envelope: `totalMatching` is the COUNT over
      // the same WHERE, which is what drives "has next page" now.
      const pagedRows = stored.filter(row => row.query.includes(query.get('query') ?? '') && row.page.includes(query.get('page') ?? ''))
      const offset = Number(query.get('offset') ?? 0)
      // Honour the requested limit. Hardcoding a page size here let the mock
      // return more rows than the component asked for, which is exactly the
      // over-fetch the component no longer does.
      const limit = Number(query.get('limit') ?? 25)
      const rows = pagedRows.slice(offset, offset + limit)
      return jsonResponse({
        rows,
        totalMatching: pagedRows.length,
        truncated: offset + rows.length < pagedRows.length,
        latestAvailableDate: '2026-07-25',
      })
    }
    if (path.includes('/google/gsc/inspections')) return jsonResponse([])
    if (path.includes('/google/gsc/deindexed')) return jsonResponse([])
    if (path.includes('/google/gsc/coverage/history')) return jsonResponse([])
    if (path.includes('/google/gsc/coverage')) return jsonResponse(null)
    const empty = emptyRead(path)
    if (empty) return empty
    throw new Error(`Unexpected fetch: ${path}`)
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <GscSection projectName="test-project" refreshNonce={0} />
    </QueryClientProvider>,
  )
  return { stored, queryClient }
}

/** The list that keeps a row for each query, page and day, read page by page from the server. */
async function openByDay() {
  fireEvent.click(await screen.findByRole('tab', { name: 'By day 531' }))
  await screen.findByText('1 to 10 of 531 rows')
}

/** Presses Next and waits for the rows of that page, of which `from` is the first. */
async function nextPage(from: number, to: number, total: number) {
  fireEvent.click(screen.getByText('Next', { selector: 'button' }))
  await screen.findByText(`search query ${String(from - 1).padStart(3, '0')}`)
  expect(screen.getByText(`${from} to ${to} of ${total} rows`)).toBeTruthy()
}

test('a sync that shrinks stored performance moves the report to the last available page', async () => {
  const { stored, queryClient } = renderSection()
  const refresh = () => act(async () => { await invalidateProjectQueryDomain(queryClient, 'gsc') })

  await openByDay()
  for (const from of [11, 21, 31]) await nextPage(from, from + 9, 531)

  stored.splice(17)
  await refresh()
  await screen.findByText('11 to 17 of 17 rows')
  expect(screen.getByText('search query 016')).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true)

  stored.splice(0)
  await refresh()
  await screen.findByText('No rows in this period.')
  stored.push(...performanceRows(22))
  await refresh()
  await screen.findByText('1 to 10 of 22 rows')
})

test('pages beyond 500 query and URL matches on the server and bounds only the local position filter', async () => {
  renderSection()
  await openByDay()
  expect(screen.getByText('search query 000')).not.toBeNull()
  expect(screen.queryByText('search query 010')).toBeNull()

  await nextPage(11, 20, 531)

  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a query' }), { target: { value: 'search' } })
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a page' }), { target: { value: '/page-' } })

  // Every match stays reachable, also past the 500 rows one read may load.
  await screen.findByText('1 to 10 of 503 rows')
  for (let from = 11; from <= 503; from += 10) await nextPage(from, Math.min(from + 9, 503), 503)
  expect(screen.getByText('search query 502')).toBeTruthy()
  expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true)

  choose('Any position', 'Top 3')
  await screen.findByText('1 to 10 of 500 rows')
  expect(screen.getByText(/cover 500 loaded rows of 503\. Search for a query or a page to reach the others\./)).toBeTruthy()
  expect(screen.getByText('search query 009')).not.toBeNull()
  expect(screen.queryByText('search query 010')).toBeNull()

  await nextPage(11, 20, 500)
  expect(screen.queryByText('search query 009')).toBeNull()

  // Another period starts at the first page again and keeps the filters.
  choose('Last 30 days', 'Last 7 days')
  expect(screen.getByRole('button', { name: 'Last 7 days' })).not.toBeNull()
  await screen.findByText('1 to 10 of 500 rows')
  expect(screen.getByText('search query 000')).not.toBeNull()
  expect(screen.queryByText('search query 010')).toBeNull()
})

/** Google's stored sitemap list (GET /sitemaps) built from the old live-list fixture shape. */
const storedRow = (url: string, parentUrl: string | null, isIndex: boolean) => ({
  url, parentUrl, isIndex, type: 'sitemap', state: 'ok', statusLabel: 'Success', warnings: 0, errors: 0, urlCount: 1,
  submittedAt: parentUrl ? null : '2026-07-01T00:00:00.000Z', lastReadAt: null,
})
function storedCoverage(sitemaps: Array<Record<string, unknown>>, childrenByIndex: Record<string, Array<Record<string, unknown>>> = {}, missing: string[] = []) {
  const rows = sitemaps.flatMap((sitemap) => [
    storedRow(String(sitemap.path), null, Boolean(sitemap.isSitemapsIndex)),
    ...(childrenByIndex[String(sitemap.path)] ?? []).map((child) => storedRow(String(child.path), String(sitemap.path), false)),
  ])
  return { site: { scannedAt: null, runId: null, sitemaps: [] }, google: { syncedAt: '2026-07-25T00:00:00.000Z', sitemaps: rows, missing: missing.map((url) => ({ url, foundIn: ['site'] })) }, bing: null }
}

function renderSitemapSection({
  sitemaps,
  childrenByIndex = {},
  missing = [],
  onSubmit,
}: {
  sitemaps: Array<Record<string, unknown>>
  childrenByIndex?: Record<string, Array<Record<string, unknown>>>
  missing?: string[]
  onSubmit: (urls: string[], attempt: number) => Response | Promise<Response>
}) {
  let submitAttempt = 0
  const restoreFetch = mockFetch((url, init) => {
    const path = pathOf(url)
    if (path.split('?')[0]?.endsWith('/runs')) return jsonResponse([])
    if (path === '/api/v1/settings') return jsonResponse({ providers: [], providerCatalog: [], google: { configured: true }, bing: { configured: false } })
    if (path.endsWith('/google/connections')) return jsonResponse([{
      id: 'gsc-1', domain: 'example.com', connectionType: 'gsc', propertyId: 'sc-domain:example.com', sitemapUrl: 'https://example.com/sitemap.xml',
      scopes: ['https://www.googleapis.com/auth/webmasters'], createdAt: '2026-07-01T00:00:00.000Z', updatedAt: '2026-07-25T00:00:00.000Z',
    }])
    if (path.includes('/google/properties')) return jsonResponse({ sites: [{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' }] })
    if (path.includes('/google/gsc/performance/daily')) return jsonResponse({ totals: { clicks: 0, impressions: 0, ctr: 0 }, daily: [] })
    if (path.includes('/google/gsc/performance')) return jsonResponse({ rows: [], totalMatching: 0, truncated: false, latestAvailableDate: null })
    if (path.includes('/google/gsc/inspections') || path.includes('/google/gsc/deindexed') || path.includes('/google/gsc/coverage/history')) return jsonResponse([])
    if (path.includes('/google/gsc/coverage')) return jsonResponse(null)
    if (path.includes('/google/gsc/sitemaps/submit')) {
      const urls = JSON.parse(String(init?.body)).sitemapUrls as string[]
      submitAttempt += 1
      return onSubmit(urls, submitAttempt)
    }
    if (path.endsWith('/test-project/sitemaps')) return jsonResponse(storedCoverage(sitemaps, childrenByIndex, missing))
    const empty = emptyRead(path)
    if (empty) return empty
    throw new Error(`Unexpected fetch: ${path}`)
  })
  onTestFinished(restoreFetch)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={queryClient}><GscSection projectName="test-project" refreshNonce={0} /></QueryClientProvider>)
}

test('reports completed batches and stops after a later sitemap submission transport failure', async () => {
  const sitemaps = Array.from({ length: 100 }, (_, index) => ({ path: `https://example.com/sitemap-${index}.xml`, isSitemapsIndex: false }))
  const submitted: string[][] = []
  renderSitemapSection({
    sitemaps,
    onSubmit: (urls, attempt) => {
      submitted.push(urls)
      if (attempt === 2) return Promise.reject(new Error('network down'))
      return jsonResponse({ summary: { total: urls.length, accepted: urls.length, failed: 0 }, results: [] })
    },
  })

  fireEvent.click(await screen.findByRole('tab', { name: 'Sitemaps' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Resubmit all' }))
  fireEvent.click(screen.getByRole('menuitem', { name: /^Resubmit all sitemaps/ }))
  await waitFor(() => expect(screen.getByText(/50 accepted, 0 failed, 50 unconfirmed, 0 not attempted/i)).not.toBeNull())
  expect(submitted).toHaveLength(2)
  expect(submitted).toEqual([expect.any(Array), expect.any(Array)])
})

test('resubmit all files excludes a parent index and includes standalone and child sitemap files', async () => {
  const index = 'https://example.com/sitemap-index.xml'
  const standalone = 'https://example.com/sitemap.xml'
  const child = 'https://example.com/posts.xml'
  const submitted: string[][] = []
  renderSitemapSection({
    sitemaps: [{ path: index, isSitemapsIndex: true }, { path: standalone, isSitemapsIndex: false }],
    childrenByIndex: { [index]: [{ path: child, isSitemapsIndex: false }] },
    onSubmit: (urls) => {
      submitted.push(urls)
      return jsonResponse({ summary: { total: urls.length, accepted: urls.length, failed: 0 }, results: [] })
    },
  })

  fireEvent.click(await screen.findByRole('tab', { name: 'Sitemaps' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Resubmit all' }))
  fireEvent.click(screen.getByRole('menuitem', { name: /^Resubmit all files/ }))
  await waitFor(() => expect(submitted).toHaveLength(1))
  expect(submitted[0]).toEqual(expect.arrayContaining([standalone, child]))
  expect(submitted[0]).not.toContain(index)
})

test('a missing sitemap Google reports an error for stays missing; an accepted one reads Sent', async () => {
  const refused = 'https://example.com/refused.xml'
  const taken = 'https://example.com/taken.xml'
  renderSitemapSection({
    sitemaps: [{ path: 'https://example.com/sitemap.xml', isSitemapsIndex: false }],
    missing: [refused, taken],
    onSubmit: (urls) => {
      const ok = urls[0] === taken
      return jsonResponse({
        summary: { total: 1, accepted: ok ? 1 : 0, failed: ok ? 0 : 1 },
        results: [ok ? { sitemapUrl: urls[0], status: 'accepted' } : { sitemapUrl: urls[0], status: 'error', error: 'Sitemap could not be read' }],
      })
    },
  })

  fireEvent.click(await screen.findByRole('tab', { name: 'Sitemaps' }))
  const refusedRow = (await screen.findByTitle(refused)).closest('tr') as HTMLElement
  const takenRow = screen.getByTitle(taken).closest('tr') as HTMLElement
  fireEvent.click(within(refusedRow).getByRole('button', { name: 'Add to Google' }))
  await waitFor(() => expect((within(refusedRow).getByRole('button', { name: 'Add to Google' }) as HTMLButtonElement).disabled).toBe(false))
  expect(within(refusedRow).getByText('Missing')).not.toBeNull()
  expect(within(refusedRow).queryByText('Sent')).toBeNull()

  fireEvent.click(within(takenRow).getByRole('button', { name: 'Add to Google' }))
  expect(await within(takenRow).findByRole('button', { name: 'Sent' })).not.toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: 'Performance' }))
  expect(screen.queryByRole('button', { name: 'Sent' })).toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: 'Sitemaps' }))
  const accepted = within(screen.getByTitle(taken).closest('tr') as HTMLElement)
  const rejected = within(screen.getByTitle(refused).closest('tr') as HTMLElement)
  expect(accepted.getByRole('button', { name: 'Sent' }).hasAttribute('disabled')).toBe(true)
  expect(rejected.getByText('Missing')).not.toBeNull()
  expect(rejected.getByRole('button', { name: 'Add to Google' }).hasAttribute('disabled')).toBe(false)
})

test('refreshes the cached OAuth connection immediately after popup authorization', async () => {
  let fullScopeGranted = false
  let connectionReads = 0
  const sitemapUrl = 'https://example.com/sitemap.xml'
  const popup = { closed: false } as unknown as Window
  const openSpy = vi.spyOn(window, 'open').mockReturnValue(popup)
  onTestFinished(() => openSpy.mockRestore())

  const restoreFetch = mockFetch((url) => {
    const path = pathOf(url)
    if (path.split('?')[0]?.endsWith('/runs')) return jsonResponse([])
    if (path === '/api/v1/settings') return jsonResponse({ providers: [], providerCatalog: [], google: { configured: true }, bing: { configured: false } })
    if (path.endsWith('/google/connect')) {
      return jsonResponse({
        authUrl: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=test',
        redirectUri: 'http://localhost:4100/api/v1/google/callback',
      })
    }
    if (path.endsWith('/google/connections')) {
      connectionReads += 1
      return jsonResponse([{
        id: 'gsc-1',
        domain: 'example.com',
        connectionType: 'gsc',
        propertyId: 'sc-domain:example.com',
        sitemapUrl,
        scopes: [fullScopeGranted
          ? 'https://www.googleapis.com/auth/webmasters'
          : 'https://www.googleapis.com/auth/webmasters.readonly'],
        createdAt: '2026-07-01T00:00:00.000Z',
        updatedAt: '2026-07-25T00:00:00.000Z',
      }])
    }
    if (path.includes('/google/properties')) return jsonResponse({ sites: [{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' }] })
    if (path.includes('/google/gsc/performance/daily')) return jsonResponse({ totals: { clicks: 0, impressions: 0, ctr: 0 }, daily: [] })
    if (path.includes('/google/gsc/performance')) return jsonResponse({ rows: [], totalMatching: 0, truncated: false, latestAvailableDate: null })
    if (path.includes('/google/gsc/inspections') || path.includes('/google/gsc/deindexed') || path.includes('/google/gsc/coverage/history')) return jsonResponse([])
    if (path.includes('/google/gsc/coverage')) return jsonResponse(null)
    if (path.endsWith('/test-project/sitemaps')) return jsonResponse(storedCoverage([{ path: sitemapUrl, isSitemapsIndex: false }]))
    const empty = emptyRead(path)
    if (empty) return empty
    throw new Error(`Unexpected fetch: ${path}`)
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={queryClient}><GscSection projectName="test-project" refreshNonce={0} /></QueryClientProvider>)

  fireEvent.click(await screen.findByRole('tab', { name: 'Sitemaps' }))
  await waitFor(() => expect(screen.getByText('Read-only access')).not.toBeNull())
  expect(screen.getByRole('button', { name: /can read Search Console but not submit sitemaps/ })).not.toBeNull()
  await screen.findByText('Default')
  expect(screen.queryByText('Use for audits')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }))
  await waitFor(() => expect(openSpy).toHaveBeenCalledOnce())

  fullScopeGranted = true
  fireEvent(window, new MessageEvent('message', {
    origin: 'http://localhost:4100',
    source: popup,
    data: {
      type: 'canonry:google-oauth-complete',
      connectionType: 'gsc',
    },
  }))

  await waitFor(() => expect(screen.queryByText('Read-only access')).toBeNull())
  expect(connectionReads).toBeGreaterThanOrEqual(2)
})

test('manual GSC refresh actions bypass the one-minute query cache', async () => {
  let propertyReads = 0
  let inspectionReads = 0
  let coverageReads = 0
  const restoreFetch = mockFetch((url) => {
    const path = pathOf(url)
    if (path.split('?')[0]?.endsWith('/runs')) return jsonResponse([])
    if (path === '/api/v1/settings') return jsonResponse({ providers: [], providerCatalog: [], google: { configured: true }, bing: { configured: false } })
    if (path.endsWith('/google/connections')) return jsonResponse([{
      id: 'gsc-1',
      domain: 'example.com',
      connectionType: 'gsc',
      propertyId: 'sc-domain:example.com',
      sitemapUrl: 'https://example.com/sitemap.xml',
      scopes: ['https://www.googleapis.com/auth/webmasters'],
      createdAt: '2026-07-01T00:00:00.000Z',
      updatedAt: '2026-07-25T00:00:00.000Z',
    }])
    if (path.includes('/google/properties')) {
      propertyReads += 1
      return jsonResponse({ sites: [{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' }] })
    }
    if (path.includes('/google/gsc/performance/daily')) return jsonResponse({ totals: { clicks: 0, impressions: 0, ctr: 0 }, daily: [] })
    if (path.includes('/google/gsc/performance')) return jsonResponse({ rows: [], totalMatching: 0, truncated: false, latestAvailableDate: null })
    if (path.includes('/google/gsc/inspections')) {
      inspectionReads += 1
      return jsonResponse([])
    }
    if (path.includes('/google/gsc/deindexed')) return jsonResponse([])
    if (path.includes('/google/gsc/coverage/history')) return jsonResponse([])
    if (path.includes('/google/gsc/coverage')) {
      coverageReads += 1
      return jsonResponse(null)
    }
    const empty = emptyRead(path)
    if (empty) return empty
    throw new Error(`Unexpected fetch: ${path}`)
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={queryClient}><GscSection projectName="test-project" refreshNonce={0} /></QueryClientProvider>)

  await waitFor(() => {
    expect(propertyReads).toBe(0)
    expect(inspectionReads).toBe(1)
    expect(coverageReads).toBe(1)
  })

  fireEvent.click(screen.getByRole('button', { name: /^Property/ }))
  await waitFor(() => expect(propertyReads).toBe(1))
  await waitFor(() => expect((screen.getByRole('button', { name: 'Refresh properties' }) as HTMLButtonElement).disabled).toBe(false))
  fireEvent.click(screen.getByRole('button', { name: 'Refresh properties' }))
  await waitFor(() => expect(propertyReads).toBe(2))

  fireEvent.click(screen.getByRole('tab', { name: 'Inspections' }))
  fireEvent.click(screen.getByRole('button', { name: 'Refresh history' }))
  await waitFor(() => expect(inspectionReads).toBe(2))

  fireEvent.click(screen.getByRole('tab', { name: 'Index coverage' }))
  fireEvent.click(screen.getByRole('button', { name: 'Reload saved coverage' }))
  await waitFor(() => expect(coverageReads).toBe(2))
})

test('connection-owned sitemap changes stay fresh after a remount', async () => {
  const oldSitemap = 'https://example.com/old-sitemap.xml'
  const newSitemap = 'https://example.com/new-sitemap.xml'
  let savedSitemap = oldSitemap
  let connectionReads = 0
  const restoreFetch = mockFetch((url, init) => {
    const path = pathOf(url)
    if (path.split('?')[0]?.endsWith('/runs')) return jsonResponse([])
    if (path === '/api/v1/settings') return jsonResponse({ providers: [], providerCatalog: [], google: { configured: true }, bing: { configured: false } })
    if (path.endsWith('/google/connections')) {
      connectionReads += 1
      return jsonResponse([{
        id: 'gsc-1',
        domain: 'example.com',
        connectionType: 'gsc',
        propertyId: 'sc-domain:example.com',
        sitemapUrl: savedSitemap,
        scopes: ['https://www.googleapis.com/auth/webmasters'],
        createdAt: '2026-07-01T00:00:00.000Z',
        updatedAt: '2026-07-25T00:00:00.000Z',
      }])
    }
    if (path.endsWith('/google/connections/gsc/sitemap') && init?.method === 'PUT') {
      savedSitemap = (JSON.parse(String(init.body)) as { sitemapUrl: string }).sitemapUrl
      return jsonResponse({ sitemapUrl: savedSitemap })
    }
    if (path.includes('/google/properties')) return jsonResponse({ sites: [{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' }] })
    if (path.includes('/google/gsc/performance/daily')) return jsonResponse({ totals: { clicks: 0, impressions: 0, ctr: 0 }, daily: [] })
    if (path.includes('/google/gsc/performance')) return jsonResponse({ rows: [], totalMatching: 0, truncated: false, latestAvailableDate: null })
    if (path.includes('/google/gsc/inspections') || path.includes('/google/gsc/deindexed') || path.includes('/google/gsc/coverage/history')) return jsonResponse([])
    if (path.includes('/google/gsc/coverage')) return jsonResponse(null)
    if (path.endsWith('/test-project/sitemaps')) return jsonResponse(storedCoverage([{ path: oldSitemap, isSitemapsIndex: false }, { path: newSitemap, isSitemapsIndex: false }]))
    const empty = emptyRead(path)
    if (empty) return empty
    throw new Error(`Unexpected fetch: ${path}`)
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const firstRender = render(<QueryClientProvider client={queryClient}><GscSection projectName="test-project" refreshNonce={0} /></QueryClientProvider>)

  fireEvent.click(await screen.findByRole('tab', { name: 'Sitemaps' }))
  const newSitemapRow = await screen.findByTitle(newSitemap).then((cell) => cell.closest('tr'))
  if (!newSitemapRow) throw new Error('New sitemap row was not rendered')
  fireEvent.click(within(newSitemapRow).getByRole('button', { name: 'Set as default' }))
  await waitFor(() => expect(within(newSitemapRow).getByText('Default')).not.toBeNull())

  firstRender.unmount()
  render(<QueryClientProvider client={queryClient}><GscSection projectName="test-project" refreshNonce={0} /></QueryClientProvider>)

  await waitFor(() => expect(connectionReads).toBeGreaterThanOrEqual(2))
  fireEvent.click(await screen.findByRole('tab', { name: 'Sitemaps' }))
  const remountedRow = await screen.findByTitle(newSitemap).then((cell) => cell.closest('tr'))
  if (!remountedRow) throw new Error('New sitemap row was not rendered after remount')
  expect(within(remountedRow).getByText('Default')).not.toBeNull()
})
