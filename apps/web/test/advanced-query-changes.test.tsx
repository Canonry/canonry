import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { visibilityReportResponseSchema, type VisibilityReportQueryRow } from '@canonry/canonry-contracts'

import { VisibilityOverview } from '../src/components/project/VisibilityTrendSection.js'
import { jsonResponse, mockFetch } from './mock-fetch.js'

afterEach(cleanup)

const PROVENANCE = { kind: 'frozen-advanced' as const, definitionRevision: 2 }
const UNAVAILABLE = { numerator: null, denominator: null, rate: null, reason: 'no-population' as const }
const NO_CHANGE = { mentionsLost: 0, mentionsGained: 0, citationsLost: 0, citationsGained: 0 }

function rate(numerator: number, denominator: number) {
  return { numerator, denominator, rate: numerator / denominator }
}

function row(query: string, mentioned: [number, number], cited: [number, number], changes: Partial<typeof NO_CHANGE> = {}): VisibilityReportQueryRow {
  return {
    queryKey: query, queryId: query, query, provider: 'gemini', model: null, location: null, targetKeys: ['harbor-house'], sourceSnapshotIds: [],
    answerCount: mentioned[1], mentionCoverage: rate(...mentioned), citationCoverage: rate(...cited), changes: { ...NO_CHANGE, ...changes },
  }
}

const ROWS = [
  row('dog friendly hotel', [0, 1], [0, 1], { mentionsLost: 1 }),
  row('spa weekend', [1, 3], [1, 3], { mentionsLost: 2, citationsGained: 1 }),
  row('quiet beach hotel', [1, 1], [0, 1], { mentionsGained: 1 }),
  row('family resort', [1, 1], [0, 1]),
]
const lost = ({ changes }: VisibilityReportQueryRow) => changes!.mentionsLost + changes!.citationsLost > 0
const gained = ({ changes }: VisibilityReportQueryRow) => changes!.mentionsGained + changes!.citationsGained > 0

/** An Advanced project's report as the server sends it: two checks, and the queries the request asks for. */
function report(asked: URLSearchParams, { rows = ROWS, before = 'sep-6' }: { rows?: VisibilityReportQueryRow[]; before?: string } = {}) {
  const scope = { id: 'project', label: 'Whole site', kind: 'project' as const, targetCount: 1 }
  const checks = [
    { id: 'sep-6', at: '2026-09-06T14:00:00.000Z', mentioned: rate(5, 6) },
    { id: 'sep-13', at: '2026-09-13T14:00:00.000Z', mentioned: rate(3, 6) },
    { id: 'sep-13-late', at: '2026-09-13T20:00:00.000Z', mentioned: rate(3, 6) },
  ].slice(0, before === 'sep-6' ? 2 : 3)
  const newest = checks.at(-1)!
  const previous = checks.find(check => check.id === before)!
  const items = rows
    .filter(item => asked.get('change') === 'lost' ? lost(item) : asked.get('change') === 'gained' ? gained(item) : true)
    .filter(item => item.query.includes(asked.get('search') ?? ''))
  const summary = { queryCount: rows.length, answerCount: 6, mentionCoverage: rate(3, 6), citationCoverage: rate(1, 6), propertyReach: rate(1, 1) }
  return visibilityReportResponseSchema.parse({
    selection: {
      mode: 'advanced', queryClass: 'non-brand', scope, provider: null, model: null, location: { kind: 'all' }, time: { from: null, to: null },
      revision: 2, run: { id: newest.id, explicit: false }, provenance: PROVENANCE,
      measurement: { state: 'measured', activeRevision: 2, measuredRevision: 2, awaitingSweep: false, pendingAssignmentCount: 0, completedAt: newest.at },
      availability: { state: 'available' },
    },
    scopeOptions: [scope, { id: 'harbor-house', label: 'Harbor House', kind: 'property', targetCount: 1 }],
    filterOptions: { providers: ['gemini'], models: [], locations: [{ kind: 'all' }] },
    populations: [{
      queryClass: 'non-brand',
      summary: { ...summary, outcomes: { bothSignals: 1, mentionedOnly: 0, citedOnly: 0, neither: 0, notMeasured: 0, total: 1 } },
      trend: checks.map((check, index) => ({
        runId: check.id, createdAt: check.at, revision: 2, provenance: PROVENANCE, queryCount: rows.length, answerCount: 6,
        mentionCoverage: check.mentioned, citationCoverage: rate(1, 6),
        continuity: { state: index === 0 ? 'first' : 'comparable', comparedRunId: checks[index - 1]?.id ?? null },
      })),
      comparison: {
        state: 'available', previousRun: { id: previous.id, createdAt: previous.at, completedAt: previous.at },
        mentionCoverage: { state: 'available', previous: previous.mentioned, delta: 0.5 - previous.mentioned.rate },
        citationCoverage: { state: 'available', previous: rate(1, 6), delta: 0 },
        propertyReach: { state: 'available', previous: rate(1, 1), delta: 0 },
        queriesLost: rows.filter(lost).length, queriesGained: rows.filter(gained).length,
      },
      queries: { items, total: items.length, nextCursor: null },
      evidence: { items: [], total: 0, nextCursor: null },
      competitors: [], competitorAvailability: { state: 'available' }, observedCompetitors: [],
      breakdown: { groups: [], properties: [{ id: 'harbor-house', label: 'Harbor House', queryCount: rows.length, mentionCoverage: rate(3, 6), citationCoverage: UNAVAILABLE }] },
    }],
  })
}

