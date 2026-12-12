import { Suspense, useEffect, useMemo, useState } from 'react'
import { ChartSpline, ChevronRight, Plus } from 'lucide-react'
import { lazyRouteComponent, Link } from '@tanstack/react-router'
import { useQueries } from '@tanstack/react-query'
import { getApiV1ProjectsByNameVisibilityReport } from '@canonry/canonry-api-client'
import { getApiV1ProjectsByNameVisibilityReportQueryKey } from '@canonry/canonry-api-client/react-query'
import { MetricsWindowPicker } from '../components/shared/MetricsWindowPicker.js'
import { formatDate, formatPercent, RatioUnits, windowCutoff } from '@canonry/canonry-contracts'

import { excludedAnswersLabel, type ExcludedAnswerCounts } from '../lib/format-helpers.js'
import { Button } from '../components/ui/button.js'
import { DataTablePagination, DataTableSearch, useClientTable } from '../components/shared/DataTableControls.js'
import { SegmentedRadioGroup } from '../components/shared/SegmentedRadioGroup.js'
import { Card } from '../components/ui/card.js'
import { SentimentOverviewMetric, showsSentimentOverview } from '../components/shared/SentimentOverviewMetric.js'
import { StatusBadge } from '../components/shared/StatusBadge.js'
import { ToneBadge } from '../components/shared/ToneBadge.js'
import { CHECKING_HEALTH_SNAPSHOT, buildSystemHealthCards, serviceStatusTooltip, systemHealthNeedingAttention } from '../lib/health-helpers.js'
import { heyClient, isEmbed, isPublicDemo } from '../api.js'
import { useDashboardOverview as useDashboard } from '../queries/use-dashboard-overview.js'
import { useHealth } from '../queries/use-health.js'
import { RunDetailLink } from '../components/shared/RunDetailLink.js'
import { useAccount } from '../contexts/account-context.js'
import { useInitialDashboard } from '../contexts/dashboard-context.js'
import type { PortfolioProjectVm } from '../view-models.js'

const signals = [
  { value: 'mentionCoverage', label: 'Mentioned' },
  { value: 'citationCoverage', label: 'Cited' },
] as const
type Signal = typeof signals[number]['value']

function nonBrand(project: PortfolioProjectVm, signal: Signal) {
  return project.mentionPopulations?.find(population => population.queryClass === 'non-brand')?.[signal]
}

function Exclusions({ value, signal }: { value?: ExcludedAnswerCounts; signal: Signal }) {
  const label = value && excludedAnswersLabel(value, signal === 'mentionCoverage' ? 'mentioned' : 'cited')
  return label ? <span className="block max-w-prose text-copy-13 text-secondary">{label}</span> : null
}

const periods = ['7d', '30d', '90d', 'all'] as const
const TrendPlot = lazyRouteComponent(() => import('../components/shared/ChartPrimitives.js'), 'ProjectTrendPlot')

