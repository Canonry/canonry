import { afterEach, beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { aggregateSentiment, projectDtoSchema, projectOverviewDtoSchema, sentimentSettingsSchema, sentimentSummarySchema } from '@canonry/canonry-contracts'
import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { preloadShellDetails } from '../src/App.js'
import { heyClient } from '../src/api.js'
import { parseVisibilitySelection } from '../src/lib/measurement-view-url.js'
import { AINYC_LATEST_RUN, ainycLandscape, ainycMentionShare, ainycMetrics, ainycProviderScores, ainycRuns } from './ainyc-visibility-fixture.js'
import { toRunListItem } from '../src/build-dashboard.js'
import { mapInsightDtosToVms } from '../src/mappers/insight-mapper.js'
import { AdvancedMeasurementSection } from '../src/components/project/advanced-measurement/AdvancedMeasurementSection.js'
import { mockFetch } from './mock-fetch.js'
import { waitForState } from './wait-for-state.js'
import { getApiV1ProjectsByNameMeasurementPlanQueryKey, getApiV1ProjectsByNameQueriesQueryKey, getApiV1ProjectsByNameAnalyticsCompetitorsQueryKey, getApiV1ProjectsByNameQueryKey, getApiV1ProjectsByNameRunsQueryKey, getApiV1ProjectsByNameVisibilityReportQueryKey } from '@canonry/canonry-api-client/react-query'
import {
  expectTrendChartFirst,
  renderAt,
  visibilityReportQuery,
  visibilityReportResponse,
  queryTrackingWorkspaceResponse,
  measurementPlanResponse,
  measurementPlanV2Response,
  measurementOverviewResponse,
  measurementSetupResponse,
  simpleMeasurementSetupResponse,
  measurementDraftResponse,
  measurementReportResponse,
  competitorLandscapeResponse,
  expectNoResultsToolbar,
  expectNoScopePicker,
  openEvidence,
  dashboardFixture,
  jsonResponse,
  schedule,
  forceNoisyFreshVisibility,
  withAinycSweeps,
  contextRow,
  renderScopeRoute,
  renderedPage,
  sweepControls,
} from './portfolio-route-fixture.js'

// Pass-through spy: the setup's Publish step sits behind a multi-step draft
// flow, so the route test reads the props ProjectPage hands the section.
vi.mock('../src/components/project/advanced-measurement/AdvancedMeasurementSection.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/components/project/advanced-measurement/AdvancedMeasurementSection.js')>()
  return { ...actual, AdvancedMeasurementSection: vi.fn(actual.AdvancedMeasurementSection) }
})

beforeAll(async () => {
  await preloadShellDetails()
}, 60_000)

afterEach(() => {
  cleanup()
  focusManager.setFocused(undefined)
  delete window.__CANONRY_CONFIG__
})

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

  expect(html).toContain('AI answers over time')
  expect(html).toContain('Time window')
  const doc = renderedPage(html)
  // A settled, absent plan must leave the skeleton with or without cached results (#953).
  expect(html).not.toContain('Loading project overview')
  expectTrendChartFirst(doc)
  expectNoScopePicker(doc)
  expect(html).toContain('Where competitors are winning')
  expect(html).toContain('Mention gaps')
  expect(html).toContain('Citation gaps')
  expect(html).toContain('Query evidence')
  // The disclosure toggle is named by its heading alone; its meta line describes it.
  const evidenceToggle = /<summary class="overview-disclosure-summary" aria-labelledby="([^"]+)"[^>]*><h2 id="([^"]+)" class="overview-disclosure-title">Query evidence<\/h2>/.exec(html)
  expect(evidenceToggle).not.toBeNull()
  expect(evidenceToggle![1]).toBe(evidenceToggle![2])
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
    openEvidence(doc)
    // Deletion belongs to Settings, never the default results page.
    expect(within(doc).queryByRole('button', { name: 'Delete project' })).toBeNull()
  }
})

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

  const table = document.querySelector<HTMLElement>('#evidence-section')!
  fireEvent.click(within(table).getByRole('button', { name: evidence.query, exact: true }))
  const opener = within(table).getAllByRole('button', { name: 'View', exact: true })[0]!
  for (const close of ['Escape', 'Close']) {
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

  expect(html).toContain('AI answers over time')
  const doc = renderedPage(html)
  expectTrendChartFirst(doc)
  expect(html).toContain('Query evidence')
  expect(html).toContain('Competitors over time')
  expect(html).toContain('pinned.example')
  expect(html).toContain('observed.example')
  expect(html.indexOf('pinned.example')).toBeLessThan(html.indexOf('observed.example'))
  expect(html).not.toContain('cited (any page)')
  expectNoResultsToolbar(doc)
  expect(html).not.toContain('Unclassified queries')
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
  const evidence = openEvidence(doc.body)
  const table = evidence.querySelector('.evidence-table')!
  expect(table.textContent).toContain('Older saved query')
  if (embed) {
    expect(evidence.textContent).not.toContain('Manage queries')
  } else {
    expect((within(evidence).getByLabelText('Query class') as HTMLSelectElement).value).toBe('all')
    expect(table.textContent).toContain('Unclassified')
  }
  expectTrendChartFirst(doc)
  expect(doc.querySelector('select[aria-label="Query type"]')).toBeNull()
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

  expect(await page.findByRole('heading', { name: 'AI answers over time' })).toBeTruthy()
  expect(router.state.location.pathname).toBe('/projects/project_citypoint')
})

