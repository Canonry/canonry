import { test, expect, beforeAll, afterEach, onTestFinished, vi } from 'vitest'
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
  expect(container.querySelector('.page-title')?.textContent).toBe('Overview')
  expect(container.innerHTML).toMatch(/3 projects, 3 with AI checks/)
})

test('/projects redirects to Overview table view', async () => {
  const { container, router } = await renderRoute('/projects')
  expect(router.state.location.pathname).toBe('/')
  expect(router.state.location.search.overviewView).toBe('table')
  expect(container.querySelector('.page-title')?.textContent).toBe('Overview')
  expect(screen.getByRole('radio', { name: 'Table' }).getAttribute('aria-checked')).toBe('true')
})

test('an unmatched address offers a working project recovery link', async () => {
  const { router } = await renderRoute('/missing-dashboard/example')
  expect(screen.getByRole('heading', { name: 'Page not found', exact: true })).toBeTruthy()
  fireEvent.click(screen.getByRole('link', { name: 'View projects', exact: true }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/'))
  expect(router.state.location.search.overviewView).toBe('table')
  expect(await screen.findByRole('heading', { name: 'Overview', exact: true })).toBeTruthy()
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

test('/runs switches views in the URL, excludes probe runs, and highlights a linked run', async () => {
  const fixture = createDashboardFixture()
  const seed = fixture.dashboard.runs.find(run => run.projectId === 'project_citypoint' && run.status === RunStatuses.completed)!
  const checks = Array.from({ length: 4 }, (_, index) => runDtoSchema.parse({
    projectId: seed.projectId, kind: seed.kind, status: seed.status, trigger: RunTriggers.manual,
    id: `check-${index}`, location: `Market ${index}`,
    createdAt: new Date(Date.now() - (4 - index) * 86_400_000).toISOString(),
  }))
  const requests: URL[] = []
  const restore = mockFetch(url => {
    const request = new URL(url)
    const path = decodeURIComponent(request.pathname)
    if (path === '/api/v1/projects') return jsonResponse(fixture.dashboard.projects.map(item => item.project))
    if (path === '/api/v1/status') return jsonResponse({ projects: [] })
    if (path === '/api/v1/runs/run_citypoint_queued_20260309') {
      const queuedRun = fixture.dashboard.runs.find(r => r.id === 'run_citypoint_queued_20260309')!
      return jsonResponse(runDetailDtoSchema.parse({ ...queuedRun, snapshots: [] }))
    }
    if (path === '/api/v1/projects/Citypoint Dental NYC/runs') {
      requests.push(request)
      const kind = request.searchParams.get('kind')
      if (kind === RunKinds['site-audit']) {
        return jsonResponse(fixture.dashboard.runs.filter(r => r.projectId === seed.projectId && r.kind === RunKinds['site-audit']))
      }
      if (request.searchParams.has('excludeKinds')) return jsonResponse([])
      return jsonResponse([...fixture.dashboard.runs.filter(r => r.projectId === seed.projectId && r.kind === RunKinds['answer-visibility']), ...checks])
    }
    if (/^\/api\/v1\/projects\/[^/]+\/runs$/.test(path)) return jsonResponse([])
    if (/^\/api\/v1\/projects\/[^/]+\/schedules$/.test(path)) return jsonResponse([])
    return jsonResponse({ error: { message: 'No detail needed for this navigation check' } }, 503)
  })
  onTestFinished(restore)
  const { router } = await renderRoute('/runs')
  await waitFor(() => expect(requests.some(req => req.searchParams.get('includeProbe') === 'false')).toBe(true))

  fireEvent.click(screen.getByRole('radio', { name: 'Agent Readiness' }))
  await waitFor(() => expect(router.state.location.search.runsView).toBe('scans'))
  await waitFor(() => expect(requests.at(-1)?.searchParams.get('kind')).toBe(RunKinds['site-audit']))

  fireEvent.click(screen.getByRole('radio', { name: 'Data updates' }))
  await waitFor(() => expect(router.state.location.search.runsView).toBe('updates'))
  await waitFor(() => expect(requests.at(-1)?.searchParams.has('excludeKinds')).toBe(true))

  fireEvent.click(screen.getByRole('radio', { name: 'AI checks' }))
  await waitFor(() => expect(router.state.location.search.runsView).toBeUndefined())

  await act(async () => {
    await router.navigate({ to: '/runs', search: { runId: 'run_citypoint_queued_20260309' } })
  })
  const table = await screen.findByRole('table')
  await waitFor(() => {
    const highlighted = table.querySelector('[data-highlighted="true"]')
    expect(highlighted).not.toBeNull()
    expect(highlighted!.textContent).toMatch(/Queued/)
  })
})

test('run history errors show a readable message and retry the saved read', async () => {
  const fixture = createDashboardFixture()
  let unavailable = true
  const restore = mockFetch(url => {
    const path = decodeURIComponent(pathOf(url).split('?')[0]!)
    if (path === '/api/v1/projects') return jsonResponse(fixture.dashboard.projects.map(item => item.project))
    if (path === '/api/v1/status') return jsonResponse({ projects: [] })
    if (/^\/api\/v1\/projects\/[^/]+\/runs$/.test(path)) {
      if (unavailable) {
        return jsonResponse({ error: { code: 'UNAVAILABLE', message: 'Run history is temporarily unavailable.' } }, 503)
      }
      const projectName = path.split('/')[4]
      const project = fixture.dashboard.projects.find(item => item.project.name === projectName)?.project
      return jsonResponse(fixture.dashboard.runs.filter(r => r.projectId === project?.id && r.kind === RunKinds['answer-visibility']))
    }
    if (/^\/api\/v1\/projects\/[^/]+\/schedules$/.test(path)) return jsonResponse([])
    if (path === '/api/v1/runs') return jsonResponse([])
    return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Not needed for this test' } }, 404)
  })
  onTestFinished(restore)
  await renderRoute('/runs')
  expect(await screen.findByText('Run history is temporarily unavailable.', { exact: true })).toBeTruthy()
  unavailable = false
  fireEvent.click(screen.getByRole('button', { name: 'Try again', exact: true }))
  const table = await screen.findByRole('table')
  expect(within(table).getByText('Citypoint Dental NYC')).toBeTruthy()
  expect(screen.queryByText('Runs could not be loaded')).toBeNull()
})

test('/settings renders the settings page', async () => {
  await renderRoute('/settings')
  expect(await screen.findByRole('heading', { level: 1, name: 'Settings' })).toBeTruthy()
})

test('pages without a menu item still name themselves', async () => {
  onTestFinished(mockFetch(() => jsonResponse({ error: { message: 'Not needed for titles' } }, 503)))
  // A desktop screen, so the app draws its sidebar and the page shows its own title.
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  onTestFinished(() => { vi.unstubAllGlobals() })
  const { router } = await renderRoute('/projects/project_citypoint/discovery')
  expect(await screen.findByRole('heading', { level: 1, name: 'Queries' })).toBeTruthy()
  await act(async () => { await router.navigate({ to: '/projects/project_citypoint/portfolio' as never }) })
  expect(await screen.findByRole('heading', { level: 1, name: 'Advanced measurement setup' })).toBeTruthy()
})

test('Journeys is a project tab with no global page or sidebar link', async () => {
  const restore = mockFetch(() => jsonResponse({ error: { message: 'Not needed for navigation' } }, 503))
  onTestFinished(restore)
  const { router } = await renderRoute('/projects/project_citypoint/journeys')
  expect(await screen.findByRole('radiogroup', { name: 'Journey view' })).toBeTruthy()
  const links = screen.getAllByRole('link', { name: 'Journeys', exact: true })
  expect(links).toHaveLength(1)
  expect(links[0]!.getAttribute('href')).toMatch(/^\/projects\/[^/]+\/journeys$/)
  await act(async () => { await router.navigate({ to: '/journeys' as never }) })
  expect(screen.queryByRole('radiogroup', { name: 'Journey view' })).toBeNull()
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

// ── Search ──

test('Search lists every page of the project in the sidebar’s order, and the keyboard opens one', async () => {
  localStorage.setItem('canonry:menu', JSON.stringify({ main: ['queries', 'overview'], more: ['history'] }))
  onTestFinished(() => localStorage.removeItem('canonry:menu'))
  const { router } = await renderRoute('/projects/project_citypoint')
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
  const panel = within(await screen.findByRole('dialog', { name: 'Search' }))
  const pages = () => within(panel.getByRole('region', { name: 'In Citypoint Dental NYC' })).getAllByRole('button').map(page => page.textContent)
  // The reader moved Queries to the top. Every page is there, also those under More reports.
  expect(pages()).toEqual(['Queries', 'AI Visibility', 'Agent Readiness', 'Search engines', 'Activity', 'Server traffic', 'Competitors',
    'Change history', 'Rankings', 'Conversions', 'Local presence', 'Journeys', 'Backlinks', 'Project settings'])

  const field = panel.getByRole('searchbox', { name: 'Search projects, pages and queries' })
  fireEvent.keyDown(field, { key: 'ArrowDown' })
  expect(document.activeElement?.textContent).toContain('Citypoint Dental NYC')
  fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
  expect(document.activeElement).toBe(field)

  fireEvent.change(field, { target: { value: 'rank' } })
  expect(pages()).toEqual(['Rankings'])
  fireEvent.keyDown(field, { key: 'Enter' })
  await waitFor(() => expect(router.state.location.pathname).toBe('/projects/Citypoint Dental NYC/seo-data'))
  expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull()
})

test.each([
  { showResourceLinks: undefined, found: true },
  { showResourceLinks: false, found: false },
])('Search and the account menu lead to the documentation unless the operator hides outside links ($showResourceLinks)', async ({ showResourceLinks, found }) => {
  window.__CANONRY_CONFIG__ = { dashboard: { showResourceLinks } } as typeof window.__CANONRY_CONFIG__
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  onTestFinished(() => { delete window.__CANONRY_CONFIG__; vi.unstubAllGlobals() })
  await renderRoute('/projects/project_citypoint')
  const address = (link: HTMLElement | null) => link?.getAttribute('href') ?? null
  const docs = found ? 'https://docs.canonry.ai/' : null

  fireEvent.click(await screen.findByRole('button', { name: /Workspace admin/ }))
  const menu = within(await screen.findByRole('menu', { name: 'Account menu' }))
  expect(address(menu.queryByRole('menuitem', { name: 'Documentation' }))).toBe(docs)
  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })

  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  const panel = within(await screen.findByRole('dialog', { name: 'Search' }))
  expect(address(panel.queryByRole('link', { name: 'Documentation' }))).toBe(docs)
  // Somebody who types "help" finds it, or reads that nothing matches.
  fireEvent.change(panel.getByRole('searchbox'), { target: { value: 'help' } })
  expect(address(panel.queryByRole('link', { name: 'Documentation' }))).toBe(docs)
  if (found) expect(panel.queryByText('No matches')).toBeNull()
  else expect(await panel.findByText('No matches')).toBeTruthy()
})

// ── Project tab navigation ──

test('/projects/$id/search-console renders the search engines tab', async () => {
  const { container, router } = await renderRoute('/projects/project_citypoint/search-console')
  expect((await screen.findByRole('tab', { name: 'Google' })).getAttribute('aria-selected')).toBe('true')
  const nav = container.querySelector('.project-subnav')
  const tabs = [...(nav?.querySelectorAll('.project-subnav-link') ?? [])]
    .filter(link => !link.closest('.project-subnav-measure'))
    .map(link => link.textContent?.trim())
  // Search engines follows AI Visibility; Queries closes the row.
  expect(tabs.slice(0, 2)).toEqual(['AI Visibility', 'Search engines'])
  expect(tabs.at(-2)).toBe('Queries')
  expect(container.querySelector('.project-subnav-current')?.textContent).toBe('Search engines')

  // The engine shown first stays out of the address, also after someone comes back to it.
  for (const [engine, kept] of [['Bing', { searchEngine: 'bing' }], ['Google', {}]] as const) {
    fireEvent.click(await screen.findByRole('tab', { name: engine }))
    await waitFor(() => expect(router.state.location.search).toEqual(kept))
  }
})

test.each([
  { connected: true, says: 'a refresh' },
  { connected: false, says: 'no refresh, which would have nothing to read' },
])('Search engines with a connected engine: $connected offers $says', async ({ connected }) => {
  onTestFinished(mockFetch(url => {
    const path = pathOf(url).split('?')[0]!
    if (path.endsWith('/bing/status')) return jsonResponse({ connected, domain: 'citypoint.example', siteUrl: connected ? 'https://citypoint.example/' : null })
    if (path.endsWith('/google/connections')) return jsonResponse([])
    return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Not needed for this test' } }, 404)
  }))
  await renderRoute('/projects/project_citypoint/search-console')
  // Google's report asks for the same connections, so its answer means that the page has them too.
  expect(await screen.findByText('Google Search Console is not connected')).toBeTruthy()
  const refresh = screen.queryByRole('button', { name: 'Refresh search data' })
  expect(refresh === null).toBe(!connected)
  if (refresh) expect((refresh as HTMLButtonElement).disabled).toBe(false)
})

test('/projects/$id/conversions switches to Google Ads, and Back and a new visit bring the choice back', async () => {
  const { container, router } = await renderRoute('/projects/project_citypoint/conversions')
  expect(container.innerHTML).toMatch(/Citypoint Dental NYC/)
  const report = (name: string) => screen.findByRole('radio', { name })
  expect((await report('Key events')).getAttribute('aria-checked')).toBe('true')

  const pages = router.history.length
  fireEvent.click(await report('Google Ads'))
  await waitFor(async () => expect((await report('Google Ads')).getAttribute('aria-checked')).toBe('true'))
  expect(router.state.location.search.conversionsReport).toBe('ads')
  // Back leaves the page, it does not undo the choice.
  expect(router.history.length).toBe(pages)

  await act(() => router.navigate({ to: '/runs' }))
  await act(async () => { router.history.back() })
  await waitFor(async () => expect((await report('Google Ads')).getAttribute('aria-checked')).toBe('true'))

  // The normal choice stays out of the address, and one the page does not offer reads as the normal one.
  fireEvent.click(await report('Key events'))
  await waitFor(() => expect(router.state.location.search.conversionsReport).toBeUndefined())
  await act(() => router.navigate({ to: '.', search: { conversionsReport: 'nothing-like-it' } }))
  expect((await report('Key events')).getAttribute('aria-checked')).toBe('true')
})

test('Competitors counts the answers of the engine picked on AI Visibility', async () => {
  const reads: URL[] = []
  onTestFinished(mockFetch(url => { reads.push(new URL(url)); return jsonResponse({ error: { message: 'not needed here' } }, 503) }))
  const { container } = await renderRoute('/projects/project_citypoint?measurementProvider=gemini&measurementModel=gemini-3.8-flash')
  expect(await screen.findByRole('button', { name: /Gemini, gemini-3\.8-flash/ })).toBeTruthy()
  fireEvent.click([...container.querySelectorAll<HTMLAnchorElement>('.project-subnav a')].find(link => link.textContent?.trim() === 'Competitors')!)
  await waitFor(() => expect(reads.some(read => read.pathname.endsWith('/analytics/competitors')
    && read.searchParams.get('provider') === 'gemini' && read.searchParams.get('model') === 'gemini-3.8-flash')).toBe(true))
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

test('scan selection follows browser history and View latest scan clears only the scan pin', async () => {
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
  await screen.findByText('Error on first scan')
  await act(async () => {
    await router.navigate({
      to: '/projects/$projectName/agent-readiness',
      params: { projectName: 'project_citypoint' },
      search: previous => ({ ...previous, siteHealthRunId: 'second' }),
    })
  })
  await screen.findByText('Error on second scan')
  expect(router.state.location.search.siteHealthRunId).toBe('second')
  await act(async () => router.history.back())
  await screen.findByText('Error on first scan')
  await act(async () => router.history.forward())
  await screen.findByText('Error on second scan')
  await act(async () => {
    await router.navigate({
      to: '/projects/$projectName/agent-readiness',
      params: { projectName: 'project_citypoint' },
      search: previous => ({ ...previous, siteHealthRunId: 'missing' }),
    })
  })
  await screen.findByText('Selected scan unavailable')
  fireEvent.click(screen.getByRole('button', { name: 'View latest scan' }))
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
    if (path === '/api/v1/status') return jsonResponse({ projects: [] })
    if (path === '/api/v1/runs') {
      return jsonResponse(runs.filter(run => projects.some(project => project.id === run.projectId)
        && (!url.searchParams.has('kind') || run.kind === url.searchParams.get('kind'))))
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
      if (endpoint === 'runs') {
        const kind = url.searchParams.get('kind')
        const excludeKinds = url.searchParams.getAll('excludeKinds').flatMap(v => v.split(','))
        return jsonResponse(runs.filter(run => run.projectId === project.id
          && (!kind || run.kind === kind)
          && !excludeKinds.includes(run.kind)))
      }
      if (['queries', 'schedules', 'notifications', 'google/connections'].includes(endpoint ?? '')) return jsonResponse([])
    }
    return jsonResponse({ error: { code: 'NOT_FOUND', message: `Unavailable ${path}` } }, 404)
  })
  onTestFinished(restore)
  const queryClient = createQueryClient()
  queryClient.setDefaultOptions({ queries: { retry: false, staleTime: Infinity, refetchOnWindowFocus: false } })
  onTestFinished(() => queryClient.clear())
  const router = createAppRouter(queryClient, { initialEntries: ['/runs?runsView=scans'] })
  await router.load()
  const { unmount } = render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>)
  onTestFinished(unmount)

  const runsTable = () => within(screen.getByRole('table'))
  await waitFor(() => {
    expect(runsTable().getByText('Alpha')).toBeTruthy()
    expect(runsTable().getByText('Failed')).toBeTruthy()
  })
  await act(async () => { await router.navigate({ to: '/projects/$projectName/settings', params: { projectName: 'alpha' } }) })
  const deleteTrigger = await screen.findByRole('button', { name: 'Delete project', exact: true })
  await waitFor(() => expect(queryClient.isFetching()).toBe(0))
  fireEvent.click(deleteTrigger)
  const confirmPanel = document.getElementById('p-gone-panel')!
  fireEvent.click(within(confirmPanel).getByRole('button', { name: 'Delete project', exact: true }))

  await waitFor(() => expect(deletes).toEqual(['/api/v1/projects/alpha']))
  await waitFor(() => expect(router.state.location.pathname).toBe(lastProject ? '/setup' : '/'))
  await waitFor(() => expect(screen.queryByRole('button', { name: /Switch project, current project Alpha/ })).toBeNull())
  expect(queryClient.getQueryData<Array<{ name: string }>>(projectsCacheKey)?.map(project => project.name))
    .toEqual(lastProject ? [] : ['beta'])
  if (!lastProject) {
    const picker = screen.getByRole('button', { name: 'Switch project, current project Beta' })
    fireEvent.click(picker)
    const menu = screen.getByRole('menu', { name: 'Projects' })
    expect(within(menu).getByRole('menuitem', { name: 'Beta', exact: true })).toBeTruthy()
    expect(within(menu).queryByRole('menuitem', { name: 'Alpha', exact: true })).toBeNull()
    await act(async () => { await router.navigate({ to: '/runs', search: { runsView: 'updates' } }) })
    await waitFor(() => {
      expect(runsTable().getByText('Beta')).toBeTruthy()
      expect(runsTable().getByText('Failed')).toBeTruthy()
      expect(runsTable().queryByText('Alpha')).toBeNull()
    })
    fireEvent.click(screen.getByRole('button', { name: 'Open navigation' }))
    const navigation = within(await screen.findByRole('dialog', { name: 'Navigation' }))
    fireEvent.click(navigation.getByRole('button', { name: 'Switch project, current project Beta' }))
    const mobileMenu = navigation.getByRole('menu', { name: 'Projects' })
    expect(within(mobileMenu).getByRole('menuitem', { name: 'Beta', exact: true })).toBeTruthy()
    expect(within(mobileMenu).queryByRole('menuitem', { name: 'Alpha', exact: true })).toBeNull()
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

// ── Inline run focus via search params ──

test('/runs?runId= opens and highlights the matching run inline', async () => {
  const fixture = createDashboardFixture()
  const runId = 'run_citypoint_queued_20260309'
  const run = fixture.dashboard.runs.find(item => item.id === runId)!
  const restore = mockFetch(url => {
    const path = decodeURIComponent(pathOf(url).split('?')[0]!)
    if (path === '/api/v1/projects') return jsonResponse(fixture.dashboard.projects.map(item => item.project))
    if (path === `/api/v1/runs/${runId}`) return jsonResponse(runDetailDtoSchema.parse({ ...run, snapshots: [] }))
    if (path === '/api/v1/projects/Citypoint Dental NYC/runs') {
      return jsonResponse(fixture.dashboard.runs.filter(r => r.projectId === 'project_citypoint' && r.kind === run.kind))
    }
    if (/^\/api\/v1\/projects\/[^/]+\/runs$/.test(path)) return jsonResponse([])
    if (/^\/api\/v1\/projects\/[^/]+\/schedules$/.test(path)) return jsonResponse([])
    if (path === '/api/v1/status') return jsonResponse({ projects: [] })
    if (path === '/api/v1/runs') return jsonResponse([])
    return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Not needed for this test' } }, 404)
  })
  onTestFinished(restore)
  await renderRoute(`/runs?runId=${runId}`)
  const table = await screen.findByRole('table')
  await waitFor(() => {
    const highlighted = table.querySelector('[data-highlighted="true"]')
    expect(highlighted).not.toBeNull()
    expect(highlighted!.textContent).toMatch(/Queued/)
  })
})

// ── Browser back/forward ──

test('back/forward navigation works via router history', async () => {
  const { router, container } = await renderRoute('/')

  // Navigate to /runs
  await act(async () => {
    await router.navigate({ to: '/runs' })
  })
  await waitFor(() => {
    expect(container.innerHTML).toMatch(/AI checks/)
  })

  // Navigate to /settings
  await act(async () => {
    await router.navigate({ to: '/settings' })
  })
  await waitFor(() => {
    expect(container.innerHTML).toMatch(/For every project/)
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

test('activity bots filter redirects to /traffic for operators but stays on /activity in embeds', async () => {
  const prevConfig = (globalThis as { __CANONRY_CONFIG__?: unknown }).__CANONRY_CONFIG__
  onTestFinished(() => {
    if (prevConfig === undefined) delete (globalThis as { __CANONRY_CONFIG__?: unknown }).__CANONRY_CONFIG__
    else (globalThis as { __CANONRY_CONFIG__?: unknown }).__CANONRY_CONFIG__ = prevConfig
  })

  // Operator mode redirects to /traffic
  delete (globalThis as { __CANONRY_CONFIG__?: unknown }).__CANONRY_CONFIG__
  const { router: operatorRouter } = await renderRoute('/projects/project_citypoint/activity?activityReport=bots')
  expect(operatorRouter.state.location.pathname).toBe('/projects/project_citypoint/traffic')
  cleanup()

  // Embed mode stays on /activity
  ;(globalThis as { __CANONRY_CONFIG__?: unknown }).__CANONRY_CONFIG__ = {
    embed: { enabled: true, projectTabs: ['overview', 'activity'] },
  }
  const { router: embedRouter } = await renderRoute('/projects/project_citypoint/activity?activityReport=bots')
  expect(embedRouter.state.location.pathname).toBe('/projects/project_citypoint/activity')
})
