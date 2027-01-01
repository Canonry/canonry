import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import {
  getApiV1ProjectsByNameQueryKey,
  getApiV1ProjectsByNameAgentReadinessQueryKey,
  getApiV1ProjectsByNameAgentReadinessRunsQueryKey,
  getApiV1ProjectsByNameAgentReadinessCrawlPagesInfiniteQueryKey,
  getApiV1ProjectsByNameAgentReadinessCrawlPagesAuditQueryKey,
  getApiV1ProjectsByNameAgentReadinessCrawlPagesQueryKey,
  getApiV1ProjectsByNameAgentReadinessCrawlQueryKey,
  getApiV1ProjectsByNameAgentReadinessGraphQueryKey,
  getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressQueryKey,
  getApiV1ProjectsByNameAgentReadinessTrendQueryKey,
} from '@canonry/canonry-api-client/react-query'

import { SiteHealthSection } from '../src/components/project/SiteHealthSection.js'
import { FACTOR_SHARE_NOT_RECORDED, SITES_CHANGED_HELP } from '../src/components/project/TechnicalAeoSection.js'
import { heyClient } from '../src/api.js'
import type { SiteAuditIssueDto, SiteCrawlPageDto, SiteCrawlSummaryDto } from '@canonry/canonry-contracts'
import { AccountProvider } from '../src/contexts/account-context.js'
import { pinClockIn2026 } from './date-display.js'

const mutationMock = vi.hoisted(() => ({
  mutate: vi.fn(),
  isPending: false,
  data: undefined as { runId: string; status: 'queued' | 'running' } | undefined,
}))

vi.mock('../src/queries/mutations.js', () => ({
  useTriggerSiteAudit: () => ({
    isPending: mutationMock.isPending,
    data: mutationMock.data,
    mutate: mutationMock.mutate,
  }),
}))

vi.mock('@tanstack/react-router', async () => {
  const React = await import('react')
  return {
    Link: ({
      to,
      params,
      children,
      ...props
    }: {
      to: string
      params: { projectName: string }
      children?: React.ReactNode
    }) => React.createElement('a', {
      ...props,
      href: to.replace('$projectName', encodeURIComponent(params.projectName)),
    }, children),
  }
})

vi.mock('../src/components/project/TechnicalAeoSection.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/components/project/TechnicalAeoSection.js')>()
  return {
    ...actual,
    TechnicalAeoSection: ({
      runId,
      integrated,
      onOpenChecksTab,
    }: {
      runId?: string | null
      integrated?: boolean
      onOpenChecksTab?: () => void
    }) => (
      <div data-integrated={integrated ? 'true' : 'false'}>
        <span>Score view for {runId ?? 'latest'}</span>
        {onOpenChecksTab && (
          <button type="button" onClick={onOpenChecksTab}>All checks</button>
        )}
      </div>
    ),
  }
})

const projectName = 'citypoint'
const projectId = 'proj_1'

function scan(
  runId: string,
  status: 'completed' | 'partial' | 'queued' | 'running' | 'failed' | 'cancelled' = 'completed',
  hasCrawlData = true,
) {
  return {
    runId,
    status,
    startedAt: '2026-08-08T18:15:00.000Z',
    finishedAt: status === 'queued' || status === 'running' ? null : '2026-08-08T18:16:33.000Z',
    createdAt: '2026-08-08T18:15:00.000Z',
    hasCrawlData,
  }
}

function scanHistoryKey() {
  return getApiV1ProjectsByNameAgentReadinessRunsQueryKey({
    client: heyClient,
    path: { name: projectName },
    query: { limit: 20 },
  })
}

function scanHistory(...scans: ReturnType<typeof scan>[]) {
  return { project: projectName, scans }
}

function summary(runId: string, pagesDiscovered: number, complete = true): SiteCrawlSummaryDto {
  return {
    project: projectName,
    hasCrawlData: true,
    legacyAuditAvailable: true,
    runId,
    runStatus: complete ? 'completed' as const : 'partial' as const,
    requestedRootUrl: 'https://citypoint.example/',
    rootUrl: 'https://citypoint.example/',
    crawlSchemaVersion: '1',
    engineVersion: '4.6.2',
    normalizationVersion: '1',
    indexabilityVersion: '1',
    linkScoreVersion: '1',
    effectiveOptions: { checkDeadLinks: false },
    complete,
    termination: complete ? null : 'max-pages',
    detailsAvailable: true,
    counts: {
      pagesDiscovered,
      pagesFetched: pagesDiscovered - 2,
      pagesEligible: pagesDiscovered - 5,
      edges: pagesDiscovered * 7,
      internalLinks: 1,
      findings: 4,
    },
    deadLinks: { state: 'disabled' as const },
  }
}

const homePage: SiteCrawlPageDto = {
  nodeKey: 'page_home',
  url: 'https://citypoint.example/',
  finalUrl: 'https://citypoint.example/',
  path: '/',
  parentPath: '/',
  discoverySource: 'root',
  fetchState: 'html',
  httpStatus: 200,
  canonicalUrl: 'https://citypoint.example/',
  indexabilityState: 'indexable',
  indexabilityReasons: [],
  auditState: 'success',
  auditScore: 94,
  inventoryEligible: true,
  depth: 0,
  inboundUniqueEdges: 3,
  outboundUniqueEdges: 8,
  inboundOccurrences: 3,
  outboundOccurrences: 10,
  linkScoreRaw: 1,
  linkScoreNormalized: 100,
  healthState: 'eligible',
  healthReason: 'indexable',
}

const servicesPage: SiteCrawlPageDto = {
  ...homePage,
  nodeKey: 'page_services',
  url: 'https://citypoint.example/services/roof-repair',
  finalUrl: 'https://citypoint.example/services/roof-repair',
  path: '/services/roof-repair',
  parentPath: '/services',
  discoverySource: 'internal-link',
  auditScore: 61,
  depth: 3,
  inboundUniqueEdges: 1,
  outboundUniqueEdges: 2,
  inboundOccurrences: 2,
  outboundOccurrences: 2,
  linkScoreRaw: 0.4,
  linkScoreNormalized: 40,
}

const contactPage: SiteCrawlPageDto = {
  ...servicesPage,
  nodeKey: 'page_contact',
  url: 'https://citypoint.example/contact',
  finalUrl: 'https://citypoint.example/contact',
  path: '/contact',
  parentPath: '/',
  depth: 1,
}

const contentEdge = {
  edgeKey: 'home-services',
  sourceNodeKey: 'page_home',
  targetNodeKey: 'page_services',
  followable: true,
  occurrences: 2,
  isTemplate: false,
}

function scoredPagesKey(runId: string) {
  return {
    client: heyClient,
    path: { name: projectName },
    query: { runId, auditState: 'success', urlVersions: 'exclude' as const, sort: 'score-asc' as const, limit: 200 },
  }
}

function unlistedPagesKey(runId: string) {
  return {
    client: heyClient,
    path: { name: projectName },
    query: { runId, inventoryEligible: false, urlVersions: 'exclude' as const, sort: 'path' as const, limit: 200 },
  }
}

function seedInventoryRows(queryClient: QueryClient, runId: string, pages: SiteCrawlPageDto[], extra: Record<string, unknown> = {}) {
  const input = scoredPagesKey(runId)
  const response = { project: projectName, hasCrawlData: true, runId, total: pages.length, nextCursor: null, pages, ...extra }
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessCrawlPagesInfiniteQueryKey(input), {
    pages: [response],
    pageParams: [input],
  })
}

function seedUnlistedRows(queryClient: QueryClient, runId: string, pages: SiteCrawlPageDto[]) {
  const input = unlistedPagesKey(runId)
  const response = { project: projectName, hasCrawlData: true, runId, total: pages.length, nextCursor: null, pages }
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessCrawlPagesInfiniteQueryKey(input), {
    pages: [response],
    pageParams: [input],
  })
}

function seedIssues(queryClient: QueryClient, runId: string, issues: SiteAuditIssueDto[], state: 'available' | 'partial' | 'unavailable' = 'available', complete = true) {
  queryClient.setQueryData(['agent-readiness-issues-all', projectName, runId], {
    data: { project: projectName, runId, state, complete, total: issues.length, nextCursor: null, issues },
    forbidden: false,
  })
}

function seedRun(
  queryClient: QueryClient,
  runId: string,
  crawlSummary = summary(runId, 42),
  graphOverrides: Record<string, unknown> = {},
) {
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessCrawlQueryKey({
    client: heyClient,
    path: { name: projectName },
    query: { runId },
  }), crawlSummary)
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessGraphQueryKey({
    client: heyClient,
    path: { name: projectName },
    query: { runId, maxNodes: 20_000, maxEdges: 50_000 },
  }), {
    project: projectName,
    hasCrawlData: true,
    runId,
    rootNodeKey: 'page_home',
    layout: {
      state: 'ready',
      version: 'site-health-fa2-v1',
      computedAt: '2026-08-08T18:16:33.000Z',
      templateLinksExcluded: true,
    },
    templateDetection: 'applied',
    linkKind: 'all',
    totalNodes: 2,
    totalEdges: 1,
    totalTemplateEdges: 0,
    totalContentEdges: 1,
    nodes: [
      { ...homePage, x: 0, y: 0 },
      { ...servicesPage, x: 1, y: 1 },
    ],
    edges: [contentEdge],
    omittedNodes: 0,
    omittedEdges: 0,
    sampled: false,
    ...graphOverrides,
  })
  seedInventoryRows(queryClient, runId, [servicesPage, homePage])
  seedUnlistedRows(queryClient, runId, [])
  seedIssues(queryClient, runId, [])
  queryClient.setQueryData(['agent-readiness-factor-pages-all', projectName, runId], [])
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessCrawlPagesAuditQueryKey({
    client: heyClient,
    path: { name: projectName },
    query: { runId, nodeKey: 'page_services' },
  }), {
    state: 'ready',
    project: projectName,
    runId,
    complete: crawlSummary.complete,
    termination: crawlSummary.termination,
    nodeKey: 'page_services',
    url: servicesPage.url,
    auditState: 'complete',
    auditScore: 61,
    evidenceState: 'complete',
    factors: [{
      id: 'content-depth',
      name: 'Content Depth',
      weight: 12,
      score: 35,
      status: 'fail',
      applicable: true,
      findings: [{ type: 'missing', code: 'content-depth.word-count.low', message: 'The page is too thin.' }],
      recommendations: ['Add complete answers to the page.'],
    }],
    criticalDefects: [],
  })
}

function storedProject(siteAuditMaxPages: number | null) {
  return {
    id: projectId, name: projectName, displayName: 'Citypoint', canonicalDomain: 'citypoint.example',
    ownedDomains: [], aliases: [], qualifiedAliases: [], country: 'US', language: 'en', tags: [], labels: {},
    providers: [], providerModels: {}, providerDispatchModes: {}, locations: [], defaultLocation: null,
    autoExtractBacklinks: false, siteAuditMaxPages, configSource: 'api' as const, configRevision: 1,
    createdAt: '2026-08-01T00:00:00.000Z', updatedAt: '2026-08-01T00:00:00.000Z',
  }
}

function projectKey() {
  return getApiV1ProjectsByNameQueryKey({ client: heyClient, path: { name: projectName } })
}

function scoreKey(runId: string) {
  return getApiV1ProjectsByNameAgentReadinessQueryKey({ client: heyClient, path: { name: projectName }, query: { runId } })
}

function scoreResponse(runId: string, aggregateScore: number, runStatus: 'completed' | 'partial' = 'completed', hasData = true) {
  return {
    project: projectName, hasData, runId, runStatus,
    sitemapUrl: 'https://citypoint.example/sitemap.xml', auditedAt: '2026-08-08T18:16:33.000Z',
    aggregateScore, pagesDiscovered: 42, pagesAudited: 37, pagesSkipped: 0, pagesErrored: 0,
    deltaScore: null, trend: null, previousScore: null, previousAuditedAt: null,
    factors: [], crossCuttingIssues: [], prioritizedFixes: [],
  }
}

function makeClient() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  })
  queryClient.setQueryData(projectKey(), storedProject(null))
  queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_1')))
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessCrawlQueryKey({
    client: heyClient,
    path: { name: projectName },
  }), summary('run_1', 42))
  seedRun(queryClient, 'run_1')
  queryClient.setQueryData(scoreKey('run_1'), scoreResponse('run_1', 84))
  return queryClient
}

function renderSection(
  queryClient = makeClient(),
  props: Partial<React.ComponentProps<typeof SiteHealthSection>> = {},
  role?: 'admin' | 'viewer',
) {
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={role ? { name: 'Test account', role } : null}>
        <SiteHealthSection projectName={projectName} projectId={projectId} {...props} />
      </AccountProvider>
    </QueryClientProvider>,
  )
  return queryClient
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function deferredResponse() {
  let resolve!: (value: Response) => void
  const promise = new Promise<Response>(done => { resolve = done })
  return { promise, resolve }
}

type SiteRead = { method: string; path: string; query: Record<string, string> }
function installSiteReads(receipts: Record<string, unknown>) {
  const reads: SiteRead[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    reads.push({ method: input instanceof Request ? input.method : init?.method ?? 'GET', path: url.pathname, query: Object.fromEntries(url.searchParams) })
    const key = Object.keys(receipts).sort((left, right) => right.length - left.length).find(path => url.pathname.endsWith(path))
    if (!key) return jsonResponse({ error: { code: 'NOT_FOUND', message: 'No fixture for this read' } }, 404)
    const entry = receipts[key]
    const body = typeof entry === 'function' ? await (entry as (url: URL) => unknown)(url) : await entry
    return body instanceof Response ? body : jsonResponse(body)
  }))
  return reads
}

function numbersStrip(): HTMLElement {
  const el = document.querySelector('[data-numbers]')
  if (!el) throw new Error('Expected [data-numbers] strip')
  return el as HTMLElement
}

function openScanAgainSheet() {
  fireEvent.click(screen.getByRole('button', { name: /Scan again|Scan the site|Run scan again/ }))
  return screen.getByRole('dialog', { name: /Scan again|Scan the site/ })
}

function storedNeighbor(edgeKey: string) {
  return {
    edgeKey,
    sourceNodeKey: `source-${edgeKey}`,
    sourceUrl: `https://citypoint.example/${edgeKey}`,
    targetNodeKey: 'page_services',
    targetUrl: servicesPage.url,
    relation: 'anchor',
    internal: true,
    followable: true,
    occurrences: 1,
    followableOccurrences: 1,
    nofollowOccurrences: 0,
    anchors: ['Roof repair'],
    isTemplate: false,
    templateRatio: 0.1,
    templateSource: 'ubiquity',
    placementOccurrences: null,
  }
}

