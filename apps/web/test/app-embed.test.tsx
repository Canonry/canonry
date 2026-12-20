import { test, expect, beforeAll, afterEach } from 'vitest'
import { within } from '@testing-library/react'

import { renderToStaticMarkup } from 'react-dom/server'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { RouterProvider } from '@tanstack/react-router'
import type { VisibilityReportResponse } from '@canonry/canonry-contracts'
import { CANONRY_COMMUNITY_LINKS, visibilityReportResponseSchema } from '@canonry/canonry-contracts'

import { createDashboardFixture } from '../src/mock-data.js'
import { createAppRouter } from '../src/router/router.js'
import { DashboardProvider } from '../src/contexts/dashboard-context.js'
import { preloadAllLazyRoutes } from '../src/router/routes.js'
import { parseVisibilitySelection, visibilityReportFirstPageQuery } from '../src/lib/measurement-view-url.js'
import type { VisibilitySelectionState } from '../src/lib/measurement-view-url.js'
import {
  getApiV1ProjectsByNameMeasurementPlanQueryKey,
  getApiV1ProjectsByNameVisibilityReportQueryKey,
  getApiV1ProjectsQueryKey,
} from '@canonry/canonry-api-client/react-query'
import { heyClient } from '../src/api.js'

type EmbedBlock = { enabled: boolean; views?: string[]; projectTabs?: string[]; theme?: Record<string, string>; queries?: { limit: number } }
type DashboardBlock = { showResourceLinks?: boolean; managedInstance?: boolean; whatsNewOnly?: boolean; showUpdateNotification?: boolean; showAgentBar?: boolean }

beforeAll(async () => {
  await preloadAllLazyRoutes()
})

// The web suite runs in jsdom, so `window` (with `history`) already exists and
// TanStack Router needs it intact. Only mutate the injected config block —
// never replace or delete `window` itself.
afterEach(() => {
  delete window.__CANONRY_CONFIG__
})

async function renderAt(
  pathname: string,
  embed?: EmbedBlock,
  dashboard?: DashboardBlock,
  withUpdateNotification = false,
  seedProjectList = false,
): Promise<string> {
  if (embed || dashboard) {
    window.__CANONRY_CONFIG__ = {
      ...(embed ? { embed } : {}),
      ...(dashboard ? { dashboard } : {}),
    }
  } else {
    delete window.__CANONRY_CONFIG__
  }

  const fixture = createDashboardFixture({})
  if (withUpdateNotification) {
    fixture.health.apiStatus.updateAvailable = {
      current: '4.139.0',
      latest: '4.139.1',
      url: 'https://www.npmjs.com/package/@canonry/canonry',
      upgradeCommand: 'npm install -g @canonry/canonry',
    }
  }
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const url = new URL(pathname, 'http://localhost')
  const selection = parseVisibilitySelection(Object.fromEntries(url.searchParams.entries()))
  // One synchronous render pass, so no query settles. Embed hides the advanced
  // setup reads; seed its shared, read-only visibility report rather than the
  // retired dashboard composites so assertions exercise actual overview content.
  for (const entry of fixture.dashboard.projects) {
    queryClient.setQueryData(
      getApiV1ProjectsByNameMeasurementPlanQueryKey({ client: heyClient, path: { name: entry.project.name } }),
      { active: null },
    )
    queryClient.setQueryData(
      getApiV1ProjectsByNameVisibilityReportQueryKey(visibilityReportQuery(entry.project.name, selection)),
      visibilityReportResponse(selection),
    )
  }
  // Pages that read the project list directly mount their content once it resolves.
  if (seedProjectList) {
    queryClient.setQueryData(getApiV1ProjectsQueryKey({ client: heyClient }), fixture.dashboard.projects.map(entry => entry.project))
  }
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

function parseHtml(html: string): Document {
  return new DOMParser().parseFromString(html, 'text/html')
}

function detailsForTitle(doc: Document, title: string): HTMLDetailsElement | null {
  return [...doc.querySelectorAll<HTMLDetailsElement>('details.overview-disclosure')]
    .find((details) => details.querySelector('.overview-disclosure-title')?.textContent === title) ?? null
}

/** An AI Visibility card, which is always on screen rather than a disclosure. */
function cardForTitle(doc: Document, title: string): HTMLElement | null {
  return [...doc.querySelectorAll<HTMLElement>('section.overview-brief')]
    .find(card => card.querySelector('.av-card-title')?.textContent === title) ?? null
}

function visibilityReportQuery(projectName: string, selection: VisibilitySelectionState) {
  return { client: heyClient, path: { name: projectName }, query: visibilityReportFirstPageQuery(selection) }
}

function visibilityReportResponse(selection: VisibilitySelectionState): VisibilityReportResponse {
  const scopeKind = selection.measurementScope
  const scopeId = scopeKind === 'project' ? 'project' : selection.measurementScopeKey ?? `${scopeKind}-synthetic`
  const scopeLabel = scopeKind === 'project' ? 'Whole site' : 'North'
  const rate = { numerator: 1, denominator: 1, rate: 1 }
  const classes = selection.queryClass === 'all'
    ? ['branded', 'non-brand', 'unknown'] as const
    : [selection.queryClass]

  return visibilityReportResponseSchema.parse({
    selection: {
      mode: 'simple',
      queryClass: selection.queryClass,
      scope: { id: scopeId, label: scopeLabel, kind: scopeKind, targetCount: 1 },
      provider: null,
      model: null,
      location: { kind: 'all' },
      time: { from: null, to: null },
      revision: null,
      run: { id: 'run-embed-synthetic', explicit: false },
      provenance: { kind: 'frozen-simple', definitionRevision: null },
      measurement: {
        state: 'measured',
        activeRevision: null,
        measuredRevision: null,
        awaitingSweep: false,
        pendingAssignmentCount: 0,
        completedAt: '2026-09-04T12:05:00.000Z',
      },
      availability: { state: 'available' },
    },
    scopeOptions: [{ id: scopeId, label: scopeLabel, kind: scopeKind, targetCount: 1 }],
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
        runId: 'run-embed-synthetic',
        createdAt: '2026-09-04T12:05:00.000Z',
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
          queryKey: 'embed-query',
          queryId: 'query-embed',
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
      breakdown: {
        properties: [{ id: 'citypoint', label: 'Citypoint Dental NYC', queryCount: 1, mentionCoverage: rate, citationCoverage: rate }],
        groups: [],
      },
    })),
  })
}

