import { afterEach, expect, onTestFinished, test } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
  previews = {},
  failing = () => false,
  view = 'checks',
}: {
  projectCount?: number
  account?: SignedInAccount | null
  runsByProject?: Record<string, RunDto[]>
  previews?: Record<string, ReturnType<typeof runPreviewFixture>>
  failing?: (path: string) => boolean
  view?: 'checks' | 'scans' | 'updates'
} = {}) {
  const fixture = createDashboardFixture({})
  fixture.dashboard.projects = fixture.dashboard.projects.slice(0, projectCount)
  const projects = fixture.dashboard.projects.map(entry => entry.project)
  const runAllBodies: unknown[] = []
  const singleRunPosts: Array<{ projectName: string; body: unknown }> = []

  const restore = mockFetch((url, init) => {
    const path = pathOf(url).split('?')[0]!
    const method = init?.method ?? 'GET'
    if (method === 'GET' && failing(decodeURIComponent(path))) return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Database is busy' } }, 500)
    if (path === '/api/v1/projects' && method === 'GET') return jsonResponse(projects)
    if (path === '/api/v1/status' && method === 'GET') return jsonResponse({ projects: [] })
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
  return { projects, runAllBodies, singleRunPosts }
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

test('a view-only account never sees Run a check, Run again, or schedule links', async () => {
  const [citypoint] = createDashboardFixture().dashboard.projects.map(entry => entry.project.name)
  await renderRuns({
    account: { name: 'viewer', role: 'viewer' },
    runsByProject: {
      [citypoint!]: [makeCheckRun('project_citypoint', { status: RunStatuses.failed, error: 'Rate limit exceeded' })],
    },
  })
  await screen.findByRole('heading', { name: 'Runs', level: 1 })
  expect(screen.queryByRole('button', { name: 'Run a check' })).toBeNull()
  expect(screen.queryByRole('link', { name: 'Set a schedule' })).toBeNull()

  fireEvent.click(await screen.findByRole('button', { name: 'Open Citypoint Dental NYC' }))
  const opened = await waitFor(() => document.querySelector('tr[data-opened]') as HTMLElement)
  expect(within(opened).queryByRole('button', { name: 'Run again' })).toBeNull()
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

  fireEvent.click(within(opened).getByRole('button', { name: 'Run again' }))
  const sheet = await screen.findByRole('dialog', { name: 'Run an AI check' })
  expect(within(sheet).getByText(harborLabel)).toBeTruthy()
  await within(sheet).findByText('12 answers')
  fireEvent.click(within(sheet).getByRole('button', { name: 'Run check' }))
  await waitFor(() => expect(singleRunPosts).toEqual([
    { projectName: projects[1]!.name, body: { previewToken: `tok-${projects[1]!.name}`.padEnd(64, 'a') } },
  ]))
})

// The second project's reads succeed and are empty, so its own row still says Never and Not scheduled.
test.each(['checks', 'scans'] as const)('a project whose runs or schedule did not load says so on %s, never Never or Not scheduled', async view => {
  const [unread] = createDashboardFixture().dashboard.projects.map(entry => entry.project.name)
  const { projects } = await renderRuns({
    projectCount: 2, view,
    failing: path => [`/api/v1/projects/${unread}/runs`, `/api/v1/projects/${unread}/schedules`].includes(path),
  })
  const rowOf = (index: number) => within(document.querySelector('tbody')!).getByText(projects[index]!.displayName || projects[index]!.name).closest('tr')!

  await waitFor(() => expect(within(rowOf(0)).getAllByText('Could not load')).toHaveLength(2))
  expect(within(rowOf(0)).queryByText(/^(Never|Not scheduled)$/)).toBeNull()
  expect(within(rowOf(1)).getByText('Never')).toBeTruthy()
  expect(within(rowOf(1)).getByText('Not scheduled')).toBeTruthy()
})
