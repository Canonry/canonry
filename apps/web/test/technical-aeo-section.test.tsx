import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import {
  getApiV1ProjectsByNameAgentReadinessQueryKey,
  getApiV1ProjectsByNameAgentReadinessTrendQueryKey,
  getApiV1ProjectsByNameNotesQueryKey,
  getApiV1ProjectsByNameTrendsQueryKey,
} from '@canonry/canonry-api-client/react-query'

import { collapseOnePointPerDay, TechnicalAeoSection } from '../src/components/project/TechnicalAeoSection.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { heyClient } from '../src/api.js'

const projectName = 'citypoint'
const projectId = 'proj_1'
const scoreKey = getApiV1ProjectsByNameAgentReadinessQueryKey({
  client: heyClient,
  path: { name: projectName },
})
const siteTrendsKey = getApiV1ProjectsByNameTrendsQueryKey({
  client: heyClient,
  path: { name: projectName },
  query: { surface: 'site-health' },
})
const trendKey = getApiV1ProjectsByNameAgentReadinessTrendQueryKey({
  client: heyClient,
  path: { name: projectName },
  query: { limit: 365 },
})
const notesKey = getApiV1ProjectsByNameNotesQueryKey({
  client: heyClient,
  path: { name: projectName },
})

function score(runId: string, aggregateScore = 84) {
  return {
    project: projectName,
    hasData: true,
    runId,
    runStatus: 'completed',
    sitemapUrl: 'https://citypoint.example/sitemap.xml',
    auditedAt: '2026-07-14T18:16:33.000Z',
    aggregateScore,
    pagesDiscovered: 41,
    pagesAudited: 39,
    pagesSkipped: 2,
    pagesErrored: 0,
    deltaScore: 3,
    trend: 'up',
    previousScore: 81,
    previousAuditedAt: '2026-07-01T18:16:33.000Z',
    factors: [],
    crossCuttingIssues: [],
    prioritizedFixes: [],
  }
}

function makeClient() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  queryClient.setQueryData(scoreKey, score('audit_old'))
  queryClient.setQueryData(siteTrendsKey, {
    project: projectName,
    surface: 'site-health',
    window: 'all',
    startDate: '2026-07-01',
    endDate: '2026-07-14',
    groups: [],
  })
  queryClient.setQueryData(trendKey, { project: projectName, points: [] })
  queryClient.setQueryData(notesKey, { project: projectName, notes: [] })
  return queryClient
}

beforeEach(() => {
  window.sessionStorage.clear()
})

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test.each([
  ['integrated', true],
  ['standalone', false],
] as const)('shows a recoverable score-read error in %s mode', async (_mode, integrated) => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  let scoreCalls = 0
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (/\/agent-readiness(?:\?|$)/.test(url)) scoreCalls += 1
    return new Response('{"error":"unavailable"}', {
      status: 503,
      headers: { 'content-type': 'application/json' },
    })
  })
  vi.stubGlobal('fetch', fetchMock)

  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} integrated={integrated} />
    </QueryClientProvider>,
  )

  const alert = await screen.findByRole('alert')
  expect(alert.textContent).toContain('Score could not load')
  expect(screen.queryByText('Score unavailable')).toBeNull()

  const callsBeforeRetry = scoreCalls
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
  await waitFor(() => expect(scoreCalls).toBeGreaterThan(callsBeforeRetry))
})

test('a viewer without a score gets a read-only next action', () => {
  const client = makeClient()
  client.setQueryData(scoreKey, { ...score('audit_old'), hasData: false })
  render(
    <QueryClientProvider client={client}>
      <AccountProvider account={{ name: 'Viewer', role: 'viewer' }}>
        <TechnicalAeoSection integrated projectName={projectName} projectId={projectId} />
      </AccountProvider>
    </QueryClientProvider>,
  )
  expect(screen.getByRole('heading', { name: 'This site has not been scanned' })).not.toBeNull()
  expect(screen.getByText('The results appear here after the first scan.')).not.toBeNull()
  expect(screen.queryByText(/lists what to fix/)).toBeNull()

  cleanup()
  window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['site-audit'] } }
  render(
    <QueryClientProvider client={client}>
      <AccountProvider account={{ name: 'Viewer', role: 'viewer' }}>
        <TechnicalAeoSection integrated projectName={projectName} projectId={projectId} />
      </AccountProvider>
    </QueryClientProvider>,
  )
  expect(screen.getByText('Scans are run by your Canonry team')).not.toBeNull()
})

