import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import type { GscQueryTotalsDto, GscTopPageRow } from '@canonry/canonry-contracts'

// Recharts is stubbed out: this suite is about the metric selector and the
// values on the tiles, which are the parts a person actually operates. The
// chart's own rendering is Recharts' problem.
vi.mock('recharts', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  return {
    ResponsiveContainer: passthrough,
    ComposedChart: ({ children, data, onClick }: {
      children?: React.ReactNode
      data: { date: string }[]
      onClick?: (state: { activeLabel: string }) => void
    }) => <div>
      {children}
      {onClick && data.map(({ date }) => (
        <button key={date} type="button" onClick={() => onClick({ activeLabel: date })}>Chart day {date}</button>
      ))}
    </div>,
    Line: () => null,
    ReferenceLine: () => null,
    XAxis: () => null,
    // Each drawn scale is marked, so a test can count them: two figures on two scales is the bug.
    YAxis: ({ yAxisId, hide }: { yAxisId?: string; hide?: boolean }) => hide ? null : <span data-y-scale={yAxisId} />,
    Tooltip: () => null,
    CartesianGrid: () => null,
  }
})

import { GscSection } from '../src/components/project/GscSection.js'
import { pinClockIn2026 } from './date-display.js'
import { choose, chooseDates } from './menu.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

afterEach(() => {
  cleanup()
})

/**
 * Four days of property-level data with the same disagreement in magnitude the
 * real dashboard hit: a handful of clicks against four figures of impressions.
 * Clicks climb 5 -> 20 (+5/day), impressions fall 1000 -> 400, position
 * improves 12 -> 9.
 */
const DAILY = [
  { date: '2026-07-01', clicks: 5, impressions: 1000, ctr: 0.005, position: 12 },
  { date: '2026-07-02', clicks: 10, impressions: 800, ctr: 0.0125, position: 11 },
  { date: '2026-07-03', clicks: 15, impressions: 600, ctr: 0.025, position: 10 },
  { date: '2026-07-04', clicks: 20, impressions: 400, ctr: 0.05, position: 9 },
]

function performanceDaily(overrides: Record<string, unknown> = {}) {
  return {
    totals: { clicks: 50, impressions: 2800, ctr: 50 / 2800, position: 10.5, positionDays: 4, days: 4 },
    daily: DAILY,
    trends: {
      clicks: { slope: 5, intercept: 5, r2: 1, start: 5, end: 20, n: 4, startIndex: 0, endIndex: 3 },
      impressions: { slope: -200, intercept: 1000, r2: 1, start: 1000, end: 400, n: 4, startIndex: 0, endIndex: 3 },
      ctr: { slope: 0.015, intercept: 0.0025, r2: 0.97, start: 0.0025, end: 0.0475, n: 4, startIndex: 0, endIndex: 3 },
      position: { slope: -1, intercept: 12, r2: 1, start: 12, end: 9, n: 4, startIndex: 0, endIndex: 3 },
    },
    // Derived from DAILY: prior = 07-01..07-02, trailing = 07-03..07-04.
    // clicks 15 -> 35 (+133.3%), impressions 1800 -> 1000 (-44.4%),
    // ctr 15/1800 -> 35/1000 (+320.0%), position 11.556 -> 9.6 (-16.9%, BETTER).
    periodComparison: {
      days: 2,
      comparable: true,
      prior: {
        startDate: '2026-07-01', endDate: '2026-07-02',
        clicks: 15, impressions: 1800, ctr: 15 / 1800,
        position: (12 * 1000 + 11 * 800) / 1800, source: 'property-daily' as const,
      },
      trailing: {
        startDate: '2026-07-03', endDate: '2026-07-04',
        clicks: 35, impressions: 1000, ctr: 35 / 1000,
        position: (10 * 600 + 9 * 400) / 1000, source: 'property-daily' as const,
      },
      change: {
        clicks: 35 / 15 - 1,
        impressions: 1000 / 1800 - 1,
        ctr: (35 / 1000) / (15 / 1800) - 1,
        position: ((10 * 600 + 9 * 400) / 1000) / ((12 * 1000 + 11 * 800) / 1800) - 1,
      },
      // The same movement in each metric's own unit: CTR +2.7 points,
      // position 2.0 places better.
      difference: {
        clicks: 20,
        impressions: -800,
        ctr: 35 / 1000 - 15 / 1800,
        position: (10 * 600 + 9 * 400) / 1000 - (12 * 1000 + 11 * 800) / 1800,
      },
    },
    ...overrides,
  }
}

