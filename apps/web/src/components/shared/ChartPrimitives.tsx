/**
 * Shared Recharts configuration and chart wrapper components.
 *
 * ALL charts in the web app must use Recharts via these primitives.
 * Do not use custom SVG charts, Chart.js, Highcharts, D3, or any other
 * charting library. See apps/web/AGENTS.md "Charting and graph rendering".
 */
import { formatPercent, ownValue, RatioUnits, type ProjectNote, type RatioUnit } from '@canonry/canonry-contracts'
import { useId, type CSSProperties, type ReactNode } from 'react'
import {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Dot,
  type DotItemDotProps,
  LabelList,
  Legend,
  Line,
  Pie,
  PieChart,
  ReferenceArea,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip as RechartsTooltip,
  useXAxisScale,
  useYAxisScale,
  XAxis,
  YAxis,
} from 'recharts'
import { formatClock, formatSweepDay, formatSweepInstant, type ObservedInstant } from '../../lib/format-helpers.js'

/** Why a check can't be compared with the one before, in the words the hover box uses. Competitor results give no reason. */
const CONTINUITY_REASONS: Record<string, string | undefined> = {
  'model-changed': 'New engine or model',
  'definition-changed': 'Queries changed',
  'legacy-unknown': 'Older check without its setup',
}

// Re-export Recharts components that pages may need directly
export {
  Area,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  LabelList,
  Legend,
  Line,
  Pie,
  PieChart,
  ReferenceArea,
  ReferenceLine,
  RechartsTooltip,
  ResponsiveContainer,
  useXAxisScale,
  useYAxisScale,
  XAxis,
  YAxis,
}

/** Theme-aware Geist tooltip material and Copy 13 typography. */
export const CHART_TOOLTIP_STYLE: {
  contentStyle: CSSProperties
  labelStyle: CSSProperties
  itemStyle: CSSProperties
} = {
  contentStyle: {
    backgroundColor: 'var(--chart-tooltip-bg, #0b0e12)',
    border: 'none',
    borderRadius: 'var(--radius-material-tooltip)',
    boxShadow: 'var(--shadow-material-tooltip)',
    fontSize: 13,
    lineHeight: '18px',
    fontWeight: 400,
  },
  labelStyle: { color: 'var(--chart-tooltip-label, #ededed)' },
  itemStyle: { color: 'var(--chart-tooltip-item, #a2a9b3)' },
}

/** Standard axis tick styling. */
export const CHART_AXIS_TICK = { fill: 'var(--chart-neutral-text-dim, #a2a9b3)', fontSize: 13 } as const

/** Standard grid line color. */
export const CHART_GRID_STROKE = 'var(--chart-grid, #292e35)'

/** Standard axis line stroke. */
export const CHART_AXIS_STROKE = 'var(--chart-axis, #292e35)'

/**
 * Palette for multi-series charts (up to 8 series). Each entry bridges to the
 * `--chart-series-N` CSS token (registered in styles.css) with the original hex
 * as the fallback, so the default dark render is unchanged and a theme can
 * override the ramp at runtime. Recharts passes these straight to SVG
 * fill/stroke, which resolve CSS variables. NEVER do string math on these
 * (slice/alpha-concat) — a `var(...)` string would break.
 */
export const CHART_SERIES_COLORS = [
  'var(--chart-series-1, #34d399)', // emerald-400
  'var(--chart-series-2, #60a5fa)', // blue-400
  'var(--chart-series-3, #f472b6)', // pink-400
  'var(--chart-series-4, #facc15)', // yellow-400
  'var(--chart-series-5, #a78bfa)', // violet-400
  'var(--chart-series-6, #fb923c)', // orange-400
  'var(--chart-series-7, #22d3ee)', // cyan-400
  'var(--chart-series-8, #f87171)', // red-400
] as const

/**
 * Stable per-engine line colors. Aligned with the `ProviderBadge` identity
 * (gemini = blue, openai = green, claude = amber/orange, perplexity =
 * teal/cyan, local = violet) and drawn from `CHART_SERIES_COLORS` so a given
 * engine reads as the SAME color in every chart, badge, and legend across the
 * dashboard. Unknown engines fall back to the positional palette.
 */
export const PROVIDER_SERIES_COLORS: Record<string, string> = {
  gemini: '#60a5fa', // blue-400
  openai: '#34d399', // emerald-400
  claude: '#fb923c', // orange-400
  perplexity: '#22d3ee', // cyan-400
  muse: '#818cf8', // indigo-400
  local: '#a78bfa', // violet-400
}

/** Color for an engine's line/legend swatch — stable map first, palette fallback. */
export function providerSeriesColor(provider: string, fallbackIndex = 0): string {
  return ownValue(PROVIDER_SERIES_COLORS, provider) ?? CHART_SERIES_COLORS[fallbackIndex % CHART_SERIES_COLORS.length]!
}

/**
 * Neutral color tokens for custom SVG visualizations (non-Recharts).
 * Mirrors the dashboard's Geist neutral ramp.
 */