test('an active setup uses the unified report without flashing legacy metrics', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, {
    plan: measurementPlanResponse(3, true),
    report: measurementReportResponse(3),
    visibilityReport: visibilityReportResponse({ mode: 'advanced' }),
  })

  expect(html).toContain('Non-brand queries')
  expect(html).toContain('Properties mentioned')
  expect(html).toContain('Harbor House')
  expect(html).toContain('AI Visibility check running')
  // Competitor history remains available on the legacy Advanced Measurement
  // surface; group-only scope does not exist until a v2 plan is active.
  expect(html).toContain('Competitors over time')
  expect(html).not.toContain('Where competitors are winning')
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
  expect(trigger.closest('.project-context-scope')?.parentElement).toBe(contextRow(doc))
  expect(trigger.textContent).toBe('Whole site')
  const label = doc.getElementById(trigger.getAttribute('aria-labelledby')!.split(' ')[0]!)!
  expect(label.textContent).toBe('Measurement scope')
  expect(html).toContain('Properties mentioned')
  expect(html).not.toContain('/properties/')
  expect(html).not.toContain('Edit setup')
  expect(html).toContain('Non-brand queries')
  expect(html).toContain('Harbor House')
  expect(html).toContain('1 of 1')
  expect(html).toContain('all-market-pin.example')
  expect(html).toContain('all-market-rival.example')
  expect(html).toContain('All markets')
  const you = doc.querySelector('.av-grid[aria-label="Competitors over time"] tbody tr')!
  expect(you.querySelectorAll('td')[3]!.textContent).toBe('2 of 8citypoint.example cited (any page)')
  expect(html).not.toContain('Republish setup')
  expect(html).not.toContain('Where competitors are winning')
})

