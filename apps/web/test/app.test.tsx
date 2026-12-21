import { test, expect, onTestFinished, vi, beforeAll } from 'vitest'

import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import { within } from '@testing-library/react'

import { RunKinds } from '@canonry/canonry-contracts'
import type { VisibilityReportResponse } from '@canonry/canonry-contracts'
import { visibilityReportResponseSchema } from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameMeasurementPlanQueryKey,
  getApiV1ProjectsByNameRunsQueryKey,
  getApiV1ProjectsByNameVisibilityReportQueryKey,
  getApiV1ProjectsQueryKey,
  getApiV1RunsByIdQueryKey,
} from '@canonry/canonry-api-client/react-query'
import { fetchHealthCheck, fetchServiceStatus, heyClient } from '../src/api.js'
import type { VisibilitySelectionState } from '../src/lib/measurement-view-url.js'
import { parseVisibilitySelection, visibilityReportFirstPageQuery } from '../src/lib/measurement-view-url.js'
import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { preloadSetupShell } from './preload-setup-shell.js'

beforeAll(preloadSetupShell)

/**
 * These render ONE synchronous pass with renderToStaticMarkup, so no query ever
 * settles. The project overview now waits for the measurement-plan read before
 * choosing between the legacy and advanced surfaces — previously "pending" and
 * "no plan" were the same value, which is the flash that guard removes — so a
 * never-settling plan query paints a skeleton forever here.
 *
 * Seeding "this project has no advanced plan" is the state these tests are
 * actually describing, and it is the same setup portfolio-route.test.tsx uses.
 */
function seedNoMeasurementPlan(queryClient: QueryClient, fixture: ReturnType<typeof createDashboardFixture>): void {
  for (const entry of fixture.dashboard.projects) {
    queryClient.setQueryData(
      getApiV1ProjectsByNameMeasurementPlanQueryKey({ client: heyClient, path: { name: entry.project.name } }),
      { active: null },
    )
  }
}

/** Pages that read the project list directly mount their content once it resolves. */
function seedProjectList(queryClient: QueryClient, fixture: ReturnType<typeof createDashboardFixture>): void {
  queryClient.setQueryData(getApiV1ProjectsQueryKey({ client: heyClient }), fixture.dashboard.projects.map(entry => entry.project))
}

function seedProjectRuns(queryClient: QueryClient, fixture: ReturnType<typeof createDashboardFixture>): void {
  seedProjectList(queryClient, fixture)
  for (const { project } of fixture.dashboard.projects) {
    const projectRuns = fixture.dashboard.runs
      .filter(run => run.projectId === project.id && run.kind === RunKinds['answer-visibility'])
      .map(run => ({ ...run, error: run.statusDetail }))
    queryClient.setQueryData(
      getApiV1ProjectsByNameRunsQueryKey({
        client: heyClient,
        path: { name: project.name },
        query: { kind: RunKinds['answer-visibility'], includeProbe: 'false', limit: 40 },
      }),
      projectRuns,
    )
  }
}

function visibilityReportQuery(projectName: string, selection: VisibilitySelectionState) {
  return { client: heyClient, path: { name: projectName }, query: visibilityReportFirstPageQuery(selection) }
}

