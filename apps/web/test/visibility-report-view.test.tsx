import { aggregateSentiment, createSentimentEvaluationDefinition, NAME_UNCONFIRMED_REASON, VISIBILITY_DISPLAY_COPY } from '@canonry/canonry-contracts'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useState } from 'react'
import type { SentimentSummary, VisibilityReportResponse } from '@canonry/canonry-contracts'
import type { VisibilitySelectionState } from '../src/lib/measurement-view-url.js'
import { parseVisibilitySelection, patchVisibilitySelection } from '../src/lib/measurement-view-url.js'
import { REPORT_TREND_UNCHECKED_NOTE, UNCHECKED_SOURCES_COPY, VisibilityOverview, VisibilityReportView, VisibilityResultsToolbar, VisibilityWorkspace, VISIBILITY_ANSWERS_LABEL, VISIBILITY_CLOSE_ANSWERS_LABEL, VISIBILITY_SCOPE_RECOVERY_COPY } from '../src/components/project/VisibilityTrendSection.js'
import { formatObservedInstantLabel, observedInstant } from '../src/components/shared/ChartPrimitives.js'
import { ANSWER_SOURCES_LABEL } from '../src/components/shared/AnswerMarkdown.js'
import { CITATION_NOT_MEASURED } from '../src/lib/citation-not-measured-copy.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'
import { createQueryClient } from '../src/queries/query-client.js'
import { SENTIMENT_COPY, SentimentScopeProvider } from '../src/components/project/SentimentSection.js'
import { formatSweepDay } from '../src/lib/format-helpers.js'

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
})

function enableEmbedOverview() {
  window.__CANONRY_CONFIG__ = { embed: { enabled: true, renderToken: 'embed-token' } }
}

function queryTypes() {
  return within(screen.getByRole('radiogroup', { name: 'Query type' }))
}

export function reportFixture(): VisibilityReportResponse {
  const rate = { numerator: 1, denominator: 3, rate: 0.43 }
  const missing = { numerator: null, denominator: null, rate: null, reason: 'no-population' as const }
  return {
    selection: {
      mode: 'advanced', queryClass: 'non-brand',
      scope: { id: 'project', label: 'Whole site', kind: 'project', targetCount: 225 },
      provider: null, model: null, location: { kind: 'all' }, time: { from: null, to: null },
      revision: 2, run: { id: 'run-2', explicit: false },
      provenance: { kind: 'frozen-advanced', definitionRevision: 2 },
      measurement: { state: 'measured', activeRevision: 3, measuredRevision: 2, awaitingSweep: true, pendingAssignmentCount: 15, completedAt: '2026-09-01T10:00:00Z' },
      availability: { state: 'available' },
    },
    scopeOptions: [{ id: 'project', label: 'Whole site', kind: 'project', targetCount: 225 }, { id: 'metro-alpha', label: 'Metro Alpha', kind: 'group', targetCount: 15 }],
    filterOptions: { providers: ['gemini'], models: [], locations: [{ kind: 'none' }] },
    populations: [{
      queryClass: 'non-brand',
      summary: { queryCount: 1, answerCount: 3, mentionCoverage: rate, citationCoverage: missing, propertyReach: missing, outcomes: { bothSignals: 0, mentionedOnly: 1, citedOnly: 0, neither: 0, notMeasured: 224, total: 225 } },
      trend: [],
      queries: { items: [{ queryKey: 'query-context', queryId: 'q1', query: 'apartments near transit', provider: 'gemini', model: null, location: null, targetKeys: ['p1'], sourceSnapshotIds: [], answerCount: 3, mentionCoverage: rate, citationCoverage: missing }], total: 1, nextCursor: null },
      evidence: { items: [], total: 0, nextCursor: null }, competitors: [], competitorAvailability: { state: 'available' }, observedCompetitors: [],
      breakdown: { properties: [], groups: [{ id: 'metro-alpha', label: 'Metro Alpha', queryCount: 1, mentionCoverage: rate, citationCoverage: missing }] },
    }],
  }
}

function reportWithAnswer(queryKey: string, answerText: string): VisibilityReportResponse {
  const report = reportFixture()
  const population = report.populations[0]!
  population.queries.items[0] = { ...population.queries.items[0]!, queryKey }
  population.evidence = {
    items: [{
      answerId: `answer-${queryKey}`,
      runId: 'run-2',
      queryKey,
      query: 'apartments near transit',
      provider: 'gemini',
      model: null,
      location: null,
      targetKeys: ['p1'],
      mentioned: true,
      cited: false,
      observedCompetitors: [],
      answerText,
      sources: [],
      createdAt: '2026-09-01T10:00:00Z',
    }],
    total: 1,
    nextCursor: null,
  }
  return report
}

function legacyReportFixture(): VisibilityReportResponse {
  const report = reportWithAnswer('query-context', 'A saved answer from an older check.')
  report.selection.mode = 'simple'
  report.selection.queryClass = 'all'
  report.selection.provenance = { kind: 'legacy-simple', definitionRevision: null }
  report.selection.revision = null
  report.selection.measurement = { ...report.selection.measurement, activeRevision: null, measuredRevision: null, awaitingSweep: false, pendingAssignmentCount: 0 }
  report.selection.scope = { ...report.selection.scope, targetCount: 1 }
  report.scopeOptions = [report.selection.scope]
  const saved = report.populations[0]!
  const missing = { numerator: null, denominator: null, rate: null, reason: 'no-population' as const }
  report.populations = (['branded', 'non-brand', 'unknown'] as const).map(queryClass => {
    const summary = queryClass === 'unknown' ? saved.summary : { ...saved.summary, queryCount: 0, answerCount: 0, mentionCoverage: missing, citationCoverage: missing }
    return {
      ...saved, queryClass, summary,
      trend: [{ runId: 'run-2', createdAt: '2026-09-01T10:00:00Z', revision: null, provenance: report.selection.provenance, queryCount: summary.queryCount, answerCount: summary.answerCount, mentionCoverage: summary.mentionCoverage, citationCoverage: summary.citationCoverage, continuity: { state: 'first', comparedRunId: null } }],
      queries: queryClass === 'unknown' ? saved.queries : { items: [], total: 0, nextCursor: null },
      evidence: queryClass === 'unknown' ? saved.evidence : { items: [], total: 0, nextCursor: null },
    }
  })
  return report
}