test('the unified visibility report owns scope, class, paging, search, and answer drill-in', async () => {
  const observed: string[] = []
  let releaseSearch: (() => void) | undefined
  let failRetrySearch = true
  const searchGate = new Promise<void>(resolve => { releaseSearch = resolve })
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
      if (url.searchParams.get('queryKey')) {
        return jsonResponse(visibilityReportResponse({
          mode: 'advanced',
          scope: 'group',
          scopeKey: 'north',
          scopeLabel: 'North',
          label: 'Harbor Search Result',
          evidence: true,
        }))
      }
      if (url.searchParams.get('search') === 'retry') {
        if (failRetrySearch) {
          failRetrySearch = false
          return jsonResponse({ code: 'INTERNAL_ERROR', message: 'Synthetic failure' }, 500)
        }
        return jsonResponse(visibilityReportResponse({ mode: 'advanced', label: 'Recovered Search Result' }))
      }
      if (url.searchParams.get('cursor') === 'cursor-2') {
        return jsonResponse(visibilityReportResponse({
          mode: 'advanced',
          label: 'Harbor Annex',
          targetKey: 'harbor-annex',
          total: 2,
        }))
      }
      if (url.searchParams.get('search') === 'harbor') {
        await searchGate
        return jsonResponse(visibilityReportResponse({
          mode: 'advanced',
          scope: 'group',
          scopeKey: 'north',
          scopeLabel: 'North',
          label: 'Harbor Search Result',
        }))
      }
      if (url.searchParams.get('scope') === 'group' && url.searchParams.get('scopeKey') === 'north') {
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
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  // Global runId belongs to the run drawer. It must not silently pin this
  // report; only measurementRunId is a visibility-report filter.
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint?runId=drawer-run&queryClass=non-brand'] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  // The global drawer owns `runId`; close it before exercising the report and
  // keep the first report URL assertion below as the boundary guard.
  fireEvent.click(await page.findByRole('button', { name: 'Close' }))
  expect(await page.findByText('Harbor House')).toBeTruthy()
  const firstReportUrl = observed.find(path => path.includes('/visibility-report?'))
  expect(firstReportUrl).toContain('scope=project')
  expect(firstReportUrl).toContain('queryClass=non-brand')
  expect(firstReportUrl).toContain('limit=25')
  expect(firstReportUrl).not.toContain('runId=drawer-run')
  expect(observed.some(path => path.includes('/measurement-overview?') || path.includes('/measurement-report?'))).toBe(false)

  fireEvent.click(page.getByText('Query results', { selector: 'span' }).closest('summary')!)
  fireEvent.click(page.getByRole('button', { name: 'Next queries' }))
  expect(await page.findByText('Harbor Annex')).toBeTruthy()
  expect(observed.some(path => path.includes('cursor=cursor-2'))).toBe(true)
  expect(observed.some(path => path.includes('cursor=cursor-2') && path.includes('runId=drawer-run'))).toBe(false)

  const scopePicker = page.getByText('Whole site', { selector: 'summary, summary > span' }).closest('details')!
  fireEvent.click(page.getByText('Whole site', { selector: 'summary, summary > span' }))
  fireEvent.click(within(scopePicker).getByRole('button', { name: 'Select North' }))
  expect(await page.findByText('North Property')).toBeTruthy()
  expect(observed.some(path => path.includes('scope=group') && path.includes('scopeKey=north'))).toBe(true)

  fireEvent.click(page.getByText('Query results', { selector: 'span' }).closest('summary')!)
  fireEvent.change(page.getByLabelText('Search Non-brand queries'), { target: { value: 'harbor' } })
  await waitForState(() => expect(observed.some(path => path.includes('search=harbor'))).toBe(true))
  expect((page.getByLabelText('Search Non-brand queries') as HTMLInputElement).value).toBe('harbor')
  releaseSearch!()
  expect(await page.findByText('Harbor Search Result')).toBeTruthy()
  expect(observed.some(path => path.includes('/measurement-report?'))).toBe(false)

  fireEvent.click(page.getByRole('button', { name: 'View answers for Harbor Search Result · OpenAI' }))
  expect(await page.findByText('Stored answer text.')).toBeTruthy()
  await waitForState(() => expect(observed.some(path => path.includes('queryKey=visibility-query-old'))).toBe(true))
  fireEvent.click(page.getByRole('button', { name: 'Close answers' }))
  await waitFor(() => expect(page.queryByRole('button', { name: 'Close answers' })).toBeNull())

  fireEvent.change(page.getByLabelText('Search Non-brand queries'), { target: { value: 'retry' } })
  expect(await page.findByRole('heading', { name: 'AI visibility unavailable' })).toBeTruthy()
  fireEvent.click(page.getByRole('button', { name: 'Retry' }))
  expect(await page.findByText('Recovered Search Result')).toBeTruthy()
  expect((page.getByLabelText('Search Non-brand queries') as HTMLInputElement).value).toBe('retry')
}, 15_000)

test('pinning a market competitor writes only a draft action and refetches that market landscape', async () => {
  const calls: Array<{ path: string; method: string; body: string; idempotencyKey: string | null }> = []
  let mutationSettled = false
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = input instanceof Request ? input : new Request(input, init)
    const url = new URL(request.url, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`
    const body = await request.clone().text()
    calls.push({ path, method: request.method, body, idempotencyKey: request.headers.get('idempotency-key') })

    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/queries')) return jsonResponse([])
    if (path.endsWith('/measurement-plan')) return jsonResponse(measurementPlanV2Response(4))
    if (path.endsWith('/measurement-setup')) {
      return jsonResponse({
        state: 'operational',
        nextAction: 'view_measurement',
        mode: 'active-v2',
        activeRevision: 4,
        activeSchemaVersion: 2,
        draft: mutationSettled ? { etag: '"mpd_1"', updatedAt: '2026-08-03T12:00:00.000Z' } : null,
      })
    }
    if (url.pathname.endsWith('/measurement-overview')) {
      return jsonResponse(measurementOverviewResponse({ scope: 'group', scopeKey: 'north', scopeLabel: 'North' }))
    }
    if (url.pathname.endsWith('/analytics/competitors')) {
      const response = competitorLandscapeResponse({
        scope: { kind: 'group', groupKey: 'north' },
        pinnedLabel: mutationSettled ? 'Draft rival' : 'North pin',
        observedLabel: 'Observed rival',
        pinnedDomain: mutationSettled ? 'draft-rival.example' : 'north-pin.example',
      })
      return jsonResponse({
        ...response,
        marketState: {
          activeRevision: 4,
          draft: mutationSettled ? { etag: '"mpd_1"', pendingCompetitorDomains: ['observed.example'] } : null,
        },
      })
    }
    if (url.pathname.endsWith('/measurement-plan/draft/actions/pin-competitor') && request.method === 'POST') {
      mutationSettled = true
      return jsonResponse({
        etag: '"mpd_1"',
        changed: true,
        warnings: [],
        counts: { targets: 1, includedTargets: 1, assignments: 1, unclassifiedAssignments: 0, groups: 1, competitors: 1 },
        groupKey: 'north',
        competitor: { stableKey: 'competitor-observed.example', label: 'Observed rival', domain: 'observed.example', aliases: ['Observed rival'] },
        draftCreated: true,
        published: { revision: 4, competitorsChanged: false },
      })
    }
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint?scope=group:north'] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  expect(calls.some(call => call.path.includes('/analytics/competitors?'))).toBe(false)
  fireEvent.click(await page.findByText('Competitor history', { selector: 'summary, summary > span' }))
  fireEvent.click(await page.findByRole('button', { name: 'Pin observed.example' }))

  await waitForState(() => expect(calls.some(call => call.path.endsWith('/measurement-plan/draft/actions/pin-competitor') && call.method === 'POST')).toBe(true))
  const mutation = calls.find(call => call.path.endsWith('/measurement-plan/draft/actions/pin-competitor'))!
  expect(JSON.parse(mutation.body)).toEqual({ expectedActiveRevision: 4, groupKey: 'north', domain: 'observed.example' })
  expect(mutation.idempotencyKey).toBeTruthy()

  const mutationIndex = calls.indexOf(mutation)
  await waitForState(() => expect(calls.slice(mutationIndex + 1).some(call => (
    call.method === 'GET' && call.path.includes('/analytics/competitors?') && call.path.includes('groupKey=north')
  ))).toBe(true))
  expect(await page.findByRole('rowheader', { name: 'Draft rival draft-rival.example' })).toBeTruthy()
  expect(calls.some(call => call.path.includes('/measurement-plan/draft/actions/publish'))).toBe(false)
})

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
    insight('insight-lost', 'regression', 'Citation lost'),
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
  expect(screen.queryByRole('button', { name: 'Review sitemap' })).toBeNull()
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
  expect(await page.findByRole('heading', { name: 'AI answers over time' })).toBeTruthy()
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
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Groups' })).toBeTruthy())
  fireEvent.click(screen.getByRole('button', { name: 'Continue without groups' }))
  await waitFor(() => expect(screen.getByRole('heading', { name: 'Queries' })).toBeTruthy())
  expect(screen.getByText('old service query')).toBeTruthy()
})

test('cached competitor history remains visible when its background refresh fails', async () => {
  const disabledSentiment = sentimentSummarySchema.parse({
    ...aggregateSentiment([], { disabled: true }), configured: false, queries: [], reason: null, evaluationDefinition: null, breakdowns: [],
    selection: { mode: 'simple', scope: 'project', queryClass: 'branded', runId: null, revision: null, evaluationDefinitionId: null },
  })
  const disabledSentimentSettings = sentimentSettingsSchema.parse({
    installEnabled: false, enabled: false, ready: false, readinessReasons: ['Sentiment is disabled in install configuration.'],
    model: 'jev-1.13.0', enablementEpoch: 0, completionBoundary: 0,
    evaluationDefinitionId: null, actions: { configure: false, backfill: false }, experimental: false, disclosure: 'Sentiment quality has not completed independent evaluation.',
  })
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`

    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/queries')) return jsonResponse([])
    if (path.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (path.endsWith('/measurement-setup')) return jsonResponse(simpleMeasurementSetupResponse())
    if (url.pathname.endsWith('/visibility-report')) return jsonResponse(visibilityReportResponse({ mode: 'simple' }))
    if (url.pathname.endsWith('/sentiment')) return jsonResponse(disabledSentiment)
    if (url.pathname.endsWith('/sentiment/settings')) return jsonResponse(disabledSentimentSettings)
    if (url.pathname.endsWith('/sentiment/jobs')) return jsonResponse({ jobs: [] })
    if (url.pathname.endsWith('/analytics/competitors')) {
      return jsonResponse({ code: 'INTERNAL_ERROR', message: 'temporary failure' }, 500)
    }
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const projectName = fixture.dashboard.projects.find(project => project.project.id === 'project_citypoint')!.project.name
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(
    getApiV1ProjectsByNameMeasurementPlanQueryKey({ client: heyClient, path: { name: projectName } }),
    { active: null },
  )
  queryClient.setQueryData(
    getApiV1ProjectsByNameAnalyticsCompetitorsQueryKey({
      client: heyClient,
      path: { name: projectName },
      query: { window: '30d', queryClass: 'non-brand' },
    }),
    competitorLandscapeResponse({ pinnedDomain: 'cached-pin.example', observedDomain: 'cached-observed.example' }),
  )
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint'] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  // Cached history stays dormant until the operator opens it.
  expect(queryClient.getQueryState(getApiV1ProjectsByNameAnalyticsCompetitorsQueryKey({
    client: heyClient, path: { name: projectName }, query: { window: '30d', queryClass: 'non-brand' },
  }))?.fetchStatus).toBe('idle')
  expect(page.getByRole('rowheader', { name: 'Pinned operator cached-pin.example' }).closest<HTMLDetailsElement>('details.visibility-disclosure')?.open).toBe(false)
  fireEvent.click(await page.findByText('Competitor history', { selector: 'summary, summary > span' }))
  await waitForState(() => expect(queryClient.getQueryState(
    getApiV1ProjectsByNameAnalyticsCompetitorsQueryKey({
      client: heyClient,
      path: { name: projectName },
      query: { window: '30d', queryClass: 'non-brand' },
    }),
  )?.status).toBe('error'))
  expect(page.getByRole('rowheader', { name: 'Pinned operator cached-pin.example' })).toBeTruthy()
  expect(page.getByRole('rowheader', { name: 'Observed rival cached-observed.example' })).toBeTruthy()
  expect(page.queryByLabelText('Favorable answer scores')).toBeNull()
  expect(page.getByRole('alert').textContent).toContain('Could not refresh competitors over time. Showing the last available data.')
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
  const actions = contextRow(doc).querySelectorAll('[data-project-actions] button')
  expect([...actions].map(button => button.textContent)).toEqual(['Check Agent Readiness'])
  expect(within(sweepControls(doc)).getByRole('button', { name: 'Set up AI Visibility' })).toBeTruthy()
  expectTrendChartFirst(doc)
  expect(html).not.toContain('Where competitors are winning')
  expect([...doc.querySelectorAll('h2')].map(heading => heading.textContent)).not.toContain('By engine')
  expect(html).toContain('Competitors over time')
  expect(html).toContain('Add competitor')
  expect(html).not.toContain('Competitive mention and citation gaps appear after the first AI Visibility check.')
  expect(html).not.toContain('No completed check')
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
  const scannedRow = contextRow(renderedPage(partiallyMapped))
  expect([...scannedRow.querySelectorAll('[data-project-actions] button')].map(button => button.textContent)).toContain('View Agent Readiness score')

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
  // Past sweeps says the queued sweep is waiting to start.
  const pastSweepsPage = renderedPage(html)
  document.body.append(pastSweepsPage)
  onTestFinished(() => { pastSweepsPage.remove() })
  expect(within(within(pastSweepsPage).getByRole('table', { name: 'Past checks' })).getByRole('cell', { name: 'queued' })).toBeTruthy()
  expect(html).not.toContain('Competitive mention and citation gaps appear after the first AI Visibility check.')
  expect(html.match(/No data/g) ?? []).toHaveLength(0)
  expect(html.match(/Run a check first/g) ?? []).toHaveLength(0)
  expect(html).not.toContain('No comparison yet')
})

test.each([false, true])('ainyc\'s Simple overview opens on the trend chart, with no Visibility card above it (embed: %s)', async embed => {
  const html = await renderAt('/projects/project_citypoint', embed ? { enabled: true } : undefined, undefined, { configureFixture: withAinycSweeps })
  expectTrendChartFirst(html)
  // The trend is the first evidence card, then the other cards in page order.
  const at = (title: string) => html.indexOf(`class="av-card-title">${title}<`)
  const competitive = at(embed ? 'Mention share' : 'Where competitors are winning')
  expect(at('AI answers over time')).toBeGreaterThan(-1)
  expect(at('AI answers over time')).toBeLessThan(competitive)
  expect(competitive).toBeLessThan(html.indexOf('Query evidence'))
  expect(html).not.toMatch(/Coverage signals|No check yet|first AI Visibility check|Compared with the|Visibility by query type/)
})

test('the latest sweep agrees on added query identities, class counts and competitive gaps', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-05T12:00:00.000Z'))
  vi.stubEnv('TZ', 'UTC')
  onTestFinished(() => { vi.useRealTimers(); vi.unstubAllEnvs() })
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    configureFixture(dashboard) {
      const project = withAinycSweeps(dashboard)
      project.mentionShareSummary = ainycMentionShare()
      project.competitors = [{ id: 'competitor_pbj', domain: 'pbjmarketing.com', citationCount: 5, totalQueries: 14, pressureLabel: '', citedQueries: [], movement: '', notes: '' }]
    },
    analyticsMetrics: ainycMetrics('all'),
  })
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const changes = doc.querySelector('details.av-wc')!

  expect(changes.querySelector('.av-wc-summary')?.textContent).toBe('Sep 29 · 3 queries added · 4 new models')
  // Stored basket keys are lowercase; the page hands the section the tracked and added query text.
  expect([...changes.querySelectorAll('.av-details-list li')].map(item => item.textContent)).toEqual([
    'Added Sep 29: Canonry, Canonry AEO agency, Canonry reviews',
    'Claude last answered with claude-sonnet-5 on Sep 29',
    'Gemini last answered with gemini-3.5-flash on Sep 29',
    'OpenAI last answered with chat-latest on Sep 29',
    'Perplexity last answered with GPT-6 Luna on Sep 29',
  ])
  expect([...changes.querySelectorAll('button[aria-label]')].map(button => button.getAttribute('aria-label')))
    .toContainEqual(expect.stringMatching(/ Check before: Jul 14\.$/))
  expect(html).not.toContain('Query set changed')

  const card = [...doc.querySelectorAll('section')]
    .find(section => section.querySelector('h2')?.textContent === 'Where competitors are winning')!

  expect(card.querySelector('.av-card-meta')?.textContent).toBe('Latest check')
  // Non-brand mention share, its caption and the server's brand ranking.
  expect(card.querySelector('.mention-share-value')?.textContent).toBe('33.3%')
  expect(card.querySelector('.mention-share-caption')?.textContent).toBe('Non-brand · 7 of 21 brand mentions')
  expect([...card.querySelectorAll('.mention-share-rows .mention-share-row')].map(row => [
    row.querySelector('th')?.textContent,
    row.querySelector('.mention-share-count')?.textContent,
    row.querySelector('.mention-share-share')?.textContent,
  ])).toEqual([
    ['pbjmarketing.com', '14', '66.7%'],
    ['Citypoint Dental NYC (you)', '7', '33.3%'],
  ])
  // The gap scope remains explicit beside a separately scoped mention-share control.
  expect(card.querySelector('.competitive-gaps-scope')?.textContent).toBe('All queries')
  // Each value also carries its scope for assistive technology; the denominator appears once.
  expect([...card.querySelectorAll('.competitive-gaps .aeo-hero-row')].map(row => [
    row.querySelector('.aeo-hero-row-label')?.firstChild?.textContent,
    row.querySelector('.aeo-hero-row-value')?.textContent,
    row.querySelector('.aeo-hero-row-detail')?.textContent,
  ])).toEqual([
    ['Mention gaps', '1 / 14 queries, all queries', undefined],
    ['Citation gaps', '1 / 14 queries, all queries', undefined],
  ])

  // The query table: Non-brand first, then Branded; "new query" only on the added three.
  const table = doc.querySelector('#evidence-section table')!
  expect([...table.querySelectorAll('tr.query-evidence-group th')].map(heading => heading.textContent)).toEqual(['Non-brand (11)', 'Branded (3)'])
  expect([...table.querySelectorAll('.query-evidence-new')].map(label => label.closest('tr')!.querySelector('button')!.getAttribute('aria-label')))
    .toEqual(['Canonry', 'Canonry AEO agency', 'Canonry reviews'])
  expect(table.textContent).not.toContain('First mention')
  expect([...table.querySelector('tbody .query-evidence-meta')!.children].map(item => item.textContent)).toEqual(['Non-brand'])
  expect(doc.querySelector('#evidence-section')!.textContent).toContain('1 to 14 of 14 queries')
})

