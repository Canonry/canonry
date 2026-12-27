import { useEffect, useId, useState } from 'react'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import {
  calendarDateRange, formatPercent, formatPointDelta, formatTenthsMagnitude,
  type GscPeriodComparison, type GscQueryPageRow, type GscQueryTotalRow, type GscTopPageRow, type MetricsWindow,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameGoogleGscPerformanceDailyOptions,
  getApiV1ProjectsByNameGoogleGscPerformanceOptions,
  getApiV1ProjectsByNameGoogleGscQueryPagesOptions,
  getApiV1ProjectsByNameGoogleGscQueryTotalsOptions,
  getApiV1ProjectsByNameGoogleGscTopPagesOptions,
  getApiV1ProjectsByNameTrendsOptions,
} from '@canonry/canonry-api-client/react-query'
import { getApiV1ProjectsByNameGoogleGscPerformance } from '@canonry/canonry-api-client'
import { heyClient, type ApiGscPerformanceRow } from '../../api.js'
import { useDebouncedValue } from '../../hooks/use-debounced-value.js'
import { usePageChoice, usePagePeriod } from '../../hooks/use-page-choice.js'
import { safeExternalUrl } from '../../lib/safe-url.js'
import { cn } from '../../lib/utils.js'
import { GSC_STALE_MS } from '../../queries/query-client.js'
import { MultiAxisTrendChart, formatChartDateLabel, formatChartDateTick, type TrendChartSeries } from '../shared/ChartPrimitives.js'
import { ChoiceMenu } from '../shared/ChoiceMenu.js'
import { CountTabs } from '../shared/CountTabs.js'
import { DataTablePagination, DataTableSearch } from '../shared/DataTableControls.js'
import { EmptyState } from '../shared/EmptyState.js'
import { FailedReads } from '../shared/FailedReads.js'
import { PeriodMenu } from '../shared/PeriodMenu.js'
import { TrendCard, levelTrendChange, sharedLevelBasis, trendSpanLabel, type TrendCardChange, type TrendCardFigure, type TrendCardGroup, type TrendCardTone } from '../shared/TrendCard.js'
import { Button } from '../ui/button.js'
import { PageAddress, REPORT_ROWS, ReportRows, ReportUrl, TrendToggle, useReportTable, type ReportColumn, type ReportOrder } from './GscReportTable.js'
import { ColumnsMenu, ExportRows, useReportColumns } from './ReportTools.js'
import { SideBySideCharts, SideBySideSwitch } from './SearchChartPair.js'
import { GSC_CHART_METRICS, type GscChartMetric } from './gsc-chart-metrics.js'

const GSC_PERIODS = ['7d', '30d', '90d', 'all'] as const satisfies readonly MetricsWindow[]
/** How many rows each list loads. Its search and its column order cover these. */
const LIST_LIMIT = 500
const NO_FILTERS = { query: '', page: '' }
const MOST_CLICKS: ReportOrder = { key: 'clicks', dir: 'desc' }
const POSITIONS = [
  { value: '', label: 'Any position' },
  { value: '3', label: 'Top 3' },
  { value: '10', label: 'Top 10' },
  { value: 'beyond', label: 'Beyond 10' },
] as const
type Position = (typeof POSITIONS)[number]['value']
type GscList = 'queries' | 'pages' | 'pairs' | 'days'
const BANDS = { '3': 'top-3', '10': 'top-10', beyond: 'beyond-10' } as const
/** The most saved rows one file holds, read 2,000 at a time. */
const EXPORT_ROWS = 10_000
const EXPORT_PAGE = 2_000

function inPosition<Row extends { position: number }>(rows: readonly Row[], position: Position): Row[] {
  return rows.filter(row => !position || (position === 'beyond' ? row.position > 10 : row.position <= Number(position)))
}

function metricColumns<Row extends Partial<Record<GscChartMetric, number>>>(metrics: readonly (typeof GSC_CHART_METRICS)[number][] = GSC_CHART_METRICS): ReportColumn<Row>[] {
  return metrics.map((metric): ReportColumn<Row> => ({
    key: metric.key, label: metric.label, title: metric.title, number: true, width: 'w-[124px]',
    first: metric.inverted ? 'asc' : 'desc',
    value: row => row[metric.key],
    render: row => { const value = row[metric.key]; return value === undefined ? '' : metric.format(value) },
  }))
}

