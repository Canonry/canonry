import { afterEach, beforeAll, expect, onTestFinished, test } from 'vitest'
import { act, cleanup, fireEvent, render, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider, focusManager } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import type { MeasurementPlanResponse, VisibilityReportResponse } from '@canonry/canonry-contracts'
import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { AccountProvider } from '../src/contexts/account-context.js'
import { preloadShellDetails } from '../src/App.js'
import { heyClient } from '../src/api.js'
import { createQueryClient } from '../src/queries/query-client.js'
import { MANAGED_SWEEPS_COPY, MANAGED_SWEEPS_UNAVAILABLE_COPY, MANAGED_SWEEPS_RUNNING_COPY, MANAGED_SWEEPS_NEXT_LABEL } from '../src/components/project/ManagedSweepStatus.js'
import { VISIBILITY_SCOPE_RECOVERY_COPY } from '../src/components/project/VisibilityTrendSection.js'
import { MARKET_SCOPE_COPY } from '../src/components/project/VisibilityScopePicker.js'
import { parseVisibilitySelection } from '../src/lib/measurement-view-url.js'
import { PROJECT_SCOPE_COPY } from '../src/lib/project-scope.js'
import { ainycMetrics } from './ainyc-visibility-fixture.js'
import { waitForState } from './wait-for-state.js'
import { getApiV1CdpStatusQueryKey, getApiV1ProjectsByNameMeasurementPlanQueryKey, getApiV1ProjectsByNameMeasurementSetupQueryKey, getApiV1ProjectsByNameQueryKey } from '@canonry/canonry-api-client/react-query'
import {
  simpleRunPreview,
  expectTrendChartFirst,
  renderAt,
  visibilityReportResponse,
  queryTrackingWorkspaceResponse,
  measurementPlanResponse,
  measurementPlanV2Response,
  measurementOverviewResponse,
  measurementSetupResponse,
  simpleMeasurementSetupResponse,
  activeMeasurementSetupResponse,
  competitorLandscapeResponse,
  jsonResponse,
  schedule,
  forceNoisyFreshVisibility,
  contextRow,
  rowTrigger,
  renderScopeRoute,
  trackingRoute,
  overviewRoute,
  PROPERTY_MARKET,
  propertyScopeReport,
  renderPropertyRoute,
  managedSchedule,
  renderedPage,
  sweepControls,
  siteHealthScansSection,
  advancedSettings,
  projectSettingsReads,
  openProjectMenu,
} from './portfolio-route-fixture.js'

beforeAll(async () => {
  await preloadShellDetails()
}, 60_000)

afterEach(() => {
  cleanup()
  focusManager.setFocused(undefined)
  delete window.__CANONRY_CONFIG__
})

