import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { CalendarDays, ChevronDown, ChevronRight, CircleCheck, Plus, TableProperties } from 'lucide-react'
import { lazyRouteComponent, Link } from '@tanstack/react-router'
import { useQueries } from '@tanstack/react-query'
import { getApiV1ProjectsByNameVisibilityReport } from '@canonry/canonry-api-client'
import { getApiV1ProjectsByNameVisibilityReportQueryKey } from '@canonry/canonry-api-client/react-query'
import { ReportFrame } from '../components/shared/ReportFrame.js'
import { InfoTooltip } from '../components/shared/InfoTooltip.js'
import { formatDate, formatPercent, RatioUnits, whatChangedReportsGains, windowCutoff } from '@canonry/canonry-contracts'

import { excludedAnswersLabel, type ExcludedAnswerCounts } from '../lib/format-helpers.js'
import { Button } from '../components/ui/button.js'
import { DataTablePagination, DataTableSearch, useClientTable } from '../components/shared/DataTableControls.js'
import { SegmentedRadioGroup } from '../components/shared/SegmentedRadioGroup.js'
import { Card } from '../components/ui/card.js'
import { ProjectMark, projectMarkColor } from '../components/shared/ProjectMark.js'
import { SentimentOverviewMetric } from '../components/shared/SentimentOverviewMetric.js'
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

const periods = ['7d', '14d', '30d', '90d', 'all'] as const
const periodLabels = { '7d': 'Last 7 days', '14d': 'Last 14 days', '30d': 'Last 30 days', '90d': 'Last 90 days', all: 'Latest 100' }
const TrendPlot = lazyRouteComponent(() => import('../components/shared/ChartPrimitives.js'), 'ProjectTrendPlot')