function seedExactProgress(queryClient: QueryClient, phase: 'failed' | 'cancelled' | 'queued' | 'checking') {
  const status = phase === 'checking' ? 'running' : phase
  queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_selected', status, false), scan('run_1')))
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressQueryKey({
    client: heyClient, path: { name: projectName, runId: 'run_selected' },
  }), {
    project: projectName, runId: 'run_selected', status, phase,
    attempt: null, layout: { state: 'pending', layoutVersion: null, failureCode: null, updatedAt: null },
    error: status === 'failed' ? 'The crawl could not reach the sitemap.' : null,
  })
}

beforeEach(() => {
  window.sessionStorage.clear()
  mutationMock.mutate.mockReset()
  mutationMock.isPending = false
  mutationMock.data = undefined
  Reflect.deleteProperty(window, '__CANONRY_CONFIG__')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

test('managed scans hide the plain recovery button on a cold failed-run handoff for a viewer', () => {
  window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['site-audit'] } }
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_failed', 'failed', false), scan('run_1')))
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressQueryKey({
    client: heyClient, path: { name: projectName, runId: 'run_failed' },
  }), {
    project: projectName, runId: 'run_failed', status: 'failed', phase: 'failed',
    attempt: null, layout: { state: 'pending', layoutVersion: null, failureCode: null, updatedAt: null },
    error: 'The crawl could not reach the sitemap.',
  })
  renderSection(queryClient, { initialRunId: 'run_failed' }, 'viewer')
  const recovery = screen.getByRole('alert', { name: 'Audit scan recovery' })
  expect(recovery.textContent).toContain('The crawl could not reach the sitemap.')
  expect(within(recovery).queryByRole('button', { name: 'Run scan again' })).toBeNull()
  expect(screen.queryByRole('button', { name: /Scan again|Scan the site|Run scan/ })).toBeNull()
  expect(mutationMock.mutate).not.toHaveBeenCalled()
})

test('public demo hides Agent Readiness audit scan controls and skips the unavailable schedule read', async () => {
  window.__CANONRY_CONFIG__ = { demo: { enabled: true, readOnly: true, sampleData: true } }
  const request = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ code: 'NOT_FOUND' }), { status: 404, headers: { 'content-type': 'application/json' } }))
  vi.stubGlobal('fetch', request)
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_1')))
  renderSection(queryClient, {}, 'viewer')

  expect(screen.queryByRole('button', { name: /Scan again|Scan the site|Run scan/ })).toBeNull()
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Scans are run by your Canonry team'))
  expect(request.mock.calls.some(([req]) => new URL((req as Request).url).pathname.endsWith('/schedule'))).toBe(false)
})

test('leads with the score view, truthful numbers row, and an explicit disabled dead-link state', async () => {
  pinClockIn2026()
  const fetchMock = vi.fn<typeof fetch>(async () => new Response('{}', { status: 500 }))
  vi.stubGlobal('fetch', fetchMock)
  renderSection()

  expect(screen.getByText('citypoint.example · Scanned Aug 8')).not.toBeNull()
  expect(screen.getByRole('button', { name: 'Scan again' })).not.toBeNull()
  expect(screen.queryByRole('heading', { name: 'Audit scan' })).toBeNull()
  expect(screen.queryByRole('combobox', { name: 'View an Agent Readiness audit scan' })).toBeNull()

  const strip = numbersStrip()
  const scoreTab = within(strip).getByRole('tab', { name: /^Score(?:\b|\d)/ })
  expect(scoreTab.getAttribute('aria-selected')).toBe('true')
  expect(within(strip).getByText('84')).not.toBeNull()
  expect(within(strip).getByText('Good')).not.toBeNull()
  expect(within(strip).getByText('out of 100, first scan')).not.toBeNull()
  expect(within(strip).getByText('37')).not.toBeNull()
  expect(within(strip).getByText('of 42 found')).not.toBeNull()
  // Nobody looked, so this never reads as none, or as none of 0 checked.
  expect(within(strip).getByText('Not checked')).not.toBeNull()
  expect(within(strip).queryByText(/^None$|checked$/, { exact: false })).toBe(within(strip).getByText('Not checked'))
  expect(screen.getByText('Score view for run_1')).not.toBeNull()

  const pagesScannedTab = within(strip).getByRole('tab', { name: /of 42 found/ })
  fireEvent.click(pagesScannedTab)
  expect(pagesScannedTab.getAttribute('aria-selected')).toBe('true')
  expect(screen.getByRole('region', { name: 'How the pages link to each other' })).not.toBeNull()
  expect(screen.getByRole('heading', { name: 'Sections' })).not.toBeNull()

  await act(async () => {})
  expect(fetchMock.mock.calls.some(([input]) => {
    const url = input instanceof Request ? input.url : String(input)
    return url.includes('/dead-links')
  })).toBe(false)
})

test('an old scan keeps its figures, and says why it has no map', () => {
  const queryClient = makeClient()
  const linksRemovedAt = '2026-12-01T00:00:00.000Z'
  seedRun(queryClient, 'run_1', { ...summary('run_1', 42), linksRemovedAt }, {
    layout: { state: 'unavailable', version: null, reason: 'details-unavailable' }, linksRemovedAt, nodes: [], edges: [],
  })
  renderSection(queryClient)

  const strip = numbersStrip()
  expect(within(strip).getByText('of 42 found')).not.toBeNull()
  expect(within(strip).queryByRole('tab', { name: /of 42 found/ })).toBeNull()
  fireEvent.click(within(strip).getByRole('button', { name: 'Pages scanned' }))
  expect(screen.getByRole('tooltip').textContent).toMatch(/The map is kept for recent scans only\.$/)
})

test('a scan whose pages and links did not load says so, never that its links were not checked', async () => {
  let failing = true
  let release!: () => void
  const slow = new Promise<void>(resolve => { release = resolve })
  installSiteReads({
    '/agent-readiness/crawl': async () => {
      await slow
      return failing ? jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Database is busy' } }, 500) : summary('run_1', 42)
    },
  })
  const queryClient = makeClient()
  for (const query of [undefined, { runId: 'run_1' }]) {
    queryClient.removeQueries({ queryKey: getApiV1ProjectsByNameAgentReadinessCrawlQueryKey({ client: heyClient, path: { name: projectName }, ...(query ? { query } : {}) }), exact: true })
  }
  renderSection(queryClient)

  expect(await within(numbersStrip()).findByText('loading')).not.toBeNull()
  expect(within(numbersStrip()).queryByText('Not checked')).toBeNull()
  release()
  const alert = await screen.findByText('Pages and links from this scan could not load: Database is busy')
  expect(within(numbersStrip()).getByText('84')).not.toBeNull()
  expect(within(numbersStrip()).getByText('did not load')).not.toBeNull()
  expect(within(numbersStrip()).queryByText('Not checked')).toBeNull()
  failing = false
  fireEvent.click(within(alert.closest('[role="alert"]') as HTMLElement).getByRole('button', { name: 'Try again' }))
  // The same scan, once read, is one that really did not check its links.
  expect(await within(numbersStrip()).findByText('Not checked')).not.toBeNull()
  expect(screen.queryByText(/could not load/)).toBeNull()
})

const SCORE_READ_PATH = '/api/v1/projects/citypoint/agent-readiness'

test('leads the numbers row with the shown scan\'s score on every view, from the Score view\'s read', async () => {
  const queryClient = makeClient()
  queryClient.removeQueries({ queryKey: scoreKey('run_1') })
  const reads = installSiteReads({
    '/agent-readiness': scoreResponse('run_1', 84),
    '/issues': { project: projectName, runId: 'run_1', state: 'available', complete: true, total: 0, nextCursor: null, issues: [] },
    '/pages': { project: projectName, runId: 'run_1', auditedAt: '2026-08-08T18:16:33.000Z', total: 0, pages: [] },
  })
  renderSection(queryClient)

  const strip = await waitFor(() => numbersStrip())
  await within(strip).findByText('84')
  expect(within(strip).getByText('Good')).not.toBeNull()
  const scoreReads = () => reads.filter(read => read.path === SCORE_READ_PATH)
  expect(scoreReads()).toEqual([{ method: 'GET', path: SCORE_READ_PATH, query: { runId: 'run_1' } }])
  expect(queryClient.getQueryData(scoreKey('run_1'))).toMatchObject({ runId: 'run_1', aggregateScore: 84 })

  fireEvent.click(within(strip).getByRole('tab', { name: /of 42 found/ }))
  expect(within(strip).getByText('84')).not.toBeNull()
  fireEvent.click(within(strip).getByRole('tab', { name: /^Score(?:\b|\d)/ }))
  expect(within(strip).getByText('84')).not.toBeNull()
  expect(scoreReads()).toHaveLength(1)
})

test.each([
  { state: 'a partial scan', expectScoreRead: true },
  { state: 'a scan the API holds no score for', expectScoreRead: true },
  { state: 'a failed scan', expectScoreRead: false },
  { state: 'a running scan', expectScoreRead: false },
] as const)('names a score in the numbers row only for a scored scan: $state', async ({ state, expectScoreRead }) => {
  const queryClient = makeClient()
  queryClient.removeQueries({ queryKey: scoreKey('run_1') })
  let props: Partial<React.ComponentProps<typeof SiteHealthSection>> = {}
  if (state === 'a partial scan') {
    queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_1', 'partial')))
    seedRun(queryClient, 'run_1', summary('run_1', 42, false))
  } else if (state === 'a failed scan' || state === 'a running scan') {
    seedExactProgress(queryClient, state === 'a failed scan' ? 'failed' : 'checking')
    props = { initialRunId: 'run_selected' }
  }
  const reads = installSiteReads({
    '/agent-readiness': state === 'a scan the API holds no score for'
      ? scoreResponse('run_1', 0, 'completed', false)
      : scoreResponse(props.initialRunId ?? 'run_1', 86, state === 'a partial scan' ? 'partial' : 'completed'),
    '/issues': { project: projectName, runId: 'run_1', state: 'available', complete: true, total: 0, nextCursor: null, issues: [] },
    '/pages': { project: projectName, runId: 'run_1', auditedAt: '2026-08-08T18:16:33.000Z', total: 0, pages: [] },
  })
  renderSection(queryClient, props)

  if (state === 'a partial scan') {
    expect(await screen.findByText('86')).not.toBeNull()
    expect(screen.getByText(/This scan stopped at the page limit/)).not.toBeNull()
    return
  }
  if (state === 'a failed scan') {
    expect(within(screen.getByRole('alert', { name: 'Audit scan recovery' })).getByText('Scan failed')).not.toBeNull()
  } else if (state === 'a running scan') {
    expect(within(screen.getByRole('region', { name: 'Current scan progress' })).getByText('Scanning site')).not.toBeNull()
  }
  if (expectScoreRead) {
    await waitFor(() => expect(queryClient.getQueryState(scoreKey('run_1'))?.status).toBe('success'))
  } else {
    await act(async () => {})
    expect(reads.filter(read => read.path === SCORE_READ_PATH)).toEqual([])
  }
  expect(screen.queryByText(/^out of 100/)).toBeNull()
})

test('shows the requested and effective hosts when the site moves to a different address', () => {
  const queryClient = makeClient()
  seedRun(queryClient, 'run_1', {
    ...summary('run_1', 42),
    requestedRootUrl: 'https://citypoint.example/',
    rootUrl: 'https://new-citypoint.example/',
  })

  renderSection(queryClient)

  const banner = screen.getByRole('status')
  expect(within(banner).getByText('Site address changed during this scan.')).not.toBeNull()
  expect(within(banner).getByText('citypoint.example')).not.toBeNull()
  expect(within(banner).getByText('new-citypoint.example')).not.toBeNull()
  expect(banner.textContent).toContain('The scan started at citypoint.example and continued at new-citypoint.example.')
})

test('does not warn when the submitted site redirects between apex and www', () => {
  const queryClient = makeClient()
  seedRun(queryClient, 'run_1', {
    ...summary('run_1', 42),
    requestedRootUrl: 'https://citypoint.example/',
    rootUrl: 'https://www.citypoint.example/',
  })

  renderSection(queryClient)

  expect(screen.queryByText('Site address changed during this scan.')).toBeNull()
})

test('does not warn when the submitted site upgrades from HTTP to HTTPS', () => {
  const queryClient = makeClient()
  seedRun(queryClient, 'run_1', {
    ...summary('run_1', 42),
    requestedRootUrl: 'http://citypoint.example/',
    rootUrl: 'https://citypoint.example/',
  })

  renderSection(queryClient)

  expect(screen.queryByText('Site address changed during this scan.')).toBeNull()
})

test('uses the server-owned health state for the map legend and tooltip', () => {
  const queryClient = makeClient()
  const failedPage: SiteCrawlPageDto = {
    ...servicesPage,
    // Deliberately conflicts with the legacy fields: the server health state wins.
    fetchState: 'html',
    indexabilityState: 'indexable',
    auditState: 'success',
    inventoryEligible: true,
    healthState: 'failed',
    healthReason: 'fetch-error',
  }
  const graphInput = {
    client: heyClient,
    path: { name: projectName },
    query: { runId: 'run_1', maxNodes: 20_000, maxEdges: 50_000 },
  } as const
  const graph = queryClient.getQueryData<{ nodes: Array<SiteCrawlPageDto & { x: number; y: number }> }>(
    getApiV1ProjectsByNameAgentReadinessGraphQueryKey(graphInput),
  )!
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessGraphQueryKey(graphInput), {
    ...graph,
    nodes: graph.nodes.map(page => (page.nodeKey === failedPage.nodeKey ? { ...page, ...failedPage } : page)),
  })
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessCrawlPagesQueryKey({
    client: heyClient,
    path: { name: projectName },
    query: { runId: 'run_1', healthState: 'failed', urlVersions: 'exclude', limit: 200 },
  }), {
    project: projectName,
    hasCrawlData: true,
    runId: 'run_1',
    total: 1,
    nextCursor: null,
    pages: [{ ...failedPage, httpStatus: 502 }],
  })

  renderSection(queryClient)
  fireEvent.click(within(numbersStrip()).getByRole('tab', { name: /of 42 found/ }))

  const legend = document.querySelector('.mapkey')!
  expect(within(legend as HTMLElement).getByText('Broken')).not.toBeNull()

  const mapRegion = screen.getByRole('region', { name: 'How the pages link to each other' })
  // homePage has inbound 3 (pos 0), failedPage has inbound 1 (pos 1)
  fireEvent.keyDown(mapRegion, { key: 'ArrowRight' })
  const tip = mapRegion.querySelector('.tip') as HTMLElement
  expect(tip).not.toBeNull()
  expect(within(tip).getByText('/services/roof-repair')).not.toBeNull()
  expect(within(tip).getByText('Broken: error 502')).not.toBeNull()
})

