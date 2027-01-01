// A table cannot shrink below its content. Its wrapper must clip the screen-reader rows.
import React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
})

vi.mock('recharts', () => {
  const passthrough = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>
  const nul = () => null
  return {
    useXAxisScale: () => undefined,
    useYAxisScale: () => undefined,
    ResponsiveContainer: passthrough,
    ComposedChart: passthrough,
    CartesianGrid: nul,
    XAxis: nul,
    YAxis: nul,
    Tooltip: nul,
    Legend: nul,
    Line: nul,
    Area: nul,
    Bar: nul,
    BarChart: passthrough,
    Cell: nul,
    ReferenceArea: nul,
    ReferenceLine: nul,
  }
})

import { VisibilityTrendSection } from '../src/components/project/VisibilityTrendSection.js'
import { mockFetch, jsonResponse } from './mock-fetch.js'

function provider(citationRate: number, mentionRate: number) {
  return { citationRate, cited: 1, total: 4, citationNotMeasured: 0, mentionRate, mentionedCount: 2 }
}

const BUCKETS = [
  {
    startDate: '2026-04-01T00:00:00.000Z', endDate: '2026-04-08T00:00:00.000Z',
    dataStartDate: '2026-04-03T14:20:00.000Z', dataEndDate: '2026-04-03T14:20:00.000Z', sweepCount: 1,
    citationRate: 0.25, cited: 1, total: 4, citationNotMeasured: 0, queryCount: 4, mentionRate: 0.5, mentionedCount: 2,
    mentionShare: { scope: 'non-brand', rate: 0.25, projectMentionSnapshots: 1, competitorMentionSnapshots: 3 },
    byProvider: { gemini: provider(0.25, 0.5), openai: provider(0.5, 0.25) },
    modelEvidenceByProvider: { gemini: { status: 'known', model: 'gemini-2.0-flash' }, openai: { status: 'unknown' } },
  },
  {
    startDate: '2026-04-08T00:00:00.000Z', endDate: '2026-04-15T00:00:00.000Z',
    dataStartDate: '2026-04-11T08:05:00.000Z', dataEndDate: '2026-04-11T08:05:00.000Z', sweepCount: 1,
    citationRate: 0.75, cited: 3, total: 4, citationNotMeasured: 0, queryCount: 4, mentionRate: 0.5, mentionedCount: 2,
    mentionShare: { scope: 'non-brand', rate: 0.75, projectMentionSnapshots: 3, competitorMentionSnapshots: 1 },
    byProvider: { gemini: provider(0.75, 0.5) },
    modelEvidenceByProvider: { gemini: { status: 'known', model: 'gemini-2.0-flash' } },
  },
]

function metricsDto() {
  return {
    window: 'all',
    mentionShareScope: 'non-brand',
    buckets: BUCKETS,
    overall: provider(0.5, 0.5),
    byProvider: { gemini: provider(0.5, 0.5) },
    trend: 'improving',
    mentionTrend: 'stable',
    queryChanges: [],
    modelAttribution: {},
  }
}

