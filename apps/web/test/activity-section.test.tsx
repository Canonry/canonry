import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'

afterEach(cleanup)

vi.mock('recharts', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  // The chart's rows, captured so `Line` can run the real dot renderer against
  // them. React renders a parent before its children, so this is populated by
  // the time any `Line` below is called.
  let chartRows: Record<string, unknown>[] = []
  // The chart's series as a hover lists them: Recharts leaves out a series
  // drawn with tooltipType="none" (the fitted trend lines).
  let chartSeries: { dataKey: string; name: string }[] = []
  // Hover sync stays observable: stacked panels must hover together.
  const ComposedChart = ({ children, data, syncId }: { children?: React.ReactNode; data?: Record<string, unknown>[]; syncId?: string }) => {
    chartRows = data ?? []
    chartSeries = React.Children.toArray(children).flatMap((child) => {
      if (!React.isValidElement(child)) return []
      const { dataKey, name, tooltipType } = child.props as { dataKey?: unknown; name?: unknown; tooltipType?: unknown }
      return typeof dataKey === 'string' && typeof name === 'string' && tooltipType !== 'none' ? [{ dataKey, name }] : []
    })
    return <div data-testid="composed-chart" data-sync={syncId}>{children}</div>
  }
  return {
    ResponsiveContainer: passthrough,
    ComposedChart,
    Area: () => null,
    // A `dot` RENDERER is invoked once per row and its output mounted, so a test
    // can prove an isolated reading is actually drawn. Recharts does this into
    // SVG that jsdom cannot meaningfully assert on; object/false dots stay inert.
    // The plotted values and whether the line joins across a missing one stay
    // observable too: a trend line never breaks.
    Line: ({ dataKey, dot, connectNulls }: { dataKey?: string; dot?: unknown; connectNulls?: boolean }) =>
      typeof dot === 'function'
        ? (
          <div data-testid={`dots-${dataKey}`} data-connect-nulls={String(connectNulls === true)}
            data-values={chartRows.map((row) => String(row[dataKey!] ?? '')).join(',')}>
            {chartRows.map((_, i) =>
              (dot as (p: Record<string, unknown>) => React.ReactNode)({ cx: i, cy: 1, index: i, key: `dot-${i}` }))}
          </div>
        )
        // Any other line leaves a marker, so a test can tell which are drawn.
        : <div data-testid={`line-${dataKey}`} />,
    CartesianGrid: () => null,
    Bar: () => null,
    BarChart: ({ children }: { children?: React.ReactNode }) => {
      chartRows = []
      chartSeries = []
      return <div>{children}</div>
    },
    Cell: () => null,
    // Keep unlabeled bands observable, including their calendar boundaries.
    ReferenceArea: ({ label, x1, x2 }: { label?: { value?: string }; x1?: string; x2?: string }) =>
      <div data-testid="reference-area" data-from={x1} data-to={x2}>{label?.value}</div>,
    ReferenceLine: ({ x }: { x?: string }) => <span data-marker={x} />,
    XAxis: () => null,
    // How four-digit ticks read: whole in the gutter, or cut down to "000";
    // exact, or rounded off the gridline they label.
    YAxis: ({ tickFormatter }: { tickFormatter?: (value: number, index: number) => string }) =>
      <div data-testid="y-axis" data-tick-4000={tickFormatter ? tickFormatter(4000, 0) : '4,000'}
           data-tick-1050={tickFormatter ? tickFormatter(1050, 0) : '1,050'} />,
    // What a hover names on every bucket: each series' label as the chart's own
    // formatter returns it. Labels ride on attributes, so text queries never meet them.
    Tooltip: ({ formatter }: { formatter?: (value: unknown, name: string, item: { payload: Record<string, unknown> }) => unknown }) => (
      <div data-testid="chart-tooltip">
        {chartRows.flatMap((row, i) => chartSeries.map(({ dataKey, name }) => {
          const shown = formatter?.(row[dataKey], name, { payload: row })
          return (
            <span key={`${i}-${dataKey}`} data-bucket={String(row.bucket)} data-series={dataKey}
                  data-label={Array.isArray(shown) ? String(shown[1]) : name} />
          )
        }))}
      </div>
    ),
    // Rendered as a marker so a test can prove the legend exists at all. The
    // real Legend draws to canvas-ish SVG that jsdom cannot meaningfully assert.
    Legend: () => <div data-testid="chart-legend" />,
  }
})

import { ACTIVITY_COPY, ActivitySection, ClickThroughActivity, Ga4Management, SEARCH_LANDING_COPY } from '../src/components/project/ActivitySection.js'
import { PlatformColumnsChart } from '../src/components/project/ActivityParts.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { AI_TRAFFIC_HISTORY_COPY, AiTrafficHistoryPanel } from '../src/components/project/AiTrafficHistoryPanel.js'

function renderActivitySection(section = <ActivitySection projectName="test-project" />) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return render(<QueryClientProvider client={queryClient}>{section}</QueryClientProvider>)
}

import { mockFetch, jsonResponse } from './mock-fetch.js'
import { pinClockIn2026 } from './date-display.js'

/** The page around it, which keeps every choice in the address as one more step in the browser's history. */
function ActivityWithAddress() {
  const [steps, setSteps] = React.useState<Record<string, string | undefined>[]>([{}])
  const now = steps.at(-1)!
  return (
    <>
      <button type="button" onClick={() => setSteps(all => all.slice(0, -1))}>Browser back</button>
      <ActivitySection
        projectName="test-project"
        report={now.activityReport}
        list={now.activityList}
        pagesBy={now.activityPagesBy}
        onSelectionChange={patch => setSteps(all => [...all, { ...all.at(-1), ...patch }])}
      />
    </>
  )
}

const GA_STATUS = {
  connected: true,
  revision: 'reviewed-version',
  propertyId: '999888',
  clientEmail: 'sa@test.iam.gserviceaccount.com',
  authMethod: 'service-account',
  lastSyncedAt: '2026-03-31T12:00:00.000Z',
  createdAt: '2026-03-31T12:00:00.000Z',
  updatedAt: '2026-03-31T12:00:00.000Z',
}

const EMPTY_SEARCH_LANDING = {
  source: 'ga4-search-console-link', status: 'never-synced', error: null, syncedAt: null, attemptedAt: null,
  window: '28d', windowStart: null, windowEnd: null, windowDays: null, timeZone: null,
  subjectToThresholding: false, dataLossFromOtherRow: false, total: null, reportRowCount: null, rowsCapped: false,
  totalRows: 0, limit: 1000, offset: 0, rows: [],
}

const EMPTY_SERIES = { series: [], otherCount: 0, days: [] }

const EMPTY_AI_DAILY_RESPONSE = { days: [], sources: [], totalSessions: 0, totalPaidSessions: 0, totalOrganicSessions: 0, byEngine: EMPTY_SERIES }

const OVERVIEW_KEYS = ['activeUsers', 'newUsers', 'totalUsers', 'sessions', 'organicSessions', 'views', 'eventCount', 'keyEvents', 'engagementRate', 'bounceRate', 'averageEngagementTimeSeconds'] as const

function overviewValues(values: Partial<Record<typeof OVERVIEW_KEYS[number], number | null>> = {}) {
  return { ...Object.fromEntries(OVERVIEW_KEYS.map(key => [key, null])), ...values }
}

/**
 * A `/ga/overview` response as the API sends it. Totals, every change and the
 * days are the server's; the card only lays them out.
 */
function gaOverviewResponse(overrides: Record<string, unknown> = {}) {
  return {
    window: '30d',
    current: { startDate: '2026-03-01', endDate: '2026-03-30' },
    previous: { startDate: '2026-01-30', endDate: '2026-02-28' },
    totals: overviewValues({ sessions: 4528, activeUsers: 2500, organicSessions: 2758, engagementRate: 0.6076, keyEvents: 146, bounceRate: 0.3924, views: 9913 }),
    previousTotals: overviewValues({ sessions: 4256, activeUsers: 2356, organicSessions: 2578, engagementRate: 0.6106, bounceRate: 0.3994, views: 9439 }),
    changePct: overviewValues({ sessions: 6.390977, activeUsers: 6.112054, organicSessions: 6.982157, engagementRate: -0.476486, bounceRate: -1.752629, views: 5.021718 }),
    days: [
      { date: '2026-03-29', previousDate: '2026-02-27', values: overviewValues({ sessions: 150, activeUsers: 90, organicSessions: 90 }), previousValues: overviewValues({ sessions: 140, activeUsers: 85, organicSessions: 80 }) },
      { date: '2026-03-30', previousDate: '2026-02-28', values: overviewValues({ sessions: 160, activeUsers: 95, organicSessions: 95 }), previousValues: overviewValues({ sessions: 130, activeUsers: 80, organicSessions: 75 }) },
    ],
    syncedAt: '2026-03-31T04:00:00.000Z',
    ...overrides,
  }
}

