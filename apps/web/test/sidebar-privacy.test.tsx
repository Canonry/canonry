import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'

import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { preloadAllLazyRoutes } from '../src/router/routes.js'
import { mockFetch } from './mock-fetch.js'

beforeAll(async () => {
  await preloadAllLazyRoutes()
})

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

test('the sidebar and topbar return keyboard focus to each other when toggled', async () => {
  const { container, getByRole } = await renderRoute('/projects/project_citypoint/report')

  expect(container.querySelector('#desktop-sidebar')).not.toBeNull()
  expect(getByRole('button', { name: 'Hide sidebar' }).getAttribute('aria-controls')).toBe('desktop-sidebar')

  fireEvent.click(getByRole('button', { name: 'Hide sidebar' }))

  expect(container.querySelector('#desktop-sidebar')).toBeNull()
  expect(container.querySelector('.app-shell-sidebar-hidden')).not.toBeNull()
  expect(window.localStorage.getItem('canonry:sidebarHidden')).toBe('true')
  expect(getByRole('button', { name: 'Show sidebar' }).getAttribute('aria-controls')).toBeNull()

  expect(document.activeElement).toBe(getByRole('button', { name: 'Show sidebar' }))
  fireEvent.click(getByRole('button', { name: 'Show sidebar' }))
  expect(document.activeElement).toBe(getByRole('button', { name: 'Hide sidebar' }))

  expect(container.querySelector('#desktop-sidebar')).not.toBeNull()
  expect(container.querySelector('.app-shell-sidebar-hidden')).toBeNull()
  expect(window.localStorage.getItem('canonry:sidebarHidden')).toBeNull()
  expect(getByRole('button', { name: 'Hide sidebar' }).getAttribute('aria-controls')).toBe('desktop-sidebar')
})

test('desktop shortcuts follow the chosen project back to the workspace and expose scoped secondary routes', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }))
  onTestFinished(() => vi.unstubAllGlobals())
  const page = await renderRoute('/projects')
  const sidebar = within(page.getByRole('complementary', { name: 'Primary navigation' }))
  const search = page.getByRole('button', { name: 'Search projects' })
  fireEvent.click(search)
  const input = sidebar.getByRole('searchbox', { name: 'Search projects' })
  expect(document.activeElement).toBe(input)
  fireEvent.keyDown(input, { key: 'Escape' })
  expect(document.activeElement).toBe(search)
  expect(sidebar.queryByRole('searchbox')).toBeNull()

  fireEvent.click(sidebar.getByRole('button', { name: /Switch project, current project/ }))
  fireEvent.click(sidebar.getByRole('link', { name: 'Harbor Legal Group' }))
  await waitFor(() => expect(decodeURIComponent(page.router.state.location.pathname)).toBe('/projects/Harbor Legal Group'))
  fireEvent.click(sidebar.getByRole('link', { name: 'Projects' }))
  await waitFor(() => expect(page.router.state.location.pathname).toBe('/projects'))
  const sections = within(sidebar.getByRole('navigation', { name: 'Project sections' }))
  expect(sections.queryByRole('link', { current: 'page' })).toBeNull()
  expect(sections.getByRole('link', { name: 'Queries' }).getAttribute('href')).toBe('/projects/Harbor%20Legal%20Group/queries')
  expect(sections.getByRole('link', { name: 'Project settings' }).getAttribute('href')).toBe('/projects/Harbor%20Legal%20Group/settings')
  const tools = within(sidebar.getByRole('navigation', { name: 'Workspace tools' }))
  expect(tools.getByRole('link', { name: 'Add project' }).getAttribute('href')).toBe('/setup?experience=platform')
  fireEvent.click(tools.getByText('Workspace tools'))
  const globalHistory = tools.getByRole('link', { name: 'History' })
  expect(globalHistory.getAttribute('href')).toBe('/history')
  fireEvent.keyDown(globalHistory, { key: 'Escape' })
  expect(document.activeElement).toBe(tools.getByText('Workspace tools'))
  fireEvent.click(sections.getByText('More reports'))
  const history = sections.getByRole('link', { name: 'Change history' })
  expect(history.getAttribute('href')).toBe('/projects/Harbor%20Legal%20Group/history')
  fireEvent.click(history)
  await waitFor(() => expect(sidebar.getByRole('link', { name: 'Change history', current: 'page' })).toBeTruthy())
  expect(page.getAllByRole('navigation', { name: 'Project sections' })).toHaveLength(1)
})

