/**
 * Dates on the section charts that plot a REAL INSTANT.
 *
 * The visibility-trend work split the chart date formatters in two: the
 * calendar formatters (`formatChartDate*`) never localize, the observed-instant
 * formatters (`formatObservedInstant*`) always do. Two charts were left on the
 * calendar formatters while feeding them genuine timestamps:
 *
 *   - BacklinksSection    → history `queriedAt`  (`deps.now().toISOString()`)
 *   - TechnicalAeoSection → trend point `auditedAt` (`new Date().toISOString()`)
 *
 * Both would print the UTC calendar day, so a viewer behind UTC saw tomorrow.
 * Agent Readiness now also leads with the shared trend card, whose readings carry
 * the same moments as `observedAt`; the card must date them the same way.
 * Backlinks' card plots releases by crawl window, not by query time, so it has
 * no moment to localize (`backlinks-trend-card.test.tsx`).
 * The timezone here is pinned WEST of UTC for exactly that reason — under the
 * default UTC runner every assertion below passes trivially, which is why the
 * first test guards it.
 */
process.env.TZ = 'America/New_York'

import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'

// A sweep/audit that ran just after midnight UTC — the evening BEFORE for a
// New York viewer. This is the exact shape of the reported production case.
const INSTANT = '2026-07-20T01:52:51.000Z'
const EARLIER_INSTANT = '2026-07-14T09:00:00.000Z'

type Formatter = (value: unknown) => unknown

// Recharts is stubbed (jsdom has no layout), but unlike the other section tests
// this stub CAPTURES the formatters and the chart data instead of dropping
// them. The formatters are the whole subject of this file — a stub that renders
// `null` would let a wrong formatter pass unnoticed.
const captured: {
  data: Array<Record<string, unknown>>
  tickFormatters: Formatter[]
  tooltipContents: React.ReactElement[]
  /** What the many-sided chart shows on hover, as the function it hands to Recharts. */
  hovers: Array<(hover: { active: boolean; label: string; payload: unknown[] }) => React.ReactNode>
} = { data: [], tickFormatters: [], tooltipContents: [], hovers: [] }

vi.mock('recharts', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  const chart = ({ children, data }: { children?: React.ReactNode; data?: Array<Record<string, unknown>> }) => {
    if (data) captured.data = data
    return <div>{children}</div>
  }
  return {
    ResponsiveContainer: passthrough,
    ComposedChart: chart,
    BarChart: chart,
    XAxis: ({ tickFormatter }: { tickFormatter?: Formatter }) => {
      if (tickFormatter) captured.tickFormatters.push(tickFormatter)
      return null
    },
    Tooltip: ({ content }: { content?: React.ReactElement | (typeof captured.hovers)[number] }) => {
      if (typeof content === 'function') captured.hovers.push(content)
      else if (content) captured.tooltipContents.push(content)
      return null
    },
    YAxis: () => null,
    CartesianGrid: () => null,
    Legend: () => null,
    Line: () => null,
    Area: () => null,
    Bar: () => null,
    Cell: () => null,
    ReferenceArea: () => null,
    ReferenceLine: () => null,
  }
})

import type { TrendFigure, TrendsResponse, WebAnalyticsAiReferralsResponse } from '@canonry/canonry-contracts'
import { TechnicalAeoSection } from '../src/components/project/TechnicalAeoSection.js'
import { AnalyticsReport } from '../src/components/project/AnalyticsReport.js'
import { ServerSocial } from '../src/components/project/ServerSocial.js'
import { formatChartDateLabel, formatChartDateMonthDay, formatChartDateTick, formatObservedInstantLabel, formatObservedInstantTick, observedInstant } from '../src/components/shared/ChartPrimitives.js'
import { formatTimestamp } from '../src/lib/format-helpers.js'
import { mockFetch, jsonResponse, pathOf } from './mock-fetch.js'
import { pinClockIn2026 } from './date-display.js'

afterEach(() => {
  cleanup()
  captured.data = []
  captured.tickFormatters = []
  captured.tooltipContents = []
  captured.hovers = []
})

test('the pinned timezone really is west of UTC (guards every assertion below)', () => {
  // If this fails the rest of the file proves nothing: the localized and the
  // UTC-calendar renderings would agree and a regression would stay invisible.
  expect(new Date(INSTANT).getUTCDate() - new Date(INSTANT).getDate()).toBe(1)
})

function scoreChartTooltipDate(row: Record<string, unknown>): string | null {
  expect(captured.tooltipContents.length).toBeGreaterThan(0)
  const tooltip = React.cloneElement(
    captured.tooltipContents[0]! as React.ReactElement<{ active?: boolean; payload?: unknown[] }>,
    { active: true, payload: [{ payload: row }] },
  )
  const { container, unmount } = render(tooltip)
  const heading = container.querySelector('p')?.textContent ?? null
  unmount()
  return heading
}