test('connects a page row score in the Pages tab to its exact audit finding in the same run', () => {
  const queryClient = renderSection()

  fireEvent.click(screen.getByRole('tab', { name: /^Pages 2$/ }))
  const pageButton = screen.getByRole('button', { name: '/services/roof-repair' })
  const row = pageButton.closest('tr')!
  expect(within(row).getByText('61')).not.toBeNull()

  fireEvent.click(pageButton)

  expect(screen.getByText('Enough detail').getAttribute('title')).toBe('Content Depth')
  expect(screen.getByText('35 of 100')).not.toBeNull()
  expect(screen.getByText('The page is too thin.')).not.toBeNull()
  expect(screen.getByText('Add complete answers to the page.')).not.toBeNull()
  expect(queryClient.getQueryState(getApiV1ProjectsByNameAgentReadinessCrawlPagesAuditQueryKey({
    client: heyClient,
    path: { name: projectName },
    query: { runId: 'run_1', nodeKey: 'page_services' },
  }))).not.toBeUndefined()
})

test('keyboard navigation preserves the numbers row totals across Score and Pages scanned', () => {
  renderSection()

  const strip = numbersStrip()
  const views = within(strip).getByRole('tablist', { name: 'Agent Readiness views' })
  const tabs = within(views).getAllByRole('tab')
  expect(tabs).toHaveLength(2)
  const scoreTab = tabs[0]!
  const pagesTab = tabs[1]!
  expect(scoreTab.getAttribute('tabindex')).toBe('0')
  expect(pagesTab.getAttribute('tabindex')).toBe('-1')
  expect(document.getElementById(scoreTab.getAttribute('aria-controls') ?? '')).toBe(screen.getByRole('tabpanel', { name: /^Score/ }))

  expect(within(strip).getByText('84')).not.toBeNull()
  expect(within(strip).getByText('37')).not.toBeNull()
  expect(within(strip).getByText('of 42 found')).not.toBeNull()
  expect(within(strip).getByText('Not checked')).not.toBeNull()

  const pagesTooltip = within(strip).getByRole('button', { name: 'Pages scanned' })
  fireEvent.focus(pagesTooltip)
  expect(screen.getByRole('tooltip').textContent).toContain('Pages checked: 40.')
  fireEvent.keyDown(pagesTooltip, { key: 'Escape' })

  scoreTab.focus()
  fireEvent.keyDown(scoreTab, { key: 'ArrowRight' })
  expect(document.activeElement).toBe(pagesTab)
  expect(pagesTab.getAttribute('aria-selected')).toBe('true')
  expect(screen.getByRole('region', { name: 'How the pages link to each other' })).not.toBeNull()
  expect(within(strip).getByText('84')).not.toBeNull()
  expect(within(strip).getByText('37')).not.toBeNull()

  fireEvent.keyDown(pagesTab, { key: 'Home' })
  expect(document.activeElement).toBe(scoreTab)
  expect(scoreTab.getAttribute('aria-selected')).toBe('true')
  expect(screen.getByText('Score view for run_1')).not.toBeNull()
})

test('keeps every detail read pinned to the selected historical run', async () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_1'), scan('run_old', 'partial')))
  const oldSummary = {
    ...summary('run_old', 18, false),
    effectiveOptions: { checkDeadLinks: true },
    deadLinks: { state: 'partial' as const, checked: 14, found: 2, unverified: 1 },
  }
  seedRun(queryClient, 'run_old', oldSummary)
  const receipts = {
    '/run_old/progress': { project: projectName, runId: 'run_old', phase: 'partial', attempt: null, error: null },
    '/crawl': oldSummary,
    '/agent-readiness': { ...scoreResponse('run_old', 71, 'partial'), pagesDiscovered: 18, pagesAudited: 13 },
    '/graph': queryClient.getQueryData(getApiV1ProjectsByNameAgentReadinessGraphQueryKey({ client: heyClient, path: { name: projectName }, query: { runId: 'run_old', maxNodes: 20_000, maxEdges: 50_000 } })),
    '/issues': { project: projectName, runId: 'run_old', state: 'available', complete: false, total: 0, nextCursor: null, issues: [] },
    '/pages': { project: projectName, runId: 'run_old', auditedAt: '2026-08-08T18:16:33.000Z', total: 0, pages: [] },
    '/crawl/pages': (url: URL) => url.searchParams.get('inventoryEligible') === 'false'
      ? { project: projectName, hasCrawlData: true, runId: 'run_old', total: 0, nextCursor: null, pages: [] }
      : { project: projectName, hasCrawlData: true, runId: 'run_old', total: 2, nextCursor: null, pages: [servicesPage, homePage] },
    '/crawl/pages/audit': queryClient.getQueryData(getApiV1ProjectsByNameAgentReadinessCrawlPagesAuditQueryKey({ client: heyClient, path: { name: projectName }, query: { runId: 'run_old', nodeKey: 'page_services' } })),
    '/changes': { project: projectName, state: 'unavailable', reason: 'partial-not-comparable', changes: [], nextCursor: null },
    '/dead-links': {
      project: projectName, runId: 'run_old', state: 'partial', checkDeadLinks: true, checked: 14, found: 2, unverified: 1, total: 1, nextCursor: null,
      deadLinks: [{ ...storedNeighbor('offers'), findingKey: 'k1', evidence: { statusCode: 404, reason: 'http-error' } }],
    },
  }
  queryClient.removeQueries({ predicate: query => JSON.stringify(query.queryKey).includes('run_old') })
  const reads = installSiteReads(receipts)
  renderSection(queryClient, { initialRunId: 'run_old' })

  await screen.findByText('71')
  expect(await screen.findByText('of 18 found')).not.toBeNull()
  expect(screen.getByText('of 14 checked')).not.toBeNull()
  expect(screen.getByText('Score view for run_old').parentElement?.getAttribute('data-integrated')).toBe('true')

  fireEvent.click(screen.getByRole('tab', { name: /^Pages 2$/ }))
  fireEvent.click(await screen.findByRole('button', { name: '/services/roof-repair' }))
  await screen.findByText('The page is too thin.')

  expect(reads).toEqual(expect.arrayContaining([
    { method: 'GET', path: '/api/v1/projects/citypoint/agent-readiness/crawl', query: { runId: 'run_old' } },
    { method: 'GET', path: '/api/v1/projects/citypoint/agent-readiness', query: { runId: 'run_old' } },
    { method: 'GET', path: '/api/v1/projects/citypoint/agent-readiness/graph', query: { runId: 'run_old', maxNodes: '20000', maxEdges: '50000' } },
    { method: 'GET', path: '/api/v1/projects/citypoint/agent-readiness/issues', query: { limit: '100', runId: 'run_old' } },
    { method: 'GET', path: '/api/v1/projects/citypoint/agent-readiness/pages', query: { limit: '500', offset: '0', sort: 'score-asc', runId: 'run_old' } },
    { method: 'GET', path: '/api/v1/projects/citypoint/agent-readiness/crawl/pages', query: { runId: 'run_old', auditState: 'success', urlVersions: 'exclude', sort: 'score-asc', limit: '200' } },
    { method: 'GET', path: '/api/v1/projects/citypoint/agent-readiness/crawl/pages', query: { runId: 'run_old', inventoryEligible: 'false', urlVersions: 'exclude', sort: 'path', limit: '200' } },
    { method: 'GET', path: '/api/v1/projects/citypoint/agent-readiness/crawl/pages/audit', query: { runId: 'run_old', nodeKey: 'page_services' } },
    { method: 'GET', path: '/api/v1/projects/citypoint/agent-readiness/dead-links', query: { limit: '200', runId: 'run_old' } },
  ]))
  const progressPath = '/api/v1/projects/citypoint/agent-readiness/runs/run_old/progress'
  expect(reads.filter(read => read.path === progressPath)).toEqual([{ method: 'GET', path: progressPath, query: {} }])
  expect(reads.filter(read => read.path !== progressPath).every(read => (read.path.endsWith('/changes') ? read.query.toRunId : read.query.runId) === 'run_old')).toBe(true)
})

test('uses the API preferred scan by default and preserves an explicitly selected same-day partial scan', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), { ...scanHistory(scan('run_partial', 'partial'), scan('run_1')), preferredRunId: 'run_1' })
  seedRun(queryClient, 'run_partial', summary('run_partial', 18, false))
  queryClient.setQueryData(scoreKey('run_partial'), { ...scoreResponse('run_partial', 65, 'partial'), pagesDiscovered: 18, pagesAudited: 13 })
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressQueryKey({
    client: heyClient,
    path: { name: projectName, runId: 'run_partial' },
  }), {
    project: projectName, runId: 'run_partial', status: 'partial', phase: 'partial',
    attempt: null, layout: { state: 'ready', layoutVersion: 'site-health-fa2-v1', failureCode: null, updatedAt: null }, error: null,
  })

  renderSection(queryClient)
  expect(screen.getByText('of 42 found')).not.toBeNull()
  expect(screen.getByText('Score view for run_1')).not.toBeNull()
  expect(screen.queryByText(/This scan stopped at the page limit/)).toBeNull()

  cleanup()
  renderSection(queryClient, { initialRunId: 'run_partial' })
  expect(screen.getByText('of 18 found')).not.toBeNull()
  expect(screen.getByText('Score view for run_partial')).not.toBeNull()
  expect(screen.getByText(/This scan stopped at the page limit/)).not.toBeNull()
})

test('shows a finished rescan started here even when the preferred scan is an earlier same-day scan', async () => {
  const queryClient = makeClient()
  const sched = { ...scan('run_sched'), finishedAt: '2026-08-08T08:05:00.000Z' }
  const manualFinished = { ...scan('run_manual'), createdAt: '2026-08-08T14:00:00.000Z', startedAt: '2026-08-08T14:00:00.000Z', finishedAt: '2026-08-08T14:05:00.000Z' }
  queryClient.setQueryData(scanHistoryKey(), { ...scanHistory(sched), preferredRunId: 'run_sched' })
  seedRun(queryClient, 'run_sched', summary('run_sched', 502))
  queryClient.setQueryData(scoreKey('run_sched'), { ...scoreResponse('run_sched', 84), pagesDiscovered: 502, pagesAudited: 497 })
  seedRun(queryClient, 'run_manual', summary('run_manual', 500))
  queryClient.setQueryData(scoreKey('run_manual'), { ...scoreResponse('run_manual', 91), pagesDiscovered: 500, pagesAudited: 495 })
  mutationMock.mutate.mockImplementation(() => { mutationMock.data = { runId: 'run_manual', status: 'queued' } })

  renderSection(queryClient)
  expect(screen.getByText('of 502 found')).not.toBeNull()

  openScanAgainSheet()
  fireEvent.click(screen.getByRole('button', { name: 'Start scan' }))
  for (const status of ['queued', 'running'] as const) {
    const active = { ...manualFinished, status, finishedAt: null, hasCrawlData: false }
    act(() => {
      queryClient.setQueryData(scanHistoryKey(), { ...scanHistory(active, sched), preferredRunId: 'run_sched' })
    })
    await screen.findByRole('button', { name: status === 'queued' ? 'Scan queued' : 'Scan running' })
    expect(screen.getByText('of 502 found')).not.toBeNull()
  }
  expect(screen.getByText(/a newer scan is running/i)).not.toBeNull()

  act(() => {
    queryClient.setQueryData(scanHistoryKey(), { ...scanHistory(manualFinished, sched), preferredRunId: 'run_sched' })
  })
  await waitFor(() => expect(screen.getByText('of 500 found')).not.toBeNull())
  expect(screen.getByText('Score view for run_manual')).not.toBeNull()
})

test('keeps the preferred scan when a rescan started here fails', async () => {
  const queryClient = makeClient()
  const prior = scan('run_1', 'partial')
  queryClient.setQueryData(scanHistoryKey(), { ...scanHistory(prior), preferredRunId: 'run_1' })
  seedRun(queryClient, 'run_1', summary('run_1', 42, false))
  queryClient.setQueryData(scoreKey('run_1'), scoreResponse('run_1', 84, 'partial'))
  const error = 'The homepage returned HTTP 403. Allow the audit to read the public homepage.'
  const reads = installSiteReads({
    '/run_failed/progress': { runId: 'run_failed', phase: 'failed', error, attempt: null },
  })
  mutationMock.mutate.mockImplementation(() => { mutationMock.data = { runId: 'run_failed', status: 'queued' } })
  renderSection(queryClient)

  openScanAgainSheet()
  fireEvent.click(screen.getByRole('button', { name: 'Start scan' }))
  act(() => {
    queryClient.setQueryData(scanHistoryKey(), { ...scanHistory(scan('run_failed', 'failed', false), prior), preferredRunId: 'run_1' })
  })

  const warning = await screen.findByRole('alert')
  expect(await within(warning).findByText(error)).not.toBeNull()
  expect(warning.textContent).toContain('Showing results from an earlier scan.')
  expect(screen.getByText('The earlier scan was partial.')).not.toBeNull()
  expect(screen.getByText('Score view for run_1')).not.toBeNull()

  cleanup()
  renderSection(queryClient, { initialRunId: 'run_failed' })
  expect(await screen.findByRole('heading', { name: 'Scan failed' })).not.toBeNull()
  expect(within(screen.getByRole('alert')).getByText(error)).not.toBeNull()
  expect(screen.queryByText('Score view for run_1')).toBeNull()
  expect(reads.filter(read => read.path.endsWith('/run_failed/progress'))).toHaveLength(1)
})

test('explains the latest partial scan while showing an earlier result and when selected', async () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), { ...scanHistory(scan('run_cut', 'partial'), scan('run_1')), preferredRunId: 'run_1' })
  seedRun(queryClient, 'run_cut', summary('run_cut', 8, false))
  queryClient.setQueryData(scoreKey('run_cut'), { ...scoreResponse('run_cut', 62, 'partial'), pagesDiscovered: 8, pagesAudited: 6 })
  const error = 'The scan stopped before any pages could be scored.'
  installSiteReads({
    '/run_cut/progress': { runId: 'run_cut', phase: 'partial', termination: 'max-pages', error, attempt: null },
  })
  renderSection(queryClient)
  const notice = (await screen.findByText(error)).closest('[role=status]')!
  expect(notice.textContent).toContain('The latest scan was partial.')
  expect(notice.textContent).toContain('Showing results from an earlier scan.')
  expect(notice.textContent).toContain('Raise Pages to read in Scan again.')
  expect(screen.getByText('of 42 found')).not.toBeNull()

  cleanup()
  renderSection(queryClient, { initialRunId: 'run_cut' })
  expect(await screen.findByText('of 8 found')).not.toBeNull()
  expect(screen.getByText(error)).not.toBeNull()
  expect(screen.queryByText(/Showing results from an earlier scan/)).toBeNull()
})

