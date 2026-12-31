import { afterEach, beforeAll, expect, onTestFinished, test } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createMemoryHistory, createRootRoute, createRoute, createRouter, RouterProvider } from '@tanstack/react-router'

import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { AccountProvider, type ApiKeyAccess } from '../src/contexts/account-context.js'
import { OverviewPage } from '../src/pages/OverviewPage.js'
import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { preloadShellDetails } from '../src/App.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

beforeAll(async () => { await preloadShellDetails() })

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
  window.localStorage.clear()
})

async function renderProjects(
  apiKey?: ApiKeyAccess,
  emptyPortfolio = false,
  configure?: (fixture: ReturnType<typeof createDashboardFixture>) => void,
) {
  const fixture = createDashboardFixture({ emptyPortfolio })
  if (emptyPortfolio) {
    fixture.dashboard.projects = []
    fixture.dashboard.portfolioOverview.projects = []
  }
  configure?.(fixture)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/projects'] })
  await router.load()
  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={null} apiKey={apiKey}>
        <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
          <RouterProvider router={router} />
        </DashboardProvider>
      </AccountProvider>
    </QueryClientProvider>,
  )
  return { fixture, router }
}

function mockPortfolioRoutes(
  projectsList: unknown[],
  requests?: Array<{ path: string; method: string }>,
) {
  return mockFetch((url, init) => {
    const path = pathOf(url)
    const pathname = path.split('?')[0]!
    requests?.push({ path, method: init?.method ?? 'GET' })
    if (pathname === '/api/v1/projects') return jsonResponse(projectsList)
    if (pathname === '/api/v1/runs/attention') return jsonResponse({ since: '2026-08-10T00:00:00.000Z', items: [] })
    if (pathname.startsWith('/api/v1/runs')) return jsonResponse([])
    if (pathname === '/api/v1/status') return jsonResponse({ projects: [] })
    return jsonResponse({})
  })
}

test('routes /projects to Overview Table view and opens Add a project without starting work', async () => {
  window.__CANONRY_CONFIG__ = { dashboard: { onboardingMode: 'legacy' } }
  const projects = createDashboardFixture().dashboard.projects.map(entry => entry.project)
  const requests: Array<{ path: string; method: string }> = []
  const restore = mockPortfolioRoutes(projects, requests)
  onTestFinished(restore)
  const { router } = await renderProjects(undefined, false)

  await waitFor(() => expect(router.state.location.pathname).toBe('/'))
  expect(router.state.location.search).toEqual({ overviewView: 'table' })
  expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeTruthy()
  const addLink = await screen.findByRole('link', { name: 'Add project' })
  fireEvent.click(addLink)

  await waitFor(() => expect(router.state.location.pathname).toBe('/setup'))
  expect(router.state.location.search).toEqual({ experience: 'platform' })
  expect(await screen.findByRole('heading', { level: 1, name: 'Add a project' })).toBeTruthy()
  expect(screen.getByLabelText('Website URL')).toBeTruthy()
  expect(screen.getByLabelText('Brand name')).toBeTruthy()
  expect(screen.queryByLabelText('Canonical domain')).toBeNull()
  expect(requests.filter(request => request.method !== 'GET' && request.path !== '/api/v1/telemetry/onboarding')).toEqual([])
})

test('redirects an empty portfolio to the first setup without starting work', async () => {
  const requests: Array<{ path: string; method: string }> = []
  const restore = mockPortfolioRoutes([], requests)
  onTestFinished(restore)
  const { router } = await renderProjects(undefined, true)

  await waitFor(() => expect(router.state.location.pathname).toBe('/setup'))
  expect(await screen.findByRole('heading', { level: 1, name: 'Set up your first project' })).toBeTruthy()
  expect(screen.getByLabelText('Website URL')).toBeTruthy()
  expect(requests.filter(request => request.method !== 'GET' && request.path !== '/api/v1/telemetry/onboarding')).toEqual([])
})

test('hides instance project creation on Overview from a project-scoped write key', async () => {
  const restore = mockPortfolioRoutes(createDashboardFixture().dashboard.projects.map(entry => entry.project))
  onTestFinished(restore)

  await renderProjects({
    id: 'project-writer',
    scopes: ['*'],
    projectId: 'project_citypoint',
    readOnly: false,
  })

  expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Add project' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Add project' })).toBeNull()
})