test('phone navigation keeps the scoped project sections and project picker available with the desktop sidebar hidden', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }))
  onTestFinished(() => vi.unstubAllGlobals())
  window.localStorage.setItem('canonry:sidebarHidden', 'true')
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
  fireEvent.keyDown(menu.getByRole('searchbox', { name: 'Search projects' }), { key: 'Escape' })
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
  const search = await page.findByRole('searchbox', { name: 'Search projects' })
  expect(document.activeElement).toBe(search)
  fireEvent.click(page.getByRole('link', { name: 'Harbor Legal Group' }))
  await waitFor(() => expect(decodeURIComponent(page.router.state.location.pathname)).toBe('/projects/Harbor Legal Group'))
  expect(page.router.state.location.search.measurementScopeKey).toBeUndefined()
  await waitFor(() => expect(document.activeElement).toBe(picker))
})

test('navigation contains keyboard focus and restores the trigger after Escape, Close, and navigation', async () => {
  const { getByRole, findByRole, queryByRole, router } = await renderRoute('/projects')
  const trigger = getByRole('button', { name: 'Open navigation' })
  const background = getByRole('button', { name: 'Hide sidebar' })
  trigger.focus()
  fireEvent.click(trigger)

  const close = await findByRole('button', { name: 'Close navigation' })
  expect(document.activeElement).toBe(close)
  const navigation = await findByRole('dialog', { name: 'Navigation' })
  const links = within(navigation).getAllByRole('link')
  const lastLink = links.at(-1)!
  expect(queryByRole('main')).toBeNull()

  background.focus()
  expect(document.activeElement).toBe(close)
  fireEvent.keyDown(close, { key: 'Tab', shiftKey: true })
  expect(document.activeElement).toBe(lastLink)
  fireEvent.keyDown(lastLink, { key: 'Tab' })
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
  fireEvent.click(within(reopened).getByRole('link', { name: 'Overview', exact: true }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/'))
  await waitFor(() => expect(queryByRole('dialog', { name: 'Navigation' })).toBeNull())
  await waitFor(() => expect(document.activeElement).toBe(trigger))
})

// The sidebar's brand lockup carries the version, so its footer does not
// repeat it. The phone navigation has no lockup, so its footer keeps it, and
// it names each tracked project the way the sidebar does.
test('the mobile navigation keeps one version and the sidebar project names', async () => {
  const { getByRole, findByRole } = await renderRoute('/projects', {}, fixture => {
    fixture.dashboard.projects[0]!.project.displayName = 'Citypoint Dental'
  })

  const sidebar = getByRole('complementary', { name: 'Primary navigation' })
  expect(within(sidebar).getAllByText('vphase-1')).toHaveLength(1)
  expect(within(sidebar).getByRole('link', { name: 'GitHub' })).toBeDefined()
  expect(within(sidebar).getByRole('link', { name: 'Citypoint Dental', exact: true })).toBeDefined()

  fireEvent.click(getByRole('button', { name: 'Open navigation' }))
  const navigation = await findByRole('dialog', { name: 'Navigation' })
  expect(within(navigation).getAllByText('vphase-1')).toHaveLength(1)
  expect(within(navigation).getByRole('link', { name: 'GitHub' })).toBeDefined()
  expect(within(navigation).getByRole('link', { name: 'Citypoint Dental', exact: true })).toBeDefined()
  expect(within(navigation).queryByRole('link', { name: 'Citypoint Dental NYC', exact: true })).toBeNull()
})

test('project search matches display name, project name and domain without changing the active project', async () => {
  const { getByRole, router } = await renderRoute('/projects/project_citypoint/activity', {}, fixture => {
    fixture.dashboard.projects[0]!.project.displayName = 'Midtown practice'
  })
  const sidebar = within(getByRole('complementary', { name: 'Primary navigation' }))
  const list = within(sidebar.getByRole('navigation', { name: 'Tracked projects' }))
  const search = list.getByRole('searchbox', { name: 'Search projects' })
  const current = list.getByRole('link', { current: 'page', name: 'Midtown practice' })
  expect(sidebar.getAllByRole('link', { current: 'page' })).toEqual([current])
  for (const value of [' midTOWN ', 'dental NYC', 'pointdental.com']) {
    fireEvent.change(search, { target: { value } })
    expect(list.getAllByRole('link')).toEqual([current])
  }
  fireEvent.change(search, { target: { value: 'unmatched' } })
  expect(list.getByRole('status').textContent).toBe('No matching projects')
  expect(list.queryByRole('link')).toBeNull()
  fireEvent.click(list.getByRole('button', { name: 'Clear search' }))
  expect(document.activeElement).toBe(search)
  expect(list.getByRole('link', { name: 'Harbor Legal Group' })).toBeDefined()
  expect(list.getByRole('link', { current: 'page' }).textContent).toBe('Midtown practice')
  expect(router.state.location.pathname).toBe('/projects/project_citypoint/activity')
})

test('collapsing projects preserves the index and carries over to the mobile menu and reloads', async () => {
  const first = await renderRoute('/projects/project_citypoint/activity')
  const desktop = within(first.getByRole('complementary', { name: 'Primary navigation' }))
  fireEvent.click(desktop.getByRole('button', { name: 'Tracked projects', expanded: true }))
  expect(desktop.queryByRole('searchbox')).toBeNull()
  expect(desktop.queryByRole('link', { name: 'Citypoint Dental NYC' })).toBeNull()
  expect(desktop.getByRole('link', { name: 'Projects' }).getAttribute('href')).toBe('/projects')
  first.unmount()

  const next = await renderRoute('/projects/project_citypoint/activity')
  fireEvent.click(next.getByRole('button', { name: 'Open navigation' }))
  const mobile = within(await next.findByRole('dialog', { name: 'Navigation' }))
  expect(mobile.queryByRole('link', { name: 'Project settings' })).toBeNull()
  fireEvent.click(mobile.getByRole('button', { name: 'Tracked projects', expanded: false }))
  fireEvent.change(mobile.getByRole('searchbox', { name: 'Search projects' }), { target: { value: 'harborlegal.com' } })
  const list = within(mobile.getByRole('navigation', { name: 'Tracked projects' }))
  expect(list.getByRole('link').textContent).toBe('Harbor Legal Group')
  fireEvent.click(list.getByRole('link'))
  await waitFor(() => expect(decodeURIComponent(next.router.state.location.pathname)).toBe('/projects/Harbor Legal Group'))
  expect(next.queryByRole('dialog', { name: 'Navigation' })).toBeNull()
})

test.each(['/projects/project_citypoint/report', '/setup'])('hidden sidebar preference survives a reload at %s', async pathname => {
  window.localStorage.setItem('canonry:sidebarHidden', 'true')

  const { container, getByRole } = await renderRoute(pathname, pathname === '/setup' ? { emptyPortfolio: true } : {})

  expect(container.querySelector('#desktop-sidebar')).toBeNull()
  expect(container.querySelector('.app-shell-sidebar-hidden')).not.toBeNull()
  expect(getByRole('button', { name: pathname === '/setup' ? 'Open navigation' : 'Show sidebar' })).toBeDefined()
})

test('navigation Escape does not also dismiss an underlying run drawer', async () => {
  const runId = 'run_citypoint_visibility_20260308'
  const { getByRole, findByRole, queryByRole, router } = await renderRoute('/')
  const trigger = getByRole('button', { name: 'Open navigation' })
  await router.navigate({ to: '/', search: (previous) => ({ ...previous, runId }) })
  await findByRole('dialog')
  // Exercise stacked dismissal while the route retains its open run.
  fireEvent.click(trigger)
  const navigation = await findByRole('dialog', { name: 'Navigation' })

  fireEvent.keyDown(within(navigation).getByRole('button', { name: 'Close navigation' }), { key: 'Escape' })
  await waitFor(() => expect(queryByRole('dialog', { name: 'Navigation' })).toBeNull())
  expect(router.state.location.search.runId).toBe(runId)
  expect(getByRole('dialog')).toBeDefined()

  fireEvent.keyDown(getByRole('dialog'), { key: 'Escape' })
  await waitFor(() => expect(router.state.location.search.runId).toBeUndefined())
})

test('falls back to a visible sidebar when stored preference cannot be read', async () => {
  installLocalStorage({
    ...localStorageMock,
    getItem() {
      throw new Error('storage unavailable')
    },
  })

  const { container, getByRole } = await renderRoute('/projects/project_citypoint/report')

  expect(container.querySelector('#desktop-sidebar')).not.toBeNull()
  expect(getByRole('button', { name: 'Hide sidebar' })).toBeDefined()
})

test('still hides the sidebar when the preference cannot be written', async () => {
  installLocalStorage({
    ...localStorageMock,
    setItem() {
      throw new Error('storage unavailable')
    },
  })

  const { container, getByRole } = await renderRoute('/projects/project_citypoint/report')

  fireEvent.click(getByRole('button', { name: 'Hide sidebar' }))

  expect(container.querySelector('#desktop-sidebar')).toBeNull()
  expect(container.querySelector('.app-shell-sidebar-hidden')).not.toBeNull()
  expect(getByRole('button', { name: 'Show sidebar' }).getAttribute('aria-controls')).toBeNull()
})

function expectSetupNavigation(navigation: HTMLElement) {
  const nav = within(navigation)
  expect(nav.getByRole('link', { name: 'Setup', exact: true }).getAttribute('aria-current')).toBe('page')
  for (const name of ['Overview', 'Projects', 'Agent setup', 'Settings']) {
    expect(nav.getByRole('link', { name, exact: true })).toBeDefined()
  }
  for (const name of ['Runs', 'History', 'Traffic sources', 'Backlink data']) {
    expect(nav.queryByRole('link', { name, exact: true })).toBeNull()
  }
}

function expectOperatorNavigation(navigation: HTMLElement) {
  const nav = within(navigation)
  const tools = nav.getByText('Workspace tools')
  if (!tools.closest('details')?.open) fireEvent.click(tools)
  for (const name of ['Runs', 'History', 'Traffic sources', 'Backlink data']) {
    expect(nav.getByRole('link', { name, exact: true })).toBeDefined()
  }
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

test('keeps setup navigation and reveals the tracked project after onboarding creates it', async () => {
  const { getByRole, rerenderDashboard } = await renderRoute('/setup', { emptyPortfolio: true })
  rerenderDashboard()
  expect(within(openSetupNavigation(getByRole)).getByRole('link', { name: 'Citypoint Dental NYC', exact: true })).toBeDefined()
})

test.each([
  '/setup?project=project_citypoint&onboarding=first-run',
  '/setup?onboarding=site-health&setupProject=project_citypoint&siteHealthRunId=run_site_health',
  '/setup?onboarding=complete&setupProject=project_citypoint',
])('preserves setup navigation after reloading %s with an existing project', async pathname => {
  const { getByRole } = await renderRoute(pathname)
  expect(within(openSetupNavigation(getByRole)).getByRole('link', { name: 'Citypoint Dental NYC', exact: true })).toBeDefined()
})

test.each([
  '/setup',
  // A project's own setup, as its Set up AI Visibility action opens it.
  '/setup?project=project_citypoint&track=ai-visibility',
  '/setup?experience=legacy&setupProject=project_citypoint',
])('preserves full navigation for ordinary existing-operator setup at %s', async pathname => {
  const { getByRole } = await renderRoute(pathname)

  expectOperatorNavigation(getByRole('complementary', { name: 'Primary navigation' }))
  expect(getByRole('button', { name: 'Hide sidebar' })).toBeDefined()
  expect(getByRole('button', { name: 'Open navigation' }).getAttribute('aria-expanded')).toBe('false')
})

test('restores full navigation after leaving first-run setup and keeps it on an ordinary return', async () => {
  const { getByRole, router, rerenderDashboard } = await renderRoute('/setup', { emptyPortfolio: true })
  rerenderDashboard()
  const menu = openSetupNavigation(getByRole)
  fireEvent.click(within(menu).getByRole('button', { name: 'Close navigation' }))

  await router.navigate({ to: '/projects' })
  await waitFor(() => expectOperatorNavigation(getByRole('complementary', { name: 'Primary navigation' })))

  await router.navigate({ to: '/setup' })
  await waitFor(() => expectOperatorNavigation(getByRole('complementary', { name: 'Primary navigation' })))
})
