import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import { EvidenceTable } from '../src/components/project/EvidenceTable.js'
import { createDashboardFixture } from '../src/mock-data.js'
import type { CitationInsightVm } from '../src/view-models.js'

const { openEvidence } = vi.hoisted(() => ({ openEvidence: vi.fn() }))
vi.mock('../src/hooks/use-drawer.js', () => ({ useDrawer: () => ({ openEvidence }) }))

afterEach(() => { cleanup(); vi.clearAllMocks() })

function evidence(query: string, provider: string, overrides: Partial<CitationInsightVm> = {}): CitationInsightVm {
  const seed = createDashboardFixture({}).dashboard.projects[0]!.visibilityEvidence[0]!
  return { ...seed, id: `${query}-${provider}`, query, provider, queryClass: 'non-brand', ...overrides }
}

function selectEngine(provider: string) {
  fireEvent.change(screen.getByRole('combobox', { name: 'Answer engine' }), { target: { value: provider } })
}

test('keeps direct Gemini and two OpenRouter models independently selectable with their saved answers', () => {
  const first = 'openrouter:google/gemini-model'
  const second = 'openrouter:anthropic/claude-model'
  render(<EvidenceTable evidence={[
    evidence('Best widgets', 'gemini'), evidence('Best widgets', first), evidence('Best widgets', second),
  ]} />)
  expect(screen.getByRole('option', { name: 'Gemini' })).toHaveProperty('value', 'gemini')
  expect(screen.getByRole('option', { name: 'Gemini Model via OpenRouter' })).toHaveProperty('value', first)
  expect(screen.getByRole('option', { name: 'Claude Model via OpenRouter' })).toHaveProperty('value', second)
  selectEngine(second)
  fireEvent.click(screen.getByRole('button', { name: 'Best widgets', exact: true }))
  expect(within(screen.getByRole('button', { name: 'View', exact: true }).closest('tr')!).getByText('Claude Model via OpenRouter')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'View', exact: true }))
  expect(openEvidence).toHaveBeenCalledWith(`Best widgets-${second}`)
})

test('filters engine evidence before grouping, including counts, history, both signals and answer actions', () => {
  const history = { runId: 'run-1', createdAt: '2026-09-01T12:00:00Z' }
  render(<EvidenceTable evidence={[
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
  ]} />)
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
  fireEvent.click(screen.getByRole('button', { name: 'Evidence options' }))
  fireEvent.click(screen.getByRole('tab', { name: 'Citations' }))
  expect(within(row).getByTitle('Cited in 0 of 1 answer').textContent).toBe('0 of 1')
  fireEvent.click(screen.getByRole('button', { name: 'Best widgets', exact: true }))
  fireEvent.click(screen.getByRole('button', { name: 'View', exact: true }))
  expect(openEvidence).toHaveBeenCalledWith('Best widgets-claude', 'sources')
  selectEngine('')
  expect(within(row).getByTitle('Cited in 1 of 2 answers').textContent).toBe('1 of 2')
  expect(screen.getByText('Gemini only')).toBeTruthy()
})

test('engine selection composes with class, search and location grouping', () => {
  const items = [
    evidence('Best widgets', 'claude', { id: 'claude-east', location: 'East' }),
    evidence('Best widgets', 'claude', { id: 'claude-west', location: 'West' }),
    evidence('Best widgets', 'gemini', { location: 'East' }),
    evidence('Northwind widgets', 'claude', { queryClass: 'branded', location: 'East' }),
    evidence('Imported widgets', 'custom-engine', { queryClass: null, location: 'East' }),
  ]
  const { rerender } = render(<EvidenceTable compareLocations queryClass="non-brand" evidence={items} />)
  selectEngine('claude')
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a query' }), { target: { value: 'widgets' } })
  expect(screen.getAllByText('Best widgets')).toHaveLength(2)
  expect(screen.queryByText('Northwind widgets')).toBeNull()
  expect(screen.queryByText('Imported widgets')).toBeNull()
  const rows = screen.getAllByText('Best widgets').map(query => query.closest('tr')!)
  expect(within(rows[0]!).getByText('East')).toBeTruthy()
  expect(within(rows[1]!).getByText('West')).toBeTruthy()
  for (const row of rows) expect(within(row).queryByText('Gemini')).toBeNull()
  selectEngine('custom-engine')
  expect(screen.getByText('No tracked queries match this filter.')).toBeTruthy()
  rerender(<EvidenceTable compareLocations queryClass="unknown" evidence={items} />)
  expect(screen.getByText('Imported widgets')).toBeTruthy()
})

test.each([
  ['engine name', 'claude'],
  ['location', 'East'],
  ['answer text', 'unicorn'],
  ['source URL', 'https://hotel.example/rooms'],
])('query search ignores %s unless it appears in the query text', (_field, term) => {
  const metadata: Partial<CitationInsightVm> = {
    location: 'East',
    answerSnippet: 'The answer recommends a unicorn hotel.',
    evidenceUrls: ['https://hotel.example/rooms'],
    groundingSources: [{ uri: 'https://hotel.example/rooms', title: 'Hotel rooms' }],
  }
  const matchingQuery = `Find ${term} recommendations`
  render(<EvidenceTable compareLocations queryClass="non-brand" evidence={[
    evidence('Best widgets', 'claude', metadata),
    evidence(matchingQuery, 'claude', metadata),
    evidence(matchingQuery, 'gemini', metadata),
  ]} />)
  selectEngine('claude')
  fireEvent.change(screen.getByRole('searchbox', { name: 'Find a query' }), { target: { value: term } })
  expect(screen.queryByText('Best widgets')).toBeNull()
  const row = screen.getByText(matchingQuery).closest('tr')!
  expect(within(row).queryByText('Gemini')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: matchingQuery, exact: true }))
  fireEvent.click(screen.getByRole('button', { name: 'View', exact: true }))
  expect(openEvidence).toHaveBeenCalledWith(`${matchingQuery}-claude`)
})