function visibilityReportFixture(selection: VisibilitySelectionState): VisibilityReportResponse {
  const rate = { numerator: 1, denominator: 1, rate: 1 }
  const classes = selection.queryClass === 'all'
    ? ['branded', 'non-brand', 'unknown'] as const
    : [selection.queryClass]
  const scopeKind = selection.measurementScope
  const scopeId = scopeKind === 'project' ? 'project' : selection.measurementScopeKey ?? `${scopeKind}-synthetic`

  return visibilityReportResponseSchema.parse({
    selection: {
      mode: 'simple',
      queryClass: selection.queryClass,
      scope: { id: scopeId, label: scopeKind === 'project' ? 'Whole site' : 'Selected scope', kind: scopeKind, targetCount: 1 },
      provider: null,
      model: null,
      location: { kind: 'all' },
      time: { from: null, to: null },
      revision: null,
      run: { id: 'run-synthetic', explicit: false },
      provenance: { kind: 'frozen-simple', definitionRevision: null },
      measurement: {
        state: 'measured',
        activeRevision: null,
        measuredRevision: null,
        awaitingSweep: false,
        pendingAssignmentCount: 0,
        completedAt: '2026-09-04T12:00:00.000Z',
      },
      availability: { state: 'available' },
    },
    scopeOptions: [{ id: scopeId, label: scopeKind === 'project' ? 'Whole site' : 'Selected scope', kind: scopeKind, targetCount: 1 }],
    filterOptions: {
      providers: ['openai'],
      models: [{ provider: 'openai', model: 'search-model' }],
      locations: [{ kind: 'all' }],
    },
    populations: classes.map(queryClass => ({
      queryClass,
      summary: {
        queryCount: 1,
        answerCount: 1,
        mentionCoverage: rate,
        citationCoverage: rate,
        propertyReach: rate,
        outcomes: { bothSignals: 1, mentionedOnly: 0, citedOnly: 0, neither: 0, notMeasured: 0, total: 1 },
      },
      trend: [{
        runId: 'run-synthetic',
        createdAt: '2026-09-04T12:00:00.000Z',
        revision: null,
        provenance: { kind: 'frozen-simple', definitionRevision: null },
        queryCount: 1,
        answerCount: 1,
        mentionCoverage: rate,
        citationCoverage: rate,
        continuity: { state: 'first', comparedRunId: null },
      }],
      queries: {
        items: [{
          queryKey: 'query-synthetic',
          queryId: 'query-synthetic',
          query: 'emergency dentist near me',
          provider: 'openai',
          model: 'search-model',
          location: null,
          targetKeys: ['citypoint'],
          answerCount: 1,
          mentionCoverage: rate,
          citationCoverage: rate,
        }],
        nextCursor: null,
        total: 1,
      },
      evidence: { items: [], nextCursor: null, total: 0 },
      competitorAvailability: { state: 'available' },
      competitors: [],
      observedCompetitors: [],
      breakdown: { properties: [], groups: [] },
    })),
  })
}

function seedVisibilityReport(
  queryClient: QueryClient,
  fixture: ReturnType<typeof createDashboardFixture>,
  pathname: string,
): void {
  const url = new URL(pathname, 'http://localhost')
  const selection = parseVisibilitySelection(Object.fromEntries(url.searchParams.entries()))
  for (const entry of fixture.dashboard.projects) {
    queryClient.setQueryData(
      getApiV1ProjectsByNameVisibilityReportQueryKey(visibilityReportQuery(entry.project.name, selection)),
      visibilityReportFixture(selection),
    )
  }
}

async function renderApp(
  pathname: string,
  options: Parameters<typeof createDashboardFixture>[0] = {},
  mutateFixture?: (fixture: ReturnType<typeof createDashboardFixture>) => void,
  trackedQueries: Record<string, { query: string }[]> = {},
  seedClient?: (queryClient: QueryClient, fixture: ReturnType<typeof createDashboardFixture>) => void,
): Promise<string> {
  const fixture = createDashboardFixture(options)
  mutateFixture?.(fixture)
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  for (const [projectName, queries] of Object.entries(trackedQueries)) {
    queryClient.setQueryData(['setup', 'resume-queries', projectName], queries)
  }

  seedNoMeasurementPlan(queryClient, fixture)
  seedVisibilityReport(queryClient, fixture, pathname)
  seedClient?.(queryClient, fixture)

  const router = createAppRouter(queryClient, { initialEntries: [pathname] })
  await router.load()

  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <DashboardProvider value={{ dashboard: fixture.dashboard, health: fixture.health }}>
        <RouterProvider router={router} />
      </DashboardProvider>
    </QueryClientProvider>,
  )
}

