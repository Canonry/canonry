import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import {
  getApiV1ProjectsByNameRunsQueryKey,
  getApiV1ProjectsByNameAgentReadinessPagesInfiniteQueryKey,
  getApiV1ProjectsByNameAgentReadinessQueryKey,
  getApiV1ProjectsByNameAgentReadinessTrendQueryKey,
} from '@canonry/canonry-api-client/react-query'

import { SiteHealthSection } from '../src/components/project/SiteHealthSection.js'
import { FACTOR_SHARE_NOT_RECORDED, TechnicalAeoSection } from '../src/components/project/TechnicalAeoSection.js'
import { factorShareOfScoreLabel } from '../src/components/project/PageAuditEvidence.js'
import { SITE_HEALTH_CHECK_HELP } from '../src/components/project/site-health-check-help.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { heyClient } from '../src/api.js'
import { resetRunTracker } from '../src/lib/run-tracker-store.js'
import { resetToasts } from '../src/lib/toast-store.js'

const launchProbe = vi.hoisted(() => ({ capture: false, mutate: vi.fn(), dispatch: undefined as (() => void) | undefined }))
vi.mock('../src/components/shared/AccessControls.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/components/shared/AccessControls.js')>()
  return { ...actual, WriteButton: (props: React.ComponentProps<typeof actual.WriteButton>) => {
    if (launchProbe.capture) launchProbe.dispatch = props.onClick as () => void
    return <actual.WriteButton {...props} />
  } }
})

vi.mock('../src/queries/mutations.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/queries/mutations.js')>()
  return { ...actual, useTriggerSiteAudit: () => {
    const mutation = actual.useTriggerSiteAudit()
    return launchProbe.capture ? { ...mutation, mutate: launchProbe.mutate } : mutation
  } }
})

const projectName = 'citypoint'
const projectId = 'proj_1'
const scoreKey = getApiV1ProjectsByNameAgentReadinessQueryKey({
  client: heyClient,
  path: { name: projectName },
})
const trendKey = getApiV1ProjectsByNameAgentReadinessTrendQueryKey({
  client: heyClient,
  path: { name: projectName },
  query: { limit: 30 },
})
const pagesInput = {
  client: heyClient,
  path: { name: projectName },
  query: { limit: 100, sort: 'score-asc' },
} as const
const pagesKey = getApiV1ProjectsByNameAgentReadinessPagesInfiniteQueryKey(pagesInput)
const auditRunsKey = getApiV1ProjectsByNameRunsQueryKey({
  client: heyClient,
  path: { name: projectName },
  query: { kind: 'site-audit', limit: 10 },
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

function scoreWithFinding() {
  return {
    ...score('audit_old', 52),
    pagesDiscovered: 2,
    pagesAudited: 2,
    pagesSkipped: 0,
    factors: [{
      id: 'ai-crawler-access',
      name: 'AI Crawler Access',
      weight: 20,
      avgScore: 30,
      status: 'fail',
      pagesPassing: 0,
      pagesPartial: 0,
      pagesFailing: 2,
    }],
    crossCuttingIssues: [{
      factorId: 'ai-crawler-access',
      factorName: 'AI Crawler Access',
      avgScore: 30,
      affectedPages: 2,
      totalPages: 2,
      affectedPct: 100,
      topRecommendations: ['Allow GPTBot in robots.txt'],
    }],
  }
}

function run(id: string, status: string) {
  return {
    id,
    projectId,
    kind: 'site-audit',
    status,
    trigger: 'manual',
    location: null,
    startedAt: '2026-07-14T18:15:00.000Z',
    finishedAt: status === 'running' || status === 'queued' ? null : '2026-07-14T18:16:33.000Z',
    error: null,
    createdAt: '2026-07-14T18:15:00.000Z',
  }
}

function seedPages(client: QueryClient, response: { runId: string; project: string; auditedAt: string | null; total: number; pages: unknown[] }) {
  client.setQueryData(pagesKey, { pages: [response], pageParams: [pagesInput] })
}

function makeClient() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  queryClient.setQueryData(scoreKey, score('audit_old'))
  queryClient.setQueryData(trendKey, { project: projectName, points: [] })
  seedPages(queryClient, { project: projectName, runId: 'audit_old', auditedAt: null, total: 0, pages: [] })
  return queryClient
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

beforeEach(() => {
  resetRunTracker()
  resetToasts()
  launchProbe.capture = false
  launchProbe.mutate.mockReset()
  launchProbe.dispatch = undefined
  window.sessionStorage.clear()
})

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
  resetRunTracker()
  resetToasts()
  vi.restoreAllMocks()
})