/** Line choices belong to the chart, independent of project search, sorting and pagination. */
function ProjectTrends({ projects, revisions, pending }: {
  pending: ReadonlySet<string>
  revisions: ReadonlyMap<string, number>
  projects: PortfolioProjectVm[]
}) {
  const [signal, setSignal] = useState<Signal>('mentionCoverage')
  const [choices, setChoices] = useState<string[] | null>(null)
  const [hidden, setHidden] = useState<string[]>([])
  const [showChecks, setShowChecks] = useState(false)
  const [period, setPeriod] = useState<typeof periods[number]>('30d')
  const from = useMemo(() => windowCutoff(period) ?? undefined, [period])
  const pinned = projects.slice(0, 3).map((item, slot) => {
    const choice = choices?.[slot]
    return projects.find(p => p.project.id === choice) ?? item
  })
  // Deleted selections can leave a duplicate default. Fall back to distinct
  // projects, and never let a disappearing line hide the remaining chart.
  const selected = new Set(pinned.map(item => item.project.id)).size === pinned.length ? pinned : projects.slice(0, 3)
  const hiddenIds = selected.every(item => hidden.includes(item.project.id)) ? [] : hidden
  const enabled = selected.filter(item => !hiddenIds.includes(item.project.id))
  const reports = useQueries({
    queries: selected.map(item => {
      const request = {
        client: heyClient, path: { name: item.project.name },
        query: { scope: 'project', queryClass: 'non-brand', limit: 1, from },
      } as const
      return {
        queryKey: [...getApiV1ProjectsByNameVisibilityReportQueryKey(request), item.project.id, revisions.get(item.project.id)],
        queryFn: async ({ signal: abort }: { signal: AbortSignal }) => {
          const { data } = await getApiV1ProjectsByNameVisibilityReport({ ...request, signal: abort, throwOnError: true })
          // A missing or differently scoped report must only fail this line.
          if (data.selection.queryClass !== request.query.queryClass || data.selection.scope.kind !== request.query.scope
            || data.selection.market || data.selection.provider || data.selection.model || data.selection.location.kind !== 'all') {
            throw new Error('Project trend unavailable for the selected scope.')
          }
          return {
            unsupported: data.selection.availability.state === 'unsupported',
            trend: data.populations.find(population => population.queryClass === 'non-brand')?.trend ?? [],
          }
        },
        // An overview can still be resolving while the project list is ready.
        enabled: !pending.has(item.project.id),
        retry: false,
      }
    }),
  })
  const series = selected.map((item, slot) => {
    const read = reports[slot]!
    const report = read.data
    const unsupported = report?.unsupported
    const history = report && !unsupported && !read.isError ? report.trend : []
    const label = item.project.displayName || item.project.name
    return {
      slot, label, read, unsupported, item, color: projectMarkColor(projects.indexOf(item)),
      points: history.map(point => ({
        time: Date.parse(point.createdAt), ...point[signal],
        continuity: point.continuity.state, runId: point.runId,
      })),
    }
  })
  const plotted = series.filter(entry => enabled.includes(entry.item))
  const checks = useClientTable({
    rows: showChecks ? plotted.flatMap(({ slot, label, points }) => points.map(point => ({ slot, label, point })))
      .sort((a, b) => b.point.time - a.point.time) : [],
    pageSize: 10,
  })
  const metric = signal === 'mentionCoverage' ? 'Mentioned' : 'Cited'
  const title = metric + ' · non-brand queries'
  return (
    <section className="mb-6" aria-label="Project trends">
      <ReportFrame>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-1.5">
              <h2 className="text-heading-16 text-heading">Project trends</h2>
              <InfoTooltip text="Up to 100 recent runs per project. Gaps mark missing or incomparable results. Choose up to three projects to compare." />
            </div>
            <p className="mt-1 text-label-13 text-secondary">Non-brand queries</p>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 max-sm:w-full">
            <Button variant="ghost" size="sm" className="size-8 px-0 aria-expanded:bg-surface-active aria-expanded:text-heading pointer-coarse:min-w-11"
              aria-label="Check dates and values" title="Check dates and values" aria-expanded={showChecks} onClick={() => { setShowChecks(!showChecks); checks.setPage(1) }}>
              <TableProperties aria-hidden size={16} />
            </Button>
            <SegmentedRadioGroup<Signal> className="project-trend-signal" label="Compare non-brand queries" value={signal} options={signals} onChange={setSignal} />
            <label className="relative inline-flex items-center gap-2 rounded-md border border-default px-2 text-label-13 text-primary hover:bg-surface-hover focus-within:ring-2 focus-within:ring-mono-500 sm:px-3">
              <CalendarDays aria-hidden className="max-[24rem]:hidden" size={15} />
              <span className="flex h-8 items-center pointer-coarse:min-h-11">{periodLabels[period]}</span>
              <ChevronDown aria-hidden size={14} />
              <select className="absolute inset-0 w-full cursor-pointer opacity-0" aria-label="Project trend period" value={period}
                onChange={event => { setPeriod(event.currentTarget.value as typeof periods[number]); checks.setPage(1) }}>
                {periods.map(value => <option key={value} value={value}>{periodLabels[value]}</option>)}
              </select>
            </label>
          </div>
        </div>
        <div className="my-3 grid min-w-0 gap-x-6 sm:flex sm:flex-wrap sm:items-start">
          {series.map(entry => {
            const { project } = entry.item
            const last = entry.points.at(-1)
            const checked = enabled.includes(entry.item)
            const locked = checked && enabled.length === 1
            return <div key={entry.slot} className="min-w-0 max-w-full">
              <div className="flex min-w-0 items-center gap-1.5 text-label-13">
                <label className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-sm py-1.5 text-secondary hover:text-heading focus-within:ring-2 focus-within:ring-mono-500 pointer-coarse:min-h-11">
                  <input type="checkbox" className="size-3.5 shrink-0 cursor-pointer" style={{ accentColor: entry.color }}
                    checked={checked} aria-disabled={locked} aria-label={`Show ${entry.label} on chart`}
                    onChange={() => {
                      if (locked) return
                      setHidden(checked ? [...hiddenIds, project.id] : hiddenIds.filter(id => id !== project.id))
                      checks.setPage(1)
                    }} />
                  {series.some(other => other !== entry && other.color === entry.color) &&
                    <svg width="22" height="8" aria-hidden="true"><line x1="0" x2="22" y1="4" y2="4" stroke={entry.color} strokeWidth={2} strokeDasharray={[undefined, '6 4', '2 4'][entry.slot]} /></svg>}
                  <span className="max-w-64 truncate" title={entry.label}>{entry.label}</span>
                </label>
                {projects.length > 3 && <label className="relative flex size-6 shrink-0 items-center justify-center rounded-sm text-secondary hover:text-heading focus-within:ring-2 focus-within:ring-mono-500 pointer-coarse:size-11">
                  <ChevronDown aria-hidden size={14} />
                  <select className="absolute inset-0 w-full cursor-pointer opacity-0"
                    aria-label={`Project for line ${entry.slot + 1}`} value={project.id}
                    onChange={event => {
                      const next = event.target.value
                      setChoices(selected.map(({ project: p }, i) => entry.slot === i ? next : p.id))
                      setHidden(hiddenIds.filter(id => id !== next))
                      checks.setPage(1)
                    }}>
                    {projects.map(candidate => <option key={candidate.project.id} value={candidate.project.id} disabled={selected.includes(candidate) && candidate !== entry.item}>
                      {candidate.project.displayName || candidate.project.name} · {candidate.project.canonicalDomain}
                    </option>)}
                  </select>
                </label>}
                <span className={`shrink-0 text-label-13-strong tabular-nums max-sm:ml-auto ${checked ? 'text-heading' : 'text-secondary'}`} aria-live="polite">
                  {entry.read.isPending ? 'Loading…' : entry.read.isError ? <Button variant="ghost" size="sm" aria-label={`Retry trend for ${entry.label}`} onClick={() => { void entry.read.refetch() }}>Retry</Button>
                    : entry.unsupported ? 'Older plan'
                    : last?.rate != null ? formatPercent(last.rate, RatioUnits.fraction) : 'Not measured'}
                  <span className="sr-only"> {entry.label} · {title}</span>
                </span>
              </div>
              {entry.unsupported && <p className="text-copy-13 text-secondary">This plan does not support trend reports.</p>}
              <Exclusions value={last} signal={signal} />
            </div>
          })}
        </div>
        {plotted.some(entry => entry.points.some(point => point.rate != null)) ? (
          <Suspense fallback={<div className="h-54" aria-busy="true" />}>
            <TrendPlot label={title} series={plotted} />
          </Suspense>
        ) : <p role="status" className="text-copy-14 text-secondary">
          {plotted.some(entry => entry.read.isPending) ? 'Loading saved checks…'
            : plotted.some(entry => entry.read.isError) ? 'Some checks could not be loaded. Retry the affected project.'
            : plotted.every(entry => entry.unsupported) ? 'Choose a project with a supported plan.'
            : 'No measured results for this selection.'}
        </p>}
        {showChecks && (checks.totalRows ? (
          <div className="mt-3 overflow-x-auto">
            <table aria-label="Check dates and values" className="evidence-table">
              <thead><tr><th>Project</th><th>Check</th><th>{title}</th><th>Comparison</th></tr></thead>
              <tbody>{checks.rows.map(({ slot, label, point }) => (
                <tr key={`${slot}-${point.runId}`}>
                  <td>{label}</td><td>{new Date(point.time).toLocaleString()}</td>
                  <td>{point.rate == null ? 'Not measured' : formatPercent(point.rate, RatioUnits.fraction)}
                    {point.denominator != null && point.numerator != null && ` · ${point.numerator} of ${point.denominator} answers`}
                    <Exclusions value={point} signal={signal} />
                  </td>
                  <td>{point.continuity.replaceAll('-', ' ')}</td>
                </tr>
              ))}</tbody>
            </table>
            {checks.totalPages > 1 && <DataTablePagination itemLabel="checks" page={checks.page} pageSize={checks.pageSize}
              visibleRows={checks.rows.length} totalRows={checks.totalRows} onPageChange={checks.setPage} />}
          </div>
        ) : <p className="mt-3 text-copy-13 text-secondary">No check dates available.</p>)}
      </ReportFrame>
    </section>
  )
}

