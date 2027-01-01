import { expect, onTestFinished, test, vi } from 'vitest'
import { fireEvent, render, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'

import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { heyClient } from '../src/api.js'
import { parseVisibilitySelection } from '../src/lib/measurement-view-url.js'
import { mapInsightDtosToVms } from '../src/mappers/insight-mapper.js'
import { AdvancedMeasurementSection } from '../src/components/project/advanced-measurement/AdvancedMeasurementSection.js'
import { mockFetch } from './mock-fetch.js'
import { waitForState } from './wait-for-state.js'
import { getApiV1ProjectsByNameMeasurementPlanQueryKey, getApiV1ProjectsByNameQueriesQueryKey, getApiV1ProjectsByNameVisibilityReportQueryKey } from '@canonry/canonry-api-client/react-query'

import {
  expectTrendChartFirst, renderAt, visibilityReportQuery, visibilityReportResponse, queryTrackingWorkspaceResponse,
  measurementPlanResponse, measurementPlanV2Response, measurementOverviewResponse, measurementSetupResponse,
  simpleMeasurementSetupResponse, measurementDraftResponse, measurementReportResponse, competitorLandscapeResponse,
  expectNoResultsToolbar, expectNoScopePicker, jsonResponse, schedule, forceNoisyFreshVisibility, renderedPage,
  sweepControls, loadProjectPages,
} from './project-pages-fixture.js'

// Pass-through spy: the setup's Publish step sits behind a multi-step draft
// flow, so the route test reads the props ProjectPage hands the section.
vi.mock('../src/components/project/advanced-measurement/AdvancedMeasurementSection.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/components/project/advanced-measurement/AdvancedMeasurementSection.js')>()
  return { ...actual, AdvancedMeasurementSection: vi.fn(actual.AdvancedMeasurementSection) }
})

loadProjectPages()

test('the Portfolio route is an explicit non-embed project workspace', async () => {
  const html = await renderAt('/projects/project_citypoint/portfolio')

  expect(html).not.toMatch(/href="\/projects\/[^"/]+\/portfolio" class="project-subnav-link/)
  expect(html).toContain('Advanced measurement setup')
  expect(html).toContain('Loading advanced measurement setup')
  expect(html).not.toContain('Portfolio setup')
  expect(html).not.toContain('Coverage and performance')
})

test.each([false, true])('a Simple project retains its overview with or without a cached unified report (cached: %s)', async seedVisibilityReport => {
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, { seedVisibilityReport, schedule: schedule() })

  expect(html).toContain('AI Visibility')
  expect(html).toContain('Last 90 days')
  const doc = renderedPage(html)
  // A settled, absent plan must leave the skeleton with or without cached results (#953).
  expect(html).not.toContain('Loading project overview')
  expectTrendChartFirst(doc)
  expectNoScopePicker(doc)
  // The query list follows the numbers; gap counts are its Not mentioned and Not cited tabs.
  expect(within(doc.querySelector<HTMLElement>('#queries-list')!).getAllByRole('tab').map(tab => tab.textContent?.replace(/ \d+$/, ''))).toEqual(
    expect.arrayContaining(['All', 'Not mentioned', 'Not cited']))
  expect(html).not.toContain('Competitor gaps')
  const checks = within(sweepControls(doc))
  expect(checks.getByText('Next AI Visibility check Aug 7')).toBeTruthy()
  expect(checks.getByRole('button', { name: 'AI Visibility check running…' }).hasAttribute('disabled')).toBe(true)
  expect(html).not.toContain('Run now')
  expect(html).not.toContain('Set up advanced measurement')
  expect(html).not.toContain('Republish setup')
  expectNoResultsToolbar(doc)
  expect(html).not.toContain('Project signals')
  expect(html).not.toContain('Latest signals')
  if (seedVisibilityReport) {
    openEvidence(doc, false)
    // Deletion belongs to Settings, never the default results page.
    expect(within(doc).queryByRole('button', { name: 'Delete project' })).toBeNull()
  }
})

function openEvidence(page: HTMLElement, embed = false) {
  const section = page.querySelector<HTMLElement>(embed ? '#evidence-section' : '#queries-list')
  expect(section).not.toBeNull()
  if (embed) {
    expect((section as HTMLDetailsElement).open).toBe(true)
    expect(section!.querySelector('.evidence-table')).not.toBeNull()
    expect(section!.textContent).toContain('Mentions')
    expect(section!.textContent).toContain('Citations')
  } else {
    expect(section!.closest('details')).toBeNull()
    expect(section!.textContent).toContain('Not mentioned')
    expect(section!.textContent).toContain('Not cited')
  }
  // The report header owns the class, so the evidence has no class selector of its own.
  expect(section!.querySelector('select[aria-label="Query class"]')).toBeNull()
  return section!
}

