import React, { useId, useState } from 'react'
import { Bot } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { formatPercent, RatioUnits, type VisibilityReportPopulation, type VisibilityReportPopulationClass, type VisibilityReportProviderBreakdown, type VisibilityReportRate } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameVisibilityReportOptions } from '@canonry/canonry-api-client/react-query'
import { heyClient, isDashboardManagedSweeps, isEmbed } from '../../api.js'
import { MANAGED_SWEEPS_COPY } from './ManagedSweepStatus.js'
import { STATIC_VISIBILITY_STALE_MS } from '../../queries/query-client.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { CITATION_NOT_MEASURED } from '../../lib/citation-not-measured-copy.js'
import { excludedAnswersFlag, formatSweepDay, formatSweepInstant, type CoverageSignal } from '../../lib/format-helpers.js'
import { AnswerEngineLabel } from '../shared/AnswerEngineLabel.js'
import { ConnectionMark } from '../settings/ConnectionMark.js'
import { CHART_SERIES_COLORS, CHART_TONE } from '../shared/ChartPrimitives.js'
import { DataTablePagination, useClientTable } from '../shared/DataTableControls.js'
import { SegmentedRadioGroup } from '../shared/SegmentedRadioGroup.js'
import { competitorNamer, type NamedCompetitor } from '../../lib/companies-named.js'
import { brandColors, brandLabels } from './brand-colors.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import type { VisibilitySelectionState } from '../../lib/measurement-view-url.js'
import { Button } from '../ui/button.js'

const CLASS_LABEL: Record<VisibilityReportPopulationClass, string> = {
  'non-brand': 'Non-brand',
  branded: 'Branded',
  unknown: 'Unclassified',
}

const RATE_REASON: Record<NonNullable<VisibilityReportRate['reason']>, string> = {
  'no-population': 'No answers in this class',
  incomplete: 'Awaiting answers',
  'evidence-incomplete': 'Incomplete evidence',
  'identity-ambiguous': 'Brand identity unavailable',
  'not-applicable': 'Not measured',
  'citation-not-measured': CITATION_NOT_MEASURED.label,
  'name-unconfirmed': 'No name counts yet',
}

export function EngineMetric({ value, queryClass }: { value: VisibilityReportRate; queryClass: VisibilityReportPopulationClass }) {
  return (
    <>
      <span className="engine-comparison-metric">
        <span className="text-label-14-strong text-primary">
          {value.rate === null ? null : formatPercent(value.rate, RatioUnits.fraction)}
          <span className="sr-only"> · {CLASS_LABEL[queryClass].toLowerCase()} queries</span>
        </span>
        {value.rate !== null && <>
          <span aria-hidden="true" className="text-label-13 text-secondary">{value.numerator}/{value.denominator}</span>
          <span className="sr-only">{value.numerator} of {value.denominator} answers</span>
        </>}
      </span>
      {value.rate === null && <span className="block text-label-13 text-secondary">{RATE_REASON[value.reason ?? 'not-applicable']}</span>}
      {value.unattributed !== undefined && value.unattributed > 0 ? <span className="block text-label-13 text-secondary">{value.unattributed} unattributed</span> : null}
      {value.unchecked !== undefined && value.unchecked > 0 ? <span className="block text-label-13 text-secondary">{value.unchecked} unchecked</span> : null}
      {value.citationNotMeasured !== undefined && value.citationNotMeasured > 0 ? <span className="block text-label-13 text-secondary">{value.citationNotMeasured} not measured</span> : null}
    </>
  )
}

const DISPLAYS = [
  { value: 'bars', label: 'Bars' },
  { value: 'counts', label: 'Counts' },
] as const
type Display = typeof DISPLAYS[number]['value']

type CoverageRow = Pick<VisibilityReportPopulation['summary'], 'mentionCoverage' | 'citationCoverage'> & {
  key: string
  name: React.ReactNode
  domain?: string
}