test('shows an active audit and prevents a duplicate re-run', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(auditRunsKey, [run('audit_running', 'running')])

  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} />
    </QueryClientProvider>,
  )

  expect((screen.getByRole('button', { name: 'Scan running' }) as HTMLButtonElement).disabled).toBe(true)
  expect(screen.getByText('Results refresh automatically when this scan finishes.')).not.toBeNull()
})

test('refreshes the score, trend, and pages when a newer audit completes', async () => {
  const queryClient = makeClient()
  queryClient.setQueryData(auditRunsKey, [run('audit_new', 'completed')])

  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.includes('/agent-readiness/pages')) {
      return jsonResponse({ project: projectName, runId: 'audit_new', auditedAt: null, total: 0, pages: [] })
    }
    if (url.includes('/agent-readiness/trend')) {
      return jsonResponse({ project: projectName, points: [] })
    }
    if (url.includes('/agent-readiness')) {
      return jsonResponse(score('audit_new', 90))
    }
    throw new Error(`Unexpected fetch: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)

  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} />
    </QueryClientProvider>,
  )

  await waitFor(() => expect(screen.getByText('90')).not.toBeNull())
  const fetchedUrls = fetchMock.mock.calls.map(([input]) => input instanceof Request ? input.url : String(input))
  expect(fetchedUrls.some((url) => url.includes('/agent-readiness/pages'))).toBe(true)
  expect(fetchedUrls.some((url) => url.includes('/agent-readiness/trend'))).toBe(true)
})

test('loads the scorecard and pages for a selected historical audit', async () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey, score('audit_new', 90))
  seedPages(queryClient, { project: projectName, runId: 'audit_new', auditedAt: null, total: 0, pages: [] })
  queryClient.setQueryData(trendKey, {
    project: projectName,
    points: [
      { runId: 'audit_old', auditedAt: '2026-07-01T18:16:33.000Z', aggregateScore: 72, pagesAudited: 35 },
      { runId: 'audit_new', auditedAt: '2026-07-14T18:16:33.000Z', aggregateScore: 90, pagesAudited: 39 },
    ],
  })
  queryClient.setQueryData(auditRunsKey, [run('audit_new', 'completed')])

  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.includes('/agent-readiness/pages')) {
      return jsonResponse({ project: projectName, runId: 'audit_old', auditedAt: '2026-07-01T18:16:33.000Z', total: 0, pages: [] })
    }
    if (url.includes('/agent-readiness')) {
      return jsonResponse(score('audit_old', 72))
    }
    throw new Error(`Unexpected fetch: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)

  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} />
    </QueryClientProvider>,
  )

  fireEvent.change(screen.getByRole('combobox', { name: 'View an Agent Readiness audit scan' }), {
    target: { value: 'audit_old' },
  })

  await waitFor(() => expect(screen.getByText('72')).not.toBeNull())
  expect(screen.getByText('Agent Readiness history')).not.toBeNull()
  const fetchedUrls = fetchMock.mock.calls.map(([input]) => input instanceof Request ? input.url : String(input))
  expect(fetchedUrls.some((url) => url.includes('runId=audit_old'))).toBe(true)
  expect(fetchedUrls.filter((url) => url.includes('runId=audit_old'))).toHaveLength(2)
})

test('factor results come from their server status even when the higher average failed', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(auditRunsKey, [])
  queryClient.setQueryData(scoreKey, {
    ...score('audit_old'), pagesAudited: 50, pagesDiscovered: 50,
    factors: [
      { id: 'ai-crawler-access', name: 'AI Crawler Access', weight: 4, avgScore: 88, status: 'fail', pagesPassing: 49, pagesPartial: 0, pagesFailing: 1 },
      { id: 'content-depth', name: 'Content Depth', weight: 10, avgScore: 74, status: 'partial', pagesPassing: 49, pagesPartial: 1, pagesFailing: 0 },
    ],
  })
  render(<QueryClientProvider client={queryClient}><TechnicalAeoSection projectName={projectName} projectId={projectId} /></QueryClientProvider>)
  const failed = within(screen.getByRole('row', { name: /AI Crawler Access/ }))
  const partial = within(screen.getByRole('row', { name: /Content Depth/ }))
  expect(failed.getByText('88')).not.toBeNull()
  expect(failed.getByText('Fail')).not.toBeNull()
  expect(partial.getByText('74')).not.toBeNull()
  expect(partial.getByText('Partial')).not.toBeNull()
})