/** How steady a row is: on how many days Google showed it at all. */
function daysSeen<Row extends { days: number }>(what: string): ReportColumn<Row> {
  return { key: 'days', label: 'Days shown', title: `Days Google showed ${what}`, number: true, width: 'w-[124px]', first: 'desc', more: true, value: row => row.days }
}

const queryColumns: ReportColumn<GscQueryTotalRow>[] = [
  { key: 'query', label: 'Query', value: row => row.query },
  ...metricColumns<GscQueryTotalRow>(),
  daysSeen('the query'),
]

function PageLink({ url }: { url: string }) {
  const href = safeExternalUrl(url)
  const label = <PageAddress url={url} />
  return href ? <a className="underline-offset-4 hover:underline" href={href} target="_blank" rel="noopener noreferrer">{label}</a> : label
}

const pageColumns: ReportColumn<GscTopPageRow>[] = [
  { key: 'page', label: 'Page', value: row => row.page, render: row => <PageLink url={row.page} /> },
  ...metricColumns<GscTopPageRow>(GSC_CHART_METRICS.filter(metric => metric.key !== 'position')),
]

const pairColumns: ReportColumn<GscQueryPageRow>[] = [
  { key: 'query', label: 'Query', value: row => row.query },
  { key: 'page', label: 'Page', value: row => row.page, render: row => <PageLink url={row.page} /> },
  ...metricColumns<GscQueryPageRow>().map(column => ({ ...column, width: 'w-[112px]' })),
  { ...daysSeen<GscQueryPageRow>('the page for the query'), width: 'w-[112px]' },
]

const dayColumns: ReportColumn<ApiGscPerformanceRow>[] = [
  { key: 'query', label: 'Query', value: row => row.query },
  { key: 'page', label: 'Page', value: row => row.page, render: row => (
    <ReportUrl url={row.page} title="Search result" facts={[
      ['Query', row.query], ['Date', row.date], ['Country', row.country], ['Device', row.device],
      ...GSC_CHART_METRICS.map(metric => [metric.label, metric.format(row[metric.key])] as const),
    ]} />
  ) },
  { key: 'date', label: 'Date', first: 'desc', width: 'w-[112px]', value: row => row.date, render: row =>
    <time dateTime={row.date} className="whitespace-nowrap">{formatChartDateLabel(row.date)}</time> },
  ...metricColumns<ApiGscPerformanceRow>().map(column => ({ ...column, width: 'w-[112px]' })),
  { key: 'country', label: 'Country', width: 'w-[104px]', more: true, sortable: false, value: row => row.country?.toUpperCase() },
  { key: 'device', label: 'Device', width: 'w-[104px]', more: true, sortable: false, value: row => row.device && row.device.charAt(0).toUpperCase() + row.device.slice(1).toLowerCase() },
]

/**
 * The trailing period's change against the equal period before it, as a trend
 * card change line.
 *
 * Both periods are stretches the property actually recorded. This replaced a
 * percentage taken off the fitted trend line's own start value, a value the
 * property never had: the unconstrained fit predicted a NEGATIVE day-one figure
 * for impressions on a real property, and read average position as a 45.8%
 * improvement across a window in which the real position got worse.
 *
 * Clicks and impressions move as a percentage. CTR moves in points and position
 * in places when the server sent `difference`: a ratio of a rate or a rank says
 * little. The arrow follows the number; `inverted` (position, where a smaller
 * number is a better rank) flips only whether that is good news.
 *
 * `comparison.days` is the length of ONE period, and under `basis:
 * 'split-window'` that is half the selected window, which is why pressing `90d`
 * can read "vs prior 45 days". Every string names the period it measured, and
 * the heading tooltip explains which basis is in force.
 */