/** Stored Google coverage over the same days: indexed pages rose 40 -> 44. */
const COVERAGE_TREND = {
  project: 'test-project',
  surface: 'index-coverage',
  window: '30d',
  startDate: '2026-06-05',
  endDate: '2026-07-04',
  groups: [{
    key: 'google',
    label: 'Google',
    figures: [
      {
        key: 'indexed', label: 'Indexed', unit: 'count', better: 'higher', value: 44, asOf: '2026-07-04',
        change: { difference: 4, ratio: 0.1, tone: 'better', basis: { type: 'first-in-window', date: '2026-07-01' } },
        series: [{ date: '2026-07-01', value: 40 }, { date: '2026-07-02', value: 41 }, { date: '2026-07-04', value: 44 }],
        recordedFrom: '2026-07-01',
      },
      {
        key: 'not-indexed', label: 'Not indexed', unit: 'count', better: 'lower', value: 2, asOf: '2026-07-04',
        change: null, series: [{ date: '2026-07-04', value: 2 }], recordedFrom: '2026-07-04',
      },
    ],
  }],
}

function renderSection(
  daily: Record<string, unknown> = performanceDaily(),
  opts: {
    trends?: (query: URLSearchParams) => Response | Promise<Response>
    onRows?: (query: URLSearchParams) => void
    queries?: Partial<GscQueryTotalsDto>
    pages?: GscTopPageRow[]
    onPairs?: (query: URLSearchParams) => unknown
  } = {},
) {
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
        updatedAt: '2026-07-04T00:00:00.000Z',
      }])
    }
    if (path.includes('/google/properties')) {
      return jsonResponse({ sites: [{ siteUrl: 'sc-domain:example.com', permissionLevel: 'siteOwner' }] })
    }
    if (path.includes('/google/gsc/performance/daily')) return jsonResponse(daily)
    if (path.includes('/google/gsc/performance')) {
      opts.onRows?.(new URLSearchParams(path.split('?')[1] ?? ''))
      return jsonResponse({ rows: [], totalMatching: 0, truncated: false, latestAvailableDate: '2026-07-04' })
    }
    if (opts.onPairs && path.includes('/google/gsc/query-pages')) return jsonResponse(opts.onPairs(new URLSearchParams(path.split('?')[1] ?? '')))
    if (path.includes('/google/gsc/query-totals')) {
      const rows = opts.queries?.rows ?? []
      return jsonResponse({ rows, totalMatching: rows.length, truncated: false, window: { startDate: null, endDate: null, earliestDataDate: '2026-07-01' }, ...opts.queries })
    }
    if (path.includes('/google/gsc/top-pages')) return jsonResponse({ rows: opts.pages ?? [], totals: null, totalsSource: 'property-daily', rankedFrom: null, rankedThrough: null })
    if (path.endsWith('/test-project/sitemaps')) return jsonResponse({ site: { scannedAt: null, runId: null, sitemaps: [] }, google: null, bing: null })
    if (path.includes('/google/gsc/inspections')) return jsonResponse([])
    if (path.includes('/google/gsc/deindexed')) return jsonResponse([])
    if (path.includes('/google/gsc/coverage/history')) return jsonResponse([])
    if (path.includes('/google/gsc/coverage')) return jsonResponse(null)
    if (path.split('?')[0]?.endsWith('/trends')) {
      return opts.trends ? opts.trends(new URLSearchParams(path.split('?')[1] ?? '')) : jsonResponse(COVERAGE_TREND)
    }
    throw new Error(`Unexpected fetch: ${path}`)
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <GscSection projectName="test-project" refreshNonce={0} />
    </QueryClientProvider>,
  )
}

/** The help beside the figures, whose name is its whole text. */
const COMPARISON_HELP = /^Tile percentages compare/

function tile(label: string): HTMLButtonElement {
  return screen.getByRole('button', { name: new RegExp(`^${label}`) }) as HTMLButtonElement
}

