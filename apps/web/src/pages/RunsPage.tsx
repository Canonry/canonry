import { useMemo, useRef, useState } from 'react'
import * as Dialog from '@radix-ui/react-dialog'
import { useQuery } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { RunKinds, RunStatuses, RunTriggers, type RunKind, type RunStatus } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameRuns } from '@canonry/canonry-api-client'
import { getApiV1ProjectsOptions, getApiV1ProjectsByNameRunsQueryKey, getApiV1RunsOptions } from '@canonry/canonry-api-client/react-query'

import { MANAGED_SWEEPS_COPY } from '../components/project/ManagedSweepStatus.js'
import { Button } from '../components/ui/button.js'
import { Card } from '../components/ui/card.js'
import { WriteButton } from '../components/shared/AccessControls.js'
import { DataTablePagination, useClientTable } from '../components/shared/DataTableControls.js'
import { RunDetailLink } from '../components/shared/RunDetailLink.js'
import { StatusBadge } from '../components/shared/StatusBadge.js'
import { ToneBadge } from '../components/shared/ToneBadge.js'
import { InfoTooltip } from '../components/shared/InfoTooltip.js'
import { heyClient, isEmbed, isDashboardManagedSweeps } from '../api.js'
import { toRunListItem } from '../build-dashboard.js'
import { useAccount } from '../contexts/account-context.js'
import { useInitialDashboard } from '../contexts/dashboard-context.js'
import { formatSweepDay, toTitleCase } from '../lib/format-helpers.js'
import { extractErrorMessage } from '../lib/extract-error-message.js'
import { CHECKING_HEALTH_SNAPSHOT, buildSystemHealthCards, serviceStatusTooltip, systemHealthNeedingAttention } from '../lib/health-helpers.js'
import { formatTrackedRunKind } from '../lib/run-labels.js'
import { useTriggerAllRuns } from '../queries/mutations.js'
import { RUNS_STALE_MS } from '../queries/query-client.js'
import { useDashboardOverview } from '../queries/use-dashboard-overview.js'
import { useHealth } from '../queries/use-health.js'
import type { RunListItemVm } from '../view-models.js'

type RunsSearch = {
  runView?: 'attention'
  runStatus?: string
  runKind?: string
  runProject?: string
  runWindow?: string
  runQuery?: string
}

const RUN_LIMIT = 1000

function pollInterval(rows: readonly { status: RunStatus }[] | undefined) {
  return rows?.some(run => run.status === RunStatuses.queued || run.status === RunStatuses.running) ? 3000 : RUNS_STALE_MS
}

const RUN_WINDOWS = {
  '30d': { label: 'Last 30 days', days: 30 },
  '90d': { label: 'Last 90 days', days: 90 },
  '365d': { label: 'Last year', days: 365 },
} as const

function runSince(window: keyof typeof RUN_WINDOWS): string {
  return new Date(Date.now() - RUN_WINDOWS[window].days * 24 * 60 * 60 * 1000).toISOString()
}

/**
 * Run all queues a paid AI Visibility check for every project at once, so it
 * gets the same review step as one project's check before anything is queued.
 * The count is the project list this credential reads, which is the set the
 * server queues; no API totals the work, so the dialog shows none.
 */