test('fresh project settings use the empty collection instead of a noisy schedule 404', async () => {
  const observed: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`
    observed.push(path)

    if (path.endsWith('/schedules')) return jsonResponse([])
    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (path.endsWith('/measurement-setup')) {
      return jsonResponse({
        state: 'not_started',
        nextAction: 'start_setup',
        mode: 'none',
        activeRevision: null,
        activeSchemaVersion: null,
        draft: null,
      })
    }
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  project.visibilityEvidence = []
  project.queryCounts = { cited: 0, total: 0, citationNotMeasured: 0 }
  project.recentRuns = []
  fixture.dashboard.runs = []
  fixture.dashboard.settings.providerStatuses = []

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint/settings'] })
  await router.load()
  const page = render(
    <AccountProvider account={{ name: 'admin', role: 'admin' }}>
      <QueryClientProvider client={queryClient}>
        <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
          <RouterProvider router={router} />
        </DashboardProvider>
      </QueryClientProvider>
    </AccountProvider>,
  )

  expect(await page.findByRole('heading', { name: 'Scheduled runs' })).toBeTruthy()
  // Awaited, not synchronous: this copy appears only once the schedules query
  // settles, and nothing before it waits on that query. The heading above can
  // resolve first, so a synchronous read here is a race that only passed while
  // an unrelated component happened to keep the tree re-rendering.
  expect(await page.findByText('No schedule configured. Set one to automatically trigger AI Visibility checks.')).toBeTruthy()
  await waitForState(() => expect(queryClient.isFetching()).toBe(0))
  expect(observed.some(path => path.endsWith('/schedules'))).toBe(true)
  expect(observed.some(path => path.endsWith('/schedule'))).toBe(false)
})

test('a query-ready project with a configured provider can run an AI sweep', async () => {
  for (const providerMode of ['api', 'registered-cdp'] as const) {
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    managedSweeps: false,
    cdpStatus: providerMode === 'registered-cdp' ? { connected: false, endpoint: 'ws://127.0.0.1:9222', browserVersion: 'Chrome not reachable at ws://127.0.0.1:9222', targets: [] } : undefined,
    configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      const pendingEvidence = {
        ...project.visibilityEvidence[0]!,
        id: 'evidence-query-ready',
        query: 'emergency dentist brooklyn',
        provider: '',
        model: null,
        location: null,
        citationState: 'pending' as const,
        visibilityState: 'pending' as const,
        visibilityChangeLabel: 'Awaiting first run',
        changeLabel: 'Awaiting first run',
        answerSnippet: '',
        citedDomains: [],
        evidenceUrls: [],
        competitorDomains: [],
        groundingSources: [],
        relatedTechnicalSignals: [],
        summary: 'This query has not been measured yet.',
        runHistory: [],
      }
      if (providerMode === 'registered-cdp') { project.project.providers = ['cdp:chatgpt']; dashboard.settings.providerStatuses = []; project.recentRuns = []; dashboard.runs = [] }
      forceNoisyFreshVisibility(dashboard)
      project.visibilityEvidence = [pendingEvidence]
    },
    queries: [{
      id: 'query-ready',
      query: 'emergency dentist brooklyn',
      createdAt: '2026-09-01T12:00:00.000Z',
    }],
    settleReadiness: true,
    readiness: true,
  })

  const page = renderedPage(html)
  expect(within(sweepControls(page)).getByRole('button', { name: 'Run AI Visibility check' }).hasAttribute('disabled')).toBe(false)
  expect(html).not.toContain(MANAGED_SWEEPS_COPY)
  expectTrendChartFirst(page)
  expect(html).not.toContain('Set up AI Visibility to capture a baseline')
  expect(html).not.toContain('Checking AI engines')
  }
})

test('a project-scoped writer reads sweep readiness without instance settings access', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, {
    plan: measurementPlanResponse(7),
    setup: simpleMeasurementSetupResponse(),
  }, {
    apiKey: {
      id: 'key-project-writer',
      scopes: ['*'],
      projectId: 'project_citypoint',
      readOnly: false,
    },
    configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      project.recentRuns = []
      dashboard.runs = []
      // A project-scoped principal cannot rely on the instance-settings
      // summary. The project-readable setup response above is authoritative.
      dashboard.settings.providerStatuses = []
    },
    settleReadiness: true,
    readiness: true,
    runAdmission: {
      refused: false, retryAfter: null,
      providers: {
        openai: { code: 'PROVIDER_AUTH', consecutiveRuns: 10, since: '2026-10-01T00:00:00.000Z', latestRunId: 'run-9', retryAfter: '2026-10-09T12:30:00.000Z' },
      },
    },
  })

  expect(html).toContain('Run AI Visibility check')
  expect(html).not.toContain('Checking AI engines')
  expect(html).not.toContain('Retry engine check')
  const container = renderedPage(html)
  expect(container.querySelector('a[href="/settings#provider-openai"]')).toBeNull()
  expect(container.textContent).toContain('Ask an administrator to fix OpenAI.')
})

test.each([
  { name: 'Simple', measurement: { plan: { active: null } as MeasurementPlanResponse, setup: simpleMeasurementSetupResponse() } },
  { name: 'Advanced', measurement: { plan: measurementPlanV2Response(4), visibilityReport: visibilityReportResponse({ mode: 'advanced' }) } },
])('a $name project whose checks are on hold says so and holds its check button', async ({ measurement }) => {
  const streak = { code: 'PROVIDER_AUTH', consecutiveRuns: 10, since: '2026-10-01T00:00:00.000Z', latestRunId: 'run-9', retryAfter: '2026-10-08T12:30:00.000Z' }
  const page = (runAdmission: unknown) => renderAt('/projects/project_citypoint', undefined, measurement, {
    settleReadiness: true,
    readiness: true,
    queries: [{ id: 'query-ready', query: 'emergency dentist brooklyn', createdAt: '2026-09-01T12:00:00.000Z' }],
    // No sweep in flight: that state would label the button first.
    configureFixture(dashboard) {
      dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!.recentRuns = []
      dashboard.runs = []
    },
    runAdmission,
  })

  const held = await page({ refused: true, retryAfter: streak.retryAfter, providers: { openai: streak } })
  expect(held).toContain('Checks are on hold')
  expect(held).toContain('AI Visibility checks on hold')
  expect(held).not.toContain('>Run AI Visibility check<')

  const skipped = await page({ refused: false, retryAfter: null, providers: { openai: streak } })
  expect(skipped).toContain('OpenAI is left out of checks')
  expect(skipped).toContain('Run AI Visibility check')
  expect(skipped).not.toContain('AI Visibility checks on hold')

  const clear = await page({ refused: false, retryAfter: null, providers: {} })
  expect(clear).not.toContain('left out of checks')
  expect(clear).not.toContain('on hold')
})

test('simple manual sweep admission is independent of the scheduled roster', async () => {
  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  project.recentRuns = []
  fixture.dashboard.runs = []
  const streak = { code: 'PROVIDER_AUTH', consecutiveRuns: 10, since: '2026-10-01T00:00:00.000Z', latestRunId: 'run-9', retryAfter: '2026-10-09T12:30:00.000Z' }
  const plan = { active: null }
  const selectionReads: Array<string | null> = []
  const writes: string[] = []
  let manualRefused = false
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const request = input instanceof Request ? input : new Request(String(input))
    const url = new URL(request.url, window.location.origin)
    const path = decodeURIComponent(url.pathname)
    if (request.method === 'POST') writes.push(path)
    if (path.endsWith('/run-admission')) {
      const selection = url.searchParams.get('selection')
      selectionReads.push(selection)
      return jsonResponse(selection === 'manual'
        ? { refused: manualRefused, retryAfter: manualRefused ? streak.retryAfter : null, providers: { openai: streak } }
        : manualRefused
          ? { refused: false, retryAfter: null, providers: {} }
          : { refused: true, retryAfter: streak.retryAfter, providers: { openai: streak } })
    }
    if (path.endsWith('/run-preview')) return jsonResponse({ ...simpleRunPreview, admission: { refused: manualRefused, retryAfter: null, providers: { openai: streak } }, canStart: !manualRefused })
    if (path.endsWith('/measurement-setup')) return jsonResponse(simpleMeasurementSetupResponse())
    if (path.endsWith('/measurement-plan')) return jsonResponse(plan)
    if (path.endsWith('/visibility-report')) return jsonResponse(visibilityReportResponse({ mode: 'simple' }))
    if (path.endsWith('/schedules') || path.endsWith('/runs')) return jsonResponse([])
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(getApiV1ProjectsByNameMeasurementPlanQueryKey({ client: heyClient, path: { name: project.project.name } }), plan)
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint'] })
  await router.load()
  const page = render(<QueryClientProvider client={queryClient}><DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}><RouterProvider router={router} /></DashboardProvider></QueryClientProvider>)

  const launch = await page.findByRole('button', { name: 'Run AI Visibility check' })
  expect(launch.hasAttribute('disabled')).toBe(false)
  expect(selectionReads).toContain('manual')
  expect(selectionReads).toContain('scheduled')
  expect(await page.findByRole('region', { name: 'Scheduled checks are on hold' })).toBeTruthy()
  expect(await page.findByRole('region', { name: 'OpenAI is left out of manual checks' })).toBeTruthy()
  fireEvent.click(launch)
  const confirm = await page.findByRole('button', { name: 'Run project-wide check' })
  await waitFor(() => expect(confirm.hasAttribute('disabled')).toBe(false))
  expect(page.getByRole('dialog').textContent).toContain('OpenAI is left out')

  // The manual roster can become fully held even while the schedule is healthy.
  manualRefused = true
  await act(async () => {
    await queryClient.refetchQueries({ predicate: query => (query.queryKey[0] as { _id?: string })._id === 'getApiV1ProjectsByNameRunAdmission' })
  })
  await waitFor(() => expect(confirm.hasAttribute('disabled')).toBe(true))
  fireEvent.click(confirm)
  expect(writes).toEqual([])
  fireEvent.click(page.getByRole('button', { name: 'Cancel' }))
  const held = await page.findByRole('button', { name: 'AI Visibility checks on hold' })
  expect(held.hasAttribute('disabled')).toBe(true)
  expect(await page.findByRole('region', { name: 'Manual checks are on hold' })).toBeTruthy()
  expect(page.queryByRole('region', { name: 'Scheduled checks are on hold' })).toBeNull()
})

test('a project-scoped writer can retry when the project readiness read fails', async () => {
  let setupReads = 0
  const requests: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`

    requests.push(path)
    if (path.endsWith('/measurement-setup')) {
      setupReads++
      return setupReads === 1
        ? jsonResponse({ code: 'INTERNAL_ERROR', message: 'temporary failure' }, 500)
        : jsonResponse({ state: 'simple', nextAction: 'start_setup', mode: 'simple', answerVisibilityProviderReady: true, activeRevision: null, activeSchemaVersion: null, draft: null })
    }
    if (path.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/schedules')) return jsonResponse([])
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  project.recentRuns = []
  fixture.dashboard.runs = []
  fixture.dashboard.settings.providerStatuses = []
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(
    getApiV1CdpStatusQueryKey({ client: heyClient }),
    { connected: false, endpoint: '', targets: [] },
  )
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint'] })
  await router.load()
  const page = render(
    <AccountProvider
      account={null}
      apiKey={{ id: 'key-project-writer', scopes: ['*'], projectId: project.project.id, readOnly: false }}
    >
      <QueryClientProvider client={queryClient}>
        <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
          <RouterProvider router={router} />
        </DashboardProvider>
      </QueryClientProvider>
    </AccountProvider>,
  )

  const retry = await page.findByRole('button', { name: 'Retry engine check' })
  expect(retry.hasAttribute('disabled')).toBe(false)
  expect(page.queryByRole('button', { name: 'Set up AI Visibility' })).toBeNull()
  expect(page.queryByRole('button', { name: 'Run AI Visibility check' })).toBeNull()
  fireEvent.click(retry)
  const launch = await page.findByRole('button', { name: 'Run AI Visibility check' })
  expect(launch.hasAttribute('disabled')).toBe(false)
  expect(page.queryByRole('button', { name: 'Retry engine check' })).toBeNull()
  expect(setupReads).toBe(2)
  expect(requests.filter(path => path.startsWith('/api/v1/settings'))).toEqual([])
})

test('saving the project provider allowlist refreshes server-owned sweep readiness in AI Visibility', async () => {
  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  project.project.providers = ['claude']
  project.recentRuns = []
  fixture.dashboard.runs = []
  fixture.dashboard.settings.providerStatuses = []

  let providersUpdated = false
  let setupReads = 0
  let savedBody: Record<string, unknown> | undefined
  let updatedProject = { ...project.project }
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const request = input instanceof Request ? input : new Request(String(input))
    const url = new URL(request.url, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`

    if (path.endsWith('/measurement-setup')) {
      setupReads += 1
      return jsonResponse({
        ...simpleMeasurementSetupResponse(),
        answerVisibilityProviderReady: providersUpdated,
      })
    }
    if (path === '/api/v1/settings') {
      return jsonResponse({
        providers: [{ name: 'gemini', displayName: 'Gemini', configured: true }],
        providerCatalog: [{
          name: 'gemini',
          displayName: 'Gemini',
          mode: 'api',
          modelConfigurable: true,
          defaultModel: 'gemini-2.5-flash',
          knownModels: [],
          modelValidationPattern: { source: '^gemini-', flags: '' },
          modelValidationHint: 'Use a Gemini model ID.',
        }],
        google: { configured: false },
        bing: { configured: false },
      })
    }
    if (path.endsWith(`/projects/${project.project.name}`)) {
      if (request.method === 'PUT') {
        savedBody = await request.clone().json() as Record<string, unknown>
        providersUpdated = true
        updatedProject = { ...updatedProject, ...savedBody }
      }
      return jsonResponse(updatedProject)
    }
    if (path.endsWith('/projects')) return jsonResponse([updatedProject])
    if (path.endsWith('/queries')) return jsonResponse([{ id: 'tracked-query', query: 'places to rent' }])
    if (path.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/schedules') || path.endsWith('/notifications')) return jsonResponse([])
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const queryClient = createQueryClient()
  queryClient.setDefaultOptions({ queries: { retry: false } })
  onTestFinished(() => queryClient.clear())
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint'] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  expect(await page.findByRole('button', { name: 'Set up AI Visibility' })).toBeTruthy()
  const menu = openProjectMenu(page.getByRole('navigation', { name: 'Project sections' }))
  fireEvent.click(menu.getByRole('menuitem', { name: 'Project settings' }))
  fireEvent.click(await page.findByLabelText('All connected engines'))
  const readsBeforeSave = setupReads
  await act(async () => { fireEvent.click(page.getByRole('button', { name: 'Save engines' })) })
  await waitFor(() => expect(savedBody?.providers).toEqual([]))
  await waitFor(() => expect(setupReads).toBeGreaterThan(readsBeforeSave))
  const projectSections = within(page.getByRole('navigation', { name: 'Project sections' }))
  fireEvent.click(projectSections.getByRole('link', { name: 'AI Visibility' }))

  expect(await page.findByRole('button', { name: 'Run AI Visibility check' })).toBeTruthy()
})

test('window focus refreshes server-owned sweep readiness on a mounted project', async () => {
  let ready = false
  let setupReads = 0
  let releaseFocusRead: (() => void) | undefined
  const focusRead = new Promise<void>(resolve => { releaseFocusRead = resolve })
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`

    if (path.endsWith('/measurement-setup')) {
      setupReads += 1
      if (setupReads === 2) await focusRead
      return jsonResponse({
        ...simpleMeasurementSetupResponse(),
        answerVisibilityProviderReady: ready,
      })
    }
    if (path.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/schedules')) return jsonResponse([])
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  project.recentRuns = []
  fixture.dashboard.runs = []
  fixture.dashboard.settings.providerStatuses = []
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  queryClient.setQueryData(
    getApiV1CdpStatusQueryKey({ client: heyClient }),
    { connected: false, endpoint: '', targets: [] },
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

  expect(await page.findByRole('button', { name: 'Set up AI Visibility' })).toBeTruthy()
  ready = true
  await act(async () => {
    focusManager.setFocused(false)
    focusManager.setFocused(true)
  })
  expect(await page.findByRole('button', { name: 'Checking AI engines…' })).toBeTruthy()

  releaseFocusRead?.()
  expect(await page.findByRole('button', { name: 'Run AI Visibility check' })).toBeTruthy()
  expect(setupReads).toBe(2)
})

test('a sweep confirmation cannot use cached readiness after its refresh fails', async () => {
  let failed = false
  const writes: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(input instanceof Request ? input.url : String(input), window.location.origin)
    const path = decodeURIComponent(url.pathname)
    if (input instanceof Request && input.method === 'POST') writes.push(path)
    if (path.endsWith('/run-preview')) return jsonResponse(simpleRunPreview)
    if (path.endsWith('/measurement-setup')) return failed
      ? jsonResponse({ code: 'INTERNAL_ERROR', message: 'temporary failure' }, 500)
      : jsonResponse(simpleMeasurementSetupResponse())
    if (path.endsWith('/measurement-plan')) return jsonResponse({ active: null })
    if (path.endsWith('/schedules') || path.endsWith('/runs')) return jsonResponse([])
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })
  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  project.recentRuns = []
  fixture.dashboard.runs = []
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint'] })
  await router.load()
  const page = render(<QueryClientProvider client={queryClient}><DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}><RouterProvider router={router} /></DashboardProvider></QueryClientProvider>)
  fireEvent.click(await page.findByRole('button', { name: 'Run AI Visibility check' }))
  const confirm = await page.findByRole('button', { name: 'Run project-wide check' })
  await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(false))
  expect(writes).toEqual([])
  failed = true
  await act(async () => {
    await queryClient.refetchQueries({ queryKey: getApiV1ProjectsByNameMeasurementSetupQueryKey({ client: heyClient, path: { name: project.project.name } }) })
  })
  await waitFor(() => expect((confirm as HTMLButtonElement).disabled).toBe(true))
  fireEvent.click(confirm)
  expect(writes).toEqual([])
  fireEvent.click(page.getByRole('button', { name: 'Cancel' }))
  expect(await page.findByRole('button', { name: 'Retry engine check' })).toBeTruthy()
  await waitFor(() => expect(document.activeElement).toBe(page.getByRole('button', { name: 'Retry engine check' })))
})