test('Search Console tiles report totals, selected metrics and prior-period changes', async () => {
  renderSection()

  const clicks = await waitFor(() => tile('Clicks'))
  const impressions = tile('Impressions')
  const position = tile('Avg position')
  const ctr = tile('Click rate')
  expect(clicks.getAttribute('aria-pressed')).toBe('true')
  // Clicks chart alone until another figure is chosen.
  expect(impressions.getAttribute('aria-pressed')).toBe('false')
  expect(ctr.getAttribute('aria-pressed')).toBe('false')
  expect(position.getAttribute('aria-pressed')).toBe('false')

  // Window totals, formatted per metric.
  expect(clicks.textContent).toContain('50')
  expect(impressions.textContent).toContain('2,800')
  expect(ctr.textContent).toContain('1.8%')
  expect(position.textContent).toContain('10.5')

  // The group names the comparison once; every figure's spoken change carries it.
  expect(screen.getByText('vs prior 2 days')).not.toBeNull()
  // Clicks and impressions move as a percentage of real recorded totals;
  // nothing is read off the fitted line.
  expect(clicks.getAttribute('aria-label')).toBe('Clicks 50, up 133.3% vs prior 2 days, an improvement')
  expect(impressions.getAttribute('aria-label')).toBe('Impressions 2,800, down 44.4% vs prior 2 days, a decline')
  // A rate moves in points and a rank in places: a ratio of either says little.
  expect(ctr.getAttribute('aria-label')).toBe('Click rate 1.8%, up 2.7 pts vs prior 2 days, an improvement')
  // Position FALLING is good news, the case a naive arrow gets backwards: the
  // arrow follows the number down, and the words and colour call it better.
  expect(position.getAttribute('aria-label')).toBe('Avg position 10.5, down 2.0 vs prior 2 days, an improvement')
  expect(within(position).getByText('2.0').closest('.delta')!.className).toContain('text-positive')
})

test('renders a flat period as no change, and a zero baseline as new rather than a percentage', async () => {
  renderSection(performanceDaily({
    periodComparison: {
      days: 2,
      comparable: true,
      prior: {
        startDate: '2026-07-01', endDate: '2026-07-02',
        clicks: 10, impressions: 0, ctr: null, position: 12, source: 'property-daily' as const,
      },
      trailing: {
        startDate: '2026-07-03', endDate: '2026-07-04',
        clicks: 10, impressions: 500, ctr: 0.02, position: 12, source: 'property-daily' as const,
      },
      // Impressions grew from nothing: an infinite increase, so no percentage.
      change: { clicks: 0, impressions: null, ctr: null, position: 0 },
    },
  }))

  await waitFor(() => expect(tile('Clicks')).not.toBeNull())
  expect(tile('Clicks').textContent).toContain('No change')
  expect(tile('Clicks').getAttribute('aria-label')).toBe('Clicks 50, no change vs prior 2 days')
  // Growth from zero is named, not silently blanked and not faked as +100%.
  expect(tile('Impressions').textContent).toContain('New in the last 2 days')
  // CTR was never measurable in the prior period (no impressions to divide by).
  expect(tile('Click rate').textContent).toContain('No prior 2 days to compare')
  expect(tile('Impressions').textContent).not.toMatch(/Infinity|NaN/)
  expect(tile('Click rate').textContent).not.toMatch(/Infinity|NaN/)
})

test('distinguishes a missing trailing metric from a missing prior baseline', async () => {
  renderSection(performanceDaily({
    periodComparison: {
      days: 2,
      comparable: true,
      prior: {
        startDate: '2026-07-01', endDate: '2026-07-02',
        clicks: 10, impressions: 100, ctr: 0.1, position: 12, source: 'property-daily' as const,
      },
      trailing: {
        startDate: '2026-07-03', endDate: '2026-07-04',
        clicks: 0, impressions: 0, ctr: null, position: null, source: 'empty' as const,
      },
      change: { clicks: -1, impressions: -1, ctr: null, position: null },
    },
  }))

  await waitFor(() => expect(tile('Click rate')).not.toBeNull())
  expect(tile('Click rate').textContent).toContain('No value in the last 2 days')
  expect(tile('Avg position').textContent).toContain('No value in the last 2 days')
  expect(tile('Click rate').textContent).not.toContain('No prior')
})

test('says so plainly when the server predates the comparison field', async () => {
  renderSection(performanceDaily({ periodComparison: undefined }))
  await waitFor(() => expect(tile('Clicks')).not.toBeNull())
  // A server older than the field must degrade to a stated absence, never to
  // a flat reading that implies the metric did not move.
  expect(tile('Clicks').textContent).toContain('No comparison period')
  expect(tile('Clicks').textContent).not.toMatch(/Infinity|NaN|0%/)
  const label = screen.getByRole('button', { name: COMPARISON_HELP }).getAttribute('aria-label')
  expect(label).toMatch(/compare the selected window with the equal-length period before it/)
  expect(label).toMatch(/Click any day to narrow the lists below to it/)
})

