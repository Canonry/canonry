import { afterEach, beforeAll, expect, onTestFinished, test } from 'vitest'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { projectDtoSchema, projectOverviewDtoSchema, whatChangedProjectItems, type ProjectDto, type ProjectOverviewWhatChangedDto } from '@canonry/canonry-contracts'

import { AccountProvider } from '../src/contexts/account-context.js'
import { createAppRouter } from '../src/router/router.js'
import { preloadAllLazyRoutes } from '../src/router/routes.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

beforeAll(async () => {
  await preloadAllLazyRoutes()
}, 60_000)

afterEach(cleanup)

/**
 * The project page with a dashboard-only credential (#1556).
 *
 * A `dashboard.read` key can read the project, its overview and the runs
 * projection — but NOT the raw runs list, the query/timeline/run-detail
 * evidence reads, the measurement plan (full.read) or the measurement setup
 * (analytics.read). The page must still render the expected project and
 * metrics from the reads it is allowed, instead of blanking on the first
 * 403. Both portfolios are covered: Simple (no plan) and Advanced (an
 * active schema-v2 plan on the server — which the page cannot see through
 * a dashboard key, so it renders the legacy overview surface over the
 * advanced-mode overview DTO; the Advanced measurement surface stays
 * analytics-gated by design, see the package README).
 *
 * The mocked fetch answers each read the way the real server answers a
 * dashboard-only key: 200 for the allowed reads, 403 for the rest.
 */

const ACME = projectDtoSchema.parse({ id: 'proj_acme', name: 'acme', displayName: 'Acme Coatings', canonicalDomain: 'acme.example', country: 'US', language: 'en' })
const NORTHSTAR = projectDtoSchema.parse({ id: 'proj_northstar', name: 'northstar', displayName: 'Northstar', canonicalDomain: 'northstar.example', country: 'US', language: 'en' })

/** Two projection rows: one completed sweep, one still running. */
function projectionRows(project: ProjectDto) {
  return [
    { id: 'run_completed', projectId: project.id, kind: 'answer-visibility', status: 'completed', trigger: 'manual', location: null, createdAt: '2026-01-01T00:00:00.000Z', startedAt: '2026-01-01T00:00:00.000Z', finishedAt: '2026-01-01T00:01:00.000Z', error: null },
    { id: 'run_running', projectId: project.id, kind: 'answer-visibility', status: 'running', trigger: 'scheduled', location: null, createdAt: '2026-01-02T00:00:00.000Z', startedAt: '2026-01-02T00:00:00.000Z', finishedAt: null, error: null },
  ]
}

/** The server's `whatChanged` for a checked project, in the given mode. */
function whatChanged(project: ProjectDto, mode: 'simple' | 'advanced'): ProjectOverviewWhatChangedDto {
  const signal = (queryCount: number) => ({ queryCount, queries: [], truncated: false })
  return {
    mode,
    latestCheck: { runIds: ['run_completed'], createdAt: '2026-01-01T00:00:00.000Z' },
    comparison: { state: 'available', previousRunIds: ['run_previous'] },
    lostMentions: signal(0),
    lostCitations: signal(0),
    gainedMentions: signal(0),
    gainedCitations: signal(0),
    activeRuns: { count: 1, runIds: ['run_running'] },
    items: whatChangedProjectItems(project, { lostMentionQueries: 0, gainedMentionQueries: 0, lostCitationQueries: 0, gainedCitationQueries: 0, activeRuns: 1 }),
  }
}

/** A project overview, valid against the server's own schema. */
function overviewOf(project: ProjectDto, mode: 'simple' | 'advanced') {
  const score = { label: 'Strong', value: '75%', delta: '', tone: 'positive', description: '', trend: [] }
  const mentionShareBase = { projectMentionSnapshots: 3, competitorMentionSnapshots: 0, combinedMentionSnapshots: 3, perCompetitor: [], ranking: [], snapshotsWithAnswerText: 3, snapshotsTotal: 4, score: null }
  const movement = { gained: 0, lost: 0, tone: 'neutral', hasPreviousRun: true }
  return projectOverviewDtoSchema.parse({
    project, latestRun: { totalRuns: 2, run: null }, health: null, topInsights: [],
    queryCounts: { totalQueries: 4, citedQueries: 2, notCitedQueries: 2, citedRate: 0.5, citationNotMeasuredQueries: 0, mentionedQueries: 3, notMentionedQueries: 1, mentionRate: 0.75 },
    providers: [], transitions: { since: null, gained: 0, lost: 0, emerging: 0 },
    scores: {
      mention: score, visibility: score,
      mentionShare: { ...score, scope: 'non-brand', breakdown: mentionShareBase, branded: mentionShareBase },
      gapQueries: score, mentionGaps: score, indexCoverage: score, competitorPressure: score, runStatus: score,
    },
    movementSummary: movement, citationMovement: movement, mentionMovement: movement,
    movementComparison: { hasPreviousRun: true, comparable: true, querySetChanged: false, previousRunAt: '2025-12-31T00:00:00.000Z', currentQueryCount: 4, previousQueryCount: 4, comparableQueryCount: 4, addedQueryCount: 0, removedQueryCount: 0, addedQueries: [], removedQueries: [] },
    competitors: [], providerScores: [], attentionItems: [], whatChanged: whatChanged(project, mode),
    runHistory: [], suggestedQueries: { rows: [], totalCandidates: 0, skippedAlreadyTracked: 0 }, dateRangeLabel: 'All time', contextLabel: 'US / EN',
  })
}

