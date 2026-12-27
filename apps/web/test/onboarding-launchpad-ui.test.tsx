import { afterEach, beforeAll, expect, onTestFinished, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import {
  getApiV1ProjectsQueryKey,
  getApiV1TelemetryQueryKey,
} from '@canonry/canonry-api-client/react-query'
import { onboardingTelemetryEventSchema, projectSetupDtoSchema, type ProjectSetupDto } from '@canonry/canonry-contracts'

import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { heyClient } from '../src/api.js'
import { readOnboardingDraft } from '../src/lib/onboarding-draft.js'
import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { preloadSetupShell } from './preload-setup-shell.js'
import { jsonResponse, mockFetch, pathOf } from './mock-fetch.js'

beforeAll(preloadSetupShell)

afterEach(() => {
  cleanup()
  window.sessionStorage.clear()
  delete window.__CANONRY_CONFIG__
})

function projectDto(project: { id: string; name: string; displayName: string; canonicalDomain: string; country?: string; language?: string }) {
  return {
    ownedDomains: [], aliases: [], country: 'US', language: 'en', tags: [], labels: {},
    providers: [], providerModels: {}, locations: [], defaultLocation: null,
    measurement: { marketingHosts: [], brandTerms: [], leadEventNames: [] },
    autoExtractBacklinks: false, configSource: 'api', configRevision: 1,
    createdAt: '2026-01-01T00:00:00.000Z',
    ...project,
  }
}

type ProjectFixture = ReturnType<typeof projectDto>

const EXAMPLE = projectDto({ id: 'project-example', name: 'example-com', displayName: 'Example', canonicalDomain: 'example.com' })
const HARBOR = projectDto({ id: 'project-harbor', name: 'harbor-law', displayName: 'Harbor Law', canonicalDomain: 'harbor.law' })

/** A project's setup read with neither track started, validated by the contract so it cannot drift. */
function setupRead(project: ProjectFixture, aiVisibility: Partial<ProjectSetupDto['tracks']['aiVisibility']> = {}): ProjectSetupDto {
  return projectSetupDtoSchema.parse({
    project: { name: project.name, displayName: project.displayName, canonicalDomain: project.canonicalDomain },
    complete: false,
    firstResultAt: null,
    nextAction: 'run_agent_readiness',
    tracks: {
      agentReadiness: { state: 'not_started', runId: null, startedAt: null, finishedAt: null, progress: null, result: null, error: null },
      aiVisibility: {
        state: 'not_started', runId: null, runIds: [], startedAt: null, finishedAt: null, baselineRunId: null, blockedBy: 'no_queries', engines: ['gemini'],
        queries: { total: 0, nonBrand: 0, branded: 0, unclassified: 0 },
        progress: null, providerFailures: null, result: null, error: null, failedEngines: null,
        ...aiVisibility,
      },
    },
  })
}

/**
 * The setup API as a server answers it: the project list (a create shows up in
 * the next read), project creation, each project's setup read and detail, and
 * the onboarding telemetry collector. `route` answers a request first.
 */
function mockSetupApi(options: {
  projects?: ProjectFixture[]
  /** The settings offer the Google app built into Canonry. */
  builtInGoogle?: boolean
  listProjects?: () => Response | Promise<Response>
  create?: (body: Record<string, unknown>) => Response | Promise<Response>
  /** Holds the create response until it settles, so the saving state can be seen. */
  createGate?: Promise<unknown>
  route?: (path: string, init?: RequestInit) => Response | Promise<Response> | undefined
} = {}) {
  const projects = [...(options.projects ?? [])]
  const requests: Array<{ path: string; method: string; body?: string }> = []
  const events: Array<Record<string, unknown>> = []
  onTestFinished(mockFetch(async (url, init) => {
    const path = pathOf(url)
    const method = init?.method ?? 'GET'
    const body = typeof init?.body === 'string' ? init.body : undefined
    requests.push({ path, method, body })
    const routed = options.route?.(path, init)
    if (routed) return routed
    if (path === '/api/v1/telemetry/onboarding') {
      events.push(JSON.parse(String(body)) as Record<string, unknown>)
      return jsonResponse({ accepted: true }, 202)
    }
    if (path === '/api/v1/projects' && method === 'POST') {
      const request = JSON.parse(String(body)) as Record<string, string>
      if (options.create) return options.create(request)
      if (options.createGate) await options.createGate
      const created = projectDto({
        id: `project-${request.name}`,
        name: request.name!,
        displayName: request.displayName!,
        canonicalDomain: request.canonicalDomain!,
        country: request.country!,
        language: request.language!,
      })
      projects.push(created)
      return jsonResponse(created, 201)
    }
    const pathname = path.split('?')[0]!
    if (pathname === '/api/v1/projects') return options.listProjects?.() ?? jsonResponse(projects)
    if (pathname === '/api/v1/settings') return jsonResponse({ providers: [], google: { configured: false, ...(options.builtInGoogle ? { builtInSources: ['gsc'] } : {}) }, bing: { configured: false } })
    const projectPath = /^\/api\/v1\/projects\/([^/?]+)(\/[^?]*)?/.exec(pathname)
    const project = projects.find(entry => entry.name === decodeURIComponent(projectPath?.[1] ?? ''))
    if (project && projectPath?.[2] === '/setup') return jsonResponse(setupRead(project))
    if (project && projectPath?.[2] === undefined) return jsonResponse(project)
    if (pathname.endsWith('/google-connections')) return jsonResponse([])
    if (pathname.endsWith('/schedules') && method === 'PUT') return jsonResponse({ id: 'sched-1' })
    if (pathname.endsWith('/queries') || pathname.includes('/runs')) return jsonResponse([])
    return jsonResponse({})
  }))
  return { projects, requests, events }
}

/**
 * `/setup` in the app's router. `dashboardProjects` are the names the shell and
 * the AI Visibility panel know about; the setup page itself reads the API's
 * project list.
 */
async function renderSetup(pathname: string, options: { dashboardProjects?: string[]; seedProjects?: unknown[] } = {}) {
  const fixture = createDashboardFixture({ emptyPortfolio: true })
  const template = fixture.dashboard.projects[0]!
  const dashboardFor = (names: string[]) => ({
    ...fixture.dashboard,
    projects: names.map(name => ({
      ...structuredClone(template),
      project: { ...structuredClone(template.project), name },
      queryCounts: { cited: 0, total: 0, citationNotMeasured: 0 },
      competitors: [],
    })),
    runs: [],
  })
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  if (options.seedProjects) queryClient.setQueryData(getApiV1ProjectsQueryKey({ client: heyClient }), options.seedProjects)
  const router = createAppRouter(queryClient, { initialEntries: [pathname] })
  await router.load()
  const tree = (names: string[]) => (
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: dashboardFor(names), health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>
  )
  const rendered = render(tree(options.dashboardProjects ?? []))
  return {
    router,
    queryClient,
    rerenderDashboard: (names: string[]) => rendered.rerender(tree(names)),
  }
}

/** A tracker row: the list item under its heading. */
function rowOf(name: string): HTMLElement {
  return screen.getByRole('heading', { level: 2, name }).closest('li')!
}

async function findRow(name: string): Promise<HTMLElement> {
  return (await screen.findByRole('heading', { level: 2, name })).closest('li')!
}

function nonTelemetryWrites(requests: Array<{ path: string; method: string }>) {
  return requests.filter(request => request.method !== 'GET' && request.path !== '/api/v1/telemetry/onboarding').map(request => `${request.method} ${request.path}`)
}

// ── A bare /setup ──

test.each([
  { scenario: 'a bare /setup on an install with several projects', pathname: '/setup', projects: [EXAMPLE, HARBOR], finished: false },
  // A finished project's setup is done; the sidebar's Setup link adds a project instead of reopening it as the first setup.
  { scenario: 'a bare /setup on an install whose only project finished setup', pathname: '/setup', projects: [EXAMPLE], finished: true },
])('$scenario adds a project without the first-run framing', async ({ pathname, projects, finished }) => {
  mockSetupApi({
    projects,
    route: path => finished && path === `/api/v1/projects/${EXAMPLE.name}/setup` ? jsonResponse({ ...setupRead(EXAMPLE), complete: true }) : undefined,
  })
  const { router } = await renderSetup(pathname, { dashboardProjects: projects.map(project => project.name) })

  expect(await screen.findByRole('heading', { level: 1, name: 'Add a project' })).toBeTruthy()
  expect(screen.getByRole('textbox', { name: 'Website URL' })).toBeTruthy()
  expect(screen.queryByText(/Add your first website/)).toBeNull()
  expect(screen.queryByRole('link', { name: 'Set up with an agent' })).toBeNull()
  // No project's setup opens in its place, and the address names the page, so its breadcrumb does too.
  expect(router.state.location.href).toBe('/setup?experience=platform')
})

test('cancelling Add project returns to Projects and clears the website draft', async () => {
  mockSetupApi({ projects: [EXAMPLE] })
  const { router } = await renderSetup('/setup?experience=platform', { dashboardProjects: [EXAMPLE.name] })
  fireEvent.change(await screen.findByRole('textbox', { name: 'Website URL' }), { target: { value: 'cedar.example' } })
  fireEvent.click(screen.getByRole('link', { name: 'Cancel' }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/projects'))
  cleanup()

  // Cancelling is not leaving by accident: the half-typed website does not come back.
  await renderSetup('/setup?experience=platform', { dashboardProjects: [EXAMPLE.name] })
  expect((await screen.findByRole('textbox', { name: 'Website URL' }) as HTMLInputElement).value).toBe('')
})

test('a bare /setup on an install with one project opens that project’s setup', async () => {
  const api = mockSetupApi({ projects: [EXAMPLE] })
  const { router } = await renderSetup('/setup', { dashboardProjects: [EXAMPLE.name] })

  await waitFor(() => expect(router.state.location.search).toEqual({ project: 'example-com', onboarding: 'first-run' }))
  // Replaced, so Back does not return to a page that only redirects.
  expect(router.history.length).toBe(1)
  expect(await screen.findByText('Example · example.com')).toBeTruthy()
  expect(screen.getByRole('heading', { level: 1, name: 'Set up Canonry' })).toBeTruthy()
  expect(screen.queryByRole('textbox', { name: 'Website URL' })).toBeNull()
  expect(nonTelemetryWrites(api.requests)).toEqual([])
})

test('decides from a fresh project list, never from a cached one', async () => {
  // The cache predates a project an agent has since created.
  let respond: ((response: Response) => void) | undefined
  mockSetupApi({ projects: [EXAMPLE], listProjects: () => new Promise<Response>(resolve => { respond = resolve }) })
  const { router } = await renderSetup('/setup', { seedProjects: [] })

  expect((await screen.findByText('Loading projects…')).closest('[role="status"]')).toBeTruthy()
  expect(screen.queryByRole('textbox', { name: 'Website URL' })).toBeNull()
  await waitFor(() => expect(respond).toBeTypeOf('function'))
  respond?.(jsonResponse([EXAMPLE]))

  await waitFor(() => expect(router.state.location.search).toEqual({ project: 'example-com', onboarding: 'first-run' }))
  expect(await screen.findByText('Example · example.com')).toBeTruthy()
})

test('a failed project read pauses setup with a retry instead of guessing', async () => {
  let failed = true
  mockSetupApi({
    listProjects: () => failed
      ? jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'temporary outage' } }, 503)
      : jsonResponse([]),
  })
  await renderSetup('/setup')

  expect(await screen.findByRole('heading', { level: 1, name: 'Can’t load projects' })).toBeTruthy()
  expect(screen.queryByRole('textbox', { name: 'Website URL' })).toBeNull()

  failed = false
  fireEvent.click(screen.getByRole('button', { name: 'Retry project check' }))
  expect(await screen.findByRole('heading', { level: 1, name: 'Set up Canonry' })).toBeTruthy()
  expect(screen.getByRole('textbox', { name: 'Website URL' })).toBeTruthy()
})