/** History is opt-in. Slots keep their color and never expand to every project on the account. */
function ProjectTrends({ projects, signal, initial, revisions }: {
  revisions: ReadonlyMap<string, number>
  projects: PortfolioProjectVm[]
  signal: Signal
  initial: string[]
}) {
  const [slots, setSlots] = useState(initial)
  const [period, setPeriod] = useState<typeof periods[number]>('30d')
  const from = useMemo(() => windowCutoff(period) ?? undefined, [period])
  const selected = slots.map(id => projects.find(p => p.project.id === id))
  const pinned = selected.flatMap((item, slot) => item ? [{ item, slot }] : [])
  const reports = useQueries({
    queries: pinned.map(({ item }) => {
      const request = {
        client: heyClient, path: { name: item.project.name },
        query: { scope: 'project', queryClass: 'non-brand', limit: 1, from },
      } as const
      return {
        queryKey: [...getApiV1ProjectsByNameVisibilityReportQueryKey(request), item.project.id, revisions.get(item.project.id)],
        queryFn: async ({ signal: abort }: { signal: AbortSignal }) =>
          (await getApiV1ProjectsByNameVisibilityReport({ ...request, signal: abort, throwOnError: true })).data,
        retry: false,
      }
    }),
  })
  const series = pinned.map(({ item, slot }, index) => {
    const read = reports[index]!
    const report = read.data
    const unsupported = report?.selection.availability.state === 'unsupported'
    const history = report && !unsupported && !read.isError
      ? report.populations.find(population => population.queryClass === 'non-brand')?.trend ?? []
      : []
    const label = item.project.displayName || item.project.name
    return {
      slot, label, read, unsupported,
      points: history.map(point => ({
        time: Date.parse(point.createdAt), ...point[signal],
        continuity: point.continuity.state, runId: point.runId,
      })),
    }
  })
  const metric = signal === 'mentionCoverage' ? 'Mentioned' : 'Cited'
  const title = metric + ' · non-brand queries'
  return (
    <section className="material-base my-4 min-w-0 p-4 sm:p-5" aria-label="Project trends">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-heading-16 text-heading">Project trends</h2>
          <p className="mt-1 text-label-13 text-secondary">{title}</p>
        </div>
        <MetricsWindowPicker label="Project trend period" windows={periods} formatOption={window => window === 'all' ? 'Latest 100' : window} value={period} onChange={setPeriod} />
      </div>
      <p className="mt-2 text-copy-13 text-secondary">Up to 100 recent runs per project. Gaps mark missing or incomparable results.</p>
      <div className="my-4 flex flex-wrap items-start gap-x-5 gap-y-3">
        {slots.map((_, slot) => {
          const current = selected[slot]
          const entry = series.find(item => item.slot === slot)
          const last = entry?.points.at(-1)
          return <div key={slot} className="min-w-0 max-w-full">
            <div className="flex min-w-0 items-center gap-2">
              <span aria-hidden="true" className="size-2.5 shrink-0 rounded-sm" style={{ background: trendColor(slot) }} />
              <select className="h-8 min-w-0 max-w-48 rounded-md border border-default bg-bg px-2 text-label-13 text-primary"
                aria-label={`Project for line ${slot + 1}`} value={current?.project.id ?? ''}
                onChange={event => setSlots(slots.map((id, i) => slot === i ? event.target.value : id))}>
                <option value="" disabled={Boolean(current) && pinned.length === 1}>{current ? 'Remove line' : 'Choose project'}</option>
                {projects.map(({ project }) => <option key={project.id} value={project.id} disabled={slots.includes(project.id) && project.id !== current?.project.id}>
                  {project.displayName || project.name} · {project.canonicalDomain}
                </option>)}
              </select>
              {entry && <span className="text-label-13-strong tabular-nums" aria-live="polite">
                {entry.read.isPending ? 'Loading…' : entry.read.isError ? <Button variant="ghost" size="sm" onClick={() => { void entry.read.refetch() }}>Retry</Button>
                  : entry.unsupported ? 'Older plan'
                  : last?.rate != null ? formatPercent(last.rate, RatioUnits.fraction) : 'Not measured'}
                <span className="sr-only"> {entry.label} · {title}</span>
              </span>}
            </div>
            {entry?.unsupported && <p className="text-copy-13 text-secondary">This plan does not support trend reports.</p>}
            <Exclusions value={last} signal={signal} />
          </div>
        })}
      </div>
      {series.some(entry => entry.points.some(point => point.rate != null)) ? <>
        <Suspense fallback={<div className="h-48" aria-busy="true" />}>
          <TrendPlot label={title} series={series.map(entry => ({ ...entry, color: trendColor(entry.slot) }))} />
        </Suspense>
        <details className="mt-3 text-copy-13 text-secondary">
          <summary className="w-fit cursor-pointer text-label-13">Check dates and values</summary>
          <div className="mt-3 overflow-x-auto">
            <table className="evidence-table">
              <thead><tr><th>Project</th><th>Check</th><th>{title}</th><th>Comparison</th></tr></thead>
              <tbody>{series.map(entry => entry.points.map(point => (
                <tr key={`${entry.slot}-${point.runId}`}>
                  <td>{entry.label}</td><td>{new Date(point.time).toLocaleString()}</td>
                  <td>{point.rate == null ? 'Not measured' : formatPercent(point.rate, RatioUnits.fraction)}
                    {point.denominator != null && point.numerator != null && ` · ${point.numerator} of ${point.denominator} answers`}
                    <Exclusions value={point} signal={signal} />
                  </td>
                  <td>{point.continuity.replaceAll('-', ' ')}</td>
                </tr>
              )))}</tbody>
            </table>
          </div>
        </details>
      </> : <p role="status" className="text-copy-14 text-secondary">
        {reports.some(read => read.isPending) ? 'Loading saved checks…'
          : reports.some(read => read.isError) ? 'Some checks could not be loaded. Retry the affected project.'
          : !pinned.length ? 'Choose a project to see its trend.'
          : series.every(entry => entry.unsupported) ? 'Choose a project with a supported plan.'
          : 'No measured results for this selection.'}
      </p>}
    </section>
  )
}

