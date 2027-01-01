import React from 'react'
import { onlineManager, QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

vi.mock('recharts', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  return { ResponsiveContainer: passthrough, ComposedChart: passthrough, Line: () => null, XAxis: () => null, YAxis: () => null, Tooltip: () => null, CartesianGrid: () => null }
})

import type { GscAiPerformanceDto } from '@canonry/canonry-contracts'
import { GscSection } from '../src/components/project/GscSection.js'
import { createQueryClient } from '../src/queries/query-client.js'
import { invalidateProjectQueryDomain } from '../src/queries/query-invalidation.js'
import { pinClockIn2026 } from './date-display.js'
import { choose, chooseDates } from './menu.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

afterEach(cleanup)

const profile = 'sc-creator-profile:youtube.com/channel/UCp7zTHG59gZpQ5'

/** The saved report before any sync has read it. */
const unread = {
  siteUrl: null, startDate: null, endDate: null, saved: null, scope: 'generativeAi', type: 'web', dimension: 'page', limit: 500, offset: 0,
  nextOffset: null, totalRows: 0, rowsFrom: null, rows: [], dashboard: { totals: null, daily: [], overall: null, clickShare: null, impressionShare: null },
} satisfies GscAiPerformanceDto

/** What the syncs saved: 30 days of AI figures to Nov 30, whichever part of them is asked for. */
function savedAnswer(query: URLSearchParams): Partial<GscAiPerformanceDto> {
  const ai = query.get('scope') === 'generativeAi'
  const dimension = query.get('dimension')
  const [startDate, endDate] = [query.get('startDate') ?? '2026-11-01', query.get('endDate') ?? '2026-11-30']
  const rows = dimension === 'country' ? [{ key: 'usa', clicks: 30, impressions: 900, ctr: 0.0333, position: null }]
    : dimension === 'query' ? [{ key: 'roof repair', clicks: 200, impressions: 4000, ctr: 0.05, position: 3.2 }]
      : [{ key: 'https://example.com/roofing/', clicks: 48, impressions: 1200, ctr: 0.04, position: null }]
  const totals = ai ? { clicks: 48, impressions: 1200, ctr: 0.04, position: null } : { clicks: 480, impressions: 9600, ctr: 0.05, position: 4.2 }
  return {
    siteUrl: 'sc-domain:example.com', startDate, endDate, saved: { startDate: '2026-05-18', endDate: '2026-11-30' }, totalRows: rows.length, rowsFrom: startDate, rows,
    dashboard: {
      totals, daily: [{ ...totals, date: startDate, clicks: 8, impressions: 500, ctr: 0.016 }, { ...totals, date: endDate, clicks: 40, impressions: 700, ctr: 0.0571 }],
      overall: { clicks: 480, impressions: 9600, ctr: 0.05, position: 4.2 }, clickShare: ai ? 0.1 : null, impressionShare: ai ? 0.125 : null,
    },
  }
}