test('keeps typed website input mounted through a background project refetch', async () => {
  let reads = 0
  let finishRefetch: ((response: Response) => void) | undefined
  mockSetupApi({
    listProjects: () => ++reads === 1
      ? jsonResponse([])
      : new Promise<Response>(resolve => { finishRefetch = resolve }),
  })
  const { queryClient } = await renderSetup('/setup')

  const domain = await screen.findByRole('textbox', { name: 'Website URL' }) as HTMLInputElement
  fireEvent.change(domain, { target: { value: 'example.com' } })
  domain.focus()
  const refetch = queryClient.invalidateQueries({ queryKey: getApiV1ProjectsQueryKey({ client: heyClient }) })
  await waitFor(() => expect(finishRefetch).toBeTypeOf('function'))

  const current = screen.getByRole('textbox', { name: 'Website URL' }) as HTMLInputElement
  expect(current.value).toBe('example.com')
  expect(document.activeElement).toBe(current)
  expect(screen.queryByText('Loading projects…')).toBeNull()

  finishRefetch?.(jsonResponse([]))
  await refetch
})

// ── Saving the website ──

test('saving the website creates the project and advances in place to Google without leaving setup', async () => {
  let release: (() => void) | undefined
  const api = mockSetupApi({ createGate: new Promise<void>(resolve => { release = resolve }) })
  const { router } = await renderSetup('/setup')

  expect(await screen.findByRole('heading', { level: 1, name: 'Set up Canonry' })).toBeTruthy()
  expect(screen.getByRole('link', { name: 'Set up with an agent' }).getAttribute('href')).toBe('/agent-setup')
  expect(screen.queryByRole('link', { name: 'Cancel' })).toBeNull()
  const steps = screen.getByRole('list', { name: 'Setup steps' })
  expect(within(steps).getAllByRole('heading', { level: 2 }).map(heading => heading.textContent)).toEqual(['Website', 'Google', 'AI Visibility'])
  const website = rowOf('Website')
  expect(within(website).getByRole('textbox', { name: 'Website URL' })).toHaveProperty('required', true)
  expect(within(website).getByRole('textbox', { name: 'Brand name', description: 'Answers that name this brand count as mentions.' })).toBeTruthy()
  const details = within(website).getByText('Project details').closest('details')!
  expect(details.open).toBe(false)
  expect(within(details).getByText('United States · English')).toBeTruthy()
  expect(within(website).getByRole('button', { name: 'Continue' })).toHaveProperty('disabled', true)
  expect(within(website).queryByRole('button', { name: 'Reset unsaved fields' })).toBeNull()
  const scanCheckbox = within(website).getByRole('checkbox', { name: /Scan the site for Agent Readiness/ }) as HTMLInputElement
  expect(scanCheckbox.checked).toBe(true)

  // Uncheck optional audit scan so creating the project issues only POST /api/v1/projects.
  fireEvent.click(scanCheckbox)
  expect(scanCheckbox.checked).toBe(false)

  fireEvent.change(screen.getByRole('textbox', { name: 'Website URL' }), { target: { value: 'https://www.example.com/pricing' } })
  fireEvent.change(screen.getByRole('textbox', { name: 'Brand name' }), { target: { value: 'Example Brand' } })
  fireEvent.click(screen.getByText('Project details'))
  fireEvent.change(screen.getByRole('combobox', { name: 'Country' }), { target: { value: 'GB' } })
  fireEvent.change(screen.getByRole('combobox', { name: 'Language' }), { target: { value: 'fr' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

  expect(await screen.findByRole('button', { name: 'Creating project…' })).toHaveProperty('disabled', true)
  expect(screen.getByRole('button', { name: 'Reset unsaved fields' })).toHaveProperty('disabled', true)
  release?.()

  // Step 1 stays on /setup and advances in place to Step 2 (Google).
  const googleStep = rowOf('Google')
  expect(await within(googleStep).findByRole('button', { name: 'Skip' })).toBeTruthy()
  expect(within(website).getByText('example.com, United Kingdom · French')).toBeTruthy()
  expect(router.history.length).toBe(1)

  expect(nonTelemetryWrites(api.requests)).toEqual(['POST /api/v1/projects'])
  const create = api.requests.find(request => request.method === 'POST' && request.path === '/api/v1/projects')!
  expect(JSON.parse(create.body!)).toEqual({ name: 'example-com', displayName: 'Example Brand', canonicalDomain: 'example.com', country: 'GB', language: 'fr' })

  // The first-run funnel: a start, then the project step. Schema-valid, and nothing identifying.
  await waitFor(() => expect(api.events.map(event => [event.event, event.step])).toEqual([
    ['onboarding.started', 'project'],
    ['onboarding.step_completed', 'project'],
  ]))
  for (const event of api.events) expect(onboardingTelemetryEventSchema.parse(event)).toMatchObject({ surface: 'platform' })
  expect(api.events[1]).toMatchObject({ method: 'manual' })
  expect(JSON.stringify(api.events)).not.toMatch(/example/i)

  // Completing the onboarding flow clears the draft, so the next project starts blank.
  fireEvent.click(within(googleStep).getByRole('button', { name: 'Skip' }))
  fireEvent.click(await within(rowOf('AI Visibility')).findByRole('button', { name: 'Later' }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/projects/example-com'))
  cleanup()
  await renderSetup('/setup?experience=platform')
  expect((await screen.findByRole('textbox', { name: 'Website URL' }) as HTMLInputElement).value).toBe('')
})

/** Creates example.com, skips Google, and types both lists in the AI Visibility step. */
async function typeListsInNewProject() {
  fireEvent.change(await screen.findByRole('textbox', { name: 'Website URL' }), { target: { value: 'example.com' } })
  fireEvent.click(screen.getByRole('checkbox', { name: /Scan the site for Agent Readiness/ }))
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))
  fireEvent.click(await within(rowOf('Google')).findByRole('button', { name: 'Skip' }))
  const row = rowOf('AI Visibility')
  fireEvent.change(await within(row).findByRole('textbox', { name: /Competitors/ }), { target: { value: 'rival.example' } })
  fireEvent.change(within(row).getByRole('textbox', { name: 'Queries' }), { target: { value: 'best example tool\nexample pricing' } })
  return row
}

test('following the Settings link saves the typed lists and starts no check', async () => {
  const api = mockSetupApi()
  const { router } = await renderSetup('/setup')
  const row = await typeListsInNewProject()

  fireEvent.click(within(row).getByRole('link', { name: 'Connect an AI engine in Settings' }))
  await waitFor(() => expect(router.state.location.pathname).toBe('/settings'))

  expect(nonTelemetryWrites(api.requests)).toEqual([
    'POST /api/v1/projects',
    'PUT /api/v1/projects/example-com/competitors',
    'PUT /api/v1/projects/example-com/queries',
  ])
  const queries = api.requests.find(request => request.method === 'PUT' && request.path.endsWith('/queries'))!
  expect(JSON.parse(queries.body!)).toEqual({ queries: ['best example tool', 'example pricing'] })
  // The project holds the lists now, so no draft shadows them.
  expect(readOnboardingDraft('wizard:example-com')).toEqual({})
})

test('a failed save keeps the typed lists on screen, and a reload keeps them for the project’s setup', async () => {
  mockSetupApi({
    route: (path, init) => init?.method === 'PUT' && path.endsWith('/queries')
      ? jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'temporary outage' } }, 503)
      : undefined,
  })
  const { router } = await renderSetup('/setup')
  const row = await typeListsInNewProject()

  fireEvent.click(within(row).getByRole('link', { name: 'Connect an AI engine in Settings' }))
  expect((await within(row).findByRole('alert')).textContent).toContain('temporary outage')
  expect(router.state.location.pathname).toBe('/setup')
  expect((within(row).getByRole('textbox', { name: 'Queries' }) as HTMLTextAreaElement).value).toBe('best example tool\nexample pricing')
  cleanup()

  // The project exists, so /setup opens its tracker. Its AI Visibility step starts from the typed queries.
  await renderSetup('/setup', { dashboardProjects: ['example-com'] })
  fireEvent.click(await within(await findRow('AI Visibility')).findByRole('button', { name: 'Add queries' }))
  const restored = await within(rowOf('AI Visibility')).findByRole('button', { name: 'Save 2 queries' })
  expect(restored).toHaveProperty('disabled', false)
  expect(readOnboardingDraft('wizard:example-com').competitorsText).toBe('rival.example')
})

