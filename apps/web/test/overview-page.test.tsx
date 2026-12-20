import { afterEach, beforeAll, expect, onTestFinished, test } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { getApiV1ProjectsQueryKey, getApiV1RunsQueryKey } from '@canonry/canonry-api-client/react-query'
import { projectDtoSchema, projectOverviewSummaryDtoSchema, whatChangedProjectItems, type ProjectDto, type ProjectOverviewWhatChangedDto } from '@canonry/canonry-contracts'

import { heyClient } from '../src/api.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { createAppRouter } from '../src/router/router.js'
import { preloadAllLazyRoutes } from '../src/router/routes.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'
import { pinClockIn2026 } from './date-display.js'

beforeAll(async () => {
  await preloadAllLazyRoutes()
})

afterEach(() => {
  cleanup()
})

const projectsKey = getApiV1ProjectsQueryKey({ client: heyClient })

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
      populations: [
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
    latestCheck: { runIds: ['run_latest'], createdAt: '2026-09-08T00:00:00.000Z' },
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
  withTrends?: boolean
  holdProject?: string
  responseProject?: (project: ProjectDto) => ProjectDto
  runs: () => unknown[]
  whatChanged: (project: ProjectDto) => ProjectOverviewWhatChangedDto | null
}) {
  const projects = read.projects ?? [ACME]
  let overviewReads = 0
  let holding = Boolean(read.holdProject)
  let heldProject = read.holdProject
  const held: Array<() => void> = []
  const restore = mockFetch((url) => {
    const path = pathOf(url).split('?')[0]
    if (path === '/api/v1/projects') return jsonResponse(projects)
    if (path === '/api/v1/runs') return jsonResponse(read.runs())
    if (path === '/api/v1/runs/attention') return jsonResponse(NO_ACTIVITY)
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
    if (read.withTrends && path.endsWith('/visibility-report')) return jsonResponse({
      selection: { queryClass: 'non-brand', scope: { kind: 'project' }, location: { kind: 'all' }, availability: { state: 'available' } },
      populations: [{ queryClass: 'non-brand', trend: (path.includes('/beta/') ? ['latest'] : ['previous', 'latest']).map((runId, i) => ({
        runId, createdAt: runId === 'latest' ? '2026-12-11T12:00:00Z' : '2026-12-05T12:00:00Z',
        continuity: { state: i ? 'comparable' : 'first' },
        mentionCoverage: { rate: 0.75, numerator: 3, denominator: 4 },
        citationCoverage: { rate: 0.5, numerator: 1, denominator: 2 },
      })) }],
    })
    // An out-of-scope chart response cannot replace the project's latest check.
    if (path.endsWith('/visibility-report')) return jsonResponse(overviewWith(ACME, whatChanged(ACME)).mentionCoverage)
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
      <AccountProvider account={null}>
        <RouterProvider router={router} />
      </AccountProvider>
    </QueryClientProvider>,
  )
  const whatChangedRows = () => {
    const section = screen.getByRole('heading', { level: 2, name: 'What changed' }).closest('section')!
    return [...section.querySelectorAll('.attention-item')].map(row => ({
      title: row.querySelector('.attention-title')?.textContent,
      detail: row.querySelector('.attention-detail')?.textContent,
      href: row.getAttribute('href'),
    }))
  }
  const refetchRuns = () => act(async () => {
    await queryClient.refetchQueries({ queryKey: getApiV1RunsQueryKey({ client: heyClient, query: { kind: 'answer-visibility' } }) })
  })
  return {
    whatChangedRows,
    refetchRuns,
    overviewReads: () => overviewReads,
    holdOverviewReads: () => { holding = true; heldProject = undefined },
    heldOverviewReads: () => held.length,
    releaseOverviewReads: () => { holding = false; held.splice(0).forEach(release => release()) },
  }
}

// The page loads no answer evidence, so rows derived in the browser could
// never report a lost mention or citation. It lists what each overview says.
test('What changed lists the rows each project\'s overview reports, in order', async () => {
  const { whatChangedRows } = await renderOverviewOf({ runs: () => [], whatChanged: project => whatChanged(project, { mentions: 2, citations: 1 }) })

  await waitFor(() => expect(whatChangedRows()).toEqual([
    { title: 'Acme Coatings lost mentions', detail: '2 queries lost a mention in the latest check.', href: '/projects/acme' },
    { title: 'Acme Coatings lost citations', detail: '1 query lost a citation in the latest check.', href: '/projects/acme' },
  ]))
  expect(screen.getByText('1 of 4 answers · 2 of 4 engines')).toBeTruthy()
  const projectLink = screen.getByRole('link', { name: 'Acme Coatings', exact: true })
  expect(projectLink.getAttribute('aria-description')).toBe('Citation Coverage · 50.0%')
  expect(projectLink.querySelector('.sidebar-dot-positive')).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Open Acme Coatings' }).closest('.project-columns')?.textContent).toContain('Low')
  const excluded = '2 of 4 answers had sources that could not be checked'
  expect(screen.getByText(excluded)).toBeTruthy()
  expect(await screen.findByRole('button', { name: 'Retry trend for Acme Coatings' })).toBeTruthy()
  fireEvent.click(screen.getByRole('radio', { name: 'Cited' }))
  expect(screen.getByText('1 of 4 answers · 2 of 4 engines')).toBeTruthy()
  expect(screen.getByText('1 of 2 answers · 2 of 4 engines')).toBeTruthy()
  expect(screen.getByText(excluded)).toBeTruthy()
})

test('Overview dates each check in the one date style, with no year inside the current one', async () => {
  pinClockIn2026()
  // Noon UTC, so the check falls on the same day in any zone a test runs in.
  await renderOverviewOf({
    projects: [ACME, BETA], runs: () => [], withTrends: true,
    whatChanged: project => ({ ...whatChanged(project), latestCheck: { runIds: ['run_latest'], createdAt: '2026-09-08T12:00:00.000Z' } }),
  })
  const comparison = within(await screen.findByRole('region', { name: 'Compare projects' }))
  expect(await screen.findByText('2 projects · Latest check on Sep 8')).toBeTruthy()
  const details = comparison.getByText('Check details for Acme Coatings').closest('details')!
  fireEvent.click(details.querySelector('summary')!)
  const checked = [...details.querySelectorAll('p')].find(line => line.textContent?.startsWith('Latest check'))
  expect(checked?.textContent).toBe('Latest check Sep 8')
  // The legend names each line's newest check, for the eye and for a screen reader.
  const legend = comparison.getByRole('checkbox', { name: 'Show Acme Coatings on chart' }).closest('label')!
  await waitFor(() => expect(legend.title).toBe('Acme Coatings · Dec 11'))
  expect(legend.parentElement!.querySelector('.sr-only')?.textContent).toContain(' · Dec 11 · ')
})

test('filtering a mixed portfolio preserves the chart selection and the separate changes for each query signal', async () => {
  await renderOverviewOf({
    projects: [BETA, ACME], runs: () => [], withTrends: true,
    whatChanged: project => project.id === ACME.id
      ? whatChanged(project, { mentions: 2, gainedMentions: 1, citations: 1 })
      : { ...whatChanged(project), mode: 'advanced', comparison: { state: 'unavailable', reason: 'definition-changed' } },
  })
  const comparison = within(await screen.findByRole('region', { name: 'Compare projects' }))
  expect(await comparison.findByText('No comparable check')).toBeTruthy()
  // A trend line runs through every measured check, so the help never says lines join only comparable ones.
  expect(screen.getByRole('button', { name: /A line runs through every measured check/ })).toBeTruthy()
  expect(screen.queryByRole('button', { name: /only join comparable/ })).toBeNull()
  const acme = comparison.getByRole('link', { name: 'Open Acme Coatings' })
  const details = comparison.getByText('Check details for Acme Coatings').closest('details')!
  expect(details.open).toBe(false)
  fireEvent.click(details.querySelector('summary')!)
  expect(details.open).toBe(true)
  expect(details.textContent).toContain('2 queries lost a mention')
  expect(details.textContent).toContain('1 query lost a citation')
  const acmeLine = comparison.getByRole<HTMLInputElement>('checkbox', { name: 'Show Acme Coatings on chart' })
  const betaLine = comparison.getByRole<HTMLInputElement>('checkbox', { name: 'Show Beta Roofing on chart' })
  fireEvent.click(comparison.getByRole('button', { name: 'Check dates and values' }))
  const checks = within(await comparison.findByRole('table', { name: 'Check dates and values' }))
  await checks.findByText('Beta Roofing')
  await waitFor(() => expect(checks.getAllByText('Acme Coatings')).toHaveLength(2))
  // Beta's single check must not force Acme's comparable history into columns.
  expect(comparison.getByRole('radio', { name: 'Line chart', checked: true })).toBeTruthy()
  fireEvent.click(comparison.getByRole('radio', { name: 'Column chart' }))
  fireEvent.click(betaLine)
  fireEvent.click(acmeLine)
  expect(comparison.getByRole('radio', { name: 'Column chart', checked: true })).toBeTruthy()
  expect(acmeLine.checked).toBe(true)
  expect(checks.queryByText('Beta Roofing')).toBeNull()
  expect(checks.getAllByText('Acme Coatings')).toHaveLength(2)
  expect(checks.getAllByText(/3 of 4 answers/)).toHaveLength(2)
  fireEvent.click(comparison.getByRole('radio', { name: 'Cited' }))
  expect(checks.getAllByText(/1 of 2 answers/)).toHaveLength(2)
  const trigger = comparison.getByRole('button', { name: 'All projects' })
  fireEvent.click(trigger)
  fireEvent.change(comparison.getByRole('combobox', { name: 'Sort projects' }), { target: { value: 'name' } })
  expect(comparison.getAllByRole('link')[0]).toBe(acme)
  fireEvent.change(comparison.getByRole('combobox', { name: 'Show projects' }), { target: { value: 'advanced' } })
  expect(comparison.queryByRole('link', { name: 'Open Acme Coatings' })).toBeNull()
  expect(comparison.getByRole('link', { name: 'Open Beta Roofing' })).toBeTruthy()
  expect(comparison.getByRole('checkbox', { checked: true })).toBe(acmeLine)
  const search = comparison.getByRole('searchbox', { name: 'Filter project list' })
  fireEvent.change(search, { target: { value: 'acme' } })
  expect(comparison.queryByRole('link')).toBeNull()
  fireEvent.click(comparison.getByRole('button', { name: 'Clear filters' }))
  expect(comparison.getAllByRole('link').map(link => link.getAttribute('href'))).toEqual(['/projects/beta', '/projects/acme'])
  fireEvent.keyDown(search, { key: 'Escape' })
  expect(document.activeElement).toBe(trigger)
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
})

// Runs in progress come from the polled run list, so queuing or starting a
// run reads no overview. A finished sweep reads it once, and the page keeps
// the last rows meanwhile rather than blanking to its skeleton.
test('runs in progress come from the run list, and only a finished sweep reads the overview again', async () => {
  const sweep = { id: 'run_live', projectId: ACME.id, kind: 'answer-visibility', trigger: 'manual', location: null, startedAt: '2026-09-09T00:00:00.000Z', error: null, createdAt: '2026-09-09T00:00:00.000Z' }
  let runs: unknown[] = []
  let finished = false
  const { whatChangedRows, refetchRuns, overviewReads, holdOverviewReads, heldOverviewReads, releaseOverviewReads } = await renderOverviewOf({
    runs: () => runs,
    whatChanged: project => whatChanged(project, finished ? { mentions: 1 } : {}),
  })
  await waitFor(() => expect(whatChangedRows().map(row => row.title)).toEqual(['All projects stable']))
  const readsBefore = overviewReads()

  runs = [{ ...sweep, status: 'running', finishedAt: null }]
  await refetchRuns()
  await waitFor(() => expect(whatChangedRows()).toEqual([
    { title: 'Acme Coatings has active runs', detail: '1 run in progress.', href: '/runs' },
  ]))
  expect(overviewReads()).toBe(readsBefore)

  runs = [{ ...sweep, status: 'completed', finishedAt: '2026-09-09T00:05:00.000Z' }]
  finished = true
  holdOverviewReads()
  await refetchRuns()
  await waitFor(() => expect(heldOverviewReads()).toBe(1))
  expect(whatChangedRows().map(row => row.title)).toEqual(['All projects stable'])

  await act(async () => { releaseOverviewReads() })
  await waitFor(() => expect(whatChangedRows()).toEqual([
    { title: 'Acme Coatings lost mentions', detail: '1 query lost a mention in the latest check.', href: '/projects/acme' },
  ]))
  expect(overviewReads()).toBe(readsBefore + 1)

  // A lower-sorted location finishes in the same logical sweep. The first
  // completed id is unchanged, but the combined evidence is now different.
  runs.push({ ...sweep, id: 'run_a', location: 'West', status: 'completed', finishedAt: '2026-09-09T00:06:00.000Z' })
  finished = false
  await refetchRuns()
  await waitFor(() => expect(whatChangedRows().map(row => row.title)).toEqual(['All projects stable']))
  expect(overviewReads()).toBe(readsBefore + 2)
})

// A project whose overview failed has unknown changes, so the portfolio is
// never called clear: the project is named instead.
test.each(['failed', 'wrong-project'])('What changed names a project with a %s summary, after the projects that held steady', async failure => {
  const { whatChangedRows } = await renderOverviewOf({
    projects: [ACME, BETA],
    runs: () => [],
    whatChanged: project => project.id === ACME.id && failure === 'failed' ? null : whatChanged(project),
    responseProject: project => project.id === ACME.id && failure === 'wrong-project' ? BETA : project,
  })

  await waitFor(() => expect(whatChangedRows()).toEqual([
    { title: '1 project unchanged', detail: 'Beta Roofing. No mentions or citations changed since the previous check.', href: null },
    { title: '1 project couldn\'t be loaded', detail: 'Acme Coatings. Its changes are unknown.', href: null },
  ]))
  const failed = screen.getByRole('link', { name: 'Open Acme Coatings' }).closest('.project-row')!
  expect(failed.textContent).toContain('Check unavailable')
  expect(failed.textContent).not.toContain('Not measured')
  expect(screen.getByRole('link', { name: 'Open Beta Roofing' }).closest('.project-columns')?.textContent).toContain('No competitors set')
})

test('an initial pending summary cannot turn missing evidence into unmeasured metrics or an all-clear', async () => {
  const { heldOverviewReads, releaseOverviewReads, whatChangedRows } = await renderOverviewOf({
    projects: [ACME, BETA], holdProject: BETA.id, runs: () => [],
    whatChanged: project => project.id === BETA.id ? null : whatChanged(project),
  })
  await waitFor(() => expect(heldOverviewReads()).toBe(1))
  // A slow sibling cannot hide the completed project's actual coverage.
  expect(await screen.findByText('1 of 4 answers · 2 of 4 engines')).toBeTruthy()
  expect(screen.queryByText('Not measured')).toBeNull()
  expect(screen.queryByText('All projects stable')).toBeNull()
  expect(screen.queryByRole('heading', { name: 'What changed' })).toBeNull()
  await act(async () => { releaseOverviewReads() })
  await waitFor(() => expect(whatChangedRows().map(row => row.title)).toEqual(['1 project unchanged', "1 project couldn't be loaded"]))
  expect(screen.getByText('Beta Roofing. Its changes are unknown.')).toBeTruthy()
})

// The run list covers only the last 30 days, and Overview reads only each
// project's summary. A project checked before that still has a latest check.
test.each([
  {
    when: 'it ran in the last 30 days',
    runs: [{ id: 'run_recent', projectId: ACME.id, kind: 'answer-visibility', status: 'completed', trigger: 'scheduled', location: null, startedAt: '2026-09-08T00:00:00.000Z', finishedAt: '2026-09-08T00:05:00.000Z', error: null, createdAt: '2026-09-08T00:00:00.000Z' }],
    latestCheck: { runIds: ['run_recent'], createdAt: '2026-09-08T00:00:00.000Z' },
    lastRun: 'Completed',
  },
  { when: 'its latest check is older', runs: [], latestCheck: { runIds: ['run_old'], createdAt: '2026-07-02T12:00:00.000Z' }, lastRun: 'Checked Jul 2' },
  { when: 'it has no check yet', runs: [], latestCheck: null, lastRun: 'Not checked yet' },
])('an embed row says when the project ran: $when', async ({ runs, latestCheck, lastRun }) => {
  pinClockIn2026()
  window.__CANONRY_CONFIG__ = { embed: { enabled: true } }
  onTestFinished(() => { delete window.__CANONRY_CONFIG__ })
  // With no check, What changed is what the server sends then: nothing to compare.
  await renderOverviewOf({ runs: () => runs, whatChanged: project => ({
    ...whatChanged(project), latestCheck,
    ...(latestCheck ? {} : { comparison: { state: 'unavailable' as const, reason: 'not-measured' as const } }),
  }) })

  // One project, so its check date heads the list and the row's columns hold no other date.
  const columns = (await screen.findByRole('link', { name: 'Open Acme Coatings' })).closest('.project-columns')!
  // The column's name is hidden from a screen reader, so the cell says it.
  await waitFor(() => expect(columns.textContent).toContain(`Last run · ${lastRun}`))
  // No other state shows, and a status never comes with its check's date (Sep 8).
  for (const other of ['Completed', 'Checked', 'Sep 8', 'Jul 2', 'Not checked yet', 'Unavailable'].filter(text => !lastRun.includes(text))) {
    expect(columns.textContent).not.toContain(other)
  }
})

// The failure keeps the destination's one name, the sidebar link's.
test('when the project list cannot load, the page is named Overview and offers a retry', async () => {
  const { projectReads } = await renderUnavailableOverview()

  expect(await screen.findByRole('heading', { level: 1, name: 'Overview unavailable' })).toBeTruthy()
  expect(screen.getByText('Canonry could not load the project list.')).toBeTruthy()
  expect(within(screen.getByRole('alert')).getByRole('button', { name: 'Retry loading projects' })).toBeTruthy()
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
test('a failed project list is read a bounded number of times, not in a loop', async () => {
  const { projectReads } = await renderUnavailableOverview()

  await screen.findByRole('heading', { level: 1, name: 'Overview unavailable' })
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 500)) })
  // The route's check and the shell's and page's mounts read it three times;
  // the slack allows a 2s poll on a slow run. The loop read it thousands.
  expect(projectReads()).toBeLessThan(10)
})

test('Retry keeps the failure and focus in place while the read is retried', async () => {
  const { queryClient, projectReads, holdReads, releaseReads } = await renderUnavailableOverview()
  const retry = await screen.findByRole('button', { name: 'Retry loading projects' })
  await waitFor(() => expect(queryClient.getQueryState(projectsKey)?.fetchStatus).toBe('idle'))
  const readsBefore = projectReads()

  holdReads()
  retry.focus()
  fireEvent.click(retry)
  await waitFor(() => expect(projectReads()).toBeGreaterThan(readsBefore))
  // The query drops its error while the retry is in flight.
  expect(queryClient.getQueryState(projectsKey)?.status).toBe('pending')
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)) })
  expect(screen.getByRole('heading', { level: 1, name: 'Overview unavailable' })).toBeTruthy()
  expect(document.activeElement).toBe(retry)

  releaseReads()
  await waitFor(() => expect(queryClient.getQueryState(projectsKey)?.status).toBe('error'))
  expect(screen.getByRole('heading', { level: 1, name: 'Overview unavailable' })).toBeTruthy()
  expect(document.activeElement).toBe(retry)
})