async function open(options?: Parameters<typeof report>[1]) {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-09-14T14:00:00.000Z') })
  onTestFinished(() => { vi.useRealTimers() })
  /** What the query list asked for, one entry a request. */
  const asked: Array<Record<string, string>> = []
  onTestFinished(mockFetch(url => {
    const { pathname, searchParams } = new URL(url)
    if (!pathname.endsWith('/visibility-report')) return jsonResponse({ error: { code: 'NOT_FOUND', message: '' } }, 404)
    if (searchParams.get('limit') === '12') asked.push(Object.fromEntries(['change', 'search'].flatMap(name => searchParams.has(name) ? [[name, searchParams.get(name)!]] : [])))
    return jsonResponse(report(searchParams, options))
  }))
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => client.clear())
  render(<QueryClientProvider client={client}><VisibilityOverview projectName="demo" selection={{ measurementScope: 'project', queryClass: 'non-brand' }} onSelectionChange={() => {}} /></QueryClientProvider>)
  await screen.findByRole('region', { name: 'Scope breakdown' })
  return asked
}

const tabs = () => screen.getAllByRole('tab').map(tab => `${tab.textContent}${tab.getAttribute('aria-selected') === 'true' ? ' (shown)' : ''}`)
const results = () => screen.getByRole('table', { name: 'Non-brand queries engine results' })
const queries = () => within(results()).queryAllByRole('heading').map(heading => heading.textContent)

test('the change over the chart leads to the queries behind it, and the list keeps to them', async () => {
  const asked = await open()
  fireEvent.click(await screen.findByRole('button', { name: '2 queries lost' }))

  await waitFor(() => expect(queries()).toEqual(['dog friendly hotel', 'spa weekend']))
  expect(tabs()).toEqual(['All 4', 'Lost 2 (shown)', 'Gained 2'])
  expect(screen.getByRole('button', { name: 'Queries', pressed: true })).toBeTruthy()
  expect(document.activeElement?.textContent).toBe('Breakdown')

  // The tabs narrow the same list, and the search narrows what they show.
  fireEvent.click(screen.getByRole('tab', { name: 'Gained 2' }))
  await waitFor(() => expect(queries()).toEqual(['spa weekend', 'quiet beach hotel']))
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'beach' } })
  await waitFor(() => expect(queries()).toEqual(['quiet beach hotel']))
  expect(asked.at(-1)).toEqual({ change: 'gained', search: 'beach' })

  // The link shows all of them again, also from another breakdown and after a search.
  fireEvent.click(screen.getByRole('button', { name: 'Properties' }))
  fireEvent.click(screen.getByRole('button', { name: '2 queries lost' }))
  await waitFor(() => expect(queries()).toEqual(['dog friendly hotel', 'spa weekend']))
  expect(screen.getByRole<HTMLInputElement>('searchbox').value).toBe('')
})

test('each answer says what it did since the check before', async () => {
  await open()
  fireEvent.click(await screen.findByRole('button', { name: 'Queries' }))
  await waitFor(() => expect(queries()).toHaveLength(4))
  const marks = [...results().querySelectorAll<HTMLElement>('.measurement-engine-result')]
    .map(line => within(line).queryAllByTitle(/since Sep 6$/).map(mark => [mark.textContent, mark.title]))
  expect(marks).toEqual([
    [['Lost', 'This answer stopped naming you since Sep 6']],
    [['2 lost', '2 answers stopped naming you since Sep 6'], ['1 gained', '1 answer started citing you since Sep 6']],
    [['New', 'This answer started naming you since Sep 6']],
    [],
  ])
})

test('a direction no query moved in says so', async () => {
  await open({ rows: [ROWS[0]!, ROWS[3]!] })
  // One direction moved, so only that one has a link.
  expect(await screen.findByRole('button', { name: '1 query lost' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /gained/ })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Queries' }))
  fireEvent.click(await screen.findByRole('tab', { name: 'Gained 0' }))
  expect(await screen.findByText('No query gained an answer since Sep 6.')).toBeTruthy()
})

test('two checks on one day are one point on the chart, so nothing compares the second with the first', async () => {
  await open({ before: 'sep-13' })
  fireEvent.click(await screen.findByRole('button', { name: 'Queries' }))
  await waitFor(() => expect(queries()).toHaveLength(4))
  expect(screen.queryByRole('tab', { name: /Lost/ })).toBeNull()
  expect(screen.queryByRole('button', { name: /queries lost|gained/ })).toBeNull()
  expect(screen.queryByText('Lost')).toBeNull()
})