function CoverageCell({ project, signal }: { project: PortfolioProjectVm; signal: Signal }) {
  const coverage = nonBrand(project, signal)
  const label = signal === 'mentionCoverage' ? 'Mentioned' : 'Cited'
  const counts = coverage?.rate != null && coverage.numerator != null && coverage.denominator != null && coverage.denominator > 0
    ? `${coverage.numerator} of ${coverage.denominator}` : null
  const caption = [counts && `${counts} answers`, project.providerCoverage].filter(Boolean).join(' · ')
  return (
    <div className="project-row-stat">
      <div className="metric-inline-block">
        <p className="metric-inline-label">{label} · non-brand</p>
        <p className={`metric-inline-value${project.providerCoverage ? ' text-caution-400' : ''}`}>
          {coverage?.rate == null ? 'Not measured' : formatPercent(coverage.rate, RatioUnits.fraction)}
          <span className="sr-only"> · non-brand queries</span>
          {coverage?.rate != null && <span className="project-rate-meter" aria-hidden="true">
            <span className={signal === 'mentionCoverage' ? 'bg-chart-series-2' : 'project-rate-cited'} style={{ width: `${coverage.rate * 100}%` }} />
          </span>}
        </p>
        <p className={`metric-inline-caption${project.providerCoverage ? ' text-caution' : ''}`} title={caption}>
          {project.providerCoverage
            ? <><span className="sr-only">Partial check: </span>{caption}</>
            : counts && <>{counts}<span className="sr-only"> answers</span></>}
        </p>
      </div>
      <Exclusions value={coverage} signal={signal} />
    </div>
  )
}

