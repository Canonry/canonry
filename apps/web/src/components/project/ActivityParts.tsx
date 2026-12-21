import { Fragment, useId, useMemo, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowRight, ArrowUp, ArrowUpDown, ChartColumn, ChevronDown, ChevronRight, ChevronUp, Table2 } from 'lucide-react'
import {
  deltaPercent,
  formatGaOverviewValue,
  formatPercent,
  formatPointDelta,
  gaOverviewChangeTone,
  isGaOverviewWindow,
  GA_OVERVIEW_METRICS,
  GA_OVERVIEW_METRIC_ORDER,
  GA_OVERVIEW_WINDOW_DAYS,
  GaOverviewChangeTones,
  GaOverviewUnits,
  RatioUnits,
  formatCalendarDay,
  type GaOverviewMetricKey,
  type GaOverviewResponse,
} from '@canonry/canonry-contracts'
import {
  Area,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  RechartsTooltip,
  ResponsiveContainer,
  XAxis,
  YAxis,
  CHART_AXIS_STROKE,
  CHART_AXIS_TICK,
  CHART_GRID_STROKE,
  CHART_NEUTRAL,
  CHART_SERIES_COLORS,
  CHART_TOOLTIP_STYLE,
  formatChartDateLabel,
  formatChartDateMonthDay,
  formatChartDateTick,
} from '../shared/ChartPrimitives.js'
import { Button } from '../ui/button.js'
import { DataTablePagination, DataTableSearch, useClientTable } from '../shared/DataTableControls.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { TrendCard, type TrendCardChange, type TrendCardFigure } from '../shared/TrendCard.js'
import {
  BASELINE_DATA_KEY,
  buildStackedChartRows,
  type StackedSeriesInput,
} from '../../lib/stacked-chart-rows.js'

/**
 * Shared pieces of the Activity tab: one heading per section, flat rows of
 * figures instead of card grids, one table-header style, grouped tables whose
 * raw rows open in place, and stacked charts with a checkbox legend.
 */

export type SortDir = 'asc' | 'desc'

/** Every Activity table header, sortable or not, renders in this one style. */
export const TABLE_HEAD_TEXT = 'text-label-13 normal-case text-secondary'

export function SectionHeading({ id, title, tooltip, meta, actions }: {
  id?: string
  title: string
  tooltip?: string
  meta?: ReactNode
  actions?: ReactNode
}) {
  return (
    <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        {/* The tooltip is the heading's sibling: a button inside the heading
            would become part of its accessible name. */}
        <div className="flex items-center gap-1.5">
          <h2 id={id} tabIndex={-1} className="text-heading-16 text-primary">{title}</h2>
          {tooltip && <InfoTooltip text={tooltip} />}
        </div>
        {meta && <p className="min-w-0 text-copy-13 text-secondary [overflow-wrap:anywhere]">{meta}</p>}
      </div>
      {actions}
    </div>
  )
}

/**
 * Rows of collapsed detail under a row of figures. The figures' bottom rule
 * already divides them from the first row, so that row draws no rule of its own.
 */
export function DisclosureRows({ children }: { children: ReactNode }) {
  return <div className="[&>details:first-child]:border-t-0">{children}</div>
}

/**
 * One collapsed row of detail, closed by default: its label and one summary
 * figure in the row, the chart or table in place once opened. These are the
 * shared `.visibility-disclosure` rows, so Activity reads like AI Visibility.
 * The detail mounts only while open: a chart drawn into a closed row has no size.
 * Help never goes in the row: a button inside a summary toggles the disclosure
 * and joins its accessible name.
 */
export function DisclosureRow({ label, meta, children }: { label: string; meta: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <details className="visibility-disclosure" aria-label={label} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary className="visibility-disclosure-summary">
        <span className="visibility-disclosure-label">{label}</span>
        <span className="visibility-disclosure-meta">{meta}</span>
      </summary>
      {open && <div className="visibility-disclosure-panel">{children}</div>}
    </details>
  )
}

export interface KpiItem {
  label: string
  value: string
  detail?: string
  tooltip?: string
  /** Optional interactive drill-down action (renders the value + detail as a native button). */
  onAction?: () => void
  active?: boolean
  actionHint?: string
}

const KPI_COLUMNS: Record<number, string> = {
  3: 'lg:grid-cols-3',
  4: 'lg:grid-cols-4',
  5: 'lg:grid-cols-5',
}

