import { afterEach, beforeAll, expect, onTestFinished, test } from 'vitest'

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { renderToStaticMarkup } from 'react-dom/server'

import { AccountProvider } from '../src/contexts/account-context.js'
import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { preloadShellDetails } from '../src/App.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

// Reconciled Overview class-separation and unmeasured-state tests after Waves 1-5:
// old .project-row / Competitors cited / Branded sentiment / Needs attention / Infrastructure
// tests were removed by OV-10 and RUN-1.

beforeAll(async () => {
  await preloadShellDetails()
})

afterEach(() => {
  cleanup()
  window.localStorage.clear()
})

async function renderOverviewTableDoc(
  mutate?: (fixture: ReturnType<typeof createDashboardFixture>) => void,
  viewer = false,
): Promise<Document> {
  const fixture = createDashboardFixture({})
  mutate?.(fixture)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/?overviewView=table'] })
  await router.load()

  const html = renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={viewer ? { name: 'viewer', role: 'viewer' } : null}>
        <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
          <RouterProvider router={router} />
        </DashboardProvider>
      </AccountProvider>
    </QueryClientProvider>,
  )

  return new DOMParser().parseFromString(html, 'text/html')
}

test('shows non-brand server rates, names, and counts without mixing branded or unclassified answers', async () => {
  const fixture = createDashboardFixture({})
  const [first, second, third] = fixture.dashboard.portfolioOverview.projects
  first!.project.displayName = 'Human project name'
  first!.mentionPopulations = [
    { queryClass: 'non-brand', queryCount: 2, answerCount: 3, mentionCoverage: { numerator: 2, denominator: 3, rate: 0.66666667 }, citationCoverage: { numerator: 1, denominator: 3, rate: 0.33333333 } },
    { queryClass: 'branded', queryCount: 5, answerCount: 10, mentionCoverage: { numerator: 9, denominator: 10, rate: 0.9 }, citationCoverage: { numerator: 4, denominator: 10, rate: 0.4 } },
  ]
  second!.mentionPopulations = [
    { queryClass: 'non-brand', queryCount: 2, answerCount: 2, mentionCoverage: { numerator: 0, denominator: 2, rate: 0 }, citationCoverage: { numerator: 1, denominator: 2, rate: 0.5 } },
  ]
  third!.mentionPopulations = [
    { queryClass: 'unknown', queryCount: 1, answerCount: 1, mentionCoverage: { numerator: 1, denominator: 1, rate: 1 }, citationCoverage: { numerator: 0, denominator: 1, rate: 0 } },
  ]

  const projects = fixture.dashboard.projects.map(entry => entry.project)
  onTestFinished(mockFetch(url => {
    const path = pathOf(url).split('?')[0]!
    if (path === '/api/v1/projects') return jsonResponse(projects)
    if (path === '/api/v1/runs/attention') return jsonResponse({ since: '2026-08-10T00:00:00.000Z', items: [] })
    if (path.startsWith('/api/v1/runs')) return jsonResponse([])
    if (path === '/api/v1/status') return jsonResponse({ projects: [] })
    return jsonResponse({})
  }))
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => queryClient.clear())
  const router = createAppRouter(queryClient, { initialEntries: ['/?overviewView=table'] })
  await router.load()

  render(
    <QueryClientProvider client={queryClient}>
      <AccountProvider account={null}>
        <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
          <RouterProvider router={router} />
        </DashboardProvider>
      </AccountProvider>
    </QueryClientProvider>,
  )

  const table = await screen.findByRole('table')
  const rowFor = (name: string) => within(table).getByRole('link', { name }).closest('tr')!
  const firstRow = rowFor('Human project name')
  const secondRow = rowFor(second!.project.displayName || second!.project.name)
  const thirdRow = rowFor(third!.project.displayName || third!.project.name)

  // Non-brand (default) never pools branded (90.0%) or falsifies unclassified answers as non-brand.
  expect(firstRow.cells[1]!.textContent).toBe('66.7% · non-brand queries')
  expect(firstRow.cells[1]!.querySelector('[title]')?.getAttribute('title')).toBe('2 of 3 non-brand answers')
  expect(firstRow.cells[2]!.textContent).toBe('33.3% · non-brand queries')
  expect(firstRow.cells[2]!.querySelector('[title]')?.getAttribute('title')).toBe('1 of 3 non-brand answers')
  expect(firstRow.querySelector('a')!.getAttribute('href')).not.toContain('Human')

  expect(secondRow.cells[1]!.textContent).toBe('0% · non-brand queries')
  expect(secondRow.cells[1]!.querySelector('[title]')?.getAttribute('title')).toBe('0 of 2 non-brand answers')
  expect(secondRow.cells[2]!.textContent).toBe('50.0% · non-brand queries')
  expect(secondRow.cells[2]!.querySelector('[title]')?.getAttribute('title')).toBe('1 of 2 non-brand answers')

  // Unclassified-only project falls back to 'all queries', never 'non-brand queries'.
  expect(thirdRow.cells[1]!.textContent).toBe('100% · all queries')
  expect(thirdRow.cells[1]!.querySelector('[title]')?.getAttribute('title')).toBe('1 of 1 answers')

  // Switching to Branded reads only branded populations separately.
  fireEvent.click(screen.getByRole('radio', { name: 'Branded' }))
  expect(firstRow.cells[1]!.textContent).toBe('90.0% · branded queries')
  expect(firstRow.cells[1]!.querySelector('[title]')?.getAttribute('title')).toBe('9 of 10 branded answers')
  expect(secondRow.cells[1]!.textContent).toBe('Not measured · branded queries')
  expect(thirdRow.cells[1]!.textContent).toBe('100% · all queries')
})

