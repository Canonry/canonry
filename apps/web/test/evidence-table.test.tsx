import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import { buildEvidenceFromTimeline } from '../src/build-dashboard.js'
import { EvidenceTable } from '../src/components/project/EvidenceTable.js'
import { CITATION_NOT_MEASURED } from '../src/lib/citation-not-measured-copy.js'
import type { CitationInsightVm } from '../src/view-models.js'

const { openEvidence } = vi.hoisted(() => ({ openEvidence: vi.fn() }))
vi.mock('../src/hooks/use-drawer.js', () => ({ useDrawer: () => ({ openEvidence }) }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
  delete window.__CANONRY_CONFIG__
})

function enableEmbed() {
  window.__CANONRY_CONFIG__ = { embed: { enabled: true, renderToken: 'embed-token' } }
}

function evidence(query: string, provider: string, overrides: Partial<CitationInsightVm> = {}): CitationInsightVm {
  return {
    id: `${query}-${provider}`,
    sourceSnapshotId: `snap-${query}-${provider}`,
    sourceRunId: 'run-1',
    query,
    provider,
    queryClass: 'non-brand',
    model: null,
    location: null,
    citationState: 'not-cited',
    answerMentioned: false,
    changeLabel: '',
    answerSnippet: '',
    citedDomains: [],
    competitorDomains: [],
    evidenceUrls: [],
    groundingSources: [],
    relatedTechnicalSignals: [],
    summary: '',
    runHistory: [],
    ...overrides,
  }
}

function selectEngine(provider: string) {
  fireEvent.change(screen.getByRole('combobox', { name: 'Answer engine' }), { target: { value: provider } })
}

function openOptions() {
  fireEvent.click(screen.getByRole('button', { name: 'Evidence options' }))
}

test('keeps direct Gemini and two OpenRouter models independently selectable with their saved answers', () => {
  const first = 'openrouter:google/gemini-model'
  const second = 'openrouter:anthropic/claude-model'
  const items = [
    evidence('Best widgets', 'gemini'),
    evidence('Best widgets', first),
    evidence('Best widgets', second),
  ]

  // App mode: expands the query and opens the Read answer sheet for the chosen OpenRouter model.
  render(<EvidenceTable evidence={items} />)
  fireEvent.click(screen.getByRole('button', { name: 'Best widgets' }))
  const claudeRow = screen.getByText('Claude Model via OpenRouter').closest('div.cursor-pointer')!
  fireEvent.click(within(claudeRow).getByRole('button', { name: 'Read answer' }))
  expect(openEvidence).toHaveBeenCalledWith(`Best widgets-${second}`)

  // Embed mode: keeps direct Gemini and both OpenRouter models in the engine selector and expanded preview.
  cleanup()
  enableEmbed()
  render(<EvidenceTable evidence={items} />)
  expect(screen.getByRole('option', { name: 'Gemini' })).toHaveProperty('value', 'gemini')
  expect(screen.getByRole('option', { name: 'Gemini Model via OpenRouter' })).toHaveProperty('value', first)
  expect(screen.getByRole('option', { name: 'Claude Model via OpenRouter' })).toHaveProperty('value', second)
  selectEngine(second)
  fireEvent.click(screen.getByRole('button', { name: 'Best widgets' }))
  const table = within(screen.getByRole('table'))
  expect(table.getByText('Claude Model via OpenRouter')).toBeTruthy()
  expect(table.queryByText('Gemini Model via OpenRouter')).toBeNull()
})