/** A flat row of figures. Totals and shares have no bounded scale, so no gauges or cards. */
export function KpiRow({ items, label }: { items: readonly KpiItem[]; label: string }) {
  // A bare <dl> takes no accessible name, so the named group carries it.
  return (
    <div role="group" aria-label={label} className="@container">
      <dl className={`grid grid-cols-2 gap-y-4 border-b border-default pb-4 sm:grid-cols-3 ${KPI_COLUMNS[items.length] ?? 'lg:grid-cols-4'}`}>
        {items.map(item => (
          <div
            key={item.label}
            className={`min-w-0 pr-3 transition-colors lg:not-first:border-l lg:not-first:border-default lg:not-first:pl-4 ${item.active ? 'bg-surface-subtle -mx-2 px-2 py-1 -my-1' : ''}`}
          >
            <dt className="flex items-center gap-1 text-label-13 text-secondary">
              {item.label}
              {item.tooltip && <InfoTooltip text={item.tooltip} />}
            </dt>
            {item.onAction ? (
              <dd className="mt-1">
                <button
                  type="button"
                  onClick={item.onAction}
                  aria-pressed={item.active}
                  title={item.actionHint}
                  className="group block w-full cursor-pointer rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400"
                >
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-heading-20 @min-[940px]:text-heading-24 text-primary tabular-nums group-hover:underline" title={item.value}>{item.value}</span>
                    <ArrowRight aria-hidden="true" className="size-3.5 shrink-0 text-secondary group-hover:text-link" />
                  </span>
                  {item.detail && <span className="mt-0.5 block text-label-13 text-secondary tabular-nums">{item.detail}</span>}
                </button>
              </dd>
            ) : (
              <>
                <dd className="mt-1 truncate text-heading-20 @min-[940px]:text-heading-24 text-primary tabular-nums" title={item.value}>{item.value}</dd>
                {item.detail && <dd className="mt-0.5 text-label-13 text-secondary tabular-nums">{item.detail}</dd>}
              </>
            )}
          </div>
        ))}
      </dl>
    </div>
  )
}

export function SortHeader<K extends string>({ label, sortKey, current, dir, onSort, align, help }: {
  label: string
  sortKey: K
  current: K
  dir: SortDir
  onSort: (key: K) => void
  align: 'left' | 'right'
  /** Method text beside the header. A sibling of the sort button, so it never toggles the sort or joins its name. */
  help?: string
}) {
  const active = current === sortKey
  const Indicator = active ? dir === 'asc' ? ArrowUp : ArrowDown : ArrowUpDown
  const button = (
    // A button does not inherit text-transform, so it repeats the header
    // style; otherwise sortable headers render in mixed case.
    <button
      type="button"
      className={`${TABLE_HEAD_TEXT} inline-flex ${align === 'right' ? 'flex-row-reverse' : ''} cursor-pointer select-none items-center gap-1 rounded align-middle transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-mono-400`}
      onClick={() => onSort(sortKey)}
    >
      {label}
      <Indicator aria-hidden="true" className={active ? 'size-3.5 shrink-0 text-primary' : 'size-3.5 shrink-0 text-muted @max-[54rem]:hidden'} />
    </button>
  )
  return (
    <th
      scope="col" className={`py-2 ${align === 'right' ? 'pl-4 text-right' : 'text-left'}`}
      aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}
    >
      {help
        ? <span className="inline-flex items-center gap-1 align-middle">{button}<InfoTooltip text={help} /></span>
        : button}
    </th>
  )
}

export function PlainHeader({ label, align, help }: { label: string; align: 'left' | 'right'; help?: string }) {
  // Same structure as SortHeader (sized text inside an unsized cell), so plain
  // and sortable headers share one baseline.
  return (
    <th className={`py-2 ${align === 'right' ? 'pl-4 text-right' : 'text-left'}`}>
      {help
        ? <span className="inline-flex items-center gap-1"><span className={TABLE_HEAD_TEXT}>{label}</span><InfoTooltip text={help} /></span>
        : <span className={TABLE_HEAD_TEXT}>{label}</span>}
    </th>
  )
}

export function nextSort<K extends string>(current: { key: K; dir: SortDir }, key: K, firstDir: SortDir = 'desc'): { key: K; dir: SortDir } {
  if (current.key === key) return { key, dir: current.dir === 'desc' ? 'asc' : 'desc' }
  return { key, dir: firstDir }
}

export function compareBy<T>(key: keyof T, dir: SortDir) {
  return (a: T, b: T): number => {
    const av = a[key]
    const bv = b[key]
    const order = typeof av === 'string' && typeof bv === 'string'
      ? av.localeCompare(bv)
      : Number(av) - Number(bv)
    return dir === 'asc' ? order : -order
  }
}

/** Order by a value the API sent; a missing value sorts last in either direction. */
export function compareNullsLast<T>(valueOf: (item: T) => number | null, dir: SortDir) {
  return (a: T, b: T): number => {
    const av = valueOf(a)
    const bv = valueOf(b)
    if (av === null || bv === null) return Number(av === null) - Number(bv === null)
    return dir === 'asc' ? av - bv : bv - av
  }
}

export interface ReferralGroup<Row> {
  label: string
  key?: string
  sessions: number
  organicSessions: number
  paidSessions: number
  share: number
  sources: readonly Row[]
}

const GROUP_SORT_KEYS = ['label', 'sessions', 'organicSessions', 'paidSessions', 'share'] as const
type GroupSortKey = typeof GROUP_SORT_KEYS[number]

/**
 * A column after Share, for a table that carries more API figures per group.
 * The cell is rendered whole (`render` returns the `<td>`), and sorting reads
 * `sortValue` as the API sent it: the table never derives a figure.
 */
export interface ReferralGroupColumn<Group> {
  key: string
  label: string
  /** Method text in an InfoTooltip beside the header. */
  help?: string
  /** Sort by this value, missing values last; omit for a column that does not sort. */
  sortValue?: (group: Group) => number | null
  /** Direction of the first click on this header. */
  firstDir?: SortDir
  render: (group: Group) => ReactNode
}