test('closing Simple answer evidence restores its View control after a direct-link visit', async () => {
  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(item => item.project.id === 'project_citypoint')!
  const evidence = project.visibilityEvidence[0]!
  onTestFinished(mockFetch(url => {
    const path = new URL(url).pathname
    if (path.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (path.endsWith('/measurement-setup')) return jsonResponse(simpleMeasurementSetupResponse())
    if (path.endsWith('/runs')) return jsonResponse([])
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }))
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  onTestFinished(() => queryClient.clear())
  const router = createAppRouter(queryClient, { initialEntries: [`/projects/project_citypoint?evidenceId=${encodeURIComponent(evidence.id)}`] })
  await router.load()
  const page = render(<QueryClientProvider client={queryClient}><DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}><RouterProvider router={router} /></DashboardProvider></QueryClientProvider>)
  const directLink = await page.findByRole('dialog', { name: evidence.query })
  fireEvent.keyDown(directLink, { key: 'Escape' })
  await waitFor(() => expect(page.queryByRole('dialog')).toBeNull())
  expect(router.state.location.search.evidenceId).toBeUndefined()

  const table = document.querySelector<HTMLElement>('#queries-list')!
  const escaped = evidence.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  fireEvent.click(within(table).getByRole('button', { name: new RegExp(`^${escaped}`) }))
  const opener = within(table).getAllByRole('button', { name: 'Read answer', exact: true })[0]!
  for (const close of ['Escape', 'Close']) {
    opener.focus()
    fireEvent.click(opener)
    const dialog = await page.findByRole('dialog', { name: evidence.query })
    if (close === 'Escape') fireEvent.keyDown(dialog, { key: 'Escape' })
    else fireEvent.click(within(dialog).getByRole('button', { name: 'Close', exact: true }))
    await waitFor(() => expect(page.queryByRole('dialog')).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(opener))
    expect(router.state.location.search.evidenceId).toBeUndefined()
  }
})

test('an unpublished Advanced draft and stale report filters do not replace the Simple overview', async () => {
  const html = await renderAt('/projects/project_citypoint?measurementScope=group&measurementScopeKey=old&queryClass=unknown', undefined, {
    plan: { active: null },
    setup: measurementSetupResponse(),
    competitorLandscape: competitorLandscapeResponse(),
  })

  expect(html).toContain('AI Visibility')
  const doc = renderedPage(html)
  expectTrendChartFirst(doc)
  // Competitors have a page of their own.
  expect(html).not.toContain('Competitors over time')
  expect(html).not.toContain('cited (any page)')
  expectNoResultsToolbar(doc)
  // The explicit class selects Simple evidence. It must not open an Advanced report.
  expect(doc.querySelector('section[aria-label="AI visibility results"]')).toBeNull()
  expect(doc.querySelector('#queries-list')).not.toBeNull()
})

test.each([false, true])('a clean Simple dashboard shows older saved results immediately (embed: %s)', async embed => {
  const report = visibilityReportResponse({ mode: 'simple', queryClass: 'all', label: 'Older saved query' })
  report.selection.provenance = { kind: 'legacy-simple', definitionRevision: null }
  for (const population of report.populations.filter(population => population.queryClass !== 'unknown')) {
    population.summary.queryCount = 0
    population.summary.answerCount = 0
    population.trend = []
    population.queries = { items: [], total: 0, nextCursor: null }
  }
  const html = await renderAt('/projects/project_citypoint', embed ? { enabled: true } : undefined, {
    plan: { active: null }, visibilityReport: report,
  }, {
    configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      project.visibilityEvidence = [{
        ...project.visibilityEvidence[0]!, query: 'Older saved query', queryClass: null,
      }]
    },
  })
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const evidence = openEvidence(doc.body, embed)
  expect(evidence.textContent).toContain('Older saved query')
  if (embed) {
    expect(evidence.textContent).not.toContain('Manage queries')
    expect(evidence.querySelector('.evidence-table')!.textContent).not.toContain('Unclassified')
  }
  expectTrendChartFirst(doc, embed)
  expect(doc.querySelector('[role="radiogroup"][aria-label="Query type"]')).toBeNull()
  expect(html).not.toContain('frozen query classification')
})

