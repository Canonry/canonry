import { useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowDown, ChartBar, ChartPie } from 'lucide-react'
import { competitorLabelFromDomain, formatPercent, RatioUnits, type RatioUnit, type VisibilityReportPopulation, type VisibilityReportResponse } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameAnalyticsCompetitorsOptions } from '@canonry/canonry-api-client/react-query'
import { heyClient } from '../../api.js'
import { prefersReducedMotion } from '../../lib/reduced-motion.js'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'
import type { ProjectCommandCenterVm } from '../../view-models.js'
import { Pie, PieChart } from '../shared/ChartPrimitives.js'
import { DataTablePagination, useClientTable } from '../shared/DataTableControls.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { SegmentedRadioGroup } from '../shared/SegmentedRadioGroup.js'
import { EngineMetric } from './CitationVisibilitySection.js'
import { brandColors, brandLabels, BRAND_COLOR_LIMIT } from './brand-colors.js'
import { MentionShareBar } from './MentionShareBar.js'

interface Brand {
  label: string
  domain: string
  project: boolean
  mentions: number
  share: number
}

interface Ranking {
  brands: Brand[]
  total: number
  unit: RatioUnit
  scope: string
  check: string
}

const VIEWS = [
  { value: 'ring', label: 'Donut chart', icon: <ChartPie size={16} /> },
  { value: 'bars', label: 'Bar chart', icon: <ChartBar size={16} /> },
] as const

export function latestRanking(summary: ProjectCommandCenterVm['mentionShareSummary'], projectLabel: string, branded: boolean): Ranking | undefined {
  const data = branded ? summary.branded : summary.breakdown
  if (summary.unavailable || summary.scope === 'pooled' && branded || !data.combinedMentionSnapshots
    || data.score === null || !data.ranking.some(row => row.kind === 'competitor')) return undefined
  return {
    total: data.combinedMentionSnapshots,
    scope: summary.scope === 'pooled' ? 'All queries' : branded ? 'Branded' : 'Non-brand',
    check: 'Latest check',
    unit: RatioUnits.fraction,
    brands: data.ranking.map(row => ({
      project: row.kind === 'project',
      domain: row.domain ?? '',
      label: row.kind === 'project' ? projectLabel : competitorLabelFromDomain(row.domain ?? ''),
      mentions: row.mentionSnapshots,
      share: row.share,
    })),
  }
}