test('shows a cross-cutting issue share as the API sent it, through formatPercent', () => {
  const queryClient = makeClient()
  // 1 of 3 audited pages is 33.333333% on the wire.
  const issue = { ...scoreWithFinding().crossCuttingIssues[0]!, affectedPages: 1, totalPages: 3, affectedPct: 33.333333 }
  queryClient.setQueryData(scoreKey, { ...scoreWithFinding(), crossCuttingIssues: [issue] })

  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} />
    </QueryClientProvider>,
  )

  expect(screen.getByText('avg 30 · affects 1 of 3 pages (33.3%)')).not.toBeNull()
})

test('preserves the crawl error as the tooltip on a truncated page URL', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey, { ...score('audit_old'), pagesErrored: 1 })
  const url = `https://citypoint.example/${'long-path-segment-'.repeat(8)}failed`
  seedPages(queryClient, {
    project: projectName,
    runId: 'audit_old',
    auditedAt: null,
    total: 1,
    pages: [{
      url,
      status: 'error',
      error: 'Crawl timed out after 30 seconds',
      overallScore: 0,
    }],
  })

  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} />
    </QueryClientProvider>,
  )

  const visibleUrl = screen.getByText(`${[...url].slice(0, 54).join('')}…${[...url].slice(-20).join('')}`)
  expect(visibleUrl.parentElement?.getAttribute('title')).toBe('Crawl timed out after 30 seconds')
  expect(visibleUrl.parentElement?.querySelector('.sr-only')?.textContent).toBe(url)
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

test('a partial crawl scores the pages it reached, and never claims the site', () => {
  // `partial` is the normal outcome of a bounded first scan, not an exception.
  // Labelling it "Agent Readiness score / Pass" makes exactly the claim the agent setup
  // request forbids ("never present it as a full-site result").
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey, { ...score('audit_partial', 86), runStatus: 'partial' })
  seedPages(queryClient, { project: projectName, runId: 'audit_partial', auditedAt: '2026-07-14T18:16:33.000Z', total: 0, pages: [] })

  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} integrated />
    </QueryClientProvider>,
  )

  expect(screen.getByText('Score so far')).not.toBeNull()
  expect(screen.getByText('Part of the site')).not.toBeNull()
  expect(screen.queryByText('Agent Readiness score')).toBeNull()
  expect(screen.getByLabelText(/from a scan that did not cover the whole site/)).not.toBeNull()
})

test('Inspect opens the exact check and Back restores the filtered finding and focus', async () => {
  const runId = 'audit_old'
  const url = 'https://citypoint.example/services'
  const page = { nodeKey: 'services', path: '/services', url, inventoryEligible: true, healthState: 'eligible',
    indexabilityReasons: [], fetchState: 'html', httpStatus: 200, auditScore: 52, auditState: 'complete' }
  const factor = { ...scoreWithFinding().factors[0], id: 'ai-crawler-access', name: 'AI Crawler Access',
    applicable: true, score: 30, findings: [{ type: 'missing', code: 'robots', message: 'GPTBot is blocked.' }], recommendations: [] }
  const receipts: Record<string, unknown> = {
    '/runs': { scans: [{ runId, status: 'completed', hasCrawlData: true }] },
    '': scoreWithFinding(),
    '/crawl': { runId, runStatus: 'completed', complete: true, hasCrawlData: true, detailsAvailable: true, deadLinks: { state: 'disabled' },
      counts: { pagesDiscovered: 2, pagesFetched: 2, pagesEligible: 2, internalLinks: 1 } },
    '/crawl/pages': { runId, pages: [page], total: 1, nextCursor: null },
    '/pages': { runId, total: 2, pages: [{ url, status: 'success', overallScore: 52, factors: [factor] }] },
    '/crawl/pages/audit': { runId, ...page, state: 'ready', evidenceState: 'complete', criticalDefects: [],
      factors: [{ ...factor, id: 'freshness', name: 'Freshness', findings: [] }, factor] },
  }
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname.split('/agent-readiness')[1]
    return path !== undefined && path in receipts ? jsonResponse(receipts[path]) : new Response('{}', { status: 503 })
  }))
  render(<QueryClientProvider client={makeClient()}>
    <SiteHealthSection projectName={projectName} projectId={projectId} />
  </QueryClientProvider>)
  fireEvent.click(screen.getByRole('tab', { name: 'Score' }))
  await screen.findByText('Score 52/100')
  const search = await screen.findByRole('searchbox', { name: 'Search checks' })
  fireEvent.change(search, { target: { value: 'crawler' } })
  fireEvent.click(screen.getByRole('button', { name: 'AI Crawler Access' }))
  const trigger = await screen.findByRole('button', { name: `Inspect ${url} in this scan` })
  fireEvent.click(trigger)
  const target = (await screen.findByText('GPTBot is blocked.')).closest('details')
  expect(target?.open).toBe(true)
  expect(document.activeElement).toBe(target?.querySelector('summary'))
  expect(screen.getByText('Freshness').closest('details')?.open).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Back to finding' }))
  expect(document.activeElement).toBe(trigger)
  expect((screen.getByRole('searchbox', { name: 'Search checks' }) as HTMLInputElement).value).toBe('crawler')
})