export const CHART_NEUTRAL = {
  text: 'var(--chart-neutral-text, #a2a9b3)',
  textDim: 'var(--chart-neutral-text-dim, #a2a9b3)',
  textFaint: 'var(--chart-neutral-text-faint, #7d7d7d)',
  surface: 'var(--chart-neutral-surface, #292e35)',
  trackSubtle: 'var(--chart-neutral-track-subtle, rgb(255 255 255 / 0.04))',
  gridLine: 'var(--chart-neutral-grid-line, rgb(255 255 255 / 0.06))',
} as const

/**
 * Canonry v8 chart tooltip surface (`.tip` in `parts.css`):
 * `--ds-background-100` canvas, `--line-control` hairline border, 12 px radius,
 * Copy 14 primary text, and the menu elevation shadow.
 */
export const v8TooltipClassName =
  'pointer-events-none min-w-52 max-w-[min(400px,calc(100vw-32px))] rounded-xl border border-(--line-control) bg-bg px-4 py-3.5 text-copy-14 text-primary shadow-(--ds-shadow-menu)'

/** Series cadence / fit kind for v8 line-continuity rules. */
export type ChartSeriesKind = 'per-check' | 'per-day' | 'trend-fit'

/**
 * Recharts `connectNulls` policy matching Canonry v8 chart rules:
 * - `per-check` and `per-day` trend lines never break across internal gaps (`true`).
 * - `trend-fit` regression overlays stop cleanly at their measured bounds (`false`).
 */
export function connectNullsPolicy(kind: ChartSeriesKind = 'per-check'): boolean {
  return kind !== 'trend-fit'
}

function isSeriesValueArray(
  input:
    | readonly (number | null | undefined)[]
    | { kind?: ChartSeriesKind; values?: readonly (number | null | undefined)[]; connectNulls?: boolean },
): input is readonly (number | null | undefined)[] {
  return Array.isArray(input)
}

/**
 * Decide whether a series should connect across missing readings (`connectNulls`).
 * Per-check and per-day lines connect whenever at least two measured numeric
 * values exist (or when no values array is supplied), unless explicitly disabled
 * or marked as a `trend-fit` segment.
 */
export function shouldConnectSeries(
  input:
    | readonly (number | null | undefined)[]
    | { kind?: ChartSeriesKind; values?: readonly (number | null | undefined)[]; connectNulls?: boolean },
): boolean {
  if (isSeriesValueArray(input)) {
    let measured = 0
    for (const value of input) {
      if (typeof value === 'number' && Number.isFinite(value)) {
        measured += 1
        if (measured >= 2) return true
      }
    }
    return false
  }
  if (input.connectNulls === false) return false
  if (!connectNullsPolicy(input.kind ?? 'per-check')) return false
  if (!input.values) return true
  return shouldConnectSeries(input.values)
}

/**
 * Tone fills for direct categorical charts (bars, donuts).
 * Matches the Listening Post tone palette. Use the
 * `Deep` variant when the chart wants heavier visual weight
 * (large donut arcs); use the base variant for sparklines and gauges.
 */
export const CHART_TONE = {
  positive: 'var(--chart-tone-positive, #34d399)',          // emerald-400 — gauge fill, sparkline positive
  positiveDeep: 'var(--chart-tone-positive-deep, #10b981)', // emerald-500 — donut arc weight
  caution: 'var(--chart-tone-caution, #fbbf24)',            // amber-400
  negative: 'var(--chart-tone-negative, #fb7185)',          // rose-400
  neutral: 'var(--chart-tone-neutral, #a1a1a1)',
} as const

/**
 * Two kinds of value reach a date formatter, and they are NOT the same thing.
 * They look identical at runtime ("2026-07-10T00:00:00.000Z"), so only the
 * type system can keep them apart — which is why the split below is a type,
 * not a comment.
 *
 *  - A CALENDAR DATE ("2026-03-15", or a day-stamped API value): names a day,
 *    not a moment. It has no clock reading, so converting it into a viewer's
 *    timezone invents one and can shift it a day. `formatChartDateLabel` /
 *    `formatChartDateTick` handle these and apply NO timezone conversion at
 *    all — they read the calendar fields exactly as written.
 *  - An OBSERVED INSTANT: a moment something actually happened (a sweep ran).
 *    Localizing it for the viewer is correct and wanted. Only
 *    `formatObservedInstantLabel` / `formatObservedInstantTick` do that, and
 *    they accept only the branded type below.
 *
 * A synthetic value (a bucket boundary, a grouping key) is neither — nothing
 * happened at it. It stays a plain `string`, so the compiler rejects it at the
 * localizing formatters, and the calendar formatters cannot shift it. There is
 * no longer any path from a synthetic boundary to a wrong day.
 */
export { observedInstant, type ObservedInstant } from '../../lib/format-helpers.js'

/** `2026-03-15` / `2026-03-15T…` → the calendar fields exactly as written. */
function calendarParts(value: string): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value)
  if (!match) return null
  return { year: Number(match[1]), month: Number(match[2]), day: Number(match[3]) }
}