test('shows an awaiting-baseline state rather than zero performance', async () => {
  const unstartedDoc = await renderOverviewTableDoc(fixture => {
    fixture.dashboard.portfolioOverview.projects.forEach(project => {
      project.hasMeasurement = false
      project.mentionPopulations = undefined
    })
  }, true)

  const unstartedRows = [...unstartedDoc.querySelectorAll('tbody tr')]
  expect(unstartedRows.length).toBe(3)
  for (const row of unstartedRows) {
    const cells = row.querySelectorAll('td')
    expect(cells[1]!.textContent).toBe('')
    expect(cells[2]!.textContent).toBe('')
    expect(cells[4]!.textContent).toBe('Not checked yet')
  }

  const unmeasuredDoc = await renderOverviewTableDoc(fixture => {
    fixture.dashboard.portfolioOverview.projects.forEach(project => {
      project.hasMeasurement = true
      project.whatChanged = {
        mode: 'simple',
        latestCheck: { runIds: ['run_latest'], createdAt: '2026-09-08T12:00:00.000Z' },
        comparison: { state: 'unavailable', reason: 'no-previous-check' },
        lostMentions: { queryCount: 0, queries: [], truncated: false },
        lostCitations: { queryCount: 0, queries: [], truncated: false },
        gainedMentions: { queryCount: 0, queries: [], truncated: false },
        gainedCitations: { queryCount: 0, queries: [], truncated: false },
        activeRuns: { count: 0, runIds: [] },
        items: [],
      }
      project.mentionPopulations = [{
        queryClass: 'non-brand',
        queryCount: 2,
        answerCount: 0,
        mentionCoverage: { numerator: null, denominator: null, rate: null },
        citationCoverage: { numerator: null, denominator: null, rate: null },
      }]
    })
  }, true)

  const unmeasuredRows = [...unmeasuredDoc.querySelectorAll('tbody tr')]
  for (const row of unmeasuredRows) {
    const cells = row.querySelectorAll('td')
    expect(cells[1]!.textContent).toBe('Not measured · non-brand queries')
    expect(cells[2]!.textContent).toBe('Not measured · non-brand queries')
  }
})