test('without embed config the full application chrome renders', async () => {
  const html = await renderAt('/')
  expect(html).toContain('class="sidebar"')
  expect(html).toContain('class="footer-links"')
  expect(html).toContain('aria-label="GitHub"')
  expect(html).toContain('class="topbar"')
  expect(html).toContain('class="footer"')
  expect(html).toContain('Open navigation')
  expect(html).not.toContain('app-shell-embed')
})

test('the standalone dashboard links to the official community channels in its footer', async () => {
  const page = document.createElement('div')
  page.innerHTML = await renderAt('/')
  const community = within(page).getByRole('navigation', { name: 'Canonry community' })
  expect(within(community).getAllByRole('link')).toHaveLength(3)
  for (const [name, href] of [
    ['Discord', CANONRY_COMMUNITY_LINKS.discord],
    ['X', CANONRY_COMMUNITY_LINKS.x],
    ['YouTube', CANONRY_COMMUNITY_LINKS.youtube],
  ] as const) {
    const link = within(community).getByRole('link', { name })
    expect(link.getAttribute('href')).toBe(href)
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
    expect(link.getAttribute('title')).toBe(name)
    expect(link.textContent).toBe('')
    expect(link.querySelector('svg[aria-hidden="true"] path')).toBeTruthy()
  }
})

test('a managed dashboard can show product resources without community links', async () => {
  const page = document.createElement('div')
  page.innerHTML = await renderAt('/', undefined, { showResourceLinks: true, managedInstance: true })
  expect(within(page).getByRole('link', { name: 'GitHub' })).toBeTruthy()
  expect(within(page).queryByRole('navigation', { name: 'Canonry community' })).toBeNull()
})

test('dashboard resource-link opt-out removes the sidebar and footer icon clusters', async () => {
  const html = await renderAt('/', undefined, { showResourceLinks: false, managedInstance: false })
  expect(html).toContain('class="sidebar"')
  expect(html).not.toContain('class="footer"')
  expect(html).not.toContain('class="footer-links"')
  expect(html).not.toContain('aria-label="Canonry community"')
  expect(html).not.toContain('aria-label="GitHub"')
})