test('AI Visibility honors the project provider allowlist instead of any configured provider', async () => {
  for (const providerMode of ['excluded-api', 'unregistered-cdp'] as const) {
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    cdpStatus: { connected: false, endpoint: '', targets: [] },
    configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      project.project.providers = providerMode === 'excluded-api' ? ['claude'] : ['cdp:chatgpt']
      if (providerMode === 'unregistered-cdp') dashboard.settings.providerStatuses = []
      project.recentRuns = []
      dashboard.runs = []
    },
    settleReadiness: true,
    readiness: false,
  })

  expect(html).toContain('Set up AI Visibility')
  expect(html).not.toContain('Run AI Visibility check')
  }
})

test('an active measurement plan supplies runnable queries when the live basket is empty', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, {
    plan: measurementPlanResponse(9, true),
  }, {
    configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      project.visibilityEvidence = []
      project.queryCounts = { cited: 0, total: 0, citationNotMeasured: 0 }
      project.recentRuns = []
      dashboard.runs = []
    },
    settleReadiness: true,
    readiness: true,
  })

  expect(html).toContain('Run AI Visibility check')
  expect(html).not.toContain('Set up AI Visibility to capture a baseline')
})

test('an established schedule stays visible when run prerequisites need repair', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    schedule: schedule(),
    configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      project.project.providers = ['claude']
      project.recentRuns = project.recentRuns.filter(run => run.status !== 'queued' && run.status !== 'running')
      dashboard.runs = dashboard.runs.filter(run => run.status !== 'queued' && run.status !== 'running')
    },
    settleReadiness: true,
    readiness: false,
  })

  expect(html).toContain('Next AI Visibility check')
  expect(html).toContain('Set up AI Visibility')
  expect(html).not.toContain('Run AI Visibility check')
})

// Deleting a project destroys every query, run and snapshot. It used to be an
// icon button in the page header, the same size as and immediately beside the
// most-clicked button on the page.

test('Settings is the only discoverable entry to advanced measurement for a Simple project', async () => {
  const html = await renderAt('/projects/project_citypoint/settings', undefined, {
    plan: { active: null },
    setup: simpleMeasurementSetupResponse(),
  })

  expect(html).toContain('Advanced measurement')
  expect(html).toContain('Measure individual properties, locations, or site sections with separate query sets.')
  expect(html).toContain('Set up advanced measurement')
  expect(html).toContain('Delete project')
  expect(html).toContain('Permanently deletes this project and all its queries, competitors, runs, and snapshots.')
})

test('Settings resumes an unfinished advanced measurement draft', async () => {
  const html = await renderAt('/projects/project_citypoint/settings', undefined, {
    plan: { active: null },
    setup: measurementSetupResponse(),
  })

  expect(html).toContain('Continue setup')
  expect(html).not.toContain('Set up advanced measurement')
})

test('Settings edits a published advanced measurement setup', async () => {
  const html = await renderAt('/projects/project_citypoint/settings', undefined, {
    plan: measurementPlanV2Response(4),
    setup: activeMeasurementSetupResponse(4),
  })

  expect(html).toContain('Edit setup')
})

test('Settings resumes an unpublished draft over an active advanced setup', async () => {
  const html = await renderAt('/projects/project_citypoint/settings', undefined, {
    plan: measurementPlanV2Response(4),
    setup: measurementSetupResponse(4),
  })

  expect(html).toContain('Continue setup')
  expect(html).not.toContain('Edit setup')
})

// The settled-plan control lives in the Simple overview case above (#953).
test('an unresolved measurement plan shows a skeleton instead of flashing legacy or unified metrics', async () => {
  // The bug: `resolveAdvancedMeasurementMode` reads a pending plan read as
  // `null`, and `null` means "this project has no plan". So a project WITH an
  // advanced plan painted the legacy overview first and swapped it out once the
  // read landed — a visible flash on every cold navigation into a project.
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, { seedPlan: false })

  expect(html).toContain('Loading project overview')
  expect(contextRow(renderedPage(html)).querySelector('.project-context-scope')).toBeNull()
  // Neither the old overview nor a cached report can answer an unresolved plan.
  expect(html).not.toContain('Where competitors are winning')
  expect(html).not.toContain('Non-brand queries')
})

// ── Measurement view state lives in the URL ──────────────────────────────────
//
// Scale is the reason. At 47 properties an operator can re-pick a market after
// every reload; at 200+ markets that is the whole interaction, and a scope that
// only exists in component state cannot be linked, bookmarked, or reloaded.
// `?measurementScope=group&measurementScopeKey=<key>` makes a market a place
// you can send someone.

test('a scope in the URL selects that group on first paint, with no interaction', async () => {
  const html = await renderAt(
    '/projects/project_citypoint?measurementScope=group&measurementScopeKey=north',
    undefined,
    {
      plan: measurementPlanV2Response(2),
      visibilityReport: visibilityReportResponse({ mode: 'advanced', scope: 'group', scopeKey: 'north', scopeLabel: 'North' }),
    },
  )

  // The server-resolved scope reflects the URL rather than defaulting to site.
  const doc = new DOMParser().parseFromString(html, 'text/html')
  expect(doc.querySelector('.visibility-scope-trigger')?.textContent).toBe('North · 1 property')
})

test('a market scope reads that group\'s stored competitor landscape', async () => {
  const html = await renderAt(
    '/projects/project_citypoint?scope=group:north',
    undefined,
    {
      plan: measurementPlanV2Response(2),
      overview: measurementOverviewResponse({ scope: 'group', scopeKey: 'north', scopeLabel: 'North' }),
      overviewKey: { scope: 'group', groupKey: 'north' },
      competitorLandscape: competitorLandscapeResponse({
        scope: { kind: 'group', groupKey: 'north' },
        pinnedDomain: 'north-pin.example',
        observedDomain: 'north-rival.example',
      }),
      competitorLandscapeKey: { groupKey: 'north' },
    },
  )

  expect(html).toContain('north-pin.example')
  expect(html).toContain('north-rival.example')
  expect(html).not.toContain('pinned.example')
})

test('a market fallback keeps project pins alongside frozen market pins', async () => {
  const plan = measurementPlanV2Response(2)
  plan.active.plan.groups[0]!.competitors = [{
    stableKey: 'north-rival',
    label: 'North rival',
    domain: 'north-rival.example',
    aliases: [],
  }]

  const html = await renderAt(
    '/projects/project_citypoint?scope=group:north',
    undefined,
    {
      plan,
      overview: measurementOverviewResponse({ scope: 'group', scopeKey: 'north', scopeLabel: 'North' }),
      overviewKey: { scope: 'group', groupKey: 'north' },
    },
  )

  expect(html).toContain('north-rival.example')
  expect(html).toContain('downtownsmiles.com')
})

test('a query class in the URL selects that class on first paint', async () => {
  const html = await renderAt(
    '/projects/project_citypoint?queryClass=branded',
    undefined,
    {
      plan: measurementPlanV2Response(2),
      overview: measurementOverviewResponse({ queryClass: 'branded' }),
      overviewKey: { queryClass: 'branded' },
      competitorLandscape: competitorLandscapeResponse({
        scope: { kind: 'all-markets' },
        observedDomain: 'branded-market-rival.example',
      }),
      competitorLandscapeKey: { scope: 'all-markets', queryClass: 'branded' },
      visibilityReport: visibilityReportResponse({ mode: 'advanced', queryClass: 'branded' }),
    },
  )

  const doc = new DOMParser().parseFromString(html, 'text/html')
  const control = doc.querySelector('select[aria-label="Query type"]')
  const checked = control?.querySelector('option[selected]')
  expect(checked?.textContent).toBe('Branded')
  expect(html).toContain('branded-market-rival.example')
})

