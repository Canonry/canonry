import { test, expect, beforeAll, afterEach, onTestFinished } from 'vitest'
import React from 'react'
import { render, screen, waitFor, act, cleanup, fireEvent, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider, createMemoryHistory, createRouter } from '@tanstack/react-router'
import { RunKinds, RunStatuses, RunTriggers, projectDtoSchema, runDetailDtoSchema, runDtoSchema } from '@canonry/canonry-contracts'

import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { heyClient } from '../src/api.js'
import { getApiV1ProjectsQueryKey } from '@canonry/canonry-api-client/react-query'
import { routeTree } from '../src/router/routes.js'
import { preloadSetupShell } from './preload-setup-shell.js'
import { createQueryClient } from '../src/queries/query-client.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

afterEach(cleanup)

beforeAll(preloadSetupShell)

const projectsCacheKey = getApiV1ProjectsQueryKey({ client: heyClient })

async function renderRoute(pathname: string, options: Parameters<typeof createDashboardFixture>[0] = {}, configure?: (fixture: ReturnType<typeof createDashboardFixture>) => void) {
  const fixture = createDashboardFixture(options)
  configure?.(fixture)
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const router = createAppRouter(queryClient, { initialEntries: [pathname] })

  await router.load()

  const result = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  return { ...result, router, fixture }
}

// ── Route rendering ──

test('/ renders the overview page', async () => {
  const { container } = await renderRoute('/')
  expect(container.innerHTML).toMatch(/Latest check for each project/)
})

test('/projects renders the projects page', async () => {
  const { container } = await renderRoute('/projects')
  expect(container.querySelector('.page-title')?.textContent).toBe('Projects')
})

test('an unmatched address offers a working project recovery link', async () => {
  const { router } = await renderRoute('/missing-dashboard/example')
  expect(screen.getByRole('heading', { name: 'Page not found', exact: true })).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: 'View projects', exact: true }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/projects'))
  expect(await screen.findByRole('heading', { name: 'Projects', exact: true })).toBeTruthy()
})

test('/projects/$name resolves a project by its name', async () => {
  const { container } = await renderRoute('/projects/Citypoint%20Dental%20NYC')
  expect(container.innerHTML).toMatch(/Citypoint Dental NYC/)
})

test('/projects/$id still resolves a legacy id-based URL', async () => {
  const { container } = await renderRoute('/projects/project_citypoint')
  expect(container.innerHTML).toMatch(/Citypoint Dental NYC/)
})

test('a legacy UUID project URL redirects to the clean name URL', async () => {
  const fixture = createDashboardFixture()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const uuid = '11111111-2222-4333-8444-555555555555'
  const project = { ...fixture.dashboard.projects[0]!.project, id: uuid, name: 'acme-co' }
  // Pre-seed the projects cache so the route-level redirect can resolve id → name
  queryClient.setQueryData(projectsCacheKey, [project])
  const router = createAppRouter(queryClient, { initialEntries: [`/projects/${uuid}/activity`] })
  await router.load()

  render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  // The UUID-shaped segment is swapped for the name; the /activity tab is preserved.
  expect(router.state.location.pathname).toBe('/projects/acme-co/activity')
})

