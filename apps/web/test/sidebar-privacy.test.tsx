import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'

import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { preloadSetupShell } from './preload-setup-shell.js'
import { mockFetch } from './mock-fetch.js'

beforeAll(preloadSetupShell)

const originalLocalStorageDescriptor = Object.getOwnPropertyDescriptor(window, 'localStorage')
const storedValues = new Map<string, string>()
const localStorageMock: Storage = {
  get length() {
    return storedValues.size
  },
  clear() {
    storedValues.clear()
  },
  getItem(key) {
    return storedValues.get(key) ?? null
  },
  key(index) {
    return [...storedValues.keys()][index] ?? null
  },
  removeItem(key) {
    storedValues.delete(key)
  },
  setItem(key, value) {
    storedValues.set(key, value)
  },
}

function installLocalStorage(storage: Storage) {
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: storage,
  })
}

beforeEach(() => {
  installLocalStorage(localStorageMock)
})

afterEach(() => {
  cleanup()
  storedValues.clear()
  if (originalLocalStorageDescriptor) {
    Object.defineProperty(window, 'localStorage', originalLocalStorageDescriptor)
  } else {
    Reflect.deleteProperty(window, 'localStorage')
  }
})

async function renderRoute(
  pathname: string,
  options: Parameters<typeof createDashboardFixture>[0] = {},
  configure?: (fixture: ReturnType<typeof createDashboardFixture>) => void,
) {
  const fixture = createDashboardFixture(options)
  configure?.(fixture)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: [pathname] })
  await router.load()

  const renderFixture = (nextFixture: ReturnType<typeof createDashboardFixture>) => (
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: nextFixture.dashboard, health: nextFixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>
  )
  const rendered = render(renderFixture(fixture))

  return {
    ...rendered,
    router,
    rerenderDashboard(nextOptions: Parameters<typeof createDashboardFixture>[0] = {}) {
      rendered.rerender(renderFixture(createDashboardFixture(nextOptions)))
    },
  }
}

async function renderColdSetupRoute() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/setup'] })
  await router.load()

  const restoreFetch = mockFetch(() => new Promise<Response>(() => {}))
  onTestFinished(restoreFetch)

  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  )
}

test('desktop shortcuts follow the chosen project back to the workspace and expose scoped secondary routes', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  onTestFinished(() => vi.unstubAllGlobals())
  const page = await renderRoute('/')
  const sidebar = within(page.getByRole('complementary', { name: 'Primary navigation' }))
  const picker = sidebar.getByRole('button', { name: /Switch project, current project/ })
  fireEvent.click(picker)
  const input = sidebar.getByRole('searchbox', { name: 'Find a project' })
  expect(document.activeElement).toBe(input)
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(document.activeElement).toBe(picker)
  expect(sidebar.queryByRole('searchbox')).toBeNull()

  fireEvent.click(picker)
  fireEvent.click(sidebar.getByRole('menuitem', { name: 'Harbor Legal Group' }))
  await waitFor(() => expect(decodeURIComponent(page.router.state.location.pathname)).toBe('/projects/Harbor Legal Group'))
  fireEvent.click(sidebar.getByRole('link', { name: 'Overview' }))
  await waitFor(() => expect(page.router.state.location.pathname).toBe('/'))
  const sections = within(sidebar.getByRole('navigation', { name: 'Project sections' }))
  expect(sections.queryByRole('link', { current: 'page' })).toBeNull()
  expect(sections.getByRole('link', { name: 'Queries' }).getAttribute('href')).toBe('/projects/Harbor%20Legal%20Group/queries')
  expect(sections.getByRole('link', { name: 'Project settings' }).getAttribute('href')).toBe('/projects/Harbor%20Legal%20Group/settings')
  expect(sidebar.getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('/settings')
  fireEvent.click(sections.getByText('More reports'))
  const history = sections.getByRole('link', { name: 'Change history' })
  expect(history.getAttribute('href')).toBe('/projects/Harbor%20Legal%20Group/history')
  fireEvent.keyDown(history, { key: 'Escape' })
  expect(document.activeElement).toBe(sections.getByText('More reports'))
  fireEvent.click(sections.getByText('More reports'))
  fireEvent.click(sections.getByRole('link', { name: 'Change history' }))
  await waitFor(() => expect(sidebar.getByRole('link', { name: 'Change history', current: 'page' })).toBeTruthy())
  expect(page.getAllByRole('navigation', { name: 'Project sections' })).toHaveLength(1)
})