test('the Simple trend data table hides inside an sr-only wrapper in embeds, not through sr-only on the table', async () => {
  window.__CANONRY_CONFIG__ = { embed: { enabled: true, renderToken: 'embed-token' } }
  const restore = mockFetch((url) => {
    if (url.split('?')[0]!.endsWith('/projects/test-project/analytics/metrics')) return jsonResponse(metricsDto())
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <VisibilityTrendSection projectName="test-project" competitors={[]} />
    </QueryClientProvider>,
  )

  const table = (await screen.findByText('Mentioned and Cited trend data')).closest('table')!
  expect(table).toBeTruthy()
  expect(table.classList.contains('sr-only')).toBe(false)
  expect(table.parentElement!.tagName).toBe('DIV')
  expect(table.parentElement!.classList.contains('sr-only')).toBe(true)
  // The data is still there for assistive technology: one row per bucket.
  expect(table.querySelectorAll('tbody tr')).toHaveLength(BUCKETS.length)
})

test('the v8 AI Visibility trend data table hides inside an sr-only wrapper, not through sr-only on the table', async () => {
  const rate = { numerator: 2, denominator: 4, rate: 0.5 }
  const provenance = { kind: 'frozen-simple', definitionRevision: null } as const
  const report = {
    selection: {
      mode: 'simple',
      queryClass: 'non-brand',
      scope: { id: 'project', label: 'Whole site', kind: 'project', targetCount: 1 },
      provider: null,
      model: null,
      location: { kind: 'all' },
      time: { from: null, to: null },
      revision: null,
      run: { id: 'run-2', explicit: false },
      provenance,
      measurement: { state: 'measured', activeRevision: null, measuredRevision: null, awaitingSweep: false, pendingAssignmentCount: 0, completedAt: '2026-04-11T08:05:00.000Z' },
      availability: { state: 'available' },
    },
    scopeOptions: [{ id: 'project', label: 'Whole site', kind: 'project', targetCount: 1 }],
    filterOptions: { providers: ['gemini'], models: [{ provider: 'gemini', model: 'gemini-2.0-flash' }], locations: [{ kind: 'all' }] },
    populations: [{
      queryClass: 'non-brand',
      summary: { queryCount: 4, answerCount: 4, mentionCoverage: rate, citationCoverage: rate, propertyReach: { numerator: null, denominator: null, rate: null, reason: 'no-population' }, outcomes: { bothSignals: 1, mentionedOnly: 1, citedOnly: 1, neither: 1, notMeasured: 0, total: 4 } },
      trend: [
        { runId: 'run-1', createdAt: '2026-04-03T14:20:00.000Z', revision: null, provenance, queryCount: 4, answerCount: 4, mentionCoverage: rate, citationCoverage: { numerator: 1, denominator: 4, rate: 0.25 }, continuity: { state: 'first', comparedRunId: null } },
        { runId: 'run-2', createdAt: '2026-04-11T08:05:00.000Z', revision: null, provenance, queryCount: 4, answerCount: 4, mentionCoverage: rate, citationCoverage: { numerator: 3, denominator: 4, rate: 0.75 }, continuity: { state: 'comparable', comparedRunId: 'run-1' } },
      ],
      queries: { items: [], nextCursor: null, total: 0 },
      evidence: { items: [], nextCursor: null, total: 0 },
      competitorAvailability: { state: 'available' },
      competitors: [],
      observedCompetitors: [],
      breakdown: { properties: [], groups: [] },
    }],
  }
  const restore = mockFetch((url) => {
    const path = url.split('?')[0]!
    if (path.endsWith('/projects/test-project')) return jsonResponse({ id: 'p1', name: 'test-project', canonicalDomain: 'test.example', country: 'US', language: 'en', providers: ['gemini'], locations: [] })
    if (path.endsWith('/projects/test-project/visibility-report')) return jsonResponse(report)
    if (path.endsWith('/projects/test-project/analytics/competitors')) return jsonResponse({ window: '90d', scope: { kind: 'project' }, project: null, pinned: [], observed: [], otherSources: [], evidence: { answeredResults: 0, sourceResults: 0, missingAnswerTextResults: 0, mentionCredits: 0, incompleteSourceResults: 0, excludedProbeResults: 0, excludedNonCompletedResults: 0 }, filters: { scope: 'project', groupKey: null, provider: null, queryClass: 'non-brand', location: null, runId: null }, truncated: false })
    if (path.endsWith('/projects/test-project/notes')) return jsonResponse({ notes: [] })
    throw new Error(`Unexpected fetch: ${url}`)
  })
  onTestFinished(restore)

  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <VisibilityTrendSection projectName="test-project" competitors={[]} evidence={[]} />
    </QueryClientProvider>,
  )

  const caption = await screen.findByText('Mentioned at each check', { selector: 'caption' })
  const table = caption.closest('table')!
  expect(table).toBeTruthy()
  expect(table.classList.contains('sr-only')).toBe(false)
  expect(table.parentElement!.tagName).toBe('DIV')
  expect(table.parentElement!.classList.contains('sr-only')).toBe(true)
  expect(table.querySelectorAll('tbody tr')).toHaveLength(2)
})