test('preserves tiny movement and marks a rising average position as worse', async () => {
  renderSection(performanceDaily({
    periodComparison: {
      days: 2,
      comparable: true,
      prior: {
        startDate: '2026-07-01', endDate: '2026-07-02',
        clicks: 1_000_000, impressions: 10_000_000, ctr: 0.1, position: 8, source: 'property-daily' as const,
      },
      trailing: {
        startDate: '2026-07-03', endDate: '2026-07-04',
        clicks: 1_000_001, impressions: 10_000_000, ctr: 0.1, position: 10, source: 'property-daily' as const,
      },
      // A real but sub-0.1% rise must not round away to a flat reading.
      change: { clicks: 0.000001, impressions: 0, ctr: 0, position: 0.25 },
    },
  }))

  await waitFor(() => expect(tile('Clicks')).not.toBeNull())
  expect(tile('Clicks').textContent).toContain('<0.1%')
  // Position ROSE, a worse rank. A server without `difference` falls back to
  // the ratio; the arrow follows the number up and the words call it a decline.
  expect(tile('Avg position').getAttribute('aria-label')).toBe('Avg position 10.5, up 25.0% vs prior 2 days, a decline')
  expect(within(tile('Avg position')).getByText('25.0%').closest('.delta')!.className).toContain('text-negative')
})

test('adds indexed pages from the stored coverage trend as figures that chart in place of the others', async () => {
  renderSection()
  const google = await waitFor(() => screen.getByRole('button', { name: /^Google 44/ }) as HTMLButtonElement)

  // A standing count changes from the first reading in the window, and says so.
  expect(google.getAttribute('aria-label')).toBe('Google 44, up 4 since Jul 1, an improvement')
  expect(screen.getByText('since Jul 1')).not.toBeNull()
  // It counts more than Index coverage does, and the label says why.
  expect(screen.getByRole('button', { name: /^Google counts pages that passed an inspection and pages that appeared in its results/ })).not.toBeNull()
  expect(google.getAttribute('aria-pressed')).toBe('false')
  fireEvent.click(google)
  expect(google.getAttribute('aria-pressed')).toBe('true')
  expect(tile('Clicks').getAttribute('aria-pressed')).toBe('false')
})

test('a position change under a tenth of a place reads <0.1, never 0.0', async () => {
  const base = performanceDaily()
  // Average position 12.34 to 12.31 places: a real, tiny improvement.
  renderSection({ ...base, periodComparison: { ...base.periodComparison, difference: { ...base.periodComparison.difference, position: 12.31 - 12.34 } } })

  await waitFor(() => expect(tile('Avg position')).not.toBeNull())
  expect(tile('Avg position').getAttribute('aria-label')).toBe('Avg position 10.5, down <0.1 vs prior 2 days, an improvement')
})

test('indexed pages follow the chart\u2019s custom date range, not the window', async () => {
  pinClockIn2026()
  const requests: Array<Record<string, string>> = []
  renderSection(performanceDaily(), { trends: (query) => { requests.push(Object.fromEntries(query)); return jsonResponse(COVERAGE_TREND) } })
  await waitFor(() => screen.getByRole('button', { name: /^Google 44/ }))
  expect(requests.at(-1)).toEqual({ surface: 'index-coverage', window: '30d' })

  // One day is a range of its own: everything from it on.
  chooseDates('Last 30 days', { from: '2026-07-02' })
  await waitFor(() => expect(requests.at(-1)).toEqual({ surface: 'index-coverage', startDate: '2026-07-02' }))
  chooseDates('From Jul 2', { to: '2026-07-03' })
  await waitFor(() => expect(requests.at(-1)).toEqual({ surface: 'index-coverage', startDate: '2026-07-02', endDate: '2026-07-03' }))

  // Clearing a search for individual rows must leave the shared chart period intact.
  const search = screen.getByRole('searchbox', { name: 'Find a query' }) as HTMLInputElement
  expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
  fireEvent.change(search, { target: { value: 'coatings' } })
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
  expect(search.value).toBe('')
  fireEvent.click(screen.getByRole('button', { name: 'Jul 2 to Jul 3' }))
  expect((screen.getByLabelText('From') as HTMLInputElement).value).toBe('2026-07-02')
  expect((screen.getByLabelText('To') as HTMLInputElement).value).toBe('2026-07-03')
})

test('a window change keeps the indexed pages on screen until the new figures arrive', async () => {
  let release: ((response: Response) => void) | undefined
  renderSection(performanceDaily(), {
    trends: (query) => query.get('window') === '90d'
      ? new Promise<Response>((resolve) => { release = resolve })
      : jsonResponse(COVERAGE_TREND),
  })
  await waitFor(() => screen.getByRole('button', { name: /^Google 44/ }))

  choose('Last 30 days', 'Last 90 days')
  await waitFor(() => expect(release).toBeDefined())
  // The 30-day figures stay while the 90-day read is in flight, so the row never jumps.
  expect(screen.getByRole('button', { name: /^Google 44/ })).toBeTruthy()
  release!(jsonResponse({ ...COVERAGE_TREND, window: '90d' }))
})