function QueryChanges({ signal, lost, gained }: { signal: 'mention' | 'citation'; lost: number; gained?: number }) {
  const direction = (count: number, event: 'lost' | 'gained') =>
    `${count} ${count === 1 ? 'query' : 'queries'} ${event} a ${signal}`
  return <div className="project-change-line">
    <span aria-hidden>{signal === 'mention' ? 'Mentions' : 'Citations'}</span>
    {lost > 0 && <span className="text-negative" title={direction(lost, 'lost')}>
      <span aria-hidden>−{lost}</span>
      <span className="sr-only">{direction(lost, 'lost')}</span>
    </span>}
    {gained != null && gained > 0 && <span className="text-positive" title={direction(gained, 'gained')}>
      <span aria-hidden>+{gained}</span>
      <span className="sr-only">{direction(gained, 'gained')}</span>
    </span>}
  </div>
}

function LatestChanges({ value }: { value: PortfolioProjectVm['whatChanged'] }) {
  if (!value) return <span className="text-caution">Changes unavailable</span>
  if (!value.latestCheck) return <>Awaiting first check</>
  if (value.comparison.state !== 'available') return <>No comparable check</>
  const mentions = value.lostMentions.queryCount > 0 || Boolean(value.gainedMentions?.queryCount)
  const citations = value.lostCitations.queryCount > 0 || Boolean(value.gainedCitations?.queryCount)
  if (!mentions && !citations) return <>{whatChangedReportsGains(value) ? 'No change' : 'No losses'}</>
  return <>
    {mentions && <QueryChanges signal="mention" lost={value.lostMentions.queryCount} gained={value.gainedMentions?.queryCount} />}
    {citations && <QueryChanges signal="citation" lost={value.lostCitations.queryCount} gained={value.gainedCitations?.queryCount} />}
  </>
}

function Pressure({ label }: { label: string }) {
  return <p className="metric-inline-value">
    {['None', 'Low', 'Moderate', 'High'].includes(label) &&
      <span className="project-pressure" data-level={label} aria-hidden><span /><span /><span /></span>}
    {label}
  </p>
}

