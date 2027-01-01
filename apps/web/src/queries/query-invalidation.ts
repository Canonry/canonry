import type { Query, QueryClient } from '@tanstack/react-query'
import type { ApiProject, ApiRun } from '../api.js'

/**
 * Generated TanStack keys are flat (`[{ _id: 'getApiV1...' }]`), so cache
 * ownership is expressed by operation-id domains rather than array prefixes.
 * Keep the mapping centralized: mutations should choose the domain whose
 * response owns the changed field.
 */
export const PROJECT_QUERY_DOMAINS = {
  project: 'getApiV1ProjectsByName',
  setup: 'getApiV1ProjectsByNameSetup',
  google: 'getApiV1ProjectsByNameGoogle',
  gsc: 'getApiV1ProjectsByNameGoogleGsc',
  bing: 'getApiV1ProjectsByNameBing',
  ga: 'getApiV1ProjectsByNameGa',
  webAnalytics: 'getApiV1ProjectsByNameWebAnalytics',
  gbp: 'getApiV1ProjectsByNameGbp',
  ads: 'getApiV1ProjectsByNameAds',
  googleAds: 'getApiV1ProjectsByNameGoogleAds',
  gtm: 'getApiV1ProjectsByNameGtm',
  conversionTracking: 'getApiV1ProjectsByNameConversionTracking',
  traffic: 'getApiV1ProjectsByNameTraffic',
  discovery: 'getApiV1ProjectsByNameDiscover',
  researchRuns: 'getApiV1ProjectsByNameResearchRuns',
  visibilityReport: 'getApiV1ProjectsByNameVisibilityReport',
  queryTracking: 'getApiV1ProjectsByNameQueryTracking',
  /** Agent Readiness reads (the canonical `/agent-readiness` operations). */
  technicalAeo: 'getApiV1ProjectsByNameAgentReadiness',
  seo: 'getApiV1ProjectsByNameSeo',
  trends: 'getApiV1ProjectsByNameTrends',
  /** The site vs Google vs Bing sitemap comparison: changes with either sync and with an Agent Readiness audit scan. */
  sitemaps: 'getApiV1ProjectsByNameSitemaps',
  runs: 'getApiV1ProjectsByNameRuns',
  runAdmission: 'getApiV1ProjectsByNameRunAdmission',
  runPreview: 'getApiV1ProjectsByNameRunPreview',
} as const

export type ProjectQueryDomain = keyof typeof PROJECT_QUERY_DOMAINS

export function invalidateProjectQueryDomain(
  queryClient: Pick<QueryClient, 'invalidateQueries'>,
  domain: ProjectQueryDomain,
  selection?: { projectName: string; profileId?: string },
): Promise<void> {
  const prefix = PROJECT_QUERY_DOMAINS[domain]
  return queryClient.invalidateQueries({
    predicate: (query) => {
      const head = query.queryKey[0] as SdkQueryKey | undefined
      // `'project'` (`getApiV1ProjectsByName`) is a prefix of every project
      // sub-endpoint (`getApiV1ProjectsByNameGsc...`, `...Runs`, etc.), so it
      // must match the project root read exactly rather than wiping all tabs.
      if (typeof head?._id !== 'string') return false
      // A Google sign-in ends in its own window, so no write here says that the status has a new source.
      if (domain === 'google' && head._id === 'getApiV1Status') return true
      // Google Ads has independent credentials and live discovery reads.
      if (domain === 'google' && head._id.startsWith(PROJECT_QUERY_DOMAINS.googleAds)) return false
      const matchesDomain = domain === 'project' ? head._id === prefix : head._id.startsWith(prefix)
      return matchesDomain
        && (!selection || (head?.path?.name === selection.projectName
          && (selection.profileId === undefined || head.query?.profileId === selection.profileId)))
    },
  })
}

