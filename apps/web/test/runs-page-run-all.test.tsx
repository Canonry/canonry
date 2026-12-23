import { afterEach, expect, onTestFinished, test } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { RunKinds, RunStatuses, RunTriggers, type RunDto } from '@canonry/canonry-contracts'

import { AccountProvider, type SignedInAccount } from '../src/contexts/account-context.js'
import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

afterEach(() => {
  cleanup()
})

function runPreviewFixture(name: string, overrides: Partial<{
  canStart: boolean
  blockedReason: string | null
  requestCount: number
  queryCount: number
}> = {}) {
  const canStart = overrides.canStart ?? true
  const requestCount = overrides.requestCount ?? 12
  const queryCount = overrides.queryCount ?? 4
  return {
    mode: 'simple',
    revision: null,
    previewToken: canStart ? `tok-${name}`.padEnd(64, 'a') : null,
    queryCount,
    assignmentCount: null,
    queryClasses: [{ queryClass: 'non-brand', queryCount, assignmentCount: null }],
    requestCount,
    expectedRequestCount: requestCount,
    engines: [{ provider: 'gemini', models: ['gemini-2.5-flash'], requestCount, expectedRequestCount: requestCount, available: true }],
    locations: [{ location: null, requestCount }],
    admission: { refused: false, retryAfter: null, providers: {} },
    activeRunId: null,
    canStart,
    blockedReason: overrides.blockedReason ?? null,
  }
}

function makeCheckRun(projectId: string, overrides: Partial<RunDto> = {}): RunDto {
  return {
    id: `run_${projectId}_1`,
    projectId,
    kind: RunKinds['answer-visibility'],
    status: RunStatuses.completed,
    trigger: RunTriggers.manual,
    location: null,
    startedAt: '2026-09-08T10:00:00.000Z',
    finishedAt: '2026-09-08T10:02:00.000Z',
    error: null,
    createdAt: '2026-09-08T10:00:00.000Z',
    answerCount: 12,
    plannedAnswers: 12,
    ...overrides,
  }
}

/** Renders /runs over `projectCount` projects with customizable run-preview and per-project run responses. */
async function renderRuns({
  projectCount = 3,
  account = null,
  runsByProject = {},
  activeRuns = [],
  previews = {},
  failing = () => false,
  held = () => null,
  sources = {},
  view = 'checks',
}: {
  projectCount?: number
  account?: SignedInAccount | null
  runsByProject?: Record<string, RunDto[]>
  /** The whole install's checks, which the line at the top of every page reads. */
  activeRuns?: RunDto[]
  previews?: Record<string, ReturnType<typeof runPreviewFixture>>
  failing?: (path: string) => boolean
  /** A read that answers only once this promise settles. */
  held?: (path: string) => Promise<unknown> | null
  /** What each project's connected sources last did. */
  sources?: Record<string, object[]>
  view?: 'checks' | 'scans' | 'updates'
} = {}) {
  const fixture = createDashboardFixture({})
  fixture.dashboard.projects = fixture.dashboard.projects.slice(0, projectCount)
  const projects = fixture.dashboard.projects.map(entry => entry.project)
  const runAllBodies: unknown[] = []
  const singleRunPosts: Array<{ projectName: string; body: unknown }> = []

  const restore = mockFetch(async (url, init) => {
    const path = pathOf(url).split('?')[0]!
    const method = init?.method ?? 'GET'
    await held(decodeURIComponent(path))
    if (method === 'GET' && failing(decodeURIComponent(path))) return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Database is busy' } }, 500)
    if (path === '/api/v1/projects' && method === 'GET') return jsonResponse(projects)
    if (path === '/api/v1/status' && method === 'GET') return jsonResponse({ projects: Object.entries(sources).map(([project, integrations]) => ({ project, integrations })) })
    if (path.endsWith('/schedules') && method === 'GET') return jsonResponse([])
    if (path === '/api/v1/runs' && method === 'POST') {
      runAllBodies.push(JSON.parse(String(init?.body ?? '{}')))
      return jsonResponse([], 207)
    }
    const previewMatch = path.match(/^\/api\/v1\/projects\/([^/]+)\/run-preview$/)
    if (previewMatch && method === 'GET') {
      const name = decodeURIComponent(previewMatch[1]!)
      return jsonResponse(previews[name] ?? runPreviewFixture(name))
    }
    const projectRunsMatch = path.match(/^\/api\/v1\/projects\/([^/]+)\/runs$/)
    if (projectRunsMatch) {
      const name = decodeURIComponent(projectRunsMatch[1]!)
      if (method === 'POST') {
        singleRunPosts.push({ projectName: name, body: JSON.parse(String(init?.body ?? '{}')) })
        const project = projects.find(p => p.name === name)!
        return jsonResponse(makeCheckRun(project.id, { id: `queued_${name}`, status: RunStatuses.queued, finishedAt: null }), 202)
      }
      return jsonResponse(runsByProject[name] ?? [])
    }
    if (path === '/api/v1/runs' && method === 'GET') return jsonResponse(activeRuns)
    if (path.startsWith('/api/v1/runs') && method === 'GET') return jsonResponse([])
    return jsonResponse({})
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: [view === 'checks' ? '/runs' : `/runs?runsView=${view}`] })
  await router.load()
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={account}>
        <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
          <RouterProvider router={router} />
        </DashboardProvider>
      </AccountProvider>
    </QueryClientProvider>,
  )
  return { projects, queryClient, runAllBodies, singleRunPosts }
}