/** The day the latest drawn chart names while the pointer is on it. */
function hoverDate(day: string): string | null {
  const { container, unmount } = render(<>{captured.hovers.at(-1)!({ active: true, label: day, payload: [{ name: 'Visits', value: 1 }] })}</>)
  const heading = container.querySelector('p')?.textContent ?? null
  unmount()
  return heading
}

function renderedScoreChartDates() {
  expect(captured.tickFormatters.length).toBeGreaterThan(0)
  const tick = captured.tickFormatters[0]!
  return captured.data.map((row) => ({
    tick: tick(row.time),
    label: scoreChartTooltipDate(row),
  }))
}

// ------------------------------------------------------------- trend cards

// A first reading that ALSO ran just after midnight UTC, so the "since" date
// and the span start shift a day for this viewer as well.
const FIRST_INSTANT = '2026-07-14T02:00:00.000Z'

/** A trends read whose readings are moments, the way the API returns scans. */
function instantTrend(surface: TrendsResponse['surface'], groupKey: string, figures: Array<Pick<TrendFigure, 'key' | 'label' | 'unit' | 'better'> & { values: [number, number] }>): TrendsResponse {
  return {
    project: 'test-project',
    surface,
    window: 'all',
    startDate: '2026-07-14',
    endDate: '2026-07-20',
    groups: [{
      key: groupKey,
      label: groupKey,
      figures: figures.map(({ values: [from, to], ...figure }) => ({
        ...figure,
        value: to,
        asOf: '2026-07-20',
        change: { difference: to - from, ratio: from === 0 ? null : (to - from) / from, tone: to > from ? 'better' : 'neutral', basis: { type: 'first-in-window', date: '2026-07-14', observedAt: FIRST_INSTANT, label: null } },
        series: [{ date: '2026-07-14', observedAt: FIRST_INSTANT, label: null, value: from }, { date: '2026-07-20', observedAt: INSTANT, label: null, value: to }],
        recordedFrom: '2026-07-14',
      })),
    }],
  }
}

async function scoreChartDates(rangeLabel: string) {
  await waitFor(() => expect(captured.data.length).toBe(2))
  // Moments sit on a time scale, so uneven gaps between scans keep their length.
  expect(captured.data.map((row) => [row.timestamp, row.time])).toEqual([[FIRST_INSTANT, Date.parse(FIRST_INSTANT)], [INSTANT, Date.parse(INSTANT)]])
  const tick = captured.tickFormatters[0]!
  const rows = [...document.querySelectorAll('table tbody th[scope="row"]')].map((cell) => cell.textContent)
  const img = await screen.findByRole('img', { name: `Agent Readiness score at each scan, ${rangeLabel}` })
  return {
    ticks: captured.data.map((row) => tick(row.time)),
    labels: captured.data.map((row) => scoreChartTooltipDate(row)),
    rows,
    ariaLabel: img.getAttribute('aria-label'),
  }
}

// ------------------------------------------------------- Agent Readiness

function installTechnicalAeoApi() {
  const restore = mockFetch((url) => {
    const path = pathOf(url).split('?')[0]!
    if (path === '/api/v1/projects/test-project/trends') {
      return jsonResponse({
        project: 'test-project',
        surface: 'site-health',
        window: 'all',
        startDate: '2026-07-14',
        endDate: '2026-07-20',
        groups: [],
      })
    }
    if (path === '/api/v1/projects/test-project/agent-readiness') {
      return jsonResponse({
        project: 'test-project',
        hasData: true,
        runId: 'run-2',
        runStatus: 'completed',
        sitemapUrl: 'https://example.com/sitemap.xml',
        auditedAt: INSTANT,
        aggregateScore: 72,
        pagesDiscovered: 10,
        pagesAudited: 10,
        pagesSkipped: 0,
        pagesErrored: 0,
        deltaScore: 4,
        trend: 'up',
        previousScore: 68,
        previousAuditedAt: EARLIER_INSTANT,
        factors: [],
        crossCuttingIssues: [],
        prioritizedFixes: [],
      })
    }
    if (path === '/api/v1/projects/test-project/agent-readiness/trend') {
      return jsonResponse({
        project: 'test-project',
        points: [
          { runId: 'run-1', auditedAt: EARLIER_INSTANT, aggregateScore: 68, pagesAudited: 10 },
          { runId: 'run-2', auditedAt: INSTANT, aggregateScore: 72, pagesAudited: 10 },
        ],
      })
    }
    if (path === '/api/v1/projects/test-project/notes') {
      return jsonResponse({ project: 'test-project', notes: [] })
    }
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)
}

test('the site-score trend dates an audit by when it ran, in the viewer timezone', async () => {
  pinClockIn2026()
  installTechnicalAeoApi()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName="test-project" />
    </QueryClientProvider>,
  )
  await waitFor(() => expect(captured.data.length).toBe(2))

  const dates = renderedScoreChartDates()
  expect(dates[1]).toEqual({ tick: 'Jul 19', label: 'Jul 19' })
  expect(dates[0]).toEqual({ tick: 'Jul 14', label: 'Jul 14' })

  expect(dates[1]!.tick).not.toBe('Jul 20')
  expect(dates[1]!.label).not.toBe('Jul 20')
})