test('attributes both partial scans’ stop reasons and waits for the latest details', async () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), {
    ...scanHistory(scan('run_short', 'partial'), scan('run_long', 'partial')),
    preferredRunId: 'run_long',
  })
  seedRun(queryClient, 'run_long', summary('run_long', 400, false))
  queryClient.setQueryData(scoreKey('run_long'), scoreResponse('run_long', 80, 'partial'))
  const latestProgress = deferredResponse()
  installSiteReads({
    '/run_short/progress': latestProgress.promise,
    '/run_long/progress': { runId: 'run_long', phase: 'partial', termination: 'max-pages' },
  })
  renderSection(queryClient)

  expect(screen.queryByText(/stopped before it checked every page/)).toBeNull()
  const earlier = screen.getByText('The earlier scan was partial.').closest<HTMLElement>('[role=status]')!
  expect(within(earlier).getByText(/stopped at the page limit/)).not.toBeNull()

  await act(async () => {
    latestProgress.resolve(jsonResponse({ runId: 'run_short', phase: 'partial', termination: 'max-duration' }))
  })
  const latest = screen.getByText('The latest scan was partial.').closest<HTMLElement>('[role=status]')!
  expect(await within(latest).findByText(/ran out of time/)).not.toBeNull()
  expect(within(latest).queryByText(/stopped at the page limit/)).toBeNull()
})

test.each([true, false])('retries the exact failure details after a read error, prior result: %s', async (hasPrior) => {
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_failed', 'failed', false), ...(hasPrior ? [scan('run_1')] : [])))
  const receipts: Record<string, unknown> = {
    '/run_failed/progress': jsonResponse({ error: { code: 'UNAVAILABLE', message: 'Temporarily unavailable.' } }, 503),
  }
  const reads = installSiteReads(receipts)
  renderSection(queryClient)
  expect(await screen.findByText('Scan details could not load.')).not.toBeNull()
  expect(screen.queryByText('This scan did not record a cause.')).toBeNull()
  const error = 'The homepage request timed out. Check the response time and retry.'
  receipts['/run_failed/progress'] = { runId: 'run_failed', phase: 'failed', error, attempt: null }
  fireEvent.click(screen.getByRole('button', { name: 'Retry scan details' }))
  expect(await screen.findByText(error)).not.toBeNull()
  expect(screen.queryByText('Scan details could not load.')).toBeNull()
  expect(reads.filter(read => read.path.endsWith('/run_failed/progress'))).toHaveLength(2)
  expect(Boolean(document.querySelector('[data-numbers]'))).toBe(hasPrior)
})

test('shows the recorded reason a completed scan produced no score without hiding its map', async () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey('run_1'), { ...scoreResponse('run_1', 0, 'completed', false), pagesErrored: 3 })
  const error = 'Every audited URL was an alternate version of another page. Check the canonical URLs.'
  installSiteReads({ '/run_1/progress': { runId: 'run_1', phase: 'completed', error, attempt: null } })
  renderSection(queryClient)
  expect(await screen.findByText(error)).not.toBeNull()
  fireEvent.click(within(numbersStrip()).getByRole('tab', { name: /of 42 found/ }))
  expect(screen.getByRole('region', { name: 'How the pages link to each other' })).not.toBeNull()
  expect(screen.queryByText(/^out of 100/)).toBeNull()
  expect(screen.queryByText('3 crawl errors')).toBeNull()
})

test('waits for a completed scan’s stored cause before saying it finished without a score', async () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey('run_1'), scoreResponse('run_1', 0, 'completed', false))
  const progress = deferredResponse()
  installSiteReads({ '/run_1/progress': progress.promise })
  renderSection(queryClient)
  expect(screen.queryByText('This scan finished without a score.')).toBeNull()
  await act(async () => {
    progress.resolve(jsonResponse({ runId: 'run_1', phase: 'completed', attempt: null }))
  })
  expect(await screen.findByText('This scan finished without a score.')).not.toBeNull()
})

test('falls back to the newest terminal run when scan history omits preferred selection', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_partial', 'partial'), scan('run_1')))
  seedRun(queryClient, 'run_partial', summary('run_partial', 18, false))
  queryClient.setQueryData(scoreKey('run_partial'), { ...scoreResponse('run_partial', 74, 'partial'), pagesDiscovered: 18, pagesAudited: 13 })
  queryClient.setQueryData(['agent-readiness-page-changes', projectName, 'run_partial'], new Map())

  renderSection(queryClient)

  expect(screen.getByText('of 18 found')).not.toBeNull()
  expect(screen.getByText(/stopped at the page limit/i)).not.toBeNull()

  fireEvent.click(within(numbersStrip()).getByRole('tab', { name: /of 18 found/ }))
  expect(screen.getByText(/stopped at the page limit/i)).not.toBeNull()
})

test('dismisses Scan again on Cancel, Escape or launch and starts one labelled scan with safe defaults', () => {
  renderSection()
  const sheet = openScanAgainSheet()
  const pageBudget = within(sheet).getByRole('combobox', { name: 'Pages to read' })

  expect(within(sheet).queryByRole('checkbox', { name: /^citypoint\.example\b/ })).toBeNull()
  expect(within(sheet).getByRole('checkbox', { name: /^Broken links\b/ })).toHaveProperty('checked', false)
  expect(within(sheet).getByRole('checkbox', { name: /^Places you serve\b/ })).toHaveProperty('checked', false)
  expect(within(sheet).getByRole('checkbox', { name: /^Forms and agent tools\b/ })).toHaveProperty('checked', true)

  fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
  expect(screen.queryByRole('dialog', { name: 'Scan again' })).toBeNull()

  const reopened = openScanAgainSheet()
  fireEvent.keyDown(reopened, { key: 'Escape' })
  expect(screen.queryByRole('dialog', { name: 'Scan again' })).toBeNull()

  const forLaunch = openScanAgainSheet()
  expect(within(forLaunch).getByRole('combobox', { name: 'Pages to read' })).not.toBeNull()
  expect(pageBudget).toBeDefined()
  fireEvent.click(within(forLaunch).getByRole('button', { name: 'Start scan' }))
  expect(screen.queryByRole('dialog', { name: 'Scan again' })).toBeNull()
  expect(mutationMock.mutate).toHaveBeenCalledTimes(1)
  expect(mutationMock.mutate).toHaveBeenCalledWith(expect.objectContaining({
    projectName,
    projectId,
    projectLabel: 'Citypoint',
    body: { expectedMainDomain: 'citypoint.example', checkDeadLinks: false, sites: [] },
  }))
})

test('releases a pinned onboarding scan before the header starts its replacement', async () => {
  const queryClient = makeClient()
  const onRunChange = vi.fn()
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressQueryKey({
    client: heyClient,
    path: { name: projectName, runId: 'run_1' },
  }), {
    project: projectName,
    runId: 'run_1',
    status: 'completed',
    phase: 'completed',
    attempt: null,
    layout: { state: 'ready', layoutVersion: 'site-health-fa2-v1', failureCode: null, updatedAt: null },
    error: null,
  })

  renderSection(queryClient, { initialRunId: 'run_1', onRunChange })
  expect(screen.getByText('of 42 found')).not.toBeNull()

  openScanAgainSheet()
  fireEvent.click(screen.getByRole('button', { name: 'Start scan' }))

  expect(mutationMock.mutate).toHaveBeenCalledWith(expect.objectContaining({
    projectName,
    projectId,
    body: { expectedMainDomain: 'citypoint.example', checkDeadLinks: false, sites: [] },
  }))
  expect(onRunChange).toHaveBeenCalledExactlyOnceWith(undefined)

  act(() => {
    queryClient.setQueryData(
      scanHistoryKey(),
      scanHistory(scan('run_2', 'running', false), scan('run_1')),
    )
  })
  expect(await screen.findByText(/a newer scan is running/i)).not.toBeNull()

  act(() => {
    seedRun(queryClient, 'run_2', summary('run_2', 64))
    queryClient.setQueryData(scoreKey('run_2'), { ...scoreResponse('run_2', 88), pagesDiscovered: 64, pagesAudited: 59 })
    queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_2'), scan('run_1')))
  })
  await waitFor(() => expect(screen.getByText('of 64 found')).not.toBeNull())
})

test('sends the chosen crawl budget and optional checks without maxDepth', () => {
  const queryClient = makeClient()
  renderSection(queryClient)

  const sheet = openScanAgainSheet()
  const brokenLinks = within(sheet).getByRole('checkbox', { name: /Broken links/ }) as HTMLInputElement
  const places = within(sheet).getByRole('checkbox', { name: /Places you serve/ }) as HTMLInputElement
  const agents = within(sheet).getByRole('checkbox', { name: /Forms and agent tools/ }) as HTMLInputElement
  expect(brokenLinks.checked).toBe(false)
  expect(places.checked).toBe(false)
  expect(agents.checked).toBe(true)
  expect(within(sheet).queryByLabelText('Crawl depth')).toBeNull()

  fireEvent.click(places)
  fireEvent.click(agents)
  fireEvent.change(within(sheet).getByLabelText('Pages to read'), { target: { value: '500' } })
  fireEvent.click(within(sheet).getByRole('button', { name: 'Start scan' }))

  expect(mutationMock.mutate).toHaveBeenCalledWith(expect.objectContaining({
    projectName,
    projectId,
    body: { expectedMainDomain: 'citypoint.example', checkDeadLinks: false, includeGeo: true, includeAgentSkills: false, maxPages: 500, sites: [] },
  }))
})

test.each([
  { saved: null, selected: 'whole', sentMaxPages: undefined },
  { saved: 2_500, selected: '2500', sentMaxPages: 2_500 },
  { saved: 750, selected: '750', sentMaxPages: 750 },
])('the default choice preselects and sends the effective budget ($saved)', ({ saved, selected, sentMaxPages }) => {
  const queryClient = makeClient()
  queryClient.setQueryData(projectKey(), storedProject(saved))
  renderSection(queryClient)

  const sheet = openScanAgainSheet()
  const budget = within(sheet).getByRole('combobox', { name: 'Pages to read' }) as HTMLSelectElement
  const options = within(budget).getAllByRole('option') as HTMLOptionElement[]
  expect(options.map(option => [option.value, option.textContent])).toEqual([
    ['whole', 'The whole site'],
    ['100', '100'],
    ['500', '500'],
    ['2500', '2,500'],
    ['10000', '10,000'],
    ...(saved === 750 ? [['750', '750']] : []),
  ])
  expect(budget.value).toBe(selected)

  fireEvent.click(within(sheet).getByRole('button', { name: 'Start scan' }))
  expect(mutationMock.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    projectName,
    projectId,
    body: {
      expectedMainDomain: 'citypoint.example',
      checkDeadLinks: false,
      ...(sentMaxPages !== undefined ? { maxPages: sentMaxPages } : {}),
      sites: [],
    },
  }))
})

test('the no-budget choice follows the cached project after a Settings save', async () => {
  const queryClient = makeClient()
  renderSection(queryClient)
  const sheet = openScanAgainSheet()
  const budget = within(sheet).getByRole('combobox', { name: 'Pages to read' }) as HTMLSelectElement
  expect(budget.value).toBe('whole')

  act(() => { queryClient.setQueryData(projectKey(), storedProject(10_000)) })
  await waitFor(() => expect(budget.value).toBe('10000'))
})

test('sends the hard limit for a one-off whole-site scan only when a smaller budget is saved', async () => {
  const queryClient = makeClient()
  renderSection(queryClient)
  const sheet = openScanAgainSheet()
  const budget = within(sheet).getByRole('combobox', { name: 'Pages to read' }) as HTMLSelectElement

  act(() => { queryClient.setQueryData(projectKey(), storedProject(10_000)) })
  await waitFor(() => expect(budget.value).toBe('10000'))

  fireEvent.change(budget, { target: { value: 'whole' } })
  fireEvent.click(within(sheet).getByRole('button', { name: 'Start scan' }))
  expect(mutationMock.mutate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    projectName,
    projectId,
    body: { expectedMainDomain: 'citypoint.example', checkDeadLinks: false, maxPages: 50_000, sites: [] },
  }))
})

test('disables Pages to read and Start scan before the project read lands', async () => {
  const queryClient = makeClient()
  queryClient.removeQueries({ queryKey: projectKey(), exact: true })
  const project = deferredResponse()
  const reads = installSiteReads({ '/projects/citypoint': project.promise })
  renderSection(queryClient)

  const sheet = openScanAgainSheet()
  const budget = within(sheet).getByRole('combobox', { name: 'Pages to read' }) as HTMLSelectElement
  const start = within(sheet).getByRole('button', { name: 'Start scan' }) as HTMLButtonElement
  expect(budget.disabled).toBe(true)
  expect(start.disabled).toBe(true)

  await waitFor(() => expect(reads.filter(read => read.path === '/api/v1/projects/citypoint')).toHaveLength(1))
  await act(async () => { project.resolve(jsonResponse(storedProject(500))) })
  await waitFor(() => expect(budget.value).toBe('500'))
  expect(budget.disabled).toBe(false)
  expect(start.disabled).toBe(false)
})

test('hides Scan again for managed viewers and skips the project read in embeds', async () => {
  window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['site-audit'] } }
  const queryClient = makeClient()
  renderSection(queryClient, {}, 'viewer')
  expect(screen.queryByRole('button', { name: /Scan again|Scan the site/ })).toBeNull()
  cleanup()
  queryClient.clear()

  window.__CANONRY_CONFIG__ = { embed: { enabled: true } }
  const embedClient = makeClient()
  embedClient.removeQueries({ queryKey: projectKey(), exact: true })
  const reads = installSiteReads({})
  renderSection(embedClient, {}, 'viewer')
  await act(async () => {})

  expect(screen.queryByRole('button', { name: /Scan again|Scan the site/ })).toBeNull()
  expect(reads.filter(read => read.path === '/api/v1/projects/citypoint')).toEqual([])
})