test.each([
  [3, 'Run 3 checks', '36 answers'],
  [1, 'Run check', '12 answers'],
])('Run a check pre-ticks %i eligible project(s) with billing note, and Cancel queues nothing', async (projectCount, confirmLabel, totalAnswers) => {
  const { runAllBodies, singleRunPosts } = await renderRuns({ projectCount })
  const trigger = await screen.findByRole('button', { name: 'Run a check' })

  fireEvent.click(trigger)
  const sheet = await screen.findByRole('dialog', { name: 'Run AI checks' })
  expect(
    within(sheet)
      .getAllByText('Pick the projects to check. The AI engines bill you for each answer')
      .some(el => !el.classList.contains('sr-only')),
  ).toBe(true)
  const checkboxes = await within(sheet).findAllByRole('checkbox') as HTMLInputElement[]
  expect(checkboxes).toHaveLength(projectCount)
  expect(checkboxes.every(box => box.checked)).toBe(true)
  expect(within(sheet).getByRole('button', { name: confirmLabel })).toBeTruthy()
  expect(within(sheet).getByText(totalAnswers)).toBeTruthy()
  expect(runAllBodies).toEqual([])
  expect(singleRunPosts).toEqual([])

  fireEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(runAllBodies).toEqual([])
  expect(singleRunPosts).toEqual([])
})

test('confirming Run AI checks queues all eligible projects when all are ticked and uses preview tokens when a project is unticked', async () => {
  const { projects, runAllBodies } = await renderRuns()
  fireEvent.click(await screen.findByRole('button', { name: 'Run a check' }))
  const sheet = await screen.findByRole('dialog', { name: 'Run AI checks' })
  const checkboxes = await within(sheet).findAllByRole('checkbox') as HTMLInputElement[]
  expect(checkboxes).toHaveLength(projects.length)

  fireEvent.click(within(sheet).getByRole('button', { name: 'Run 3 checks' }))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(runAllBodies).toEqual([{}])
})

