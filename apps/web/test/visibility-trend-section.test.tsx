import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { formatCalendarDay } from '@canonry/canonry-contracts'

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
})

// Expose the fields each mounted line reads from the chart without drawing SVG.
vi.mock('recharts', async () => {
  const { createContext, useContext } = await import('react')
  type Rows = Record<string, unknown>[]
  const ChartData = createContext<Rows>([])
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  const nul = () => null
  return {
    ResponsiveContainer: passthrough,
    ComposedChart: ({ data, children }: { data: Rows; children: React.ReactNode }) =>
      <ChartData.Provider value={data ?? []}>{children}</ChartData.Provider>,
    CartesianGrid: nul,
    XAxis: nul,
    YAxis: nul,
    Tooltip: nul,
    Legend: nul,
    Line: function Line({ name, dataKey, stroke }: { name: string; dataKey: string; stroke: string }) {
      const points = useContext(ChartData).map(row => row[dataKey])
      return <span data-testid={`trend-line-${name}`} data-points={JSON.stringify(points)} data-stroke={stroke} />
    },
    Area: nul,
    Bar: nul,
    BarChart: passthrough,
    Cell: nul,
    ReferenceArea: nul,
    ReferenceLine: nul,
    useXAxisScale: () => undefined,
    useYAxisScale: () => undefined,
  }
})

vi.mock('../src/hooks/use-drawer.js', () => ({ useDrawer: () => ({ openEvidence: vi.fn() }) }))

import { CITATION_NOT_MEASURED_TREND_COPY, VisibilityOverview, VisibilityTrendSection } from '../src/components/project/VisibilityTrendSection.js'
import { EvidenceTable } from '../src/components/project/EvidenceTable.js'
import { PageHeadTarget } from '../src/components/project/page-head.js'
import { useProjectDashboard } from '../src/queries/use-project-dashboard.js'
import { mockFetch, jsonResponse } from './mock-fetch.js'
import { cancelledSweepBetweenMetrics, removedAndReAddedMetrics, roundTripInsidePointMetrics } from './basket-scenarios-fixture.js'

function enableEmbed() {
  window.__CANONRY_CONFIG__ = { embed: { enabled: true, renderToken: 'embed-token' } }
}

function provider(citationRate: number, mentionRate: number) {
  return { citationRate, cited: 1, total: 4, citationNotMeasured: 0, mentionRate, mentionedCount: 2 }
}

type RateChange = { first: number; latest: number; delta: number } | null
interface WindowChange { citationRate: RateChange; mentionRate: RateChange; mentionShare: RateChange }

const NO_WINDOW_CHANGE: WindowChange = { citationRate: null, mentionRate: null, mentionShare: null }

function metricsDto(
  buckets: unknown[],
  mentionShareScope: 'non-brand' | 'pooled' = 'non-brand',
  windowChange: WindowChange = NO_WINDOW_CHANGE,
) {
  return {
    window: 'all',
    mentionShareScope,
    buckets,
    overall: provider(0.5, 0.5),
    byProvider: { gemini: provider(0.5, 0.5) },
    trend: 'improving',
    mentionTrend: 'stable',
    windowChange,
    queryChanges: [],
    modelAttribution: {
      gemini: {
        latestObservation: {
          observedAt: '2026-04-08T00:00:00.000Z',
          state: { status: 'mixed', models: ['gemini-2.0-flash', 'gemini-2.5-flash'], includesUnknown: false },
        },
        events: [{
          observedAt: '2026-04-08T00:00:00.000Z',
          bucketStartDate: '2026-04-08T00:00:00.000Z',
          from: { status: 'known', model: 'gemini-2.0-flash' },
          to: { status: 'mixed', models: ['gemini-2.0-flash', 'gemini-2.5-flash'], includesUnknown: false },
        }],
      },
    },
  }
}

const TWO_BUCKETS = [
  {
    startDate: '2026-04-01T00:00:00.000Z', endDate: '2026-04-08T00:00:00.000Z',
    dataStartDate: '2026-04-03T14:20:00.000Z', dataEndDate: '2026-04-03T14:20:00.000Z', sweepCount: 1,
    citationRate: 0.25, cited: 1, total: 4, citationNotMeasured: 0, queryCount: 4, mentionRate: 0.5, mentionedCount: 2,
    mentionShare: { scope: 'non-brand', rate: 0.25, projectMentionSnapshots: 1, competitorMentionSnapshots: 3 },
    byProvider: { gemini: provider(0.25, 0.5), openai: provider(0.5, 0.25) },
    modelEvidenceByProvider: {
      gemini: { status: 'known', model: 'gemini-2.0-flash' },
      openai: { status: 'unknown' },
    },
  },
  {
    startDate: '2026-04-08T00:00:00.000Z', endDate: '2026-04-15T00:00:00.000Z',
    dataStartDate: '2026-04-11T08:05:00.000Z', dataEndDate: '2026-04-11T08:05:00.000Z', sweepCount: 1,
    citationRate: 0.75, cited: 3, total: 4, citationNotMeasured: 0, queryCount: 4, mentionRate: 0.5, mentionedCount: 2,
    mentionShare: { scope: 'non-brand', rate: 0.75, projectMentionSnapshots: 3, competitorMentionSnapshots: 1 },
    byProvider: { gemini: provider(0.75, 0.5) },
    modelEvidenceByProvider: {
      gemini: { status: 'mixed', models: ['gemini-2.0-flash', 'gemini-2.5-flash'], includesUnknown: false },
    },
  },
]

const TWO_BUCKETS_CHANGE: WindowChange = {
  citationRate: { first: 0.25, latest: 0.75, delta: 0.5 },
  mentionRate: { first: 0.5, latest: 0.5, delta: 0 },
  mentionShare: { first: 0.25, latest: 0.75, delta: 0.5 },
}

function whatChanged(): HTMLElement {
  return document.querySelector<HTMLElement>('details.av-wc')!
}

function changeRows(root: HTMLElement): string[][] {
  return [...root.querySelectorAll('.av-change-table tbody tr')].map(row => [...row.children].map(cell => (cell.textContent ?? '').replace(/\u00a0/g, ' ')))
}

function headlineText(): string {
  return [
    document.querySelector('.visibility-trend-current-label')?.textContent,
    document.querySelector('.visibility-trend-current-value')?.textContent,
  ].join(' ')
}

function detailsText(root: Element): string[] {
  const details = [...root.querySelectorAll(':scope > details.av-details, :scope .av-wc-body > details.av-details')][0]
  return [...(details?.querySelectorAll(':scope > .av-details-list > li') ?? [])].map(item => item.textContent ?? '')
}

function allTooltipTexts(container: HTMLElement): string[] {
  const buttons = within(container).queryAllByRole('button')
  return buttons.flatMap((btn) => {
    fireEvent.click(btn)
    const text = (screen.queryByRole('tooltip') ?? document.querySelector('.material-tooltip'))?.textContent
    fireEvent.click(btn)
    return text ? [text] : []
  })
}

/** A tracked competitor without a name. */
const site = (domain: string) => ({ domain, label: domain })

function renderEmbedSection(competitorDomains: readonly string[] = [], view: 'engines' | 'default' = 'engines', initialData?: ReturnType<typeof metricsDto>) {
  enableEmbed()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, initialData, initialDataUpdatedAt: 0 } } })
  const page = render(
    <QueryClientProvider client={queryClient}>
      <VisibilityTrendSection projectName="test-project" competitors={competitorDomains.map(site)} />
    </QueryClientProvider>,
  )
  if (view === 'engines') fireEvent.change(screen.getByRole('combobox', { name: 'Metric' }), { target: { value: 'mentioned' } })
  return page
}

const MODEL_EVENT_TIMEZONES = [
  { timezone: 'America/New_York', changeDay: 'Apr 7', anchorDay: 'Mar 24' },
  { timezone: 'Pacific/Auckland', changeDay: 'Apr 8', anchorDay: 'Mar 25' },
]

function observeInTimezone(timezone: string) {
  const original = process.env.TZ
  process.env.TZ = timezone
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-29T14:00:00.000Z'))
  onTestFinished(() => {
    vi.useRealTimers()
    if (original === undefined) delete process.env.TZ
    else process.env.TZ = original
  })
}

const PROVENANCE = { kind: 'frozen-simple', definitionRevision: null } as const

function makeV8Report(overrides: {
  queryClass?: 'non-brand' | 'branded' | 'unknown'
  trend?: Array<{
    runId: string
    createdAt: string
    mentionNum: number
    mentionDenom: number
    citedNum: number
    citedDenom: number
    continuityState?: 'first' | 'comparable' | 'definition-changed' | 'model-changed'
    queryCount?: number
    /** Some of its answers are missing, so the server gives it no rates. */
    unfinished?: boolean
  }>
  providers?: string[]
  latestRunId?: string | null
  completedAt?: string | null
  /** The check before the newest one, wherever it falls. Without it a lone check is the project's first. */
  previousCheckAt?: string
} = {}) {
  const queryClass = overrides.queryClass ?? 'non-brand'
  const trendPoints = overrides.trend ?? [
    { runId: 'run-1', createdAt: '2026-04-03T14:20:00.000Z', mentionNum: 2, mentionDenom: 4, citedNum: 1, citedDenom: 4, continuityState: 'first' as const },
    { runId: 'run-2', createdAt: '2026-04-11T08:05:00.000Z', mentionNum: 2, mentionDenom: 4, citedNum: 3, citedDenom: 4, continuityState: 'comparable' as const },
  ]
  const last = trendPoints.at(-1)
  const coverage = (numerator: number, denominator: number, unfinished = false) => unfinished
    ? { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' }
    : { numerator, denominator, rate: denominator > 0 ? numerator / denominator : null }
  return {
    selection: {
      mode: 'simple',
      queryClass,
      scope: { id: 'project', label: 'Whole site', kind: 'project', targetCount: 1 },
      provider: null,
      model: null,
      location: { kind: 'all' },
      time: { from: null, to: null },
      revision: null,
      run: { id: overrides.latestRunId !== undefined ? overrides.latestRunId : (last?.runId ?? null), explicit: false },
      provenance: PROVENANCE,
      measurement: {
        state: last ? 'measured' : 'not-measured',
        activeRevision: null,
        measuredRevision: null,
        awaitingSweep: false,
        pendingAssignmentCount: 0,
        completedAt: overrides.completedAt !== undefined ? overrides.completedAt : (last?.createdAt ?? null),
      },
      availability: { state: 'available' },
    },
    scopeOptions: [{ id: 'project', label: 'Whole site', kind: 'project', targetCount: 1 }],
    filterOptions: { providers: overrides.providers ?? ['gemini'], models: [], locations: [{ kind: 'all' }] },
    populations: [{
      queryClass,
      summary: {
        queryCount: 4,
        answerCount: last?.mentionDenom ?? 0,
        mentionCoverage: last ? coverage(last.mentionNum, last.mentionDenom, last.unfinished) : { numerator: null, denominator: null, rate: null },
        citationCoverage: last ? coverage(last.citedNum, last.citedDenom, last.unfinished) : { numerator: null, denominator: null, rate: null },
        propertyReach: { numerator: null, denominator: null, rate: null, reason: 'no-population' },
        outcomes: { bothSignals: 0, mentionedOnly: 0, citedOnly: 0, neither: 0, notMeasured: 0, total: 0 },
      },
      comparison: trendPoints.length === 1
        ? { state: 'unavailable', reason: overrides.previousCheckAt ? 'definition-changed' : 'no-previous-run', previousRun: overrides.previousCheckAt ? { id: 'run-0', createdAt: overrides.previousCheckAt } : null }
        : undefined,
      trend: trendPoints.map((pt, idx) => ({
        runId: pt.runId,
        createdAt: pt.createdAt,
        revision: null,
        provenance: PROVENANCE,
        queryCount: pt.queryCount ?? 4,
        answerCount: pt.mentionDenom,
        mentionCoverage: coverage(pt.mentionNum, pt.mentionDenom, pt.unfinished),
        citationCoverage: coverage(pt.citedNum, pt.citedDenom, pt.unfinished),
        continuity: { state: pt.continuityState ?? (idx === 0 ? 'first' : 'comparable'), comparedRunId: idx > 0 ? trendPoints[idx - 1]!.runId : null },
      })),
      queries: { items: [], nextCursor: null, total: 0 },
      evidence: { items: [], nextCursor: null, total: 0 },
      competitorAvailability: { state: 'available' },
      competitors: [],
      observedCompetitors: [],
      breakdown: { providers: [], properties: [], groups: [] },
    }],
  }
}

/** The page's one header, where the section writes the date of the check it shows. */
function WithPageHead({ children }: { children: React.ReactNode }) {
  const [line, setLine] = React.useState<HTMLElement | null>(null)
  const head = React.useMemo(() => ({ line, actions: null }), [line])
  return <PageHeadTarget.Provider value={head}><p ref={setLine} data-testid="page-subtitle" />{children}</PageHeadTarget.Provider>
}

function emptyLandscape(queryClass = 'non-brand') {
  return {
    window: '90d',
    scope: { kind: 'project' },
    project: null,
    pinned: [],
    observed: [],
    otherSources: [],
    evidence: { answeredResults: 0, sourceResults: 0, missingAnswerTextResults: 0, mentionCredits: 0, incompleteSourceResults: 0, excludedProbeResults: 0, excludedNonCompletedResults: 0 },
    filters: { scope: 'project', groupKey: null, provider: null, queryClass, location: null, runId: null },
    truncated: false,
  }
}

test('describes coincident Simple series and removes the note for a single signal', async () => {
  onTestFinished(mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/notes')) return jsonResponse({ notes: [] })
    return jsonResponse(metricsDto(TWO_BUCKETS.map(bucket => ({
      ...bucket, citationRate: bucket.mentionRate, cited: bucket.mentionedCount,
    }))))
  }))
  renderEmbedSection([], 'default')
  const note = await screen.findByText('Mention and citation rates match at every point.')
  fireEvent.click(screen.getByRole('checkbox', { name: 'Cited' }))
  expect(note.isConnected).toBe(false)
})