test('the sidebar follows the project that Project setup names, and stays with it on the next page', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  onTestFinished(() => vi.unstubAllGlobals())
  const page = await renderRoute('/setup?project=Harbor%20Legal%20Group')
  const sidebar = within(page.getByRole('complementary', { name: 'Primary navigation' }))
  const expectHarbor = () => {
    expect(sidebar.getByRole('button', { name: 'Switch project, current project Harbor Legal Group' })).toBeTruthy()
    expect(sidebar.getByRole('link', { name: 'Queries' }).getAttribute('href')).toBe('/projects/Harbor%20Legal%20Group/queries')
  }
  expectHarbor()
  fireEvent.click(sidebar.getByRole('link', { name: 'Runs' }))
  await waitFor(() => expect(page.router.state.location.pathname).toBe('/runs'))
  expectHarbor()
})

test('phone navigation keeps the scoped project sections and project picker available on mobile viewports', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  onTestFinished(() => vi.unstubAllGlobals())
  const page = await renderRoute('/projects/project_citypoint/activity?measurementScope=property&measurementScopeKey=downtown', {}, fixture => {
    fixture.dashboard.projects[0]!.project.displayName = 'Citypoint Dental'
  })
  expect(page.queryByRole('navigation', { name: 'Project sections' })).toBeNull()
  const trigger = page.getByRole('button', { name: 'Open navigation' })
  fireEvent.click(trigger)
  const menu = within(await page.findByRole('dialog', { name: 'Navigation' }))
  const sections = within(menu.getByRole('navigation', { name: 'Project sections' }))
  expect(sections.getByRole('link', { current: 'page' }).textContent).toBe('Activity')
  expect(menu.getByRole('link', { name: 'Settings' }).getAttribute('href')).toBe('/settings')
  expect(sections.getByRole('link', { name: 'Project settings' }).getAttribute('href')).toContain('/settings')
  const more = sections.getByText('More reports')
  fireEvent.click(more)
  fireEvent.keyDown(sections.getByRole('link', { name: 'Change history' }), { key: 'Escape' })
  expect(document.activeElement).toBe(more)
  const switchProject = menu.getByRole('button', { name: 'Switch project, current project Citypoint Dental' })
  fireEvent.click(switchProject)
  fireEvent.keyDown(menu.getByRole('searchbox', { name: 'Find a project' }), { key: 'Escape' })
  expect(document.activeElement).toBe(switchProject)
  expect(page.getByRole('dialog', { name: 'Navigation' })).toBeTruthy()
  fireEvent.click(sections.getByRole('link', { name: 'Queries' }))
  await waitFor(() => expect(page.router.state.location.pathname).toMatch(/\/queries$/))
  expect(page.router.state.location.search.measurementScopeKey).toBe('downtown')
  await waitFor(() => expect(page.queryByRole('dialog', { name: 'Navigation' })).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(trigger))
  expect(page.queryByRole('navigation', { name: 'Project sections' })).toBeNull()

  const picker = page.getByRole('button', { name: 'Switch project from Citypoint Dental' })
  fireEvent.click(picker)
  const search = await page.findByRole('searchbox', { name: 'Find a project' })
  expect(document.activeElement).toBe(search)
  fireEvent.click(page.getByRole('menuitem', { name: 'Harbor Legal Group' }))
  await waitFor(() => expect(decodeURIComponent(page.router.state.location.pathname)).toBe('/projects/Harbor Legal Group/queries'))
  expect(page.router.state.location.search.measurementScopeKey).toBeUndefined()
  await waitFor(() => expect(document.activeElement).toBe(picker))
})

