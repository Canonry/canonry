import { AeroViewProvider } from '../contexts/aero-view-context.js'
import { createRootRouteWithContext, createRoute, lazyRouteComponent, redirect, Outlet } from '@tanstack/react-router'
import type { QueryClient } from '@tanstack/react-query'

import { RootLayout } from '../App.js'
import { ErrorBoundary } from '../components/layout/ErrorBoundary.js'
import { getEmbedConfig, heyClient } from '../api.js'
import { resolveProjectPageTab } from '../embed.js'
import type { ProjectPageTab } from '../pages/ProjectPage.js'
import { projectSections } from './sections.js'
import { PAGE_CHOICES, type PageChoiceName } from '../hooks/use-page-choice.js'
import { RUNS_STALE_MS } from '../queries/query-client.js'
import { getApiV1ProjectsQueryKey, getApiV1ProjectsOptions, getApiV1RunsOptions } from '@canonry/canonry-api-client/react-query'
import { cloudRunTrafficSetupSchema, seoTrendDaysSchema, seoTrendKeywordSchema, seoTrendMetricSchema, type CloudRunTrafficSetup, type SeoTrendDays, type SeoTrendMetric } from '@canonry/canonry-contracts'

// TanStack waits for the matched component's import as part of router.load().
const LazyOverviewPage = lazyRouteComponent(() => import('../pages/OverviewPage.js'), 'OverviewPage')
const LazyProjectsPage = lazyRouteComponent(() => import('../pages/ProjectsPage.js'), 'ProjectsPage')
const LazyOnboardingSetupPage = lazyRouteComponent(() => import('../pages/OnboardingSetupPage.js'), 'OnboardingSetupPage')
const LazyNotFoundPage = lazyRouteComponent(() => import('../pages/NotFoundPage.js'), 'NotFoundPage')
const LazyProjectPage = lazyRouteComponent(() => import('../pages/ProjectPage.js'), 'ProjectPage')
const LazyRunsPage = lazyRouteComponent(() => import('../pages/RunsPage.js'), 'RunsPage')
const LazyHistoryPage = lazyRouteComponent(() => import('../pages/HistoryPage.js'), 'HistoryPage')
const LazySettingsPage = lazyRouteComponent(() => import('../pages/SettingsPage.js'), 'SettingsPage')
const LazyAgentSetupPage = lazyRouteComponent(() => import('../pages/AgentSetupPage.js'), 'AgentSetupPage')
const LazyBacklinksPage = lazyRouteComponent(() => import('../pages/BacklinksPage.js'), 'BacklinksPage')
const LazyTrafficPage = lazyRouteComponent(() => import('../pages/TrafficPage.js'), 'TrafficPage')
const LazyTrafficSourceDetailPage = lazyRouteComponent(() => import('../pages/TrafficSourceDetailPage.js'), 'TrafficSourceDetailPage')
const LazyMeasurementPropertyPage = lazyRouteComponent(() => import('../pages/MeasurementPropertyPage.js'), 'MeasurementPropertyPage')

function projectTab(tab: ProjectPageTab) {
  const Page = () => <LazyProjectPage tab={tab} />
  Page.preload = async () => {
    // A direct embed link can resolve to a different, permitted tab.
    const selected = resolveProjectPageTab(tab, getEmbedConfig())
    await Promise.all([
      LazyProjectPage.preload?.(),
      ...projectSections[selected].map(section => section.preload?.()),
    ])
  }
  return Page
}

export interface RouterContext {
  queryClient: QueryClient
}