function RunAllConfirmation({ open, projectCount, pending, onOpenChange, onConfirm, onClosed }: {
  open: boolean
  projectCount: number
  pending: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
  onClosed: () => void
}) {
  const single = projectCount === 1
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-overlay-scrim/70 backdrop-blur-sm" />
        <Dialog.Content
          className="material-modal fixed left-1/2 top-1/2 z-50 max-h-[85dvh] w-[calc(100%-2rem)] max-w-xl -translate-x-1/2 -translate-y-1/2 overflow-y-auto p-5"
          onCloseAutoFocus={(event) => { event.preventDefault(); onClosed() }}
        >
          <div className="space-y-2">
            <Dialog.Title className="text-heading-20 text-heading">Review AI Visibility checks</Dialog.Title>
            <Dialog.Description className="text-copy-14 text-secondary">
              {single
                ? 'Checks 1 project. It runs its saved queries on its selected engines. Provider charges apply.'
                : `Checks all ${projectCount} projects. Each runs its saved queries on its selected engines. Provider charges apply.`}
            </Dialog.Description>
          </div>
          <p className="mt-4 text-copy-13 text-secondary">Runs once. Schedules stay unchanged. Projects already running or not set up are skipped.</p>
          <div className="mt-6 flex flex-wrap gap-3">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <WriteButton type="button" disabled={pending} onClick={onConfirm}>
              {pending ? 'Queueing…' : `Run ${projectCount} ${single ? 'project' : 'projects'}`}
            </WriteButton>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

/** The queue has its own server window and is independent of the history filters. */
function RunAttention() {
  const { isAdmin } = useAccount()
  const initial = useInitialDashboard()
  const { dashboard, isError, activityLoading, activityError, refetch } = useDashboardOverview(undefined, {
    includeActivity: true,
    includeOverviews: false,
  })
  const health = useHealth(!initial, initial?.health, true).data ?? CHECKING_HEALTH_SNAPSHOT
  const model = dashboard?.portfolioOverview
  // A background sweep refresh can fail while the separate jobs feed is current.
  const jobsUnavailable = activityError || (isError && (!model || isEmbed()))
  const cards = model?.systemHealth.filter(card => card.id === 'api' || card.id === 'worker' || (isAdmin && !isEmbed()))
  const services = dashboard && cards ? systemHealthNeedingAttention(buildSystemHealthCards(cards, health, dashboard.settings), health) : []
  const table = useClientTable({ rows: model?.recentRuns ?? [] })
  const heading = useRef<HTMLHeadingElement>(null)

  return <>
    <section aria-labelledby="attention-heading">
      <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h2 ref={heading} tabIndex={-1} id="attention-heading" className="section-title-sm scroll-mt-24">Needs attention</h2>
        {!jobsUnavailable && !activityLoading && model?.activitySince && table.totalRows > 0 &&
          <p className="text-copy-13 text-secondary">Latest run per job since {formatSweepDay(model.activitySince)}</p>}
      </div>
      {jobsUnavailable ? (
        <div role="alert" className="space-y-2">
          <p className="text-copy-14 text-secondary">Recent jobs could not be loaded.</p>
          <Button type="button" size="sm" variant="outline" onClick={() => void refetch()}>Retry loading jobs</Button>
        </div>
      ) : !model || activityLoading ? (
        <p className="text-copy-14 text-secondary" role="status">Loading recent jobs…</p>
      ) : table.totalRows === 0 ? (
        <p className="text-copy-14 text-secondary" role="status">
          {model.activitySince ? `No jobs need attention since ${formatSweepDay(model.activitySince)}` : 'No jobs need attention'}
        </p>
      ) : (
        <>
          <table className="data-table" aria-labelledby="attention-heading">
            <thead><tr><th scope="col">Project and job</th><th scope="col">Status</th></tr></thead>
            <tbody>{table.rows.map(run => {
              const job = <>
                <span className="block text-copy-14-strong">{run.projectName}</span>
                <span className="block text-copy-13 text-secondary">{run.location ? `${run.summary} · ${run.location}` : run.summary}</span>
              </>
              return <tr key={run.id}>
                <td className="[overflow-wrap:anywhere]">
                  {isEmbed() ? job : <RunDetailLink run={run} projectName={model.projects.find(item => item.project.id === run.projectId)?.project.name}
                    className="text-left text-link">{job}</RunDetailLink>}
                </td>
                <td className="w-px"><StatusBadge status={run.status} /></td>
              </tr>
            })}</tbody>
          </table>
          {table.totalRows > table.pageSize && <DataTablePagination
            page={table.page} pageSize={table.pageSize} visibleRows={table.rows.length} totalRows={table.totalRows}
            itemLabel="jobs" onPageChange={page => {
              table.setPage(page)
              heading.current?.focus({ preventScroll: true })
              heading.current?.scrollIntoView?.({ block: 'start' })
            }}
          />}
        </>
      )}
    </section>
    {services.length > 0 && <section className="page-section" aria-labelledby="infrastructure-heading">
      <h2 id="infrastructure-heading" className="section-title-sm mb-3">Infrastructure</h2>
      <div className="divide-y divide-default border-y border-default">
        {services.map(({ card, serviceStatus }) => {
          const detail = serviceStatus ? serviceStatusTooltip(serviceStatus) : card.meta
          return <div key={card.id} className="flex flex-wrap items-start justify-between gap-3 py-3">
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <p className="text-copy-14-strong text-heading">{card.label}</p>
              {detail && <p className="mt-1 text-copy-14 text-secondary">{detail}</p>}
            </div>
            <ToneBadge tone={card.tone} title={detail}>{card.detail}</ToneBadge>
          </div>
        })}
      </div>
    </section>}
  </>
}

export function RunsPage() {
  const initialDashboard = useInitialDashboard()?.dashboard
  const search = useSearch({ strict: false }) as RunsSearch
  const navigate = useNavigate()
  const attention = search.runView === 'attention'
  const status = Object.values(RunStatuses).includes(search.runStatus as RunStatus)
    ? search.runStatus as RunStatus
    : 'all'
  const kind = Object.values(RunKinds).includes(search.runKind as RunKind)
    ? search.runKind as RunKind
    : 'all'
  const projectId = search.runProject ?? 'all'
  const window = Object.hasOwn(RUN_WINDOWS, search.runWindow ?? '')
    ? search.runWindow as keyof typeof RUN_WINDOWS
    : '30d'
  const query = search.runQuery ?? ''
  const since = useMemo(() => runSince(window), [window])

  const projectsQuery = useQuery({
    ...getApiV1ProjectsOptions({ client: heyClient }),
    enabled: !attention,
    initialData: initialDashboard?.projects.map(({ project }) => project),
    initialDataUpdatedAt: 0,
  })
  const allProjects = projectId === 'all'
  const project = allProjects ? undefined : projectsQuery.data?.find(item => item.id === projectId)
  const filters = {
    limit: RUN_LIMIT,
    since,
    kind: kind === 'all' ? undefined : kind,
    status: status === 'all' ? undefined : status,
  }
  const globalRuns = useQuery({
    ...getApiV1RunsOptions({ client: heyClient, query: filters }),
    enabled: !attention && allProjects,
    initialData: allProjects && status === 'all' && kind === 'all' && window === '30d' ? initialDashboard?.runs : undefined,
    initialDataUpdatedAt: 0,
    staleTime: RUNS_STALE_MS,
    refetchInterval: result => pollInterval(result.state.data),
  })
  const projectRequest = { client: heyClient, path: { name: project?.name ?? '' }, query: filters }
  const projectRuns = useQuery({
    queryKey: [...getApiV1ProjectsByNameRunsQueryKey(projectRequest), 'non-probe'],
    queryFn: async ({ signal }) => {
      // Project history is oldest first and includes probes. Widen a full
      // window only when probes have displaced checks that should be shown.
      for (let limit = RUN_LIMIT; ; limit *= 2) {
        const { data } = await getApiV1ProjectsByNameRuns({
          ...projectRequest, query: { ...filters, limit }, signal, throwOnError: true,
        })
        const eligible = data.filter(run => run.trigger !== RunTriggers.probe)
        if (data.length < limit || eligible.length >= RUN_LIMIT) return eligible.slice(-RUN_LIMIT).reverse()
      }
    },
    enabled: !attention && !!project,
    staleTime: RUNS_STALE_MS,
    refetchInterval: result => pollInterval(result.state.data),
  })
  const runsQuery = allProjects ? globalRuns : projectRuns
  const history = !allProjects && !project && projectsQuery.isError ? projectsQuery : runsQuery
  const triggerAllRunsMutation = useTriggerAllRuns()
  const [runAllOpen, setRunAllOpen] = useState(false)
  const runAllOpener = useRef<HTMLButtonElement | null>(null)

  const projectsById = useMemo(
    () => new Map((projectsQuery.data ?? []).map((project) => [project.id, project.displayName || project.name])),
    [projectsQuery.data],
  )
  const runs = useMemo(
    () => {
      return (runsQuery.data ?? []).map((run) => 'projectName' in run
        ? run as RunListItemVm
        : toRunListItem(run, projectsById.get(run.projectId) ?? 'Unknown project'))
    },
    [projectsById, runsQuery.data],
  )
  const normalizedQuery = query.trim().toLowerCase()
  const filteredRuns = runs.filter((run) => {
    if (status !== 'all' && run.status !== status) return false
    if (kind !== 'all' && run.kind !== kind) return false
    if (projectId !== 'all' && run.projectId !== projectId) return false
    if (!normalizedQuery) return true
    return [run.summary, run.projectName, run.kindLabel, run.statusDetail]
      .some((value) => value.toLowerCase().includes(normalizedQuery))
  })
  const table = useClientTable({ rows: filteredRuns })
  const tableRef = useRef<HTMLTableElement>(null)
  const selection = JSON.stringify([window, projectId, kind, status, query])
  const [previousSelection, setPreviousSelection] = useState(selection)
  if (previousSelection !== selection) {
    setPreviousSelection(selection)
    table.setPage(1)
  }
  const hasFilters = status !== 'all' || kind !== 'all' || projectId !== 'all' || query.trim() !== '' || window !== '30d'

  const setSearch = (patch: RunsSearch) => {
    void navigate({
      to: '/runs',
      search: (previous) => ({ ...previous, ...patch }),
      replace: true,
    })
  }

  if (!attention && projectsQuery.isLoading) {
    return (
      <div className="page-skeleton">
        <div className="page-skeleton-header">
          <div className="skeleton-text h-6 w-20" />
          <div className="skeleton-text-sm w-72" />
        </div>
        <div className="space-y-2">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="material-base p-3 flex items-center gap-3">
              <div className="flex-1 space-y-1.5">
                <div className="skeleton-text w-40" />
                <div className="skeleton-text-sm w-56" />
              </div>
              <div className="skeleton h-5 w-16 rounded-full" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  // Run all queues every project this credential can read, which is this list.
  const projectCount = projectsQuery.data?.length ?? 0

  const handleTriggerAll = async () => {
    try {
      await triggerAllRunsMutation.mutateAsync(undefined)
      setRunAllOpen(false)
    } catch {
      // Mutation hook surfaces the toast; the review stays open to retry or cancel.
    }
  }

  return (
    <div className="page-container">
      <div className="page-header">
        <div className="page-header-left">
          <h1 className="page-title">Runs</h1>
          {!attention && <p className="page-subtitle">Recent jobs across all projects.</p>}
        </div>
        <div className="page-header-right min-w-0 flex-wrap sm:shrink sm:justify-end">
          <Button type="button" size="sm" variant="ghost" onClick={() => setSearch({ runView: attention ? undefined : 'attention' })}>
            {attention ? 'All runs' : 'Needs attention'}
          </Button>
          {/* The review's confirm button carries the pending state, so this
              trigger stays enabled and takes focus back when the review closes. */}
          {!attention && !isEmbed() && (isDashboardManagedSweeps() ? <p className="text-copy-14 text-secondary">{MANAGED_SWEEPS_COPY}</p> : projectCount > 0 ? (
            <WriteButton
              type="button"
              variant="outline"
              size="sm"
              aria-haspopup="dialog"
              onClick={(event) => { runAllOpener.current = event.currentTarget; setRunAllOpen(true) }}
            >
              Run all projects
            </WriteButton>
          ) : null)}
        </div>
      </div>
      {!isEmbed() && !isDashboardManagedSweeps() ? (
        <RunAllConfirmation
          open={runAllOpen}
          projectCount={projectCount}
          pending={triggerAllRunsMutation.isPending}
          onOpenChange={setRunAllOpen}
          onConfirm={() => void handleTriggerAll()}
          onClosed={() => runAllOpener.current?.focus()}
        />
      ) : null}

      {attention ? <RunAttention /> : <section>
        <div className="run-filters" role="group" aria-label="Run filters">
          <input
            type="search"
            aria-label="Search runs"
            value={query}
            onChange={(event) => setSearch({ runQuery: event.target.value || undefined })}
            placeholder="Search runs or projects"
            className="run-filter-control"
          />
          <select
            aria-label="Filter runs by status"
            value={status}
            onChange={(event) => setSearch({ runStatus: event.target.value === 'all' ? undefined : event.target.value })}
            className="run-filter-control"
          >
            <option value="all">All statuses</option>
            {Object.values(RunStatuses).map((value) => <option key={value} value={value}>{toTitleCase(value)}</option>)}
          </select>
          <select
            aria-label="Filter runs by project"
            value={projectId}
            onChange={(event) => setSearch({ runProject: event.target.value === 'all' ? undefined : event.target.value })}
            className="run-filter-control"
          >
            <option value="all">All projects</option>
            {!allProjects && !project ? <option value={projectId}>Unavailable project</option> : null}
            {(projectsQuery.data ?? []).map((project) => <option key={project.id} value={project.id}>{project.displayName || project.name}</option>)}
          </select>
          <select
            aria-label="Filter runs by type"
            value={kind}
            onChange={(event) => setSearch({ runKind: event.target.value === 'all' ? undefined : event.target.value })}
            className="run-filter-control"
          >
            <option value="all">All run types</option>
            {Object.values(RunKinds).map((value) => <option key={value} value={value}>{formatTrackedRunKind(value)}</option>)}
          </select>
          <select
            aria-label="Filter runs by date range"
            value={window}
            onChange={(event) => setSearch({ runWindow: event.target.value === '30d' ? undefined : event.target.value })}
            className="run-filter-control"
          >
            {Object.entries(RUN_WINDOWS).map(([value, option]) => <option key={value} value={value}>{option.label}</option>)}
          </select>
          {hasFilters ? (
            <Button type="button" variant="ghost" onClick={() => setSearch({ runStatus: undefined, runKind: undefined, runProject: undefined, runWindow: undefined, runQuery: undefined })}>
              Clear filters
            </Button>
          ) : null}
        </div>

        {runsQuery.data?.length === RUN_LIMIT && !history.isError ? (
          <p className="my-3 text-copy-13 text-secondary">History and search cover only the latest {RUN_LIMIT.toLocaleString('en-US')} runs for these filters. Narrow the date range to see a smaller set.</p>
        ) : null}

        {history.isError ? (
          <Card className="surface-card empty-card">
            <h2>Run history unavailable</h2>
            <p>{extractErrorMessage(history.error)}</p>
            <Button variant="outline" onClick={() => void history.refetch()}>Try again</Button>
          </Card>
        ) : runsQuery.isLoading ? (
          <p className="py-4 text-copy-14 text-secondary" role="status">Loading runs…</p>
        ) : filteredRuns.length > 0 ? (
          <>
            <div className="data-table-wrapper">
              <table ref={tableRef} tabIndex={-1} className="data-table runs-table scroll-mt-24">
                <caption className="sr-only">Recent runs across projects</caption>
                <thead><tr>
                  <th scope="col">Run</th>
                  <th scope="col">Project</th>
                  <th scope="col">Status</th>
                  <th scope="col">Started</th>
                  <th scope="col">Duration</th>
                  <th scope="col">Trigger</th>
                </tr></thead>
                <tbody>{table.rows.map((run) => (
                  <tr key={run.id}>
                    <td>
                      <RunDetailLink run={run} projectName={projectsQuery.data?.find(project => project.id === run.projectId)?.name}
                        className="text-link text-label-14-strong text-left"
                        label={`View ${run.summary} for ${run.projectName}`}>
                        {run.kindLabel}
                      </RunDetailLink>
                    </td>
                    <td>
                      <span className="text-primary">{run.projectName}</span>
                      {run.location ? <span className="block text-copy-13 text-secondary">{run.location}</span> : null}
                    </td>
                    <td><div className="flex items-center gap-1.5">
                      <StatusBadge status={run.status} />
                      <InfoTooltip text={run.statusDetail} />
                    </div></td>
                    <td className="whitespace-nowrap tabular-nums">{run.startedAt}</td>
                    <td className="whitespace-nowrap tabular-nums">{run.duration}</td>
                    <td className="whitespace-nowrap">{run.triggerLabel}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            <DataTablePagination
              page={table.page}
              pageSize={table.pageSize}
              visibleRows={table.rows.length}
              totalRows={table.totalRows}
              itemLabel="runs"
              onPageChange={page => {
                table.setPage(page)
                tableRef.current?.focus({ preventScroll: true })
                tableRef.current?.scrollIntoView?.({ block: 'start' })
              }}
            />
          </>
        ) : (
          <Card className="surface-card empty-card">
            <h2>{hasFilters ? 'No runs match these filters' : 'No recent runs'}</h2>
            <p>{hasFilters ? 'Change or clear the filters to see more runs.' : 'Start a check from a project, or choose a wider date range.'}</p>
          </Card>
        )}
      </section>}
    </div>
  )
}