test.each([
  { managedInstance: true },
  { managedInstance: true, whatsNewOnly: false },
  { whatsNewOnly: true },
])('customer-facing release mode hides version labels and the available-update prompt (%j)', async (dashboard) => {
  const html = await renderAt('/', undefined, dashboard, true)
  expect(html).not.toContain('New version v4.139.1 available')
  expect(html).not.toContain('class="brand-version"')
})

test('dashboard update-notification opt-out removes the version badge without disabling the static version', async () => {
  const visible = await renderAt('/', undefined, undefined, true)
  const hidden = await renderAt('/', undefined, { showUpdateNotification: false }, true)

  expect(visible).toContain('New version v4.139.1 available')
  expect(visible).toContain('brand-update-bubble')
  expect(hidden).not.toContain('New version v4.139.1 available')
  expect(hidden).not.toContain('brand-update-bubble')
  expect(hidden).toContain('vphase-1')
})

test('embed mode renders chromeless: no nav / topbar / footer / toaster, only the view', async () => {
  const html = await renderAt('/projects/project_citypoint', { enabled: true })
  expect(html).toContain('app-shell-embed')
  // The requested view still renders through the <Outlet/>.
  expect(html).toContain('Citypoint Dental NYC')
  // All application chrome is suppressed (the embed branch returns before the
  // shell that mounts the nav, topbar, footer, drawers, Toaster and AeroBar).
  expect(html).not.toContain('class="sidebar"')
  expect(html).not.toContain('class="topbar"')
  expect(html).not.toContain('class="footer"')
  expect(html).not.toContain('id="mobile-nav"')
  expect(html).not.toContain('aria-label="Canonry community"')
})

test('embed view allowlist blocks a non-allowlisted route (settings is not reachable)', async () => {
  const html = await renderAt('/settings', { enabled: true, views: ['overview'] })
  expect(html).toContain('embed-view-unavailable')
  expect(html).toContain('This view is not available')
  // Still chromeless, and the settings surface is not rendered.
  expect(html).not.toContain('class="sidebar"')
})

test('embed view allowlist permits an allowlisted route', async () => {
  const html = await renderAt('/projects/project_citypoint', { enabled: true, views: ['project'] })
  expect(html).toContain('app-shell-embed')
  expect(html).toContain('Citypoint Dental NYC')
  expect(html).not.toContain('embed-view-unavailable')
})

test.each([[['report']], [['report', 'overview']], [['agent-readiness', 'report']], [['technical-aeo', 'report']]])(
  'a legacy Report embed shows a retirement message without rendering another project tab: %j',
  async (projectTabs) => {
    const html = await renderAt('/projects/project_citypoint/report', { enabled: true, projectTabs })
    expect(html).toContain('This embed uses the retired Report tab.')
    expect(html).toContain('Update its allowed tabs to show AI Visibility.')
    expect(html).not.toContain('Citypoint Dental NYC')
    expect(html).not.toContain('project-subnav')
  },
)

test('embed theme applies allowlisted CSS custom properties to the shell', async () => {
  const html = await renderAt('/projects/project_citypoint', {
    enabled: true,
    theme: { bg: '#00aaff' },
  })
  expect(html).toContain('--canonry-embed-bg:#00aaff')
})

// White-label de-leak: the read-only embed render hides every write/operator
// control that would 403 on click against the read-only project-scoped key,
// while keeping every read-only view. Not a security boundary (the API key
// scope is) — purely UI cleanliness. See isEmbed() in src/api.ts.
test('the embed shows AI Visibility evidence without the operator sweep action', async () => {
  const embed = await renderAt('/projects/project_citypoint', { enabled: true })
  const operator = await renderAt('/projects/project_citypoint')

  const operatorPage = document.createElement('div')
  const embedPage = document.createElement('div')
  operatorPage.innerHTML = operator
  embedPage.innerHTML = embed
  const checks = within(operatorPage).getByRole('group', { name: 'AI Visibility checks' })
  expect(within(checks).getByRole('button', { name: 'AI Visibility check running…' })).toBeTruthy()
  expect(within(embedPage).queryByRole('group', { name: 'AI Visibility checks' })).toBeNull()
  expect(within(embedPage).queryByRole('button', { name: /AI Visibility check/ })).toBeNull()

  // A read-only report still renders in the embed, proving we hid controls,
  // not content.
  expect(embed).toContain('Citypoint Dental NYC')
  expect(embed).toContain('AI answers over time')
  // The trend chart is the embed's first card too: no Visibility card above it.
  expect(embed).not.toContain('id="overview-brief-title"')
  expect(embedPage.querySelector('.av-card-title')?.textContent).toBe('AI answers over time')
  expect(embed).toContain('Query evidence')
  expect(embed).toContain('Mention share')
})