test('project navigation ignores stale Agent Readiness onboarding markers', async () => {
  const html = await renderAt('/projects/project_citypoint/agent-readiness?onboarding=site-health')
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const link = [...doc.querySelectorAll<HTMLAnchorElement>('nav[aria-label="Project sections"] a')]
    .find(anchor => anchor.textContent === 'AI Visibility')

  expect(link).toBeTruthy()
  const destination = new URL(link!.href, 'http://localhost')
  expect(destination.pathname).toBe('/projects/Citypoint%20Dental%20NYC')
  expect(destination.search).toBe('')
})

test('a stale Agent Readiness onboarding marker cannot redirect the project overview', async () => {
  const fixture = createDashboardFixture({})
  const projectName = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!.project.name
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(
    getApiV1ProjectsByNameQueriesQueryKey({ client: heyClient, path: { name: projectName } }),
    [],
  )
  queryClient.setQueryData(
    getApiV1ProjectsByNameMeasurementPlanQueryKey({ client: heyClient, path: { name: projectName } }),
    { active: null },
  )
  queryClient.setQueryData(
    getApiV1ProjectsByNameVisibilityReportQueryKey(visibilityReportQuery(projectName, parseVisibilitySelection({}))),
    visibilityReportResponse(),
  )
  const router = createAppRouter(queryClient, {
    initialEntries: ['/projects/project_citypoint?onboarding=site-health'],
  })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  expect(await page.findByRole('heading', { name: 'AI Visibility' })).toBeTruthy()
  expect(router.state.location.pathname).toBe('/projects/project_citypoint')
})

test('an active setup uses the unified report without flashing legacy metrics', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, {
    plan: measurementPlanResponse(3, true),
    report: measurementReportResponse(3),
    visibilityReport: visibilityReportResponse({ mode: 'advanced' }),
  })

  expect(html).toContain('AI Visibility')
  expect(html).toContain('Properties named')
  expect(html).toContain('North')
  expect(html).toContain('AI Visibility check running')
  expect(html).not.toContain('Competitor gaps')
  expect(html).not.toContain('Republish setup')
  expectNoScopePicker(renderedPage(html))
})

test('a v2 whole-site report has a single scope picker and no legacy metrics or individual Property links', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, {
    plan: measurementPlanV2Response(4),
    overview: measurementOverviewResponse(),
    visibilityReport: visibilityReportResponse({ mode: 'advanced' }),
    competitorLandscape: competitorLandscapeResponse({
      scope: { kind: 'all-markets' },
      pinnedDomain: 'all-market-pin.example',
      observedDomain: 'all-market-rival.example',
    }),
    competitorLandscapeKey: { scope: 'all-markets' },
  })

  const doc = new DOMParser().parseFromString(html, 'text/html')
  const triggers = doc.querySelectorAll('.visibility-scope-trigger')
  expect(triggers).toHaveLength(1)
  const trigger = triggers[0]!
  expect(trigger.textContent).toBe('Whole site')
  const label = doc.getElementById(trigger.getAttribute('aria-labelledby')!.split(' ')[0]!)!
  expect(label.textContent).toBe('Measurement scope')
  expect(html).toContain('Properties named')
  expect(html).not.toContain('/properties/')
  expect(html).not.toContain('Edit setup')
  expect(html).toContain('Non-brand')
  expect(html).toContain('North')
  expect(html).toContain('1 of 1')
  expect(html).toContain('all-market-pin.example')
  expect(html).not.toContain('Republish setup')
  expect(html).not.toContain('Competitor gaps')
})

