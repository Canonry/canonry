import { afterEach, expect, onTestFinished, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { getApiV1ProjectsQueryKey, getApiV1RunsQueryKey, getApiV1StatusQueryKey } from '@canonry/canonry-api-client/react-query'
import {
  gscPerformanceDailyDtoSchema,
  IntegrationScheduleStates,
  IntegrationStates,
  projectDtoSchema,
  projectOverviewSummaryDtoSchema,
  SchedulableRunKinds,
  whatChangedProjectItems,
  type IntegrationScheduleState,
  type ProjectDto,
  type ProjectOverviewWhatChangedDto,
} from '@canonry/canonry-contracts'

import { heyClient } from '../src/api.js'
import { AccountProvider, type ApiKeyAccess, type SignedInAccount } from '../src/contexts/account-context.js'
import { createAppRouter } from '../src/router/router.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'
import { pinClockIn2026 } from './date-display.js'

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
  window.localStorage.clear()
})

const projectsKey = getApiV1ProjectsQueryKey({ client: heyClient })

/** How Google Analytics' own read answers for a project that never connected it. */
const NO_ANALYTICS = () => jsonResponse({ error: { code: 'VALIDATION_ERROR', message: 'Google Analytics is not connected.', details: { reason: 'integration-not-connected' } } }, 400)

/**
 * Search Console's read: 30 days to Dec 17, or to the day `ago` days ago, with each day as given. `before` is
 * the 30 days before them, or with `split-window` the first half of a month that has nothing before it.
 * `ai` is how many of a day's impressions were in Google's AI features, one number for each day read up to `aiAgo`.
 */
function searchDays(
  daily: [date: string, impressions: number, clicks: number][],
  before?: { impressions: number; clicks: number },
  { ago = 3, basis = 'prior-window', ai, aiAgo = ago, aiBefore }: {
    ago?: number; basis?: 'prior-window' | 'split-window'; ai?: number[] | null; aiAgo?: number; aiBefore?: number
  } = {},
) {
  const sum = (index: 1 | 2) => daily.reduce((total, day) => total + day[index], 0)
  const totals = { impressions: sum(1), clicks: sum(2), ctr: 0, position: null }
  const period = { ...totals, source: 'property-daily' } as const
  const day = (back: number) => new Date(Date.parse('2026-12-20') - back * 86_400_000).toISOString().slice(0, 10)
  const [start, end] = [day(ago + 29), daily.length > 0 ? day(ago) : null]
  return jsonResponse(gscPerformanceDailyDtoSchema.parse({
    totals: { ...totals, positionDays: 0, days: daily.length },
    daily: daily.map(([date, impressions, clicks]) => ({ date, impressions, clicks, ctr: 0, position: null })),
    window: { startDate: start, endDate: end, latestDataDate: end, daysSinceLatestData: end && ago },
    periodComparison: before ? {
      days: basis === 'prior-window' ? 30 : 15, basis, comparable: true,
      prior: { ...period, ...before, startDate: day(ago + 59), endDate: day(ago + 30) },
      trailing: { ...period, startDate: start, endDate: day(ago) },
      change: { impressions: totals.impressions / before.impressions - 1, clicks: totals.clicks / before.clicks - 1, ctr: null, position: null },
    } : null,
    generativeAi: ai && aiPart(ai, day, aiAgo, aiBefore),
  }))
}

function aiPart(ai: number[], day: (back: number) => string, ago: number, before?: number) {
  const days = ai.map((impressions, index) => ({ date: day(ago + ai.length - 1 - index), impressions, clicks: 0, ctr: 0 }))
  const totals = { impressions: ai.reduce((sum, count) => sum + count, 0), clicks: 0, ctr: 0 }
  const window = { startDate: days[0]!.date, endDate: days.at(-1)!.date }
  const period = { ...totals, position: null, source: 'property-daily' } as const
  return {
    window, daily: days, totals: { ...totals, days: days.length },
    periodComparison: before === undefined ? null : {
      days: days.length, basis: 'prior-window', comparable: true,
      prior: { ...period, impressions: before, startDate: day(ago + ai.length * 2 - 1), endDate: day(ago + ai.length) },
      trailing: { ...period, ...window },
      change: { impressions: before > 0 ? totals.impressions / before - 1 : null, clicks: null, ctr: null, position: null },
    },
  }
}

/** A project's row for Search Console in the status, read this morning unless said otherwise. */
const searchConsole = (row: object = {}) => ({
  integration: 'gsc', label: 'Search Console', runKind: 'gsc-sync', sourceId: null, state: IntegrationStates.ok, schedule: IntegrationScheduleStates.on,
  lastSuccessAt: '2026-12-20T06:00:00.000Z', dataThrough: '2026-12-17', dataAgeDays: 3, consecutiveFailures: 0, latestError: null, ...row,
})

/** Activity's read when no job needs attention. */
const NO_ACTIVITY = { since: '2026-08-10T00:00:00.000Z', items: [] }

/**
 * Opens Overview with a project list the server cannot load. Counts its reads,
 * and can hold them in flight so the retrying state is observable.
 */
async function renderUnavailableOverview() {
  let projectReads = 0
  let holding = false
  const held: Array<() => void> = []
  const failure = () => jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Database unavailable' } }, 503)
  const restore = mockFetch((url) => {
    const path = pathOf(url)
    if (path === '/api/v1/projects') {
      projectReads += 1
      return holding ? new Promise<Response>(resolve => { held.push(() => resolve(failure())) }) : failure()
    }
    if (path === '/api/v1/runs/attention') return jsonResponse(NO_ACTIVITY)
    if (path.startsWith('/api/v1/runs')) return jsonResponse([])
    return jsonResponse({})
  })
  onTestFinished(restore)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/'] })
  await router.load()
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={null}>
        <RouterProvider router={router} />
      </AccountProvider>
    </QueryClientProvider>,
  )
  return {
    queryClient,
    projectReads: () => projectReads,
    holdReads: () => { holding = true },
    releaseReads: () => { holding = false; held.splice(0).forEach(release => release()) },
  }
}

const ACME = projectDtoSchema.parse({ id: 'proj_acme', name: 'acme', displayName: 'Acme Coatings', canonicalDomain: 'acme.example', country: 'US', language: 'en' })
const BETA = projectDtoSchema.parse({ id: 'proj_beta', name: 'beta', displayName: 'Beta Roofing', canonicalDomain: 'beta.example', country: 'US', language: 'en' })

