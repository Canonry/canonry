import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  fetchQueries,
  fetchTimeline,
  fetchRunDetail,
  fetchProjectOverview,
  heyClient,
  isEmbed,
  type ApiRun,
} from '../api.js'
import {
  getApiV1ProjectsByNameOptions,
  getApiV1ProjectsByNameRunsOptions,
} from '@canonry/canonry-api-client/react-query'
import { normalizeQueryText, RunTriggers } from '@canonry/canonry-contracts'
import { buildProjectCommandCenter } from '../lib/project-evidence.js'
import { askedFrom, visibilityChecks } from '../lib/visibility-checks.js'
import type { ProjectData } from '../build-dashboard.js'
import type { ProjectCommandCenterVm } from '../view-models.js'
import { useInitialDashboard } from '../contexts/dashboard-context.js'
import { RUNS_STALE_MS, STATIC_VISIBILITY_STALE_MS } from './query-client.js'
import { competitorEvidenceRevision } from './competitor-landscape-refresh.js'

const DASHBOARD_TIMELINE_RUN_LIMIT = 20
/** The most runs the timeline API returns. */
const TIMELINE_MAX_RUNS = 100

/**
 * How many runs of history to read: back to the check before the newest one, however many runs came
 * since, and to the start of a check. A check of several locations is one run each, never cut in half.
 */
function timelineRunLimit(runs: readonly ApiRun[], previousAt: string | null): number {
  const startedAt = runs.filter(run => run.trigger !== RunTriggers.probe).map(run => run.createdAt).sort()
  const windowStart = startedAt.at(-DASHBOARD_TIMELINE_RUN_LIMIT) ?? ''
  const from = previousAt !== null && previousAt < windowStart ? previousAt : windowStart
  return Math.min(TIMELINE_MAX_RUNS, Math.max(DASHBOARD_TIMELINE_RUN_LIMIT, startedAt.filter(at => at >= from).length))
}

interface ProjectDashboardOptions {
  /** Summary metrics are only consumed by AI Visibility. */
  overview?: boolean
  /** Show the scheduled check on the embedded overview without loading schedule settings. */
  watchVisibilitySchedule?: boolean
  /** Full answer history is needed by Simple evidence and the answer drawer. */
  evidence?: boolean
  /** Read one place from its own runs, as the report does. Its newest check can be older than the project's. */
  place?: string
}