test('Overview shows project activity and keeps the title, sidebar and breadcrumb in sync', async () => {
  const html = await renderApp('/')

  expect(html).toContain('Open navigation')
  expect(html).toMatch(/3 projects, 3 with AI checks/)
  // Every service is healthy, so Infrastructure stays out of the way.
  expect(html).not.toMatch(/Infrastructure/)
  expect(html).toMatch(/Citypoint Dental NYC/)
  expect(html).toMatch(/Harbor Legal Group/)
  expect(html).toMatch(/src="\.\/favicon\.svg"/)
  expect(html).toMatch(/Northstar Orthopedics/)

  const overview = new DOMParser().parseFromString(html, 'text/html')
  const sidebar = overview.querySelector('#desktop-sidebar')!
  expect(sidebar.querySelector('a.sidebar-link[href="/"]')?.textContent).toBe('Overview')
  expect(sidebar.querySelector('a.sidebar-link[href="/runs"]')?.textContent).toBe('Runs')
  expect(sidebar.querySelector('a.sidebar-link[href="/settings"]')?.textContent).toBe('Settings')
  expect(overview.querySelector('h1.page-title')?.textContent).toBe('Overview')
  // On its own page the trail is the one crumb, never "Overview > Overview".
  const ownTrail = overview.querySelector('nav[aria-label="Breadcrumb"]')!
  expect(ownTrail.textContent).toBe('Overview')
  expect(ownTrail.querySelector('a')).toBeNull()
  expect(sidebar.querySelector('a[aria-label="Canonry overview"]')?.getAttribute('href')).toBe('/')

  expect(sidebar.textContent).not.toMatch(/vphase-1/)
  expect(sidebar.querySelector('.brand-version')).toBeNull()
  expect(sidebar.querySelector('.footer-version')).toBeNull()
  expect(sidebar.querySelector('.footer')).toBeNull()
})

test('the setup breadcrumb names the page as its heading does', async () => {
  const crumb = async (path: string) => new DOMParser().parseFromString(await renderApp(path), 'text/html')
    .querySelector('nav[aria-label="Breadcrumb"] .breadcrumb-current')?.textContent
  expect(await crumb('/setup?experience=platform')).toBe('Add a project')
  expect(await crumb('/setup?project=citypoint-dental')).toBe('Project setup')
  // The first setup and the established wizard keep the plain crumb.
  expect(await crumb('/setup?project=citypoint-dental&onboarding=first-run')).toBe('Setup')
  expect(await crumb('/setup')).toBe('Setup')
})

test('project route renders a concise visibility summary with progressive detail', async () => {
  const html = await renderApp('/projects/project_citypoint', {}, undefined, {}, seedProjectList)

  expect(html).toMatch(/Citypoint Dental NYC/)
  const page = document.createElement('div')
  page.innerHTML = html
  expect(within(page.querySelector('header.topbar')!).getByRole('button', { name: 'Ask Aero about Citypoint Dental NYC…' })).toBeTruthy()
  expect(html).toMatch(/<main id="content" class="page-shell">/)
  // The tab is labelled for what it shows. The route id stays `overview` —
  // embed configs pass that id on the wire (CANONRY_EMBED_PROJECT_TABS), so
  // renaming it would break an existing install's allowlist.
  expect(html).toMatch(/AI Visibility/)
  // Agent Readiness is one name: the tab label, its `agent-readiness` route and embed token.
  expect(html).toMatch(/Agent Readiness/)
  expect(html).not.toMatch(/Site Health/)
  const doc = new DOMParser().parseFromString(html, 'text/html')
  const subnav = doc.querySelector('.project-subnav')
  const visibleTabs = [...(subnav?.querySelectorAll('.project-subnav-link') ?? [])]
    .filter(link => !link.closest('.project-subnav-measure'))
    .map(link => link.textContent?.trim())
  expect(visibleTabs).toEqual([
    'AI Visibility', 'Search engines', 'Rankings', 'Activity', 'Agent Readiness', 'Journeys', 'Server traffic', 'Competitors', 'Queries', 'More',
  ])
  // The trend chart is the first card after the tabs: no Visibility card above it.
  const sidebar = doc.querySelector('#desktop-sidebar')!
  expect(sidebar.querySelector('a[href$="/settings"]:not([href="/settings"])')).toBeNull()
  expect(sidebar.querySelector('a[href="/settings"]')?.textContent).toBe('Settings')
  expect(doc.getElementById('overview-brief-title')).toBeNull()
  const reports = ['AI Visibility', 'Query evidence', 'Competitors', 'Competitor gaps', 'By topic']
  expect([...doc.querySelectorAll('h2, h3')].map(title => title.textContent).filter(title => title && reports.includes(title))).toEqual(reports)
  expect(doc.querySelector<HTMLDetailsElement>('#evidence-section')?.open).toBe(true)
  expect(doc.querySelector('section[aria-label="Competitor history"] h2')?.textContent).toBe('Competitors')
  expect([...doc.querySelectorAll('details > summary')].some(summary => summary.textContent === 'Details')).toBe(true)
  expect(html).not.toMatch(/Coverage now|Tracking scope changed|comparable queries/)
  expect(html).toMatch(/Mentioned/)
  expect(html).toMatch(/Cited/)
  expect(html).not.toMatch(/%<span class="text-faint">%/)
  // By engine keeps per-engine counts only; the per-model rate table is gone.
  expect(html).not.toMatch(/Citation rate by model/)
  expect(html).not.toMatch(/Latest signals/)
  expect(html).not.toMatch(/Emergency-intent prompts stopped grounding Citypoint/)
  expect(html).not.toMatch(/Suggested query/)
  expect(html).not.toMatch(/aria-label="Track query &quot;emergency dentist near me&quot;"/)
  expect(html).not.toMatch(/more signals/)
  expect(html).not.toMatch(/Next action/)
  expect(html).not.toMatch(/Action queue/)
  expect(html).not.toMatch(/What needs your attention/)
  // Past sweeps: one line per sweep, its time opening the run.
  expect(within(page).getByRole('heading', { name: 'Past checks' })).toBeTruthy()
  expect(html).toContain('aria-label="View the Mar 8, 12:15 PM check"')
  expect(html).toContain('6 minutes 12 seconds')
  expect(html).not.toMatch(/Citation and engine diagnostics|Recent execution history/)
})