export function gscTrendChange(
  comparison: GscPeriodComparison | null | undefined,
  metric: GscChartMetric,
  inverted: boolean | undefined,
): TrendCardChange {
  // A server older than this field, or a window too short to split, gives us
  // nothing to compare. Say so plainly rather than imply a flat period.
  if (!comparison) return { kind: 'note', text: 'No comparison period' }
  // Any dimensioned fallback makes property totals unavailable. This can be
  // true even when both halves carry the same source.
  if (!comparison.comparable) return { kind: 'note', text: 'Property-level comparison unavailable' }

  const span = `${comparison.days} ${comparison.days === 1 ? 'day' : 'days'}`
  const basis = `vs prior ${span}`
  const tone = (rising: boolean): TrendCardTone => rising !== Boolean(inverted) ? 'better' : 'worse'

  const difference = metric === 'ctr' || metric === 'position' ? comparison.difference?.[metric] : undefined
  if (difference !== undefined && difference !== null && Number.isFinite(difference)) {
    if (difference === 0) return { kind: 'delta', amount: metric === 'ctr' ? '0 pts' : '0', direction: 'flat', tone: 'neutral', basis }
    return {
      kind: 'delta',
      // Points for CTR, places for position: either way a real movement under a tenth reads <0.1, never 0.0.
      amount: metric === 'ctr' ? `${formatPointDelta(Math.abs(difference)).magnitude} pts` : formatTenthsMagnitude(difference),
      direction: difference > 0 ? 'up' : 'down',
      tone: tone(difference > 0),
      basis,
    }
  }

  const ratio = comparison.change[metric]
  // The prior period was zero or unmeasured. Growth from nothing has no
  // percentage; naming the two figures is more use than "no baseline" was.
  if (ratio === null || !Number.isFinite(ratio)) {
    const prior = comparison.prior[metric]
    const trailing = comparison.trailing[metric]
    if (prior !== null && trailing !== null && prior <= 0 && trailing > 0) return { kind: 'note', text: `New in the last ${span}` }
    if (prior === null || prior <= 0) return { kind: 'note', text: `No prior ${span} to compare` }
    if (trailing === null) return { kind: 'note', text: `No value in the last ${span}` }
    return { kind: 'note', text: 'Comparison unavailable' }
  }
  if (ratio === 0) return { kind: 'delta', amount: '0%', direction: 'flat', tone: 'neutral', basis }
  // The arrow carries the direction, so the size is formatted unsigned. A real
  // movement never reads as flat: `formatPercent` prints `<0.1%` below a tenth.
  return { kind: 'delta', amount: formatPercent(Math.abs(ratio)), direction: ratio > 0 ? 'up' : 'down', tone: tone(ratio > 0), basis }
}

/** Indexed pages per search engine, from the stored coverage trend; a never-connected engine has no entry. */
const INDEXED_METRICS = [
  { key: 'google-indexed' as const, engine: 'google' },
  { key: 'bing-indexed' as const, engine: 'bing' },
]
type GscChartKey = GscChartMetric | (typeof INDEXED_METRICS)[number]['key']

/**
 * The sentence in the section tooltip that says which two periods the tiles
 * compare, and — when they are not the ones the window control implies — why.
 *
 * Pressing `90d` and reading "vs prior 45d" was the whole confusion this
 * answers: the tile names the period it measured, and under `split-window` that
 * period is half the selection. Naming both date ranges outright means a reader
 * never has to infer it from a length.
 */
export function gscComparisonBasisText(
  comparison: GscPeriodComparison | null | undefined,
): string {
  if (!comparison) {
    return 'Tile percentages compare the selected window with the equal-length period before it.'
  }
  const { days, basis, prior, trailing } = comparison
  const unit = days === 1 ? 'day' : 'days'
  const priorRange = `${prior.startDate} to ${prior.endDate}`
  const trailingRange = `${trailing.startDate} to ${trailing.endDate}`
  // True under either basis: the two periods are always adjacent and equal
  // length, and naming both ranges is what makes the percentage checkable.
  const ranges = `Tile percentages compare these ${days} ${unit} (${trailingRange})`
    + ` with the ${days} ${unit} before them (${priorRange}).`
  // Only an EXPLICIT split-window earns the explanation. Absent basis is a
  // server older than the field: it did not say the window was split, so
  // neither do we — the ranges above already say everything it sent.
  if (basis !== 'split-window') return ranges
  // Either the selection has no lower bound (all history) or the period before
  // it was never synced, and unsynced days counted as zero would manufacture
  // growth. Both come out as one honest statement.
  return `${ranges} That is the trailing half of the selected window against its own`
    + ' earlier half: there is no equal-length period before the window with synced data'
    + ' to compare it against.'
}

/**
 * Everything the Performance report reads and remembers. The section that holds the reports calls it,
 * so a filter outlives a look at another report and the page heading can name the dates.
 */
