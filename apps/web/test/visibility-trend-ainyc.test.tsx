/**
 * "AI answers over time" and "What changed" on ainyc's stored analytics, read
 * in New York time on Sep 29, 2026, as the approved mockups were drawn: the
 * All window's latest point pools both Sep 29 sweeps, the second of which
 * added three branded queries, and every engine moved to a new model.
 */
process.env.TZ = 'America/New_York'

import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { compileQueryClassifier, formatPercent, RatioUnits } from '@canonry/canonry-contracts'

/** What the chart's hover tooltip is showing, set per test: Recharts itself is inert in jsdom. */
const tooltip: { current: (Record<string, unknown> & { rowIndex?: number }) | null } = { current: null }
let capturedChartData: unknown[] = []

vi.mock('recharts', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  const nul = () => null
  return {
    ResponsiveContainer: passthrough,
    ComposedChart: ({ data, children }: { data?: unknown[]; children?: React.ReactNode }) => {
      capturedChartData = data ?? []
      return <div>{children}</div>
    },
    CartesianGrid: nul,
    XAxis: nul,
    YAxis: nul,
    Tooltip: ({ content }: { content?: React.ReactElement }) => {
      if (!content || !tooltip.current) return null
      const { rowIndex, ...rest } = tooltip.current
      const resolvedProps = typeof rowIndex === 'number'
        ? { active: true, payload: capturedChartData[rowIndex] ? [{ payload: capturedChartData[rowIndex] }] : [], ...rest }
        : rest
      return <div data-testid="trend-tooltip">{React.cloneElement(content, resolvedProps)}</div>
    },
    Legend: nul,
    Line: nul,
    Area: nul,
    Bar: nul,
    BarChart: passthrough,
    Cell: nul,
    ReferenceArea: nul,
    ReferenceLine: ({ x }: { x: string }) => <span data-marker={x} />,
    useXAxisScale: () => undefined,
    useYAxisScale: () => undefined,
  }
})

import { VisibilityTrendSection } from '../src/components/project/VisibilityTrendSection.js'
import { AINYC_LATEST_RUN, AINYC_PREVIOUS_RUN, AINYC_SWEEP_TIMES, ainycComparison, ainycEvidence, ainycLandscape, ainycMetrics } from './ainyc-visibility-fixture.js'
import { mockFetch, jsonResponse } from './mock-fetch.js'

function enableEmbed() {
  window.__CANONRY_CONFIG__ = { embed: { enabled: true, renderToken: 'embed-token' } }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-29T14:00:00.000Z'))
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  tooltip.current = null
  capturedChartData = []
  delete window.__CANONRY_CONFIG__
})

const QUERY_TEXTS = [...new Set([...ainycEvidence().map(row => row.query), ...ainycComparison().addedQueries])]
const classifier = compileQueryClassifier(['Canonry'])
const classifyQuery = (text: string) => classifier?.classify(text) ?? null