/**
 * Format a CALENDAR DATE for chart tooltips and range ends: "Mar 15", with the
 * year only outside the viewer's current one ("Mar 15, 2025"). No timezone is
 * applied, so the day rendered is always the day written in the string. One
 * argument only: it is passed straight to Recharts as a label formatter.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function formatChartDateLabel(value: any): string {
  const raw = String(value)
  const parts = calendarParts(raw)
  if (!parts) return raw
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    ...(parts.year === new Date().getFullYear() ? {} : { year: 'numeric' }),
  })
}

/** Format a CALENDAR DATE as a compact axis tick ("Mar 15"). No timezone applied. */
export function formatChartDateTick(value: string): string {
  const parts = calendarParts(String(value))
  if (!parts) return String(value)
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
  })
}

/**
 * Format a CALENDAR DATE without its year (e.g. "Sep 1"), for the start of a
 * range that names its year once. No timezone is applied.
 */
export function formatChartDateMonthDay(value: string): string {
  const parts = calendarParts(String(value))
  if (!parts) return String(value)
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
  })
}

/**
 * Format a real instant in the VIEWER's timezone (07-20T01:52Z reads "Jul 19"
 * in New York), with the year only outside the current one ("Jul 19, 2025").
 */
export function formatObservedInstantLabel(instant: ObservedInstant): string {
  return formatSweepDay(instant)
}