test('runs route renders the operational timeline and filters', async () => {
  const html = await renderApp('/runs', {}, undefined, {}, seedProjectRuns)

  expect(html).toMatch(/Runs/)
  expect(html).toMatch(/AI checks/)
  expect(html).toMatch(/Agent Readiness/)
  expect(html).toMatch(/Data updates/)
  expect(html).toMatch(/Run a check/)
  expect(html).toMatch(/Citypoint Dental NYC/)
  const runs = new DOMParser().parseFromString(html, 'text/html')
  const trail = runs.querySelector('nav[aria-label="Breadcrumb"]')!
  expect([...trail.querySelectorAll('a')].map(link => [link.textContent, link.getAttribute('href')])).toEqual([['Overview', '/']])
  expect(trail.querySelector('.breadcrumb-current')?.textContent).toBe('Runs')
  expect(runs.querySelector('.topbar')?.textContent).not.toMatch(/All projects|Home/)
  expect(runs.querySelector('#desktop-sidebar a.sidebar-link[href="/"]')?.textContent).toBe('Overview')
})

test('settings route loads connection details while retaining integration and service health', async () => {
  const html = await renderApp('/settings')

  expect(html).toMatch(/Settings/)
  expect(html).toMatch(/AI engines/)
  expect(html).toMatch(/Loading connections/)
  expect(await renderApp('/settings#service-health')).toMatch(/Both answered in the last minute/)
  // Settings links open the Google OAuth editor separately from host configuration.
  expect(await renderApp('/settings#google')).toMatch(/Save Google OAuth app/)
  // The config folder is named by how it is chosen, since a server can start with CANONRY_CONFIG_DIR.
  const host = await renderApp('/settings#self-hosting')
  expect(host).toMatch(/Where things are stored/)
  expect(host).toMatch(/Settings, keys and sign-ins are in config\.yaml\. Everything else is in data\.db\. Both are in the config folder, ~\/\.canonry by default/)
  expect(host).not.toMatch(/Save Google OAuth app/)
})

test('traffic route offers a source-agnostic connect entry point', async () => {
  const html = await renderApp('/traffic', {}, undefined, {}, seedProjectList)

  expect(html).toMatch(/Traffic sources/)
  expect(html).toMatch(/Connect a source/)
  expect(html).toMatch(/AI crawler hits and referral sessions from your server logs/)
  expect(html).not.toMatch(/Cloud Run logs or the WordPress Traffic Logger plugin/)
})