function renderActivityWithRouter(
  element: React.ReactElement,
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
) {
  const rootRoute = createRootRoute({ component: () => element })
  const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/projects/$projectName/settings' })
  const router = createRouter({
    routeTree: rootRoute.addChildren([settingsRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

/**
 * A `/ga/traffic` response as the API sends it, groups and shares included.
 * The UI renders these values; it never rebuilds them from the rows.
 */
function gaTrafficResponse(overrides: Record<string, unknown> = {}) {
  const bucket = (sessions: number, display: string) => ({ sessions, sharePct: Number.parseFloat(display), sharePctDisplay: display })
  return {
    totalSessions: 120,
    totalOrganicSessions: 70,
    totalDirectSessions: 30,
    totalUsers: 95,
    topPages: [],
    aiReferrals: [],
    aiEngines: [],
    aiReferralLandingPages: [],
    aiSessionsDeduped: 0,
    paidAiSessionsDeduped: 0,
    organicAiSessionsDeduped: 0,
    aiSessionsBySession: 0,
    paidAiSessionsBySession: 0,
    organicAiSessionsBySession: 0,
    socialReferrals: [],
    socialPlatforms: [],
    socialPlatformDaily: EMPTY_SERIES,
    socialSessions: 0,
    paidSocialSessions: 0,
    paidSocialShare: 0,
    channelBreakdown: {
      organic: bucket(70, '58%'),
      social: bucket(0, '0%'),
      direct: bucket(30, '25%'),
      ai: bucket(0, '0%'),
      other: bucket(20, '17%'),
    },
    organicSharePct: 58,
    aiSharePct: 0,
    aiSharePctBySession: 0,
    paidAiSharePct: 0,
    paidAiSharePctBySession: 0,
    organicAiSharePct: 0,
    organicAiSharePctBySession: 0,
    directSharePct: 25,
    socialSharePct: 0,
    organicSharePctDisplay: '58%',
    aiSharePctDisplay: '0%',
    aiSharePctBySessionDisplay: '0%',
    paidAiSharePctDisplay: '0%',
    paidAiSharePctBySessionDisplay: '0%',
    organicAiSharePctDisplay: '0%',
    organicAiSharePctBySessionDisplay: '0%',
    directSharePctDisplay: '25%',
    socialSharePctDisplay: '0%',
    otherSessions: 20,
    otherSharePct: 17,
    otherSharePctDisplay: '17%',
    lastSyncedAt: '2026-03-31T12:00:00.000Z',
    windowStart: '2026-03-02',
    windowEnd: '2026-03-31',
    windowDays: 30,
    periodStart: '2026-03-02',
    periodEnd: '2026-03-31',
    ...overrides,
  }
}

/** The complete days the overview names for each window, all ending on the last complete day, Mar 30. */
const OVERVIEW_SPANS = {
  '7d': { startDate: '2026-03-24', endDate: '2026-03-30' },
  '30d': { startDate: '2026-03-01', endDate: '2026-03-30' },
  '90d': { startDate: '2025-12-31', endDate: '2026-03-30' },
  '180d': { startDate: '2025-10-02', endDate: '2026-03-30' },
} as const

/** The window a `/ga/traffic` read is for: named, or the overview span it follows. */
function trafficWindowOf(url: URL): keyof typeof OVERVIEW_SPANS | null {
  const named = url.searchParams.get('window')
  if (named) return named as keyof typeof OVERVIEW_SPANS
  const start = url.searchParams.get('startDate')
  const match = Object.entries(OVERVIEW_SPANS).find(([, span]) => span.startDate === start)
  return match ? match[0] as keyof typeof OVERVIEW_SPANS : null
}

/** Serve one GA4-connected project; `routes` answers the GA reads a test cares about. */
function mockConnectedGa(routes: Record<string, (url: URL) => Response>) {
  return mockFetch((url) => {
    const urlPath = url.split('?')[0]!
    for (const [suffix, respond] of Object.entries(routes)) {
      if (urlPath.endsWith(suffix)) return respond(new URL(url))
    }
    if (urlPath.endsWith('/projects/test-project/ga/status')) return jsonResponse(GA_STATUS)
    if (urlPath.endsWith('/projects/test-project/ga/traffic')) return jsonResponse(gaTrafficResponse())
    if (urlPath.endsWith('/projects/test-project/ga/ai-referral-daily')) return jsonResponse(EMPTY_AI_DAILY_RESPONSE)
    if (urlPath.endsWith('/projects/test-project/ga/session-history')) return jsonResponse([])
    if (urlPath.endsWith('/projects/test-project/ga/overview')) {
      const window = (new URL(url).searchParams.get('window') ?? '30d') as keyof typeof OVERVIEW_SPANS
      return jsonResponse(gaOverviewResponse({ window, current: OVERVIEW_SPANS[window] }))
    }
    if (urlPath.endsWith('/projects/test-project/ga/search-landing-pages')) return jsonResponse(EMPTY_SEARCH_LANDING)
    if (urlPath.endsWith('/projects/test-project/ga/pages')) {
      return jsonResponse({
        source: 'ga4-page-metrics', window: '30d', days: 30, sort: 'views', q: null,
        scope: { project: 'test-project', targetKey: null, attribution: 'project-only', unavailableDimensions: ['property', 'target', 'market'] },
        period: { startDate: '2026-03-01', endDate: '2026-03-30', timeZone: 'UTC' },
        syncedAt: '2026-03-31T04:00:00.000Z',
        total: { sessions: 0, activeUsers: 0, screenPageViews: 0, userEngagementDuration: 0, averageEngagementSeconds: null, pagesPerSession: null },
        reportRowCount: 0, rowsCapped: false, subjectToThresholding: false, dataLossFromOtherRow: false,
        totalRows: 0, lowTrafficThreshold: 10, pages: [],
      })
    }
    if (urlPath.endsWith('/api/v1/status')) return jsonResponse({ projects: [] })
    if (urlPath.endsWith('/projects/test-project/web-analytics/status')) return jsonResponse({ connections: [] })
    if (urlPath.endsWith('/projects/test-project/traffic/sources')) return jsonResponse({ sources: [] })
    if (urlPath.endsWith('/projects/test-project/traffic/events')) {
      return jsonResponse({
        events: [],
        eventRows: { total: 0, returned: 0, truncated: false },
        totals: { crawlerHits: 1, crawlerContentHits: 1, aiUserFetchHits: 1, aiReferralHits: 1, aiReferralLandedHits: 1 },
        series: {
          granularity: 'day',
          coverageStart: '2026-03-31T00:00:00.000Z',
          trends: { crawlerContentHits: null, aiUserFetchHits: null, aiReferralLandedHits: null },
          points: [{ bucket: '2026-03-31', measured: true, crawlerHits: 1, crawlerContentHits: 1, aiUserFetchHits: 1, aiReferralHits: 1, aiReferralLandedHits: 1 }],
        },
      })
    }
    throw new Error(`Unexpected fetch: ${url}`)
  })
}

function sectionByHeading(name: string | RegExp): HTMLElement {
  return screen.getByRole('heading', { name }).closest('section') as HTMLElement
}

const CHATGPT_ROWS = [
  { source: 'chatgpt.com', medium: 'ai-assistant', trafficClass: 'organic', sourceDimension: 'session', sessions: 12, share: 0.3 },
  { source: 'chatgpt', medium: 'cpc', trafficClass: 'paid', sourceDimension: 'session', sessions: 4, share: 0.1 },
]
const UNATTRIBUTED_ROW = { source: 'assistant.example', medium: 'ai-assistant', trafficClass: 'organic', sourceDimension: 'session', sessions: 24, share: 0.6 }

const AI_TRAFFIC = {
  aiReferrals: [...CHATGPT_ROWS, UNATTRIBUTED_ROW],
  aiEngines: [
    { engine: 'chatgpt', label: 'ChatGPT', sessions: 16, organicSessions: 12, paidSessions: 4, share: 0.4, sources: CHATGPT_ROWS },
    { engine: null, label: 'Unattributed AI', sessions: 24, organicSessions: 24, paidSessions: 0, share: 0.6, sources: [UNATTRIBUTED_ROW] },
  ],
  aiReferralLandingPages: [
    { source: 'chatgpt.com', medium: 'ai-assistant', trafficClass: 'organic', sourceDimension: 'session', landingPage: '/pricing', sessions: 12 },
  ],
  aiSessionsBySession: 40,
  paidAiSessionsBySession: 4,
  channelBreakdown: {
    organic: { sessions: 70, sharePct: 58, sharePctDisplay: '58%' },
    social: { sessions: 8, sharePct: 7, sharePctDisplay: '7%' },
    direct: { sessions: 30, sharePct: 25, sharePctDisplay: '25%' },
    ai: { sessions: 40, sharePct: 10, sharePctDisplay: '10%' },
    other: { sessions: 0, sharePct: 0, sharePctDisplay: '0%' },
  },
  // The cross-cutting share overlaps other channels; the channel row must not show it.
  aiSharePctDisplay: '35%',
}

test('renders the Report switch, period menu, overview figures, and three lists without changing hook order', async () => {
  onTestFinished(mockConnectedGa({
    '/ga/traffic': () => jsonResponse(gaTrafficResponse({
      ...AI_TRAFFIC,
      topPages: [{ landingPage: '/pricing', sessions: 80, organicSessions: 50, directSessions: 20, users: 60, organicShare: 0.625 }],
    })),
    '/ga/ai-referral-daily': () => jsonResponse({
      ...EMPTY_AI_DAILY_RESPONSE,
      days: [{ date: '2026-03-30', sessions: 16, paidSessions: 4, organicSessions: 12, bySource: [] }],
      totalSessions: 16,
    }),
  }))
  const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
  onTestFinished(() => consoleErrorSpy.mockRestore())

  renderActivitySection()

  const tabs = within(await screen.findByRole('tablist', { name: 'Site traffic figures' }))
  expect(tabs.getAllByRole('tab').map(tab => tab.getAttribute('aria-label')?.split(' ')[0])).toEqual([
    'Visits', 'From', 'From', 'Engaged', 'Key',
  ])
  const reportSwitch = screen.getByRole('radiogroup', { name: 'Report' })
  expect(within(reportSwitch).getByRole('radio', { name: 'Visitors' }).getAttribute('aria-checked')).toBe('true')
  expect(screen.getByRole('button', { name: 'Last 30 days' })).toBeTruthy()

  // The three ranked lists sit below the chart; Social and Pages mount on selection.
  const order = ['Channels', 'AI assistants', 'Pages AI visitors land on']
    .map(name => screen.getByRole('heading', { name, level: 2 }))
  for (let i = 1; i < order.length; i++) {
    expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)
  }

  // Clicking Organic search opens the Google organic search landing-page report in place.
  fireEvent.click(within(sectionByHeading('Channels')).getByRole('button', { name: /Organic search/ }))
  expect(await screen.findByRole('heading', { name: 'Pages people land on from Organic search' })).toBeTruthy()
  expect(await screen.findByText(SEARCH_LANDING_COPY.neverSynced)).toBeTruthy()

  expect(
    consoleErrorSpy.mock.calls.flat().some((arg) =>
      String(arg).includes('change in the order of Hooks')
      || String(arg).includes('Rendered more hooks than during the previous render'),
    ),
  ).toBe(false)
})

test('channels and landing pages read the same complete days the Site traffic card names', async () => {
  pinClockIn2026()
  const trafficReads: Record<string, string>[] = []
  let measuredZeroDates = ['2026-03-01', '2026-03-02', '2026-03-03', '2026-03-21']
  onTestFinished(mockConnectedGa({
    '/ga/ai-referral-daily': () => jsonResponse({ ...EMPTY_AI_DAILY_RESPONSE, measuredZeroDates }),
    '/ga/traffic': (url) => {
      trafficReads.push(Object.fromEntries(url.searchParams))
      // The server echoes an explicit range as the span it summed; the rolling
      // 30-day window runs through today instead.
      const startDate = url.searchParams.get('startDate') ?? '2026-03-02'
      const endDate = url.searchParams.get('endDate') ?? '2026-03-31'
      // The AI table has no row for a day without an AI visit: here the last one came on Mar 20.
      const slice = { from: startDate, to: endDate, complete: true, capped: false, returnedCount: 0, totalCount: 0 }
      const lastAiVisit = { from: '2026-03-04', to: '2026-03-20' }
      return jsonResponse(gaTrafficResponse({
        windowStart: startDate, windowEnd: endDate, periodStart: startDate, periodEnd: endDate,
        listCoverage: {
          traffic: { from: startDate, to: endDate }, ai: lastAiVisit, social: null,
          channels: slice, aiAssistants: { ...slice, ...lastAiVisit }, landingPages: slice,
        },
      }))
    },
  }))

  renderActivitySection()

  const channels = await waitFor(() => sectionByHeading('Channels'))
  // One period on the page: the overview's complete days, Mar 1 to Mar 30.
  expect(trafficReads).toEqual([{ window: '30d', startDate: '2026-03-01', endDate: '2026-03-30' }])
  const span = 'Mar 1 to Mar 30'
  expect(screen.getByText(`Google Analytics, ${span}`)).toBeTruthy()
  expect(within(channels).getByText(`Share of visits, ${span}`)).toBeTruthy()
  expect(within(sectionByHeading('AI assistants')).getByText(`Visits, ${span}`)).toBeTruthy()
  expect(within(sectionByHeading('Pages AI visitors land on')).getByText(`Visits, ${span}`)).toBeTruthy()
  expect(screen.queryByText(/Mar 2 to Mar 31/)).toBeNull()

  // Without days the server names as zero, the list starts at the first AI visit, like the chart.
  cleanup()
  measuredZeroDates = []
  renderActivitySection()
  expect(within(await waitFor(() => sectionByHeading('AI assistants'))).getByText('Visits, Mar 4 to Mar 30')).toBeTruthy()
})

test('the AI figure and AI assistants list count the same complete days', async () => {
  const reads: Record<string, Record<string, string>[]> = { 'ai-referral-daily': [] }
  // GA4 is still filling Mar 31, outside the overview's complete days: 5 AI
  // sessions land there that the AI figure above, read for Mar 1 to Mar 30,
  // does not count.
  const aiDays = [{ date: '2026-03-30', sessions: 40 }, { date: '2026-03-31', sessions: 5 }]
  const between = (url: URL, date: string) =>
    date >= (url.searchParams.get('startDate') ?? '2026-03-02') && date <= (url.searchParams.get('endDate') ?? '2026-03-31')
  onTestFinished(mockConnectedGa({
    '/ga/traffic': () => jsonResponse(gaTrafficResponse(AI_TRAFFIC)),
    '/ga/ai-referral-daily': (url) => {
      reads['ai-referral-daily']!.push(Object.fromEntries(url.searchParams))
      const days = aiDays.filter(day => between(url, day.date))
      const total = days.reduce((sum, day) => sum + day.sessions, 0)
      return jsonResponse({
        ...EMPTY_AI_DAILY_RESPONSE,
        days: days.map(day => ({ ...day, paidSessions: 0, organicSessions: day.sessions, bySource: [] })),
        totalSessions: total,
        totalOrganicSessions: total,
        byEngine: {
          series: [{ key: 'chatgpt', label: 'ChatGPT', sessions: total }],
          otherCount: 0,
          days: days.map(day => ({ date: day.date, sessions: day.sessions, values: { chatgpt: day.sessions } })),
        },
      })
    },
  }))

  renderActivitySection()

  const aiTab = await screen.findByRole('tab', { name: /^From AI assistants 40 10% of visits from Mar 30$/ })
  expect(aiTab).toBeTruthy()
  const assistants = sectionByHeading('AI assistants')
  expect(within(assistants).getByText('ChatGPT')).toBeTruthy()
  expect(within(assistants).getByText('16')).toBeTruthy()
  expect(within(assistants).getByText('Other')).toBeTruthy()
  expect(within(assistants).getByText('24')).toBeTruthy()
  const span = { window: '30d', startDate: '2026-03-01', endDate: '2026-03-30' }
  expect(reads['ai-referral-daily']).toContainEqual(span)
})

test('renders the disjoint channel figures the API sent, AI share from the channel breakdown', async () => {
  onTestFinished(mockConnectedGa({ '/ga/traffic': () => jsonResponse(gaTrafficResponse(AI_TRAFFIC)) }))

  renderActivitySection()

  const channels = within(await waitFor(() => sectionByHeading('Channels')))
  for (const label of ['Organic search', 'Social', 'Direct', 'AI assistants']) {
    expect(channels.getByText(label)).toBeTruthy()
  }
  expect(channels.queryByText('Other')).toBeNull()
  expect(channels.getByText('25%')).toBeTruthy()
  expect(channels.getByText('10%')).toBeTruthy()
  expect(screen.getByRole('tab', { name: /^From AI assistants 40 10% of visits$/ })).toBeTruthy()
  // The cross-cutting share overlaps Organic, Social and Direct; it never fills the AI figure.
  expect(screen.queryByText(/35%/)).toBeNull()
})

test('groups AI assistants, merges unattributed AI into Other last, and lists AI landing pages', async () => {
  onTestFinished(mockConnectedGa({
    '/ga/traffic': () => jsonResponse(gaTrafficResponse({
      ...AI_TRAFFIC,
      topPages: [{ landingPage: '/pricing', sessions: 80, organicSessions: 20, directSessions: 20, users: 60, organicShare: 0.25 }],
    })),
  }))

  renderActivitySection()

  const assistants = await waitFor(() => sectionByHeading('AI assistants'))
  const labels = [...assistants.querySelectorAll('li [data-quote]')].map(node => node.textContent)
  // Unattributed AI merges into Other and stays last even with more sessions than ChatGPT.
  expect(labels).toEqual(['ChatGPT', 'Other'])
  expect(within(assistants).getByText('16')).toBeTruthy()
  expect(within(assistants).getByText('24')).toBeTruthy()

  const aiPages = sectionByHeading('Pages AI visitors land on')
  expect(within(aiPages).getByText('/pricing')).toBeTruthy()
  expect(within(aiPages).getByText('12')).toBeTruthy()
  expect(screen.queryByText('25.0%')).toBeNull()
})

test('social groups sources by platform from the API and opens the raw rows in place', async () => {
  const instagramRows = [
    { source: 'ig', medium: 'social', channelGroup: 'Organic Social', sessions: 47, share: 0.47 },
    { source: 'Instagram+Story', medium: 'social', channelGroup: 'Organic Social', sessions: 3, share: 0.03 },
    { source: 'ig', medium: 'paidsocial', channelGroup: 'Paid Social', sessions: 6, share: 0.06 },
  ]
  const pinterestRows = [
    { source: 'Pinterest', medium: 'PaidSocial', channelGroup: 'Paid Social', sessions: 44, share: 0.44 },
  ]
  onTestFinished(mockConnectedGa({
    '/ga/traffic': () => jsonResponse(gaTrafficResponse({
      socialReferrals: [...instagramRows, ...pinterestRows],
      socialPlatforms: [
        { platform: 'instagram', label: 'Instagram', sessions: 56, organicSessions: 50, paidSessions: 6, share: 0.56, sources: instagramRows },
        { platform: 'pinterest', label: 'Pinterest', sessions: 44, organicSessions: 0, paidSessions: 44, share: 0.44, sources: pinterestRows },
      ],
      socialPlatformDaily: {
        series: [{ key: 'instagram', label: 'Instagram', sessions: 56 }, { key: 'pinterest', label: 'Pinterest', sessions: 44 }],
        otherCount: 0,
        days: [
          { date: '2026-03-30', sessions: 40, values: { instagram: 40, pinterest: 0 } },
          { date: '2026-03-31', sessions: 60, values: { instagram: 16, pinterest: 44 } },
        ],
      },
      socialSessions: 100,
      paidSocialSessions: 50,
      paidSocialShare: 0.5,
      socialSharePctDisplay: '45.5%',
    })),
  }))

  renderActivitySection()

  fireEvent.click(await screen.findByRole('radio', { name: 'Social' }))
  const figures = await screen.findByRole('img', { name: /Social visits per day/ })
  expect(figures).toBeTruthy()
  expect(screen.getByText('100')).toBeTruthy()
  expect(screen.getByText('45.5% of all visits')).toBeTruthy()
  expect(screen.getByText('50.0% of social visits')).toBeTruthy()
  expect(screen.getByText('None recorded')).toBeTruthy()

  // The days are the API's, split by platform.
  const daily = screen.getByRole('table', { name: 'Social visits per day, by platform' })
  expect(within(daily).getAllByRole('row').slice(-2).map(row => row.textContent)).toEqual(['Mar 30400', 'Mar 311644'])

  const table = await screen.findByRole('table', { name: 'Platforms' })
  const instagram = within(table).getByRole('button', { name: 'Instagram' })
  expect(within(table).queryByText('ig')).toBeNull()
  fireEvent.click(instagram)
  const sources = within(table).getByRole('table', { name: 'Instagram sources' })
  // A UTM-encoded source reads decoded and keeps the raw value in its title.
  const story = within(sources).getByText('Instagram Story')
  expect(story.getAttribute('title')).toBe('Instagram+Story')
  expect(within(sources).getAllByText('ig')).toHaveLength(2)
  expect(within(sources).getByText('Paid Social')).toBeTruthy()
})

function socialPlatformRow(row: {
  key: string
  platform: string | null
  label: string
  sessions: number
  paidSessions: number
  conversions: number | null
  display: string
  rank: number | null
  enoughSessions: boolean
  sources?: unknown[]
}) {
  return {
    key: row.key,
    platform: row.platform,
    label: row.label,
    sessions: row.sessions,
    organicSessions: row.sessions - row.paidSessions,
    paidSessions: row.paidSessions,
    share: 0.3,
    conversions: row.conversions,
    conversionsPerThousandSessions: row.display === '\u2014' ? null : Number.parseFloat(row.display),
    conversionsPerThousandSessionsDisplay: row.display,
    enoughSessions: row.enoughSessions,
    rank: row.rank,
    paid: { sessions: row.paidSessions, conversions: 0, conversionsPerThousandSessions: null, conversionsPerThousandSessionsDisplay: '\u2014' },
    organic: { sessions: row.sessions - row.paidSessions, conversions: 0, conversionsPerThousandSessions: null, conversionsPerThousandSessionsDisplay: '\u2014' },
    channelGroups: ['Organic Social'],
    sources: row.sources ?? [],
  }
}

/**
 * Platforms across every GA4 channel, as the API sends them: sessions
 * descending, with the rank, the not-ranked flag and every rate set by the
 * server. The displays here differ from conversions / sessions on purpose, so
 * a client recount would show.
 */
function socialPlatformPerformance(overrides: Record<string, unknown> = {}) {
  const facebookSources = [
    { source: 'FB_Ads', medium: 'paidsocial', channelGroup: 'Paid Other', trafficClass: 'paid', sessions: 1500, share: 0.47, conversions: 6, conversionsPerThousandSessions: 4, conversionsPerThousandSessionsDisplay: '4.0' },
    { source: 'facebook.com', medium: 'referral', channelGroup: 'Organic Social', trafficClass: 'organic', sessions: 120, share: 0.04, conversions: 0, conversionsPerThousandSessions: 0, conversionsPerThousandSessionsDisplay: '0' },
  ]
  return {
    status: 'ready',
    unavailableReason: null,
    sessions: 3220,
    sharePct: 32.2,
    sharePctDisplay: '32.2%',
    paidSessions: 1500,
    paidShare: 0.466,
    conversions: 26,
    conversionRateAvailable: true,
    conversionRateUnavailableReason: null,
    countedEventNames: ['purchase'],
    minSessions: 1000,
    site: { sessions: 10000, conversions: 56, conversionsPerThousandSessions: 5.6, conversionsPerThousandSessionsDisplay: '5.6' },
    platforms: [
      socialPlatformRow({ key: 'facebook', platform: 'facebook', label: 'Facebook', sessions: 1620, paidSessions: 1500, conversions: 6, display: '3.7', rank: 2, enoughSessions: true, sources: facebookSources }),
      socialPlatformRow({ key: 'instagram', platform: 'instagram', label: 'Instagram', sessions: 1200, paidSessions: 0, conversions: 12, display: '9.9', rank: 1, enoughSessions: true }),
      socialPlatformRow({ key: 'shopmy', platform: 'shopmy', label: 'ShopMy', sessions: 400, paidSessions: 0, conversions: 8, display: '20.0', rank: null, enoughSessions: false }),
    ],
    daily: {
      series: [{ key: 'facebook', label: 'Facebook', sessions: 1620 }, { key: 'instagram', label: 'Instagram', sessions: 1200 }, { key: 'shopmy', label: 'ShopMy', sessions: 400 }],
      otherCount: 0,
      days: [{ date: '2026-03-31', sessions: 3220, values: { facebook: 1620, instagram: 1200, shopmy: 400 } }],
    },
    ...overrides,
  }
}

test('social platforms across every GA4 channel rank by the API conversions per 1,000 sessions', async () => {
  onTestFinished(mockConnectedGa({
    '/ga/traffic': () => jsonResponse(gaTrafficResponse({ socialPlatformPerformance: socialPlatformPerformance() })),
  }))

  renderActivitySection()

  fireEvent.click(await screen.findByRole('radio', { name: 'Social' }))
  expect(await screen.findByText('3.2K')).toBeTruthy()
  expect(screen.getByText('32.2% of all visits')).toBeTruthy()
  expect(screen.getByText('1.5K')).toBeTruthy()
  expect(screen.getByText('46.6% of social visits')).toBeTruthy()
  expect(screen.getByText('8.1 per 1,000 visits')).toBeTruthy()

  const table = await screen.findByRole('table', { name: 'Platforms' })
  const bodyRows = within(table).getAllByRole('row').slice(1)
  // Platforms follow the API's rank order, with under-threshold platforms last.
  expect(bodyRows.map(row => within(row).getAllByRole('cell')[0]!.textContent)).toEqual([
    'Instagram',
    'Facebook',
    'ShopMy',
  ])
  expect(within(bodyRows[0]!).getByText('9.9')).toBeTruthy()
  expect(within(bodyRows[1]!).getByText('3.7')).toBeTruthy()
  expect(within(bodyRows[2]!).getByText('Too few visits')).toBeTruthy()

  // An ad GA4 filed under Paid Other reads as Paid, with GA4's channel verbatim.
  fireEvent.click(within(table).getByRole('button', { name: 'Facebook' }))
  const sources = within(table).getByRole('table', { name: 'Facebook sources' })
  const adRow = within(sources).getByText('FB_Ads').closest('tr') as HTMLElement
  expect(within(adRow).getByText('Paid Other')).toBeTruthy()
  expect(within(adRow).getByText('Paid')).toBeTruthy()
})

test.each([
  { scenario: 'the same 1,500 sessions', totalSessions: 1500, medium: 'paidsocial', matched: true },
  { scenario: 'the same sessions since a rolling cutoff', totalSessions: 1500, medium: 'paidsocial', matched: true, openEnd: true },
  { scenario: 'an extra 150 sessions across hosts', totalSessions: 1650, medium: 'paidsocial', matched: false },
  { scenario: 'the same total for another medium', totalSessions: 1500, medium: 'referral', matched: false },
])('social landing pages check attribution when acquisition reports $scenario', async ({ totalSessions, medium, matched, openEnd }) => {
  const reads: URL[] = []
  const startDate = openEnd ? '2026-03-25' : '2026-03-02'
  const endDate = openEnd ? null : '2026-03-31'
  onTestFinished(mockConnectedGa({
    '/ga/traffic': () => jsonResponse(gaTrafficResponse({
      windowStart: startDate, windowEnd: endDate, periodStart: startDate, periodEnd: endDate, windowDays: openEnd ? null : 30,
      socialPlatformPerformance: socialPlatformPerformance(),
    })),
    '/ga/acquisition': url => {
      reads.push(url)
      return jsonResponse({
        source: 'ga4-acquisition', status: 'ready', error: null, syncedAt: '2026-03-31T12:00:00.000Z',
        scope: { project: 'test-project', attribution: 'project-only', unavailableDimensions: ['property', 'target', 'market'] },
        window: { startDate, endDate, window: 'all' },
        coverage: { earliestDate: '2026-03-02', latestDate: '2026-03-31' },
        filters: { channel: 'Paid Other', source: 'FB_Ads', medium, hostName: null, landingPage: null, pathPrefix: null },
        groupBy: ['landingPage'], channelGroups: ['Paid Other'], totalSessions, totalRows: 2, limit: 10, offset: 0,
        rows: [{ landingPage: '/offers', sessions: 1300 }, { landingPage: '/store', sessions: totalSessions - 1300 }],
      })
    },
  }))
  renderActivitySection()
  fireEvent.click(await screen.findByRole('radio', { name: 'Social' }))
  const table = await screen.findByRole('table', { name: 'Platforms' })
  fireEvent.click(within(table).getByRole('button', { name: 'Facebook' }))
  const source = within(table).getByText('FB_Ads').closest('tr') as HTMLElement
  expect(reads).toHaveLength(0)
  fireEvent.click(within(source).getByRole('button', { name: 'Landing pages' }))
  const sheet = within(await screen.findByRole('dialog', { name: 'Landing pages' }))
  if (matched) {
    const pages = await sheet.findByRole('table', { name: 'Attributed landing pages' })
    expect(within(pages).getByRole('row', { name: /\/offers 1,300/ })).toBeTruthy()
    expect(within(pages).getByRole('row', { name: /\/store 200/ })).toBeTruthy()
  } else {
    expect(await sheet.findByText(ACTIVITY_COPY.unmatchedDestinations)).toBeTruthy()
    expect(sheet.queryByRole('table')).toBeNull()
  }
  expect(Object.fromEntries(reads[0]!.searchParams)).toMatchObject({
    channel: 'Paid Other', source: 'FB_Ads', medium: 'paidsocial', groupBy: 'landingPage',
    startDate,
  })
  expect(reads[0]!.searchParams.get('endDate')).toBe(endDate)
  expect(reads[0]!.searchParams.has('window')).toBe(false)
})

test.each(['too few sessions', 'sessions before leads'])('social platforms withhold ranks with the API reason, and keep sessions and conversions (%s)', async reason => {
  const belowThreshold = reason === 'too few sessions'
  const withheld = socialPlatformPerformance(belowThreshold
    ? { minSessions: 2000 }
    : { conversionRateAvailable: false, conversionRateUnavailableReason: 'sessions-before-leads' })
  if (belowThreshold) {
    withheld.platforms = withheld.platforms.map(row => ({ ...row, rank: null, enoughSessions: false }))
  } else {
    withheld.platforms = withheld.platforms.map(row => ({ ...row, rank: null, conversionsPerThousandSessions: null, conversionsPerThousandSessionsDisplay: '\u2014' }))
    withheld.site = { ...withheld.site, conversionsPerThousandSessions: null, conversionsPerThousandSessionsDisplay: '\u2014' }
  }
  onTestFinished(mockConnectedGa({
    '/ga/traffic': url => jsonResponse(gaTrafficResponse({
      socialPlatformPerformance: trafficWindowOf(url) === '180d' ? withheld : socialPlatformPerformance(),
    })),
  }))

  renderActivitySection()

  fireEvent.click(await screen.findByRole('radio', { name: 'Social' }))
  await screen.findByRole('table', { name: 'Platforms' })
  fireEvent.click(screen.getByRole('button', { name: 'Last 30 days' }))
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Last 180 days' }))

  const table = await screen.findByRole('table', { name: 'Platforms' })
  await waitFor(() => {
    const rows = within(table).getAllByRole('row').slice(1)
    expect(rows.map(row => within(row).getAllByRole('cell')[0]!.textContent)).toEqual([
      'Facebook',
      'Instagram',
      'ShopMy',
    ])
  })
  const bodyRows = within(table).getAllByRole('row').slice(1)
  // Sessions order when nothing is ranked, and conversions still shown.
  expect(within(bodyRows[1]!).getByText('12')).toBeTruthy()
  if (belowThreshold) {
    const label = within(bodyRows[1]!).getByText('Too few visits')
    expect(label.getAttribute('title')).toBe(ACTIVITY_COPY.tooFewSessions(2000))
    expect(within(table).queryByText('Not measured')).toBeNull()
  } else {
    expect(within(bodyRows[1]!).getByText('Not measured')).toBeTruthy()
  }
})

test('the site traffic span names a year wherever it leaves the current one', async () => {
  pinClockIn2026()
  // A 90-day window that starts on New Year's Eve, against the 91 days before
  // it, which all fall in the year before.
  onTestFinished(mockConnectedGa({
    '/projects/test-project/ga/overview': () => jsonResponse(gaOverviewResponse({
      window: '90d', current: OVERVIEW_SPANS['90d'], previous: { startDate: '2025-10-01', endDate: '2025-12-30' },
    })),
  }))
  renderActivitySection()
  expect(await screen.findByText('Google Analytics, Dec 31, 2025 to Mar 30')).toBeTruthy()
  expect(screen.getByRole('tab', { name: /Visits .*from Oct 1 to Dec 30, 2025/ })).toBeTruthy()
})

test('a completed external sync refreshes Amplitude counts on return without a reconnect', async () => {
  pinClockIn2026()
  const source = { provider: 'amplitude', displayName: 'Amplitude', countUnit: 'page_views', targetKey: null }
  const connectedAt = '2026-03-31T09:00:00Z'
  const date = '2026-03-31'
  let finished = false
  onTestFinished(mockConnectedGa({
    '/web-analytics/status': () => jsonResponse({ connections: [{
      ...source, connectedAt, updatedAt: connectedAt, settings: { region: 'us' },
      lastSync: { runId: 'sync-87', status: finished ? 'completed' : 'running', startedAt: '2026-03-31T11:00:00Z',
        finishedAt: finished ? '2026-03-31T11:01:00Z' : null, error: null },
      dataFrom: finished ? date : null, dataThrough: finished ? date : null,
    }] }),
    '/measurement-plan': () => jsonResponse({ active: null }),
    '/web-analytics/ai-referrals': () => jsonResponse({
      ...source, attribution: 'connection', unattributedAiReferrals: null,
      range: { window: '30d', startDate: '2026-03-02', endDate: date },
      lastSyncedAt: finished ? '2026-03-31T11:01:00Z' : null, measuredDays: finished ? 1 : 0, incompleteDays: 0,
      totals: finished ? { aiReferrals: 37, siteTotal: 200, aiShare: 0.185 } : { aiReferrals: 0, siteTotal: null, aiShare: null },
      engines: finished ? [{ engine: 'chatgpt', label: 'ChatGPT', count: 37, share: 1 }] : [],
      sources: finished ? [{ signal: 'referrer', source: 'chatgpt.com', engine: 'chatgpt', count: 37 }] : [],
      landingPages: finished ? [{ host: 'example.com', landingPage: '/rooms', count: 37 }] : [], landingPagesTotal: finished ? 1 : 0,
      days: Array.from({ length: 30 }, (_, i) => {
        const measured = finished && i === 29
        return { date: '2026-03-' + String(i + 2).padStart(2, '0'), measured, complete: measured,
          aiReferrals: measured ? 37 : null, siteTotal: measured ? 200 : null, byEngine: measured ? { chatgpt: 37 } : {} }
      }),
    }),
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } })
  render(<QueryClientProvider client={client}><ActivitySection projectName="test-project" /></QueryClientProvider>)
  fireEvent.change(await screen.findByRole('combobox', { name: 'Analytics source' }), { target: { value: 'amplitude' } })
  await screen.findByText(/No complete days in this period/)
  finished = true
  document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
  const label = await screen.findByText('AI-referred page views', { selector: 'dt' })
  expect(label.nextElementSibling?.textContent).toBe('37')
  // The period reads in calendar days and the sync as a moment, in the one date style.
  expect(screen.getByText('Mar 2 to Mar 31 · Last sync Mar 31')).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Site traffic' })).toBeNull()
})

test('top time picker reloads every GA surface, social included, from the same window', async () => {
  const seen = new Set<string>()
  const platforms = {
    '7d': { label: 'LinkedIn', platform: 'linkedin', source: 'linkedin.com', sessions: 7 },
    '30d': { label: 'Facebook', platform: 'facebook', source: 'facebook.com', sessions: 30 },
    '90d': { label: 'X', platform: 'x', source: 'x.com', sessions: 90 },
    '180d': { label: 'Instagram', platform: 'instagram', source: 'instagram.com', sessions: 180 },
  } as const
  const surfaces = ['traffic', 'ai-referral-daily', 'overview'] as const
  let failing = false

  onTestFinished(mockFetch((url) => {
    const parsed = new URL(url, window.location.origin)
    if (parsed.pathname.endsWith('/api/v1/status')) return jsonResponse({ projects: [] })
    if (parsed.pathname.endsWith('/web-analytics/status')) return jsonResponse({ connections: [] })
    if (parsed.pathname.endsWith('/projects/test-project/ga/status')) return jsonResponse(GA_STATUS)
    if (parsed.pathname.endsWith('/projects/test-project/ga/search-landing-pages')) return jsonResponse(EMPTY_SEARCH_LANDING)
    if (parsed.pathname.endsWith('/ga/social-referral-history')) throw new Error('the Social section reads /ga/traffic only')
    const surface = surfaces.find(candidate => parsed.pathname.endsWith(`/ga/${candidate}`))
    if (!surface) throw new Error(`Unexpected fetch: ${url}`)
    // Traffic follows the overview's span for the window, so it is keyed by that span.
    const windowKey = (surface === 'traffic' ? trafficWindowOf(parsed) : parsed.searchParams.get('window')) as keyof typeof platforms
    if (failing) return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Database is busy' } }, 500)
    seen.add(`${surface}:${windowKey}`)
    if (surface === 'ai-referral-daily') return jsonResponse(EMPTY_AI_DAILY_RESPONSE)
    if (surface === 'overview') return jsonResponse(gaOverviewResponse({ window: windowKey, current: OVERVIEW_SPANS[windowKey] }))
    const selected = platforms[windowKey]
    const row = { source: selected.source, medium: 'social', channelGroup: 'Organic Social', sessions: selected.sessions, share: 1 }
    return jsonResponse(gaTrafficResponse({
      socialReferrals: [row],
      socialPlatforms: [{ platform: selected.platform, label: selected.label, sessions: selected.sessions, organicSessions: selected.sessions, paidSessions: 0, share: 1, sources: [row] }],
      socialSessions: selected.sessions,
    }))
  }))

  const assertWindow = async (windowKey: keyof typeof platforms) => {
    await waitFor(() => {
      for (const surface of surfaces) expect(seen.has(`${surface}:${windowKey}`)).toBe(true)
      const table = screen.getByRole('table', { name: 'Platforms' })
      expect(within(table).getByText(platforms[windowKey].label)).toBeTruthy()
    })
  }

  renderActivitySection()
  await screen.findByRole('tablist', { name: 'Site traffic figures' })
  fireEvent.click(screen.getByRole('radio', { name: 'Social' }))
  await assertWindow('30d')

  const menuLabels = {
    '7d': 'Last 7 days',
    '90d': 'Last 90 days',
    '180d': 'Last 180 days',
  } as const
  let triggerLabel = 'Last 30 days'
  const pick = (window: keyof typeof menuLabels) => {
    fireEvent.click(screen.getByRole('button', { name: triggerLabel }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: menuLabels[window] }))
    triggerLabel = menuLabels[window]
  }
  // A period that did not load never shows the numbers of the one before it.
  failing = true
  pick('7d')
  const alert = (await screen.findByText('Could not load Google Analytics')).closest('[role="alert"]') as HTMLElement
  expect(screen.queryByText(platforms['30d'].label)).toBeNull()
  failing = false
  fireEvent.click(within(alert).getByRole('button', { name: /again|Retry/ }))
  await assertWindow('7d')
  for (const window of ['90d', '180d'] as const) {
    pick(window)
    await assertWindow(window)
  }
  expect(screen.getByRole('button', { name: 'Last 180 days' })).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Visitors' }))
  expect(screen.getByRole('checkbox', { name: '180 days before' })).toBeTruthy()
  expect(screen.getByRole('tab', { name: /^Visits .*from Jan 30 to Feb 28/ })).toBeTruthy()
})

/**
 * The panel is a SIBLING of the GA4 click-through panel, never a child. That
 * panel early-returns a connect prompt when no property is bound, so a
 * server-fed chart nested inside it would vanish for exactly the projects it
 * serves: server-side traffic needs no GA4 at all.
 *
 * Mounted standalone here, with no GA4 fetch stubbed at all, which is the
 * strongest form of that claim: the panel cannot be reading GA4 state.
 */
test('AI traffic history renders server data even when the GA4 overlay fails', async () => {
  const restoreFetch = mockFetch((url) => {
    // The GA4 overlay is decoration on a server-fed chart. If it 500s the panel
    // must still render every server number, because server-side traffic needs
    // no GA4 at all and this panel is the only place it is charted.
    if (url.split('?')[0]!.endsWith('/ga/ai-referral-daily')) {
      return new Response('nope', { status: 500 })
    }
    if (url.split('?')[0]!.endsWith('/projects/test-project/traffic/events')) {
      return jsonResponse({
        events: [],
        eventRows: { total: 0, returned: 0, truncated: false },
        totals: { crawlerHits: 30, crawlerContentHits: 12, aiUserFetchHits: 7, aiReferralHits: 5, aiReferralLandedHits: 4 },
        series: {
          granularity: 'day',
          points: [
            { bucket: '2026-08-01', crawlerHits: 20, crawlerContentHits: 8, aiUserFetchHits: 3, aiReferralHits: 3, aiReferralLandedHits: 2 },
            { bucket: '2026-08-02', crawlerHits: 10, crawlerContentHits: 4, aiUserFetchHits: 4, aiReferralHits: 2, aiReferralLandedHits: 2 },
          ],
        },
      })
    }
    throw new Error(`unexpected fetch in this test: ${url}`)
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
    </QueryClientProvider>,
  )

  expect(await screen.findByText(AI_TRAFFIC_HISTORY_COPY.crawlers)).toBeTruthy()

  // The tiles must read the HONEST fields: content crawls (12), not the 30 that
  // counts robots and sitemaps; landed visits (4), not the 5 that counts
  // redirect hops. Scoped per tile, because the Last 24h strip repeats these
  // same figures for the newest day and an unscoped query is ambiguous.
  const tileFor = (label: string) =>
    screen.getByText(label).closest('div') as HTMLElement
  expect(within(tileFor(AI_TRAFFIC_HISTORY_COPY.crawlers)).getByText('12')).toBeTruthy()
  // That total counts search engine crawlers too, so its name never claims AI alone.
  expect(screen.queryByText('AI crawlers')).toBeNull()
  // Its help says the crawled-paths list is not the same requests: that list
  // keeps the robots.txt and sitemap fetches this total leaves out.
  expect(screen.getByRole('button', { name: /Landing pages, All crawlers, lists the paths they fetched most, robots\.txt and sitemaps included\.$/ })).toBeTruthy()
  expect(within(tileFor('AI page fetches')).getByText('7')).toBeTruthy()
  expect(within(tileFor('AI visitors')).getByText('4')).toBeTruthy()
  // The inflated figures must appear nowhere: not in a tile, not in the strip.
  expect(screen.queryByText('30')).toBeNull()
  expect(screen.queryByText('5')).toBeNull()

  // The source toggle exists and does not require GA4 to have loaded.
  expect(screen.getByRole('group', { name: /Visit measurement source/i })).toBeTruthy()
})

/**
 * Review finding: a failed request and a quiet window were both rendered as "no
 * activity". The API densifies the window, so a measured-but-empty range returns
 * zero-valued points, not none. These pin the three states apart.
 */
test('AI traffic history separates a failed request from a measured-empty window', async () => {
  const restoreFetch = mockFetch((url) => {
    if (url.split('?')[0]!.endsWith('/projects/test-project/traffic/events')) {
      return new Response('boom', { status: 500 })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
    </QueryClientProvider>,
  )

  // An error must never read as a measured zero.
  expect(await screen.findByText(/Could not load AI traffic history/i)).toBeTruthy()
  expect(screen.getByRole('button', { name: /not a reading of zero activity/i })).toBeTruthy()
  expect(screen.queryByText(/No AI activity recorded/i)).toBeNull()
})

test('AI traffic history reports a measured-empty window as measured, not unconnected', async () => {
  const restoreFetch = mockFetch((url) => {
    if (url.split('?')[0]!.endsWith('/projects/test-project/traffic/events')) {
      return jsonResponse({
        events: [],
        eventRows: { total: 0, returned: 0, truncated: false },
        totals: { crawlerHits: 0, crawlerContentHits: 0, aiUserFetchHits: 0, aiReferralHits: 0, aiReferralLandedHits: 0 },
        // Densified: the window WAS measured, it just held nothing. coverageStart
        // is what makes that claim; without it the honest read is "never recorded".
        series: {
          granularity: 'day',
          coverageStart: '2026-07-01T00:00:00.000Z',
          trends: { crawlerContentHits: null, aiUserFetchHits: null, aiReferralLandedHits: null },
          points: [
            { bucket: '2026-08-01', crawlerHits: 0, crawlerContentHits: 0, aiUserFetchHits: 0, aiReferralHits: 0, aiReferralLandedHits: 0, measured: true },
            { bucket: '2026-08-02', crawlerHits: 0, crawlerContentHits: 0, aiUserFetchHits: 0, aiReferralHits: 0, aiReferralLandedHits: 0, measured: true },
          ],
        },
      })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
    </QueryClientProvider>,
  )

  expect(await screen.findByText(/No AI activity recorded in this period/i)).toBeTruthy()
  // Points exist, so this is NOT the "no source connected" case.
  expect(screen.queryByText(/No server-side traffic source connected/i)).toBeNull()
  expect(screen.queryByText(/Could not load/i)).toBeNull()
})

test.each([true, false])('viewer access removes GA4 management from the same report (connected: %s)', async connected => {
  onTestFinished(mockConnectedGa({
    '/ga/status': () => jsonResponse(connected
      ? { ...GA_STATUS, lastSyncedAt: null }
      : { connected: false, propertyId: null, clientEmail: null, lastSyncedAt: null, revision: 'disconnected' }),
    '/ga/overview': () => jsonResponse(gaOverviewResponse({ totals: overviewValues(), previousTotals: overviewValues(), changePct: overviewValues(), syncedAt: null })),
    '/ga/traffic': () => jsonResponse(gaTrafficResponse({ totalSessions: 0, lastSyncedAt: null })),
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const rootRoute = createRootRoute({ component: () => <ClickThroughActivity projectName="test-project" /> })
  const settingsRoute = createRoute({ getParentRoute: () => rootRoute, path: '/projects/$projectName/settings' })
  const router = createRouter({
    routeTree: rootRoute.addChildren([settingsRoute]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  const view = (role: 'admin' | 'viewer') => (
    <QueryClientProvider client={client}>
      <AccountProvider account={{ name: 'Analyst', role }}>
        <RouterProvider router={router} />
      </AccountProvider>
    </QueryClientProvider>
  )
  const { rerender } = render(view('admin'))
  if (connected) {
    expect(await screen.findByRole('button', { name: 'Sync from GA4' })).toBeTruthy()
    rerender(view('viewer'))
    expect(screen.getByText('No Google Analytics data yet')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Sync from GA4' })).toBeNull()
  } else {
    expect(await screen.findByRole('link', { name: 'Connect Google Analytics' })).toBeTruthy()
    rerender(view('viewer'))
    expect(screen.getByText('Google Analytics is not connected')).toBeTruthy()
    expect(screen.queryByRole('link', { name: 'Connect Google Analytics' })).toBeNull()
  }
})

test('the Google picker sends its original review and refreshes the property after a conflict without syncing', async () => {
  let changed = false
  const writes: unknown[] = []
  onTestFinished(mockFetch((url, init) => {
    const path = new URL(url).pathname
    if (path.endsWith('/ga/status')) return jsonResponse(changed ? GA_STATUS : {
      connected: false, propertyId: null, authMethod: null, clientEmail: null, lastSyncedAt: null, revision: 'empty-selection',
    })
    if (path.endsWith('/google/connections')) return jsonResponse([{ connectionType: 'ga4', propertyId: null }])
    if (path.endsWith('/settings')) return jsonResponse({ google: { configured: false, builtInSources: ['gsc', 'ga4'] } })
    if (init?.method === 'POST') {
      writes.push(JSON.parse(String(init.body)))
      return jsonResponse({ error: { code: 'CONFLICT', message: 'The GA4 connection changed.', details: { reason: 'ga4-connection-changed' } } }, 409)
    }
    throw new Error(`Unexpected analytics request: ${url}`)
  }))
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <Ga4Management projectName="test-project" />
  </QueryClientProvider>)
  fireEvent.click(await screen.findByRole('button', { name: 'Connect with Google' }))
  fireEvent.change(await screen.findByLabelText('GA4 Property ID'), { target: { value: '123456' } })
  expect(await screen.findByRole('button', { name: /^Saves you a lot of time/ })).toBeTruthy()
  changed = true
  fireEvent.click(screen.getByRole('button', { name: 'Connect GA4' }))
  await waitFor(() => expect(writes).toEqual([{ propertyId: '123456', expectedRevision: 'empty-selection' }]))
  expect(await screen.findByText(GA_STATUS.propertyId)).toBeTruthy()
  expect(screen.getByRole('alert').textContent).toContain('The GA4 connection changed')
  expect(writes).toHaveLength(1)
})

test('GA4 disconnect reviews the active property again before removing it', async () => {
  let current = GA_STATUS
  const deletes: string[] = []
  onTestFinished(mockFetch((url, init) => {
    if (url.endsWith('/ga/status')) return jsonResponse(current)
    if (new URL(url).pathname.endsWith('/ga/disconnect') && init?.method === 'DELETE') {
      deletes.push(new URL(url).searchParams.get('expectedRevision') ?? 'missing')
      return new Response(null, { status: 204 })
    }
    throw new Error(`Unexpected analytics setup request: ${url}`)
  }))
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <AccountProvider account={{ name: 'Operator', role: 'admin' }}>
      <Ga4Management projectName="test-project" />
    </AccountProvider>
  </QueryClientProvider>)
  const open = async () => fireEvent.click(await screen.findByRole('button', { name: 'Disconnect' }))
  const confirm = async () => fireEvent.click(await screen.findByRole('button', { name: 'Disconnect GA4' }))
  await open()
  expect(screen.getByRole('dialog').textContent).toContain(GA_STATUS.propertyId)
  current = { ...GA_STATUS, propertyId: '733121', revision: 'new-version' }
  await confirm()
  await screen.findByText(/The GA4 connection changed/)
  expect(deletes).toEqual([])
  await open()
  expect(screen.getByRole('dialog').textContent).toContain('733121')
  await confirm()
  await waitFor(() => expect(deletes).toEqual(['new-version']))
})

test('the traffic range picker survives a disconnected GA4', async () => {
  const restoreFetch = mockFetch((url) => {
    const urlPath = url.split('?')[0]!
    if (urlPath.endsWith('/ga/status')) {
      return jsonResponse({ connected: false, propertyId: null, clientEmail: null, lastSyncedAt: null, revision: 'disconnected' })
    }
    if (urlPath.endsWith('/web-analytics/status')) return jsonResponse({ connections: [] })
    return jsonResponse({})
  })
  onTestFinished(restoreFetch)

  renderActivityWithRouter(<ActivitySection projectName="test-project" window="30d" />)

  await screen.findByText('Google Analytics is not connected')
  expect(screen.getByRole('button', { name: 'Last 30 days' })).toBeTruthy()
})

test('Back closes a full list that a click had opened', async () => {
  onTestFinished(mockConnectedGa({
    '/ga/traffic': () => jsonResponse(gaTrafficResponse({
      ...AI_TRAFFIC,
      aiReferralLandingPages: Array.from({ length: 6 }, (_, index) => ({ ...AI_TRAFFIC.aiReferralLandingPages[0]!, landingPage: `/page-${index}` })),
    })),
  }))
  renderActivitySection(<ActivityWithAddress />)
  fireEvent.click(await screen.findByRole('button', { name: 'All 6 pages' }))
  expect(await screen.findByRole('button', { name: 'Back to Activity' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Browser back' }))
  expect(await screen.findByRole('tablist', { name: 'Site traffic figures' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Back to Activity' })).toBeNull()
})

/**
 * Regression: this panel took the whole Activity page down in production with
 * "Cannot read properties of undefined (reading 'toLocaleString')".
 *
 * Cause was version skew, not bad data. A deploy put this client in front of an
 * API that predates `crawlerContentHits` / `measured` on the series, and the
 * Last 24h strip dereferenced a field the schema says is required. The schema is
 * a promise about the code, not about the server that happens to be running.
 *
 * The fixture is deliberately an OLD-SHAPE payload: the four fields the API used
 * to return, and nothing else.
 */
test('AI traffic history survives an API older than the client', async () => {
  const restoreFetch = mockFetch((url) => {
    if (url.split('?')[0]!.endsWith('/ga/ai-referral-daily')) return jsonResponse({ days: [], sources: [], totalSessions: 0, totalPaidSessions: 0, totalOrganicSessions: 0 })
    if (url.split('?')[0]!.endsWith('/projects/test-project/traffic/events')) {
      return jsonResponse({
        events: [],
        eventRows: { total: 0, returned: 0, truncated: false },
        totals: { crawlerHits: 30, aiUserFetchHits: 7, aiReferralHits: 5, aiReferralLandedHits: 4 },
        series: {
          granularity: 'day',
          // No crawlerContentHits. No measured. No trends. No coverageStart.
          points: [
            { bucket: '2026-08-01', crawlerHits: 20, aiUserFetchHits: 3, aiReferralHits: 3, aiReferralLandedHits: 2 },
            { bucket: '2026-08-02', crawlerHits: 10, aiUserFetchHits: 4, aiReferralHits: 2, aiReferralLandedHits: 2 },
          ],
        },
      })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
    </QueryClientProvider>,
  )

  // It must RENDER, not throw. The crawler tile degrades to 0 because the old
  // API cannot answer it; the fields that do exist still read correctly.
  expect(await screen.findByText('Latest day (UTC)')).toBeTruthy()
  const tileFor = (label: string) =>
    screen.getByText(label).closest('div') as HTMLElement
  expect(within(tileFor('AI page fetches')).getByText('7')).toBeTruthy()
  expect(within(tileFor('AI visitors')).getByText('4')).toBeTruthy()

  // A missing `measured` must not paint the whole range as unmeasured.
  expect(screen.queryByText('not measured')).toBeNull()
})

/**
 * One thing the mock specified that shipped late, pinned so it cannot quietly
 * revert: every chart carries a legend.
 * Without a legend the only thing naming a series is the hover tooltip, so a
 * glance cannot tell the lines apart.
 */
test('AI traffic charts name their series and keep every y label whole', async () => {
  const restoreFetch = mockFetch((url) => {
    if (url.split('?')[0]!.endsWith('/ga/ai-referral-daily')) return jsonResponse({ days: [], sources: [], totalSessions: 0, totalPaidSessions: 0, totalOrganicSessions: 0 })
    if (url.split('?')[0]!.endsWith('/projects/test-project/traffic/events')) {
      return jsonResponse({
        events: [], eventRows: { total: 0, returned: 0, truncated: false },
        totals: { crawlerHits: 20, crawlerContentHits: 12, aiUserFetchHits: 7, aiReferralHits: 5, aiReferralLandedHits: 4 },
        series: {
          granularity: 'day', coverageStart: '2026-08-01',
          points: [
            { bucket: '2026-08-01', crawlerHits: 10, crawlerContentHits: 8, aiUserFetchHits: 3, aiReferralHits: 3, aiReferralLandedHits: 2, measured: true },
            { bucket: '2026-08-02', crawlerHits: 10, crawlerContentHits: 4, aiUserFetchHits: 4, aiReferralHits: 2, aiReferralLandedHits: 2, measured: true },
          ],
          trends: { crawlerContentHits: null, aiUserFetchHits: null, aiReferralLandedHits: null },
        },
      })
    }
    throw new Error(`unexpected fetch: ${url}`)
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
    </QueryClientProvider>,
  )

  await screen.findByText(AI_TRAFFIC_HISTORY_COPY.crawlers)
  // The machines chart carries a legend; each visits panel names its count.
  expect(screen.getAllByTestId('chart-legend').length).toBe(1)
  expect(within(screen.getByRole('group', { name: 'Visits, server' })).getByText('Visits, server')).toBeTruthy()
  // GA4 recorded nothing here, so Both draws no empty GA4 panel.
  expect(screen.queryByRole('group', { name: 'Visits, GA4' })).toBeNull()
  // Four-digit ticks read compactly on every chart, so the gutter holds them,
  // and exactly: a 1,050 gridline is not labelled 1.1K.
  for (const axis of screen.getAllByTestId('y-axis')) {
    expect([axis.getAttribute('data-tick-4000'), axis.getAttribute('data-tick-1050')]).toEqual(['4.0K', '1.05K'])
  }
})

/**
 * Server visits before the API's `aiReferralCountingChangedAt` were counted by
 * an older rule that also counted a visitor's later pages, and can read many
 * times high. The chart keeps them, bands them where the server line is drawn,
 * and says so on the visitors total; GA4 never used that rule, so its view
 * carries no band.
 */
test('AI traffic history bands server visits counted by the older rule', async () => {
  const days = ['2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05']
  for (const changedAt of ['2026-11-02T18:31:33.000Z', null]) {
    const restoreFetch = mockFetch((url) => {
      const path = url.split('?')[0]!
      if (path.endsWith('/ga/ai-referral-daily')) return jsonResponse({ days: [], sources: [], totalSessions: 0, totalPaidSessions: 0, totalOrganicSessions: 0 })
      if (path.endsWith('/projects/test-project/traffic/events')) {
        return jsonResponse({
          events: [], eventRows: { total: 0, returned: 0, truncated: false },
          totals: { crawlerHits: 60, crawlerContentHits: 60, aiUserFetchHits: 6, aiReferralHits: 336, aiReferralLandedHits: 336 },
          series: {
            granularity: 'day', coverageStart: '2026-08-16T18:00:00.000Z', aiReferralCountingChangedAt: changedAt,
            trends: { crawlerContentHits: null, aiUserFetchHits: null, aiReferralLandedHits: null },
            points: days.map((bucket, i) => ({
              bucket, crawlerHits: 10, crawlerContentHits: 10, aiUserFetchHits: 1,
              aiReferralHits: i < 3 ? 100 : 2, aiReferralLandedHits: i < 3 ? 100 : 2, measured: true,
            })),
          },
        })
      }
      return jsonResponse({ sources: [{ id: 's1', status: 'connected' }] })
    })

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
      </QueryClientProvider>,
    )
    const visitorsTile = (await screen.findByText(AI_TRAFFIC_HISTORY_COPY.visitors)).closest('div') as HTMLElement

    if (changedAt) {
      // Raw totals and their caveat remain; the historical band has no caption.
      expect(within(visitorsTile).getByText('336')).toBeTruthy()
      expect(within(visitorsTile).getByText(AI_TRAFFIC_HISTORY_COPY.visitorsOlderDetail)).toBeTruthy()
      const band = screen.getByTestId('reference-area')
      expect(band.getAttribute('data-from')).toBe('2026-10-31')
      expect(band.getAttribute('data-to')).toBe('2026-11-02')
      expect(band.textContent).toBe('')
      // The older count is its own faded series, keyed as reading high.
      const serverPanel = screen.getByRole('group', { name: 'Visits, server' })
      expect(within(serverPanel).getByTestId('dots-serverOlder')).toBeTruthy()
      expect(within(serverPanel).getByText('Older count, may read high')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'GA4' }))
      expect(screen.queryAllByTestId('reference-area')).toEqual([])
    } else {
      expect(within(visitorsTile).getByText(AI_TRAFFIC_HISTORY_COPY.visitorsDetail)).toBeTruthy()
      expect(screen.queryAllByTestId('reference-area')).toEqual([])
      expect(screen.queryByTestId('dots-serverOlder')).toBeNull()
      expect(screen.queryByText('Older count, may read high')).toBeNull()
    }
    cleanup()
    restoreFetch()
  }
})

/**
 * Review finding: once the older and newer server counts became separate
 * lines, a count with one day in view had no neighbour to join and drew
 * nothing in Days, while the key still listed it. A lone day of either count
 * is a dot; a run of days stays a line.
 */
test('Days view draws a lone older or newer server day as a dot', async () => {
  const days = ['2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05']
  for (const { changedAt, older, newer } of [
    // Changed on the first day shown: the older count holds that day alone.
    { changedAt: '2026-10-31T18:31:33.000Z', older: [['0', '0.4']], newer: [] },
    // Changed on the day before the last: the newer count holds the last day alone.
    { changedAt: '2026-11-04T18:31:33.000Z', older: [], newer: [['5', '1']] },
  ]) {
    const restoreFetch = mockFetch((url) => {
      const path = url.split('?')[0]!
      if (path.endsWith('/ga/ai-referral-daily')) return jsonResponse({ days: [], sources: [], totalSessions: 0, totalPaidSessions: 0, totalOrganicSessions: 0 })
      if (path.endsWith('/projects/test-project/traffic/events')) {
        return jsonResponse({
          events: [], eventRows: { total: 0, returned: 0, truncated: false },
          totals: { crawlerHits: 60, crawlerContentHits: 60, aiUserFetchHits: 6, aiReferralHits: 60, aiReferralLandedHits: 60 },
          series: {
            granularity: 'day', coverageStart: '2026-08-16T18:00:00.000Z', aiReferralCountingChangedAt: changedAt,
            trends: { crawlerContentHits: null, aiUserFetchHits: null, aiReferralLandedHits: null },
            points: days.map(bucket => ({
              bucket, crawlerHits: 10, crawlerContentHits: 10, aiUserFetchHits: 1, aiReferralHits: 10, aiReferralLandedHits: 10, measured: true,
            })),
          },
        })
      }
      return jsonResponse({ sources: [{ id: 's1', status: 'connected' }] })
    })

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
      </QueryClientProvider>,
    )
    const serverPanel = await screen.findByRole('group', { name: 'Visits, server' })
    const dots = (dataKey: string) => [...within(serverPanel).getByTestId(`dots-${dataKey}`).querySelectorAll('circle')]
      .map(circle => [circle.getAttribute('cx'), circle.getAttribute('fill-opacity')])
    expect(dots('serverOlder'), changedAt).toEqual(older)
    expect(dots('aiReferralLandedHits'), changedAt).toEqual(newer)
    cleanup()
    restoreFetch()
  }
})

/** The x of every count-change line the charts draw, in document order. */
const changeMarkers = () => [...document.querySelectorAll('[data-marker]')].map((marker) => marker.getAttribute('data-marker'))

/** What a hover names one series on each bucket, in bucket order. */
const hoverLabels = (dataKey: string) => [...document.querySelectorAll(`[data-testid="chart-tooltip"] [data-series="${dataKey}"]`)]
  .map((entry) => [entry.getAttribute('data-bucket'), entry.getAttribute('data-label')])

/**
 * Page fetches before the API's `aiUserFetchCountingChangedAt`, the end of the
 * last hour a browser agent's requests were counted under older rules, can read
 * high or low. The page fetches total says so, a line marks the last such day
 * wherever page fetches are drawn, and a hover names that day's fetches and the
 * ones before it the older count. A change at midnight leaves the day it begins
 * counted the new way. The visitors total, counted by its own rule, says nothing.
 */
test('AI traffic history marks page fetches counted before browser agents counted page loads only', async () => {
  const days = ['2026-10-31', '2026-11-01', '2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05']
  const older = AI_TRAFFIC_HISTORY_COPY.olderPageFetchesSeries
  const current = AI_TRAFFIC_HISTORY_COPY.pageFetchesSeries
  for (const { changedAt, through } of [
    { changedAt: '2026-11-02T10:00:00.000Z', through: '2026-11-02' },
    { changedAt: '2026-11-03T00:00:00.000Z', through: '2026-11-02' },
    { changedAt: null, through: null },
  ]) {
    const restoreFetch = mockFetch((url) => {
      const path = url.split('?')[0]!
      if (path.endsWith('/ga/ai-referral-daily')) return jsonResponse({ days: [], sources: [], totalSessions: 0, totalPaidSessions: 0, totalOrganicSessions: 0 })
      if (path.endsWith('/projects/test-project/traffic/events')) {
        return jsonResponse({
          events: [], eventRows: { total: 0, returned: 0, truncated: false },
          totals: { crawlerHits: 60, crawlerContentHits: 60, aiUserFetchHits: 69, aiReferralHits: 12, aiReferralLandedHits: 12 },
          series: {
            granularity: 'day', coverageStart: '2026-08-16T18:00:00.000Z', aiUserFetchCountingChangedAt: changedAt,
            trends: { crawlerContentHits: null, aiUserFetchHits: null, aiReferralLandedHits: null },
            points: days.map((bucket, i) => ({
              bucket, crawlerHits: 10, crawlerContentHits: 10, aiUserFetchHits: i < 3 ? 20 : 3,
              aiReferralHits: 2, aiReferralLandedHits: 2, measured: true,
            })),
          },
        })
      }
      return jsonResponse({ sources: [{ id: 's1', status: 'connected' }] })
    })

    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={queryClient}>
        <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
      </QueryClientProvider>,
    )
    const fetchesTile = (await screen.findByText(AI_TRAFFIC_HISTORY_COPY.pageFetches)).closest('div') as HTMLElement
    const visitorsTile = screen.getByText(AI_TRAFFIC_HISTORY_COPY.visitors).closest('div') as HTMLElement

    expect(within(fetchesTile).getByText('69')).toBeTruthy()
    expect(within(fetchesTile).getByText(through ? AI_TRAFFIC_HISTORY_COPY.pageFetchesOlderDetail : AI_TRAFFIC_HISTORY_COPY.pageFetchesDetail)).toBeTruthy()
    expect(within(fetchesTile).getByRole('button', { name: AI_TRAFFIC_HISTORY_COPY.pageFetchesTooltip(through) })).toBeTruthy()
    expect(within(visitorsTile).getByText(AI_TRAFFIC_HISTORY_COPY.visitorsDetail)).toBeTruthy()
    // Marked with a line, not a band: the crawler series beside it never changed.
    expect(screen.queryAllByTestId('reference-area')).toEqual([])
    expect(changeMarkers(), String(changedAt)).toEqual(through ? [through] : [])
    expect(hoverLabels('aiUserFetchHits'), String(changedAt)).toEqual(through
      ? [['2026-10-31', older], ['2026-11-01', older], ['2026-11-02', older], ['2026-11-03', current], ['2026-11-04', current], ['2026-11-05', current]]
      : days.map((day) => [day, current]))
    if (through) {
      // Hidden page fetches take their marker with them.
      fireEvent.click(screen.getByRole('checkbox', { name: AI_TRAFFIC_HISTORY_COPY.pageFetchesSeries }))
      expect(changeMarkers()).toEqual([])
    }
    cleanup()
    restoreFetch()
  }
})

/**
 * GA4 counted AI sessions the same way the whole time, so its server-fitted
 * trend is drawn wherever the GA4 line is: Both and GA4, never Server.
 */
/**
 * Months read the long view the monthly report draws: visits by calendar month,
 * part months (recording began inside one, or it is still running) drawn
 * hollow off the line, and the newest complete month's figures in one strip,
 * all as the API reports them.
 */
test('AI traffic history shows visits by month', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-06T12:00:00.000Z'))
  onTestFinished(() => vi.useRealTimers())
  const months = ['2026-04', '2026-05', '2026-06', '2026-07', '2026-08', '2026-09', '2026-10', '2026-11']
  const restoreFetch = mockFetch((url) => {
    const [path, query = ''] = url.split('?') as [string, string?]
    if (path.endsWith('/ga/status')) return jsonResponse({ connected: true, propertyId: 'p', clientEmail: null, lastSyncedAt: null })
    if (path.endsWith('/ga/ai-referral-daily')) {
      if (!query.includes('startDate=')) return jsonResponse({ days: [], sources: [], totalSessions: 0, totalPaidSessions: 0, totalOrganicSessions: 0 })
      return jsonResponse({
        days: [], sources: [], totalSessions: 0, totalPaidSessions: 0, totalOrganicSessions: 0,
        months: [
          { month: '2026-03', sessions: null, complete: false, engines: [] },
          { month: '2026-04', sessions: 46, complete: false, engines: [] },
          ...[['2026-05', 86], ['2026-06', 90], ['2026-07', 88], ['2026-08', 148], ['2026-09', 175]].map(([month, sessions]) =>
            ({ month, sessions, complete: true, engines: [{ key: 'chatgpt', label: 'ChatGPT', sessions }] })),
          { month: '2026-10', sessions: 95, complete: true, engines: [{ key: 'chatgpt', label: 'ChatGPT', sessions: 91 }, { key: 'gemini', label: 'Gemini', sessions: 4 }] },
          { month: '2026-11', sessions: 24, complete: false, engines: [] },
        ],
        monthlyTrend: { slope: 9.7, intercept: 41.6, r2: 0.15, start: 99.8, end: 138.6, n: 5, startIndex: 3, endIndex: 7, startMonth: '2026-06', endMonth: '2026-10', changePct: 39.25 },
      })
    }
    if (path.endsWith('/projects/test-project/traffic/events')) {
      if (query.includes('granularity=month')) {
        return jsonResponse({
          events: [], eventRows: { total: 0, returned: 0, truncated: false },
          totals: { crawlerHits: 0, crawlerContentHits: 0, aiUserFetchHits: 0, aiReferralHits: 0, aiReferralLandedHits: 0 },
          series: {
            granularity: 'month', coverageStart: '2026-05-21T00:00:00.000Z', partialBuckets: ['2026-05', '2026-11'],
            trends: { crawlerContentHits: null, aiUserFetchHits: null, aiReferralLandedHits: null },
            points: months.map((bucket, i) => ({
              bucket, crawlerHits: 0, crawlerContentHits: 0, aiUserFetchHits: 0, aiReferralHits: 0,
              aiReferralLandedHits: [0, 14, 127, 135, 216, 235, 120, 31][i], measured: i > 0,
            })),
          },
        })
      }
      return jsonResponse({
        events: [], eventRows: { total: 0, returned: 0, truncated: false },
        totals: { crawlerHits: 5, crawlerContentHits: 5, aiUserFetchHits: 1, aiReferralHits: 2, aiReferralLandedHits: 2 },
        series: {
          granularity: 'day', coverageStart: '2026-05-21T00:00:00.000Z',
          trends: { crawlerContentHits: null, aiUserFetchHits: null, aiReferralLandedHits: null },
          points: [{ bucket: '2026-11-05', crawlerHits: 5, crawlerContentHits: 5, aiUserFetchHits: 1, aiReferralHits: 2, aiReferralLandedHits: 2, measured: true }],
        },
      })
    }
    return jsonResponse({ sources: [{ id: 's1', status: 'connected' }] })
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
    </QueryClientProvider>,
  )
  await screen.findByText(AI_TRAFFIC_HISTORY_COPY.crawlers)

  fireEvent.click(screen.getByRole('button', { name: 'Months' }))
  const strip = (await screen.findByText('October 2026')).parentElement as HTMLElement
  expect(strip.textContent).toBe('October 202695visits, GA4120visits, server▲39.3%trend since Jun91from ChatGPT')
  const current = screen.getByRole('group', { name: 'Month so far' })
  expect(within(current).getByText('November 2026 so far')).toBeTruthy()
  expect(within(current).getByText('Hollow dots: partial months')).toBeTruthy()
  expect(current.textContent).toMatch(/24\s*visits, GA4/)
  expect(current.textContent).toMatch(/31\s*visits, server/)
  // Part months are hollow and off the line: May and November for the server.
  const serverPartial = screen.getByTestId('dots-serverPartial').querySelectorAll('circle')
  expect([...serverPartial].map(c => c.getAttribute('fill'))).toEqual(['none', 'none'])
  // April (GA4 history began inside it) and November for GA4.
  expect(screen.getByTestId('dots-ga4Partial').querySelectorAll('circle[fill="none"]').length).toBe(2)

  fireEvent.click(screen.getByRole('button', { name: 'GA4' }))
  expect(screen.queryByTestId('dots-serverPartial')).toBeNull()
  expect(strip.textContent).toBe('October 202695visits, GA4▲39.3%trend since Jun91from ChatGPT')
  expect(current.textContent).toMatch(/24\s*visits, GA4/)
  expect(current.textContent).not.toContain('visits, server')
  fireEvent.click(screen.getByRole('button', { name: 'Server' }))
  expect(current.textContent).toMatch(/31\s*visits, server/)
  expect(current.textContent).not.toContain('visits, GA4')
  fireEvent.click(screen.getByRole('button', { name: 'Days' }))
  expect(screen.queryByRole('group', { name: 'Month so far' })).toBeNull()
})

/** Real SDK reads with independently supplied source responses. */
function renderMonthlyHistory(input: {
  dailyActive?: boolean
  serverConnected?: boolean
  gaStatus?: () => Response | Promise<Response>
  server: () => Response | Promise<Response>
  ga: () => Response | Promise<Response>
}) {
  onTestFinished(mockFetch((url) => {
    const parsed = new URL(url, window.location.origin)
    if (parsed.pathname.endsWith('/ga/status')) return input.gaStatus?.() ?? jsonResponse(GA_STATUS)
    if (parsed.pathname.endsWith('/ga/ai-referral-daily')) {
      return parsed.searchParams.has('startDate') ? input.ga() : jsonResponse(EMPTY_AI_DAILY_RESPONSE)
    }
    if (parsed.pathname.endsWith('/traffic/sources')) {
      return jsonResponse({ sources: input.serverConnected === false ? [] : [{ id: 'server', status: 'connected' }] })
    }
    if (parsed.pathname.endsWith('/traffic/events')) {
      if (parsed.searchParams.get('granularity') === 'month') return input.server()
      const count = input.dailyActive === false ? 0 : 1
      return jsonResponse({
        events: [], totals: { crawlerContentHits: count, aiUserFetchHits: 0, aiReferralLandedHits: count },
        series: {
          coverageStart: input.serverConnected === false ? null : '2026-05-01T00:00:00.000Z',
          points: [{ bucket: '2026-11-05', crawlerContentHits: count, aiReferralLandedHits: count, measured: input.serverConnected !== false }],
        },
      })
    }
    throw new Error(`Unexpected history request: ${url}`)
  }))
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(<QueryClientProvider client={queryClient}>
    <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
  </QueryClientProvider>)
}

test.each([true, false])('monthly history remains reachable with quiet daily traffic and server connected=%s', async (serverConnected) => {
  renderMonthlyHistory({
    dailyActive: false,
    serverConnected,
    server: () => jsonResponse({ series: { points: serverConnected ? [{ bucket: '2026-10', aiReferralLandedHits: 42, measured: true }] : [] } }),
    ga: () => jsonResponse({ months: [{ month: '2026-10', sessions: 23, complete: true, engines: [] }] }),
  })
  await screen.findByText(serverConnected ? 'No AI activity recorded in this period.' : 'No server-side traffic source connected yet.')
  fireEvent.click(screen.getByRole('button', { name: 'Months' }))
  const strip = (await screen.findByText('October 2026')).parentElement as HTMLElement
  await waitFor(() => expect(strip.textContent).toBe(serverConnected ? 'October 202623visits, GA442visits, server' : 'October 202623visits, GA4'))
  // With no server buckets, GA4 must still supply a plotted reading.
  expect(screen.getByTestId('dots-ga4Visits').querySelectorAll('circle')).toHaveLength(1)
  fireEvent.click(screen.getByRole('button', { name: 'Days' }))
  expect(screen.queryByText('October 2026')).toBeNull()
})

test('monthly history draws adjacent partial months for both sources', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'))
  onTestFinished(() => vi.useRealTimers())
  renderMonthlyHistory({
    server: () => jsonResponse({ series: {
      partialBuckets: ['2026-10', '2026-11'],
      points: [{ bucket: '2026-10', aiReferralLandedHits: 42 }, { bucket: '2026-11', aiReferralLandedHits: 11 }],
    } }),
    ga: () => jsonResponse({ months: [
      { month: '2026-10', sessions: 23, complete: false, engines: [] },
      { month: '2026-11', sessions: 7, complete: false, engines: [] },
    ] }),
  })
  await screen.findByText(AI_TRAFFIC_HISTORY_COPY.crawlers)
  fireEvent.click(screen.getByRole('button', { name: 'Months' }))
  await waitFor(() => {
    expect(screen.getByTestId('dots-serverPartial').querySelectorAll('circle[fill="none"]')).toHaveLength(2)
    expect(screen.getByTestId('dots-ga4Partial').querySelectorAll('circle[fill="none"]')).toHaveLength(2)
  })
  expect(screen.getByTestId('dots-aiReferralLandedHits').querySelectorAll('circle')).toHaveLength(0)
  expect(screen.getByTestId('dots-ga4Visits').querySelectorAll('circle')).toHaveLength(0)
  // Stale incomplete months remain plotted, but are not the current month.
  expect(screen.queryByRole('group', { name: 'Month so far' })).toBeNull()
})

test('monthly summary follows the selected source when GA4 history ends earlier', async () => {
  renderMonthlyHistory({
    server: () => jsonResponse({ series: { points: [
      { bucket: '2026-09', aiReferralLandedHits: 30 },
      { bucket: '2026-10', aiReferralLandedHits: 42 },
    ] } }),
    ga: () => jsonResponse({ months: [{ month: '2026-09', sessions: 23, complete: true, engines: [] }] }),
  })
  await screen.findByText(AI_TRAFFIC_HISTORY_COPY.crawlers)
  fireEvent.click(screen.getByRole('button', { name: 'Months' }))
  await screen.findByText('September 2026')
  fireEvent.click(screen.getByRole('button', { name: 'Server' }))
  expect((await screen.findByText('October 2026')).parentElement?.textContent).toBe('October 202642visits, server')
  fireEvent.click(screen.getByRole('button', { name: 'GA4' }))
  expect(screen.getByText('September 2026').parentElement?.textContent).toBe('September 202623visits, GA4')
})

test.each(['server', 'ga', 'status'] as const)('monthly history reports and retries a failed %s read without claiming zero', async (source) => {
  let finishRequest!: (response: Response) => void
  const pendingResponse = new Promise<Response>((resolve) => { finishRequest = resolve })
  let attempts = 0
  const server = () => jsonResponse({ series: { points: source === 'status' ? [] : [{ bucket: '2026-10', aiReferralLandedHits: 42 }] } })
  const ga = () => jsonResponse({ months: [{ month: '2026-10', sessions: 23, complete: true, engines: [] }] })
  const read = (lane: 'server' | 'ga' | 'status') => {
    if (lane === source && attempts++ === 0) return pendingResponse
    if (lane === 'status') return jsonResponse(GA_STATUS)
    return lane === 'server' ? server() : ga()
  }
  renderMonthlyHistory({ server: () => read('server'), ga: () => read('ga'), gaStatus: () => read('status') })
  await screen.findByText(AI_TRAFFIC_HISTORY_COPY.crawlers)
  fireEvent.click(screen.getByRole('button', { name: 'Months' }))
  const loading = source === 'status' ? 'Checking the GA4 connection…' : source === 'server' ? 'Loading monthly server visits…' : 'Loading monthly GA4 visits…'
  expect(await screen.findByText(loading)).toBeTruthy()
  expect(screen.queryByText('No monthly visits recorded yet.')).toBeNull()
  finishRequest(new Response('failed', { status: 500 }))
  expect((await screen.findByRole('alert')).textContent).toBe(source === 'status' ? 'Could not check the GA4 connection.' : source === 'server' ? 'Could not load monthly server visits.' : 'Could not load monthly GA4 visits.')
  expect(screen.queryByText('No monthly visits recorded yet.')).toBeNull()
  if (source === 'status') {
    // The unresolved connection must remain an error in GA4-only mode too.
    fireEvent.click(screen.getByRole('button', { name: 'GA4' }))
    expect(screen.getByRole('alert').textContent).toBe('Could not check the GA4 connection.')
    fireEvent.click(screen.getByRole('button', { name: 'Both' }))
  } else {
    const strip = (await screen.findByText('October 2026')).parentElement as HTMLElement
    expect(strip.textContent).toBe(source === 'server' ? 'October 202623visits, GA4' : 'October 202642visits, server')
    expect(screen.getByTestId(source === 'server' ? 'dots-ga4Visits' : 'dots-aiReferralLandedHits').querySelectorAll('circle')).toHaveLength(1)
  }
  fireEvent.click(screen.getByRole('button', { name: source === 'status' ? 'Retry GA4 connection check' : source === 'server' ? 'Retry monthly server visits' : 'Retry monthly GA4 visits' }))
  await waitFor(() => expect(screen.getByText('October 2026').parentElement?.textContent).toBe(source === 'status' ? 'October 202623visits, GA4' : 'October 202623visits, GA442visits, server'))
  expect(screen.queryByRole('alert')).toBeNull()
  expect(attempts).toBe(2)
})

test('AI traffic history draws the GA4 trend where the GA4 line is', async () => {
  const days = ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04']
  const restoreFetch = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/ga/status')) return jsonResponse({ connected: true, propertyId: 'p', clientEmail: null, lastSyncedAt: null })
    if (path.endsWith('/ga/ai-referral-daily')) {
      return jsonResponse({
        days: days.map(date => ({ date, sessions: 5 })),
        trend: { slope: 0, intercept: 5, r2: 1, start: 5, end: 5, n: 4, startIndex: 0, endIndex: 3, startDate: '2026-10-01', endDate: '2026-10-04' },
      })
    }
    if (path.endsWith('/projects/test-project/traffic/events')) {
      return jsonResponse({
        events: [], eventRows: { total: 0, returned: 0, truncated: false },
        totals: { crawlerHits: 4, crawlerContentHits: 4, aiUserFetchHits: 0, aiReferralHits: 4, aiReferralLandedHits: 4 },
        series: {
          granularity: 'day', coverageStart: '2026-09-01T00:00:00.000Z',
          trends: { crawlerContentHits: null, aiUserFetchHits: null, aiReferralLandedHits: null },
          points: days.map(bucket => ({ bucket, crawlerHits: 1, crawlerContentHits: 1, aiUserFetchHits: 0, aiReferralHits: 1, aiReferralLandedHits: 1, measured: true })),
        },
      })
    }
    return jsonResponse({ sources: [{ id: 's1', status: 'connected' }] })
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
    </QueryClientProvider>,
  )

  await waitFor(() => expect(screen.getByTestId('line-ga4Trend')).toBeTruthy())
  fireEvent.click(screen.getByRole('button', { name: 'Server' }))
  expect(screen.queryByTestId('line-ga4Trend')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'GA4' }))
  expect(screen.getByTestId('line-ga4Trend')).toBeTruthy()
})

/**
 * The server count and GA4's differ many times over, so on one shared axis the
 * GA4 line flattened onto zero and its trend vanished. Both draws one panel
 * per count, each with its own y-axis, over the same buckets and hovering
 * together; picking one source draws only its panel.
 */
test('Both stacks one panel per count, each on its own scale, hovering together', async () => {
  const days = ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04']
  const restoreFetch = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/ga/status')) return jsonResponse({ connected: true, propertyId: 'p', clientEmail: null, lastSyncedAt: null })
    if (path.endsWith('/ga/ai-referral-daily')) return jsonResponse({ days: days.map(date => ({ date, sessions: 4 })) })
    if (path.endsWith('/projects/test-project/traffic/events')) {
      return jsonResponse({
        events: [], eventRows: { total: 0, returned: 0, truncated: false },
        totals: { crawlerHits: 4, crawlerContentHits: 4, aiUserFetchHits: 0, aiReferralHits: 400, aiReferralLandedHits: 400 },
        series: {
          granularity: 'day', coverageStart: '2026-09-01T00:00:00.000Z',
          trends: { crawlerContentHits: null, aiUserFetchHits: null, aiReferralLandedHits: null },
          points: days.map(bucket => ({ bucket, crawlerHits: 1, crawlerContentHits: 1, aiUserFetchHits: 0, aiReferralHits: 100, aiReferralLandedHits: 100, measured: true })),
        },
      })
    }
    return jsonResponse({ sources: [{ id: 's1', status: 'connected' }] })
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
    </QueryClientProvider>,
  )

  const gaPanel = await screen.findByRole('group', { name: 'Visits, GA4' })
  const serverPanel = screen.getByRole('group', { name: 'Visits, server' })
  // Each panel draws only its own count, so each axis scales to that count.
  expect(within(serverPanel).getByTestId('dots-aiReferralLandedHits')).toBeTruthy()
  expect(within(serverPanel).queryByTestId('dots-ga4Visits')).toBeNull()
  expect(within(gaPanel).getByTestId('dots-ga4Visits')).toBeTruthy()
  expect(within(gaPanel).queryByTestId('dots-aiReferralLandedHits')).toBeNull()
  // Server above GA4, hovering together.
  expect(serverPanel.compareDocumentPosition(gaPanel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  for (const panel of [serverPanel, gaPanel]) {
    expect(within(panel).getByTestId('composed-chart').getAttribute('data-sync')).toBe('ai-visits')
  }

  fireEvent.click(screen.getByRole('button', { name: 'Server' }))
  expect(screen.getByRole('group', { name: 'Visits, server' })).toBeTruthy()
  expect(screen.queryByRole('group', { name: 'Visits, GA4' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'GA4' }))
  expect(screen.getByRole('group', { name: 'Visits, GA4' })).toBeTruthy()
  expect(screen.queryByRole('group', { name: 'Visits, server' })).toBeNull()
})

/**
 * A month counted by the older arrival rule reads high beside one counted by
 * the newer rule, so the two are separate series: the older one faded, and no
 * line joins them across the change.
 */
test('monthly history keeps the older server count apart from the newer one', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-20T12:00:00.000Z'))
  onTestFinished(() => vi.useRealTimers())
  renderMonthlyHistory({
    server: () => jsonResponse({ series: {
      // Recording began inside August, and November is still running.
      partialBuckets: ['2026-08', '2026-11'],
      aiReferralCountingChangedAt: '2026-09-25T01:00:00.000Z',
      points: [
        { bucket: '2026-08', aiReferralLandedHits: 1900, measured: true },
        { bucket: '2026-09', aiReferralLandedHits: 3800, measured: true },
        { bucket: '2026-10', aiReferralLandedHits: 420, measured: true },
        { bucket: '2026-11', aiReferralLandedHits: 150, measured: true },
      ],
    } }),
    ga: () => jsonResponse({ months: [] }),
  })
  await screen.findByText(AI_TRAFFIC_HISTORY_COPY.crawlers)
  fireEvent.click(screen.getByRole('button', { name: 'Months' }))
  const serverPanel = await screen.findByRole('group', { name: 'Visits, server' })
  const circles = (dataKey: string) => [...within(serverPanel).getByTestId(`dots-${dataKey}`).querySelectorAll('circle')]
  // September, counted the older way: a point of its own, faded.
  expect(circles('serverOlder').map(c => c.getAttribute('fill-opacity'))).toEqual(['0.4'])
  // October, counted the newer way: the solid series.
  expect(circles('aiReferralLandedHits').map(c => c.getAttribute('fill-opacity'))).toEqual(['1'])
  // Part months stay hollow, off both lines: August, counted the older way,
  // faded with it; November, still running, at full strength.
  const hollow = (dataKey: string) => circles(dataKey).map(c => [c.getAttribute('fill'), c.getAttribute('stroke-opacity')])
  expect(hollow('serverOlderPartial')).toEqual([['none', '0.4']])
  expect(hollow('serverPartial')).toEqual([['none', '1']])
})

/**
 * Review finding: an isolated GA4 reading rendered as NOTHING. The line runs
 * with `connectNulls={false}`, so a lone point has no neighbour to draw a
 * segment to, and dots were off entirely. GA4 days with no referrals are ABSENT
 * rather than zero, so `[null, 7, null]` is the ordinary shape of a quiet week,
 * and that day's visits simply vanished from a chart measuring visits.
 *
 * One fixture proves BOTH halves, because "draw the invisible point" could
 * otherwise be satisfied by turning every dot on, which is a different chart:
 * a RUN of three readings must contribute no dots (it draws as a line), and the
 * lone reading after the gap must contribute exactly one.
 */
test('AI traffic history draws isolated GA4 readings without speckling runs', async () => {
  const days = ['2026-08-01', '2026-08-02', '2026-08-03', '2026-08-04', '2026-08-05', '2026-08-06']
  const restoreFetch = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/ga/status')) return jsonResponse({ connected: true, propertyId: 'p', clientEmail: null, lastSyncedAt: null })
    if (path.endsWith('/ga/ai-referral-daily')) {
      // A run of three, a gap, then ONE alone, then a gap.
      return jsonResponse({ days: [
        { date: '2026-08-01', sessions: 4 },
        { date: '2026-08-02', sessions: 4 },
        { date: '2026-08-03', sessions: 4 },
        { date: '2026-08-05', sessions: 9 },
      ] })
    }
    if (path.endsWith('/projects/test-project/traffic/events')) {
      return jsonResponse({
        events: [], eventRows: { total: 0, returned: 0, truncated: false },
        totals: { crawlerHits: 30, crawlerContentHits: 30, aiUserFetchHits: 6, aiReferralHits: 6, aiReferralLandedHits: 6 },
        series: {
          granularity: 'day', coverageStart: '2026-07-01T00:00:00.000Z',
          trends: { crawlerContentHits: null, aiUserFetchHits: null, aiReferralLandedHits: null },
          points: days.map((bucket) => ({
            bucket, crawlerHits: 5, crawlerContentHits: 5, aiUserFetchHits: 1,
            aiReferralHits: 1, aiReferralLandedHits: 1, measured: true,
          })),
        },
      })
    }
    return jsonResponse({ sources: [{ id: 's1', status: 'connected' }] })
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
    </QueryClientProvider>,
  )

  // The GA4 overlay resolves after the server series, so wait for the settled
  // count rather than sampling the chart mid-flight.
  await waitFor(() => {
    const dots = screen.getByTestId('dots-ga4Visits')
    // Exactly one: the lone 2026-08-05. Zero is the reported bug; four would
    // mean the run got speckled too.
    expect(dots.querySelectorAll('circle').length).toBe(1)
  })
})

/**
 * GA4 lists only days with AI referrals. A day the API names in
 * `measuredZeroDates` was measured as zero and plots 0, so the line runs
 * through it instead of breaking around the next reading. A day absent from
 * both was not measured: it gets no point, and the line joins across it.
 */
test('AI traffic history draws GA4 measured zero days as 0 on an unbroken line', async () => {
  const days = ['2026-08-01', '2026-08-02', '2026-08-03', '2026-08-04', '2026-08-05', '2026-08-06', '2026-08-07']
  const restoreFetch = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/ga/status')) return jsonResponse({ connected: true, propertyId: 'p', clientEmail: null, lastSyncedAt: null })
    if (path.endsWith('/ga/ai-referral-daily')) {
      // 08-04 measured zero; 08-06 not measured at all (GA4 reported no site total).
      return jsonResponse({
        days: [
          { date: '2026-08-01', sessions: 4 },
          { date: '2026-08-02', sessions: 4 },
          { date: '2026-08-03', sessions: 4 },
          { date: '2026-08-05', sessions: 9 },
          { date: '2026-08-07', sessions: 2 },
        ],
        measuredZeroDates: ['2026-08-04'],
      })
    }
    if (path.endsWith('/projects/test-project/traffic/events')) {
      return jsonResponse({
        events: [], eventRows: { total: 0, returned: 0, truncated: false },
        totals: { crawlerHits: 35, crawlerContentHits: 35, aiUserFetchHits: 7, aiReferralHits: 7, aiReferralLandedHits: 7 },
        series: {
          granularity: 'day', coverageStart: '2026-07-01T00:00:00.000Z',
          trends: { crawlerContentHits: null, aiUserFetchHits: null, aiReferralLandedHits: null },
          points: days.map((bucket) => ({
            bucket, crawlerHits: 5, crawlerContentHits: 5, aiUserFetchHits: 1,
            aiReferralHits: 1, aiReferralLandedHits: 1, measured: true,
          })),
        },
      })
    }
    return jsonResponse({ sources: [{ id: 's1', status: 'connected' }] })
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
    </QueryClientProvider>,
  )

  await waitFor(() => expect(screen.getByTestId('dots-ga4Visits').getAttribute('data-values')).toBe('4,4,4,0,9,,2'))
  const line = screen.getByTestId('dots-ga4Visits')
  expect(line.getAttribute('data-connect-nulls')).toBe('true')
  // 9 sits beside the measured zero, so it is on the line, not a lone dot. 2
  // stands alone beside the unmeasured day and keeps its dot.
  expect(line.querySelectorAll('circle')).toHaveLength(1)
})

/**
 * Review finding: "nothing recorded" was rendered as "nothing connected".
 * `coverageStart === null` is equally true of a source connected an hour ago
 * that has not reported yet, so a CONNECTED source was told to connect one,
 * directly contradicting the connected badge above this panel.
 */
test('AI traffic history does not tell a connected source to connect a source', async () => {
  const restoreFetch = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/traffic/sources')) {
      return jsonResponse({ sources: [{ id: 'src-1', status: 'connected', sourceType: 'wordpress' }] })
    }
    if (path.endsWith('/projects/test-project/traffic/events')) {
      // Connected, but has never recorded anything: coverageStart is null.
      return jsonResponse({
        events: [], eventRows: { total: 0, returned: 0, truncated: false },
        totals: { crawlerHits: 0, crawlerContentHits: 0, aiUserFetchHits: 0, aiReferralHits: 0, aiReferralLandedHits: 0 },
        series: {
          granularity: 'day', coverageStart: null,
          trends: { crawlerContentHits: null, aiUserFetchHits: null, aiReferralLandedHits: null },
          points: [{ bucket: '2026-08-01', crawlerHits: 0, crawlerContentHits: 0, aiUserFetchHits: 0, aiReferralHits: 0, aiReferralLandedHits: 0, measured: false }],
        },
      })
    }
    return jsonResponse({})
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
    </QueryClientProvider>,
  )

  expect(await screen.findByText(/No AI activity recorded yet/i)).toBeTruthy()
  // The contradiction: a connected source must never be told to connect one.
  expect(screen.queryByRole('button', { name: /Connect a traffic source/i })).toBeNull()
  expect(screen.queryByText(/No server-side traffic source connected/i)).toBeNull()
})

/**
 * The converse still has to work: with genuinely no source, say so.
 */
test('AI traffic history still reports a genuinely unconnected project', async () => {
  const restoreFetch = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/traffic/sources')) return jsonResponse({ sources: [] })
    if (path.endsWith('/projects/test-project/traffic/events')) {
      return jsonResponse({
        events: [], eventRows: { total: 0, returned: 0, truncated: false },
        totals: { crawlerHits: 0, crawlerContentHits: 0, aiUserFetchHits: 0, aiReferralHits: 0, aiReferralLandedHits: 0 },
        series: {
          granularity: 'day', coverageStart: null,
          trends: { crawlerContentHits: null, aiUserFetchHits: null, aiReferralLandedHits: null },
          points: [{ bucket: '2026-08-01', crawlerHits: 0, crawlerContentHits: 0, aiUserFetchHits: 0, aiReferralHits: 0, aiReferralLandedHits: 0, measured: false }],
        },
      })
    }
    return jsonResponse({})
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
    </QueryClientProvider>,
  )

  expect(await screen.findByText(/No server-side traffic source connected yet/i)).toBeTruthy()
  expect(screen.getByRole('button', { name: /Connect a traffic source/i })).toBeTruthy()
})

test('a hidden platform stays hidden and keeps its color when a new range reorders the platforms', () => {
  // The API ranks platforms by sessions, so the range decides which comes first.
  const ranked = (...platforms: [string, string][]) => ({
    series: platforms.map(([key, label], index) => ({ key, label, sessions: 20 - index })),
    days: [{ date: '2026-03-31', sessions: 57, values: Object.fromEntries(platforms.map(([key], index) => [key, 20 - index])) }],
  })
  const facebook: [string, string] = ['facebook', 'Facebook']
  const shopmy: [string, string] = ['shopmy', 'ShopMy']
  const other: [string, string] = ['other', 'Other']
  const chart = (...platforms: [string, string][]) => <PlatformColumnsChart input={ranked(...platforms)} dates={['2026-03-30', '2026-03-31']} label="Social visits per day, by platform" />
  const { rerender } = render(chart(facebook, shopmy, other))
  const read = () => screen.getAllByRole('checkbox').map(box => [box.getAttribute('aria-label'), (box as HTMLInputElement).checked, box.style.accentColor])
  const before = read()
  expect(before.map(([label, checked]) => [label, checked])).toEqual([['Facebook', true], ['ShopMy', true], ['Other', true]])
  expect(new Set(before.map(([, , color]) => color)).size).toBe(3)

  fireEvent.click(screen.getByRole('checkbox', { name: 'Facebook' }))
  rerender(chart(shopmy, facebook, other))
  expect(read()).toEqual([before[1], ['Facebook', false, before[0]![2]], before[2]])
  // A day without social visits keeps its place, and a hidden platform leaves the readings too.
  expect(screen.getAllByRole('row').map(row => row.textContent)).toEqual(['DateShopMyOther', 'Mar 3000', 'Mar 312018'])

  // The last platform on the chart cannot be hidden.
  fireEvent.click(screen.getByRole('checkbox', { name: 'Other' }))
  expect((screen.getByRole('checkbox', { name: 'ShopMy' }) as HTMLInputElement).disabled).toBe(true)
})

/**
 * The GA4 overview card. Every figure, change and day is the API's; the card
 * decides only which figure is charted and how a change is coloured.
 */
test('Visitors figures distinguish real gains from calm noise, missing prior data, and Engaged visits drops', async () => {
  onTestFinished(mockConnectedGa({
    '/ga/overview': () => jsonResponse(gaOverviewResponse({
      totals: overviewValues({ sessions: 4528, activeUsers: 2500, organicSessions: 3000, engagementRate: 0.55, keyEvents: 146 }),
      previousTotals: overviewValues({ sessions: 4256, activeUsers: 2356, organicSessions: 2500, engagementRate: 0.62, keyEvents: null }),
    })),
  }))

  renderActivitySection()

  const tabs = within(await screen.findByRole('tablist', { name: 'Site traffic figures' }))
  expect(tabs.getAllByRole('tab').map(tab => tab.getAttribute('aria-label'))).toEqual([
    // +6.4% is under 10%, so Visits stays calm (no improvement verdict).
    'Visits 4.5K, up 6.4% from Jan 30 to Feb 28',
    // +20.0% with >= 100 prior is a real improvement.
    'From search 3.0K, up 20.0% from Jan 30 to Feb 28, an improvement',
    'From AI assistants 0 0% of visits',
    // Engaged visits fell 7.0 percentage points (>= 5 pts with >= 100 prior sessions): a decline.
    'Engaged visits 55.0%, down 7.0 pts from Jan 30 to Feb 28, a decline',
    // The server sent no prior Key events: it reads as missing, never as 0%.
    'Key events 146, no earlier data',
  ])
  expect(tabs.getAllByRole('tab')[0]!.getAttribute('aria-selected')).toBe('true')
  expect(screen.getByRole('img', { name: 'Visits per day, this period and the previous period' })).toBeTruthy()
  expect(within(tabs.getByRole('tab', { name: /^Visits/ })).getByText('6.4%').closest('.delta')?.className).toContain('text-secondary')
  expect(within(tabs.getByRole('tab', { name: /^From search/ })).getByText('20.0%').closest('.delta')?.className).toContain('text-positive')
  expect(within(tabs.getByRole('tab', { name: /^Engaged visits/ })).getByText('7.0 pts').closest('.delta')?.className).toContain('text-negative')
})

test('picking a figure charts it', async () => {
  onTestFinished(mockConnectedGa({}))

  renderActivitySection()

  const tabs = within(await screen.findByRole('tablist', { name: 'Site traffic figures' }))
  fireEvent.click(tabs.getByRole('tab', { name: /^From search/ }))
  expect(tabs.getByRole('tab', { name: /^From search/ }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getByRole('img', { name: 'From search per day, this period and the previous period' })).toBeTruthy()
})

test('a project synced before the overview existed is told the figures come with the next sync', async () => {
  let traffic = gaTrafficResponse()
  let syncedAt: string | null = null
  let state = 'healthy'
  onTestFinished(mockConnectedGa({
    '/api/v1/status': () => jsonResponse({ projects: [{ project: 'test-project', integrations: [{ integration: 'ga', state, lastSuccessAt: '2026-01-14T12:00:00.000Z' }] }] }),
    '/ga/traffic': () => jsonResponse(traffic),
    '/ga/overview': () => jsonResponse(gaOverviewResponse({
      totals: overviewValues(),
      previousTotals: overviewValues(),
      changePct: overviewValues(),
      days: [],
      syncedAt,
    })),
  }))

  const { unmount } = renderActivitySection()

  const tabs = within(await screen.findByRole('tablist', { name: 'Site traffic figures' }))
  expect(await screen.findByText('These figures fill in after the next GA4 sync.')).toBeTruthy()
  expect(tabs.getByRole('tab', { name: 'Visits 120, no earlier data' })).toBeTruthy()
  expect(tabs.getByRole('tab', { name: 'From search 70, no earlier data' })).toBeTruthy()
  expect(tabs.getByRole('tab', { name: 'Engaged visits Not recorded, no earlier data' })).toBeTruthy()
  expect(tabs.getByRole('tab', { name: 'Key events Not recorded, no earlier data' })).toBeTruthy()

  // Its syncs stopped before these days, so nobody knows how many visits there were.
  unmount()
  const slice = { from: null, to: null, complete: true, capped: false, returnedCount: 0, totalCount: 0 }
  traffic = gaTrafficResponse({
    totalSessions: 0, totalOrganicSessions: 0,
    listCoverage: { traffic: null, ai: null, social: null, channels: slice, aiAssistants: slice, landingPages: slice },
  })
  renderActivitySection()
  const unread = within(await screen.findByRole('tablist', { name: 'Site traffic figures' }))
  expect(unread.getAllByRole('tab').map(tab => tab.getAttribute('aria-label'))).toEqual([
    'Visits Not read yet, no earlier data', 'From search Not read yet, no earlier data', 'From AI assistants Not read yet',
    'Engaged visits Not read yet, no earlier data', 'Key events Not read yet, no earlier data',
  ])
  expect(screen.getByText('No daily readings in these days.')).toBeTruthy()
  fireEvent.click(unread.getByRole('tab', { name: /^From AI assistants/ }))
  expect(screen.getByText('No daily readings in these days.')).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Social' }))
  expect(await screen.findByText('Social visits not read yet')).toBeTruthy()

  // A sync that found nothing in these days did read them.
  cleanup()
  syncedAt = '2026-03-31T04:00:00.000Z'
  renderActivitySection()
  const read = within(await screen.findByRole('tablist', { name: 'Site traffic figures' }))
  fireEvent.click(read.getByRole('tab', { name: /^From AI assistants 0 / }))
  expect(screen.getByText('No daily AI assistant visits in these days.')).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Social' }))
  expect(await screen.findByText('No visits from social platforms')).toBeTruthy()

  // The mark beside the source says when it stopped, and that its last figures are not these.
  state = 'stale'
  for (const [readAt, days] of [[null, 'these days are not read yet'], [syncedAt, 'these are its last 30 days']] as const) {
    cleanup()
    syncedAt = readAt
    renderActivitySection()
    expect(await screen.findByRole('button', { name: `Google Analytics last synced Jan 14, so ${days}` })).toBeTruthy()
    expect(screen.getAllByRole('tab', { name: /^(Visits|From search|From AI assistants|Engaged visits|Key events) / })).toHaveLength(5)
  }
})

// The totals come from another read, so they still show; only the daily line is missing.
test.each(['/ga/overview', '/ga/ai-referral-daily'])('a failed %s read is an error with a retry, never a chart with no readings yet', async failed => {
  let failing = true
  const daily = { '/ga/overview': gaOverviewResponse(), '/ga/ai-referral-daily': EMPTY_AI_DAILY_RESPONSE }[failed]
  onTestFinished(mockConnectedGa({
    [failed]: () => failing
      ? jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Database is busy' } }, 500)
      : jsonResponse(daily),
  }))

  renderActivitySection()

  const alert = await screen.findByText('Could not load every daily reading: Database is busy')
  expect(screen.getByRole('tab', { name: /^Visits/ })).toBeTruthy()
  expect(screen.queryByText('No daily readings in these days.')).toBeNull()
  // Only the overview knows whether engaged visits and key events were recorded.
  expect(screen.queryAllByRole('tab', { name: /^(Engaged visits|Key events) Could not load/ })).toHaveLength(failed === '/ga/overview' ? 2 : 0)
  expect(screen.queryByRole('tab', { name: /Not recorded/ })).toBeNull()
  // The Pages report takes its totals from the same overview read. This site's average time was never recorded.
  fireEvent.click(screen.getByRole('radio', { name: 'Pages' }))
  expect(await screen.findByRole('heading', { name: 'Pages' })).toBeTruthy()
  expect(screen.queryByText('Could not load the page totals') !== null).toBe(failed === '/ga/overview')
  expect(screen.queryAllByText('Not recorded').length > 0).toBe(failed !== '/ga/overview')
  fireEvent.click(screen.getByRole('radio', { name: 'Visitors' }))
  failing = false
  fireEvent.click(within((await screen.findByText(alert.textContent!)).closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(screen.queryByText(/Could not load every daily reading/)).toBeNull())
  expect(screen.getByRole('img', { name: 'Visits per day, this period and the previous period' })).toBeTruthy()
})

/**
 * Regression for 2026-10-23: a site with no AI sessions lost its sessions
 * chart, because the only daily sessions chart lived inside the AI chart.
 */
test('Site traffic charts sessions per day when the site has no AI sessions at all', async () => {
  onTestFinished(mockConnectedGa({}))

  renderActivitySection()

  expect(await screen.findByRole('img', { name: 'Visits per day, this period and the previous period' })).toBeTruthy()
  expect(within(sectionByHeading('AI assistants')).getByText('Nothing yet')).toBeTruthy()
  expect(within(sectionByHeading('Pages AI visitors land on')).getByText('Nothing yet')).toBeTruthy()
})

test('channel clicks drill into full channel pages and load GA4 acquisition sources', async () => {
  const acquisitionReads: URL[] = []
  onTestFinished(mockConnectedGa({
    '/ga/traffic': () => jsonResponse(gaTrafficResponse({
      ...AI_TRAFFIC,
      topPages: [
        { landingPage: '/pricing', sessions: 80, organicSessions: 50, directSessions: 20, users: 60, organicShare: 0.625 },
        { landingPage: '/direct-only', sessions: 15, organicSessions: 0, directSessions: 15, users: 12, organicShare: 0 },
      ],
    })),
    '/ga/acquisition': (url) => {
      acquisitionReads.push(url)
      return jsonResponse({
        source: 'ga4-acquisition', status: 'ready', error: null, syncedAt: '2026-03-31T12:00:00.000Z',
        scope: { project: 'test-project', attribution: 'project-only', unavailableDimensions: ['property', 'target', 'market'] },
        window: { startDate: '2026-03-02', endDate: '2026-03-31', window: 'all' },
        coverage: { earliestDate: '2026-03-02', latestDate: '2026-03-31' },
        filters: { channel: 'Direct', source: null, medium: null, hostName: null, landingPage: null, pathPrefix: null },
        groupBy: ['landingPage'], channelGroups: ['Direct'],
        totalSessions: 15, totalRows: 1, limit: 1000, offset: 0,
        rows: [{ landingPage: '/direct-only', sessions: 15 }],
      })
    },
  }))

  renderActivitySection()

  const channels = await waitFor(() => sectionByHeading('Channels'))
  expect(acquisitionReads).toHaveLength(0)

  fireEvent.click(within(channels).getByRole('button', { name: /Direct/ }))
  expect(await screen.findByRole('heading', { name: 'Pages people land on from Direct' })).toBeTruthy()
  expect(await screen.findByText('/direct-only')).toBeTruthy()
  expect(acquisitionReads).toHaveLength(1)
  expect(Object.fromEntries(acquisitionReads[0]!.searchParams)).toMatchObject({
    groupBy: 'landingPage', channel: 'Direct', startDate: '2026-03-02', endDate: '2026-03-31',
  })

  fireEvent.click(screen.getByRole('button', { name: 'Back to Activity' }))
  expect(await screen.findByRole('heading', { name: 'Channels' })).toBeTruthy()
})

test('Pages report keeps low-traffic pages ("Too few visitors") last under both time sorts', async () => {
  const pageRow = (pagePath: string, views: number, visitors: number, sessions: number, avgSeconds: number | null, lowTraffic: boolean) => ({
    pagePath,
    screenPageViews: views,
    activeUsers: visitors,
    sessions,
    userEngagementDuration: (avgSeconds ?? 0) * visitors,
    averageEngagementSeconds: avgSeconds,
    pagesPerSession: sessions > 0 ? views / sessions : null,
    viewShare: 0.25,
    lowTraffic,
  })
  onTestFinished(mockConnectedGa({
    '/ga/pages': () => jsonResponse({
      source: 'ga4-page-metrics',
      window: '30d',
      days: 30,
      sort: 'views',
      q: null,
      scope: { project: 'test-project', targetKey: null, attribution: 'project-only', unavailableDimensions: ['property', 'target', 'market'] },
      period: { startDate: '2026-03-01', endDate: '2026-03-30', timeZone: 'UTC' },
      syncedAt: '2026-03-31T04:00:00.000Z',
      total: { sessions: 200, activeUsers: 150, screenPageViews: 500, userEngagementDuration: 3000, averageEngagementSeconds: 20, pagesPerSession: 2.5 },
      reportRowCount: 4,
      rowsCapped: false,
      subjectToThresholding: false,
      dataLossFromOtherRow: false,
      totalRows: 4,
      lowTrafficThreshold: 10,
      pages: [
        pageRow('/low-most-viewed', 300, 5, 5, 500, true),
        pageRow('/quick', 200, 40, 40, 15, false),
        pageRow('/deep', 150, 30, 30, 95, false),
        pageRow('/low-fewer-views', 50, 3, 3, 400, true),
      ],
    }),
  }))

  renderActivitySection(<ActivityWithAddress />)

  fireEvent.click(await screen.findByRole('radio', { name: 'Pages' }))
  const table = await screen.findByRole('table', { name: 'Pages' })
  await within(table).findByText('/deep')
  expect(within(table).getAllByText('Too few visitors')).toHaveLength(2)

  const pageOrder = () => within(table).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[0]!.textContent)
  fireEvent.click(within(table).getByRole('button', { name: 'Average time' }))
  expect(pageOrder()).toEqual(['/deep', '/quick', '/low-most-viewed', '/low-fewer-views'])

  fireEvent.click(within(table).getByRole('button', { name: 'Average time' }))
  expect(pageOrder()).toEqual(['/quick', '/deep', '/low-most-viewed', '/low-fewer-views'])

  for (const order of [['/deep', '/quick', '/low-most-viewed', '/low-fewer-views'], ['/low-most-viewed', '/quick', '/deep', '/low-fewer-views']]) {
    fireEvent.click(screen.getByRole('button', { name: 'Browser back' }))
    expect(pageOrder()).toEqual(order)
  }
})

/**
 * A source whose syncs keep failing (an expired token answered every sync with
 * HTTP 403) holds its watermark still, and the days after it came back as 0.
 * The chart drew them as crawlers stopping. The API now marks them unmeasured
 * and names `recordedThrough`; the chart bands them like the stretch before
 * recording began, and the latest-day strip says so instead of reading 0.
 */
test('AI traffic history bands the days after the last sync as not measured', async () => {
  pinClockIn2026()
  const days = ['2026-11-12', '2026-11-13', '2026-11-14', '2026-11-15', '2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20']
  // Two unmeasured edges: recording began on Nov 14, and the last sync was Nov 17.
  const measured = (i: number) => i >= 2 && i <= 5
  const restoreFetch = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/ga/ai-referral-daily')) return jsonResponse({ days: [], sources: [], totalSessions: 0, totalPaidSessions: 0, totalOrganicSessions: 0 })
    if (path.endsWith('/projects/test-project/traffic/events')) {
      return jsonResponse({
        events: [], eventRows: { total: 0, returned: 0, truncated: false },
        totals: { crawlerHits: 480, crawlerContentHits: 480, aiUserFetchHits: 12, aiReferralHits: 8, aiReferralLandedHits: 8 },
        series: {
          granularity: 'day', coverageStart: '2026-11-14T00:00:00.000Z', recordedThrough: '2026-11-17T21:01:15.344Z',
          partialBuckets: ['2026-11-17'],
          trends: { crawlerContentHits: null, aiUserFetchHits: null, aiReferralLandedHits: null },
          points: days.map((bucket, i) => ({
            bucket, crawlerHits: measured(i) ? 120 : 0, crawlerContentHits: measured(i) ? 120 : 0,
            aiUserFetchHits: measured(i) ? 3 : 0, aiReferralHits: measured(i) ? 2 : 0, aiReferralLandedHits: measured(i) ? 2 : 0,
            measured: measured(i),
          })),
        },
      })
    }
    return jsonResponse({ sources: [{ id: 's1', status: 'error' }] })
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={43200} />
    </QueryClientProvider>,
  )

  const stopped = 'Nov 17'
  expect(await screen.findByText(`No new data since ${stopped}.`, { exact: false })).toBeTruthy()
  expect(screen.getByText('Not measured.')).toBeTruthy()
  // The strip no longer reads the unmeasured day as zero crawls.
  const strip = screen.getByText('Latest day (UTC)').parentElement as HTMLElement
  expect(within(strip).queryByText('pages crawled')).toBeNull()
  expect(within(strip).queryByText('still filling')).toBeNull()

  // Both edges are banded, on the machines chart and on the server visits panel.
  const bands = screen.getAllByTestId('reference-area').map((band) => [band.getAttribute('data-from'), band.getAttribute('data-to'), band.textContent])
  expect(bands).toEqual([
    ['2026-11-12', '2026-11-13', 'not measured'],
    ['2026-11-18', '2026-11-20', 'not measured'],
    ['2026-11-12', '2026-11-13', 'not measured'],
    ['2026-11-18', '2026-11-20', 'not measured'],
  ])
  // GA4 kept counting on its own, so its view carries no server band.
  fireEvent.click(screen.getByRole('button', { name: 'GA4' }))
  expect(screen.getAllByTestId('reference-area')).toHaveLength(2)
})

test('AI traffic history says recording stopped when the whole window is past the last sync', async () => {
  pinClockIn2026()
  const days = ['2026-11-18', '2026-11-19', '2026-11-20']
  const restoreFetch = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/ga/ai-referral-daily')) return jsonResponse({ days: [], sources: [], totalSessions: 0, totalPaidSessions: 0, totalOrganicSessions: 0 })
    if (path.endsWith('/projects/test-project/traffic/events')) {
      return jsonResponse({
        events: [], eventRows: { total: 0, returned: 0, truncated: false },
        totals: { crawlerHits: 0, crawlerContentHits: 0, aiUserFetchHits: 0, aiReferralHits: 0, aiReferralLandedHits: 0 },
        series: {
          granularity: 'day', coverageStart: '2026-05-21T22:00:00.000Z', recordedThrough: '2026-11-17T21:01:15.344Z',
          partialBuckets: [], trends: { crawlerContentHits: null, aiUserFetchHits: null, aiReferralLandedHits: null },
          points: days.map((bucket) => ({ bucket, crawlerHits: 0, crawlerContentHits: 0, aiUserFetchHits: 0, aiReferralHits: 0, aiReferralLandedHits: 0, measured: false })),
        },
      })
    }
    return jsonResponse({ sources: [{ id: 's1', status: 'error' }] })
  })
  onTestFinished(restoreFetch)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AiTrafficHistoryPanel projectName="test-project" sinceMinutes={4320} />
    </QueryClientProvider>,
  )

  const stopped = 'Nov 17'
  expect(await screen.findByText(`No AI activity recorded, and no new data since ${stopped}.`)).toBeTruthy()
  // Not the measured-empty message, which would claim the window was measured.
  expect(screen.queryByText('No AI activity recorded in this period.')).toBeNull()
})

test('more figures, landing pages by source and the server count each wait one click away', async () => {
  window.localStorage.clear()
  const events: string[] = []
  onTestFinished(mockConnectedGa({
    '/ga/traffic': () => jsonResponse(gaTrafficResponse({ ...AI_TRAFFIC, topPages: [
      { landingPage: '/pricing', sessions: 80, organicSessions: 50, directSessions: 20, users: 60, organicShare: 0.625 },
      { landingPage: '/', sessions: 30, organicSessions: 0, directSessions: 30, users: 20, organicShare: 0 },
    ] })),
    '/traffic/events': (url) => {
      events.push(`${url.searchParams.get('kind')} ${url.searchParams.get('since')} ${url.searchParams.get('until')}`)
      return jsonResponse({
        events: [], eventRows: { total: 0, returned: 0, truncated: false }, totals: { aiReferralLandedHits: 57 },
        series: { granularity: 'day', coverageStart: '2026-03-10T00:00:00.000Z', trends: {}, points: [{ bucket: '2026-03-30', measured: true, aiReferralLandedHits: 57 }] },
      })
    },
  }))
  renderActivityWithRouter(<ActivitySection projectName="test-project" />)
  fireEvent.click(await screen.findByRole('button', { name: 'More figures' }))
  expect(screen.getAllByRole('tab').map(tab => tab.getAttribute('aria-label')?.split(' ')[0])).toEqual(expect.arrayContaining(['Visitors', 'New', 'Page', 'Time', 'Left']))
  fireEvent.click(screen.getByRole('button', { name: 'Back to visits' }))
  expect(screen.getByRole('tab', { name: /^Visits/ }).getAttribute('aria-selected')).toBe('true')

  const open = (title: string) => {
    const fold = screen.getByText(title).closest('details')!
    fold.open = true
    fireEvent(fold, new Event('toggle'))
  }
  open('Landing pages by source')
  const table = await screen.findByRole('table', { name: 'Landing pages by source' })
  expect(within(table).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell').slice(1).map(cell => cell.textContent)))
    .toEqual([['80', '50', '20', '12'], ['30', '0', '30', '0']])

  expect(events).toEqual([])
  open('AI visits, counted two ways')
  expect(await screen.findByText('57')).toBeTruthy()
  expect(screen.getByText(/never added up\. Server visits start Mar 10/)).toBeTruthy()
  expect(events).toEqual(['ai-referral 2026-03-01T00:00:00.000Z 2026-03-31T00:00:00.000Z'])
})