/** A compact response, valid against the server's schema, with separate class populations. */
function overviewWith(project: ProjectDto, whatChanged: ProjectOverviewWhatChangedDto) {
  const revision = whatChanged.mode === 'advanced' ? 3 : null
  const unanswered = { numerator: null, denominator: null, rate: null, reason: 'no-population' }
  return projectOverviewSummaryDtoSchema.parse({
    project, whatChanged,
    queryClassScope: { queryClass: 'all', figures: ['queryCounts', 'visibilitySummary', 'competitorPressure'], note: 'All queries' },
    mentionCoverage: {
      selection: {
        mode: whatChanged.mode, queryClass: 'all', scope: { id: 'project', label: 'Project', kind: 'project', targetCount: 1 },
        provider: null, model: null, location: { kind: 'all' }, time: { from: null, to: null }, revision,
        run: { id: 'run_latest', explicit: false }, provenance: { kind: revision ? 'frozen-advanced' : 'frozen-simple', definitionRevision: revision },
        measurement: { state: 'measured', activeRevision: revision, measuredRevision: revision, awaitingSweep: false, pendingAssignmentCount: 0, completedAt: '2026-09-08T00:00:00.000Z' },
        availability: { state: 'available' },
      },
      populations: !whatChanged.latestCheck ? [
        { queryClass: 'non-brand', queryCount: 2, answerCount: 0, mentionCoverage: unanswered, citationCoverage: unanswered },
      ] : [
        { queryClass: 'non-brand', queryCount: 2, answerCount: 4, mentionCoverage: { numerator: 1, denominator: 4, rate: 0.25 }, citationCoverage: { numerator: 1, denominator: 2, rate: 0.5, unchecked: 2 } },
        { queryClass: 'branded', queryCount: 1, answerCount: 2, mentionCoverage: { numerator: 2, denominator: 2, rate: 1 }, citationCoverage: { numerator: 1, denominator: 2, rate: 0.5 } },
      ],
    },
    queryCounts: { totalQueries: 3, citedQueries: 2, citationNotMeasuredQueries: 0 },
    visibilitySummary: { label: 'Citation Coverage', value: '50.0%', tone: 'positive' },
    competitorPressure: { label: 'Competitor Pressure', value: 'Low', delta: '', tone: 'neutral', description: '', trend: [] },
    competitorCount: project.id === ACME.id ? 1 : 0,
    providerCoverage: '2 of 4 engines',
  })
}

/** The server's `whatChanged` for a checked project with these counts, its rows built as the server builds them. */
function whatChanged(project: ProjectDto, counts: { mentions?: number; citations?: number; gainedMentions?: number; activeRunIds?: string[] } = {}): ProjectOverviewWhatChangedDto {
  const signal = (queryCount: number) => ({ queryCount, queries: [], truncated: false })
  const activeRunIds = counts.activeRunIds ?? []
  return {
    mode: 'simple',
    latestCheck: { runIds: ['run_latest'], createdAt: '2026-09-08T12:00:00.000Z' },
    comparison: { state: 'available', previousRunIds: ['run_previous'] },
    lostMentions: signal(counts.mentions ?? 0),
    lostCitations: signal(counts.citations ?? 0),
    gainedMentions: signal(counts.gainedMentions ?? 0),
    gainedCitations: signal(0),
    activeRuns: { count: activeRunIds.length, runIds: activeRunIds },
    items: whatChangedProjectItems(project, { lostMentionQueries: counts.mentions ?? 0, gainedMentionQueries: counts.gainedMentions ?? 0, lostCitationQueries: counts.citations ?? 0, gainedCitationQueries: 0, activeRuns: activeRunIds.length }),
  }
}

/**
 * Opens Overview through the real dashboard reads, answering each from the
 * current fixtures. `whatChanged` returning null fails that project's overview.
 */
async function renderOverviewOf(read: {
  projects?: ProjectDto[]
  account?: SignedInAccount | null
  apiKey?: ApiKeyAccess
  withTrends?: boolean
  /** The latest rates of a project's report, for each query class: mentioned and cited of ten answers, and mentioned before. */
  tenths?: Record<string, Partial<Record<'non-brand' | 'branded', [mentioned: number, cited: number, before: number]>>>
  trendFailureProjects?: Set<string>
  holdProject?: string
  statusResponse?: () => unknown
  /** Google Analytics' own read, for each project whose status lists it. */
  visits?: (project: ProjectDto) => Response
  /** Search Console's own read, for each project whose status lists it. */
  searches?: (project: ProjectDto) => Response
  responseProject?: (project: ProjectDto) => ProjectDto
  runs: () => unknown[]
  whatChanged: (project: ProjectDto) => ProjectOverviewWhatChangedDto | null
}) {
  const projects = read.projects ?? [ACME]
  let overviewReads = 0
  let holding = Boolean(read.holdProject)
  let heldProject = read.holdProject
  const held: Array<() => void> = []
  const scheduleWrites: Array<{ projectName: string; body: unknown }> = []
  const searchReads: string[] = []

  const restore = mockFetch((url, init) => {
    const path = pathOf(url).split('?')[0]
    const method = init?.method ?? 'GET'
    if (path === '/api/v1/projects') return jsonResponse(projects)
    if (path === '/api/v1/runs') return jsonResponse(read.runs())
    if (path === '/api/v1/runs/attention') return jsonResponse(NO_ACTIVITY)
    if (path === '/api/v1/status') return jsonResponse(read.statusResponse ? read.statusResponse() : { projects: [] })
    const schedMatch = path.match(/^\/api\/v1\/projects\/([^/]+)\/schedule$/)
    if (schedMatch && method === 'PUT') {
      const projectName = decodeURIComponent(schedMatch[1]!)
      const body = JSON.parse(String(init?.body ?? '{}'))
      scheduleWrites.push({ projectName, body })
      return jsonResponse({ id: 'sched-refresh', ...body })
    }
    const visited = projects.find(candidate => path === `/api/v1/projects/${candidate.name}/ga/overview`)
    if (visited && read.visits) return read.visits(visited)
    const searched = projects.find(candidate => path === `/api/v1/projects/${candidate.name}/google/gsc/performance/daily`)
    if (searched) {
      searchReads.push(searched.name)
      return read.searches?.(searched) ?? searchDays([])
    }
    const project = projects.find(candidate => path === `/api/v1/projects/${candidate.name}/overview-summary`)
    if (project) {
      overviewReads += 1
      const respond = () => {
        const changes = read.whatChanged(project)
        return changes === null
          ? jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Overview unavailable' } }, 500)
          : jsonResponse(overviewWith(read.responseProject?.(project) ?? project, changes))
      }
      return holding && (!heldProject || heldProject === project.id)
        ? new Promise<Response>(resolve => { held.push(() => resolve(respond())) }) : respond()
    }
    if (read.withTrends && path.endsWith('/visibility-report')) {
      const projectName = path.split('/')[4]
      if (projectName && read.trendFailureProjects?.has(projectName)) {
        return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Trend unavailable' } }, 500)
      }
      const pts = (path.includes('/beta/') ? ['latest'] : ['previous', 'latest']).map((runId, i) => ({
        runId,
        createdAt: runId === 'latest' ? '2026-12-11T12:00:00Z' : '2026-12-05T12:00:00Z',
        continuity: { state: i ? 'comparable' : 'first' },
        mentionCoverage: { rate: 0.25, numerator: 1, denominator: 4 },
        citationCoverage: { rate: 0.5, numerator: 1, denominator: 2 },
      }))
      const tenths = projectName ? read.tenths?.[projectName] : undefined
      const ofTen = (numerator: number) => ({ rate: numerator / 10, numerator, denominator: 10 })
      return jsonResponse({
        selection: { queryClass: 'all', scope: { kind: 'project' }, market: null, provider: null, model: null, location: { kind: 'all' }, availability: { state: 'available' } },
        populations: tenths ? Object.entries(tenths).map(([queryClass, [mentioned, citedNow, before]]) => ({
          queryClass,
          summary: { queryCount: 5, answerCount: 10, mentionCoverage: ofTen(mentioned), citationCoverage: ofTen(citedNow) },
          comparison: {
            state: 'available', previousRun: { id: 'run_prev', createdAt: '2026-12-05T12:00:00Z' },
            mentionCoverage: { state: 'available', previous: ofTen(before), delta: (mentioned - before) / 10 },
            citationCoverage: { state: 'available', previous: ofTen(citedNow), delta: 0 },
          },
          trend: pts,
        })) : [
          {
            queryClass: 'non-brand',
            summary: { queryCount: 2, answerCount: 4, mentionCoverage: { rate: 0.25, numerator: 1, denominator: 4 }, citationCoverage: { rate: 0.5, numerator: 1, denominator: 2, unchecked: 2 } },
            comparison: {
              state: 'available',
              previousRun: { id: 'run_prev', createdAt: '2026-12-05T12:00:00Z' },
              // 1.49 points: rounded once it is 1, by way of 1.5 it would read as 2.
              mentionCoverage: { state: 'available', previous: { numerator: 71, denominator: 268, rate: 0.2649 }, delta: -0.0149 },
              citationCoverage: { state: 'available', previous: { numerator: 1, denominator: 2, rate: 0.5 }, delta: 0 },
            },
            trend: pts,
          },
          {
            queryClass: 'branded',
            summary: { queryCount: 1, answerCount: 2, mentionCoverage: { rate: 1, numerator: 2, denominator: 2 }, citationCoverage: { rate: 0.5, numerator: 1, denominator: 2 } },
            comparison: { state: 'unavailable', reason: 'no-previous-run' },
            trend: pts.map(p => ({ ...p, mentionCoverage: { rate: 1, numerator: 2, denominator: 2 } })),
          },
        ],
      })
    }
    // An out-of-scope chart response cannot replace the project's latest check.
    if (path.endsWith('/visibility-report')) {
      return jsonResponse({
        selection: { queryClass: 'all', scope: { id: 'group:1', label: 'Group', kind: 'group', targetCount: 1 }, market: null, provider: null, model: null, location: { kind: 'all' }, availability: { state: 'available' } },
        populations: [
          {
            queryClass: 'non-brand',
            summary: { queryCount: 2, answerCount: 4, mentionCoverage: { numerator: 1, denominator: 4, rate: 0.25 }, citationCoverage: { numerator: 1, denominator: 2, rate: 0.5, unchecked: 2 } },
            comparison: { state: 'unavailable', reason: 'no-previous-run' },
            trend: [],
          },
          {
            queryClass: 'branded',
            summary: { queryCount: 1, answerCount: 2, mentionCoverage: { numerator: 2, denominator: 2, rate: 1 }, citationCoverage: { numerator: 1, denominator: 2, rate: 0.5 } },
            comparison: { state: 'unavailable', reason: 'no-previous-run' },
            trend: [],
          },
        ],
      })
    }
    if (path === '/api/v1/settings') return jsonResponse({ providers: [] })
    return jsonResponse({})
  })
  onTestFinished(restore)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => queryClient.clear())
  const router = createAppRouter(queryClient, { initialEntries: ['/'] })
  await router.load()
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={read.account ?? null} apiKey={read.apiKey}>
        <RouterProvider router={router} />
      </AccountProvider>
    </QueryClientProvider>,
  )
  const cards = () => [...document.querySelectorAll('a[data-card]')]
  const refetchRuns = () => act(async () => {
    await queryClient.refetchQueries({ queryKey: getApiV1RunsQueryKey({ client: heyClient, query: { kind: 'answer-visibility' } }) })
  })
  const refetchStatus = () => act(async () => {
    await queryClient.refetchQueries({ queryKey: getApiV1StatusQueryKey({ client: heyClient }) })
  })
  return {
    router,
    cards,
    refetchRuns,
    refetchStatus,
    scheduleWrites,
    searchReads,
    overviewReads: () => overviewReads,
    holdOverviewReads: () => { holding = true; heldProject = undefined },
    heldOverviewReads: () => held.length,
    releaseOverviewReads: () => { holding = false; held.splice(0).forEach(release => release()) },
  }
}