test('/runs filters status in the URL, opens a matching run, and clears combined filters', async () => {
  const fixture = createDashboardFixture()
  const seed = fixture.dashboard.runs.find(run => run.projectId === 'project_citypoint' && run.status === RunStatuses.completed)!
  const checks = Array.from({ length: 28 }, (_, index) => runDtoSchema.parse({
    projectId: seed.projectId, kind: seed.kind, status: seed.status, trigger: RunTriggers.manual,
    id: `check-${index}`, location: `Market ${index}`,
    createdAt: new Date(Date.now() - (28 - index) * 86_400_000).toISOString(),
  }))
  const probes = Array.from({ length: 1000 }, (_, index) => ({
    ...checks[0]!, id: `probe-${index}`, trigger: RunTriggers.probe, createdAt: new Date(Date.now() - 1000 + index).toISOString(),
  }))
  const requests: URL[] = []
  const restore = mockFetch(url => {
    const request = new URL(url)
    const path = decodeURIComponent(request.pathname)
    if (path === '/api/v1/projects') return jsonResponse(fixture.dashboard.projects.map(item => item.project))
    if (path === '/api/v1/runs') {
      requests.push(request)
      return jsonResponse(fixture.dashboard.runs)
    }
    if (path === '/api/v1/projects/Citypoint Dental NYC/runs') {
      requests.push(request)
      return jsonResponse([...checks, ...probes].slice(-Number(request.searchParams.get('limit'))))
    }
    return jsonResponse({ error: { message: 'No detail needed for this navigation check' } }, 503)
  })
  onTestFinished(restore)
  const { router } = await renderRoute('/runs')
  fireEvent.change(screen.getByRole('combobox', { name: 'Filter runs by status' }), { target: { value: RunStatuses.queued } })
  await waitFor(() => expect(router.state.location.search.runStatus).toBe(RunStatuses.queued))
  await waitFor(() => expect(requests.at(-1)?.searchParams.get('status')).toBe(RunStatuses.queued))
  const table = await screen.findByRole('table', { name: 'Recent runs across projects' })
  expect(within(table).getAllByRole('row')).toHaveLength(2)
  const opener = within(table).getByRole('button', { name: 'View Queued follow-up after local ranking movement for Citypoint Dental NYC' })
  fireEvent.click(opener)
  await waitFor(() => expect(router.state.location.search.runId).toBe('run_citypoint_queued_20260309'))
  fireEvent.keyDown(await screen.findByRole('dialog'), { key: 'Escape' })
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(opener))
  await act(async () => { await router.navigate({ to: '/runs', search: { runStatus: RunStatuses.queued, runQuery: 'no matching project' } }) })
  expect(await screen.findByRole('heading', { name: 'No runs match these filters' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }))
  await waitFor(() => expect(router.state.location.search.runStatus).toBeUndefined())
  expect(router.state.location.search.runQuery).toBeUndefined()
  expect(within(screen.getByRole('table', { name: 'Recent runs across projects' })).getAllByRole('row')).toHaveLength(fixture.dashboard.runs.length + 1)

  fireEvent.change(screen.getByRole('combobox', { name: 'Filter runs by type' }), { target: { value: seed.kind } })
  await waitFor(() => expect(requests.at(-1)?.searchParams.get('kind')).toBe(seed.kind))
  const selection = { runProject: seed.projectId, runStatus: seed.status, runKind: seed.kind, runWindow: '90d' }
  await act(async () => { await router.navigate({ to: '/runs', search: selection }) })
  expect(await screen.findByText('1 to 25 of 28 runs')).toBeTruthy()
  const params = requests.at(-1)!.searchParams
  expect(params.get('kind')).toBe(seed.kind)
  expect(params.get('status')).toBe(seed.status)
  expect(params.has('since')).toBe(true)
  const results = screen.getByRole('table', { name: 'Recent runs across projects' })
  expect(within(results).getAllByRole('row')).toHaveLength(26)
  expect(within(within(results).getAllByRole('row')[1]!).getByText('Market 27')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Next', exact: true }))
  expect(screen.getByText('26 to 28 of 28 runs')).toBeTruthy()
  expect(within(results).getByText('Market 0')).toBeTruthy()
  fireEvent.change(screen.getByRole('searchbox', { name: 'Search runs' }), { target: { value: 'Citypoint' } })
  expect(await screen.findByText('1 to 25 of 28 runs')).toBeTruthy()
})