test('signal tabs support arrow, Home and End keys with one linked panel and roving focus', () => {
  enableEmbed()
  render(<EvidenceTable evidence={[evidence('Best widgets', 'gemini', {
    runHistory: [{ runId: 'run-1', createdAt: '2026-09-01T12:00:00Z', citationState: 'not-cited', answerMentioned: false }],
  })]} />)
  fireEvent.click(screen.getByRole('button', { name: 'Best widgets' }))
  const options = screen.getByRole('button', { name: 'Evidence options' })
  expect(screen.queryByRole('tab', { name: 'Mentions' })).toBeNull()
  fireEvent.click(options)
  const mentions = screen.getByRole('tab', { name: 'Mentions' })
  const citations = screen.getByRole('tab', { name: 'Citations' })
  const panel = screen.getByRole('tabpanel', { name: 'Mentions' })
  expect(screen.getAllByRole('tabpanel')).toHaveLength(1)
  expect(mentions.getAttribute('aria-controls')).toBe(panel.id)
  expect(citations.getAttribute('aria-controls')).toBe(panel.id)
  mentions.focus()

  for (const [key, next] of [
    ['ArrowRight', citations],
    ['ArrowLeft', mentions],
    ['ArrowLeft', citations],
    ['ArrowRight', mentions],
    ['End', citations],
    ['Home', mentions],
  ] as const) {
    fireEvent.keyDown(document.activeElement!, { key })
    const other = next === mentions ? citations : mentions
    expect(document.activeElement).toBe(next)
    expect(next.getAttribute('aria-selected')).toBe('true')
    expect(next.tabIndex).toBe(0)
    expect(other.getAttribute('aria-selected')).toBe('false')
    expect(other.tabIndex).toBe(-1)
    expect(panel.getAttribute('aria-labelledby')).toBe(next.id)
    expect(screen.getByRole('tabpanel', { name: next.textContent! })).toBe(panel)
    expect(within(panel).getByText(next === mentions ? 'Mention history' : 'Citation history')).toBeTruthy()
  }
  fireEvent.keyDown(mentions, { key: 'Escape' })
  expect(options.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(options)
  fireEvent.click(options)
  expect(options.getAttribute('aria-expanded')).toBe('true')
  fireEvent.keyDown(options, { key: 'Escape' })
  expect(options.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('tab', { name: 'Mentions' })).toBeNull()
  expect(within(panel).getByText('Mention history')).toBeTruthy()
})

test('keyboard and pointer expansion open answers in app mode and toggle previews in embed mode', () => {
  const answerSnippet = 'A saved recommendation for local widget makers.'
  render(<EvidenceTable evidence={[evidence('Best widgets', 'gemini', { answerSnippet })]} />)
  const queryButton = screen.getByRole('button', { name: /Best widgets/ })
  expect(queryButton.tagName).toBe('BUTTON')
  expect(queryButton.getAttribute('type')).toBe('button')
  expect(queryButton.closest('tr')!.getAttribute('role')).not.toBe('button')
  expect(queryButton.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByRole('button', { name: 'Read answer' })).toBeNull()

  fireEvent.click(queryButton)
  expect(queryButton.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'Read answer' }))
  expect(openEvidence).toHaveBeenCalledWith('Best widgets-gemini')
  queryButton.focus()
  expect(document.activeElement).toBe(queryButton)
  // Browsers activate native buttons from Enter/Space with a detail-zero click;
  // jsdom does not synthesize that default action from a keydown event.
  fireEvent.click(queryButton, { detail: 0 })
  expect(queryButton.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(queryButton, { detail: 0 })
  expect(queryButton.getAttribute('aria-expanded')).toBe('true')
  expect(document.activeElement).toBe(queryButton)

  cleanup()
  enableEmbed()
  render(<EvidenceTable evidence={[evidence('Best widgets', 'gemini', { answerSnippet })]} />)
  openOptions()
  const previews = screen.getByRole('checkbox', { name: 'Show answer previews' })
  expect(previews).toHaveProperty('checked', true)
  expect(screen.queryByRole('tab', { name: 'Compact' })).toBeNull()
  expect(screen.queryByRole('tab', { name: 'Detailed' })).toBeNull()
  expect(screen.queryByText(answerSnippet)).toBeNull()
  const embedButton = screen.getByRole('button', { name: 'Best widgets' })
  fireEvent.click(embedButton)
  expect(embedButton.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText(answerSnippet)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'View' })).toBeNull()
  fireEvent.click(previews)
  expect(previews).toHaveProperty('checked', false)
  expect(screen.queryByText(answerSnippet)).toBeNull()
  expect(embedButton.getAttribute('aria-expanded')).toBe('true')
  fireEvent.click(previews)
  expect(screen.getByText(answerSnippet)).toBeTruthy()
})

test('filters rows by class and search in app mode, and renders one flat class-free table in embeds', () => {
  const items = [
    evidence('Northwind pricing', 'gemini', { queryClass: 'branded' }),
    evidence('Imported question', 'gemini', { queryClass: null }),
    evidence('Best widgets', 'gemini'),
    evidence('Northwind reviews', 'gemini', { queryClass: 'branded' }),
    evidence('Local widget makers', 'gemini'),
    ...Array.from({ length: 9 }, (_, i) => evidence(`Extra widget ${i}`, 'gemini')),
  ]
  const { rerender } = render(<EvidenceTable evidence={items} />)
  const rows = () => [...document.querySelectorAll('tbody button[aria-expanded]')].map(
    button => button.querySelector('[data-quote]')?.textContent ?? button.textContent,
  )
  expect(screen.queryByRole('combobox', { name: 'Query class' })).toBeNull()
  expect(document.querySelectorAll('th[scope="rowgroup"]')).toHaveLength(0)

  const getSearch = () => screen.getByRole('searchbox', { name: 'Find a query' })
  fireEvent.change(getSearch(), { target: { value: 'northwind' } })
  expect(rows()).toEqual(['Northwind pricing', 'Northwind reviews'])
  fireEvent.change(getSearch(), { target: { value: '' } })

  rerender(<EvidenceTable evidence={items} queryClass="branded" />)
  expect(rows()).toEqual(['Northwind pricing', 'Northwind reviews'])
  rerender(<EvidenceTable evidence={items} queryClass="non-brand" />)
  fireEvent.change(getSearch(), { target: { value: 'local' } })
  expect(rows()).toEqual(['Local widget makers'])
  fireEvent.change(getSearch(), { target: { value: '' } })
  rerender(<EvidenceTable evidence={items} queryClass="unknown" />)
  expect(rows()).toEqual(['Imported question'])

  // An embed shows one flat list: no class heading and no class label on any row.
  cleanup()
  enableEmbed()
  render(<EvidenceTable evidence={items} />)
  const table = document.querySelector('table')!
  expect(['Northwind pricing', 'Best widgets', 'Imported question'].every(query => table.textContent!.includes(query))).toBe(true)
  expect(table.querySelectorAll('tr.query-evidence-group')).toHaveLength(0)
  expect(['Branded', 'Non-brand', 'Unclassified'].filter(name => table.textContent!.includes(name))).toEqual([])
})