test('queries edited after they were saved return on a reload without a false conflict', async () => {
  let saved: string[] = []
  mockSetupApi({
    route: (path, init) => {
      if (path === '/api/v1/settings') return jsonResponse({ providers: [{ name: 'gemini', displayName: 'Gemini', configured: true }], google: { configured: false }, bing: { configured: false } })
      if (path === '/api/v1/projects/example-com' && init?.method === 'PUT') return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'temporary outage' } }, 503)
      if (path !== '/api/v1/projects/example-com/queries') return undefined
      if (init?.method === 'PUT') saved = (JSON.parse(String(init.body)) as { queries: string[] }).queries
      return jsonResponse(saved.map(query => ({ id: query, query, createdAt: '2026-12-01T00:00:00.000Z' })))
    },
  })
  await renderSetup('/setup')
  const row = await typeListsInNewProject()

  // The lists save, then the engine choice does not.
  fireEvent.click(within(row).getByRole('button', { name: 'Later' }))
  expect((await within(row).findByRole('alert')).textContent).toContain('temporary outage')
  expect(saved).toEqual(['best example tool', 'example pricing'])
  fireEvent.change(within(row).getByRole('textbox', { name: 'Queries' }), { target: { value: 'best example tool\nexample pricing\nexample reviews' } })
  cleanup()

  await renderSetup('/setup', { dashboardProjects: ['example-com'] })
  fireEvent.click(await within(await findRow('AI Visibility')).findByRole('button', { name: 'Add queries' }))
  expect(await within(rowOf('AI Visibility')).findByRole('button', { name: 'Save 3 queries' })).toHaveProperty('disabled', false)
})