test.each([
  // Local answered 4 of 14 queries alone: citation gaps count out of the 10 whose sources were checked.
  { citationNotMeasured: 4, citationGaps: '1 / 10 queries, all queries' },
  // No answer carries sources: there is nothing to count citation gaps out of.
  { citationNotMeasured: 14, citationGaps: 'Not measured, all queries' },
])('Citation gaps count out of the queries whose sources were checked ($citationNotMeasured not measured)', async ({ citationNotMeasured, citationGaps }) => {
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    configureFixture(dashboard) {
      const project = withAinycSweeps(dashboard)
      project.mentionShareSummary = ainycMentionShare()
      project.competitors = [{ id: 'competitor_pbj', domain: 'pbjmarketing.com', citationCount: 5, totalQueries: 14, pressureLabel: '', citedQueries: [], movement: '', notes: '' }]
      project.queryCounts = { ...project.queryCounts, citationNotMeasured }
    },
  })
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const card = [...doc.querySelectorAll('h2')]
    .find(heading => heading.textContent === 'Where competitors are winning')!
    .closest('section')!

  // Mention gaps keep every query as their base: mention is measured on every answer.
  expect([...card.querySelectorAll('.competitive-gaps .aeo-hero-row-value')].map(value => value.textContent))
    .toEqual(['1 / 14 queries, all queries', citationGaps])
})