test('opens with both signals, protects the last line, then breaks one signal down by engine', async () => {
  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) {
      return jsonResponse(metricsDto(TWO_BUCKETS, 'non-brand', TWO_BUCKETS_CHANGE))
    }
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  renderEmbedSection(['competitor.com'], 'default')
  expect(screen.getByRole('heading', { name: /AI answers over time/ })).toBeTruthy()
  const signals = await screen.findByRole('group', { name: 'Trend legend' })
  expect(screen.getByRole('combobox', { name: 'Metric' })).toHaveProperty('value', 'both')
  expect([...document.querySelectorAll('.visibility-trend-current-value')].map(value => value.textContent)).toEqual(['50.0%', '75.0%'])
  expect(within(signals).getByText('50.0%')).toBeTruthy()
  expect(within(signals).getByText('75.0%')).toBeTruthy()
  fireEvent.click(within(signals).getByRole('checkbox', { name: 'Mentioned' }))
  expect((within(signals).getByRole('checkbox', { name: 'Cited' }) as HTMLInputElement).disabled).toBe(true)
  expect(screen.getByRole('img', { name: /^Cited trend chart/ })).toBeTruthy()

  fireEvent.change(screen.getByRole('combobox', { name: 'Metric' }), { target: { value: 'mentioned' } })
  const legend = screen.getByRole('list', { name: 'Engines' })
  expect(screen.getByRole('option', { name: 'Cited' })).toBeTruthy()
  expect(screen.queryByRole('option', { name: 'Mention share' })).toBeNull()
  const mentioned = screen.getByRole('combobox', { name: 'Metric' })
  expect(mentioned).toHaveProperty('value', 'mentioned')
  expect(mentioned.getAttribute('title')).toBeNull()
  const mentionedDescriptionId = mentioned.getAttribute('aria-describedby')
  expect(mentionedDescriptionId).toBeTruthy()
  expect(document.getElementById(mentionedDescriptionId!)?.textContent).toBe('Your brand or domain appears in the answer text.')

  // By engine is the default breakdown; All engines is the other mode.
  const byEngine = screen.getByRole('radio', { name: 'By engine' })
  const allEngines = screen.getByRole('radio', { name: 'All engines' })
  expect(byEngine.getAttribute('aria-checked')).toBe('true')
  expect(allEngines.getAttribute('aria-checked')).toBe('false')
  expect(screen.getByRole('combobox', { name: 'Time window' })).toHaveProperty('value', 'all')

  // The headline pools every answer; Details opens on its base and says it is
  // not an engine average. Mentioned sits at 0.5 in both buckets and the query
  // set held still, so its change reads as none, with no caveat beside it.
  expect(document.querySelector('.visibility-trend-current-delta')?.textContent).toBe('no change')
  expect(document.querySelector('.visibility-trend-current-label')?.textContent).toBe('Mentioned')
  expect(document.querySelector('.visibility-trend-current-value')?.textContent).toBe('50.0%')
  expect(headlineText()).toBe('Mentioned 50.0%')
  expect(document.querySelector('.visibility-trend-current .info-tooltip-trigger')).toBeNull()
  expect(screen.getByText('Mentioned rate across 2 checks. Latest 50.0%, no change over the period.')).toBeTruthy()
  expect(detailsText(document.querySelector('.visibility-trend')!)).toEqual([
    'Latest point: 2 of 4 answers',
    expect.stringMatching(/^Base: Apr 3(, 2026)? point$/),
    '50.0% pools all answers; not an average of engines',
  ])

  // The legend lists each engine with its latest value in the shared one-decimal percent format.
  expect(within(legend).getByText('Gemini')).toBeTruthy()
  expect(within(legend).getByText('OpenAI')).toBeTruthy()
  expect(within(legend).getByText('50.0%')).toBeTruthy()
  expect(within(legend).getByText('25.0%')).toBeTruthy()
  fireEvent.click(within(legend).getByRole('checkbox', { name: 'OpenAI' }))
  expect((within(legend).getByRole('checkbox', { name: 'Gemini' }) as HTMLInputElement).disabled).toBe(true)
  fireEvent.click(within(legend).getByRole('checkbox', { name: 'OpenAI' }))

  // Switching to All engines presses it (no refetch) and drops the per-engine
  // legend and the pooling note: the headline now matches the one plotted line.
  act(() => { fireEvent.click(allEngines) })
  expect(allEngines.getAttribute('aria-checked')).toBe('true')
  expect(byEngine.getAttribute('aria-checked')).toBe('false')
  expect(screen.queryByRole('list', { name: 'Engines' })).toBeNull()
  expect(screen.queryByText(/pools all answers/)).toBeNull()
})

test('keeps engine, service and custom provider readings distinct after a refresh', async () => {
  const byProvider = {
    gemini: provider(0.75, 0.5), 'cloro:gemini': provider(0.5, 0.25), 'exa:standard': provider(0.25, 0.75),
    ['__proto__']: provider(0, 0.5), constructor: provider(0, 0.5), __cited__: provider(1, 0.5),
  }
  const metrics = { ...metricsDto([{ ...TWO_BUCKETS[0], byProvider }, TWO_BUCKETS[1]]), byProvider }
  onTestFinished(mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) return jsonResponse(metrics)
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  }))
  renderEmbedSection([], 'engines', metricsDto(TWO_BUCKETS))

  const legend = await screen.findByRole('list', { name: 'Engines' })
  expect((await within(legend).findByText('Gemini via Cloro')).closest('li')?.textContent).toBe('Gemini via Cloro25.0%')
  expect(within(legend).getByText('Gemini').closest('li')?.textContent).toBe('Gemini50.0%')
  expect(within(legend).getByText('Standard via Exa').closest('li')?.textContent).toBe('Standard via Exa75.0%')
  expect(within(legend).getByText('__cited__').closest('li')?.textContent).toBe('__cited__50.0%')
  expect(within(legend).getByText('__proto__').closest('li')?.textContent).toBe('__proto__50.0%')
  expect(screen.getByTestId('trend-line-__proto__').getAttribute('data-points')).toBe('[50,null]')
  expect(screen.getByTestId('trend-line-cloro:gemini').getAttribute('data-points')).toBe('[25,null]')
  expect(screen.getByTestId('trend-line-gemini').getAttribute('data-points')).toBe('[50,50]')
  const summary = screen.getByRole('table', { name: 'Mentioned trend data' }).textContent
  expect(summary).toContain('__proto__ no data')
  expect(summary).toContain('Constructor no data')
})

test.each(MODEL_EVENT_TIMEZONES)('keeps model names out of the legend and lists each model change in What changed ($timezone)', async ({ timezone, changeDay }) => {
  observeInTimezone(timezone)
  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) {
      return jsonResponse(metricsDto(TWO_BUCKETS, 'non-brand', TWO_BUCKETS_CHANGE))
    }
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  renderEmbedSection()

  const legend = await screen.findByRole('list', { name: 'Engines' })
  expect(within(legend).getByText('Gemini')).toBeTruthy()
  expect(within(legend).getByText('OpenAI')).toBeTruthy()
  expect(within(legend).queryByText(/gemini-2|Unknown model/)).toBeNull()

  const changes = whatChanged()
  // The latest point (Apr 11) brought nothing new, so the line names the newest change.
  expect(changes.querySelector('.av-wc-summary')?.textContent).toBe(`No changes since ${changeDay}`)
  expect(changes.querySelector('.av-wc-toggle')?.textContent).toMatch(/^Show all 1/)
  expect(changeRows(changes)).toEqual([
    ['Gemini', changeDay, 'gemini-2.0-flash', 'gemini-2.0-flash, gemini-2.5-flash'],
  ])
  // Model names left the legend, so a latest point that pools two models is said in Details.
  expect(detailsText(changes)).toEqual(['Apr 11 point mixes Gemini models: gemini-2.0-flash and gemini-2.5-flash'])
  expect(screen.queryByText(/on or before/)).toBeNull()
  expect(screen.queryByText(/most recent/)).toBeNull()
})

test.each(MODEL_EVENT_TIMEZONES)('dates an anchored change "on or before" and says how much history is shown ($timezone)', async ({ timezone, changeDay }) => {
  observeInTimezone(timezone)
  const anchored = metricsDto(TWO_BUCKETS, 'non-brand', TWO_BUCKETS_CHANGE)
  Object.assign(anchored.modelAttribution.gemini.events[0]!, { fromPreWindowAnchor: true })
  Object.assign(anchored.modelAttribution.gemini, { eventTotal: 84 })

  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) {
      return jsonResponse(anchored)
    }
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  renderEmbedSection()

  expect(await screen.findByText(`on or before ${changeDay}`)).toBeTruthy()
  expect(detailsText(whatChanged())).toContain('Gemini: most recent 1 of 84 changes')
})

test('shows an empty state when there are no checks yet', async () => {
  vi.stubEnv('TZ', 'America/New_York')
  onTestFinished(() => { vi.unstubAllEnvs() })
  // Embed empty state
  onTestFinished(mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) return jsonResponse(metricsDto([]))
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  }))
  renderEmbedSection()
  await waitFor(() => {
    expect(screen.getByText('No full checks for these queries in this period. Saved answers appear under Query evidence.')).toBeTruthy()
  })

  // App v8 empty state
  cleanup()
  delete window.__CANONRY_CONFIG__
  onTestFinished(serveRuns([], []))
  const app = (evidence?: []) => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <WithPageHead><VisibilityTrendSection projectName="test-project" evidence={evidence} /></WithPageHead>
    </QueryClientProvider>,
  )
  app()
  expect(await screen.findByText('The trend starts with the next check')).toBeTruthy()
  await waitFor(() => expect(screen.getByTestId('page-subtitle').textContent).toBe(' · No completed check yet'))

  // A read that failed is not a project without checks.
  cleanup()
  let failing = true
  onTestFinished(mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project')) return jsonResponse({ id: 'p1', name: 'test-project', canonicalDomain: 'test.example', providers: ['gemini'], locations: [] })
    if (path.endsWith('/projects/test-project/visibility-report')) return failing ? jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'The report could not be read.' } }, 500) : jsonResponse(makeV8Report())
    if (path.endsWith('/projects/test-project/analytics/competitors')) return jsonResponse(emptyLandscape())
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  }))
  app([])
  const failure = await screen.findByRole('alert')
  expect(failure.textContent).toContain('AI visibility unavailable')
  expect(screen.getByTestId('page-subtitle').textContent).toBe('')
  expect(screen.queryByText('The trend starts with the next check')).toBeNull()
  failing = false
  fireEvent.click(within(failure).getByRole('button', { name: 'Retry' }))
  await waitFor(() => expect(screen.getByTestId('page-subtitle').textContent).toMatch(/Checked Apr 11.*, 4:05 AM EDT/))
})