test('defers the terminal-only crawl read for an active exact run and keeps progress visible', async () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_active', 'running', false)))
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressQueryKey({
    client: heyClient,
    path: { name: projectName, runId: 'run_active' },
  }), {
    project: projectName,
    runId: 'run_active',
    status: 'running',
    phase: 'discovering',
    attempt: null,
    layout: { state: 'pending', layoutVersion: null, failureCode: null, updatedAt: null },
    error: null,
  })
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({
    code: 'NOT_FOUND',
    message: 'No completed crawl exists for this run.',
  }), {
    status: 404,
    headers: { 'content-type': 'application/json' },
  }))
  vi.stubGlobal('fetch', fetchMock)

  renderSection(queryClient, { initialRunId: 'run_active' })

  const region = await screen.findByRole('region', { name: 'Current scan progress' })
  expect(within(region).getByRole('status').textContent).toContain('Discovering pages')
  expect(fetchMock).not.toHaveBeenCalled()
})

test('uses exact stored progress when the project run list is unavailable', async () => {
  const queryClient = makeClient()
  queryClient.removeQueries({ queryKey: scanHistoryKey() })
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressQueryKey({
    client: heyClient,
    path: { name: projectName, runId: 'run_handoff' },
  }), {
    project: projectName,
    runId: 'run_handoff',
    status: 'running',
    phase: 'checking',
    attempt: null,
    layout: { state: 'pending', layoutVersion: null, failureCode: null, updatedAt: null },
    error: null,
  })
  const requestedPaths: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    requestedPaths.push(new URL(url).pathname)
    return new Response('{"error":{"message":"run list unavailable"}}', {
      status: 503,
      headers: { 'content-type': 'application/json' },
    })
  }))

  renderSection(queryClient, { initialRunId: 'run_handoff' })

  const region = await screen.findByRole('region', { name: 'Current scan progress' })
  expect(within(region).getByRole('status').textContent).toContain('Checking pages')
  expect(requestedPaths.some(path => path.endsWith('/agent-readiness/crawl'))).toBe(false)
})

test('keeps a missing scan pinned until the operator explicitly chooses Latest', async () => {
  const queryClient = makeClient()
  const onRunChange = vi.fn()
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url.includes('/agent-readiness/runs/run_missing/progress')) {
      return new Response(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Run not found' } }), {
        status: 404,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response('{}', { status: 500, headers: { 'content-type': 'application/json' } })
  }))

  renderSection(queryClient, { initialRunId: 'run_missing', onRunChange })
  screen.getByRole('region', { name: 'Current scan progress' })

  expect((await screen.findByRole('alert')).textContent).toContain('not found in this project')
  expect(screen.queryByText('84')).toBeNull()
  expect(onRunChange).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: 'View latest scan' }))
  expect(await screen.findByText('84')).not.toBeNull()
  expect(onRunChange).toHaveBeenCalledExactlyOnceWith(undefined)
})

test('releases local exact-run selection when durable handoff state is cleared', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), { ...scanHistory(scan('run_2'), scan('run_1')), preferredRunId: 'run_2' })
  seedRun(queryClient, 'run_2', summary('run_2', 77))
  queryClient.setQueryData(scoreKey('run_2'), { ...scoreResponse('run_2', 91), pagesDiscovered: 77, pagesAudited: 72 })
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressQueryKey({
    client: heyClient,
    path: { name: projectName, runId: 'run_1' },
  }), {
    project: projectName,
    runId: 'run_1',
    status: 'completed',
    phase: 'completed',
    attempt: null,
    layout: { state: 'ready', layoutVersion: 'site-health-fa2-v1', failureCode: null, updatedAt: null },
    error: null,
  })
  const view = (initialRunId?: string) => (
    <QueryClientProvider client={queryClient}>
      <SiteHealthSection projectName={projectName} projectId={projectId} initialRunId={initialRunId} />
    </QueryClientProvider>
  )
  const { rerender } = render(view('run_1'))
  expect(screen.getByText('Score view for run_1')).not.toBeNull()

  rerender(view(undefined))

  expect(screen.getByText('Score view for run_2')).not.toBeNull()
})

test('pins an onboarding handoff to its exact active scan after reload', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(
    scanHistoryKey(),
    scanHistory(scan('run_handoff', 'running', false), scan('run_previous')),
  )
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessCrawlQueryKey({
    client: heyClient,
    path: { name: projectName },
    query: { runId: 'run_handoff' },
  }), {
    project: projectName,
    hasCrawlData: false,
    legacyAuditAvailable: false,
    runId: 'run_handoff',
    runStatus: 'running',
    deadLinks: { state: 'unavailable' as const },
  })

  renderSection(queryClient, { initialRunId: 'run_handoff' })

  expect(screen.getByRole('region', { name: 'Current scan progress' }).textContent).toContain('Scanning site')
  expect(screen.queryByRole('region', { name: 'How the pages link to each other' })).toBeNull()
})

test('releases the final score as soon as exact progress is terminal despite stale running scan history', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_handoff', 'running', false), scan('run_previous')))
  seedRun(queryClient, 'run_handoff')
  queryClient.setQueryData(scoreKey('run_handoff'), scoreResponse('run_handoff', 84))
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressQueryKey({
    client: heyClient,
    path: { name: projectName, runId: 'run_handoff' },
  }), {
    project: projectName,
    runId: 'run_handoff',
    status: 'completed',
    phase: 'completed',
    attempt: null,
    layout: { state: 'ready', layoutVersion: 'site-health-fa2-v1', failureCode: null, updatedAt: '2026-08-09T12:00:01.000Z' },
    error: null,
  })

  renderSection(queryClient, { initialRunId: 'run_handoff' })

  expect(screen.queryByRole('region', { name: 'Current scan progress' })).toBeNull()
  expect(screen.getByText('Score view for run_handoff')).not.toBeNull()
})

test('shows exact stored scan progress as raw stages and counts, never a fabricated percentage', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_active', 'running', false)))
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessCrawlQueryKey({
    client: heyClient,
    path: { name: projectName },
    query: { runId: 'run_active' },
  }), {
    project: projectName,
    hasCrawlData: false,
    legacyAuditAvailable: false,
    runId: 'run_active',
    runStatus: 'running',
    deadLinks: { state: 'unavailable' as const },
  })
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressQueryKey({
    client: heyClient,
    path: { name: projectName, runId: 'run_active' },
  }), {
    project: projectName,
    runId: 'run_active',
    status: 'running',
    phase: 'checking',
    attempt: {
      id: 'attempt_1',
      state: 'running',
      pagesDiscovered: 47,
      pagesFetched: 19,
      pagesEligible: 16,
      pagesErrored: 2,
      edgesDiscovered: 105,
      lastUpdatedAt: '2026-08-09T12:00:00.000Z',
      startedAt: '2026-08-09T11:58:00.000Z',
      finishedAt: null,
      error: null,
    },
    layout: { state: 'pending', layoutVersion: null, failureCode: null, updatedAt: null },
    error: null,
  })

  renderSection(queryClient)

  const progress = screen.getByRole('region', { name: 'Current scan progress' })
  const phase = within(progress).getByRole('status')
  expect(phase.textContent).toContain('Checking pages')
  expect(within(progress).getByText('47')).not.toBeNull()
  expect(within(progress).getByText('19')).not.toBeNull()
  expect(within(progress).getByText('Links found')).not.toBeNull()
  expect(within(progress).queryByText('Internal links found')).toBeNull()
  expect(within(progress).getByText('105')).not.toBeNull()
  expect(within(progress).getByText('2')).not.toBeNull()
  expect(progress.textContent).not.toMatch(/\d+%/)
})

test('reserves live counters before the scan attempt has persisted', async () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_queued', 'queued', false)))
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressQueryKey({
    client: heyClient,
    path: { name: projectName, runId: 'run_queued' },
  }), {
    project: projectName,
    runId: 'run_queued',
    status: 'queued',
    phase: 'queued',
    attempt: null,
    layout: { state: 'pending', layoutVersion: null, failureCode: null, updatedAt: null },
    error: null,
  })

  renderSection(queryClient, { initialRunId: 'run_queued' })

  const progress = screen.getByRole('region', { name: 'Current scan progress' })
  const phase = within(progress).getByRole('status')
  const counters = within(progress).getByLabelText('Live scan counters')

  expect(within(counters).getAllByText('Not started')).toHaveLength(4)
  expect(phase.getAttribute('aria-live')).toBe('polite')
  expect(phase.getAttribute('aria-atomic')).toBe('true')
  expect(phase.className).toContain('sr-only')
  expect(within(progress).getByRole('progressbar', { name: 'Scan progress' }).getAttribute('aria-valuetext')).toBe('Find pages')
  expect(progress.hasAttribute('aria-live')).toBe(false)
  expect(counters.querySelector('[aria-live], [role="status"], [role="alert"]')).toBeNull()
})

test('keeps the exact onboarding run in arranging-map state until its terminal layout is published', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_handoff')))
  seedRun(queryClient, 'run_handoff')
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressQueryKey({
    client: heyClient,
    path: { name: projectName, runId: 'run_handoff' },
  }), {
    project: projectName,
    runId: 'run_handoff',
    status: 'completed',
    phase: 'arranging-map',
    attempt: {
      id: 'attempt_1',
      state: 'completed',
      pagesDiscovered: 42,
      pagesFetched: 40,
      pagesEligible: 37,
      pagesErrored: 0,
      edgesDiscovered: 294,
      lastUpdatedAt: '2026-08-09T12:00:00.000Z',
      startedAt: '2026-08-09T11:58:00.000Z',
      finishedAt: '2026-08-09T12:00:00.000Z',
      error: null,
    },
    layout: { state: 'pending', layoutVersion: null, failureCode: null, updatedAt: null },
    error: null,
  })

  renderSection(queryClient, { initialRunId: 'run_handoff' })

  const progress = screen.getByRole('region', { name: 'Current scan progress' })
  expect(within(progress).getByRole('status').textContent).toContain('Arranging map')
  expect(screen.queryByRole('region', { name: 'How the pages link to each other' })).toBeNull()
})

test('waits for arranging-map to finish before loading the large graph payload', async () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_handoff')))
  seedRun(queryClient, 'run_handoff')
  queryClient.setQueryData(scoreKey('run_handoff'), scoreResponse('run_handoff', 84))
  queryClient.removeQueries({
    queryKey: getApiV1ProjectsByNameAgentReadinessGraphQueryKey({
      client: heyClient,
      path: { name: projectName },
      query: { runId: 'run_handoff', maxNodes: 20_000, maxEdges: 50_000 },
    }),
  })
  const progressKey = getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressQueryKey({
    client: heyClient,
    path: { name: projectName, runId: 'run_handoff' },
  })
  const arrangingProgress = {
    project: projectName,
    runId: 'run_handoff',
    status: 'completed' as const,
    phase: 'arranging-map' as const,
    attempt: null,
    layout: { state: 'pending' as const, layoutVersion: null, failureCode: null, updatedAt: null },
    error: null,
  }
  queryClient.setQueryData(progressKey, arrangingProgress)
  let layoutPublished = false
  const graphRequests: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.includes('/agent-readiness/graph')) return new Response('{}', { status: 500 })
    graphRequests.push(url)
    if (!layoutPublished) {
      return new Response('{"error":{"message":"layout pending"}}', {
        status: 503,
        headers: { 'content-type': 'application/json' },
      })
    }
    return new Response(JSON.stringify({
      project: projectName,
      hasCrawlData: true,
      runId: 'run_handoff',
      layout: { state: 'ready', version: 'site-health-fa2-v1', computedAt: '2026-08-09T12:00:01.000Z' },
      totalNodes: 2,
      totalEdges: 1,
      nodes: [{ ...homePage, x: 0, y: 0 }, { ...servicesPage, x: 1, y: 1 }],
      edges: [],
      omittedNodes: 0,
      omittedEdges: 0,
      sampled: false,
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }))

  renderSection(queryClient, { initialRunId: 'run_handoff' })
  const progress = screen.getByRole('region', { name: 'Current scan progress' })
  expect(within(progress).getByRole('status').textContent).toContain('Arranging map')
  expect(graphRequests).toHaveLength(0)

  layoutPublished = true
  act(() => {
    queryClient.setQueryData(progressKey, {
      ...arrangingProgress,
      phase: 'completed',
      layout: { state: 'ready', layoutVersion: 'site-health-fa2-v1', failureCode: null, updatedAt: '2026-08-09T12:00:01.000Z' },
    })
  })

  const pagesTab = await waitFor(() => within(numbersStrip()).getByRole('tab', { name: /of 42 found/ }))
  fireEvent.click(pagesTab)
  await screen.findByRole('region', { name: 'How the pages link to each other' })
  expect(graphRequests).toHaveLength(1)
})

test('offers rerun recovery when a pinned scan is cancelled before a map exists', () => {
  const queryClient = makeClient()
  const onRunChange = vi.fn()
  queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_handoff', 'cancelled', false)))
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessRunsByRunIdProgressQueryKey({
    client: heyClient,
    path: { name: projectName, runId: 'run_handoff' },
  }), {
    project: projectName,
    runId: 'run_handoff',
    status: 'cancelled',
    phase: 'cancelled',
    attempt: null,
    layout: { state: 'unavailable', layoutVersion: null, failureCode: 'CANCELLED', updatedAt: null },
    error: null,
  })
  const fetchMock = vi.fn(async () => new Response(JSON.stringify({
    code: 'NOT_FOUND',
    message: 'No completed crawl exists for this run.',
  }), {
    status: 404,
    headers: { 'content-type': 'application/json' },
  }))
  vi.stubGlobal('fetch', fetchMock)

  renderSection(queryClient, {
    initialRunId: 'run_handoff',
    onRunChange,
  })

  expect(fetchMock).not.toHaveBeenCalled()
  const recovery = screen.getByRole('alert', { name: 'Audit scan recovery' })
  expect(recovery.textContent).toContain('Scan cancelled')
  expect(recovery.textContent).toContain('before Canonry could publish a site map')
  fireEvent.click(within(recovery).getByRole('button', { name: 'Run scan again' }))
  const sheet = screen.getByRole('dialog', { name: 'Scan the site' })
  fireEvent.click(within(sheet).getByRole('button', { name: 'Start scan' }))
  expect(mutationMock.mutate).toHaveBeenCalledWith(expect.objectContaining({
    projectName,
    projectId,
    body: { expectedMainDomain: 'citypoint.example', checkDeadLinks: false, sites: [] },
  }))
  expect(onRunChange).toHaveBeenCalledOnce()
})