test('Overview Charts and Table views switch signals and query classes independently, show excluded-answer titles, and retry failed trend reads', async () => {
  const failing = new Set(['acme'])
  const { cards } = await renderOverviewOf({
    projects: [ACME],
    runs: () => [],
    withTrends: true,
    trendFailureProjects: failing,
    whatChanged: project => whatChanged(project),
  })

  const card = () => cards()[0]! as HTMLElement
  await waitFor(() => expect(card()?.textContent).toContain('25.0%'))
  expect(card().textContent).toContain('mentioned')

  // Failed trend read exposes a dedicated Retry button in the sparkline slot; recovering draws the SVG sparkline.
  const retryTrend = await screen.findByRole('button', { name: 'Retry trend for Acme Coatings' })
  failing.delete('acme')
  fireEvent.click(retryTrend)
  await waitFor(() => expect(card().querySelector('svg path')).toBeTruthy())
  expect(within(card()).getByText('1 pt')).toBeTruthy()
  const lineColor = () => card().querySelector('svg path[stroke]')?.getAttribute('stroke')
  expect(lineColor()).toBe('var(--you)')

  // Cited keeps excluded-answers details on hover title without mixing Mentioned counts, and its line is teal.
  fireEvent.click(screen.getByRole('radio', { name: 'Cited' }))
  expect(lineColor()).toBe('var(--cited)')
  expect(card().textContent).toContain('50.0%')
  expect(card().textContent).toContain('cited')
  expect(card().querySelector('[title*="2 of 4 answers had sources that could not be checked"]')).toBeTruthy()

  // Branded switches independently from non-brand.
  fireEvent.click(screen.getByRole('radio', { name: 'Mentioned' }))
  fireEvent.click(screen.getByRole('radio', { name: 'Branded' }))
  await waitFor(() => expect(card().textContent).toContain('100%'))
  expect(card().getAttribute('href')).toBe('/projects/acme?queryClass=branded')

  // Charts | Table switch toggles into the table view and persists preferences.
  fireEvent.click(screen.getByRole('radio', { name: 'Table' }))
  const table = await screen.findByRole('table')
  expect(within(table).getByRole('button', { name: 'Mentioned' })).toBeTruthy()
  expect(within(table).getByRole('button', { name: 'Cited' })).toBeTruthy()
  expect(within(table).getByText('100%')).toBeTruthy()
  expect(within(table).getByText('50.0%')).toBeTruthy()
  expect(JSON.parse(window.localStorage.getItem('canonry:overview') ?? '{}')).toMatchObject({
    view: 'table',
    metric: 'mentioned',
    queryClass: 'branded',
  })
})

test('a drop in the other query class stands on its own line with its own value', async () => {
  const { cards } = await renderOverviewOf({
    projects: [ACME, BETA],
    runs: () => [],
    withTrends: true,
    tenths: { acme: { 'non-brand': [5, 4, 5], branded: [6, 9, 9] }, beta: { 'non-brand': [3, 2, 7], branded: [6, 9, 9] } },
    whatChanged: project => whatChanged(project),
  })
  const card = (name: string) => cards().find(node => node.textContent!.includes(name))!
  // The first line is the picked class: half the answers, as before. The branded drop never reads as its change.
  await waitFor(() => expect(card('Acme Coatings').textContent).toContain('Branded 60.0% mentioned'))
  expect(card('Acme Coatings').textContent).toMatch(/50\.0%.*mentioned.*No change.*Branded 60\.0% mentioned.*30 pts/)
  expect(card('Acme Coatings').getAttribute('href')).toBe('/projects/acme?queryClass=branded')
  // A card whose own number fell says that, and nothing of the other class.
  expect(card('Beta Roofing').textContent).toMatch(/30\.0%.*40 pts/)
  expect(card('Beta Roofing').textContent).not.toContain('Branded')
})