test('carries pooled classification-unavailable scope without labeling an unsplit basket non-brand', async () => {
  const requests: string[] = []
  onTestFinished(mockFetch((url) => {
    requests.push(url)
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project')) return jsonResponse({ id: 'p1', name: 'test-project', canonicalDomain: 'test.example', providers: ['gemini'], locations: [] })
    if (path.endsWith('/projects/test-project/visibility-report')) return jsonResponse(makeV8Report({ queryClass: 'unknown', trend: [] }))
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  }))

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <VisibilityTrendSection projectName="test-project" competitors={[site('competitor.com')]} queryClass="unknown" evidence={[]} />
    </QueryClientProvider>,
  )
  await screen.findByText('The trend starts with the next check')
  expect(screen.queryByRole('radiogroup', { name: 'Query type' })).toBeNull()
  expect(screen.queryByRole('button', { name: /Share of voice/ })).toBeNull()
  expect(screen.queryByText('Share of voice')).toBeNull()
  expect(requests.some(url => url.includes('/analytics/competitors'))).toBe(false)
})

test('renders share of voice as a metric view in v8 AI Visibility and switches the chart view', async () => {
  let release!: () => void
  const slow = new Promise<void>(resolve => { release = resolve })
  let failing = true
  let noShare: 'no-mentions' | 'no-competitors' | null = null
  let places: 'one' | 'two' | 'two, with a brand left out of the trend' = 'one'
  let periodReads = 0
  const runReads: string[] = []
  const restore = mockFetch(async (url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project')) return jsonResponse({ id: 'p1', name: 'test-project', canonicalDomain: 'test.example', providers: ['gemini'], locations: [] })
    if (path.endsWith('/projects/test-project/visibility-report')) return jsonResponse(makeV8Report())
    if (path.endsWith('/projects/test-project/analytics/competitors')) {
      await slow
      if (failing) return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Database is busy' } }, 500)
      if (noShare) return jsonResponse({ ...emptyLandscape('non-brand'), reason: noShare })
      const runId = new URL(url, 'http://localhost').searchParams.get('runId')
      if (runId) runReads.push(runId)
      else periodReads += 1
      if (places !== 'one') {
        // Asked in York and Leeds together, which is two runs. York alone would give 66.7%.
        const share = (you: number, total: number) => ({
          evidence: { mentionCredits: total, answeredResults: total, sourceResults: total, citationMeasuredResults: total },
          brands: [['test.example', you] as const, ['competitor.com', total - you] as const].map(([domain, mentionCount]) => ({ domain, label: domain, mentionCount, citationCount: 0, shareOfVoice: 100 * mentionCount / total })),
        })
        const { evidence, brands } = runId === 'york' ? share(4, 6) : share(6, 12)
        const createdAt = '2026-04-11T08:05:00.000Z'
        const points = [{ runId: 'york', runIds: ['york', 'leeds'], createdAt, comparableToPrevious: true, ...evidence, brands: places === 'two' ? brands : brands.slice(0, 1) }]
        const before = share(3, 12)
        points.unshift({ ...points[0]!, runId: 'york-1', runIds: ['york-1', 'leeds-1'], createdAt: '2026-04-03T14:20:00.000Z', ...before.evidence, brands: before.brands })
        // Finished after the report was read, so it is not the check on show.
        const late = share(1, 20)
        const lateCheck = { createdAt: '2026-04-12T14:20:00.000Z', runIds: ['late'] }
        if (places === 'two') {
          const silent = { evidence: { ...late.evidence, mentionCredits: 0 }, brands: late.brands.map(brand => ({ ...brand, mentionCount: 0, shareOfVoice: null })) }
          points.push(
            { ...points[0]!, runId: 'late', ...lateCheck, comparableToPrevious: false, ...late.evidence, brands: late.brands },
            { ...points[0]!, runId: 'silent', createdAt: '2026-04-13T14:20:00.000Z', runIds: ['silent'], comparableToPrevious: false, ...silent.evidence, brands: silent.brands },
          )
        }
        return jsonResponse({
          ...emptyLandscape('non-brand'), project: brands[0], pinned: [brands[1]], evidence: { ...emptyLandscape().evidence, ...evidence },
          latestCheck: places === 'two' ? lateCheck : { createdAt, runIds: ['york', 'leeds'] }, ...(runId ? {} : { trend: { truncated: places !== 'two', points } }),
        })
      }
      return jsonResponse({
        ...emptyLandscape('non-brand'),
        project: { domain: 'test.example', label: 'test', surfaceClass: 'own', pinned: false, mentionCount: 3, shareOfVoice: 75, citationCount: 2, answeredResults: 4, firstSeenAt: '2026-04-03T14:20:00.000Z', lastSeenAt: '2026-04-11T08:05:00.000Z', sampleUrls: [] },
        pinned: [{ domain: 'competitor.com', label: 'competitor', surfaceClass: 'direct-competitor', pinned: true, mentionCount: 1, shareOfVoice: 25, citationCount: 1, answeredResults: 4, firstSeenAt: '2026-04-03T14:20:00.000Z', lastSeenAt: '2026-04-11T08:05:00.000Z', sampleUrls: [] }],
        evidence: { answeredResults: 4, sourceResults: 3, citationMeasuredResults: 4, missingAnswerTextResults: 0, mentionCredits: 4, incompleteSourceResults: 0, excludedProbeResults: 0, excludedNonCompletedResults: 0 },
        trend: {
          truncated: false,
          points: [
            { runId: 'run-1', createdAt: '2026-04-03T14:20:00.000Z', comparableToPrevious: false, mentionCredits: 4, answeredResults: 4, sourceResults: 3, citationMeasuredResults: 4, brands: [{ domain: 'test.example', label: 'test', mentionCount: 1, citationCount: 1, shareOfVoice: 25 }, { domain: 'competitor.com', label: 'competitor', mentionCount: 3, citationCount: 1, shareOfVoice: 75 }] },
            { runId: 'run-2', createdAt: '2026-04-11T08:05:00.000Z', comparableToPrevious: true, mentionCredits: 4, answeredResults: 4, sourceResults: 3, citationMeasuredResults: 4, brands: [{ domain: 'test.example', label: 'test', mentionCount: 3, citationCount: 2, shareOfVoice: 75 }, { domain: 'competitor.com', label: 'competitor', mentionCount: 1, citationCount: 1, shareOfVoice: 25 }] },
          ],
        },
      })
    }
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const section = (analyticsRevision: string) => (
    <QueryClientProvider client={client}>
      <VisibilityTrendSection projectName="test-project" competitors={[site('competitor.com')]} evidence={[]} analyticsRevision={analyticsRevision} />
    </QueryClientProvider>
  )
  const { rerender } = render(section('run-1'))

  // Until the competitor results are read, nobody can say that no brand was named.
  const shareTab = await screen.findByRole('button', { name: /Share of voice/ })
  expect(within(shareTab).getByText('Loading…')).toBeTruthy()
  expect(screen.queryByText(/^(None|No brand was named)$/)).toBeNull()
  release()
  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('Could not load competitor results.')
  expect(within(shareTab).getByText('Could not load')).toBeTruthy()
  expect(screen.queryByText(/^(None|No brand was named)$/)).toBeNull()
  failing = false
  fireEvent.click(within(alert).getByRole('button', { name: 'Try again' }))
  expect(await within(shareTab).findByText('75.0%')).toBeTruthy()
  expect(screen.queryByRole('alert')).toBeNull()

  // A check that finishes while the page is open is read into the chart too.
  expect(periodReads).toBe(1)
  rerender(section('run-2'))
  await waitFor(() => expect(periodReads).toBe(2))
  expect(await within(shareTab).findByText('75.0%')).toBeTruthy()
  expect(within(shareTab).getByText('3 of 4 brand mentions')).toBeTruthy()
  expect(within(shareTab).getByText('50.0 pts')).toBeTruthy()
  fireEvent.click(shareTab)
  expect(await screen.findByRole('heading', { name: 'Share of voice at each check' })).toBeTruthy()
  expect(screen.getByText('75.0%', { selector: 'td' })).toBeTruthy()
  // No check on the chart comes before the first one, so it carries no reason.
  expect(screen.queryByText('New setup')).toBeNull()

  // Blue counts mentions and teal counts citations, on the line as on the bars.
  const own = () => document.querySelector<HTMLElement>('[data-testid^="trend-line-"][data-stroke]:last-of-type')!.dataset.stroke
  expect(own()).toBe('var(--you)')
  // One answer listed no source. A competitor's cited rate still counts it, as yours does.
  fireEvent.click(screen.getByRole('button', { name: /^Cited/ }))
  expect(own()).toBe('var(--cited)')
  // Mentioned and Cited stand together until someone hides the second one. Share of voice stands alone.
  const chartColumns = () => within(screen.getByRole('table', { name: /at each check/ })).getAllByRole('columnheader').map(cell => cell.textContent)
  expect(chartColumns()).toEqual(['Date', 'test-project', 'test-project, Mentioned', 'What changed'])
  expect(screen.queryByText(/are the same at every check/)).toBeNull()
  fireEvent.click(screen.getByRole('checkbox', { name: 'Also show Mentioned' }))
  expect(chartColumns()).toEqual(['Date', 'test-project', 'What changed'])
  fireEvent.click(shareTab)
  expect(screen.queryByRole('checkbox', { name: /^Also show/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: /^Cited/ }))
  fireEvent.click(within(screen.getByRole('list', { name: 'Brands' })).getByRole('button', { name: /competitor/i }))
  expect(await screen.findAllByText('25.0%', { selector: 'td' })).toHaveLength(3)
  expect(screen.queryByText('33.3%')).toBeNull()

  // A check of two places is one share over both. Its point on the trend has it, unless brands were left out there.
  for (const next of ['two', 'two, with a brand left out of the trend'] as const) {
    places = next
    rerender(section(next))
    expect(await within(shareTab).findByText('50.0%')).toBeTruthy()
    expect(within(shareTab).getByText('6 of 12 brand mentions')).toBeTruthy()
    expect(within(shareTab).getByText('25.0 pts')).toBeTruthy()
    expect(runReads).toEqual(next === 'two' ? [] : ['york,leeds'])
    if (next !== 'two') continue
    // The API does not say why two checks cannot be compared: a new setup, or only an answer that is missing.
    fireEvent.click(shareTab)
    const rows = within(await screen.findByRole('table', { name: 'Share of voice at each check' })).getAllByRole('row').slice(1)
    expect(rows.map(row => within(row).getAllByRole('cell').at(-1)!.textContent)).toEqual(['—', '—', 'Not compared', 'No brand named'])
  }
  places = 'one'

  // Another period's results do not load: the chart says so, never that the period had no checks.
  fireEvent.click(screen.getByRole('button', { name: /^Share of voice/ }))
  failing = true
  fireEvent.click(screen.getByRole('button', { name: 'Last 90 days' }))
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Last 30 days' }))
  expect(await screen.findByText('Could not load', { selector: 'p' })).toBeTruthy()
  expect(screen.queryByText(/^(No checks in this period|The trend starts with the next check)$/)).toBeNull()

  // That period had checks, and no answer in them named a brand.
  failing = false
  noShare = 'no-mentions'
  fireEvent.click(within(await screen.findByRole('alert')).getByRole('button', { name: 'Try again' }))
  expect(await screen.findByText('No brand was named in this period')).toBeTruthy()
  expect(await within(shareTab).findByText('No brand was named')).toBeTruthy()
  expect(screen.queryByText('No checks in this period')).toBeNull()
  // Without a competitor there is nothing to have a share of, whoever was named.
  noShare = 'no-competitors'
  rerender(section('no competitors'))
  expect(await within(shareTab).findByText('No competitors are tracked')).toBeTruthy()
  expect(screen.getAllByText('No competitors are tracked')).toHaveLength(2)
  expect(screen.queryByText(/^No brand was named/)).toBeNull()
})

const ENGINES = ['gemini', 'openai', 'openrouter:openai/gpt-5.4'] as const
type Engine = typeof ENGINES[number]
interface SavedRun {
  id: string
  at: string
  status?: 'completed' | 'partial' | 'cancelled'
  /** The queries this run was asked to answer. Left out, it checked the whole project. */
  only?: string[]
  /** Where this run asked from. OpenAI ignores it here, and its answers are then saved without a place. */
  place?: string
  /** Each query's answers: whether each engine named the brand. An engine that failed has none. */
  answers: Record<string, Partial<Record<Engine, boolean>>>
  /** The run froze the answers it expected. The report gives no rates to a check that is missing one. */
  unfinished?: boolean
}

/** Reads that wait: the list of runs, and the report for one place. */
interface Waits { runs?: Promise<void>; placeReport?: Promise<void> }

/** Answers every read AI Visibility makes from one table of saved runs, as the server derives them. */
function serveRuns(runs: SavedRun[], tracked: string[], waits: Waits = {}) {
  const createdAt = (id: string) => runs.find(run => run.id === id)!.at
  const run = ({ id, at, status = 'completed', only, place = null }: SavedRun) => ({
    id, projectId: 'p1', kind: 'answer-visibility', status, trigger: 'manual', location: place, error: null,
    createdAt: at, startedAt: at, finishedAt: at, queries: only ?? null, measurementScope: null,
  })
  const answers = (saved: SavedRun) => Object.entries(saved.answers).flatMap(([query, engines]) =>
    Object.entries(engines).map(([provider, answerMentioned]) => ({
      id: `${saved.id}-${query}-${provider}`, runId: saved.id, queryId: query, query, provider, model: `${provider}-test`, servedModel: null,
      location: provider === 'openai' ? null : saved.place ?? null, answerMentioned, mentionState: answerMentioned ? 'mentioned' : 'not-mentioned', citationState: 'not-cited',
      answerText: `About ${query}`, citedDomains: [], competitorOverlap: [], recommendedCompetitors: [], groundingSources: [], searchQueries: [], createdAt: saved.at,
    })))
  const history = (saved: SavedRun[], query: string, provider?: string) => saved.flatMap(answers)
    .filter(answer => answer.query === query && (!provider || answer.provider === provider))
    .map(({ runId, answerMentioned, mentionState, citationState, location }) => ({
      runId, createdAt: createdAt(runId), answerMentioned, mentionState, citationState, location, transition: 'not-cited', mentionTransition: mentionState,
    }))
  const locations = [...new Set(runs.flatMap(({ place }) => place ?? []))].map(label => ({ label, city: label, region: '', country: 'GB' }))
  /** The checks a read asks for, each with the answers it counts. */
  const checksFor = (searchParams: URLSearchParams) => {
    const [from, to, engine, location] = ['from', 'to', 'provider', 'location'].map(name => searchParams.get(name))
    const checks = runs.filter(({ at, status, only, place }) => !only && status !== 'cancelled' && (!from || at >= from) && (!to || at <= to) && (!location || place === location))
    // A check of several places is one run per place, all started together.
    return [...new Set(checks.map(({ at }) => at))].map((at) => {
      const asked = checks.filter(saved => saved.at === at)
      const counted = asked.flatMap(answers).filter(answer => !engine || answer.provider === engine)
      return { at, asked, counted, named: counted.filter(answer => answer.answerMentioned).length }
    })
  }
  return mockFetch(async (url) => {
    const { pathname, searchParams } = new URL(url, 'http://localhost')
    const path = pathname.replace(/^\/api\/v1/, '')
    if (path === '/projects/test-project') return jsonResponse({ id: 'p1', name: 'test-project', displayName: 'Northstar', canonicalDomain: 'test.example', country: 'US', language: 'en', tags: [], labels: {}, providers: ['gemini', 'openai'], locations })
    if (path === '/projects/test-project/runs') { await waits.runs; return jsonResponse(runs.map(run)) }
    if (path === '/projects/test-project/queries') return jsonResponse(tracked.map(query => ({ id: query, query, createdAt: '2026-01-01T00:00:00.000Z' })))
    if (path === '/projects/test-project/timeline') {
      const window = runs.slice(-Number(searchParams.get('limit')))
      return jsonResponse(tracked.map(query => ({
        query, runs: history(window, query), modelRuns: {},
        providerRuns: Object.fromEntries(ENGINES.map(engine => [engine, history(window, query, engine)]).filter(([, rows]) => rows!.length > 0)),
      })))
    }
    if (path.startsWith('/runs/')) {
      const saved = runs.find(({ id }) => path === `/runs/${id}`)!
      return jsonResponse({ ...run(saved), snapshots: answers(saved) })
    }
    if (path === '/projects/test-project/visibility-report') {
      if (searchParams.has('location')) await waits.placeReport
      return jsonResponse(makeV8Report({
        providers: ['gemini', 'openai'],
        trend: checksFor(searchParams).map(({ at, asked, counted, named }) => ({
          runId: asked[0]!.id, createdAt: at, mentionNum: named, mentionDenom: counted.length, citedNum: 0, citedDenom: counted.length,
          continuityState: 'comparable' as const, queryCount: new Set(asked.flatMap(saved => Object.keys(saved.answers))).size, unfinished: asked.some(saved => saved.unfinished),
        })),
      }))
    }
    if (path === '/projects/test-project/analytics/competitors') {
      // One competitor is named in every answer. A check without an answer to count is left out.
      const points = checksFor(searchParams).filter(({ counted }) => counted.length > 0).map(({ at, asked, counted, named }, index) => {
        const mentionCredits = named + counted.length
        return {
          runId: asked[0]!.id, runIds: asked.map(({ id }) => id), createdAt: at, comparableToPrevious: index > 0, mentionCredits,
          answeredResults: counted.length, sourceResults: counted.length, citationMeasuredResults: counted.length,
          brands: [['test.example', named] as const, ['rival.example', counted.length] as const].map(([domain, mentionCount]) => ({ domain, label: domain, mentionCount, citationCount: 0, shareOfVoice: 100 * mentionCount / mentionCredits })),
        }
      })
      const newest = points.at(-1)
      if (!newest) return jsonResponse(emptyLandscape())
      return jsonResponse({
        ...emptyLandscape(), project: newest.brands[0], pinned: [newest.brands[1]], latestCheck: { createdAt: newest.createdAt, runIds: newest.runIds }, trend: { truncated: false, points },
        evidence: { ...emptyLandscape().evidence, mentionCredits: newest.mentionCredits, answeredResults: newest.answeredResults },
      })
    }
    if (path === '/projects/test-project/notes') return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
}

/** The page's trend above its Queries list, on the same saved answers. */
function AiVisibility() {
  const [provider, setProvider] = React.useState('')
  const [place, setPlace] = React.useState('')
  const { commandCenter } = useProjectDashboard('test-project', { evidence: true, place })
  return (
    <WithPageHead>
      <VisibilityTrendSection projectName="test-project" provider={provider} onProviderChange={setProvider} location={place} onLocationChange={setPlace} />
      <EvidenceTable evidence={commandCenter?.visibilityEvidence ?? []} providerSelection={provider} onProviderSelectionChange={setProvider} />
    </WithPageHead>
  )
}

test('the change compares each answer with the check before, whatever else has asked it since', async () => {
  vi.stubEnv('TZ', 'America/New_York')
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-04-14T14:00:00.000Z') })
  onTestFinished(() => { vi.unstubAllEnvs(); vi.useRealTimers() })
  Element.prototype.scrollIntoView = vi.fn()
  const open = (runs: SavedRun[], tracked: string[], page = <AiVisibility />, waits?: Waits) => {
    cleanup()
    onTestFinished(serveRuns(runs, tracked, waits))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}>{page}</QueryClientProvider>)
    return client
  }
  const pick = (from: string, to: string) => {
    fireEvent.click(screen.getByRole('button', { name: from }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: to }))
  }
  const endOn = (to: string) => {
    pick('Last 90 days', 'Other dates')
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-03-15' } })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: to } })
  }
  /** The first line to stand by the numbers, and the number it stands by. None may show while either still loads. */
  const change = async (line: string, mentioned: string) => {
    expect((await screen.findByText(/^(Change since|New |No (earlier )?answers|Answers are|First check|One check)/)).textContent).toBe(line)
    expect(screen.getByRole('button', { name: `Mentioned ${mentioned}` })).toBeTruthy()
  }

  open([
    { id: 'mar-27', at: '2026-03-27T14:00:00.000Z', answers: { 'metal roofs': { gemini: false, openai: true }, 'roof repair': { gemini: false, openai: true }, 'slate roofs': { gemini: true, openai: false }, 'flat roofs': { gemini: true, openai: false } } },
    { id: 'apr-3', at: '2026-04-03T14:00:00.000Z', status: 'partial', answers: { 'metal roofs': { gemini: true }, 'roof repair': { gemini: false }, 'slate roofs': { gemini: true }, 'flat roofs': { gemini: true } } },
    { id: 'by-hand', at: '2026-04-08T20:00:00.000Z', only: ['flat roofs'], answers: { 'flat roofs': { gemini: false, openai: true } } },
    { id: 'stopped', at: '2026-04-09T20:00:00.000Z', status: 'cancelled', answers: { 'metal roofs': { gemini: false }, 'roof repair': { gemini: true }, 'slate roofs': { gemini: false } } },
    { id: 'apr-11', at: '2026-04-11T14:00:00.000Z', answers: { 'metal roofs': { gemini: true, openai: true }, 'roof repair': { gemini: true, openai: true }, 'slate roofs': { gemini: false, openai: true }, 'flat roofs': { gemini: false, openai: false } } },
    { id: 'by-hand-since', at: '2026-04-13T20:00:00.000Z', only: ['metal roofs', 'green roofs'], answers: { 'metal roofs': { gemini: false }, 'green roofs': { gemini: true } } },
  ], ['metal roofs', 'roof repair', 'slate roofs', 'flat roofs', 'green roofs'])
  // Gemini named the brand in 3 of 4, then 2 of 4. OpenAI failed on Apr 3, so nothing says how it changed since.
  await change('Change since Apr 3, without OpenAI', '62.5% 5 of 8 answers, down 25.0 pts since Apr 3')
  // The links count the queries their tabs list. The query asked only by hand is on the list and in no change.
  fireEvent.click(screen.getByRole('button', { name: '2 queries lost' }))
  expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Lost 2')
  expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['All 5', 'Lost 2', 'Gained 1', 'Not mentioned 1', 'Not cited 5'])
  // OpenAI's own change reaches back to the last check it answered.
  pick('All engines', 'OpenAI')
  await change('Change since Mar 27', '75.0% 3 of 4 answers, up 25.0 pts since Mar 27')
  pick('OpenAI', 'All engines')
  endOn('2026-04-05')
  await change('Change since Mar 27, without OpenAI', '75.0% 3 of 4 answers, up 25.0 pts since Mar 27')
  expect(screen.queryByRole('button', { name: /lost|gained/ })).toBeNull()

  // Two queries were removed since Apr 3. The ones left went up, but that check as a whole went down.
  open([
    { id: 'mar-20', at: '2026-03-20T14:00:00.000Z', answers: { 'metal roofs': { gemini: false }, 'roof repair': { gemini: false }, 'tile roofs': { gemini: true }, 'flat roofs': { gemini: true } } },
    { id: 'apr-3', at: '2026-04-03T14:00:00.000Z', answers: { 'metal roofs': { gemini: true }, 'roof repair': { gemini: false }, 'tile roofs': { gemini: false }, 'flat roofs': { gemini: false } } },
    { id: 'apr-11', at: '2026-04-11T14:00:00.000Z', answers: { 'metal roofs': { gemini: true }, 'roof repair': { gemini: true } } },
  ], ['metal roofs', 'roof repair'])
  await change('Change since Apr 3, on the 2 queries asked both times', '100% 2 of 2 answers, up 50.0 pts since Apr 3')
  endOn('2026-04-05')
  await change('Change since Mar 20', '25.0% 1 of 4 answers, down 25.0 pts since Mar 20')
  // Only the first of the three checks. The next one already ran, so the trend does not wait for it.
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-03-25' } })
  expect(await screen.findByText('First check')).toBeTruthy()
  expect(screen.getByText('2 of 4 answers')).toBeTruthy()
  expect(screen.getByText('One check in this period')).toBeTruthy()

  // Two queries were added since Apr 3.
  open([
    { id: 'apr-3', at: '2026-04-03T14:00:00.000Z', answers: { 'metal roofs': { gemini: true }, 'roof repair': { gemini: false } } },
    { id: 'apr-11', at: '2026-04-11T14:00:00.000Z', answers: { 'metal roofs': { gemini: true }, 'roof repair': { gemini: true }, 'tile roofs': { gemini: false }, 'flat roofs': { gemini: false } } },
  ], ['metal roofs', 'roof repair', 'tile roofs', 'flat roofs'])
  await change('Change since Apr 3, on the 2 queries asked both times', '50.0% 2 of 4 answers, up 50.0 pts since Apr 3')

  // A second check late on Apr 11 stands for the one 21 hours before. OpenAI only answered that one.
  open([
    { id: 'mar-27', at: '2026-03-27T14:00:00.000Z', answers: { 'metal roofs': { gemini: false }, 'roof repair': { gemini: false } } },
    { id: 'apr-11', at: '2026-04-11T04:30:00.000Z', answers: { 'metal roofs': { gemini: true, openai: true }, 'roof repair': { gemini: true, openai: true } } },
    { id: 'apr-11-again', at: '2026-04-12T01:30:00.000Z', status: 'partial', answers: { 'metal roofs': { gemini: true }, 'roof repair': { gemini: false } } },
  ], ['metal roofs', 'roof repair'])
  await change('Change since Mar 27', '50.0% 1 of 2 answers, up 50.0 pts since Mar 27')
  pick('All engines', 'OpenAI')
  await change('No answers in the latest check', 'Not measured 0 of 0 answers')
  expect(within(screen.getByRole('button', { name: /^Share of voice/ })).getByText('Not measured')).toBeTruthy()

  // OpenAI is new here, not the query.
  open([
    { id: 'mar-27', at: '2026-03-27T14:00:00.000Z', answers: { 'metal roofs': { gemini: false } } },
    { id: 'apr-11', at: '2026-04-11T14:00:00.000Z', answers: { 'metal roofs': { gemini: true, openai: true } } },
  ], ['metal roofs'])
  await change('Change since Mar 27, without OpenAI', '100% 2 of 2 answers, up 100.0 pts since Mar 27')
  pick('All engines', 'OpenAI')
  await change('No earlier answers to compare with', '100% 1 of 1 answers')

  // The only engine moved from OpenAI to OpenRouter. The query is the same.
  open([
    { id: 'mar-27', at: '2026-03-27T14:00:00.000Z', answers: { 'metal roofs': { openai: false } } },
    { id: 'apr-11', at: '2026-04-11T14:00:00.000Z', answers: { 'metal roofs': { 'openrouter:openai/gpt-5.4': true } } },
  ], ['metal roofs'])
  await change('New AI engines, so no change is shown', '100% 1 of 1 answers')
  // With a new query beside it, the engine alone does not explain why nothing compares.
  open([
    { id: 'mar-27', at: '2026-03-27T14:00:00.000Z', answers: { 'metal roofs': { openai: false } } },
    { id: 'apr-11', at: '2026-04-11T14:00:00.000Z', answers: { 'metal roofs': { gemini: true }, 'tile roofs': { gemini: false } } },
  ], ['metal roofs', 'tile roofs'])
  await change('New queries, so no change is shown', '50.0% 1 of 2 answers')

  // Leeds was not asked again on Apr 11. An answer counts where its run asked, even one saved without a place.
  let readPlace!: () => void
  const reads = open([
    { id: 'mar-27-york', at: '2026-03-27T14:00:00.000Z', place: 'York', answers: { 'metal roofs': { gemini: true, openai: false }, 'roof repair': { gemini: true, openai: false } } },
    { id: 'mar-27-leeds', at: '2026-03-27T14:00:00.000Z', place: 'Leeds', answers: { 'metal roofs': { gemini: true, openai: false }, 'roof repair': { gemini: false, openai: false } } },
    { id: 'apr-3-york', at: '2026-04-03T14:00:00.000Z', place: 'York', answers: { 'metal roofs': { gemini: true, openai: false }, 'roof repair': { gemini: true, openai: false } } },
    { id: 'apr-3-leeds', at: '2026-04-03T14:00:00.000Z', place: 'Leeds', answers: { 'metal roofs': { gemini: true, openai: true }, 'roof repair': { gemini: false, openai: true } } },
    { id: 'apr-11-york', at: '2026-04-11T14:00:00.000Z', place: 'York', answers: { 'metal roofs': { gemini: true, openai: true }, 'roof repair': { gemini: false, openai: true } } },
  ], ['metal roofs', 'roof repair'], undefined, { placeReport: new Promise(resolve => { readPlace = resolve }) })
  const tabs = () => screen.getAllByRole('tab').map(tab => tab.textContent)
  const york = ['All 2', 'Lost 1', 'Gained 2', 'Not mentioned 0', 'Not cited 2']
  await change('Change since Apr 3, on the 4 answers both checks have', '75.0% 3 of 4 answers, up 25.0 pts since Apr 3')
  await waitFor(() => expect(tabs()).toEqual(york))
  const figures = () => screen.getAllByRole('button', { name: /^(Mentioned|Cited|Share of voice) / })
  expect(figures()[2]!.getAttribute('aria-label')).toBe('Share of voice 42.9% 3 of 7 brand mentions, up 4.4 pts since Apr 3')
  pick('All places', 'York')
  // Only York's report is still to come. Until it is read the numbers are every place's, dimmed, and nothing else of York's says how they changed.
  await waitFor(() => expect(reads.isFetching()).toBe(1))
  expect(figures().map(figure => figure.getAttribute('aria-label'))).toEqual(['Mentioned 75.0% 3 of 4 answers', 'Cited 0% 0 of 4 answers', 'Share of voice 42.9% 3 of 7 brand mentions'])
  expect(figures()[0]!.closest('.opacity-60')).toBeTruthy()
  readPlace()
  await change('Change since Apr 3', '75.0% 3 of 4 answers, up 25.0 pts since Apr 3')
  expect(figures()[2]!.getAttribute('aria-label')).toBe('Share of voice 42.9% 3 of 7 brand mentions, up 9.5 pts since Apr 3')
  expect(figures()[0]!.closest('.opacity-60')).toBeNull()
  await waitFor(() => expect(tabs()).toEqual(york))
  pick('York', 'Leeds')
  await change('Change since Mar 27', '75.0% 3 of 4 answers, up 50.0 pts since Mar 27')
  await waitFor(() => expect(tabs()).toEqual(['All 2', 'Lost 0', 'Gained 2', 'Not mentioned 0', 'Not cited 2']))

  // Last checked in January. The answers are still on the page, so it never says there was no check, even before the runs are read.
  let readRuns!: () => void
  open([
    { id: 'jan-5', at: '2026-01-05T15:00:00.000Z', answers: { 'metal roofs': { gemini: true } } },
    { id: 'by-hand', at: '2026-04-08T20:00:00.000Z', only: ['metal roofs'], answers: { 'metal roofs': { gemini: true } } },
  ], ['metal roofs'], undefined, { runs: new Promise(resolve => { readRuns = resolve }) })
  const head = () => screen.getByTestId('page-subtitle').textContent
  await waitFor(() => expect(head()).toMatch(/check/))
  expect(head()).toContain('No AI checks in the last 90 days')
  readRuns()
  pick('Last 90 days', 'Last 30 days')
  await waitFor(() => expect(head()).toContain('No AI checks in the last 30 days'))
  pick('Last 30 days', 'Other dates')
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-02-01' } })
  fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-04-14' } })
  await waitFor(() => expect(head()).toContain('No AI checks in the selected dates'))
  fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-01-02' } })
  expect(head()).not.toContain('check')
  await waitFor(() => expect(head()).toContain('Latest check Jan 5, 10:00 AM EST'))
  // Setup asked only the chosen queries. That is no check of the project yet.
  const setup: SavedRun = { id: 'setup', at: '2026-04-13T15:00:00.000Z', only: ['metal roofs'], answers: { 'metal roofs': { gemini: true } } }
  open([setup], ['metal roofs'])
  await waitFor(() => expect(head()).toContain('No completed check yet'))
  // An Advanced report leaves out what ran before its plan was published, so it only speaks for its own setup.
  for (const [dates, period] of [[{}, 'last 90 days'], [{ from: '2026-04-01' }, 'selected dates']] as const) {
    open([setup], ['metal roofs'], (
      <WithPageHead><VisibilityOverview projectName="test-project" selection={{ measurementScope: 'project', queryClass: 'non-brand', ...dates }} onSelectionChange={() => {}} /></WithPageHead>
    ))
    await waitFor(() => expect(head()).toContain(`No AI checks with this setup in the ${period}`))
  }

  // OpenAI answered one query then and all four now. The rate fell from 80%, and none of that is a change in an answer.
  open([
    { id: 'apr-3', at: '2026-04-03T14:00:00.000Z', status: 'partial', answers: { 'metal roofs': { gemini: true, openai: true }, 'roof repair': { gemini: true }, 'slate roofs': { gemini: true }, 'flat roofs': { gemini: false } } },
    { id: 'apr-11', at: '2026-04-11T14:00:00.000Z', answers: { 'metal roofs': { gemini: true, openai: true }, 'roof repair': { gemini: true, openai: false }, 'slate roofs': { gemini: true, openai: false }, 'flat roofs': { gemini: false, openai: false } } },
  ], ['metal roofs', 'roof repair', 'slate roofs', 'flat roofs'])
  await change('Change since Apr 3, on the 5 answers both checks have', '50.0% 4 of 8 answers, no change since Apr 3')
  // One answer missing out of twelve moves nothing worth a note. One out of nine does.
  const sixQueries = ['metal roofs', 'roof repair', 'slate roofs', 'flat roofs', 'tile roofs', 'green roofs']
  for (const [fromOpenai, line, mentioned] of [
    [6, 'Change since Apr 3', '100% 12 of 12 answers, up 9.1 pts since Apr 3'],
    [3, 'Change since Apr 3, on the 8 answers both checks have', '100% 9 of 9 answers, up 12.5 pts since Apr 3'],
  ] as const) {
    const everyAnswer = Object.fromEntries(sixQueries.map((query, index) => [query, { gemini: true, ...(index < fromOpenai ? { openai: true } : {}) }]))
    open([
      { id: 'apr-3', at: '2026-04-03T14:00:00.000Z', status: 'partial', answers: { ...everyAnswer, 'metal roofs': { gemini: false } } },
      { id: 'apr-11', at: '2026-04-11T14:00:00.000Z', answers: everyAnswer },
    ], sixQueries)
    await change(line, mentioned)
  }

  // Stopped after two of its four queries. It has no rate, so nothing says it went up.
  open([
    { id: 'apr-3', at: '2026-04-03T14:00:00.000Z', answers: { 'metal roofs': { gemini: false }, 'roof repair': { gemini: true }, 'slate roofs': { gemini: true }, 'flat roofs': { gemini: true } } },
    { id: 'apr-11', at: '2026-04-11T14:00:00.000Z', status: 'partial', unfinished: true, answers: { 'metal roofs': { gemini: true }, 'roof repair': { gemini: true }, 'slate roofs': {}, 'flat roofs': {} } },
  ], ['metal roofs', 'roof repair', 'slate roofs', 'flat roofs'])
  await change('Answers are missing, so no change is shown', 'Not measured Some answers are missing')
  expect(screen.getByRole('button', { name: 'Cited Not measured Some answers are missing' })).toBeTruthy()
  expect(screen.getByRole('button', { name: '1 query gained' })).toBeTruthy()

  // Checked every midnight. The newest started 2 ms early, on the same Eastern day as the one before, and still compares with it.
  const roofs = (...named: boolean[]) => Object.fromEntries(['metal roofs', 'roof repair', 'slate roofs', 'flat roofs'].map((query, index) => [query, { gemini: named[index]! }]))
  open([
    { id: 'apr-12', at: '2026-04-12T04:00:00.006Z', answers: roofs(true, true, false, false) },
    { id: 'apr-13', at: '2026-04-13T04:00:00.007Z', answers: roofs(true, true, true, true) },
    { id: 'apr-14', at: '2026-04-14T03:59:59.998Z', answers: roofs(true, false, false, false) },
  ], ['metal roofs', 'roof repair', 'slate roofs', 'flat roofs'])
  await change('Change since Apr 13', '25.0% 1 of 4 answers, down 75.0 pts since Apr 13, a decline')
  expect(screen.getByRole('button', { name: '3 queries lost' })).toBeTruthy()

  // Checked twice a day. Each point stands for one day of checks, never for the whole history.
  open([
    { id: 'apr-12', at: '2026-04-12T10:00:00.000Z', answers: roofs(true, true, true, true) },
    { id: 'apr-12-evening', at: '2026-04-12T22:00:00.000Z', answers: roofs(false, false, false, false) },
    { id: 'apr-13', at: '2026-04-13T10:00:00.000Z', answers: roofs(true, true, true, true) },
    { id: 'apr-13-evening', at: '2026-04-13T22:00:00.000Z', answers: roofs(true, true, true, false) },
    { id: 'apr-14', at: '2026-04-14T10:00:00.000Z', answers: roofs(true, false, false, false) },
  ], ['metal roofs', 'roof repair', 'slate roofs', 'flat roofs'])
  await change('Change since Apr 13', '25.0% 1 of 4 answers, down 75.0 pts since Apr 13, a decline')
})