test('names the remedy beside the stop reason of a partial scan', () => {
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_partial', 'partial')))
  seedRun(queryClient, 'run_partial', summary('run_partial', 18, false))
  queryClient.setQueryData(scoreKey('run_partial'), scoreResponse('run_partial', 74, 'partial'))

  renderSection(queryClient)

  const stoppedBanner = screen.getByText(/stopped at the page limit/i)
  expect(stoppedBanner.closest('[role=status]')).not.toBeNull()
  expect(stoppedBanner.textContent).toContain('This scan stopped at the page limit, so some pages were not checked.')
  expect(stoppedBanner.textContent).toContain('Raise Pages to read in Scan again.')
})

test('loads the complete inventory in 200-page batches', async () => {
  const queryClient = makeClient()
  const pagesInput = scoredPagesKey('run_1')
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessCrawlPagesInfiniteQueryKey(pagesInput), {
    pages: [{
      project: projectName,
      hasCrawlData: true,
      runId: 'run_1',
      total: 3,
      nextCursor: 'cursor_2',
      pages: [homePage, servicesPage],
    }],
    pageParams: [pagesInput],
  })
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.includes('/agent-readiness/crawl/pages')) {
      return new Response('{}', { status: 500 })
    }
    return new Response(JSON.stringify({
      project: projectName,
      hasCrawlData: true,
      runId: 'run_1',
      total: 3,
      nextCursor: null,
      pages: [contactPage],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)

  renderSection(queryClient)
  fireEvent.click(screen.getByRole('tab', { name: /^Pages 3$/ }))

  const showMore = screen.getByRole('button', { name: 'Show 100 more' })
  expect(showMore).not.toBeNull()
  fireEvent.click(showMore)

  await waitFor(() => expect(screen.getByRole('button', { name: '/contact' })).not.toBeNull())
  expect(fetchMock.mock.calls.some(([input]) => {
    const url = input instanceof Request ? input.url : String(input)
    return url.includes('cursor=cursor_2')
  })).toBe(true)
  expect(screen.queryByRole('button', { name: 'Show 100 more' })).toBeNull()
})

test('queries dead-link details only when the summary says the check ran and counts distinct target URLs', async () => {
  const queryClient = makeClient()
  const enabledSummary = {
    ...summary('run_1', 42),
    effectiveOptions: { checkDeadLinks: true },
    deadLinks: { state: 'complete' as const, checked: 41, found: 3, unverified: 0 },
  }
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessCrawlQueryKey({
    client: heyClient,
    path: { name: projectName },
    query: { runId: 'run_1' },
  }), enabledSummary)
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.includes('/agent-readiness/dead-links')) return new Response('{}', { status: 500 })
    // 3 link rows pointing to 2 distinct broken addresses: AR-3 counts distinct targetUrl (2), not found (3).
    return new Response(JSON.stringify({
      project: projectName,
      runId: 'run_1',
      state: 'complete',
      checkDeadLinks: true,
      checked: 41,
      found: 3,
      unverified: 0,
      total: 3,
      nextCursor: null,
      deadLinks: [
        { ...storedNeighbor('offers'), targetUrl: 'https://citypoint.example/gone-a', findingKey: 'k1', evidence: { statusCode: 404, reason: 'http-error' } },
        { ...storedNeighbor('summer'), targetUrl: 'https://citypoint.example/gone-a', findingKey: 'k2', evidence: { statusCode: 404, reason: 'http-error' } },
        { ...storedNeighbor('winter'), targetUrl: 'https://citypoint.example/gone-b', findingKey: 'k3', evidence: { statusCode: 410, reason: 'http-error' } },
      ],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fetchMock)

  renderSection(queryClient)

  const strip = numbersStrip()
  await waitFor(() => expect(within(strip).getByText('2')).not.toBeNull())
  expect(within(strip).getByText('of 41 checked')).not.toBeNull()
  expect(fetchMock.mock.calls.some(([input]) => {
    const url = input instanceof Request ? input.url : String(input)
    return url.includes('/agent-readiness/dead-links')
  })).toBe(true)
})

test('does not call a scan clean when some links could never be fetched', async () => {
  const queryClient = makeClient()
  const enabledSummary = {
    ...summary('run_1', 42),
    effectiveOptions: { checkDeadLinks: true },
    deadLinks: { state: 'complete' as const, checked: 193, found: 0, unverified: 6 },
  }
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessCrawlQueryKey({
    client: heyClient,
    path: { name: projectName },
    query: { runId: 'run_1' },
  }), enabledSummary)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.includes('/agent-readiness/dead-links')) return new Response('{}', { status: 500 })
    return new Response(JSON.stringify({
      project: projectName,
      runId: 'run_1',
      state: 'complete',
      checkDeadLinks: true,
      checked: 193,
      found: 0,
      unverified: 6,
      total: 0,
      nextCursor: null,
      deadLinks: [],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }))

  renderSection(queryClient)

  const strip = numbersStrip()
  await waitFor(() => expect(within(strip).getByText('0')).not.toBeNull())
  expect(within(strip).getByText('of 193 checked')).not.toBeNull()
  const brokenTile = within(strip).getByText('Broken links').closest('.tab')!
  expect(brokenTile.getAttribute('title')).toBe('6 links did not answer')
  expect(within(strip).queryByText('6')).toBeNull()
})

test('reports broken and unchecked links side by side when both exist', async () => {
  const queryClient = makeClient()
  const enabledSummary = {
    ...summary('run_1', 42),
    effectiveOptions: { checkDeadLinks: true },
    deadLinks: { state: 'complete' as const, checked: 40, found: 2, unverified: 5 },
  }
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessCrawlQueryKey({
    client: heyClient,
    path: { name: projectName },
    query: { runId: 'run_1' },
  }), enabledSummary)
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = input instanceof Request ? input.url : String(input)
    if (!url.includes('/agent-readiness/dead-links')) return new Response('{}', { status: 500 })
    return new Response(JSON.stringify({
      project: projectName,
      runId: 'run_1',
      state: 'complete',
      checkDeadLinks: true,
      checked: 40,
      found: 2,
      unverified: 5,
      total: 2,
      nextCursor: null,
      deadLinks: [
        { ...storedNeighbor('offers'), targetUrl: 'https://citypoint.example/missing-1', findingKey: 'k1', evidence: { statusCode: 404, reason: 'http-error' } },
        { ...storedNeighbor('summer'), targetUrl: 'https://citypoint.example/missing-2', findingKey: 'k2', evidence: { statusCode: 404, reason: 'http-error' } },
      ],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }))

  renderSection(queryClient)

  const strip = numbersStrip()
  await waitFor(() => expect(within(strip).getByText('2')).not.toBeNull())
  expect(within(strip).getByText('of 40 checked')).not.toBeNull()
  expect(within(strip).getByText('Broken links').closest('.tab')?.getAttribute('title')).toBe('5 links did not answer')
  expect(within(strip).queryByText('7')).toBeNull()

  fireEvent.click(screen.getByRole('tab', { name: /^Broken links 2$/ }))
  expect(screen.getByText('5 more links did not answer')).not.toBeNull()
})

test('preserves the full selected path and URL in the Pages tab', () => {
  const queryClient = makeClient()
  const longPath = `/services/${'roof-repair-'.repeat(32)}details`
  const longUrl = `https://citypoint.example${longPath}`
  const longPage = { ...servicesPage, path: longPath, url: longUrl, finalUrl: longUrl }
  seedRun(queryClient, 'run_1', summary('run_1', 42), { nodes: [{ ...homePage, x: 0, y: 0 }, { ...longPage, x: 1, y: 1 }] })
  seedInventoryRows(queryClient, 'run_1', [homePage, longPage])
  renderSection(queryClient)
  fireEvent.click(screen.getByRole('tab', { name: /^Pages 2$/ }))
  const pageButton = screen.getByRole('button', { name: longPath })
  expect(pageButton.getAttribute('title')).toBe(longUrl)
  fireEvent.click(pageButton)
  expect(screen.getByRole('link', { name: 'Open the page' }).getAttribute('href')).toBe(longUrl)
})

test('lists pages only, says how many URL versions the audit skipped, and shows a parameter page with its parameters', async () => {
  const queryClient = makeClient()
  const parameterUrl = 'https://citypoint.example/blog?page=2'
  const parameterPage = { ...servicesPage, nodeKey: 'page_blog_2', path: '/blog', url: parameterUrl, finalUrl: parameterUrl }
  seedRun(queryClient, 'run_1', summary('run_1', 42), { nodes: [{ ...homePage, x: 0, y: 0 }, { ...parameterPage, x: 1, y: 1 }] })
  const seedList = (urlVersions: number, urlVersionsNotFetched = 0) => {
    seedInventoryRows(queryClient, 'run_1', [homePage, parameterPage], {
      inventorySummary: { scope: 'selected-snapshot', total: 4857, eligible: 2, excluded: 4855, excludedReasons: [], urlVersions, urlVersionsNotFetched },
    })
  }
  seedList(4855)
  renderSection(queryClient)
  fireEvent.click(screen.getByRole('tab', { name: /^Pages 2$/ }))

  expect(screen.getByText('4,855 URL versions skipped')).not.toBeNull()
  act(() => seedList(3, 40))
  await waitFor(() => expect(screen.getByText('43 URL versions skipped')).not.toBeNull())
  const row = screen.getByRole('button', { name: '/blog?page=2' })
  expect(row.getAttribute('title')).toBe(parameterUrl)

  act(() => seedList(0))
  await waitFor(() => expect(screen.queryByText(/URL versions? skipped/)).toBeNull())
})

test('a failed latest scan promises earlier results only when there are some', () => {
  const withEarlier = makeClient()
  withEarlier.setQueryData(scanHistoryKey(), scanHistory(scan('run_new', 'failed', false), scan('run_1')))
  renderSection(withEarlier)
  expect(screen.getByRole('alert').textContent).toBe('The latest scan failed. Showing results from an earlier scan.')
  cleanup()

  const onlyFailed = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } })
  onlyFailed.setQueryData(projectKey(), storedProject(null))
  onlyFailed.setQueryData(scanHistoryKey(), scanHistory(scan('run_new', 'failed', false)))
  onlyFailed.setQueryData(getApiV1ProjectsByNameAgentReadinessCrawlQueryKey({ client: heyClient, path: { name: projectName } }), {
    project: projectName, hasCrawlData: false,
  })
  renderSection(onlyFailed)
  expect(within(screen.getByRole('alert', { name: 'Audit scan recovery' })).getByRole('heading', { name: 'Scan failed' })).not.toBeNull()
  expect(screen.queryByText('Full-site map not available')).toBeNull()
})

test('opens failed pages separately from broken links and preserves multiple referring URLs for one 404', async () => {
  const client = makeClient()
  const runId = 'run_1'
  const missing: SiteCrawlPageDto = {
    ...servicesPage,
    fetchState: 'fetch-error',
    httpStatus: 404,
    healthState: 'failed',
    healthReason: 'fetch-error',
    inventoryEligible: false,
    auditState: 'not-audited',
    auditScore: null,
    urlVersionOf: null,
  }
  const sources = [storedNeighbor('offers'), storedNeighbor('summer')]
  const broken = { state: 'complete' as const, checked: 40, found: 2, unverified: 0 }
  seedRun(client, runId, { ...summary(runId, 42), deadLinks: broken })
  seedInventoryRows(client, runId, [homePage])
  seedUnlistedRows(client, runId, [missing])
  client.setQueryData(scoreKey(runId), scoreResponse(runId, 79))
  installSiteReads({
    '/dead-links': {
      ...broken,
      runId,
      total: 2,
      nextCursor: null,
      deadLinks: sources.map(source => ({
        ...source,
        findingKey: source.edgeKey,
        evidence: { statusCode: 404, reason: 'http-error' },
      })),
    },
  })
  renderSection(client)

  fireEvent.click(await screen.findByRole('tab', { name: /^Left out of search 1$/ }))
  expect(screen.getByText('/services/roof-repair')).not.toBeNull()
  expect(screen.getByText('It could not be read')).not.toBeNull()

  fireEvent.click(screen.getByRole('tab', { name: /^Broken links 1$/ }))
  const targetBtn = screen.getByRole('button', { name: '/services/roof-repair' })
  const row = targetBtn.closest('tr')!
  expect(within(row).getByText('Error 404')).not.toBeNull()
  expect(within(row).getByText('2 pages')).not.toBeNull()

  fireEvent.click(targetBtn)
  expect(screen.getByRole('button', { name: '/offers' })).not.toBeNull()
  expect(screen.getByRole('button', { name: '/summer' })).not.toBeNull()
})

test('lists non-indexable pages in Left out of search with plain reasons and scan note', () => {
  const queryClient = makeClient()
  const reasons = [
    ['noindex', 'The page asks to stay out'],
    ['canonical-to-other', 'It names another page as the original'],
    ['redirect-terminal', 'It sends visitors to another page'],
    ['robots-disallow', 'robots.txt blocks it'],
    ['non-html', 'Not a web page'],
    ['fetch-error', 'It could not be read'],
    ['not-fetched', 'It was not read'],
    ['unknown', 'Not known'],
  ] as const
  const pages: SiteCrawlPageDto[] = reasons.map(([reason], idx) => ({
    ...contactPage,
    nodeKey: `page_out_${idx}`,
    url: `https://citypoint.example/out-${idx}`,
    finalUrl: `https://citypoint.example/out-${idx}`,
    path: `/out-${idx}`,
    inventoryEligible: false,
    auditState: 'not-audited',
    auditScore: null,
    healthState: 'hidden',
    healthReason: reason,
  }))
  seedUnlistedRows(queryClient, 'run_1', pages)

  renderSection(queryClient)
  fireEvent.click(screen.getByRole('tab', { name: /^Left out of search 8$/ }))

  expect(screen.getByText('What the scan read on each page, not what Google reports')).not.toBeNull()
  for (const [idx, [, copy]] of reasons.entries()) {
    const row = screen.getByText(`/out-${idx}`).closest('tr')!
    expect(within(row).getByText(copy)).not.toBeNull()
  }
})