test('charts one figure at a time, so the chart keeps one scale', async () => {
  const { container } = renderSection()
  await waitFor(() => expect(tile('Click rate')).not.toBeNull())
  const scales = () => [...container.querySelectorAll('[data-y-scale]')].map(axis => axis.getAttribute('data-y-scale'))
  expect(scales()).toEqual(['clicks'])

  // Pressing a figure draws it in place of the last one, never beside it on a second scale.
  fireEvent.click(tile('Impressions'))
  expect(tile('Impressions').getAttribute('aria-pressed')).toBe('true')
  expect(tile('Clicks').getAttribute('aria-pressed')).toBe('false')
  expect(scales()).toEqual(['impressions'])

  // Pressing the charted figure again keeps it: an empty chart is a dead end.
  fireEvent.click(tile('Impressions'))
  expect(tile('Impressions').getAttribute('aria-pressed')).toBe('true')
  expect(scales()).toEqual(['impressions'])
})

test('disables the position tile and explains the gap when no property sync has run', async () => {
  renderSection(performanceDaily({
    totals: { clicks: 50, impressions: 2800, ctr: 50 / 2800, position: null, positionDays: 0, days: 4 },
    daily: DAILY.map((d) => ({ ...d, position: null })),
    trends: {
      clicks: { slope: 5, intercept: 5, r2: 1, start: 5, end: 20, n: 4, startIndex: 0, endIndex: 3 },
      impressions: { slope: -200, intercept: 1000, r2: 1, start: 1000, end: 400, n: 4, startIndex: 0, endIndex: 3 },
      ctr: { slope: 0.015, intercept: 0.0025, r2: 0.97, start: 0.0025, end: 0.0475, n: 4, startIndex: 0, endIndex: 3 },
      position: null,
    },
  }))

  await waitFor(() => expect(tile('Avg position')).not.toBeNull())
  // An unmeasured metric is shown as absent and cannot be charted — never as 0,
  // which would read as an impossibly good rank.
  expect(tile('Avg position').disabled).toBe(true)
  expect(tile('Avg position').textContent).toContain('Not recorded')
  expect(screen.getByText(/Average position needs a property-level sync/)).not.toBeNull()
})

test('the tooltip explains filters and the comparison survives hiding fitted trend lines', async () => {
  renderSection()
  const toggle = await waitFor(() => screen.getByRole('checkbox', { name: /Trend line/ }) as HTMLInputElement)

  expect(toggle.checked).toBe(true)
  fireEvent.click(toggle)
  expect(toggle.checked).toBe(false)
  // The figures keep reporting the change when the line is hidden: the fit
  // is a fact about the window, not a property of the chart.
  expect(tile('Clicks').textContent).toContain('133.3%')
})

test('clicking a day drills the table into that date, and clicking it again clears', async () => {
  pinClockIn2026()
  const reads: URLSearchParams[] = []
  renderSection(performanceDaily(), { onRows: query => reads.push(query) })
  const day = await screen.findByRole('button', { name: 'Chart day 2026-07-03' })
  expect(screen.getByRole('button', { name: 'All days' })).not.toBeNull()
  fireEvent.click(day)
  await waitFor(() => expect(reads.at(-1)?.get('startDate')).toBe('2026-07-03'))
  expect(reads.at(-1)?.get('endDate')).toBe('2026-07-03')
  expect(screen.getByRole('button', { name: 'Jul 3' })).not.toBeNull()
  fireEvent.click(day)
  expect(screen.getByRole('button', { name: 'All days' })).not.toBeNull()
  expect(tile('Clicks').textContent).toContain('50')
})