test('the unified visibility report owns scope, class, and error recovery without reading legacy endpoints', async () => {
  const observed: string[] = []
  let failNorth = true
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`
    observed.push(path)

    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/measurement-plan')) return jsonResponse(measurementPlanV2Response(4))
    if (path.endsWith('/measurement-setup')) {
      return jsonResponse({
        state: 'operational',
        nextAction: 'view_measurement',
        mode: 'active-v2',
        activeRevision: 4,
        activeSchemaVersion: 2,
        draft: null,
      })
    }
    if (url.pathname.endsWith('/visibility-report')) {
      if (url.searchParams.get('scope') === 'group' && url.searchParams.get('scopeKey') === 'north') {
        if (failNorth) {
          failNorth = false
          return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Synthetic failure' } }, 500)
        }
        return jsonResponse(visibilityReportResponse({
          mode: 'advanced',
          scope: 'group',
          scopeKey: 'north',
          scopeLabel: 'North',
          label: 'North Property',
        }))
      }
      return jsonResponse(visibilityReportResponse({ mode: 'advanced', nextCursor: 'cursor-2', total: 2 }))
    }
    if (url.pathname.endsWith('/analytics/competitors')) {
      return jsonResponse(competitorLandscapeResponse())
    }
    if (url.pathname.endsWith('/notes')) return jsonResponse({ notes: [] })
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // `runId` does not open a drawer on project routes or silently pin the
  // visibility report; only `measurementRunId` filters the report.
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint?runId=drawer-run&queryClass=non-brand'] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  expect(page.queryByRole('dialog')).toBeNull()
  expect(await page.findByRole('heading', { name: 'AI Visibility' })).toBeTruthy()
  expect(await page.findByRole('button', { name: 'North' })).toBeTruthy()
  const firstReportUrl = observed.find(path => path.includes('/visibility-report?') && path.includes('limit=100'))
  expect(firstReportUrl).toContain('scope=project')
  expect(firstReportUrl).toContain('queryClass=non-brand')
  expect(firstReportUrl).not.toContain('runId=drawer-run')
  expect(observed.some(path => path.includes('/measurement-overview?') || path.includes('/measurement-report?'))).toBe(false)

  const scopePicker = page.getByText('Whole site', { selector: 'summary, summary > span' }).closest('details')!
  fireEvent.click(page.getByText('Whole site', { selector: 'summary, summary > span' }))
  fireEvent.click(within(scopePicker).getByRole('button', { name: 'Select North' }))
  expect(await page.findByRole('heading', { name: 'AI visibility unavailable' })).toBeTruthy()
  expect(observed.some(path => path.includes('scope=group') && path.includes('scopeKey=north'))).toBe(true)

  fireEvent.click(page.getByRole('button', { name: 'Retry' }))
  expect(await page.findByRole('button', { name: 'Harbor House' })).toBeTruthy()
  expect(observed.some(path => path.includes('/measurement-report?'))).toBe(false)
}, 15_000)

test('Advanced project signals name the site-wide citation flag by domain and any page', async () => {
  const insight = (id: string, type: 'regression' | 'gain' | 'competitor-gained', title: string) => ({
    id, projectId: 'project_citypoint', runId: 'run-1', type, severity: 'high' as const, title,
    query: 'dentist open late', provider: 'gemini', dismissed: false, createdAt: '2026-08-02T00:00:00.000Z',
  })
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const path = decodeURIComponent(new URL(request.url, window.location.origin).pathname)
    if (path.endsWith('/runs')) return jsonResponse([])
    if (path.endsWith('/queries')) return jsonResponse([])
    if (path.endsWith('/measurement-plan')) return jsonResponse(measurementPlanV2Response(4))
    if (path.endsWith('/measurement-setup')) {
      return jsonResponse({ state: 'operational', nextAction: 'view_measurement', mode: 'active-v2', answerVisibilityProviderReady: true, activeRevision: 4, activeSchemaVersion: 2, draft: null })
    }
    if (path.endsWith('/measurement-overview')) return jsonResponse(measurementOverviewResponse())
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  // The insights as the overview read maps them, so the mapper's subject flag is exercised too.
  fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!.insights = mapInsightDtosToVms([
    { ...insight('insight-lost', 'regression', 'Citation lost'), recommendation: { action: 'Refresh the page on late hours', reason: 'It is a year old.' } },
    insight('insight-gain', 'gain', 'Citation gained'),
    insight('insight-rival', 'competitor-gained', 'Rival gained a citation'),
  ])
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint'] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  fireEvent.click(await page.findByText('Project signals', { selector: 'summary, summary > span' }))
  const signals = await page.findByRole('region', { name: 'Latest signals' })
  // These insights read the older flag (any page on the domain), not a
  // property's own pages, so each badge says so instead of a bare "Lost" or
  // "Cited" beside the per-property numbers.
  const badgeFor = (title: string) => within(signals).getByText(title).closest('.py-3')!.querySelector('details li > div:first-child')!.textContent
  expect(badgeFor('Citation lost')).toBe('citypointdental.com citation lost (any page)')
  expect(badgeFor('Citation gained')).toBe('citypointdental.com newly cited (any page)')
  // A competitor's gain borrows the "cited" state for the rival, never the project's domain.
  expect(badgeFor('Rival gained a citation')).toBe('Cited')

  // The badge names the kind of signal. What to do about it is a line of text, and only when there is something to do.
  const lost = within(within(signals).getByText('Citation lost').closest<HTMLElement>('.py-3')!)
  expect(lost.getByText('Regression')).toBeTruthy()
  expect(lost.getByText('Next step:').parentElement!.textContent).toBe('Next step: Refresh the page on late hours')
  expect(within(signals).getAllByText('Next step:')).toHaveLength(1)
})

test('a direct Portfolio URL falls back safely in embed mode', async () => {
  const html = await renderAt('/projects/project_citypoint/portfolio', {
    enabled: true,
    views: ['project'],
    projectTabs: ['portfolio', 'unknown'],
  })

  expect(html).toContain('Citypoint Dental NYC')
  expect(html).toContain('AI answers over time')
  expect(html).not.toContain('Import sitemap')
  // No dashboard chrome: the sidebar's Overview link stays out of the embed.
  expect(html).not.toContain('>Overview</a>')
  expect(html).not.toContain('Coverage and performance')
})

test('an embed with no project-tab allowlist never mounts Portfolio data reads', async () => {
  window.__CANONRY_CONFIG__ = { embed: { enabled: true, views: ['project'] } }
  const observed: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`
    observed.push(path)
    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (url.pathname.endsWith('/visibility-report')) return jsonResponse(visibilityReportResponse())
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint/portfolio'] })
  await router.load()
  const screen = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  expect(await screen.findByRole('heading', { name: 'AI answers over time' })).toBeTruthy()
  await waitForState(() => expect(observed.some(path => path.endsWith('/runs?kind=answer-visibility'))).toBe(true))
  await waitForState(() => expect(queryClient.isFetching()).toBe(0))
  expect(observed.filter(path =>
    path.endsWith('/queries')
    || path.includes('/measurement-report?')
    || path.includes('/measurement-overview?')
    || path.includes('/query-tracking'),
  )).toEqual([])
  expect(observed.filter(path => path.includes('/visibility-report?'))).toEqual([`/api/v1/projects/${fixture.dashboard.projects.find(project => project.project.id === 'project_citypoint')!.project.name}/visibility-report?queryClass=all&limit=1`])
})