function trendColor(slot: number) {
  return ['var(--chart-series-5)', 'var(--chart-series-2)', 'var(--chart-series-1)'][slot]
}

function OverviewProjectCard({
  signal,
  project,
  sentimentColumn,
  competitorsSet,
  pending,
}: {
  signal: Signal
  pending: boolean
  project: PortfolioProjectVm
  /** The list reserves the Sentiment column for every row when any row shows it, so Mentioned and Competitor pressure line up across rows. */
  sentimentColumn: boolean
  /**
   * Whether the project tracks any competitors, from the same overview read as
   * its pressure figure; undefined when unknown. With none, the API's "None"
   * would read as no threat rather than nothing to compare.
   */
  competitorsSet: boolean | undefined
}) {
  const coverage = nonBrand(project, signal)
  const mentioned = signal === 'mentionCoverage'
  const label = mentioned ? 'Mentioned' : 'Cited'
  const otherPopulations = project.mentionPopulations?.filter(population => population.queryClass !== 'non-brand' && population.answerCount > 0) ?? []
  const counts = coverage?.numerator != null && coverage.denominator != null && coverage.denominator > 0 ? `${coverage.numerator} of ${coverage.denominator} answers` : 'Not measured'
  const caption = project.providerCoverage ? `${counts} · ${project.providerCoverage}` : counts
  return (
    <div className={`project-row relative${sentimentColumn ? ' project-row-with-sentiment' : ''}`}>
      <div className="project-row-primary">
        <Link
          to="/projects/$projectName"
          params={{ projectName: project.project.name }}
          aria-label={`Open ${project.project.displayName || project.project.name}`}
          className="after:absolute after:inset-0 after:rounded-md focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-mono-400"
        >
          <p className="project-name [overflow-wrap:anywhere]">{project.project.displayName || project.project.name}</p>
          <p className="project-domain [overflow-wrap:anywhere]">{project.project.canonicalDomain}</p>
        </Link>
        {otherPopulations.map(population => <details key={population.queryClass} className="relative z-10 mt-2 w-fit text-copy-13 text-secondary">
          <summary className="cursor-pointer rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400">{population.queryClass === 'branded' ? 'Branded queries' : 'Unclassified queries'}</summary>
          <p className="mt-1">{population[signal].rate === null ? 'Not measured' : formatPercent(population[signal].rate, RatioUnits.fraction)}<span className="sr-only"> · {population.queryClass} queries</span>{population[signal].numerator !== null && population[signal].denominator !== null ? ` · ${population[signal].numerator} of ${population[signal].denominator} answers` : ''}</p>
          <Exclusions value={population[signal]} signal={signal} />
        </details>)}
      </div>
      {pending ? Array.from({ length: sentimentColumn ? 3 : 2 }, (_, index) => (
        <div key={index} className="project-row-stat" aria-busy="true">
          <div className="metric-inline-block">
            <div className="skeleton-text-sm w-24" />
            <div className="skeleton-text w-16" />
          </div>
        </div>
      )) : <>
        <div className="project-row-stat">
          <div className="metric-inline-block">
            <p className="metric-inline-label">{label} · non-brand</p>
            <p className={`metric-inline-value flex items-center gap-3${project.providerCoverage ? ' text-caution-400' : ''}`}>
              {coverage?.rate == null ? 'Not measured' : formatPercent(coverage.rate, RatioUnits.fraction)}
              <span className="sr-only"> · non-brand queries</span>
              {coverage?.rate != null && (
                <span className="hidden h-1.5 min-w-12 flex-1 overflow-hidden rounded bg-surface-active sm:block" aria-hidden="true">
                  <span className={`block h-full origin-left ${mentioned ? 'bg-chart-series-2' : 'bg-positive-400'}`} style={{ transform: `scaleX(${coverage.rate})` }} />
                </span>
              )}
            </p>
            <p
              className={`metric-inline-caption${project.providerCoverage ? ' text-caution' : ''}`}
              title={caption}
            >
              {project.providerCoverage && <span className="sr-only">Partial check: </span>}{caption}
            </p>
            <Exclusions value={coverage} signal={signal} />
          </div>
        </div>
        <div className="project-row-stat">
          <div className="metric-inline-block">
            <p className="metric-inline-label">Competitor pressure</p>
            {/* A state, not a figure: the smaller label preset keeps it on one
                line in the 9rem column. */}
            {project.hasMeasurement !== false && competitorsSet === false
              ? <p className="metric-inline-value text-label-14 text-secondary">No competitors set</p>
              : <p className="metric-inline-value">{project.hasMeasurement === false ? 'Not measured' : project.competitorPressureLabel}</p>}
            {/* Empty caption slot, always rendered (not conditionally omitted) so
                this cell keeps the same three-row template as the "Mentioned"
                cell above — that's what keeps the two VALUES on a shared
                baseline when `.project-row` centers each stat cell. */}
            <p className="metric-inline-caption" aria-hidden="true"></p>
          </div>
        </div>
        {showsSentimentOverview(project.sentiment)
          ? <SentimentOverviewMetric value={project.sentiment} />
          : sentimentColumn && <div className="project-row-stat" aria-hidden="true" data-sentiment-placeholder />}
      </>}
      <span className="project-row-link">
        <ChevronRight className="h-4 w-4 text-muted" />
      </span>
    </div>
  )
}