test('run history errors show a readable message and retry the saved read', async () => {
  const fixture = createDashboardFixture()
  let unavailable = true
  const restore = mockFetch(url => pathOf(url) === '/api/v1/projects'
    ? jsonResponse(fixture.dashboard.projects.map(item => item.project))
    : pathOf(url).split('?')[0] === '/api/v1/runs'
      ? unavailable ? jsonResponse({ error: { code: 'UNAVAILABLE', message: 'Run history is temporarily unavailable.' } }, 503) : jsonResponse(fixture.dashboard.runs)
      : jsonResponse({}))
  onTestFinished(restore)
  await renderRoute('/runs')
  expect(await screen.findByText('Run history is temporarily unavailable.', { exact: true })).toBeTruthy()
  unavailable = false
  fireEvent.click(screen.getByRole('button', { name: 'Try again', exact: true }))
  expect(await screen.findByRole('table', { name: 'Recent runs across projects' })).toBeTruthy()
  expect(screen.queryByRole('heading', { name: 'Run history unavailable' })).toBeNull()
})

test('/settings renders the settings page', async () => {
  const { container } = await renderRoute('/settings')
  expect(container.querySelector('.page-title')?.textContent).toBe('Settings')
})

test('Journeys is a project tab with no global page or sidebar link', async () => {
  const restore = mockFetch(() => jsonResponse({ error: { message: 'Not needed for navigation' } }, 503))
  onTestFinished(restore)
  const { router } = await renderRoute('/projects/project_citypoint/journeys')
  expect(await screen.findByRole('navigation', { name: 'Journey view' })).toBeTruthy()
  const links = screen.getAllByRole('link', { name: 'Journeys', exact: true })
  expect(links).toHaveLength(1)
  expect(links[0]!.getAttribute('href')).toMatch(/^\/projects\/[^/]+\/journeys$/)
  await act(async () => { await router.navigate({ to: '/journeys' as never }) })
  expect(screen.queryByRole('navigation', { name: 'Journey view' })).toBeNull()
})

test('/setup legacy rescue renders the established setup page', async () => {
  const { container } = await renderRoute('/setup?experience=legacy')
  expect(container.querySelector('.page-title')?.textContent).toBe('Setup')
})

// ── Not-found route ──

test('unknown path renders the not-found page', async () => {
  const { container } = await renderRoute('/this-does-not-exist')
  expect(container.innerHTML).toMatch(/not found/i)
})

// ── Project tab navigation ──

test('/projects/$id/search-console renders the search engines tab', async () => {
  const { container } = await renderRoute('/projects/project_citypoint/search-console')
  expect(container.innerHTML).toMatch(/Google Search Console/)
  const nav = container.querySelector('.project-subnav')
  const tabs = [...(nav?.querySelectorAll('.project-subnav-link') ?? [])]
    .filter(link => !link.closest('.project-subnav-measure'))
    .map(link => link.textContent?.trim())
  // Search engines follows AI Visibility; Queries closes the row.
  expect(tabs.slice(0, 2)).toEqual(['AI Visibility', 'Search engines'])
  expect(tabs.at(-2)).toBe('Queries')
  expect(container.querySelector('.project-subnav-current')?.textContent).toBe('Search engines')
})

test('/projects/$id/conversions renders the conversion integrity workspace', async () => {
  const { container } = await renderRoute('/projects/project_citypoint/conversions')
  expect(container.innerHTML).toMatch(/Conversion Integrity/)
  expect(container.innerHTML).toMatch(/Loading conversion setup/)
})

test('retired report URLs redirect to AI Visibility without reading the report API', async () => {
  const requestedPaths: string[] = []
  const restore = mockFetch(url => {
    requestedPaths.push(pathOf(url))
    return jsonResponse({ error: { message: 'not needed for route compatibility' } }, 503)
  })
  onTestFinished(restore)
  const { container, router } = await renderRoute('/projects/project_citypoint/report')
  expect(router.state.location.pathname).toBe('/projects/project_citypoint')
  expect(container.querySelector('.project-subnav-current')?.textContent).toBe('AI Visibility')
  await waitFor(() => expect(requestedPaths.length).toBeGreaterThan(0))
  expect(requestedPaths.some(path => /\/report(?:\.html)?(?:\?|$)/.test(path))).toBe(false)
  expect([...container.querySelectorAll('h1')].map(heading => heading.textContent)).toEqual(['Citypoint Dental NYC'])
})