type SearchParams = Partial<Record<PageChoiceName, string>> & {
  overviewView?: 'charts' | 'table'
  list?: string
  /** Opens the project's query manager after a navigation, so setup can hand off to it. */
  manageQueries?: boolean
  runId?: string
  /** Exact Agent Readiness onboarding handoff; separate from the global run drawer. */
  siteHealthRunId?: string
  /** Which report the Search engines page opens on. */
  searchEngine?: 'google' | 'bing'
  seoProfileId?: string
  trafficSource?: string
  activitySocialSource?: string
  activityReport?: string
  activityWindow?: string
  activitySource?: string
  activityTargetKey?: string
  connectCloudRun?: CloudRunTrafficSetup
  seoRunId?: string
  seoView?: string
  /** The displayed SEO trend selection, preserved in evidence links. */
  seoTrendDays?: SeoTrendDays
  seoTrendMetric?: SeoTrendMetric
  seoTrendKeyword?: string
  seoDemandKeyword?: string
  seoDemandPage?: number
  /** Journeys tab: view, visitor period in days, selected visitor, list filters and page; agent period in hours. */
  journeyView?: string
  journeyDays?: string
  journeyVisitor?: string
  journeyEngine?: string
  journeyReturned?: string
  journeyOffset?: string
  agentHours?: string
  /** Market rankings drill-in: one region (a top-level group of markets), one market, or both. */
  seoRegion?: string
  seoMarket?: string
  /** Market rankings queries: the Show filter, the order and the search. The view validates the values. */
  seoShow?: string
  seoSort?: string
  seoQ?: string
  /** Ranked searches position band and keyword-gap category deep links from Overview. */
  seoBand?: string
  seoGroup?: 'pages'
  evidenceId?: string
  evidenceTab?: 'sources'
  runView?: 'attention'
  runStatus?: string
  runKind?: string
  runProject?: string
  runWindow?: string
  runQuery?: string
  /** Durable first-run handoff state; an Agent Readiness run remains authoritative when present. */
  onboarding?: 'site-health' | 'first-run' | 'complete'
  /** Onboarding step the operator chose to skip, so the finish step does not claim it. */
  skipped?: 'visibility'
  /** Explicit setup surface, independent of the instance rollout default. */
  experience?: 'legacy' | 'platform'
  /** Optional first-run choice. Omission starts AI Visibility; scan explicitly opts into Agent Readiness. */
  siteScan?: 'skip' | 'scan'
  /** Exact project handed from Agent Readiness into the original visibility wizard. */
  setupProject?: string
  /** The project whose setup tracker `/setup` shows. */
  project?: string
  /** The setup tracker row a link opens. Holds which row is open, never progress. */
  track?: 'agent-readiness' | 'ai-visibility'
  /**
   * Advanced-measurement view state, in the URL so a market is a place you can
   * link, bookmark, and reload. `all` (the default) is omitted rather than
   * written, so the common case leaves a clean URL.
   *   scope=group:<stableKey> | scope=all
   *   class=all | non-brand | branded
   */
  scope?: string
  class?: string
  queryWorkspace?: string
  researchMode?: string
  trackingQueryId?: string
  measurementScope?: string
  measurementScopeKey?: string
  measurementMarketKey?: string
  queryClass?: string
  measurementProvider?: string
  measurementModel?: string
  measurementLocation?: string
  measurementFrom?: string
  measurementTo?: string
  measurementRevision?: string
  measurementRunId?: string
  measurementQueryKey?: string
  measurementAnswer?: string
}

function RootLayoutWithErrorBoundary() {
  return (
    <ErrorBoundary>
      <AeroViewProvider><RootLayout /></AeroViewProvider>
    </ErrorBoundary>
  )
}

