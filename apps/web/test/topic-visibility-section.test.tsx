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

function renderCard({ viewer = false, onManageTopics }: { viewer?: boolean; onManageTopics?: () => void } = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => queryClient.clear())
  const card = <QueryClientProvider client={queryClient}><TopicVisibilitySection projectName="demo" revision="run-1" onManageTopics={onManageTopics} /></QueryClientProvider>
  return render(viewer ? <AccountProvider account={{ name: 'viewer', role: 'viewer' }}>{card}</AccountProvider> : card)
}

function topicRow(table: HTMLElement, name: string): HTMLElement {
  return within(table).getByRole('button', { name }).closest('tr')!
}

describe('By topic', () => {
  test('reads the latest check by topic, non-brand by default, and shows each rate beside its own base', async () => {
    const reads = installStats()
    renderCard()

    const table = await screen.findByRole('table', { name: 'By topic, non-brand queries' })
    expect(reads[0]!.params.get('groupBy')).toBe('topic')
    expect(reads[0]!.params.get('queryClass')).toBe('non-brand')
    expect(reads[0]!.params.get('lastRuns')).toBe('1')
    expect(reads[0]!.params.has('topic')).toBe(false)
    expect(screen.getByText('Non-brand queries')).toBeTruthy()

    const therapy = topicRow(table, 'Therapy')
    expect(within(therapy).getByText('3 non-brand queries')).toBeTruthy()
    expect(within(therapy).getByText('43.0%')).toBeTruthy()
    expect(within(therapy).getByText('3 of 7 checked answers')).toBeTruthy()
    expect(within(therapy).getByText('40.0%')).toBeTruthy()
    // Cited's base is the answers whose engine returns sources; the API's count of the rest says why it is smaller.
    expect(within(therapy).getByText('2 of 5 answers')).toBeTruthy()
    expect(within(therapy).getByText('4 not measured')).toBeTruthy()
    // Topics first, in the API's order, then Unassigned.
    expect(within(table).getAllByRole('button').map(button => button.textContent)).toEqual(['Therapy', 'Urgent care', 'Unassigned'])
  })

  test('says why a figure is empty instead of showing 0%', async () => {
    installStats()
    renderCard()
    const table = await screen.findByRole('table', { name: 'By topic, non-brand queries' })

    const urgentCare = topicRow(table, 'Urgent care')
    expect(within(urgentCare).getByText('No non-brand queries')).toBeTruthy()
    expect(within(urgentCare).getAllByText('No answers')).toHaveLength(2)
    const unassigned = topicRow(table, 'Unassigned')
    expect(within(unassigned).getByText('Not checked')).toBeTruthy()
    expect(within(unassigned).getByText('Not measured')).toBeTruthy()
    for (const empty of [urgentCare, unassigned]) expect(within(empty).queryByText(/%/)).toBeNull()
  })

  test('opens one row per engine under a topic and names the queries the class leaves out', async () => {
    installStats()
    renderCard()
    const table = await screen.findByRole('table', { name: 'By topic, non-brand queries' })
    expect(within(table).queryByRole('rowheader', { name: 'OpenAI' })).toBeNull()

    const toggle = within(table).getByRole('button', { name: 'Therapy' })
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const openai = within(table).getByRole('rowheader', { name: 'OpenAI' }).closest('tr')!
    expect(within(openai).getByText('75.0%')).toBeTruthy()
    expect(within(openai).getByText('3 of 4 answers')).toBeTruthy()
    expect(within(openai).queryByText(/not measured/)).toBeNull()
    const local = within(table).getByRole('rowheader', { name: 'Local' }).closest('tr')!
    expect(within(local).getByText('0%')).toBeTruthy()
    expect(within(local).getByText('0 of 3 checked answers')).toBeTruthy()
    expect(within(local).getByText('Not measured')).toBeTruthy()
    expect(within(table).getByText('Also in this topic: 2 branded queries, shown under Branded.')).toBeTruthy()

    fireEvent.click(within(table).getByRole('button', { name: 'Urgent care' }))
    expect(within(table).getByText('No answers in this window.')).toBeTruthy()
    fireEvent.click(toggle)
    expect(within(table).queryByRole('rowheader', { name: 'OpenAI' })).toBeNull()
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
    renderCard()
    const table = await screen.findByRole('table', { name: 'By topic, non-brand queries' })
    expect(within(table).getAllByRole('button').map(button => button.textContent)).toEqual(['Therapy', 'Pediatrics'])
    const filter = screen.getByRole('combobox', { name: 'Filter this table by topic' }) as HTMLSelectElement
    expect([...filter.options].map(option => option.text)).toEqual(['All topics', 'Therapy', 'Pediatrics'])

    fireEvent.click(screen.getByRole('radio', { name: 'Branded' }))
    const branded = await screen.findByRole('table', { name: 'By topic, branded queries' })
    expect(within(branded).getAllByRole('button').map(button => button.textContent)).toEqual(['Therapy', 'Pediatrics', 'Unassigned'])
  })

  test('the topic filter narrows only this table, without another read', async () => {
    const reads = installStats()
    renderCard()
    const table = await screen.findByRole('table', { name: 'By topic, non-brand queries' })
    const filter = screen.getByRole('combobox', { name: 'Filter this table by topic' }) as HTMLSelectElement
    expect([...filter.options].map(option => option.text)).toEqual(['All topics', 'Therapy', 'Urgent care', 'Unassigned'])

    fireEvent.change(filter, { target: { value: 'topic-urgent-care' } })
    expect(within(table).getAllByRole('button').map(button => button.textContent)).toEqual(['Urgent care'])
    fireEvent.change(filter, { target: { value: 'unassigned' } })
    expect(within(table).getAllByRole('button').map(button => button.textContent)).toEqual(['Unassigned'])
    expect(reads).toHaveLength(1)
  })

  test('asks only for branded or non-brand, and labels a pooled answer from the response', async () => {
    const reads = installStats(params => jsonResponse(stats(defaultRows(), {
      queryClass: params.get('queryClass') === 'branded' ? 'pooled' : 'non-brand',
    })))
    renderCard()
    await screen.findByRole('table', { name: 'By topic, non-brand queries' })

    fireEvent.click(screen.getByRole('radio', { name: 'Branded' }))
    await screen.findByRole('table', { name: 'By topic, all queries' })
    expect(reads.map(read => read.params.get('queryClass'))).toEqual(['non-brand', 'branded'])
    expect(screen.getByText('All queries')).toBeTruthy()
    // A pooled project has no class to choose, so the control steps aside.
    expect(screen.queryByRole('radiogroup', { name: 'Query type' })).toBeNull()
    expect(screen.getByRole('button', { name: /no brand name to split branded from non-brand/ })).toBeTruthy()
    expect(within(screen.getByRole('table', { name: 'By topic, all queries' })).getByText('3 queries')).toBeTruthy()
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
    expect(screen.queryByText(/Earlier answers count/)).toBeNull()

    fireEvent.click(screen.getByRole('radio', { name: '30 days' }))
    await screen.findByText('12 checks')
    const read = reads.at(-1)!.params
    expect(read.get('since')).toBe('2026-11-08')
    expect(read.has('lastRuns')).toBe(false)
    expect(screen.getByText('Earlier answers count under the topic each query is in today.')).toBeTruthy()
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

  test('without topics, offers a writer the way to make them and tells a viewer where they live', async () => {
    installStats(() => jsonResponse(stats([row('Unassigned', null)])))
    const onManageTopics = vi.fn()
    renderCard({ onManageTopics })
    fireEvent.click(await screen.findByRole('button', { name: 'Create topics' }))
    expect(onManageTopics).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('table')).toBeNull()
    cleanup()

    renderCard({ viewer: true, onManageTopics })
    expect(await screen.findByText('No topics yet. Someone with edit access can add them on the Queries tab.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Create topics' })).toBeNull()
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