test('scan selection follows browser history and Latest clears only the scan pin', async () => {
  const scans = ['first', 'second'].map((runId, index) => ({
    runId, status: 'failed', hasCrawlData: false, finishedAt: `2026-12-11T12:0${index}:00Z`,
  }))
  onTestFinished(mockFetch(raw => {
    const path = new URL(raw).pathname
    if (path.endsWith('/agent-readiness/runs')) return jsonResponse({ scans })
    const scan = scans.find(entry => path.endsWith(`/runs/${entry.runId}/progress`))
    if (scan) return jsonResponse({ ...scan, phase: 'failed', error: `Error on ${scan.runId} scan` })
    return jsonResponse({ error: { code: 'NOT_FOUND', message: 'No other report data' } }, 404)
  }))
  const { router } = await renderRoute('/projects/project_citypoint/agent-readiness?siteHealthRunId=first&measurementScope=group&measurementScopeKey=north')
  const picker = await screen.findByRole('combobox', { name: 'View an Agent Readiness audit scan' })
  await screen.findByText('Error on first scan')
  const labels = within(picker).getAllByRole('option').map(entry => entry.textContent)
  expect(labels[1]).not.toEqual(labels[2])
  fireEvent.change(picker, { target: { value: 'second' } })
  await screen.findByText('Error on second scan')
  expect(router.state.location.search.siteHealthRunId).toBe('second')
  await act(async () => router.history.back())
  await screen.findByText('Error on first scan')
  await act(async () => router.history.forward())
  await screen.findByText('Error on second scan')
  fireEvent.change(picker, { target: { value: '' } })
  await waitFor(() => expect(router.state.location.search).toEqual({ measurementScope: 'group', measurementScopeKey: 'north' }))
})

// Agent Readiness lived at `/technical-aeo` before it was renamed. Saved links
// keep their scan, run and scope selection and land on the canonical route,
// which reads only the canonical API.
test('the retired technical-aeo route opens Agent Readiness with its search and hash kept', async () => {
  const requestedPaths: string[] = []
  const restore = mockFetch(url => {
    requestedPaths.push(pathOf(url))
    return jsonResponse({ error: { message: 'not needed for route compatibility' } }, 503)
  })
  onTestFinished(restore)
  const { container, router } = await renderRoute('/projects/project_citypoint/technical-aeo?siteHealthRunId=run_seven&runId=run_drawer&measurementScope=group&measurementScopeKey=north#scan')
  expect(router.state.location.pathname).toBe('/projects/project_citypoint/agent-readiness')
  expect(router.state.location.search).toEqual({
    siteHealthRunId: 'run_seven', runId: 'run_drawer', measurementScope: 'group', measurementScopeKey: 'north',
  })
  expect(router.state.location.hash).toBe('scan')
  // Replaced, not pushed: Back never returns to the retired address.
  expect(router.history.length).toBe(1)
  expect(router.history.location.pathname).toBe('/projects/project_citypoint/agent-readiness')
  expect(container.querySelector('.project-subnav-current')?.textContent).toBe('Agent Readiness')
  await waitFor(() => expect(requestedPaths.some(path => /^\/api\/v1\/projects\/[^/]+\/agent-readiness\/runs(?:\?|$)/.test(path))).toBe(true))
  expect(requestedPaths.filter(path => path.includes('/technical-aeo'))).toEqual([])
})