/**
 * Groups (engines, platforms) with their raw source rows behind a disclosure.
 * Every figure is the API's; sorting only reorders the groups it sent.
 */
export function GroupedReferralTable<Group extends ReferralGroup<unknown>>({
  groups,
  groupLabel,
  platforms = false,
  caption,
  childColumns,
  childRowKey,
  renderChildCells,
  pinLast,
  extraColumns = [],
  defaultSort,
  referenceRow,
  chartSeries,
  context,
}: {
  groups: readonly Group[]
  groupLabel: string
  platforms?: boolean
  caption: string
  childColumns: ReadonlyArray<{ label: string; align: 'left' | 'right'; help?: string }>
  childRowKey: (row: Group['sources'][number]) => string
  renderChildCells: (row: Group['sources'][number]) => ReactNode
  /** Groups kept at the bottom under every sort, as the API orders them (the unattributed AI group). */
  pinLast?: (group: Group) => boolean
  /** Figures after Share, in order. */
  extraColumns?: ReadonlyArray<ReferralGroupColumn<Group>>
  /** The sort on first render; sessions descending when omitted. */
  defaultSort?: { key: string; dir: SortDir }
  /** A reference row (a site-wide figure) pinned above the groups under every sort. */
  referenceRow?: ReactNode
  chartSeries?: StackedSeriesInput['series']
  context?: ReactNode
}) {
  const baseId = useId()
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set())
  const [selectedSort, setSort] = useState<{ key: string; dir: SortDir }>()
  // Changing dates can remove Rank. Keep the user's sort for when the column returns.
  const sort = selectedSort && (
    GROUP_SORT_KEYS.some(key => key === selectedSort.key)
    || extraColumns.some(column => column.key === selectedSort.key && column.sortValue)
  ) ? selectedSort : defaultSort ?? { key: 'sessions', dir: 'desc' as const }
  const sorted = useMemo(() => {
    const extra = extraColumns.find(column => column.key === sort.key)
    const byColumn = extra?.sortValue
      ? compareNullsLast<Group>(extra.sortValue, sort.dir)
      : compareBy<Group>(sort.key as GroupSortKey, sort.dir)
    return [...groups].sort((a, b) => (
      Number(pinLast?.(a) ?? false) - Number(pinLast?.(b) ?? false) || byColumn(a, b)
    ))
  }, [groups, sort, pinLast, extraColumns])
  const table = useClientTable({ rows: sorted, getSearchText: group => group.label, pageSize: 10 })
  const onSort = (key: string) => {
    table.setPage(1)
    setSort(nextSort(
      sort,
      key,
      extraColumns.find(column => column.key === key)?.firstDir ?? (key === 'label' ? 'asc' : 'desc'),
    ))
  }
  const toggle = (label: string) => setExpanded(current => {
    const next = new Set(current)
    if (next.has(label)) next.delete(label)
    else next.add(label)
    return next
  })

  return (
    <>
      {platforms && (
        <div className="mb-3 flex flex-wrap items-center gap-3">
          <h3 className="text-heading-16 text-heading">Platform performance</h3>
          <DataTableSearch className="min-w-0 max-w-full sm:w-48" label="Filter platforms" placeholder="Find a platform" value={table.query} onChange={table.setQuery} />
          <span className="text-label-13 text-secondary">{table.totalRows} {table.totalRows === 1 ? 'platform' : 'platforms'}</span>
          <select className="setup-input max-w-full sm:hidden" aria-label="Sort platforms" value={sort.key} onChange={event => onSort(event.target.value)}>
            <option value="label">Platform</option>
            <option value="sessions">Sessions</option>
            <option value="organicSessions">Organic</option>
            <option value="paidSessions">Paid</option>
            <option value="share">Share</option>
            {extraColumns.filter(column => column.sortValue).map(column => <option key={column.key} value={column.key}>{column.label}</option>)}
          </select>
          <Button type="button" size="sm" variant="outline" className="sm:hidden" onClick={() => onSort(sort.key)}>{sort.dir === 'asc' ? 'Ascending' : 'Descending'}</Button>
          {table.hasQuery && <Button size="sm" variant="ghost" onClick={() => table.setQuery('')}>Clear filter</Button>}
          {context && <p className="min-w-0 text-copy-13 text-secondary [overflow-wrap:anywhere] sm:ml-auto">{context}</p>}
        </div>
      )}
      <div className="@container overflow-x-auto">
      <table className={`w-full text-label-14 ${platforms ? 'gsc-report-table @max-[58rem]:[&_th:not(:first-child)]:pl-2 @max-[58rem]:[&_td:not(:first-child)]:pl-2' : 'min-w-[36rem]'}`}>
        <caption className="sr-only">{caption}</caption>
        <thead className={platforms ? 'max-sm:hidden' : undefined}>
          <tr className="border-b border-default">
            <SortHeader label={groupLabel} sortKey="label" current={sort.key} dir={sort.dir} onSort={onSort} align="left" />
            <SortHeader label="Sessions" sortKey="sessions" current={sort.key} dir={sort.dir} onSort={onSort} align="right" />
            <SortHeader label="Organic" sortKey="organicSessions" current={sort.key} dir={sort.dir} onSort={onSort} align="right" />
            <SortHeader label="Paid" sortKey="paidSessions" current={sort.key} dir={sort.dir} onSort={onSort} align="right" />
            <SortHeader label="Share" sortKey="share" current={sort.key} dir={sort.dir} onSort={onSort} align="right" />
            {extraColumns.map(column => (column.sortValue
              ? <SortHeader key={column.key} label={column.label} sortKey={column.key} current={sort.key} dir={sort.dir} onSort={onSort} align="right" help={column.help} />
              : <PlainHeader key={column.key} label={column.label} align="right" help={column.help} />))}
          </tr>
        </thead>
        <tbody>
          {referenceRow}
          {platforms && table.hasQuery && table.totalRows === 0 && <tr><td colSpan={5 + extraColumns.length} className="py-6 text-center text-copy-14 text-secondary">No matching platforms.</td></tr>}
          {(platforms ? table.rows : sorted).map((group, index) => {
            const groupKey = group.key ?? group.label
            const seriesIndex = chartSeries?.findIndex(series => series.key === groupKey) ?? -1
            const color = seriesIndex < 0 ? CHART_NEUTRAL.textDim : seriesColor(groupKey, seriesIndex)
            const open = expanded.has(groupKey)
            const panelId = `${baseId}-group-${index}`
            const count = group.sources.length
            return (
              <Fragment key={groupKey}>
                <tr className={`border-t border-subtle ${open ? 'bg-surface-subtle' : 'hover:bg-surface-hover/50 focus-within:bg-surface-hover/50'}`}>
                  <td className="py-1.5 pr-3">
                    <button
                      type="button"
                      aria-expanded={open}
                      aria-controls={open ? panelId : undefined}
                      onClick={() => toggle(groupKey)}
                      className="inline-flex min-h-8 max-w-full items-center gap-2 rounded text-left text-strong hover:text-primary focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-mono-400 pointer-coarse:min-h-11"
                    >
                      {open
                        ? <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-secondary" />
                        : <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted" />}
                      {platforms && chartSeries?.length ? <span aria-hidden="true" className="size-2.5 shrink-0 rounded-sm" style={{ backgroundColor: color }} /> : null}
                      <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                        <span className="min-w-0 text-copy-14-strong [overflow-wrap:anywhere]">{group.label}</span>
                        <span className="shrink-0 text-label-13 text-secondary tabular-nums">{count} {count === 1 ? 'source' : 'sources'}</span>
                      </span>
                    </button>
                  </td>
                  <td data-label="Sessions" className="py-2 pl-4 text-right text-primary tabular-nums">{group.sessions.toLocaleString()}</td>
                  <td data-label="Organic" className="py-2 pl-4 text-right text-secondary tabular-nums">{group.organicSessions.toLocaleString()}</td>
                  <td data-label="Paid" className="py-2 pl-4 text-right text-secondary tabular-nums">{group.paidSessions.toLocaleString()}</td>
                  <td data-label="Share" className="py-2 pl-4 text-right text-secondary tabular-nums">
                    <span className="inline-flex items-center justify-end gap-2">
                      {platforms && (
                        <span aria-hidden="true" className="hidden h-1.5 w-12 overflow-hidden rounded-sm bg-surface-inset @min-[58rem]:block @min-[64rem]:w-20">
                          <span className="block h-full origin-left rounded-sm" style={{ backgroundColor: color, transform: `scaleX(${group.share})` }} />
                        </span>
                      )}
                      <span className="min-w-12">{formatPercent(group.share)}</span>
                    </span>
                  </td>
                  {extraColumns.map(column => <Fragment key={column.key}>{column.render(group)}</Fragment>)}
                </tr>
                {open && (
                  <tr id={panelId}>
                    <td colSpan={5 + extraColumns.length} className="pb-3 pl-6">
                      <div className="overflow-x-auto material-base px-3 pb-1">
                        <table className={`w-full text-label-13 ${platforms ? 'sm:min-w-[32rem]' : 'min-w-[32rem]'}`}>
                          <caption className="sr-only">{`${group.label} sources`}</caption>
                          <thead>
                            <tr>
                              {childColumns.map(column => <PlainHeader key={column.label} label={column.label} align={column.align} help={column.help} />)}
                            </tr>
                          </thead>
                          <tbody>
                            {group.sources.map(row => (
                              <tr key={childRowKey(row)} className="border-t border-subtle">{renderChildCells(row)}</tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            )
          })}
        </tbody>
      </table>
      </div>
      {platforms && table.totalPages > 1 && <DataTablePagination page={table.page} pageSize={table.pageSize} visibleRows={table.rows.length}
        totalRows={table.totalRows} onPageChange={table.setPage} itemLabel="platforms" />}
    </>
  )
}

/** Series colours in stacking order; `other` is always the neutral grey. */
function seriesColor(key: string, index: number): string {
  return key === 'other' ? CHART_NEUTRAL.textDim : CHART_SERIES_COLORS[index % CHART_SERIES_COLORS.length]!
}

/**
 * A stacked daily chart of server-built series, with a checkbox legend that
 * shows and hides each series. `baseline` is an optional reference line
 * (total sessions), off by default so the stack keeps its own scale.
 */
export function StackedSeriesChart({ input, baseline, baselineLabel, label, height = 224, dailyBars = false }: {
  dailyBars?: boolean
  input: StackedSeriesInput | undefined
  baseline?: ReadonlyArray<{ date: string; value: number }>
  baselineLabel?: string
  label: string
  height?: number
}) {
  const { rows, series } = useMemo(() => buildStackedChartRows(input, baseline), [input, baseline])
  // Hidden series by their stable `key`, never by `dataKey`: dataKeys follow
  // rank (`s0` is the largest), and a new range can reorder the series.
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set())
  const [showBaseline, setShowBaseline] = useState(false)
  const [tableMode, setTableMode] = useState(false)
  const table = useClientTable({ rows, pageSize: 10 })
  const [date, setDate] = useState('')
  if (rows.length === 0) return null
  const selected = series.filter(entry => !hidden.has(entry.key))
  // A replacement window may contain only previously hidden series.
  const visible = selected.length ? selected : series
  const current = rows.find(row => row.date === date) ?? rows.at(-1)!
  const labels = new Map(series.map(entry => [entry.dataKey, entry.label]))
  const toggle = (key: string) => setHidden(current => {
    const next = new Set(selected.length ? current : [])
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })

  return (
    <div className="flex flex-col">
      {dailyBars && (
        <div className="order-first flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-heading-16 text-primary">Daily sessions by platform</h3>
          <Button type="button" size="sm" variant="ghost" onClick={() => setTableMode(value => !value)}>
            {tableMode ? <ChartColumn aria-hidden="true" className="size-3.5" /> : <Table2 aria-hidden="true" className="size-3.5" />}
            {tableMode ? 'Chart' : 'Table'}
          </Button>
        </div>
      )}
      {tableMode ? (
        <div className="order-2 overflow-x-auto">
          <table className="data-table tabular-nums" aria-label="Daily sessions by platform">
            <thead><tr><th>Date</th>{visible.map(item => <th className="text-right" key={item.key}>{item.label}</th>)}</tr></thead>
            <tbody>{table.rows.map(row => (
              <tr key={String(row.date)}>
                <td className="whitespace-nowrap">{formatChartDateLabel(String(row.date))}</td>
                {visible.map(item => <td className="text-right" key={item.key}>{row[item.dataKey]?.toLocaleString()}</td>)}
              </tr>
            ))}</tbody>
          </table>
          <DataTablePagination page={table.page} pageSize={table.pageSize} visibleRows={table.rows.length} totalRows={table.totalRows} onPageChange={table.setPage} itemLabel="days" />
        </div>
      ) : <>
      <div role="img" aria-label={label} style={{ height }} className={dailyBars ? 'order-2 min-w-0' : undefined}>
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={rows} margin={{ top: 4, right: 4, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 4" vertical={false} />
            <XAxis dataKey="date" tick={CHART_AXIS_TICK} tickLine={false} axisLine={{ stroke: CHART_AXIS_STROKE }} tickFormatter={formatChartDateTick} minTickGap={24} />
            <YAxis tick={CHART_AXIS_TICK} tickLine={false} axisLine={false} allowDecimals={false} width={36} />
            <RechartsTooltip
              {...CHART_TOOLTIP_STYLE}
              labelFormatter={formatChartDateLabel}
              formatter={(value, name) => [
                typeof value === 'number' ? value.toLocaleString() : String(value ?? 0),
                name === BASELINE_DATA_KEY ? (baselineLabel ?? 'Total') : (labels.get(String(name)) ?? String(name)),
              ]}
            />
            {visible.map(entry => {
              const color = seriesColor(entry.key, series.indexOf(entry))
              return dailyBars ? (
                <Bar key={entry.dataKey} dataKey={entry.dataKey} name={entry.dataKey} fill={color} stackId="stack" isAnimationActive={false} />
              ) : (
                <Area key={entry.dataKey} type="monotone" dataKey={entry.dataKey} name={entry.dataKey} stackId="stack"
                      stroke={color} fill={color} fillOpacity={0.35} strokeWidth={1.5} />
              )
            })}
            {showBaseline && baselineLabel && (
              <Line type="monotone" dataKey={BASELINE_DATA_KEY} name={BASELINE_DATA_KEY} stroke={CHART_NEUTRAL.textFaint}
                    strokeWidth={1.5} strokeDasharray="5 4" dot={false} connectNulls />
            )}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {dailyBars && (
        <div className="order-3 mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-label-13 text-secondary">
          <select className="setup-input max-w-full" aria-label="Read platform sessions on date" value={String(current.date)} onChange={event => setDate(event.target.value)}>
            {rows.map(row => <option key={String(row.date)} value={String(row.date)}>{formatChartDateLabel(String(row.date))}</option>)}
          </select>
          <span aria-live="polite" className="min-w-0 tabular-nums [overflow-wrap:anywhere]">
            {visible.map(entry => `${entry.label} ${current[entry.dataKey]?.toLocaleString()}`).join(' · ')}
          </span>
        </div>
      )}
      </>}
      <fieldset className="my-2 flex min-w-0 flex-wrap gap-x-5 text-label-13 text-secondary">
        <legend className="sr-only">{`${label} series`}</legend>
        {series.map((entry, index) => (
          <label key={entry.key} className="flex min-h-9 min-w-0 items-center gap-2">
            <input
              type="checkbox"
              className="size-3.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400"
              style={{ accentColor: seriesColor(entry.key, index) }}
              checked={visible.includes(entry)}
              disabled={visible.length === 1 && visible.includes(entry)}
              aria-label={entry.label}
              onChange={() => toggle(entry.key)}
            />
            <span className="min-w-0 [overflow-wrap:anywhere]">{entry.label}</span>
            {dailyBars && <span className="text-label-13-strong tabular-nums text-primary">{input?.series[index]?.sessions.toLocaleString()}</span>}
          </label>
        ))}
        {baselineLabel && (
          <label className="flex min-h-9 min-w-0 items-center gap-2">
            <input
              type="checkbox"
              className="size-4 accent-mono-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400"
              checked={showBaseline}
              onChange={() => setShowBaseline(value => !value)}
            />
            <svg aria-hidden="true" width="18" height="10" viewBox="0 0 18 10" className="shrink-0">
              <line x1="0" y1="5" x2="18" y2="5" stroke={CHART_NEUTRAL.textFaint} strokeWidth="2" strokeDasharray="5 3" />
            </svg>
            {baselineLabel}
          </label>
        )}
      </fieldset>
    </div>
  )
}

/** The figures the Site traffic card shows first: GA4's headline pair, then what Canonry reads most. */
export const SITE_TRAFFIC_DEFAULT_SLOTS: readonly GaOverviewMetricKey[] = ['sessions', 'activeUsers', 'organicSessions', 'engagementRate', 'keyEvents']
const SITE_TRAFFIC_SLOTS_KEY = 'canonry.siteTraffic.slots'

function isOverviewMetric(value: unknown): value is GaOverviewMetricKey {
  return typeof value === 'string' && GA_OVERVIEW_METRIC_ORDER.some(key => key === value)
}

/** The viewer's own choice of figures, kept in this browser only. Defaults when storage is unavailable or stale. */
function readSlots(): GaOverviewMetricKey[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(SITE_TRAFFIC_SLOTS_KEY) ?? 'null')
    if (Array.isArray(parsed) && parsed.length === SITE_TRAFFIC_DEFAULT_SLOTS.length && parsed.every(isOverviewMetric)) {
      return [...parsed]
    }
  } catch {
    // Storage blocked or unreadable: the defaults are the whole fallback.
  }
  return [...SITE_TRAFFIC_DEFAULT_SLOTS]
}

function writeSlots(slots: readonly GaOverviewMetricKey[]): void {
  try {
    window.localStorage.setItem(SITE_TRAFFIC_SLOTS_KEY, JSON.stringify(slots))
  } catch {
    // A per-viewer convenience: without storage the choice lasts this visit.
  }
}

/** The server's change against the previous period, coloured by whether it is good news for this figure. */
function overviewChange(metric: GaOverviewMetricKey, change: number | null, basis: string): TrendCardChange {
  const tone = gaOverviewChangeTone(metric, change)
  if (tone === null || change === null) return { kind: 'note', text: 'No earlier data' }
  return {
    kind: 'delta',
    amount: formatPercent(Math.abs(change), RatioUnits.percent),
    direction: change > 0 ? 'up' : change < 0 ? 'down' : 'flat',
    tone: tone === GaOverviewChangeTones.better ? 'better' : tone === GaOverviewChangeTones.worse ? 'worse' : 'neutral',
    basis,
  }
}

/**
 * GA4's overview card on the shared trend card: five figure slots whose labels
 * are pickers, as in GA4 (picking a figure already shown swaps the two), and
 * the chosen figure by day with the previous period dashed. Every number is
 * the API's.
 */
export function SiteTrafficCard({ overview, refreshing = false }: { overview: GaOverviewResponse; refreshing?: boolean }) {
  const [slots, setSlots] = useState<GaOverviewMetricKey[]>(readSlots)
  const [selected, setSelected] = useState(0)
  const windowDays = isGaOverviewWindow(overview.window) ? GA_OVERVIEW_WINDOW_DAYS[overview.window] : null
  const currentLabel = windowDays === null ? 'This period' : `Last ${windowDays} days`
  const basis = windowDays === null ? 'vs the previous period' : `vs prior ${windowDays} days`

  const chooseMetric = (index: number, key: GaOverviewMetricKey) => setSlots(current => {
    const next = [...current]
    const already = next.indexOf(key)
    if (already !== -1 && already !== index) next[already] = next[index]!
    next[index] = key
    writeSlots(next)
    return next
  })

  const figures: TrendCardFigure[] = slots.map((key, index) => ({
    key,
    // Keyed by slot, not figure: picking a figure re-renders the slot in
    // place, so its picker keeps keyboard focus.
    slot: `slot-${index}`,
    label: GA_OVERVIEW_METRICS[key].label,
    value: overview.totals[key] === null ? 'Not recorded' : formatGaOverviewValue(key, overview.totals[key], { compact: true }),
    exactValue: overview.totals[key] === null ? 'Not recorded' : formatGaOverviewValue(key, overview.totals[key]),
    stateValue: overview.totals[key] === null,
    change: overviewChange(key, overview.changePct[key], basis),
    series: overview.days.map(day => ({ date: day.date, previousDate: day.previousDate, current: day.values[key], previous: day.previousValues[key] })),
    // A slot stays a tab before its first sync; the chart says what is missing.
    interactive: true,
    picker: {
      ariaLabel: `Figure ${index + 1}`,
      value: key,
      options: GA_OVERVIEW_METRIC_ORDER.map(option => ({ value: option, label: GA_OVERVIEW_METRICS[option].label })),
      onChange: value => { if (isOverviewMetric(value)) chooseMetric(index, value) },
    },
    formatValue: value => formatGaOverviewValue(key, value, { compact: true }),
    // One day's reading in the tooltip and table, unabbreviated: 4,512, not 4.5K.
    formatExact: value => formatGaOverviewValue(key, value),
    allowDecimals: GA_OVERVIEW_METRICS[key].unit !== GaOverviewUnits.count,
  }))
  const metric = slots[selected] ?? SITE_TRAFFIC_DEFAULT_SLOTS[0]!
  const span = overview.current.startDate && overview.current.endDate && overview.previous.startDate && overview.previous.endDate
    ? `${formatDateSpan(overview.current.startDate, overview.current.endDate)} vs ${formatDateSpan(overview.previous.startDate, overview.previous.endDate)}`
    : undefined

  return (
    <TrendCard
      name="Site traffic figures"
      compact
      basisInNotice={Boolean(span)}
      showChartData
      chartHeight={200}
      groups={[{ key: 'site-traffic', figures, basis }]}
      selected={[metric]}
      onSelect={key => { const index = slots.indexOf(key as GaOverviewMetricKey); if (index !== -1) setSelected(index) }}
      span={span}
      currentLabel={currentLabel}
      previous={{ label: 'Previous period', available: true }}
      notice={overview.syncedAt === null ? 'These figures fill in after the next GA4 sync.' : undefined}
      emptyChartMessage={`No daily ${GA_OVERVIEW_METRICS[metric].label.toLowerCase()} yet.`}
      refreshing={refreshing}
    />
  )
}

/**
 * "Sep 23 to Oct 22" for an inclusive span of calendar dates. The end names its
 * year only outside the current one ("Sep 23 to Oct 22, 2025"), and a span that
 * crosses a year names the start's too ("Dec 31, 2025 to Mar 30"). A value with
 * a time reads its calendar prefix, unshifted.
 */
export function formatDateSpan(start: string, end: string): string {
  const from = start.slice(0, 10)
  const to = end.slice(0, 10)
  return `${from.slice(0, 4) === to.slice(0, 4) ? formatChartDateMonthDay(from) : formatCalendarDay(from)} to ${formatCalendarDay(to)}`
}

/**
 * Display label for a GA4 page path. Keeps raw path for titles/keys while
 * turning `(not set)` into `'Page not recorded'` and `''` into `'(empty)'`.
 */
export function activityPageLabel(path: string): string {
  if (path === '(not set)') return 'Page not recorded'
  if (path === '') return '(empty)'
  return path
}

/**
 * Daily count change vs the same number of days before (`numbers.md`):
 * color only at >= 10% with >= 100 in the prior period; above 999% reads `'Was N'`.
 */
export function activityDailyCountChange(
  current: number | null,
  previous: number | null,
  basis: string,
  options?: { emptyWhenZero?: string; formatPrevious?: (value: number) => string },
): TrendCardChange {
  if (current === null || previous === null) return { kind: 'note', text: 'No earlier data' }
  if (previous === 0) {
    return { kind: 'note', text: current > 0 ? 'Was 0' : (options?.emptyWhenZero ?? 'Was 0') }
  }
  const pct = deltaPercent(current, previous)
  if (pct === null) return { kind: 'note', text: 'No earlier data' }
  if (Math.abs(pct) > 999) {
    const formatted = options?.formatPrevious ? options.formatPrevious(previous) : previous.toLocaleString('en-US')
    return { kind: 'note', text: `Was ${formatted}` }
  }
  if (pct === 0) return { kind: 'delta', amount: '0%', direction: 'flat', tone: 'neutral', basis }
  const calm = Math.abs(pct) < 10 || previous < 100
  return {
    kind: 'delta',
    amount: formatPercent(Math.abs(pct), RatioUnits.percent),
    direction: pct > 0 ? 'up' : 'down',
    tone: calm ? 'neutral' : pct > 0 ? 'better' : 'worse',
    basis,
  }
}

/**
 * Relative percent change for daily-window ratios (`Average time`, `Pages per visit`):
 * calm when under 10% or when the prior denominator (`activeUsers` / `sessions`) < 100.
 */
export function activityRelativeRatioChange(
  current: number | null,
  previous: number | null,
  previousDenominator: number | null,
  basis: string,
  formatPrevious: (value: number) => string,
): TrendCardChange {
  if (current === null || previous === null || previous <= 0) return { kind: 'note', text: 'No earlier data' }
  const pct = deltaPercent(current, previous)
  if (pct === null) return { kind: 'note', text: 'No earlier data' }
  if (Math.abs(pct) > 999) return { kind: 'note', text: `Was ${formatPrevious(previous)}` }
  if (pct === 0) return { kind: 'delta', amount: '0%', direction: 'flat', tone: 'neutral', basis }
  const calm = Math.abs(pct) < 10 || (previousDenominator ?? 0) < 100
  return {
    kind: 'delta',
    amount: formatPercent(Math.abs(pct), RatioUnits.percent),
    direction: pct > 0 ? 'up' : 'down',
    tone: calm ? 'neutral' : pct > 0 ? 'better' : 'worse',
    basis,
  }
}

/**
 * Engagement-rate change in percentage points (`pts`):
 * calm when under 5 percentage points or when prior sessions < 100.
 */
export function activityPointDeltaChange(
  current: number | null,
  previous: number | null,
  previousSessions: number | null,
  basis: string,
): TrendCardChange {
  if (current === null || previous === null) return { kind: 'note', text: 'No earlier data' }
  const diff = current - previous
  const delta = formatPointDelta(diff, RatioUnits.fraction)
  if (delta.direction === 'none') return { kind: 'delta', amount: '0 pts', direction: 'flat', tone: 'neutral', basis }
  const calm = Math.abs(diff) < 0.05 || (previousSessions ?? 0) < 100
  return {
    kind: 'delta',
    amount: `${delta.magnitude} pts`,
    direction: delta.direction,
    tone: calm ? 'neutral' : delta.direction === 'up' ? 'better' : 'worse',
    basis,
  }
}

/** Frameless v8 empty state block (`.empty` in `parts.css`). */
export function ActivityEmptyState({
  title,
  description,
  action,
}: {
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="grid min-h-[360px] content-center justify-items-center gap-3 rounded-2xl bg-(--card) p-12 text-center">
      <p className="text-heading-18 text-primary">{title}</p>
      {description ? <p className="mb-2 max-w-[480px] text-copy-15 text-secondary">{description}</p> : null}
      {action}
    </div>
  )
}

/** Loading placeholder matching the v8 numbers strip and daily chart shape (`.ghost`). */
export function ActivityLoadingState({ label = 'Loading Google Analytics…' }: { label?: string }) {
  return (
    <div role="status" aria-busy="true" aria-label={label} className="space-y-8">
      <div className="flex flex-wrap gap-10 border-b border-(--line-row) pb-6">
        {[0, 1, 2, 3, 4].map((index) => (
          <div key={index} className="grid min-w-[136px] gap-2">
            <div className="h-4 w-24 animate-pulse rounded bg-(--picked)" />
            <div className="h-10 w-20 animate-pulse rounded bg-(--picked)" />
            <div className="h-4 w-28 animate-pulse rounded bg-(--picked)" />
          </div>
        ))}
      </div>
      <div className="h-[336px] w-full animate-pulse rounded-xl bg-(--card)" />
    </div>
  )
}

/** Plain error block with a retry action (`.fault`). */
export function ActivityErrorState({
  title,
  message,
  onRetry,
}: {
  title: string
  message?: string | null
  onRetry: () => void
}) {
  return (
    <div role="alert" className="border-t border-(--line-control) py-8">
      <p className="text-copy-15-strong text-primary">{title}</p>
      {message ? <p className="mt-1 text-copy-14 text-secondary">{message}</p> : null}
      <button
        type="button"
        onClick={onRetry}
        className="mt-4 inline-flex h-10 items-center justify-center rounded-lg border border-(--line-control) bg-bg px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
      >
        Try again
      </button>
    </div>
  )
}

/** Sortable column header button for v8 Activity tables (`aria-sort` + chevron). */
export function ActivitySortHeader({
  label,
  active,
  dir,
  onClick,
  align = 'left',
  title,
  widthClass,
}: {
  label: string
  active: boolean
  dir: SortDir
  onClick: () => void
  align?: 'left' | 'right'
  title?: string
  widthClass?: string
}) {
  const Icon = active ? (dir === 'asc' ? ChevronUp : ChevronDown) : null
  return (
    <th
      scope="col"
      aria-sort={active ? (dir === 'asc' ? 'ascending' : 'descending') : undefined}
      className={`h-11 border-b border-(--line-control) text-copy-14 font-normal text-secondary ${
        align === 'right' ? 'pl-4 text-right' : 'pr-4 text-left'
      } ${widthClass ?? ''}`}
    >
      <button
        type="button"
        title={title}
        onClick={onClick}
        className={`inline-flex cursor-pointer items-center gap-1 whitespace-nowrap rounded-sm transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11 ${
          align === 'right' ? 'flex-row-reverse' : ''
        } ${active ? 'text-primary' : 'text-secondary'}`}
      >
        <span>{label}</span>
        {Icon ? <Icon aria-hidden="true" className="size-3.5 shrink-0" /> : null}
      </button>
    </th>
  )
}