test('embedded Queries and legacy Discovery URLs fall back before reading unpublished tracking or research data', async () => {
  window.__CANONRY_CONFIG__ = {
    embed: { enabled: true, views: ['project'], projectTabs: ['overview', 'queries', 'discovery'] },
  }
  const observed: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`
    observed.push(path)
    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (url.pathname.endsWith('/visibility-report')) return jsonResponse(visibilityReportResponse())
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  for (const tab of ['queries', 'discovery']) {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const router = createAppRouter(queryClient, { initialEntries: [`/projects/project_citypoint/${tab}`] })
    await router.load()
    const screen = render(
      <QueryClientProvider client={queryClient}>
        <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
          <RouterProvider router={router} />
        </DashboardProvider>
      </QueryClientProvider>,
    )
    expect(await screen.findByRole('heading', { name: 'AI answers over time' })).toBeTruthy()
    screen.unmount()
  }

  expect(observed.some(path => path.includes('/query-tracking') || path.includes('/research') || path.includes('/discover'))).toBe(false)
})

test('the Queries route reads the workspace and keeps scoped removal active after its URL update', async () => {
  const observed: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`
    observed.push(path)
    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (url.pathname.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (url.pathname.endsWith('/measurement-setup')) return jsonResponse({ state: 'unconfigured', nextAction: 'configure', mode: 'none', activeRevision: null, activeSchemaVersion: null, draft: null })
    if (url.pathname.endsWith('/query-tracking')) return jsonResponse(queryTrackingWorkspaceResponse())
    if (url.pathname.endsWith('/measurement-query-templates')) return jsonResponse({ templates: [] })
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint/queries?measurementScope=group&measurementScopeKey=north'] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  expect(await page.findByRole('heading', { name: 'Queries' })).toBeTruthy()
  expect(await page.findByText('Citypoint dentist')).toBeTruthy()
  expect(page.getByRole('tab', { name: 'Tracked' }).getAttribute('aria-selected')).toBe('true')
  await waitForState(() => expect(observed.some(path => path.endsWith('/query-tracking'))).toBe(true))
  expect(observed.some(path => path.includes('/discover') || path.includes('/research'))).toBe(false)

  fireEvent.click(page.getByRole('button', { name: 'Remove Citypoint dentist' }))
  await waitForState(() => expect(router.state.location.search.trackingQueryId).toBe('query-citypoint'))
  expect(router.state.location.search.measurementScope).toBe('group')
  expect(router.state.location.search.measurementScopeKey).toBe('north')
  expect(page.getByRole('heading', { name: 'Remove query' })).toBeTruthy()
  expect(page.queryByRole('heading', { name: 'Edit query' })).toBeNull()
  expect(page.getByText('Only assignments in North · Group will be removed. Earlier results stay unchanged.')).toBeTruthy()
})

// The fixture's Citypoint project has a queued AI sweep; dropping it leaves only the completed one.
function dashboardFixture(sweepActive: boolean) {
  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  if (!sweepActive) project.recentRuns = project.recentRuns.filter(run => run.status !== 'queued' && run.status !== 'running')
  expect(project.recentRuns.some(run => run.kind === 'answer-visibility' && run.status === 'queued')).toBe(sweepActive)
  return fixture
}

test.each([true, false])('the Queries route pauses Confirm while a sweep is queued (queued: %s)', async sweepActive => {
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    if (url.pathname.endsWith('/runs')) return jsonResponse([])
    if (url.pathname.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (url.pathname.endsWith('/measurement-setup')) return jsonResponse({ state: 'unconfigured', nextAction: 'configure', mode: 'none', activeRevision: null, activeSchemaVersion: null, draft: null })
    if (url.pathname.endsWith('/query-tracking')) return jsonResponse(queryTrackingWorkspaceResponse())
    if (url.pathname.endsWith('/query-tracking/preview')) {
      const { workspaceVersion, active } = queryTrackingWorkspaceResponse()
      return jsonResponse({
        mode: 'advanced', workspaceVersion, previewToken: `qtp_${'c'.repeat(64)}`, reviewedAt: '2026-09-04T12:15:00.000Z', active, tracked: [],
        diff: { added: [], removed: [{ queryId: 'query-citypoint', queryText: 'Citypoint dentist', assignmentCount: 1 }], reused: [], unchanged: [], noOp: false },
        workload: { existingNodes: 1, existingProviderCalls: 1, nextSweepNodes: 0, nextSweepProviderCalls: 0, addedNodes: 0, addedProviderCalls: 0, removedNodes: 1, removedProviderCalls: 1 },
      })
    }
    if (url.pathname.endsWith('/measurement-query-templates')) return jsonResponse({ templates: [] })
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = dashboardFixture(sweepActive)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint/queries'] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  fireEvent.click(await page.findByRole('button', { name: 'Remove Citypoint dentist' }))
  fireEvent.click(page.getByRole('button', { name: 'Review changes' }))
  const confirm = await page.findByRole('button', { name: 'Confirm changes' }) as HTMLButtonElement
  expect(confirm.disabled).toBe(sweepActive)
  const message = page.queryByText('A check is queued or running. Publish after it finishes.')
  expect(message?.getAttribute('role') ?? null).toBe(sweepActive ? 'status' : null)
})

test.each([true, false])('the Portfolio route passes a queued sweep to setup Publish (queued: %s)', async sweepActive => {
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })
  const section = vi.mocked(AdvancedMeasurementSection)
  section.mockClear()

  const fixture = dashboardFixture(sweepActive)
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint/portfolio'] })
  await router.load()
  render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  await waitForState(() => expect(section).toHaveBeenCalled())
  expect(section.mock.lastCall![0].sweepActive).toBe(sweepActive)
})