test('a viewer without a score gets a read-only next action', () => {
  const client = makeClient()
  client.setQueryData(scoreKey, { ...score('audit_old'), hasData: false })
  render(<QueryClientProvider client={client}>
    <AccountProvider account={{ name: 'Viewer', role: 'viewer' }}>
      <TechnicalAeoSection integrated projectName={projectName} projectId={projectId} />
    </AccountProvider>
  </QueryClientProvider>)
  expect(screen.queryByText(/Run a new Agent Readiness/)).toBeNull()
  expect(screen.getByText(/Ask the project administrator/)).not.toBeNull()
})

test('distills the integrated view to a score and its actionable findings', async () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey, {
    ...score('audit_old', 52),
    pagesDiscovered: 2,
    pagesAudited: 2,
    pagesSkipped: 0,
    factors: [
      {
        id: 'ai-crawler-access',
        name: 'AI Crawler Access',
        weight: 20,
        avgScore: 30,
        status: 'fail',
        pagesPassing: 0,
        pagesPartial: 0,
        pagesFailing: 2,
      },
      {
        id: 'structured-data',
        name: 'Structured Data',
        weight: 15,
        avgScore: 74,
        status: 'pass',
        pagesPassing: 1,
        pagesPartial: 1,
        pagesFailing: 0,
      },
    ],
    crossCuttingIssues: [{
      factorId: 'ai-crawler-access',
      factorName: 'AI Crawler Access',
      avgScore: 30,
      affectedPages: 2,
      totalPages: 2,
      affectedPct: 100,
      topRecommendations: ['Allow GPTBot in robots.txt'],
    }],
  })
  seedPages(queryClient, {
    project: projectName,
    runId: 'audit_old',
    auditedAt: '2026-07-14T18:16:33.000Z',
    total: 2,
    pages: [
      {
        url: 'https://citypoint.example/',
        status: 'success',
        overallScore: 44,
        factors: [{ id: 'ai-crawler-access', name: 'AI Crawler Access', weight: 20, score: 35 }],
      },
      {
        url: 'https://citypoint.example/services',
        status: 'success',
        overallScore: 60,
        factors: [{ id: 'ai-crawler-access', name: 'AI Crawler Access', weight: 20, score: 25 }],
      },
    ],
  })
  queryClient.setQueryData(trendKey, {
    project: projectName,
    points: [
      { runId: 'audit_older', auditedAt: '2026-07-01T18:16:33.000Z', aggregateScore: 48, pagesAudited: 2 },
      { runId: 'audit_old', auditedAt: '2026-07-14T18:16:33.000Z', aggregateScore: 52, pagesAudited: 2 },
    ],
  })

  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection
        projectName={projectName}
        projectId={projectId}
        integrated
      />
    </QueryClientProvider>,
  )

  expect(screen.getByLabelText('Agent Readiness score 52 out of 100')).not.toBeNull()
  // The Score view names the feature's score once; its table says "Check".
  expect(screen.getByText('Agent Readiness score').tagName).toBe('P')
  expect(screen.getAllByRole('columnheader').map(header => header.textContent)).toEqual(['Check', 'Score', 'Worst page', 'Pages affected'])
  // "Scored", because the scan counts above it say "Pages checked" for every page loaded.
  expect(screen.getByText('2 pages scored')).not.toBeNull()
  expect(screen.queryByText(/pages? checked/)).toBeNull()
  expect(screen.getByText('2 checks with pages below pass')).not.toBeNull()
  const findingsHeading = screen.getByRole('heading', { name: 'Findings' })
  expect(findingsHeading).not.toBeNull()
  expect(screen.getByText('Select a check to see affected pages and recommended fixes.')).not.toBeNull()
  expect(screen.getByText('Pages affected')).not.toBeNull()

  const failingFactor = screen.getByRole('button', { name: 'AI Crawler Access' })
  expect(failingFactor.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText('Allow GPTBot in robots.txt')).toBeNull()
  expect(screen.queryByRole('link', { name: 'https://citypoint.example/services' })).toBeNull()
  fireEvent.click(failingFactor)
  expect(failingFactor.getAttribute('aria-expanded')).toBe('true')
  expect(screen.getByText('Allow GPTBot in robots.txt')).not.toBeNull()
  // The worst score for this check belongs to the better-scoring page overall.
  const affected = within(screen.getByRole('region', { name: 'Affected pages (2)' }))
  expect(affected.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual([
    'https://citypoint.example/services', 'https://citypoint.example/',
  ])
  fireEvent.change(affected.getByRole('searchbox', { name: 'Search loaded affected pages' }), { target: { value: 'services' } })
  expect(affected.getByRole('link').getAttribute('href')).toBe('https://citypoint.example/services')
  expect(screen.getByRole('heading', { name: 'Affected pages (2)' })).toBeTruthy()

  expect(screen.queryByRole('heading', { name: 'Agent Readiness score over time' })).toBeNull()
  expect(screen.queryByRole('heading', { name: 'Prioritized fixes' })).toBeNull()
  expect(screen.queryByRole('heading', { name: 'Per-page breakdown' })).toBeNull()
})

