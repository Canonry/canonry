import { Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { CalendarDays, ChartColumn, ChartLine, ChevronDown, ChevronRight, Plus, Settings2, TableProperties } from 'lucide-react'
import { lazyRouteComponent, Link } from '@tanstack/react-router'
import { useQueries } from '@tanstack/react-query'
import { getApiV1ProjectsByNameVisibilityReport } from '@canonry/canonry-api-client'
import { getApiV1ProjectsByNameVisibilityReportQueryKey } from '@canonry/canonry-api-client/react-query'
import { SeriesCheckbox } from '../components/shared/SeriesCheckbox.js'
import { InfoTooltip } from '../components/shared/InfoTooltip.js'
import { formatPercent, RatioUnits, whatChangedReportsGains, windowCutoff } from '@canonry/canonry-contracts'

import { excludedAnswersLabel, formatSweepDay, formatSweepInstant, type ExcludedAnswerCounts } from '../lib/format-helpers.js'
import { Button } from '../components/ui/button.js'
import { DataTablePagination, DataTableSearch, useClientTable } from '../components/shared/DataTableControls.js'
import { SegmentedRadioGroup } from '../components/shared/SegmentedRadioGroup.js'
import { Card } from '../components/ui/card.js'
import { ProjectMark, projectMarkColor } from '../components/shared/ProjectMark.js'
import { SentimentOverviewMetric } from '../components/shared/SentimentOverviewMetric.js'
import { StatusBadge } from '../components/shared/StatusBadge.js'
import { heyClient, isEmbed, isPublicDemo } from '../api.js'
import { useDashboardOverview as useDashboard } from '../queries/use-dashboard-overview.js'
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
  const [chart, setChart] = useState<'line' | 'columns'>('line')
  const [choices, setChoices] = useState<string[] | null>(null)
  const [hidden, setHidden] = useState<string[]>([])
  const [detail, setDetail] = useState<'projects' | 'checks' | null>(null)
  const choosing = detail === 'projects' && projects.length > 3
  const showChecks = detail === 'checks'
  const compareTrigger = useRef<HTMLButtonElement>(null)
  const [period, setPeriod] = useState<typeof periods[number]>('90d')
  const from = useMemo(() => windowCutoff(period) ?? undefined, [period])
  // Keep pending slots in portfolio order. A slow summary should not cause
  // a different project to be fetched, then discarded when the read settles.
  const candidates = projects.filter(item =>
    pending.has(item.project.id) || nonBrand(item, 'mentionCoverage')?.rate != null).slice(0, 3)
  const defaults = candidates.length === 3 ? candidates
    : [...candidates, ...projects.filter(item => !candidates.includes(item))].slice(0, 3)
  const pinned = defaults.map((item, slot) => {
    const choice = choices?.[slot]
    return projects.find(p => p.project.id === choice) ?? item
  })
  // Deleted selections can leave a duplicate default. Fall back to distinct
  // projects, and never let a disappearing line hide the remaining chart.
  const selected = new Set(pinned.map(item => item.project.id)).size === pinned.length ? pinned : defaults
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
  // The portfolio palette repeats after eight projects. Keep simultaneous
  // selections distinct even when their monograms have the same color.
  const colors = selected.map(item => projectMarkColor(projects.indexOf(item)))
  for (const [slot, color] of colors.entries()) {
    if (colors.indexOf(color) !== slot) {
      const alternate = [0, 1, 2].map(projectMarkColor).find(candidate => !colors.includes(candidate))
      if (alternate) colors[slot] = alternate
    }
  }
  const series = selected.map((item, slot) => {
    const read = reports[slot]!
    const report = read.data
    const unsupported = report?.unsupported
    const history = report && !unsupported && !read.isError ? report.trend : []
    const label = item.project.displayName || item.project.name
    return {
      slot, label, read, unsupported, item, color: colors[slot]!,
      points: history.map(point => ({
        time: Date.parse(point.createdAt), createdAt: point.createdAt, ...point[signal],
        continuity: point.continuity.state, runId: point.runId,
      })),
    }
  })
  const plotted = series.filter(entry => enabled.includes(entry.item))
  const comparable = plotted.some(({ points }) => points.some((point, i) =>
    point.rate != null && point.continuity === 'comparable' && points[i - 1]?.rate != null))
  const hasMeasurements = plotted.some(({ points }) => points.some(point => point.rate != null))
  const view = comparable ? chart : 'columns'
  const historyStatus = plotted.some(entry => entry.read.isPending) ? 'Loading saved checks…'
    : plotted.some(entry => entry.read.isError) ? 'Some checks could not be loaded. Retry the affected project.'
    : plotted.every(entry => entry.unsupported) ? 'Choose a project with a supported plan.'
    : 'No measured results for this selection.'
  const checks = useClientTable({
    rows: showChecks ? plotted.flatMap(({ slot, label, points }) => points.map(point => ({ slot, label, point })))
      .sort((a, b) => b.point.time - a.point.time) : [],
    pageSize: 10,
  })
  const metric = signal === 'mentionCoverage' ? 'Mentioned' : 'Cited'
  const title = metric + ' · non-brand queries'
  return (
    <section className="overview-panel" aria-label="Project trends" onKeyDown={event => {
      if (event.key === 'Escape' && choosing) {
        setDetail(null)
        compareTrigger.current?.focus()
      }
    }}>
      <div className="overview-chart-header">
        <div>
          <h2>Project trends</h2>
          <div className="flex items-center gap-1 text-label-13 text-secondary">
            Non-brand queries
            <InfoTooltip text="Each rate is the latest check in this period. Up to 100 runs per project before locations are grouped. Columns show individual checks. A line runs through every measured check, and hover names a check that can't be compared with the one before." />
          </div>
        </div>
        <div className="overview-chart-tools">
          {comparable && <SegmentedRadioGroup<'line' | 'columns'> className="project-trend-signal" label="Chart type" value={view} onChange={setChart}
            options={[{ value: 'line', label: 'Line chart', icon: <ChartLine size={15} /> }, { value: 'columns', label: 'Column chart', icon: <ChartColumn size={15} /> }]} />}
          <SegmentedRadioGroup<Signal> className="project-trend-signal" label="Compare non-brand queries" value={signal} options={signals}
            onChange={value => { setSignal(value); checks.setPage(1) }} />
          <label className="relative inline-flex items-center gap-2 rounded-md border border-default px-3 text-label-13 text-primary hover:bg-surface-hover focus-within:ring-2 focus-within:ring-mono-500">
            <CalendarDays aria-hidden size={15} />
            <span className="flex h-8 items-center pointer-coarse:min-h-11">{periodLabels[period]}</span>
            <ChevronDown aria-hidden size={14} />
            <select className="absolute inset-0 w-full cursor-pointer opacity-0" aria-label="Project trend period" value={period}
              onChange={event => { setPeriod(event.currentTarget.value as typeof periods[number]); checks.setPage(1) }}>
              {periods.map(value => <option key={value} value={value}>{periodLabels[value]}</option>)}
            </select>
          </label>
        </div>
      </div>
      <div className="overview-chart-header">
        <div className="overview-legend">
          {series.map(({ label, color, read, item, points, unsupported }) => {
            const checked = enabled.includes(item)
            const last = points.at(-1)
            const id = item.project.id
            return <div key={id} className="min-w-0 max-w-full">
              <div className="flex items-center gap-1.5">
                <label className="visibility-series min-w-0 text-secondary" title={last ? `${label} · ${formatSweepDay(last.createdAt)}` : label}>
                  <SeriesCheckbox color={color} label={`Show ${label} on chart`} checked={checked} disabled={checked && enabled.length === 1}
                    onChange={show => {
                      if (!show && enabled.length === 1) return
                      setChoices(selected.map(entry => entry.project.id))
                      setHidden(show ? hiddenIds.filter(other => other !== id) : [...hiddenIds, id])
                      checks.setPage(1)
                    }} />
                  <span className="max-w-52 truncate">{label}</span>
                </label>
                {read.isError ? <Button variant="ghost" size="sm" aria-label={`Retry trend for ${label}`} onClick={() => { void read.refetch() }}>Retry</Button> :
                  <span className={checked && last?.rate != null ? 'text-label-13-strong text-heading' : 'text-label-13 text-secondary'} aria-live="polite">
                    <span className="sr-only">{label} · {title}{last && ` · ${formatSweepDay(last.createdAt)}`} · </span>
                    {read.isPending ? 'Loading…' : unsupported ? 'Older plan' : last?.rate == null ? 'Not measured' : formatPercent(last.rate, RatioUnits.fraction)}
                  </span>}
              </div>
              <Exclusions value={last} signal={signal} />
            </div>
          })}
        </div>
        <div className="flex items-center">
          {projects.length > 3 && <Button ref={compareTrigger} size="sm" variant="ghost" aria-label="Compare projects" title="Compare projects"
            aria-expanded={choosing} className="size-8 p-0" onClick={() => setDetail(choosing ? null : 'projects')}>
            <Settings2 size={16} aria-hidden />
          </Button>}
          <Button variant="ghost" size="sm" className="size-8 p-0" aria-label="Check dates and values" title="Check dates and values"
            aria-expanded={showChecks} onClick={() => { setDetail(showChecks ? null : 'checks'); checks.setPage(1) }}>
            <TableProperties aria-hidden size={16} />
          </Button>
        </div>
      </div>
      {choosing && <div className="grid gap-3 pb-4 md:grid-cols-3">
        {series.map(({ item, slot, color }) => (
          <label key={slot} className="flex min-w-0 items-center gap-3">
            <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: color }} />
            <select className="project-list-filter min-w-0 flex-1" aria-label={`Project for line ${slot + 1}`} value={item.project.id}
              onChange={event => {
                const next = event.target.value
                setChoices(selected.map(({ project }, i) => slot === i ? next : project.id))
                setHidden(hiddenIds.filter(id => id !== item.project.id && id !== next))
                checks.setPage(1)
              }}>
              {projects.map(candidate => <option key={candidate.project.id} value={candidate.project.id} disabled={selected.includes(candidate) && candidate !== item}>
                {candidate.project.displayName || candidate.project.name} · {candidate.project.canonicalDomain}
              </option>)}
            </select>
          </label>
        ))}
      </div>}
      <div className="overview-plot">
        {hasMeasurements ? (
          <Suspense fallback={<div className="h-54" aria-busy="true" />}>
            <TrendPlot label={title} series={plotted} columns={view === 'columns'} />
          </Suspense>
        ) : <p role="status" className="py-6 text-copy-14 text-secondary">{historyStatus}</p>}
      </div>
      {showChecks && <div className="mt-4 min-w-0">
        {checks.totalRows ? (
          <div className="overflow-x-auto">
            <table aria-label="Check dates and values" className="evidence-table">
              <thead><tr><th>Project</th><th>Check</th><th>{title}</th><th>Comparison</th></tr></thead>
              <tbody>{checks.rows.map(({ slot, label, point }) => (
                <tr key={`${slot}-${point.runId}`}>
                  <td>{label}</td><td>{formatSweepInstant(new Date(point.time).toISOString())}</td>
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
        ) : <p className="mt-3 text-copy-13 text-secondary">{historyStatus}</p>}
      </div>}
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
  const embedded = isEmbed()
  // An embed has no class breakdowns.
  const otherPopulations = embedded ? [] : project.mentionPopulations?.filter(population => population.queryClass !== 'non-brand' && population.answerCount > 0) ?? []
  const checkedAt = project.whatChanged?.latestCheck?.createdAt
  const unavailable = !pending && project.missingOverview
  const pressure = project.hasMeasurement === false ? 'Not measured' : competitorsSet === false ? 'No competitors set' : project.competitorPressureLabel
  return (
    <div className="project-row">
      <div className="project-columns">
        <div className="min-w-0">
          <Link to="/projects/$projectName" params={{ projectName: project.project.name }} aria-label={`Open ${name}`}
            title={`${name} · ${project.project.canonicalDomain}`} className="flex items-center gap-2 rounded-sm hover:underline focus-visible:ring-2 focus-visible:ring-mono-400">
            <ProjectMark label={name} index={index} />
            <span className="min-w-0">
              <span className="project-name block truncate">{name}</span>
              <span className="block truncate text-label-13 text-secondary">{project.project.canonicalDomain}</span>
            </span>
          </Link>
          {!pending && project.providerCoverage && <p className="text-label-12 text-caution">{project.providerCoverage}</p>}
        </div>
        {unavailable ? <span className="col-end-[-1] col-start-2 text-right text-caution">Check unavailable</span> : <>
          {embedded ? <span className="col-span-2 justify-self-end">
            {pending ? <div className="skeleton-text-sm w-16" aria-busy="true" /> : <>
              <span className="sr-only">Last run · </span>
              {project.lastRun.createdAt ? <StatusBadge status={project.lastRun.status} />
                // The run list covers 30 days, up to a cap. Without the newest run only the
                // latest check's date is known, not how its run ended, so the cell says what it is.
                : checkedAt ? <span className="text-secondary">Checked <time dateTime={checkedAt} title={formatSweepInstant(checkedAt)}>{formatSweepDay(checkedAt)}</time></span>
                : <span className="text-secondary">{project.whatChanged ? 'Not checked yet' : 'Unavailable'}</span>}
            </>}
          </span> : signals.map(({ value, label }) => {
            if (pending) return <div key={value} className="skeleton-text-sm w-12" aria-busy="true" />
            const coverage = nonBrand(project, value)
            const excluded = coverage && excludedAnswersLabel(coverage, value === 'mentionCoverage' ? 'mentioned' : 'cited')
            return <span key={value} className={`overview-rate tabular-nums${project.providerCoverage ? ' text-caution' : ''}`} title={excluded || (coverage?.rate == null ? 'Not measured' : undefined)}>
              <span className="sr-only">{label} · non-brand queries · </span>
              {coverage?.rate == null ? <><span aria-hidden className="text-secondary">—</span><span className="sr-only">Not measured</span></>
                : formatPercent(coverage.rate, RatioUnits.fraction)}
              {excluded && <span className="text-caution">*<span className="sr-only"> {excluded}.</span></span>}
              {coverage?.rate != null && coverage.numerator != null && coverage.denominator != null && coverage.denominator > 0 &&
                <span className="block text-label-12 text-secondary">{coverage.numerator} of {coverage.denominator}<span className="sr-only"> answers</span></span>}
            </span>
          })}
          <div className="pressure-summary">
            {pending ? <div className="skeleton-text-sm w-16" /> : !checkedAt && project.hasMeasurement === false
              ? <><span className="sr-only">Competitors cited · </span><span aria-hidden className="text-secondary">—</span><span className="sr-only">Not checked yet</span></> : <>
              <span className="sr-only">Competitors cited · all queries · </span>
              <Pressure label={pressure} />
            </>}
          </div>
          {!showDate ? null : pending ? <div className="check-date skeleton-text-sm" /> : (
            <span className="check-date">
              <span className="sr-only">Latest check · </span>
              {checkedAt ? <time dateTime={checkedAt} title={formatSweepInstant(checkedAt)}>{formatSweepDay(checkedAt)}</time>
                : project.whatChanged ? 'Not checked yet' : 'Unavailable'}
            </span>
          )}
        </>}
      </div>
      {!pending && !unavailable && <details className="group">
        <summary className="project-details-trigger" title={`Check details for ${name}`}>
          <ChevronRight className="group-open:rotate-90" size={15} aria-hidden />
          <span className="sr-only">Check details for {name}</span>
        </summary>
        <div className="project-details">
          <div className="project-row-primary">
            <p className="text-copy-13-strong text-heading">{name} · {project.project.canonicalDomain}</p>
            {checkedAt && <p>Latest check <time dateTime={checkedAt}>{formatSweepDay(checkedAt)}</time></p>}
            <SentimentOverviewMetric value={project.sentiment} />
          </div>
          <div className="project-details-stats">
            {!embedded && signals.map(({ value }) => <CoverageCell key={value} project={project} signal={value} />)}
            <div className="project-row-stat project-pressure-stat">
              <div className="metric-inline-block">
                <p className="metric-inline-label">Competitors cited</p>
                <Pressure label={pressure} />
                <p className="metric-inline-caption">{project.hasMeasurement !== false && competitorsSet !== false ? 'All queries' : null}</p>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
            <span className="text-copy-13-strong text-heading">Query changes · all queries</span>
            <LatestChanges value={project.whatChanged} />
          </div>
          {otherPopulations.map(population => <div key={population.queryClass} className="mt-2">
            <p className="text-label-13-strong">{population.queryClass === 'branded' ? 'Branded queries' : 'Unclassified queries'}</p>
            {signals.map(({ value, label }) => <div key={value} className="mt-1">
              <p>{label} · {population[value].rate === null ? 'Not measured' : formatPercent(population[value].rate, RatioUnits.fraction)}<span className="sr-only"> · {population.queryClass} queries</span>{population[value].numerator !== null && population[value].denominator !== null ? ` · ${population[value].numerator} of ${population[value].denominator} answers` : ''}</p>
              <Exclusions value={population[value]} signal={value} />
            </div>)}
          </div>)}
        </div>
      </details>}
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
  const { dashboard, isLoading, isError, pendingProjectIds, overviewRevisions, refetch } = useDashboard(undefined, { includeSettings: false, includeActivity: false })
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
  const firstDate = dates[0] && formatSweepDay(dates[0])
  const sharedDate = !waitingForSummaries && firstDate && dates.every(date => date && formatSweepDay(date) === firstDate) ? firstDate : null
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

  return (
    <div className="page-container" data-overview>
      <div className="page-header">
        <div className="page-header-left">
          <h1 className="page-title">Overview</h1>
          {projects.length > 0 && <p className="page-subtitle">
            {projects.length} {projects.length === 1 ? 'project' : 'projects'}{sharedDate && ` · Latest check on ${sharedDate}`}
          </p>}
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
          <section className="@container" aria-label="Latest checks" data-dates={!sharedDate}>
            <div onKeyDown={event => {
              if (filtersOpen && event.key === 'Escape') {
                event.preventDefault()
                setFiltersOpen(false)
                filterTrigger.current?.focus()
              }
            }}>
              <div className="overview-project-heading">
                {/* An embed shows no rates or query classes, only Last run and Competitors cited. */}
                <h2>Projects{!isEmbed() && <> <span className="text-label-13 text-secondary">· Non-brand queries</span></>}</h2>
                <InfoTooltip text={isEmbed()
                  ? "Latest check for each project. Last run shows the status of the newest run, which can be newer than the latest check. With no run in the last 30 days, it shows the latest check's date, or Not checked yet. Competitors cited is how often answers cite a tracked competitor's site, across all queries. A dash means not checked yet. Expand a row for its query changes."
                  : "Latest check for each project. Mentioned and cited rates use non-brand queries. Competitors cited is how often answers cite a tracked competitor's site, across all queries. A dash means unmeasured. Expand a row for other query classes and changes."} />
                <Button className="ml-auto text-label-13" type="button" size="sm" variant="outline" ref={filterTrigger} aria-expanded={filtersOpen}
                  title="Search, filter and sort projects" onClick={() => setFiltersOpen(!filtersOpen)}>
                  {filtersActive ? `${table.totalRows} of ${projects.length} projects` : 'All projects'}
                  <ChevronDown size={14} aria-hidden />
                </Button>
              </div>
              {filtersOpen && <div className="flex flex-wrap items-center gap-2 border-b border-default p-3">
                <DataTableSearch className="min-w-32 flex-1" label="Filter project list"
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
                  {/* These sort by non-brand rates, which an embed does not show. */}
                  {!isEmbed() && <>
                    <option value="mention-high">Most mentioned</option>
                    <option value="mention-low">Least mentioned</option>
                    <option value="citation-high">Most cited</option>
                    <option value="citation-low">Least cited</option>
                  </>}
                </select>
                {filtersActive && <Button variant="ghost" onClick={resetFilters}>Reset</Button>}
              </div>}
            </div>
            <div aria-hidden className="project-columns project-labels">
              <span>Project</span>{isEmbed() ? <span className="col-span-2">Last run</span> : <><span>Mentioned</span><span>Cited</span></>}
              <span className="pressure-summary">Competitors cited</span>
              {!sharedDate && <span className="check-date">Latest check</span>}
            </div>
            {table.rows.length === 0 && <div role="status" className="p-6 text-copy-14 text-secondary">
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
            {table.totalPages > 1 && <div className="overview-panel-footer">
              <DataTablePagination page={table.page} pageSize={table.pageSize} pageControl={<span className="sr-only">Page {table.page} of {table.totalPages}</span>}
                visibleRows={table.rows.length} totalRows={table.totalRows} onPageChange={table.setPage}
                itemLabel="projects" className="mt-0 w-full" />
            </div>}
          </section>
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

      {!waitingForSummaries && projects.length > 0 && attentionItems.length > 0 && (
        <section className="mt-5">
          <details className="overview-disclosure">
            <summary className="overview-disclosure-summary">
              <h2 className="overview-disclosure-title">What changed</h2>
              <span className="overview-disclosure-meta">
                All queries
                <ChevronDown className="overview-disclosure-icon" size={16} aria-hidden />
              </span>
            </summary>
            <div className="attention-list attention-list-scrollable">
              {attentionItems.map(item => {
                const content = <div>
                  <p className="attention-title">{item.title}</p>
                  <p className="attention-detail">{item.detail}</p>
                </div>
                return item.href && (!isEmbed() || item.href !== '/runs') ? (
                  <Link key={item.id} to={item.href} className="attention-item">
                    {content}
                    {item.actionLabel && <span className="sr-only">{item.actionLabel}</span>}
                    <ChevronRight className="shrink-0 text-secondary" size={15} aria-hidden />
                  </Link>
                ) : (
                  <div key={item.id} className="attention-item attention-item-static">{content}</div>
                )
              })}
            </div>
          </details>
        </section>
      )}
    </div>
  )
}