test('setup route skips completed health checks and starts at project creation', async () => {
  const html = await renderApp('/setup?experience=legacy', {}, (fixture) => {
    fixture.dashboard.projects = []
    fixture.dashboard.runs = []
  })

  expect(html).toMatch(/Setup/)
  expect(html).toMatch(/Create project/)
  expect(html).toMatch(/<h2>Create project<\/h2>/)
})

test('setup resumes at queries when a durable project has no query basket', async () => {
  const html = await renderApp('/setup?experience=legacy', {}, (fixture) => {
    fixture.dashboard.projects = [fixture.dashboard.projects[0]!]
    fixture.dashboard.projects[0]!.queryCounts.total = 0
    fixture.dashboard.projects[0]!.competitors = []
    fixture.dashboard.runs = []
  })

  expect(html).toMatch(/setup-queries-heading">Add queries</)
  expect(html).toMatch(/Add queries/)
})

test('setup requires a configured provider before continuing and offers inline key entry', async () => {
  const html = await renderApp('/setup?experience=legacy', { providerNeedsConfig: true }, (fixture) => {
    fixture.dashboard.projects = []
    fixture.dashboard.runs = []
  })

  const container = document.createElement('div')
  container.innerHTML = html
  const setup = within(container)
  expect(setup.getByLabelText('Gemini API key').getAttribute('type')).toBe('password')
  expect(setup.getByRole('button', { name: 'Continue', exact: true }).hasAttribute('disabled')).toBe(true)
})

test('setup treats a cancelled first run as retryable, not complete', async () => {
  const html = await renderApp('/setup?experience=legacy', {}, (fixture) => {
    const project = fixture.dashboard.projects[0]!
    const cancelled = {
      ...fixture.dashboard.runs.find(run => run.projectId === project.project.id)!,
      status: 'cancelled' as const,
      statusDetail: 'Cancelled by operator before provider responses completed.',
    }
    fixture.dashboard.projects = [project]
    project.queryCounts.total = 0
    fixture.dashboard.runs = [cancelled]
  }, {
    'Citypoint Dental NYC': [{ query: 'emergency dentist brooklyn' }],
  }, (queryClient, fixture) => {
    const run = fixture.dashboard.runs[0]!
    // Static markup never fetches. The wizard waits for this run's details
    // before it will call a resumed check cancelled or complete.
    queryClient.setQueryData(
      getApiV1RunsByIdQueryKey({ client: heyClient, path: { id: run.id } }),
      {
        id: run.id,
        projectId: run.projectId,
        kind: run.kind,
        status: 'cancelled',
        createdAt: run.createdAt,
        snapshots: [],
      },
    )
  })

  expect(html).toMatch(/Cancelled/)
  expect(html).toMatch(/The check was cancelled before it produced a baseline/)
  expect(html).toMatch(/Retry check/)
  expect(html).not.toMatch(/Setup is complete/)
  expect(html).not.toMatch(/The check finished without saving any engine results/)
})

test('setup recognizes an older baseline outside the global run window', async () => {
  const html = await renderApp('/setup?experience=legacy', {}, (fixture) => {
    fixture.dashboard.projects = [fixture.dashboard.projects[0]!]
    fixture.dashboard.runs = []
  })

  expect(html).toMatch(/has saved AI Visibility results/)
  expect(html).not.toMatch(/>Run check</)
})

test('overview route renders first-run onboarding guidance when there are no projects', async () => {
  const html = await renderApp('/', { emptyPortfolio: true })

  expect(html).toMatch(/No projects yet/)
  expect(html).toMatch(/Canonry becomes useful after one project/)
  expect(html).toMatch(/Launch setup/)
})

test('setup route renders step indicator with all step labels', async () => {
  const html = await renderApp('/setup?experience=legacy')

  const doc = new DOMParser().parseFromString(html, 'text/html')
  expect(doc.querySelector('nav[aria-label="Breadcrumb"] .breadcrumb-current')?.textContent).toBe('Setup')
  expect(html).toMatch(/System check/)
  expect(html).toMatch(/Create project/)
  expect(html).toMatch(/Queries/)
  expect(html).toMatch(/Competitors/)
  expect(html).toMatch(/Launch/)
})

test('runs route renders partial runs clearly', async () => {
  const html = await renderApp('/runs?runsOpen=project_citypoint', { runScenario: 'partial' }, undefined, {}, seedProjectRuns)

  expect(html).toMatch(/Partly finished/)
  expect(html).toMatch(/Quota window closed mid-run/)
})

test('runs route renders failed runs clearly', async () => {
  const html = await renderApp('/runs?runsOpen=project_citypoint', { runScenario: 'failed' }, undefined, {}, seedProjectRuns)

  expect(html).toMatch(/Failed/)
  expect(html).toMatch(/Worker could not reach the provider after repeated retry exhaustion/)
})

test('project route keeps server insights out of the Simple overview', async () => {
  const html = await renderApp('/projects/project_citypoint', { visibilityDropProjectId: 'project_citypoint' }, (fixture) => {
    fixture.dashboard.projects[0]!.insights.unshift({
      id: 'stale_visibility',
      tone: 'caution',
      title: 'Visibility data needs refresh',
      detail: 'A newer integration sync landed after the latest AI Visibility check.',
      actionLabel: 'Stale',
      actionGroup: 'investigate',
      affectedPhrases: [],
    })
  })

  expect(html).not.toMatch(/Latest signals/)
  expect(html).not.toMatch(/Sharp citation drop detected/)
  expect(html).not.toMatch(/Visibility data needs refresh/)
  expect(html).not.toMatch(/A newer integration sync landed after the latest AI Visibility check/)
  expect(html).not.toMatch(/Action queue/)
  expect(html).not.toMatch(/What needs your attention/)
})

test('project search console route renders the Search engines section', async () => {
  const html = await renderApp('/projects/project_citypoint/search-console')
  const page = document.createElement('div')
  page.innerHTML = html
  // Tab names come from aria-labelledby. A detached tree's root is the div,
  // which has no getElementById, so the nodes have to be in the document.
  document.body.appendChild(page)
  onTestFinished(() => page.remove())
  const google = within(page).getByRole('tab', { name: 'Google' })
  const bing = within(page).getByRole('tab', { name: 'Bing' })
  expect(google.tabIndex).toBe(0)
  expect(bing.tabIndex).toBe(-1)
  expect(within(page).getByRole('tabpanel', { name: 'Google' }).id).toBe(google.getAttribute('aria-controls'))

  expect(html).toMatch(/Search engines/)
  expect(html).toMatch(/Search engine workspaces/)
  expect(html).toMatch(/Google Search Console/)
  expect(html).toMatch(/>Google</)
  expect(html).toMatch(/>Bing</)
  expect(html).toMatch(/aria-label="Refresh search data"/)
  expect(html).not.toMatch(/Coverage and performance/)
  expect(html.indexOf('Search engine workspaces')).toBeLessThan(html.indexOf('Google Search Console'))
  expect(html).not.toMatch(/Bing \(OpenAI\)/)
  expect(html).not.toMatch(/Operator snapshot/)
  expect(html).not.toMatch(/Opportunities/)
})

test('fetchServiceStatus reports ok details from a health payload', async () => {
  const realFetch = globalThis.fetch
  const fetchMock = vi.fn(async () =>
    new Response(
      JSON.stringify({
        version: 'phase-1',
        databaseUrlConfigured: true,
        lastHeartbeatAt: '2026-03-09T00:00:00.000Z',
      }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json',
        },
      },
    ))
  globalThis.fetch = fetchMock as unknown as typeof fetch

  onTestFinished(() => {
    globalThis.fetch = realFetch
  })

  const result = await fetchServiceStatus('/worker-health', 'Worker')

  expect(result).toEqual({
    label: 'Worker',
    state: 'ok',
    detail: 'phase-1 · database configured · heartbeat 2026-03-09T00:00:00.000Z',
    version: 'phase-1',
    databaseConfigured: true,
    lastHeartbeatAt: '2026-03-09T00:00:00.000Z',
  })
  expect(fetchMock).toHaveBeenCalledWith('/worker-health', { credentials: 'same-origin' })
})