test('reads the head and legend from the API rates, so a rate near either end never prints as 0% or 100%', async () => {
  const edgeBuckets = [
    { ...TWO_BUCKETS[0]!, mentionRate: 0.9996, byProvider: { gemini: provider(0.25, 0.5) } },
    { ...TWO_BUCKETS[1]!, mentionRate: 0.0004, byProvider: { gemini: provider(0.75, 0.9996) } },
  ]
  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) {
      return jsonResponse(metricsDto(edgeBuckets, 'non-brand', {
        ...TWO_BUCKETS_CHANGE,
        mentionRate: { first: 0.9996, latest: 0.0004, delta: -0.9992 },
      }))
    }
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  renderEmbedSection()

  const legend = await screen.findByRole('list', { name: 'Engines' })
  expect(document.querySelector('.visibility-trend-current-value')?.textContent).toBe('<0.1%')
  expect(document.querySelector('.visibility-trend-current-delta')?.textContent).toBe('down 99.9 points')
  expect(screen.getByText('Mentioned rate across 2 checks. Latest <0.1%, down 99.9 points over the period.')).toBeTruthy()
  expect(within(legend).getByText('>99.9%')).toBeTruthy()
  expect(screen.queryByText('0%')).toBeNull()
  expect(screen.queryByText('100%')).toBeNull()
})