export const rootRoute = createRootRouteWithContext<RouterContext>()({
  component: RootLayoutWithErrorBoundary,
  notFoundComponent: LazyNotFoundPage,
  validateSearch: (search: Record<string, unknown>): SearchParams => ({
    overviewView: search.overviewView === 'charts' || search.overviewView === 'table' ? search.overviewView : undefined,
    list: typeof search.list === 'string' && search.list ? search.list : undefined,
    manageQueries: search.manageQueries === true || search.manageQueries === 'true' ? true : undefined,
    runId: typeof search.runId === 'string' ? search.runId : undefined,
    siteHealthRunId: typeof search.siteHealthRunId === 'string' ? search.siteHealthRunId : undefined,
    connectCloudRun: cloudRunTrafficSetupSchema.safeParse(search.connectCloudRun).data,
    searchEngine: search.searchEngine === 'bing' || search.searchEngine === 'google' ? search.searchEngine : undefined,
    seoProfileId: typeof search.seoProfileId === 'string' ? search.seoProfileId : undefined,
    seoRunId: typeof search.seoRunId === 'string' ? search.seoRunId : undefined,
    seoView: typeof search.seoView === 'string' ? search.seoView : undefined,
    seoTrendDays: seoTrendDaysSchema.safeParse(typeof search.seoTrendDays === 'string' ? Number(search.seoTrendDays) : search.seoTrendDays).data,
    seoTrendMetric: seoTrendMetricSchema.safeParse(search.seoTrendMetric).data,
    seoTrendKeyword: seoTrendKeywordSchema.safeParse(search.seoTrendKeyword).data,
    seoDemandKeyword: seoTrendKeywordSchema.safeParse(search.seoDemandKeyword).data,
    seoDemandPage: Number.isSafeInteger(search.seoDemandPage) && Number(search.seoDemandPage) > 0 ? Number(search.seoDemandPage) : undefined,
    seoRegion: typeof search.seoRegion === 'string' && search.seoRegion ? search.seoRegion : undefined,
    seoMarket: typeof search.seoMarket === 'string' && search.seoMarket ? search.seoMarket : undefined,
    seoShow: typeof search.seoShow === 'string' && search.seoShow ? search.seoShow : undefined,
    seoSort: typeof search.seoSort === 'string' && search.seoSort ? search.seoSort : undefined,
    seoQ: typeof search.seoQ === 'string' && search.seoQ ? search.seoQ : undefined,
    seoGroup: search.seoGroup === 'pages' ? 'pages' : undefined,
    seoBand: typeof search.seoBand === 'string' && search.seoBand ? search.seoBand : undefined,
    evidenceId: typeof search.evidenceId === 'string' ? search.evidenceId : undefined,
    evidenceTab: typeof search.evidenceId === 'string' && search.evidenceTab === 'sources' ? 'sources' : undefined,
    runView: search.runView === 'attention' ? 'attention' : undefined,
    runStatus: typeof search.runStatus === 'string' ? search.runStatus : undefined,
    runKind: typeof search.runKind === 'string' ? search.runKind : undefined,
    runProject: typeof search.runProject === 'string' ? search.runProject : undefined,
    runWindow: typeof search.runWindow === 'string' ? search.runWindow : undefined,
    runQuery: typeof search.runQuery === 'string' ? search.runQuery : undefined,
    onboarding: search.onboarding === 'site-health' || search.onboarding === 'first-run' || search.onboarding === 'complete'
      ? search.onboarding
      : undefined,
    experience: search.experience === 'legacy' || search.experience === 'platform'
      ? search.experience
      : undefined,
    siteScan: search.siteScan === 'skip' || search.siteScan === 'scan' ? search.siteScan : undefined,
    skipped: search.skipped === 'visibility' ? 'visibility' : undefined,
    setupProject: typeof search.setupProject === 'string' ? search.setupProject : undefined,
    project: typeof search.project === 'string' && search.project ? search.project : undefined,
    track: search.track === 'agent-readiness' || search.track === 'ai-visibility' ? search.track : undefined,
    scope: typeof search.scope === 'string' ? search.scope : undefined,
    class: typeof search.class === 'string' ? search.class : undefined,
    ...Object.fromEntries([
      'queryWorkspace', 'researchMode', 'trackingQueryId', 'measurementScope', 'measurementScopeKey', 'measurementMarketKey', 'queryClass',
      'measurementLocation', 'measurementFrom', 'measurementTo',
      'measurementRevision', 'measurementRunId', 'measurementQueryKey', 'measurementAnswer',
      'journeyView', 'journeyDays', 'journeyVisitor', 'journeyEngine', 'journeyReturned', 'journeyOffset', 'agentHours',
      'trafficSource', 'activitySocialSource', 'activityReport', 'activityWindow', 'activitySource', 'activityTargetKey',
      ...PAGE_CHOICES,
    ].map(key => [key, typeof search[key] === 'string' && search[key] ? search[key] : undefined])),
  }),
})