function OverviewProjectCard({ project, index, showDate, competitorsSet, pending }: {
  pending: boolean
  project: PortfolioProjectVm
  index: number
  showDate: boolean
  /** The API scores a project with no tracked competitors as "None". */
  competitorsSet: boolean | undefined
}) {
  const name = project.project.displayName || project.project.name
  const otherPopulations = project.mentionPopulations?.filter(population => population.queryClass !== 'non-brand' && population.answerCount > 0) ?? []
  const checkedAt = project.whatChanged?.latestCheck?.createdAt
  return (
    <div className="project-row project-columns">
      <div className="project-row-primary">
        <ProjectMark label={name} index={index} />
        <div className="project-row-copy min-w-0">
          <Link to="/projects/$projectName" params={{ projectName: project.project.name }} aria-label={`Open ${name}`}
            className="project-name block [overflow-wrap:anywhere] after:absolute after:inset-0 after:rounded-md focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-mono-400">
            {name}
          </Link>
          {otherPopulations.length === 0
            ? <p className="project-domain [overflow-wrap:anywhere]">{project.project.canonicalDomain}</p>
            : <details className="group text-copy-13 text-secondary">
              <summary className="project-domain relative z-10 flex w-fit cursor-pointer items-center gap-1 rounded-sm hover:text-heading focus-visible:ring-2 focus-visible:ring-mono-400"
                title="Other query classes">
                <span className="[overflow-wrap:anywhere]">{project.project.canonicalDomain}</span>
                <ChevronDown className="shrink-0 group-open:rotate-180" size={14} aria-hidden />
                <span className="sr-only">Other query classes for {name}</span>
              </summary>
              <div>
                {otherPopulations.map(population => <div key={population.queryClass} className="mt-2">
                  <p className="text-label-13-strong">{population.queryClass === 'branded' ? 'Branded queries' : 'Unclassified queries'}</p>
                  {signals.map(({ value, label }) => <div key={value} className="mt-1">
                    <p>{label} · {population[value].rate === null ? 'Not measured' : formatPercent(population[value].rate, RatioUnits.fraction)}<span className="sr-only"> · {population.queryClass} queries</span>{population[value].numerator !== null && population[value].denominator !== null ? ` · ${population[value].numerator} of ${population[value].denominator} answers` : ''}</p>
                    <Exclusions value={population[value]} signal={value} />
                  </div>)}
                </div>)}
              </div>
            </details>}
          <SentimentOverviewMetric value={project.sentiment} />
        </div>
      </div>
      {pending ? Array.from({ length: 4 }, (_, i) => (
        <div key={i} className={i === 3 ? 'project-changes' : i === 2 ? 'project-row-stat project-pressure-stat' : 'project-row-stat'} aria-busy="true">
          <div className="skeleton-text-sm w-16 max-w-full" />
        </div>
      )) : <>
        {signals.map(({ value }) => <CoverageCell key={value} project={project} signal={value} />)}
        <div className="project-row-stat project-pressure-stat">
          <div className="metric-inline-block">
            <p className="metric-inline-label">Competitor pressure</p>
            <Pressure label={project.hasMeasurement === false ? 'Not measured' : competitorsSet === false ? 'No competitors set' : project.competitorPressureLabel} />
            <p className="metric-inline-caption">{project.hasMeasurement !== false && competitorsSet !== false ? 'All queries' : null}</p>
          </div>
        </div>
        <div className="project-changes">
          <span className="metric-inline-label">Query changes<span className="sr-only"> · all queries</span></span>
          <LatestChanges value={project.whatChanged} />
          {checkedAt && <time className={showDate ? 'text-label-12' : 'sr-only'} dateTime={checkedAt} title={new Date(checkedAt).toLocaleString()}>
            <span className="sr-only">Latest check </span>{formatDate(checkedAt)}
          </time>}
        </div>
      </>}
      <ChevronRight className="project-row-link size-4 text-muted" aria-hidden />
    </div>
  )
}