test('fetchServiceStatus reports transport failures', async () => {
  const realFetch = globalThis.fetch
  globalThis.fetch = (async () => {
    throw new Error('connection refused')
  }) as typeof fetch

  onTestFinished(() => {
    globalThis.fetch = realFetch
  })

  const result = await fetchServiceStatus('/api-health', 'API')

  expect(result).toEqual({
    label: 'API',
    state: 'error',
    detail: 'connection refused',
  })
})

test('fetchServiceStatus respects basePath for public health endpoints', async () => {
  const realFetch = globalThis.fetch
  const originalConfig = window.__CANONRY_CONFIG__
  const fetchMock = vi.fn(async () =>
    new Response(
      JSON.stringify({
        version: 'phase-1',
        databaseUrlConfigured: true,
      }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json',
        },
      },
    ))
  globalThis.fetch = fetchMock as unknown as typeof fetch
  window.__CANONRY_CONFIG__ = { basePath: '/canonry/' }

  onTestFinished(() => {
    globalThis.fetch = realFetch
    if (originalConfig) window.__CANONRY_CONFIG__ = originalConfig
    else delete window.__CANONRY_CONFIG__
  })

  await fetchServiceStatus('/health', 'API')

  expect(fetchMock).toHaveBeenCalledWith('/canonry/health', { credentials: 'same-origin' })
})