export function ShareComparison({ ranking }: { ranking: Ranking }) {
  const { brands, total, unit, scope } = ranking
  const [view, setView] = useState<'ring' | 'bars'>('ring')
  const [inspected, inspect] = useState<string>()
  const compact = brands.length <= BRAND_COLOR_LIMIT
  const color = brandColors(brands.filter(row => !row.project).map(row => row.domain))
  const labelFor = brandLabels(brands.filter(row => !row.project), brands.find(row => row.project)?.label ?? '')
  const rows = brands.map(row => ({
    ...row,
    label: row.project ? row.label : labelFor(row.domain),
    fillOpacity: inspected === undefined || row.domain === inspected ? 1 : 0.5,
    fill: color(row.project ? null : row.domain),
  }))
  const current = rows.find(row => row.domain === inspected) ?? rows.find(row => row.project)
  const slices = rows.filter(row => row.mentions > 0)
  const donut = compact && view === 'ring'
  // A partial ranking cannot represent a whole. Large lists use absolute bars.
  const list = compact ? rows : rows.filter((row, index) => index < 4 || row.project)
  return <div className="visibility-comparison">
    <div className="visibility-panel-heading">
      <div>
        <div className="flex items-center gap-1">
          <h3 className="text-heading-16 text-heading">Share of voice</h3>
          <InfoTooltip text="Each answer gives one mention to each tracked brand it names. Share of voice is a brand’s portion of those mentions. An answer can name several brands." />
        </div>
        <p className="text-copy-13 text-secondary">{scope} · {total} brand {total === 1 ? 'mention' : 'mentions'}</p>
      </div>
      {compact && <SegmentedRadioGroup options={VIEWS} value={view} onChange={setView} label="Share of voice chart" />}
    </div>
    <div className="flex flex-1 flex-wrap items-center justify-center gap-2 py-3 @min-[65rem]:gap-4">
      {donut && current && <div aria-hidden="true" className="relative shrink-0" onMouseLeave={() => inspect(undefined)}>
        <PieChart width={144} height={144} accessibilityLayer={false}>
          <Pie data={slices} dataKey="mentions" nameKey="label"
            startAngle={90} endAngle={-270} outerRadius={70} innerRadius={52}
            stroke="var(--color-bg)" strokeWidth={2} isAnimationActive={false}
            onMouseEnter={(_, index) => inspect(slices[index]?.domain)} />
        </PieChart>
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
          <strong className="text-heading-24 tabular-nums text-heading">{formatPercent(current.share, unit)}</strong>
          <span className="text-label-12 text-secondary">{current.project ? 'Your share' : `${current.mentions} of ${total}`}</span>
        </div>
      </div>}
      <ul className="min-w-0 flex-1 basis-36 divide-y divide-subtle" onMouseLeave={() => inspect(undefined)}>
        {list.map(row => {
          const label = <span className="flex min-w-0 flex-1 items-center justify-between gap-2 text-label-13-strong">
            <span className="truncate" title={row.domain || row.label}>{row.label}</span>
            <span className="tabular-nums">{formatPercent(row.share, unit)}</span>
          </span>
          const count = <span className="text-copy-13 text-secondary">{row.mentions} {row.mentions === 1 ? 'mention' : 'mentions'}{row.project ? ' · You' : ''}</span>
          return <li key={row.domain}>
            {donut ? <button type="button" className="visibility-brand"
              onFocus={() => inspect(row.domain)} onBlur={() => inspect(undefined)}
              onMouseEnter={() => inspect(row.domain)} onClick={() => inspect(row.domain)}
              onKeyDown={event => { if (event.key === 'Escape') inspect(undefined) }}>
              <span aria-hidden="true" className="mt-1.5 size-2 shrink-0 rounded-full" style={{ background: row.fill }} />
              <span className="min-w-0 flex-1">{label}{count}</span>
            </button> : <div className="space-y-1 py-2">
              {label}
              <div className="flex items-center gap-3"><div className="flex-1"><MentionShareBar value={row.share} unit={unit} highlight={row.project} /></div>{count}</div>
            </div>}
          </li>
        })}
      </ul>
    </div>
    <div className="visibility-comparison-footer">
      <button type="button" className="inline-flex items-center gap-1 text-label-13-strong text-link hover:underline" onClick={() => {
        const target = document.getElementById('competitor-comparison')
        target?.focus({ preventScroll: true })
        target?.scrollIntoView({
          block: 'start',
          behavior: prefersReducedMotion() ? 'instant' : 'smooth',
        })
      }}>View competitors <ArrowDown aria-hidden="true" size={14} /></button>
      <span>{list.length < rows.length ? `Showing ${list.length} of ${rows.length} brands` : ranking.check}</span>
    </div>
  </div>
}

type Report = VisibilityReportResponse['selection']
interface ComparisonProps {
  projectName: string
  selection: Report
  population: VisibilityReportPopulation
  refreshing: boolean
}

function EngineCoverage({ population, scopeLabel }: Pick<ComparisonProps, 'population'> & { scopeLabel: string }) {
  const table = useClientTable({ rows: population.breakdown.providers ?? [], pageSize: 5 })
  return <div>
    <div className="visibility-panel-heading">
      <div>
        <h3 className="text-heading-16 text-heading">By engine</h3>
        <p className="text-copy-13 text-secondary">{scopeLabel}</p>
      </div>
    </div>
    <table className="w-full text-right text-label-13 tabular-nums">
      <thead className="text-secondary"><tr><th scope="col" className="text-left">Engine</th><th scope="col">Mentioned</th><th scope="col">Cited</th></tr></thead>
      <tbody>{table.rows.map(row => <tr key={row.provider} className="border-b border-default last:border-0">
        <th scope="row" className="max-w-40 py-3 text-left text-label-13-strong [overflow-wrap:anywhere]">{providerDisplayName(row.provider)}</th>
        {[row.mentionCoverage, row.citationCoverage].map((signal, index) =>
          <td key={index} className="py-2 pl-2"><EngineMetric value={signal} queryClass={population.queryClass} /></td>)}
      </tr>)}</tbody>
    </table>
    {table.totalPages > 1 && <DataTablePagination itemLabel="engines" page={table.page} pageSize={table.pageSize}
      visibleRows={table.rows.length} totalRows={table.totalRows} onPageChange={table.setPage} />}
  </div>
}