function mixedEngineBucket(start: string, sweptAt: string, geminiCited: number) {
  return {
    startDate: start, endDate: start, dataStartDate: sweptAt, dataEndDate: sweptAt, sweepCount: 1,
    citationRate: geminiCited / 2, cited: geminiCited, total: 4, citationNotMeasured: 2, citedTotal: 2, queryCount: 2, mentionRate: 0.5, mentionedCount: 2,
    mentionShare: { scope: 'non-brand', rate: null, projectMentionSnapshots: 2, competitorMentionSnapshots: 0 },
    byProvider: {
      gemini: { citationRate: geminiCited / 2, cited: geminiCited, total: 2, citationNotMeasured: 0, citedTotal: 2, mentionRate: 0.5, mentionedCount: 1 },
      local: { citationRate: null, cited: 0, total: 2, citationNotMeasured: 2, citedTotal: 0, mentionRate: 0.5, mentionedCount: 1 },
    },
    modelEvidenceByProvider: {},
  }
}

test('reads Cited over the answers with sources and names an engine without sources Not measured', async () => {
  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) {
      return jsonResponse(metricsDto([
        mixedEngineBucket('2026-04-01T00:00:00.000Z', '2026-04-03T14:20:00.000Z', 1),
        mixedEngineBucket('2026-04-08T00:00:00.000Z', '2026-04-11T08:05:00.000Z', 2),
      ]))
    }
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  renderEmbedSection()
  await screen.findByRole('list', { name: 'Engines' })
  act(() => { fireEvent.change(screen.getByRole('combobox', { name: 'Metric' }), { target: { value: 'cited' } }) })

  const legend = screen.getByRole('list', { name: 'Engines' })
  expect([...legend.querySelectorAll('li')].map(item => item.textContent)).toEqual([
    'Gemini100%',
    `Local${CITATION_NOT_MEASURED_TREND_COPY.value}`,
  ])
  expect(detailsText(document.querySelector('.visibility-trend')!)[0]).toBe('Latest point: 2 of 2 answers')
  expect(screen.getByText(`Gemini 100% cited, 2 of 2 answers; Local cited ${CITATION_NOT_MEASURED_TREND_COPY.point}`)).toBeTruthy()
  expect(within(legend).queryByText('0%')).toBeNull()
})