function renderAinycEmbed(window: 'all' | '7d' = 'all', props: { sweepTimes?: readonly string[] } = { sweepTimes: AINYC_SWEEP_TIMES }) {
  enableEmbed()
  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/ainyc/analytics/metrics')) return jsonResponse(ainycMetrics(window))
    if (path.endsWith('/projects/ainyc/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const page = render(
    <QueryClientProvider client={queryClient}>
      <VisibilityTrendSection
        projectName="ainyc"
        competitors={[{ domain: 'pbjmarketing.com', label: 'PBJ Marketing' }]}
        queryTexts={QUERY_TEXTS}
        classifyQuery={classifyQuery}
        {...props}
      />
    </QueryClientProvider>,
  )
  fireEvent.change(screen.getByRole('combobox', { name: 'Metric' }), { target: { value: 'mentioned' } })
  return page
}

function trendCard(): HTMLElement {
  return document.querySelector<HTMLElement>('section.visibility-trend')!
}

function whatChanged(): HTMLElement {
  return document.querySelector<HTMLElement>('details.av-wc')!
}

function bullets(details: Element | null): string[] {
  return [...(details?.querySelectorAll(':scope > .av-details-list > li') ?? [])].map(item => item.textContent ?? '')
}

/** Cell text with its no-break spaces read as spaces: a date never splits across lines. */
function changeRows(): string[][] {
  return [...whatChanged().querySelectorAll('.av-change-table tbody tr')].map(row => [...row.children].map(cell => (cell.textContent ?? '').replace(/\u00a0/g, ' ')))
}

/** The headline: its rate, its change, and the caution beside a change across different queries (opened tooltip text). */
function readout(): Record<'value' | 'change' | 'caveat', string | null> {
  const trigger = document.querySelector('.visibility-trend-current .info-tooltip-trigger-caution')
  let caveat: string | null = null
  if (trigger) {
    fireEvent.click(trigger)
    caveat = (screen.queryByRole('tooltip') ?? document.querySelector('.material-tooltip'))?.textContent ?? null
    fireEvent.click(trigger)
  }
  return {
    value: document.querySelector('.visibility-trend-current-value')?.textContent ?? null,
    change: document.querySelector('.visibility-trend-current-delta')?.textContent ?? null,
    caveat,
  }
}

const THREE_ADDED = 'Queries changed: 3 queries added between the first and latest points, so the change compares different queries.'

test('all-query embed mention and citation trends warn about added branded queries', async () => {
  renderAinycEmbed()

  const legend = await screen.findByRole('list', { name: 'Engines' })
  const card = trendCard()
  expect(within(card).getByText('AI answers over time')).toBeTruthy()
  expect(card.querySelector('.av-card-meta')?.textContent).toBe('Latest point · Sep 29 · 2 checks')
  const helpText = 'Mentioned = share of answers that name you. Cited = share that link to your site.'
  const helpTrigger = within(card).getByRole('button', { name: helpText })
  fireEvent.click(helpTrigger)
  expect(document.querySelector('.material-tooltip')?.textContent).toBe(helpText)
  fireEvent.click(helpTrigger)

  // +4.5 comes partly from the 3 branded queries added Sep 29, so a caution
  // sits beside the change where it is read, rather than the change being withheld.
  expect(document.querySelector('.visibility-trend-current-label')?.textContent).toBe('Mentioned')
  expect(readout()).toEqual({ value: '25.0%', change: 'up 4.5 points', caveat: THREE_ADDED })
  expect(card.querySelector('.visibility-trend-current .info-tooltip-trigger-caution')?.textContent).toBe('Queries changed')
  expect(bullets(card.querySelector(':scope > details.av-details'))).toEqual([
    'Latest point: 25 of 100 answers',
    'Not the same queries: Sep 29 point mixes the 5:41 AM EDT check and the 5:59 AM EDT check, with 3 queries added between them',
    'Base: Mar 13 to Apr 8 point',
    '25.0% pools all answers; not an average of engines',
  ])
  expect(screen.getByText('Mentioned rate across 5 checks. Latest 25.0%, up 4.5 points over the period, not the same queries.')).toBeTruthy()

  // The legend names engines and their latest rate, never a model.
  expect([...legend.querySelectorAll('li')].map(item => item.textContent)).toEqual([
    'Claude20.0%', 'Gemini36.0%', 'OpenAI12.0%', 'Perplexity32.0%',
  ])

  // Setup changes are marked where the first point's model moves and where
  // Sep 29 changed models and queries, under one key. The caption is gone.
  expect([...document.querySelectorAll('[data-marker]')].map(marker => marker.getAttribute('data-marker')))
    .toEqual(['2026-03-14T00:00:00.000Z', '2026-09-10T00:00:00.000Z'])
  expect(within(card).getAllByText('Setup changed').length).toBeGreaterThanOrEqual(1)
  expect(screen.queryByText(/Query set changed/)).toBeNull()

  // The window picker reads in words, as the other cards' window controls do.
  expect(within(screen.getByRole('combobox', { name: 'Time window' })).getAllByRole('option').map(option => option.textContent))
    .toEqual(['Last 7 days', 'Last 30 days', 'Last 90 days', 'All time'])

  act(() => { fireEvent.change(screen.getByRole('combobox', { name: 'Metric' }), { target: { value: 'cited' } }) })
  expect(readout()).toEqual({ value: '27.0%', change: 'up 7.0 points', caveat: THREE_ADDED })
  expect(bullets(trendCard().querySelector(':scope > details.av-details'))[0]).toBe('Latest point: 27 of 100 answers')
  expect(screen.queryByRole('option', { name: 'Mention share' })).toBeNull()
})

test('collapses What changed to one line and opens a table by engine, newest first', async () => {
  renderAinycEmbed()
  await screen.findByRole('list', { name: 'Engines' })

  const changes = whatChanged()
  expect(changes.open).toBe(false)
  expect(changes.querySelector('.av-wc-summary')?.textContent).toBe('Sep 29 · 3 queries added · 4 new models')
  expect(changes.querySelector('.av-wc-when-closed:not(.av-wc-summary)')?.textContent).toBe('Show all 11 ▸')

  expect(changeRows()).toEqual([
    ['Queries', 'Sep 29', '3 queries added'],
    ['Claude', 'Sep 29', 'claude-sonnet-4-6', 'claude-sonnet-5'],
    ['Claude', 'Mar 20', 'claude-opus-4-6', 'claude-sonnet-4-6'],
    ['Claude', 'Mar 14', 'claude-sonnet-4-6', 'claude-opus-4-6'],
    ['Gemini', 'Sep 29', 'gemini-3-flash-preview', 'gemini-3.5-flash'],
    ['Gemini', 'Apr 7', 'gemini-2.5-flash', 'gemini-3-flash-preview'],
    ['Gemini', 'Mar 26', 'gemini-3-flash-preview', 'gemini-2.5-flash'],
    ['Gemini', 'Mar 14', 'gemini-2.5-flash', 'gemini-3-flash-preview'],
    ['OpenAI', 'Sep 29', 'gpt-5.4', 'chat-latest'],
    ['OpenAI', 'Mar 14', 'gpt-4o', 'gpt-5.4'],
    ['Perplexity', 'Sep 29', 'sonar', 'fast'],
  ])
  // A group's first row is its header; the rest name it for screen readers only.
  expect(changes.querySelectorAll('tbody th[scope="row"]')).toHaveLength(5)

  const sep29Help = 'First check on the new model or query set. Sep 29 = the 5:41 AM EDT and 5:59 AM EDT checks. Check before: Jul 14.'
  const sep29Trigger = within(changes).getByRole('button', { name: sep29Help })
  fireEvent.click(sep29Trigger)
  expect(document.querySelector('.material-tooltip')?.textContent).toBe(sep29Help)
  fireEvent.click(sep29Trigger)
  // chat-latest has no update on record and was last checked Jul 20: that
  // note rides on its row, never as the banner above the readout.
  // Named as its row is: "OpenAI", not ChatGPT.
  const allInfoTriggers = within(changes).getAllByRole('button')
  const toolTipTexts = allInfoTriggers.map((btn) => {
    fireEvent.click(btn)
    const text = (screen.queryByRole('tooltip') ?? document.querySelector('.material-tooltip'))?.textContent ?? ''
    fireEvent.click(btn)
    return text
  })
  expect(toolTipTexts.some(t => /^No model updates are on record for OpenAI in this period\./.test(t))).toBe(true)
  expect(screen.queryByText(/The model behind/)).toBeNull()
  // fast is a Perplexity preset: its served model is the preset working, so no
  // amber row, and the preset's own answer model is named on its row.
  expect(toolTipTexts).toContain('Preset picks its own model. Answered with GPT-6 Luna (was sonar).')
  expect(screen.queryByText(/Model substitutions/, { selector: 'summary' })).toBeNull()

  // Stored keys are lowercase; Details names the queries as they were written,
  // then what every engine last answered with, as the old model list did.
  expect(bullets(changes.querySelector('.av-wc-body > details.av-details'))).toEqual([
    'Added Sep 29: Canonry, Canonry AEO agency, Canonry reviews',
    'Claude last answered with claude-sonnet-5 on Sep 29',
    'Gemini last answered with gemini-3.5-flash on Sep 29',
    'OpenAI last answered with chat-latest on Sep 29',
    'Perplexity last answered with GPT-6 Luna on Sep 29',
  ])
})

test('dates every model change "on or before" Sep 29 on 7 days, bounded by the Jul 14 sweep', async () => {
  // No recent-sweep list at all: the inherited changes' own lower bound dates the sweep before.
  renderAinycEmbed('7d', {})
  await screen.findByText('This period has one data point. A trend needs two comparable points.')

  expect(trendCard().querySelector('.av-card-meta')?.textContent).toBe('Latest point · Sep 29 · 2 checks')
  // One point: no change figure to withhold, but the point still mixes two query sets.
  expect(bullets(trendCard().querySelector(':scope > details.av-details'))).toEqual([
    'Latest point: 25 of 100 answers',
    'Sep 29 point mixes the 5:41 AM EDT check and the 5:59 AM EDT check, with 3 queries added between them',
    '25.0% pools all answers; not an average of engines',
  ])

  const changes = whatChanged()
  expect(changes.querySelector('.av-wc-summary')?.textContent).toBe('Sep 29 · 3 queries added · 4 new models')
  expect(changeRows().map(row => row.slice(0, 2))).toEqual([
    ['Queries', 'Sep 29'],
    ['Claude', 'on or before Sep 29'],
    ['Gemini', 'on or before Sep 29'],
    ['OpenAI', 'on or before Sep 29'],
    ['Perplexity', 'on or before Sep 29'],
  ])
  expect(bullets(changes.querySelector('.av-wc-body > details.av-details'))).toEqual([
    'Added Sep 29: Canonry, Canonry AEO agency, Canonry reviews',
    'Changed before this date range, after the Jul 14 check: Claude, Gemini, OpenAI and Perplexity',
    'Claude last answered with claude-sonnet-5 on Sep 29',
    'Gemini last answered with gemini-3.5-flash on Sep 29',
    'OpenAI last answered with chat-latest on Sep 29',
    'Perplexity last answered with GPT-6 Luna on Sep 29',
  ])
  const changeButtons = within(changes).getAllByRole('button')
  const tipTexts = changeButtons.map((btn) => {
    fireEvent.click(btn)
    const text = (screen.queryByRole('tooltip') ?? document.querySelector('.material-tooltip'))?.textContent ?? ''
    fireEvent.click(btn)
    return text
  })
  expect(tipTexts.some(t => /Check before: Jul 14\.$/.test(t))).toBe(true)
})

test('the first and latest point tooltips carry their own dates, counts and models', async () => {
  const metrics = ainycMetrics('all')
  // A missing engine must never inherit the bucket's all-engine rate.
  const payload = ['claude', 'gemini', 'openai', 'perplexity', 'constructor', 'absent']
    .map(provider => ({ dataKey: `provider:${provider}`, name: provider }))
  const tooltipText = () => [...screen.getByTestId('trend-tooltip').querySelectorAll('p, .trend-tooltip-row')].map(node => node.textContent)

  tooltip.current = { active: true, label: metrics.buckets[0]!.startDate, payload }
  renderAinycEmbed()
  await screen.findByRole('list', { name: 'Engines' })
  expect(tooltipText()).toEqual([
    'Mar 13 to Apr 8 · 41 checks',
    'Claude51.9%147 of 283',
    'Gemini3.3%10 of 307',
    'OpenAI22.3%67 of 300',
    'Perplexity1.8%4 of 220',
    'Claude: claude-opus-4-6, claude-sonnet-4-6; Gemini: gemini-2.5-flash, gemini-3-flash-preview; OpenAI: gpt-4o, gpt-5.4; Perplexity: sonar',
  ])
  cleanup()

  tooltip.current = { active: true, label: metrics.buckets.at(-1)!.startDate, payload }
  renderAinycEmbed()
  await screen.findByRole('list', { name: 'Engines' })
  expect(tooltipText()).toEqual([
    'Sep 29 · 2 checks',
    '3 queries added 5:59 AM EDT',
    'Claude20.0%5 of 25',
    'Gemini36.0%9 of 25',
    'OpenAI12.0%3 of 25',
    'Perplexity32.0%8 of 25',
    'Claude: claude-sonnet-5; Gemini: gemini-3.5-flash; OpenAI: chat-latest; Perplexity: fast',
  ])
})

test('share of voice separates non-brand from branded answers and compares tracked competitors in the tooltip', async () => {
  const nonBrandLandscape = {
    ...ainycLandscape(),
    trend: {
      truncated: false,
      points: [
        {
          runId: AINYC_PREVIOUS_RUN.id,
          createdAt: '2026-09-15T10:00:00.000Z',
          comparableToPrevious: true,
          mentionCredits: 35,
          answeredResults: 44,
          sourceResults: 44,
          brands: [
            { domain: 'canonry.ai', label: 'Canonry', mentionCount: 12, citationCount: 8, shareOfVoice: 34.2857 },
            { domain: 'pbjmarketing.com', label: 'PBJ Marketing', mentionCount: 23, citationCount: 12, shareOfVoice: 65.7143 },
          ],
        },
        {
          runId: AINYC_LATEST_RUN.id,
          createdAt: AINYC_LATEST_RUN.createdAt,
          comparableToPrevious: true,
          mentionCredits: 41,
          answeredResults: 44,
          sourceResults: 44,
          brands: [
            { domain: 'canonry.ai', label: 'Canonry', mentionCount: 13, citationCount: 10, shareOfVoice: 31.707317 },
            { domain: 'pbjmarketing.com', label: 'PBJ Marketing', mentionCount: 28, citationCount: 16, shareOfVoice: 68.292683 },
          ],
        },
      ],
    },
  }
  const brandedLandscape = {
    ...ainycLandscape(),
    filters: { ...ainycLandscape().filters, queryClass: 'branded' },
    project: { ...ainycLandscape().project!, mentionCount: 12, shareOfVoice: 100 },
    pinned: [{ ...ainycLandscape().pinned[0]!, mentionCount: 0, shareOfVoice: 0 }],
    evidence: { ...ainycLandscape().evidence, mentionCredits: 12, answeredResults: 12, sourceResults: 12 },
    trend: {
      truncated: false,
      points: [
        {
          runId: AINYC_LATEST_RUN.id,
          createdAt: AINYC_LATEST_RUN.createdAt,
          comparableToPrevious: false,
          mentionCredits: 12,
          answeredResults: 12,
          sourceResults: 12,
          brands: [
            { domain: 'canonry.ai', label: 'Canonry', mentionCount: 12, citationCount: 12, shareOfVoice: 100 },
            { domain: 'pbjmarketing.com', label: 'PBJ Marketing', mentionCount: 0, citationCount: 0, shareOfVoice: 0 },
          ],
        },
      ],
    },
  }
  const provenance = { kind: 'frozen-simple', definitionRevision: null } as const
  const makeReport = (queryClass: 'non-brand' | 'branded', num: number, denom: number) => ({
    selection: {
      mode: 'simple',
      queryClass,
      scope: { id: 'project', label: 'Whole site', kind: 'project', targetCount: 1 },
      provider: null,
      model: null,
      location: { kind: 'all' },
      time: { from: null, to: null },
      revision: null,
      run: { id: AINYC_LATEST_RUN.id, explicit: false },
      provenance,
      measurement: { state: 'measured', activeRevision: null, measuredRevision: null, awaitingSweep: false, pendingAssignmentCount: 0, completedAt: AINYC_LATEST_RUN.createdAt },
      availability: { state: 'available' },
    },
    scopeOptions: [{ id: 'project', label: 'Whole site', kind: 'project', targetCount: 1 }],
    filterOptions: { providers: ['claude', 'gemini', 'openai', 'perplexity'], models: [], locations: [{ kind: 'exact', value: 'nyc' }] },
    populations: [{
      queryClass,
      summary: {
        queryCount: queryClass === 'non-brand' ? 11 : 3,
        answerCount: denom,
        mentionCoverage: { numerator: num, denominator: denom, rate: num / denom },
        citationCoverage: { numerator: num, denominator: denom, rate: num / denom },
        propertyReach: { numerator: null, denominator: null, rate: null, reason: 'no-population' },
        outcomes: { bothSignals: num, mentionedOnly: 0, citedOnly: 0, neither: denom - num, notMeasured: 0, total: denom },
      },
      trend: [
        {
          runId: AINYC_PREVIOUS_RUN.id,
          createdAt: '2026-09-15T10:00:00.000Z',
          revision: null,
          provenance,
          queryCount: 11,
          answerCount: denom,
          mentionCoverage: { numerator: num, denominator: denom, rate: num / denom },
          citationCoverage: { numerator: num, denominator: denom, rate: num / denom },
          continuity: { state: 'first', comparedRunId: null },
        },
        {
          runId: AINYC_LATEST_RUN.id,
          createdAt: AINYC_LATEST_RUN.createdAt,
          revision: null,
          provenance,
          queryCount: queryClass === 'non-brand' ? 11 : 3,
          answerCount: denom,
          mentionCoverage: { numerator: num, denominator: denom, rate: num / denom },
          citationCoverage: { numerator: num, denominator: denom, rate: num / denom },
          continuity: { state: 'comparable', comparedRunId: AINYC_PREVIOUS_RUN.id },
        },
      ],
      queries: { items: [], nextCursor: null, total: 0 },
      evidence: { items: [], nextCursor: null, total: 0 },
      competitorAvailability: { state: 'available' },
      competitors: [],
      observedCompetitors: [],
      breakdown: { providers: [], properties: [], groups: [] },
    }],
  })

  const restore = mockFetch((url) => {
    const parsed = new URL(url, 'http://localhost')
    if (parsed.pathname.endsWith('/projects/ainyc')) {
      return jsonResponse({
        id: 'project_ainyc',
        name: 'ainyc',
        displayName: 'Canonry',
        canonicalDomain: 'canonry.ai',
        country: 'US',
        language: 'en',
        providers: ['claude', 'gemini', 'openai', 'perplexity'],
        locations: [{ label: 'nyc' }],
      })
    }
    if (parsed.pathname.endsWith('/projects/ainyc/visibility-report')) {
      const qc = parsed.searchParams.get('queryClass') === 'branded' ? 'branded' : 'non-brand'
      return jsonResponse(makeReport(qc, qc === 'branded' ? 12 : 7, qc === 'branded' ? 12 : 44))
    }
    if (parsed.pathname.endsWith('/projects/ainyc/analytics/competitors')) {
      const qc = parsed.searchParams.get('queryClass') === 'branded' ? 'branded' : 'non-brand'
      return jsonResponse(qc === 'branded' ? brandedLandscape : nonBrandLandscape)
    }
    if (parsed.pathname.endsWith('/projects/ainyc/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  tooltip.current = { rowIndex: 1 }
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <VisibilityTrendSection
        projectName="ainyc"
        projectLabel="Canonry"
        domain="canonry.ai"
        competitors={[{ domain: 'pbjmarketing.com', label: 'PBJ Marketing' }]}
        evidence={[]}
        queryClassSplit
      />
    </QueryClientProvider>,
  )

  const classSwitch = await screen.findByRole('radiogroup', { name: 'Query type' })
  expect(within(classSwitch).getByRole('radio', { name: 'Non-brand' }).getAttribute('aria-checked')).toBe('true')
  expect(within(classSwitch).queryByRole('radio', { name: 'All' })).toBeNull()

  const shareTab = await screen.findByRole('button', { name: /Share of voice/ })
  expect(within(shareTab).getByText('31.7%')).toBeTruthy()
  expect(within(shareTab).getByText('13 of 41 brand mentions')).toBeTruthy()

  fireEvent.click(shareTab)
  expect(await screen.findByRole('heading', { name: 'Share of voice at each check' })).toBeTruthy()
  const rivalRow = within(screen.getByRole('list', { name: 'Brands' })).getByRole('button', { name: /PBJ Marketing/ })
  fireEvent.click(rivalRow)

  const tip = screen.getByTestId('trend-tooltip').textContent ?? ''
  expect(tip).toContain(`${formatPercent(31.707317, RatioUnits.percent)}· 13 of 41 brand mentions`)
  expect(tip).toContain(`${formatPercent(68.292683, RatioUnits.percent)}· 28 of 41`)

  // Switching to Branded updates Share of voice from branded answers only (never pooled).
  fireEvent.click(within(classSwitch).getByRole('radio', { name: 'Branded' }))
  await screen.findByText('12 of 12 brand mentions')
  expect(within(screen.getByRole('button', { name: /Share of voice/ })).getByText('100%')).toBeTruthy()
})