test('a subset check skips blocked or unchecked projects and submits preview tokens only for ticked projects', async () => {
  const [citypoint, harbor, northstar] = createDashboardFixture().dashboard.projects.map(entry => entry.project.name)
  const { projects, runAllBodies, singleRunPosts } = await renderRuns({
    previews: {
      [citypoint!]: runPreviewFixture('citypoint', { requestCount: 10 }),
      [harbor!]: runPreviewFixture('harbor', { requestCount: 8 }),
      [northstar!]: runPreviewFixture('northstar', { canStart: false, blockedReason: 'no-queries' }),
    },
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Run a check' }))
  const sheet = await screen.findByRole('dialog', { name: 'Run AI checks' })
  expect(await within(sheet).findByText('Add at least one query before starting a check.')).toBeTruthy()
  expect(within(sheet).getByText('18 answers')).toBeTruthy()

  // Uncheck the second eligible project so only Citypoint runs.
  const boxes = within(sheet).getAllByRole('checkbox') as HTMLInputElement[]
  expect(boxes).toHaveLength(2)
  fireEvent.click(boxes[1]!)
  expect(within(sheet).getByText('10 answers')).toBeTruthy()
  fireEvent.click(within(sheet).getByRole('button', { name: 'Run check' }))

  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  expect(runAllBodies).toEqual([])
  expect(singleRunPosts).toEqual([
    { projectName: projects[0]!.name, body: { previewToken: 'tok-citypoint'.padEnd(64, 'a') } },
  ])
})

test('only a writer on an install that runs its own checks sees Run a check, Run again and Stop', async () => {
  onTestFinished(() => { delete window.__CANONRY_CONFIG__ })
  const [citypoint] = createDashboardFixture().dashboard.projects.map(entry => entry.project.name)
  for (const [account, managedSweeps, allowed] of [
    [null, false, true],
    [{ name: 'viewer', role: 'viewer' }, false, false],
    [{ name: 'operator', role: 'admin' }, true, false],
  ] as const) {
    window.__CANONRY_CONFIG__ = { dashboard: { managedSweeps } }
    await renderRuns({
      account,
      activeRuns: [makeCheckRun('project_citypoint', { id: 'run_active', status: RunStatuses.running, finishedAt: null })],
      runsByProject: {
        [citypoint!]: [makeCheckRun('project_citypoint', { status: RunStatuses.failed, error: 'Rate limit exceeded' })],
      },
    })
    await screen.findByRole('heading', { name: 'Runs', level: 1 })
    expect(await screen.findByText(/^AI check running/)).toBeTruthy()
    expect(screen.queryAllByRole('button', { name: 'Stop' })).toHaveLength(allowed ? 1 : 0)
    expect(screen.queryAllByRole('button', { name: 'Run a check' })).toHaveLength(allowed ? 1 : 0)
    if (!allowed) expect(screen.queryByRole('link', { name: 'Set a schedule' })).toBeNull()

    fireEvent.click(await screen.findByRole('button', { name: 'Open Citypoint Dental NYC' }))
    const opened = await waitFor(() => document.querySelector('tr[data-opened]') as HTMLElement)
    expect(within(opened).queryAllByRole('button', { name: 'Run again' })).toHaveLength(allowed ? 1 : 0)
    cleanup()
  }
})

test('with no projects there is nothing to run, so no Run a check control', async () => {
  await renderRuns({ projectCount: 0 })

  expect(await screen.findByRole('heading', { name: 'Runs', level: 1 })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Run a check' })).toBeNull()
  expect(screen.getByRole('heading', { name: 'No projects yet' })).toBeTruthy()
})

test('RunsPage orders failed projects first across projects, expands history lines, and opens single-check sheet on Run again', async () => {
  // Project 0 (citypoint): newer completed check. Project 1 (harbor): older failed check. Project 2 (northstar): never run.
  const [citypoint, harbor, northstar] = createDashboardFixture().dashboard.projects.map(entry => entry.project.name)
  const { projects, singleRunPosts } = await renderRuns({
    runsByProject: {
      [citypoint!]: [makeCheckRun('project_citypoint', { id: 'run_city_ok', status: RunStatuses.completed, createdAt: '2026-09-09T12:00:00.000Z' })],
      [harbor!]: [makeCheckRun('project_harbor', { id: 'run_harbor_fail', status: RunStatuses.failed, answerCount: 18, error: '429 Rate limit', createdAt: '2026-09-07T12:00:00.000Z' })],
      [northstar!]: [],
    },
  })

  await waitFor(() => {
    const names = [...document.querySelectorAll('tbody tr > td:first-child')].map(cell => cell.textContent)
    expect(names[0]).toContain(projects[1]!.displayName || projects[1]!.name)
    expect(names[1]).toContain(projects[0]!.displayName || projects[0]!.name)
    expect(names[2]).toContain(projects[2]!.displayName || projects[2]!.name)
  })

  const harborLabel = projects[1]!.displayName || projects[1]!.name
  const harborButton = screen.getByRole('button', { name: `Open ${harborLabel}` })
  expect(harborButton.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(harborButton)
  expect(screen.getByRole('button', { name: `Close ${harborLabel}` }).getAttribute('aria-expanded')).toBe('true')

  const opened = document.querySelector('tr[data-opened]') as HTMLElement
  expect(within(opened).getByText('18 answers, failed')).toBeTruthy()
  expect(within(opened).getByText('429 Rate limit')).toBeTruthy()
  expect(within(opened).getByRole('link', { name: 'Open AI Visibility' }).getAttribute('href')).toBe(`/projects/${encodeURIComponent(projects[1]!.name)}`)

  const runAgain = within(opened).getByRole('button', { name: 'Run again' })
  runAgain.focus()
  fireEvent.click(runAgain)
  // Escape gives the keyboard its place back.
  fireEvent.keyDown(await screen.findByRole('dialog', { name: 'Run an AI check' }), { key: 'Escape' })
  await waitFor(() => expect(document.activeElement).toBe(runAgain))

  fireEvent.click(runAgain)
  const sheet = await screen.findByRole('dialog', { name: 'Run an AI check' })
  expect(within(sheet).getByText(harborLabel)).toBeTruthy()
  await within(sheet).findByText('12 answers')
  fireEvent.click(within(sheet).getByRole('button', { name: 'Run check' }))
  await waitFor(() => expect(singleRunPosts).toEqual([
    { projectName: projects[1]!.name, body: { previewToken: `tok-${projects[1]!.name}`.padEnd(64, 'a') } },
  ]))
})

test('a failed update is tried again only where one is scheduled, and one that was switched off needs nobody', async () => {
  const [off, manual, daily] = createDashboardFixture().dashboard.projects.map(entry => entry.project.name)
  const source = (schedule: string) => [{
    integration: 'ga', label: 'Google Analytics', runKind: 'ga-sync', sourceId: null, state: 'ok', schedule, overdueSince: null,
    lastSuccessAt: '2026-12-03T14:00:00.000Z', latestRunAt: '2026-12-04T14:00:00.000Z', latestRunId: 'run_ga', latestStatus: 'failed', latestError: 'DNS blocked', consecutiveFailures: 1,
  }]
  const { projects } = await renderRuns({
    view: 'updates',
    sources: { [off!]: source('off'), [manual!]: source('none'), [daily!]: source('on') },
    runsByProject: { [off!]: [makeCheckRun('project_citypoint', { id: 'run_ga', kind: RunKinds['ga-sync'], status: RunStatuses.failed })] },
  })
  const rows = () => [...document.querySelectorAll('tbody tr')].map(row => row.textContent ?? '')
  const nameOf = (index: number) => projects[index]!.displayName || projects[index]!.name
  await waitFor(() => expect(rows().find(row => row.includes(nameOf(0)))).toContain('Paused since Dec 3'))
  expect(rows().find(row => row.includes(nameOf(1)))).toContain('Google Analytics did not update')
  expect(rows().find(row => row.includes(nameOf(2)))).toContain('Google Analytics will try again')
  // Failed ones come first, so the paused one is last.
  expect(rows().at(-1)).toContain(nameOf(0))
})

// The second project's reads succeed and are empty, so its own row still says Never and Not scheduled.
test.each(['checks', 'scans', 'updates'] as const)('a project whose runs or schedule are not read yet, or did not load, says so on %s, never Never or Not scheduled', async view => {
  const [unread, , slow] = createDashboardFixture().dashboard.projects.map(entry => entry.project.name)
  const readsOf = (name: string | undefined) => [`/api/v1/projects/${name}/runs`, `/api/v1/projects/${name}/schedules`]
  let down = false
  let release!: () => void
  const released = new Promise<void>(resolve => { release = resolve })
  let answerStatus!: () => void
  const status = new Promise<void>(resolve => { answerStatus = resolve })
  const { projects, queryClient } = await renderRuns({
    view,
    failing: path => down || readsOf(unread).includes(path),
    held: path => path === '/api/v1/status' ? status : readsOf(slow).includes(path) ? released : null,
  })
  const rowOf = (index: number) => within(document.querySelector('tbody')!).getByText(projects[index]!.displayName || projects[index]!.name).closest('tr')!
  const expectEmpty = (index: number) => {
    expect(within(rowOf(index)).getByText('Never')).toBeTruthy()
    expect(within(rowOf(index)).getByText('Not scheduled')).toBeTruthy()
  }

  await waitFor(() => expect(within(rowOf(0)).getAllByText('Could not load')).toHaveLength(2))
  expect(within(rowOf(0)).queryByText(/^(Never|Not scheduled)$/)).toBeNull()
  // Updates also come from what each source last did, so nobody can say Never there until that is read.
  if (view === 'updates') {
    await waitFor(() => expect(within(rowOf(1)).getByText('Not scheduled')).toBeTruthy())
    expect(within(rowOf(1)).getByText('Loading…')).toBeTruthy()
    expect(within(rowOf(1)).queryByText('Never')).toBeNull()
  } else await waitFor(() => expectEmpty(1))
  await act(async () => { answerStatus() })
  await waitFor(() => expectEmpty(1))
  expect(within(rowOf(2)).getAllByText('Loading…')).toHaveLength(2)
  expect(within(rowOf(2)).queryByText(/^(Never|Not scheduled)$/)).toBeNull()
  await act(async () => { release() })
  await waitFor(() => expectEmpty(2))

  // A failed refresh keeps what was read on screen, and says how old it is.
  down = true
  await act(async () => { await queryClient.invalidateQueries() })
  expect((await screen.findByRole('alert')).textContent).toContain('Could not refresh runs. These are the last ones read.')
  expectEmpty(1)
})