test('lists integrated findings worst first and names the worst page beside each average', () => {
  const queryClient = makeClient()
  const factor = (id: string, name: string, avgScore: number, status: 'pass' | 'partial' | 'fail', pagesPartial: number, pagesFailing: number) => ({
    id, name, weight: 6, avgScore, status, pagesPassing: 10 - pagesPartial - pagesFailing, pagesPartial, pagesFailing,
  })
  // The API's own order, which is not worst first.
  queryClient.setQueryData(scoreKey, {
    ...score('audit_old', 72),
    pagesAudited: 10,
    factors: [
      factor('technical-seo', 'Technical SEO', 95, 'pass', 0, 0),
      factor('schema-validity', 'Schema Validity', 95, 'pass', 0, 0),
      factor('content-depth', 'Content Depth', 74, 'partial', 3, 0),
      factor('ai-crawler-access', 'AI Crawler Access', 87, 'fail', 0, 2),
      factor('faq-content', 'FAQ Content', 61, 'partial', 3, 0),
      factor('structured-data', 'Structured Data', 72, 'fail', 0, 1),
      factor('named-entities', 'Named Entities', 79, 'partial', 4, 0),
    ],
  })

  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} integrated />
    </QueryClientProvider>,
  )

  const table = screen.getByRole('columnheader', { name: 'Worst page' }).closest('table')!
  const rows = within(table).getAllByRole('row').slice(1)
    .map(row => within(row).getAllByRole('cell').map(cell => cell.textContent))
  // Fail, then Partial, then Pass, whatever the average. Within a band, more
  // pages affected first (AI Crawler Access before the lower-scoring Structured
  // Data), then the lower score (FAQ Content before Content Depth), and an exact
  // tie keeps the API's order (Technical SEO before Schema Validity).
  expect(rows).toEqual([
    ['AI Crawler Access', '87/100', 'Fail', '2 of 10'],
    ['Structured Data', '72/100', 'Fail', '1 of 10'],
    ['Named Entities', '79/100', 'Partial', '4 of 10'],
    ['FAQ Content', '61/100', 'Partial', '3 of 10'],
    ['Content Depth', '74/100', 'Partial', '3 of 10'],
    ['Technical SEO', '95/100', 'Pass', '0 of 10'],
    ['Schema Validity', '95/100', 'Pass', '0 of 10'],
  ])
  expect(screen.getByRole('button', {
    name: 'Score is the check\'s average across scored pages. Worst page is the band of its lowest-scoring page: Fail below 40, Partial 40 to 69, Pass 70 or more. Pages affected counts pages below 70. Checks are listed worst first.',
  })).not.toBeNull()

  // The shortcut covers the full scan, even after a search for a passing check.
  const search = screen.getByRole('searchbox', { name: 'Search checks' })
  fireEvent.change(search, { target: { value: 'Schema' } })
  expect(within(table).queryByText('AI Crawler Access')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '5 checks with pages below pass' }))
  expect(document.activeElement).toBe(screen.getByRole('combobox', { name: 'Filter checks by worst page' }))
  expect(within(table).getAllByRole('row').slice(1).map(row => within(row).getAllByRole('cell')[0]?.textContent))
    .toEqual(['AI Crawler Access', 'Structured Data', 'Named Entities', 'FAQ Content', 'Content Depth'])
})