test('switching mention share to branded leaves gaps explicitly scoped to all queries', async () => {
  const { page } = await renderScopeRoute('/projects/project_citypoint', url => {
    if (url.pathname.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (url.pathname.endsWith('/measurement-setup')) return jsonResponse(simpleMeasurementSetupResponse())
    return undefined
  }, {
    configureFixture(dashboard) {
      const project = withAinycSweeps(dashboard)
      project.mentionShareSummary = ainycMentionShare()
      project.competitors = [{ id: 'competitor_pbj', domain: 'pbjmarketing.com', citationCount: 5, totalQueries: 14, pressureLabel: '', citedQueries: [], movement: '', notes: '' }]
    },
  })
  const heading = await page.findByRole('heading', { name: 'Where competitors are winning' })
  const section = heading.closest('section')!
  const gaps = () => [...section.querySelectorAll('.aeo-hero-row-value')].map(value => value.textContent)
  const expectedGaps = ['1 / 14 queries, all queries', '1 / 14 queries, all queries']
  expect(gaps()).toEqual(expectedGaps)
  fireEvent.click(within(section).getByRole('radio', { name: 'Branded' }))
  expect(section.querySelector('.mention-share-caption')?.textContent).toBe('Branded · 12 of 12 brand mentions')
  expect(section.querySelector('.mention-share-value')?.textContent).toBe('100%')
  expect(section.querySelector('.competitive-gaps-scope')?.textContent).toBe('All queries')
  expect(gaps()).toEqual(expectedGaps)
  expect(section.querySelector('.competitive-gaps')?.textContent).not.toContain('1 of 14 queries')
})

test('By engine, Past sweeps and Competitors over time read ainyc as the approved cards', async () => {
  const engineReport = visibilityReportResponse({ queryClass: 'non-brand' })
  engineReport.selection.run.id = AINYC_LATEST_RUN.id
  engineReport.selection.measurement.completedAt = AINYC_LATEST_RUN.createdAt
  engineReport.populations[0]!.breakdown.providers = [
    { provider: 'claude', queryCount: 11, answerCount: 11, mentionCoverage: { numerator: 1, denominator: 11, rate: 0.0909 }, citationCoverage: { numerator: 2, denominator: 11, rate: 0.1818 } },
    { provider: 'gemini', queryCount: 11, answerCount: 11, mentionCoverage: { numerator: 3, denominator: 11, rate: 0.2727 }, citationCoverage: { numerator: 3, denominator: 11, rate: 0.2727 } },
    { provider: 'openai', queryCount: 11, answerCount: 11, mentionCoverage: { numerator: 0, denominator: 11, rate: 0 }, citationCoverage: { numerator: 0, denominator: 11, rate: 0 } },
    { provider: 'perplexity', queryCount: 11, answerCount: 11, mentionCoverage: { numerator: 3, denominator: 11, rate: 0.2727 }, citationCoverage: { numerator: 4, denominator: 11, rate: 0.3636 } },
  ]
  const html = await renderAt('/projects/project_citypoint', undefined, { plan: { active: null }, competitorLandscape: ainycLandscape() }, {
    configureFixture(dashboard) {
      const project = withAinycSweeps(dashboard)
      project.recentRuns = ainycRuns().map(run => toRunListItem(run, project.project.name))
      project.competitors = [{ id: 'competitor_pbj', domain: 'pbjmarketing.com', citationCount: 5, totalQueries: 14, pressureLabel: '', citedQueries: [], movement: '', notes: '' }]
      project.providerScores = ainycProviderScores()
    },
    engineReport,
  })
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const card = (title: string) => [...doc.querySelectorAll('section.overview-brief')]
    .find(section => section.querySelector('.av-card-title')?.textContent === title)!
  const cells = (row: Element) => [...row.children].map(cell => cell.textContent)

  const byEngine = card('By engine')
  const engineRows = [...byEngine.querySelectorAll('table[aria-label="By engine, non-brand queries"] tbody tr')]
  expect(engineRows.map(row => row.querySelector('th')?.textContent)).toEqual(['Claude', 'Gemini', 'OpenAI', 'Perplexity'])
  expect(engineRows[0]?.textContent).toContain('1 of 11 answers')
  expect(engineRows[0]?.textContent).toContain('2 of 11 answers')
  expect(engineRows[3]?.textContent).toContain('4 of 11 answers')
  expect(byEngine.textContent).not.toContain('of 14 answers')

  // Trigger and duration in words; times follow the viewer's zone.
  const sweeps = [...card('Past checks').querySelectorAll('tbody tr')].map(cells)
  expect(sweeps.map(row => row.slice(1, 3))).toEqual([
    ['Manual', '2 minutes 28 seconds'],
    ['Manual', '2 minutes 10 seconds'],
    ['Scheduled', '3 minutes 53 seconds'],
    ['Manual', '3 minutes 54 seconds'],
    ['Spot check', '5 seconds'],
  ])

  const competitors = card('Competitors over time')
  // Simple names its scope again, as Advanced does.
  expect(competitors.querySelector('.av-card-meta')?.textContent).toBe('Project-wide · Non-brand · last 30 days · tracked competitors only')
  expect([...competitors.querySelectorAll('.av-grid[aria-label="Competitors over time"] tbody tr')].map(row => cells(row).slice(0, 5))).toEqual([
    ['Canonry (you)', 'Your brand', '31.7%', '13 of 88', '17 of 88'],
    ['pbjmarketing.com', 'Competitor', '68.3%', '28 of 88', '28 of 88'],
  ])
  // Two incomplete source lists qualify the Cited figures without opening Details.
  expect([...competitors.querySelectorAll('.av-card-body p')].map(line => line.textContent)).toEqual(['Citation data incomplete'])
  expect(competitors.querySelector<HTMLDetailsElement>('details.av-details')!.open).toBe(false)

  // Engine results precede the evidence table; both histories start collapsed below it.
  const at = (title: string) => html.indexOf(`class="av-card-title">${title}<`)
  expect(at('By engine')).toBeLessThan(html.indexOf('Query evidence'))
  expect(html.indexOf('Query evidence')).toBeLessThan(at('Past checks'))
  expect(at('Past checks')).toBeLessThan(at('Competitors over time'))
  expect(card('Past checks').querySelector<HTMLDetailsElement>('details.av-history')?.open).toBe(false)
  expect(competitors.closest<HTMLDetailsElement>('details.visibility-disclosure')?.open).toBe(false)
  expect(html).not.toMatch(/All time|Citation and engine diagnostics|Recent execution history|Competitor landscape/)
})

test('a completed sweep discovered by the mounted Simple route refreshes By engine without a completion event', async () => {
  let generation = 0
  let engineReads = 0
  const project = projectDtoSchema.parse({ id: 'project_citypoint', name: 'Citypoint Dental NYC', canonicalDomain: 'citypoint.example', country: 'US', language: 'en' })
  const completedRuns = [
    { id: 'engine-before', createdAt: '2026-09-29T12:00:00.000Z' },
    { id: 'engine-after', createdAt: '2026-09-30T12:00:00.000Z' },
  ].map(run => ({ ...run, projectId: 'project_citypoint', kind: 'answer-visibility', status: 'completed', trigger: 'manual', startedAt: run.createdAt, finishedAt: run.createdAt, location: null, error: null }))
  const { page, queryClient, projectName } = await renderScopeRoute('/projects/project_citypoint', url => {
    if (url.pathname.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (url.pathname.endsWith('/measurement-setup')) return jsonResponse(simpleMeasurementSetupResponse())
    if (url.pathname.endsWith('/runs') && url.searchParams.get('kind') === 'answer-visibility') return jsonResponse([completedRuns[generation]])
    if (url.pathname.endsWith('/overview')) {
      const score = { label: 'Not measured', value: 'No data', delta: '', tone: 'neutral', description: '', trend: [] }
      const mentioned = generation === 0 ? 1 : 3
      const mentionShareBase = { projectMentionSnapshots: 0, competitorMentionSnapshots: 0, combinedMentionSnapshots: 0, perCompetitor: [], ranking: [], snapshotsWithAnswerText: 0, snapshotsTotal: 0, score: null }
      const movement = { gained: 0, lost: 0, tone: 'neutral', hasPreviousRun: false }
      return jsonResponse(projectOverviewDtoSchema.parse({
        project, latestRun: { totalRuns: generation + 1, run: completedRuns[generation] }, health: null, topInsights: [],
        queryCounts: { totalQueries: 4, citedQueries: 2, notCitedQueries: 2, citedRate: 0.5, citationNotMeasuredQueries: 0, mentionedQueries: mentioned, notMentionedQueries: 4 - mentioned, mentionRate: generation === 0 ? 0.25 : 0.75 },
        providers: [{ provider: 'openai', cited: 2, total: 4, citedRate: 0.5, citationNotMeasured: 0 }],
        transitions: { since: null, gained: 0, lost: 0, emerging: 0 },
        scores: {
          mention: { ...score, label: 'Mentioned', value: generation === 0 ? '25%' : '75%' },
          visibility: { ...score, label: 'Cited', value: '50%' },
          mentionShare: { ...score, scope: 'non-brand', breakdown: { ...mentionShareBase, projectMentionSnapshots: mentioned, combinedMentionSnapshots: mentioned, snapshotsWithAnswerText: 4, snapshotsTotal: 4 }, branded: mentionShareBase },
          gapQueries: score, mentionGaps: score, indexCoverage: score, competitorPressure: score, runStatus: score,
        },
        movementSummary: movement, citationMovement: movement, mentionMovement: movement,
        movementComparison: { hasPreviousRun: false, comparable: false, querySetChanged: false, previousRunAt: null, currentQueryCount: 4, previousQueryCount: 0, comparableQueryCount: 0, addedQueryCount: 0, removedQueryCount: 0, addedQueries: [], removedQueries: [] },
        competitors: [], providerScores: [{ provider: 'openai', model: null, cited: 2, total: 4, score: 50, citationNotMeasured: 0 }], attentionItems: [], runHistory: [],
        suggestedQueries: { rows: [], totalCandidates: 0, skippedAlreadyTracked: 0 }, dateRangeLabel: 'All time', contextLabel: 'US / EN',
      }))
    }
    if (url.pathname.endsWith('/visibility-report')) {
      engineReads += 1
      const report = visibilityReportResponse({ mode: 'simple', queryClass: 'non-brand' })
      report.selection.run.id = completedRuns[generation]!.id
      report.selection.measurement.completedAt = completedRuns[generation]!.createdAt
      report.populations[0]!.breakdown.providers = [{
        provider: 'openai', queryCount: 4, answerCount: 4,
        mentionCoverage: generation === 0 ? { numerator: 1, denominator: 4, rate: 0.25 } : { numerator: 3, denominator: 4, rate: 0.75 },
        citationCoverage: { numerator: 2, denominator: 4, rate: 0.5 },
      }]
      return jsonResponse(report)
    }
    return undefined
  }, { configureFixture: withAinycSweeps })
  onTestFinished(() => queryClient.clear())
  await act(async () => {
    queryClient.setQueryData(getApiV1ProjectsByNameQueryKey({ client: heyClient, path: { name: projectName } }), project)
  })
  const engineTable = await page.findByRole('table', { name: 'By engine, non-brand queries' })
  await waitFor(() => expect(within(engineTable).getByRole('row', { name: /OpenAI/ }).textContent).toContain('1 of 4 answers'))
  await waitForState(() => expect(queryClient.isFetching()).toBe(0))
  const priorReads = engineReads
  generation = 1
  // The background run-list read discovers a sweep launched elsewhere. No
  // completion observer invalidates the report, and the route stays mounted.
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: getApiV1ProjectsByNameRunsQueryKey({
      client: heyClient, path: { name: projectName }, query: { kind: 'answer-visibility' },
    }) })
  })
  await waitFor(() => expect(within(page.getByRole('table', { name: 'By engine, non-brand queries' })).getByRole('row', { name: /OpenAI/ }).textContent).toContain('3 of 4 answers'))
  await waitForState(() => expect(queryClient.isFetching()).toBe(0))
  expect(engineReads).toBe(priorReads + 1)
  expect(page.getByRole('heading', { name: 'By engine' }).closest('section')!.textContent).not.toContain('1 of 4 answers')
})

