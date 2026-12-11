import { afterEach, beforeAll, beforeEach, expect, onTestFinished, test } from 'vitest'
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

test('sidebar can be hidden and restored from the desktop topbar', async () => {
  const { container, getByRole } = await renderRoute('/projects/project_citypoint/report')

  expect(container.querySelector('#desktop-sidebar')).not.toBeNull()
  expect(getByRole('button', { name: 'Hide sidebar' }).getAttribute('aria-controls')).toBe('desktop-sidebar')

  fireEvent.click(getByRole('button', { name: 'Hide sidebar' }))

  expect(container.querySelector('#desktop-sidebar')).toBeNull()
  expect(container.querySelector('.app-shell-sidebar-hidden')).not.toBeNull()
  expect(window.localStorage.getItem('canonry:sidebarHidden')).toBe('true')
  expect(getByRole('button', { name: 'Show sidebar' }).getAttribute('aria-controls')).toBeNull()

  fireEvent.click(getByRole('button', { name: 'Show sidebar' }))

  expect(container.querySelector('#desktop-sidebar')).not.toBeNull()
  expect(container.querySelector('.app-shell-sidebar-hidden')).toBeNull()
  expect(window.localStorage.getItem('canonry:sidebarHidden')).toBeNull()
  expect(getByRole('button', { name: 'Hide sidebar' }).getAttribute('aria-controls')).toBe('desktop-sidebar')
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
  expect(getByRole('button', { name: 'Show sidebar' })).toBeDefined()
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
  for (const name of ['Runs', 'History', 'Traffic sources', 'Backlink data']) {
    expect(nav.getByRole('link', { name, exact: true })).toBeDefined()
  }
}

test('first-run setup retains useful desktop and mobile navigation without advanced destinations', async () => {
  const { getByRole, findByRole } = await renderRoute('/setup', { emptyPortfolio: true })

  expectSetupNavigation(getByRole('complementary', { name: 'Primary navigation' }))
  expect(getByRole('button', { name: 'Hide sidebar' }).getAttribute('aria-controls')).toBe('desktop-sidebar')
  fireEvent.click(getByRole('button', { name: 'Open navigation' }))
  expectSetupNavigation(await findByRole('dialog', { name: 'Navigation' }))
})

test('keeps useful navigation while a cold setup load resolves readiness without flashing advanced destinations', async () => {
  const { getByRole } = await renderColdSetupRoute()

  expectSetupNavigation(getByRole('complementary', { name: 'Primary navigation' }))
  expect(getByRole('button', { name: 'Open navigation' }).getAttribute('aria-expanded')).toBe('false')
})

test('keeps setup navigation and reveals the tracked project after onboarding creates it', async () => {
  const { getByRole, rerenderDashboard } = await renderRoute('/setup', { emptyPortfolio: true })

  rerenderDashboard()

  const sidebar = getByRole('complementary', { name: 'Primary navigation' })
  expectSetupNavigation(sidebar)
  expect(within(sidebar).getByRole('link', { name: 'Citypoint Dental NYC', exact: true })).toBeDefined()
})

test.each([
  // The setup tracker's first-run address, as creating the first project leaves it.
  '/setup?project=project_citypoint&onboarding=first-run',
  // Older first-run links, which open the same tracker.
  '/setup?onboarding=site-health&setupProject=project_citypoint&siteHealthRunId=run_site_health',
  '/setup?onboarding=complete&setupProject=project_citypoint',
])('preserves setup navigation after reloading %s with an existing project', async pathname => {
  const { getByRole } = await renderRoute(pathname)
  const sidebar = getByRole('complementary', { name: 'Primary navigation' })

  expectSetupNavigation(sidebar)
  expect(within(sidebar).getByRole('link', { name: 'Citypoint Dental NYC', exact: true })).toBeDefined()
  expect(getByRole('button', { name: 'Open navigation' }).getAttribute('aria-expanded')).toBe('false')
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
  expectSetupNavigation(getByRole('complementary', { name: 'Primary navigation' }))

  await router.navigate({ to: '/projects' })
  await waitFor(() => expectOperatorNavigation(getByRole('complementary', { name: 'Primary navigation' })))

  await router.navigate({ to: '/setup' })
  await waitFor(() => expectOperatorNavigation(getByRole('complementary', { name: 'Primary navigation' })))
})