function CheckMetric({ value, signal, queryClass, display, brand }: {
  value: VisibilityReportRate
  signal: CoverageSignal
  /** Absent for a table across every query. */
  queryClass?: VisibilityReportPopulationClass
  display: Display
  brand: boolean
}) {
  const scope = queryClass ? `${CLASS_LABEL[queryClass].toLowerCase()} queries` : 'all queries'
  if (value.rate === null) {
    const reason = value.reason === 'no-population' && (brand || !queryClass)
      ? brand ? 'No eligible answers' : 'No answers'
      : RATE_REASON[value.reason ?? 'not-applicable']
    return <td className="check-unavailable" aria-label={`${reason} · ${scope}`}>{reason}</td>
  }

  const excluded = excludedAnswersFlag(value, signal)
  const percent = formatPercent(value.rate, RatioUnits.fraction)
  const count = `${value.numerator} of ${value.denominator}`
  return <td aria-label={`${percent}, ${count} answers · ${scope}`}>
    <span className="check-figure" title={`${percent} · ${count} answers`}>
      {display === 'bars' && <span className="check-meter" aria-hidden="true">
        <span className="report-rate-bar-fill" style={{ width: `${value.rate * 100}%`, backgroundColor: signal === 'mentioned' ? CHART_SERIES_COLORS[1] : CHART_TONE.positive }} />
      </span>}
      <span className={display === 'bars' ? 'check-percent' : 'sr-only'}>{percent}</span>
      <span className={display === 'counts' ? 'tabular-nums' : 'sr-only'}>{count}{!brand && display === 'bars' && ' answers'}</span>
    </span>
    {excluded && <span className="block"><InfoTooltip tone="caution" placement="bottom" {...excluded} /></span>}
  </td>
}

function CheckTable({ name, rows, display, queryClass, advanced }: {
  name: 'Engine' | 'Brand'
  rows: CoverageRow[]
  display: Display
  queryClass?: VisibilityReportPopulationClass
  advanced: boolean
}) {
  const table = useClientTable({ rows, pageSize: 6 })
  const brand = name === 'Brand'
  const label = queryClass ? CLASS_LABEL[queryClass] : 'All'
  const title = brand ? 'By brand' : 'By engine'
  const tableLabel = advanced && brand ? `${label} queries competitor coverage` : queryClass ? `${title}, ${label.toLowerCase()} queries` : title
  return <div className="check-table">
    <h4 className="text-heading-14 text-heading">{title}</h4>
    <table aria-label={tableLabel}>
      <thead><tr><th scope="col">{name}</th><th scope="col">Mentioned</th><th scope="col">Cited</th></tr></thead>
      <tbody>{table.rows.map(row => <tr key={row.key}>
        <th scope="row" title={row.domain}><span className="check-name">{row.name}</span></th>
        <CheckMetric value={row.mentionCoverage} signal="mentioned" queryClass={queryClass} display={display} brand={brand} />
        <CheckMetric value={row.citationCoverage} signal="cited" queryClass={queryClass} display={display} brand={brand} />
      </tr>)}</tbody>
    </table>
    {table.totalPages > 1 && <DataTablePagination page={table.page} pageSize={table.pageSize} visibleRows={table.rows.length}
      totalRows={table.totalRows} itemLabel={brand ? 'brands' : 'engines'} onPageChange={table.setPage} />}
  </div>
}