test('navigating to the retired technical-aeo route replaces it with Agent Readiness', async () => {
  const restore = mockFetch(() => jsonResponse({ error: { message: 'not needed for route compatibility' } }, 503))
  onTestFinished(restore)
  const { router } = await renderRoute('/projects/project_citypoint/activity')
  await act(async () => {
    await router.navigate({ to: '/projects/$projectName/technical-aeo', params: { projectName: 'project_citypoint' }, search: { siteHealthRunId: 'run_seven' } })
  })
  expect(router.state.location.pathname).toBe('/projects/project_citypoint/agent-readiness')
  expect(router.state.location.search).toEqual({ siteHealthRunId: 'run_seven' })
  expect(router.history.length).toBe(2)
  await act(async () => { router.history.back() })
  await waitFor(() => expect(router.state.location.pathname).toBe('/projects/project_citypoint/activity'))
})

test('the retired technical-aeo redirect keeps the dashboard base path', async () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createRouter({
    routeTree,
    basepath: '/canonry',
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: ['/canonry/projects/demo/technical-aeo?siteHealthRunId=run_seven'] }),
  })
  await router.load()
  expect(router.history.location.pathname).toBe('/canonry/projects/demo/agent-readiness')
  expect(router.history.location.search).toBe('?siteHealthRunId=run_seven')
  expect(router.history.length).toBe(1)
})

test('/projects/$id/local renders the local presence tab', async () => {
  const restore = mockFetch(url => pathOf(url).endsWith('/google/connections')
    ? jsonResponse([])
    : jsonResponse({ error: { message: 'not needed for local presence route' } }, 503))
  onTestFinished(restore)
  const { container } = await renderRoute('/projects/project_citypoint/local')
  // Route resolves to the project shell...
  expect(container.innerHTML).toMatch(/Citypoint Dental NYC/)
  // ...and the Local presence tab renders GbpSection. The fixture has no GBP
  // connection, so its connect empty-state renders (heading shows in every state).
  await waitFor(() => expect(container.innerHTML).toMatch(/Google Business Profile/))
})

test('/projects/$id/discovery renders the discovery tab with plain-language copy', async () => {
  const { container } = await renderRoute('/projects/project_citypoint/discovery')
  expect(container.innerHTML).not.toMatch(/Generate and check questions/)
  expect(container.innerHTML).toMatch(/Describe your customer/)
})

// ── Smart redirects ──

test('/ redirects to /setup when portfolio is empty', async () => {
  const fixture = createDashboardFixture({ emptyPortfolio: true })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // Pre-seed query cache so beforeLoad can read it
  queryClient.setQueryData(projectsCacheKey, [])
  const router = createAppRouter(queryClient, { initialEntries: ['/'] })
  await router.load()

  render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  expect(router.state.location.pathname).toBe('/setup')
})