test('keeps the integrated findings table readable while affected pages load', async () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey, scoreWithFinding())
  queryClient.removeQueries({ queryKey: pagesKey })
  vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => undefined)))

  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} integrated />
    </QueryClientProvider>,
  )

  const factorButton = screen.getByRole('button', { name: 'AI Crawler Access' })
  expect(factorButton.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(factorButton)
  expect(await screen.findByText('Loading affected pages…')).not.toBeNull()
  // Filtering and reopening a check must not mistake pending evidence for a missing result.
  fireEvent.change(screen.getByRole('combobox', { name: 'Filter checks by worst page' }), { target: { value: 'pass' } })
  expect(screen.queryByRole('button', { name: 'AI Crawler Access' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Reset' }))
  fireEvent.click(screen.getByRole('button', { name: 'AI Crawler Access' }))
  expect(screen.getByText('Loading affected pages…')).not.toBeNull()
  expect(screen.queryByText('Page details are not available in the loaded page sample.')).toBeNull()
  expect(screen.queryByText(/Sample from the 0 lowest-scoring pages/)).toBeNull()
})

test('shows a focused retry when integrated affected pages fail to load', async () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey, scoreWithFinding())
  queryClient.removeQueries({ queryKey: pagesKey })
  let pageCalls = 0
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.includes('/agent-readiness/pages')) pageCalls += 1
    return new Response('{"error":"unavailable"}', {
      status: 503,
      headers: { 'content-type': 'application/json' },
    })
  })
  vi.stubGlobal('fetch', fetchMock)

  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} integrated />
    </QueryClientProvider>,
  )

  const factorButton = screen.getByRole('button', { name: 'AI Crawler Access' })
  expect(factorButton.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(factorButton)
  expect(await screen.findByText('Affected pages could not load')).not.toBeNull()
  expect(screen.queryByText('Page details are not available in the loaded page sample.')).toBeNull()
  expect(screen.queryByText(/Sample from the 0 lowest-scoring pages/)).toBeNull()

  const callsBeforeRetry = pageCalls
  fireEvent.click(screen.getByRole('button', { name: 'Retry affected pages' }))
  await waitFor(() => expect(pageCalls).toBeGreaterThan(callsBeforeRetry))
})

test('keeps recommendation-free integrated findings truthful and single-column', async () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey, {
    ...scoreWithFinding(),
    crossCuttingIssues: [{
      ...scoreWithFinding().crossCuttingIssues[0],
      topRecommendations: [],
    }],
  })

  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} integrated />
    </QueryClientProvider>,
  )

  expect(screen.getByText('Select a check to see affected pages and score details.')).not.toBeNull()
  expect(screen.queryByText('Open a check to see affected pages and fixes.')).toBeNull()
  expect(screen.queryByRole('heading', { name: 'Recommended fixes' })).toBeNull()

  const factorButton = screen.getByRole('button', { name: 'AI Crawler Access' })
  expect(factorButton.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(factorButton)
  expect(factorButton.getAttribute('aria-expanded')).toBe('true')
  expect(factorButton.hasAttribute('aria-controls')).toBe(false)
  const affectedPagesHeading = screen.getByRole('heading', { name: 'Affected pages (2)' })
  expect(affectedPagesHeading.closest('.grid')?.className).not.toContain('lg:grid-cols-2')

  fireEvent.click(factorButton)
  expect(factorButton.getAttribute('aria-expanded')).toBe('false')
  expect(factorButton.hasAttribute('aria-controls')).toBe(false)
})

test.each([false, true])('managed standalone audit controls are role-aware (hasData=%s)', hasData => {
  for (const role of ['viewer', 'admin'] as const) {
    window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['site-audit'] } }
    const queryClient = makeClient()
    queryClient.setQueryData(scoreKey, { ...scoreWithFinding(), hasData })
    render(<QueryClientProvider client={queryClient}>
      <AccountProvider account={{ name: 'Test account', role }}>
        <TechnicalAeoSection projectName={projectName} projectId={projectId} />
      </AccountProvider>
    </QueryClientProvider>)
    const button = screen.queryByRole('button', { name: hasData ? 'Re-run scan' : 'Run first scan' })
    expect(Boolean(button)).toBe(role === 'admin')
    cleanup()
    queryClient.clear()
  }
})

test('managed standalone audit dispatcher refuses an already-rendered viewer launch', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(auditRunsKey, [])
  launchProbe.capture = true
  render(<QueryClientProvider client={queryClient}>
    <AccountProvider account={{ name: 'Test account', role: 'viewer' }}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} />
    </AccountProvider>
  </QueryClientProvider>)
  // Capture the real dispatcher independently of WriteButton's disabled state.
  expect(launchProbe.dispatch).toBeTypeOf('function')
  window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['site-audit'] } }
  launchProbe.dispatch!()
  expect(launchProbe.mutate).not.toHaveBeenCalled()
})