test('the legacy Discovery route opens the separate research workspace without tracking reads', async () => {
  const observed: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`
    observed.push(path)
    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (url.pathname.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (url.pathname.endsWith('/measurement-setup')) return jsonResponse({ state: 'unconfigured', nextAction: 'configure', mode: 'none', activeRevision: null, activeSchemaVersion: null, draft: null })
    if (url.pathname.endsWith('/discover/sessions')) return jsonResponse([])
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint/discovery'] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  expect(await page.findByRole('heading', { name: 'Queries' })).toBeTruthy()
  expect(await page.findByRole('heading', { name: 'Describe your customer' })).toBeTruthy()
  expect(page.getByRole('tab', { name: 'Research' }).getAttribute('aria-selected')).toBe('true')
  expect(page.getByRole('tab', { name: 'Find queries' }).getAttribute('aria-selected')).toBe('true')
  await waitForState(() => expect(observed.some(path => path.includes('/discover/sessions'))).toBe(true))
  expect(observed.some(path => path.includes('/query-tracking'))).toBe(false)
})

test('the Portfolio workspace refreshes its setup data without reading a report early', async () => {
  const observed: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`
    observed.push(path)

    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/queries')) {
      return jsonResponse([{ id: 'query-new', query: 'new service query', createdAt: '2026-08-01T12:00:00.000Z' }])
    }
    if (path.endsWith('/measurement-plan')) {
      return jsonResponse(measurementPlanResponse(8))
    }
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const projectName = fixture.dashboard.projects.find(project => project.project.id === 'project_citypoint')!.project.name
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: 300_000 } } })
  const queriesKey = getApiV1ProjectsByNameQueriesQueryKey({ client: heyClient, path: { name: projectName } })
  const planKey = getApiV1ProjectsByNameMeasurementPlanQueryKey({ client: heyClient, path: { name: projectName } })
  queryClient.setQueryData(queriesKey, [
    { id: 'query-old', query: 'old service query', createdAt: '2026-08-01T11:00:00.000Z' },
  ])
  queryClient.setQueryData(planKey, measurementPlanResponse(7))
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint/portfolio'] })
  await router.load()
  render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  await waitFor(() => {
    expect(observed.some(path => path.endsWith('/queries'))).toBe(true)
    expect(observed.some(path => path.endsWith('/measurement-plan'))).toBe(true)
  })
  expect(queryClient.getQueryData(queriesKey)).toEqual([
    { id: 'query-new', query: 'new service query', createdAt: '2026-08-01T12:00:00.000Z' },
  ])
  expect(queryClient.getQueryData(planKey)).toEqual(measurementPlanResponse(8))
  expect(observed.some(path => path.includes('/measurement-report?'))).toBe(false)
})

