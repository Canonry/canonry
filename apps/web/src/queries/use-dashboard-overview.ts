import { useCallback, useMemo } from 'react'
import { useQuery, useQueries, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import {
  fetchProjectOverview,
  fetchProjectOverviewSummary,
  heyClient,
  isEmbed,
} from '../api.js'
import {
  getApiV1ProjectsOptions,
  getApiV1RunsAttentionOptions,
  getApiV1RunsOptions,
  getApiV1SettingsOptions,
} from '@canonry/canonry-api-client/react-query'
import { buildDashboard, toRunListItem } from '../build-dashboard.js'
import type { ProjectData } from '../build-dashboard.js'
import type { DashboardVm } from '../view-models.js'
import { PROJECTS_REFRESH_IDLE_MS, PROJECTS_REFRESH_MS, RUNS_STALE_MS, STATIC_VISIBILITY_STALE_MS } from './query-client.js'
import { useAccount } from '../contexts/account-context.js'
import { useInitialDashboard } from '../contexts/dashboard-context.js'

type CachedOverview = Pick<ProjectData, 'project' | 'overview' | 'overviewSummary'>

/**
 * Portfolio pages load one summary per project. The application shell opts
 * out with `includeOverviews: false` and builds navigation from project/run
 * metadata, using cached summaries when available. Project tabs own their
 * analytics and answer evidence through `useProjectDashboard`.
 *
 * Overview attention items come from the server summary; this hook does not
 * fetch answer bodies or derive evidence-based alerts in the browser.
 *
 * The project's most recently loaded overview, under whichever key it was
 * read. `useQueries` gives a changed key a new observer with nothing of its
 * own to keep, so `keepPreviousData` would show nothing; the cache still
 * holds the earlier key's overview.
 */
function lastLoadedOverview(queryClient: QueryClient, prefix: readonly string[]): CachedOverview | undefined {
  let latest: { updatedAt: number; data: CachedOverview } | undefined
  for (const query of queryClient.getQueryCache().findAll({ queryKey: prefix })) {
    const data = query.state.data as CachedOverview | undefined
    if (data !== undefined && (latest === undefined || query.state.dataUpdatedAt > latest.updatedAt)) {
      latest = { updatedAt: query.state.dataUpdatedAt, data }
    }
  }
  return latest?.data
}

interface DashboardOverviewOptions {
  includeSettings?: boolean
  includeActivity?: boolean
  /** The legacy wizard uses saved competitor details to resume a draft. */
  setup?: { projectName?: string }
  /** Keep project/run metadata available without starting per-project summary reads. */
  includeOverviews?: boolean
  /** Setup owns project creation and invalidates this query explicitly. */
  pauseProjectPolling?: boolean
}

export function useDashboardOverview(initialDashboard?: DashboardVm | null, options: DashboardOverviewOptions = {}) {
  const contextDashboard = useInitialDashboard()
  const effectiveInitial = initialDashboard ?? contextDashboard?.dashboard ?? null
  const includeSettings = (options.includeSettings ?? true) && !isEmbed()
  const includeOverviews = options.includeOverviews ?? true
  const pauseProjectPolling = options.pauseProjectPolling ?? false
  const { isAdmin } = useAccount()
  const queryClient = useQueryClient()
  const setup = options.setup
  const loadActivity = !effectiveInitial && !setup && (options.includeActivity ?? includeOverviews) && !isEmbed()

  // Scope to answer-visibility so integration syncs don't fill the 500-row
  // server cap and starve the dashboard of sweep runs (see PR #590).
  const runsQuery = useQuery({
    ...getApiV1RunsOptions({ client: heyClient, query: { kind: 'answer-visibility' } }),
    enabled: !effectiveInitial,
    staleTime: RUNS_STALE_MS,
    refetchInterval: (query) => {
      const runs = query.state.data
      const hasActive = Array.isArray(runs) && runs.some(r => r.status === RunStatuses.running || r.status === RunStatuses.queued)
      return hasActive ? 3000 : RUNS_STALE_MS
    },
  })

  // Activity is the server's list of jobs that need attention (`GET
  // /runs/attention`), the same one `canonry activity` and MCP read: only
  // those runs come back, without manifests, so polling while one runs stays
  // light. Keep the sweep history above independent for measurement reads.
  // Embeds deliberately permit only answer sweeps in run lists and details.
  const activityQuery = useQuery({
    ...getApiV1RunsAttentionOptions({ client: heyClient }),
    enabled: loadActivity,
    // Runs can start while the queue is closed, even inside the idle poll window.
    refetchOnMount: 'always',
    staleTime: RUNS_STALE_MS,
    // An answer without `items` reads as nothing running, as the list below
    // reads it; throwing here crashed the hook's effect instead.
    refetchInterval: (query) => query.state.data?.items?.some(({ run }) =>
      run.status === RunStatuses.running || run.status === RunStatuses.queued) ? 3000 : RUNS_STALE_MS,
  })

  const projectsQuery = useQuery({
    ...getApiV1ProjectsOptions({ client: heyClient }),
    enabled: !effectiveInitial,
    refetchInterval: pauseProjectPolling ? false : (query) => {
      const data = query.state.data as unknown[] | undefined
      // Fast poll only when setup needs it (zero projects) or a sweep is active;
      // otherwise idle at 30s — cuts 30 req/min → ~2 req/min per tab.
      const hasActive = (runsQuery.data as { status: string }[] | undefined)?.some(
        r => r.status === RunStatuses.running || r.status === RunStatuses.queued,
      )
      const needsFast = (data?.length ?? 0) === 0 || !!hasActive
      return needsFast ? PROJECTS_REFRESH_MS : PROJECTS_REFRESH_IDLE_MS
    },
  })

  // Instance settings carry provider credentials, so the server refuses that
  // read to a view-only account. Skipping it here — rather than at each of the
  // four call sites — keeps a viewer's dashboard free of a request that was
  // always going to come back refused. `buildDashboard` already accepts a null
  // settings (the embed path does the same), so the dashboard still renders.
  const settingsQuery = useQuery({
    ...getApiV1SettingsOptions({ client: heyClient }),
    enabled: !effectiveInitial && includeSettings && isAdmin,
  })

  const projects = projectsQuery.data ?? []
  const runsByProject = useMemo(() => {
    const groups = new Map<string, ProjectData['runs']>()
    const runs = Array.isArray(runsQuery.data) ? runsQuery.data : []
    for (const run of runs) {
      const group = groups.get(run.projectId)
      if (group) group.push(run)
      else groups.set(run.projectId, [run])
    }
    return groups
  }, [runsQuery.data])

  // Optional summaries are shared with portfolio-page consumers. Disabled
  // shell observers can use their cached results without starting requests.
  const requested = (name: string) => includeOverviews && (!setup?.projectName || setup.projectName === name)
  const projectOverviewQueries = useQueries({
    queries: projects.map((project) => {
      const projectRuns = runsByProject.get(project.id) ?? []
      // Locations in the same sweep can finish independently. A second
      // completed sibling changes the evidence even if the first id stays put.
      const completedRuns = projectRuns
        .filter(r =>
          (r.status === RunStatuses.completed || r.status === RunStatuses.partial)
          && r.kind === RunKinds['answer-visibility']
          && r.trigger !== RunTriggers.probe)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      const latestAt = completedRuns[0]?.createdAt
      const cacheBustKey = completedRuns.filter(run => run.createdAt === latestAt).map(run => run.id).sort().join(',') || 'no-run'
      const prefix = setup ? ['setup', 'overview', project.name, project.id] : ['project-overview-slim', project.id]

      // Starting, queuing or failing a run never refetches the overview:
      // "What changed" takes runs in progress from this polled run list.
      return {
        queryKey: [...prefix, cacheBustKey] as const,
        queryFn: async (): Promise<CachedOverview> => {
          if (setup) {
            const overview = await fetchProjectOverview(project.name).catch(() => null)
            return { project, overview: overview?.project?.id === project.id ? overview : null }
          }
          const summary = await fetchProjectOverviewSummary(project.name).catch(() => null)
          return { project, overviewSummary: summary?.project?.id === project.id ? summary : null }
        },
        enabled: !effectiveInitial && requested(project.name) && projectsQuery.isSuccess && runsQuery.isSuccess,
        staleTime: STATIC_VISIBILITY_STALE_MS,
        // A completed sweep changes the key. Keep the project's last overview
        // on screen until the new one lands, rather than blanking the page to
        // its skeleton.
        placeholderData: () => lastLoadedOverview(queryClient, prefix),
      }
    }),
  })

  const pendingProjectIds = new Set(projects
    .filter((project, index) => !effectiveInitial && requested(project.name) && projectOverviewQueries[index]?.isPending)
    .map(project => project.id))
  // Setup chooses its initial project and draft from saved evidence. Portfolio
  // rows can be opened immediately and fill in independently.
  const setupFailed = !!setup && !setup.projectName && !effectiveInitial
    && projectOverviewQueries.some(query => query.isError || (query.isSuccess && !query.isFetching && !query.data.overview))
  const waitingForSetup = !!setup && (setupFailed || pendingProjectIds.size > 0
    || projectOverviewQueries.some(query => query.isEnabled && (query.isPlaceholderData || query.isFetching)))

  const dashboard = useMemo(() => {
    if (effectiveInitial) return effectiveInitial
    if (!projectsQuery.data || !runsQuery.data) return null
    if (waitingForSetup) return null

    // Always use current metadata for links and the polled run list for badges.
    const projectDataList = projects.map((project, index) => {
      const cached = projectOverviewQueries[index]?.data
      return {
        project,
        runs: runsByProject.get(project.id) ?? [],
        overview: cached?.overview,
        overviewSummary: cached?.overviewSummary,
      }
    })

    const built = buildDashboard(projectDataList, settingsQuery.data ?? null)
    if (loadActivity) {
      // The authorized feed supplies project names even before the next project poll.
      built.portfolioOverview.recentRuns = (activityQuery.data?.items ?? [])
        .map(({ project, run }) => toRunListItem(run, project.displayName || project.name))
      built.portfolioOverview.activitySince = activityQuery.data?.since
    }
    return built
  }, [effectiveInitial, projectsQuery.data, runsQuery.data, settingsQuery.data, waitingForSetup, projectOverviewQueries, projects, runsByProject, loadActivity, activityQuery.data])

  const isError = !effectiveInitial && (projectsQuery.isError || runsQuery.isError)
  const isLoading = !effectiveInitial && !dashboard && !isError

  const refetch = useCallback(async () => {
    const queries: Array<Promise<unknown>> = [
      projectsQuery.refetch(),
      runsQuery.refetch(),
      ...(loadActivity ? [activityQuery.refetch()] : []),
      ...projectOverviewQueries.filter(query => query.isEnabled).map(query => query.refetch()),
    ]
    if (includeSettings && isAdmin) {
      queries.push(settingsQuery.refetch())
    }
    await Promise.all(queries)
  }, [
    includeSettings,
    isAdmin,
    loadActivity,
    activityQuery.refetch,
    projectOverviewQueries,
    projectsQuery.refetch,
    runsQuery.refetch,
    settingsQuery.refetch,
  ])

  return {
    dashboard,
    isLoading,
    isError,
    pendingProjectIds,
    // A completed sibling in the same sweep can change a report without
    // changing the first run ID. Follow the compact summary's exact refresh.
    overviewRevisions: new Map(projects.map((project, index) => [project.id, projectOverviewQueries[index]!.dataUpdatedAt])),
    setupFailed,
    settingsError: settingsQuery.isError,
    // Reopening the queue must confirm a cached all-clear. Keep settled
    // results visible during subsequent background polls.
    activityLoading: loadActivity && (activityQuery.isPending ||
      (activityQuery.isFetching && !activityQuery.isFetchedAfterMount)),
    activityError: loadActivity && activityQuery.isError,
    refetch,
  }
}