test('/ waits for an authoritative cold project list before redirecting to setup', async () => {
  const restore = mockFetch((url) => {
    if (pathOf(url).startsWith('/api/v1/projects')) return jsonResponse([])
    return jsonResponse({})
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/'] })
  await router.load()

  expect(router.state.location.pathname).toBe('/setup')
})

test('/ does not treat a failed cold project-list request as an empty portfolio', async () => {
  const restore = mockFetch((url) => {
    if (pathOf(url).startsWith('/api/v1/projects')) return jsonResponse({ error: { message: 'offline' } }, 503)
    return jsonResponse({})
  })
  onTestFinished(restore)

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/'] })
  await router.load()

  expect(router.state.location.pathname).toBe('/')
})

test.each([false, true])('deleting a project updates the live portfolio before navigation (last project: %s)', async lastProject => {
  const makeProject = (name: string) => projectDtoSchema.parse({
    id: `${name}-id`, name, displayName: name === 'alpha' ? 'Alpha' : 'Beta',
    canonicalDomain: `${name}.example`, country: 'US', language: 'en',
    createdAt: '2026-10-08T00:00:00.000Z', updatedAt: '2026-10-08T00:00:00.000Z',
  })
  let projects = [makeProject('alpha'), ...(lastProject ? [] : [makeProject('beta')])]
  // Failed, so Overview's Activity lists them.
  const runs = projects.map(project => runDetailDtoSchema.parse({
    id: `${project.name}-run`, projectId: project.id,
    kind: project.name === 'alpha' ? RunKinds['site-audit'] : RunKinds['backlink-extract'],
    status: RunStatuses.failed, trigger: 'manual', createdAt: '2026-10-08T00:00:00.000Z',
    snapshots: [],
  }))
  const deletes: string[] = []
  const restore = mockFetch((input, init) => {
    const url = new URL(input)
    const path = url.pathname
    if (init?.method === 'DELETE' && path === '/api/v1/projects/alpha') {
      deletes.push(path)
      projects = projects.filter(project => project.name !== 'alpha')
      return new Response(null, { status: 204 })
    }
    if (path === '/api/v1/projects') return jsonResponse(projects)
    if (path === '/api/v1/runs') {
      return jsonResponse(runs.filter(run => projects.some(project => project.id === run.projectId)
        && (!url.searchParams.has('kind') || run.kind === url.searchParams.get('kind'))))
    }
    // Activity: the server's latest run per job, for the projects that still exist.
    if (path === '/api/v1/runs/attention') {
      return jsonResponse({
        since: '2026-09-08T00:00:00.000Z',
        items: runs.flatMap(run => {
          const project = projects.find(candidate => candidate.id === run.projectId)
          return project ? [{ project: { id: project.id, name: project.name, displayName: project.displayName }, run }] : []
        }),
      })
    }
    if (path === '/api/v1/settings') return jsonResponse({ providers: [], providerCatalog: [], google: {}, bing: {} })
    if (path === '/api/v1/cdp/status') return jsonResponse({ connected: false, targets: [] })
    if (path === '/health') return jsonResponse({ status: 'ok' })
    const projectPath = path.match(/^\/api\/v1\/projects\/([^/]+)(?:\/(.*))?$/)
    const project = projects.find(item => item.name === projectPath?.[1])
    if (project) {
      const endpoint = projectPath?.[2]
      if (!endpoint) return jsonResponse(project)
      if (endpoint === 'overview' || endpoint === 'overview-summary') return jsonResponse(null)
      if (endpoint === 'measurement-plan') return jsonResponse({ active: null })
      if (endpoint === 'measurement-setup') return jsonResponse({
        state: 'simple', nextAction: 'start_setup', mode: 'simple', answerVisibilityProviderReady: true,
        activeRevision: null, activeSchemaVersion: null, draft: null,
      })
      if (['runs', 'queries', 'schedules', 'notifications', 'google/connections'].includes(endpoint ?? '')) return jsonResponse([])
    }
    return jsonResponse({ error: { code: 'NOT_FOUND', message: `Unavailable ${path}` } }, 404)
  })
  onTestFinished(restore)
  const queryClient = createQueryClient()
  queryClient.setDefaultOptions({ queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false } })
  onTestFinished(() => queryClient.clear())
  const router = createAppRouter(queryClient, { initialEntries: ['/runs?runView=attention'] })
  await router.load()
  const { unmount } = render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>)
  onTestFinished(unmount)

  const activity = () => within(screen.getByRole('heading', { name: 'Needs attention', exact: true }).closest('section')!)
  await waitFor(() => expect(activity().getByRole('button', { name: /Alpha.*Agent Readiness audit scan/ })).toBeTruthy())
  await act(async () => { await router.navigate({ to: '/projects/$projectName/settings', params: { projectName: 'alpha' } }) })
  const deleteButton = await screen.findByRole('button', { name: 'Delete project', exact: true })
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))
  fireEvent.click(deleteButton)
  fireEvent.click(screen.getByRole('button', { name: 'Yes, delete project' }))

  await waitFor(() => expect(deletes).toEqual(['/api/v1/projects/alpha']))
  await waitFor(() => expect(router.state.location.pathname).toBe(lastProject ? '/setup' : '/'))
  await waitFor(() => expect(screen.queryByRole('link', { name: 'Alpha', exact: true })).toBeNull())
  expect(queryClient.getQueryData<Array<{ name: string }>>(projectsCacheKey)?.map(project => project.name))
    .toEqual(lastProject ? [] : ['beta'])
  if (!lastProject) {
    expect(screen.getByRole('link', { name: 'Beta', exact: true })).toBeTruthy()
    await act(async () => { await router.navigate({ to: '/runs', search: { runView: 'attention' } }) })
    await waitFor(() => {
      expect(activity().getByRole('button', { name: /Beta.*Backlink extract/ })).toBeTruthy()
      expect(activity().queryByRole('button', { name: /Alpha/ })).toBeNull()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }))
    // The phone navigation names projects the way the sidebar does.
    const navigation = within(await screen.findByRole('dialog', { name: 'Navigation' }))
    expect(navigation.getByRole('link', { name: 'Beta', exact: true })).toBeTruthy()
    expect(navigation.queryByRole('link', { name: 'Alpha', exact: true })).toBeNull()
  }
})