export const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  component: LazyOverviewPage,
  beforeLoad: async ({ context }) => {
    let projects = context.queryClient.getQueryData(
      getApiV1ProjectsQueryKey({ client: heyClient }),
    ) as unknown[] | undefined

    // A blank cache is not an empty installation. On a cold direct visit,
    // resolve the canonical list once before choosing first-run setup. A
    // network/auth failure deliberately stays on the portfolio route, whose
    // error shell offers retry instead of pretending there are no projects.
    if (projects === undefined) {
      // Both destinations use this metadata. Start the shell's read alongside
      // the list, and let its observer share the request and handle errors.
      void context.queryClient.prefetchQuery({
        ...getApiV1RunsOptions({ client: heyClient, query: { kind: 'answer-visibility' } }),
        staleTime: RUNS_STALE_MS,
      })
      try {
        projects = await context.queryClient.ensureQueryData(
          getApiV1ProjectsOptions({ client: heyClient }),
        )
      } catch {
        return
      }
    }

    if (projects.length === 0) {
      throw redirect({ to: '/setup' })
    }
  },
})

export const projectsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects',
  component: LazyProjectsPage,
  beforeLoad: () => {
    throw redirect({ to: '/', search: { overviewView: 'table' }, replace: true })
  },
})

// Project URLs key off the human-readable project name (a kebab-case slug),
// not the opaque UUID — `/projects/acme-co/activity` instead of
// `/projects/<uuid>/activity`. The API already resolves projects by name, so
// the name is the canonical identifier across the whole surface.
const PROJECT_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// Layout route for project tabs — renders Outlet to pass through to sub-routes
export const projectLayoutRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/projects/$projectName',
  component: () => <Outlet />,
  // Legacy compatibility: project URLs used to carry the UUID. When an old
  // UUID-shaped segment arrives (e.g. a stale bookmark), resolve it to the
  // current name and redirect to the clean URL, preserving the tab sub-path.
  // Name-shaped segments skip the lookup entirely — zero overhead on the
  // common path.
  beforeLoad: async ({ context, params, location }) => {
    const segment = params.projectName
    if (!PROJECT_UUID_RE.test(segment)) return
    // Read the already-loaded projects list synchronously (the sidebar /
    // overview populate it); only fetch if it's genuinely absent.
    let projects = context.queryClient.getQueryData(
      getApiV1ProjectsQueryKey({ client: heyClient }),
    ) as Array<{ id: string; name: string }> | undefined
    if (!projects) {
      try {
        projects = await context.queryClient.ensureQueryData(getApiV1ProjectsOptions({ client: heyClient }))
      } catch {
        // Best-effort: if the list can't be resolved (auth/network), don't
        // block navigation — ProjectPage resolves the id itself or shows
        // its not-found state.
        return
      }
    }
    const match = projects.find((p) => p.id === segment)
    if (!match) return
    throw redirect({
      to: location.pathname.replace(
        `/projects/${segment}`,
        `/projects/${encodeURIComponent(match.name)}`,
      ),
      replace: true,
    })
  },
})

export const projectOverviewRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/',
  component: projectTab('overview'),
})

export const projectPortfolioRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/portfolio',
  component: projectTab('portfolio'),
})

export const projectSearchConsoleRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/search-console',
  component: projectTab('search-console'),
})

export const projectOpportunitiesRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/opportunities',
  component: projectTab('opportunities'),
})

export const projectSeoDataRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/seo-data',
  component: projectTab('seo-data'),
})

export const projectJourneysRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/journeys',
  component: projectTab('journeys'),
})

export const projectConversionsRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/conversions',
  component: projectTab('conversions'),
})

export const projectLocalRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/local',
  component: projectTab('local'),
})

export const projectDiscoveryRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/discovery',
  component: projectTab('discovery'),
})

export const projectQueriesRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/queries',
  component: projectTab('queries'),
})

/** The embedded client's Queries tab. Present only when the embed grants query editing. */
export const projectClientQueriesRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/client-queries',
  component: projectTab('client-queries'),
})

// One Property has its own page rather than an inline row expansion: it is a
// destination an operator links to and comes back to, and the row cannot hold
// the class comparison, the per-engine split, and paged evidence at once.
export const projectMeasurementPropertyRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/properties/$targetKey',
  component: LazyMeasurementPropertyPage,
})