test('a running spot check keeps the Run button waiting', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    configureFixture(dashboard) {
      const project = withAinycSweeps(dashboard)
      const sweep = project.recentRuns[0]!
      project.recentRuns = [
        { ...sweep, id: 'probe-running', trigger: 'probe', status: 'running', createdAt: '2026-09-29T10:10:00.000Z', startedAt: 'Sep 29, 6:10 AM' },
        { ...sweep, id: 'probe-done', trigger: 'probe', status: 'completed', createdAt: '2026-09-29T10:05:00.000Z', startedAt: 'Sep 29, 6:05 AM' },
        sweep,
      ]
    },
  })

  // The server refuses a sweep while the probe runs, so the button keeps waiting.
  expect(within(sweepControls(html)).getByRole('button', { name: 'AI Visibility check running…' }).hasAttribute('disabled')).toBe(true)
})

test('a frozen visibility baseline remains visible when five newer failed runs fill the recent-run slice', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      const failedRun = project.recentRuns.find(run => run.kind === 'answer-visibility')!
      project.recentRuns = Array.from({ length: 5 }, (_, index) => ({
        ...failedRun,
        id: `failed-recent-${index}`,
        status: 'failed' as const,
        createdAt: `2026-09-0${index + 1}T12:00:00.000Z`,
      }))
    },
  })

  expect(html).toContain('Mention gaps')
  expect(html).not.toContain('Competitive mention and citation gaps appear after the first AI Visibility check.')
})
