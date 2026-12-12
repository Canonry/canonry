import { afterEach, beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'

import { AccountProvider } from '../src/contexts/account-context.js'
import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { createDashboardFixture } from '../src/mock-data.js'
import { COMPETITOR_COMPARISON_COPY } from '../src/pages/ProjectPage.js'
import { createAppRouter } from '../src/router/router.js'
import { preloadAllLazyRoutes } from '../src/router/routes.js'
import { jsonResponse } from './mock-fetch.js'

beforeAll(async () => {
  await preloadAllLazyRoutes()
}, 60_000)

afterEach(cleanup)

const SIMPLE_SETUP = {
  state: 'simple',
  nextAction: 'start_setup',
  mode: 'simple',
  answerVisibilityProviderReady: true,
  activeRevision: null,
  activeSchemaVersion: null,
  draft: null,
}

/** The Simple overview of the fixture's Citypoint project, with or without its tracked competitors. */
async function renderOverview({ competitors, role }: { competitors: 'none' | 'fixture'; role?: 'viewer' }) {
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin)
    const path = decodeURIComponent(url.pathname)
    if (path.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (path.endsWith('/measurement-setup')) return jsonResponse(SIMPLE_SETUP)
    if (/^\/api\/v1\/(?:projects\/[^/]+\/)?runs$/.test(path)) return jsonResponse([])
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  if (competitors === 'none') project.competitors = []
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint'] })
  await router.load()
  return render(
    <AccountProvider account={role ? { name: 'operator', role } : null}>
      <QueryClientProvider client={queryClient}>
        <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
          <RouterProvider router={router} />
        </DashboardProvider>
      </QueryClientProvider>
    </AccountProvider>,
  )
}

function gapLabels(section: HTMLElement): Array<string | null | undefined> {
  return [...section.querySelectorAll('.aeo-hero-row-label')].map(label => label.firstChild?.textContent)
}

test('with no tracked competitors the comparison explains the empty state and takes writers to the history section', async () => {
  const page = await renderOverview({ competitors: 'none' })
  const section = await page.findByRole('region', { name: 'Compare competitors', description: 'Latest check' })
  expect(section.closest('details')).toBeNull()
  const comparison = within(section)
  expect(comparison.getByRole('heading', { name: COMPETITOR_COMPARISON_COPY.emptyTitle })).toBeTruthy()
  expect(comparison.getByText(COMPETITOR_COMPARISON_COPY.emptyTitle)).toBeTruthy()
  expect(comparison.getByText(COMPETITOR_COMPARISON_COPY.emptyDetail)).toBeTruthy()
  // Neither zero-gap figure nor its bar: with no competitor tracked, both can only read 0.
  expect(gapLabels(section)).toEqual([])
  expect(section.querySelector('.aeo-hero-row-bar')).toBeNull()
  expect(section.querySelector('.competitive-gaps-scope')).toBeNull()
  expect(comparison.getByRole('heading', { name: 'Mention share' })).toBeTruthy()

  const history = page.getByRole('region', { name: 'Competitor history' })
  expect(history.closest('details')).toBeNull()
  expect(within(history).getByRole('heading', { name: 'Competitors' })).toBeTruthy()
  const scrollIntoView = vi.fn()
  history.scrollIntoView = scrollIntoView
  fireEvent.click(comparison.getByRole('button', { name: COMPETITOR_COMPARISON_COPY.add }))
  expect(document.activeElement).toBe(history)
  expect(scrollIntoView).toHaveBeenCalledWith({ block: 'start' })
})

test('a view-only account sees the same empty comparison without an action it cannot take', async () => {
  const page = await renderOverview({ competitors: 'none', role: 'viewer' })
  const section = await page.findByRole('region', { name: 'Compare competitors', description: 'Latest check' })
  const comparison = within(section)
  expect(comparison.getByText(COMPETITOR_COMPARISON_COPY.emptyTitle)).toBeTruthy()
  expect(comparison.getByText(COMPETITOR_COMPARISON_COPY.emptyDetail)).toBeTruthy()
  expect(comparison.queryByRole('button', { name: COMPETITOR_COMPARISON_COPY.add })).toBeNull()
  expect(gapLabels(section)).toEqual([])
})

test('tracked competitors show both gap rows without a disclosure or an empty state', async () => {
  const page = await renderOverview({ competitors: 'fixture' })
  const section = await page.findByRole('region', { name: 'Latest competitor results', description: 'Latest check' })
  expect(section.closest('details')).toBeNull()
  expect(within(section).getByRole('heading', { name: 'Competitor gaps' })).toBeTruthy()
  expect(gapLabels(section)).toEqual(['Mention gaps', 'Citation gaps'])
  expect(section.querySelector('.competitive-gaps-scope')?.textContent).toBe('All queries')
  expect(within(section).queryByText(COMPETITOR_COMPARISON_COPY.emptyTitle)).toBeNull()
  expect(within(section).queryByRole('button', { name: COMPETITOR_COMPARISON_COPY.add })).toBeNull()
})