test('navigation contains keyboard focus and restores the trigger after Escape, Close, and navigation', async () => {
  const { getByRole, findByRole, queryByRole, router } = await renderRoute('/')
  const trigger = getByRole('button', { name: 'Open navigation' })
  const background = within(getByRole('complementary', { name: 'Primary navigation' })).getByRole('link', { name: 'Overview', exact: true })
  trigger.focus()
  fireEvent.click(trigger)

  const close = await findByRole('button', { name: 'Close navigation' })
  expect(document.activeElement).toBe(close)
  const navigation = await findByRole('dialog', { name: 'Navigation' })
  const focusables = [...navigation.querySelectorAll<HTMLElement>('a[href], button:not([disabled])')]
  const lastControl = focusables.at(-1)!
  expect(queryByRole('main')).toBeNull()

  background.focus()
  expect(document.activeElement).toBe(close)
  fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(lastControl)
  fireEvent.keyDown(lastControl, { key: 'Tab' })
  expect(document.activeElement).toBe(close)

  fireEvent.keyDown(close, { key: 'Escape' })
  await waitFor(() => expect(queryByRole('dialog', { name: 'Navigation' })).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(trigger))
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(getByRole('main')).toBeDefined()

  fireEvent.click(trigger)
  fireEvent.click(await findByRole('button', { name: 'Close navigation' }))
  await waitFor(() => expect(document.activeElement).toBe(trigger))
  expect(queryByRole('dialog', { name: 'Navigation' })).toBeNull()

  fireEvent.click(trigger)
  const reopened = await findByRole('dialog', { name: 'Navigation' })
  fireEvent.click(within(reopened).getByRole('link', { name: 'Runs', exact: true }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/runs'))
  await waitFor(() => expect(queryByRole('dialog', { name: 'Navigation' })).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(trigger))
})

// The sidebar's brand lockup carries the version when build metadata is present,
// and both desktop and mobile project pickers use the sidebar project names.
test('the sidebar keeps one build version and both pickers use display names', async () => {
  const prevConfig = window.__CANONRY_CONFIG__
  window.__CANONRY_CONFIG__ = { ...prevConfig, build: { version: 'phase-1' } }
  onTestFinished(() => { window.__CANONRY_CONFIG__ = prevConfig })

  const { getByRole, findByRole } = await renderRoute('/', {}, fixture => {
    fixture.dashboard.projects[0]!.project.displayName = 'Citypoint Dental'
  })

  const sidebar = getByRole('complementary', { name: 'Primary navigation' })
  expect(within(sidebar).getAllByText('vphase-1')).toHaveLength(1)
  fireEvent.click(within(sidebar).getByRole('button', { name: 'Switch project, current project Citypoint Dental' }))
  expect(within(sidebar).getByRole('menuitem', { name: 'Citypoint Dental', exact: true })).toBeDefined()
  expect(within(sidebar).queryByRole('menuitem', { name: 'Citypoint Dental NYC', exact: true })).toBeNull()

  fireEvent.click(getByRole('button', { name: 'Open navigation' }))
  const navigation = await findByRole('dialog', { name: 'Navigation' })
  fireEvent.click(within(navigation).getByRole('button', { name: 'Switch project, current project Citypoint Dental' }))
  expect(within(navigation).getByRole('menuitem', { name: 'Citypoint Dental', exact: true })).toBeDefined()
  expect(within(navigation).queryByRole('menuitem', { name: 'Citypoint Dental NYC', exact: true })).toBeNull()
})

test('project search matches display name, project name and domain without changing the active project', async () => {
  const { getByRole, router } = await renderRoute('/projects/project_citypoint/activity', {}, fixture => {
    fixture.dashboard.projects[0]!.project.displayName = 'Midtown practice'
  })
  const sidebar = within(getByRole('complementary', { name: 'Primary navigation' }))
  fireEvent.click(sidebar.getByRole('button', { name: 'Switch project, current project Midtown practice' }))
  const list = within(sidebar.getByRole('navigation', { name: 'Tracked projects' }))
  const search = list.getByRole('searchbox', { name: 'Find a project' })
  const current = list.getByRole('menuitem', { current: 'page', name: 'Midtown practice' })
  expect(list.getAllByRole('menuitem', { current: 'page' })).toEqual([current])
  for (const value of [' midTOWN ', 'dental NYC', 'pointdental.com']) {
    fireEvent.change(search, { target: { value } })
    expect(list.getAllByRole('menuitem')).toEqual([current])
  }
  fireEvent.change(search, { target: { value: 'unmatched' } })
  expect(list.getByRole('status').textContent).toBe('No project has that name')
  expect(list.queryByRole('menuitem')).toBeNull()
  fireEvent.change(search, { target: { value: '' } })
  expect(list.getByRole('menuitem', { name: 'Harbor Legal Group' })).toBeDefined()
  expect(list.getByRole('menuitem', { current: 'page' }).textContent).toContain('Midtown practice')
  expect(router.state.location.pathname).toBe('/projects/project_citypoint/activity')
})

test('first-run setup hides the desktop sidebar and exposes Open navigation', async () => {
  const { container, getByRole } = await renderRoute('/setup', { emptyPortfolio: true })

  expect(container.querySelector('#desktop-sidebar')).toBeNull()
  expect(container.querySelector('.app-shell-sidebar-hidden')).not.toBeNull()
  expect(getByRole('button', { name: 'Open navigation' })).toBeDefined()
})

test('navigation Escape does not also dismiss an underlying Read Answer sheet', async () => {
  const restore = mockFetch(() => new Response(null, { status: 404 }))
  onTestFinished(restore)
  const evidenceId = 'evidence_citypoint_emergency_gemini'
  const { getByRole, findByRole, queryByRole, router } = await renderRoute('/')
  const trigger = getByRole('button', { name: 'Open navigation' })
  await router.navigate({ to: '/', search: (previous) => ({ ...previous, evidenceId }) })
  await findByRole('dialog')
  // Exercise stacked dismissal while the route retains its open evidence sheet.
  fireEvent.click(trigger)
  const navigation = await findByRole('dialog', { name: 'Navigation' })

  fireEvent.keyDown(within(navigation).getByRole('button', { name: 'Close navigation' }), { key: 'Escape' })
  await waitFor(() => expect(queryByRole('dialog', { name: 'Navigation' })).toBeNull())
  expect(router.state.location.search.evidenceId).toBe(evidenceId)
  expect(getByRole('dialog')).toBeDefined()

  fireEvent.keyDown(getByRole('dialog'), { key: 'Escape' })
  await waitFor(() => expect(router.state.location.search.evidenceId).toBeUndefined())
})

function expectSetupNavigation(navigation: HTMLElement) {
  const nav = within(navigation)
  expect(nav.getByRole('link', { name: 'Setup', exact: true }).getAttribute('aria-current')).toBe('page')
  for (const name of ['Overview', 'Settings']) {
    expect(nav.getByRole('link', { name, exact: true })).toBeDefined()
  }
  for (const name of ['Runs', 'Projects', 'History', 'Traffic sources', 'Backlink data', 'Agent setup']) {
    expect(nav.queryByRole('link', { name, exact: true })).toBeNull()
  }
}

function expectOperatorNavigation(navigation: HTMLElement) {
  const nav = within(navigation)
  for (const name of ['Overview', 'Runs', 'Settings']) {
    expect(nav.getByRole('link', { name, exact: true })).toBeDefined()
  }
  expect(nav.queryByRole('link', { name: 'Setup', exact: true })).toBeNull()
}

// Setup gives the form the available width on every screen. Its menu
// retains the same destinations and role checks as the regular sidebar.
function openSetupNavigation(getByRole: typeof import('@testing-library/react').screen.getByRole) {
  const button = getByRole('button', { name: 'Open navigation' })
  expect(button.getAttribute('aria-expanded')).toBe('false')
  fireEvent.click(button)
  const menu = getByRole('dialog', { name: 'Navigation' })
  expectSetupNavigation(menu)
  return menu
}

test('first-run setup keeps navigation available without placing advanced destinations beside the form', async () => {
  const { getByRole, queryByRole } = await renderRoute('/setup', { emptyPortfolio: true })
  expect(queryByRole('complementary', { name: 'Primary navigation' })).toBeNull()
  openSetupNavigation(getByRole)
})

test('keeps useful navigation while a cold setup load resolves readiness without flashing advanced destinations', async () => {
  const { getByRole } = await renderColdSetupRoute()
  openSetupNavigation(getByRole)
})

test.each([
  '/setup?project=project_citypoint&onboarding=first-run',
  '/setup?onboarding=site-health&setupProject=project_citypoint&siteHealthRunId=run_site_health',
  '/setup?onboarding=complete&setupProject=project_citypoint',
])('preserves setup navigation after reloading %s with an existing project', async pathname => {
  const { getByRole } = await renderRoute(pathname)
  expect(within(openSetupNavigation(getByRole)).getByRole('button', { name: 'Switch project, current project Citypoint Dental NYC' })).toBeDefined()
})

test.each([
  '/setup',
  // A project's own setup, as its Set up AI Visibility action opens it.
  '/setup?project=project_citypoint&track=ai-visibility',
  '/setup?experience=legacy&setupProject=project_citypoint',
])('preserves full navigation for ordinary existing-operator setup at %s', async pathname => {
  const { getByRole } = await renderRoute(pathname)

  expectOperatorNavigation(getByRole('complementary', { name: 'Primary navigation' }))
  expect(getByRole('button', { name: 'Open navigation' }).getAttribute('aria-expanded')).toBe('false')
})

test('restores full navigation after leaving first-run setup and keeps it on an ordinary return', async () => {
  const { getByRole, router, rerenderDashboard } = await renderRoute('/setup', { emptyPortfolio: true })
  rerenderDashboard()
  const menu = openSetupNavigation(getByRole)
  expect(within(menu).getByRole('button', { name: 'Switch project, current project Citypoint Dental NYC' })).toBeDefined()
  fireEvent.click(within(menu).getByRole('button', { name: 'Close navigation' }))

  await router.navigate({ to: '/' })
  await waitFor(() => expectOperatorNavigation(getByRole('complementary', { name: 'Primary navigation' })))

  await router.navigate({ to: '/setup' })
  await waitFor(() => expectOperatorNavigation(getByRole('complementary', { name: 'Primary navigation' })))
})