test('draws no Cited chart when no engine returns sources, while Mentioned still plots', async () => {
  const localOnly = (start: string, sweptAt: string) => ({
    ...mixedEngineBucket(start, sweptAt, 0),
    citationRate: null, cited: 0, total: 2, citationNotMeasured: 2,
    byProvider: { local: { citationRate: null, cited: 0, total: 2, citationNotMeasured: 2, mentionRate: 0.5, mentionedCount: 1 } },
  })
  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) {
      return jsonResponse({
        ...metricsDto([localOnly('2026-04-01T00:00:00.000Z', '2026-04-03T14:20:00.000Z'), localOnly('2026-04-08T00:00:00.000Z', '2026-04-11T08:05:00.000Z')]),
        overall: { citationRate: null, cited: 0, total: 4, citationNotMeasured: 4, mentionRate: 0.5, mentionedCount: 2 },
        byProvider: { local: { citationRate: null, cited: 0, total: 4, citationNotMeasured: 4, mentionRate: 0.5, mentionedCount: 2 } },
      })
    }
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  renderEmbedSection()
  await screen.findByRole('list', { name: 'Engines' })
  expect(screen.getByRole('img', { name: /^Mentioned trend chart/ })).toBeTruthy()

  act(() => { fireEvent.change(screen.getByRole('combobox', { name: 'Metric' }), { target: { value: 'cited' } }) })

  expect(screen.getByText(CITATION_NOT_MEASURED_TREND_COPY.window)).toBeTruthy()
  expect(screen.queryByRole('img', { name: /^Cited trend chart/ })).toBeNull()
  expect(document.querySelector('.visibility-trend-current-value')).toBeNull()
})

test('prints the server change across the window, never a subtraction of the plotted rates', async () => {
  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) {
      return jsonResponse(metricsDto(TWO_BUCKETS, 'non-brand', {
        ...TWO_BUCKETS_CHANGE,
        citationRate: { first: 0.25, latest: 0.75, delta: 0.1234 },
      }))
    }
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  renderEmbedSection()
  await screen.findByRole('list', { name: 'Engines' })
  act(() => { fireEvent.change(screen.getByRole('combobox', { name: 'Metric' }), { target: { value: 'cited' } }) })

  expect(document.querySelector('.visibility-trend-current-delta')?.textContent).toBe('up 12.3 points')
  expect(screen.queryByText('up 50.0 points')).toBeNull()
  expect(screen.getByText('Cited rate across 2 checks. Latest 75.0%, up 12.3 points over the period.')).toBeTruthy()
})

test('shows the latest rate with no change when the server has none to report', async () => {
  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) {
      return jsonResponse(metricsDto(TWO_BUCKETS, 'non-brand', NO_WINDOW_CHANGE))
    }
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  renderEmbedSection()
  await screen.findByRole('list', { name: 'Engines' })

  expect(document.querySelector('.visibility-trend-current-value')?.textContent).toBe('50.0%')
  expect(document.querySelector('.visibility-trend-current-delta')).toBeNull()
  expect(screen.getByText('Mentioned rate across 2 checks. Latest 50.0%.')).toBeTruthy()
})

test('refetches mention-share metrics when the competitor frame changes', async () => {
  enableEmbed()
  const requests: string[] = []
  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) {
      requests.push(url)
      return jsonResponse(metricsDto(TWO_BUCKETS, 'non-brand', TWO_BUCKETS_CHANGE))
    }
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={queryClient}>
      <VisibilityTrendSection projectName="test-project" competitors={[site('competitor.com')]} />
    </QueryClientProvider>,
  )

  await waitFor(() => {
    expect(requests).toHaveLength(1)
  })

  view.rerender(
    <QueryClientProvider client={queryClient}>
      <VisibilityTrendSection projectName="test-project" competitors={[site('competitor.com'), site('new-rival.com')]} />
    </QueryClientProvider>,
  )

  await waitFor(() => {
    expect(requests).toHaveLength(2)
  })
})

test.each(MODEL_EVENT_TIMEZONES)('files a change inherited from before the window under its own heading, not among the dated changes ($timezone)', async ({ timezone, changeDay, anchorDay }) => {
  observeInTimezone(timezone)
  const anchored = metricsDto(TWO_BUCKETS, 'non-brand', TWO_BUCKETS_CHANGE)
  Object.assign(anchored.modelAttribution.gemini.events[0]!, {
    fromPreWindowAnchor: true,
    anchorObservedAt: '2026-03-25T00:00:00.000Z',
  })

  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) return jsonResponse(anchored)
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  renderEmbedSection()

  expect(await screen.findByText(`on or before ${changeDay}`)).toBeTruthy()
  expect(detailsText(whatChanged())).toContain(`Changed before this date range, after the ${anchorDay} check: Gemini`)
})

test('names substituted engines and discloses the selected and served models', async () => {
  const withServed = metricsDto(TWO_BUCKETS)
  Object.assign(withServed, {
    servedModelAttribution: {
      openai: {
        latestObservation: {
          observedAt: '2026-04-08T00:00:00.000Z',
          state: { status: 'known', model: 'gpt-5.6-sol' },
        },
        events: [],
        eventTotal: 0,
        latestServedModelIds: ['gpt-5.6-sol'],
      },
    },
    modelServiceMismatch: {
      openai: {
        observedAt: '2026-04-08T00:00:00.000Z',
        configured: { status: 'known', model: 'gpt-5.6' },
        served: { status: 'known', model: 'gpt-5.6-sol' },
      },
    },
  })

  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) return jsonResponse(withServed)
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  renderEmbedSection()

  await screen.findByRole('list', { name: 'Engines' })
  fireEvent.click(within(document.querySelector('section.visibility-trend')!).getByText('Details', { selector: 'summary' }))
  expect(detailsText(document.querySelector('section.visibility-trend')!)).toContain(
    'OpenAI answered with gpt-5.6-sol. The check requested gpt-5.6.',
  )
})