/** A single frozen selection supplies every row. Each brand has its own eligible answers. */
export function LatestCheckBreakdown({ population, projectLabel, advanced = false, checkedAt, partial, historical, hideEngines, scopeLabel, names }: {
  population: VisibilityReportPopulation
  projectLabel: string
  advanced?: boolean
  checkedAt?: string | null
  partial?: boolean
  historical?: boolean
  hideEngines?: boolean
  scopeLabel?: string
  names?: readonly NamedCompetitor[]
}) {
  const [display, setDisplay] = useState<Display>('bars')
  const titleId = useId()
  const { queryClass, breakdown, competitorAvailability, competitors, summary } = population
  const label = CLASS_LABEL[queryClass]
  const engines = hideEngines ? [] : breakdown.providers ?? []
  const unavailable = competitorAvailability.state === 'unavailable'
  const brands = !unavailable && competitors.length > 0
  const brandNotice = unavailable ? 'Competitor rates unavailable for this historical definition.' : 'No measured competitors in this selection.'
  if (!engines.length && !brands) {
    if (advanced || unavailable) return <p className="report-empty">{brandNotice}</p>
    return <p className="report-empty">{breakdown.providers ? `No ${label.toLowerCase()} queries in this check.` : 'Engine breakdown unavailable for this report.'}</p>
  }

  const nameOf = competitorNamer(names)
  const labelFor = brandLabels(competitors.map(row => ({ domain: row.domain, label: nameOf(row.domain) })), projectLabel)
  const colors = brandColors(competitors.map(row => row.domain))
  const heading = historical ? 'Saved check' : 'Latest check'
  const day = checkedAt ? formatSweepDay(checkedAt) : null
  const tableProps = { queryClass, display, advanced }
  const help = advanced
    ? 'Your row counts answers that name any assigned property or cite a matching property URL. Competitor rates use only the answers assigned to that competitor. Mentioned uses answer text. Cited uses source links.'
    : 'Mentioned counts answers that name the brand. Cited counts answers that link to its site in the sources. Each rate uses the answers measured for that signal in this check.'
  return <section aria-labelledby={titleId} className="check-breakdown">
    <div className="check-heading">
      <h3 id={titleId} className="text-heading-16 text-heading">{partial ? `${heading}${day ? ` ${day}` : ''} · incomplete` : heading}</h3>
      {checkedAt && !partial && <time dateTime={checkedAt} title={formatSweepInstant(checkedAt)}>{day}</time>}
      {(scopeLabel || queryClass !== 'non-brand') && <span className="text-label-13 text-secondary">{[scopeLabel, `${label} queries`].filter(Boolean).join(' · ')}</span>}
      <InfoTooltip text={help} />
      <SegmentedRadioGroup label={`${heading} display, ${label.toLowerCase()} queries`} options={DISPLAYS} value={display} onChange={setDisplay} />
    </div>
    <div className="check-tables">
      {engines.length > 0 && <CheckTable {...tableProps} name="Engine" rows={engines.map(engineRow)} />}
      {brands && <CheckTable {...tableProps} name="Brand" rows={[
        { ...summary, key: 'project', name: <><span aria-hidden="true" className="check-dot" style={{ backgroundColor: colors(null) }} />{projectLabel}</> },
        ...competitors.map(row => ({
          ...row, key: `competitor-${row.domain}`,
          name: <><span aria-hidden="true" className="check-dot" style={{ backgroundColor: colors(row.domain) }} />{labelFor(row.domain)}</>,
        })),
      ]} />}
    </div>
    {!hideEngines && !breakdown.providers && <p className="mt-3 text-copy-13 text-secondary">Engine breakdown unavailable for this report.</p>}
    {!brands && (advanced || unavailable) && <p className="mt-3 text-copy-13 text-secondary">{brandNotice}</p>}
  </section>
}

function engineRow(engine: VisibilityReportProviderBreakdown): CoverageRow {
  return {
    ...engine, key: engine.provider,
    name: <><ConnectionMark id={`provider-${engine.provider}`} fallback={Bot} /><span><AnswerEngineLabel provider={engine.provider} /></span></>,
  }
}

/** One engine table across every query, from the report's measured run. One class never stands in for the total. */
function AllQueriesBreakdown({ engines, checkedAt, partial, selectedQueries }: {
  engines: VisibilityReportProviderBreakdown[]
  checkedAt?: string | null
  partial?: boolean
  selectedQueries?: boolean
}) {
  const [display, setDisplay] = useState<Display>('bars')
  const titleId = useId()
  const day = checkedAt ? formatSweepDay(checkedAt) : null
  return <section aria-labelledby={titleId} className="check-breakdown">
    <div className="check-heading">
      <h3 id={titleId} className="text-heading-16 text-heading">{partial ? `Latest check${day ? ` ${day}` : ''} · incomplete` : 'Latest check'}</h3>
      {checkedAt && !partial && <time dateTime={checkedAt} title={formatSweepInstant(checkedAt)}>{day}</time>}
      <InfoTooltip text="Mentioned counts answers that name you. Cited counts answers that link to your site. If an expected answer is missing, the rate is unavailable." />
      <SegmentedRadioGroup label="Latest check display" options={DISPLAYS} value={display} onChange={setDisplay} />
    </div>
    <div className="check-tables">
      <CheckTable name="Engine" rows={engines.map(engineRow)} display={display} advanced={false} />
    </div>
    {selectedQueries && <p className="mt-3 text-copy-14 text-secondary">Showing answers for selected queries. Trends appear after two comparable full checks.</p>}
  </section>
}