/** Format a real instant without its year (e.g. "Jul 19") in the viewer's timezone. */
export function formatObservedInstantMonthDay(instant: ObservedInstant): string {
  return new Date(instant).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** The viewer's calendar year for a real instant, for deciding whether a date still needs one. */
export function observedInstantYear(instant: ObservedInstant): number {
  return new Date(instant).getFullYear()
}

/** Format a real instant as a compact axis tick in the viewer's timezone ("Jul 19"). */
export function formatObservedInstantTick(instant: ObservedInstant): string {
  return new Date(instant).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** Minimal note shape accepted by chart marker and note-list primitives. */
export type ChartTeamNote = Pick<ProjectNote, 'id' | 'occurredOn' | 'body'>
  & Partial<Pick<ProjectNote, 'authorName' | 'clientVisible'>>

export interface WhyListItem {
  key?: string
  /** Short left-aligned label (e.g. "Dec 12"), laid out in the 52 px `.whys` column. */
  label: string
  /** Explanatory detail (e.g. "Note: FAQ schema shipped" or "New engine or model"). */
  detail: ReactNode
  /** Emphasize the row (e.g. for your own domain/series). */
  highlight?: boolean
}

/**
 * Narrow label + detail list (`.whys` in `tokens.css` / `parts.css`) used inside
 * v8 chart tooltips and below charts, where the words behind a chart's marks stand.
 */
export function WhyList({
  items,
  className,
  ariaLabel,
}: {
  items: readonly WhyListItem[]
  className?: string
  ariaLabel?: string
}) {
  if (items.length === 0) return null
  return (
    <ul className={`whys${className ? ` ${className}` : ''}`} aria-label={ariaLabel}>
      {items.map((item, index) => (
        <li key={item.key ?? `${item.label}-${index}`}>
          <span className="text-copy-14 text-secondary">{item.label}</span>
          <div className={item.highlight ? 'min-w-0 flex-1 text-copy-14 font-medium text-primary' : 'min-w-0 flex-1 text-copy-14 text-primary'}>
            {item.detail}
          </div>
        </li>
      ))}
    </ul>
  )
}

/** Where a note's calendar day stands on a time-scaled chart: at noon, in the viewer's zone like the checks beside it (TN-02). */
export function noteTimestamp(occurredOn: string): number | null {
  const parts = calendarParts(occurredOn)
  return parts && new Date(parts.year, parts.month - 1, parts.day, 12).getTime()
}

/** Hover/accessible callout string for a project note marker (TN-02). */
export function formatNoteHoverTitle(note: Pick<ChartTeamNote, 'occurredOn' | 'body'>): string {
  return `Note, ${formatChartDateLabel(note.occurredOn)}: ${note.body.trim()}`
}

/** Keep only notes dated strictly after the start and up to the end of a chart span (TN-02). */
export function filterNotesInRange<T extends ChartTeamNote>(
  notes: readonly T[],
  options?: {
    axisType?: 'time' | 'date'
    range?: readonly [number, number] | readonly [string, string]
  },
): T[] {
  const axisType = options?.axisType ?? 'date'
  const range = options?.range
  if (!range) return [...notes]
  const [min, max] = range
  return notes.filter((note) => {
    if (axisType === 'time' && typeof min === 'number' && typeof max === 'number') {
      const timestamp = noteTimestamp(note.occurredOn)
      return timestamp !== null && timestamp > min && timestamp <= max
    }
    if (typeof min === 'string' && typeof max === 'string') {
      const minDay = min.slice(0, 10)
      const maxDay = max.slice(0, 10)
      return note.occurredOn > minDay && note.occurredOn <= maxDay
    }
    return true
  })
}

/** Convert project notes into `.whys` list items for narrow viewports or crowded charts (TN-02/TN-03). */
export function teamNotesToWhyItems(notes: readonly ChartTeamNote[]): WhyListItem[] {
  return notes.map((note) => ({
    key: note.id,
    label: formatChartDateLabel(note.occurredOn),
    detail: `Note: ${note.body.trim()}`,
  }))
}

export interface NoteMarkerLineProps {
  note: ChartTeamNote
  /** Explicit X coordinate on the active chart axis; overrides `occurredOn` derivation. */
  x?: number | string
  /** `'time'` stands at noon of `occurredOn`; `'date'` uses `occurredOn` directly. */
  axisType?: 'time' | 'date'
  xAxisId?: string | number
  yAxisId?: string | number
  stroke?: string
  ifOverflow?: 'discard' | 'hidden' | 'visible' | 'extendDomain'
}

/**
 * Recharts `ReferenceLine` annotation marker at a project note's `occurredOn` date:
 * subtle vertical dashed hairline (`.cut`) + anchor dot + native `<title>` hover callout.
 * The words stand in a {@link WhyList} under the chart: beside the line, two notes a few
 * days apart print over each other and one near the edge is cut.
 */
export function NoteMarkerLine({
  note,
  x,
  axisType = 'date',
  xAxisId,
  yAxisId,
  stroke = CHART_NEUTRAL.text,
  ifOverflow = 'discard',
}: NoteMarkerLineProps) {
  const resolvedX = x ?? (axisType === 'time' ? noteTimestamp(note.occurredOn) : note.occurredOn)
  if (resolvedX === null) return null
  const hoverTitle = formatNoteHoverTitle(note)

  return (
    <ReferenceLine
      x={resolvedX}
      {...(xAxisId !== undefined ? { xAxisId } : {})}
      {...(yAxisId !== undefined ? { yAxisId } : {})}
      ifOverflow={ifOverflow}
      shape={(lineProps: { x1?: number; y1?: number; x2?: number; y2?: number; clipPath?: string }) => {
        const { x1, y1, x2, y2, clipPath } = lineProps
        if (
          typeof x1 !== 'number' || !Number.isFinite(x1)
          || typeof y1 !== 'number' || !Number.isFinite(y1)
          || typeof x2 !== 'number' || !Number.isFinite(x2)
          || typeof y2 !== 'number' || !Number.isFinite(y2)
        ) {
          return <g />
        }
        const topY = Math.min(y1, y2)
        const bottomY = Math.max(y1, y2)
        const dotY = topY + 3
        return (
          <g className="cursor-help" data-note-id={note.id} data-occurred-on={note.occurredOn}>
            <title>{hoverTitle}</title>
            <line
              x1={x1}
              x2={x2}
              y1={bottomY}
              y2={dotY}
              clipPath={clipPath}
              stroke={stroke}
              strokeWidth={1}
              strokeDasharray="2 4"
              strokeOpacity={0.8}
            />
            <circle
              cx={x2}
              cy={dotY}
              r={2.5}
              fill={stroke}
              stroke="var(--ds-background-100)"
              strokeWidth={1.5}
            />
            <line
              x1={x1}
              x2={x2}
              y1={bottomY}
              y2={topY}
              stroke="transparent"
              strokeWidth={10}
            />
          </g>
        )
      }}
    />
  )
}

export interface TeamNoteMarkersProps {
  notes: readonly ChartTeamNote[]
  axisType?: 'time' | 'date'
  /** Optional `[min, max]` domain span to keep only notes after the first check and up to the last (TN-02). */
  range?: readonly [number, number] | readonly [string, string]
  resolveX?: (note: ChartTeamNote) => number | string | null | undefined
  xAxisId?: string | number
  yAxisId?: string | number
  stroke?: string
  ifOverflow?: 'discard' | 'hidden' | 'visible' | 'extendDomain'
}

/** Render vertical dashed markers with hover callouts for project notes along a Recharts axis. */
export function TeamNoteMarkers({
  notes,
  axisType = 'date',
  range,
  resolveX,
  xAxisId,
  yAxisId,
  stroke,
  ifOverflow,
}: TeamNoteMarkersProps) {
  const visible = filterNotesInRange(notes, { axisType, range })
  if (visible.length === 0) return null
  return (
    <>
      {visible.map((note) => {
        const mappedX = resolveX ? resolveX(note) : undefined
        if (resolveX && (mappedX === null || mappedX === undefined)) return null
        return (
          <NoteMarkerLine
            key={note.id}
            note={note}
            x={mappedX ?? undefined}
            axisType={axisType}
            xAxisId={xAxisId}
            yAxisId={yAxisId}
            stroke={stroke}
            ifOverflow={ifOverflow}
          />
        )
      })}
    </>
  )
}

/**
 * One metric drawn on a {@link MultiAxisTrendChart}.
 *
 * `axisId` is what keeps a small metric readable next to a large one. Two
 * series sharing an axis are compared against each other; two series on
 * DIFFERENT axes each get their own domain, which is the whole reason 29 clicks
 * and 1,174 impressions can sit on one chart without the clicks flattening into
 * the baseline. Give two series the same `axisId` only when their units are
 * genuinely comparable.
 */
export interface TrendChartSeries {
  /** Field on each row holding this metric's value. `null` gets no point; the line joins across it unless `connectNulls` is false. */
  dataKey: string
  label: string
  /** A `CHART_SERIES_COLORS` / `CHART_TONE` entry. Never a raw hex. */
  color: string
  /** Series sharing an id share a scale. Distinct ids get independent scales. */
  axisId: string
  /**
   * Endpoints of a precomputed straight fit, plus the index range it covers.
   * Pass the server's trend so the chart never fits its own.
   *
   * The line is drawn ONLY across `startIndex..endIndex`. Spanning the full
   * width instead would paint a fitted claim over leading or trailing dates the
   * metric was never measured on — most visibly for position, which many days
   * lack entirely.
   */
  trend?: { start: number; end: number; startIndex?: number; endIndex?: number } | null
  /** Higher is worse (ranking position): reverses the axis so up means better. */
  inverted?: boolean
  formatValue?: (value: number) => string
  formatTick?: (value: number) => string
  /** A trend line never breaks: it joins across a missed reading unless this is `false`. */
  connectNulls?: boolean
  /** Draws a broken line, for readings that do not compare with the others. */
  dashed?: boolean
  /** Preserve isolated readings when missing neighbors leave no line segment. */
  showPoints?: boolean
}

/**
 * An x axis that spaces calendar days by date, for readings that come at uneven intervals. Rows carry the
 * day's `chartDayTime` under the axis key, and only days with a reading are labeled.
 */
export function dayTimeAxis(days: readonly string[]) {
  return {
    type: 'number', scale: 'time', domain: ['dataMin', 'dataMax'], ticks: days.map(chartDayTime), interval: 'preserveStartEnd',
    tickFormatter: (time: number) => formatChartDateTick(chartTimeDay(time)),
  } as const
}
/** A calendar day's place on a time scale. No timezone applied, so `chartTimeDay` always gives the same day back. */
export const chartDayTime = (day: string) => Date.parse(`${day}T00:00:00Z`)
export const chartTimeDay = (time: number) => new Date(time).toISOString().slice(0, 10)

/**
 * Multi-metric time-series chart where each metric may carry its own scale and
 * its own straight-line fit.
 *
 * Deliberately domain-free: it takes rows, an x key, and a series list, so any
 * dated series (GSC clicks/impressions, sweep mention rate, traffic hits) uses
 * it without the component learning what the numbers mean. It computes NO
 * statistics — a caller passes `trend` endpoints that the API already fitted,
 * which is what keeps the drawn line identical to the one the CLI reports.
 *
 * One scale stands on the right, as in every trend card. Of several, the first
 * stands on the left and the second on the right; further axes still scale their
 * series independently but stay hidden, because a third and fourth gutter of
 * numbers costs more legibility than it buys.
 */
export function MultiAxisTrendChart({
  data,
  xKey,
  series,
  height = 260,
  xTickFormatter,
  labelFormatter,
  onSelectX,
  selectedX,
  accessibilityLayer = true,
  ariaLabel,
  byDate = false,
}: {
  data: readonly Record<string, unknown>[]
  xKey: string
  /** Space the rows by date, for readings at uneven intervals. `xKey` must hold a calendar day (YYYY-MM-DD). */
  byDate?: boolean
  series: readonly TrendChartSeries[]
  height?: number
  xTickFormatter?: (value: string) => string
  labelFormatter?: (value: string) => string
  /** Called with the row's x value when a point is clicked. Enables drill-in. */
  onSelectX?: (value: string) => void
  /** x value to mark as currently drilled into. */
  selectedX?: string | null
  /** Disable only when an alternative accessible view exposes the same data. */
  accessibilityLayer?: boolean
  /** Accessible name of the keyboard-navigable chart surface. */
  ariaLabel?: string
}) {
  const axisIds = [...new Set(series.map((s) => s.axisId))]
  const formatters = new Map(series.map((s) => [s.label, s.formatValue]))
  const xValue = (label: string | number) => byDate ? chartTimeDay(Number(label)) : String(label)
  // Every reading shows as a point until they would run into one another.
  const everyPoint = data.length <= 45

  // Recharts draws a line from row fields, so the fit is materialized as two
  // synthetic fields interpolated across the row count. A straight segment
  // needs only its endpoints, so this cannot drift from the server's fit.
  const rows = data.map((row, index) => {
    const withTrend: Record<string, unknown> = byDate ? { ...row, __time: chartDayTime(String(row[xKey])) } : { ...row }
    for (const s of series) {
      if (!s.trend) continue
      const from = s.trend.startIndex ?? 0
      const to = s.trend.endIndex ?? data.length - 1
      // Outside the measured range the fit is undefined, not zero. `null`
      // leaves a gap; `connectNulls` is off, so the dash simply stops.
      if (index < from || index > to) {
        withTrend[`${s.dataKey}__trend`] = null
        continue
      }
      withTrend[`${s.dataKey}__trend`] = to <= from
        ? s.trend.start
        : s.trend.start + ((s.trend.end - s.trend.start) * (index - from)) / (to - from)
    }
    return withTrend
  })

  return (
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart
        data={rows}
        accessibilityLayer={accessibilityLayer}
        aria-label={ariaLabel}
        margin={{ top: 8, right: 0, bottom: 0, left: 4 }}
        // Recharts reports the active row on the CHART, not per-dot, so a click
        // anywhere in a day's column selects it — a 2px dot is not a target.
        onClick={onSelectX ? (state?: { activeLabel?: string | number } | null) => {
          if (state?.activeLabel !== undefined) onSelectX(xValue(state.activeLabel))
        } : undefined}
        style={onSelectX ? { cursor: 'pointer' } : undefined}
      >
        <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 4" vertical={false} />
        {/* Marks the drilled-into day so the chart and the table below agree
            about what is being shown. */}
        {selectedX != null && (
          <ReferenceLine
            x={byDate ? chartDayTime(selectedX) : selectedX}
            yAxisId={axisIds[0]}
            stroke={CHART_NEUTRAL.text}
            strokeDasharray="2 3"
            strokeWidth={1}
          />
        )}
        <XAxis
          dataKey={byDate ? '__time' : xKey}
          tick={CHART_AXIS_TICK}
          tickLine={false}
          axisLine={{ stroke: CHART_AXIS_STROKE }}
          tickFormatter={xTickFormatter}
          {...(byDate ? dayTimeAxis(data.map(row => String(row[xKey]))) : {})}
          minTickGap={32}
          tickMargin={8}
          height={36}
          padding={{ left: 20, right: 20 }}
        />
        {axisIds.map((axisId, index) => {
          const owner = series.find((s) => s.axisId === axisId)!
          return (
            <YAxis
              key={axisId}
              yAxisId={axisId}
              orientation={index === 0 && axisIds.length > 1 ? 'left' : 'right'}
              hide={index > 1}
              reversed={owner.inverted ?? false}
              // Rank 0 does not exist. Letting the axis run to 0 reserves a
              // whole band for an impossible value and squashes the real range
              // into the top half of the plot.
              domain={owner.inverted ? [1, 'auto'] : [0, 'auto']}
              tick={CHART_AXIS_TICK}
              tickLine={false}
              axisLine={false}
              width={52}
              // Recharts' default (decimals allowed) is required, not cosmetic:
              // forcing integer ticks snaps a fractional domain like CTR's
              // 0–0.05 up to 0–1, which flattens the series onto the baseline —
              // the exact bug per-metric axes exist to prevent.
              tickFormatter={owner.formatTick ?? owner.formatValue}
            />
          )
        })}
        <RechartsTooltip
          cursor={{ stroke: CHART_NEUTRAL.textFaint, strokeWidth: 1 }}
          wrapperStyle={{ outline: 'none' }}
          content={({ active, payload, label }) => {
            if (!active || !payload.length) return null
            const day = typeof label === 'string' || typeof label === 'number' ? xValue(label) : ''
            return (
              <div className={v8TooltipClassName}>
                <p className="mb-1.5 font-semibold text-primary">{labelFormatter ? labelFormatter(day) : day}</p>
                {payload.filter((entry) => entry.type !== 'none').map((entry) => {
                  const name = String(entry.name ?? '')
                  return (
                    <p key={name} className="flex items-center justify-between gap-6">
                      <span className="flex items-center gap-2 text-secondary">
                        {series.length > 1 && <span aria-hidden="true" className="size-2 shrink-0 rounded-full" style={{ backgroundColor: entry.color }} />}
                        {name}
                      </span>
                      <span className="tabular-nums text-primary">
                        {typeof entry.value === 'number' ? formatters.get(name)?.(entry.value) ?? entry.value.toLocaleString() : 'Not recorded'}
                      </span>
                    </p>
                  )
                })}
              </div>
            )
          }}
        />
        {/* Fits render first so a real series is never hidden behind its own trend. */}
        {series.filter((s) => s.trend).map((s) => (
          <Line
            key={`${s.dataKey}-trend`}
            yAxisId={s.axisId}
            dataKey={`${s.dataKey}__trend`}
            name={`${s.label} trend`}
            stroke={s.color}
            strokeWidth={1.5}
            strokeDasharray="5 4"
            strokeOpacity={0.55}
            dot={false}
            activeDot={false}
            connectNulls={connectNullsPolicy('trend-fit')}
            isAnimationActive={false}
            legendType="none"
            tooltipType="none"
          />
        ))}
        {series.map((s) => (
          <Line
            key={s.dataKey}
            yAxisId={s.axisId}
            dataKey={s.dataKey}
            name={s.label}
            stroke={s.color}
            strokeWidth={2.25}
            strokeDasharray={s.dashed ? '5 4' : undefined}
            dot={s.showPoints || everyPoint ? { r: everyPoint ? 3 : 2, strokeWidth: 0, fill: s.color } : false}
            activeDot={{ r: 5, strokeWidth: 2, stroke: s.color, fill: 'var(--color-bg)' }}
            connectNulls={s.connectNulls ?? connectNullsPolicy('per-day')}
            isAnimationActive={false}
          />
        ))}
      </ComposedChart>
    </ResponsiveContainer>
  )
}

export const VISIBILITY_MARGIN = { top: 10, right: 21, bottom: 0, left: 0 }

/** Use actual observations for ticks, including the two endpoints. Bucket
 * identifiers are only coordinates. Their caller provides the observed date. */
export function VisibilityAxes({ axis, unit, rateTicks }: {
  rateTicks?: number[]
  unit?: RatioUnit
  axis: { key: 'time' | 'createdAt'; values: number[] } | { key: 'date'; values: string[]; label: (key: string) => string }
}) {
  const instants = axis.key !== 'date'
  const fraction = unit ? unit === RatioUnits.fraction : instants
  const levels = rateTicks ?? (fraction ? [0, 0.25, 0.5, 0.75, 1] : [0, 25, 50, 75, 100])
  const count = Math.min(8, axis.values.length)
  const ticks = Array.from({ length: count }, (_, i) => axis.values[Math.round(i * (axis.values.length - 1) / Math.max(1, count - 1))]!)
  return <>
    <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 4" vertical={false} />
    <XAxis dataKey={axis.key} {...(instants ? { type: 'number', scale: 'time', domain: ['dataMin', 'dataMax'] } as const : {})}
      ticks={ticks} tick={CHART_AXIS_TICK} tickSize={0} tickMargin={17} tickLine={false} axisLine={{ stroke: CHART_AXIS_STROKE }}
      interval="preserveStartEnd" minTickGap={36} tickFormatter={value => axis.key === 'date' ? axis.label(String(value))
        : new Date(Number(value)).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} />
    <YAxis domain={[0, levels.at(-1)!]} ticks={levels}
      tick={{ ...CHART_AXIS_TICK, textAnchor: 'start' }} tickSize={0} tickMargin={38} tickLine={false} axisLine={false} width={38}
      tickFormatter={value => formatPercent(Number(value), fraction ? RatioUnits.fraction : RatioUnits.percent).replace(/\.0%$/, '%')} />
  </>
}

/** Fill only the leading visible signal, with the same missing points as its line. */
export function VisibilityArea({ dataKey, color }: { dataKey: string; color: string }) {
  const id = useId()
  // The fill follows its line, which never breaks, so it connects across missing checks too.
  return <>
    <defs>
      <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
        <stop offset="0" stopColor={color} stopOpacity={0.18} />
        <stop offset="1" stopColor={color} stopOpacity={0.008} />
      </linearGradient>
    </defs>
    <Area type="linear" dataKey={dataKey} stroke="none" baseValue={0} fill={`url(#${id})`}
      dot={false} activeDot={false} tooltipType="none" legendType="none"
      connectNulls={connectNullsPolicy('per-check')} isAnimationActive={false} />
  </>
}

/** Retain the last point, both sides of a break and isolated observations.
 * A multi-project chart supplies its own markers before merging timelines. */
export function visibilityDot(color: string | undefined, hollow = false, markers?: Map<number, 'last' | 'gap'>) {
  return ({ index, points, cx, cy, payload }: Pick<DotItemDotProps, 'index' | 'points' | 'cx' | 'cy'> & { payload: { time?: number } }) => {
    if (cx == null || cy == null) return null
    const marker = markers ? markers.get(payload.time!)
      : index === points.length - 1 ? 'last'
        : points[index + 1]?.y == null || (index > 0 && points[index - 1]?.y == null) ? 'gap' : undefined
    if (!marker) return null
    const surface = 'var(--chart-tooltip-bg)'
    return <Dot cx={cx} cy={cy} r={marker === 'last' ? 4 : 3.5} strokeDasharray="none" fill={hollow ? surface : color}
      stroke={hollow || marker === 'gap' ? color : surface} strokeWidth={marker === 'last' ? 1.7 : 2} />
  }
}

/** Each project runs at different instants. Each series is one line through
 * its own measured checks, across other projects' timestamps and setup changes. */
export function ProjectTrendPlot({ label, series, unit = RatioUnits.fraction, columns = false, notes }: {
  columns?: boolean
  unit?: RatioUnit
  label: string
  notes?: readonly ChartTeamNote[]
  series: {
    label: string
    slot: number
    color: string | undefined
    points: { time: number; rate: number | null; continuity: string }[]
  }[]
}) {
  const tooltipStyle: CSSProperties = {
    ...CHART_TOOLTIP_STYLE.contentStyle, whiteSpace: 'normal', overflowWrap: 'anywhere', maxWidth: 'min(20rem, 80vw)',
  }
  // Use a tighter zero-based axis only when every plotted rate fits.
  const scales = unit === RatioUnits.percent
    ? [[0, 10, 20, 30, 40, 50]]
    : [[0, 0.05, 0.1, 0.15, 0.2, 0.25], [0, 0.1, 0.2, 0.3, 0.4, 0.5]]
  const rateTicks = scales.find(ticks => series.every(line => line.points.every(point => point.rate === null || point.rate <= ticks.at(-1)!)))
  if (columns) {
    // A column is one saved check. Keep repeated checks on the same local
    // day in separate slots instead of averaging them or dropping one.
    // `day` only groups readings by the viewer's calendar day; `label` is how a hover names it.
    const groups: { date: string; day: string; label: string; values: Record<number, number>; times: Record<number, number> }[] = []
    const readings = series.flatMap(({ slot, points }) =>
      points.flatMap(({ time, rate }) => rate == null ? [] : [{ time, rate, slot }]))
      .sort((a, b) => a.time - b.time)
    for (const { time, rate, slot } of readings) {
      const day = new Date(time).toDateString()
      let group = groups.at(-1)
      if (!group || group.day !== day || Object.hasOwn(group.values, slot)) {
        group = { day, label: formatSweepDay(new Date(time).toISOString()), date: String(groups.length), values: {}, times: {} }
        groups.push(group)
      }
      group.values[slot] = rate
      group.times[slot] = time
    }
    const days = groups.filter((row, i) => row.day !== groups[i - 1]?.day)
    const ticks = days.length > 1 ? days : groups
    const dateLabel = (key: string) => {
      const row = groups.at(Number(key))
      if (!row) return ''
      const first = new Date(Math.min(...Object.values(row.times)))
      return days.length === 1 && groups.length > 1
        ? first.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
        : first.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
    }
    return (
      <div role="img" aria-label={label} className="visibility-plot h-[216px] w-full overflow-x-auto" data-columns>
        <ResponsiveContainer width="100%" height="100%" minWidth={48 + groups.length * series.length * 14}>
          <BarChart accessibilityLayer data={groups} margin={VISIBILITY_MARGIN} barGap={4} barCategoryGap="18%">
            <VisibilityAxes unit={unit} axis={{ key: 'date', values: ticks.map(row => row.date), label: dateLabel }} />
            <RechartsTooltip {...CHART_TOOLTIP_STYLE} contentStyle={tooltipStyle} labelFormatter={key => groups[Number(key)]?.label}
              formatter={(value, name, item) => {
                const slot = Number(String(item.dataKey).split('.')[1])
                const row: unknown = item.payload
                const time = row && typeof row === 'object' && 'date' in row ? groups.at(Number(row.date))?.times[slot] : undefined
                const stamp = time != null ? formatClock(new Date(time).toISOString()) : ''
                return [typeof value === 'number' ? formatPercent(value, unit) : 'Not measured', `${name} · ${stamp}`]
              }} />
            {series.map(({ slot, label: name, color }) =>
              <Bar key={slot} name={name} dataKey={`values.${slot}`} fill={color} fillOpacity={0.9} maxBarSize={28} minPointSize={2}
                radius={[3, 3, 0, 0]} isAnimationActive={false} />)}
          </BarChart>
        </ResponsiveContainer>
      </div>
    )
  }
  const instants = new Map<number, Record<string, number>>()
  // One unbroken line per series through every measured check: a trend line
  // never breaks. A missing check gets no point, and a check that can't be
  // compared with the one before stays on the line and says why on hover.
  const unlike = new Map<number, (string | undefined)[]>()
  const lines = series.map(({ label: name, slot, points, color }) => {
    const markers = new Map<number, 'last' | 'gap'>()
    const key = `line-${slot}`
    const measured = points.filter(point => point.rate !== null)
    // A setup change on a check that measured nothing still sits between the
    // two checks the line joins, so its reason waits for the next measured
    // check. Before the first measured check no line runs in, so nothing is named.
    let pending: (string | undefined)[] = []
    let lineStarted = false
    for (const [index, point] of points.entries()) {
      if (index > 0 && point.continuity !== 'comparable') pending.push(CONTINUITY_REASONS[point.continuity])
      if (point.rate === null) continue
      if (point === measured.at(-1)) markers.set(point.time, 'last')
      else if (unit === RatioUnits.percent && measured.length <= 10) markers.set(point.time, 'gap')
      if (lineStarted && pending.length > 0) unlike.set(point.time, [...(unlike.get(point.time) ?? []), ...pending])
      pending = []
      lineStarted = true
      const instant = instants.get(point.time) ?? { time: point.time }
      instant[key] = point.rate
      instants.set(point.time, instant)
    }
    return (
      <Line key={key} type="linear" name={name} dataKey={key} stroke={color} strokeWidth={2.25} strokeLinecap="round" strokeLinejoin="round"
        strokeDasharray={[undefined, '6 4', '2 4'][slot]} connectNulls={connectNullsPolicy('per-check')} dot={visibilityDot(color, unit === RatioUnits.percent && slot !== 0, markers)} isAnimationActive={false} />
    )
  })
  const data = [...instants.values()].sort((a, b) => a.time! - b.time!)
  const firstTime = data.at(0)?.time
  const lastTime = data.at(-1)?.time
  const hoverLabel = (value: unknown) => {
    const time = Number(value)
    const when = formatSweepInstant(new Date(time).toISOString())
    const marks = unlike.get(time)
    if (!marks) return when
    const reasons = [...new Set(marks.filter(Boolean))].join(', ')
    return `${when} · ${reasons ? `${reasons}, so not` : 'Not'} compared with the check before`
  }
  return (
    <div role="img" aria-label={label} className="visibility-plot h-[216px] w-full">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart accessibilityLayer data={data} margin={VISIBILITY_MARGIN}>
          <VisibilityAxes unit={unit} rateTicks={rateTicks} axis={{ key: 'time', values: data.map(point => point.time!) }} />
          {notes && notes.length > 0 && (
            <TeamNoteMarkers
              notes={notes}
              axisType="time"
              range={firstTime !== undefined && lastTime !== undefined ? [firstTime, lastTime] : undefined}
            />
          )}
          <RechartsTooltip {...CHART_TOOLTIP_STYLE} contentStyle={tooltipStyle} labelFormatter={hoverLabel}
            formatter={value => typeof value === 'number' ? formatPercent(value, unit) : 'Not measured'} />
          {lines}
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  )
}