test('a query at two locations stays partitioned by class and engine, including unclassified answers', () => {
  const query = 'Best widgets'
  const items = [
    evidence(query, 'claude', { id: 'east-claude', location: 'East' }),
    evidence(query, 'gemini', { location: 'East' }),
    evidence(query, 'claude', { id: 'west-claude', location: 'West' }),
    evidence(query, 'claude', { id: 'branded', location: 'East', queryClass: 'branded' }),
    evidence('Imported widgets', 'custom-engine', { location: 'East', queryClass: null }),
  ]
  const { rerender } = render(<EvidenceTable compareLocations evidence={items} />)
  expect(screen.getAllByText(query)).toHaveLength(3)
  const eastNonBrand = screen.getAllByRole('button', { name: /Best widgets.*East/ })[0]!
  const westNonBrand = screen.getByRole('button', { name: /Best widgets.*West/ })
  fireEvent.click(eastNonBrand)
  expect(eastNonBrand.getAttribute('aria-expanded')).toBe('true')
  expect(westNonBrand.getAttribute('aria-expanded')).toBe('false')
  expect(screen.getAllByRole('button', { name: 'Read answer' })).toHaveLength(2)

  rerender(<EvidenceTable compareLocations providerSelection="claude" evidence={items} />)
  expect(screen.getAllByRole('button', { name: 'Read answer' })).toHaveLength(1)
  expect(screen.queryByText('Gemini')).toBeNull()

  rerender(<EvidenceTable compareLocations queryClass="branded" evidence={items} />)
  expect(screen.getAllByText(query)).toHaveLength(1)

  rerender(<EvidenceTable compareLocations queryClass="non-brand" providerSelection="custom-engine" evidence={items} />)
  expect(screen.queryByText('Imported widgets')).toBeNull()
  expect(screen.getByText('No queries in this view.')).toBeTruthy()

  rerender(<EvidenceTable compareLocations queryClass="unknown" providerSelection="custom-engine" evidence={items} />)
  expect(screen.getByText('Imported widgets')).toBeTruthy()
})

test('query search ignores engine, location, answer and source metadata while retaining the filtered answer', () => {
  const terms = ['claude', 'East', 'unicorn', 'https://hotel.example/rooms']
  const metadata: Partial<CitationInsightVm> = {
    location: 'East',
    answerSnippet: 'The answer recommends a unicorn hotel.',
    evidenceUrls: ['https://hotel.example/rooms'],
    groundingSources: [{ uri: 'https://hotel.example/rooms', title: 'Hotel rooms' }],
  }
  const queries = terms.map(term => `Find ${term} recommendations`)
  const extraQueries = Array.from({ length: 6 }, (_, i) => `Extra location query ${i}`)
  render(<EvidenceTable compareLocations queryClass="non-brand" providerSelection="claude" evidence={[
    evidence('Best widgets', 'claude', metadata),
    ...extraQueries.map(q => evidence(q, 'claude', metadata)),
    ...queries.flatMap(query => ['claude', 'gemini'].map(provider => evidence(query, provider, metadata))),
  ]} />)
  const search = screen.getByRole('searchbox', { name: 'Find a query' })
  for (const term of terms) {
    fireEvent.change(search, { target: { value: term } })
    expect(screen.queryByText('Best widgets'), term).toBeNull()
    expect(screen.getByText(`Find ${term} recommendations`)).toBeTruthy()
  }
  const lastQuery = queries.at(-1)!
  fireEvent.click(screen.getByRole('button', { name: new RegExp(lastQuery) }))
  fireEvent.click(screen.getByRole('button', { name: 'Read answer' }))
  expect(openEvidence).toHaveBeenCalledWith(`${lastQuery}-claude`)
})

