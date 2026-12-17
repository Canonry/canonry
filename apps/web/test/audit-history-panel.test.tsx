import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { CitationStates, QueryClasses, RunKinds, RunStatuses, RunTriggers, VisibilityStates, type RunDto, type SnapshotDiffRow } from '@canonry/canonry-contracts'

import { AuditHistoryPanel } from '../src/components/shared/AuditHistoryPanel.js'
import { ProjectHistorySection } from '../src/components/project/ProjectHistorySection.js'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

const earlier: RunDto = { id: 'earlier', projectId: 'example', kind: RunKinds['answer-visibility'], status: RunStatuses.completed, trigger: RunTriggers.manual, createdAt: '2026-11-01T10:00:00Z' }
const later: RunDto = { ...earlier, id: 'later', status: RunStatuses.partial, createdAt: '2026-11-02T10:00:00Z' }

const simple: SnapshotDiffRow = {
  queryId: 'query-shared', query: 'best luxury resort in Coastal Maine for oceanfront pools',
  run1State: CitationStates.cited, run2State: CitationStates.cited, changed: false,
  run1AnswerMentioned: false, run2AnswerMentioned: false, visibilityChanged: false,
  run1VisibilityState: VisibilityStates['not-visible'], run2VisibilityState: VisibilityStates['not-visible'],
}

function openHistory() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  onTestFinished(() => { cleanup(); queryClient.clear() })
  render(<QueryClientProvider client={queryClient}><ProjectHistorySection projectName="example" /></QueryClientProvider>)
}

test.each([false, true])('project comparison offers selectors only for two eligible checks (pair: %s)', async hasPair => {
  const reads: URL[] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const url = new URL(request.url)
    reads.push(url)
    if (url.pathname === '/api/v1/projects/example/history') return jsonResponse([])
    if (url.pathname === '/api/v1/projects/example/runs') return jsonResponse([
      earlier, ...(hasPair ? [later] : []),
      { ...later, id: 'running', status: RunStatuses.running },
      { ...later, id: 'probe', trigger: RunTriggers.probe },
    ])
    if (url.pathname === '/api/v1/projects/example/snapshots/diff') return jsonResponse({ run1: earlier.id, run2: later.id, diff: [simple] })
    if (url.pathname === '/api/v1/projects/example/health/history') return jsonResponse([])
    throw new Error(`Unexpected project history request ${url.pathname}`)
  })
  openHistory()

  const changes = screen.getByRole('tab', { name: 'Changes' })
  const compare = screen.getByRole('tab', { name: 'Compare runs' })
  expect(changes.tabIndex).toBe(0)
  expect(compare.tabIndex).toBe(-1)
  changes.focus()
  fireEvent.keyDown(changes, { key: 'End' })
  expect(document.activeElement).toBe(compare)
  expect(screen.getByRole('tabpanel', { name: 'Compare runs' })).toBeTruthy()
  if (hasPair) {
    await screen.findByRole('heading', { name: 'No mention or citation changes' })
    const earlierSelect = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Earlier run' })
    const laterSelect = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Later run' })
    expect(earlierSelect.value).toBe('earlier')
    expect(laterSelect.value).toBe('later')
    expect(Array.from(earlierSelect.options, option => option.value).sort()).toEqual(['earlier', 'later'])
    expect(Array.from(laterSelect.options, option => option.value).sort()).toEqual(['earlier', 'later'])
    expect(Array.from(earlierSelect.options).filter(option => !option.disabled).map(option => option.value)).toEqual(['earlier'])
    expect(Array.from(laterSelect.options).filter(option => !option.disabled).map(option => option.value)).toEqual(['later'])
    expect(Object.fromEntries(reads.find(url => url.pathname.endsWith('/snapshots/diff'))!.searchParams)).toEqual({ run1: 'earlier', run2: 'later' })
  } else {
    await screen.findByRole('heading', { name: 'Two checks with different start times are required' })
    expect(screen.queryByRole('combobox', { name: 'Earlier run' })).toBeNull()
    expect(screen.queryByRole('combobox', { name: 'Later run' })).toBeNull()
    expect(reads.some(url => url.pathname.endsWith('/snapshots/diff'))).toBe(false)
  }
  expect(screen.getByRole('region', { name: 'Compare answer visibility runs', exact: true })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'See which tracked queries changed mention or citation state between two checks.' })).toBeTruthy()
  fireEvent.keyDown(compare, { key: 'ArrowLeft' })
  const coverage = screen.getByRole('tab', { name: 'Coverage history' })
  expect(document.activeElement).toBe(coverage)
  expect(coverage.tabIndex).toBe(0)
  expect(compare.tabIndex).toBe(-1)
  await screen.findByRole('heading', { name: 'No coverage history yet' })
  expect(screen.getByRole('region', { name: 'Mention and citation coverage', exact: true })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Independent answer-text mentions and source citations across completed checks.' })).toBeTruthy()
  fireEvent.keyDown(coverage, { key: 'Home' })
  expect(document.activeElement).toBe(changes)
  fireEvent.keyDown(changes, { key: 'ArrowLeft' })
  expect(document.activeElement).toBe(compare)
  fireEvent.keyDown(compare, { key: 'ArrowRight' })
  expect(document.activeElement).toBe(changes)
})