test('adding a project creates it and advances to Google without the first-run frame', async () => {
  const api = mockSetupApi({ projects: [EXAMPLE], builtInGoogle: true })
  const { router } = await renderSetup('/setup?experience=platform', { dashboardProjects: [EXAMPLE.name] })

  expect(await screen.findByRole('heading', { level: 1, name: 'Add a project' })).toBeTruthy()
  expect(screen.queryByText(/Add your first website/)).toBeNull()
  expect(screen.queryByRole('link', { name: 'Set up with an agent' })).toBeNull()
  expect(router.state.location.href).toBe('/setup?experience=platform')

  fireEvent.click(screen.getByRole('checkbox', { name: /Scan the site for Agent Readiness/ }))
  fireEvent.change(screen.getByRole('textbox', { name: 'Website URL' }), { target: { value: 'harbor.law' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

  expect(await within(rowOf('Google')).findByRole('button', { name: 'Skip' })).toBeTruthy()
  expect(within(rowOf('Website')).getByText('harbor.law, United States · English')).toBeTruthy()
  expect(nonTelemetryWrites(api.requests)).toEqual(['POST /api/v1/projects'])
  // One click signs in here, so its help stands beside the button.
  expect(within(rowOf('Google')).getByRole('button', { name: /^Saves you a lot of time/ })).toBeTruthy()
})

test('suggests the brand and project names from the website without typing them into the fields', async () => {
  const api = mockSetupApi()
  await renderSetup('/setup')

  fireEvent.change(await screen.findByRole('textbox', { name: 'Website URL' }), { target: { value: 'https://www.example.com/pricing' } })
  const brand = screen.getByRole('textbox', { name: 'Brand name' }) as HTMLInputElement
  // A suggestion shown as text would be appended to by typing.
  expect(brand.value).toBe('')
  // The brand people would say, not the domain.
  expect(brand.placeholder).toBe('Example')
  fireEvent.change(brand, { target: { value: 'Example' } })
  expect(brand.value).toBe('Example')
  // Clearing the field leaves it empty; the suggestion does not come back as text.
  fireEvent.change(brand, { target: { value: '' } })
  expect(brand.value).toBe('')
  fireEvent.click(screen.getByText('Project details'))
  const projectName = screen.getByRole('textbox', { name: 'Project name' }) as HTMLInputElement
  expect(projectName.value).toBe('')
  expect(projectName.placeholder).toBe('example-com')
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

  // Fields left blank use the names derived from the website, and Agent Readiness scan runs by default.
  await waitFor(() => expect(nonTelemetryWrites(api.requests)).toEqual([
    'POST /api/v1/projects',
    'POST /api/v1/projects/example-com/agent-readiness/runs',
  ]))
  const create = api.requests.find(request => request.method === 'POST' && request.path === '/api/v1/projects')!
  expect(JSON.parse(create.body!)).toMatchObject({ name: 'example-com', displayName: 'Example', canonicalDomain: 'example.com' })
})

test('a name collision opens Project details on the name to change and links the project that holds it', async () => {
  // Stored before names were normalized; the server still compares it as example-com.
  const legacy = projectDto({ id: 'project-legacy', name: 'Example.com', displayName: 'Example', canonicalDomain: 'example.com' })
  const api = mockSetupApi({
    projects: [legacy],
    create: () => jsonResponse({ error: { code: 'ALREADY_EXISTS', message: "Project 'example-com' already exists" } }, 409),
  })
  await renderSetup('/setup?experience=platform', { dashboardProjects: [legacy.name] })

  fireEvent.change(await screen.findByRole('textbox', { name: 'Website URL' }), { target: { value: 'example.com' } })
  const details = screen.getByText('Project details').closest('details')!
  expect(details.open).toBe(false)
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

  const message = 'A project with this name already exists. Change the project name, or open the existing project.'
  expect((await screen.findByRole('alert')).textContent).toContain(message)
  const projectName = screen.getByRole('textbox', { name: 'Project name', description: message })
  expect(details.open).toBe(true)
  expect(document.activeElement).toBe(projectName)
  expect(projectName.getAttribute('aria-invalid')).toBe('true')
  expect((await screen.findByRole('link', { name: 'Open Example.com' })).getAttribute('href')).toBe('/projects/Example.com')
  // The collision starts nothing else, and the funnel records the block.
  expect(nonTelemetryWrites(api.requests)).toEqual(['POST /api/v1/projects'])
  await waitFor(() => expect(api.events.find(event => event.event === 'onboarding.blocked')).toBeDefined())
  expect(onboardingTelemetryEventSchema.parse(api.events.find(event => event.event === 'onboarding.blocked'))).toMatchObject({ step: 'project', action: 'save', surface: 'platform' })

  // A new name gets its own answer on submit, so the stale collision clears.
  fireEvent.change(projectName, { target: { value: 'example-two' } })
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('link', { name: /^Open / })).toBeNull()
  expect(projectName.getAttribute('aria-invalid')).toBe('false')
})

test('on a first run, a create that lost a race keeps its conflict on screen instead of opening the winner', async () => {
  const winner = projectDto({ id: 'project-winner', name: 'example-com', displayName: 'Example', canonicalDomain: 'example.com' })
  let listed: ProjectFixture[] = []
  mockSetupApi({
    listProjects: () => jsonResponse(listed),
    create: () => {
      // Another session created the same project a moment earlier.
      listed = [winner]
      return jsonResponse({ error: { code: 'ALREADY_EXISTS', message: "Project 'example-com' already exists" } }, 409)
    },
  })
  const { router } = await renderSetup('/setup')

  fireEvent.change(await screen.findByRole('textbox', { name: 'Website URL' }), { target: { value: 'example.com' } })
  fireEvent.click(screen.getByRole('button', { name: 'Continue' }))

  expect((await screen.findByRole('alert')).textContent).toContain('A project with this name already exists.')
  // The list reread after the conflict now holds exactly one project; the page
  // keeps the form and its recovery link instead of redirecting to that project.
  expect((await screen.findByRole('link', { name: 'Open example-com' })).getAttribute('href')).toBe('/projects/example-com')
  expect(screen.getByRole('heading', { level: 1, name: 'Set up Canonry' })).toBeTruthy()
  expect(router.state.location.href).toBe('/setup')
})

test('keeps unsaved website fields through a reload until they are reset', async () => {
  mockSetupApi()
  await renderSetup('/setup')
  fireEvent.change(await screen.findByRole('textbox', { name: 'Website URL' }), { target: { value: 'cedar.example' } })
  fireEvent.change(screen.getByLabelText('Country'), { target: { value: 'CA' } })
  fireEvent.change(screen.getByLabelText('Language'), { target: { value: 'fr' } })
  cleanup()

  await renderSetup('/setup')
  expect((await screen.findByRole('textbox', { name: 'Website URL' }) as HTMLInputElement).value).toBe('cedar.example')
  expect((screen.getByLabelText('Country') as HTMLSelectElement).value).toBe('CA')
  expect((screen.getByLabelText('Language') as HTMLSelectElement).value).toBe('fr')
  fireEvent.click(screen.getByRole('button', { name: 'Reset unsaved fields' }))
  expect((screen.getByRole('textbox', { name: 'Website URL' }) as HTMLInputElement).value).toBe('')
  expect(screen.queryByRole('button', { name: 'Reset unsaved fields' })).toBeNull()
  cleanup()

  await renderSetup('/setup')
  expect((await screen.findByRole('textbox', { name: 'Website URL' }) as HTMLInputElement).value).toBe('')
  expect((screen.getByLabelText('Country') as HTMLSelectElement).value).toBe('US')
})

test('offers accessible supported locale selects with exact API codes', async () => {
  mockSetupApi()
  await renderSetup('/setup')

  await screen.findByRole('textbox', { name: 'Website URL' })
  fireEvent.click(screen.getByText('Project details'))
  const country = screen.getByRole('combobox', { name: 'Country' }) as HTMLSelectElement
  const language = screen.getByRole('combobox', { name: 'Language' }) as HTMLSelectElement

  expect(country.value).toBe('US')
  expect(language.value).toBe('en')
  expect([...country.options].every(option => /^[A-Z]{2}$/.test(option.value))).toBe(true)
  expect([...language.options].every(option => /^[a-z]{2}$/.test(option.value))).toBe(true)
  expect([...country.options].some(option => option.value === 'ZZ')).toBe(false)

  fireEvent.change(country, { target: { value: 'GB' } })
  fireEvent.change(language, { target: { value: 'fr' } })
  expect(country.value).toBe('GB')
  expect(language.value).toBe('fr')
  expect(screen.getByText('United Kingdom · French')).toBeTruthy()
})

// ── A project's setup ──

test.each([
  { pathname: '/setup?project=example-com', title: 'Project setup' },
  { pathname: '/setup?project=example-com&onboarding=first-run', title: 'Set up Canonry' },
  // Links from before the tracker named their project in first-run setup.
  { pathname: '/setup?onboarding=site-health&setupProject=example-com&siteHealthRunId=scan-1', title: 'Set up Canonry' },
  { pathname: '/setup?onboarding=complete&setupProject=example-com&skipped=visibility', title: 'Set up Canonry' },
])('$pathname opens the project’s setup tracker', async ({ pathname, title }) => {
  // Two projects, so only the link itself can name the one to open.
  const api = mockSetupApi({ projects: [EXAMPLE, HARBOR] })
  const { router } = await renderSetup(pathname, { dashboardProjects: [EXAMPLE.name, HARBOR.name] })

  expect(await screen.findByText('Example · example.com')).toBeTruthy()
  expect(router.state.location.href).toBe(pathname)
  expect(screen.getByRole('heading', { level: 1, name: title })).toBeTruthy()
  expect(within(rowOf('Agent Readiness')).getByText('Not started')).toBeTruthy()
  expect(screen.queryByRole('textbox', { name: 'Website URL' })).toBeNull()
  // Opening setup starts nothing.
  expect(nonTelemetryWrites(api.requests)).toEqual([])
})

test('a link to the AI Visibility row opens its panel at the step the server says comes next', async () => {
  // A fresh project has no queries yet, so the panel opens on them.
  mockSetupApi({ projects: [EXAMPLE] })
  await renderSetup('/setup?project=example-com&track=ai-visibility', { dashboardProjects: [EXAMPLE.name] })

  const ai = await findRow('AI Visibility')
  expect(await within(ai).findByRole('heading', { level: 3, name: 'Add queries' })).toBeTruthy()
  expect(await within(ai).findByRole('textbox', { name: 'Queries (one per line)' })).toBeTruthy()
})

// ── The established wizard, kept as a rescue path ──

test.each([
  { mode: 'platform', pathname: '/setup?experience=legacy' },
  { mode: 'legacy', pathname: '/setup' },
] as const)('$pathname with the $mode onboarding mode opens the established wizard', async ({ mode, pathname }) => {
  window.__CANONRY_CONFIG__ = { dashboard: { onboardingMode: mode } }
  mockSetupApi()
  await renderSetup(pathname)

  expect(await screen.findByRole('heading', { level: 1, name: 'Setup' })).toBeTruthy()
  expect(screen.getByRole('heading', { name: 'Create project' })).toBeTruthy()
  expect(screen.queryByRole('textbox', { name: 'Website URL' })).toBeNull()
})

test.each(['project', 'setupProject'])('the established wizard sets up AI Visibility for the project its %s names', async param => {
  mockSetupApi({ projects: [EXAMPLE] })
  await renderSetup(`/setup?experience=legacy&${param}=example-com`, { dashboardProjects: [EXAMPLE.name] })

  const heading = await screen.findByRole('heading', { level: 1, name: 'Set up AI Visibility' })
  expect(document.activeElement).toBe(heading)
  expect(screen.getByRole('heading', { level: 2, name: 'Add queries' })).toBeTruthy()
  expect(screen.queryByRole('region', { name: 'Setup progress' })).toBeNull()
})

test('the established wizard never falls back to another project when the one it names is missing', async () => {
  mockSetupApi()
  const { rerenderDashboard } = await renderSetup('/setup?experience=legacy&project=missing-project', { dashboardProjects: ['different-project'] })

  const heading = await screen.findByRole('heading', { level: 1, name: 'Set up AI Visibility' })
  expect(document.activeElement).toBe(heading)
  expect(screen.getByRole('heading', { name: 'Project not found' })).toBeTruthy()
  expect(screen.getByText(/could not find missing-project/)).toBeTruthy()
  expect(screen.getByRole('link', { name: 'View projects' }).getAttribute('href')).toBe('/projects')
  expect(screen.queryByRole('heading', { name: 'Add queries' })).toBeNull()

  fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
  rerenderDashboard(['missing-project'])

  const resolvedHeading = await screen.findByRole('heading', { level: 1, name: 'Set up AI Visibility' })
  expect(resolvedHeading).not.toBe(heading)
  expect(document.activeElement).toBe(resolvedHeading)
  expect(screen.getByRole('heading', { name: 'Add queries' })).toBeTruthy()
})

// ── Telemetry preference ──

/**
 * A dashboard built with its own API key signs requests with that key, the
 * only way a browser can present an operator credential; otherwise requests
 * carry the session cookie, which the server never treats as an operator.
 */
function signWithBrowserKey() {
  vi.stubEnv('VITE_API_KEY', 'test-browser-key')
  onTestFinished(() => { vi.unstubAllEnvs() })
}

test.each([
  { scenario: 'a cookie session in first setup', key: false, pathname: '/setup', projects: [] as ProjectFixture[], title: 'Set up Canonry' },
  { scenario: 'an operator key adding a project', key: true, pathname: '/setup?experience=platform', projects: [EXAMPLE], title: 'Add a project' },
])('$scenario never asks for operator-only telemetry', async ({ key, pathname, projects, title }) => {
  if (key) signWithBrowserKey()
  const api = mockSetupApi({
    projects,
    // Answered as it would be for an operator, so only the page decides whether it is read.
    route: path => path === '/api/v1/telemetry' ? jsonResponse({ enabled: true, anonymousId: 'abcd1234...' }) : undefined,
  })
  const { queryClient } = await renderSetup(pathname, { dashboardProjects: projects.map(project => project.name) })

  expect(await screen.findByRole('heading', { level: 1, name: title })).toBeTruthy()
  await waitFor(() => expect(api.events.some(event => event.event === 'onboarding.started')).toBe(true))
  expect(queryClient.getQueryState(getApiV1TelemetryQueryKey({ client: heyClient }))).toMatchObject({ status: 'pending', fetchStatus: 'idle' })
  expect(api.requests.map(request => request.path)).not.toContain('/api/v1/telemetry')
  expect(screen.queryByRole('checkbox', { name: /Share anonymous product telemetry/ })).toBeNull()
})

test.each([false, true])('hides internal telemetry after operator denial without blocking setup (cached: %s)', async cached => {
  signWithBrowserKey()
  let allowed = cached
  mockSetupApi({
    route: path => path !== '/api/v1/telemetry'
      ? undefined
      : allowed
        ? jsonResponse({ enabled: true, anonymousId: 'abcd1234...' })
        : jsonResponse({ error: { code: 'FORBIDDEN', message: 'Host-approved operator required.' } }, 403),
  })
  const { queryClient } = await renderSetup('/setup')
  const key = getApiV1TelemetryQueryKey({ client: heyClient })
  if (cached) {
    await screen.findByRole('checkbox', { name: /Share anonymous product telemetry/ })
    allowed = false
    await queryClient.invalidateQueries({ queryKey: key })
  }
  await waitFor(() => expect(queryClient.getQueryState(key)?.status).toBe('error'))
  expect(screen.queryByRole('checkbox', { name: /Share anonymous product telemetry/ })).toBeNull()
  expect(screen.getByRole('textbox', { name: 'Website URL' })).toBeTruthy()
})

function mockTelemetryPreferences(initialEnabled: boolean, update?: (enabled: boolean) => Response | Promise<Response>) {
  signWithBrowserKey()
  let serverEnabled = initialEnabled
  const updates: boolean[] = []
  mockSetupApi({
    route: (path, init) => {
      if (path !== '/api/v1/telemetry') return undefined
      if ((init?.method ?? 'GET') === 'GET') return jsonResponse({ enabled: serverEnabled, anonymousId: 'abcd1234...' })
      return (async () => {
        const requested = (JSON.parse(String(init?.body)) as { enabled: boolean }).enabled
        updates.push(requested)
        const response = update
          ? await update(requested)
          : jsonResponse({ enabled: requested, anonymousId: 'abcd1234...' })
        if (response.ok) serverEnabled = ((await response.clone().json()) as { enabled: boolean }).enabled
        return response
      })()
    },
  })
  return {
    updates,
    setServerEnabled(enabled: boolean) { serverEnabled = enabled },
  }
}

test('discloses the enabled fresh-install preference and toggles telemetry through its label in both directions', async () => {
  const server = mockTelemetryPreferences(true)
  const { queryClient } = await renderSetup('/setup')
  const telemetryKey = getApiV1TelemetryQueryKey({ client: heyClient })

  const control = await screen.findByRole('checkbox', { name: /Share anonymous product telemetry/ }) as HTMLInputElement
  expect(control.checked).toBe(true)
  expect(screen.getByText(/does not send raw domains, URLs, queries, answer content, or credentials/i)).toBeTruthy()
  expect(server.updates).toEqual([])

  fireEvent.click(screen.getByText('Share anonymous product telemetry'))
  await waitFor(() => expect(queryClient.getQueryData(telemetryKey)).toEqual({
    enabled: false,
    anonymousId: 'abcd1234...',
  }))
  expect(control.checked).toBe(false)
  await waitFor(() => expect(control.disabled).toBe(false))

  fireEvent.click(screen.getByText('Share anonymous product telemetry'))
  await waitFor(() => expect(queryClient.getQueryData(telemetryKey)).toEqual({
    enabled: true,
    anonymousId: 'abcd1234...',
  }))
  expect(control.checked).toBe(true)
  expect(server.updates).toEqual([false, true])

  // A later server preference must replace the last mutation response.
  server.setServerEnabled(false)
  await queryClient.invalidateQueries({ queryKey: telemetryKey })
  await waitFor(() => expect(control.checked).toBe(false))
  expect(queryClient.getQueryData(telemetryKey)).toEqual({
    enabled: false,
    anonymousId: 'abcd1234...',
  })
})

test('preserves an existing telemetry opt-out until the user chooses to enable it', async () => {
  const server = mockTelemetryPreferences(false)
  const { queryClient } = await renderSetup('/setup')
  const control = await screen.findByRole('checkbox', { name: /Share anonymous product telemetry/ }) as HTMLInputElement
  expect(control.checked).toBe(false)
  expect(server.updates).toEqual([])
  fireEvent.click(screen.getByText('Share anonymous product telemetry'))
  await waitFor(() => expect(queryClient.getQueryData(getApiV1TelemetryQueryKey({ client: heyClient }))).toEqual({
    enabled: true,
    anonymousId: 'abcd1234...',
  }))
  await waitFor(() => expect(control.disabled).toBe(false))
  await waitFor(() => expect(server.updates).toEqual([true]))
  expect(control.checked).toBe(true)
})

test('shows the requested telemetry preference while saving and blocks duplicate label clicks', async () => {
  let resolveUpdate: ((response: Response) => void) | undefined
  const server = mockTelemetryPreferences(true, () => new Promise<Response>(resolve => { resolveUpdate = resolve }))
  const { queryClient } = await renderSetup('/setup')
  const control = await screen.findByRole('checkbox', { name: /Share anonymous product telemetry/ }) as HTMLInputElement
  fireEvent.click(screen.getByText('Share anonymous product telemetry'))

  expect((await screen.findByText('Saving preference…')).closest('[role="status"]')).toBeTruthy()
  expect(control.checked).toBe(false)
  expect(control.disabled).toBe(true)
  expect(queryClient.getQueryData(getApiV1TelemetryQueryKey({ client: heyClient }))).toEqual({
    enabled: true,
    anonymousId: 'abcd1234...',
  })
  fireEvent.click(screen.getByText('Share anonymous product telemetry'))
  await waitFor(() => expect(server.updates).toEqual([false]))
  await waitFor(() => expect(resolveUpdate).toBeTypeOf('function'))
  resolveUpdate?.(jsonResponse({ enabled: false, anonymousId: 'abcd1234...' }))

  await waitFor(() => expect(control.disabled).toBe(false))
  expect(control.checked).toBe(false)
  expect(screen.queryByText('Saving preference…')).toBeNull()
  expect(server.updates).toEqual([false])
  expect(queryClient.getQueryData(getApiV1TelemetryQueryKey({ client: heyClient }))).toEqual({
    enabled: false,
    anonymousId: 'abcd1234...',
  })
})

test('rolls back a rejected telemetry update and lets the user retry', async () => {
  let rejectNext = true
  const server = mockTelemetryPreferences(true, enabled => {
    if (rejectNext) {
      rejectNext = false
      return jsonResponse({ error: { code: 'INTERNAL_ERROR', message: 'Preference could not be saved' } }, 503)
    }
    return jsonResponse({ enabled, anonymousId: 'abcd1234...' })
  })
  const { queryClient } = await renderSetup('/setup')
  const control = await screen.findByRole('checkbox', { name: /Share anonymous product telemetry/ }) as HTMLInputElement
  fireEvent.click(screen.getByText('Share anonymous product telemetry'))

  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Could not update telemetry. Try again.')
  expect(control.checked).toBe(true)
  expect(control.disabled).toBe(false)
  expect(queryClient.getQueryData(getApiV1TelemetryQueryKey({ client: heyClient }))).toEqual({
    enabled: true,
    anonymousId: 'abcd1234...',
  })

  fireEvent.click(screen.getByText('Share anonymous product telemetry'))
  await waitFor(() => expect(server.updates).toEqual([false, false]))
  await waitFor(() => expect(control.disabled).toBe(false))
  expect(control.checked).toBe(false)
  expect(screen.queryByRole('alert')).toBeNull()
  expect(queryClient.getQueryData(getApiV1TelemetryQueryKey({ client: heyClient }))).toEqual({
    enabled: false,
    anonymousId: 'abcd1234...',
  })
})

test('explains when server settings keep telemetry off after an enable request', async () => {
  const server = mockTelemetryPreferences(false, () => jsonResponse({ enabled: false, anonymousId: 'abcd1234...' }))
  const { queryClient } = await renderSetup('/setup')
  const control = await screen.findByRole('checkbox', { name: /Share anonymous product telemetry/ }) as HTMLInputElement
  fireEvent.click(screen.getByText('Share anonymous product telemetry'))

  expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'The server kept telemetry off. Check its telemetry settings.')
  expect(control.checked).toBe(false)
  expect(control.disabled).toBe(false)
  expect(server.updates).toEqual([true])
  expect(queryClient.getQueryData(getApiV1TelemetryQueryKey({ client: heyClient }))).toEqual({
    enabled: false,
    anonymousId: 'abcd1234...',
  })
})