test('the comparison explanation is a tooltip, not a paragraph on the page', async () => {
  renderSection()
  await waitFor(() => expect(tile('Clicks')).not.toBeNull())

  // The prose used to sit under the filter row. It must not be body copy.
  expect(screen.queryByText(COMPARISON_HELP)).toBeNull()
  // It survives on the tooltip trigger beside the figures, so nothing is lost for
  // assistive tech or for tests that look it up by accessible name.
  const trigger = screen.getByRole('button', { name: COMPARISON_HELP })
  expect(trigger).not.toBeNull()
  // Both ranges by name. "vs prior 2d" on a tile does not say WHICH two days,
  // and a reader who cannot see the periods cannot check the percentage.
  expect(trigger.getAttribute('aria-label')).toMatch(
    /Tile percentages compare these 2 days \(2026-07-03 to 2026-07-04\) with the 2 days before them \(2026-07-01 to 2026-07-02\)\./,
  )
  // This fixture sends no `basis` — a server older than the field. It never
  // claimed the window was split, so the tooltip must not claim it either.
  expect(trigger.getAttribute('aria-label')).not.toMatch(/trailing half of the selected window/)
  expect(trigger.getAttribute('aria-label')).toMatch(/trend line shows the fitted direction/)
  expect(trigger.getAttribute('aria-label')).not.toMatch(/fitted trend's relative change/)
  expect(trigger.getAttribute('aria-label')).toMatch(/Click any day to narrow the lists below to it/)
})

test('survives a response from a server that predates position/trends/window', async () => {
  // The three fields are new in this change. An older server omits them, and a
  // formatter must never receive `undefined` — it would take down the section.
  renderSection({
    totals: { clicks: 50, impressions: 2800, ctr: 50 / 2800, days: 4 },
    daily: DAILY.map(({ position: _p, ...rest }) => rest),
  } as unknown as Record<string, unknown>)

  await waitFor(() => expect(tile('Clicks')).not.toBeNull())
  expect(tile('Clicks').textContent).toContain('50')
  // Absent reads exactly like "not measured", never as a formatted zero.
  expect(tile('Avg position').disabled).toBe(true)
  expect(tile('Avg position').textContent).toContain('Not recorded')
})

test('says so when the position figure covers only part of the window', async () => {
  renderSection(performanceDaily({
    totals: { clicks: 50, impressions: 2800, ctr: 50 / 2800, position: 10.5, positionDays: 2, days: 4 },
  }))
  await waitFor(() => expect(tile('Avg position')).not.toBeNull())
  expect(screen.getByText(/covers 2 of 4 days/)).not.toBeNull()
})

test('exposes a keyboard-reachable control for every day the chart can drill into', async () => {
  pinClockIn2026()
  renderSection()
  await waitFor(() => expect(tile('Clicks')).not.toBeNull())
  // The latest day first, and each says how much there is to see.
  expect(choose('All days', /^Jul 3/)).toEqual([
    'All days',
    'Jul 4, 20 clicks, shown 400 times', 'Jul 3, 15 clicks, shown 600 times',
    'Jul 2, 10 clicks, shown 800 times', 'Jul 1, 5 clicks, shown 1,000 times',
  ])
  expect(screen.getByRole('button', { name: 'Jul 3' })).not.toBeNull()
  // A new period drops the day, which may lie outside it.
  choose('Last 30 days', 'Last 7 days')
  expect(await screen.findByRole('button', { name: 'All days' })).not.toBeNull()
})

test('plots one row per calendar day, so a quiet gap is not compressed', async () => {
  pinClockIn2026()
  // Four dates across a ten-day span. The server fits over the CALENDAR, so the
  // chart has to plot the calendar too — against the four measured rows the
  // trend line traversed a third of its range and ended on the wrong value.
  const sparse = [
    { date: '2026-04-01', clicks: 10, impressions: 100, ctr: 0.1, position: 5 },
    { date: '2026-04-02', clicks: 9, impressions: 90, ctr: 0.1, position: 5 },
    { date: '2026-04-03', clicks: 8, impressions: 80, ctr: 0.1, position: 5 },
    { date: '2026-04-10', clicks: 7, impressions: 70, ctr: 0.1, position: 5 },
  ]
  renderSection(performanceDaily({
    daily: sparse,
    totals: { clicks: 34, impressions: 340, ctr: 0.1, position: 5, positionDays: 4, days: 4 },
    trends: {
      clicks: { slope: -0.3, intercept: 10, r2: 1, start: 10, end: 7, n: 4, startIndex: 0, endIndex: 9 },
      impressions: { slope: -3, intercept: 100, r2: 1, start: 100, end: 70, n: 4, startIndex: 0, endIndex: 9 },
      ctr: null,
      position: null,
    },
    // 2026-04-01..2026-04-10 is a TEN day calendar span carrying only four
    // rows, so each period is 5 calendar days, not 2 rows.
    periodComparison: {
      days: 5,
      comparable: true,
      prior: {
        startDate: '2026-04-01', endDate: '2026-04-05',
        clicks: 27, impressions: 270, ctr: 0.1, position: 5, source: 'property-daily' as const,
      },
      trailing: {
        startDate: '2026-04-06', endDate: '2026-04-10',
        clicks: 7, impressions: 70, ctr: 0.1, position: 5, source: 'property-daily' as const,
      },
      change: { clicks: 7 / 27 - 1, impressions: 70 / 270 - 1, ctr: 0, position: 0 },
    },
  }))

  await waitFor(() => expect(tile('Clicks')).not.toBeNull())
  // The comparison periods are CALENDAR halves of the 10-day span, so the
  // label says 5 days even though only four days carried rows.
  expect(screen.getByText('vs prior 5 days')).not.toBeNull()
  // The drill controls stay on the MEASURED days — an empty day is nothing to
  // drill into — which is how we can tell the two series apart.
  const days = screen.getAllByRole('button', { name: /^Chart day / })
  expect(days).toHaveLength(10)
  expect(choose('All days', 'All days')).toEqual([
    'All days', 'Apr 10, 7 clicks, shown 70 times', 'Apr 3, 8 clicks, shown 80 times', 'Apr 2, 9 clicks, shown 90 times', 'Apr 1, 10 clicks, shown 100 times',
  ])
})

/** Two queries: the first has the clicks, the second the better rank. */
const QUERY_TOTALS: GscQueryTotalsDto['rows'] = [
  { query: 'epoxy flooring', clicks: 30, impressions: 900, ctr: 1 / 30, position: 8.4, days: 4, source: 'google' },
  { query: 'garage coating', clicks: 12, impressions: 100, ctr: 0.12, position: 2.1, days: 3, source: 'google' },
]

function listed(table: string): string[][] {
  return within(screen.getByRole('table', { name: table })).getAllByRole('row').slice(1)
    .map(row => within(row).getAllByRole('cell').map(cell => cell.textContent ?? ''))
}

test('lists one row for each query and each page, whatever days they were seen on', async () => {
  renderSection(performanceDaily(), {
    queries: { rows: QUERY_TOTALS },
    pages: [{ page: 'https://example.com/floors/', clicks: 42, impressions: 1000, ctr: 0.042 }],
  })
  expect(await screen.findByRole('tab', { name: 'Queries 2', selected: true })).not.toBeNull()
  // Most clicks first, as in Search Console.
  expect(listed('Queries')).toEqual([
    ['epoxy flooring', '30', '900', '3.3%', '8.4'],
    ['garage coating', '12', '100', '12.0%', '2.1'],
  ])
  // The best rank is the smallest number, so one press on Avg position puts it on top.
  fireEvent.click(within(screen.getByRole('table', { name: 'Queries' })).getByRole('button', { name: /^Avg position/ }))
  expect(listed('Queries').map(([query]) => query)).toEqual(['garage coating', 'epoxy flooring'])
  choose('Any position', 'Beyond 10')
  expect(screen.getByText('No rows match these filters.')).not.toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a query' }), { target: { value: 'EPOXY' } })
  expect(await screen.findByRole('tab', { name: 'Queries 1' })).not.toBeNull()
  expect(listed('Queries')).toHaveLength(1)

  fireEvent.click(screen.getByRole('tab', { name: 'Pages 1' }))
  expect(listed('Pages')).toEqual([['example.com/floors/', '42', '1,000', '4.2%']])
  expect(screen.getByRole('link', { name: 'example.com/floors/' }).getAttribute('href')).toBe('https://example.com/floors/')
  // Google keeps no position for a page here, so the list offers no filter by it.
  expect(screen.queryByRole('button', { name: 'Any position' })).toBeNull()
})

test('says what the list of queries leaves out, and nothing when it is whole', async () => {
  pinClockIn2026()
  renderSection(performanceDaily(), { queries: { rows: QUERY_TOTALS } })
  await screen.findByRole('table', { name: 'Queries' })
  expect(screen.queryByText(/most clicks of|Saved queries start|counts twice/)).toBeNull()
  cleanup()

  renderSection(performanceDaily(), { queries: {
    rows: [...QUERY_TOTALS, { ...QUERY_TOTALS[1]!, query: 'garage floor', source: 'mixed' }], totalMatching: 1_240, truncated: true,
    window: { startDate: '2026-07-01', endDate: '2026-07-04', earliestDataDate: '2026-07-03' },
  } })
  await screen.findByRole('tab', { name: 'Queries 1,240' })
  expect(screen.getByText(/The 500 queries with the most clicks of 1,240\. Search and sorting cover these\. Saved queries start Jul 3\. On days without Google’s own total for a query, one search that showed two pages counts twice\./)).not.toBeNull()
})

// Where the rest of the section's explanatory copy lives is asserted in
// `gsc-copy-placement.test.tsx`, which arranges the three render states those
// paragraphs actually appeared in. This suite keeps only the filter
// explanation, which belongs to the chart's own filter row.

/**
 * The two halves came from different Search Console tables, whose totals are
 * not interchangeable. A ratio across that boundary reports the gap between
 * two counting methods as if the site had changed, so the tile must refuse.
 */
test('refuses to compare periods drawn from different data sources', async () => {
  renderSection(performanceDaily({
    periodComparison: {
      days: 2,
      comparable: false,
      prior: {
        startDate: '2026-07-01', endDate: '2026-07-02',
        clicks: 792, impressions: 45266, ctr: 792 / 45266, position: 12,
        source: 'dimensioned' as const,
      },
      trailing: {
        startDate: '2026-07-03', endDate: '2026-07-04',
        clicks: 1142, impressions: 34916, ctr: 1142 / 34916, position: 10,
        source: 'property-daily' as const,
      },
      change: { clicks: null, impressions: null, ctr: null, position: null },
    },
  }))

  await waitFor(() => expect(tile('Clicks')).not.toBeNull())
  for (const label of ['Clicks', 'Impressions', 'Click rate', 'Avg position']) {
    expect(tile(label).textContent).toContain('Property-level comparison unavailable')
    // A flat property would otherwise read +44% clicks / -23% impressions.
    expect(tile(label).textContent).not.toMatch(/[+↑↓]\s*\d/)
  }
})

/**
 * "vs prior 45d" under a button labelled 90d is what sent a reader looking for
 * an explanation. The tile has room for a length and nothing more, so the
 * heading tooltip is where the two periods get named — and, when the window was
 * split rather than compared against the period before it, why.
 */
test('the tooltip names both compared periods when they are the window and the one before it', async () => {
  renderSection(performanceDaily({
    periodComparison: { ...performanceDaily().periodComparison, days: 4, basis: 'prior-window' },
  }))
  await waitFor(() => expect(tile('Clicks')).not.toBeNull())

  const label = screen.getByRole('button', { name: COMPARISON_HELP }).getAttribute('aria-label')
  expect(label).toMatch(
    /Tile percentages compare these 4 days \(2026-07-03 to 2026-07-04\) with the 4 days before them \(2026-07-01 to 2026-07-02\)\./,
  )
  // Nothing was split, so the tooltip must not offer a reason for a split.
  expect(label).not.toMatch(/split/)
})

test('the tooltip explains a split window instead of leaving the halved length unaccounted for', async () => {
  renderSection(performanceDaily({
    periodComparison: { ...performanceDaily().periodComparison, basis: 'split-window' },
  }))
  await waitFor(() => expect(tile('Clicks')).not.toBeNull())

  const label = screen.getByRole('button', { name: COMPARISON_HELP }).getAttribute('aria-label')
  // Same two ranges first — the reader still gets the dates behind the number.
  expect(label).toMatch(
    /Tile percentages compare these 2 days \(2026-07-03 to 2026-07-04\) with the 2 days before them \(2026-07-01 to 2026-07-02\)\./,
  )
  // Then the part the dates alone cannot say: this is half a window, and why.
  expect(label).toMatch(/trailing half of the selected window against its own earlier half/)
  expect(label).toMatch(/no equal-length period before the window with synced data/)
})

test('Query and page reads its own list, filters on the server, and clicks can stand beside impressions', async () => {
  window.localStorage.clear()
  const asked: Record<string, string>[] = []
  renderSection(performanceDaily(), { onPairs: query => {
    asked.push(Object.fromEntries(query))
    return { rows: [{ query: 'metal roofs', page: 'https://example.com/roofs', clicks: 4, impressions: 80, ctr: 0.05, position: 3.4, days: 6 }], totalMatching: 700, truncated: true, window: { startDate: null, endDate: null, latestDataDate: null, daysSinceLatestData: null } }
  } })
  const tab = await screen.findByRole('tab', { name: 'Query and page' })
  expect(asked).toEqual([])
  fireEvent.click(tab)
  const table = await screen.findByRole('table', { name: 'Queries and their pages' })
  expect(within(table).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell').map(cell => cell.textContent)))
    .toEqual([['metal roofs', expect.stringMatching(/\/roofs$/), '4', '80', '5.0%', '3.4']])
  expect(screen.getByText(/The 500 with the most clicks of 700/)).toBeTruthy()
  choose('Any position', 'Beyond 10')
  await waitFor(() => expect(asked.at(-1)).toMatchObject({ position: 'beyond-10', limit: '500' }))
  fireEvent.click(screen.getByRole('button', { name: 'Columns 6 of 7' }))
  fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Days shown' }))
  expect(within(screen.getByRole('table', { name: 'Queries and their pages' })).getByRole('columnheader', { name: /Days shown/ })).toBeTruthy()

  fireEvent.click(screen.getByRole('checkbox', { name: 'Clicks beside impressions' }))
  expect(screen.getByRole('region', { name: 'Clicks per day' })).toBeTruthy()
  expect(screen.getByRole('region', { name: 'Impressions per day' })).toBeTruthy()
  // Picking a figure goes back to the one chart.
  fireEvent.click(tile('Avg position 10'))
  expect(screen.queryByRole('region', { name: 'Clicks per day' })).toBeNull()
})