test('keeps opposing engine results with their Property and only sends chronological run pairs', async () => {
  const first = { ...earlier, id: 'first', createdAt: '2026-10-31T10:00:00Z' }
  const plan = {
    label: 'Harbor Inn', targetKey: 'harbor', queryClass: QueryClasses['non-brand'], marketKeys: ['coastal-maine'],
    revision: 3, executionId: 'coast', executionChecksum: 'checksum', run1Unchecked: false, run2Unchecked: false,
  }
  const diff: SnapshotDiffRow[] = [
    ...Array.from({ length: 8 }, (_, i) => ({
      ...simple, queryId: `query-${i}`, query: `Where to stay near pier ${i + 1} in Portland?`,
      run1State: CitationStates['not-cited'], changed: true,
      measurement: {
        ...plan, executionId: `pier-${i}`, provider: 'openai', model: 'gpt-5',
        run1SnapshotId: `before-${i}`, run2SnapshotId: `after-${i}`,
      },
    })),
    {
      ...simple, run2AnswerMentioned: true, run2VisibilityState: VisibilityStates.visible, visibilityChanged: true,
      run1State: CitationStates['not-cited'], changed: true,
      measurement: { ...plan, provider: 'claude', model: 'claude-sonnet', run1SnapshotId: 'c1', run2SnapshotId: 'c2' },
    },
    {
      ...simple, run1AnswerMentioned: true, run1VisibilityState: VisibilityStates.visible, visibilityChanged: true,
      run1State: null, run2State: CitationStates['not-measured'],
      measurement: { ...plan, provider: 'gemini', model: 'gemini-flash', run1SnapshotId: 'g1', run2SnapshotId: 'g2', run1Unchecked: true },
    },
  ]
  const measurementManifest = {
    schemaVersion: 1,
    expectedSlots: ['claude', 'gemini'].map(provider => ({
      executionId: plan.executionId, queryText: simple.query, provider,
      context: { label: 'US visitors', city: 'Portland', region: 'Maine', country: 'US' },
    })),
  }
  const pairs: string[][] = []
  vi.stubGlobal('fetch', async (request: Request) => {
    const { pathname, searchParams } = new URL(request.url)
    if (pathname.endsWith('/history')) return jsonResponse([])
    if (pathname.endsWith('/runs')) return jsonResponse([first, ...[earlier, later].map(run => ({ ...run, measurementPlanVersionId: 'plan-3', measurementManifest }))])
    if (pathname.endsWith('/snapshots/diff')) {
      const run1 = searchParams.get('run1')!
      const run2 = searchParams.get('run2')!
      pairs.push([run1, run2])
      return jsonResponse({ run1, run2, diff: run1 === 'first' ? [
        { ...simple, run2State: null, run2AnswerMentioned: null, run2VisibilityState: null },
        { ...simple, run1State: null, run1AnswerMentioned: null, run1VisibilityState: null,
          measurement: { ...plan, provider: 'claude', model: 'claude-sonnet', run1SnapshotId: null, run2SnapshotId: 'c2' } },
      ] : diff })
    }
    throw new Error(pathname)
  })
  openHistory()
  fireEvent.click(screen.getByRole('tab', { name: 'Compare runs' }))
  const table = await screen.findByRole('table')
  const scrollIntoView = vi.fn()
  table.scrollIntoView = scrollIntoView
  expect(within(table).getByText('Where to stay near pier 8 in Portland?')).toBeTruthy()
  const next = screen.getByRole('button', { name: 'Next' })
  next.focus()
  fireEvent.click(next)
  expect(document.activeElement).toBe(table)
  expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'start' }))
  const group = within(table).getByRole('row', { name: /Coastal Maine.*Harbor Inn.*coastal-maine.*non-brand/ })
  expect(group.textContent).toContain(simple.query)
  const claude = within(screen.getByRole('row', { name: /Claude/ }))
  expect(claude.getAllByRole('cell').map(cell => cell.textContent)).toEqual(['No → Yes', 'No → Yes'])
  expect(claude.getByRole('button', { name: /claude-sonnet/ })).toBeTruthy()
  expect(claude.getByText('claude-sonnet')).toBeTruthy()
  expect(claude.getByText('US visitors · Portland · Maine · US')).toBeTruthy()
  expect(within(screen.getByRole('row', { name: /Gemini/ })).getAllByRole('cell').map(cell => cell.textContent))
    .toEqual(['Yes → No', 'Unchecked → Not measured'])

  const laterSelect = screen.getByRole<HTMLSelectElement>('combobox', { name: 'Later run' })
  expect(Array.from(laterSelect.options).filter(option => option.disabled).map(option => option.value)).toEqual(['earlier', 'first'])
  fireEvent.change(laterSelect, { target: { value: 'first' } })
  expect(laterSelect.value).toBe('later')
  fireEvent.change(screen.getByRole('combobox', { name: 'Earlier run' }), { target: { value: 'first' } })
  await screen.findByRole('heading', { name: 'No comparable answers' })
  fireEvent.click(screen.getByText('Unpaired answers'))
  expect(screen.getByText('Across engines')).toBeTruthy()
  expect(screen.getByText('Claude')).toBeTruthy()
  expect(pairs).toEqual([['earlier', 'later'], ['first', 'later']])
})