test('/setup stays available when projects exist so incomplete setup can resume', async () => {
  const fixture = createDashboardFixture()
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // A project row alone is not proof of activation: it may still need
  // queries, a provider, or a successful baseline.
  queryClient.setQueryData(projectsCacheKey, fixture.dashboard.projects.map(p => p.project))
  const router = createAppRouter(queryClient, { initialEntries: ['/setup'] })
  await router.load()

  render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  expect(router.state.location.pathname).toBe('/setup')
})

// ── Active nav highlighting ──

test('sidebar highlights the active route', async () => {
  const { container } = await renderRoute('/settings')
  const activeLinks = container.querySelectorAll('.sidebar-link-active')
  const settingsActive = Array.from(activeLinks).some(el => el.textContent?.includes('Settings'))
  expect(settingsActive).toBe(true)
})

// ── Drawer via search params ──

test('?runId= opens the run drawer', async () => {
  const runId = 'run_citypoint_queued_20260309'
  const { fixture } = await renderRoute(`/?runId=${runId}`)
  const run = fixture.dashboard.runs.find(item => item.id === runId)!
  const dialog = within(await screen.findByRole('dialog'))
  expect(dialog.getByText(run.summary)).toBeTruthy()
  expect(dialog.getByText('Queued')).toBeTruthy()
})