test('each number of the Overview table sorts by its own column', async () => {
  await renderOverviewOf({
    projects: [ACME, BETA],
    runs: () => [],
    withTrends: true,
    tenths: { acme: { 'non-brand': [8, 1, 8], branded: [9, 9, 9] }, beta: { 'non-brand': [2, 6, 2], branded: [9, 9, 9] } },
    whatChanged: project => whatChanged(project),
  })
  fireEvent.click(await screen.findByRole('radio', { name: 'Table' }))
  const table = await screen.findByRole('table')
  await waitFor(() => expect(within(table).getByText('60.0%')).toBeTruthy())
  const names = () => [...table.querySelectorAll('tbody tr')].map(row => ['Acme Coatings', 'Beta Roofing'].find(name => row.textContent!.includes(name)))
  const sort = (name: string) => fireEvent.click(within(table).getByRole('button', { name }))
  const sorted = () => [...table.querySelectorAll('th[aria-sort]')].map(th => `${th.textContent} ${th.getAttribute('aria-sort')}`)

  sort('Cited')
  await waitFor(() => expect([names(), sorted()]).toEqual([['Beta Roofing', 'Acme Coatings'], ['Cited descending']]))
  sort('Cited')
  await waitFor(() => expect([names(), sorted()]).toEqual([['Acme Coatings', 'Beta Roofing'], ['Cited ascending']]))
  sort('Mentioned')
  await waitFor(() => expect([names(), sorted()]).toEqual([['Acme Coatings', 'Beta Roofing'], ['Mentioned descending']]))
})