test('the Agent Readiness trend card dates a scan by when it ran, in the viewer timezone', async () => {
  pinClockIn2026()
  const restore = mockFetch((url) => {
    const path = pathOf(url).split('?')[0]!
    if (path === '/api/v1/projects/test-project/trends') {
      return jsonResponse(instantTrend('site-health', 'site-health', [
        { key: 'score', label: 'Agent Readiness score', unit: 'score', better: 'higher', values: [68, 72] },
        { key: 'pages-checked', label: 'Pages scored', unit: 'count', better: 'neither', values: [10, 10] },
      ]))
    }
    if (path === '/api/v1/projects/test-project/agent-readiness') {
      return jsonResponse({
        project: 'test-project', hasData: true, runId: 'run-2', runStatus: 'completed', sitemapUrl: 'https://example.com/sitemap.xml',
        auditedAt: INSTANT, aggregateScore: 72, pagesDiscovered: 10, pagesAudited: 10, pagesSkipped: 0, pagesErrored: 0,
        deltaScore: 4, trend: 'up', previousScore: 68, previousAuditedAt: FIRST_INSTANT, factors: [], crossCuttingIssues: [], prioritizedFixes: [],
      })
    }
    if (path === '/api/v1/projects/test-project/notes') {
      return jsonResponse({ project: 'test-project', notes: [] })
    }
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName="test-project" projectId="p1" integrated />
    </QueryClientProvider>,
  )

  const span = 'Jul 13 to Jul 19'
  expect(await scoreChartDates(span)).toEqual({
    ticks: ['Jul 13', 'Jul 19'],
    labels: ['Jul 13', 'Jul 19'],
    rows: ['Jul 13', 'Jul 19'],
    ariaLabel: `Agent Readiness score at each scan, ${span}`,
  })
})

// ------------------------------------------------------- the date-only sites

test('a date-only value still renders unshifted through the calendar formatters', () => {
  pinClockIn2026()
  // GbpSection (`timeseries[].date`, `freshness.dataThroughDate`) and
  // ActivitySection (GA4 `date`, normalized to YYYY-MM-DD in ga4-client) are
  // day stamps with no clock reading. They correctly stay on the calendar
  // formatters, and must NOT localize — pinned here so a later sweep of these
  // call sites can't quietly convert them.
  expect(formatChartDateLabel('2026-07-20')).toBe('Jul 20')
  expect(formatChartDateTick('2026-07-20')).toBe('Jul 20')
  expect(formatChartDateLabel('2026-01-01')).toBe('Jan 1')
  expect(formatChartDateTick('2026-01-01')).toBe('Jan 1')
})

test('a date names its month and shows its year only outside the current one', () => {
  // The dashboard's one date style: "Jul 20" this year, "Jul 20, 2026" in any
  // other, never "7/20" or "7/20/2026", and a time without seconds that names its zone.
  vi.useFakeTimers({ toFake: ['Date'] })
  onTestFinished(() => { vi.useRealTimers() })
  const time = (value: string) => value.replace(/\u202f/g, ' ')
  vi.setSystemTime(new Date('2026-12-19T12:00:00.000Z'))
  expect(formatChartDateLabel('2026-07-20')).toBe('Jul 20')
  expect(formatChartDateLabel('2025-12-28')).toBe('Dec 28, 2025')
  expect(formatObservedInstantLabel(observedInstant(INSTANT))).toBe('Jul 19')
  expect(time(formatTimestamp(INSTANT))).toBe('Jul 19, 9:52 PM EDT')
  vi.setSystemTime(new Date('2027-01-02T12:00:00.000Z'))
  expect(formatChartDateLabel('2026-07-20')).toBe('Jul 20, 2026')
  expect(formatObservedInstantLabel(observedInstant(INSTANT))).toBe('Jul 19, 2026')
  expect(time(formatTimestamp(INSTANT))).toBe('Jul 19, 2026, 9:52 PM EDT')
  // Ticks are always short and never numbers alone.
  expect(formatChartDateTick('2026-07-20')).toBe('Jul 20')
  expect(formatObservedInstantTick(observedInstant(INSTANT))).toBe('Jul 19')
})

test('a same-year range start drops only the year and stays unshifted', () => {
  // The results toolbar names a range year once ("Sep 1 to Sep 8, 2026"), so its
  // start reads the calendar prefix with no year and no viewer timezone.
  expect(formatChartDateMonthDay('2026-09-01')).toBe('Sep 1')
  expect(formatChartDateMonthDay('2026-01-01T23:30:00.000Z')).toBe('Jan 1')
  expect(formatChartDateMonthDay('not-a-date')).toBe('not-a-date')
})

test('the converted charts are the only remaining consumers of the raw axis value', async () => {
  pinClockIn2026()
  // Belt-and-braces on the wiring: the tooltip label formatter must be the same
  // localizing one the tick formatter is, or the axis and the tooltip disagree
  // about which day a point is.
  installTechnicalAeoApi()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName="test-project" />
    </QueryClientProvider>,
  )
  await screen.findByRole('heading', { name: 'Agent Readiness score at each scan' })
  const tick = captured.tickFormatters[0]!
  expect(tick(Date.parse(INSTANT))).toBe('Jul 19')
  expect(scoreChartTooltipDate(captured.data[1]!)).toBe('Jul 19')
})