test('a failed setup read blocks setup instead of looking planless', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`

    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/queries')) return jsonResponse([])
    if (path.endsWith('/measurement-setup') || path.endsWith('/measurement-plan/draft')) {
      return jsonResponse({ code: 'INTERNAL_ERROR', message: 'temporary failure' }, 500)
    }
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint/portfolio'] })
  await router.load()
  const screen = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  await waitFor(() => {
    expect(screen.getByText('Could not load advanced measurement setup.')).toBeTruthy()
  })
  expect(screen.queryByRole('button', { name: 'Read sitemap' })).toBeNull()
  expect(screen.queryByRole('button', { name: 'Publish setup' })).toBeNull()
})

test('a failed setup read keeps project results and the global run action visible without exposing setup actions', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`

    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/measurement-plan') || path.endsWith('/measurement-setup')) {
      return jsonResponse({ code: 'INTERNAL_ERROR', message: 'temporary failure' }, 500)
    }
    if (url.pathname.endsWith('/visibility-report')) return jsonResponse(visibilityReportResponse())
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint'] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  expect(await page.findByText('Could not check the advanced measurement setup. Existing project-wide results remain available.')).toBeTruthy()
  expect(await page.findByRole('heading', { name: 'AI Visibility' })).toBeTruthy()
  expect(page.getByRole('button', { name: 'AI Visibility check running…' })).toBeTruthy()
  expect(page.queryByRole('button', { name: 'Set up advanced measurement' })).toBeNull()
  expect(page.getByRole('button', { name: 'Retry setup check' })).toBeTruthy()
})