test.each([
  ['read-only', { id: 'reader', scopes: ['read'], projectId: null, readOnly: true }],
  ['narrow', { id: 'ads-writer', scopes: ['ads.write'], projectId: null, readOnly: false }],
] as const)('hides project and YAML write affordances on Overview from a %s key', async (_label, apiKey) => {
  const restore = mockPortfolioRoutes(createDashboardFixture().dashboard.projects.map(entry => entry.project))
  onTestFinished(restore)

  await renderProjects(apiKey)

  expect(await screen.findByRole('heading', { level: 1, name: 'Overview' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Add project' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Add project' })).toBeNull()
  expect(screen.queryByRole('textbox', { name: 'Configuration YAML' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull()
})

test('does not offer project creation in a read-only empty state', async () => {
  const restore = mockPortfolioRoutes([])
  onTestFinished(restore)

  const readOnlyKey: ApiKeyAccess = {
    id: 'reader',
    scopes: ['read'],
    projectId: null,
    readOnly: true,
  }
  await renderProjects(readOnlyKey, true)
  expect(await screen.findByRole('heading', { name: 'Setup is for administrators' })).toBeTruthy()
  expect(screen.queryByLabelText('Website URL')).toBeNull()
  expect(screen.queryByRole('link', { name: 'Add a project' })).toBeNull()

  // Also verify OverviewPage's empty state directly hides project creation from read-only accounts.
  cleanup()
  const emptyFixture = createDashboardFixture({ emptyPortfolio: true })
  emptyFixture.dashboard.projects = []
  emptyFixture.dashboard.portfolioOverview.projects = []
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const root = createRootRoute()
  const emptyOverview = createRoute({ getParentRoute: () => root, path: '/', component: OverviewPage })
  const emptyRouter = createRouter({
    routeTree: root.addChildren([emptyOverview]),
    history: createMemoryHistory({ initialEntries: ['/'] }),
  })
  await emptyRouter.load()
  render(
    <QueryClientProvider client={client}>
      <AccountProvider account={null} apiKey={readOnlyKey}>
        <DashboardProvider value={{ dashboard: emptyFixture.dashboard, health: emptyFixture.health }}>
          <RouterProvider router={emptyRouter} />
        </DashboardProvider>
      </AccountProvider>
    </QueryClientProvider>,
  )
  expect(await screen.findByRole('heading', { name: 'No projects yet' })).toBeTruthy()
  expect(screen.queryByRole('link', { name: 'Add a project' })).toBeNull()
})

function withMentionCoverage(measured: boolean) {
  return (fixture: ReturnType<typeof createDashboardFixture>) => {
    const firstCmd = fixture.dashboard.projects[0]!
    const firstOverview = fixture.dashboard.portfolioOverview.projects[0]!
    firstCmd.mentionSummary.value = '99.9%'
    const populations = [
      {
        queryClass: 'non-brand' as const,
        queryCount: 2,
        answerCount: 4,
        mentionCoverage: measured
          ? { numerator: 1, denominator: 4, rate: 0.25 }
          : { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' as const },
        citationCoverage: { numerator: 0, denominator: 4, rate: 0 },
      },
      {
        queryClass: 'branded' as const,
        queryCount: 1,
        answerCount: 2,
        mentionCoverage: { numerator: 2, denominator: 2, rate: 1 },
        citationCoverage: { numerator: 0, denominator: 2, rate: 0 },
      },
    ]
    firstCmd.mentionCoverage = {
      selection: {
        mode: 'simple', queryClass: 'all', scope: { id: 'project', label: 'Project', kind: 'project', targetCount: 1 },
        provider: null, model: null, location: { kind: 'all' }, time: { from: null, to: null }, revision: null,
        run: { id: 'completed', explicit: false }, provenance: { kind: 'frozen-simple', definitionRevision: null },
        measurement: { state: 'measured', activeRevision: null, measuredRevision: null, awaitingSweep: false, pendingAssignmentCount: 0, completedAt: '2026-11-06T12:00:00Z' },
        availability: { state: 'available' },
      },
      populations,
    }
    firstOverview.mentionPopulations = populations
    firstOverview.providerCoverage = undefined
    fixture.dashboard.projects = [firstCmd]
    fixture.dashboard.portfolioOverview.projects = [firstOverview]
  }
}

test.each([true, false])('Overview table renders server coverage (measured=%s) without pooling branded evidence or using a legacy score', async measured => {
  const restore = mockPortfolioRoutes([createDashboardFixture().dashboard.projects[0]!.project])
  onTestFinished(restore)
  const { fixture } = await renderProjects(undefined, false, withMentionCoverage(measured))

  const table = await screen.findByRole('table')
  expect(within(table).getByRole('button', { name: 'Mentioned' })).toBeTruthy()
  const project = fixture.dashboard.projects[0]!.project
  const row = within(table).getByRole('link', { name: project.displayName || project.name }).closest('tr')!
  const mentionedCell = row.cells[1]!
  expect(mentionedCell.textContent).toBe(measured ? '25.0% · non-brand queries' : 'Not measured · non-brand queries')
  expect(mentionedCell.querySelector('.sr-only')?.textContent).toBe(' · non-brand queries')
  expect(mentionedCell.querySelector('.tabular-nums')?.getAttribute('title')).toBe(measured ? '1 of 4 non-brand answers' : '')
  expect(row.textContent).not.toContain('null')
  expect(row.textContent).not.toContain('99.9%')
  expect(mentionedCell.querySelector('.border, .rounded-md, .rounded-full')).toBeNull()

  // Switching Query type to Branded reads branded coverage separately in place without navigating away.
  fireEvent.click(screen.getByRole('radio', { name: 'Branded' }))
  expect(mentionedCell.textContent).toBe('100% · branded queries')
  expect(mentionedCell.querySelector('.tabular-nums')?.getAttribute('title')).toBe('2 of 2 branded answers')
})