export function useGscPerformance(projectName: string) {
  const period = usePagePeriod<MetricsWindow>('googlePeriod', '30d', GSC_PERIODS, true)
  const range = period.range
  const preset = period.preset ?? '30d'
  const [list, setList] = usePageChoice<GscList>('googleRows', 'queries', ['queries', 'pages', 'pairs', 'days'])
  // Dates change the whole report. A day picked on the chart narrows only the lists.
  const [day, setDay] = useState('')
  const [find, setFind] = useState(NO_FILTERS)
  const [position, setPosition] = useState<Position>('')
  const [order, setOrder] = useState(MOST_CLICKS)
  const [page, setPage] = useState(1)
  const findQuery = useDebouncedValue(find.query, 300)
  const findPage = useDebouncedValue(find.page, 300)

  const path = { name: projectName }
  // An open-ended range belongs to every panel. A previous preset
  // would otherwise cut off the daily report but leave coverage unbounded.
  const dates = range
    ? { startDate: range.from || undefined, endDate: range.to || undefined }
    : preset === 'all' ? {} : { window: preset }
  const listDates = day ? { startDate: day, endDate: day } : dates
  const kept = { staleTime: GSC_STALE_MS, placeholderData: keepPreviousData } as const
  const coverageTrend = useQuery({
    ...getApiV1ProjectsByNameTrendsOptions({ client: heyClient, path, query: { surface: 'index-coverage', ...(range ? dates : { window: preset }) } }),
    ...kept,
  })
  const daily = useQuery({ ...getApiV1ProjectsByNameGoogleGscPerformanceDailyOptions({ client: heyClient, path, query: dates }), ...kept })
  const queries = useQuery({
    ...getApiV1ProjectsByNameGoogleGscQueryTotalsOptions({ client: heyClient, path, query: { ...listDates, limit: LIST_LIMIT } }), ...kept,
  })
  const pages = useQuery({
    ...getApiV1ProjectsByNameGoogleGscTopPagesOptions({ client: heyClient, path, query: { ...listDates, limit: LIST_LIMIT } }), ...kept,
  })
  // Which page Google showed for which query. Read when its list is opened.
  const pairs = useQuery({
    ...getApiV1ProjectsByNameGoogleGscQueryPagesOptions({
      client: heyClient, path, query: {
        ...listDates, limit: LIST_LIMIT,
        ...(findQuery && { query: findQuery }), ...(findPage && { page: findPage }), ...(position && { position: BANDS[position] }),
      },
    }),
    ...kept, enabled: list === 'pairs',
  })
  // Descending clicks, impressions and date can page through every stored row.
  // Other orderings and position filtering apply to a bounded extract.
  const serverSort = order.dir === 'desc' && (order.key === 'clicks' || order.key === 'impressions' || order.key === 'date') ? order.key : undefined
  const extract = !serverSort || Boolean(position)
  const dayFilters = { ...listDates, ...(findQuery && { query: findQuery }), ...(findPage && { page: findPage }) }
  const days = useQuery({
    ...getApiV1ProjectsByNameGoogleGscPerformanceOptions({
      client: heyClient, path, query: {
        ...dayFilters,
        ...(serverSort && serverSort !== 'clicks' && { orderBy: serverSort }),
        limit: extract ? LIST_LIMIT : REPORT_ROWS,
        ...(!extract && page > 1 && { offset: (page - 1) * REPORT_ROWS }),
      },
    }),
    ...kept,
  })

  /** Every saved row these filters leave, up to what one file holds, in the order on screen where the server can give it. */
  async function everyDay() {
    const rows: ApiGscPerformanceRow[] = []
    for (;;) {
      const { data } = await getApiV1ProjectsByNameGoogleGscPerformance({
        client: heyClient, path, throwOnError: true,
        query: { ...dayFilters, ...(serverSort && serverSort !== 'clicks' && { orderBy: serverSort }), limit: EXPORT_PAGE, offset: rows.length },
      })
      rows.push(...data.rows)
      if (!data.truncated || rows.length >= EXPORT_ROWS) return { rows: inPosition(rows, position), total: data.truncated ? data.totalMatching : inPosition(rows, position).length }
    }
  }

  return {
    period: { range, preset, pick: (next: MetricsWindow | { from: string; to: string }) => { period.pick(next); setDay(''); setPage(1) } },
    list, setList, day, setDay, find, setFind, position, setPosition, order, setOrder, page, setPage, extract,
    coverageTrend, daily, queries, pages, pairs, days, everyDay,
    /** Any reading ever saved, in or outside the dates on screen. */
    hasData: Boolean(daily.data?.daily.length || daily.data?.window?.latestDataDate || days.data?.latestAvailableDate || days.data?.totalMatching),
  }
}
type GscPerformanceState = ReturnType<typeof useGscPerformance>