function forbidden() {
  return jsonResponse({ error: { code: 'FORBIDDEN', message: 'This action requires the "full.read" capability.' } }, 403)
}

/**
 * Opens the project page the way a dashboard-only key holder loads it: no
 * injected dashboard fixture, so every read goes through the mocked fetch.
 * Counts the runs reads so the test can prove which endpoint served them.
 */
async function renderProjectPageOf(project: ProjectDto, mode: 'simple' | 'advanced') {
  let projectionReads = 0
  let rawRunsReads = 0
  let overviewReads = 0
  const restore = mockFetch((url) => {
    const path = pathOf(url)
    if (path === `/api/v1/projects/${project.name}`) return jsonResponse(project)
    // The page resolves the project name from the projects list when there
    // is no DashboardProvider fixture (ProjectPage.tsx): the list is
    // dashboard-readable, so a dashboard-only key gets it (200). Without
    // this answer the list query errors and the page renders
    // "Could not load this project" before any project read happens.
    if (path === '/api/v1/projects') return jsonResponse([project])
    // Public health read the shell makes on mount.
    if (path === '/health') return jsonResponse({ version: 'test', databaseUrlConfigured: true })
    // Settings is not dashboard-readable; a dashboard-only key is refused.
    if (path === '/api/v1/settings') return forbidden()
    if (path === `/api/v1/projects/${project.name}/overview`) {
      overviewReads += 1
      return jsonResponse(overviewOf(project, mode))
    }
    if (path.startsWith(`/api/v1/projects/${project.name}/runs/dashboard`)) {
      projectionReads += 1
      return jsonResponse(projectionRows(project))
    }
    if (new RegExp(`^/api/v1/projects/${project.name}/runs(\\?|$)`).test(path)) {
      rawRunsReads += 1
      return forbidden()
    }
    // A dashboard-only key is refused these reads: the plan (full.read),
    // the setup (analytics.read), and the Simple evidence reads
    // (queries, timeline, run detail — all full.read).
    if (path === `/api/v1/projects/${project.name}/measurement-plan`) return forbidden()
    if (path === `/api/v1/projects/${project.name}/measurement-setup`) return forbidden()
    if (path === `/api/v1/projects/${project.name}/queries`) return forbidden()
    if (path === `/api/v1/projects/${project.name}/timeline`) return forbidden()
    if (/^\/api\/v1\/runs\//.test(path)) return forbidden()
    return jsonResponse({}, 404)
  })
  onTestFinished(restore)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: [`/projects/${project.name}`] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={null}>
        <RouterProvider router={router} />
      </AccountProvider>
    </QueryClientProvider>,
  )
  return {
    page,
    counts: () => ({ projectionReads, rawRunsReads, overviewReads }),
  }
}

test('a Simple project page renders its project, metrics and recent runs with a dashboard-only credential', async () => {
  const { page, counts } = await renderProjectPageOf(ACME, 'simple')

  // The project itself renders.
  expect((await page.findAllByText('Acme Coatings')).length).toBeGreaterThanOrEqual(1)
  // The overview's metrics render: the evidence section counts the
  // overview's measured queries.
  await waitFor(() => expect(page.getByText('4 measured queries')).toBeTruthy())
  // The recent runs render from the projection rows.
  const pastChecks = await page.findByRole('heading', { name: 'Past checks' })
  const section = within(pastChecks.closest('section')!)
  expect(section.getByText('2 recent')).toBeTruthy()
  expect(section.getByText('Manual')).toBeTruthy()
  expect(section.getByText('Scheduled')).toBeTruthy()
  expect(section.getByText('completed')).toBeTruthy()
  expect(section.getByText('running')).toBeTruthy()
  // The page read the overview and the projection — and never the raw list,
  // whose 403 used to blank the whole page.
  expect(counts().overviewReads).toBeGreaterThanOrEqual(1)
  expect(counts().projectionReads).toBeGreaterThanOrEqual(1)
  expect(counts().rawRunsReads).toBe(0)
  expect(screen.queryByText(/something went wrong/i)).toBeNull()
})

test('an Advanced project page renders its project, metrics and recent runs with a dashboard-only credential', async () => {
  const { page, counts } = await renderProjectPageOf(NORTHSTAR, 'advanced')

  expect((await page.findAllByText('Northstar')).length).toBeGreaterThanOrEqual(1)
  await waitFor(() => expect(page.getByText('4 measured queries')).toBeTruthy())
  const pastChecks = await page.findByRole('heading', { name: 'Past checks' })
  const section = within(pastChecks.closest('section')!)
  expect(section.getByText('2 recent')).toBeTruthy()
  expect(section.getByText('Manual')).toBeTruthy()
  expect(section.getByText('Scheduled')).toBeTruthy()
  expect(section.getByText('completed')).toBeTruthy()
  expect(section.getByText('running')).toBeTruthy()
  expect(counts().overviewReads).toBeGreaterThanOrEqual(1)
  expect(counts().projectionReads).toBeGreaterThanOrEqual(1)
  expect(counts().rawRunsReads).toBe(0)
  expect(screen.queryByText(/something went wrong/i)).toBeNull()
})