export const projectReportRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/report',
  beforeLoad: ({ params }) => {
    throw redirect({ to: '/projects/$projectName', params, replace: true })
  },
})

export const projectActivityRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/activity',
  component: projectTab('activity'),
  beforeLoad: ({ params, search }) => {
    if (getEmbedConfig()) return
    const report = (search as { activityReport?: string; list?: string }).activityReport
    const list = (search as { list?: string }).list
    if (report === 'bots' || report === 'crawlers' || list === 'requests') {
      throw redirect({ to: '/projects/$projectName/traffic', params, replace: true })
    }
  },
})

export const projectTrafficRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/traffic',
  component: projectTab('traffic'),
})

export const projectCompetitorsRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/competitors',
  component: projectTab('competitors'),
})

export const projectBacklinksRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/backlinks',
  component: projectTab('backlinks'),
})

export const projectAgentReadinessRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/agent-readiness',
  component: projectTab('agent-readiness'),
})

// Agent Readiness answered at `/technical-aeo` before it was renamed. Bookmarks,
// shared links and an embed's remembered tab still land here, so forward them
// with their search (scan, run and onboarding selection) and hash intact, and
// replace the entry so Back never returns to the retired address.
export const projectTechnicalAeoRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/technical-aeo',
  beforeLoad: ({ params, location }) => {
    throw redirect({
      to: '/projects/$projectName/agent-readiness',
      params,
      search: location.search,
      hash: location.hash,
      replace: true,
    })
  },
})

export const projectHistoryRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/history',
  component: projectTab('history'),
})

export const projectSettingsRoute = createRoute({
  getParentRoute: () => projectLayoutRoute,
  path: '/settings',
  component: projectTab('settings'),
})

export const runsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/runs',
  component: LazyRunsPage,
})

export const historyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/history',
  component: LazyHistoryPage,
  beforeLoad: () => {
    throw redirect({ to: '/settings', hash: 'changes', replace: true })
  },
})

export const settingsRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/settings',
  component: LazySettingsPage,
  beforeLoad: ({ context }) => {
    void context // unused but available
  },
})

export const setupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/setup',
  component: LazyOnboardingSetupPage,
})

export const agentSetupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/agent-setup',
  component: LazyAgentSetupPage,
  beforeLoad: () => {
    throw redirect({ to: '/settings', hash: 'agents', replace: true })
  },
})

export const backlinksRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/backlinks',
  component: LazyBacklinksPage,
  beforeLoad: async ({ context }) => {
    if (getEmbedConfig()) return
    const projects = await context.queryClient.ensureQueryData(getApiV1ProjectsOptions({ client: heyClient })).catch(() => null)
    const first = projects?.[0]?.name
    if (first) throw redirect({ to: '/projects/$projectName/backlinks', params: { projectName: first }, replace: true })
  },
})

export const trafficRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/traffic',
  component: LazyTrafficPage,
})

export const trafficSourceDetailRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/traffic/$projectName/$sourceId',
  component: LazyTrafficSourceDetailPage,
})

export const routeTree = rootRoute.addChildren([
  indexRoute,
  projectsRoute,
  projectLayoutRoute.addChildren([
    projectOverviewRoute,
    projectPortfolioRoute,
    projectSearchConsoleRoute,
    projectOpportunitiesRoute,
    projectSeoDataRoute,
    projectJourneysRoute,
    projectConversionsRoute,
    projectLocalRoute,
    projectDiscoveryRoute,
    projectQueriesRoute,
    projectClientQueriesRoute,
    projectMeasurementPropertyRoute,
    projectReportRoute,
    projectActivityRoute,
    projectTrafficRoute,
    projectCompetitorsRoute,
    projectBacklinksRoute,
    projectAgentReadinessRoute,
    projectTechnicalAeoRoute,
    projectHistoryRoute,
    projectSettingsRoute,
  ]),
  runsRoute,
  historyRoute,
  settingsRoute,
  setupRoute,
  agentSetupRoute,
  backlinksRoute,
  trafficRoute,
  trafficSourceDetailRoute,
])