/** The dates on screen and how far Google's data reaches, for the line under the page title. */
export function gscPerformanceLine({ daily, period: { range } }: GscPerformanceState): (string | null)[] {
  // The window ends where Google's data ends, not today. Naming the real range is what
  // stops a lagging tail reading as a drop. The field is absent on an older server.
  const read = daily.data?.window
  if (read?.startDate && read.endDate) {
    const behind = read.daysSinceLatestData ?? 0
    return [
      trendSpanLabel({ date: read.startDate }, { date: read.endDate }),
      // "Latest data", never "Google is N days behind": a day without traffic returns
      // no row, so a quiet tail cannot be told from an unpublished one.
      behind > 0 ? `latest data ${behind} day${behind === 1 ? '' : 's'} ago` : null,
    ]
  }
  if (!range || daily.isPlaceholderData) return []
  return [range.from && range.to ? trendSpanLabel({ date: range.from }, { date: range.to })
    : range.from ? `From ${formatChartDateLabel(range.from)}` : `Through ${formatChartDateLabel(range.to)}`]
}

export function GscPeriodMenu({ period }: GscPerformanceState) {
  return (
    <PeriodMenu
      presets={GSC_PERIODS}
      value={period.range ? null : period.preset}
      onChange={period.pick}
      label="Search Console time period"
      allowCustomRange
      openEnded
      from={period.range?.from}
      to={period.range?.to}
      onCustomRangeChange={period.pick}
    />
  )
}

export function GscPerformance({ projectName, report }: { projectName: string; report: GscPerformanceState }) {
  const { daily } = report
  const readings = daily.data?.daily.length ?? 0
  return (
    <div className="space-y-10">
      <h2 className="sr-only">Search performance</h2>
      {daily.isError && <FailedReads reads={[daily]}>Could not load the daily trend.</FailedReads>}
      {daily.isPending ? <p role="status" className="grid min-h-[280px] place-items-center text-copy-15 text-secondary">Loading search data…</p>
        : readings > 0 ? <GscFigures report={report} />
          : !daily.isError && <EmptyState as="h3" title="No readings in this period">Choose a longer period, or refresh the search data.</EmptyState>}
      <GscLists projectName={projectName} report={report} />
    </div>
  )
}

/**
 * The figures are the chart's own switch, as in Search Console, and the chart draws the chosen one from the
 * daily read, so it covers the whole period and not the rows on screen. The dashed fits come from the API.
 */