test('failed coverage reads offer retry and display the all-query bases after recovery', async () => {
  let failed = false
  vi.stubGlobal('fetch', async (request: Request) => {
    const { pathname } = new URL(request.url)
    if (pathname.endsWith('/health/history')) {
      if (!failed) {
        failed = true
        return new Response(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'History temporarily unavailable' } }), {
          status: 500, headers: { 'content-type': 'application/json' },
        })
      }
      return jsonResponse([{
        id: 'coverage', createdAt: earlier.createdAt, mentionedPairs: 20, totalPairs: 30, overallMentionRate: 2 / 3,
        citedPairs: 5, citationNotMeasuredPairs: 10, overallCitedRate: 0.25,
      }])
    }
    return jsonResponse([])
  })
  openHistory()
  fireEvent.click(screen.getByRole('tab', { name: 'Coverage history' }))
  expect((await screen.findByRole('alert')).textContent).toContain('History temporarily unavailable')
  expect(screen.queryByRole('heading', { name: 'No coverage history yet' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  expect(await screen.findByRole('cell', { name: /20\/30.*66\.7%.*All query classes/ })).toBeTruthy()
  expect(screen.getByRole('cell', { name: /5\/20.*25\.0%.*All query classes/ })).toBeTruthy()
})

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

test('shows retained deleted-project evidence, client attribution, session, and field diff', async () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.includes('/api/v1/history')) {
      return jsonResponse([{
        id: 'audit-1',
        projectId: 'deleted-project-id',
        actor: 'api',
        action: 'project.updated',
        entityType: 'project',
        entityId: 'deleted-project-id',
        diff: { displayName: { before: 'Old', after: 'New' } },
        userAgent: 'Mozilla/5.0',
        actorSession: 'session-123',
        createdAt: '2026-07-14T18:16:33.000Z',
      }])
    }
    if (url.includes('/api/v1/projects')) return jsonResponse([])
    throw new Error(`Unexpected fetch: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={queryClient}>
      <AuditHistoryPanel />
    </QueryClientProvider>,
  )

  const action = await screen.findByText('Project updated')
  expect(screen.getByText('Dashboard')).not.toBeNull()
  expect(action.closest('details')?.open).toBe(false)
  fireEvent.click(action)
  expect(action.closest('details')?.open).toBe(true)
  await waitFor(() => expect(screen.getByText(/Deleted project · deleted-project-id/)).not.toBeNull())
  expect(screen.getByText('Session session-123')).not.toBeNull()
  expect(screen.getByText('Action · project.updated')).not.toBeNull()
  expect(screen.getByText(/"before": "Old"/)).not.toBeNull()

  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  cleanup()
  queryClient.clear()
})