test('fetchServiceStatus adds troubleshooting hint for 404 health responses', async () => {
  const realFetch = globalThis.fetch
  const fetchMock = vi.fn(async () =>
    new Response(null, {
      status: 404,
      statusText: 'Not Found',
    }))
  globalThis.fetch = fetchMock as unknown as typeof fetch

  onTestFinished(() => {
    globalThis.fetch = realFetch
  })

  await expect(fetchServiceStatus('/health', 'API')).resolves.toMatchObject({
    label: 'API',
    state: 'error',
    detail: 'API 404: Not Found',
    statusCode: 404,
    hint: expect.stringMatching(/basePath|reverse-proxy|API-prefixed route/i),
  })
})

test('fetchHealthCheck uses the public health endpoint', async () => {
  const realFetch = globalThis.fetch
  const originalConfig = window.__CANONRY_CONFIG__
  const fetchMock = vi.fn(async () =>
    new Response(
      JSON.stringify({ status: 'ok' }),
      {
        status: 200,
        headers: {
          'content-type': 'application/json',
        },
      },
    ))
  globalThis.fetch = fetchMock as unknown as typeof fetch
  window.__CANONRY_CONFIG__ = { basePath: '/canonry/' }

  onTestFinished(() => {
    globalThis.fetch = realFetch
    if (originalConfig) window.__CANONRY_CONFIG__ = originalConfig
    else delete window.__CANONRY_CONFIG__
  })

  await expect(fetchHealthCheck()).resolves.toEqual({ status: 'ok' })
  expect(fetchMock).toHaveBeenCalledWith('/canonry/health', { credentials: 'same-origin' })
})

test('settings route exposes health failure details on the badge tooltip', async () => {
  const html = await renderApp('/settings', {}, (fixture) => {
    fixture.health.apiStatus = {
      label: 'API',
      state: 'error',
      detail: 'API 404: Not Found',
      statusCode: 404,
      hint: 'Health endpoint returned 404. Check basePath configuration.',
    }
    fixture.health.workerStatus = {
      label: 'Worker',
      state: 'error',
      detail: 'Depends on API health check · API 404: Not Found',
      statusCode: 404,
      hint: 'Worker status is inferred from API health in this deployment mode. Check basePath configuration.',
    }
  })

  expect(html).toMatch(/title="API 404: Not Found/)
  expect(html).toMatch(/Check basePath configuration/)
  expect(html).toMatch(/Depends on API health check · API 404: Not Found/)
})


test.each([
  [{ status: 'available' }, { status: 'available' }],
  [{ status: 'unavailable' }, { status: 'unavailable' }],
  [{ status: 'not-supported' }, { status: 'not-supported' }],
  [{ status: 'healthy' }, undefined],
  [null, undefined],
  [undefined, undefined],
])('fetchServiceStatus validates MCP metadata %j', async (mcp, expected) => {
  const realFetch = globalThis.fetch
  onTestFinished(() => { globalThis.fetch = realFetch })
  globalThis.fetch = vi.fn(async () => Response.json({ version: '1', mcp }))
  const result = await fetchServiceStatus('/health', 'API')
  expect(result.state).toBe('ok')
  expect(result.mcp).toEqual(expected)
})