// Agent Readiness's embed tab key was `technical-aeo`. A host that still sends
// it keeps the tab, under its new name and route, and the retired route opens it.
test('an embed that still lists technical-aeo shows and opens the Agent Readiness tab', async () => {
  const tabs = (html: string) => [...parseHtml(html).querySelectorAll('[data-project-tab]')]
    .map(tab => `${tab.getAttribute('data-project-tab')}:${tab.textContent}`)
  const links = (html: string) => [...parseHtml(html).querySelectorAll('nav[aria-label="Project sections"] a')]
    .map(link => `${link.textContent}:${link.getAttribute('href')?.split('?')[0]}`)
  const embed = { enabled: true, projectTabs: ['overview', 'technical-aeo'] }

  const overview = await renderAt('/projects/project_citypoint', embed)
  expect(tabs(overview)).toEqual(['overview:AI Visibility', 'agent-readiness:Agent Readiness', 'more:More'])
  expect(links(overview)).toEqual([
    'AI Visibility:/projects/Citypoint%20Dental%20NYC',
    'Agent Readiness:/projects/Citypoint%20Dental%20NYC/agent-readiness',
  ])

  const retiredRoute = await renderAt('/projects/project_citypoint/technical-aeo', embed)
  expect(parseHtml(retiredRoute).querySelector('.project-subnav-current')?.textContent).toBe('Agent Readiness')
  expect(retiredRoute).not.toContain('embed-view-unavailable')
})

test('the client Queries tab appears only when the embed grants query editing', async () => {
  const subnavHrefs = (html: string) => [...parseHtml(html).querySelectorAll('[data-project-tab]')]
    .map(link => `${link.getAttribute('data-project-tab')}:${link.textContent}`)

  const granted = await renderAt('/projects/project_citypoint', { enabled: true, projectTabs: ['overview'], queries: { limit: 10 } })
  expect(subnavHrefs(granted)).toContain('client-queries:Queries')

  const notGranted = await renderAt('/projects/project_citypoint', { enabled: true, projectTabs: ['overview'] })
  expect(subnavHrefs(notGranted).some(item => item.startsWith('client-queries:'))).toBe(false)

  // An allowlist alone cannot turn editing on.
  const listedOnly = await renderAt('/projects/project_citypoint', { enabled: true, projectTabs: ['overview', 'client-queries'] })
  expect(subnavHrefs(listedOnly).some(item => item.startsWith('client-queries:'))).toBe(false)

  const operator = await renderAt('/projects/project_citypoint')
  expect(subnavHrefs(operator).some(item => item.startsWith('client-queries:'))).toBe(false)
})

test('the client Queries route renders the client query list only under the grant', async () => {
  const granted = await renderAt('/projects/project_citypoint/client-queries', { enabled: true, queries: { limit: 10 } })
  expect(granted).toContain('Loading your queries…')

  // Without the grant the route falls back to the first visible tab, like any hidden tab.
  const fallback = await renderAt('/projects/project_citypoint/client-queries', { enabled: true })
  expect(fallback).not.toContain('Loading your queries…')
  expect(fallback).toContain('AI answers over time')
})

test('the embedded project list names only the columns it shows, with no query class', async () => {
  const heading = (page: HTMLElement) => page.querySelector('.overview-project-heading h2')?.textContent
  const help = (page: HTMLElement) => page.querySelector('.overview-project-heading .info-tooltip-trigger')?.getAttribute('aria-label') ?? ''
  const app = document.createElement('div')
  app.innerHTML = await renderAt('/')
  // The app's list shows non-brand rates, so it names that class.
  expect(heading(app)).toBe('Projects · Non-brand queries')
  expect(help(app)).toContain('Mentioned and cited rates use non-brand queries.')

  const embed = document.createElement('div')
  embed.innerHTML = await renderAt('/', { enabled: true })
  expect(within(embed).getByText('Last run')).toBeTruthy()
  expect(heading(embed)).toBe('Projects')
  expect(help(embed)).toBe('Latest check for each project. Last run shows the status of the newest run, which can be newer than the latest check. With no run in the last 30 days, it shows the latest check\'s date, or Not checked yet. Competitors cited is how often answers cite a tracked competitor\'s site, across all queries. A dash means not checked yet. Expand a row for its query changes.')
})

