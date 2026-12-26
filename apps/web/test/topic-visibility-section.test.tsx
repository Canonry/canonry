import { afterEach, describe, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { visibilityStatsDtoSchema, type VisibilityStatsDto } from '@canonry/canonry-contracts'

import { TopicVisibilitySection } from '../src/components/project/TopicVisibilitySection.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

afterEach(cleanup)

type Row = NonNullable<VisibilityStatsDto['byTopic']>['rows'][number]
type Engine = Row['providers'][number]

const OBSERVED = '2026-12-01T10:00:00.000Z'
const ZERO = { total: 0, citationNotMeasured: 0, checked: 0, mentioned: 0, cited: 0, mentionRate: null, citedRate: null }

function engine(provider: string, counts: Partial<Engine> = {}): Engine {
  return {
    provider, total: 4, citationNotMeasured: 0, checked: 4, mentioned: 2, cited: 1, mentionRate: 0.5, citedRate: 0.25,
    citationMeasured: 4, firstObserved: OBSERVED, lastObserved: OBSERVED, ...counts,
  }
}

function row(name: string, topicId: string | null, counts: Partial<Row> = {}): Row {
  return {
    topicId, name, queryCount: 2, otherClassQueryCount: 0,
    total: 8, citationNotMeasured: 0, checked: 8, mentioned: 4, cited: 2, mentionRate: 0.5, citedRate: 0.25,
    citationMeasured: 8, firstObserved: OBSERVED, lastObserved: OBSERVED,
    providers: [engine('openai'), engine('gemini')],
    ...counts,
  }
}

/** A wire-valid response: parsed by the API's own schema, so a fixture cannot drift from the contract. */
function stats(rows: Row[], options: { queryClass?: 'branded' | 'non-brand' | 'pooled'; runCount?: number; lastRuns?: number | null; since?: string | null } = {}): VisibilityStatsDto {
  return visibilityStatsDtoSchema.parse({
    project: 'demo',
    groupBy: 'topic',
    window: { since: options.since ?? null, until: null, lastRuns: options.lastRuns === undefined ? 1 : options.lastRuns, runCount: options.runCount ?? 1 },
    totals: ZERO,
    queries: [],
    byTopic: { membership: 'current', queryClass: options.queryClass ?? 'non-brand', rows },
  })
}

function defaultRows(): Row[] {
  return [
    // Deliberately not mentioned / checked: the card shows the API's rate as it comes.
    row('Therapy', 'topic-therapy', {
      queryCount: 3, otherClassQueryCount: 2, total: 9, checked: 7, mentioned: 3, mentionRate: 0.43,
      citationNotMeasured: 4, citationMeasured: 5, cited: 2, citedRate: 0.4,
      providers: [engine('openai', { mentioned: 3, mentionRate: 0.75 }), engine('local', { total: 5, checked: 3, mentioned: 0, mentionRate: 0, citationNotMeasured: 5, citationMeasured: 0, cited: 0, citedRate: null })],
    }),
    row('Urgent care', 'topic-urgent-care', { queryCount: 0, ...ZERO, citationMeasured: 0, firstObserved: null, lastObserved: null, providers: [] }),
    row('Unassigned', null, { queryCount: 1, total: 2, checked: 0, mentioned: 0, mentionRate: null, citationNotMeasured: 2, citationMeasured: 0, cited: 0, citedRate: null, providers: [] }),
  ]
}

interface StatsRead { path: string; params: URLSearchParams }

function installStats(respond: (params: URLSearchParams) => Response = () => jsonResponse(stats(defaultRows()))) {
  const reads: StatsRead[] = []
  const restore = mockFetch((url) => {
    const parsed = new URL(url)
    if (parsed.pathname !== '/api/v1/projects/demo/visibility-stats') throw new Error(`Unexpected fetch: ${parsed.pathname}`)
    reads.push({ path: parsed.pathname, params: parsed.searchParams })
    return respond(parsed.searchParams)
  })
  onTestFinished(restore)
  return reads
}

function renderCard({ viewer = false }: { viewer?: boolean } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => queryClient.clear())
  const onQueryClassChange = vi.fn()
  function view(queryClass: 'non-brand' | 'branded') {
    const card = <QueryClientProvider client={queryClient}><TopicVisibilitySection projectName="demo" revision="run-1" queryClass={queryClass} onQueryClassChange={onQueryClassChange} /></QueryClientProvider>
    return viewer ? <AccountProvider account={{ name: 'viewer', role: 'viewer' }}>{card}</AccountProvider> : card
  }
  const { rerender } = render(view('non-brand'))
  return { onQueryClassChange, select: (queryClass: 'non-brand' | 'branded') => rerender(view(queryClass)) }
}