/** Project identity loads independently of optional summary and evidence reads. */
export function useProjectDashboard(
  projectName: string | null | undefined,
  options: ProjectDashboardOptions = {},
) {
  const queryClient = useQueryClient()
  // First-paint / SSR fallback: when the DashboardProvider has injected a
  // pre-built fixture (used by tests and the SSR shell), prefer the
  // matching `ProjectCommandCenterVm` from there until the per-project
  // queries resolve. Without this, the project page renders as a loading
  // skeleton during the first synchronous render — which breaks
  // `renderToStaticMarkup` tests and adds a layout-shift flash for users
  // on real loads.
  const contextDashboard = useInitialDashboard()
  const initialCommandCenter = useMemo<ProjectCommandCenterVm | null>(() => {
    if (!contextDashboard || !projectName) return null
    return contextDashboard.dashboard.projects.find(
      p => p.project.name === projectName,
    ) ?? null
  }, [contextDashboard, projectName])

  // The active project-page queries below override the global
  // `refetchOnWindowFocus: false` default. Rationale: CLI-driven
  // mutations (`cnry query add`, `cnry competitor add`, `cnry project
  // create`, etc.) bypass React Query entirely — the dashboard's cache
  // has no idea state changed on the server. Without focus-refetch,
  // the operator's typical workflow ("open dashboard → alt-tab to
  // terminal → run a CLI mutation → alt-tab back") shows stale data
  // for up to 30 minutes (STATIC_VISIBILITY_STALE_MS). Use `'always'`
  // (not just `true`) so the refetch fires regardless of staleTime —
  // a `true` value would only refetch if the cached data had aged
  // past staleTime, which defeats the alt-tab use case.
  const projectQuery = useQuery({
    ...getApiV1ProjectsByNameOptions({ client: heyClient, path: { name: projectName ?? '' } }),
    enabled: !!projectName && !initialCommandCenter,
    staleTime: STATIC_VISIBILITY_STALE_MS,
    refetchOnWindowFocus: 'always',
  })

  // Project-scoped runs list. MUST be the per-project endpoint, not the global
  // `/runs` list: that global list is capped to the most recent runs across ALL
  // projects, so a project that has gone quiet while others keep sweeping falls
  // off it entirely. Filtering that capped list to the project then yields an
  // empty `latestRunIds`, and the per-query views render blank even though the
  // project has plenty of (older) runs. The per-project endpoint always returns
  // this project's own runs, so the latest sweep is found regardless of cadence.
  const runsQuery = useQuery({
    ...getApiV1ProjectsByNameRunsOptions({ client: heyClient, path: { name: projectName ?? '' }, query: { kind: 'answer-visibility' } }),
    enabled: !!projectName,
    staleTime: RUNS_STALE_MS,
    refetchOnWindowFocus: 'always',
    refetchInterval: (query) => {
      const runs = query.state.data
      const hasActive = Array.isArray(runs) && runs.some(r =>
        r.projectId === projectQuery.data?.id
        && (r.status === 'running' || r.status === 'queued'),
      )
      return hasActive ? 3000 : RUNS_STALE_MS
    },
  })

  const project = projectQuery.data ?? null
  const { place } = options
  const allRuns = useMemo(() => {
    if (!project) return []
    return Array.isArray(runsQuery.data) ? runsQuery.data.filter(r => r.projectId === project.id) : []
  }, [project, runsQuery.data])
  const projectRuns = useMemo(() => place ? allRuns.filter(run => askedFrom(run, place)) : allRuns, [allRuns, place])

  // The answers shown are the newest whole check's, with every location's run,
  // so the list, the headline rates and the chart read the same check.
  const { checks, latestRunIdsKey, latestVisibilityRevision, selectedQueriesRunId } = useMemo(() => {
    const checks = visibilityChecks(projectRuns)
    const { finished, shown } = checks
    const latestCreatedAt = finished.at(-1)?.createdAt ?? null
    const latestIds = finished.filter(r => r.createdAt === latestCreatedAt).map(r => r.id)
    // The check shown and every run since. A long check can finish after a
    // shorter run that started later, so the newest run alone is not enough.
    const latestRunIdsKey = finished.filter(run => run.createdAt >= shown[0]!.createdAt).map(run => run.id).sort().join(',')
    return {
      checks,
      // Setup asks only the confirmed queries. Until a whole-project check
      // exists, its frozen report can be read by ID, never as a trend point.
      // An explicit ID cannot represent several locations or a plan scope.
      selectedQueriesRunId: latestIds.length === 1
        && finished.every(run => run.queries?.length && !run.measurementScope && !run.measurementPlanVersionId)
        && !projectRuns.some(run => run.kind === 'answer-visibility' && run.trigger !== 'probe'
          && run.createdAt === latestCreatedAt && run.id !== latestIds[0])
        ? latestIds[0] : undefined,
      latestRunIdsKey,
      // The trend response depends on the same completed logical sweep as the
      // evidence/dashboard detail. Include both timestamp and sibling ids so a
      // just-completed external sweep changes the analytics query key even
      // when the user has not interacted with the chart.
      latestVisibilityRevision: latestCreatedAt
        ? `${latestCreatedAt}:${latestRunIdsKey}`
        : 'none',
    }
  }, [projectRuns])

  const ready = !!project && !!projectName && runsQuery.isSuccess
  // Keep the shared prefix so query publication, identity edits, and run
  // completion invalidate both projections without refetching inactive tabs.
  const overviewQuery = useQuery({
    queryKey: ['project-dashboard-full', project?.id ?? null, latestRunIdsKey || 'none', 'overview'] as const,
    queryFn: async () => ({ project: project!, overview: await fetchProjectOverview(projectName!) }),
    enabled: ready && options.overview === true,
    // The schedule may have changed while this tab was closed, without
    // changing the latest completed run that keys the cached evidence.
    staleTime: options.watchVisibilitySchedule ? 0 : STATIC_VISIBILITY_STALE_MS,
    // The due-time read may hit the proxy cache before the scheduler advances.
    // Reconcile on the visible embed only, even when no new run completes.
    refetchInterval: options.watchVisibilitySchedule ? 5 * 60_000 : false,
    refetchOnWindowFocus: 'always',
  })
  const overview = overviewQuery.data?.overview
  const nextCheck = ready && options.watchVisibilitySchedule && options.overview && overviewQuery.isSuccess
    && overview?.project.id === project.id
    ? overview.nextVisibilityCheckAt : undefined
  const { refetch: refreshOverview } = overviewQuery
  const [elapsedCheck, setElapsedCheck] = useState<string>()
  // A dashboard may stay open through the scheduled instant. Immediately retire
  // the old date and ask once for its replacement, even if no new run finishes.
  useEffect(() => {
    if (!nextCheck) return
    const due = Date.parse(nextCheck)
    if (!Number.isFinite(due)) return
    let timer: number
    const checkClock = () => {
      const delay = due - Date.now()
      if (delay > 0) {
        // Monthly schedules may be farther away than a browser timer permits.
        timer = window.setTimeout(checkClock, Math.min(delay, 2_147_483_647))
      } else {
        setElapsedCheck(nextCheck)
        void refreshOverview({ cancelRefetch: false })
      }
    }
    checkClock()
    return () => window.clearTimeout(timer)
  }, [nextCheck, refreshOverview])

  // One place can share the project's newest run and still have an earlier check before it, so how
  // far back the history reaches is part of the key. That history counts every place's runs.
  const evidenceQuery = useQuery({
    queryKey: ['project-dashboard-full', project?.id ?? null, latestRunIdsKey || 'none', checks.previousAt, 'evidence'] as const,
    queryFn: async () => {
      const [queries, timeline, latestRunDetails] = await Promise.all([
        fetchQueries(projectName!),
        fetchTimeline(projectName!, undefined, timelineRunLimit(allRuns, checks.previousAt)),
        Promise.all(checks.shown.map(run => fetchRunDetail(run.id))),
      ])
      // A query added since that check has at most been asked on its own.
      const inCheck = new Set(latestRunDetails.flatMap(run => (run.snapshots ?? []).map(answer => normalizeQueryText(answer.query ?? ''))))
      const laterRunDetails = await Promise.all(checks.askedSince
        .filter(run => run.queries?.some(query => !inCheck.has(normalizeQueryText(query))))
        .map(run => fetchRunDetail(run.id)))
      return { project: project!, queries, timeline, latestRunDetails, laterRunDetails }
    },
    enabled: ready && options.evidence === true,
    staleTime: STATIC_VISIBILITY_STALE_MS,
    refetchOnWindowFocus: 'always',
  })

  const commandCenter = useMemo<ProjectCommandCenterVm | null>(() => {
    if (!project || !runsQuery.data) return initialCommandCenter
    const evidence = options.evidence ? evidenceQuery.data : undefined
    const data: ProjectData = {
      project,
      runs: projectRuns,
      queries: evidence?.queries ?? [],
      timeline: evidence?.timeline ?? [],
      latestRunDetails: evidence?.latestRunDetails ?? [],
      laterRunDetails: evidence?.laterRunDetails ?? [],
      place,
      previousRunDetails: [],
      competitors: [],
      overview: options.overview ? overviewQuery.data?.overview ?? null : null,
    }
    const built = buildProjectCommandCenter(data, isEmbed() ? 'latest' : 'history')
    // Keep injected first-paint metrics while only project metadata refreshes.
    // A settings save must not turn a known baseline into an empty shell.
    if (initialCommandCenter && !(options.overview && overviewQuery.data)) {
      return {
        ...initialCommandCenter,
        project: built.project,
        // The runs list has loaded (checked above), so both come from it.
        recentRuns: built.recentRuns,
        visibilitySweeps: built.visibilitySweeps,
        visibilityEvidence: evidence ? built.visibilityEvidence : initialCommandCenter.visibilityEvidence,
      }
    }
    return built
  }, [project, projectRuns, place, evidenceQuery.data, overviewQuery.data, initialCommandCenter, options.evidence, options.overview, runsQuery.data])

  const refetch = useCallback(async () => {
    await Promise.all([
      projectQuery.refetch(),
      runsQuery.refetch(),
      queryClient.invalidateQueries({ queryKey: ['project-dashboard-full', project?.id ?? null] }),
    ])
  }, [projectQuery.refetch, runsQuery.refetch, queryClient, project?.id])

  const isError = projectQuery.isError || runsQuery.isError
  const isLoading = !initialCommandCenter && (projectQuery.isLoading || runsQuery.isLoading)
  const overviewLoading = !!projectName && options.overview === true && !initialCommandCenter && !isError && overviewQuery.isPending
  const evidenceLoading = !!projectName && options.evidence === true && !initialCommandCenter && !isError && evidenceQuery.isPending

  return {
    commandCenter,
    project,
    isLoading,
    isError,
    overviewLoading,
    nextVisibilityCheckAt: !overviewQuery.isFetching && nextCheck && nextCheck !== elapsedCheck && Date.parse(nextCheck) > Date.now()
      ? nextCheck : null,
    overviewError: options.overview === true && overviewQuery.isError && !overviewQuery.data,
    evidenceLoading,
    evidenceError: options.evidence === true && evidenceQuery.isError && !evidenceQuery.data,
    /** When the newest check of the whole project (or of the picked place) started, however long ago.
     * Null when there never was one, undefined until the runs are read. */
    newestCheckAt: runsQuery.data ? checks.newestAt : undefined,
    firstCheckAt: checks.firstAt,
    latestVisibilityRevision,
    selectedQueriesRunId,
    competitorHistoryRevision: competitorEvidenceRevision(projectRuns),
    refetch,
  }
}