test('never flags a Perplexity preset, and says in What changed which model it answered with', async () => {
  const withPreset = metricsDto(TWO_BUCKETS)
  const at = '2026-04-11T08:05:00.000Z'
  Object.assign(withPreset, {
    modelAttribution: {
      perplexity: {
        latestObservation: { observedAt: at, state: { status: 'known', model: 'fast' } },
        events: [{ observedAt: at, bucketStartDate: '2026-04-08T00:00:00.000Z', from: { status: 'known', model: 'perplexity/sonar' }, to: { status: 'known', model: 'fast' } }],
      },
    },
    servedModelAttribution: {
      perplexity: {
        latestObservation: { observedAt: at, state: { status: 'known', model: 'openai/gpt-6-luna' } },
        events: [{ observedAt: at, bucketStartDate: '2026-04-08T00:00:00.000Z', from: { status: 'known', model: 'perplexity/sonar' }, to: { status: 'known', model: 'openai/gpt-6-luna' } }],
        eventTotal: 1,
        latestServedModelIds: ['openai/gpt-6-luna'],
      },
    },
    modelServiceMismatch: {
      perplexity: { observedAt: at, configured: { status: 'known', model: 'fast' }, served: { status: 'known', model: 'openai/gpt-6-luna' } },
    },
  })
  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) return jsonResponse(withPreset)
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  renderEmbedSection()

  await screen.findByRole('list', { name: 'Engines' })
  expect(screen.queryByText(/Model substitutions/, { selector: 'summary' })).toBeNull()
  expect(changeRows(whatChanged())).toEqual([['Perplexity', expect.stringMatching(/^Apr 11/), 'Perplexity: Sonar', 'fast']])
  expect(allTooltipTexts(whatChanged())).toContain('Preset picks its own model. Answered with GPT-6 Luna (was Perplexity: Sonar).')
})

test('says nothing about served models when the API omits them', async () => {
  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) return jsonResponse(metricsDto(TWO_BUCKETS, 'non-brand', TWO_BUCKETS_CHANGE))
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  renderEmbedSection()

  await screen.findByText('Setup changes')
  expect(screen.queryByText(/Model substitutions/, { selector: 'summary' })).toBeNull()
})

test('hides model details and sweep commentary when there are no model changes', async () => {
  const unchanged = metricsDto([TWO_BUCKETS[0]])
  Object.assign(unchanged, {
    modelAttribution: {
      gemini: {
        latestObservation: {
          observedAt: '2026-04-03T14:20:00.000Z',
          state: { status: 'known', model: 'gemini-2.0-flash' },
        },
        events: [],
      },
    },
    servedModelAttribution: {
      gemini: {
        latestObservation: {
          observedAt: '2026-04-03T14:20:00.000Z',
          state: { status: 'known', model: 'gemini-2.0-flash' },
        },
        events: [],
        eventTotal: 0,
        latestServedModelIds: ['gemini-2.0-flash'],
      },
    },
  })

  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) return jsonResponse(unchanged)
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  renderEmbedSection(['competitor.com'])

  await screen.findByText('This period has one data point. A trend needs two comparable points.')
  expect(screen.queryByText('Setup changes')).toBeNull()
  expect(screen.queryByText('Setup changed')).toBeNull()
  expect(screen.queryByText(/Model substitutions/, { selector: 'summary' })).toBeNull()
  expect(screen.queryByText('Only one check so far. The trend line fills in after the next run.')).toBeNull()
})

const CLOSING_LINE = 'rather than from a real change in how AI answers about you, so compare periods carefully.'

const OPENAI_CHANGE = {
  modelIds: ['chat-latest'],
  changeCount: 1,
  unverifiedChangeCount: 0,
  firstChangeDate: '2026-06-24',
  lastChangeDate: '2026-06-24',
  summary: 'The model behind "chat-latest" changed on 2026-06-24, inside this reporting period. '
    + 'Part of any movement in this number comes from that change and not from how often AI names you.',
}

const PERPLEXITY_CHANGE = {
  modelIds: ['sonar-latest'],
  changeCount: 1,
  unverifiedChangeCount: 0,
  firstChangeDate: '2026-06-10',
  lastChangeDate: '2026-06-10',
  summary: 'The model behind "sonar-latest" changed on 2026-06-10, inside this reporting period. '
    + 'Part of any movement in this number comes from that change and not from how often AI names you.',
}

function mockMetrics(extra?: Record<string, unknown>) {
  return mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) {
      return jsonResponse({ ...metricsDto(TWO_BUCKETS), ...extra })
    }
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
}