test.each(['running', 'failed'] as const)('managed viewer keeps the scorecard and %s scan state', status => {
  window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['site-audit'] } }
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey, scoreWithFinding())
  queryClient.setQueryData(auditRunsKey, [{ ...run('audit_new', status), error: status === 'failed' ? 'The scan timed out.' : null }])
  render(<QueryClientProvider client={queryClient}>
    <AccountProvider account={{ name: 'Test account', role: 'viewer' }}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} />
    </AccountProvider>
  </QueryClientProvider>)
  expect(screen.getByText('52')).not.toBeNull()
  expect(screen.getAllByText('AI Crawler Access').length).toBeGreaterThan(0)
  if (status === 'running') expect(screen.getByText('Results refresh automatically when this scan finishes.')).not.toBeNull()
  expect(screen.queryByRole('button', { name: /Re-run scan|Scan running/ })).toBeNull()
})

/**
 * The sixteen core factors with the share of the score the audit engine
 * records when all of them apply. The weights sum to 111, so a weight shown
 * with a percent sign overstates every factor; the shares add up to 100.
 */
const CORE_FACTOR_SHARES = [
  { id: 'structured-data', name: 'Structured Data (JSON-LD)', weight: 12, sharePct: 10.9, shown: '10.9%' },
  { id: 'content-depth', name: 'Content Depth', weight: 10, sharePct: 9, shown: '9.0%' },
  { id: 'citations', name: 'Citations & Authority Signals', weight: 8, sharePct: 7.2, shown: '7.2%' },
  { id: 'eeat-signals', name: 'E-E-A-T Signals', weight: 8, sharePct: 7.2, shown: '7.2%' },
  { id: 'faq-content', name: 'FAQ Content', weight: 8, sharePct: 7.2, shown: '7.2%' },
  { id: 'schema-completeness', name: 'Schema Completeness', weight: 8, sharePct: 7.2, shown: '7.2%' },
  { id: 'content-freshness', name: 'Content Freshness', weight: 7, sharePct: 6.3, shown: '6.3%' },
  { id: 'entity-consistency', name: 'Entity Consistency', weight: 7, sharePct: 6.3, shown: '6.3%' },
  { id: 'content-extractability', name: 'Content Extractability', weight: 6, sharePct: 5.4, shown: '5.4%' },
  { id: 'definition-blocks', name: 'Definition Blocks', weight: 6, sharePct: 5.4, shown: '5.4%' },
  { id: 'named-entities', name: 'Named Entities', weight: 6, sharePct: 5.4, shown: '5.4%' },
  { id: 'snippet-eligibility', name: 'Snippet Eligibility', weight: 6, sharePct: 5.4, shown: '5.4%' },
  { id: 'ai-access-files', name: 'AI Access Files (llms.txt, sitemap)', weight: 5, sharePct: 4.5, shown: '4.5%' },
  { id: 'schema-validity', name: 'Schema Validity', weight: 5, sharePct: 4.5, shown: '4.5%' },
  { id: 'technical-seo', name: 'Technical SEO', weight: 5, sharePct: 4.5, shown: '4.5%' },
  { id: 'ai-crawler-access', name: 'AI Crawler Access', weight: 4, sharePct: 3.6, shown: '3.6%' },
] as const

/** A weight printed as a percent: `12%`, but not the `2%` inside `7.2%`. */
const WEIGHT_AS_PERCENT = /(?<![\d.])(?:1[02]|[4-8])%/

function scoreWithCoreFactors(recorded: boolean) {
  return {
    ...score('audit_old', 84),
    factors: CORE_FACTOR_SHARES.map(({ shown: _shown, ...factor }) => ({
      ...factor,
      sharePct: recorded ? factor.sharePct : null,
      avgScore: 84,
      status: 'pass',
      pagesPassing: 39,
      pagesPartial: 0,
      pagesFailing: 0,
    })),
  }
}

function factorScorecard(): HTMLElement {
  return screen.getByRole('columnheader', { name: 'Share' }).closest('table')!
}

function shareCell(table: HTMLElement, factorName: string): HTMLElement {
  const row = within(table).getByRole('button', { name: factorName }).closest('tr')!
  return within(row).getAllByRole('cell')[1]!
}

test('shows each ranking factor share of the site score, and the shares add up to 100%', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey, scoreWithCoreFactors(true))

  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} />
    </QueryClientProvider>,
  )

  const table = factorScorecard()
  expect(within(table).queryByRole('columnheader', { name: 'Weight' })).toBeNull()
  const shown = CORE_FACTOR_SHARES.map((factor) => shareCell(table, factor.name).textContent)
  expect(shown).toEqual(CORE_FACTOR_SHARES.map((factor) => factor.shown))
  const total = shown.reduce((sum, text) => sum + Number.parseFloat(text!), 0)
  expect(Number(total.toFixed(1))).toBe(100)
  // The raw weights (12, 10, 8, ...) are never printed as percentages.
  expect(table.textContent).not.toMatch(WEIGHT_AS_PERCENT)
})

