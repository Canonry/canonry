import { useMemo } from 'react'
import { useQueries } from '@tanstack/react-query'
import { Bot } from 'lucide-react'
import { formatPercent, ProviderNames, RatioUnits, type VisibilityReportProviderBreakdown, type VisibilityReportRate, type VisibilityReportTrendPoint } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameVisibilityReportOptions } from '@canonry/canonry-api-client/react-query'
import { heyClient } from '../../api.js'
import { formatSweepDay, formatSweepInstant, viewerIsoDay } from '../../lib/format-helpers.js'
import { providerDisplayName } from '../../lib/visibility-trend-helpers.js'
import { DEFAULT_QUERY_STALE_MS } from '../../queries/query-client.js'
import { formatChartDateLabel, formatChartDateTick, MultiAxisTrendChart, providerSeriesColor, WhyList, type WhyListItem } from '../shared/ChartPrimitives.js'
import { ConnectionMark } from '../settings/ConnectionMark.js'
import { FailedReads } from '../shared/FailedReads.js'
import { Fold } from '../shared/Fold.js'
import { ReportRows, useReportTable, type ReportColumn } from './GscReportTable.js'
import { ColumnsMenu, ExportRows, useReportColumns } from './ReportTools.js'

type ReportQuery = NonNullable<Parameters<typeof getApiV1ProjectsByNameVisibilityReportOptions>[0]['query']>

const rateText = ({ rate }: VisibilityReportRate) => rate === null ? 'Not measured' : formatPercent(rate, RatioUnits.fraction)
const countText = ({ numerator, denominator }: VisibilityReportRate) => numerator === null || denominator === null ? null : `${numerator.toLocaleString('en-US')} of ${denominator.toLocaleString('en-US')}`

/** Mentioned or Cited for every engine at each check. Each line is the report the engine menu opens for that engine. */
export function EngineLines({ projectName, query, providers, metric, heading, tag }: {
  projectName: string
  /** The report on screen. Only the engine differs. */
  query: ReportQuery
  providers: readonly string[]
  metric: 'mentioned' | 'cited'
  heading: string
  /** Marks the project's latest finished check, so a new one is read. */
  tag?: string
}) {
  const reads = useQueries({
    queries: providers.map(provider => {
      const options = getApiV1ProjectsByNameVisibilityReportOptions({ client: heyClient, path: { name: projectName }, query: { ...query, provider, limit: 1 } })
      const [key] = options.queryKey
      return { ...options, queryKey: [tag === undefined ? key : { ...key, tags: [tag] }] as typeof options.queryKey, staleTime: DEFAULT_QUERY_STALE_MS, retry: false }
    }),
  })
  if (reads.some(read => read.isError)) return <FailedReads reads={reads.filter(read => read.isError)}>Could not load every engine.</FailedReads>
  if (reads.some(read => read.isPending)) return <p role="status" className="grid h-[348px] place-items-center text-copy-15 text-secondary">Loading engines…</p>

  const trends: readonly (readonly VisibilityReportTrendPoint[])[] = reads.map(read => (read.data?.populations.find(population => population.queryClass === query.queryClass) ?? read.data?.populations[0])?.trend ?? [])
  // One point a day, the day's last check, as on every chart of checks.
  const days = new Map<string, Record<string, unknown>>()
  for (const [engine, trend] of trends.entries()) {
    for (const point of [...trend].sort((a, b) => a.createdAt.localeCompare(b.createdAt))) {
      const day = viewerIsoDay(point.createdAt)
      const row = days.get(day) ?? { day }
      row[`engine${engine}`] = (metric === 'cited' ? point.citationCoverage : point.mentionCoverage).rate
      days.set(day, row)
    }
  }
  const rows = [...days.values()].sort((a, b) => String(a.day).localeCompare(String(b.day)))
  const measured = providers.flatMap((provider, engine) => rows.some(row => typeof row[`engine${engine}`] === 'number') ? [{ provider, engine }] : [])
  const silent = providers.filter(provider => !measured.some(entry => entry.provider === provider))
  const changes: WhyListItem[] = trends.flatMap((trend, engine) => trend.flatMap(point => point.continuity.state === 'model-changed'
    ? [{ key: `${providers[engine]}:${point.runId}`, label: formatSweepDay(point.createdAt), detail: `New ${providerDisplayName(providers[engine]!)} model` }]
    : []))
  const percent = (value: number) => formatPercent(value, RatioUnits.fraction)

  return (
    <>
      <MultiAxisTrendChart data={rows} xKey="day" height={348} ariaLabel={`${heading}, by engine`} xTickFormatter={formatChartDateTick} labelFormatter={formatChartDateLabel}
        series={measured.map(({ provider, engine }) => ({
          dataKey: `engine${engine}`, label: providerDisplayName(provider), color: providerSeriesColor(provider, engine), axisId: 'rate',
          formatValue: percent, formatTick: (value: number) => percent(value).replace(/\.0%$/, '%'), showPoints: true,
        }))} />
      <ul aria-label="Engines in the chart" className="mt-3 flex flex-wrap gap-x-5 gap-y-2 text-copy-14 text-secondary">
        {measured.map(({ provider, engine }) => {
          const last = rows.filter(row => typeof row[`engine${engine}`] === 'number').at(-1)?.[`engine${engine}`] as number
          return (
            <li key={provider} className="flex items-center gap-2">
              <span aria-hidden="true" className="size-2 rounded-full" style={{ backgroundColor: providerSeriesColor(provider, engine) }} />
              <span className="text-primary">{providerDisplayName(provider)}</span>
              <span className="tabular-nums">{percent(last)}</span>
            </li>
          )
        })}
        {silent.length > 0 && <li>{silent.map(name => providerDisplayName(name)).join(', ')}: not measured</li>}
      </ul>
      {changes.length > 0 && <div className="mt-3"><WhyList items={changes} ariaLabel="Model changes" /></div>}
    </>
  )
}