/** Query publication changes live assignments and the measurement revision. */
export function invalidateQueryTrackingPublication(
  queryClient: Pick<QueryClient, 'invalidateQueries'>,
  projectName: string,
): Promise<void> {
  return queryClient.invalidateQueries({
    predicate: query => {
      const head = query.queryKey[0] as { _id?: string; path?: { name?: string } } | undefined
      if (head?.path?.name !== projectName || typeof head._id !== 'string') return false
      return head._id.startsWith('getApiV1ProjectsByNameMeasurement')
        || head._id === PROJECT_QUERY_DOMAINS.queryTracking
        || head._id === PROJECT_QUERY_DOMAINS.visibilityReport
        || head._id === 'getApiV1ProjectsByNameQueries'
        || head._id === 'getApiV1ProjectsByName'
    },
  })
}


interface SdkQueryKey {
  _id?: string
  path?: { name?: string }
  query?: { profileId?: string }
}

/**
 * Aero's own reads (`/agent/...`). Their generated ids share the
 * `getApiV1ProjectsByNameAgent` prefix with Agent Readiness
 * (`getApiV1ProjectsByNameAgentReadiness…`), whose scans an Aero write never changes.
 */
function isAeroQueryId(id: string | undefined): boolean {
  return id !== undefined
    && id.startsWith('getApiV1ProjectsByNameAgent')
    && !id.startsWith(PROJECT_QUERY_DOMAINS.technicalAeo)
}

const GLOBAL_PROJECT_READS = new Set([
  'getApiV1Projects', 'getApiV1Runs', 'getApiV1History', 'getApiV1NotificationsEvents', 'getApiV1Status',
])