test('shows Not recorded, never the weight, for a scan that did not record shares', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey, scoreWithCoreFactors(false))

  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} />
    </QueryClientProvider>,
  )

  const table = factorScorecard()
  for (const factor of CORE_FACTOR_SHARES) {
    const cell = shareCell(table, factor.name)
    expect(cell.querySelector('[aria-hidden="true"]')?.textContent).toBe('Not recorded')
    expect(within(cell).getByText(FACTOR_SHARE_NOT_RECORDED).className).toContain('sr-only')
  }
  expect(table.textContent).not.toMatch(WEIGHT_AS_PERCENT)
})

test('names the site-score share of an expanded check, and nothing for a scan without shares', () => {
  const withShare = {
    ...scoreWithFinding(),
    factors: [{ ...scoreWithFinding().factors[0], weight: 4, sharePct: 3.6 }],
  }
  for (const [data, expected] of [[withShare, 'Worth 3.6% of the site score'], [scoreWithFinding(), null]] as const) {
    const queryClient = makeClient()
    queryClient.setQueryData(scoreKey, data)
    render(
      <QueryClientProvider client={queryClient}>
        <TechnicalAeoSection projectName={projectName} projectId={projectId} integrated />
      </QueryClientProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'AI Crawler Access' }))
    expect(screen.getByText('Allow GPTBot in robots.txt')).not.toBeNull()
    if (expected) {
      expect(screen.getByText(expected)).not.toBeNull()
      expect(factorShareOfScoreLabel(3.6, 'site')).toBe(expected)
    } else {
      expect(screen.queryByText(/of the site score/)).toBeNull()
    }
    // Neither the old "Weight: 4%" line nor the fixture's weight of 20 appears as a percent.
    expect(screen.queryByText(/Weight:/)).toBeNull()
    expect(document.body.textContent).not.toMatch(/(?<![\d.])(?:4|20)% of the site score/)
    cleanup()
    queryClient.clear()
  }
})

test('explains optional checks without opening their affected-page rows', () => {
  const queryClient = makeClient()
  const factors = [
    { id: 'geographic-signals', name: 'Geographic Signals' },
    { id: 'agent-skill-exposure', name: 'Agent Skill Exposure' },
  ]
  queryClient.setQueryData(scoreKey, {
    ...score('audit_old'),
    factors: factors.map(factor => ({ ...factor, weight: 6, avgScore: 80, status: 'pass', pagesPassing: 39, pagesPartial: 0, pagesFailing: 0 })),
  })
  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} integrated />
    </QueryClientProvider>,
  )
  for (const factor of factors) {
    const row = screen.getByRole('button', { name: factor.name })
    const help = within(row.closest('tr')!).getByRole('button', { name: SITE_HEALTH_CHECK_HELP[factor.id] })
    fireEvent.click(help)
    expect(help.getAttribute('aria-expanded')).toBe('true')
    expect(row.getAttribute('aria-expanded')).toBe('false')
    fireEvent.keyDown(help, { key: 'Escape' })
    expect(help.getAttribute('aria-expanded')).toBe('false')
  }
})

test('a scan of more than one site keeps one headline score and gives each site its own behind By site', () => {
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

  expect(screen.getByLabelText('Agent Readiness score 56 out of 100')).not.toBeNull()
  const bySite = screen.getByText('By site', { selector: 'summary' }).closest('details')!
  expect(bySite.open).toBe(false)
  fireEvent.click(screen.getByText('By site', { selector: 'summary' }))
  const rows = within(bySite).getAllByRole('row').map(row => [...row.children].map(cell => cell.textContent))
  expect(rows).toEqual([
    ['Site', 'Score', 'Pages scored'],
    ['citypoint.example', '56', '6,523'],
    ['apartments.citypoint.example', '64', '189'],
    ['careers.citypoint.example', 'Not scored', '0'],
  ])
})

test('a scan whose previous scan scored other sites claims no change and says why', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey, {
    ...score('audit_old', 56), deltaScore: null, trend: null, previousScore: 80, deltaUnavailableReason: 'sites-changed',
  })
  render(
    <QueryClientProvider client={queryClient}>
      <TechnicalAeoSection projectName={projectName} projectId={projectId} integrated />
    </QueryClientProvider>,
  )
  expect(screen.getByText('Sites changed')).not.toBeNull()
  expect(screen.getByRole('button', { name: 'Not compared with the previous scan, because it scored different sites.' })).not.toBeNull()
  expect(screen.queryByText(/vs previous/)).toBeNull()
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