describe('shared production visibility view', () => {
  it('keeps the measurement date in the toolbar and scope controls outside its filters', () => {
    const report = reportFixture()
    expect(report.scopeOptions).toHaveLength(2)
    const measuredDate = formatObservedInstantLabel(observedInstant('2026-09-01T10:00:00Z'))
    const { container } = render(<>
      <VisibilityResultsToolbar report={report} selection={parseVisibilitySelection({ queryClass: 'non-brand' })} onSelectionChange={() => {}} />
      <VisibilityReportView report={report} onSelectionChange={() => {}} />
    </>)
    const toolbar = container.querySelector<HTMLElement>('.visibility-results-toolbar')!
    expect(within(toolbar).getByText(measuredDate, { selector: 'time' })).toBeTruthy()
    expect(within(toolbar).getByText('Complete')).toBeTruthy()
    expect(toolbar.textContent).not.toMatch(/\d{1,2}:\d{2}/)
    // The results view no longer repeats the run state below the toolbar.
    const results = screen.getByRole('region', { name: 'AI visibility results' })
    expect(within(results).queryByText('Complete')).toBeNull()
    expect(results.textContent).not.toContain(measuredDate)
    expect(screen.queryByText('No measured trend for this selection.')).toBeNull()
    expect(screen.getByRole('button', { name: 'No trend history is available for this selection.' })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Filters' }))
    expect(container.querySelector('.visibility-scope-trigger')).toBeNull()
    expect(screen.queryByRole('searchbox', { name: 'Search scopes' })).toBeNull()
    expect(within(toolbar).queryAllByRole('combobox')).toEqual([])
    expect(within(toolbar).getByRole('radiogroup', { name: 'Query type' })).toBeTruthy()
    const filters = screen.getByRole('group', { name: 'Visibility filters' })
    expect(filters.hasAttribute('data-has-scope')).toBe(false)
    expect(within(filters).getAllByRole('combobox').map(control => (control as HTMLSelectElement).labels[0]?.textContent)).toEqual(['Answer engine', 'Requested search location', 'AI model', 'Results from'])
    expect(within(screen.getByRole('region', { name: 'AI visibility results' })).queryAllByRole('combobox').map(control => control.getAttribute('aria-label'))).toEqual(['Report period'])
  })

  it('recovers a retired group link without changing query class, engine, or unrelated URL state', async () => {
    const requests: URL[] = []
    onTestFinished(mockFetch(url => {
      const request = new URL(url); requests.push(request)
      if (request.searchParams.get('scope') === 'group') return jsonResponse({ error: { code: 'VALIDATION_ERROR', message: 'group scope "removed" is not in this frozen definition.', details: { reason: 'retired-scope', kind: 'group', key: 'removed' } } }, 400)
      return jsonResponse(reportFixture())
    }))
    let currentSearch: Record<string, unknown> = { measurementScope: 'group', measurementScopeKey: 'removed', queryClass: 'non-brand', measurementProvider: 'gemini', tab: 'overview' }
    function Workspace() {
      const [search, setSearch] = useState(currentSearch)
      return <VisibilityWorkspace projectName="demo" selection={parseVisibilitySelection(search)} onSelectionChange={patch => setSearch(previous => { currentSearch = patchVisibilitySelection(previous, patch); return currentSearch })} />
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><Workspace /></QueryClientProvider>)
    const recovery = await screen.findByRole('button', { name: VISIBILITY_SCOPE_RECOVERY_COPY.showWholeSite })
    expect(screen.getByRole('alert').textContent).not.toContain('VALIDATION_ERROR')
    expect(screen.getByRole('alert').textContent).toContain(VISIBILITY_SCOPE_RECOVERY_COPY.retiredScope)
    expect(screen.queryByRole('button', { name: VISIBILITY_SCOPE_RECOVERY_COPY.showAllMarkets })).toBeNull()
    fireEvent.click(recovery)
    await screen.findByRole('region', { name: 'Non-brand queries' })
    expect(currentSearch).toMatchObject({ measurementScope: 'project', queryClass: 'non-brand', measurementProvider: 'gemini', tab: 'overview' })
    expect(currentSearch.measurementScopeKey).toBeUndefined()
    expect(requests.at(-1)!.searchParams.get('scope')).toBe('project')
  })

  it('recovers a retired market by clearing only the market', async () => {
    const requests: URL[] = []
    onTestFinished(mockFetch(url => {
      const request = new URL(url); requests.push(request)
      if (request.searchParams.get('marketKey') === 'gone-market') return jsonResponse({ error: { code: 'VALIDATION_ERROR', message: 'Market "gone-market" is not in this frozen definition.', details: { reason: 'retired-market', kind: 'market', key: 'gone-market' } } }, 400)
      return jsonResponse(reportFixture())
    }))
    let currentSearch: Record<string, unknown> = { measurementScope: 'group', measurementScopeKey: 'metro-alpha', measurementMarketKey: 'gone-market', queryClass: 'non-brand', measurementProvider: 'gemini', tab: 'overview' }
    function Workspace() {
      const [search, setSearch] = useState(currentSearch)
      return <VisibilityWorkspace projectName="demo" selection={parseVisibilitySelection(search)} onSelectionChange={patch => setSearch(previous => { currentSearch = patchVisibilitySelection(previous, patch); return currentSearch })} />
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><Workspace /></QueryClientProvider>)
    const recovery = await screen.findByRole('button', { name: VISIBILITY_SCOPE_RECOVERY_COPY.showAllMarkets })
    expect(screen.getByRole('alert').textContent).toContain(VISIBILITY_SCOPE_RECOVERY_COPY.retiredMarket)
    expect(screen.queryByRole('button', { name: VISIBILITY_SCOPE_RECOVERY_COPY.showWholeSite })).toBeNull()
    fireEvent.click(recovery)
    await screen.findByRole('region', { name: 'Non-brand queries' })
    expect(currentSearch).toMatchObject({ measurementScope: 'group', measurementScopeKey: 'metro-alpha', queryClass: 'non-brand', measurementProvider: 'gemini', tab: 'overview' })
    expect(currentSearch.measurementMarketKey).toBeUndefined()
    expect(Object.fromEntries(requests.at(-1)!.searchParams)).toEqual({ scope: 'group', scopeKey: 'metro-alpha', queryClass: 'non-brand', provider: 'gemini', limit: '12' })
  })

  it('offers Retry instead of a scope recovery when an error carries no retired-scope details', async () => {
    onTestFinished(mockFetch(() => jsonResponse({ error: { code: 'VALIDATION_ERROR', message: 'group scope "removed" is not in this frozen definition.' } }, 400)))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><VisibilityWorkspace projectName="demo" selection={parseVisibilitySelection({ measurementScope: 'group', measurementScopeKey: 'removed', queryClass: 'non-brand' })} onSelectionChange={() => {}} /></QueryClientProvider>)
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: VISIBILITY_SCOPE_RECOVERY_COPY.showWholeSite })).toBeNull()
    expect(screen.queryByRole('button', { name: VISIBILITY_SCOPE_RECOVERY_COPY.showAllMarkets })).toBeNull()
  })

  it('normalizes a clean URL to the served class without adding a history entry', async () => {
    onTestFinished(mockFetch(() => {
      const report = reportFixture()
      report.selection.queryClass = 'all'
      return jsonResponse(report)
    }))
    const onSelectionChange = vi.fn()
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><VisibilityWorkspace projectName="demo" selection={parseVisibilitySelection({})} onSelectionChange={onSelectionChange} /></QueryClientProvider>)
    await waitFor(() => expect(onSelectionChange).toHaveBeenCalled())
    expect(onSelectionChange.mock.calls).toStrictEqual([[{ queryClass: 'non-brand' }, { replace: true }]])
  })

  it.each(['non-brand', 'branded', 'unknown'] as const)('reuses the measured %s population across URL normalization and still refreshes after invalidation', async queryClass => {
    enableEmbedOverview()
    const requests: URL[] = []
    let queryCount = 7
    onTestFinished(mockFetch(url => {
      const request = new URL(url)
      requests.push(request)
      const report = reportFixture()
      report.selection.queryClass = request.searchParams.get('queryClass') as VisibilityReportResponse['selection']['queryClass']
      report.populations[0]!.queryClass = queryClass
      report.populations[0]!.summary.queryCount = queryCount
      return jsonResponse(report)
    }))
    const client = createQueryClient()
    onTestFinished(() => client.clear())
    function Workspace() {
      const [search, setSearch] = useState<Record<string, unknown>>({ measurementScope: 'group', measurementScopeKey: 'metro-alpha', measurementProvider: 'gemini' })
      return <VisibilityOverview projectName="demo" selection={parseVisibilitySelection(search)} onSelectionChange={patch => setSearch(previous => patchVisibilitySelection(previous, patch))} />
    }
    render(<QueryClientProvider client={client}><Workspace /></QueryClientProvider>)
    await waitFor(() => expect(queryTypes().getByRole('radio', { checked: true }).textContent).toBe({ 'non-brand': 'Non-brand', branded: 'Branded', unknown: 'Unclassified' }[queryClass]))
    // The caption counts the population; the class itself is named by the heading.
    await waitFor(() => expect(screen.getByText('7 measured queries · 3 answers')).toBeTruthy())
    expect(requests.map(request => request.searchParams.get('queryClass'))).toEqual(['all'])
    expect(requests[0]!.searchParams.get('scopeKey')).toBe('metro-alpha')
    expect(requests[0]!.searchParams.get('provider')).toBe('gemini')
    queryCount = 8
    await client.invalidateQueries()
    await waitFor(() => expect(screen.getByText('8 measured queries · 3 answers')).toBeTruthy())
    expect(requests.map(request => request.searchParams.get('queryClass'))).toEqual(['all', queryClass])
  })

  it('loads legacy simple history as all classes once, then normalizes a clean URL to its saved unclassified population', async () => {
    enableEmbedOverview()
    const requests: URL[] = []
    onTestFinished(mockFetch(url => {
      const request = new URL(url)
      requests.push(request)
      const report = legacyReportFixture()
      const queryClass = request.searchParams.get('queryClass') ?? 'non-brand'
      report.selection.queryClass = queryClass as VisibilityReportResponse['selection']['queryClass']
      if (queryClass !== 'all') report.populations = report.populations.filter(population => population.queryClass === queryClass)
      return jsonResponse(report)
    }))
    let currentSearch: Record<string, unknown> = {}
    function Workspace() {
      const [search, setSearch] = useState<Record<string, unknown>>({})
      return <VisibilityOverview projectName="demo" selection={parseVisibilitySelection(search)} onSelectionChange={patch => setSearch(previous => (currentSearch = patchVisibilitySelection(previous, patch)))} />
    }
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={queryClient}><Workspace /></QueryClientProvider>)
    // Recording the served class remounts the keyed results once, as on the page.
    await waitFor(() => expect(currentSearch.queryClass).toBe('unknown'))
    const population = await screen.findByRole('region', { name: 'Unclassified queries' })
    expect(requests[0]!.searchParams.get('queryClass')).toBe('all')
    expect(requests.map(request => request.searchParams.get('queryClass'))).toEqual(['all'])
    expect(queryTypes().getByRole('radio', { checked: true }).textContent).toBe('Unclassified')
    expect(queryTypes().queryByRole('radio', { name: 'All' })).toBeNull()
    expect(within(population).getByText('1 measured query · 3 answers')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Branded queries' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Non-brand queries' })).toBeNull()
    fireEvent.click(within(population).getByRole('button', { name: /View answers for/ }))
    expect(await screen.findByText('A saved answer from an older check.')).toBeTruthy()
    expect(requests.at(-1)!.searchParams.get('queryClass')).toBe('unknown')
    expect(requests.at(-1)!.searchParams.get('runId')).toBe('run-2')
  })

  it('renders one explicitly selected class, including its empty state, instead of stacking report populations', () => {
    const report = legacyReportFixture()
    report.selection.queryClass = 'branded'
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    expect(screen.getByRole('region', { name: 'Branded queries' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Non-brand queries' })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Unclassified queries' })).toBeNull()
    expect(screen.getAllByRole('region').filter(region => /queries$/.test(region.getAttribute('aria-label') ?? ''))).toHaveLength(1)
    expect(document.querySelectorAll('details[data-query-results]')).toHaveLength(1)
    expect(screen.queryByRole('img', { name: /mention and citation trend/ })).toBeNull()
  })

  it('switches the one report population through the existing query-type dropdown', async () => {
    enableEmbedOverview()
    const requests: URL[] = []
    onTestFinished(mockFetch(url => {
      const request = new URL(url)
      requests.push(request)
      const report = legacyReportFixture()
      const queryClass = request.searchParams.get('queryClass') ?? 'all'
      report.selection.queryClass = queryClass as VisibilityReportResponse['selection']['queryClass']
      if (queryClass !== 'all') report.populations = report.populations.filter(population => population.queryClass === queryClass)
      return jsonResponse(report)
    }))
    function Workspace() {
      const [search, setSearch] = useState<Record<string, unknown>>({ queryClass: 'non-brand' })
      return <VisibilityOverview projectName="demo" selection={parseVisibilitySelection(search)} onSelectionChange={patch => setSearch(previous => patchVisibilitySelection(previous, patch))} />
    }
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={queryClient}><Workspace /></QueryClientProvider>)
    await screen.findByRole('region', { name: 'Non-brand queries' })
    fireEvent.click(queryTypes().getByRole('radio', { name: 'Unclassified' }))
    await waitFor(() => expect(requests.at(-1)!.searchParams.get('queryClass')).toBe('unknown'))
    // The keyed results reload under the toolbar, which already shows the new class.
    expect(queryTypes().getByRole('radio', { checked: true }).textContent).toBe('Unclassified')
    expect(await screen.findByRole('region', { name: 'Unclassified queries' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Non-brand queries' })).toBeNull()
    expect(screen.queryByRole('img', { name: /mention and citation trend/ })).toBeNull()
    expect(screen.queryByText('No measured trend for this selection.')).toBeNull()
    fireEvent.click(screen.getByText('Measurement details', { selector: 'summary' }))
    expect(screen.getByRole('table', { name: 'Unclassified queries trend data' })).toBeTruthy()
  })

  it.each(['simple', 'advanced'] as const)('replaces unavailable %s trend plots with an explicit empty state', mode => {
    const report = legacyReportFixture()
    report.selection.mode = mode
    report.selection.queryClass = 'non-brand'
    report.populations = [report.populations[1]!]
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    expect(screen.getByRole('heading', { name: 'Non-brand queries' })).toBeTruthy()
    expect(screen.getByText('No measured trend for this selection.')).toBeTruthy()
    expect(screen.queryByRole('img', { name: /mention and citation trend/ })).toBeNull()
  })

  it.each(['simple', 'advanced'] as const)('retains %s partial-sweep dates and model changes when no rates can be plotted', mode => {
    const report = reportFixture()
    report.selection.mode = mode
    report.selection.measurement.state = 'partial'
    const population = report.populations[0]!
    const unavailable = { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' as const }
    population.summary = { ...population.summary, queryCount: 2, answerCount: 1, mentionCoverage: unavailable, citationCoverage: unavailable }
    population.trend = ['2026-09-03T12:00:00Z', '2026-09-04T12:00:00Z'].map((createdAt, index) => ({
      runId: `partial-${index}`, createdAt, revision: report.selection.revision,
      provenance: report.selection.provenance, queryCount: 2, answerCount: 1,
      mentionCoverage: unavailable, citationCoverage: unavailable,
      continuity: index === 0 ? { state: 'first', comparedRunId: null } : { state: 'model-changed', comparedRunId: 'partial-0' },
    }))
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)

    fireEvent.click(screen.getByText('Measurement details'))
    const table = screen.getByRole('table', { name: 'Non-brand queries trend data' })
    expect(table.parentElement!.classList.contains('sr-only')).toBe(false)
    expect(within(table).getAllByRole('row')).toHaveLength(3)
    for (const point of population.trend) {
      expect(within(table).getByText(formatSweepDay(point.createdAt))).toBeTruthy()
    }
    expect(within(table).getByText('Engines or models changed or could not be verified.')).toBeTruthy()
    expect(within(table).getAllByText('Not measured')).toHaveLength(4)
    expect(screen.queryByRole('img', { name: /mention and citation trend/ })).toBeNull()
    expect(screen.getByText('No measured trend for this selection.')).toBeTruthy()
    expect(screen.queryByRole('group', { name: 'Trend legend' })).toBeNull()
  })

  it.each([
    { mode: 'simple' as const, showUnmeasuredFallback: true, expectsFallback: true },
    { mode: 'simple' as const, showUnmeasuredFallback: false, expectsFallback: false },
    { mode: 'advanced' as const, showUnmeasuredFallback: true, expectsFallback: false },
  ])('uses unmeasured onboarding only when opted in for simple tracking ($mode, $showUnmeasuredFallback)', async ({ mode, showUnmeasuredFallback, expectsFallback }) => {
    const report = reportFixture()
    report.selection.mode = mode
    report.selection.measurement.state = 'not-measured'
    onTestFinished(mockFetch(() => jsonResponse(report)))
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={queryClient}><VisibilityWorkspace projectName="demo" selection={{ measurementScope: 'project', queryClass: 'all' }} onSelectionChange={() => {}} fallback={<p>First sweep onboarding</p>} showUnmeasuredFallback={showUnmeasuredFallback} /></QueryClientProvider>)
    if (expectsFallback) expect(await screen.findByText('First sweep onboarding')).toBeTruthy()
    else {
      expect(await screen.findByText('Query results', { selector: 'span' })).toBeTruthy()
      expect(screen.queryByText('First sweep onboarding')).toBeNull()
    }
  })

  it.each(['group', 'market'] as const)('names the selected %s kind while preserving the measured scope', kind => {
    const report = reportFixture()
    report.scopeOptions.push(...(['group', 'market'] as const).map(scopeKind => ({ id: `${scopeKind}-beta`, label: 'Metro Beta', kind: scopeKind, targetCount: 15 })))
    report.selection.scope = report.scopeOptions.find(scope => scope.id === `${kind}-beta`)!
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    const kindLabel = kind === 'group' ? 'Group' : 'Market'
    expect(screen.getByText(`1 result · Metro Beta · ${kindLabel}`)).toBeTruthy()
  })

  it('names OpenRouter models separately while preserving their exact engine filter identities', () => {
    const report = reportFixture()
    const gemini = 'openrouter:google/gemini-2.5-pro'
    const claude = 'openrouter:anthropic/claude-3.7-sonnet'
    report.filterOptions.providers = [gemini, claude]
    const population = report.populations[0]!
    const query = population.queries.items[0]!
    population.queries.items = [
      { ...query, provider: gemini, model: 'google/gemini-2.5-pro' },
      { ...query, provider: claude, model: 'anthropic/claude-3.7-sonnet' },
    ]
    population.queries.total = 2
    const select = vi.fn()
    render(<>
      <VisibilityResultsToolbar report={report} selection={parseVisibilitySelection({ queryClass: 'non-brand' })} onSelectionChange={select} />
      <VisibilityReportView report={report} onSelectionChange={select} />
    </>)
    const results = screen.getByRole('table', { name: 'Non-brand queries engine results' })
    expect(within(results).getByText('Gemini 2.5 Pro via OpenRouter')).toBeTruthy()
    expect(within(results).getByText('Claude 3.7 Sonnet via OpenRouter')).toBeTruthy()
    expect(within(results).queryByText('google/gemini-2.5-pro')).toBeNull()
    expect(within(results).queryByText('anthropic/claude-3.7-sonnet')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }))
    const engines = screen.getByRole('combobox', { name: 'Answer engine' })
    expect(within(engines).getByRole('option', { name: 'Gemini 2.5 Pro via OpenRouter' })).toHaveProperty('value', gemini)
    expect(within(engines).getByRole('option', { name: 'Claude 3.7 Sonnet via OpenRouter' })).toHaveProperty('value', claude)
    fireEvent.change(engines, { target: { value: claude } })
    expect(select).toHaveBeenLastCalledWith({ measurementProvider: claude, measurementQueryKey: undefined })
  })

  it('paginates large property breakdowns and searches all properties without changing server metrics', () => {
    const report = reportFixture()
    const population = report.populations[0]!
    population.breakdown.properties = Array.from({ length: 225 }, (_, index) => ({ ...population.breakdown.groups[0]!, id: `property-${index}`, label: `Property ${index}` }))
    population.breakdown.groups = []
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    const breakdown = screen.getByRole('region', { name: 'Scope breakdown' })
    expect(within(breakdown).getAllByRole('row')).toHaveLength(26)
    expect(within(breakdown).queryByRole('button', { name: 'Property 25' })).toBeNull()
    fireEvent.click(within(breakdown).getByRole('button', { name: 'Next' }))
    expect(within(breakdown).getByRole('button', { name: 'Property 25' })).toBeTruthy()
    fireEvent.change(within(breakdown).getByRole('searchbox', { name: 'Search breakdown' }), { target: { value: 'Property 224' } })
    expect(within(breakdown).getByRole('button', { name: 'Property 224' })).toBeTruthy()
    expect(within(breakdown).getAllByRole('row')).toHaveLength(2)
    expect(screen.getAllByText('43.0%').length).toBeGreaterThan(0)
    expect(screen.getByText('1 measured query · 3 answers')).toBeTruthy()
  })

  it('requests a bounded page of query results while retaining server cursor paging', async () => {
    const requests: URL[] = []
    const seed = reportFixture().populations[0]!.queries.items[0]!
    const rows = [
      'Detroit', 'Ann Arbor', 'Novi', 'Troy', 'Livonia', 'Warren', 'Ferndale', 'Birmingham', 'Royal Oak',
    ].flatMap(city =>
      // Leave one engine from Troy and Birmingham on each following page.
      (city === 'Detroit' ? ['gemini', 'openai', 'claude', 'perplexity'] : ['gemini', 'openai', 'claude']).map(provider => ({ ...seed, provider, queryKey: city, queryId: city, query: `apartments near transit in ${city}` })))
    onTestFinished(mockFetch(url => {
      const request = new URL(url)
      requests.push(request)
      const report = reportFixture()
      const cursor = request.searchParams.get('cursor')
      const start = cursor === 'last-result-page' ? 24 : cursor === 'next-result-page' ? 12 : 0
      report.populations[0]!.queries = request.searchParams.has('search')
        ? { items: rows.slice(-3), total: 3, nextCursor: null }
        : { items: rows.slice(start, start + 12), total: rows.length, nextCursor: start === 24 ? null : start === 12 ? 'last-result-page' : 'next-result-page' }
      return jsonResponse(report)
    }))
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={queryClient}><VisibilityWorkspace projectName="demo" selection={{ measurementScope: 'project', queryClass: 'non-brand' }} onSelectionChange={() => {}} /></QueryClientProvider>)
    const results = await screen.findByText('Query results', { selector: 'span' })
    expect(results.closest('details')!.open).toBe(true)
    expect(requests[0]!.searchParams.get('limit')).toBe('12')
    fireEvent.click(screen.getByRole('button', { name: 'Next queries' }))
    await screen.findByRole('heading', { name: 'apartments near transit in Livonia' })
    expect(screen.getByRole('button', { name: 'View answers for apartments near transit in Troy · Claude' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'View answers for apartments near transit in Troy · Gemini' })).toBeNull()
    expect(requests.at(-1)!.searchParams.get('cursor')).toBe('next-result-page')
    expect(requests.at(-1)!.searchParams.get('limit')).toBe('12')
    fireEvent.click(screen.getByRole('button', { name: 'Next queries' }))
    await screen.findByRole('heading', { name: 'apartments near transit in Royal Oak' })
    fireEvent.click(screen.getByRole('button', { name: 'Previous queries' }))
    await screen.findByRole('heading', { name: 'apartments near transit in Livonia' })
    expect(screen.getByText('Page 2 of 3')).toBeTruthy()
    expect(screen.queryByText('apartments near transit in Royal Oak')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Previous queries' }))
    await screen.findByRole('heading', { name: 'apartments near transit in Detroit' })
    expect(document.activeElement).toBe(results.closest('summary'))
    expect(screen.getByText('Page 1 of 3')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Previous queries' })).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: 'Next queries' }))
    await screen.findByText('Page 2 of 3')
    fireEvent.click(screen.getByRole('button', { name: 'Next queries' }))
    await screen.findByText('Page 3 of 3')
    expect(screen.getByRole('button', { name: 'Next queries' })).toHaveProperty('disabled', true)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Non-brand queries' }), { target: { value: 'Royal Oak' } })
    await screen.findByText('1 query · 3 engine results shown of 3 results')
    expect(requests.at(-1)!.searchParams.has('cursor')).toBe(false)
    expect(screen.queryByRole('button', { name: 'Previous queries' })).toBeNull()
  })

  it('refreshes the scoped first page instead of replaying a rejected query cursor', async () => {
    const requests: URL[] = []
    onTestFinished(mockFetch(url => {
      const request = new URL(url)
      requests.push(request)
      if (request.searchParams.has('cursor')) return jsonResponse({ error: { code: 'VALIDATION_ERROR', message: 'Visibility report cursor does not match the current selection or evidence.' } }, 400)
      const report = reportFixture()
      const population = report.populations[0]!
      const row = population.queries.items[0]!
      if (requests.length === 1) {
        population.queries = {
          items: Array.from({ length: 12 }, (_, i) => ({ ...row, queryId: `q${i}`, queryKey: `zip-${48201 + i}`, query: `apartments near transit in ${48201 + i}` })),
          total: 13, nextCursor: 'old-sweep',
        }
      } else {
        report.selection.run.id = 'run-3'
        row.query = 'apartments near the Detroit riverfront'
      }
      return jsonResponse(report)
    }))
    const client = createQueryClient()
    onTestFinished(() => client.clear())
    render(<QueryClientProvider client={client}><VisibilityWorkspace projectName="demo" selection={{ measurementScope: 'project', provider: 'gemini', queryClass: 'non-brand' }} onSelectionChange={() => {}} /></QueryClientProvider>)
    await screen.findByText('Query results', { selector: 'span' })
    fireEvent.click(await screen.findByRole('button', { name: 'Next queries' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    await screen.findByText('apartments near the Detroit riverfront')
    expect(requests.map(request => request.searchParams.get('cursor'))).toEqual([null, 'old-sweep', null])
    expect(requests[2]!.searchParams.get('provider')).toBe('gemini')
  })

  it('renders server rates without dividing counts and keeps unavailable values explicit', () => {
    const html = renderToStaticMarkup(<VisibilityReportView report={reportFixture()} onSelectionChange={() => {}} />)
    expect(html).toContain('43.0%')
    expect(html).toContain('1 of 3')
    // 1 of 3 divided in the UI would read 33.3% in the shared format (33% before it).
    expect(html).not.toContain('33.3%')
    expect(html).not.toContain('33%')
    expect(html).toContain('Not measured')
    expect(html).toContain('Query results')
    expect(html).toContain('View answers')
    expect(html).not.toContain('Run AI Visibility check')
  })

  it.each([
    { mode: 'simple' as const, showsProperties: false },
    { mode: 'advanced' as const, showsProperties: true },
  ])('groups each tracked query once while preserving every $mode engine context and its rates', ({ mode, showsProperties }) => {
    const report = reportFixture()
    report.selection.mode = mode
    const population = report.populations[0]!
    population.queries.items.push({
      ...population.queries.items[0]!,
      provider: 'openai',
      model: 'gpt-5.6',
      location: 'Detroit',
      targetKeys: ['p2'],
      answerCount: 1,
      mentionCoverage: { numerator: 0, denominator: 1, rate: 0 },
      citationCoverage: { numerator: 1, denominator: 1, rate: 1 },
    })
    population.queries.total = 2
    if (showsProperties) report.scopeOptions.push(
      { id: 'p1', label: 'Northstar Alpha 01', kind: 'property', targetCount: 1 },
      { id: 'p2', label: 'Harbor House', kind: 'property', targetCount: 1 },
    )

    const { container } = render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)

    const table = container.querySelector<HTMLTableElement>('table.measurement-responsive-table')!
    expect(table.querySelectorAll('[data-query-key="query-context"]')).toHaveLength(1)
    expect(within(table).getByRole('button', { name: 'View answers for apartments near transit · Gemini' })).toBeTruthy()
    expect(within(table).getByRole('button', { name: 'View answers for apartments near transit · OpenAI' })).toBeTruthy()
    expect(within(table).getByText('gpt-5.6')).toBeTruthy()
    expect(within(table).getByText('Requested search location: Detroit')).toBeTruthy()
    if (showsProperties) {
      expect(within(table).getByText('Northstar Alpha 01')).toBeTruthy()
      expect(within(table).getByText('Harbor House')).toBeTruthy()
    } else {
      expect(within(table).queryByRole('columnheader', { name: 'Properties' })).toBeNull()
    }
    expect(within(table).getByText('1 of 3')).toBeTruthy()
    expect(within(table).getByText('No')).toBeTruthy()
    expect(within(table).getByText('Yes')).toBeTruthy()
    expect(container.textContent).toContain('1 query · 2 engine results shown of 2 results')
  })

  it('keeps same-query location criticism and sentiment evidence scoped to each Advanced group', async () => {
    const report = reportFixture()
    const first = report.populations[0]!.queries.items[0]!
    report.populations[0]!.queries.items = [
      { ...first, queryKey: 'harbor-query', provider: 'openai', location: 'Harbor', sourceSnapshotIds: ['harbor-answer'] },
      { ...first, queryKey: 'marina-query', provider: 'gemini', location: 'Marina', sourceSnapshotIds: ['marina-answer'] },
    ]
    // Non-brand rows show only their unfavorable and mixed answers: Harbor one
    // mixed, Marina one unfavorable. The query's pooled row has both, so a row
    // reading the pool instead of its own location would show both.
    const mixed = aggregateSentiment([{ assessmentId: 'harbor', sourceSnapshotId: 'harbor-answer', outcome: 'mixed' }])
    const unfavorable = aggregateSentiment([{ assessmentId: 'marina', sourceSnapshotId: 'marina-answer', outcome: 'unfavorable' }])
    const aggregate = aggregateSentiment([{ assessmentId: 'harbor', sourceSnapshotId: 'harbor-answer', outcome: 'mixed' }, { assessmentId: 'marina', sourceSnapshotId: 'marina-answer', outcome: 'unfavorable' }])
    const dto: SentimentSummary = {
      ...aggregate, reason: null, configured: true, evaluationDefinition: createSentimentEvaluationDefinition(), breakdowns: [],
      selection: { mode: 'advanced', scope: 'project', queryClass: 'non-brand', runId: 'run-2', revision: 2, evaluationDefinitionId: 'definition' },
      queries: [{ ...aggregate, reason: null, queryId: first.queryId!, queryText: first.query, queryClass: 'non-brand', sourceSnapshotIds: ['harbor-answer', 'marina-answer'], assessments: [], locations: [
        { ...mixed, reason: null, location: 'Harbor', sourceSnapshotIds: ['harbor-answer'] },
        { ...unfavorable, reason: null, location: 'Marina', sourceSnapshotIds: ['marina-answer'] },
      ] }],
    }
    const evidenceReads: URL[] = []
    const restore = mockFetch(url => {
      const request = new URL(url)
      if (request.pathname.endsWith('/settings')) return jsonResponse({ installEnabled: true, enabled: true, ready: true, readinessReasons: [], model: 'jev-1.13.0', enablementEpoch: 1, completionBoundary: 1, evaluationDefinitionId: 'definition', actions: { configure: false, backfill: false }, experimental: false, disclosure: 'Experimental sentiment' })
      if (request.pathname.endsWith('/evidence')) { evidenceReads.push(request); return jsonResponse({ state: 'complete', selection: dto.selection, items: [], nextCursor: null }) }
      return jsonResponse({ ...dto, selection: { ...dto.selection, queryClass: request.searchParams.get('queryClass') } })
    })
    const client = createQueryClient()
    try {
      render(<QueryClientProvider client={client}><SentimentScopeProvider projectName="project" selection={{ mode: 'advanced', scope: 'project', queryClass: 'non-brand', runId: 'run-2', revision: 2 }}><VisibilityReportView report={report} onSelectionChange={vi.fn()} /></SentimentScopeProvider></QueryClientProvider>)
      const table = screen.getByRole('table', { name: 'Non-brand queries engine results' })
      const harbor = table.querySelector('[data-query-key="harbor-query"]')! as HTMLElement
      const marina = table.querySelector('[data-query-key="marina-query"]')! as HTMLElement
      const name = 'View unfavorable and mixed answers for apartments near transit'
      // Only this location's exceptions appear in the visible label. The button
      // name carries the query and both outcomes for assistive technologies.
      expect((await within(harbor).findByRole('button', { name })).textContent).toBe('1 mixed')
      expect(within(marina).getByRole('button', { name }).textContent).toBe('1 unfavorable')
      for (const [group, location] of [[harbor, 'Harbor'], [marina, 'Marina']] as const) {
        fireEvent.click(within(group).getByRole('button', { name }))
        await screen.findByText('No stored sentiment evidence for this query and scope.')
        expect(evidenceReads.at(-1)!.searchParams.get('location')).toBe(location)
        expect(evidenceReads.at(-1)!.searchParams.get('runId')).toBe('run-2')
        expect(evidenceReads.at(-1)!.searchParams.get('queryId')).toBe(first.queryId)
        expect(evidenceReads.at(-1)!.searchParams.getAll('outcome')).toEqual(['mixed', 'unfavorable'])
        fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }))
      }
    } finally { cleanup(); client.clear(); restore() }
  })

  it('keeps unfinished non-brand rows in their own state rather than announcing no criticism', async () => {
    const report = reportFixture()
    const first = report.populations[0]!.queries.items[0]!
    report.populations[0]!.queries.items = [
      { ...first, queryKey: 'harbor-query', provider: 'openai', location: 'Harbor', sourceSnapshotIds: ['harbor-answer'] },
      { ...first, queryKey: 'marina-query', provider: 'gemini', location: 'Marina', sourceSnapshotIds: ['marina-answer'] },
    ]
    // Harbor's one assessment is still pending; Marina's was never admitted (eligible, not stored).
    // Neither has an unfavorable or mixed answer, and neither establishes that it has none.
    const pending = aggregateSentiment([{ assessmentId: 'harbor', sourceSnapshotId: 'harbor-answer', outcome: 'pending' }])
    const unadmitted = aggregateSentiment([], { eligibleAssessments: 1, eligibleAnswers: 1 })
    expect([pending.state, unadmitted.state, unadmitted.coverage.unadmittedAssessments]).toEqual(['processing', 'not-measured', 1])
    const dto: SentimentSummary = {
      ...pending, reason: null, configured: true, evaluationDefinition: createSentimentEvaluationDefinition(), breakdowns: [],
      selection: { mode: 'advanced', scope: 'project', queryClass: 'non-brand', runId: 'run-2', revision: 2, evaluationDefinitionId: 'definition' },
      queries: [{ ...pending, state: 'partial', provisional: true, reason: null, queryId: first.queryId!, queryText: first.query, queryClass: 'non-brand', sourceSnapshotIds: ['harbor-answer', 'marina-answer'], assessments: [], locations: [
        { ...pending, reason: null, location: 'Harbor', sourceSnapshotIds: ['harbor-answer'] },
        { ...unadmitted, reason: null, location: 'Marina', sourceSnapshotIds: ['marina-answer'] },
      ] }],
    }
    const restore = mockFetch(url => {
      const request = new URL(url)
      if (request.pathname.endsWith('/settings')) return jsonResponse({ installEnabled: true, enabled: true, ready: true, readinessReasons: [], model: 'jev-1.13.0', enablementEpoch: 1, completionBoundary: 1, evaluationDefinitionId: 'definition', actions: { configure: false, backfill: false }, experimental: false, disclosure: 'Experimental sentiment' })
      return jsonResponse({ ...dto, selection: { ...dto.selection, queryClass: request.searchParams.get('queryClass') } })
    })
    const client = createQueryClient()
    try {
      render(<QueryClientProvider client={client}><SentimentScopeProvider projectName="project" selection={{ mode: 'advanced', scope: 'project', queryClass: 'non-brand', runId: 'run-2', revision: 2 }}><VisibilityReportView report={report} onSelectionChange={vi.fn()} /></SentimentScopeProvider></QueryClientProvider>)
      const table = screen.getByRole('table', { name: 'Non-brand queries engine results' })
      const harbor = table.querySelector<HTMLElement>('[data-query-key="harbor-query"]')!
      const marina = table.querySelector<HTMLElement>('[data-query-key="marina-query"]')!
      await waitFor(() => expect(harbor.textContent).toContain(SENTIMENT_COPY.states.processing))
      expect(marina.textContent).toContain(SENTIMENT_COPY.states['not-measured'])
      for (const group of [harbor, marina]) {
        expect(group.textContent).not.toContain(SENTIMENT_COPY.nonBrand.rowNone)
        expect(within(group).queryByRole('button', { name: /View unfavorable and mixed answers/ })).toBeNull()
      }
    } finally { cleanup(); client.clear(); restore() }
  })

  describe('Advanced overview sentiment', () => {
    const sentimentSettings = { installEnabled: true, enabled: true, ready: true, readinessReasons: [], model: 'jev-1.13.0', enablementEpoch: 1, completionBoundary: 1, evaluationDefinitionId: 'definition', actions: { configure: true, backfill: true }, experimental: false, disclosure: 'Experimental sentiment' }
    function sentimentDto(queryClass: string | null): SentimentSummary {
      const aggregate = aggregateSentiment(Array.from({ length: 10 }, (_, index) => ({ assessmentId: `a${index}`, sourceSnapshotId: `s${index}`, outcome: 'favorable' as const })))
      return { ...aggregate, reason: null, configured: true, evaluationDefinition: createSentimentEvaluationDefinition(), breakdowns: [], queries: [], selection: { mode: 'advanced', scope: 'project', queryClass: queryClass === 'non-brand' ? 'non-brand' : 'branded', runId: 'run-older', revision: null, evaluationDefinitionId: 'definition' } }
    }

    it('reads the displayed sweep\'s sentiment at its own revision, never the report\'s restated one, and offers Manage sentiment once, in the Sentiment title row', async () => {
      enableEmbedOverview()
      const sentimentReads: URL[] = []
      onTestFinished(mockFetch(url => {
        const request = new URL(url)
        if (request.pathname.endsWith('/sentiment/settings')) return jsonResponse(sentimentSettings)
        if (request.pathname.endsWith('/sentiment/jobs')) return jsonResponse({ jobs: [] })
        if (request.pathname.endsWith('/sentiment')) { sentimentReads.push(request); return jsonResponse(sentimentDto(request.searchParams.get('queryClass'))) }
        // An older sweep the report restates onto the current plan, revision 3.
        const report = reportFixture()
        report.selection.run = { id: 'run-older', explicit: true }
        report.selection.revision = 3
        return jsonResponse(report)
      }))
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      onTestFinished(() => client.clear())
      // The page's sentiment selection carries the URL's revision too; the resolved sweep replaces both.
      render(<QueryClientProvider client={client}><SentimentScopeProvider waitForResolvedRun projectName="demo" selection={{ mode: 'advanced', scope: 'project', queryClass: 'non-brand', runId: 'run-older', revision: 3 }}>
        <VisibilityOverview projectName="demo" selection={{ measurementScope: 'project', queryClass: 'non-brand', measurementRunId: 'run-older' }} onSelectionChange={() => {}} />
      </SentimentScopeProvider></QueryClientProvider>)
      await screen.findByLabelText('Branded favorable share')
      await waitFor(() => expect(sentimentReads).toHaveLength(2))
      // Both class reads name the sweep and no revision, so the server reads the revision that sweep ran under.
      expect(sentimentReads.map(request => [request.searchParams.get('queryClass'), request.searchParams.get('runId'), request.searchParams.has('revision')]).sort()).toEqual([['branded', 'run-older', false], ['non-brand', 'run-older', false]])
      // One Manage sentiment, in the report's Sentiment block title row; none above the workspace.
      const manage = await screen.findAllByRole('button', { name: 'Manage sentiment' })
      expect(manage).toHaveLength(1)
      const title = manage[0]!.closest('.sentiment-headlines-title')!
      expect(within(title as HTMLElement).getByRole('heading', { level: 3 }).textContent).toBe(SENTIMENT_COPY.title)
      expect(screen.getByRole('region', { name: 'AI visibility results' }).contains(manage[0]!)).toBe(true)
    })

    it('matches sentiment to the visible sweep when query search finds a newer check', async () => {
      enableEmbedOverview()
      const reads: URL[] = []
      let release!: () => void
      const pending = new Promise<void>(resolve => { release = resolve })
      onTestFinished(mockFetch(async url => {
        const request = new URL(url)
        if (request.pathname.endsWith('/sentiment/settings')) return jsonResponse(sentimentSettings)
        if (request.pathname.endsWith('/sentiment/jobs')) return jsonResponse({ jobs: [] })
        if (request.pathname.endsWith('/sentiment')) {
          reads.push(request)
          const dto = sentimentDto(request.searchParams.get('queryClass'))
          if (request.searchParams.get('runId') === 'run-newer') {
            await pending
            dto.selection.runId = 'run-newer'
            Object.assign(dto, aggregateSentiment(Array.from({ length: 10 }, (_, i) => ({ assessmentId: `b${i}`, sourceSnapshotId: `t${i}`, outcome: 'unfavorable' as const }))))
          }
          return jsonResponse(dto)
        }
        const report = reportFixture()
        const searched = request.searchParams.has('search')
        report.selection.run.id = searched ? 'run-newer' : 'run-older'
        if (searched) {
          report.selection.measurement.completedAt = '2026-09-12T10:00:00Z'
          report.populations[0]!.queries.items[0]!.query = 'apartments near Detroit transit'
        }
        return jsonResponse(report)
      }))
      const client = createQueryClient()
      onTestFinished(() => { release(); client.clear() })
      render(<QueryClientProvider client={client}><SentimentScopeProvider waitForResolvedRun projectName="demo" selection={{ mode: 'advanced', scope: 'project', queryClass: 'non-brand' }}>
        <VisibilityOverview projectName="demo" selection={{ measurementScope: 'project', queryClass: 'non-brand' }} onSelectionChange={() => {}} />
      </SentimentScopeProvider></QueryClientProvider>)
      expect((await screen.findByLabelText('Branded favorable share')).textContent).toBe('100%')
      const search = screen.getByRole('searchbox', { name: 'Search Non-brand queries' })
      search.focus()
      fireEvent.change(search, { target: { value: 'Detroit' } })
      await screen.findByRole('heading', { name: 'apartments near Detroit transit' })
      expect(screen.queryByLabelText('Branded favorable share')).toBeNull()
      release()
      expect((await screen.findByLabelText('Branded favorable share')).textContent).toBe('0%')
      expect(reads.filter(request => request.searchParams.get('runId') === 'run-newer').map(request => request.searchParams.get('queryClass')).sort()).toEqual(['branded', 'non-brand'])
      expect(document.activeElement).toBe(search)
      fireEvent.change(search, { target: { value: '' } })
      await waitFor(() => expect(screen.getByLabelText('Branded favorable share').textContent).toBe('100%'))
    })

    it('keeps Manage sentiment reachable above the workspace when the report fails', async () => {
      enableEmbedOverview()
      onTestFinished(mockFetch(url => {
        const request = new URL(url)
        if (request.pathname.endsWith('/sentiment/settings')) return jsonResponse(sentimentSettings)
        if (request.pathname.endsWith('/sentiment/jobs')) return jsonResponse({ jobs: [] })
        if (request.pathname.endsWith('/sentiment')) return jsonResponse(sentimentDto(request.searchParams.get('queryClass')))
        return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Report failed' } }, 500)
      }))
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      onTestFinished(() => client.clear())
      render(<QueryClientProvider client={client}><SentimentScopeProvider waitForResolvedRun projectName="demo" selection={{ mode: 'advanced', scope: 'project', queryClass: 'non-brand' }}>
        <VisibilityOverview projectName="demo" selection={{ measurementScope: 'project', queryClass: 'non-brand' }} onSelectionChange={() => {}} />
      </SentimentScopeProvider></QueryClientProvider>)
      await screen.findByRole('heading', { name: 'AI visibility unavailable' })
      const manage = await screen.findAllByRole('button', { name: 'Manage sentiment' })
      expect(manage).toHaveLength(1)
      expect(manage[0]!.closest('.sentiment-headlines-title')).toBeNull()
      expect(screen.queryByRole('group', { name: 'Favorable answer scores' })).toBeNull()
    })

    it('shows the page\'s own check\'s branded share and criticism outside an embed, before anyone opens Queries', async () => {
      const outcomes = [...Array.from({ length: 9 }, () => 'favorable' as const), 'unfavorable' as const]
      const quote = '- **Slow replies:** some customers wait a week.'
      const reads: URL[] = []
      onTestFinished(mockFetch(url => {
        const request = new URL(url)
        if (request.pathname.endsWith('/sentiment/settings')) return jsonResponse(sentimentSettings)
        if (request.pathname.endsWith('/sentiment/jobs')) return jsonResponse({ jobs: [] })
        if (request.pathname.endsWith('/sentiment/evidence')) {
          reads.push(request)
          return jsonResponse({ state: 'complete', selection: sentimentDto('branded').selection, nextCursor: null, items: [{
            assessmentId: 'a9', runId: 'run-older', sourceSnapshotId: 's9', sourceText: quote, sourceTextHash: 'h', subject: { kind: 'brand', key: 'demo', label: 'Demo', aliases: [] }, subjectHash: 'h',
            context: { queryId: 'q', queryText: 'demo reviews', queryClass: 'branded', provider: 'gemini', requestedModel: null, servedModel: null, location: null, revision: null, usageEdges: [], locationContext: null },
            evaluationDefinitionId: 'definition', outcome: 'unfavorable', conclusion: [{ id: 's1', text: quote, start: 0, end: quote.length }], complaint: null, returnedModel: null, reason: null,
          }] })
        }
        if (request.pathname.endsWith('/sentiment')) {
          reads.push(request)
          return jsonResponse({ ...sentimentDto(request.searchParams.get('queryClass')), ...aggregateSentiment(outcomes.map((outcome, index) => ({ assessmentId: `a${index}`, sourceSnapshotId: `s${index}`, outcome }))) })
        }
        if (!request.pathname.endsWith('/visibility-report')) return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Not in this test' } }, 404)
        const report = reportFixture()
        report.selection.run = { id: 'run-older', explicit: false }
        return jsonResponse(report)
      }))
      const client = createQueryClient()
      onTestFinished(() => client.clear())
      render(<QueryClientProvider client={client}><SentimentScopeProvider waitForResolvedRun projectName="demo" selection={{ mode: 'advanced', scope: 'project', queryClass: 'non-brand' }}>
        <VisibilityOverview projectName="demo" selection={{ measurementScope: 'project', queryClass: 'non-brand' }} onSelectionChange={() => {}} />
      </SentimentScopeProvider></QueryClientProvider>)
      expect((await screen.findByLabelText('Branded favorable share')).textContent).toBe('90.0%')
      // The figure stands beside non-brand ones, so it names its own queries.
      expect(screen.getByText('9 of 10 ratings, branded queries')).toBeTruthy()
      const criticism = within(await screen.findByRole('table', { name: 'Unfavorable and mixed answers to branded queries' }))
      expect(criticism.getByText('Slow replies: some customers wait a week.')).toBeTruthy()
      expect(criticism.getByText('Unfavorable')).toBeTruthy()
      expect(new Set(reads.map(request => request.searchParams.get('runId')))).toEqual(new Set(['run-older']))
      expect(reads.find(request => request.pathname.endsWith('/evidence'))!.searchParams.getAll('outcome').join()).toBe('mixed,unfavorable')
    })
  })

  it.each(['simple', 'advanced'] as const)('shares identical query context once and distinguishes a negative answer from missing evidence in %s reports', mode => {
    const report = reportFixture()
    report.selection.mode = mode
    const first = { ...report.populations[0]!.queries.items[0]!, answerCount: 1, targetKeys: ['p1', 'p2'], model: 'gemini-test', mentionCoverage: { numerator: 0, denominator: 1, rate: 0 }, citationCoverage: { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' as const } }
    report.populations[0]!.queries.items = [first, { ...first, provider: 'openai', model: 'gpt-test', targetKeys: ['p2', 'p1'], mentionCoverage: { numerator: 1, denominator: 1, rate: 1 }, citationCoverage: { numerator: 0, denominator: 1, rate: 0 } }]
    report.scopeOptions.push({ id: 'p1', label: 'Park House', kind: 'property', targetCount: 1 }, { id: 'p2', label: 'Lake House', kind: 'property', targetCount: 1 })
    const select = vi.fn()
    render(<VisibilityReportView report={report} onSelectionChange={select} />)
    const table = screen.getByRole('table', { name: 'Non-brand queries engine results' })
    expect(within(table).getAllByText('apartments near transit')).toHaveLength(1)
    expect(within(table).getAllByText('No location requested')).toHaveLength(1)
    expect(within(table).getAllByText('No')).toHaveLength(2)
    expect(within(table).getByText('Yes')).toBeTruthy()
    expect(within(table).getByText('Not measured')).toBeTruthy()
    expect(within(table).queryByText('0%')).toBeNull()
    expect(within(table).getByRole('button', { name: /The saved evidence is incomplete/ })).toBeTruthy()
    if (mode === 'advanced') {
      expect(within(table).getAllByText('2 properties')).toHaveLength(1)
      expect(within(table).getByText('Park House')).toBeTruthy()
      expect(within(table).getByText('Lake House')).toBeTruthy()
    } else expect(within(table).queryByText('2 properties')).toBeNull()
    fireEvent.click(within(table).getByRole('button', { name: 'View answers for apartments near transit · OpenAI' }))
    expect(JSON.parse(select.mock.lastCall![0].measurementAnswer)).toMatchObject({ queryKey: 'query-context', provider: 'openai', model: 'gpt-test', location: null, runId: 'run-2', revision: 2 })
  })

  it('resolves an all-class response to historical non-brand data before current branded data, then to branded when non-brand has no history', () => {
    const historicalNonBrand = legacyReportFixture()
    historicalNonBrand.selection.queryClass = 'all'
    historicalNonBrand.populations[1]!.trend[0] = { ...historicalNonBrand.populations[2]!.trend[0]!, queryCount: 1 }
    historicalNonBrand.populations[2]!.summary = { ...historicalNonBrand.populations[2]!.summary, queryCount: 0, answerCount: 0 }
    render(<VisibilityReportView report={historicalNonBrand} onSelectionChange={() => {}} />)
    expect(screen.getByRole('region', { name: 'Non-brand queries' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Branded queries' })).toBeNull()
    cleanup()

    const brandedOnly = legacyReportFixture()
    brandedOnly.selection.queryClass = 'all'
    brandedOnly.populations[0]!.summary = brandedOnly.populations[2]!.summary
    brandedOnly.populations[0]!.queries = brandedOnly.populations[2]!.queries
    brandedOnly.populations[1]!.summary = { ...brandedOnly.populations[1]!.summary, queryCount: 0, answerCount: 0 }
    brandedOnly.populations[1]!.trend = []
    brandedOnly.populations[2]!.summary = { ...brandedOnly.populations[2]!.summary, queryCount: 0, answerCount: 0 }
    brandedOnly.populations[2]!.trend = []
    render(<VisibilityReportView report={brandedOnly} onSelectionChange={() => {}} />)
    expect(screen.getByRole('region', { name: 'Branded queries' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Non-brand queries' })).toBeNull()
  })

  it('keeps a branded answer deep link in its branded population when the aggregate selection is all', async () => {
    enableEmbedOverview()
    const report = reportWithAnswer('branded-query', 'Saved branded answer.')
    report.selection.queryClass = 'all'
    report.populations[0]!.queryClass = 'branded'
    const requests: URL[] = []
    onTestFinished(mockFetch(url => {
      requests.push(new URL(url))
      return jsonResponse(report)
    }))
    const answer = { queryKey: 'branded-query', queryClass: 'branded' as const, provider: 'gemini', model: null, location: null, runId: 'run-2', revision: 2 }
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={queryClient}><VisibilityOverview projectName="demo" selection={parseVisibilitySelection({ queryClass: 'all', measurementQueryKey: answer.queryKey, measurementAnswer: JSON.stringify(answer) })} onSelectionChange={() => {}} /></QueryClientProvider>)
    expect(await screen.findByText('Saved branded answer.')).toBeTruthy()
    expect(queryTypes().getByRole('radio', { checked: true }).textContent).toBe('Branded')
    expect(screen.getByRole('region', { name: 'Branded queries' })).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Non-brand queries' })).toBeNull()
    expect(requests.find(request => request.searchParams.has('queryKey'))?.searchParams.get('queryClass')).toBe('branded')
  })

  it('uses the resolved non-brand population for an all-class report response', () => {
    const report = reportFixture()
    report.selection.queryClass = 'all'
    report.populations = ['branded', 'non-brand', 'unknown'].map(queryClass => ({ ...report.populations[0]!, queryClass: queryClass as 'branded' | 'non-brand' | 'unknown' }))
    const html = renderToStaticMarkup(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    expect(html).not.toContain('Branded queries')
    expect(html).toContain('Non-brand queries')
    expect(html).not.toContain('Unclassified queries')
    expect(html).not.toContain('Search scopes')
    expect(html).not.toContain('Pooled')
  })

  it('opens answers with measurement-only navigation keys', () => {
    const select = vi.fn()
    render(<VisibilityReportView report={reportFixture()} onSelectionChange={select} />)
    fireEvent.click(screen.getByRole('button', { name: /View answers for apartments near transit/ }))
    expect(select).toHaveBeenCalledTimes(1)
    const answerPatch = select.mock.lastCall?.[0]
    expect(answerPatch).toMatchObject({ measurementQueryKey: 'query-context' })
    expect(answerPatch).not.toHaveProperty('queryClass')
    expect(answerPatch).not.toHaveProperty('measurementProvider')
    expect(answerPatch).not.toHaveProperty('measurementModel')
    expect(answerPatch).not.toHaveProperty('measurementLocation')
    expect(answerPatch).not.toHaveProperty('runId')
  })

  it('makes legacy classification visible and gives access to the stored query rows', () => {
    const report = reportFixture()
    report.selection.mode = 'simple'
    report.selection.provenance = { kind: 'legacy-simple', definitionRevision: null }
    const select = vi.fn()
    render(<VisibilityReportView report={report} onSelectionChange={select} />)
    expect(screen.getByText("These saved results aren't separated by query type.")).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'View all saved results' }))
    expect(select).toHaveBeenCalledWith({ queryClass: 'all', measurementQueryKey: undefined })
  })

  it('keeps observed competitor names separate from unavailable historical rates', () => {
    const report = reportFixture()
    report.populations[0]!.competitorAvailability = { state: 'unavailable', reason: 'frozen-competitor-identity-missing' }
    report.populations[0]!.observedCompetitors = [{ name: 'Eastbank Homes', answerCount: 2 }]
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    expect(screen.getByText('Competitor rates unavailable for this historical definition.')).toBeTruthy()
    expect(screen.getByText('Eastbank Homes')).toBeTruthy()
    expect(screen.getByText('2 answers')).toBeTruthy()
    expect(screen.queryByText('No measured competitors in this selection.')).toBeNull()
  })

  it('keeps shared model ids provider-neutral and filters their choices by the selected engine', () => {
    const report = reportFixture()
    report.filterOptions = {
      ...report.filterOptions,
      providers: ['gemini', 'openai'],
      models: [
        { provider: 'gemini', model: 'shared-model' },
        { provider: 'openai', model: 'shared-model' },
        { provider: 'openai', model: 'openai-only' },
      ],
    }
    const select = vi.fn()
    const view = render(<VisibilityResultsToolbar report={report} selection={parseVisibilitySelection({ queryClass: 'non-brand' })} onSelectionChange={select} />)
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }))

    const modelChoices = () => [...(screen.getByLabelText('AI model') as HTMLSelectElement).options]
      .map(option => ({ value: option.value, label: option.text }))
    expect(modelChoices()).toEqual([
      { value: '', label: 'All models' },
      { value: 'shared-model', label: 'shared-model' },
      { value: 'openai-only', label: 'openai-only' },
    ])
    expect(screen.queryByRole('option', { name: /gemini.*shared-model|openai.*shared-model/i })).toBeNull()

    fireEvent.change(screen.getByLabelText('AI model'), { target: { value: 'shared-model' } })
    expect(select).toHaveBeenLastCalledWith({ measurementModel: 'shared-model', measurementQueryKey: undefined })

    // Choices follow the engine in the URL, not the displayed report's echo.
    view.rerender(<VisibilityResultsToolbar report={report} selection={parseVisibilitySelection({ queryClass: 'non-brand', measurementProvider: 'gemini' })} onSelectionChange={select} />)
    expect(report.selection.provider).toBeNull()
    expect(modelChoices()).toEqual([
      { value: '', label: 'All models' },
      { value: 'shared-model', label: 'shared-model' },
    ])
  })

  it('states the answers whose sources could not be checked under each Cited query and competitor result, never under Mentioned', () => {
    const report = reportFixture()
    const population = report.populations[0]!
    // Three saved answers, one with incomplete source capture: Cited reads 1 of the 2 checked.
    population.queries.items[0] = { ...population.queries.items[0]!, answerCount: 3, mentionCoverage: { numerator: 1, denominator: 3, rate: 1 / 3 }, citationCoverage: { numerator: 1, denominator: 2, rate: 0.5, unchecked: 1 } }
    population.competitors = [{ domain: 'rival.example', answerCount: 3, mentionCoverage: { numerator: 2, denominator: 3, rate: 2 / 3 }, citationCoverage: { numerator: 0, denominator: 2, rate: 0, unchecked: 1 } }]
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    const flag = '1 unchecked. 1 of 3 answers had sources that could not be checked, so this rate leaves it out.'

    const engine = within(screen.getByRole('table', { name: 'Non-brand queries engine results' })).getByRole('button', { name: 'View answers for apartments near transit · Gemini' }).closest('tr')!
    const [, mentioned, cited] = [...engine.querySelectorAll('td')]
    expect(mentioned!.textContent).toBe('Mentioned33.3%1 of 3')
    expect(cited!.textContent).toBe('Cited50.0%1 of 21 unchecked')
    expect(within(cited!).getByRole('button', { name: flag })).toBeTruthy()

    const competitors = screen.getByRole('region', { name: 'Non-brand queries competitors' })
    expect(within(competitors).getByText('1 measured')).toBeTruthy()
    const rival = within(competitors).getByRole('rowheader', { name: 'rival.example' }).closest('tr')!
    const [competitorMentioned, competitorCited] = within(rival).getAllByRole('cell')
    expect(competitorMentioned!.textContent).toBe('66.7%2 of 3')
    expect(competitorCited!.textContent).toBe('0%0 of 21 unchecked')
    const widths = within(rival).getAllByRole('cell').map(cell =>
      parseFloat(cell.querySelector<HTMLElement>('.report-rate-bar-fill')?.style.width ?? ''))
    expect(widths[0]).toBeCloseTo(66.6667, 3)
    expect(widths[1]).toBe(0)
    expect(within(competitorCited!).getByRole('button', { name: flag })).toBeTruthy()
  })

  it('shows what a partly saved answer cited on its engine row and explains why it is out of Cited', () => {
    const report = reportFixture()
    const population = report.populations[0]!
    report.scopeOptions.push({ id: 'p1', label: 'Park House', kind: 'property', targetCount: 1 }, { id: 'p2', label: 'Lake House', kind: 'property', targetCount: 1 })
    const unavailable = { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' as const }
    const base = { ...population.queries.items[0]!, answerCount: 1, mentionCoverage: { numerator: 1, denominator: 1, rate: 1 } }
    population.queries.items = [
      // One answer, sources partly saved, and the saved link cites Park House.
      { ...base, provider: 'gemini', targetKeys: ['p1', 'p2'], citationCoverage: unavailable, uncheckedSources: { answers: 1, citedAnswers: 1, citedTargetKeys: ['p1'] } },
      // One answer, sources partly saved, nothing for Lake House among the saved links.
      { ...base, provider: 'openai', targetKeys: ['p2'], citationCoverage: unavailable, uncheckedSources: { answers: 1, citedAnswers: 0, citedTargetKeys: [] } },
      // Three answers, one partly saved: the rate's own line counts it, so it is not repeated.
      { ...base, provider: 'claude', answerCount: 3, targetKeys: ['p1'], citationCoverage: { numerator: 1, denominator: 2, rate: 0.5, unchecked: 1 }, uncheckedSources: { answers: 1, citedAnswers: 1, citedTargetKeys: ['p1'] } },
    ]
    population.summary = { ...population.summary, notMeasuredUnchecked: 2 }
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)

    const table = screen.getByRole('table', { name: 'Non-brand queries engine results' })
    const cited = (engineLabel: string) => [...within(table).getByRole('button', { name: `View answers for apartments near transit · ${engineLabel}` }).closest('tr')!.querySelectorAll('td')][2]!
    expect(cited('Gemini').textContent).toBe(`CitedNot measured${UNCHECKED_SOURCES_COPY.partlySaved(1)}Saved links cite Park House`)
    expect(cited('OpenAI').textContent).toBe(`CitedNot measured${UNCHECKED_SOURCES_COPY.partlySaved(1)}No saved link cites Lake House`)
    expect(cited('Claude').textContent).toBe('Cited50.0%1 of 21 uncheckedSaved links cite Park House')
    // "Unchecked" is explained in plain words instead of the missing-evidence note.
    for (const provider of ['Gemini', 'OpenAI', 'Claude']) {
      expect(within(cited(provider)).getByRole('button', { name: UNCHECKED_SOURCES_COPY.help })).toBeTruthy()
      expect(within(cited(provider)).queryByRole('button', { name: /The saved evidence is incomplete/ })).toBeNull()
    }

    // Property outcomes says why two of its properties read not measured.
    const outcomes = screen.getByRole('group', { name: 'Non-brand queries property outcomes' })
    expect(within(outcomes).getByText(UNCHECKED_SOURCES_COPY.outcomes(2))).toBeTruthy()
    expect(UNCHECKED_SOURCES_COPY.outcomes(2)).toBe("2 not measured only because an answer's sources were partly saved. Query results shows which answer.")
  })

  it('keeps the missing-evidence note on a row with no partly saved answer, and adds no outcome line', () => {
    const report = reportFixture()
    const population = report.populations[0]!
    population.queries.items[0] = { ...population.queries.items[0]!, answerCount: 1, citationCoverage: { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' } }
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    const table = screen.getByRole('table', { name: 'Non-brand queries engine results' })
    expect(within(table).getByRole('button', { name: /The saved evidence is incomplete/ })).toBeTruthy()
    expect(within(table).queryByText(UNCHECKED_SOURCES_COPY.partlySaved(1))).toBeNull()
    expect(screen.queryByText(/only because an answer's sources were partly saved/)).toBeNull()
  })

  it('explains in a trend tooltip that Cited counts only checked answers when a plotted point left some out, and only then', () => {
    const report = reportFixture()
    const population = report.populations[0]!
    const point = (index: number, citationCoverage: typeof population.summary.citationCoverage) => ({
      runId: `run-${index}`, createdAt: `2026-09-0${index + 1}T10:00:00Z`, revision: 1,
      provenance: report.selection.provenance, queryCount: 1, answerCount: 3,
      mentionCoverage: population.summary.mentionCoverage, citationCoverage,
      continuity: { state: index === 0 ? 'first' as const : 'comparable' as const, comparedRunId: index === 0 ? null : 'run-0' },
    })
    population.trend = [point(0, { numerator: 1, denominator: 3, rate: 1 / 3 }), point(1, { numerator: 1, denominator: 2, rate: 0.5, unchecked: 1 })]
    const view = render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    expect(REPORT_TREND_UNCHECKED_NOTE).toBe('Cited counts only answers whose sources could be checked.')
    expect(screen.getByRole('button', { name: new RegExp(REPORT_TREND_UNCHECKED_NOTE) })).toBeTruthy()
    view.unmount()
    population.trend = [point(0, { numerator: 1, denominator: 3, rate: 1 / 3 }), point(1, { numerator: 2, denominator: 3, rate: 2 / 3 })]
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    expect(screen.queryByRole('button', { name: new RegExp(REPORT_TREND_UNCHECKED_NOTE) })).toBeNull()
  })

  it.each(['definition-changed', 'model-changed', 'legacy-unknown'] as const)('explains %s trend gaps beside the chart', state => {
    const report = reportFixture()
    const population = report.populations[0]!
    population.trend = ['first', state].map((continuity, index) => ({
      runId: `run-${index}`, createdAt: `2026-09-0${index + 1}T10:00:00Z`, revision: index + 1,
      provenance: report.selection.provenance, queryCount: 1, answerCount: 3,
      mentionCoverage: population.summary.mentionCoverage,
      citationCoverage: { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' },
      continuity: { state: continuity as typeof state | 'first', comparedRunId: index === 0 ? null : 'run-0' },
    }))
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    const chart = screen.getByRole('img', { name: /mention and citation trend/ })
    const explanation = document.getElementById(chart.getAttribute('aria-describedby')!)!
    expect(explanation.textContent).toContain(state === 'definition-changed' ? 'changes to what was measured' : state === 'model-changed' ? 'engines or models changed or could not be verified' : 'Older runs lack')
    if (state === 'model-changed') {
      expect(screen.getByText('Setup changes').closest('summary')!.textContent).toContain('Engines or models changed or could not be verified.')
    }
    expect(explanation.textContent).toContain('Missing citation results mean the saved evidence is incomplete.')
    expect(screen.getByRole('button', { name: /Missing citation results mean the saved evidence is incomplete\./ })).toBeTruthy()
    expect(explanation.closest('details')).toBeNull()
  })

  it.each(['property', 'market'])('compares only the scoped adjacent checks for a %s and rejects mismatched market or revision', async kind => {
    const report = reportFixture()
    report.selection.scope = { kind: 'property', id: 'p1', label: 'North Tower', targetCount: 1 }
    report.selection.market = { kind: 'market', id: 'ny', label: 'New York', targetCount: 1 }
    report.scopeOptions.push(report.selection.scope, report.selection.market)
    if (kind === 'market') report.selection.scope = report.selection.market
    report.selection.run.id = 'run-1'
    const population = report.populations[0]!
    population.trend = ['first', 'model-changed', 'comparable'].map((state, i) => ({
      runId: `run-${i}`, createdAt: `2026-09-0${i + 1}T12:00:00Z`, revision: 2,
      provenance: report.selection.provenance, queryCount: 3, answerCount: 3,
      mentionCoverage: population.summary.mentionCoverage, citationCoverage: population.summary.citationCoverage,
      continuity: { state: state as 'first' | 'model-changed' | 'comparable', comparedRunId: i ? `run-${i - 1}` : null },
    }))
    const requests: URL[] = []
    onTestFinished(mockFetch(url => {
      const request = new URL(url)
      requests.push(request)
      const params = request.searchParams
      const runId = params.get('runId') ?? request.pathname.split('/').at(-1)!
      const before = runId === 'run-0'
      const model = before ? 'gemini-2.0-flash' : 'gemini-2.5-flash'
      const answerText = before ? 'North Tower is two blocks from the station.' : 'West Tower has the nearest station.'
      if (request.pathname.endsWith('/' + runId)) return jsonResponse({
        id: runId, projectId: 'portfolio-id', snapshots: [{ id: runId + '-transit', runId, provider: 'gemini', answerText }],
      })
      const key = params.get('queryKey')
      const rows = ['transit', 'parks', 'cafes'].filter(id => !key || id === key).map(id => ({
        ...population.queries.items[0]!, queryKey: id, queryId: id, query: `apartments near ${id}`, model, answerCount: 1,
        sourceSnapshotIds: [runId + '-' + id], marketKeys: key === 'parks' && before ? ['other'] : ['ny'],
      }))
      const evidence = key ? rows.map(row => ({
        answerId: row.sourceSnapshotIds[0], runId, queryKey: key, query: row.query, provider: row.provider, model, location: null,
        targetKeys: row.targetKeys, mentioned: before, cited: !before, answerText, sources: [`https://example.org/${runId}`],
        createdAt: population.trend[before ? 0 : 1]!.createdAt, observedCompetitors: [],
      })) : []
      return jsonResponse({
        ...report, selection: { ...report.selection, run: { id: runId, explicit: true },
          measurement: { ...report.selection.measurement, measuredRevision: key === 'cafes' && before ? 1 : 2 } },
        populations: [{ ...population, queries: { items: rows, nextCursor: null, total: rows.length },
          evidence: { items: evidence, nextCursor: null, total: evidence.length } }],
      })
    }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    onTestFinished(() => client.clear())
    render(<QueryClientProvider client={client}><VisibilityReportView projectName="portfolio" projectId="portfolio-id" report={report} onSelectionChange={() => {}} /></QueryClientProvider>)
    const trigger = await screen.findByRole('button', { name: /Gemini 2.0 Flash → Gemini 2.5 Flash.*Compare answers/ })
    expect(requests.map(request => request.searchParams.get('runId')).sort()).toEqual(['run-0', 'run-1'])
    expect(requests.some(request => request.searchParams.has('queryKey'))).toBe(false)
    fireEvent.click(trigger)
    const panel = within(await screen.findByRole('dialog', { name: 'Setup changes' }))
    expect(await panel.findByText('North Tower is two blocks from the station.')).toBeTruthy()
    expect(await panel.findByText('West Tower has the nearest station.')).toBeTruthy()
    const [before, after] = panel.getAllByRole('article')
    expect(before!.textContent).toContain('Not cited')
    expect(after!.textContent).toContain('Not mentioned')
    expect(before!.querySelector('a')!.href).toBe('https://example.org/run-0')
    expect(after!.querySelector('a')!.href).toBe('https://example.org/run-1')
    const picker = panel.getByRole('combobox', { name: 'Query and engine' })
    for (const fixture of ['parks', 'cafes']) {
      const option = within(picker).getByRole('option', { name: new RegExp(fixture) }) as HTMLOptionElement
      fireEvent.change(picker, { target: { value: option.value } })
      expect(await panel.findByText('No matching saved answers for this query and scope.')).toBeTruthy()
      expect(panel.queryByRole('article')).toBeNull()
    }
    const reportReads = requests.filter(request => request.pathname.endsWith('/visibility-report'))
    expect(reportReads).toHaveLength(8)
    for (const request of reportReads) {
      expect(Object.fromEntries(request.searchParams)).toMatchObject({
        scope: kind, scopeKey: kind === 'market' ? 'ny' : 'p1', queryClass: 'non-brand', revision: '2',
      })
      expect(request.searchParams.get('marketKey')).toBe(kind === 'market' ? null : 'ny')
    }
    fireEvent.click(panel.getByRole('button', { name: /View query results/ }))
    const summary = screen.getByText('Query results', { selector: 'span' }).closest('summary')!
    await waitFor(() => expect(document.activeElement).toBe(summary))
    expect(summary.closest('details')!.open).toBe(true)
  })

  it('uses plain labels for saved-result filters without changing the selection contract', () => {
    const report = reportFixture()
    report.populations[0]!.trend = ['run-1', 'run-2'].map((runId, index) => ({
      runId, createdAt: `2026-09-0${index + 1}T10:00:00Z`, revision: 2,
      provenance: report.selection.provenance, queryCount: 1, answerCount: 3,
      mentionCoverage: report.populations[0]!.summary.mentionCoverage,
      citationCoverage: report.populations[0]!.summary.citationCoverage,
      continuity: { state: 'first', comparedRunId: null },
    }))
    const select = vi.fn()
    render(<VisibilityResultsToolbar report={report} selection={parseVisibilitySelection({ queryClass: 'non-brand' })} onSelectionChange={select} />)
    const disclosure = screen.getByRole('button', { name: 'Filters' })
    expect(disclosure.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(disclosure)
    expect(disclosure.getAttribute('aria-expanded')).toBe('true')
    expect(screen.queryByText('Measured run')).toBeNull()
    expect(screen.queryByText('All observed models')).toBeNull()
    expect(screen.getByRole('button', { name: 'Choose a saved AI Visibility check to view its results. No new check starts.' })).toBeTruthy()

    fireEvent.change(screen.getByLabelText('Start date (UTC)'), { target: { value: '2026-09-01' } })
    expect(select).toHaveBeenLastCalledWith({ measurementFrom: '2026-09-01T00:00:00.000Z' })
    fireEvent.change(screen.getByLabelText('End date (UTC)'), { target: { value: '2026-09-02' } })
    expect(select).toHaveBeenLastCalledWith({ measurementTo: '2026-09-02T23:59:59.999Z' })

    const results = screen.getByRole('combobox', { name: 'Results from' }) as HTMLSelectElement
    expect(results.options[0]!.text).toBe('Latest saved check')
    expect([...results.options].map(option => option.value)).toEqual(['', 'run-2', 'run-1'])
    fireEvent.change(results, { target: { value: 'run-1' } })
    expect(select).toHaveBeenLastCalledWith({ measurementRunId: 'run-1', measurementQueryKey: undefined })
    fireEvent.change(results, { target: { value: '' } })
    expect(select).toHaveBeenLastCalledWith({ measurementRunId: undefined, measurementQueryKey: undefined })
    expect(select.mock.calls.every(([patch]) => !('runId' in patch))).toBe(true)
  })

  it('reopens closed query results and moves keyboard focus to a linked answer', () => {
    const report = reportWithAnswer('query-context', 'Saved Gemini answer.')
    const view = render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    const results = screen.getByRole('group', { name: 'Non-brand queries query results' })
    const summary = results.querySelector('summary')!
    fireEvent.click(summary)
    summary.focus()
    expect(results).toHaveProperty('open', false)
    view.rerender(<VisibilityReportView report={report} queryKey="query-context" onSelectionChange={() => {}} />)
    expect(results).toHaveProperty('open', true)
    const answers = within(results).getByRole('region', { name: 'Measured answers' })
    expect(document.activeElement).toBe(answers)
    expect(within(answers).getByText('Saved Gemini answer.')).toBeTruthy()
  })

  it('shows the hosted service on the saved answer and returns focus to its engine button', () => {
    const report = reportWithAnswer('query-context', 'Saved Gemini answer.')
    const population = report.populations[0]!
    const secondEngine = { ...population.queries.items[0]!, provider: 'cloro:chatgpt' }
    population.queries.items.push(secondEngine)
    population.queries.total = 2
    population.evidence.items.push({
      ...population.evidence.items[0]!, answerId: 'answer-hosted', provider: secondEngine.provider,
      answerText: 'Saved ChatGPT answer.',
    })
    population.evidence.total = 2
    function Harness() {
      const [search, setSearch] = useState<Record<string, unknown>>({ queryClass: 'non-brand' })
      const selection = parseVisibilitySelection(search)
      return <VisibilityReportView report={report} queryKey={selection.queryKey} answerSelection={selection.answer}
        onSelectionChange={patch => setSearch(previous => patchVisibilitySelection(previous, patch))} />
    }
    render(<Harness />)
    const trigger = screen.getByRole('button', { name: 'View answers for apartments near transit · ChatGPT via Cloro' })
    trigger.focus()
    fireEvent.click(trigger)

    const answers = screen.getByRole('region', { name: VISIBILITY_ANSWERS_LABEL })
    expect(document.activeElement).toBe(answers)
    expect(answers.textContent).toContain('ChatGPT via Cloro')
    expect(trigger.closest('tr')?.getAttribute('aria-current')).toBe('true')
    expect(within(answers).getByText('Saved ChatGPT answer.')).toBeTruthy()
    expect(within(answers).queryByText('Saved Gemini answer.')).toBeNull()
    fireEvent.click(within(answers).getByRole('button', { name: VISIBILITY_CLOSE_ANSWERS_LABEL }))

    expect(screen.queryByRole('region', { name: VISIBILITY_ANSWERS_LABEL })).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('opens the matching query class for an all-class answer deep link', () => {
    const report = reportWithAnswer('query-context', 'Saved non-brand answer.')
    const population = report.populations[0]!
    report.selection.queryClass = 'all'
    report.populations = ['branded', 'non-brand', 'unknown'].map(queryClass => queryClass === 'non-brand' ? population : {
      ...population, queryClass: queryClass as 'branded' | 'unknown',
      queries: { items: [], total: 0, nextCursor: null },
      evidence: { items: [], total: 0, nextCursor: null },
    })
    const view = render(<VisibilityReportView report={report} queryKey="query-context" onSelectionChange={() => {}} />)
    const disclosures = [...view.container.querySelectorAll<HTMLDetailsElement>('details[data-query-results]')]
    expect(disclosures.map(details => [details.dataset.queryResults, details.open])).toEqual([
      ['non-brand', true],
    ])
    expect(screen.getAllByRole('region', { name: 'Measured answers' })).toHaveLength(1)
    expect(document.activeElement?.textContent).toContain('Saved non-brand answer.')
  })

  it('does not steal search focus when saved answer detail reloads', () => {
    const report = reportWithAnswer('query-context', 'Saved answer.')
    const view = render(<VisibilityReportView report={report} queryKey="query-context" onSelectionChange={() => {}} onSearch={() => {}} />)
    const searchInput = screen.getByRole('searchbox', { name: 'Search Non-brand queries' })
    searchInput.focus()
    view.rerender(<VisibilityReportView report={report} isRefreshing onSelectionChange={() => {}} onSearch={() => {}} search="transit" />)
    view.rerender(<VisibilityReportView report={structuredClone(report)} queryKey="query-context" onSelectionChange={() => {}} onSearch={() => {}} search="transit" />)
    expect(document.activeElement).toBe(searchInput)
  })

  it('starts with a query count and lets the reader open and revisit results without changing the report', () => {
    const report = reportFixture()
    report.populations[0]!.queries.total = 12
    const select = vi.fn()
    render(<VisibilityReportView report={report} onSelectionChange={select} />)
    const summary = screen.getByText('Query results', { selector: 'span' }).closest('summary')!
    expect(summary.textContent).toContain('1 query')
    expect(summary.textContent).toContain('12 results')
    expect(summary.textContent).toContain('Whole site')
    // Native details clipping is absent in jsdom, so check the open state too.
    const results = summary.closest('details')!
    expect(results.open).toBe(true)
    const trigger = within(results).getByRole('button', { name: /View answers for/ })
    fireEvent.click(summary)
    expect(results.open).toBe(false)
    expect(screen.getByText('1 measured query · 3 answers')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Metro Alpha' })).toBeTruthy()
    fireEvent.click(summary)
    expect(results.open).toBe(true)
    expect(within(results).getByRole('button', { name: /View answers for/ })).toBe(trigger)
    expect(select).not.toHaveBeenCalled()
  })

  it('shows the measured properties instead of implying each result covers the whole site', () => {
    const report = reportFixture()
    report.scopeOptions.push(
      { id: 'p1', label: 'Harbor House', kind: 'property', targetCount: 1 },
      { id: 'p2', label: 'Lake House', kind: 'property', targetCount: 1 },
    )
    report.populations[0]!.queries.items[0]!.targetKeys = ['p1', 'p2']
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    expect(screen.getByRole('table', { name: 'Non-brand queries engine results' }).querySelector('[data-query-key="query-context"]')?.textContent).toContain('2 properties')
    const targets = screen.getByText('2 properties', { selector: 'summary' })
    expect(targets.closest('details')!.open).toBe(false)
    fireEvent.click(targets)
    expect(targets.closest('details')!.textContent).toContain('Harbor House')
    expect(targets.closest('details')!.textContent).toContain('Lake House')
  })

  it('keeps query management in the results toolbar without an agent copy action', async () => {
    enableEmbedOverview()
    onTestFinished(mockFetch(() => jsonResponse(reportFixture())))
    const manageQueries = vi.fn()
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const { container } = render(<QueryClientProvider client={queryClient}><VisibilityOverview projectName="demo" selection={{ measurementScope: 'project', queryClass: 'non-brand' }} onSelectionChange={() => {}} onManageQueries={manageQueries} /></QueryClientProvider>)
    const results = await screen.findByRole('region', { name: 'AI visibility results' })
    const toolbar = container.querySelector<HTMLElement>('.visibility-results-toolbar')!
    expect(screen.queryByRole('button', { name: 'Copy for agent' })).toBeNull()
    expect(within(results).queryByRole('button', { name: 'Manage queries' })).toBeNull()
    fireEvent.click(within(toolbar).getByRole('button', { name: 'Manage queries' }))
    expect(manageQueries).toHaveBeenCalledOnce()
    expect(within(results).getByText('Query results', { selector: 'span' }).closest('details')!.open).toBe(true)
  })

  it('only pairs a saved check with its published competitor set', async () => {
    const report = reportFixture()
    const selection = report.selection
    selection.measurement = { ...selection.measurement, activeRevision: 2, awaitingSweep: false, pendingAssignmentCount: 0 }
    const population = report.populations[0]!
    population.competitors = [{ domain: 'other.example', answerCount: 3, mentionCoverage: { numerator: 3, denominator: 3, rate: 1 }, citationCoverage: population.summary.citationCoverage }]
    population.breakdown.providers = [{ provider: 'gemini', queryCount: 1, answerCount: 3,
      mentionCoverage: { numerator: 1, denominator: 3, rate: 1 / 3 }, citationCoverage: population.summary.citationCoverage }]
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    let activeRevision = 2
    let pending: string[] = []
    let domain = 'other.example'
    onTestFinished(mockFetch(url => {
      const params = new URL(url, 'http://localhost').searchParams
      if (params.get('runId') !== 'run-2' || params.get('scope') !== 'all-markets' || params.get('queryClass') !== 'non-brand') return jsonResponse({}, 400)
      return jsonResponse({
        availability: 'measured', basis: 'tracked', runIds: ['run-2'],
        filters: { runId: 'run-2', scope: 'all-markets', queryClass: 'non-brand' },
        marketState: { activeRevision, draft: { etag: 'plan', pendingCompetitorDomains: pending } },
        project: { domain: 'metro.example', label: 'Metro', answeredResults: 3, mentionCount: 1, shareOfVoice: 25 },
        pinned: [{ domain, label: 'Other', answeredResults: 3, mentionCount: 3, shareOfVoice: 75 }],
        evidence: { answeredResults: 3, mentionCredits: 4 },
      })
    }))
    const view = (value: VisibilityReportResponse) => <QueryClientProvider client={client}><VisibilityReportView projectName="demo" report={value} onSelectionChange={vi.fn()} /></QueryClientProvider>
    const { rerender } = render(view(report))
    const share = () => screen.queryByRole('heading', { name: 'Share of voice' })
    await waitFor(() => expect(share()).toBeTruthy())
    expect(screen.getByRole('button', { name: /Metro.*25\.0%/ })).toBeTruthy()
    // Same run, class and pins. This rival is eligible for only one of
    // the three answers, while the all-markets matcher counted all three.
    const scoped = structuredClone(report)
    const rival = scoped.populations[0]!.competitors[0]!
    rival.answerCount = 1
    rival.mentionCoverage = { numerator: 1, denominator: 1, rate: 1 }
    rerender(view(scoped))
    expect(share()).toBeNull()
    expect(screen.getByRole('heading', { name: 'By engine' })).toBeTruthy()
    // A whole-project match also need not name any assigned property.
    const differentIdentity = structuredClone(report)
    differentIdentity.populations[0]!.summary.mentionCoverage = { numerator: 0, denominator: 3, rate: 0 }
    rerender(view(differentIdentity))
    expect(share()).toBeNull()
    rerender(view(report))
    expect(share()).toBeTruthy()
    for (const reason of ['draft', 'other revision', 'other competitor']) {
      domain = reason === 'other competitor' ? 'new.example' : 'other.example'
      activeRevision = reason === 'other revision' ? 3 : 2
      pending = reason === 'draft' ? ['other.example'] : []
      await act(async () => { await client.invalidateQueries() })
      await waitFor(() => expect(Boolean(share()), reason).toBe(false))
      expect(screen.getByRole('heading', { name: 'By engine' })).toBeTruthy()
      expect(screen.getByText('No answers in this class')).toBeTruthy()
    }
  })

  it('keeps historical competitor availability visible when query results are collapsed', () => {
    const report = reportFixture()
    report.populations[0]!.competitorAvailability = { state: 'unavailable', reason: 'frozen-competitor-identity-missing' }
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    const results = screen.getByRole('group', { name: 'Non-brand queries query results' })
    fireEvent.click(results.querySelector('summary')!)
    expect(results).toHaveProperty('open', false)
    const competitors = screen.getByRole('region', { name: 'Non-brand queries competitors' })
    expect(within(competitors).getByRole('heading', { name: 'Competitors' }).closest('details')).toBeNull()
    expect(within(competitors).getByText('Not available')).toBeTruthy()
    expect(within(competitors).getByText('Competitor rates unavailable for this historical definition.').closest('details')).toBeNull()
  })

  it('never shows prior answers while only the selected query key changes', async () => {
    const oldReport = reportWithAnswer('query-old', 'Answer from the prior query.')
    const newReport = reportWithAnswer('query-new', 'Answer from the newly selected query.')
    const requestedQueryKeys: string[] = []
    let resolveNewReport: ((response: Response) => void) | undefined
    const restore = mockFetch(url => {
      const request = new URL(url)
      if (request.pathname !== '/api/v1/projects/demo/visibility-report') return jsonResponse({ code: 'NOT_FOUND' }, 404)
      const queryKey = request.searchParams.get('queryKey')
      requestedQueryKeys.push(queryKey ?? '')
      if (queryKey === 'query-old') return jsonResponse(oldReport)
      if (queryKey === 'query-new') return new Promise<Response>(resolve => { resolveNewReport = resolve })
      return jsonResponse(reportFixture())
    })
    onTestFinished(() => {
      resolveNewReport?.(jsonResponse(newReport))
      restore()
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const aggregateSelection = {
      measurementScope: 'project',
      queryClass: 'non-brand',
    } satisfies VisibilitySelectionState
    const onSelectionChange = vi.fn()
    const view = render(
      <QueryClientProvider client={queryClient}>
        <VisibilityWorkspace projectName="demo" selection={{ ...aggregateSelection, queryKey: 'query-old' }} onSelectionChange={onSelectionChange} />
      </QueryClientProvider>,
    )

    expect(await screen.findByText('Answer from the prior query.')).toBeTruthy()
    view.rerender(
      <QueryClientProvider client={queryClient}>
        <VisibilityWorkspace projectName="demo" selection={{ ...aggregateSelection, queryKey: 'query-new' }} onSelectionChange={onSelectionChange} />
      </QueryClientProvider>,
    )

    await waitFor(() => expect(requestedQueryKeys).toContain('query-new'))
    expect(screen.queryByText('Answer from the prior query.')).toBeNull()
    resolveNewReport?.(jsonResponse(newReport))
    expect(await screen.findByText('Answer from the newly selected query.')).toBeTruthy()
  })

  it.each([false, true])('preserves aggregate filters and the exact answer context on reload and close (filtered: %s)', async filtered => {
    enableEmbedOverview()
    const initialSearch: Record<string, unknown> = {
      queryClass: 'all', runId: 'drawer-run', evidenceId: 'drawer-evidence',
      ...(filtered ? {
        measurementScope: 'group', measurementScopeKey: 'metro-alpha',
        measurementModel: 'shared-model', measurementRevision: '2',
        measurementFrom: '2026-08-01T00:00:00.000Z', measurementTo: '2026-09-02T23:59:59.999Z',
        measurementRunId: 'run-2',
      } : {}),
    }
    const report = reportFixture()
    report.selection.queryClass = 'all'
    report.selection.model = filtered ? 'shared-model' : null
    report.selection.scope = filtered ? report.scopeOptions[1]! : report.scopeOptions[0]!
    report.selection.run.explicit = filtered
    report.filterOptions.providers = ['gemini', 'openai']
    report.filterOptions.models = [{ provider: 'gemini', model: 'shared-model' }, { provider: 'openai', model: 'shared-model' }]
    report.filterOptions.locations = [{ kind: 'exact', value: 'Detroit' }, { kind: 'none' }]
    const population = report.populations[0]!
    population.queries.items[0] = { ...population.queries.items[0]!, model: 'shared-model', location: 'Detroit' }
    population.queries.items.push({ ...population.queries.items[0]!, provider: 'openai', location: null })
    population.queries.total = 2
    report.populations = [
      { ...population, queryClass: 'branded', queries: { items: [], total: 0, nextCursor: null } },
      population,
      { ...population, queryClass: 'unknown', queries: { items: [], total: 0, nextCursor: null } },
    ]
    const detail = reportWithAnswer('query-context', 'Stored negative evidence for this exact context.')
    detail.selection = { ...detail.selection, scope: report.selection.scope, provider: 'gemini', model: 'shared-model', location: { kind: 'exact', value: 'Detroit' } }
    detail.populations[0]!.evidence.items[0] = {
      ...detail.populations[0]!.evidence.items[0]!, model: 'shared-model', location: 'Detroit', mentioned: false, cited: false,
      createdAt: filtered ? '2026-09-01T10:01:00Z' : '2026-09-02T10:00:00Z',
    }
    // This narrow response must never replace the aggregate rates or query rows.
    detail.populations[0]!.summary.mentionCoverage = { numerator: 0, denominator: 1, rate: 0 }
    const requests: URL[] = []
    const restore = mockFetch(url => {
      const request = new URL(url)
      requests.push(request)
      return jsonResponse(request.searchParams.has('queryKey') ? detail : report)
    })
    onTestFinished(restore)
    let currentSearch = initialSearch
    function Harness({ startingSearch }: { startingSearch: Record<string, unknown> }) {
      const [url, setUrl] = useState(startingSearch)
      currentSearch = url
      return <VisibilityOverview projectName="demo" selection={parseVisibilitySelection(url)} onSelectionChange={patch => setUrl(previous => patchVisibilitySelection(previous, patch))} />
    }
    const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    const view = render(<QueryClientProvider client={client()}><Harness startingSearch={initialSearch} /></QueryClientProvider>)
    fireEvent.click(await screen.findByRole('button', { name: /^Filters/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'View answers for apartments near transit · Gemini' }))
    expect((await screen.findByText('Stored negative evidence for this exact context.')).closest('article')?.textContent).toContain('Requested search location: Detroit')
    expect(screen.getByText('Not mentioned')).toBeTruthy()
    expect(screen.getByText('Not cited')).toBeTruthy()
    expect(queryTypes().getByRole('radio', { checked: true }).textContent).toBe('Non-brand')
    expect(screen.getByRole('combobox', { name: 'Answer engine' })).toHaveProperty('value', '')
    expect(screen.getByRole('combobox', { name: 'Requested search location' })).toHaveProperty('value', '')
    expect(screen.queryByText('0%')).toBeNull()
    expect(screen.getByRole('button', { name: 'View answers for apartments near transit · OpenAI' })).toBeTruthy()
    expect(currentSearch.queryClass).toBe('non-brand')
    for (const key of ['measurementScope', 'measurementScopeKey', 'measurementProvider', 'measurementModel', 'measurementLocation', 'measurementRevision', 'measurementFrom', 'measurementTo', 'measurementRunId', 'runId', 'evidenceId']) {
      expect(currentSearch[key]).toEqual(initialSearch[key])
    }
    const expectedDetailParams = {
      queryKey: 'query-context', queryClass: 'non-brand', provider: 'gemini', model: 'shared-model', location: 'Detroit', runId: 'run-2', revision: '2',
    }
    expect(Object.fromEntries(requests.find(request => request.searchParams.has('queryKey'))!.searchParams)).toMatchObject(expectedDetailParams)

    const bookmarkedSearch = { ...currentSearch }
    view.unmount()
    // A bookmark can pin an answer while the unfiltered overview advances to a newer check.
    if (!filtered) {
      report.selection.run.id = 'run-3'
      report.selection.measurement.completedAt = '2026-09-12T10:00:00Z'
    }
    render(<QueryClientProvider client={client()}><Harness startingSearch={bookmarkedSearch} /></QueryClientProvider>)
    expect(await screen.findByText('Stored negative evidence for this exact context.')).toBeTruthy()
    const answers = screen.getByRole('region', { name: VISIBILITY_ANSWERS_LABEL })
    const snapshotAt = detail.populations[0]!.evidence.items[0]!.createdAt
    expect(within(answers).getByText(formatObservedInstantLabel(observedInstant(snapshotAt)), { selector: 'time' }).getAttribute('datetime')).toBe(snapshotAt)
    const engine = screen.getByRole('button', { name: 'View answers for apartments near transit · Gemini' })
    expect(engine.closest('tr')?.getAttribute('aria-current')).toBe(filtered ? 'true' : null)
    const savedDate = formatObservedInstantLabel(observedInstant('2026-09-01T10:00:00Z'))
    expect(within(answers).getByText(/^Non-brand queries · /).textContent).toBe(`Non-brand queries · ${filtered ? 'Metro Alpha · Group' : 'Whole site'} · Gemini · shared-model · Requested search location: Detroit${filtered ? '' : ` · Checked ${savedDate}`}`)
    if (!filtered) expect(screen.getByText(formatObservedInstantLabel(observedInstant('2026-09-12T10:00:00Z')), { selector: 'time' })).toBeTruthy()
    const detailRequests = requests.filter(request => request.searchParams.has('queryKey'))
    expect(detailRequests).toHaveLength(2)
    expect(Object.fromEntries(detailRequests[1]!.searchParams)).toMatchObject(expectedDetailParams)
    fireEvent.click(screen.getByRole('button', { name: 'Close answers' }))
    expect(screen.queryByRole('region', { name: 'Measured answers' })).toBeNull()
    expect(queryTypes().getByRole('radio', { checked: true }).textContent).toBe('Non-brand')
    fireEvent.click(screen.getByRole('button', { name: /^Filters/ }))
    expect(screen.getByRole('combobox', { name: 'Answer engine' })).toHaveProperty('value', '')
    expect(screen.queryByText('0%')).toBeNull()
    expect(Object.fromEntries(Object.entries(currentSearch).filter(([, value]) => value !== undefined))).toEqual({ ...initialSearch, queryClass: 'non-brand' })
  })

  it('keeps an undisclosed-model drilldown exact while paging without paging the aggregate', async () => {
    const answer = { queryKey: 'query-context', queryClass: 'non-brand', provider: 'gemini', model: null, location: null, runId: 'run-2', revision: 2 }
    const firstPage = reportWithAnswer('query-context', 'Answer from a different disclosed model.')
    const evidence = firstPage.populations[0]!.evidence
    evidence.items = Array.from({ length: 50 }, (_, n) => ({ ...evidence.items[0]!, answerId: `disclosed-${n}`, model: 'disclosed-model' }))
    evidence.total = 51
    evidence.nextCursor = 'null-model-page-2'
    const secondPage = reportWithAnswer('query-context', 'Answer with no disclosed model or location.')
    secondPage.populations[0]!.evidence.total = 51
    const requests: URL[] = []
    const restore = mockFetch(url => {
      const request = new URL(url)
      requests.push(request)
      if (!request.searchParams.has('queryKey')) return jsonResponse(reportFixture())
      return jsonResponse(request.searchParams.has('cursor') ? secondPage : firstPage)
    })
    onTestFinished(restore)
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    render(<QueryClientProvider client={queryClient}><VisibilityWorkspace projectName="demo" selection={parseVisibilitySelection({ measurementQueryKey: 'query-context', measurementAnswer: JSON.stringify(answer) })} onSelectionChange={() => {}} /></QueryClientProvider>)
    expect(await screen.findByText('No matching answers on this page. Continue to the next answers.')).toBeTruthy()
    expect(within(screen.getByRole('region', { name: VISIBILITY_ANSWERS_LABEL })).getByText(/^Non-brand queries · /).textContent).toContain('Gemini · Model not recorded · No location requested')
    expect(screen.queryByText('Answer from a different disclosed model.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Next answers' }))
    expect((await screen.findByText('Answer with no disclosed model or location.')).closest('article')?.textContent).toContain('No location requested')
    expect(screen.getByRole('button', { name: 'View answers for apartments near transit · Gemini' })).toBeTruthy()
    expect(requests.filter(request => !request.searchParams.has('queryKey'))).toHaveLength(1)
    expect(Object.fromEntries(requests.at(-1)!.searchParams)).toMatchObject({ provider: 'gemini', location: 'none', runId: 'run-2', revision: '2', cursor: 'null-model-page-2' })
    expect(requests.at(-1)!.searchParams.has('model')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: 'Previous answers' }))
    await screen.findByText('No matching answers on this page. Continue to the next answers.')
    expect(document.activeElement).toBe(screen.getByRole('region', { name: VISIBILITY_ANSWERS_LABEL }))
    expect(screen.queryByText('Answer with no disclosed model or location.')).toBeNull()
    expect(screen.getByRole('button', { name: 'Previous answers' })).toHaveProperty('disabled', true)
    expect(requests.filter(request => !request.searchParams.has('queryKey'))).toHaveLength(1)
  })

  it('opens the matching class after a legacy all-class deep link loads beyond the first query page', async () => {
    const aggregate = reportFixture()
    aggregate.selection.queryClass = 'all'
    aggregate.populations = ['branded', 'non-brand', 'unknown'].map(queryClass => ({
      ...aggregate.populations[0]!, queryClass: queryClass as 'branded' | 'non-brand' | 'unknown',
      queries: { items: [], total: 100, nextCursor: 'next-query-page' },
    }))
    const restore = mockFetch(url => jsonResponse(new URL(url).searchParams.has('queryKey')
      ? reportWithAnswer('beyond-first-page', 'Saved answer from beyond the first query page.')
      : aggregate))
    onTestFinished(restore)
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const view = render(<QueryClientProvider client={queryClient}><VisibilityWorkspace projectName="demo" selection={{ measurementScope: 'project', queryClass: 'all', queryKey: 'beyond-first-page' }} onSelectionChange={() => {}} /></QueryClientProvider>)
    expect(await screen.findByText('Saved answer from beyond the first query page.')).toBeTruthy()
    const disclosures = [...view.container.querySelectorAll<HTMLDetailsElement>('details[data-query-results]')]
    expect(disclosures.map(details => [details.dataset.queryResults, details.open])).toEqual([
      ['non-brand', true],
    ])
    expect(document.activeElement?.textContent).toContain('Saved answer from beyond the first query page.')
  })

  it('waits for delayed branded evidence before normalizing an off-page query-only all-class link', async () => {
    const aggregate = reportFixture()
    aggregate.selection.queryClass = 'all'
    aggregate.populations = (['branded', 'non-brand', 'unknown'] as const).map(queryClass => ({
      ...aggregate.populations[0]!, queryClass,
      queries: { items: [], total: 100, nextCursor: 'next-query-page' },
      evidence: { items: [], total: 0, nextCursor: null },
    }))
    const brandedEvidence = reportWithAnswer('branded-off-page', 'Saved branded answer beyond the aggregate page.')
    brandedEvidence.selection.queryClass = 'branded'
    brandedEvidence.populations[0]!.queryClass = 'branded'
    const requests: URL[] = []
    let releaseEvidence: ((response: Response) => void) | undefined
    const restore = mockFetch(url => {
      const request = new URL(url)
      requests.push(request)
      if (!request.searchParams.has('queryKey')) {
        const report = structuredClone(aggregate)
        const queryClass = request.searchParams.get('queryClass') ?? 'all'
        report.selection.queryClass = queryClass as VisibilityReportResponse['selection']['queryClass']
        if (queryClass !== 'all') report.populations = report.populations.filter(population => population.queryClass === queryClass)
        return jsonResponse(report)
      }
      if (request.searchParams.get('queryClass') === 'all') return new Promise<Response>(resolve => { releaseEvidence = resolve })
      return jsonResponse(brandedEvidence)
    })
    onTestFinished(() => { releaseEvidence?.(jsonResponse(brandedEvidence)); restore() })
    function Harness() {
      const [search, setSearch] = useState<Record<string, unknown>>({ queryClass: 'all', measurementQueryKey: 'branded-off-page' })
      return <VisibilityWorkspace key={String(search.queryClass ?? 'all')} projectName="demo" selection={parseVisibilitySelection(search)} onSelectionChange={patch => setSearch(previous => patchVisibilitySelection(previous, patch))} />
    }
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={queryClient}><Harness /></QueryClientProvider>)
    await waitFor(() => expect(requests.some(request => request.searchParams.has('queryKey') && request.searchParams.get('queryClass') === 'all')).toBe(true))
    await new Promise(resolve => setTimeout(resolve, 25))
    expect(requests.filter(request => !request.searchParams.has('queryKey')).map(request => request.searchParams.get('queryClass'))).toEqual(['all'])

    releaseEvidence!(jsonResponse(brandedEvidence))
    expect(await screen.findByRole('region', { name: 'Branded queries' })).toBeTruthy()
    await waitFor(() => expect(requests.some(request => request.searchParams.has('queryKey') && request.searchParams.get('queryClass') === 'branded')).toBe(true))
    expect(await screen.findByText('Saved branded answer beyond the aggregate page.')).toBeTruthy()
    expect(requests.filter(request => !request.searchParams.has('queryKey')).map(request => request.searchParams.get('queryClass'))).toEqual(['all'])
    expect(screen.queryByRole('region', { name: 'Non-brand queries' })).toBeNull()
  })

  it('keeps the report available when an answer request fails and retries only the detail', async () => {
    enableEmbedOverview()
    const requests: URL[] = []
    let failEvidence = true
    const restore = mockFetch(url => {
      const request = new URL(url)
      requests.push(request)
      if (!request.searchParams.has('queryKey')) return jsonResponse(reportFixture())
      return failEvidence ? jsonResponse({ message: 'Saved evidence temporarily unavailable.' }, 500) : jsonResponse(reportWithAnswer('query-context', 'Recovered saved evidence.'))
    })
    onTestFinished(restore)
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
    render(<QueryClientProvider client={queryClient}><VisibilityOverview projectName="demo" selection={{ measurementScope: 'project', queryClass: 'non-brand', queryKey: 'query-context' }} onSelectionChange={() => {}} /></QueryClientProvider>)
    expect(await screen.findByRole('button', { name: 'Retry answers' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Filters' }))
    expect(screen.getByRole('combobox', { name: 'Answer engine' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'View answers for apartments near transit · Gemini' })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'AI visibility unavailable' })).toBeNull()
    failEvidence = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry answers' }))
    expect(await screen.findByText('Recovered saved evidence.')).toBeTruthy()
    expect(requests.filter(request => !request.searchParams.has('queryKey'))).toHaveLength(1)
    expect(requests.filter(request => request.searchParams.has('queryKey'))).toHaveLength(2)
  })

  it('says why Mentioned is missing or leaves Properties out while their names do not count, and leads to the names', async () => {
    const waiting = { numerator: null, denominator: null, rate: null, reason: 'name-unconfirmed' as const }
    const noSources = { numerator: null, denominator: null, rate: null, reason: 'citation-not-measured' as const }
    const report = reportFixture()
    const { summary } = report.populations[0]!
    Object.assign(summary, { mentionCoverage: waiting, citationCoverage: noSources, notMeasuredUnconfirmed: 225, outcomes: { ...summary.outcomes, mentionedOnly: 0, notMeasured: 225 } })
    const open = async (selection = {}) => {
      onTestFinished(mockFetch(url => {
        const path = new URL(url).pathname
        return path.endsWith('/visibility-report') ? jsonResponse(report) : jsonResponse({ error: { code: 'NOT_FOUND', message: '' } }, 404)
      }))
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      onTestFinished(() => client.clear())
      cleanup()
      render(<QueryClientProvider client={client}><VisibilityOverview projectName="demo" selection={{ measurementScope: 'project', queryClass: 'non-brand', ...selection }} onSelectionChange={() => {}} namesLink={<a href="/names">Check the names</a>} /></QueryClientProvider>)
      return within((await screen.findByRole('link', { name: 'Check the names' })).closest<HTMLElement>('[role="status"]')!)
    }

    expect((await open()).getByText('Mentioned leaves out 225 Properties. They have no name that counts as a mention yet: a name without your brand counts only after someone confirms it.')).toBeTruthy()
    // Mentioned and Properties named give the same reason.
    expect(screen.getAllByText('No name counts yet')).toHaveLength(2)
    expect(screen.getByText('These engines return no sources')).toBeTruthy()
    expect((await open({ measurementScope: 'property', measurementScopeKey: 'p1' })).getByText('This Property has no name that counts as a mention yet: a name without your brand counts only after someone confirms it.')).toBeTruthy()

    // A project whose other names count keeps its number.
    Object.assign(summary, { mentionCoverage: { numerator: 2, denominator: 3, rate: 2 / 3, unattributed: 1 }, notMeasuredUnconfirmed: 1 })
    expect((await open()).getByText('Mentioned leaves out one Property. It has no name that counts as a mention yet: a name without your brand counts only after someone confirms it.')).toBeTruthy()
    expect(screen.getByText('2 of 3 answers')).toBeTruthy()

    render(<VisibilityReportView report={{ ...report, populations: [{ ...report.populations[0]!, queries: { ...report.populations[0]!.queries, items: [{ ...report.populations[0]!.queries.items[0]!, mentionCoverage: waiting }] } }] }} onSelectionChange={() => {}} />)
    expect(screen.getByRole('button', { name: NAME_UNCONFIRMED_REASON }).closest('.text-secondary')!.textContent).toBe('Not measured')
  })

  it('starts the breakdown with top-level groups and opens a group on its properties', () => {
    const report = reportFixture()
    const root = report.scopeOptions[1]!
    report.scopeOptions.push({ id: 'subgroup', label: 'Central District', kind: 'group', targetCount: 1, parentGroupIds: [root.id] })
    const groupRow = report.populations[0]!.breakdown.groups[0]!
    report.populations[0]!.breakdown.groups.push({ ...groupRow, id: 'subgroup', label: 'Central District' })
    report.populations[0]!.breakdown.properties = [{ ...groupRow, id: 'property', label: 'Harbor House' }]
    const view = render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    expect(within(screen.getByRole('region', { name: 'Scope breakdown' })).queryByRole('button', { name: 'Central District' })).toBeNull()
    report.selection.scope = root
    view.rerender(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    const breakdown = within(screen.getByRole('region', { name: 'Scope breakdown' }))
    expect(breakdown.getByRole('button', { name: 'Harbor House' })).toBeTruthy()
    fireEvent.click(breakdown.getByRole('radio', { name: 'Groups' }))
    expect(breakdown.getByRole('button', { name: 'Central District' })).toBeTruthy()
    expect(breakdown.queryByRole('button', { name: 'Metro Alpha' })).toBeNull()
  })

  it('marks a switch to an overlapping group without attaching its full count to the intersection', () => {
    const report = reportFixture()
    report.selection.scope = report.scopeOptions[1]!
    const boutique = { id: 'boutique', label: 'Boutique', kind: 'group' as const, targetCount: 2 }
    report.scopeOptions.push(boutique)
    const breakdown = report.populations[0]!.breakdown
    const shared = { ...breakdown.groups[0]!, id: 'harbor', label: 'Harbor House' }
    breakdown.properties = [shared]
    breakdown.groups.push({ ...shared, id: boutique.id, label: boutique.label })
    const onSelectionChange = vi.fn()
    render(<VisibilityReportView report={report} onSelectionChange={onSelectionChange} />)
    const table = within(screen.getByRole('region', { name: 'Scope breakdown' }))
    fireEvent.click(table.getByRole('radio', { name: 'Groups' }))
    const link = table.getByRole('button', { name: 'Open full group Boutique' })
    expect(link.textContent).not.toContain('2 properties')
    expect(table.getByText('15 properties')).toBeTruthy()
    fireEvent.click(link)
    expect(onSelectionChange).toHaveBeenCalledWith({ measurementScope: 'group', measurementScopeKey: 'boutique', measurementMarketKey: undefined })
  })

  it('shows properties when the selected scope has no group breakdown', () => {
    const report = reportFixture()
    report.populations[0]!.breakdown.properties = [{ ...report.populations[0]!.breakdown.groups[0]!, id: 'p1', label: 'Northstar Alpha 01' }]
    report.populations[0]!.breakdown.groups = []
    render(<VisibilityReportView report={report} onSelectionChange={() => {}} />)
    expect(screen.getByRole('button', { name: 'Northstar Alpha 01' })).toBeTruthy()
  })
})


it('ambiguous property identity remains unverified in rates and saved answer evidence', () => {
  const report = reportWithAnswer('query-context', 'Which same-named property do you mean?')
  const population = report.populations[0]!
  population.summary.mentionCoverage = { numerator: null, denominator: null, rate: null, reason: 'identity-ambiguous' }
  population.evidence.items[0] = { ...population.evidence.items[0]!, mentioned: null, mentionUnavailableReason: 'identity-ambiguous' }
  render(<VisibilityReportView report={report} onSelectionChange={() => {}} evidenceReport={report} queryKey="query-context" />)
  expect(within(screen.getByRole('region', { name: VISIBILITY_ANSWERS_LABEL })).getByText(VISIBILITY_DISPLAY_COPY.ambiguous)).toBeTruthy()
})

it('a saved answer from an engine that returns no sources reads its citation as not measured, never as not checked', () => {
  const report = reportWithAnswer('query-context', 'Northstar Alpha is a common pick.')
  const population = report.populations[0]!
  population.evidence.items[0] = { ...population.evidence.items[0]!, provider: 'local', cited: null, citationUnavailableReason: 'citation-not-measured' }
  render(<VisibilityReportView report={report} onSelectionChange={() => {}} evidenceReport={report} queryKey="query-context" />)
  const answers = within(screen.getByRole('region', { name: VISIBILITY_ANSWERS_LABEL }))
  expect(answers.getByText(CITATION_NOT_MEASURED.label)).toBeTruthy()
  expect(answers.queryByText('Citation not checked')).toBeNull()
})


describe('market-aware report selection', () => {
  const market = { id: 'market-one', label: 'Market One', kind: 'market' as const, targetCount: 1, parentGroupIds: ['group-one'] }
  const property = { id: 'property-one', label: 'Property One', kind: 'property' as const, targetCount: 1, parentGroupIds: ['group-one'], marketKeys: [market.id, 'market-two'] }

  it('retains the market when drilling from a group breakdown into a property', () => {
    const report = reportFixture()
    const group = { id: 'group-one', label: 'Group One', kind: 'group' as const, targetCount: 1, marketKeys: [market.id] }
    report.selection.scope = group
    report.selection.market = market
    report.scopeOptions.push(group, market, property)
    report.populations[0]!.breakdown = { groups: [], properties: [{ id: property.id, label: property.label, queryCount: 1, mentionCoverage: report.populations[0]!.summary.mentionCoverage, citationCoverage: report.populations[0]!.summary.citationCoverage }] }
    const onSelectionChange = vi.fn()
    render(<VisibilityReportView report={report} onSelectionChange={onSelectionChange} />)
    fireEvent.click(screen.getByRole('button', { name: property.label }))
    expect(onSelectionChange).toHaveBeenCalledWith({ measurementScope: 'property', measurementScopeKey: property.id, measurementMarketKey: market.id })
  })

  it.each([undefined, 'market-one', 'market-two'])('keeps the displayed market filter when opening a group row: %s', marketKey => {
    const report = reportFixture()
    const group = { id: 'group-one', label: 'Group One', kind: 'group' as const, targetCount: 1, marketKeys: [market.id] }
    if (marketKey) report.selection.market = { ...market, id: marketKey }
    report.scopeOptions.push(group, market, property)
    report.populations[0]!.breakdown = { properties: [], groups: [{ id: group.id, label: group.label, queryCount: 1, mentionCoverage: report.populations[0]!.summary.mentionCoverage, citationCoverage: report.populations[0]!.summary.citationCoverage }] }
    const onSelectionChange = vi.fn()
    render(<VisibilityReportView report={report} onSelectionChange={onSelectionChange} />)
    fireEvent.click(screen.getByRole('button', { name: group.label }))
    expect(onSelectionChange).toHaveBeenCalledWith({ measurementScope: 'group', measurementScopeKey: group.id, measurementMarketKey: marketKey })
  })

  it('groups a standalone property question list by saved market without repeating shared questions', () => {
    const report = reportFixture()
    report.selection.scope = property
    const secondMarket = { ...market, id: 'market-two', label: 'Market Two' }
    report.scopeOptions.push(market, secondMarket, property)
    const row = report.populations[0]!.queries.items[0]!
    report.populations[0]!.queries.items = [
      { ...row, queryKey: 'second-query', query: 'second saved question', targetKeys: [property.id], marketKeys: [secondMarket.id] },
      { ...row, queryKey: 'first-query', query: 'first saved question', targetKeys: [property.id], marketKeys: [market.id] },
      { ...row, queryKey: 'first-query', query: 'first saved question', provider: 'openai', targetKeys: [property.id], marketKeys: [market.id] },
    ]
    const view = render(<VisibilityReportView report={report} onSelectionChange={vi.fn()} />)
    const queryDetails = view.container.querySelector('details[data-query-results]')!
    expect(within(queryDetails as HTMLElement).getByRole('heading', { name: market.label })).toBeTruthy()
    expect(within(queryDetails as HTMLElement).getByRole('heading', { name: secondMarket.label })).toBeTruthy()
    expect(view.container.querySelectorAll('tbody[data-query-key]')).toHaveLength(2)
    expect([...view.container.querySelectorAll('tbody[data-query-key]')].map(element => element.getAttribute('data-query-key'))).toEqual(['first-query', 'second-query'])
    expect(view.container.querySelectorAll('tbody[data-query-key="first-query"] tr.measurement-engine-result')).toHaveLength(2)
  })

  it('sends the same market in aggregate and answer requests and separates cached markets', async () => {
    const requests: URL[] = []
    const savedText = 'A recorded answer from the selected market.'
    onTestFinished(mockFetch(url => {
      const request = new URL(url); requests.push(request)
      const report = reportWithAnswer('query-context', savedText)
      report.selection.scope = property
      report.selection.market = { ...market, id: request.searchParams.get('marketKey')! }
      report.scopeOptions.push(market, property)
      return jsonResponse(report)
    }))
    const client = createQueryClient()
    onTestFinished(() => client.clear())
    const base = { measurementScope: 'property' as const, measurementScopeKey: property.id, queryClass: 'non-brand' as const, marketKey: market.id, queryKey: 'query-context' }
    const view = render(<QueryClientProvider client={client}><VisibilityWorkspace projectName="demo" selection={base} onSelectionChange={vi.fn()} /></QueryClientProvider>)
    await screen.findByText(savedText)
    expect(requests.some(request => request.searchParams.has('queryKey'))).toBe(true)
    expect(requests.every(request => request.searchParams.get('marketKey') === market.id)).toBe(true)
    const before = requests.length
    view.rerender(<QueryClientProvider client={client}><VisibilityWorkspace projectName="demo" selection={{ ...base, marketKey: 'market-two' }} onSelectionChange={vi.fn()} /></QueryClientProvider>)
    await waitFor(() => expect(requests.slice(before).filter(request => request.searchParams.get('marketKey') === 'market-two')).toHaveLength(2))
  })
})


it('keeps a saved group on its original population and reads only visible markets for that exact check', async () => {
  const markets = ['Boston', 'Cambridge', 'Quincy', 'Newton', 'Salem', 'Waltham'].map(label => ({
    id: label.toLowerCase(), kind: 'market' as const, label, targetCount: 1, parentGroupIds: ['saved-group'],
  }))
  const group = { id: 'saved-group', kind: 'group' as const, label: 'Saved group', targetCount: 1, marketKeys: markets.map(item => item.id) }
  const time = { from: '2026-08-01T00:00:00Z', to: '2026-09-02T00:00:00Z' }
  const requests: URL[] = []
  onTestFinished(mockFetch(url => {
    const request = new URL(url); requests.push(request)
    const report = reportFixture()
    report.selection = { ...report.selection, scope: group, time, provider: 'gemini', model: 'gemini-2.5-flash', location: { kind: 'none' } }
    report.scopeOptions.push(group, { ...markets[0]!, id: 'portland', label: 'Portland', parentGroupIds: ['other-group'] }, ...markets)
    const key = request.searchParams.get('marketKey')
    if (key) {
      report.selection.market = markets.find(item => item.id === key)
      const summary = report.populations[0]!.summary
      summary.queryCount = 8
      summary.mentionCoverage = { numerator: 3, denominator: 8, rate: 0.375 }
      summary.citationCoverage = { numerator: 5, denominator: 8, rate: 0.625 }
      // Each response has otherwise usable rates. None may leak into another selection.
      if (key === 'cambridge') report.selection.market = markets[0]
      if (key === 'quincy') report.selection.run.id = 'run-1'
      if (key === 'newton') report.selection.measurement.measuredRevision = 1
      if (key === 'salem') report.selection.queryClass = 'branded'
    }
    return jsonResponse(report)
  }))
  const original = {
    measurementScope: 'group', measurementScopeKey: group.id, queryClass: 'non-brand',
    measurementProvider: 'gemini', measurementModel: 'gemini-2.5-flash', measurementLocation: 'none',
    measurementFrom: time.from, measurementTo: time.to, runId: 'unrelated-drawer',
  }
  let currentSearch: Record<string, unknown> = original
  function Workspace() {
    const [search, setSearch] = useState(currentSearch)
    return <VisibilityWorkspace projectName="demo" selection={parseVisibilitySelection(search)} onSelectionChange={patch => setSearch(previous => { currentSearch = patchVisibilitySelection(previous, patch); return currentSearch })} />
  }
  const client = createQueryClient()
  onTestFinished(() => client.clear())
  const view = render(<QueryClientProvider client={client}><Workspace /></QueryClientProvider>)
  await waitFor(() => expect(view.container.querySelector('.visibility-report')).toBeTruthy())
  expect(requests).toHaveLength(1)
  expect(requests[0]!.searchParams.has('marketKey')).toBe(false)
  expect(currentSearch.measurementMarketKey).toBeUndefined()
  const breakdown = within(screen.getByRole('region', { name: 'Scope breakdown' }))
  fireEvent.click(breakdown.getByRole('radio', { name: 'Markets' }))
  const cells = (name: string) => within(breakdown.getByRole('button', { name }).closest('tr')!).getAllByRole('cell').map(cell => cell.textContent)
  await waitFor(() => expect(cells('Boston')).toEqual(['Boston', '8', '37.5% 3 of 8', '62.5% 5 of 8']))
  await waitFor(() => expect(breakdown.getAllByText('Unavailable for this check')).toHaveLength(4))
  expect(requests.slice(1).map(item => item.searchParams.get('marketKey')).sort()).toEqual(['boston', 'cambridge', 'newton', 'quincy', 'salem'])
  expect(breakdown.queryByRole('button', { name: 'Waltham' })).toBeNull()
  fireEvent.click(breakdown.getByRole('button', { name: 'Next' }))
  await waitFor(() => expect(cells('Waltham')[1]).toBe('8'))
  expect(requests).toHaveLength(7)
  expect(requests[6]!.searchParams.get('marketKey')).toBe('waltham')
  for (const request of requests.slice(1)) expect(Object.fromEntries(request.searchParams)).toMatchObject({
    mode: 'advanced', scope: 'group', scopeKey: group.id, queryClass: 'non-brand', runId: 'run-2', revision: '2',
    provider: 'gemini', model: 'gemini-2.5-flash', location: 'none', ...time, limit: '1',
  })
  expect(currentSearch).toEqual(original)
  fireEvent.click(breakdown.getByRole('button', { name: 'Waltham' }))
  await waitFor(() => expect(currentSearch).toMatchObject({ ...original, measurementMarketKey: 'waltham' }))
  await waitFor(() => expect(breakdown.queryByRole('radio', { name: 'Markets' })).toBeNull())
})

it('formats saved answer Markdown while keeping links safe and remote images inactive', () => {
  const queryKey = reportFixture().populations[0]!.queries.items[0]!.queryKey
  const heading = reportFixture().populations[0]!.queries.items[0]!.query
  const source = 'https://example.com/source'
  const answer = `## ${heading}\n\n**${queryKey}**\n\n- ${queryKey}\n- ${heading}\n\n[${source}](${source})\n\n[${queryKey}](javascript:alert%281%29)\n\n![${heading}](https://example.com/pixel.png)`
  const report = reportWithAnswer(queryKey, answer)
  render(<VisibilityReportView report={report} evidenceReport={report} queryKey={queryKey} onSelectionChange={() => {}} />)
  const region = screen.getByRole('region', { name: VISIBILITY_ANSWERS_LABEL })
  expect(within(region).getByRole('heading', { name: heading, level: 4 })).toBeTruthy()
  expect(region.querySelector('.answer-markdown strong')?.textContent).toBe(queryKey)
  expect(within(region).getAllByRole('listitem')).toHaveLength(2)
  const link = within(region).getByRole('link', { name: source })
  expect(link.getAttribute('href')).toBe(source)
  expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  expect(within(region).getAllByRole('link')).toHaveLength(1)
  expect(within(region).queryByRole('img')).toBeNull()
})

it('keeps saved answer sources collapsed and preserves safe links in their recorded order', () => {
  const report = reportWithAnswer('query-context', 'Read the saved recommendation.')
  const sources = ['https://guide.example/harbour', 'javascript:alert(1)', 'https://locations.example/harbor-house']
  report.populations[0]!.evidence.items[0]!.sources = sources
  render(<VisibilityReportView report={report} queryKey="query-context" onSelectionChange={() => {}} />)
  const region = screen.getByRole('region', { name: VISIBILITY_ANSWERS_LABEL })
  const summary = within(region).getByText(`${ANSWER_SOURCES_LABEL} (${sources.length})`, { selector: 'summary' })
  const disclosure = summary.closest('details')!

  expect(disclosure.open).toBe(false)
  expect(within(region).getByText('Read the saved recommendation.')).toBeTruthy()
  fireEvent.click(summary)

  expect(disclosure.open).toBe(true)
  expect(within(disclosure).getAllByRole('listitem').map(item => item.textContent)).toEqual(sources)
  const links = within(disclosure).getAllByRole('link')
  expect(links.map(link => link.getAttribute('href'))).toEqual([sources[0], sources[2]])
  for (const link of links) {
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  }
  expect(within(disclosure).queryByRole('link', { name: sources[1] })).toBeNull()
  fireEvent.click(summary)
  expect(disclosure.open).toBe(false)
})