function GscFigures({ report }: { report: GscPerformanceState }) {
  // One figure at a time, so the chart keeps one scale.
  const [metric, setMetric] = usePageChoice<GscChartKey>('googleShow', 'clicks')
  const [showTrend, setShowTrend] = useState(true)
  const [open, setOpen] = useState(true)
  const [pair, setPair] = usePageChoice<'one' | 'both'>('googlePair', 'one', ['one', 'both'])
  const { daily: read, coverageTrend } = report
  // `trends` and `periodComparison` are optional at RUNTIME: a server older than the field omits it, and the
  // card must degrade to plain lines and a stated absence rather than crash.
  const { totals, daily, trends, periodComparison } = read.data!
  // `undefined` when the server predates the field; a missing metric is the same "not
  // measured" as an explicit null, and must never reach a formatter.
  const totalFor = (key: GscChartMetric): number | null => totals[key] ?? null
  const indexed = INDEXED_METRICS.flatMap((entry) => {
    const group = coverageTrend.data?.groups.find((g) => g.key === entry.engine)
    const figure = group?.figures.find((f) => f.key === 'indexed')
    return group && figure ? [{ ...entry, label: group.label, figure }] : []
  })
  const available = [
    ...GSC_CHART_METRICS.filter(m => totalFor(m.key) != null).map(m => m.key),
    ...indexed.filter(m => m.figure.value != null).map(m => m.key),
  ]
  const selected = available.includes(metric) ? metric : available[0]
  const measured = GSC_CHART_METRICS.find(m => m.key === selected)
  const indexedMetric = indexed.find(m => m.key === selected)

  // One row per CALENDAR DAY, not per returned row, from the first day with data. `daily` holds only
  // dates that produced data, but the server fits over the calendar, so its `startIndex`/`endIndex`
  // line up only with a calendar-dense series that starts where `daily` starts. It is also the honest
  // x-axis: a six-day quiet stretch should look like six days. Indexed pages can run past Google's
  // latest data; the range extends forward only, so every fit index stays put.
  const byDate = new Map(daily.map((d) => [d.date, d]))
  const indexedByDate = new Map(indexedMetric?.figure.series.map((point) => [point.date, point.value]))
  const lastDay = daily[daily.length - 1]!.date
  const lastIndexed = indexedMetric?.figure.series.at(-1)?.date
  const chartRows = calendarDateRange(daily[0]!.date, lastIndexed && lastIndexed > lastDay ? lastIndexed : lastDay)
    .map((date): Record<string, unknown> => ({ ...(byDate.get(date) ?? { date }), indexed: indexedByDate.get(date) ?? null }))
  const series: TrendChartSeries[] = measured ? [{
    dataKey: measured.key, label: measured.label, color: 'var(--you)', axisId: measured.key, inverted: measured.inverted,
    formatValue: measured.format, trend: showTrend ? trends?.[measured.key] ?? null : null,
  }] : indexedMetric ? [{
    dataKey: 'indexed', label: `${indexedMetric.label} indexed pages`, color: 'var(--you)', axisId: 'indexed',
    formatValue: (v: number) => v.toLocaleString(), connectNulls: true,
  }] : []

  const pickDay = (date: string) => { report.setDay(report.day === date ? '' : date); report.setPage(1) }

  const groups: TrendCardGroup[] = [{
    key: 'performance',
    label: 'Google search',
    help: `${gscComparisonBasisText(periodComparison)} The trend line shows the fitted direction. Click any day to narrow the lists below to it.`,
    basis: periodComparison?.comparable ? `vs prior ${periodComparison.days} ${periodComparison.days === 1 ? 'day' : 'days'}` : undefined,
    figures: GSC_CHART_METRICS.map((m): TrendCardFigure => {
      const value = totalFor(m.key)
      return {
        key: m.key,
        label: m.label,
        value: value === null ? 'Not recorded' : m.format(value),
        stateValue: value === null,
        change: gscTrendChange(periodComparison, m.key, m.inverted),
        // An unmeasured metric is shown as absent and cannot be charted:
        // never as 0, which would read as an impossibly good rank.
        interactive: true,
        disabled: value === null,
      }
    }),
  }]
  if (indexed.length) groups.push({
    key: 'indexed',
    label: 'Indexed pages',
    help: indexed.some(entry => entry.engine === 'google')
      ? 'Google counts pages that passed an inspection and pages that appeared in its results in the last 30 days. Index coverage counts inspected pages only, so it can show fewer.' : undefined,
    basis: sharedLevelBasis(indexed.map((entry) => entry.figure)),
    figures: indexed.map((entry): TrendCardFigure => ({
      key: entry.key,
      label: entry.label,
      value: entry.figure.value === null ? 'Not recorded' : entry.figure.value.toLocaleString(),
      stateValue: entry.figure.value === null,
      change: levelTrendChange(entry.figure.change, entry.figure.unit),
      interactive: true,
      disabled: entry.figure.value === null,
    })),
  })

  return (
    <div>
      <TrendCard
        variant="v8"
        name="Search performance figures"
        mode="compare"
        groups={groups}
        selected={pair === 'both' ? ['clicks', 'impressions'] : selected ? [selected] : []}
        // Pressing a figure draws its line in place of the last one:
        // two figures would need two scales, and the chart keeps one.
        onSelect={key => { setMetric(key as GscChartKey); setPair('one') }}
        refreshing={read.isPlaceholderData || coverageTrend.isPlaceholderData}
        chart={!open ? null : pair === 'both' ? (
          <SideBySideCharts engine="Google" data={chartRows} trends={showTrend ? trends : undefined} selectedX={report.day || null}
            onSelectX={read.isPlaceholderData ? undefined : pickDay} />
        ) : (
          <MultiAxisTrendChart
            height={336}
            ariaLabel="Google search performance by day"
            data={chartRows}
            xKey="date"
            series={series}
            xTickFormatter={formatChartDateTick}
            labelFormatter={formatChartDateLabel}
            onSelectX={read.isPlaceholderData ? undefined : pickDay}
            selectedX={report.day || null}
          />
        )}
        legendExtra={open ? <>
          <SideBySideSwitch on={pair === 'both'} onChange={on => setPair(on ? 'both' : 'one')} />
          {(measured || pair === 'both') && <label className="flex min-h-9 cursor-pointer items-center gap-2 text-copy-14 pointer-coarse:min-h-11">
            <input type="checkbox" checked={showTrend} onChange={event => setShowTrend(event.target.checked)}
              className="size-4 accent-(--you) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)" />
            Trend line
          </label>}
        </> : undefined}
        controls={<TrendToggle expanded={open} onChange={setOpen} />}
      />
      {read.isFetching && <p role="status" className="sr-only">Updating trend…</p>}
      {totals.position != null ? (totals.positionDays ?? totals.days) < totals.days && (
        <p className="mt-2 text-copy-14 text-secondary">
          Average position covers {totals.positionDays} of {totals.days} days. The rest have no property-level position recorded.
        </p>
      ) : (
        <p className="mt-2 text-copy-14 text-secondary">
          Average position needs a property-level sync. Run <code>canonry google sync</code> to record it.
        </p>
      )}
    </div>
  )
}

