import { afterEach, beforeAll, expect, onTestFinished, test } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'

import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { AccountProvider, type ApiKeyAccess } from '../src/contexts/account-context.js'
import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { preloadAllLazyRoutes } from '../src/router/routes.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

beforeAll(async () => {
  await preloadAllLazyRoutes()
})

afterEach(() => {
  cleanup()
  delete window.__CANONRY_CONFIG__
})

async function renderProjects(apiKey?: ApiKeyAccess, emptyPortfolio = false, configure?: (fixture: ReturnType<typeof createDashboardFixture>) => void) {
  const fixture = createDashboardFixture({ emptyPortfolio })
  if (emptyPortfolio) fixture.dashboard.projects = []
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

test.each([
  { emptyPortfolio: false, action: 'Add project', title: 'Add a project' },
  // With nothing tracked yet, adding the first project is the install's first setup.
  { emptyPortfolio: true, action: 'Add a project', title: 'Set up Canonry' },
])('routes $action to the website form, past the legacy wizard, without starting work (empty=$emptyPortfolio)', async ({ emptyPortfolio, action, title }) => {
  window.__CANONRY_CONFIG__ = { dashboard: { onboardingMode: 'legacy' } }
  const projects = emptyPortfolio ? [] : createDashboardFixture().dashboard.projects.map(entry => entry.project)
  const requests: Array<{ path: string; method: string }> = []
  const restore = mockFetch((url, init) => {
    const path = pathOf(url)
    requests.push({ path, method: init?.method ?? 'GET' })
    if (path === '/api/v1/projects') return jsonResponse(projects)
    return jsonResponse({})
  })
  onTestFinished(restore)
  const { router } = await renderProjects(undefined, emptyPortfolio)

  // The header's action reads the same however many projects there are.
  expect(await screen.findByRole('button', { name: 'Add project' })).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: action }))

  await waitFor(() => expect(router.state.location.pathname).toBe('/setup'))
  expect(router.state.location.search).toEqual({ experience: 'platform' })
  expect(await screen.findByRole('heading', { level: 1, name: title })).toBeTruthy()
  expect(screen.getByLabelText('Website URL')).toBeTruthy()
  expect(screen.getByLabelText('Brand name')).toBeTruthy()
  expect(screen.queryByLabelText('Canonical domain')).toBeNull()
  expect(requests.filter(request => request.method !== 'GET' && request.path !== '/api/v1/telemetry/onboarding')).toEqual([])
})