test('changing engines returns to the first page and keeps the signal selection', () => {
  render(<EvidenceTable evidence={['claude', 'gemini'].flatMap(provider =>
    Array.from({ length: 30 }, (_, i) => evidence(`Widget ${provider} ${i}`, provider)),
  )} />)
  fireEvent.click(screen.getByRole('button', { name: 'Next' }))
  fireEvent.click(screen.getByRole('button', { name: 'Evidence options' }))
  fireEvent.click(screen.getByRole('tab', { name: 'Citations' }))
  selectEngine('gemini')
  expect(screen.getByText('Widget gemini 0')).toBeTruthy()
  expect(screen.queryByText('Widget gemini 29')).toBeNull()
  expect(screen.getByRole('tab', { name: 'Citations' }).getAttribute('aria-selected')).toBe('true')
})

test('keeps the engine control recoverable when location or data changes remove its evidence', () => {
  const { rerender } = render(<EvidenceTable evidence={[evidence('Best widgets', 'claude')]} />)
  selectEngine('claude')
  rerender(<EvidenceTable evidence={[]} />)
  expect(screen.getByRole('combobox', { name: 'Answer engine' })).toHaveProperty('value', 'claude')
  expect(screen.getByText('No tracked queries match this filter.')).toBeTruthy()
  rerender(<EvidenceTable evidence={[evidence('Other widgets', 'gemini')]} />)
  expect(screen.queryByText('Other widgets')).toBeNull()
  selectEngine('')
  expect(screen.getByText('Other widgets')).toBeTruthy()
})

test('a saved query before its first check adds no engine, result or answer action', () => {
  render(<EvidenceTable evidence={[
    evidence('Pending query', '', {
      citationState: 'pending', visibilityState: 'pending', runHistory: [], answerSnippet: '',
      sourceSnapshotId: null, sourceRunId: null, answerMentioned: undefined,
    }),
    evidence('Measured query', 'claude'),
  ]} />)
  const selector = screen.getByRole('combobox', { name: 'Answer engine' })
  expect(within(selector).getAllByRole('option').map(option => option.textContent)).toEqual(['All engines', 'Claude'])
  const pending = screen.getByRole('button', { name: 'Pending query' })
  fireEvent.click(pending)
  fireEvent.click(screen.getByRole('button', { name: 'Evidence options' }))
  for (const signal of ['Mentions', 'Citations']) {
    fireEvent.click(screen.getByRole('tab', { name: signal }))
    expect(within(pending.closest('tr')!).queryByTitle(/(Mentioned|Cited) in \d/)).toBeNull()
    expect(screen.getByText(/answers will appear after the first check/i)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'View' })).toBeNull()
  }
  selectEngine('claude')
  expect(screen.queryByText('Pending query')).toBeNull()
  expect(screen.getByText('Measured query')).toBeTruthy()
  selectEngine('')
  expect(screen.getByText('Pending query')).toBeTruthy()
})

test('an engine that returns no sources reads Not measured and stays out of the cited count', () => {
  const run = { runId: 'run-1', createdAt: '2026-09-01T12:00:00Z' }
  render(<EvidenceTable evidence={[
    evidence('Best widgets', 'local', {
      citationState: 'not-measured', answerMentioned: true, visibilityState: 'visible',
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
    evidence('Local only', 'local', {
      citationState: 'not-measured', answerMentioned: false, visibilityState: 'not-visible',
      runHistory: [{ ...run, citationState: 'not-measured', answerMentioned: false }],
    }),
  ]} />)
  const mixed = screen.getByText('Best widgets').closest('tr')!
  const localOnly = screen.getByText('Local only').closest('tr')!
  // The older Claude answer contributes to neither current count.
  expect(within(mixed).getByTitle('Mentioned in 1 of 2 answers').textContent).toBe('1 of 2')
  expect(within(localOnly).getByTitle('Mentioned in 0 of 1 answer').textContent).toBe('0 of 1')

  // Both signals remain visible together before opening any preview.
  expect(within(mixed).getByTitle('Cited in 1 of 1 answer, 1 not measured').textContent).toBe('1 of 1')
  // No engine's answer had sources: no base to count over, never "0/1 Not Cited",
  // and the badge is not toned as a miss.
  const badge = within(localOnly).getByText('Not measured')
  expect(badge.className).toContain('text-neutral')
  expect(badge.className).not.toContain('text-caution')
  expect(within(localOnly).queryByTitle(/Cited in/)).toBeNull()
  expect(within(localOnly).getByText('Citation not measured')).toBeTruthy()

  fireEvent.click(screen.getByRole('button', { name: 'Evidence options' }))
  fireEvent.click(screen.getByRole('tab', { name: 'Citations' }))
  fireEvent.click(screen.getByRole('button', { name: 'Best widgets', exact: true }))
  const localRow = [...document.querySelectorAll<HTMLElement>('tr.query-evidence-engine-row')].find(row => within(row).queryByText('Local'))!
  expect(within(localRow).getByText('Not measured')).toBeTruthy()
  expect(within(localRow).getByText('Citation not measured')).toBeTruthy()
  selectEngine('claude')
  expect(within(mixed).getAllByText('No current answer')).toHaveLength(2)
  expect(screen.getByText('Earlier check')).toBeTruthy()
  expect(screen.queryByText('First mention')).toBeNull()
  expect(screen.queryByText('First citation')).toBeNull()
  expect(screen.queryByRole('button', { name: 'View', exact: true })).toBeNull()
})