test('shows the trend chart only with 2+ spaced scans and collapses same-day scans into Also read', () => {
  const kept = collapseOnePointPerDay([
    { time: Date.parse('2026-07-01T10:00:00.000Z'), timestamp: '2026-07-01T10:00:00.000Z', score: 62.4 },
    { time: Date.parse('2026-07-14T10:00:00.000Z'), timestamp: '2026-07-14T10:00:00.000Z', score: 70.1 },
    { time: Date.parse('2026-07-14T18:00:00.000Z'), timestamp: '2026-07-14T18:00:00.000Z', score: 74.6 },
  ])
  expect(kept).toEqual([
    {
      time: Date.parse('2026-07-01T10:00:00.000Z'),
      timestamp: '2026-07-01T10:00:00.000Z',
      score: 62,
      alsoRead: [],
    },
    {
      time: Date.parse('2026-07-14T18:00:00.000Z'),
      timestamp: '2026-07-14T18:00:00.000Z',
      score: 75,
      alsoRead: [{ timestamp: '2026-07-14T10:00:00.000Z', score: 70 }],
    },
  ])

  const queryClient = makeClient()
  queryClient.setQueryData(siteTrendsKey, {
    project: projectName,
    surface: 'site-health',
    window: 'all',
    startDate: '2026-07-14',
    endDate: '2026-07-14',
    groups: [{
      key: 'site-health',
      label: 'site-health',
      figures: [{
        key: 'score',
        label: 'Agent Readiness score',
        unit: 'score',
        better: 'higher',
        value: 75,
        asOf: '2026-07-14',
        change: null,
        series: [{ date: '2026-07-14', observedAt: '2026-07-14T18:00:00.000Z', label: null, value: 75 }],
        recordedFrom: '2026-07-14',
      }],
    }],
  })
  const { rerender } = render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} integrated />
    </QueryClientProvider>,
  )
  expect(screen.getByText('The trend starts with the next scan')).not.toBeNull()
  expect(screen.queryByRole('heading', { name: 'Agent Readiness score at each scan' })).toBeNull()

  queryClient.setQueryData(siteTrendsKey, {
    project: projectName,
    surface: 'site-health',
    window: 'all',
    startDate: '2026-07-01',
    endDate: '2026-07-14',
    groups: [{
      key: 'site-health',
      label: 'site-health',
      figures: [{
        key: 'score',
        label: 'Agent Readiness score',
        unit: 'score',
        better: 'higher',
        value: 75,
        asOf: '2026-07-14',
        change: null,
        series: [
          { date: '2026-07-01', observedAt: '2026-07-01T10:00:00.000Z', label: null, value: 62 },
          { date: '2026-07-14', observedAt: '2026-07-14T18:00:00.000Z', label: null, value: 75 },
        ],
        recordedFrom: '2026-07-01',
      }],
    }],
  })
  rerender(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} integrated />
    </QueryClientProvider>,
  )
  expect(screen.getByRole('heading', { name: 'Agent Readiness score at each scan' })).not.toBeNull()
  expect(screen.queryByText('The trend starts with the next scan')).toBeNull()
})

test('ranks the 4 weakest checks with plain names and opens all checks on demand', () => {
  const queryClient = makeClient()
  const onOpenChecksTab = vi.fn()
  queryClient.setQueryData(scoreKey, {
    ...score('audit_old', 72),
    factors: [
      { id: 'technical-seo', name: 'Technical SEO', weight: 5, avgScore: 95, status: 'pass', pagesPassing: 39, pagesPartial: 0, pagesFailing: 0 },
      { id: 'content-depth', name: 'Content Depth', weight: 10, avgScore: 44.6, status: 'partial', pagesPassing: 10, pagesPartial: 20, pagesFailing: 9 },
      { id: 'ai-crawler-access', name: 'AI Crawler Access', weight: 4, avgScore: 30.2, status: 'fail', pagesPassing: 5, pagesPartial: 10, pagesFailing: 24 },
      { id: 'faq-content', name: 'FAQ Content', weight: 8, avgScore: 61, status: 'partial', pagesPassing: 20, pagesPartial: 15, pagesFailing: 4 },
      { id: 'structured-data', name: 'Structured Data (JSON-LD)', weight: 12, avgScore: 52, status: 'partial', pagesPassing: 18, pagesPartial: 12, pagesFailing: 9 },
    ],
  })

  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection
        projectName={projectName}
        projectId={projectId}
        integrated
        onOpenChecksTab={onOpenChecksTab}
      />
    </QueryClientProvider>,
  )

  const list = screen.getByRole('list', { name: 'Weakest checks' })
  const rows = within(list).getAllByRole('listitem')
  expect(rows.map(row => row.textContent)).toEqual([
    'AI crawlers let in30',
    'Enough detail45',
    'Structured data52',
    'FAQ section61',
  ])
  expect(within(list).getByText('AI crawlers let in').getAttribute('title')).toBe('AI Crawler Access: 5 of 39 pages pass')
  expect(screen.queryByText('Technical SEO')).toBeNull()
  expect(screen.getByText('Average score, out of 100')).not.toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'All 5' }))
  expect(onOpenChecksTab).toHaveBeenCalledOnce()
})

test('a scan of more than one site shows per-site scores under By site', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey, {
    ...score('audit_old', 56),
    sites: [
      { host: 'citypoint.example', main: true, aggregateScore: 56, pagesAudited: 6_523 },
      { host: 'apartments.citypoint.example', main: false, aggregateScore: 64, pagesAudited: 189 },
      { host: 'careers.citypoint.example', main: false, aggregateScore: null, pagesAudited: 0 },
    ],
  })
  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} integrated />
    </QueryClientProvider>,
  )

  const bySite = screen.getByRole('list', { name: 'By site' })
  const rows = within(bySite).getAllByRole('listitem')
  expect(rows.map(row => row.textContent)).toEqual([
    'citypoint.example56',
    'apartments.citypoint.example64',
    'careers.citypoint.exampleNot scored',
  ])
  expect(within(bySite).getByText('citypoint.example').getAttribute('title')).toBe('citypoint.example: 6,523 pages scored')
  expect(within(bySite).getByText('careers.citypoint.example').getAttribute('title')).toBe('careers.citypoint.example: 0 pages scored')
  expect(screen.getByText('Pages scored across 3 sites')).not.toBeNull()
})

test('a scan of one site has no By site breakdown', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey, { ...score('audit_old', 84), sites: [{ host: 'citypoint.example', main: true, aggregateScore: 84, pagesAudited: 39 }] })
  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} integrated />
    </QueryClientProvider>,
  )
  expect(screen.queryByText('By site')).toBeNull()
})