test('hides instance project creation from a project-scoped write key', async () => {
  const restore = mockFetch(() => jsonResponse({}))
  onTestFinished(restore)

  await renderProjects({
    id: 'project-writer',
    scopes: ['*'],
    projectId: 'project_citypoint',
    readOnly: false,
  })

  expect(await screen.findByRole('heading', { name: 'Projects' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Add project' })).toBeNull()
  fireEvent.click(screen.getByText('Import configuration'))
  expect(screen.getByRole('textbox', { name: 'Configuration YAML' })).toBeTruthy()
})

test.each([
  ['read-only', { id: 'reader', scopes: ['read'], projectId: null, readOnly: true }],
  ['narrow', { id: 'ads-writer', scopes: ['ads.write'], projectId: null, readOnly: false }],
] as const)('hides project and YAML write affordances from a %s key', async (_label, apiKey) => {
  const restore = mockFetch(() => jsonResponse({}))
  onTestFinished(restore)

  await renderProjects(apiKey)

  expect(await screen.findByRole('heading', { name: 'Projects' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Add project' })).toBeNull()
  expect(screen.queryByRole('textbox', { name: 'Configuration YAML' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull()
})

test('does not offer project creation in a read-only empty state', async () => {
  const restore = mockFetch(() => jsonResponse({}))
  onTestFinished(restore)

  await renderProjects({
    id: 'reader',
    scopes: ['read'],
    projectId: null,
    readOnly: true,
  }, true)

  expect(await screen.findByRole('heading', { name: 'No projects yet' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Add a project' })).toBeNull()
})


function withMentionCoverage(measured: boolean) {
  return (fixture: ReturnType<typeof createDashboardFixture>) => {
    fixture.dashboard.projects = [fixture.dashboard.projects[0]!]
    fixture.dashboard.projects[0]!.mentionSummary.value = '99.9%'
    fixture.dashboard.projects[0]!.mentionCoverage = {
      selection: {
        mode: 'simple', queryClass: 'all', scope: { id: 'project', label: 'Project', kind: 'project', targetCount: 1 },
        provider: null, model: null, location: { kind: 'all' }, time: { from: null, to: null }, revision: null,
        run: { id: 'completed', explicit: false }, provenance: { kind: 'frozen-simple', definitionRevision: null },
        measurement: { state: 'measured', activeRevision: null, measuredRevision: null, awaitingSweep: false, pendingAssignmentCount: 0, completedAt: '2026-11-06T12:00:00Z' },
        availability: { state: 'available' },
      },
      populations: [
        { queryClass: 'non-brand', queryCount: 2, answerCount: 4, mentionCoverage: measured ? { numerator: 1, denominator: 4, rate: 0.25 } : { numerator: null, denominator: null, rate: null, reason: 'evidence-incomplete' }, citationCoverage: { numerator: 0, denominator: 4, rate: 0 } },
        { queryClass: 'branded', queryCount: 1, answerCount: 2, mentionCoverage: { numerator: 2, denominator: 2, rate: 1 }, citationCoverage: { numerator: 0, denominator: 2, rate: 0 } },
      ],
    }
  }
}

test.each([true, false])('Projects renders server coverage (measured=%s) without pooling branded evidence or using a legacy score', async measured => {
  const restore = mockFetch(() => jsonResponse({}))
  onTestFinished(restore)
  const { fixture } = await renderProjects(undefined, false, withMentionCoverage(measured))
  expect(await screen.findByRole('columnheader', { name: 'Mentions · non-brand' })).toBeTruthy()
  const project = fixture.dashboard.projects[0]!.project
  const row = within(screen.getByRole('table')).getByRole('link', { name: project.displayName || project.name }).closest('tr')!
  expect(row.textContent).toContain(measured ? '25.0%' : 'Not measured')
  if (measured) expect(row.textContent).toContain('1 of 4 answers')
  expect(row.textContent).not.toContain('null')
  expect(row.textContent).not.toContain('99.9%')
  expect(screen.getByText('Branded queries').closest('details')!.textContent).toContain('100% · 2 of 2 answers')
  // The rate is a figure in a column, set as tabular text, never a status pill.
  const coverageCell = row.cells[2]!
  const figure = coverageCell.firstElementChild!
  expect(figure.textContent).toBe(measured ? '25.0% · non-brand queries' : 'Not measured · non-brand queries')
  expect(figure.querySelector('.sr-only')!.textContent).toBe(' · non-brand queries')
  expect(figure.classList.contains('tabular-nums')).toBe(true)
  expect(coverageCell.querySelector('.border, .rounded-md, .rounded-full')).toBeNull()
})

/** jsdom has no keyboard activation: send the click a browser sends for Enter or Space unless a key handler cancelled it. */
function activateWithKey(element: HTMLElement, key: 'Enter' | ' ') {
  element.focus()
  const keyDownProceeds = fireEvent.keyDown(element, { key })
  const keyUpProceeds = fireEvent.keyUp(element, { key })
  if (keyDownProceeds && (key === 'Enter' || keyUpProceeds)) fireEvent.click(element, { detail: 0 })
}

test.each(['click', 'Enter', 'Space'] as const)('Branded queries opens in place on %s instead of opening the project', async activation => {
  const restore = mockFetch(() => jsonResponse({}))
  onTestFinished(restore)
  const { fixture, router } = await renderProjects(undefined, false, withMentionCoverage(true))
  const summary = await screen.findByText('Branded queries')
  const disclosure = summary.closest('details')!
  expect(disclosure.open).toBe(false)

  if (activation === 'click') fireEvent.click(summary)
  else activateWithKey(summary, activation === 'Enter' ? 'Enter' : ' ')
  expect(disclosure.open).toBe(true)
  // Clicking the figure it reveals keeps the page too. A row navigation
  // pushes the history entry synchronously, before the route settles.
  fireEvent.click(within(disclosure).getByText('100% · 2 of 2 answers'))
  expect(router.history.location.pathname).toBe('/projects')

  // The rest of the row still opens the project.
  const project = fixture.dashboard.projects[0]!.project
  fireEvent.click(within(summary.closest('tr')!).getByText(project.canonicalDomain))
  expect(decodeURIComponent(router.history.location.pathname)).toBe(`/projects/${project.name}`)
})