test('run detail replaces stale queued status and shows independent answer signals', async () => {
  let finishDetail: (response: Response) => void = () => {}
  const pendingDetail = new Promise<Response>(resolve => { finishDetail = resolve })
  const run = runDetailDtoSchema.parse({
    id: 'run_citypoint_001', projectId: 'project_citypoint', kind: RunKinds['answer-visibility'], status: RunStatuses.completed,
    trigger: 'manual', createdAt: '2026-11-06T12:00:00Z', startedAt: '2026-11-06T12:00:00Z', finishedAt: '2026-11-06T12:01:00Z',
    snapshots: [
      { id: 'cited-only', query: 'Cited-only result', citationState: 'cited', answerMentioned: false },
      { id: 'mentioned-only', query: 'Mentioned-only result', citationState: 'not-cited', answerMentioned: true },
      { id: 'unknown-mention', query: 'Older result', citationState: 'cited' },
    ].map(snapshot => ({ ...snapshot, runId: 'run_citypoint_001', queryId: snapshot.id, provider: 'gemini', createdAt: '2026-11-06T12:01:00Z' })),
  })
  const restore = mockFetch(url => pathOf(url) === '/api/v1/runs/run_citypoint_001' ? pendingDetail.then(response => response.clone()) : jsonResponse({ error: { message: 'Not needed for drawer' } }, 503))
  onTestFinished(restore)
  const { unmount } = await renderRoute('/?runId=run_citypoint_001', {}, fixture => {
    fixture.dashboard.runs = [{ ...fixture.dashboard.runs[0]!, id: 'run_citypoint_001', status: RunStatuses.queued, summary: 'Queued synthetic check' }]
  })
  onTestFinished(unmount)
  const dialog = within(await screen.findByRole('dialog'))
  expect(dialog.getByText('Queued', { exact: true })).toBeTruthy()
  await act(async () => { finishDetail(jsonResponse(run)); await pendingDetail })
  await waitFor(() => expect(dialog.getByText('Completed', { exact: true })).toBeTruthy())
  expect(dialog.queryByText('Queued', { exact: true })).toBeNull()
  const cited = within(dialog.getByText('Cited-only result').closest<HTMLElement>('.material-base')!)
  expect(cited.getByText('Cited', { exact: true })).toBeTruthy()
  expect(cited.getByText('Not mentioned', { exact: true })).toBeTruthy()
  const mentioned = within(dialog.getByText('Mentioned-only result').closest<HTMLElement>('.material-base')!)
  expect(mentioned.getByText('Not cited', { exact: true })).toBeTruthy()
  expect(mentioned.getByText('Mentioned', { exact: true })).toBeTruthy()
  expect(within(dialog.getByText('Older result').closest<HTMLElement>('.material-base')!).getByText('Mention not measured')).toBeTruthy()
})

test.each([
  [RunKinds['site-audit'], RunStatuses.running, 'Run is in progress…'],
  [RunKinds['backlink-extract'], RunStatuses.completed, 'Run completed.'],
  [RunKinds['answer-visibility'], RunStatuses.running, 'Waiting for first query result…'],
  [RunKinds['answer-visibility'], RunStatuses.completed, 'No snapshot data available.'],
])('run drawer describes %s %s without query snapshots', async (kind, status, expected) => {
  const run = runDetailDtoSchema.parse({
    id: 'drawer_run', projectId: 'project_citypoint', kind, status,
    trigger: 'manual', createdAt: '2026-10-07T12:00:00Z',
    startedAt: '2026-10-07T12:00:00Z',
    finishedAt: status === RunStatuses.completed ? '2026-10-07T12:01:00Z' : null,
    snapshots: [],
  })
  const restore = mockFetch(url => pathOf(url) === '/api/v1/runs/drawer_run'
    ? jsonResponse(run)
    : jsonResponse({ error: { message: 'Unneeded read for run drawer' } }, 503))
  onTestFinished(restore)
  const { unmount } = await renderRoute('/?runId=drawer_run')
  onTestFinished(unmount)

  await waitFor(() => expect(screen.getByRole('dialog').textContent).toContain(expected))
  if (kind !== RunKinds['answer-visibility']) {
    expect(screen.getByRole('dialog').textContent).not.toMatch(/first query result|No snapshot data/)
  }
})

// ── Browser back/forward ──

test('back/forward navigation works via router history', async () => {
  const { router, container } = await renderRoute('/')

  // Navigate to /runs
  await act(async () => {
    await router.navigate({ to: '/runs' })
  })
  await waitFor(() => {
    expect(container.innerHTML).toMatch(/All statuses/)
  })

  // Navigate to /settings
  await act(async () => {
    await router.navigate({ to: '/settings' })
  })
  await waitFor(() => {
    expect(container.innerHTML).toMatch(/Connections are shared across projects/)
  })

  // Go back to /runs
  await act(async () => {
    router.history.back()
  })
  await waitFor(() => {
    expect(router.state.location.pathname).toBe('/runs')
  })

  // Go forward to /settings
  await act(async () => {
    router.history.forward()
  })
  await waitFor(() => {
    expect(router.state.location.pathname).toBe('/settings')
  })
})