/** Successful SDK writes refresh both generated queries and composite views. */
export function refreshQueriesAfterWrite(queryClient: QueryClient, request: Request, body: unknown): void {
  if (!['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method)) return
  const pathname = new URL(request.url).pathname
  const apiPath = pathname.match(/\/api\/v1\/(.*)$/)?.[1]
  if (!apiPath || /^(?:telemetry|feedback|auth|session)(?:\/|$)/.test(apiPath)) return
  const projectPath = apiPath.match(/^projects\/([^/]+)(?:\/(.*))?$/)
  const resourcePath = projectPath ? projectPath[2] ?? '' : apiPath
  // Reviewing a bounded SEO refresh intent does not change saved evidence.
  if (request.method === 'POST' && resourcePath === 'seo/refresh-intents') return
  // Only POST actions are previews/tests; project names and location labels are data.
  if (request.method === 'POST' && /(?:^|\/)(?:[^/]*-preview|preview(?:-[^/]+)?|test|generate)$/.test(resourcePath)) return
  const input = body && typeof body === 'object' ? body as { dryRun?: boolean; confirm?: boolean } : null
  if (input?.dryRun === true || (apiPath.endsWith('/results/clear') && input?.confirm !== true)) return

  const projectName = projectPath ? decodeURIComponent(projectPath[1]!) : null
  const agentOnly = projectPath?.[2]?.startsWith('agent/') ?? false
  const identities = new Set<string>(projectName ? [projectName] : [])
  const projectIds = new Set<string>()
  if (projectName) {
    for (const query of queryClient.getQueryCache().getAll()) {
      const head = query.queryKey[0] as SdkQueryKey | undefined
      const data = query.state.data
      const projects = head?._id === 'getApiV1Projects' && Array.isArray(data)
        ? data as ApiProject[]
        : data && typeof data === 'object' && 'project' in data ? [data.project as ApiProject]
        : head?._id === 'getApiV1ProjectsByName' ? [data as ApiProject | undefined] : []
      for (const project of projects) {
        if (project && (project.name === projectName || project.id === projectName)) {
          identities.add(project.name)
          identities.add(project.id)
          projectIds.add(project.id)
        }
      }
    }
  }

  const isProjectRead = (query: Query): boolean => {
    const head = query.queryKey[0] as SdkQueryKey | undefined
    if (agentOnly) {
      return (head?.path?.name === projectName && isAeroQueryId(head._id))
        || (query.queryKey[0] === 'aero-preview' && query.queryKey[1] === projectName)
    }
    if (head?._id?.startsWith('getApiV1ProjectsByName') && head.path?.name && identities.has(head.path.name)) return true
    const namespace = query.queryKey[0]
    if (['projects', 'project-dashboard-full', 'project-overview-slim'].includes(namespace as string)) {
      return projectIds.has(query.queryKey[1] as string)
    }
    if (['sentiment', 'gbp-section-insights', 'analytics-metrics', 'aero-preview'].includes(namespace as string)) {
      // Competitor edits rotate the trend's frame key after refreshing its pin set.
      if (namespace === 'analytics-metrics' && projectPath?.[2]?.startsWith('competitors')) return false
      return identities.has(query.queryKey[1] as string)
    }
    if (namespace === 'setup') return identities.has(query.queryKey[2] as string)
    const data = query.state.data as ApiRun | undefined
    return head?._id === 'getApiV1RunsById' && !!data?.projectId && projectIds.has(data.projectId)
  }
  const isGlobalRead = (query: Query): boolean => GLOBAL_PROJECT_READS.has((query.queryKey[0] as SdkQueryKey | undefined)?._id ?? '')
  // Queueing work changes run state; its results change only after completion.
  const runTrigger = request.method === 'POST' && /^(?:runs|(?:agent-readiness|technical-aeo)\/runs|discover\/run|backlinks\/extract|seo\/sync|google\/gsc\/(?:sync|inspect-sitemap)|bing\/inspect-sitemap|(?:gbp|ads|google-ads|gtm)\/sync)$/.test(resourcePath)
  // The portfolio's per-project overviews (`project-overview-slim`) are left
  // out: the dashboard takes their runs in progress from the run list, and
  // reads an overview again when a sweep completes (its key changes then).
  const isRunStateRead = (query: Query): boolean => {
    const head = query.queryKey[0] as SdkQueryKey | undefined
    return isGlobalRead(query)
      || ['getApiV1ProjectsByName', 'getApiV1ProjectsByNameOverview', 'getApiV1ProjectsByNameRuns', 'getApiV1ProjectsByNameRunPreview', 'getApiV1ProjectsByNameAgentReadinessRuns', 'getApiV1ProjectsByNameTimeline'].includes(head?._id ?? '')
      || ['getApiV1ProjectsByNameSeoOverview', 'getApiV1ProjectsByNameSeoRuns', 'getApiV1ProjectsByNameSeoStatus'].includes(head?._id ?? '')
      || (query.queryKey[0] === 'project-dashboard-full' && query.queryKey[3] === 'overview')
  }
  const predicate = projectName
    ? (query: Query) => (isProjectRead(query) && (!runTrigger || isRunStateRead(query))) || (!agentOnly && isGlobalRead(query))
    : (query: Query) => !runTrigger || isRunStateRead(query)

  // Supersede mounted reads, while imperative first loads keep their caller's promise.
  void queryClient.cancelQueries({ predicate, type: 'active' })
  if (projectPath && !projectPath[2] && request.method === 'DELETE') {
    queryClient.removeQueries({ predicate: isProjectRead })
    queryClient.setQueriesData<ApiProject[]>({ predicate: query => (query.queryKey[0] as SdkQueryKey | undefined)?._id === 'getApiV1Projects' },
      projects => projects?.filter(project => !identities.has(project.name) && !identities.has(project.id)))
    queryClient.setQueriesData<ApiRun[]>({ predicate: query => (query.queryKey[0] as SdkQueryKey | undefined)?._id === 'getApiV1Runs' },
      runs => runs?.filter(run => !projectIds.has(run.projectId)))
    void queryClient.invalidateQueries({ predicate: isGlobalRead })
    return
  }
  void queryClient.invalidateQueries({ predicate })
}