test('embed hides the overview competitor and query managers', async () => {
  const embed = await renderAt('/projects/project_citypoint', { enabled: true })
  const operator = await renderAt('/projects/project_citypoint')

  // Operator sees the overview write affordances. Identity editing now lives
  // in project Settings instead of the overview header.
  expect(operator).toContain('Manage competitors')
  expect(operator).toContain('Manage queries')
  expect(operator).not.toContain('+ add domain')
  expect(operator).not.toContain('Also known as')
  // The write affordances do not render in the embed.
  expect(embed).not.toContain('Manage competitors')
  expect(embed).not.toContain('Manage queries')

  // Project tags moved to a read-only Settings row, so neither the operator
  // chrome nor the embed header renders a tag row. The embed subtitle still
  // shows the locale, so no information is lost.
  const embedDoc = parseHtml(embed)
  const operatorDoc = parseHtml(operator)
  expect(operatorDoc.querySelector('.tag-row')).toBeNull()
  expect(embedDoc.querySelector('.page-header .tag-row')).toBeNull()
})

test('embed shows the query evidence and By engine cards and omits past sweeps and topics', async () => {
  const embedDoc = parseHtml(await renderAt('/projects/project_citypoint', { enabled: true, views: ['project'] }))
  const operatorDoc = parseHtml(await renderAt('/projects/project_citypoint'))

  expect(detailsForTitle(operatorDoc, 'Query evidence')?.hasAttribute('open')).toBe(true)
  expect(operatorDoc.querySelector('section[aria-label="By engine"], table[aria-label^="By engine,"]')).not.toBeNull()
  expect(cardForTitle(operatorDoc, 'By topic')).not.toBeNull()
  expect(cardForTitle(operatorDoc, 'Past checks')).not.toBeNull()

  expect(detailsForTitle(embedDoc, 'Query evidence')?.hasAttribute('open')).toBe(true)
  expect(embedDoc.querySelector('section[aria-label="By engine"], table[aria-label^="By engine,"]')).not.toBeNull()
  // Topics are an operator surface: an embed shows no topic UI.
  expect(cardForTitle(embedDoc, 'By topic')).toBeNull()
  expect(cardForTitle(embedDoc, 'Past checks')).toBeNull()
})

// A default embed config (enabled, no `views` allowlist) makes every top-level
// route reachable inside the iframe — `embedViewIdForPath` maps them but the
// unset allowlist permits them all. These admin pages (/runs, /traffic,
// /backlinks) must therefore hide their own operator write controls too, not
// just the project-tab buttons. Same rule: hide the mutating control, keep the
// read-only view.
test('embed hides the operator write controls on the top-level admin pages (default config, no views allowlist)', async () => {
  // /runs — "Run all projects" triggers a sweep across every project.
  const runsEmbed = await renderAt('/runs', { enabled: true })
  const runsOperator = await renderAt('/runs')
  expect(runsOperator).toContain('Run all projects')
  expect(runsEmbed).not.toContain('Run all projects')
  expect(runsEmbed).toContain('Runs') // the read-only page still renders

  // /traffic — "Connect a source" opens the write drawer. The source panel
  // that holds it mounts once the project list resolves.
  const trafficEmbed = await renderAt('/traffic', { enabled: true }, undefined, false, true)
  const trafficOperator = await renderAt('/traffic', undefined, undefined, false, true)
  expect(trafficOperator).toContain('Connect a source')
  expect(trafficEmbed).not.toContain('Connect a source')
  expect(trafficEmbed).toContain('Traffic sources') // the read-only page still renders

  // /backlinks — "Run sync" downloads + queries a Common Crawl release.
  const backlinksEmbed = await renderAt('/backlinks', { enabled: true })
  const backlinksOperator = await renderAt('/backlinks')
  expect(backlinksOperator).toContain('Run sync')
  expect(backlinksEmbed).not.toContain('Run sync')
  expect(backlinksEmbed).toContain('Backlink data') // the read-only page still renders
})