test('a day-only chart hover names its calendar day in the one date style', async () => {
  pinClockIn2026()
  // Analytics report days and server social days are calendar days with no
  // clock reading. A hover reads like the dates around it: "Mar 31" in the
  // current year, never "Mar 31, 2026" inside 2026, and never the day before
  // for this viewer west of UTC.
  const report: WebAnalyticsAiReferralsResponse = {
    provider: 'amplitude', displayName: 'Amplitude', countUnit: 'page_views', targetKey: null,
    attribution: 'connection', unattributedAiReferrals: null,
    range: { window: '30d', startDate: '2026-03-30', endDate: '2026-03-31' },
    lastSyncedAt: '2026-04-01T01:30:00Z', measuredDays: 2, incompleteDays: 0,
    totals: { aiReferrals: 9, siteTotal: 200, aiShare: 0.045 },
    engines: [{ engine: 'chatgpt', label: 'ChatGPT', count: 9, share: 1 }],
    sources: [{ signal: 'referrer', source: 'chatgpt.com', engine: 'chatgpt', count: 9 }],
    landingPages: [{ host: 'example.com', landingPage: '/rooms', count: 9 }], landingPagesTotal: 1,
    days: [
      { date: '2026-03-30', measured: true, complete: true, aiReferrals: 4, siteTotal: 100, byEngine: { chatgpt: 4 } },
      { date: '2026-03-31', measured: true, complete: true, aiReferrals: 5, siteTotal: 100, byEngine: { chatgpt: 5 } },
    ],
  }
  const { unmount } = render(<AnalyticsReport report={report} />)
  // The sync ran at 9:30 PM on Mar 31 in New York.
  expect(screen.getByText('Mar 30 to Mar 31 · Last sync Mar 31')).toBeTruthy()
  expect(hoverDate('2026-03-31')).toBe('Mar 31')
  unmount()
  captured.hovers = []

  onTestFinished(mockFetch((url) => {
    if (!pathOf(url).startsWith('/api/v1/projects/test-project/traffic/events')) throw new Error(`Unexpected fetch: ${url}`)
    return jsonResponse({
      windowStart: '2026-03-30T00:00:00Z', windowEnd: '2026-04-01T00:00:00Z', events: [],
      totals: { socialReferralLandedHits: 11, socialReferralHits: 18, socialReferralPaidHits: 2, socialReferralOrganicHits: 8, socialReferralUnknownHits: 1 },
      series: {
        granularity: 'day', socialReferralCoverageStart: '2026-03-29T01:00:00Z', recordedThrough: '2026-03-31T18:00:00Z', partialBuckets: ['2026-03-31'],
        points: [
          { bucket: '2026-03-30', measured: true, socialReferralLandedHits: 4, socialReferralHits: 6 },
          { bucket: '2026-03-31', measured: true, socialReferralLandedHits: 7, socialReferralHits: 12 },
        ],
      },
    })
  }))
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <ServerSocial projectName="test-project" sinceMinutes={2880} />
  </QueryClientProvider>)
  await screen.findByText('Daily social arrivals')
  // Server days are UTC days, so these two times keep saying UTC.
  expect(screen.getByText(/^Social tracking started /).textContent).toBe('Social tracking started Mar 29, 1:00 AM UTC. Latest server data through Mar 31, 6:00 PM UTC.')
  expect(hoverDate('2026-03-30')).toBe('Mar 30')
  expect(hoverDate('2026-03-31')).toBe('Mar 31 · Partial')
})