function mountSection({ propertyId = 'sc-domain:example.com', sitemapList = 'listed', failedSync = false, savedReport, report, performance, respond, client = new QueryClient() }: {
  propertyId?: string | null
  performance?: (query: URLSearchParams) => Response
  /** Google's figures as the syncs saved them. Without it no sync has read them. */
  savedReport?: (query: URLSearchParams) => Partial<GscAiPerformanceDto>
  report?: (query: URLSearchParams) => Response | Promise<Response>
  respond?: (path: string, response: Response) => Response | Promise<Response>
  client?: QueryClient
  /** Google's stored list: some sitemaps, none, or never read. */
  sitemapList?: 'listed' | 'empty' | 'unread'
  failedSync?: boolean
} = {}) {
  const requests: string[] = []
  const restore = mockFetch((url, init) => {
    const path = new URL(url).pathname
    requests.push(path)
    const reply = (body: unknown) => respond ? respond(path, jsonResponse(body)) : jsonResponse(body)
    if (path === '/api/v1/settings') return reply({ providers: [], providerCatalog: [], google: { configured: true }, bing: { configured: false } })
    if (path.endsWith('/google/connections/gsc/property') && init?.method === 'PUT') {
      propertyId = JSON.parse(String(init.body)).propertyId
      return jsonResponse({ id: 'gsc-1', connectionType: 'gsc', domain: 'example.com', propertyId })
    }
    if (path.endsWith('/google/connections/gsc/sign-ins')) return reply({ signIns: [] })
    if (path.endsWith('/google/connections')) return reply([{
      id: 'gsc-1', domain: 'example.com', connectionType: 'gsc', propertyId, sitemapUrl: 'https://example.com/sitemap.xml',
      scopes: ['https://www.googleapis.com/auth/webmasters'], createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z',
    }])
    if (path.endsWith('/runs')) {
      expect(new URL(url).searchParams.get('kind')).toBe('gsc-sync')
      expect(new URL(url).searchParams.get('limit')).toBe('1')
      return jsonResponse(failedSync ? [{ id: 'sync-1', projectId: 'project-1', kind: 'gsc-sync', status: 'failed', trigger: 'manual', createdAt: '2026-10-01T00:00:00.000Z', error: { message: 'Saved authorization failure' } }] : [])
    }
    if (path.endsWith('/google/properties')) return reply({ sites: [
      { siteUrl: profile, permissionLevel: 'siteOwner', platformProperty: { platform: 'youtube', handle: '@sample' } },
      { siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' },
    ] })
    if (path.endsWith('/google/gsc/ai-performance')) {
      const query = new URL(url).searchParams
      return reply({ ...unread, scope: query.get('scope'), type: query.get('type'), dimension: query.get('dimension'), ...savedReport?.(query) })
    }
    if (path.endsWith('/google/gsc/report') && report) return report(new URL(url).searchParams)
    if (path.endsWith('/google/gsc/sitemaps')) throw new Error('the sitemap card reads the stored list, never the live one')
    if (path.endsWith('/sitemaps')) return reply({
      site: { scannedAt: null, runId: null, sitemaps: [] },
      google: sitemapList === 'unread' ? null : {
        syncedAt: '2026-11-04T06:00:00.000Z',
        sitemaps: sitemapList === 'empty' ? [] : [{ url: `https://${path.split('/')[4]}.example.com/sitemap.xml`, parentUrl: null, isIndex: false, type: 'sitemap', state: 'ok', statusLabel: 'Success', warnings: 0, errors: 0, urlCount: 3, submittedAt: '2026-10-01T00:00:00.000Z', lastReadAt: null }],
        missing: [],
      },
      bing: null,
    })
    if (path.endsWith('/google/gsc/performance/daily')) return jsonResponse({ totals: { clicks: 0, impressions: 0, ctr: 0 }, daily: [] })
    const previous = propertyId === 'sc-domain:previous.example'
    if (path.endsWith('/google/gsc/performance')) {
      if (performance) return performance(new URL(url).searchParams)
      const rows = previous ? [{
        date: '2026-11-02', query: 'previous site query', page: 'https://previous.example/guide',
        clicks: 20, impressions: 500, ctr: 0.04, position: 6,
      }] : []
      return reply({ rows, totalMatching: rows.length, truncated: false, latestAvailableDate: rows[0]?.date ?? null })
    }
    if (path.endsWith('/google/gsc/query-totals')) return reply({
      rows: previous ? [{ query: 'previous site query', clicks: 20, impressions: 500, ctr: 0.04, position: 6, days: 1, source: 'google' }] : [],
      totalMatching: previous ? 1 : 0, truncated: false, window: { startDate: null, endDate: null },
    })
    if (path.endsWith('/google/gsc/top-pages')) return reply({ rows: [], totals: null, totalsSource: 'property-daily', rankedFrom: null, rankedThrough: null })
    if (path.endsWith('/trends')) return jsonResponse({ project: 'sample', surface: 'index-coverage', window: '30d', startDate: null, endDate: null, groups: [] })
    if (path.endsWith('/google/gsc/coverage')) return jsonResponse(null)
    if (['/inspections', '/deindexed', '/coverage/history'].some(suffix => path.endsWith(suffix))) return jsonResponse([])
    throw new Error(`Unexpected fetch: ${path}`)
  })
  onTestFinished(restore)
  client.setDefaultOptions({ queries: { ...client.getDefaultOptions().queries, retry: false } })
  onTestFinished(() => client.clear())
  const section = (name: string, refreshNonce = 0) => (
    <QueryClientProvider client={client}><GscSection projectName={name} refreshNonce={refreshNonce} /></QueryClientProvider>
  )
  const mounted = render(section('sample'))
  return { client, requests, ...mounted, switchProject: (name: string) => mounted.rerender(section(name)),
    refreshStoredData: (nonce: number) => mounted.rerender(section('sample', nonce)) }
}

/** The setup row that holds the Search Console property, and the picker inside it. */
const PROPERTY = {
  row: () => screen.getByRole('button', { name: /^Property/ }),
  picker: () => screen.getByRole<HTMLSelectElement>('combobox', { name: 'Search Console property' }),
}

test('connected mount reads the stored sitemap list, never Google live', async () => {
  const { requests } = mountSection()
  await screen.findByRole('heading', { name: 'Search performance' })
  expect(requests.filter(path => path.endsWith('/google/properties') || path.endsWith('/google/gsc/sitemaps'))).toEqual([])
  expect(requests.some(path => path.endsWith('/google/gsc/report'))).toBe(false)
  for (const suffix of ['/performance', '/performance/daily', '/inspections', '/coverage', '/projects/sample/sitemaps']) {
    expect(requests.some(path => path.endsWith(suffix))).toBe(true)
  }
  fireEvent.click(await screen.findByRole('tab', { name: 'Sitemaps' }))
  expect(await screen.findByTitle('https://sample.example.com/sitemap.xml')).not.toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Resubmit all' }))
  expect((screen.getByRole('menuitem', { name: /^Resubmit all files/ }) as HTMLButtonElement).disabled).toBe(false)
  expect((screen.getByRole('menuitem', { name: /^Resubmit all sitemaps/ }) as HTMLButtonElement).disabled).toBe(false)
})

test('the last Search Console row remains reachable when just one row spills onto a second page', async () => {
  const rows = Array.from({ length: 11 }, (_, i) => ({
    date: '2026-11-02', query: `roof repair district ${i + 1}`, page: 'https://example.com/guide',
    clicks: 20, impressions: 500, ctr: 0.04, position: 6,
  }))
  const pages: number[][] = []
  mountSection({ performance: query => {
    const offset = Number(query.get('offset'))
    const limit = Number(query.get('limit'))
    pages.push([offset, limit])
    return jsonResponse({ rows: rows.slice(offset, offset + limit), totalMatching: rows.length, truncated: offset + limit < rows.length, latestAvailableDate: '2026-11-02' })
  } })

  fireEvent.click(await screen.findByRole('tab', { name: 'By day 11' }))
  await screen.findByText('roof repair district 10')
  expect(screen.queryByText('roof repair district 11')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  await screen.findByText('roof repair district 11')
  expect(pages).toEqual([[0, 10], [10, 10]])
  expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true)
})

test('an embedded dashboard shows the saved AI report and never asks Google, even with an admin session', async () => {
  window.__CANONRY_CONFIG__ = { embed: { enabled: true } }
  onTestFinished(() => { delete window.__CANONRY_CONFIG__ })
  let synced = false
  const { client, requests } = mountSection({ savedReport: query => synced ? savedAnswer(query) : {} })
  fireEvent.click(await screen.findByRole('tab', { name: 'AI performance' }))
  // An administrator would now see the report live. Nobody else can start such a read.
  await screen.findByRole('heading', { name: 'No AI performance yet' })
  synced = true
  await act(() => invalidateProjectQueryDomain(client, 'google'))
  await screen.findByRole('button', { name: 'Impressions 1,200' })
  expect(screen.queryByRole('button', { name: 'example.com' })).toBeNull()
  expect(choose('Web', 'Discover')).toEqual(['Web', 'Multimodal search', 'Discover'])
  fireEvent.click(screen.getByRole('radio', { name: 'Overall traffic' }))
  expect(choose('Discover', 'Web')).toEqual(['Web', 'Multimodal search', 'Discover'])
  await waitFor(() => expect(client.isFetching()).toBe(0))
  expect(asked(requests)).toEqual([])
})

/** The requests that make the server ask Google. */
const asked = (requests: string[]) => requests.filter(path => path.endsWith('/google/gsc/report') || path.endsWith('/google/properties'))

test('AI performance opens on the saved figures and asks Google for nothing', async () => {
  pinClockIn2026()
  const reads: Record<string, string>[] = []
  const { requests } = mountSection({ savedReport: query => { reads.push(Object.fromEntries(query)); return savedAnswer(query) } })
  await screen.findByRole('heading', { name: 'Search performance' })
  expect(reads).toEqual([])
  fireEvent.click(screen.getByRole('tab', { name: 'AI performance' }))
  await screen.findByRole('button', { name: 'Clicks 48' })
  expect(screen.getByText('example.com · Google Search Console · Nov 1 to Nov 30')).toBeTruthy()
  expect(within(screen.getByRole('group', { name: 'AI share of Web traffic' })).getAllByRole('definition').map(share => share.textContent)).toEqual(['10.0%of 480 clicks', '12.5%of 9,600 impressions'])
  expect(screen.getByRole('link', { name: 'example.com/roofing/' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Refresh report' })).toBeNull()
  const read = { window: '30d', scope: 'generativeAi', type: 'web', dimension: 'page', limit: '500' }
  expect(reads).toEqual([read])

  // The days are in the figures. Countries are a read of their own, which leaves the figures alone.
  fireEvent.click(screen.getByRole('tab', { name: 'Dates' }))
  expect(within(screen.getByRole('table', { name: 'Search Console report' })).getAllByRole('row')).toHaveLength(3)
  expect(reads).toHaveLength(1)
  fireEvent.click(screen.getByRole('tab', { name: 'Countries' }))
  await screen.findByText('usa')
  expect(reads.slice(1)).toEqual([{ ...read, dimension: 'country' }])

  fireEvent.click(screen.getByRole('radio', { name: 'Overall traffic' }))
  fireEvent.click(await screen.findByRole('tab', { name: 'Queries' }))
  await screen.findByText('roof repair')
  expect(screen.getByRole('button', { name: 'Avg position 4.2' })).toBeTruthy()
  expect(reads.at(-1)).toEqual({ ...read, scope: 'overall', dimension: 'query' })
  expect(choose('Last 30 days', 'Since May 18')).toEqual(['Last 7 days', 'Last 30 days', 'Last 90 days', 'Since May 18', 'Other dates'])
  await waitFor(() => expect(reads.at(-1)).toEqual({ ...read, window: 'all', scope: 'overall', dimension: 'query' }))
  chooseDates('Since May 18', { from: '2026-11-05', to: '2026-11-20' })
  await screen.findByText('example.com · Google Search Console · Nov 5 to Nov 20')
  expect(reads.at(-1)).toEqual({ startDate: '2026-11-05', endDate: '2026-11-20', scope: 'overall', type: 'web', dimension: 'query', limit: '500' })
  expect(asked(requests)).toEqual([])
})

test('a period without AI impressions reads zero, and one without days says so', async () => {
  let days = true
  const { requests } = mountSection({ savedReport: query => {
    const saved = savedAnswer(query)
    const none = { clicks: 0, impressions: 0, ctr: 0, position: null }
    return days
      ? { ...saved, rows: [], totalRows: 0, dashboard: { ...saved.dashboard!, totals: none, daily: saved.dashboard!.daily.map(day => ({ ...day, ...none })), clickShare: 0, impressionShare: 0 } }
      : { saved: saved.saved }
  } })
  fireEvent.click(await screen.findByRole('tab', { name: 'AI performance' }))
  expect((await screen.findByRole('button', { name: 'Impressions 0' }) as HTMLButtonElement).disabled).toBe(false)
  expect(within(screen.getByRole('group', { name: 'AI share of Web traffic' })).getAllByRole('definition').map(share => share.textContent)).toEqual(['0%of 480 clicks', '0%of 9,600 impressions'])
  expect(screen.getByText('No results for this breakdown.')).toBeTruthy()
  days = false
  choose('Last 30 days', 'Last 7 days')
  await screen.findByRole('heading', { name: 'No readings in this period' })
  expect(screen.queryByRole('button', { name: /^Impressions/ })).toBeNull()
  // The way back stays reachable.
  expect(screen.getByRole('button', { name: 'Last 7 days' })).toBeTruthy()
  expect(asked(requests)).toEqual([])
})

test('a saved list says which rows and which days it leaves out', async () => {
  pinClockIn2026()
  mountSection({ savedReport: query => ({ ...savedAnswer(query), totalRows: 2340, rowsFrom: query.get('dimension') === 'query' ? '2026-11-25' : '2026-11-01' }) })
  fireEvent.click(await screen.findByRole('tab', { name: 'AI performance' }))
  expect(await screen.findByText('The 1 pages with the most clicks of 2,340. Search and sorting cover these.')).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Overall traffic' }))
  fireEvent.click(await screen.findByRole('tab', { name: 'Queries' }))
  expect(await screen.findByText('The 1 queries with the most clicks of 2,340. Search and sorting cover these. Queries start Nov 25.')).toBeTruthy()
})

test('an administrator reaches Google itself only for what no sync saves', async () => {
  pinClockIn2026()
  const live: Record<string, string>[] = []
  const { requests } = mountSection({
    savedReport: savedAnswer,
    report: query => {
      live.push(Object.fromEntries(query))
      return jsonResponse({
        ...Object.fromEntries(query), siteUrl: 'sc-domain:example.com', limit: 25, offset: 0, nextOffset: null, responseAggregationType: 'byPage',
        rows: [{ key: 'https://example.com/live', clicks: 7, impressions: 70, ctr: 0.1, position: 2 }],
        dashboard: { totals: { clicks: 7, impressions: 70, ctr: 0.1, position: 2 }, daily: [], overall: null, clickShare: null, impressionShare: null },
      })
    },
  })
  fireEvent.click(await screen.findByRole('tab', { name: 'AI performance' }))
  await screen.findByRole('link', { name: 'example.com/roofing/' })
  fireEvent.click(screen.getByRole('radio', { name: 'Overall traffic' }))
  await screen.findByRole('button', { name: 'Clicks 480' })
  expect(live).toEqual([])
  // Google has no AI figures for images, so no sync saves them.
  expect(choose('Web', 'Images')).toEqual(['Web', 'Multimodal search', 'Discover', 'Google News', 'News tab', 'Images', 'Videos'])
  await screen.findByRole('link', { name: 'example.com/live' })
  expect(screen.getByRole('button', { name: 'Refresh report' })).toBeTruthy()
  expect(screen.getByText(/^example\.com · Google Search Console · Live · /)).toBeTruthy()
  choose('Images', 'Web')
  await screen.findByRole('link', { name: 'example.com/roofing/' })
  expect(screen.queryByRole('button', { name: 'Refresh report' })).toBeNull()
  // The saved days start with Google's first AI figures. All traffic goes further back.
  chooseDates('Last 30 days', { from: '2026-04-01', to: '2026-05-31' })
  await screen.findByText('example.com · Google Search Console · Live · Apr 1 to May 31')
  fireEvent.click(screen.getByRole('radio', { name: 'Generative AI' }))
  await screen.findByRole('button', { name: 'Clicks 48' })
  expect(screen.getByRole('button', { name: 'Last 30 days' })).toBeTruthy()
  expect(live.map(({ scope, type, startDate }) => [scope, type, startDate === '2026-04-01'])).toEqual([['overall', 'image', false], ['overall', 'web', true]])
  expect(requests.some(path => path.endsWith('/google/properties'))).toBe(false)
})

test('a failed saved read can be tried again and does not turn to Google', async () => {
  let fail = true
  const { requests } = mountSection({
    savedReport: savedAnswer,
    respond: (path, response) => fail && path.endsWith('/google/gsc/ai-performance') ? jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Temporary read failure' } }, 500) : response,
  })
  fireEvent.click(await screen.findByRole('tab', { name: 'AI performance' }))
  expect(await screen.findByText('Could not load AI performance.')).toBeTruthy()
  fail = false
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await screen.findByRole('button', { name: 'Clicks 48' })
  expect(screen.queryByText('Could not load AI performance.')).toBeNull()
  expect(asked(requests)).toEqual([])
})

test('opening setup loads properties once and reopening uses the minute cache', async () => {
  const { requests } = mountSection()
  await screen.findByRole('heading', { name: 'Search performance' })
  fireEvent.click(PROPERTY.row())
  await waitFor(() => expect(PROPERTY.picker().value).toBe('sc-domain:example.com'))
  fireEvent.click(PROPERTY.row())
  fireEvent.click(PROPERTY.row())
  await waitFor(() => expect((screen.getByRole('button', { name: 'Refresh properties' }) as HTMLButtonElement).disabled).toBe(false))
  expect(requests.filter(path => path.endsWith('/google/properties'))).toHaveLength(1)
})

test('a missing website requires an explicit choice before replacing saved history', async () => {
  const replacementSitemaps = Promise.withResolvers<void>()
  let siteChanged = false
  onTestFinished(() => { replacementSitemaps.resolve() })
  mountSection({
    propertyId: 'sc-domain:previous.example', client: createQueryClient(),
    respond: async (path, response) => {
      if (!siteChanged || !path.endsWith('/sitemaps')) return response
      await replacementSitemaps.promise
      return jsonResponse({ site: { scannedAt: null, runId: null, sitemaps: [] }, google: null, bing: null })
    },
  })
  await screen.findByRole('heading', { name: 'Search performance' })
  fireEvent.click(await screen.findByRole('tab', { name: 'Sitemaps' }))
  expect(await screen.findByTitle('https://sample.example.com/sitemap.xml')).toBeTruthy()
  fireEvent.click(PROPERTY.row())
  const picker = PROPERTY.picker()
  await within(picker).findByRole('option', { name: /sc-domain:example.com/ })
  const save = screen.getByRole('button', { name: 'Save property' }) as HTMLButtonElement
  expect(save.disabled).toBe(true)
  fireEvent.change(picker, { target: { value: 'sc-domain:example.com' } })
  expect(save.disabled).toBe(false)
  fireEvent.click(screen.getByRole('tab', { name: 'Performance' }))
  expect(screen.getByText('previous site query')).toBeTruthy()
  siteChanged = true
  fireEvent.click(save)
  await screen.findByText('No rows in this period.')
  expect(screen.queryByText('previous site query')).toBeNull()
  fireEvent.click(await screen.findByRole('tab', { name: 'Sitemaps' }))
  expect(screen.queryByTitle('https://sample.example.com/sitemap.xml')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Resubmit all' })).toBeNull()
  await act(async () => { replacementSitemaps.resolve() })
  await screen.findByRole('heading', { name: 'No sitemap list yet' })
})

test('a failed website refresh cannot submit a previously selected site', async () => {
  let fail = false
  const { requests } = mountSection({
    propertyId: 'sc-domain:previous.example',
    respond: (path, response) => fail && path.endsWith('/google/properties')
      ? jsonResponse({ error: { code: 'PROVIDER_ERROR', message: 'Property list unavailable' } }, 502)
      : response,
  })
  fireEvent.click(await screen.findByRole('button', { name: /^Property/ }))
  const picker = PROPERTY.picker()
  await within(picker).findByRole('option', { name: /sc-domain:example.com/ })
  const save = screen.getByRole('button', { name: 'Save property' }) as HTMLButtonElement
  fireEvent.change(picker, { target: { value: 'sc-domain:example.com' } })
  expect(save.disabled).toBe(false)
  fail = true
  fireEvent.click(screen.getByRole('button', { name: 'Refresh properties' }))
  await within(picker).findByRole('option', { name: 'No properties available' })
  expect(save.disabled).toBe(true)
  fireEvent.click(save)
  expect(requests.filter(path => path.endsWith('/connections/gsc/property'))).toHaveLength(0)
  expect(screen.getByText('previous site query')).toBeTruthy()
})

test('late connection and performance reads cannot restore a shared site after another project changes it', async () => {
  const delayed = Promise.withResolvers<void>()
  const { requests, switchProject, client } = mountSection({
    propertyId: 'sc-domain:previous.example', client: createQueryClient(),
    respond: async (path, response) => {
      if (path.startsWith('/api/v1/projects/sample/')) await delayed.promise
      return response
    },
  })
  const sampleReads = (suffix: string) => requests.filter(path => path === `/api/v1/projects/sample/google/${suffix}`)
  await waitFor(() => {
    expect(sampleReads('connections')).toHaveLength(1)
    expect(sampleReads('gsc/performance')).toHaveLength(1)
  })
  switchProject('second-sample')
  fireEvent.click(await screen.findByRole('button', { name: /^Property/ }))
  const picker = PROPERTY.picker()
  await within(picker).findByRole('option', { name: /sc-domain:example.com/ })
  fireEvent.change(picker, { target: { value: 'sc-domain:example.com' } })
  fireEvent.click(screen.getByRole('button', { name: 'Save property' }))
  await screen.findByText('No rows in this period.')
  delayed.resolve()
  await waitFor(() => expect(client.isFetching()).toBe(0))
  switchProject('sample')
  await screen.findByRole('heading', { name: 'Search performance' })
  expect(screen.queryByText('previous site query')).toBeNull()
  fireEvent.click(PROPERTY.row())
  const refreshed = PROPERTY.picker()
  await within(refreshed).findByRole('option', { name: /sc-domain:example.com/ })
  expect(refreshed.value).toBe('sc-domain:example.com')
})

test('a connection awaiting its property asks for it first, and never offers a social account as the website', async () => {
  const { requests } = mountSection({ propertyId: null })
  await screen.findByRole('heading', { name: 'Choose your Google Search Console property' })
  fireEvent.click(await screen.findByRole('button', { name: 'Choose property' }))
  const picker = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Search Console property' })
  expect(picker.value).toBe('sc-domain:example.com')
  expect(Array.from(picker.options, option => option.value)).toEqual(['', 'sc-domain:example.com'])
  expect(requests.filter(path => path.endsWith('/google/properties'))).toHaveLength(1)
  expect(requests.filter(path => path.endsWith('/google/gsc/sitemaps'))).toHaveLength(0)
  // The same choice does not stand under Setup a second time.
  expect(screen.queryByRole('button', { name: /^Property/ })).toBeNull()
  expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy()
})

test('a platform dashboard works without a website and never becomes the synced site', async () => {
  pinClockIn2026()
  const queryLog: URLSearchParams[] = []
  const { requests, switchProject } = mountSection({ propertyId: null, report: query => {
    queryLog.push(query)
    return jsonResponse({
      ...Object.fromEntries(query), siteUrl: profile, limit: 25, offset: 0, nextOffset: null, responseAggregationType: 'byPage',
      rows: [{ key: 'https://youtube.com/watch?v=abcd', clicks: 42, impressions: 1250, ctr: 0.0336, position: null }],
      dashboard: { daily: [], totals: { clicks: 57, impressions: 1500, ctr: 0.038, position: null }, overall: null, clickShare: null, impressionShare: null },
    })
  } })
  fireEvent.click(await screen.findByRole('tab', { name: 'AI performance' }))
  expect(await screen.findByRole('heading', { name: 'Choose a property' })).toBeTruthy()
  choose('Web', 'Multimodal search')
  chooseDates('Last 30 days', { from: '2026-11-01', to: '2026-11-30' })
  expect(screen.getByRole('button', { name: 'Nov 1 to Nov 30' })).toBeTruthy()
  expect(queryLog).toHaveLength(0)
  expect(choose('Choose a property', 'YouTube · @sample')).toEqual(['YouTube · @sample'])
  const table = await screen.findByRole('table', { name: 'Live Search Console report' })
  expect(queryLog.map(query => Object.fromEntries(query))).toEqual([{
    siteUrl: profile, scope: 'generativeAi', type: 'webMultimodal', dimension: 'page', view: 'dashboard',
    startDate: '2026-11-01', endDate: '2026-11-30', limit: '25', offset: '0',
  }])
  expect(screen.queryByRole('tab', { name: 'Queries' })).toBeNull()
  expect(within(table).getAllByRole('cell').map(cell => cell.textContent)).toEqual(['youtube.com/watch?v=abcd', '42', '1,250', '3.4%'])
  expect(requests.some(path => path.endsWith('/connections/gsc/property'))).toBe(false)
  switchProject('second-sample')
  await screen.findByRole('tab', { name: 'AI performance' })
  expect(screen.queryByText('3.4%')).toBeNull()
  expect(screen.queryByText('YouTube · @sample')).toBeNull()
})

test('dashboard figures stay tied to the whole website window while exploring pages and comparing a profile', async () => {
  const reads: URLSearchParams[] = []
  const { requests } = mountSection({ report: query => {
    reads.push(query)
    const more = query.get('offset') === '25'
    const compare = query.get('siteUrl') === profile
    return jsonResponse({
      ...Object.fromEntries(query), siteUrl: compare ? profile : 'sc-domain:example.com',
      limit: compare ? 1 : 25, offset: more ? 25 : 0, nextOffset: more || compare ? null : 25,
      rows: compare ? [{ key: null, clicks: 19, impressions: 170, ctr: 0.11176, position: null }] :
        [{ key: more ? 'https://example.com/boots' : 'https://example.com/hiking', clicks: 3, impressions: 80, ctr: 0.0375, position: null }],
      ...(!query.has('view') ? {} : { dashboard: {
        totals: { clicks: 69, impressions: 500, ctr: 0.138, position: null },
        daily: [
          { date: query.get('startDate'), clicks: 29, impressions: 100, ctr: 0.29, position: null },
          { date: query.get('endDate'), clicks: 40, impressions: 400, ctr: 0.1, position: null },
        ],
        overall: { clicks: 300, impressions: 4000, ctr: 0.075, position: 6 },
        clickShare: 0.23, impressionShare: 0.125,
      } }),
    })
  } })
  fireEvent.click(await screen.findByRole('tab', { name: 'AI performance' }))
  const clicks = await screen.findByRole('button', { name: 'Clicks 69' })
  expect(screen.getByText('23.0%')).toBeTruthy()
  expect(screen.getByText('12.5%')).toBeTruthy()
  expect(screen.queryByText('Avg position')).toBeNull()
  // One figure at a time, so the chart keeps one scale.
  expect(clicks.getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('button', { name: 'Impressions 500' }).getAttribute('aria-pressed')).toBe('false')
  fireEvent.click(clicks)
  fireEvent.click(screen.getByRole('button', { name: 'Impressions 500' }))
  expect(clicks.getAttribute('aria-pressed')).toBe('false')
  expect(screen.getByRole('button', { name: 'Impressions 500' }).getAttribute('aria-pressed')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'Load more from Google' }))
  await screen.findByTitle('https://example.com/boots')
  expect(screen.getByRole('button', { name: 'Click rate 13.8%' })).toBeTruthy()
  fireEvent.click(screen.getByRole('tab', { name: 'Dates' }))
  expect(screen.getByText('29.0%')).toBeTruthy()
  // Google's list of accounts is read when its menu opens, and brings the comparison with it.
  expect(screen.queryByRole('tab', { name: 'Compare properties' })).toBeNull()
  expect(requests.some(path => path.endsWith('/google/properties'))).toBe(false)
  choose('example.com', 'example.com')
  fireEvent.click(await screen.findByRole('tab', { name: 'Compare properties' }))
  expect(reads.map(query => [query.get('view'), query.get('offset')])).toEqual([['dashboard', '0'], [null, '25']])
  fireEvent.click(screen.getByRole('button', { name: 'Compare YouTube · @sample' }))
  const comparison = screen.getByRole('table', { name: 'Property comparison' })
  await within(comparison).findByText('11.2%')
  expect(within(comparison).getByText('13.8%')).toBeTruthy()
  expect(Object.fromEntries(reads[2]!)).toMatchObject({
    dimension: 'total', siteUrl: profile, startDate: reads[0]!.get('startDate'), endDate: reads[0]!.get('endDate'),
    scope: 'generativeAi', type: 'web',
  })
  fireEvent.click(screen.getByRole('tab', { name: 'Pages' }))
  fireEvent.click(screen.getByRole('tab', { name: 'Compare properties' }))
  expect(within(screen.getByRole('table', { name: 'Property comparison' })).getByText('11.2%')).toBeTruthy()
  expect(reads).toHaveLength(3)
  fireEvent.click(screen.getByRole('tab', { name: 'Countries' }))
  await waitFor(() => expect(reads.at(-1)?.get('dimension')).toBe('country'))
  choose('Last 30 days', 'Last 7 days')
  await screen.findByRole('button', { name: 'Clicks 69' })
  expect(screen.getByRole('tab', { name: 'Countries' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getByRole('button', { name: 'Clicks 69' }).getAttribute('aria-pressed')).toBe('false')
  expect(reads.slice(4).map(query => [query.get('dimension'), query.get('view'), query.get('offset')])).toEqual([['page', 'dashboard', '0'], ['country', null, '0']])
  expect(new Set(reads.slice(4).map(query => query.get('startDate')))).not.toContain(reads[0]!.get('startDate'))
  expect(requests.some(path => path.endsWith('/connections/gsc/property'))).toBe(false)
})

test('offline report attempts fail in place and do not spend when the project has closed', async () => {
  const report = vi.fn(() => { throw new TypeError('Browser offline') })
  const { client, unmount } = mountSection({ report })
  fireEvent.click(await screen.findByRole('tab', { name: 'AI performance' }))
  const retry = await screen.findByRole('button', { name: 'Try again', exact: true })
  expect(report).toHaveBeenCalledTimes(1)
  onTestFinished(() => onlineManager.setOnline(true))
  onlineManager.setOnline(false)
  fireEvent.click(retry)
  await waitFor(() => expect(client.isFetching()).toBe(0))
  expect(screen.getByRole('button', { name: 'Try again', exact: true })).toBeTruthy()
  expect(report).toHaveBeenCalledTimes(2)
  unmount()
  await act(async () => {
    onlineManager.setOnline(true)
    await client.resumePausedMutations()
  })
  expect(report).toHaveBeenCalledTimes(2)
})

test('a stored refresh preserves the live report until a grant changes or disconnects', async () => {
  const pending = Promise.withResolvers<void>()
  onTestFinished(() => { pending.resolve() })
  const connectionState: { updatedAt: string; grantId?: string; result: 'connected' | 'failed' | 'disconnected' } = {
    updatedAt: '2026-10-01T00:00:00.000Z', result: 'connected',
  }
  const report = vi.fn((query: URLSearchParams) => jsonResponse({
    ...Object.fromEntries(query), siteUrl: query.get('siteUrl') ?? 'sc-domain:example.com', limit: 25, offset: 0, nextOffset: null,
    rows: [{ key: 'https://www.youtube.com/watch?v=grant-example', clicks: 73, impressions: 1000, ctr: 0.073, position: null }],
    dashboard: { totals: { clicks: 73, impressions: 1000, ctr: 0.073, position: null }, daily: [], overall: null, clickShare: null, impressionShare: null },
  }))
  const { client, requests, refreshStoredData } = mountSection({
    report,
    respond: async (path, response) => {
      if (!path.endsWith('/google/connections')) return response
      if (connectionState.result === 'failed') return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Temporary connection read failure' } }, 502)
      if (connectionState.result === 'disconnected') return jsonResponse([])
      const [connection] = await response.json()
      const { updatedAt, grantId } = connectionState
      if (updatedAt !== '2026-10-01T00:00:00.000Z') await pending.promise
      return jsonResponse([{ ...connection, updatedAt, grantId }])
    },
  })
  fireEvent.click(await screen.findByRole('tab', { name: 'AI performance' }))
  fireEvent.click(await screen.findByRole('button', { name: 'example.com' }))
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'YouTube · @sample' }))
  await screen.findByRole('link', { name: 'www.youtube.com/watch?v=grant-example' })
  choose('Last 30 days', 'Last 7 days')
  await screen.findByRole('link', { name: 'www.youtube.com/watch?v=grant-example' })
  fireEvent.click(screen.getByRole('tab', { name: 'Total' }))
  const liveRequestCount = report.mock.calls.length
  const assertSelectedReport = () => {
    expect(screen.getByRole('tab', { name: 'AI performance', selected: true })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'YouTube · @sample' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Last 7 days' })).toBeTruthy()
    expect(screen.getByRole('tab', { name: 'Total', selected: true })).toBeTruthy()
    expect(within(screen.getByRole('table', { name: 'Live Search Console report' })).getByText('73')).toBeTruthy()
  }

  connectionState.updatedAt = '2026-10-02T00:00:00.000Z'
  await invalidateProjectQueryDomain(client, 'google')
  refreshStoredData(1)
  await waitFor(() => expect(requests.filter(path => path.endsWith('/google/connections'))).toHaveLength(2))
  assertSelectedReport()
  await act(async () => { pending.resolve() })
  await waitFor(() => expect(client.isFetching()).toBe(0))
  assertSelectedReport()
  expect(report).toHaveBeenCalledTimes(liveRequestCount)

  connectionState.result = 'failed'
  await invalidateProjectQueryDomain(client, 'google')
  refreshStoredData(2)
  await waitFor(() => expect(requests.filter(path => path.endsWith('/google/connections'))).toHaveLength(3))
  await waitFor(() => expect(client.isFetching()).toBe(0))
  assertSelectedReport()

  connectionState.result = 'connected'
  connectionState.grantId = '917b2797-9901-46a8-a8c6-db9731104b51'
  refreshStoredData(3)
  await screen.findByRole('tab', { name: 'Performance', selected: true })
  expect(screen.queryByRole('table', { name: 'Live Search Console report' })).toBeNull()
  expect(report).toHaveBeenCalledTimes(liveRequestCount)

  fireEvent.click(screen.getByRole('tab', { name: 'AI performance' }))
  await screen.findByRole('table', { name: 'Live Search Console report' })
  connectionState.result = 'disconnected'
  refreshStoredData(4)
  await screen.findByRole('heading', { name: 'Google Search Console is not connected' })
  expect(screen.queryByRole('tab', { name: 'AI performance' })).toBeNull()
})

test.each([
  { reason: 'a disconnect', read: () => jsonResponse([]), panel: 'Searches, clicks and indexed pages.' },
  { reason: 'an access refusal', read: () => jsonResponse({ error: { code: 'FORBIDDEN', message: 'Access ended' } }, 403), panel: 'Could not load Google connections.' },
])('an older refresh cannot restore Search Console after $reason', async ({ read, panel }) => {
  const earlierSettings = Promise.withResolvers<void>()
  onTestFinished(() => { earlierSettings.resolve() })
  let delaySettings = false
  let lostAccess = false
  let pendingSettings = false
  const { client, requests, refreshStoredData } = mountSection({
    respond: async (path, response) => {
      if (path === '/api/v1/settings' && delaySettings) {
        pendingSettings = true
        await earlierSettings.promise
      }
      if (path.endsWith('/google/connections') && lostAccess) return read()
      return response
    },
  })
  await screen.findByRole('tab', { name: 'AI performance' })

  delaySettings = true
  refreshStoredData(1)
  await waitFor(() => {
    expect(pendingSettings).toBe(true)
    expect(requests.filter(path => path.endsWith('/google/connections'))).toHaveLength(2)
    expect(client.isFetching()).toBe(0)
  })

  delaySettings = false
  lostAccess = true
  refreshStoredData(2)
  await screen.findByRole('heading', { name: 'Google Search Console is not connected' })
  expect(screen.queryByRole('tab', { name: 'AI performance' })).toBeNull()
  // The way to connect below agrees, instead of showing the property the page read before.
  expect(await screen.findByText(panel)).toBeTruthy()

  await act(async () => { earlierSettings.resolve() })
  expect(screen.queryByRole('tab', { name: 'AI performance' })).toBeNull()
  expect(screen.getByRole('heading', { name: 'Google Search Console is not connected' })).toBeTruthy()
})

test('preset windows track Pacific midnight on open and refresh while custom dates stay fixed', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-09T07:59:00Z') })
  onTestFinished(() => vi.useRealTimers())
  const ranges: string[][] = []
  mountSection({ report: query => {
    ranges.push([query.get('startDate')!, query.get('endDate')!])
    return jsonResponse({ ...Object.fromEntries(query), siteUrl: 'sc-domain:example.com', rows: [], nextOffset: null,
      dashboard: { totals: null, daily: [], clickShare: null, impressionShare: null, overall: null } })
  } })
  const tab = await screen.findByRole('tab', { name: 'AI performance' })
  vi.setSystemTime(new Date('2026-12-09T08:01:00Z'))
  fireEvent.click(tab)
  const loaded = () => screen.findByText('No results for this breakdown.')
  await loaded()
  vi.setSystemTime(new Date('2026-12-10T08:01:00Z'))
  fireEvent.click(screen.getByRole('button', { name: 'Refresh report' }))
  await loaded()
  // One of the two days is enough: the other keeps the day the preset had.
  chooseDates('Last 30 days', { from: '2026-11-01', to: '2026-12-07' })
  await loaded()
  vi.setSystemTime(new Date('2026-12-11T08:01:00Z'))
  fireEvent.click(screen.getByRole('button', { name: 'Refresh report' }))
  await loaded()
  expect(ranges).toEqual([
    ['2026-11-07', '2026-12-06'], ['2026-11-08', '2026-12-07'],
    ['2026-11-01', '2026-12-07'], ['2026-11-01', '2026-12-07'],
  ])
})

test('a late AI response cannot replace overall results after changing scope', async () => {
  const pending = Promise.withResolvers<Response>()
  const report = vi.fn((query: URLSearchParams) => query.get('scope') === 'generativeAi' ? pending.promise : jsonResponse({
    ...Object.fromEntries(query), siteUrl: 'sc-domain:example.com', limit: 25, offset: 0, nextOffset: null,
    rows: [{ key: 'https://example.com/overall', clicks: 250, impressions: 2500, ctr: 0.1, position: 4.65 }],
    dashboard: {
      totals: null, overall: null, clickShare: null, impressionShare: null,
      daily: [
        { date: query.get('startDate'), clicks: 150, impressions: 1500, ctr: 0.1, position: 6 },
        { date: query.get('endDate'), clicks: 100, impressions: 1000, ctr: 0.1, position: 4 },
      ],
    },
  }))
  const { client } = mountSection({ report })
  fireEvent.click(await screen.findByRole('tab', { name: 'AI performance' }))
  await waitFor(() => expect(report).toHaveBeenCalledTimes(1))
  expect(report.mock.calls[0][0].has('siteUrl')).toBe(false)
  fireEvent.click(screen.getByRole('radio', { name: 'Overall traffic' }))
  await screen.findByTitle('https://example.com/overall')
  await act(async () => {
    pending.resolve(jsonResponse({ siteUrl: 'sc-domain:example.com', scope: 'generativeAi', type: 'web', dimension: 'page',
      startDate: '2026-11-01', endDate: '2026-11-30', limit: 25, offset: 0, nextOffset: null, responseAggregationType: 'byPage',
      rows: [{ key: 'https://example.com/ai', clicks: 125, impressions: 1000, ctr: 0.125, position: null }] }))
    await pending.promise
  })
  await waitFor(() => expect(client.isFetching()).toBe(0))
  expect(screen.queryByTitle('https://example.com/ai')).toBeNull()
  expect(screen.getByTitle('https://example.com/overall')).toBeTruthy()
  expect(screen.getByRole('tab', { name: 'Queries' })).toBeTruthy()
  // The daily series can exist even when Google omits the period aggregate.
  const position = screen.getByRole('button', { name: 'Avg position Not recorded' })
  fireEvent.click(position)
  expect(position.getAttribute('aria-pressed')).toBe('true')
})

test('an empty stored list reads as none, and an unread one says when it arrives', async () => {
  mountSection({ sitemapList: 'empty' })
  fireEvent.click(await screen.findByRole('tab', { name: 'Sitemaps' }))
  expect(await screen.findByText('Google lists no sitemaps for this site, and Canonry found none to add.')).not.toBeNull()
  expect(screen.queryByRole('button', { name: 'Resubmit all' })).toBeNull()
  cleanup()
  mountSection({ sitemapList: 'unread' })
  fireEvent.click(await screen.findByRole('tab', { name: 'Sitemaps' }))
  expect(await screen.findByRole('heading', { name: 'No sitemap list yet' })).not.toBeNull()
  expect(screen.getByText(/^Google's list arrives with the next Google sync\./)).not.toBeNull()
})

test('a saved failed sync remains visible without testing Google access on mount', async () => {
  const { requests } = mountSection({ failedSync: true })
  await screen.findByText(/Saved authorization failure/)
  expect(requests.filter(path => path.endsWith('/google/properties') || path.endsWith('/google/gsc/sitemaps'))).toEqual([])
})

test('switching projects reads the other project\'s stored list', async () => {
  const { requests, switchProject } = mountSection()
  fireEvent.click(await screen.findByRole('tab', { name: 'Sitemaps' }))
  expect(await screen.findByTitle('https://sample.example.com/sitemap.xml')).not.toBeNull()
  switchProject('second-sample')
  fireEvent.click(await screen.findByRole('tab', { name: 'Sitemaps' }))
  expect(await screen.findByTitle('https://second-sample.example.com/sitemap.xml')).not.toBeNull()
  expect(screen.queryByTitle('https://sample.example.com/sitemap.xml')).toBeNull()
  expect(requests.filter(path => path.endsWith('/sitemaps'))).toEqual(['/api/v1/projects/sample/sitemaps', '/api/v1/projects/second-sample/sitemaps'])
})