/** The same searches four ways: one row a query, a page, a query and page, or a query, page and day. */
function GscLists({ projectName, report }: { projectName: string; report: GscPerformanceState }) {
  const tabsId = useId()
  const { list, day, find, position, order, page, extract } = report
  const measuredDays = report.daily.data?.daily ?? []
  const contains = (text: string, part: string) => text.toLowerCase().includes(part.trim().toLowerCase())
  const filtered = Boolean(find.query || find.page || position)

  const queryView = useReportColumns('google-queries', queryColumns)
  const pairView = useReportColumns('google-query-pages', pairColumns)
  const dayView = useReportColumns('google-days', dayColumns)
  const queryRows = inPosition(report.queries.data?.rows ?? [], position).filter(row => contains(row.query, find.query))
  const pageRows = (report.pages.data?.rows ?? []).filter(row => contains(row.page, find.page))
  const pairRows = report.pairs.data?.rows ?? []
  const queries = useReportTable(queryRows,
    queryView.shown, { initialOrder: MOST_CLICKS })
  const pages = useReportTable(pageRows, pageColumns, { initialOrder: MOST_CLICKS })
  const pairs = useReportTable(pairRows, pairView.shown, { initialOrder: MOST_CLICKS })
  const loaded = report.days.data?.rows ?? []
  // The server cuts the pages of an order it can read in. An extract holds every row it covers, and is cut here.
  const days = useReportTable(inPosition(loaded, position), dayView.shown,
    { external: { order, sort(next) { report.setOrder(next); report.setPage(1) }, page: extract ? page : 1 } })
  const matching = report.days.data?.totalMatching ?? 0
  const dayTotal = extract ? days.totalRows : matching
  const lastPage = Math.max(1, Math.ceil(dayTotal / REPORT_ROWS))
  const pastEnd = report.days.isSuccess && report.days.fetchStatus === 'idle' && page > lastPage
  const { setPage } = report
  useEffect(() => { if (pastEnd) setPage(lastPage) }, [pastEnd, lastPage, setPage])

  function narrow(change: () => void) {
    change()
    report.setPage(1)
  }
  const read = report[list]
  const totals = report.queries.data
  const pagesCut = report.pages.data?.rows.length === LIST_LIMIT
  // Google's per-query rows and its daily totals are saved apart, so the first can start later.
  const queriesFrom = totals?.window.earliestDataDate
  const notes = {
    queries: [
      totals?.truncated && `The ${LIST_LIMIT} queries with the most clicks of ${totals.totalMatching.toLocaleString('en-US')}. Search and sorting cover these.`,
      !day && queriesFrom && measuredDays[0] && measuredDays[0].date < queriesFrom && `Saved queries start ${formatChartDateLabel(queriesFrom)}.`,
      totals?.rows.some(row => row.source !== 'google') && 'On days without Google’s own total for a query, one search that showed two pages counts twice.',
    ].filter(Boolean).join(' '),
    pairs: report.pairs.data?.truncated ? `The ${LIST_LIMIT} with the most clicks of ${report.pairs.data.totalMatching.toLocaleString('en-US')}. Sorting covers these, and the filters cover all.` : '',
    pages: pagesCut ? `The ${LIST_LIMIT} pages with the most clicks. Search and sorting cover these.` : '',
  }

  return (
    <section aria-label="Queries and pages" className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <CountTabs id={tabsId} label="Queries and pages" value={list} onChange={report.setList} tabs={[
          { key: 'queries', label: 'Queries', count: totals && (find.query || position ? queries.totalRows : totals.totalMatching) },
          { key: 'pages', label: 'Pages', count: report.pages.data && (pagesCut && !find.page ? `${LIST_LIMIT}+` : pages.totalRows) },
          { key: 'pairs', label: 'Query and page', count: report.pairs.data?.totalMatching },
          { key: 'days', label: 'By day', count: report.days.data && dayTotal },
        ]} />
        <div className="ml-auto flex flex-wrap items-center gap-3 max-sm:ml-0">
          {(filtered || day) && (
            <Button type="button" variant="ghost" size="lg" onClick={() => narrow(() => { report.setFind(NO_FILTERS); report.setPosition(''); report.setDay('') })}>Clear filters</Button>
          )}
          {list !== 'pages' && <ChoiceMenu label="Position" options={POSITIONS} value={position} onChange={next => narrow(() => report.setPosition(next))} />}
          <ChoiceMenu label="Day" value={day} disabled={report.daily.isPlaceholderData} align="right" onChange={next => narrow(() => report.setDay(next))} options={[
            { value: '', label: 'All days' },
            ...(day && !measuredDays.some(reading => reading.date === day) ? [{ value: day, label: formatChartDateLabel(day) }] : []),
            ...measuredDays.map(reading => ({
              value: reading.date, label: formatChartDateLabel(reading.date),
              description: `${reading.clicks.toLocaleString('en-US')} clicks, shown ${reading.impressions.toLocaleString('en-US')} times`,
            })).reverse(),
          ]} />
          {list !== 'pages' && <DataTableSearch value={find.query} onChange={query => narrow(() => report.setFind({ ...find, query }))} label="Find a query" placeholder="Find a query" className={list === 'queries' ? undefined : 'w-44'} />}
          {list !== 'queries' && <DataTableSearch value={find.page} onChange={next => narrow(() => report.setFind({ ...find, page: next }))} label="Find a page" placeholder="Find a page" className={list === 'pages' ? undefined : 'w-44'} />}
          {list === 'queries' && <ColumnsMenu columns={queryView} />}
          {list === 'pairs' && <ColumnsMenu columns={pairView} />}
          {list === 'days' && <ColumnsMenu columns={dayView} />}
          {list === 'queries' ? <ExportRows key="queries" project={projectName} name="google-queries" columns={queryColumns} rows={queryRows} />
            : list === 'pages' ? <ExportRows key="pages" project={projectName} name="google-pages" columns={pageColumns} rows={pageRows} />
              : list === 'pairs' ? <ExportRows key="pairs" project={projectName} name="google-queries-and-pages" columns={pairColumns} rows={pairRows} />
                : <ExportRows key="days" project={projectName} name="google-by-day" columns={dayColumns} rows={days.rows} load={report.everyDay} />}
        </div>
      </div>
      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${list}`} className={cn('transition-opacity', read.isPlaceholderData && 'opacity-60')}>
        {read.isError ? <FailedReads reads={[read]}>Could not load these rows.</FailedReads>
          : read.isPending || (list === 'days' && pastEnd) ? <p role="status" className="py-6 text-copy-15 text-secondary">Loading results…</p>
            : !{ queries, pages, pairs, days }[list].totalRows ? <p className="border-t border-(--line-control) py-6 text-copy-15 text-secondary">{filtered || day ? 'No rows match these filters.' : 'No rows in this period.'}</p>
              : list === 'queries' ? <ReportRows table={queries} label="Queries" itemLabel="queries" rowKey={row => row.query} note={notes.queries || undefined} />
                : list === 'pages' ? <ReportRows table={pages} label="Pages" itemLabel="pages" rowKey={row => row.page} note={notes.pages || undefined} />
                  : list === 'pairs' ? <ReportRows table={pairs} label="Queries and their pages" itemLabel="rows" rowKey={row => JSON.stringify([row.query, row.page])} note={notes.pairs || undefined} />
                  : <>
                    <ReportRows table={days} label="Queries and pages by day" rowKey={(row, i) => JSON.stringify([row.date, row.query, row.page, row.country, row.device, i])} />
                    <DataTablePagination page={page} pageSize={REPORT_ROWS} visibleRows={days.rows.length} totalRows={dayTotal}
                      loading={report.days.isPlaceholderData} onPageChange={report.setPage} />
                    {extract && report.days.data && (
                      <p className="mt-3 text-copy-14 text-secondary">
                        Position and this order cover {loaded.length.toLocaleString('en-US')} loaded rows of {matching.toLocaleString('en-US')}.
                        {report.days.data.truncated && ' Search for a query or a page to reach the others.'}
                      </p>
                    )}
                  </>}
      </div>
    </section>
  )
}