function topicRow(table: HTMLElement, name: string): HTMLElement {
  return within(table).getByRole('rowheader', { name: new RegExp(`^${name}`) }).closest('tr')!
}

function rowHeaders(table: HTMLElement): string[] {
  return within(table).getAllByRole('rowheader').map(header => header.textContent ?? '')
}

describe('By topic', () => {
  test('reads the latest check by topic, non-brand by default, and shows a closed topic as its two rates', async () => {
    const reads = installStats()
    renderCard()

    const table = await screen.findByRole('table', { name: 'By topic, non-brand queries' })
    expect(reads[0]!.params.get('groupBy')).toBe('topic')
    expect(reads[0]!.params.get('queryClass')).toBe('non-brand')
    expect(reads[0]!.params.get('lastRuns')).toBe('1')
    expect(reads[0]!.params.has('topic')).toBe(false)
    expect(screen.getByText('Non-brand queries')).toBeTruthy()

    const therapy = topicRow(table, 'Therapy')
    const [mentioned, cited] = within(therapy).getAllByRole('cell')
    // The rate is the API's own; its answers and class stay in the accessible text, out of sight until it opens.
    expect(mentioned!.textContent).toBe('3 of 7 checked answers 43.0%, non-brand queries')
    // Cited's base is the answers whose engine returns sources; the API's count of the rest says why it is smaller.
    expect(cited!.textContent).toBe('2 of 5 answers, 4 not measured 40.0%, non-brand queries')
    expect(within(mentioned!).getByText('3 of 7 checked answers').classList.contains('sr-only')).toBe(true)
    expect(within(cited!).getByText('2 of 5 answers, 4 not measured').classList.contains('sr-only')).toBe(true)
    expect(within(therapy).queryByText('3 non-brand queries')).toBeNull()
    // Topics first, in the API's order, then Unassigned.
    expect(rowHeaders(table)).toEqual(['Therapy', 'Urgent care', 'Unassigned'])
  })

  test('says why a figure is empty instead of showing 0%', async () => {
    installStats()
    renderCard()
    const table = await screen.findByRole('table', { name: 'By topic, non-brand queries' })

    // A topic with no queries in this class has nothing to open: one note says why.
    const urgentCare = topicRow(table, 'Urgent care')
    expect(within(urgentCare).queryByRole('button')).toBeNull()
    expect(within(urgentCare).getByText('No queries yet')).toBeTruthy()
    const unassigned = topicRow(table, 'Unassigned')
    expect(within(unassigned).getByText('Not checked')).toBeTruthy()
    expect(within(unassigned).getByText('Not measured')).toBeTruthy()
    for (const empty of [urgentCare, unassigned]) expect(within(empty).queryByText(/%/)).toBeNull()
  })

  test('opens a topic to its answer counts and one row per engine, and leads to its queries in the other class', async () => {
    const reads = installStats(params => jsonResponse(stats(defaultRows(), { queryClass: params.get('queryClass') === 'branded' ? 'branded' : 'non-brand' })))
    const { select, onQueryClassChange } = renderCard()
    const table = await screen.findByRole('table', { name: 'By topic, non-brand queries' })
    expect(within(table).queryByRole('rowheader', { name: 'OpenAI' })).toBeNull()

    const toggle = within(table).getByRole('button', { name: 'Therapy' })
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const therapy = topicRow(table, 'Therapy')
    expect(within(therapy).getByText('3 non-brand queries')).toBeTruthy()
    expect(within(therapy).getByText('3 of 7 checked answers').classList.contains('sr-only')).toBe(false)
    expect(within(therapy).getByText('2 of 5 answers, 4 not measured').classList.contains('sr-only')).toBe(false)
    const openai = within(table).getByRole('rowheader', { name: 'OpenAI' }).closest('tr')!
    expect(within(openai).getByText('75.0%')).toBeTruthy()
    expect(within(openai).getByText('3 of 4 answers')).toBeTruthy()
    expect(within(openai).queryByText(/not measured/)).toBeNull()
    const local = within(table).getByRole('rowheader', { name: 'Local' }).closest('tr')!
    expect(within(local).getByText('0%')).toBeTruthy()
    expect(within(local).getByText('0 of 3 checked answers')).toBeTruthy()
    expect(within(local).getByText('Not measured')).toBeTruthy()

    // The topic's queries in the other class are one click away, and the topic stays open there.
    fireEvent.click(within(table).getByRole('button', { name: 'Plus 2 branded queries: show Branded' }))
    expect(onQueryClassChange).toHaveBeenCalledWith('branded')
    select('branded')
    const branded = await screen.findByRole('table', { name: 'By topic, branded queries' })
    expect(reads.map(read => read.params.get('queryClass'))).toEqual(['non-brand', 'branded'])
    expect(within(branded).getByRole('button', { name: 'Therapy' }).getAttribute('aria-expanded')).toBe('true')
    expect(within(branded).getByRole('button', { name: 'Plus 2 non-brand queries: show Non-brand' })).toBeTruthy()

    fireEvent.click(within(branded).getByRole('button', { name: 'Unassigned' }))
    expect(within(branded).getByText('No answers in this window.')).toBeTruthy()
    fireEvent.click(within(branded).getByRole('button', { name: 'Therapy' }))
    expect(within(branded).queryByRole('rowheader', { name: 'OpenAI' })).toBeNull()
  })

  test('leaves out an Unassigned row with no queries in either class, and keeps every topic', async () => {
    const empty = { ...ZERO, queryCount: 0, citationMeasured: 0, firstObserved: null, lastObserved: null, providers: [] }
    installStats(params => {
      const branded = params.get('queryClass') === 'branded'
      return jsonResponse(stats([
        row('Therapy', 'topic-therapy'),
        row('Pediatrics', 'topic-pediatrics', empty),
        // Under Branded, Unassigned still holds two non-brand queries.
        row('Unassigned', null, branded ? { ...empty, otherClassQueryCount: 2 } : empty),
      ], { queryClass: branded ? 'branded' : 'non-brand' }))
    })
    const { select, onQueryClassChange } = renderCard()
    const table = await screen.findByRole('table', { name: 'By topic, non-brand queries' })
    expect(rowHeaders(table)).toEqual(['Therapy', 'Pediatrics'])

    select('branded')
    const branded = await screen.findByRole('table', { name: 'By topic, branded queries' })
    expect(rowHeaders(branded)).toEqual(['Therapy', 'Pediatrics', 'Unassigned'])
    expect(within(topicRow(branded, 'Pediatrics')).getByText('No queries yet')).toBeTruthy()

    // A topic empty in this class still says how many queries it has in the other, and leads there.
    fireEvent.click(within(topicRow(branded, 'Unassigned')).getByRole('button', { name: '2 non-brand queries only: show Non-brand' }))
    expect(onQueryClassChange).toHaveBeenCalledWith('non-brand')
    select('non-brand')
    expect(await screen.findByRole('table', { name: 'By topic, non-brand queries' })).toBeTruthy()
  })

  test('asks only for branded or non-brand, and labels a pooled answer from the response', async () => {
    const reads = installStats(params => jsonResponse(stats(defaultRows(), {
      queryClass: params.get('queryClass') === 'branded' ? 'pooled' : 'non-brand',
    })))
    const { select } = renderCard()
    await screen.findByRole('table', { name: 'By topic, non-brand queries' })

    select('branded')
    await screen.findByRole('table', { name: 'By topic, all queries' })
    expect(reads.map(read => read.params.get('queryClass'))).toEqual(['non-brand', 'branded'])
    expect(screen.getByText('All queries')).toBeTruthy()
    // A pooled project has no class to choose, so the control steps aside.
    expect(screen.queryByRole('radiogroup', { name: 'Query type' })).toBeNull()
    expect(screen.getByRole('button', { name: /no brand name to split branded from non-brand/ })).toBeTruthy()
    const pooled = screen.getByRole('table', { name: 'By topic, all queries' })
    expect(within(topicRow(pooled, 'Therapy')).getAllByRole('cell')[0]!.textContent).toBe('3 of 7 checked answers 43.0%, all queries')
    fireEvent.click(within(pooled).getByRole('button', { name: 'Therapy' }))
    expect(within(pooled).getByText('3 queries')).toBeTruthy()
    // Pooled has no other class to lead to, whatever the row's other-class count says.
    expect(within(pooled).queryByRole('button', { name: /^Plus / })).toBeNull()
  })

  test('labels a longer window as read through each query’s topic today', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-08T15:00:00.000Z') })
    onTestFinished(() => { vi.useRealTimers() })
    const reads = installStats(params => jsonResponse(stats(defaultRows(), params.has('since')
      ? { since: params.get('since'), lastRuns: null, runCount: 12 }
      : {})))
    renderCard()
    await screen.findByRole('table', { name: 'By topic, non-brand queries' })
    expect(screen.queryByText(/^\d+ checks?$/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Grouped by today’s topics/ })).toBeNull()

    fireEvent.click(screen.getByRole('radio', { name: '30 days' }))
    await screen.findByText('12 checks')
    const read = reads.at(-1)!.params
    expect(read.get('since')).toBe('2026-11-08')
    expect(read.has('lastRuns')).toBe(false)
    expect(screen.getByRole('button', { name: 'Grouped by today’s topics: earlier answers count under the topic each query is in today.' })).toBeTruthy()
  })

  test('a window with no checks says so and keeps its controls', async () => {
    installStats(params => jsonResponse(stats(defaultRows(), params.has('since') ? { since: params.get('since'), lastRuns: null, runCount: 0 } : {})))
    renderCard()
    await screen.findByRole('table', { name: 'By topic, non-brand queries' })
    fireEvent.click(screen.getByRole('radio', { name: '90 days' }))
    expect(await screen.findByText('No checks in the last 90 days.')).toBeTruthy()
    expect(screen.queryByRole('table')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: 'Latest check' }))
    expect(await screen.findByRole('table', { name: 'By topic, non-brand queries' })).toBeTruthy()
  })

  test.each([false, true])('without topics, the optional report disappears after a successful read (viewer %s)', async viewer => {
    installStats(() => jsonResponse(stats([row('Unassigned', null)])))
    renderCard({ viewer })
    expect(screen.getByText('Loading topic results…')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('Loading topic results…')).toBeNull())
    expect(screen.queryByRole('heading', { name: 'By topic' })).toBeNull()
    expect(screen.queryByRole('table')).toBeNull()
  })

  test('a failed read names the problem and retries', async () => {
    let fail = true
    installStats(() => fail
      ? jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Stats are offline' } }, 500)
      : jsonResponse(stats(defaultRows())))
    renderCard()
    expect(await screen.findByText('Could not load topic results: Stats are offline')).toBeTruthy()
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    await waitFor(() => expect(screen.getByRole('table', { name: 'By topic, non-brand queries' })).toBeTruthy())
  })
})