/** The API owns each class and engine denominator, including unavailable evidence. */
export function CitationVisibilitySection({ projectName, projectLabel, revision, queryClass, selectedRunId }: {
  projectName: string
  projectLabel?: string
  revision?: string
  queryClass: VisibilitySelectionState['queryClass']
  /** An embed's first check of selected queries, read before any full check. */
  selectedRunId?: string
}) {
  const embedded = isEmbed()
  const options = getApiV1ProjectsByNameVisibilityReportOptions({
    client: heyClient,
    path: { name: projectName },
    query: { queryClass: 'all', limit: 1, ...(selectedRunId ? { runId: selectedRunId } : {}) },
  })
  const visibilityQuery = useQuery({
    ...options,
    // Polling the completed run set rotates this key even without an event stream.
    queryKey: [{ ...options.queryKey[0], tags: [revision ?? 'no-sweep'] }],
    staleTime: STATIC_VISIBILITY_STALE_MS,
  })
  const report = visibilityQuery.data
  const mismatched = selectedRunId && report && (report.selection.run.id !== selectedRunId
    || !report.selection.run.explicit || report.selection.mode !== 'simple')
  const data = mismatched ? undefined : report
  // An embed reads one breakdown across every query, from the same measured
  // run. A missing combined breakdown never falls back to one class.
  const allQueryEngines = embedded && data?.selection.mode === 'simple' && data.selection.queryClass === 'all'
    ? data.allQueryProviders?.filter(engine => !selectedRunId || engine.answerCount > 0) : undefined
  const populations = embedded ? [] : (['non-brand', 'branded', 'unknown'] as const).flatMap(key => {
    const population = data?.populations.find(entry => entry.queryClass === key)
    return population && (queryClass === 'all' ? population.summary.queryCount > 0 : queryClass === key) ? [population] : []
  })
  const latestAt = data?.selection.measurement.completedAt

  let body: React.ReactNode
  if (visibilityQuery.isError) {
    body = (
      <div className="flex flex-wrap items-center gap-3 text-label-14 text-secondary">
        <span>Could not load engine results: {extractErrorMessage(visibilityQuery.error)}</span>
        <Button type="button" size="sm" variant="outline" onClick={() => { void visibilityQuery.refetch() }}>Retry</Button>
      </div>
    )
  } else if (mismatched) {
    body = <p role="alert" className="text-copy-14 text-secondary">Could not match these results to the selected check.</p>
  } else if (!data) {
    body = <p role="status" className="text-copy-14 text-secondary">Loading engine results…</p>
  } else if (data.selection.availability.state === 'available' && !data.selection.run.id) {
    body = <p className="text-copy-14 text-secondary">{isDashboardManagedSweeps() ? MANAGED_SWEEPS_COPY : 'Engine results appear after your first check.'}</p>
  } else if (data.selection.availability.state !== 'available' || (embedded && allQueryEngines === undefined)) {
    body = <p className="text-copy-14 text-secondary">Engine breakdown unavailable for this report.</p>
  } else if (allQueryEngines) {
    if (allQueryEngines.length === 0) body = <p className="text-copy-14 text-secondary">No saved answers in this check.</p>
    else return <AllQueriesBreakdown engines={allQueryEngines} checkedAt={data.selection.measurement.completedAt}
      partial={data.selection.measurement.state === 'partial'} selectedQueries={Boolean(selectedRunId)} />
  } else if (populations.length === 0) {
    body = <p className="text-copy-14 text-secondary">No {queryClass === 'all' ? '' : `${CLASS_LABEL[queryClass].toLowerCase()} `}queries in this check.</p>
  } else {
    return <div className="space-y-6">
      {populations.map(active => (
        <div key={active.queryClass}>
          <LatestCheckBreakdown population={active} scopeLabel={queryClass === 'all' && active.queryClass === 'non-brand' ? 'Project-wide' : undefined} projectLabel={projectLabel ?? projectName} checkedAt={latestAt}
            partial={data.selection.measurement.state === 'partial'} />
        </div>
      ))}
    </div>
  }

  return <section className="report-empty" aria-label="By engine">{body}</section>
}