test('collapsed competitor history starts on demand and follows query class', async () => {
  const observed: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`
    observed.push(path)

    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/queries')) return jsonResponse([])
    if (path.endsWith('/measurement-plan')) return jsonResponse(measurementPlanV2Response(4))
    if (path.endsWith('/measurement-setup')) return jsonResponse(activeMeasurementSetupResponse(4))
    if (url.pathname.endsWith('/visibility-report')) {
      const queryClass = url.searchParams.get('queryClass') === 'branded' ? 'branded' as const : 'all' as const
      return jsonResponse(visibilityReportResponse({ mode: 'advanced', queryClass }))
    }
    if (url.pathname.endsWith('/measurement-overview')) {
      const queryClass = url.searchParams.get('queryClass') === 'branded' ? 'branded' as const : 'all' as const
      return jsonResponse(measurementOverviewResponse({
        queryClass,
        label: queryClass === 'branded' ? 'Branded Property' : 'All-query Property',
      }))
    }
    if (url.pathname.endsWith('/analytics/competitors')) {
      const queryClass = url.searchParams.get('queryClass') === 'branded' ? 'branded' as const : 'all' as const
      const response = competitorLandscapeResponse({
        scope: { kind: 'all-markets' },
        pinnedDomain: queryClass === 'branded' ? 'branded-pin.example' : 'all-query-pin.example',
        observedDomain: queryClass === 'branded' ? 'branded-rival.example' : 'all-query-rival.example',
      })
      return jsonResponse({
        ...response,
        filters: { ...response.filters, queryClass },
      })
    }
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

  expect(observed.some(path => path.includes('/analytics/competitors?'))).toBe(false)

  fireEvent.click(await page.findByText('Competitor history', { selector: 'summary, summary > span' }))
  expect(await page.findByText('all-query-rival.example')).toBeTruthy()
  await waitForState(() => expect(observed.some(path => (
    path.includes('/analytics/competitors?')
    && path.includes('scope=all-markets')
    && path.includes('queryClass=non-brand')
  ))).toBe(true))

  fireEvent.change(page.getByLabelText('Query type'), { target: { value: 'branded' } })

  expect(await page.findByRole('heading', { name: 'Branded queries' })).toBeTruthy()
  expect(await page.findByText('branded-rival.example')).toBeTruthy()
  await waitForState(() => expect(observed.some(path => (
    path.includes('/analytics/competitors?')
    && path.includes('scope=all-markets')
    && path.includes('queryClass=branded')
  ))).toBe(true))
  expect(router.state.location.search).toMatchObject({ queryClass: 'branded' })
})

test('a stale group key fails closed instead of silently broadening to the whole site', async () => {
  const observed: string[] = []
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = input instanceof Request ? input.url : String(input)
    const url = new URL(raw, window.location.origin)
    const path = `${decodeURIComponent(url.pathname)}${url.search}`
    observed.push(path)
    if (path.endsWith('/runs?kind=answer-visibility')) return jsonResponse([])
    if (path.endsWith('/measurement-plan')) return jsonResponse(measurementPlanV2Response(2))
    if (url.pathname.endsWith('/visibility-report')) {
      return jsonResponse({ code: 'VISIBILITY_SCOPE_NOT_FOUND', message: 'That group no longer exists.' }, 400)
    }
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const fixture = createDashboardFixture({})
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const router = createAppRouter(queryClient, {
    initialEntries: ['/projects/project_citypoint?measurementScope=group&measurementScopeKey=deleted-market'],
  })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  expect(await page.findByRole('heading', { name: 'AI visibility unavailable' })).toBeTruthy()
  // A failure without retired-scope details is the workspace alert's to retry;
  // the context row adds nothing.
  expect(page.getByRole('button', { name: 'Retry' })).toBeTruthy()
  expect(page.queryByRole('button', { name: VISIBILITY_SCOPE_RECOVERY_COPY.showWholeSite })).toBeNull()
  expect(page.container.querySelector('.project-context-row')).not.toBeNull()
  expect(page.container.querySelector('.project-context-row .project-context-scope')).toBeNull()
  const staleRequest = observed.find(path => path.includes('/visibility-report?'))
  expect(staleRequest).toContain('scope=group')
  expect(staleRequest).toContain('scopeKey=deleted-market')
  expect(observed.some(path => path.includes('/visibility-report?scope=project'))).toBe(false)
})

test('the row shows a placeholder only while the AI Visibility report loads', async () => {
  const loading = new DOMParser().parseFromString(await renderAt('/projects/project_citypoint', undefined, { plan: measurementPlanV2Response(4) }, { seedVisibilityReport: false }), 'text/html')
  const slot = contextRow(loading).querySelector('.project-context-scope')!
  const placeholder = slot.querySelector('[role="status"]')!
  expect(placeholder.getAttribute('aria-label')).toBe('Loading measurement scope')
  expect(slot.querySelector('.visibility-scope-trigger')).toBeNull()
})

test('a scoped Advanced Agent Readiness tab says Project-wide, while unscoped and Simple tabs say nothing', async () => {
  const parse = (html: string) => new DOMParser().parseFromString(html, 'text/html')
  const scoped = parse(await renderAt('/projects/project_citypoint/agent-readiness?measurementScope=group&measurementScopeKey=north', undefined, { plan: measurementPlanV2Response(4) }))
  const slot = contextRow(scoped).querySelector('.project-context-scope')!
  expect(slot.textContent).toBe('Project-wide')
  expect([...slot.querySelectorAll('button')].map(button => button.getAttribute('aria-label'))).toEqual(['This tab covers the whole project. Your measurement scope stays selected for AI Visibility and Queries.'])

  const unscoped = parse(await renderAt('/projects/project_citypoint/agent-readiness', undefined, { plan: measurementPlanV2Response(4) }))
  const simple = parse(await renderAt('/projects/project_citypoint/agent-readiness?measurementScope=group&measurementScopeKey=north'))
  for (const doc of [unscoped, simple]) {
    expect(contextRow(doc).querySelector('.project-context-scope')).toBeNull()
    expect(doc.body.textContent).not.toContain('Project-wide')
  }
  for (const doc of [scoped, unscoped, simple]) expect(doc.querySelector('.visibility-scope-trigger')).toBeNull()
})

test('a viewer reads setup on a scope-blind tab only when the URL is scoped', async () => {
  const setupKey = (projectName: string) => getApiV1ProjectsByNameMeasurementSetupQueryKey({ client: heyClient, path: { name: projectName } })
  const scoped = await renderScopeRoute('/projects/project_citypoint/agent-readiness?measurementScope=group&measurementScopeKey=north', trackingRoute(), { accountRole: 'viewer' })
  await waitFor(() => expect(contextRow(scoped.page.container).querySelector('.project-context-scope')?.textContent).toBe(PROJECT_SCOPE_COPY.projectWide))
  expect(scoped.observed.filter(url => url.pathname.endsWith('/measurement-setup'))).toHaveLength(1)
  expect(scoped.observed.some(url => url.pathname.endsWith('/measurement-plan'))).toBe(false)
  scoped.page.unmount()

  const unscoped = await renderScopeRoute('/projects/project_citypoint/agent-readiness', trackingRoute(), { accountRole: 'viewer' })
  // Effects have run, so an enabled read would already be fetching.
  expect(unscoped.queryClient.getQueryState(setupKey(unscoped.projectName))?.fetchStatus ?? 'idle').toBe('idle')
  expect(unscoped.observed.some(url => url.pathname.endsWith('/measurement-setup'))).toBe(false)
  expect(contextRow(unscoped.page.container).querySelector('.project-context-scope')).toBeNull()
})

test('a public demo visitor on a scope-blind tab reads the plan once for the Advanced tag, and no setup', async () => {
  window.__CANONRY_CONFIG__ = { demo: { enabled: true, readOnly: true, sampleData: true } }
  const { observed, page } = await renderScopeRoute('/projects/project_citypoint/agent-readiness', trackingRoute(), { accountRole: 'viewer' })
  await waitFor(() => expect(contextRow(page.container).querySelector('.project-mode-tag')?.textContent).toBe('Advanced1 property · 1 market'))
  expect(observed.filter(url => url.pathname.endsWith('/measurement-plan'))).toHaveLength(1)
  expect(observed.some(url => url.pathname.endsWith('/measurement-setup'))).toBe(false)
  expect(contextRow(page.container).querySelector('.project-context-scope')).toBeNull()
})

test('a viewer on Advanced tracked Queries gets exactly one scope trigger, in the row, without plan or setup reads', async () => {
  const { observed, page, queryClient, projectName } = await renderScopeRoute('/projects/project_citypoint/queries', trackingRoute(), { accountRole: 'viewer' })
  const keyOptions = { client: heyClient, path: { name: projectName } }
  expect(queryClient.getQueryState(getApiV1ProjectsByNameMeasurementSetupQueryKey(keyOptions))?.fetchStatus ?? 'idle').toBe('idle')
  expect(queryClient.getQueryState(getApiV1ProjectsByNameMeasurementPlanQueryKey(keyOptions))?.fetchStatus ?? 'idle').toBe('idle')

  expect(await page.findByText('Citypoint dentist')).toBeTruthy()
  const trigger = await rowTrigger(page.container)
  expect(trigger.textContent).toBe('Whole site')
  expect(page.container.querySelectorAll('.visibility-scope-trigger')).toHaveLength(1)
  expect(page.getByRole('region', { name: 'Tracked queries' }).querySelector('.visibility-scope-trigger')).toBeNull()
  // The row reads the body's own workspace key, so it adds no request.
  expect(observed.filter(url => url.pathname.endsWith('/query-tracking'))).toHaveLength(1)
  expect(observed.some(url => url.pathname.endsWith('/measurement-setup') || url.pathname.endsWith('/measurement-plan'))).toBe(false)
  const nav = page.getByRole('navigation', { name: 'Project sections' })
  // The open section is the current tab, not an entry inside More.
  expect(within(nav).getByRole('link', { name: 'Queries' }).getAttribute('aria-current')).toBe('page')
  fireEvent.click(within(nav).getByRole('button', { name: 'More' }))
  expect(within(nav).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
    'Conversions', 'Local presence', 'Backlinks', 'Change history',
  ])
})

test('a viewer without research access who opens Research gets the tracked table and the row trigger', async () => {
  const { observed, page } = await renderScopeRoute('/projects/project_citypoint/queries?queryWorkspace=research', trackingRoute(), { accountRole: 'viewer' })
  expect(await page.findByText('Citypoint dentist')).toBeTruthy()
  expect(page.queryByRole('tab', { name: 'Research' })).toBeNull()
  expect((await rowTrigger(page.container)).textContent).toBe('Whole site')
  expect(page.container.querySelectorAll('.visibility-scope-trigger')).toHaveLength(1)
  expect(observed.some(url => url.pathname.includes('/research'))).toBe(false)
})

test('a retired tracking scope is named in the row while the body keeps the recovery action', async () => {
  const { page, router } = await renderScopeRoute('/projects/project_citypoint/queries?measurementScope=group&measurementScopeKey=retired-group', trackingRoute())
  expect(await page.findByText('This saved group filter is unavailable in the current measurement.')).toBeTruthy()
  const row = contextRow(page.container)
  await waitFor(() => expect(row.querySelector('.project-context-scope')?.textContent).toBe('Saved scope unavailable'))
  expect(page.container.querySelector('.visibility-scope-trigger')).toBeNull()
  expect(within(row).queryByRole('button', { name: 'Show whole site' })).toBeNull()

  fireEvent.click(page.getByRole('button', { name: 'Show whole site' }))
  await waitForState(() => expect(router.state.location.search.measurementScope).toBe('project'))
  expect((await rowTrigger(page.container)).textContent).toBe('Whole site')
  expect(row.textContent).not.toContain(PROJECT_SCOPE_COPY.savedScopeUnavailable)
})

test('Simple tracked Queries have no scope trigger', async () => {
  const base = queryTrackingWorkspaceResponse()
  const simple = queryTrackingWorkspaceResponse({
    mode: 'simple', active: null, targets: [], groups: [], markets: [],
    scopeOptions: [{ id: 'project', label: 'Project', kind: 'project', targetCount: 1 }],
    tracked: base.tracked.map(row => ({ ...row, assignments: [] })),
  })
  const { page } = await renderScopeRoute('/projects/project_citypoint/queries', trackingRoute(simple, { plan: { active: null }, setup: simpleMeasurementSetupResponse() }))
  expect(await page.findByText('Citypoint dentist')).toBeTruthy()
  expect(page.container.querySelector('.visibility-scope-trigger')).toBeNull()
  expect(contextRow(page.container).querySelector('.project-context-scope')).toBeNull()
  const nav = page.getByRole('navigation', { name: 'Project sections' })
  // The open section is the current tab, not an entry inside More.
  expect(within(nav).getByRole('link', { name: 'Queries' }).getAttribute('aria-current')).toBe('page')
  fireEvent.click(within(nav).getByRole('button', { name: 'More' }))
  expect(within(nav).getAllByRole('menuitem').map(item => item.textContent)).toEqual([
    'Conversions', 'Local presence', 'Backlinks', 'Change history', 'Project settings',
  ])
})

test.each([
  ['the Research workspace', '/projects/project_citypoint/queries?queryWorkspace=research'],
  ['the legacy Discovery route', '/projects/project_citypoint/discovery'],
])('%s has no scope trigger and no tracking read', async (_name, entry) => {
  const { observed, page } = await renderScopeRoute(entry, trackingRoute())
  expect(await page.findByRole('heading', { name: 'Describe your customer' })).toBeTruthy()
  expect(page.container.querySelector('.visibility-scope-trigger')).toBeNull()
  expect(contextRow(page.container).querySelector('.project-context-scope')).toBeNull()
  expect(observed.some(url => url.pathname.endsWith('/query-tracking'))).toBe(false)
})

test('the tracked Queries row picker closes on Escape or outside interaction, and keeps focus after a search selection', async () => {
  const base = queryTrackingWorkspaceResponse()
  const workspace = queryTrackingWorkspaceResponse({
    markets: [{ stableKey: 'new-york', label: 'New York', groupKey: 'north', usageEdges: [{ executionNodeKey: 'node-citypoint', targetKey: 'citypoint', queryId: 'query-citypoint' }] }],
    scopeOptions: [...base.scopeOptions!.slice(0, 2), { id: 'new-york', label: 'New York', kind: 'market', targetCount: 1, parentGroupIds: ['north'] }, base.scopeOptions![2]!],
  })
  const { page, router } = await renderScopeRoute('/projects/project_citypoint/queries', trackingRoute(workspace))
  expect(await page.findByText('Citypoint dentist')).toBeTruthy()
  const trigger = await rowTrigger(page.container)
  const details = trigger.closest('details')!
  fireEvent.click(trigger)
  expect(details.open).toBe(true)
  const search = within(details).getByRole('searchbox', { name: 'Search scopes' })

  search.focus()
  fireEvent.keyDown(search, { key: 'Escape' })
  expect(details.open).toBe(false)
  expect(document.activeElement).toBe(trigger)

  fireEvent.click(trigger)
  expect(details.open).toBe(true)
  fireEvent.pointerDown(search)
  expect(details.open).toBe(true)
  const querySearch = page.getByRole('searchbox', { name: 'Filter tracked queries' })
  querySearch.focus()
  fireEvent.pointerDown(querySearch)
  expect(details.open).toBe(false)
  expect(document.activeElement).toBe(querySearch)

  fireEvent.click(trigger)
  fireEvent.change(within(details).getByRole('searchbox', { name: 'Search scopes' }), { target: { value: 'New York' } })
  expect(within(details).queryByRole('button', { name: 'Select North' })).toBeNull()
  const option = within(details).getByRole('button', { name: 'Select New York' })
  option.focus()
  fireEvent.click(option)
  expect(details.open).toBe(false)
  expect(document.activeElement).toBe(trigger)
  await waitForState(() => expect(router.state.location.search).toMatchObject({ measurementScope: 'market', measurementScopeKey: 'new-york' }))
  expect(router.state.location.search.measurementMarketKey).toBeUndefined()
  await waitFor(() => expect(trigger.textContent).toBe('New York · Market'))
})

test('the tracked Queries row picker searches a large property list and browses nested Groups', async () => {
  const properties = Array.from({ length: 225 }, (_, index) => ({ stableKey: `property-${index}`, label: `Property ${index}` }))
  const workspace = queryTrackingWorkspaceResponse({
    targets: [{ stableKey: 'citypoint', label: 'Citypoint Dental' }, ...properties],
    groups: [
      { stableKey: 'metro', label: 'Metro', targetKeys: ['citypoint'] },
      { stableKey: 'north-east', label: 'North East', parentGroupKey: 'metro', targetKeys: ['citypoint'] },
    ],
    scopeOptions: [
      { id: 'project', label: 'Project', kind: 'project', targetCount: 226 },
      { id: 'metro', label: 'Metro', kind: 'group', targetCount: 1 },
      { id: 'north-east', label: 'North East', kind: 'group', targetCount: 1, parentGroupIds: ['metro'] },
      { id: 'citypoint', label: 'Citypoint Dental', kind: 'property', targetCount: 1, parentGroupIds: ['metro', 'north-east'] },
      ...properties.map(property => ({ id: property.stableKey, label: property.label, kind: 'property', targetCount: 1, parentGroupIds: [] })),
    ],
  })
  const { page, router } = await renderScopeRoute('/projects/project_citypoint/queries', trackingRoute(workspace))
  expect(await page.findByText('Citypoint dentist')).toBeTruthy()
  const trigger = await rowTrigger(page.container)
  const details = trigger.closest('details')!

  fireEvent.click(trigger)
  fireEvent.change(within(details).getByRole('searchbox', { name: 'Search scopes' }), { target: { value: 'Property 224' } })
  expect(within(details).queryByRole('button', { name: 'Select Property 223' })).toBeNull()
  fireEvent.click(within(details).getByRole('button', { name: 'Select Property 224' }))
  await waitForState(() => expect(router.state.location.search).toMatchObject({ measurementScope: 'property', measurementScopeKey: 'property-224' }))
  await waitFor(() => expect(trigger.textContent).toBe('Property 224 · Property'))

  fireEvent.click(trigger)
  fireEvent.click(within(details).getByRole('button', { name: 'Back to all groups' }))
  expect(within(details).getByRole('button', { name: 'Select Metro' })).toBeTruthy()
  expect(within(details).queryByRole('button', { name: 'Select North East' })).toBeNull()
  expect(within(details).queryByRole('button', { name: 'Select Citypoint Dental' })).toBeNull()
  fireEvent.click(within(details).getByRole('button', { name: 'Browse Metro' }))
  expect(within(details).getByText('All properties in this group')).toBeTruthy()
  expect(within(details).getByText('Subgroups (1)', { selector: 'summary, summary > span' }).closest('details')!.open).toBe(true)
  expect(within(details).getByText('All properties (1)', { selector: 'summary, summary > span' }).closest('details')!.open).toBe(false)
  fireEvent.click(within(details).getByRole('button', { name: 'Select North East' }))
  await waitForState(() => expect(router.state.location.search).toMatchObject({ measurementScope: 'group', measurementScopeKey: 'north-east' }))
  await waitFor(() => expect(trigger.textContent).toBe('North East · 1 property'))
}, 15_000)

test('AI Visibility makes one first-page request, normalizes without a history entry, and shows a new scope while it loads', async () => {
  let releaseNorth: (() => void) | undefined
  const northGate = new Promise<void>(resolve => { releaseNorth = resolve })
  const { observed, page, router } = await renderScopeRoute('/projects/project_citypoint', overviewRoute(async url => {
    if (url.searchParams.get('scopeKey') === 'north') {
      await northGate
      return jsonResponse(visibilityReportResponse({ mode: 'advanced', scope: 'group', scopeKey: 'north', scopeLabel: 'North', label: 'North Property' }))
    }
    return jsonResponse(visibilityReportResponse({ mode: 'advanced', queryClass: url.searchParams.get('queryClass') === 'all' ? 'all' : 'non-brand' }))
  }))
  const historyLength = router.history.length

  expect(await page.findByText('Harbor House')).toBeTruthy()
  await waitForState(() => expect(router.state.location.search.queryClass).toBe('non-brand'))
  expect(router.history.length).toBe(historyLength)
  const trigger = await rowTrigger(page.container)
  expect(trigger.textContent).toBe('Whole site')
  const firstPages = observed.filter(url => url.pathname.endsWith('/visibility-report')
    && url.searchParams.get('limit') === '25' && !url.searchParams.has('cursor') && !url.searchParams.has('search') && !url.searchParams.has('queryKey'))
  expect(firstPages.map(url => url.searchParams.get('queryClass'))).toEqual(['all'])

  fireEvent.click(trigger)
  fireEvent.click(within(trigger.closest('details')!).getByRole('button', { name: 'Select North' }))
  await waitForState(() => expect(router.state.location.search).toMatchObject({ measurementScope: 'group', measurementScopeKey: 'north', queryClass: 'non-brand' }))
  // The URL owns the trigger, so it does not snap back while the report loads.
  await waitFor(() => expect(trigger.textContent).toBe('North · 1 property'))
  expect(page.getByRole('status', { name: 'Loading AI visibility' })).toBeTruthy()
  expect(router.history.length).toBe(historyLength + 1)

  releaseNorth!()
  expect(await page.findByText('North Property')).toBeTruthy()
  expect(trigger.textContent).toBe('North · 1 property')
  expect(observed.filter(url => url.pathname.endsWith('/visibility-report') && url.searchParams.get('scopeKey') === 'north')).toHaveLength(1)
})

test.each([
  {
    kind: 'market',
    search: '?measurementScope=group&measurementScopeKey=north&measurementMarketKey=gone-market&queryClass=non-brand',
    details: { reason: 'retired-market', kind: 'market', key: 'gone-market' },
    recovery: VISIBILITY_SCOPE_RECOVERY_COPY.showAllMarkets,
    recovered: { measurementScope: 'group', measurementScopeKey: 'north', queryClass: 'non-brand' },
    trigger: 'North · 1 property',
  },
  {
    kind: 'group',
    search: '?measurementScope=group&measurementScopeKey=gone-group&queryClass=non-brand',
    details: { reason: 'retired-scope', kind: 'group', key: 'gone-group' },
    recovery: VISIBILITY_SCOPE_RECOVERY_COPY.showWholeSite,
    recovered: { measurementScope: 'project', queryClass: 'non-brand' },
    trigger: 'Whole site',
  },
] as const)('a retired $kind from the real error envelope is named in the row and recovered in the body', async ({ search, details, recovery, recovered, trigger }) => {
  const { page, router } = await renderScopeRoute(`/projects/project_citypoint${search}`, overviewRoute(url => {
    const retiredKey = url.searchParams.get(details.kind === 'market' ? 'marketKey' : 'scopeKey')
    if (retiredKey === details.key) {
      return jsonResponse({ error: { code: 'VALIDATION_ERROR', message: `${details.kind} "${details.key}" is not in this frozen definition.`, details } }, 400)
    }
    const scopeKey = url.searchParams.get('scopeKey')
    return jsonResponse(visibilityReportResponse({ mode: 'advanced', ...(scopeKey ? { scope: 'group' as const, scopeKey, scopeLabel: 'North' } : {}) }))
  }))

  expect(await page.findByRole('heading', { name: 'AI visibility unavailable' })).toBeTruthy()
  const row = contextRow(page.container)
  await waitFor(() => expect(row.querySelector('.project-context-scope')?.textContent).toBe(PROJECT_SCOPE_COPY.savedScopeUnavailable))
  expect(page.container.querySelector('.visibility-scope-trigger')).toBeNull()
  expect(page.queryByRole('button', { name: 'Retry' })).toBeNull()

  fireEvent.click(page.getByRole('button', { name: recovery }))
  await waitForState(() => expect(router.state.location.search).toMatchObject(recovered))
  expect(router.state.location.search.measurementMarketKey).toBeUndefined()
  if (details.kind === 'group') expect(router.state.location.search.measurementScopeKey).toBeUndefined()
  expect((await rowTrigger(page.container)).textContent).toBe(trigger)
  expect(row.textContent).not.toContain(PROJECT_SCOPE_COPY.savedScopeUnavailable)
})

test('the AI Visibility row picker writes a single-market Group\'s market for a Property inside it, names that market, and writes none for the Group', async () => {
  // Server-declared links: North links exactly one market, and Harbor House sits in both.
  const withMarketLinks = (report: VisibilityReportResponse) => {
    report.scopeOptions = [
      { id: 'project', label: 'Whole site', kind: 'project', targetCount: 1 },
      { id: 'north', label: 'North', kind: 'group', targetCount: 1, marketKeys: [PROPERTY_MARKET.id] },
      { id: 'harbor-house', label: 'Harbor House', kind: 'property', targetCount: 1, parentGroupIds: ['north'], marketKeys: [PROPERTY_MARKET.id] },
      PROPERTY_MARKET,
    ]
    return report
  }
  const { page, router } = await renderScopeRoute('/projects/project_citypoint?queryClass=non-brand', overviewRoute(url => {
    const scopeKey = url.searchParams.get('scopeKey')
    if (scopeKey === 'harbor-house') return jsonResponse(withMarketLinks(propertyScopeReport('non-brand', url.searchParams.get('marketKey') === PROPERTY_MARKET.id ? PROPERTY_MARKET : undefined)))
    if (scopeKey === 'north') return jsonResponse(withMarketLinks(visibilityReportResponse({ mode: 'advanced', scope: 'group', scopeKey: 'north', scopeLabel: 'North' })))
    return jsonResponse(withMarketLinks(visibilityReportResponse({ mode: 'advanced' })))
  }))
  const trigger = await rowTrigger(page.container)
  await waitFor(() => expect(trigger.textContent).toBe('Whole site'))
  const details = trigger.closest('details')!

  fireEvent.click(trigger)
  fireEvent.click(within(details).getByRole('button', { name: MARKET_SCOPE_COPY.browse('North') }))
  fireEvent.click(within(details).getByRole('button', { name: MARKET_SCOPE_COPY.select('Harbor House') }))
  await waitForState(() => expect(router.state.location.search).toMatchObject({
    measurementScope: 'property', measurementScopeKey: 'harbor-house', measurementMarketKey: PROPERTY_MARKET.id, queryClass: 'non-brand',
  }))
  // The trigger reads the market from the URL, so it names the drilldown's market.
  await waitFor(() => expect(trigger.textContent).toBe(`Harbor House · ${PROPERTY_MARKET.label}`))
  expect(router.state.location.search.runId).toBeUndefined()

  fireEvent.click(trigger)
  fireEvent.click(within(details).getByRole('button', { name: 'Back to all groups' }))
  fireEvent.click(within(details).getByRole('button', { name: MARKET_SCOPE_COPY.select('North') }))
  await waitForState(() => expect(router.state.location.search).toMatchObject({ measurementScope: 'group', measurementScopeKey: 'north', queryClass: 'non-brand' }))
  expect(router.state.location.search.measurementMarketKey).toBeUndefined()
  await waitFor(() => expect(trigger.textContent).toBe('North · 1 property'))
}, 15_000)

test('the tracked Queries row picker drops a carried market when it changes scope', async () => {
  const { page, router } = await renderScopeRoute('/projects/project_citypoint/queries?measurementScope=group&measurementScopeKey=north&measurementMarketKey=new-york', trackingRoute())
  const trigger = await rowTrigger(page.container)
  await waitFor(() => expect(trigger.textContent).toBe('North · 1 property'))
  const details = trigger.closest('details')!

  fireEvent.click(trigger)
  fireEvent.change(within(details).getByRole('searchbox', { name: 'Search scopes' }), { target: { value: 'Citypoint' } })
  fireEvent.click(within(details).getByRole('button', { name: MARKET_SCOPE_COPY.select('Citypoint Dental') }))
  await waitForState(() => expect(router.state.location.search).toMatchObject({ measurementScope: 'property', measurementScopeKey: 'citypoint' }))
  expect(router.state.location.search.measurementMarketKey).toBeUndefined()
  await waitFor(() => expect(trigger.textContent).toBe('Citypoint Dental · Property'))
})

test('a published Property scope opens the Property page, and every return keeps the report selection', async () => {
  const reportSearch = new URLSearchParams({
    measurementScope: 'property',
    measurementScopeKey: 'harbor-house',
    measurementMarketKey: PROPERTY_MARKET.id,
    queryClass: 'branded',
    measurementRunId: 'run-synthetic',
  })
  const { observed, page, router } = await renderPropertyRoute(`/projects/project_citypoint?${reportSearch}`)
  const hrefOf = (link: HTMLElement) => new URL(link.getAttribute('href')!, window.location.origin)

  // ProjectPage links by project name, not by the id this entry resolved.
  const projectPath = `/projects/${encodeURIComponent('Citypoint Dental NYC')}`
  const details = await page.findByRole('link', { name: 'Property details for Harbor House' })
  expect(hrefOf(details).pathname).toBe(`${projectPath}/properties/harbor-house`)
  expect(Object.fromEntries(hrefOf(details).searchParams)).toEqual(Object.fromEntries(reportSearch))

  fireEvent.click(details)
  expect(await page.findByRole('heading', { level: 1, name: 'Harbor House' })).toBeTruthy()
  // Property reads take no market, so the page states its wider scope instead
  // of implying the carried market filter applies to these numbers.
  expect(page.getByText(/Filters not applied/)).toBeTruthy()
  expect(page.getByRole('button', { name: `AI Visibility is filtered to ${PROPERTY_MARKET.label}, a saved check. This page shows the latest measurement for all markets and answer engines.` })).toBeTruthy()
  expect((page.getByLabelText('Query type') as HTMLSelectElement).value).toBe('branded')
  const back = page.getByRole('link', { name: 'Back to AI Visibility' })
  expect(hrefOf(back).pathname).toBe(projectPath)
  expect(Object.fromEntries(hrefOf(back).searchParams)).toEqual(Object.fromEntries(reportSearch))
  // The market section compares markets, so its overview link returns to the whole site.
  const marketOverview = hrefOf(page.getByRole('link', { name: 'Open measurement overview' }))
  expect(marketOverview.pathname).toBe(projectPath)
  expect(Object.fromEntries(marketOverview.searchParams)).toEqual({ measurementScope: 'project', queryClass: 'branded', measurementRunId: 'run-synthetic' })

  fireEvent.change(page.getByLabelText('Query type'), { target: { value: 'non-brand' } })
  await waitFor(() => expect((page.getByLabelText('Query type') as HTMLSelectElement).value).toBe('non-brand'))
  expect(router.state.location.search).toMatchObject({ ...Object.fromEntries(reportSearch), queryClass: 'non-brand' })
  expect(router.state.location.search.runId).toBeUndefined()

  fireEvent.click(page.getByRole('link', { name: 'Back to AI Visibility' }))
  expect(await page.findByRole('link', { name: 'Property details for Harbor House' })).toBeTruthy()
  const returned = observed.filter(url => url.pathname.endsWith('/visibility-report')).at(-1)!
  expect(Object.fromEntries(returned.searchParams)).toMatchObject({
    scope: 'property', scopeKey: 'harbor-house', marketKey: PROPERTY_MARKET.id, queryClass: 'non-brand', runId: 'run-synthetic',
  })
}, 15_000)

test.each([
  ['a clean URL', '', 'non-brand'],
  ['an unclassified URL', '?queryClass=unknown', 'non-brand'],
  ['a clean URL for a branded-only Property', '', 'branded'],
] as const)('%s resolves the Property query type from its assignments and records it', async (_label, search, assignedClass) => {
  const { page, router } = await renderPropertyRoute(`/projects/project_citypoint/properties/harbor-house${search}`, assignedClass)

  expect(await page.findByRole('heading', { level: 1, name: 'Harbor House' })).toBeTruthy()
  await waitFor(() => {
    expect(router.state.location.search.queryClass).toBe(assignedClass)
    expect((page.getByLabelText('Query type') as HTMLSelectElement).value).toBe(assignedClass)
    expect(page.getByRole('link', { name: 'Back to AI Visibility' }).getAttribute('href')).toBe(`/projects/project_citypoint?queryClass=${assignedClass}`)
  })
  expect(page.queryByText(/Filters not applied/)).toBeNull()
})

test('Property details is offered only for a published Advanced Property scope outside embeds', async () => {
  const propertyPath = '/projects/project_citypoint?measurementScope=property&measurementScopeKey=harbor-house'

  const published = await renderAt(propertyPath, undefined, { plan: measurementPlanV2Response(4), visibilityReport: propertyScopeReport() })
  expect(published).toContain('aria-label="Property details for Harbor House"')
  expect(published).toContain(`/projects/${encodeURIComponent('Citypoint Dental NYC')}/properties/harbor-house?measurementScope=property&amp;measurementScopeKey=harbor-house`)

  const embedded = await renderAt(propertyPath, { enabled: true, projectTabs: ['overview'] }, { plan: measurementPlanV2Response(4), visibilityReport: propertyScopeReport() })
  // A cached operator plan and a property link must not replace the embedded
  // project overview with a single property's report.
  expectTrendChartFirst(embedded)
  expect(embedded).not.toContain('aria-label="AI visibility results"')
  expect(embedded).not.toContain('/properties/')

  // Simple projects keep their own overview; there is no Property to open.
  const simple = await renderAt(propertyPath)
  expect(simple).not.toContain('aria-label="AI visibility results"')
  expect(simple).not.toContain('/properties/')
})

test.each(['simple', 'advanced'] as const)('managed sweeps replaces the %s AI Visibility control for admins and viewers', async mode => {
  for (const accountRole of ['admin', 'viewer'] as const) {
    const html = await renderAt('/projects/project_citypoint', undefined,
      mode === 'advanced' ? { plan: measurementPlanV2Response(2), overview: measurementOverviewResponse() } : undefined,
      { managedSweeps: true, schedule: managedSchedule, accountRole, configureFixture(dashboard) {
        dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!.recentRuns = []
      } },
    )
    const page = renderedPage(html)
    const actions = sweepControls(page)
    expect(actions.querySelectorAll('button')).toHaveLength(0)
    expect(actions.querySelector('time')?.dateTime).toBe(managedSchedule.nextRunAt)
    expect(actions.textContent).toContain(MANAGED_SWEEPS_NEXT_LABEL)
    if (mode === 'advanced') {
      // No default range: Advanced renders no meta element at all, and the
      // actions hold nothing but the managed status.
      expect(page.querySelector('.project-context-meta')).toBeNull()
      expect(actions.querySelectorAll('p:not([role="status"])')).toHaveLength(0)
    }
    expect(html).not.toMatch(/Run AI Visibility check|Run measurement|Checking AI engines|Set up AI Visibility/)
  }
})

test('an Advanced explicit historical range is a results filter token, not context-row meta', async () => {
  const html = await renderAt('/projects/project_citypoint?measurementFrom=2026-09-01T00:00:00.000Z&measurementTo=2026-09-08T23:59:59.999Z', undefined,
    { plan: measurementPlanV2Response(2), overview: measurementOverviewResponse() },
    { managedSweeps: true, schedule: managedSchedule },
  )
  const page = renderedPage(html)
  expect(page.querySelector('.project-context-meta')).toBeNull()
  const toolbar = page.querySelector('.visibility-results-toolbar')!
  expect([...toolbar.querySelectorAll('button[aria-label^="Remove filter "]')].map(token => [token.textContent, token.getAttribute('aria-label')])).toEqual([
    ['Sep 1 to Sep 8, 2026 (UTC)', 'Remove filter Sep 1 to Sep 8, 2026 (UTC)'],
  ])
  expect(toolbar.querySelector('button[aria-controls]')?.textContent).toBe('Filters · 1')
  expect(page.textContent).not.toContain('2026-09-01 to 2026-09-08')
})

test.each([
  { label: 'names when tracking changed and the next scheduled check', managedSweeps: false, running: false, copy: 'Tracking changed Aug 1. Showing the Jul 30 results, from before the change. New numbers after the Sep 8 check.' },
  { label: 'names no next check date while a check is under way', managedSweeps: false, running: true, copy: 'Tracking changed Aug 1. Showing the Jul 30 results, from before the change. New numbers after the next check.' },
  { label: 'names neither date on a managed dashboard', managedSweeps: true, running: false, copy: 'Tracking changed. Showing the Jul 30 results, from before the change. New numbers after the next check.' },
])('the Advanced tracking-changed strip $label', async ({ managedSweeps, running, copy }) => {
  const report = visibilityReportResponse({ mode: 'advanced', queryClass: parseVisibilitySelection({}).queryClass })
  report.selection.measurement = { ...report.selection.measurement, activeRevision: 5, awaitingSweep: true, pendingAssignmentCount: 1, completedAt: '2026-07-30T12:05:00.000Z' }
  // The plan (published Aug 1) and the schedule are cached in every case, so only the page's own rules keep a date out.
  const html = await renderAt('/projects/project_citypoint', undefined,
    { plan: measurementPlanV2Response(5), overview: measurementOverviewResponse(), visibilityReport: report },
    { managedSweeps, schedule: managedSchedule, configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      project.recentRuns = running ? [{ ...project.recentRuns[0]!, kind: 'answer-visibility', status: 'running' }] : []
    } },
  )
  const strips = [...renderedPage(html).querySelectorAll('[role="status"]')].filter(status => status.textContent?.startsWith('Tracking changed'))
  expect(strips.map(strip => strip.textContent)).toEqual([copy])
})

test.each([
  ['simple', 'queued'],
  ['advanced', 'running'],
] as const)('managed %s AI Visibility shows the %s sweep signal', async (mode, status) => {
  const html = await renderAt('/projects/project_citypoint', undefined, advancedSettings(mode),
    { managedSweeps: true, schedule: managedSchedule, configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      project.recentRuns = [{ ...project.recentRuns[0]!, kind: 'answer-visibility', status }]
    } },
  )
  const actions = sweepControls(html)
  expect(actions.querySelector('[role="status"]')?.textContent).toBe(MANAGED_SWEEPS_RUNNING_COPY)
  expect(actions.querySelector('time')).toBeNull()
  expect(actions.querySelector('button')).toBeNull()
})

test.each(['simple', 'advanced'] as const)('managed %s Settings locks the schedule but keeps the custom scan budget editable', async mode => {
  await renderAt('/projects/project_citypoint/settings', undefined,
    mode === 'advanced' ? { plan: measurementPlanV2Response(2), overview: measurementOverviewResponse() } : undefined,
    {
      managedSweeps: true, schedule: managedSchedule, accountRole: 'admin',
      configureFixture(dashboard) {
        dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!.project.siteAuditMaxPages = 750
      },
      onScheduleReady(container) {
        const section = within(container).getByRole('heading', { name: 'Scheduled runs' }).closest('section')!
        expect(section.textContent).toContain(MANAGED_SWEEPS_COPY)
        expect(section.textContent).toContain('0 6 * * *')
        expect(within(section).queryByRole('button', { name: /Set schedule|Edit schedule|Pause|Resume|Remove|Save schedule/ })).toBeNull()

        // Managed AI sweeps leave the saved site audit budget editable.
        const scans = within(container).getByRole('heading', { level: 2, name: 'Agent Readiness audit scans' }).closest('section')!
        const controls = within(scans)
        expect((controls.getByRole('combobox', { name: 'Page budget' }) as HTMLSelectElement).value).toBe('custom')
        expect((controls.getByRole('spinbutton', { name: 'Custom page budget' }) as HTMLInputElement).value).toBe('750')
        expect(controls.getByRole('button', { name: 'Save scan settings' }).hasAttribute('disabled')).toBe(true)
        expect(scans.parentElement!.querySelector('.project-engine-settings')?.nextElementSibling).toBe(scans)
      },
    },
  )
})

test('managed AI Visibility does not label an active Agent Readiness audit scan as a sweep', async () => {
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    managedSweeps: true, configureFixture(dashboard) {
      const project = dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
      project.recentRuns = [{ ...project.recentRuns[0]!, kind: 'site-audit', status: 'running' }]
    },
  })
  const checks = within(sweepControls(html))
  const status = checks.getByRole('status')
  expect(status.textContent).toBe(MANAGED_SWEEPS_UNAVAILABLE_COPY)
  expect(status.querySelector('time')).toBeNull()
  expect(checks.queryByRole('button')).toBeNull()
})

test('managed sweeps removes Simple empty-state launch instructions', async () => {
  // The trend's settled empty state explains who runs this instance's checks.
  const emptyMetrics = { ...ainycMetrics('all'), buckets: [], overall: { citationRate: null, cited: 0, total: 0, mentionRate: null, mentionedCount: 0 }, byProvider: {} }
  const html = await renderAt('/projects/project_citypoint', undefined, undefined, {
    managedSweeps: true, configureFixture: forceNoisyFreshVisibility, analyticsMetrics: emptyMetrics,
  })
  expect(html).toContain(MANAGED_SWEEPS_COPY)
  expect(html).not.toMatch(/Run another check|Complete your first AI Visibility check|Run a check|Engine results appear after the first AI Visibility check/)
})

test('legacy managedSweeps alone still leaves Agent Readiness audit scan controls available', async () => {
  const html = await renderAt('/projects/project_citypoint/agent-readiness', undefined, undefined, { managedSweeps: true })
  expect(html).toMatch(/Run scan|Checking scan/)
  expect(within(renderedPage(html)).queryByRole('group', { name: 'AI Visibility checks' })).toBeNull()
})

test('managed sweeps replaces the global batch sweep control', async () => {
  const original = await renderAt('/runs')
  expect(original).toContain('Run all projects')
  const managed = await renderAt('/runs', undefined, undefined, { managedSweeps: true })
  expect(managed).not.toContain('Run all projects')
  expect(managed).toContain(MANAGED_SWEEPS_COPY)
})

// Reverses #1108's deliberate Agent Readiness exclusion when site-audit is opted in.
// The legacy boolean alone remains answer-visibility-only (asserted above).
test.each(['simple', 'advanced'] as const)('managed run kinds remove %s Agent Readiness viewer launches and show the actual schedule', async mode => {
  const html = await renderAt('/projects/project_citypoint/agent-readiness', undefined,
    mode === 'advanced' ? { plan: measurementPlanV2Response(2), overview: measurementOverviewResponse() } : undefined,
    { managedRunKinds: ['answer-visibility', 'site-audit'], accountRole: 'viewer',
      scanSchedule: { ...managedSchedule, kind: 'site-audit', nextRunAt: '2026-10-01T06:00:00.000Z' },
    },
  )
  expect(html).not.toMatch(/Run scan|Checking scan|Scan settings|Check dead links/)
  expect(html).toContain('Next scan')
  expect(html).toContain('Thursday 1 Oct, 06:00 UTC')
  const container = document.createElement('div')
  container.innerHTML = html
  expect(container.querySelector('time[datetime="2026-10-01T06:00:00.000Z"]')).not.toBeNull()
})

test.each(['simple', 'advanced'] as const)('managed %s Agent Readiness hides the cold URL recovery button without losing failure copy', async mode => {
  const html = await renderAt('/projects/project_citypoint/agent-readiness?siteHealthRunId=run_failed', undefined,
    mode === 'advanced' ? { plan: measurementPlanV2Response(2), overview: measurementOverviewResponse() } : undefined,
    { managedRunKinds: ['site-audit'], accountRole: 'viewer', failedScanHandoff: true },
  )
  expect(html).toContain('Scan failed')
  expect(html).toContain('The crawl could not reach the sitemap.')
  expect(html).not.toMatch(/Run scan|Scan settings|Check dead links/)
  expect(html).toContain('Scans are run by your Canonry team')
})

test.each(['simple', 'advanced'] as const)('managed %s Agent Readiness keeps admin scan controls', async mode => {
  const html = await renderAt('/projects/project_citypoint/agent-readiness', undefined,
    mode === 'advanced' ? { plan: measurementPlanV2Response(2), overview: measurementOverviewResponse() } : undefined,
    { managedRunKinds: ['site-audit'], accountRole: 'admin' },
  )
  expect(html).toContain('Run scan')
  expect(html).toContain('Scan settings')
  expect(html).not.toContain('Scans are run by your Canonry team')
})

// The API helpers cover omitted, empty and legacy configuration. Exercise
// both portfolio modes on every route with one unmanaged configuration each.
test.each(['', '/agent-readiness', '/history'])('unmanaged viewers retain the project route (%s)', async suffix => {
  for (const mode of ['simple', 'advanced'] as const) {
    const html = await renderAt(`/projects/project_citypoint${suffix}`, undefined, advancedSettings(mode), {
      accountRole: 'viewer',
      managedRunKinds: mode === 'advanced' ? [] : undefined,
    })
    const doc = renderedPage(html)
    expect(within(doc).getByRole('heading', { level: 1, name: 'Citypoint Dental NYC' })).toBeTruthy()
    expect(html).not.toContain('Scans are run by your Canonry team')
    expect(html).not.toContain(MANAGED_SWEEPS_COPY)
    if (suffix === '') {
      expect(within(sweepControls(doc)).getByRole('button', { name: /AI Visibility check running|Checking AI engines|Set up AI Visibility|Run AI Visibility check/ }).hasAttribute('disabled')).toBe(true)
      if (mode === 'simple') expectTrendChartFirst(doc)
      else expect(doc.querySelector('.visibility-scope-trigger')?.textContent).toBe('Whole site')
    } else {
      expect(within(doc).queryByRole('group', { name: 'AI Visibility checks' })).toBeNull()
      if (suffix === '/agent-readiness') expect(within(doc).getByRole('heading', { name: 'Audit scan' })).toBeTruthy()
      else expect(within(within(doc).getByRole('tablist', { name: 'Project history views' })).getByRole('tab', { name: 'Changes' }).getAttribute('aria-selected')).toBe('true')
    }
  }
})

test.each(['simple', 'advanced'] as const)('%s project keeps Project settings in More and preserves the dashboard URL state', async mode => {
  const dashboardState = { queryClass: 'branded', measurementScope: 'market', measurementScopeKey: 'metro-alpha' }
  const { page, router, projectName } = await renderScopeRoute(
    `/projects/project_citypoint?${new URLSearchParams({ ...dashboardState, onboarding: 'first-run' })}`,
    projectSettingsReads(mode),
    { accountRole: 'admin' },
  )

  const menu = openProjectMenu(await page.findByRole('navigation', { name: 'Project sections' }))
  fireEvent.click(menu.getByRole('menuitem', { name: 'Project settings' }))
  await waitFor(() => expect(decodeURIComponent(router.state.location.pathname)).toBe(`/projects/${projectName}/settings`))
  expect(router.state.location.search).toMatchObject(dashboardState)
  // A one-shot onboarding trigger is not dashboard state.
  expect(router.state.location.search.onboarding).toBeUndefined()
  await page.findByRole('heading', { name: 'Project settings' })
  fireEvent.change(page.getByLabelText('Scheduled job'), { target: { value: 'bing-inspect-sitemap' } })
  fireEvent.click(await page.findByRole('button', { name: '+ Set schedule' }))
  expect((await page.findByLabelText('Frequency') as HTMLSelectElement).value).toBe('daily')
  expect(router.state.location.search).toMatchObject(dashboardState)
  const nav = page.getByRole('navigation', { name: 'Project sections' })
  expect(within(nav).queryByRole('link', { name: 'Project settings' })).toBeNull()
  const more = within(nav).getByRole('button', { name: 'More', current: true })
  fireEvent.keyDown(more, { key: 'ArrowUp' })
  const settings = within(nav).getByRole('menuitem', { name: 'Project settings', current: 'page' })
  expect(document.activeElement).toBe(settings)
  expect(within(nav).getAllByRole('menuitem', { current: 'page' })).toEqual([settings])
})

test.each(['simple', 'advanced'] as const)('%s project hides Settings navigation and configuration from a viewer', async mode => {
  const { page, router, observed, projectName } = await renderScopeRoute('/projects/project_citypoint/settings', projectSettingsReads(mode), { accountRole: 'viewer' })

  expect(await page.findByRole('heading', { name: 'Project settings unavailable' })).toBeTruthy()
  expect(page.getByRole('heading', { level: 1, name: 'Citypoint Dental NYC' })).toBeTruthy()
  expect(page.queryByRole('group', { name: 'AI Visibility checks' })).toBeNull()
  expect(page.container.textContent).not.toContain('Scans are run by your Canonry team')
  expect(page.container.textContent).not.toContain(MANAGED_SWEEPS_COPY)
  expect(page.queryByRole('link', { name: 'Project settings', exact: true })).toBeNull()
  expect(page.getByText('Your account has view-only access to this project.')).toBeTruthy()
  expect(page.queryByRole('heading', { name: 'Project settings', exact: true })).toBeNull()
  expect(page.queryByRole('region', { name: 'Agent Readiness audit scans' })).toBeNull()
  expect(page.queryByRole('heading', { name: 'Scheduled runs' })).toBeNull()
  expect(page.queryByRole('heading', { name: 'Notifications' })).toBeNull()
  expect(observed.some(url => url.pathname.endsWith('/notifications'))).toBe(false)

  fireEvent.click(page.getByRole('link', { name: 'Return to overview' }))
  await waitForState(() => expect(router.state.location.pathname).toBe(`/projects/${projectName}`))
  const menu = openProjectMenu(await page.findByRole('navigation', { name: 'Project sections' }))
  expect(menu.queryByRole('menuitem', { name: 'Project settings' })).toBeNull()
})

test.each(['simple', 'advanced'] as const)('%s Settings shows the saved page budget read-only to a managed project writer and an embed', async mode => {
  const projectWriter = { id: 'key-project-writer', scopes: ['*'], projectId: 'project_citypoint', readOnly: false }
  const cases = [
    { label: 'managed project writer', embed: undefined, options: { apiKey: projectWriter, managedRunKinds: ['site-audit' as const] } },
    { label: 'embed', embed: { enabled: true, projectTabs: ['settings'] }, options: {} },
  ]
  for (const { label, embed, options } of cases) {
    const html = await renderAt('/projects/project_citypoint/settings', embed, advancedSettings(mode), {
      ...options,
      configureFixture(dashboard) {
        dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!.project.siteAuditMaxPages = 2_500
      },
    })
    const section = siteHealthScansSection(html)
    // Read-only viewers see the sites every scan covers beside the budget.
    expect(section.textContent, label).toBe('Agent Readiness audit scansSites scanned: citypointdental.comPage budget: 2,500 pages')
    expect(within(section).queryByRole('combobox'), label).toBeNull()
    expect(within(section).queryByRole('button', { name: /Save|Cancel/ }), label).toBeNull()
  }
})

test.each(['simple', 'advanced'] as const)('%s Settings lets a project writer edit the page budget when Agent Readiness audit scans are not managed', async mode => {
  const html = await renderAt('/projects/project_citypoint/settings', undefined, advancedSettings(mode), {
    apiKey: { id: 'key-project-writer', scopes: ['*'], projectId: 'project_citypoint', readOnly: false },
    managedRunKinds: ['answer-visibility'],
  })
  const select = within(siteHealthScansSection(html)).getByRole('combobox', { name: 'Page budget' }) as HTMLSelectElement
  expect(select.value).toBe('full')
})

test.each(['simple', 'advanced'] as const)('%s Settings saves the page budget through the project PUT without touching other fields', async mode => {
  const fixture = createDashboardFixture({})
  const project = fixture.dashboard.projects.find(entry => entry.project.id === 'project_citypoint')!
  project.project.siteAuditMaxPages = 2_500
  project.recentRuns = []
  fixture.dashboard.runs = []

  const puts: Array<Record<string, unknown>> = []
  let stored: Record<string, unknown> = { ...project.project, aliases: ['A1 Citypoint'] }
  const realFetch = globalThis.fetch
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const request = input instanceof Request ? input : new Request(String(input))
    const url = new URL(request.url, window.location.origin)
    const path = decodeURIComponent(url.pathname)
    if (path.endsWith(`/projects/${project.project.name}`)) {
      if (request.method === 'PUT') {
        const body = await request.clone().json() as Record<string, unknown>
        puts.push(body)
        stored = { ...stored, ...body }
      }
      return jsonResponse(stored)
    }
    if (path.endsWith('/projects')) return jsonResponse([stored])
    if (path.endsWith('/measurement-plan')) return jsonResponse(mode === 'advanced' ? measurementPlanV2Response(2) : { active: null })
    if (path.endsWith('/measurement-setup')) return jsonResponse(mode === 'advanced' ? activeMeasurementSetupResponse(2) : simpleMeasurementSetupResponse())
    if (path.endsWith('/schedules') || path.endsWith('/notifications') || path.endsWith('/runs')) return jsonResponse([])
    return jsonResponse({ code: 'NOT_FOUND', message: 'not found' }, 404)
  }) as typeof fetch
  onTestFinished(() => { globalThis.fetch = realFetch })

  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (mode === 'advanced') {
    queryClient.setQueryData(getApiV1ProjectsByNameMeasurementPlanQueryKey({ client: heyClient, path: { name: project.project.name } }), measurementPlanV2Response(2))
  }
  const router = createAppRouter(queryClient, { initialEntries: ['/projects/project_citypoint/settings'] })
  await router.load()
  const page = render(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )

  const section = await page.findByRole('region', { name: 'Agent Readiness audit scans' })
  const select = within(section).getByRole('combobox', { name: 'Page budget' }) as HTMLSelectElement
  expect(select.value).toBe('2500')

  fireEvent.change(select, { target: { value: '10000' } })
  fireEvent.click(within(section).getByRole('button', { name: 'Save scan settings' }))
  expect(await within(section).findByText('Scan settings saved.')).toBeTruthy()
  expect(puts).toHaveLength(1)
  expect(puts[0]!.siteAuditMaxPages).toBe(10_000)
  // The rest of the project is the stored project, unchanged.
  expect(puts[0]!.aliases).toEqual(['A1 Citypoint'])
  expect(puts[0]!.displayName).toBe(project.project.displayName ?? project.project.name)
  // The project page's cached project now carries the new budget, which the Agent Readiness tab's Scan settings reads.
  const cached = queryClient.getQueryData(getApiV1ProjectsByNameQueryKey({ client: heyClient, path: { name: project.project.name } })) as { siteAuditMaxPages?: number | null } | undefined
  expect(cached?.siteAuditMaxPages).toBe(10_000)

  // Full site saves null, which the server stores as "no budget".
  fireEvent.change(select, { target: { value: 'full' } })
  fireEvent.click(within(section).getByRole('button', { name: 'Save scan settings' }))
  await waitForState(() => expect(puts).toHaveLength(2))
  expect(puts[1]).toHaveProperty('siteAuditMaxPages', null)
  await waitFor(() => expect(select.value).toBe('full'))
})