test('Overview header StoppedUpdates warning line lists stopped projects and enables daily updates for writers while gating viewers and embeds', async () => {
  pinClockIn2026()
  const statusWith = (schedule: IntegrationScheduleState, row: object = {}) => ({
    projects: [
      {
        project: ACME.name,
        displayName: ACME.displayName,
        integrations: [
          {
            integration: 'ga',
            label: 'Google Analytics',
            runKind: 'ga-sync',
            sourceId: null,
            state: IntegrationStates.stale,
            schedule,
            lastSuccessAt: '2026-08-20T12:00:00.000Z',
            dataThrough: '2026-08-20',
            dataAgeDays: 19,
            consecutiveFailures: 0,
            latestError: null,
            ...row,
          },
        ],
      },
    ],
  })
  const stoppedStatus = statusWith(IntegrationScheduleStates.none)
  const visits = (syncedAt: string) => () => jsonResponse({
    totals: { sessions: 274 }, previousTotals: { sessions: 200 }, changePct: { sessions: 37 }, days: [], syncedAt,
  })

  let turnedOn = false
  const { scheduleWrites } = await renderOverviewOf({
    projects: [ACME],
    runs: () => [],
    // The first daily update is still to come, so nothing is late and the last one is as old as before.
    statusResponse: () => turnedOn ? statusWith(IntegrationScheduleStates.on, { overdueSince: null }) : stoppedStatus,
    visits: visits('2026-08-20T12:00:00.000Z'),
    whatChanged: project => whatChanged(project),
  })

  const warningTrigger = await screen.findByRole('button', { name: /Acme Coatings stopped updating/ })
  fireEvent.click(warningTrigger)
  expect(screen.getByText(/Google Analytics, last updated Aug 20/)).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Table' }))
  expect(await screen.findByText('Stopped Aug 20')).toBeTruthy()
  turnedOn = true
  fireEvent.click(screen.getByRole('button', { name: 'Turn on daily updates' }))

  await waitFor(() => expect(scheduleWrites).toEqual([
    {
      projectName: 'acme',
      body: {
        kind: SchedulableRunKinds['data-refresh'],
        preset: 'daily',
        timezone: expect.any(String),
        enabled: true,
      },
    },
  ]))
  expect(await screen.findByText('Updated Aug 20')).toBeTruthy()
  expect(screen.queryByRole('button', { name: /stopped updating/ })).toBeNull()

  // A schedule cannot mend a source that keeps failing.
  cleanup()
  await renderOverviewOf({
    projects: [ACME],
    runs: () => [],
    statusResponse: () => statusWith(IntegrationScheduleStates.none, { state: IntegrationStates.failing }),
    whatChanged: project => whatChanged(project),
  })
  fireEvent.click(await screen.findByRole('button', { name: /Acme Coatings stopped updating/ }))
  expect(screen.getByRole('link', { name: 'Open connections' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Turn on daily updates' })).toBeNull()

  // Viewer sees the warning and link to Activity, but no Turn on daily updates button.
  cleanup()
  await renderOverviewOf({
    projects: [ACME],
    account: { name: 'viewer', role: 'viewer' },
    runs: () => [],
    statusResponse: () => stoppedStatus,
    whatChanged: project => whatChanged(project),
  })
  fireEvent.click(await screen.findByRole('button', { name: /Acme Coatings stopped updating/ }))
  expect(screen.getByText(/Google Analytics, last updated Aug 20/)).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Turn on daily updates' })).toBeNull()

  // Someone switched these updates off, so there is nothing to fix and no line. The visits keep their change until they are old.
  for (const [lastSuccessAt, says] of [['2026-08-20T12:00:00.000Z', 'Paused since Aug 20'], [new Date(Date.now() - 3_600_000).toISOString(), '37.0%']] as const) {
    cleanup()
    await renderOverviewOf({
      projects: [ACME],
      runs: () => [],
      statusResponse: () => statusWith(IntegrationScheduleStates.off, { lastSuccessAt }),
      visits: visits(lastSuccessAt),
      whatChanged: project => whatChanged(project),
    })
    const row = (await screen.findByRole('link', { name: /Acme Coatings/ })).closest('tr')!
    expect(await within(row).findByText(says)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /stopped updating/ })).toBeNull()
  }

  // Embed suppresses StoppedUpdates altogether.
  cleanup()
  window.__CANONRY_CONFIG__ = { embed: { enabled: true } }
  await renderOverviewOf({
    projects: [ACME],
    runs: () => [],
    statusResponse: () => stoppedStatus,
    whatChanged: project => whatChanged(project),
  })
  await screen.findByRole('heading', { level: 1, name: 'Overview' })
  expect(screen.queryByRole('button', { name: /stopped updating/ })).toBeNull()
})

// Runs in progress come from the polled run list, so queuing or starting a
// run reads no overview. A finished sweep reads it once, and the page keeps
// the card value meanwhile rather than blanking to its skeleton.
test('runs in progress come from the run list, and only a finished sweep reads the overview again', async () => {
  const sweep = { id: 'run_live', projectId: ACME.id, kind: 'answer-visibility', trigger: 'manual', location: null, startedAt: '2026-09-09T00:00:00.000Z', error: null, createdAt: '2026-09-09T00:00:00.000Z' }
  let runs: unknown[] = []
  const { cards, refetchRuns, overviewReads, holdOverviewReads, heldOverviewReads, releaseOverviewReads } = await renderOverviewOf({
    runs: () => runs,
    whatChanged: project => whatChanged(project),
  })
  await waitFor(() => expect(cards()[0]?.textContent).toContain('25.0%'))
  const readsBefore = overviewReads()

  runs = [{ ...sweep, status: 'running', finishedAt: null }]
  await refetchRuns()
  await waitFor(() => expect(screen.getAllByRole('status').some(el => el.textContent?.includes('AI check running'))).toBe(true))
  expect(overviewReads()).toBe(readsBefore)

  runs = [{ ...sweep, status: 'completed', finishedAt: '2026-09-09T00:05:00.000Z' }]
  holdOverviewReads()
  await refetchRuns()
  await waitFor(() => expect(heldOverviewReads()).toBe(1))
  expect(cards()[0]?.textContent).toContain('25.0%')

  await act(async () => { releaseOverviewReads() })
  await waitFor(() => expect(overviewReads()).toBe(readsBefore + 1))

  // A lower-sorted location finishes in the same logical sweep. The first
  // completed id is unchanged, but the combined evidence is now different.
  runs.push({ ...sweep, id: 'run_a', location: 'West', status: 'completed', finishedAt: '2026-09-09T00:06:00.000Z' })
  await refetchRuns()
  await waitFor(() => expect(overviewReads()).toBe(readsBefore + 2))
})

// A project whose summary failed may still have AI checks, so no part of the page says it has none.
// Visits have their own read, and only a refusal for a missing connection reads as not connected.
test.each([
  { failure: 'failed', status: 500, body: { error: { code: 'INTERNAL_ERROR', message: 'Database is busy' } }, visits: 'Could not load', card: 'Visits could not load' },
  { failure: 'wrong-project', status: 200, body: { totals: { sessions: null }, previousTotals: { sessions: null }, changePct: { sessions: null }, days: [], syncedAt: null }, visits: 'Not synced yet', card: 'Visits are not synced yet' },
])('a project with a $failure summary says it could not load, never that it has no AI checks', async ({ failure, status, body, visits, card }) => {
  let answer = () => jsonResponse(body, status)
  const { cards } = await renderOverviewOf({
    projects: [ACME, BETA],
    statusResponse: () => ({ projects: [ACME, BETA].map(project => ({ project: project.name, displayName: project.displayName, integrations: [{
      integration: 'ga', label: 'Google Analytics', runKind: 'ga-sync', sourceId: null, state: IntegrationStates.ok, schedule: IntegrationScheduleStates.on,
      lastSuccessAt: null, dataThrough: null, dataAgeDays: null, consecutiveFailures: 0, latestError: null,
    }] })) }),
    visits: project => project.id === ACME.id ? answer() : NO_ANALYTICS(),
    runs: () => [],
    whatChanged: project => project.id === ACME.id && failure === 'failed' ? null : whatChanged(project),
    responseProject: project => project.id === ACME.id && failure === 'wrong-project' ? BETA : project,
  })

  await waitFor(() => {
    const acme = cards().find(c => c.textContent?.includes('Acme Coatings'))
    const beta = cards().find(c => c.textContent?.includes('Beta Roofing'))
    expect(acme?.textContent).toContain('Could not load')
    expect(beta?.textContent).toContain('25.0%')
  })
  const acmeCard = cards().find(c => c.textContent?.includes('Acme Coatings'))!
  expect(acmeCard.textContent).not.toMatch(/Not measured|Not checked/)
  expect(acmeCard.getAttribute('href')).toBe('/projects/acme')
  expect(screen.getByText('2 projects, 1 with AI checks, 1 could not load')).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Visits only' })).toBeNull()

  const cardOf = (project: ProjectDto) => cards().find(c => c.textContent?.includes(project.displayName!))!
  fireEvent.click(screen.getByRole('radio', { name: 'Visits' }))
  await waitFor(() => expect(cardOf(ACME).textContent).toContain(card))
  await waitFor(() => expect(cardOf(BETA).textContent).toContain('Visits are not connected'))
  // Only Beta lacks the connection, so only Beta is offered it.
  expect(screen.getAllByRole('link', { name: /^Connect / }).map(link => link.getAttribute('aria-label'))).toEqual(['Connect Google Analytics for Beta Roofing'])
  const retries = () => screen.queryAllByRole('button', { name: /^Retry visits/ }).map(button => button.getAttribute('aria-label'))
  expect(retries()).toEqual(failure === 'failed' ? ['Retry visits for Acme Coatings'] : [])

  fireEvent.click(screen.getByRole('radio', { name: 'Table' }))
  const row = screen.getByRole('link', { name: /Acme Coatings/ }).closest('tr')!
  // Mentioned, Cited and Latest check all come from the summary.
  expect(within(row).getAllByText('Could not load')).toHaveLength(failure === 'failed' ? 4 : 3)
  expect(within(row).getAllByText(visits).length).toBeGreaterThan(0)
  expect(within(row).queryByText(/^(Not checked yet|Not connected)$/)).toBeNull()
  expect(within(screen.getByRole('link', { name: 'Beta Roofing' }).closest('tr')!).getByText('Not connected')).toBeTruthy()
  expect(retries()).toEqual(failure === 'failed' ? ['Retry visits for Acme Coatings'] : [])
  if (failure !== 'failed') return

  answer = () => jsonResponse({ totals: { sessions: 512 }, previousTotals: { sessions: 500 }, changePct: { sessions: 2.4 }, days: [], syncedAt: new Date().toISOString() })
  fireEvent.click(screen.getByRole('button', { name: 'Retry visits for Acme Coatings' }))
  expect(await within(row).findByText('512')).toBeTruthy()
  expect(retries()).toEqual([])
})

// Connecting changes the project, so the way to its setup shows only to people who may do that.
test.each([
  { reader: 'someone who can change it', offered: '/projects/beta/settings#analytics' },
  { reader: 'a viewer', account: { name: 'Vera', role: 'viewer' } as const, offered: null },
  { reader: 'the public demo', config: { demo: { enabled: true, readOnly: true, sampleData: true } }, offered: null },
])('a project without Google Analytics says so to $reader, with the way to its setup: $offered', async ({ account, config, offered }) => {
  window.__CANONRY_CONFIG__ = config
  const { cards } = await renderOverviewOf({ projects: [BETA], account, visits: NO_ANALYTICS, runs: () => [], whatChanged: project => whatChanged(project) })
  const setup = () => screen.queryByRole('link', { name: 'Connect Google Analytics for Beta Roofing' })

  fireEvent.click(await screen.findByRole('radio', { name: 'Visits' }))
  await waitFor(() => expect(cards()[0]?.textContent).toContain('Visits are not connected'))
  expect(setup()?.getAttribute('href') ?? null).toBe(offered)
  // The card is a link itself, and a link cannot hold another one.
  expect(setup()?.closest('[data-card]') ?? null).toBeNull()

  fireEvent.click(screen.getByRole('radio', { name: 'Table' }))
  const row = within(screen.getByRole('link', { name: 'Beta Roofing' }).closest('tr')!)
  expect(row.getByText('Not connected')).toBeTruthy()
  expect(row.queryByRole('link', { name: /^Connect / })?.getAttribute('href') ?? null).toBe(offered)
})

test('Biggest gain first starts with the largest gain in visits, also where it reads as the number before', async () => {
  const visits = (before: number, now: number) => jsonResponse({
    totals: { sessions: now }, previousTotals: { sessions: before }, changePct: { sessions: (now / before - 1) * 100 }, days: [], syncedAt: new Date().toISOString(),
  })
  window.localStorage.setItem('canonry:overview', JSON.stringify({ metric: 'visits', order: 'biggest-gain' }))
  const { cards } = await renderOverviewOf({
    projects: [ACME, BETA],
    visits: project => project.id === ACME.id ? visits(1000, 1500) : visits(100, 1500),
    runs: () => [],
    whatChanged: project => whatChanged(project),
  })
  await waitFor(() => expect(cards().map(card => card.textContent)).toEqual([expect.stringMatching(/Beta Roofing.*Was 100/), expect.stringMatching(/Acme Coatings.*Up50/)]))
})

// The server refuses both to an embed, so its Overview offers neither, whatever was last picked in this browser.
test('a client embed has no visits and no impressions, also for a project without AI checks', async () => {
  window.__CANONRY_CONFIG__ = { embed: { enabled: true } }
  window.localStorage.setItem('canonry:overview', JSON.stringify({ metric: 'visits' }))
  const visits = vi.fn(NO_ANALYTICS)
  const { cards, searchReads } = await renderOverviewOf({
    projects: [ACME, BETA],
    visits,
    runs: () => [],
    whatChanged: project => project.id === ACME.id ? whatChanged(project)
      : { ...whatChanged(project), latestCheck: null, comparison: { state: 'unavailable', reason: 'not-measured' } },
  })
  await waitFor(() => expect(cards().map(card => card.textContent)).toEqual([expect.stringContaining('25.0%'), expect.stringContaining('Not checkedNot measured')]))
  expect(cards()[1]!.getAttribute('href')).toBe('/projects/beta')
  expect(screen.getAllByRole('radio').map(radio => radio.textContent)).toEqual(['Charts', 'Table', 'Mentioned', 'Cited', 'Non-brand', 'Branded'])

  fireEvent.click(screen.getByRole('radio', { name: 'Table' }))
  const table = await screen.findByRole('table')
  expect([...table.querySelectorAll('th')].map(th => th.textContent)).toEqual(['Project', 'Mentioned', 'Cited', 'Latest check', 'Open'])
  expect([...table.querySelectorAll('tbody tr')].map(row => row.querySelectorAll('td').length)).toEqual([5, 5])
  expect(document.body.textContent).not.toMatch(/visits|impressions/i)
  expect(visits).not.toHaveBeenCalled()
  expect(searchReads).toEqual([])
})

test('Impressions shows how often Google showed each site, with its clicks and the last day Google has, the biggest drop first', async () => {
  pinClockIn2026()
  const { cards, searchReads } = await renderOverviewOf({
    projects: [ACME, BETA],
    statusResponse: () => ({ projects: [ACME, BETA].map(project => ({ project: project.name, displayName: project.displayName, integrations: [searchConsole()] })) }),
    searches: project => project.id === ACME.id
      ? searchDays([['2026-11-18', 900, 20], ['2026-12-10', 700, 22]], { impressions: 2000, clicks: 40 })
      : searchDays([['2026-12-16', 12_000, 1]], { impressions: 10_000, clicks: 1 }),
    runs: () => [],
    whatChanged: project => whatChanged(project),
  })
  const names = () => cards().map(card => ['Acme Coatings', 'Beta Roofing'].find(name => card.textContent!.includes(name)))
  // Nothing on the other cards needs this read.
  await waitFor(() => expect(cards().map(card => card.textContent)).toEqual([expect.stringContaining('25.0%'), expect.stringContaining('25.0%')]))
  expect(searchReads).toEqual([])
  fireEvent.click(screen.getByRole('radio', { name: 'Impressions' }))

  await waitFor(() => expect(names()).toEqual(['Acme Coatings', 'Beta Roofing']))
  await waitFor(() => expect(cards()[0]!.textContent).toMatch(/30 days to Dec 17.*1\.6K.*impressions.*Down.*20\.0%.*42 clicks.*Up.*5\.0%/))
  // Impressions rose here while clicks did not, and one click is not "1 clicks".
  expect(cards()[1]!.textContent).toMatch(/30 days to Dec 17.*12\.0K.*impressions.*Up.*20\.0%.*1 click(?!s).*No change/)
  expect(within(cards()[0] as HTMLElement).getByTitle('1,600 times shown in Google Search')).toBeTruthy()
  // Search Console leaves out the days without a search. The line has all 30 days, those as zeros.
  expect(cards().map(card => card.querySelector('path[stroke]')!.getAttribute('d')!.match(/[ML]/g)!.length)).toEqual([30, 30])
  expect(screen.queryByRole('radiogroup', { name: 'Query type' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Biggest drop first' }))
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Biggest gain first' }))
  await waitFor(() => expect(names()).toEqual(['Beta Roofing', 'Acme Coatings']))
})

// Beta has no Google Analytics either. Impressions never stand in for visits.
test.each([
  { state: 'is not connected', status: null, says: 'Search Console is not connected', offered: '/projects/beta/settings#search-console' },
  { state: 'is not connected, and whose own key cannot sign in for it,', apiKey: { id: 'key', projectId: BETA.id, scopes: ['*'], readOnly: false }, status: null, says: 'Search Console is not connected' },
  { state: 'was never read', status: { state: IntegrationStates['never-synced'], lastSuccessAt: null, dataThrough: null }, says: 'Impressions are not synced yet' },
  { state: 'cannot be read', status: {}, answer: () => jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Database is busy' } }, 500), says: 'Impressions could not load' },
  // As after another property was picked: the last sync was of the one before.
  { state: 'was read but has no days', status: {}, says: /^Beta RoofingNo Search Console data$/ },
  { state: 'has only its first month', status: {}, answer: () => searchDays([['2026-12-17', 300, 6]], { impressions: 200, clicks: 3 }, { basis: 'split-window' }), says: /30 days to Dec 17300.*impressions6 clicks$/ },
  { state: 'had its last search in October', status: {}, answer: () => searchDays([['2026-10-06', 36_000, 900]], { impressions: 30_000, clicks: 800 }, { ago: 75, ai: Array<number>(30).fill(100), aiBefore: 1500 }), says: /30 days to Oct 636\.0K.*impressions3\.0K in Google AI900 clicksNo newer data$/ },
  { state: 'stopped updating', status: { state: IntegrationStates.failing, lastSuccessAt: '2026-12-19T06:00:00.000Z' }, answer: () => searchDays([['2026-12-17', 300, 6]], { impressions: 200, clicks: 3 }, { ai: Array<number>(30).fill(1), aiBefore: 10 }), says: /30 days to Dec 17300.*impressions30 in Google AI6 clicksStopped Dec 19$/ },
  { state: 'may be connected, which the public demo cannot say', config: { demo: { enabled: true, readOnly: true, sampleData: true } }, says: 'No Search Console data' },
])('a project whose Search Console $state says so', async ({ apiKey, status, answer, config, says, offered }) => {
  pinClockIn2026()
  window.__CANONRY_CONFIG__ = config
  const { cards, searchReads } = await renderOverviewOf({
    projects: [BETA],
    apiKey,
    statusResponse: () => ({ projects: [{ project: BETA.name, displayName: BETA.displayName, integrations: status ? [searchConsole(status)] : [] }] }),
    visits: NO_ANALYTICS,
    searches: answer,
    runs: () => [],
    whatChanged: project => whatChanged(project),
  })
  const card = () => cards()[0]!.textContent
  fireEvent.click(await screen.findByRole('radio', { name: 'Impressions' }))
  await waitFor(() => expect(card()).toMatch(says))
  expect(screen.queryByRole('link', { name: 'Connect Search Console for Beta Roofing' })?.getAttribute('href')).toBe(offered)
  // Nothing is asked of a source that is known to be missing.
  expect(searchReads).toEqual(status === null ? [] : ['beta'])

  fireEvent.click(screen.getByRole('radio', { name: 'Visits' }))
  await waitFor(() => expect(card()).toContain('Visits are not connected'))
})

// Google's count of impressions already includes them, so they are named as a part of it and never added.
test.each([
  { state: 'rose', options: { ai: [...Array<number>(29).fill(10), 110], aiBefore: 200 }, card: /1\.6K.*impressions.*Down.*20\.0%400 in Google AIUp100%42 clicks/, cell: /1\.6K.*Down.*20\.0%400 in Google AIUp100%$/, title: '400 of the 1,600 impressions were in AI Overviews or AI Mode', compared: '200 in the 30 days before', drawn: 30 },
  { state: 'are none', options: { ai: Array<number>(30).fill(0), aiBefore: 0 }, card: /20\.0%0 in Google AI42 clicks/, cell: /20\.0%0 in Google AI$/, title: '0 of the 1,600 impressions were in AI Overviews or AI Mode' },
  { state: 'are a single one', options: { ai: [...Array<number>(29).fill(0), 1] }, card: /20\.0%1 in Google AI42 clicks/, cell: /20\.0%1 in Google AI$/, title: '1 of the 1,600 impressions was in AI Overviews or AI Mode', drawn: 30 },
  // Google takes up to three days to publish one, so only an older end is worth a word, and the change says how many days it compares.
  { state: 'are three days behind', options: { ai: Array<number>(27).fill(10), aiAgo: 6, aiBefore: 200 }, card: /20\.0%270 in Google AIUp35\.0%42 clicks/, cell: /20\.0%270 in Google AIUp35\.0%$/, title: '270 of the 1,600 impressions were in AI Overviews or AI Mode', compared: '200 in the 27 days before', drawn: 27 },
  { state: 'ended earlier', options: { ai: Array<number>(26).fill(10), aiAgo: 7, aiBefore: 100 }, card: /20\.0%260 in Google AI to Dec 1342 clicks/, cell: /20\.0%260 in Google AI to Dec 13$/, title: '260 of the 1,600 impressions were in AI Overviews or AI Mode', drawn: 26 },
  { state: 'cover only the last week', options: { ai: Array<number>(7).fill(10), aiBefore: 35 }, card: /20\.0%70 in Google AI42 clicks/, cell: /20\.0%70 in Google AI$/, title: '70 of the 1,600 impressions were in AI Overviews or AI Mode', drawn: 7 },
  // One day has no trend to draw.
  { state: 'cover a single day', options: { ai: [12] }, card: /20\.0%12 in Google AI42 clicks/, cell: /20\.0%12 in Google AI$/, title: '12 of the 1,600 impressions were in AI Overviews or AI Mode' },
  // Not asked for yet is not a zero.
  { state: 'were never read', options: { ai: null }, card: /20\.0%42 clicks/, cell: /1\.6K.*20\.0%$/ },
  { state: 'come from a server that cannot say', options: {}, card: /20\.0%42 clicks/, cell: /1\.6K.*20\.0%$/ },
])('impressions in Google AI that $state show as a part of the impressions', async ({ options, card, cell, title, compared, drawn }) => {
  pinClockIn2026()
  const { cards } = await renderOverviewOf({
    projects: [ACME],
    statusResponse: () => ({ projects: [{ project: ACME.name, displayName: ACME.displayName, integrations: [searchConsole()] }] }),
    searches: () => searchDays([['2026-11-18', 900, 20], ['2026-12-10', 700, 22]], { impressions: 2000, clicks: 40 }, options),
    runs: () => [],
    whatChanged: project => whatChanged(project),
  })
  fireEvent.click(await screen.findByRole('radio', { name: 'Impressions' }))
  await waitFor(() => expect(cards()[0]!.textContent).toMatch(card))
  expect(screen.queryByTitle(/AI Overviews/)?.title).toBe(title)
  expect(screen.queryAllByTitle(/days before$/).map(change => change.title)).toEqual(['2.0K in the 30 days before', ...(compared ? [compared] : []), '40 in the 30 days before'])
  // Its line is apart from the card's: on that scale a small part would look flat.
  const points = [...cards()[0]!.querySelectorAll('path[stroke]')].map(path => path.getAttribute('d')!.match(/[ML]/g)!.length)
  expect(points).toEqual([...(drawn ? [drawn] : []), 30])

  fireEvent.click(screen.getByRole('radio', { name: 'Table' }))
  await waitFor(() => expect(screen.getByTitle(/times shown in Google Search and 42 clicks/).textContent).toMatch(cell))
  expect(screen.queryByTitle(/AI Overviews/)?.title).toBe(title)
})

// Beta has no AI checks and no Google Analytics, so Search Console is all there is to open.
test('the table has a column for impressions while a project has Search Console', async () => {
  pinClockIn2026()
  window.localStorage.setItem('canonry:overview', JSON.stringify({ metric: 'impressions' }))
  const visits = vi.fn(NO_ANALYTICS)
  let connected = [searchConsole()]
  let down = true
  const { cards, refetchStatus } = await renderOverviewOf({
    projects: [ACME, BETA],
    statusResponse: () => ({ projects: [ACME, BETA].map(project => ({
      project: project.name, displayName: project.displayName, integrations: [searchConsole({ integration: 'ga' }), ...(project.id === BETA.id ? connected : [])],
    })) }),
    searches: () => down ? jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Database is busy' } }, 500) : searchDays([['2026-12-17', 1234, 56]], { impressions: 1000, clicks: 50 }),
    visits,
    runs: () => [],
    whatChanged: project => project.id === ACME.id ? whatChanged(project)
      : { ...whatChanged(project), latestCheck: null, comparison: { state: 'unavailable', reason: 'not-measured' } },
  })
  await waitFor(() => expect(cards().map(card => card.textContent)).toEqual([expect.stringContaining('Impressions could not load'), expect.stringContaining('Search Console is not connected')]))
  expect(cards()[0]!.getAttribute('href')).toBe('/projects/beta/search-console')
  expect(visits).not.toHaveBeenCalled()

  fireEvent.click(screen.getByRole('radio', { name: 'Table' }))
  const row = (project: ProjectDto) => within(screen.getByRole('link', { name: project.displayName! }).closest('tr')!)
  await waitFor(() => expect(row(BETA).getByText('Not connected')).toBeTruthy())
  down = false
  fireEvent.click(row(BETA).getByRole('button', { name: 'Retry impressions for Beta Roofing' }))
  expect((await row(BETA).findByTitle('1,234 times shown in Google Search and 56 clicks, 30 days to Dec 17')).textContent).toMatch(/1\.2K.*Up.*23\.4%/)
  expect(row(BETA).getByRole('link', { name: 'Beta Roofing' }).getAttribute('href')).toBe('/projects/beta/search-console')
  expect(row(ACME).getByRole('link', { name: 'Connect Search Console for Acme Coatings' }).textContent).toBe('Connect')
  expect(screen.getByRole('cell', { name: 'No AI checks' }).getAttribute('colspan')).toBe(String(screen.getAllByRole('columnheader').length))
  const names = () => [...document.querySelectorAll('tbody a[title]')].map(link => link.textContent)
  expect(names()).toEqual(['Acme Coatings', 'Beta Roofing'])
  fireEvent.click(screen.getByRole('button', { name: 'Impressions, 30 days' }))
  await waitFor(() => expect(names()).toEqual(['Beta Roofing', 'Acme Coatings']))

  // Once it is disconnected its numbers go too, and the table orders by one it has.
  connected = []
  await refetchStatus()
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Impressions, 30 days' })).toBeNull())
  expect(screen.getByRole('columnheader', { name: 'Mentioned' }).getAttribute('aria-sort')).toBe('descending')
  expect(names()).toEqual(['Acme Coatings', 'Beta Roofing'])
  fireEvent.click(screen.getByRole('radio', { name: 'Charts' }))
  expect(cards().map(card => card.textContent)).toEqual(['Acme CoatingsSearch Console is not connected', 'Beta RoofingSearch Console is not connected'])
  expect(document.querySelector('[data-card] path')).toBeNull()
})

test('an initial pending summary cannot turn missing evidence into unmeasured metrics', async () => {
  const { cards, heldOverviewReads, releaseOverviewReads } = await renderOverviewOf({
    projects: [ACME, BETA], holdProject: BETA.id, runs: () => [],
    whatChanged: project => project.id === BETA.id ? null : whatChanged(project),
  })
  await waitFor(() => expect(heldOverviewReads()).toBe(1))
  // A slow sibling renders a busy skeleton while the completed sibling shows real coverage.
  await waitFor(() => expect(cards()).toHaveLength(2))
  const acmeCard = cards().find(c => c.textContent?.includes('Acme Coatings'))!
  const betaCard = cards().find(c => c.textContent?.includes('Beta Roofing'))!
  expect(acmeCard.textContent).toContain('25.0%')
  expect(betaCard.querySelector('[aria-busy="true"]')).toBeTruthy()
  expect(screen.queryByText('Not measured')).toBeNull()
  fireEvent.click(screen.getByRole('radio', { name: 'Table' }))
  const betaRow = screen.getByRole('link', { name: /Beta Roofing/ }).closest('tr')!
  expect(betaRow.querySelectorAll('[aria-busy="true"]')).toHaveLength(3)
  expect(within(betaRow).queryByText('Not checked yet')).toBeNull()

  await act(async () => { releaseOverviewReads() })
  await waitFor(() => expect(within(betaRow).getAllByText('Could not load')).toHaveLength(3))
  expect(betaRow.textContent).not.toMatch(/Not measured|Not checked yet/)
})

// The run list covers only the last 30 days, and Overview reads each project's
// summary. An embed card displays the project's latest check date cleanly.
test.each([
  {
    when: 'it ran recently',
    latestCheck: { runIds: ['run_recent'], createdAt: '2026-09-08T12:00:00.000Z' },
    expectedDate: 'Sep 8',
  },
  {
    when: 'its latest check is older',
    latestCheck: { runIds: ['run_old'], createdAt: '2026-07-02T12:00:00.000Z' },
    expectedDate: 'Jul 2',
  },
  {
    when: 'it has no check yet',
    latestCheck: null,
    expectedDate: 'Not checked',
  },
])('an embed card says when the project ran: $when', async ({ latestCheck, expectedDate }) => {
  pinClockIn2026()
  window.__CANONRY_CONFIG__ = { embed: { enabled: true } }
  const { cards } = await renderOverviewOf({
    runs: () => [],
    whatChanged: project => ({
      ...whatChanged(project),
      latestCheck,
      ...(latestCheck ? {} : { comparison: { state: 'unavailable' as const, reason: 'not-measured' as const } }),
    }),
  })

  await waitFor(() => expect(cards()[0]?.textContent).toContain(expectedDate))
  expect(screen.queryByRole('link', { name: 'Add project' })).toBeNull()
})

// The failure keeps the destination's one name, the sidebar link's.
test('when the project list cannot load, the page is named Overview and offers a retry', async () => {
  const { projectReads } = await renderUnavailableOverview()

  expect(await screen.findByRole('heading', { level: 1, name: 'Overview', exact: true })).toBeTruthy()
  const failed = await screen.findByRole('alert')
  expect(within(failed).getByText('Could not load your projects.')).toBeTruthy()
  expect(within(failed).getByRole('button', { name: 'Try again' })).toBeTruthy()
  // Signing in is no way out: a session that ended opens the sign-in by itself.
  expect(within(failed).queryByText(/sign in/i)).toBeNull()
  const sidebar = screen.getByRole('complementary', { name: 'Primary navigation' })
  expect(within(sidebar).getByRole('link', { name: 'Overview', exact: true }).getAttribute('href')).toBe('/')
  expect(within(sidebar).queryByRole('link', { name: 'Setup' })).toBeNull()
  const retry = await within(sidebar).findByRole('button', { name: 'Retry' })
  const before = projectReads()
  fireEvent.click(retry)
  await waitFor(() => expect(projectReads()).toBeGreaterThan(before))
})

// A failed read retries through `pending`. The shell used to swap the page for
// its skeleton then, and the page's remount retried at once: thousands of
// reads a second, with the failure never on screen.
test('a failed retry settles without a remount loop or loss of focus', async () => {
  const { queryClient, projectReads, holdReads, releaseReads } = await renderUnavailableOverview()
  const retry = await screen.findByRole('button', { name: 'Try again' })
  await waitFor(() => expect(queryClient.getQueryState(projectsKey)?.fetchStatus).toBe('idle'))
  const readsBefore = projectReads()

  holdReads()
  retry.focus()
  fireEvent.click(retry)
  await waitFor(() => expect(projectReads()).toBeGreaterThan(readsBefore))
  // The query drops its error while the retry is in flight.
  expect(queryClient.getQueryState(projectsKey)?.status).toBe('pending')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(screen.getByRole('alert').textContent).toContain('Could not load your projects.')
  expect(document.activeElement).toBe(retry)

  releaseReads()
  await waitFor(() => expect(queryClient.getQueryState(projectsKey)).toMatchObject({ status: 'error', fetchStatus: 'idle' }))
  // A remount immediately retries the failed list. Flush the query notification
  // and require the same control to survive the pending -> error transition.
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
  expect(projectReads()).toBeLessThan(10)
  expect(screen.getByRole('alert').textContent).toContain('Could not load your projects.')
  expect(document.activeElement).toBe(retry)
})