/** Every engine at the newest check, Mentioned beside Cited, strongest first in the number on the chart. */
export function EngineTable({ engines, metric }: { engines: readonly VisibilityReportProviderBreakdown[]; metric: 'mentioned' | 'cited' }) {
  if (engines.length === 0) return <p className="py-4 text-copy-15 text-secondary">No AI engine results for this check.</p>
  const rate = (engine: VisibilityReportProviderBreakdown) => (metric === 'cited' ? engine.citationCoverage : engine.mentionCoverage).rate ?? -1
  return (
    <table aria-label="AI engines" className="w-full table-fixed border-collapse text-copy-15">
      <thead>
        <tr className="h-11 border-b border-(--line-control) text-copy-14 text-secondary">
          <th scope="col" className="pr-3 text-left font-normal">Engine</th>
          <th scope="col" className="w-[104px] pl-3 text-right font-normal">Mentioned</th>
          <th scope="col" className="w-[104px] pl-3 text-right font-normal">Cited</th>
        </tr>
      </thead>
      <tbody>
        {[...engines].sort((a, b) => rate(b) - rate(a) || a.provider.localeCompare(b.provider)).map(engine => (
          <tr key={engine.provider} className="border-b border-(--line-row)">
            <th scope="row" className="py-2.5 pr-3 text-left font-medium text-primary">
              <span className="flex min-w-0 items-center gap-2">
                <span aria-hidden="true" className="inline-flex size-[18px] shrink-0 items-center justify-center [&_img]:size-[18px] [&_svg]:size-[18px]">
                  <ConnectionMark id={engine.provider === ProviderNames.cdpChatgpt ? 'browser-connection' : `provider-${engine.provider}`} fallback={Bot} />
                </span>
                <span className="truncate" title={providerDisplayName(engine.provider)}>{providerDisplayName(engine.provider)}</span>
              </span>
            </th>
            {[engine.mentionCoverage, engine.citationCoverage].map((coverage, index) => (
              <td key={index} className="py-2.5 pl-3 text-right tabular-nums">
                <span className={coverage.rate === null ? 'text-copy-14 text-secondary' : 'text-primary'}>{rateText(coverage)}</span>
                {countText(coverage) && <span className="block text-copy-14 text-secondary">{countText(coverage)}</span>}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  )
}

interface PastCheck {
  runId: string
  createdAt: string
  answers: number
  queries: number
  mentioned: VisibilityReportRate
  cited: VisibilityReportRate
  share: number | null
  changed: string | null
}

const percentCell = (coverage: VisibilityReportRate) => <span className={coverage.rate === null ? 'text-secondary' : undefined} title={countText(coverage) ?? undefined}>{rateText(coverage)}</span>
const CHECK_COLUMNS: readonly ReportColumn<PastCheck>[] = [
  { key: 'date', label: 'Check', first: 'desc', value: row => row.createdAt, render: row => <time dateTime={row.createdAt}>{formatSweepInstant(row.createdAt)}</time> },
  { key: 'mentioned', label: 'Mentioned', width: 'w-[120px]', number: true, align: 'right', value: row => row.mentioned.rate, render: row => percentCell(row.mentioned) },
  { key: 'mentionedCount', label: 'Answers naming you', width: 'w-[170px]', number: true, align: 'right', more: true, value: row => row.mentioned.numerator },
  { key: 'cited', label: 'Cited', width: 'w-[120px]', number: true, align: 'right', value: row => row.cited.rate, render: row => percentCell(row.cited) },
  { key: 'citedCount', label: 'Answers linking to you', width: 'w-[180px]', number: true, align: 'right', more: true, value: row => row.cited.numerator },
  { key: 'share', label: 'Share of voice', width: 'w-[150px]', number: true, align: 'right', value: row => row.share, render: row => row.share === null ? <span className="text-secondary">None</span> : formatPercent(row.share, RatioUnits.percent) },
  { key: 'answers', label: 'Answers', width: 'w-[110px]', number: true, align: 'right', value: row => row.answers },
  { key: 'queries', label: 'Queries', width: 'w-[110px]', number: true, align: 'right', more: true, value: row => row.queries },
  { key: 'changed', label: 'What changed', width: 'w-[190px]', align: 'right', value: row => row.changed, render: row => row.changed ?? '' },
]

/** The checks behind the chart, newest first, so every point can be traced to its numbers. */
export function PastChecks({ projectName, checks, shares }: {
  projectName: string
  checks: readonly { runId: string; createdAt: string; answerCount: number; queryCount: number; mentionCoverage: VisibilityReportRate; citationCoverage: VisibilityReportRate; setupReason: string | null }[]
  /** Share of voice by the time of its check. */
  shares: ReadonlyMap<string, number | null>
}) {
  const rows = useMemo(() => checks.map((check): PastCheck => ({
    runId: check.runId, createdAt: check.createdAt, answers: check.answerCount, queries: check.queryCount,
    mentioned: check.mentionCoverage, cited: check.citationCoverage, share: shares.get(check.createdAt) ?? null, changed: check.setupReason,
  })), [checks, shares])
  // A project with no competitors has no share of voice at any check.
  // A setup that never changed has nothing to say about changes.
  const known = useMemo(() => CHECK_COLUMNS.filter(({ key }) => key === 'share' ? rows.some(row => row.share !== null)
    : key === 'changed' ? rows.some(row => row.changed) : true), [rows])
  const columns = useReportColumns('past-checks', known)
  const table = useReportTable(rows, columns.shown, { initialOrder: { key: 'date', dir: 'desc' } })
  if (rows.length < 2) return null
  return (
    <Fold strong lazy summary={<>Past checks <span className="font-normal tabular-nums text-secondary">{rows.length}</span></>}>
      <div className="mb-2 flex flex-wrap items-center justify-end gap-3">
        <ColumnsMenu columns={columns} />
        <ExportRows project={projectName} name="past-checks" columns={known} rows={rows} />
      </div>
      <ReportRows table={table} label="Past checks" itemLabel="checks" rowKey={row => row.runId} />
    </Fold>
  )
}