export function OverviewPage() {
  const { isAdmin, canWrite } = useAccount()
  const canCreate = isAdmin && canWrite && !isEmbed() && !isPublicDemo()
  const contextDashboard = useInitialDashboard()
  const [filtersOpen, setFiltersOpen] = useState(false)
  const filterTrigger = useRef<HTMLButtonElement>(null)
  const [mode, setMode] = useState('all')
  const [sort, setSort] = useState('default')
  const { dashboard, isLoading, isError, pendingProjectIds, overviewRevisions, activityLoading, activityError, refetch } = useDashboard()
  const safeDashboard = dashboard ?? contextDashboard?.dashboard

  const projects = safeDashboard?.portfolioOverview.projects ?? []
  const filtered = mode === 'all' ? projects : projects.filter(item => item.whatChanged?.mode === mode)
  const sorted = sort === 'default' ? filtered : [...filtered].sort((a, b) => {
    if (sort === 'name') return (a.project.displayName || a.project.name).localeCompare(b.project.displayName || b.project.name)
    const signal = sort.startsWith('citation') ? 'citationCoverage' : 'mentionCoverage'
    const left = nonBrand(a, signal)?.rate
    const right = nonBrand(b, signal)?.rate
    if (left == null) return right == null ? 0 : 1
    if (right == null) return -1
    return sort.endsWith('high') ? right - left : left - right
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
  const dates = projects.map(item => item.whatChanged?.latestCheck?.createdAt)
  const firstDate = dates[0] && formatDate(dates[0])
  const sharedDate = !waitingForSummaries && firstDate && dates.every(date => date && formatDate(date) === firstDate) ? firstDate : null
  const filtersActive = mode !== 'all' || sort !== 'default' || table.hasQuery
  function resetFilters() {
    setMode('all')
    setSort('default')
    table.setQuery('')
    filterTrigger.current?.focus()
  }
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
    <div className="page-container" data-overview>
      <div className="page-header">
        <div className="page-header-left">
          <h1 className="page-title">Overview</h1>
          <p className="page-subtitle sm:text-copy-14">{projects.length === 1 ? '1 project' : `${projects.length} projects`} · {sharedDate ? `Latest check on ${sharedDate}` : 'Latest check for each project'}</p>
        </div>
        {canCreate && projects.length > 0 && (
          <Button asChild className="max-sm:col-start-2 max-sm:row-start-1 max-sm:px-3"><Link to="/setup" search={{ experience: 'platform' }}>
            <Plus className="size-4" aria-hidden="true" />Add project
          </Link></Button>
        )}
      </div>

      {model.projects.length > 0 ? (
        <section aria-label="Compare projects" className="@container">
          {!isEmbed() && <ProjectTrends projects={projects} revisions={overviewRevisions} pending={pendingProjectIds} />}
          <div className="mb-1.5 sm:mb-3" onKeyDown={event => {
            if (filtersOpen && event.key === 'Escape') {
              event.preventDefault()
              setFiltersOpen(false)
              filterTrigger.current?.focus()
            }
          }}>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1">
                <h2 className="text-heading-16 text-heading">
                  Projects <span className="text-label-14 text-secondary max-sm:block"><span className="max-sm:hidden">· </span>Non-brand rates</span>
                </h2>
                <InfoTooltip text="Mentioned and cited rates use non-brand queries. Competitor pressure and changes cover all queries. A query can gain a mention or citation on one engine and lose it on another." />
              </div>
              <Button type="button" size="sm" variant="outline" ref={filterTrigger} aria-expanded={filtersOpen}
                title="Search, filter and sort projects" onClick={() => setFiltersOpen(!filtersOpen)}>
                {filtersActive ? `${table.totalRows} of ${projects.length} projects` : 'All projects'}
                <ChevronDown className={filtersOpen ? 'rotate-180' : ''} size={14} aria-hidden />
              </Button>
            </div>
            {filtersOpen && <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
              <DataTableSearch className="w-52 min-w-32 max-sm:w-full" label="Filter project list"
                placeholder="Find a project" value={table.query} onChange={table.setQuery} />
              <select aria-label="Show projects" value={mode} className="project-list-filter"
                onChange={event => { setMode(event.target.value); table.setPage(1) }}>
                <option value="all">All projects</option>
                <option value="advanced">Advanced portfolios</option>
                <option value="simple">Simple projects</option>
              </select>
              <select aria-label="Sort projects" value={sort} className="project-list-filter"
                onChange={event => { setSort(event.target.value); table.setPage(1) }}>
                <option value="default">Sort by</option>
                <option value="name">Project name</option>
                <option value="mention-high">Most mentioned</option>
                <option value="mention-low">Least mentioned</option>
                <option value="citation-high">Most cited</option>
                <option value="citation-low">Least cited</option>
              </select>
              {filtersActive && <Button variant="ghost" onClick={resetFilters}>Reset</Button>}
            </div>}
          </div>
          <div aria-hidden className="project-columns project-labels">
            <span>Project</span><span>Mentioned</span><span>Cited</span>
            <span>Competitor pressure</span><span>Query changes</span>
          </div>
          {table.rows.length === 0 && <div role="status" className="py-6 text-copy-14 text-secondary">
            {waitingForSummaries && mode !== 'all' ? 'Loading project types…' : 'No projects match your filters.'}
            <Button variant="ghost" onClick={resetFilters}>Clear filters</Button>
          </div>}
          {table.rows.map((project) => {
            const competitors = competitorsByProject.get(project.project.id)
            return (
              <OverviewProjectCard
                key={project.project.id}
                project={project}
                pending={pendingProjectIds.has(project.project.id)}
                index={projects.indexOf(project)}
                showDate={!sharedDate}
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
        <section className="min-w-0">
          <h2 className={model.recentRuns.length && !activityError ? 'text-heading-14 text-heading' : 'sr-only'}>Activity</h2>
          {activityError ? (
            <div role="alert">
              <p className="text-copy-14 text-secondary">Recent jobs could not be loaded.</p>
              <Button type="button" variant="secondary" className="mt-3" onClick={() => { void refetch() }}>Retry loading activity</Button>
            </div>
          ) : activityLoading ? (
            <p className="supporting-copy" role="status">Loading recent jobs…</p>
          ) : model.recentRuns.length > 0 ? (
            <div className="compact-stack compact-stack-scrollable">
              {model.recentRuns.map((run) => (
                <RunDetailLink key={run.id} run={run} projectName={model.projects.find(project => project.project.id === run.projectId)?.project.name} className="compact-run">
                  <div>
                    <p className="compact-run-title">{run.projectName}</p>
                    <p className="compact-run-detail">{run.location ? `${run.summary} · ${run.location}` : run.summary}</p>
                  </div>
                  <StatusBadge status={run.status} />
                </RunDetailLink>
              ))}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <p className="flex items-center gap-1.5">
                <CircleCheck className="shrink-0 text-positive" size={16} aria-hidden />
                {model.activitySince ? `No jobs need attention since ${formatDate(model.activitySince)}` : 'No jobs need attention'}
              </p>
              {!isEmbed() && <Link to="/runs" className="hover:text-heading hover:underline">All runs</Link>}
            </div>
          )}
        </section>
        {waitingForSummaries ? (
          <div className="skeleton-text w-32" aria-busy="true" />
        ) : projects.length > 0 && attentionItems.length > 0 && (
          <section className="overview-secondary-section">
            <details className="group">
              <summary className="flex w-fit cursor-pointer items-center gap-1 rounded-sm hover:text-heading focus-visible:ring-2 focus-visible:ring-mono-400" aria-labelledby="overview-changes">
                <h2 id="overview-changes">What changed</h2>
                <ChevronDown className="group-open:rotate-180" size={14} aria-hidden />
              </summary>
              <div className="attention-list attention-list-scrollable">
                {attentionItems.map(item => {
                  const content = <div>
                    <p className="attention-title">{item.title}</p>
                    <p className="attention-detail">{item.detail}</p>
                  </div>
                  return item.href && (!isEmbed() || item.href !== '/runs') ? (
                    <Link key={item.id} to={item.href} className={`attention-item attention-item-${item.tone}`}>
                      {content}
                      {item.actionLabel && <span className="attention-action">{item.actionLabel}</span>}
                    </Link>
                  ) : (
                    <div key={item.id} className={`attention-item attention-item-static attention-item-${item.tone}`}>{content}</div>
                  )
                })}
              </div>
            </details>
          </section>
        )}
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