test('writes same-site link targets as paths and keeps the full URL on hover', async () => {
  const queryClient = makeClient()
  const broken = { state: 'complete' as const, checked: 40, found: 2, unverified: 0 }
  seedRun(queryClient, 'run_1', { ...summary('run_1', 42), deadLinks: broken })
  installSiteReads({
    '/dead-links': {
      ...broken,
      runId: 'run_1',
      total: 2,
      nextCursor: null,
      deadLinks: [
        {
          ...storedNeighbor('offers'),
          findingKey: 'k1',
          targetUrl: servicesPage.url,
          evidence: { statusCode: 404, reason: 'http-error' },
        },
        {
          ...storedNeighbor('summer'),
          findingKey: 'k2',
          targetUrl: 'https://directory.example/citypoint',
          evidence: { statusCode: 404, reason: 'http-error' },
        },
      ],
    },
  })

  renderSection(queryClient)
  fireEvent.click(await screen.findByRole('tab', { name: /^Broken links 2$/ }))

  const sameSite = screen.getByRole('button', { name: '/services/roof-repair' })
  expect(sameSite.getAttribute('title')).toBe(servicesPage.url)
  expect(screen.queryByText(servicesPage.url)).toBeNull()

  // A genuinely cross-host target is never disguised as an internal path.
  const crossSite = screen.getByRole('button', { name: 'https://directory.example/citypoint' })
  expect(crossSite.getAttribute('title')).toBe('https://directory.example/citypoint')
})

test('names what a capped map was given against the whole scan', () => {
  const queryClient = makeClient()
  seedRun(queryClient, 'run_1', summary('run_1', 42), {
    sampled: true, totalNodes: 5, totalEdges: 9, omittedNodes: 3, omittedEdges: 8,
  })
  renderSection(queryClient)
  fireEvent.click(within(numbersStrip()).getByRole('tab', { name: /of 42 found/ }))

  expect(screen.getByText('Map limited to 2 of 5 pages and 1 of 9 links')).not.toBeNull()
})

test.each(['failed', 'cancelled'] as const)('managed scans hide %s recovery in regular and embedded views', phase => {
  for (const surface of ['regular', 'embed'] as const) {
    window.__CANONRY_CONFIG__ = {
      dashboard: { managedRunKinds: ['site-audit'] },
      ...(surface === 'embed' ? { embed: { enabled: true } } : {}),
    }
    const queryClient = makeClient()
    seedExactProgress(queryClient, phase)
    renderSection(queryClient, { initialRunId: 'run_selected' }, 'viewer')
    expect(screen.getByRole('alert', { name: 'Audit scan recovery' }).textContent).toContain(phase === 'failed' ? 'Scan failed' : 'Scan cancelled')
    expect(screen.queryByRole('button', { name: /Scan again|Scan the site|Run scan/ })).toBeNull()
    cleanup()
    queryClient.clear()
  }
})

test('managed scans guard the dispatcher before releasing a pinned run', () => {
  const queryClient = makeClient()
  seedExactProgress(queryClient, 'failed')
  const onRunChange = vi.fn()
  queryClient.setQueryData(projectKey(), storedProject(25))
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={null} apiKey={{ id: 'project-writer', projectId, readOnly: false, scopes: ['*'] }}>
        <SiteHealthSection projectName={projectName} projectId={projectId} initialRunId="run_selected" onRunChange={onRunChange} />
      </AccountProvider>
    </QueryClientProvider>,
  )
  const button = screen.getByRole('button', { name: 'Run scan again' })
  window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['site-audit'] } }
  fireEvent.click(button)
  expect(mutationMock.mutate).not.toHaveBeenCalled()
  expect(onRunChange).not.toHaveBeenCalled()
  expect(screen.getByRole('alert', { name: 'Audit scan recovery' })).not.toBeNull()
})

test.each(['header', 'failed'] as const)('managed scans preserve admin launches and remove viewer launches: %s', state => {
  for (const role of ['admin', 'viewer'] as const) {
    window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['site-audit'] } }
    const queryClient = makeClient()
    let props: Partial<React.ComponentProps<typeof SiteHealthSection>> = {}
    if (state === 'failed') {
      seedExactProgress(queryClient, 'failed')
      props = { initialRunId: 'run_selected' }
    }
    renderSection(queryClient, props, role)
    const buttons = screen.queryAllByRole('button', { name: /Scan again|Run scan again/ })
    if (role === 'viewer') {
      expect(buttons).toHaveLength(0)
      expect(screen.queryByRole('dialog')).toBeNull()
    } else {
      expect(buttons.length).toBeGreaterThan(0)
      fireEvent.click(buttons.at(-1)!)
      const sheet = screen.getByRole('dialog', { name: /Scan again|Scan the site/ })
      fireEvent.click(within(sheet).getByRole('button', { name: 'Start scan' }))
      expect(mutationMock.mutate).toHaveBeenCalledWith(expect.objectContaining({
        projectName,
        projectId,
        body: { expectedMainDomain: 'citypoint.example', checkDeadLinks: false, sites: [] },
      }))
    }
    cleanup()
    queryClient.clear()
    mutationMock.mutate.mockReset()
  }
})

test.each(['queued', 'checking'] as const)('managed viewer retains operator-started %s progress', phase => {
  window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['site-audit'] } }
  const queryClient = makeClient()
  seedExactProgress(queryClient, phase)
  renderSection(queryClient, { initialRunId: 'run_selected' }, 'viewer')
  const progress = screen.getByRole('region', { name: 'Current scan progress' })
  expect(within(progress).getByRole('status').textContent).toContain(phase === 'queued' ? 'Waiting to start' : 'Checking pages')
  expect(screen.queryByRole('button', { name: /Scan again|Scan the site|Run scan/ })).toBeNull()
})

test.each(['running', 'failed', 'partial'] as const)('managed viewer retains map, pages, page evidence and %s explanation', state => {
  window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['site-audit'] } }
  const queryClient = makeClient()
  if (state === 'partial') {
    queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_1', 'partial')))
    seedRun(queryClient, 'run_1', summary('run_1', 42, false))
    queryClient.setQueryData(scoreKey('run_1'), scoreResponse('run_1', 84, 'partial'))
  } else {
    queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_new', state, false), scan('run_1')))
  }
  renderSection(queryClient, {}, 'viewer')
  expect(screen.getByText(state === 'running'
    ? 'A newer scan is running. The latest published result remains available until it finishes.'
    : state === 'failed'
      ? 'The latest scan failed. Showing results from an earlier scan.'
      : 'This scan stopped at the page limit, so some pages were not checked.', { exact: false })).not.toBeNull()

  expect(screen.getByText('Score view for run_1')).not.toBeNull()
  fireEvent.click(within(numbersStrip()).getByRole('tab', { name: /of 42 found/ }))
  expect(screen.getByRole('region', { name: 'How the pages link to each other' })).not.toBeNull()
  fireEvent.click(screen.getByRole('tab', { name: /^Pages 2$/ }))
  expect(screen.getByRole('table')).not.toBeNull()
})

test('managed viewer retains dead-link results', async () => {
  window.__CANONRY_CONFIG__ = { dashboard: { managedRunKinds: ['site-audit'] } }
  const queryClient = makeClient()
  seedRun(queryClient, 'run_1', {
    ...summary('run_1', 42),
    deadLinks: { state: 'complete', checked: 41, found: 3, unverified: 0 },
  })
  queryClient.setQueryData(['agent-readiness-dead-links-all', projectName, 'run_1'], {
    project: projectName,
    runId: 'run_1',
    state: 'complete',
    checkDeadLinks: true,
    checked: 41,
    found: 3,
    unverified: 0,
    total: 2,
    nextCursor: null,
    deadLinks: [
      { ...storedNeighbor('offers'), targetUrl: 'https://citypoint.example/a', findingKey: 'k1', evidence: { statusCode: 404, reason: 'http-error' } },
      { ...storedNeighbor('summer'), targetUrl: 'https://citypoint.example/b', findingKey: 'k2', evidence: { statusCode: 404, reason: 'http-error' } },
    ],
  })
  renderSection(queryClient, {}, 'viewer')

  const strip = numbersStrip()
  expect(within(strip).getByText('2')).not.toBeNull()
  expect(within(strip).getByText('of 41 checked')).not.toBeNull()
  expect(screen.getByRole('tab', { name: /^Broken links 2$/ })).not.toBeNull()
  expect(screen.queryByRole('checkbox', { name: /Broken links/ })).toBeNull()
})

test('scores show band words, comparison baselines, and Sites changed without was', () => {
  pinClockIn2026()
  const cases = [
    { aggregateScore: 84, band: 'Good', previousScore: null, previousAuditedAt: null, reason: null, base: 'out of 100, first scan' },
    { aggregateScore: 68, band: 'Needs work', previousScore: 68, previousAuditedAt: '2026-08-01T18:00:00.000Z', reason: null, base: 'out of 100, same as Aug 1' },
    { aggregateScore: 54, band: 'Poor', previousScore: 61, previousAuditedAt: '2026-08-01T18:00:00.000Z', reason: null, base: 'out of 100, was 61' },
    { aggregateScore: 56, band: 'Poor', previousScore: 80, previousAuditedAt: '2026-08-01T18:00:00.000Z', reason: 'sites-changed' as const, base: 'out of 100' },
  ]
  for (const row of cases) {
    const queryClient = makeClient()
    queryClient.setQueryData(scoreKey('run_1'), {
      ...scoreResponse('run_1', row.aggregateScore),
      previousScore: row.previousScore,
      previousAuditedAt: row.previousAuditedAt,
      deltaUnavailableReason: row.reason,
    })
    renderSection(queryClient)
    const strip = numbersStrip()
    expect(within(strip).getByText(String(row.aggregateScore))).not.toBeNull()
    expect(within(strip).getByText(row.band)).not.toBeNull()
    const baseEl = within(strip).getByText(row.base)
    if (row.reason === 'sites-changed') {
      expect(baseEl.getAttribute('title')).toBe(SITES_CHANGED_HELP)
      expect(within(strip).queryByText(/was/)).toBeNull()
    }
    cleanup()
    queryClient.clear()
  }
})

test('orders unified list tabs, uses plain check names, computes Fixed by stable key, and links Checks to findings and Pages', async () => {
  pinClockIn2026()
  const queryClient = makeClient()
  queryClient.setQueryData(scanHistoryKey(), scanHistory(scan('run_1'), scan('run_prev')))
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessTrendQueryKey({
    client: heyClient,
    path: { name: projectName },
    query: { limit: 365 },
  }), {
    project: projectName,
    points: [
      { runId: 'run_prev', auditedAt: '2026-08-01T18:00:00.000Z', aggregateScore: 70, pagesAudited: 37 },
      { runId: 'run_1', auditedAt: '2026-08-08T18:16:33.000Z', aggregateScore: 84, pagesAudited: 37 },
    ],
  })
  queryClient.setQueryData(scoreKey('run_1'), {
    ...scoreResponse('run_1', 72),
    previousScore: 70,
    previousAuditedAt: '2026-08-01T18:00:00.000Z',
    factors: [
      { id: 'ai-crawler-access', name: 'AI Crawler Access', weight: 4, sharePct: 3.6, avgScore: 30, status: 'fail', pagesPassing: 5, pagesPartial: 10, pagesFailing: 22 },
      { id: 'geographic-signals', name: 'Geographic Signals', weight: 6, sharePct: 0, avgScore: 80, status: 'pass', pagesPassing: 37, pagesPartial: 0, pagesFailing: 0 },
      { id: 'content-depth', name: 'Content Depth', weight: 10, sharePct: null, avgScore: 60, status: 'partial', pagesPassing: 20, pagesPartial: 10, pagesFailing: 7 },
    ],
    crossCuttingIssues: [
      { factorId: 'ai-crawler-access', factorName: 'AI Crawler Access', avgScore: 30, affectedPages: 12, totalPages: 37, affectedPct: 32.4, topRecommendations: ['Allow GPTBot'] },
    ],
  })

  const actionable: SiteAuditIssueDto = {
    id: 'issue-actionable',
    code: 'robots-blocked',
    source: 'factor',
    factorId: 'ai-crawler-access',
    disposition: 'actionable',
    severity: 'high',
    message: 'AI crawlers blocked — GPTBot denied.',
    affectedPages: 12,
    stableIdentity: true,
    examples: [{ url: servicesPage.url, nodeKey: servicesPage.nodeKey, detail: 'Blocked', recommendations: ['Allow GPTBot'] }],
  }
  const look: SiteAuditIssueDto = {
    id: 'issue-look',
    code: 'thin-copy',
    source: 'content',
    factorId: null,
    disposition: 'advisory',
    severity: 'low',
    message: 'Thin page copy.',
    affectedPages: 5,
    stableIdentity: true,
    examples: [],
  }
  seedIssues(queryClient, 'run_1', [look, actionable])
  seedIssues(queryClient, 'run_prev', [
    // Still present (different id, same source+factorId+code) -> NOT fixed
    { ...actionable, id: 'issue-prev-same-key' },
    // Gone now + stableIdentity: true -> FIXED
    {
      id: 'issue-fixed',
      code: 'missing-faq',
      source: 'factor',
      factorId: 'faq-content',
      disposition: 'actionable',
      severity: 'medium',
      message: 'No FAQ schema.',
      affectedPages: 8,
      stableIdentity: true,
      examples: [],
    },
    // Gone now + stableIdentity: false -> ignored
    {
      id: 'issue-unstable',
      code: 'temp-timeout',
      source: 'crawl',
      factorId: null,
      disposition: 'actionable',
      severity: 'medium',
      message: 'Temporary timeout.',
      affectedPages: 3,
      stableIdentity: false,
      examples: [],
    },
  ])

  queryClient.setQueryData(['agent-readiness-factor-pages-all', projectName, 'run_1'], [
    {
      url: servicesPage.url,
      status: 'success',
      overallScore: 61,
      factors: [{ id: 'ai-crawler-access', name: 'AI Crawler Access', weight: 4, score: 25 }],
    },
  ])
  queryClient.setQueryData(['agent-readiness-page-changes', projectName, 'run_1'], new Map([[servicesPage.url, 50]]))

  installSiteReads({
    '/issues/issue-actionable/pages': {
      project: projectName,
      runId: 'run_1',
      issueId: 'issue-actionable',
      total: 1,
      nextCursor: null,
      pages: [{ url: servicesPage.url, nodeKey: servicesPage.nodeKey, detail: 'Blocked', recommendations: ['Allow GPTBot'] }],
    },
  })

  renderSection(queryClient)

  const strip = numbersStrip()
  expect(within(strip).getByText('Things to fix')).not.toBeNull()
  expect(within(strip).getByText('1')).not.toBeNull()
  // The second line names the other list, and stays empty without one.
  expect(within(strip).getByText('1 more worth a look')).not.toBeNull()

  const detailsList = screen.getByRole('tablist', { name: 'Agent Readiness lists' })
  expect(within(detailsList).getAllByRole('tab').map(tab => tab.textContent)).toEqual([
    'To fix 1',
    'Worth a look 1',
    'Fixed 1',
    'Checks 3',
    'Pages 2',
  ])

  // To fix opens by default with formatted message & plain check name.
  expect(screen.getByText('AI crawlers blocked: GPTBot denied')).not.toBeNull()
  expect(screen.getByText('AI crawlers let in').getAttribute('title')).toBe('AI Crawler Access')

  // Worth a look shows 'Page content' when factorId is null.
  fireEvent.click(within(detailsList).getByRole('tab', { name: 'Worth a look 1' }))
  expect(screen.getByText('Thin page copy')).not.toBeNull()
  expect(screen.getByText('Page content')).not.toBeNull()

  // Fixed tab shows only stable-identity resolved issues.
  fireEvent.click(within(detailsList).getByRole('tab', { name: 'Fixed 1' }))
  expect(screen.getByText('Since the scan on Aug 1')).not.toBeNull()
  expect(screen.getByText('No FAQ schema')).not.toBeNull()
  expect(screen.queryByText('Temporary timeout')).toBeNull()

  // Checks tab shows plain names weakest first and exact share copy without weight percents.
  fireEvent.click(within(detailsList).getByRole('tab', { name: 'Checks 3' }))
  const checkRows = within(screen.getByRole('table')).getAllByRole('row').slice(1)
  expect(checkRows.map(r => within(r).getAllByRole('cell')[0]?.textContent)).toEqual([
    'AI crawlers let in',
    'Enough detail',
    'City and service area',
  ])
  expect(screen.getByRole('columnheader', { name: 'Partly pass' })).not.toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'AI crawlers let in' }))
  expect(screen.getByText('Worth 3.6% of the score')).not.toBeNull()
  expect(document.body.textContent).not.toMatch(/(?<![\d.])4% of the score/)

  fireEvent.click(screen.getByRole('button', { name: 'City and service area' }))
  expect(screen.getByText('Does not count toward the score here. Every page passes')).not.toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Enough detail' }))
  expect(screen.getByText(FACTOR_SHARE_NOT_RECORDED)).not.toBeNull()

  // 'See its finding' jumps to To fix filtered to that check; clicking the page opens it in Pages with 'was 50'.
  fireEvent.click(screen.getByRole('button', { name: 'AI crawlers let in' }))
  fireEvent.click(screen.getByRole('button', { name: 'See its finding' }))
  expect(within(detailsList).getByRole('tab', { name: 'To fix 1' }).getAttribute('aria-selected')).toBe('true')
  fireEvent.click(screen.getByRole('button', { name: 'AI crawlers blocked: GPTBot denied' }))
  const issuePageBtn = await screen.findByRole('button', { name: '/services/roof-repair' })
  fireEvent.click(issuePageBtn)

  expect(within(detailsList).getByRole('tab', { name: 'Pages 2' }).getAttribute('aria-selected')).toBe('true')
  expect(screen.getByText('was 50').getAttribute('title')).toBe('50 at the scan before')
  expect(screen.getByText('The page is too thin.')).not.toBeNull()

  // Without a finding worth a look, neither the list nor a "0 more" is named.
  act(() => { seedIssues(queryClient, 'run_1', [actionable]) })
  await waitFor(() => expect(within(detailsList).queryByRole('tab', { name: /Worth a look/ })).toBeNull())
  expect(within(strip).getByText('Things to fix')).not.toBeNull()
  expect(within(strip).queryByText(/worth a look/)).toBeNull()
})