test('page expansion only affects the current page in embed pagination', () => {
  enableEmbed()
  render(<EvidenceTable defaultDensity="compact" evidence={Array.from({ length: 28 }, (_, index) =>
    evidence(`Widget query ${index}`, 'gemini', { id: `q-${index}` }),
  )} />)
  expect(screen.getByText('1 to 25 of 28 queries')).toBeTruthy()
  openOptions()
  fireEvent.click(screen.getByRole('button', { name: 'Expand page' }))
  expect(screen.getAllByRole('button', { name: /^Widget query / }).map(button => button.getAttribute('aria-expanded')))
    .toEqual(Array<string>(25).fill('true'))
  expect(document.querySelectorAll('tr.query-evidence-engine-row')).toHaveLength(25)

  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(screen.getByText('26 to 28 of 28 queries')).toBeTruthy()
  const lastQuery = () => screen.getByRole('button', { name: 'Widget query 27' })
  expect(lastQuery().getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(screen.getByRole('button', { name: 'Expand page' }))
  expect(lastQuery().getAttribute('aria-expanded')).toBe('true')

  fireEvent.click(screen.getByRole('button', { name: 'Previous' }))
  fireEvent.click(screen.getByRole('button', { name: 'Collapse page' }))
  expect(screen.getAllByRole('button', { name: /^Widget query / }).map(button => button.getAttribute('aria-expanded')))
    .toEqual(Array<string>(25).fill('false'))
  expect(document.querySelectorAll('tr.query-evidence-engine-row')).toHaveLength(0)
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  expect(lastQuery().getAttribute('aria-expanded')).toBe('true')
})

test('class and engine changes each return to page one without resetting the signal', () => {
  enableEmbed()
  // Both filtered populations must still have a second page or page clamping hides a missed reset.
  const items = [
    evidence('Northwind', 'gemini', { queryClass: 'branded' }),
    evidence('Claude only', 'claude'),
    ...Array.from({ length: 26 }, (_, i) => evidence(`Widget ${i}`, 'gemini')),
  ]
  const { rerender } = render(<EvidenceTable evidence={items} />)
  const next = screen.getByRole('button', { name: 'Next' })
  fireEvent.click(next)
  openOptions()
  fireEvent.click(screen.getByRole('tab', { name: 'Citations' }))
  expect(screen.getByText('Widget 25')).toBeTruthy()
  expect(screen.queryByText('Northwind')).toBeNull()
  rerender(<EvidenceTable evidence={items} queryClass="non-brand" />)
  expect(screen.getByText('Claude only')).toBeTruthy()
  expect(screen.queryByText('Widget 25')).toBeNull()
  expect(screen.getByRole('tab', { name: 'Citations' }).getAttribute('aria-selected')).toBe('true')
  fireEvent.click(next)
  expect(screen.getByText('Widget 25')).toBeTruthy()
  selectEngine('gemini')
  expect(screen.getByText('Widget 0')).toBeTruthy()
  expect(screen.queryByText('Widget 25')).toBeNull()
  expect(screen.getByRole('tab', { name: 'Citations' }).getAttribute('aria-selected')).toBe('true')
})

test('engine selection stays recoverable with pending answers, explains why a query has no answers, or handles empty evidence', () => {
  enableEmbed()
  const { rerender } = render(<EvidenceTable evidence={[
    evidence('Pending query', '', {
      citationState: 'pending', visibilityState: 'pending', answerMentioned: undefined,
      sourceSnapshotId: null, sourceRunId: null,
    }),
    evidence('Measured query', 'claude'),
  ]} />)
  const selector = screen.getByRole('combobox', { name: 'Answer engine' })
  expect(within(selector).getAllByRole('option').map(option => option.textContent)).toEqual(['All engines', 'Claude'])
  const pending = screen.getByRole('button', { name: 'Pending query' })
  fireEvent.click(pending)
  openOptions()
  for (const signal of ['Mentions', 'Citations']) {
    fireEvent.click(screen.getByRole('tab', { name: signal }))
    expect(within(pending.closest('tr')!).queryByTitle(/(Mentioned|Cited) in \d/)).toBeNull()
    expect(screen.getByText(/answers will appear after the first check/i)).toBeTruthy()
  }
  selectEngine('claude')
  expect(screen.queryByText('Pending query')).toBeNull()
  expect(screen.getByText('Measured query')).toBeTruthy()
  selectEngine('')
  expect(screen.getByText('Pending query')).toBeTruthy()
  selectEngine('claude')
  rerender(<EvidenceTable evidence={[]} />)
  expect(screen.getByRole('combobox', { name: 'Answer engine' })).toHaveProperty('value', 'claude')
  expect(screen.getByText('No tracked queries match this filter.')).toBeTruthy()
  rerender(<EvidenceTable evidence={[evidence('Other widgets', 'gemini')]} />)
  expect(screen.queryByText('Other widgets')).toBeNull()
  selectEngine('')
  expect(screen.getByText('Other widgets')).toBeTruthy()

  // Each pendingReason renders its matching explanation when expanded in both app and embed modes.
  const saved = [{ id: 'kw_1', query: 'best local seo firm', createdAt: '2026-03-20T00:00:00Z' }]
  const [seed] = buildEvidenceFromTimeline('history-demo', [], [], saved, null, 'latest')
  for (const [pendingReason, sentence] of [
    ['no-check-yet', 'This query is saved. Answers will appear after the first check.'],
    ['not-asked-yet', 'Not checked yet. Answers will appear after the next check.'],
    ['not-in-latest-check', 'No answer in the latest check.'],
  ] as const) {
    cleanup()
    enableEmbed()
    render(<EvidenceTable evidence={[{ ...seed!, pendingReason }]} />)
    fireEvent.click(screen.getByRole('button', { name: 'best local seo firm' }))
    expect(screen.getByText(sentence), pendingReason).toBeTruthy()
    expect(document.querySelectorAll('tr.query-evidence-preview-row')).toHaveLength(1)

    cleanup()
    delete window.__CANONRY_CONFIG__
    render(<EvidenceTable evidence={[{ ...seed!, pendingReason }]} />)
    fireEvent.click(screen.getByRole('button', { name: /best local seo firm/ }))
    expect(screen.getByText(sentence), pendingReason).toBeTruthy()
  }
})

test('filters engine evidence before grouping, including counts, history, both signals and answer actions', () => {
  const history = { runId: 'run-1', createdAt: '2026-09-01T12:00:00Z' }
  const items = [
    evidence('Best widgets', 'claude', {
      citationState: 'not-cited', answerMentioned: true, visibilityState: 'visible',
      runHistory: [{ ...history, citationState: 'not-cited', answerMentioned: true }],
    }),
    evidence('Best widgets', 'gemini', {
      citationState: 'cited', answerMentioned: false, visibilityState: 'not-visible',
      runHistory: [{ ...history, citationState: 'cited', answerMentioned: false }],
    }),
    evidence('Gemini only', 'gemini'),
    evidence('Nearby shops', 'claude', { id: 'east', location: 'Boston', answerMentioned: true, visibilityState: 'visible' }),
    evidence('Nearby shops', 'claude', { id: 'west', location: 'New York', answerMentioned: false, visibilityState: 'not-visible' }),
  ]

  // App mode: controlled provider filters row counts and opens the filtered answer without a Sources tab arg.
  render(<EvidenceTable providerSelection="claude" evidence={items} />)
  const appRow = screen.getByText('Best widgets').closest('tr')!
  expect(screen.queryByText('Gemini only')).toBeNull()
  expect(within(screen.getByText('Nearby shops').closest('tr')!).getByText('1 of 2')).toBeTruthy()
  expect(within(appRow).getByText('1 of 1')).toBeTruthy()
  expect(within(appRow).getByText('0 of 1')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: /Best widgets/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Read answer' }))
  expect(openEvidence).toHaveBeenCalledWith('Best widgets-claude')

  // Embed mode: interactive Answer engine select filters both signals and history.
  cleanup()
  enableEmbed()
  render(<EvidenceTable evidence={items} />)
  expect(screen.getByRole('combobox', { name: 'Answer engine' })).toHaveProperty('value', '')
  selectEngine('claude')
  const row = screen.getByText('Best widgets').closest('tr')!
  expect(screen.queryByText('Gemini only')).toBeNull()
  // Two locations for the one engine yield two answers.
  expect(within(screen.getByText('Nearby shops').closest('tr')!).getByTitle('Mentioned in 1 of 2 answers').textContent).toBe('1 of 2')
  // Collapsed rows stay compact; model identities belong to their expanded answers.
  expect(within(row).queryByText('Claude')).toBeNull()
  expect(within(row).queryByText('Gemini')).toBeNull()
  expect(within(row).getByTitle('Mentioned in 1 of 1 answer').textContent).toBe('1 of 1')
  expect(within(row).getByText('First mention')).toBeTruthy()
  expect(within(row).getByText('No citation')).toBeTruthy()
  openOptions()
  fireEvent.click(screen.getByRole('tab', { name: 'Citations' }))
  expect(within(row).getByTitle('Cited in 0 of 1 answer').textContent).toBe('0 of 1')
  selectEngine('')
  expect(within(row).getByTitle('Cited in 1 of 2 answers').textContent).toBe('1 of 2')
  expect(screen.getByText('Gemini only')).toBeTruthy()
})

test('only measured engines count toward each signal and a pending check cannot gain or lose it', () => {
  const before = { runId: 'run-0', createdAt: '2026-08-31T12:00:00Z' }
  const run = { runId: 'run-1', createdAt: '2026-09-01T12:00:00Z' }
  const items = [
    evidence('Best widgets', 'local', {
      citationState: 'not-measured', answerMentioned: undefined, visibilityState: 'visible',
      runHistory: [{ ...run, citationState: 'not-measured', answerMentioned: true }],
    }),
    evidence('Best widgets', 'gemini', {
      citationState: 'cited', answerMentioned: false, visibilityState: 'not-visible',
      runHistory: [{ ...run, citationState: 'cited', answerMentioned: false }],
    }),
    evidence('Best widgets', 'claude', {
      sourceRunId: null, sourceSnapshotId: null, citationState: 'cited', visibilityState: 'visible',
      runHistory: [{ ...run, citationState: 'cited', answerMentioned: true }],
    }),
    evidence('Best widgets', 'openai', {
      citationState: 'pending', answerMentioned: undefined, visibilityState: 'pending',
      runHistory: [{ ...run, citationState: 'pending' }],
    }),
    evidence('Awaiting assessment', 'gemini', {
      citationState: 'cited', answerMentioned: undefined,
      runHistory: [{ ...before, citationState: 'cited', answerMentioned: true }, { ...run, citationState: 'cited' }],
    }),
    evidence('Local only', 'local', {
      citationState: 'not-measured', answerMentioned: undefined, visibilityState: 'not-visible',
      runHistory: [{ ...run, citationState: 'not-measured', answerMentioned: false }],
    }),
    // Current answers and history must agree with the detail view even with stale legacy states.
    evidence('Neither signal', 'gemini', {
      citationState: 'not-cited', answerMentioned: false, visibilityState: 'visible',
      runHistory: [{ ...run, citationState: 'not-cited', answerMentioned: false, mentionState: 'mentioned' }],
    }),
    evidence('Both signals', 'gemini', {
      citationState: 'cited', answerMentioned: true, visibilityState: 'pending',
      runHistory: [{ ...before, citationState: 'pending' }, { ...run, citationState: 'cited', mentionState: 'mentioned' }],
    }),
  ]

  // App mode: verifies signal independence, unmeasured citations, and pending checks.
  render(<EvidenceTable evidence={items} />)
  const appMixed = within(screen.getByText('Best widgets').closest('tr')!)
  expect(appMixed.getByText('1 of 2')).toBeTruthy()
  expect(appMixed.getByText('1 of 1')).toBeTruthy()
  const appLocalOnly = within(screen.getByText('Local only').closest('tr')!)
  expect(appLocalOnly.getByText('0 of 1')).toBeTruthy()
  expect(appLocalOnly.getByText(CITATION_NOT_MEASURED.label)).toBeTruthy()
  const appAwaiting = within(screen.getByText('Awaiting assessment').closest('tr')!)
  expect(appAwaiting.getByText('Not checked')).toBeTruthy()
  expect(appAwaiting.getByText('1 of 1')).toBeTruthy()

  // Embed mode: verifies inline breakdown, history timelines, and engine rows.
  cleanup()
  enableEmbed()
  render(<EvidenceTable evidence={items} />)
  const awaitingRow = screen.getByText('Awaiting assessment').closest('tr')!
  const awaiting = within(awaitingRow)
  expect.soft(awaiting.queryByText('Mention pending')).toBeTruthy()
  expect(awaiting.getByText('Still cited')).toBeTruthy()
  expect(awaiting.queryByTitle(/Mentioned in/)).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Awaiting assessment' }))
  const awaitingHistory = awaitingRow.nextElementSibling as HTMLElement
  expect.soft(within(awaitingHistory).getByRole('img').getAttribute('aria-label')).toMatch(/Latest run, .*: mention pending$/)
  fireEvent.click(screen.getByRole('button', { name: 'Awaiting assessment' }))

  const both = within(screen.getByText('Both signals').closest('tr')!)
  expect(both.getByTitle('Mentioned in 1 of 1 answer').textContent).toBe('1 of 1')
  expect.soft(both.queryByText('First mention')).toBeTruthy()
  expect.soft(both.queryByText('First citation')).toBeTruthy()
  expect.soft(both.queryByText('new query')).toBeNull()

  const neitherRow = screen.getByText('Neither signal').closest('tr')!
  const neither = within(neitherRow)
  expect(neither.getByTitle('Mentioned in 0 of 1 answer').textContent).toBe('0 of 1')
  expect(neither.getByTitle('Cited in 0 of 1 answer').textContent).toBe('0 of 1')
  expect(neither.getByText('No mention')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Neither signal' }))
  const neitherEngineRow = [...document.querySelectorAll<HTMLElement>('tr.query-evidence-engine-row')]
    .find(el => el.previousElementSibling?.previousElementSibling === neitherRow)!
  const neitherEngine = within(neitherEngineRow)
  expect(neitherEngine.getAllByText('No')).toHaveLength(2)
  expect(neitherEngine.getByText('Not mentioned')).toBeTruthy()
  expect(neitherEngine.getByText('Not cited')).toBeTruthy()
  expect(neitherEngine.queryByText('Not Mentioned')).toBeNull()
  expect(neitherEngine.queryByText('Not Cited')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Neither signal' }))

  const mixed = screen.getByText('Best widgets').closest('tr')!
  const localOnly = screen.getByText('Local only').closest('tr')!
  // Local can still mention the brand. Pending and older historical-only engines count toward neither signal.
  expect.soft(within(mixed).queryByTitle('Mentioned in 1 of 2 answers')?.textContent).toBe('1 of 2')
  expect(within(localOnly).getByTitle('Mentioned in 0 of 1 answer').textContent).toBe('0 of 1')

  // Both signals remain visible together before opening any preview.
  expect.soft(within(mixed).queryByTitle('Cited in 1 of 1 answer, 1 not measured')?.textContent).toBe('1 of 1')
  // No engine's answer had sources: no base to count over, never "0/1 Not Cited",
  // and the badge is not toned as a miss.
  const badge = within(localOnly).getByText(CITATION_NOT_MEASURED.label)
  expect(badge.className).toContain('text-neutral')
  expect(badge.className).not.toContain('text-caution')
  expect(within(localOnly).queryByTitle(/Cited in/)).toBeNull()
  expect(within(localOnly).getByText(CITATION_NOT_MEASURED.signal)).toBeTruthy()

  openOptions()
  fireEvent.click(screen.getByRole('tab', { name: 'Citations' }))
  fireEvent.click(screen.getByRole('button', { name: 'Best widgets' }))
  const localRow = [...document.querySelectorAll<HTMLElement>('tr.query-evidence-engine-row')].find(row => within(row).queryByText('Local'))!
  expect(within(localRow).getByText(CITATION_NOT_MEASURED.label)).toBeTruthy()
  expect(within(localRow).getByText(CITATION_NOT_MEASURED.signal)).toBeTruthy()

  selectEngine('claude')
  expect(within(mixed).getAllByText('No current answer')).toHaveLength(2)
  expect(screen.getByText('Earlier check')).toBeTruthy()
  expect(screen.queryByText('First mention')).toBeNull()
  expect(screen.queryByText('First citation')).toBeNull()
})

test('a phone reads the lost and gained answers under the query, where the columns do not fit', () => {
  const check = (runId: string, day: string, answerMentioned: boolean, citationState: 'cited' | 'not-cited') =>
    ({ runId, createdAt: `2026-09-${day}T12:00:00Z`, answerMentioned, citationState })
  render(<EvidenceTable evidence={['gemini', 'openai'].map(provider => evidence('Best widgets', provider, {
    citationState: 'cited', answerMentioned: false,
    runHistory: [check('run-0', '01', true, 'not-cited'), check('run-1', '08', false, 'cited')],
  }))} />)
  const [query, mentioned, cited] = screen.getByText('Best widgets').closest('tr')!.cells
  for (const [column, line] of [[mentioned!, /^Mentioned/], [cited!, /^Cited/]] as const) {
    const moved = within(column).getByText(/lost|gained/).textContent
    expect(moved).toBe(column === mentioned ? '2 lost' : '2 gained')
    expect(within(query!).getByText(line).textContent).toContain(moved)
  }
})

test('"new query" marks only the latest sweep\'s added queries; an engine new to an old query keeps "First mention"', () => {
  const before = { runId: 'run-1', createdAt: '2026-09-29T09:41:26.139Z' }
  const latest = { runId: 'run-2', createdAt: '2026-09-29T09:59:38.415Z' }
  const mentioned = { citationState: 'not-cited' as const, answerMentioned: true }
  const claude = { provider: 'claude', model: 'claude-sonnet-4-5' }
  const gemini = { provider: 'gemini', model: 'gemini-2.5-flash' }
  const items = [
    evidence('Canonry reviews', 'claude', { ...mentioned, ...claude, sourceRunId: latest.runId, queryClass: 'branded', runHistory: [{ ...latest, ...mentioned }] }),
    evidence('Canonry reviews', 'gemini', { ...mentioned, ...gemini, sourceRunId: latest.runId, queryClass: 'branded', runHistory: [{ ...latest, ...mentioned }] }),
    evidence('Best widgets', 'claude', { ...mentioned, ...claude, sourceRunId: latest.runId, runHistory: [{ ...before, ...mentioned }, { ...latest, ...mentioned }] }),
    evidence('Widget makers nearby', 'claude', {
      ...mentioned, ...claude, sourceRunId: latest.runId, citationState: 'cited',
      runHistory: [{ ...before, ...mentioned }, { ...latest, ...mentioned, citationState: 'cited' }],
    }),
    // Gemini answered this old query for the first time in the latest sweep.
    evidence('Best widgets', 'gemini', { ...mentioned, ...gemini, sourceRunId: latest.runId, runHistory: [{ ...latest, ...mentioned }] }),
  ]

  // App mode: marks newly added queries with · New.
  render(<EvidenceTable addedQueries={['canonry reviews']} evidence={items} />)
  const appAdded = screen.getByText('Canonry reviews').closest('tr')!
  expect(within(appAdded).getByText('· New')).toBeTruthy()
  expect(within(screen.getByText('Best widgets').closest('tr')!).queryByText('· New')).toBeNull()

  // Embed mode: keeps "new query", "First mention", and empty engine change cell rules.
  cleanup()
  enableEmbed()
  render(<EvidenceTable addedQueries={['canonry reviews']} evidence={items} />)

  // Matched case-insensitively against the stored key.
  const added = screen.getByText('Canonry reviews').closest('tr')!
  expect(within(added).getByText('new query').className).toContain('query-evidence-new')
  expect(within(added).queryByText('First mention')).toBeNull()
  const old = screen.getByText('Best widgets').closest('tr')!
  expect(within(old).queryByText('new query')).toBeNull()
  expect(within(old).getByText('Still mentioned')).toBeTruthy()
  expect(within(old).getByText('Unchanged')).toBeTruthy()
  const changed = screen.getByText('Widget makers nearby').closest('tr')!
  expect(within(changed).getByText('New citation')).toBeTruthy()
  expect(within(changed).queryByText('Unchanged')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Best widgets' }))
  expect(within(old).queryByText('Unchanged')).toBeNull()
  const engineRows = [...document.querySelectorAll<HTMLTableRowElement>('tr.query-evidence-engine-row')]
  expect(within(engineRows[0]!).getByRole('cell', { name: /^Claude claude-sonnet-4-5 Mention history across 2 runs/ })).toBeTruthy()
  expect(within(engineRows[1]!).getByRole('cell', { name: /^Gemini gemini-2\.5-flash Mention history across 1 run/ })).toBeTruthy()
  const [steady, first] = engineRows.map(row => within(row.querySelector<HTMLElement>('.evidence-change-cell')!))
  expect(steady!.getByText('Unchanged')).toBeTruthy()
  expect(steady!.getByText('Still mentioned')).toBeTruthy()
  expect(steady!.getByText('No citation')).toBeTruthy()
  expect(first!.getByText('First mention')).toBeTruthy()
  expect(first!.getByText('No citation')).toBeTruthy()
  expect(first!.queryByText('Unchanged')).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Best widgets' }))
  fireEvent.click(screen.getByRole('button', { name: 'Canonry reviews' }))
  // Every engine is new with the query, so its rows repeat no "First mention".
  expect([...document.querySelectorAll('tr.query-evidence-engine-row .evidence-change-cell')].map(cell => cell.textContent)).toEqual(['', ''])
  // A narrow embed hides an empty change cell by :empty, so it holds no nodes at all.
  expect([...document.querySelectorAll('tr.query-evidence-engine-row .evidence-change-cell')].map(cell => cell.matches(':empty'))).toEqual([true, true])
  expect(document.querySelector('tr.query-evidence-row .evidence-change-cell')!.matches(':empty')).toBe(false)
  expect(screen.queryAllByText('new query')).toHaveLength(1)
})

const sourceUrl = 'https://northwind.example/widgets'

function answerDisclosure(scope: HTMLElement = document.body): HTMLDetailsElement {
  const summary = within(scope).getByText('Answer text', { selector: 'summary' })
  expect(summary.parentElement?.tagName).toBe('DETAILS')
  return summary.parentElement as HTMLDetailsElement
}

function expectFormattedAnswer(disclosure: HTMLDetailsElement | null) {
  const brand = screen.getByText('Northwind', { selector: 'mark' })
  expect(brand.className).toContain('answer-highlight-brand')
  expect(brand.closest('details')).toBe(disclosure)
  expect(brand.closest('strong')).toBeTruthy()
  expect(brand.closest('p')?.textContent).toBe('Northwind supports local teams.')
  expect(screen.getByRole('heading', { name: 'Local agencies', level: 4 })).toBeTruthy()
  expect(screen.getByText('Technical reviews').closest('li')).toBeTruthy()
  expect(screen.getByText('Content planning').closest('li')).toBeTruthy()
  expect(screen.getByText('Compare their services.').closest('p')?.textContent).toBe('Compare their services.')
}

test('switching tabs keeps the formatted answer while giving sources precedence only for citations', () => {
  enableEmbed()
  render(<EvidenceTable evidence={[evidence('Best widgets', 'gemini', {
    answerSnippet: '# Local agencies\n\n**Northwind** supports local teams.\n\n- Technical reviews\n- Content planning\n\nCompare their services.',
    answerMentioned: true, matchedTerms: ['Northwind'], citationState: 'cited',
    citedDomains: ['northwind.example'], evidenceUrls: [sourceUrl],
    groundingSources: [{ uri: sourceUrl, title: 'Northwind widgets' }],
  })]} />)
  const query = screen.getByRole('button', { name: 'Best widgets' })
  fireEvent.click(query)
  expectFormattedAnswer(null)
  openOptions()
  fireEvent.click(screen.getByRole('tab', { name: 'Citations' }))
  expect(query.getAttribute('aria-expanded')).toBe('true')
  const link = screen.getByRole('link', { name: sourceUrl })
  expect(link.getAttribute('href')).toBe(sourceUrl)
  expect(screen.getByText('Northwind widgets')).toBeTruthy()
  const details = answerDisclosure()
  expect(details.open).toBe(false)
  expect(link.closest('details')).toBeNull()
  expect(link.compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  expect(screen.queryByText('Northwind', { exact: true })).toBeNull()

  fireEvent.click(screen.getByText('Answer text', { selector: 'summary' }))
  expect(details.open).toBe(true)
  expectFormattedAnswer(details)
  fireEvent.click(screen.getByText('Answer text', { selector: 'summary' }))
  expect(details.open).toBe(false)
  fireEvent.click(screen.getByText('Answer text', { selector: 'summary' }))
  expect(details.open).toBe(true)
  fireEvent.click(screen.getByRole('tab', { name: 'Mentions' }))
  expect(screen.queryByText('Answer text', { selector: 'summary' })).toBeNull()
  expect(screen.getByText('Northwind', { exact: true }).closest('details')).toBeNull()

  fireEvent.click(screen.getByRole('tab', { name: 'Citations' }))
  expect(answerDisclosure().open).toBe(false)
})

test('each engine shows only its own recorded sources and distinguishes missing data from unmeasured citations', () => {
  enableEmbed()
  const query = 'Best widgets'
  const thirdPartyUrl = 'https://reviews.example/widgets'
  const groundingUrl = 'https://research.example/widgets'
  const unsafeUrl = 'javascript:alert(1)'
  const answer = { answerSnippet: 'Northwind makes widgets for local businesses.', matchedTerms: ['Northwind'], answerMentioned: true }
  render(<EvidenceTable evidence={[
    evidence(query, 'gemini', {
      citationState: 'not-cited', citedDomains: ['reviews.example'], evidenceUrls: [thirdPartyUrl, unsafeUrl],
      groundingSources: [{ uri: groundingUrl, title: 'Other grounding evidence' }, { uri: unsafeUrl, title: 'Recorded unsafe source' }],
    }),
    evidence(query, 'claude', {
      ...answer, citedDomains: ['research.example'], groundingSources: [{ uri: groundingUrl, title: 'Grounding evidence' }],
    }),
    evidence(query, 'openai', { ...answer, citationState: 'cited', citedDomains: ['northwind.example'] }),
    evidence(query, 'muse', {
      ...answer, citationState: 'cited',
      mergedSources: [{ snapshotId: 'other', domains: ['other.northwind.example'], links: [] }],
    }),
    evidence(query, 'perplexity', answer),
    evidence(query, 'local', { ...answer, citationState: 'not-measured' }),
  ]} />)
  openOptions()
  fireEvent.click(screen.getByRole('tab', { name: 'Citations' }))
  fireEvent.click(screen.getByRole('button', { name: query }))
  // Each expanded engine's answer occupies the next table row.
  const preview = (name: string) => [...document.querySelectorAll<HTMLElement>('tr.query-evidence-engine-row')]
    .find(row => within(row).queryByText(name))!.nextElementSibling as HTMLElement

  const cited = within(preview('Gemini'))
  expect(cited.getByText('Cited sources')).toBeTruthy()
  expect(cited.getByText('No answer text captured for this run.')).toBeTruthy()
  expect(cited.getByRole('link', { name: thirdPartyUrl }).getAttribute('href')).toBe(thirdPartyUrl)
  expect(cited.queryByText(groundingUrl)).toBeNull()
  expect(cited.getByText('Recorded unsafe source')).toBeTruthy()
  expect(cited.getByText(unsafeUrl).closest('a')).toBeNull()
  expect(cited.queryByRole('link', { name: unsafeUrl })).toBeNull()

  const grounded = within(preview('Claude'))
  expect(grounded.getByText('Grounding sources')).toBeTruthy()
  expect(grounded.queryByText('Cited sources')).toBeNull()
  expect(grounded.getByRole('link', { name: groundingUrl }).getAttribute('href')).toBe(groundingUrl)
  expect(grounded.getByText('Grounding evidence')).toBeTruthy()
  const domain = within(preview('OpenAI')).getByText('northwind.example')
  const merged = within(preview('Muse'))
  expect(merged.getByText(/another answer to this merged query/)).toBeTruthy()
  expect(merged.getByText('other.northwind.example')).toBeTruthy()
  expect(merged.queryByText('No cited sources captured for this run.')).toBeNull()
  expect(domain.closest('a')).toBeNull()
  expect(domain.closest('details')).toBeNull()

  const empty = within(preview('Perplexity'))
  expect(empty.getByText('No cited sources captured for this run.')).toBeTruthy()
  const local = within(preview('Local'))
  expect(local.getByText('Sources', { selector: 'p' })).toBeTruthy()
  expect(local.getByText(CITATION_NOT_MEASURED.sources)).toBeTruthy()
  expect(local.queryByText('No cited sources captured for this run.')).toBeNull()
  for (const provider of ['OpenAI', 'Claude', 'Perplexity', 'Local']) {
    expect(answerDisclosure(preview(provider)).open, provider).toBe(false)
  }
  fireEvent.click(empty.getByText('Answer text', { selector: 'summary' }))
  expect(empty.getByText('Northwind').closest('details')).toBe(answerDisclosure(preview('Perplexity')))
  expect(answerDisclosure(preview('Local')).open).toBe(false)
})

test('saved URLs without grounding keep their order, expansion and independent competitor status', () => {
  enableEmbed()
  const competitorUrl = 'https://www.rival.example/widgets'
  const mentionOnlyUrl = 'https://mentioned.example/widgets'
  const urls = [competitorUrl, mentionOnlyUrl, ...Array.from({ length: 5 }, (_, i) => `https://northwind.example/source-${i}`)]
  render(<EvidenceTable evidence={[evidence('Best widgets', 'gemini', {
    citationState: 'cited', answerSnippet: 'Mentioned makes widgets.',
    evidenceUrls: urls, citedDomains: ['rival.example', 'mentioned.example', 'northwind.example'],
    citedCompetitorDomains: ['rival.example'], mentionedCompetitorDomains: ['mentioned.example'],
  })]} competitors={[{ domain: 'mentioned.example', label: 'Mentioned & Co' }]} />)
  openOptions()
  fireEvent.click(screen.getByRole('tab', { name: 'Citations' }))
  fireEvent.click(screen.getByRole('button', { name: 'Best widgets' }))
  expect(answerDisclosure().open).toBe(false)
  const competitorSource = screen.getByRole('link', { name: competitorUrl }).closest('li')!
  expect(within(competitorSource).getByText(/competitor source/i)).toBeTruthy()
  const mentionOnlySource = screen.getByRole('link', { name: mentionOnlyUrl }).closest('li')!
  expect(within(mentionOnlySource).queryByText(/competitor source/i)).toBeNull()
  expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(urls.slice(0, 6))
  expect(screen.queryByRole('link', { name: urls[6] })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'View all sources' }))
  expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(urls)
  expect(openEvidence).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'Show fewer sources' }))
  expect(screen.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(urls.slice(0, 6))
  // The answer calls a competitor by the name every page gives it. Sources are listed by address.
  fireEvent.click(within(answerDisclosure()).getByText('Answer text', { selector: 'summary' }))
  expect(within(answerDisclosure()).getByText('Competitors in answer').nextElementSibling?.textContent).toBe('Mentioned & Co')
})