test('cached setup and queries remain usable when their background refresh fails', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`

    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/measurement-setup')) return jsonResponse(measurementSetupResponse(7))
    if (path.endsWith('/measurement-plan/draft')) return jsonResponse(measurementDraftResponse())
    if (path.endsWith('/queries') || path.endsWith('/measurement-plan')) {
      return jsonResponse({ code: 'INTERNAL_ERROR', message: 'temporary failure' }, 500)
    }
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const projectName = fixture.dashboard.projects.find(project => project.project.id === 'project_citypoint')!.project.name
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const queriesKey = getApiV1ProjectsByNameQueriesQueryKey({ client: heyClient, path: { name: projectName } })
  const planKey = getApiV1ProjectsByNameMeasurementPlanQueryKey({ client: heyClient, path: { name: projectName } })
  queryClient.setQueryData(queriesKey, [
    { id: 'query-old', query: 'old service query', createdAt: '2026-08-01T11:00:00.000Z' },
  ])
  queryClient.setQueryData(planKey, measurementPlanResponse(7, true))
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint/portfolio'] })
  await router.load()
  const screen = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  await waitFor(() => {
    expect(queryClient.getQueryState(planKey)?.status).toBe('error')
    expect(queryClient.getQueryState(queriesKey)?.status).toBe('error')
  })
  expect(screen.getByRole('heading', { name: 'Properties' })).toBeTruthy()
  expect(screen.queryByText('Could not load the active measurement setup.')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Continue with 1 Property' }))
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Queries' })).toBeTruthy())
  expect(screen.getByText('old service query')).toBeTruthy()
})

test('a DISABLED schedule promises no next sweep, even though the row still carries a stale nextRunAt', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, { schedule: schedule({ enabled: false }) })

  expect(html).not.toContain('Next AI Visibility check')
  // The override is still offered — a paused schedule is exactly when someone
  // needs to run one by hand.
  expect(html).toContain('AI Visibility check')
})

test('a fresh project offers setup and only invites a scan until Agent Readiness has evidence', async () => {
  const unmappedProject = {
    configureFixture(dashboard: ReturnType<typeof createDashboardFixture>['dashboard']) {
      forceNoisyFreshVisibility(dashboard)
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      project.project.providers = ['gemini']
      dashboard.settings.providerStatuses = []
    },
    settleReadiness: true,
    readiness: false,
  }

  const html = await renderAt('/projects/project_citypoint', undefined, undefined, unmappedProject)
  const doc = renderedPage(html)
  // One group of actions with one main button: the other way in stands beside it as a quiet one.
  const mainOf = (page: HTMLElement) => within(sweepControls(page)).getAllByRole('button')
    .filter(button => button.classList.contains('bg-accent')).map(button => button.textContent)
  const wayIn = within(sweepControls(doc)).getByRole('button', { name: 'Check Agent Readiness' })
  expect(wayIn.nextElementSibling?.textContent).toBe('Set up AI Visibility')
  expect(mainOf(doc)).toEqual(['Set up AI Visibility'])
  expectTrendChartFirst(doc)
  expect(html).not.toContain('Competitor gaps')
  expect([...doc.querySelectorAll('h2')].map(heading => heading.textContent)).not.toContain('By engine')
  expect(html).not.toContain('Competitive mention and citation gaps appear after the first AI Visibility check.')
  expect(html).toContain('The trend starts with the next check')
  expect(html.match(/No data/g) ?? []).toHaveLength(0)
  expect(html.match(/Run a check first/g) ?? []).toHaveLength(0)
  expect(html).not.toContain('No comparison yet')
  expect(html).not.toContain('Run another check')
  expect(html).not.toContain('Baseline captured')
  expect(html).not.toContain('Run AI Visibility check')

  const siteHealth = await renderAt('/projects/project_citypoint/agent-readiness', undefined, undefined, unmappedProject)
  expect(siteHealth).not.toContain('>Check Agent Readiness<')

  // An invitation to map a site that is already mapped is just a wrong label.
  // Nothing in the sweep-readiness flags carries this, so it is read separately.
  const alreadyMapped = await renderAt('/projects/project_citypoint', undefined, undefined, {
    ...unmappedProject,
    siteHealthScan: 'completed',
  })
  expect(alreadyMapped).not.toContain('>Check Agent Readiness<')
  expect(alreadyMapped).toContain('Set up AI Visibility')

  // A bounded first run that hits the page or duration budget lands as
  // `partial`. It is still a scan the operator can open, so the invitation to
  // map the site is just as wrong as after a complete one.
  const partiallyMapped = await renderAt('/projects/project_citypoint', undefined, undefined, {
    ...unmappedProject,
    siteHealthScan: 'partial',
  })
  expect(partiallyMapped).not.toContain('>Check Agent Readiness<')
  const scanned = renderedPage(partiallyMapped)
  expect(within(sweepControls(scanned)).getByRole('button', { name: 'View Agent Readiness score' })).toBeTruthy()
  expect(mainOf(scanned)).toEqual(['Set up AI Visibility'])

  // A failed scan left nothing to read, so the invitation still stands.
  const failedScan = await renderAt('/projects/project_citypoint', undefined, undefined, {
    ...unmappedProject,
    siteHealthScan: 'failed',
  })
  expect(failedScan).toContain('>Check Agent Readiness<')
})

test('a first sweep in flight replaces empty-state instructions with one live status', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      const queuedProjectRun = project.recentRuns.find(run => run.status === 'queued')!
      const queuedDashboardRun = dashboard.runs.find(run => run.status === 'queued')!
      forceNoisyFreshVisibility(dashboard)
      const freshProject = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      freshProject.recentRuns = [queuedProjectRun]
      dashboard.runs = [queuedDashboardRun]
    },
    settleReadiness: true,
    readiness: true,
  })

  expectTrendChartFirst(html)
  expect(html).not.toContain('Competitive mention and citation gaps appear after the first AI Visibility check.')
  expect(html.match(/No data/g) ?? []).toHaveLength(0)
  expect(html.match(/Run a check first/g) ?? []).toHaveLength(0)
  expect(html).not.toContain('No comparison yet')
})