test('meets the reader with the model-update caveat before the headline number', async () => {
  onTestFinished(mockMetrics({ modelPointerChanges: { openai: OPENAI_CHANGE } }))

  renderEmbedSection()

  const note = await screen.findByText(/The model behind OpenAI/)
  expect(note.textContent).toBe(
    `The model behind OpenAI was updated on ${formatCalendarDay('2026-06-24')}, inside this period. `
    + `Some of the movement in these numbers may come from this update ${CLOSING_LINE}`,
  )
  const headline = document.querySelector('.visibility-trend-current-value')!
  expect(note.compareDocumentPosition(headline) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  const chart = document.querySelector('.visibility-trend-chart')!
  expect(note.compareDocumentPosition(chart) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
})

test('states one fact per affected engine and closes with a single consequence', async () => {
  onTestFinished(mockMetrics({
    modelPointerChanges: { openai: OPENAI_CHANGE, perplexity: PERPLEXITY_CHANGE },
  }))

  renderEmbedSection()

  const note = await screen.findByText(/The model behind OpenAI/)
  expect(note.textContent).toBe(
    `The model behind OpenAI was updated on ${formatCalendarDay('2026-06-24')}, inside this period. `
    + `The model behind Perplexity was updated on ${formatCalendarDay('2026-06-10')}, inside this period. `
    + `Some of the movement in these numbers may come from these updates ${CLOSING_LINE}`,
  )
  const sentences = note.textContent!.split('. ').map(s => s.trim())
  expect(new Set(sentences).size).toBe(sentences.length)
})

test('puts a moving model id with no update on record in What changed, never in the banner', async () => {
  onTestFinished(mockMetrics({
    modelPointerChanges: { openai: { modelIds: ['chat-latest'], changeCount: 0, unverifiedChangeCount: 0, knownGoodAsOf: '2026-07-20', checkedThroughPeriodEnd: false } },
  }))

  renderEmbedSection()

  await screen.findByRole('list', { name: 'Engines' })
  expect(screen.queryByText(/The model behind/)).toBeNull()
  expect(detailsText(whatChanged())).toContain('OpenAI: no model updates on record')
  expect(allTooltipTexts(whatChanged())).toContain(
    'No model updates are on record for OpenAI in this period. This engine can be moved onto a different underlying model'
      + ' without the data ever showing a different model name, so we check each period against a record of known updates.'
      + ` Nothing is listed inside this one. We last checked for model updates on ${formatCalendarDay('2026-07-20')}, and this period runs past that`
      + ' date, so there may be later updates we do not know about.',
  )
})

test('renders nothing at all when the API omits the field or reports no exposure', async () => {
  const restore = mockMetrics()
  onTestFinished(restore)

  renderEmbedSection()

  await screen.findByRole('list', { name: 'Engines' })
  expect(screen.queryByText(/The model behind/)).toBeNull()
  expect(screen.queryByText(/No model updates are on record/)).toBeNull()

  cleanup()
  restore()

  onTestFinished(mockMetrics({ modelPointerChanges: {} }))
  renderEmbedSection()
  await screen.findByRole('list', { name: 'Engines' })
  expect(screen.queryByText(/The model behind/)).toBeNull()
  expect(screen.queryByText(/No model updates are on record/)).toBeNull()
})

function basketPoint(day: string, rate: 0 | 0.5 | 1, queryCount: number, revision: number) {
  return {
    startDate: `${day}T00:00:00.000Z`, endDate: `${day}T23:59:59.999Z`,
    dataStartDate: `${day}T12:00:00.000Z`, dataEndDate: `${day}T12:00:00.000Z`, sweepCount: 1,
    citationRate: rate, cited: 4 * rate, total: 4, citationNotMeasured: 0, queryCount, mentionRate: rate, mentionedCount: 4 * rate,
    mentionShare: { scope: 'non-brand', rate: null, projectMentionSnapshots: 4 * rate, competitorMentionSnapshots: 0 },
    byProvider: { gemini: provider(rate, rate) },
    modelEvidenceByProvider: {}, basketRevision: revision,
  }
}

function basketMetrics(buckets: unknown[], windowChange: WindowChange, basketChanges: unknown[]) {
  return { ...metricsDto(buckets, 'non-brand', windowChange), modelAttribution: {}, basketChanges, referenceBasketRevision: basketChanges.length + 1 }
}

function renderMetrics(metrics: unknown) {
  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project/analytics/metrics')) return jsonResponse(metrics)
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)
  renderEmbedSection()
}

function trendDetails(): string[] {
  return detailsText(document.querySelector('section.visibility-trend')!)
}

test('prints the change after a query is removed, since the server restates both points to the queries still tracked', async () => {
  const change = { first: 0, latest: 1, delta: 1 }
  renderMetrics(basketMetrics(
    [basketPoint('2026-07-01', 0, 1, 1), basketPoint('2026-07-05', 1, 1, 2)],
    { citationRate: change, mentionRate: change, mentionShare: null },
    [{ revision: 2, at: '2026-07-05T12:00:00.000Z', added: [], removed: ['query b'] }],
  ))
  await screen.findByRole('list', { name: 'Engines' })

  act(() => { fireEvent.change(screen.getByRole('combobox', { name: 'Metric' }), { target: { value: 'cited' } }) })
  expect(document.querySelector('.visibility-trend-current-delta')?.textContent).toBe('up 100.0 points')
  expect(trendDetails().filter(item => item.startsWith('Not the same queries'))).toEqual([])

  expect(changeRows(whatChanged())).toEqual([['Queries', expect.stringMatching(/^Jul 5/), '1 query removed']])
  expect(detailsText(whatChanged())).toEqual([expect.stringMatching(/^Removed Jul 5(, 2026)?: query b$/)])
})

test('names a query-set change without counting queries the points only happened to answer', async () => {
  const flat = { first: 0.5, latest: 0.5, delta: 0 }
  renderMetrics(basketMetrics(
    [basketPoint('2026-09-20', 0.5, 2, 1), basketPoint('2026-09-28', 0.5, 2, 2)],
    { citationRate: flat, mentionRate: flat, mentionShare: null },
    [{ revision: 2, at: '2026-09-28T12:00:00.000Z', added: ['c'], removed: [] }],
  ))
  await screen.findByRole('list', { name: 'Engines' })

  expect(changeRows(whatChanged())).toEqual([['Queries', expect.stringMatching(/^Sep 28/), '1 query added']])
  expect(document.querySelector('.visibility-trend-current-delta')?.textContent).toBe('no change')
  const summary = 'Queries changed: 1 query added between the first and latest points, so the change compares different queries.'
  const trigger = screen.getByRole('button', { name: summary })
  expect(trigger.textContent).toBe('Queries changed')
  fireEvent.click(trigger)
  expect(document.querySelector('.material-tooltip')?.textContent).toBe(summary)
  fireEvent.click(trigger)
  expect(trendDetails()[1]).toMatch(/^Not the same queries: 1 query added Sep 28(, 2026)?; first and latest points cover different queries$/)
  expect(document.querySelector('section.visibility-trend')?.textContent).not.toMatch(/\d+ quer(y|ies) (?:and|to|->) /)
})

test('says the points answered different numbers of queries when no recorded change explains it', async () => {
  const change = { first: 0.5, latest: 1, delta: 0.5 }
  renderMetrics(basketMetrics(
    [basketPoint('2026-09-20', 0.5, 3, 1), basketPoint('2026-09-28', 1, 2, 1)],
    { citationRate: change, mentionRate: change, mentionShare: null },
    [],
  ))
  await screen.findByRole('list', { name: 'Engines' })

  const delta = document.querySelector('.visibility-trend-current-delta')!
  expect(delta.textContent).toBe('up 50.0 points')
  expect(delta.className).toContain('text-muted')
  expect(delta.className).not.toContain('text-positive-400')
  const summary = 'Queries changed: the first and latest points have answers for 3 and 2 queries, so the change compares different queries.'
  const trigger = screen.getByRole('button', { name: summary })
  expect(trigger.textContent).toBe('Queries changed')
  fireEvent.click(trigger)
  expect(document.querySelector('.material-tooltip')?.textContent).toBe(summary)
  fireEvent.click(trigger)
  expect(trendDetails()[1]).toBe('Not the same queries: first and latest points have answers for 3 and 2 queries')
  expect(screen.getByText('Mentioned rate across 2 checks. Latest 100%, up 50.0 points over the period, not the same queries.')).toBeTruthy()
})

test('prints the change when a query was removed and added back before the latest point', async () => {
  renderMetrics(removedAndReAddedMetrics())
  await screen.findByRole('list', { name: 'Engines' })

  act(() => { fireEvent.change(screen.getByRole('combobox', { name: 'Metric' }), { target: { value: 'cited' } }) })
  expect(document.querySelector('.visibility-trend-current-delta')?.textContent).toBe('up 50.0 points')
  expect(trendDetails().filter(item => item.startsWith('Not the same queries'))).toEqual([])
})

test('says what a pooled point\'s two sweeps differ by, not every query a change between them touched', async () => {
  vi.stubEnv('TZ', 'UTC')
  onTestFinished(() => { vi.unstubAllEnvs() })
  renderMetrics(cancelledSweepBetweenMetrics())
  await waitFor(() => expect(document.querySelector('.visibility-trend-current-value')).not.toBeNull())

  expect(trendDetails().map(detail => detail.replace(/\u202f/g, ' '))).toContainEqual(expect.stringMatching(/^Jul 5(, 2026)? point mixes the 8:00 AM UTC check and the 10:00 AM UTC check, with 1 query added between them$/))
  expect(trendDetails().join('\n')).not.toMatch(/2 queries/)
})

test('says nothing of a mix when both of a point\'s sweeps read the same queries', async () => {
  renderMetrics(roundTripInsidePointMetrics())
  await waitFor(() => expect(document.querySelector('.visibility-trend-current-value')).not.toBeNull())

  expect(trendDetails().filter(item => item.includes('point mixes'))).toEqual([])
})

test('names a query removed and added back inside a point of more than two sweeps without claiming a mix', async () => {
  renderMetrics(roundTripInsidePointMetrics({ sweepCount: 3 }))
  await waitFor(() => expect(document.querySelector('.visibility-trend-current-value')).not.toBeNull())

  expect(trendDetails()).toContainEqual(expect.stringMatching(/^Jul 1(, 2026)? point pools 3 checks, with 1 query removed and added back between the first and last$/))
})

test('opens on non-brand answers with a class toggle, and reads each class from its own server response', async () => {
  const byClass: Record<string, ReturnType<typeof makeV8Report>> = {
    'non-brand': makeV8Report({ queryClass: 'non-brand', trend: [{ runId: 'run-1', createdAt: '2026-04-11T08:05:00.000Z', mentionNum: 21, mentionDenom: 132, citedNum: 33, citedDenom: 132 }] }),
    // Branded queries were also checked before this period starts.
    branded: makeV8Report({ queryClass: 'branded', previousCheckAt: '2025-12-01T08:05:00.000Z', trend: [{ runId: 'run-1', createdAt: '2026-04-11T08:05:00.000Z', mentionNum: 22, mentionDenom: 24, citedNum: 12, citedDenom: 24 }] }),
  }
  const requested: string[] = []
  onTestFinished(mockFetch((url) => {
    const parsed = new URL(url, 'http://localhost')
    if (parsed.pathname.endsWith('/projects/test-project')) return jsonResponse({ id: 'p1', name: 'test-project', canonicalDomain: 'test.example', providers: ['gemini'], locations: [] })
    if (parsed.pathname.endsWith('/projects/test-project/visibility-report')) {
      const qc = parsed.searchParams.get('queryClass') === 'branded' ? 'branded' : 'non-brand'
      requested.push(qc)
      return jsonResponse(byClass[qc])
    }
    if (parsed.pathname.endsWith('/projects/test-project/analytics/competitors')) return jsonResponse(emptyLandscape())
    if (parsed.pathname.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  }))

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <VisibilityTrendSection projectName="test-project" competitors={[site('competitor.com')]} queryClassSplit evidence={[]} />
    </QueryClientProvider>,
  )

  const classes = await screen.findByRole('radiogroup', { name: 'Query type' })
  expect(within(classes).getAllByRole('radio').map(radio => [radio.textContent, radio.getAttribute('aria-checked')])).toEqual([
    ['Non-brand', 'true'], ['Branded', 'false'],
  ])
  expect(requested).toEqual(['non-brand'])
  await screen.findByText('21 of 132 answers')
  const numbers = within(document.querySelector<HTMLElement>('[data-numbers]')!)
  expect(numbers.getByText('15.9%')).toBeTruthy()
  expect(numbers.getByText('21 of 132 answers')).toBeTruthy()
  expect(numbers.getByText('25.0%')).toBeTruthy()
  expect(numbers.getByText('33 of 132 answers')).toBeTruthy()
  expect(screen.getByText('First check')).toBeTruthy()
  expect(screen.getByText('The trend starts with the next check')).toBeTruthy()

  fireEvent.click(within(classes).getByRole('radio', { name: 'Branded' }))
  await screen.findByText('22 of 24 answers')
  const brandedNumbers = within(document.querySelector<HTMLElement>('[data-numbers]')!)
  expect(brandedNumbers.getByText('91.7%')).toBeTruthy()
  expect(brandedNumbers.getByText('22 of 24 answers')).toBeTruthy()
  expect(brandedNumbers.getByText('50.0%')).toBeTruthy()
  expect(brandedNumbers.getByText('12 of 24 answers')).toBeTruthy()
  expect(screen.getAllByText('One check in this period')).toHaveLength(2)
  expect(screen.queryByText(/^(First check|The trend starts with the next check)$/)).toBeNull()
  expect(requested).toEqual(['non-brand', 'branded'])
})

test('keeps no class toggle when the project cannot split its queries', async () => {
  const urls: string[] = []
  onTestFinished(mockFetch((url) => {
    urls.push(url)
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project')) return jsonResponse({ id: 'p1', name: 'test-project', canonicalDomain: 'test.example', providers: ['gemini'], locations: [] })
    if (path.endsWith('/projects/test-project/visibility-report')) return jsonResponse(makeV8Report({ queryClass: 'unknown' }))
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  }))

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <VisibilityTrendSection projectName="test-project" queryClass="unknown" queryClassSplit={false} evidence={[]} />
    </QueryClientProvider>,
  )

  await screen.findByRole('heading', { name: 'Mentioned at each check' })
  expect(screen.queryByRole('radiogroup', { name: 'Query type' })).toBeNull()
  expect(screen.queryByRole('button', { name: /Share of voice/ })).toBeNull()
  expect(screen.queryByText('Share of voice')).toBeNull()
})

test('says a class has no answers yet while keeping the Query type switch usable', async () => {
  onTestFinished(mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project')) return jsonResponse({ id: 'p1', name: 'test-project', canonicalDomain: 'test.example', providers: ['gemini'], locations: [] })
    if (path.endsWith('/projects/test-project/visibility-report')) return jsonResponse(makeV8Report({ queryClass: 'non-brand', trend: [], completedAt: null, latestRunId: null }))
    if (path.endsWith('/projects/test-project/analytics/competitors')) return jsonResponse(emptyLandscape())
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  }))

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <VisibilityTrendSection projectName="test-project" queryClassSplit evidence={[]} />
    </QueryClientProvider>,
  )
  expect(await screen.findByText('The trend starts with the next check')).toBeTruthy()
  expect(screen.getByRole('radiogroup', { name: 'Query type' })).toBeTruthy()
})

test('every engine can be its own line, and both rates and each check stay readable beside it', async () => {
  window.localStorage.clear()
  const rate = (numerator: number, denominator = 4) => ({ numerator, denominator, rate: numerator / denominator })
  const asked: (string | null)[] = []
  onTestFinished(mockFetch((url) => {
    const { pathname, searchParams } = new URL(url)
    if (pathname.endsWith('/projects/test-project')) return jsonResponse({ id: 'p1', name: 'test-project', canonicalDomain: 'test.example', providers: ['gemini', 'openai'], locations: [] })
    if (pathname.endsWith('/visibility-report')) {
      const provider = searchParams.get('provider')
      asked.push(provider)
      const report = makeV8Report({ providers: ['gemini', 'openai'], ...(provider === 'openai' && { trend: [
        { runId: 'run-1', createdAt: '2026-04-03T14:20:00.000Z', mentionNum: 0, mentionDenom: 2, citedNum: 0, citedDenom: 2 },
        { runId: 'run-2', createdAt: '2026-04-11T08:05:00.000Z', mentionNum: 1, mentionDenom: 2, citedNum: 2, citedDenom: 2, continuityState: 'model-changed' },
      ] }) })
      return jsonResponse({ ...report, populations: report.populations.map(population => ({ ...population, breakdown: { ...population.breakdown, providers: [
        { provider: 'gemini', queryCount: 2, answerCount: 2, mentionCoverage: rate(2, 2), citationCoverage: rate(1, 2) },
        { provider: 'openai', queryCount: 2, answerCount: 2, mentionCoverage: rate(1, 2), citationCoverage: rate(2, 2) },
      ] } })) })
    }
    if (pathname.endsWith('/notes')) return jsonResponse({ notes: [] })
    if (pathname.endsWith('/analytics/competitors')) return jsonResponse(emptyLandscape())
    throw new Error(`Unexpected fetch: ${url}`)
  }))
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <VisibilityTrendSection projectName="test-project" evidence={[]} />
    </QueryClientProvider>,
  )
  await screen.findByRole('tab', { name: 'You' })
  // Nothing is read for each engine until someone asks for it.
  expect(asked).not.toContain('openai')
  fireEvent.click(screen.getByRole('tab', { name: 'Every engine' }))
  expect((await screen.findByTestId('trend-line-OpenAI')).dataset.points).toBe('[0,0.5]')
  expect(screen.getByTestId('trend-line-Gemini').dataset.points).toBe('[0.5,0.5]')
  expect(screen.getByText('New OpenAI model')).toBeTruthy()

  fireEvent.click(screen.getByRole('radio', { name: 'AI engines' }))
  const cells = (table: HTMLElement) => within(table).getAllByRole('row').slice(1).map(row => [...row.children].map(cell => cell.textContent))
  expect(cells(screen.getByRole('table', { name: 'AI engines' }))).toEqual([
    ['Gemini', '100%2 of 2', '50.0%1 of 2'], ['OpenAI', '50.0%1 of 2', '100%2 of 2'],
  ])

  const past = screen.getByText('Past checks').closest('details')!
  expect(screen.queryByRole('table', { name: 'Past checks' })).toBeNull()
  past.open = true
  fireEvent(past, new Event('toggle'))
  expect(cells(await screen.findByRole('table', { name: 'Past checks' })).map(row => row.slice(1))).toEqual([
    ['50.0%', '75.0%', '4', ''], ['50.0%', '25.0%', '4', ''],
  ])
})