export function ComparisonPlaceholder({ silent = false }: { silent?: boolean }) {
  return <div role="status" aria-hidden={silent} aria-label="Updating comparison" className="flex h-full flex-col gap-4 motion-safe:animate-pulse">
    <div className="mt-2 h-5 w-1/2 rounded bg-surface-inset" />
    <div className="mt-5 min-h-32 flex-1 rounded-md bg-surface-inset" />
  </div>
}

export function AdvancedComparison({ projectName, selection, population, refreshing, historical, children }: ComparisonProps & {
  historical: boolean
  children: (comparison: ReactNode, showsEngines: boolean, labels?: (domain: string) => string) => ReactNode
}) {
  const { scope, run, revision, measurement } = selection
  const queryClass = population.queryClass
  const eligible = selection.mode === 'advanced' && selection.availability.state === 'available'
    && (scope.kind === 'project' || scope.kind === 'group') && !selection.market && queryClass !== 'unknown'
    && population.competitorAvailability.state !== 'unavailable'
    && population.competitors.length > 0
    && run.id && revision !== null && revision === measurement.activeRevision && revision === measurement.measuredRevision
    && selection.location.kind === 'all' && !selection.model && !selection.provider
  // Competitor history can include unpublished pins. The comparison next to
  // a saved check must refer to its exact published set and answer base.
  const { data, isError, isFetching } = useQuery({
    ...getApiV1ProjectsByNameAnalyticsCompetitorsOptions({
      client: heyClient,
      path: { name: projectName },
      query: {
        runId: run.id ?? undefined,
        queryClass: queryClass === 'unknown' ? undefined : queryClass,
        ...(scope.kind === 'group' ? { groupKey: scope.id } : { scope: 'all-markets' }),
        window: 'all',
      },
    }),
    enabled: Boolean(eligible),
    retry: false,
  })
  // A market-specific pin can have fewer eligible answers than the project.
  // The landscape also matches the project brand independently of properties.
  const measured = new Map(population.competitors.map(row => [row.domain, row.mentionCoverage]))
  const confirmed = (brand: { answeredResults: number; mentionCount: number }, coverage?: VisibilityReportPopulation['summary']['mentionCoverage']) =>
    coverage?.denominator === brand.answeredResults && coverage.numerator === brand.mentionCount
  if (refreshing || (eligible && isFetching)) return children(<ComparisonPlaceholder />, false)
  if (eligible && !isError && data?.availability === 'measured' && data.basis === 'tracked' && !data.reason
    && data.marketState?.activeRevision === revision && !data.marketState.draft?.pendingCompetitorDomains.length
    && !data.competitorListRestated && data.filters.runId === run.id
    && !data.filters.provider && !data.filters.model && !data.filters.location
    && data.runIds?.length === 1 && data.runIds[0] === run.id && data.filters.queryClass === queryClass
    && (scope.kind === 'group' ? data.filters.groupKey === scope.id : data.filters.scope === 'all-markets')
    && data.evidence.answeredResults === population.summary.answerCount && data.evidence.mentionCredits > 0
    && data.pinned.length === population.competitors.length
    && confirmed(data.project, population.summary.mentionCoverage)
    && data.pinned.every(pin => confirmed(pin, measured.get(pin.domain)))) {
    const ranked = [data.project, ...data.pinned]
    const brands = ranked.flatMap(row => row.shareOfVoice === null ? [] : [{
      project: row === data.project, domain: row.domain, label: row.label || row.domain,
      mentions: row.mentionCount, share: row.shareOfVoice,
    }])
    if (brands.length === ranked.length) {
      return children(<ShareComparison key={run.id} ranking={{
        scope: queryClass === 'branded' ? 'Branded' : 'Non-brand',
        check: historical ? 'Selected check' : 'Latest check',
        unit: RatioUnits.percent, total: data.evidence.mentionCredits, brands,
      }} />, false, brandLabels(data.pinned, data.project.label))
    }
  }
  const scopeLabel = queryClass === 'branded' ? 'Branded queries' : queryClass === 'unknown' ? 'Unclassified queries' : 'Non-brand queries'
  return children(<EngineCoverage key={JSON.stringify(selection)} population={population} scopeLabel={scopeLabel} />, true)
}