test('SiteAtlasMap renders six states, section dimming, and keyboard navigation', () => {
  const queryClient = makeClient()
  const nodes = [
    { ...homePage, nodeKey: 'n1', path: '/', url: 'https://citypoint.example/', x: 0, y: 0, inboundUniqueEdges: 10, healthState: 'eligible' as const },
    { ...servicesPage, nodeKey: 'n2', path: '/services/a', url: 'https://citypoint.example/services/a', x: 1, y: 1, inboundUniqueEdges: 5, healthState: 'hidden' as const, healthReason: 'noindex' as const },
    { ...contactPage, nodeKey: 'n3', path: '/file.pdf', url: 'https://citypoint.example/file.pdf', x: 2, y: 0, inboundUniqueEdges: 2, healthState: 'resource' as const },
    { ...contactPage, nodeKey: 'n4', path: '/old', url: 'https://citypoint.example/old', x: 0, y: 2, inboundUniqueEdges: 1, healthState: 'redirect' as const, healthReason: 'redirect-terminal' as const },
    { ...contactPage, nodeKey: 'n5', path: '/broken', url: 'https://citypoint.example/broken', x: 2, y: 2, inboundUniqueEdges: 4, healthState: 'failed' as const, healthReason: 'fetch-error' as const },
    { ...contactPage, nodeKey: 'n6', path: '/later', url: 'https://citypoint.example/later', x: 1, y: 2, inboundUniqueEdges: 0, healthState: 'unchecked' as const },
  ]
  seedRun(queryClient, 'run_1', summary('run_1', 42), { nodes, totalNodes: 6 })
  queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessCrawlPagesQueryKey({
    client: heyClient,
    path: { name: projectName },
    query: { runId: 'run_1', healthState: 'failed', urlVersions: 'exclude', limit: 200 },
  }), {
    project: projectName, hasCrawlData: true, runId: 'run_1', total: 1, nextCursor: null,
    pages: [{ ...nodes[4]!, httpStatus: 500 }],
  })

  renderSection(queryClient)
  fireEvent.click(within(numbersStrip()).getByRole('tab', { name: /of 42 found/ }))

  const legend = document.querySelector('.mapkey') as HTMLElement
  for (const label of ['Indexable', 'Hidden or points elsewhere', 'Not a page', 'Moved', 'Broken', 'Not checked']) {
    expect(within(legend).getByText(label)).not.toBeNull()
  }

  const mapRegion = screen.getByRole('region', { name: 'How the pages link to each other' })
  // One path per present state (6 total before picking a section).
  const svg = mapRegion.querySelector('svg[height="420"]')!
  expect(svg.querySelectorAll('path')).toHaveLength(6)

  // Picking a section keeps its pages highlighted and dims the rest.
  const sectionBtn = screen.getByRole('button', { name: /Top pages/ })
  fireEvent.click(sectionBtn)
  expect(sectionBtn.getAttribute('aria-pressed')).toBe('true')
  expect(screen.getByRole('button', { name: 'Clear' })).not.toBeNull()

  fireEvent.keyDown(mapRegion, { key: 'ArrowRight' })
  expect(mapRegion.querySelector('.tip')?.textContent).toContain('Hidden: the page asks to stay out')
  fireEvent.keyDown(mapRegion, { key: 'ArrowRight' })
  expect(mapRegion.querySelector('.tip')?.textContent).toContain('Broken: error 500')
  fireEvent.keyDown(mapRegion, { key: 'Escape' })
  expect(mapRegion.querySelector('.tip')).toBeNull()
})

test('leads with the checks that could add the most points, and opens one in the Checks list', async () => {
  const factor = (id: string, name: string, avgScore: number, potentialPoints: number) => ({ id, name, weight: 4, sharePct: 4, avgScore, status: 'partial', pagesPassing: 1, pagesPartial: 1, pagesFailing: 0, potentialPoints })
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey('run_1'), {
    ...scoreResponse('run_1', 75),
    // The weakest score is not the check worth the most.
    factors: [factor('ai-crawler-access', 'AI Crawler Access', 20, 0.8), factor('faq-content', 'FAQ Content', 60, 2.3), factor('schema-validity', 'Schema Validity', 100, 0)],
  })
  installSiteReads()
  renderSection(queryClient)
  await act(async () => {})

  const first = screen.getByRole('table', { name: 'Fix these first' })
  expect(within(first).getAllByRole('button').map(button => button.textContent)).toEqual(['FAQ section', 'AI crawlers let in'])
  expect(within(first).getAllByRole('row')[1]!.textContent).toContain('2.3')

  fireEvent.click(within(first).getByRole('button', { name: 'AI crawlers let in' }))
  expect(screen.getByRole('tab', { name: /^Checks 3$/, selected: true })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Hide details for AI crawlers let in' })).toBeTruthy()
  // The list keeps the same order, with the finished check last.
  expect(screen.getAllByRole('button', { name: /details for/ }).map(button => button.getAttribute('aria-label'))).toEqual([
    'Show details for FAQ section', 'Hide details for AI crawlers let in', expect.stringMatching(/^Show details for/),
  ])
})

test('embed hides scan controls, opens page links in a new tab, and degrades cleanly on 403 issues', async () => {
  window.__CANONRY_CONFIG__ = { embed: { enabled: true } }
  const queryClient = makeClient()
  queryClient.setQueryData(scoreKey('run_1'), {
    ...scoreResponse('run_1', 75),
    factors: [{ id: 'ai-crawler-access', name: 'AI Crawler Access', weight: 4, sharePct: 3.6, avgScore: 30, status: 'fail', pagesPassing: 1, pagesPartial: 0, pagesFailing: 1 }],
  })
  queryClient.setQueryData(['agent-readiness-factor-pages-all', projectName, 'run_1'], [
    { url: servicesPage.url, status: 'success', overallScore: 61, factors: [{ id: 'ai-crawler-access', name: 'AI Crawler Access', weight: 4, score: 30 }] },
  ])
  queryClient.removeQueries({ queryKey: ['agent-readiness-issues-all', projectName, 'run_1'] })
  installSiteReads({
    '/issues': jsonResponse({ error: { code: 'FORBIDDEN', message: 'This endpoint is not available for the configured embed tabs.' } }, 403),
  })

  renderSection(queryClient, {}, 'viewer')

  await act(async () => {})
  expect(screen.queryByRole('button', { name: /Scan again|Scan the site/ })).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(within(numbersStrip()).queryByText('Things to fix')).toBeNull()
  expect(screen.queryByRole('tab', { name: /^To fix/ })).toBeNull()

  fireEvent.click(screen.getByRole('tab', { name: /^Checks 1$/ }))
  fireEvent.click(screen.getByRole('button', { name: 'AI crawlers let in' }))
  const pageLink = screen.getByRole('link', { name: '/services/roof-repair' })
  expect(pageLink.getAttribute('href')).toBe(servicesPage.url)
  expect(pageLink.getAttribute('target')).toBe('_blank')
})

describe('a scan that covered two sites', () => {
  const LOCATOR = 'apartments.citypoint.example'
  const locatorPage: SiteCrawlPageDto = {
    ...servicesPage,
    nodeKey: 'page_westshore',
    url: `https://${LOCATOR}/westshore`,
    finalUrl: `https://${LOCATOR}/westshore`,
    canonicalUrl: `https://${LOCATOR}/westshore`,
    path: '/westshore',
    parentPath: '/',
    site: LOCATOR,
  }
  const sites = [
    { host: 'citypoint.example', main: true, rootUrl: 'https://citypoint.example/', pages: 40, pagesEligible: 37, pagesAudited: 37, aggregateScore: 84, error: null },
    { host: LOCATOR, main: false, rootUrl: `https://${LOCATOR}/`, pages: 2, pagesEligible: 2, pagesAudited: 2, aggregateScore: 51, error: null },
  ]

  function seedTwoSites(queryClient: QueryClient) {
    const twoSites = { ...summary('run_1', 42), sites }
    queryClient.setQueryData(getApiV1ProjectsByNameAgentReadinessCrawlQueryKey({ client: heyClient, path: { name: projectName }, query: { runId: 'run_1' } }), twoSites)
    seedInventoryRows(queryClient, 'run_1', [homePage, servicesPage, locatorPage])
  }

  test('names the other site on its pages in the Pages tab', () => {
    const queryClient = makeClient()
    seedTwoSites(queryClient)
    renderSection(queryClient)
    fireEvent.click(screen.getByRole('tab', { name: /^Pages 3$/ }))

    expect(screen.queryByRole('combobox', { name: 'Filter pages by site' })).toBeNull()
    const locatorRow = screen.getByRole('button', { name: `${LOCATOR}/westshore` })
    expect(locatorRow.getAttribute('title')).toBe(locatorPage.url)
    expect(screen.getByRole('button', { name: '/services/roof-repair' })).not.toBeNull()
  })

  test('groups secondary-site nodes under their host in Map Sections', () => {
    const queryClient = makeClient()
    seedTwoSites(queryClient)
    seedRun(queryClient, 'run_1', { ...summary('run_1', 42), sites }, {
      nodes: [
        { ...homePage, x: 0, y: 0 },
        { ...servicesPage, x: 1, y: 1 },
        { ...locatorPage, x: 2, y: 2 },
      ],
      totalNodes: 3,
    })
    renderSection(queryClient)
    fireEvent.click(within(numbersStrip()).getByRole('tab', { name: /of 42 found/ }))

    const sectionsList = screen.getByRole('list', { name: 'Sections' })
    const sectionBtn = within(sectionsList).getByRole('button', { name: new RegExp(LOCATOR) })
    fireEvent.click(sectionBtn)
    expect(sectionBtn.getAttribute('aria-pressed')).toBe('true')
  })

  test('Scan again ticks the saved sites and sends the ones ticked', () => {
    const queryClient = makeClient()
    queryClient.setQueryData(projectKey(), { ...storedProject(null), ownedDomains: [LOCATOR, 'citypoint-careers.example'], siteAuditDomains: [LOCATOR] })
    renderSection(queryClient)

    const sheet1 = openScanAgainSheet()
    const main = within(sheet1).getByRole('checkbox', { name: /^citypoint\.example\b/ }) as HTMLInputElement
    expect(main.checked).toBe(true)
    expect(main.disabled).toBe(true)
    expect((within(sheet1).getByRole('checkbox', { name: LOCATOR }) as HTMLInputElement).checked).toBe(true)
    expect((within(sheet1).getByRole('checkbox', { name: 'citypoint-careers.example' }) as HTMLInputElement).checked).toBe(false)

    fireEvent.click(within(sheet1).getByRole('button', { name: 'Start scan' }))
    expect(mutationMock.mutate).toHaveBeenLastCalledWith(expect.objectContaining({
      body: { expectedMainDomain: 'citypoint.example', checkDeadLinks: false, sites: [LOCATOR] },
    }))

    const sheet2 = openScanAgainSheet()
    fireEvent.click(within(sheet2).getByRole('checkbox', { name: LOCATOR }))
    fireEvent.click(within(sheet2).getByRole('button', { name: 'Start scan' }))
    expect(mutationMock.mutate).toHaveBeenLastCalledWith(expect.objectContaining({
      body: { expectedMainDomain: 'citypoint.example', checkDeadLinks: false, sites: [] },
    }))

    const sheet3 = openScanAgainSheet()
    expect((within(sheet3).getByRole('checkbox', { name: LOCATOR }) as HTMLInputElement).checked).toBe(true)
  })
})