export function OverviewPage() {
  const { isAdmin, canWrite } = useAccount()
  const canCreate = isAdmin && canWrite && !isEmbed() && !isPublicDemo()
  const contextDashboard = useInitialDashboard()
  const [signal, setSignal] = useState<Signal>('mentionCoverage')
  const [sort, setSort] = useState('default')
  const [trends, setTrends] = useState<string[] | null>(null)
  const { dashboard, isLoading, isError, pendingProjectIds, overviewRevisions, activityLoading, activityError, refetch } = useDashboard()
  const safeDashboard = dashboard ?? contextDashboard?.dashboard

  const projects = safeDashboard?.portfolioOverview.projects ?? []
  const sorted = sort === 'default' ? projects : [...projects].sort((a, b) => {
    if (sort === 'name') return (a.project.displayName || a.project.name).localeCompare(b.project.displayName || b.project.name)
    const left = nonBrand(a, signal)?.rate
    const right = nonBrand(b, signal)?.rate
    if (left == null) return right == null ? 0 : 1
    if (right == null) return -1
    return sort === 'high' ? right - left : left - right
  })
  const table = useClientTable({
    rows: sorted, pageSize: 8,
    getSearchText: ({ project }) => [project.name, project.displayName, project.canonicalDomain].join(' '),
  })

  // Every hook has to run on every render, so they all sit above the skeleton
  // return. React identifies hooks by call order, so a return placed between
  // two of them changes the count from one render to the next and throws
  // "rendered more hooks than during the previous render". The embed shell has
  // no server-rendered dashboard to fall back on, so it always takes the
  // skeleton branch first and hit this on every cold load.
  const enableLiveStatus = !contextDashboard
  const healthQuery = useHealth(enableLiveStatus, contextDashboard?.health, Boolean(safeDashboard) && !isLoading)
  // TanStack Query clears a failed read's error while it retries, so keep the
  // failure on screen until data arrives. Otherwise each retry, the polling
  // ones included, swaps it for the skeleton and drops focus from Retry.
  const [loadFailed, setLoadFailed] = useState(false)
  useEffect(() => {
    if (safeDashboard) setLoadFailed(false)
    else if (isError) setLoadFailed(true)
  }, [isError, safeDashboard])

  if ((isError || loadFailed) && !safeDashboard) {
    return (
      <div className="page-container">
        <div className="page-header">
          <div className="page-header-left">
            <h1 className="page-title">Overview unavailable</h1>
            <p className="page-subtitle">Canonry could not load the project list.</p>
          </div>
        </div>
        <div className="max-w-xl rounded-md border border-negative bg-negative-soft p-4" role="alert">
          <p className="text-copy-14-strong text-heading">Your projects have not been changed.</p>
          <p className="mt-1 text-copy-14 text-secondary">Check the connection or sign in again, then retry.</p>
          <Button type="button" variant="secondary" className="mt-4" onClick={() => { void refetch() }}>
            Retry loading projects
          </Button>
        </div>
      </div>
    )
  }

  if (!safeDashboard || isLoading) {
    return (
      <div className="page-skeleton">
        <div className="page-skeleton-header">
          <div className="skeleton-text h-6 w-32" />
          <div className="skeleton-text-sm w-64" />
        </div>
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <div key={i} className="material-base p-4 flex items-center gap-4">
              <div className="flex-1 space-y-2">
                <div className="skeleton-text w-36" />
                <div className="skeleton-text-sm w-48" />
              </div>
              <div className="skeleton-text w-16" />
              <div className="skeleton-text w-16" />
              <div className="skeleton h-8 w-20 rounded" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  const model = safeDashboard.portfolioOverview
  const waitingForSummaries = pendingProjectIds.size > 0
  const sentimentColumn = waitingForSummaries || model.projects.some(project => showsSentimentOverview(project.sentiment))
  // Each project's tracked competitors come from the same overview read as
  // its pressure figure, one row per competitor the project tracks.
  const competitorsByProject = new Map(safeDashboard.projects.map(entry => [entry.project.id, entry.competitors]))
  // "What changed" rows arrive built from each project's overview `whatChanged`
  // and the run list's runs in progress (`build-dashboard.ts`).
  const attentionItems = model.attentionItems

  const healthSnapshot = healthQuery.data ?? contextDashboard?.health ?? CHECKING_HEALTH_SNAPSHOT
  // Infrastructure shows only what needs a person; Settings lists every service.
  const systemHealth = systemHealthNeedingAttention(
    buildSystemHealthCards(model.systemHealth.filter(card => isAdmin || card.id === 'api' || card.id === 'worker'), healthSnapshot, safeDashboard.settings),
    healthSnapshot,
  )

  return (
    <div className="page-container">
      <div className="page-header">
        <div className="page-header-left">
          <h1 className="page-title">Overview</h1>
          <p className="page-subtitle">{projects.length === 1 ? '1 project' : `${projects.length} projects`} · Latest check for each project</p>
        </div>
        {canCreate && projects.length > 0 && (
          <Button asChild className="self-start"><Link to="/setup" search={{ experience: 'platform' }}>
            <Plus className="size-4" aria-hidden="true" />Add project
          </Link></Button>
        )}
      </div>

      {model.projects.length > 0 ? (
        <section aria-label="Compare projects" className="border-y border-default">
          <div className="flex flex-wrap items-center gap-2 border-b border-subtle py-4">
            <SegmentedRadioGroup<Signal> label="Compare non-brand queries" value={signal} options={signals}
              onChange={value => { setSignal(value); table.setPage(1) }} />
            {!isEmbed() && <Button type="button" variant="ghost" size="sm" aria-expanded={Boolean(trends)}
              onClick={() => setTrends(trends ? null : Array.from({ length: Math.min(3, projects.length) }, (_, index) => table.rows[index]?.project.id ?? ''))}
              disabled={!trends && table.rows.length === 0}>
              <ChartSpline aria-hidden="true" className="size-4" />
              {trends ? 'Hide trends' : 'Compare trends'}
            </Button>}
            <DataTableSearch className="min-w-40 flex-1 max-sm:basis-1/2 sm:ml-auto sm:max-w-64" label="Filter project list"
              placeholder="Filter projects" value={table.query} onChange={table.setQuery} />
            <select aria-label="Sort projects" value={sort} className="h-9 rounded-md border border-default bg-bg px-2 text-label-14 text-primary"
              onChange={event => { setSort(event.target.value); table.setPage(1) }}>
              <option value="default">Sort by</option>
              <option value="name">Project name</option>
              <option value="high">Highest rate</option>
              <option value="low">Lowest rate</option>
            </select>
          </div>
          {trends && !isEmbed() && <ProjectTrends projects={projects} signal={signal} initial={trends} revisions={overviewRevisions} />}
          {trends && <h2 className="mt-6 text-heading-16 text-heading">Latest checks</h2>}
          {table.rows.length === 0 && <p role="status" className="py-6 text-copy-14 text-secondary">No projects match your search.</p>}
          {table.rows.map((project) => {
            const competitors = competitorsByProject.get(project.project.id)
            return (
              <OverviewProjectCard
                key={project.project.id}
                signal={signal}
                project={project}
                pending={pendingProjectIds.has(project.project.id)}
                sentimentColumn={sentimentColumn}
                competitorsSet={project.competitorCount !== undefined ? project.competitorCount > 0 : competitors ? competitors.length > 0 : undefined}
              />
            )
          })}
          {table.totalPages > 1 && <DataTablePagination page={table.page} pageSize={table.pageSize}
            visibleRows={table.rows.length} totalRows={table.totalRows} onPageChange={table.setPage}
            itemLabel="projects" className="mb-3" />}
        </section>
      ) : (
        <Card className="surface-card empty-card">
          <h3>{model.emptyState?.title ?? 'No projects yet'}</h3>
          <p className="supporting-copy">{model.emptyState?.detail}</p>
          {canCreate && <Button size="sm" asChild>
            <Link to={model.emptyState?.ctaHref === '/setup' || !model.emptyState?.ctaHref ? '/setup' : '/'}>
              {model.emptyState?.ctaLabel ?? 'Launch setup'}
            </Link>
          </Button>}
        </Card>
      )}

      <div className="overview-secondary-grid">
        {waitingForSummaries ? (
          <section className="overview-secondary-section" aria-busy="true"><div className="skeleton-text w-32" /></section>
        ) : attentionItems.length > 0 && (
          <section className="overview-secondary-section">
            <div className="section-head section-head-inline">
              <div>
                <h2 className="section-title-sm">What changed</h2>
              </div>
            </div>
            <div className="attention-list attention-list-scrollable">
              {attentionItems.map((item) =>
                item.href ? (
                  <Link
                    key={item.id}
                    to={item.href}
                    className={`attention-item attention-item-${item.tone}`}
                  >
                    <div>
                      <p className="attention-title">{item.title}</p>
                      <p className="attention-detail">{item.detail}</p>
                    </div>
                    {item.actionLabel && <span className="attention-action">{item.actionLabel}</span>}
                  </Link>
                ) : (
                  <div
                    key={item.id}
                    className={`attention-item attention-item-static attention-item-${item.tone}`}
                  >
                    <div>
                      <p className="attention-title">{item.title}</p>
                      <p className="attention-detail">{item.detail}</p>
                    </div>
                    {item.actionLabel && <span className="attention-action">{item.actionLabel}</span>}
                  </div>
                ),
              )}
            </div>
          </section>
        )}

        <section className="overview-secondary-section">
          <div className="section-head section-head-inline">
            <div>
              <h2 className="section-title-sm">Activity</h2>
            </div>
          </div>
          <div className="compact-stack compact-stack-scrollable">
            {activityError ? (
              <div role="alert">
                <p className="text-copy-14 text-secondary">Recent jobs could not be loaded.</p>
                <Button type="button" variant="secondary" className="mt-3" onClick={() => { void refetch() }}>Retry loading activity</Button>
              </div>
            ) : activityLoading ? (
              <p className="supporting-copy" role="status">Loading recent jobs…</p>
            ) : model.recentRuns.length > 0 ? (
              model.recentRuns.map((run) => (
                <RunDetailLink key={run.id} run={run} projectName={model.projects.find(project => project.project.id === run.projectId)?.project.name} className="compact-run">
                  <div>
                    <p className="compact-run-title">{run.projectName}</p>
                    {/* Each location's sweep is its own job, so its row names the location. */}
                    <p className="compact-run-detail">{run.location ? `${run.summary} · ${run.location}` : run.summary}</p>
                  </div>
                  <StatusBadge status={run.status} />
                </RunDetailLink>
              ))
            ) : (
              <p className="supporting-copy">
                {model.activitySince ? `No failed or running jobs since ${formatDate(model.activitySince)}.` : 'No failed or running jobs.'}
                {/* An embed may not allow the Runs view. */}
                {!isEmbed() && <> <Link to="/runs" className="text-link">All runs</Link></>}
              </p>
            )}
          </div>
        </section>
      </div>

      {systemHealth.length > 0 && <section className="page-section">
        <div className="section-head section-head-inline">
          <div>
            <h2 className="section-title-sm">Infrastructure</h2>
          </div>
        </div>
        <div className="divide-y divide-default border-y border-default">
          {systemHealth.map(({ card: item, serviceStatus }) => {
            const visibleDetail = serviceStatus ? serviceStatusTooltip(serviceStatus) : item.meta

            return (
              <div key={item.id} className="flex items-start justify-between gap-4 py-3">
                <div>
                  <p className="text-copy-14-strong text-heading">{item.label}</p>
                  {visibleDetail && <p className="mt-1 text-copy-14 text-secondary">{visibleDetail}</p>}
                </div>
                <ToneBadge tone={item.tone} title={serviceStatus ? serviceStatusTooltip(serviceStatus) : item.meta}>
                  {item.detail}
                </ToneBadge>
              </div>
            )
          })}
        </div>
      </section>}
    </div>
  )
}
