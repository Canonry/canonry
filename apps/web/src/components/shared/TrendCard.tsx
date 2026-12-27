import { useId, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ArrowDown, ArrowDownRight, ArrowUp, ArrowUpRight, ChevronDown } from 'lucide-react'
import { formatPointDelta, isRealChange, isRealDailyChange, type CountRatePoint, type TrendChange, type TrendFigure, type TrendUnit } from '@canonry/canonry-contracts'
import {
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
  formatChartDateLabel,
  formatChartDateMonthDay,
  formatChartDateTick,
  formatObservedInstantLabel,
  formatObservedInstantMonthDay,
  formatObservedInstantTick,
  observedInstant,
  observedInstantYear,
} from './ChartPrimitives.js'
import { InfoTooltip } from './InfoTooltip.js'
import { prefersReducedMotion } from '../../lib/reduced-motion.js'

/**
 * The trend card every dashboard tab leads with: figures across the top, the
 * chosen one charted below. Every value and change is the API's; the card only
 * lays them out, so a figure reads the same here, in the CLI and over MCP.
 *
 * A change always names what it is measured against ("vs prior 30 days",
 * "since Aug 16"), on its own line or once in its group's header, so one arrow
 * never means two things. The arrow follows the number; the colour follows
 * whether that is good news.
 */

export type TrendCardTone = 'better' | 'worse' | 'neutral'

export type TrendCardChange =
  | { kind: 'delta'; amount: string; direction: 'up' | 'down' | 'flat'; tone: TrendCardTone; basis: string }
  | { kind: 'note'; text: string }

export type TrendCardChangeMeta =
  | {
      kind: 'rate'
      previous: CountRatePoint
      current: CountRatePoint
      sameModels: boolean
    }
  | {
      kind: 'daily'
      previous: number
      current: number
    }

export interface TrendCardPoint {
  date: string
  current: number | null
  previous?: number | null
  /** The previous period's own date for this row, shown in the tooltip. */
  previousDate?: string
  /** What the reading covers when its date alone does not say ("May-Jul 2026"): its tick, tooltip and table row. */
  label?: string
}

export interface TrendCardPicker {
  ariaLabel: string
  value: string
  options: ReadonlyArray<{ value: string; label: string }>
  onChange: (value: string) => void
}

export interface TrendCardFigure {
  key: string
  label: string
  /** Kept verbatim from the surface the figure came from. */
  help?: string
  /** Display value, already formatted. */
  value: string
  /** The unabbreviated value, offered on hover when `value` is compact. */
  exactValue?: string
  /** What a screen reader hears when `value` is abbreviated ("4,512" for "4.5K"). */
  spokenValue?: string
  /** Quiet words after the value ("of 64", "from 1 return"). */
  detail?: string
  change?: TrendCardChange
  /** Readings to chart. With fewer than two, the figure is a plain number unless `interactive` says otherwise. */
  series?: readonly TrendCardPoint[]
  /** Overrides the readings rule, e.g. a picker slot that stays a tab before its first sync. */
  interactive?: boolean
  /** Compare mode: this figure's line and swatch colour, a chart token. */
  color?: string
  /** Compare mode: nothing to plot, so the toggle is disabled. */
  disabled?: boolean
  /** The value is a state word ("Not measurable"), not a number. */
  stateValue?: boolean
  /** Muted state word in v8 ("No reviews yet", "Not connected") instead of a display number. */
  soft?: boolean
  /** Optional significance inputs gating delta color via `isRealChange` / `isRealDailyChange`. */
  changeMeta?: TrendCardChangeMeta
  picker?: TrendCardPicker
  /** Keeps a slot's cell mounted while the figure inside it changes, so a picker keeps focus. */
  slot?: string
  /** Formats the axis, which may abbreviate ("4.5K"). */
  formatValue?: (value: number) => string
  /** Formats one day's reading in the tooltip and table, unabbreviated ("4,512"); falls back to `formatValue`. */
  formatExact?: (value: number) => string
  /** Rates and durations take fractional axis ticks; counts never do. */
  allowDecimals?: boolean
  /** A better rank is a smaller number and belongs higher on the plot. */
  reverseValueAxis?: boolean
}

export interface TrendCardGroup {
  key: string
  label?: string
  help?: string
  /** The comparison every change in this group uses, said once in its header. */
  basis?: string
  figures: readonly TrendCardFigure[]
}

const SM_COLUMNS = ['', 'sm:grid-cols-1', 'sm:grid-cols-2', 'sm:grid-cols-3']
const LG_COLUMNS = ['', 'lg:grid-cols-1', 'lg:grid-cols-2', 'lg:grid-cols-3', 'lg:grid-cols-4', 'lg:grid-cols-5', 'lg:grid-cols-6']
const LINE = CHART_SERIES_COLORS[1]!
const SERIES = { current: 'current', previous: 'previous' } as const
type Series = typeof SERIES[keyof typeof SERIES]

const recorded = (figure: TrendCardFigure) => figure.series?.filter(point => point.current !== null).length ?? 0
export const isTrendFigureInteractive = (figure: TrendCardFigure) => figure.interactive ?? recorded(figure) >= 2
const hasValue = (value: number | null | undefined): value is number => value !== null && value !== undefined

function lowerFirst(text: string): string {
  return text.charAt(0).toLowerCase() + text.slice(1)
}

/** The change as words, for an accessible name: arrows and colours say nothing to a screen reader. */
export function describeTrendChange(change: TrendCardChange | undefined): string {
  if (!change) return ''
  if (change.kind === 'note') return lowerFirst(change.text)
  if (change.direction === 'flat') return `no change ${change.basis}`
  const verdict = change.tone === 'better' ? ', an improvement' : change.tone === 'worse' ? ', a decline' : ''
  return `${change.direction} ${change.amount} ${change.basis}${verdict}`
}

/** A reading's date: a calendar day, plus its moment when it was taken at one (a scan), or its label (a release). */
interface ReadingDate {
  date: string
  observedAt?: string | null
  label?: string | null
}

/** The day a reading names: a moment in the viewer's timezone, a calendar day as written. */
function readingMonthDay({ date, observedAt }: ReadingDate): string {
  return observedAt ? formatObservedInstantMonthDay(observedInstant(observedAt)) : formatChartDateMonthDay(date)
}

function readingYear({ date, observedAt }: ReadingDate): number {
  return observedAt ? observedInstantYear(observedInstant(observedAt)) : Number(date.slice(0, 4))
}

/** What a reading is called in words: its label when it carries one, else its day. */
function readingName(reading: ReadingDate): string {
  return reading.label ?? readingMonthDay(reading)
}

/**
 * A stored level's change from the trends read, in its own unit: a share moves
 * in points, a count or score as itself. The basis is the API's first reading
 * in the window.
 */
export function levelTrendChange(change: TrendChange | null, unit: TrendUnit): TrendCardChange | undefined {
  if (!change) return undefined
  const basis = `since ${readingName(change.basis)}`
  if (change.difference === 0) return { kind: 'delta', amount: unit === 'fraction' ? '0 pts' : '0', direction: 'flat', tone: 'neutral', basis }
  const size = Math.abs(change.difference)
  return {
    kind: 'delta',
    amount: unit === 'fraction' ? `${formatPointDelta(size).magnitude} pts` : size.toLocaleString(),
    direction: change.difference > 0 ? 'up' : 'down',
    tone: change.tone,
    basis,
  }
}

/** The basis every change in a group shares, to say once in its header; none when they differ. */
export function sharedLevelBasis(figures: ReadonlyArray<Pick<TrendFigure, 'change'>>): string | undefined {
  const names = new Set(figures.map(figure => figure.change ? readingName(figure.change.basis) : null))
  const [name] = [...names]
  return names.size === 1 && name ? `since ${name}` : undefined
}

/** The readings a trend card plots: a moment's own time when the reading has one, and its label when it carries one. */
export function trendCardPoints(figure: TrendFigure): TrendCardPoint[] {
  return figure.series.map(point => ({
    date: point.observedAt ?? point.date,
    current: point.value,
    ...(point.label ? { label: point.label } : {}),
  }))
}

/** "Jul 2 to Oct 5, 2026" from the first and last reading, in the viewer's timezone for moments; labelled readings by their labels. */
export function trendSpanLabel(first: ReadingDate, last: ReadingDate): string {
  if (first.label && last.label) return first.label === last.label ? first.label : `${first.label} to ${last.label}`
  const day = (point: ReadingDate, withYear: boolean) => withYear ? `${readingMonthDay(point)}, ${readingYear(point)}` : readingMonthDay(point)
  // A date names its year only outside the current one, and a span that crosses
  // a year also names the year it starts in.
  return `${day(first, readingYear(first) !== readingYear(last))} to ${day(last, readingYear(last) !== new Date().getFullYear())}`
}

function isChangeReal(changeMeta: TrendCardChangeMeta | undefined): boolean {
  if (!changeMeta) return true
  if (changeMeta.kind === 'rate') {
    return isRealChange(changeMeta.previous, changeMeta.current, changeMeta.sameModels)
  }
  return isRealDailyChange(changeMeta.previous, changeMeta.current)
}

function resolveEffectiveChange(figure: TrendCardFigure): TrendCardChange | undefined {
  if (!figure.change) return undefined
  if (figure.change.kind !== 'delta' || isChangeReal(figure.changeMeta)) return figure.change
  return { ...figure.change, tone: 'neutral' }
}

const CHANGE_TONE: Record<TrendCardTone, string> = {
  better: 'text-positive',
  worse: 'text-negative',
  neutral: 'text-secondary',
}

function ChangeLine({ change, hideBasis, variant = 'classic', inline = false }: {
  change?: TrendCardChange
  hideBasis: boolean
  variant?: 'classic' | 'v8'
  inline?: boolean
}) {
  if (!change) return null
  if (variant === 'v8') {
    const sizeClass = inline ? 'text-copy-14 wide:text-copy-15' : 'text-copy-14'
    // A sentence breaks where the cell lets it. Only a change ("12 since Dec 10") stays on one line.
    if (change.kind === 'note') return <span className={`delta [white-space:inherit]! ${sizeClass} text-secondary`}>{change.text}</span>
    if (change.direction === 'flat') {
      return <span className={`delta ${sizeClass} font-medium text-secondary`}>No change{hideBasis ? '' : ` ${change.basis}`}</span>
    }
    const Icon = change.direction === 'up' ? ArrowUpRight : ArrowDownRight
    return (
      <span className={`delta inline-flex items-center gap-1 whitespace-nowrap font-medium tabular-nums ${sizeClass} ${CHANGE_TONE[change.tone]}`}>
        <Icon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2} />
        <span>{change.amount}</span>
        {!hideBasis && <span className="font-normal text-secondary">{change.basis}</span>}
      </span>
    )
  }
  if (change.kind === 'note') return <span className="block min-h-5 text-label-13 text-secondary">{change.text}</span>
  if (change.direction === 'flat') return <span className="block min-h-5 text-label-13 text-secondary">No change{hideBasis ? '' : ` ${change.basis}`}</span>
  const Icon = change.direction === 'up' ? ArrowUp : ArrowDown
  return (
    <span className="flex min-h-5 flex-wrap items-center gap-x-1 text-label-13 tabular-nums">
      <span className={`inline-flex items-center gap-0.5 text-label-13-strong ${CHANGE_TONE[change.tone]}`}>
        <Icon aria-hidden="true" className="size-3.5" strokeWidth={2.5} />
        {change.amount}
      </span>
      {!hideBasis && <span className="text-secondary">{change.basis}</span>}
    </span>
  )
}

function FigureValue({ figure, active, compact, variant = 'classic', inlineChange }: {
  figure: TrendCardFigure
  active: boolean
  compact: boolean
  variant?: 'classic' | 'v8'
  inlineChange?: ReactNode
}) {
  if (variant === 'v8') {
    if (figure.soft || figure.stateValue) {
      return <span className="soft v8-soft self-center text-copy-15 font-medium text-secondary">{figure.value}</span>
    }
    return (
      <>
        <span className="text-heading-32 wide:text-heading-40 tabular-nums text-primary" title={figure.exactValue}>{figure.value}</span>
        {inlineChange}
      </>
    )
  }
  if (figure.stateValue) return <span className="flex min-h-10 items-center text-label-14 text-secondary">{figure.value}</span>
  return (
    <span className="flex flex-wrap items-baseline gap-x-1.5">
      <span className={`${compact ? 'text-heading-20 sm:text-heading-32' : 'text-heading-32'} tabular-nums transition-colors duration-150 ${active ? 'text-primary' : 'text-strong'}`} title={figure.exactValue}>{figure.value}</span>
      {figure.detail && <span className="text-label-13 text-secondary">{figure.detail}</span>}
    </span>
  )
}

/** One reading's value in full, for the tooltip and the table. */
function exactReading(figure: TrendCardFigure, value: number): string {
  return figure.formatExact?.(value) ?? figure.formatValue?.(value) ?? value.toLocaleString()
}

function TrendTooltip({ active, payload, figure, previousLabel, rowLabel, variant = 'classic' }: {
  active?: boolean
  payload?: ReadonlyArray<{ payload?: TrendCardPoint }>
  figure: TrendCardFigure
  previousLabel?: string
  rowLabel: (row: TrendCardPoint) => string
  variant?: 'classic' | 'v8'
}) {
  const row = payload?.[0]?.payload
  if (!active || !row) return null
  const format = (value: number | null | undefined) => hasValue(value) ? exactReading(figure, value) : 'Not recorded'
  if (variant === 'v8') {
    return (
      <div className="min-w-48 rounded-xl border border-(--line-control) bg-bg px-4 py-3 text-copy-14 shadow-lg">
        <p className="mb-1.5 font-semibold text-primary">{figure.label}</p>
        <p className="flex items-center justify-between gap-6">
          <span className="text-secondary">{rowLabel(row)}</span>
          <span className="tabular-nums text-primary">{row.current === null ? 'Not recorded' : format(row.current)}</span>
        </p>
        {previousLabel && row.previous !== undefined && (
          <p className="flex items-center justify-between gap-6">
            <span className="text-secondary">{row.previousDate ? formatChartDateLabel(row.previousDate) : previousLabel}</span>
            <span className="tabular-nums text-secondary">{format(row.previous)}</span>
          </p>
        )}
      </div>
    )
  }
  return (
    <div className="material-tooltip min-w-48 px-3 py-2 text-label-13">
      <p className="mb-1 text-copy-13-strong text-heading">{figure.label}</p>
      <p className="flex items-center justify-between gap-6">
        <span className="text-secondary">{rowLabel(row)}</span>
        <span className="tabular-nums text-primary">{row.current === null ? 'Not recorded' : format(row.current)}</span>
      </p>
      {previousLabel && row.previous !== undefined && (
        <p className="flex items-center justify-between gap-6">
          <span className="text-secondary">{row.previousDate ? formatChartDateLabel(row.previousDate) : previousLabel}</span>
          <span className="tabular-nums text-secondary">{format(row.previous)}</span>
        </p>
      )}
    </div>
  )
}

export function TrendCard({
  name,
  groups,
  mode = 'single',
  selected,
  onSelect,
  span,
  cadence = 'day',
  instants = false,
  currentLabel,
  previous,
  chart,
  legendExtra,
  controls,
  notice,
  emptyChartMessage,
  refreshing = false,
  chartHeight,
  frame = 'card',
  showChartData = false,
  compact = false,
  minimumReadings = 1,
  hideSpan = false,
  basisInNotice = false,
  variant = 'classic',
  aside,
  rail,
}: {
  /** Accessible name of the card and of its figure tabs. */
  name: string
  groups: readonly TrendCardGroup[]
  /** `single`: one figure charted at a time (tabs). `compare`: several toggled on, each on its own axis (the caller's chart). */
  mode?: 'single' | 'compare'
  selected: readonly string[]
  onSelect: (key: string) => void
  /** The dates the chart covers, always this and nothing else. */
  span?: string
  /** What one reading is, for the chart's accessible name: "per day", "per scan". */
  cadence?: 'day' | 'scan' | 'release' | 'refresh' | 'month'
  /** The points' dates are moments (scans): plot them on a time scale and label them in the viewer's timezone, never as UTC days. */
  instants?: boolean
  currentLabel?: string
  /** The dashed second line. `spoken` names it in the chart's accessible name when it is not the previous period. */
  previous?: { label: string; available: boolean; spoken?: string }
  /** Compare mode: the caller's multi-axis chart for the toggled figures. */
  chart?: ReactNode
  /** Extra legend items after the series checkboxes, such as a trend line toggle. */
  legendExtra?: ReactNode
  /** Controls beside the date span, such as a range picker that moves only the chart. */
  controls?: ReactNode
  /** One line above the chart, such as "These figures fill in after the next sync." */
  notice?: ReactNode
  /** Shown instead of a chart when the selected figure has nothing to draw. */
  emptyChartMessage?: string
  refreshing?: boolean
  chartHeight?: number
  /** `none` sits inside a section card that already frames it: it bleeds to the card's padding instead of nesting a card. */
  frame?: 'card' | 'none'
  /** Lets sighted readers open the same exact-value table used by screen readers. */
  showChartData?: boolean
  /** Keep up to three simple figures together on a narrow analytics workspace. */
  compact?: boolean
  /** Keep exact observations available when the chart needs more points to show a trend. */
  minimumReadings?: number
  /** A notice may already display the span. It still labels the chart for assistive technology. */
  hideSpan?: boolean
  /** The caller renders the shared comparison basis alongside the readings. */
  basisInNotice?: boolean
  /** Visual variant: `'classic'` keeps the existing card layout; `'v8'` renders frameless numbers-as-tabs. */
  variant?: 'classic' | 'v8'
  /** Right-aligned note beside the v8 numbers strip (e.g. `"Change since Nov 25"`). */
  aside?: ReactNode
  /** A list beside the v8 chart, under figures that keep the full width. It moves below the chart on a narrow container. */
  rail?: ReactNode
}) {
  const isV8 = variant === 'v8'
  const resolvedChartHeight = chartHeight ?? (isV8 ? 336 : 240)
  const lineStroke = isV8 ? 'var(--you)' : LINE
  const previousStroke = isV8 ? 'var(--rival)' : LINE
  const id = useId().replace(/:/g, '')
  const dayLabel = (value: string) => instants ? formatObservedInstantLabel(observedInstant(value)) : formatChartDateLabel(value)
  const rowLabel = (row: TrendCardPoint) => row.label ?? dayLabel(row.date)
  // A tick on the time scale is a moment on that scale, so it reads in the
  // viewer's timezone like the readings around it.
  const timeTick = (value: number) => formatObservedInstantTick(observedInstant(new Date(value).toISOString()))
  const [hidden, setHidden] = useState<ReadonlySet<Series>>(new Set())
  const [dataOpen, setDataOpen] = useState(false)
  const animate = !prefersReducedMotion()
  const figures = groups.flatMap(group => group.figures)
  // Only a figure with something to chart is charted, even when it is the one selected.
  const lead = mode === 'single' ? figures.find(figure => figure.key === selected[0] && isTrendFigureInteractive(figure)) : undefined
  const rows = lead?.series ?? []
  // Moments (scans) come at uneven intervals, so they sit on a time scale:
  // evenly spaced points would misstate how fast a figure moved.
  const chartRows = instants ? rows.map(row => ({ ...row, at: Date.parse(row.date) })) : rows
  const tickLabels = new Map(rows.flatMap(row => row.label ? [[row.date, row.label] as const] : []))
  const hasPrevious = Boolean(previous?.available) && rows.some(row => hasValue(row.previous))
  // Either period's readings are worth a chart: a window whose latest sync failed still shows the period before it.
  const drawable = rows.some(row => row.current !== null || (hasPrevious && hasValue(row.previous)))
  const enoughReadings = minimumReadings <= 1 || recorded(lead ?? { key: '', label: '', value: '' }) >= minimumReadings
  // With nothing to compare against, the current line is the chart and cannot be hidden.
  const showCurrent = !hasPrevious || !hidden.has(SERIES.current)
  const showPrevious = hasPrevious && !hidden.has(SERIES.previous)
  const lineType = 'linear'
  const per = `per ${cadence}`
  const chartScope = currentLabel ? lowerFirst(currentLabel) : span
  const summary = lead ? `${lead.label} ${per}${chartScope ? `, ${chartScope}` : ''}${hasPrevious ? ` and ${previous?.spoken ?? 'the previous period'}` : ''}` : ''

  const interactiveKeys = figures.filter(isTrendFigureInteractive).map(figure => figure.key)
  // Numbers that never chart, with nothing to say about it, end at the numbers.
  const numbersOnly = isV8 && mode === 'single' && interactiveKeys.length === 0 && !emptyChartMessage && !notice && !legendExtra && !controls
  // The tab reached by Tab: the selected one, or the first that charts when the selection cannot.
  const tabStop = interactiveKeys.includes(selected[0] ?? '') ? selected[0] : interactiveKeys[0]
  const focusTab = (key: string) => {
    onSelect(key)
    document.getElementById(`${id}-tab-${key}`)?.focus()
  }
  const onTabKey = (event: KeyboardEvent, key: string) => {
    const index = interactiveKeys.indexOf(key)
    const last = interactiveKeys.length - 1
    const target = event.key === 'ArrowRight' ? (index === last ? 0 : index + 1)
      : event.key === 'ArrowLeft' ? (index <= 0 ? last : index - 1)
        : event.key === 'Home' ? 0
          : event.key === 'End' ? last
            : null
    if (target === null) return
    event.preventDefault()
    focusTab(interactiveKeys[target]!)
  }
  const toggleSeries = (series: Series) => setHidden(current => {
    const next = new Set(current)
    if (next.has(series)) next.delete(series)
    else next.add(series)
    return next
  })

  const cell = (figure: TrendCardFigure, group: TrendCardGroup, groupInteractive: boolean) => {
    const interactive = isTrendFigureInteractive(figure)
    const active = interactive && selected.includes(figure.key)
    const effectiveChange = resolveEffectiveChange(figure)
    const hideBasis = Boolean(group.basis || (isV8 && aside))
    const spoken = [
      `${figure.label} ${figure.spokenValue ?? figure.value}${figure.detail ? ` ${figure.detail}` : ''}`,
      describeTrendChange(effectiveChange),
    ].filter(Boolean).join(', ')

    if (isV8) {
      const hasInlineDelta = Boolean(figure.detail && effectiveChange)
      const labelContent = (
        <>
          {mode === 'compare' && interactive && figure.color && (
            <span
              aria-hidden="true"
              className="inline-block size-2.5 shrink-0 rounded-full"
              style={{ backgroundColor: active ? figure.color : 'transparent', border: `1.5px solid ${figure.color}` }}
            />
          )}
          {figure.picker ? (
            <span className="relative inline-flex max-w-full items-center">
              <select
                aria-label={figure.picker.ariaLabel}
                value={figure.picker.value}
                onChange={event => figure.picker!.onChange(event.target.value)}
                className={`max-w-full cursor-pointer appearance-none truncate rounded-sm bg-transparent py-0.5 pr-5 text-copy-15 font-medium transition-colors duration-150 hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) ${active ? 'text-primary' : 'text-secondary'}`}
              >
                {figure.picker.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
              <ChevronDown aria-hidden="true" className={`pointer-events-none absolute right-0 size-3.5 ${active ? 'text-primary' : 'text-secondary'}`} />
            </span>
          ) : (
            <span className={`text-copy-15 font-medium transition-colors duration-150 ${active ? 'text-primary' : 'text-secondary'}`}>{figure.label}</span>
          )}
          {figure.help && <InfoTooltip text={figure.help} />}
        </>
      )
      const bodyContent = (
        <>
          <span className="v mt-1.5 flex min-h-10 wide:min-h-12 flex-wrap items-baseline gap-x-2 wide:gap-x-3 whitespace-nowrap">
            <FigureValue
              figure={figure}
              active={active}
              compact={compact}
              variant="v8"
              inlineChange={hasInlineDelta ? <ChangeLine change={effectiveChange} hideBasis={hideBasis} variant="v8" inline /> : null}
            />
          </span>
          <span className="b mt-1 block min-h-6 text-copy-14 text-secondary min-[640px]:whitespace-nowrap min-[960px]:whitespace-normal">
            {figure.detail ?? (!hasInlineDelta && effectiveChange
              ? <ChangeLine change={effectiveChange} hideBasis={hideBasis} variant="v8" />
              : <span aria-hidden="true">&nbsp;</span>)}
          </span>
        </>
      )
      // Up to three numbers keep the design's width. More share one row: each may narrow to its own words.
      const tabBaseClass = `tab relative flex min-w-0 flex-col pb-6 min-[640px]:min-w-[136px] min-[640px]:pr-2 ${
        figures.length > 3 ? 'min-[960px]:min-w-min min-[960px]:pr-0' : 'wide:min-w-[176px] wide:pr-6'
      }`
      if (!groupInteractive) {
        return (
          <div key={figure.slot ?? figure.key} className={tabBaseClass}>
            <dt className="flex min-h-6 items-center gap-1.5">{labelContent}</dt>
            <dd>
              {bodyContent}
              {effectiveChange && <span className="sr-only">{describeTrendChange(effectiveChange)}</span>}
            </dd>
          </div>
        )
      }
      const indicatorClass = `after:content-[''] after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:transition-colors after:duration-150 ${
        active ? 'after:bg-(--color-text-primary)' : interactive ? 'after:bg-transparent hover:after:bg-(--line-control)' : 'after:bg-transparent'
      }`
      const tabA11yProps = mode === 'single'
        ? {
            role: 'tab' as const,
            'aria-selected': active,
            'aria-controls': `${id}-panel`,
            'aria-disabled': interactive ? undefined : true,
            tabIndex: interactive && figure.key === tabStop ? 0 : -1,
            onKeyDown: (event: KeyboardEvent) => onTabKey(event, figure.key),
          }
        : { 'aria-pressed': active }
      const focusRingClass = 'focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-[6px] focus-visible:outline-(--you)'
      if (!figure.picker && !figure.help) {
        return (
          <button
            key={figure.slot ?? figure.key}
            type="button"
            id={`${id}-tab-${figure.key}`}
            {...tabA11yProps}
            aria-label={spoken}
            disabled={mode === 'compare' && (figure.disabled || !interactive)}
            onClick={interactive ? () => onSelect(figure.key) : undefined}
            className={`${tabBaseClass} ${indicatorClass} ${focusRingClass} text-left ${interactive ? 'cursor-pointer' : 'cursor-default'} ${figure.disabled ? 'disabled:cursor-not-allowed disabled:opacity-50' : ''}`}
          >
            <span className="flex min-h-6 items-center gap-1.5">{labelContent}</span>
            {bodyContent}
          </button>
        )
      }
      return (
        <div key={figure.slot ?? figure.key} className={`${tabBaseClass} ${indicatorClass}`}>
          <div className="flex min-h-6 items-center gap-1.5">{labelContent}</div>
          <button
            type="button"
            id={`${id}-tab-${figure.key}`}
            {...tabA11yProps}
            aria-label={spoken}
            disabled={mode === 'compare' && (figure.disabled || !interactive)}
            onClick={interactive ? () => onSelect(figure.key) : undefined}
            className={`block w-full text-left ${focusRingClass} ${interactive ? 'cursor-pointer' : 'cursor-default'} ${figure.disabled ? 'disabled:cursor-not-allowed disabled:opacity-50' : ''}`}
          >
            {bodyContent}
          </button>
        </div>
      )
    }

    const label = (
      <div className="flex min-h-5 items-center gap-1.5">
        {mode === 'compare' && interactive && (
          <span
            aria-hidden="true"
            className="inline-block size-2.5 shrink-0 rounded-full"
            style={{ backgroundColor: active ? figure.color : 'transparent', border: `1.5px solid ${figure.color}` }}
          />
        )}
        {figure.picker ? (
          <span className="relative inline-flex max-w-full items-center">
            <select
              aria-label={figure.picker.ariaLabel}
              value={figure.picker.value}
              onChange={event => figure.picker!.onChange(event.target.value)}
              className={`max-w-full cursor-pointer appearance-none truncate rounded-sm bg-transparent py-0.5 pr-5 text-label-14-strong [field-sizing:content] transition-colors duration-150 hover:text-heading focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 ${active ? 'text-link' : 'text-secondary'}`}
            >
              {figure.picker.options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            <ChevronDown aria-hidden="true" className={`pointer-events-none absolute right-0 size-3.5 ${active ? 'text-link' : 'text-muted'}`} />
          </span>
        ) : (
          <span className={`${compact ? 'text-label-12 sm:text-label-14-strong' : 'text-label-14-strong'} ${active ? (mode === 'single' ? 'text-link' : 'text-heading') : 'text-secondary'}`}>{figure.label}</span>
        )}
        {figure.help && <InfoTooltip text={figure.help} />}
      </div>
    )
    if (!groupInteractive) {
      // A group of plain numbers is a definition list.
      return (
        <div key={figure.slot ?? figure.key} className="flex min-w-0 flex-col px-4 pb-4 pt-3">
          <dt>{label}</dt>
          <dd className="mt-auto pt-1">
            <FigureValue figure={figure} active={false} compact={compact} />
            <ChangeLine change={effectiveChange} hideBasis={hideBasis} />
            {effectiveChange && <span className="sr-only">{describeTrendChange(effectiveChange)}</span>}
          </dd>
        </div>
      )
    }
    // Inside a tab list or a row of toggles, a figure with nothing to chart is
    // still one of them, unavailable: a tab list holds tabs only. It keeps its
    // full colour, since its number is as real as the rest.
    return (
      <div
        key={figure.slot ?? figure.key}
        className={`relative flex min-w-0 flex-col ${compact ? 'px-2 pb-2 pt-2 sm:px-4 sm:pb-4 sm:pt-3' : 'px-4 pb-4 pt-3'} transition-colors duration-150 ${active && mode === 'single' ? 'bg-link/5' : interactive ? 'hover:bg-surface-hover' : ''}`}
      >
        {mode === 'single' && (
          <span
            aria-hidden="true"
            className={`absolute inset-x-0 top-0 h-0.5 bg-link transition-opacity duration-200 ${active ? 'opacity-100' : 'opacity-0'}`}
          />
        )}
        {label}
        <button
          type="button"
          id={`${id}-tab-${figure.key}`}
          {...(mode === 'single'
            ? {
                role: 'tab',
                'aria-selected': active,
                'aria-controls': `${id}-panel`,
                'aria-disabled': interactive ? undefined : true,
                tabIndex: interactive && figure.key === tabStop ? 0 : -1,
                onKeyDown: (event: KeyboardEvent) => onTabKey(event, figure.key),
              }
            : { 'aria-pressed': active })}
          aria-label={spoken}
          disabled={mode === 'compare' && (figure.disabled || !interactive)}
          onClick={interactive ? () => onSelect(figure.key) : undefined}
          className={`${compact ? 'sm:mt-auto' : 'mt-auto'} block w-full rounded-sm pt-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 ${interactive ? '' : 'cursor-default'} ${figure.disabled ? 'disabled:cursor-not-allowed disabled:opacity-50' : ''}`}
        >
          <FigureValue figure={figure} active={active} compact={compact} />
          <ChangeLine change={effectiveChange} hideBasis={hideBasis} />
        </button>
      </div>
    )
  }

  const v8Header = (
    <div data-numbers="" className="tabs flex flex-col border-b border-(--line-row) min-[960px]:flex-row min-[960px]:items-end">
      <div className="flex min-w-0 flex-1 flex-col gap-6 lg:flex-row lg:items-end lg:gap-10">
        {groups.map(group => {
          const interactive = (!compact || group.figures.length > 1 || (mode === 'compare' && interactiveKeys.length > 1))
            && group.figures.some(isTrendFigureInteractive)
          const labelId = `${id}-group-${group.key}`
          return (
            <div
              key={group.key}
              role={group.label ? 'group' : undefined}
              aria-labelledby={group.label ? labelId : undefined}
              className="min-w-0"
            >
              {(group.label || (group.basis && !basisInNotice && !aside)) && (
                <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3">
                  <span className="flex items-center gap-1.5">
                    {group.label && <span id={labelId} className="text-label-13 text-secondary">{group.label}</span>}
                    {group.help && <InfoTooltip text={group.help} />}
                  </span>
                  {group.basis && !basisInNotice && !aside && <span className="text-label-13 text-secondary">{group.basis}</span>}
                </div>
              )}
              {interactive ? (
                <div role={mode === 'single' ? 'tablist' : undefined} aria-label={mode === 'single' ? name : undefined} className="grid grid-cols-2 items-stretch gap-x-4 gap-y-3 min-[640px]:flex min-[640px]:flex-wrap min-[640px]:gap-x-6 min-[960px]:flex-nowrap min-[960px]:gap-x-[clamp(16px,2.2vw,40px)]">
                  {group.figures.map(figure => cell(figure, group, true))}
                </div>
              ) : (
                <dl className="grid grid-cols-2 items-stretch gap-x-4 gap-y-3 min-[640px]:flex min-[640px]:flex-wrap min-[640px]:gap-x-6 min-[960px]:flex-nowrap min-[960px]:gap-x-[clamp(16px,2.2vw,40px)]">
                  {group.figures.map(figure => cell(figure, group, false))}
                </dl>
              )}
            </div>
          )
        })}
      </div>
      {aside && (
        <div className="aside ml-0 mt-3 max-w-none pb-4 text-left text-copy-14 text-secondary text-balance min-[960px]:ml-auto min-[960px]:mt-0 min-[960px]:max-w-[216px] min-[960px]:pb-6 min-[960px]:text-right wide:max-w-[264px]">
          {aside}
        </div>
      )}
    </div>
  )

  const panel = !numbersOnly && (
    <div
      id={`${id}-panel`}
      {...(mode === 'single' && lead && interactiveKeys.length > 0 && (!compact || figures.length > 1) ? { role: 'tabpanel', 'aria-labelledby': `${id}-tab-${lead.key}` } : { role: 'region', 'aria-label': `${name} chart` })}
      className={isV8 ? 'pt-8' : `border-t border-default px-4 ${compact ? 'py-2' : 'pb-3 pt-4'}`}
    >
      {notice && <div className={`${compact && !isV8 ? 'mb-1.5 text-copy-13' : 'mb-3 text-copy-14'} text-secondary`}>{notice}</div>}
      {mode === 'compare' ? chart : !lead || !drawable || !enoughReadings ? (
        <p className={isV8 ? 'solo grid min-h-[280px] place-items-center px-6 text-center text-copy-15 text-secondary' : 'flex min-h-20 items-center justify-center px-6 text-center text-copy-14 text-secondary'}>{emptyChartMessage}</p>
      ) : (
          <div role="img" aria-label={summary} style={{ height: resolvedChartHeight }}>
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={[...chartRows]} margin={{ top: 8, right: 0, bottom: 0, left: 4 }}>
                <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 4" vertical={false} />
                {instants ? (
                  <XAxis dataKey="at" type="number" scale="time" domain={['dataMin', 'dataMax']} tick={CHART_AXIS_TICK} tickLine={false} axisLine={{ stroke: CHART_AXIS_STROKE }} tickFormatter={timeTick} minTickGap={32} padding={{ left: 12, right: 12 }} />
                ) : (
                  <XAxis
                    dataKey="date"
                    tick={CHART_AXIS_TICK}
                    tickLine={false}
                    axisLine={{ stroke: CHART_AXIS_STROKE }}
                    tickFormatter={(value: string) => tickLabels.get(value) ?? formatChartDateTick(value)}
                    minTickGap={32}
                    // A label ("May-Jul 2026") is wider than a date, and the edge ticks centre on the first and last points.
                    padding={tickLabels.size > 0 ? { left: 40, right: 40 } : { left: 12, right: 12 }}
                  />
                )}
                <YAxis
                  orientation="right"
                  reversed={lead.reverseValueAxis}
                  domain={lead.reverseValueAxis ? [1, 'auto'] : undefined}
                  tick={CHART_AXIS_TICK}
                  tickLine={false}
                  axisLine={false}
                  width={52}
                  allowDecimals={lead.allowDecimals ?? false}
                  tickFormatter={(value: number) => lead.formatValue?.(value) ?? value.toLocaleString()}
                />
                <RechartsTooltip
                  cursor={{ stroke: CHART_NEUTRAL.textFaint, strokeWidth: 1 }}
                  wrapperStyle={{ outline: 'none' }}
                  content={<TrendTooltip figure={lead} previousLabel={hasPrevious ? previous?.label : undefined} rowLabel={rowLabel} variant={variant} />}
                />
                {showPrevious && (
                  <Line type={lineType} dataKey={SERIES.previous} stroke={previousStroke} strokeOpacity={isV8 ? 0.85 : 0.65} strokeWidth={1.5} strokeDasharray="4 4"
                        dot={false} activeDot={{ r: 3, strokeWidth: 0, fill: previousStroke }} connectNulls
                        isAnimationActive={animate} animationDuration={320} animationEasing="ease-out" />
                )}
                {showCurrent && (
                  <Line type={lineType} dataKey={SERIES.current} stroke={lineStroke} strokeWidth={2.25}
                        dot={lineType === 'linear' ? { r: 3, strokeWidth: 0, fill: lineStroke } : false}
                        activeDot={{ r: 5, strokeWidth: 2, stroke: lineStroke, fill: 'var(--color-bg)' }}
                        connectNulls isAnimationActive={animate} animationDuration={320} animationEasing="ease-out" />
                )}
              </ComposedChart>
            </ResponsiveContainer>
          </div>
      )}

      {(mode === 'single' && lead && drawable && (currentLabel || showChartData)) || legendExtra || (span && !hideSpan) || controls ? (
        <div className={compact ? `flex flex-wrap items-center justify-between gap-x-4 border-t ${isV8 ? 'border-(--line-row)' : 'border-subtle'} pt-1` : 'mt-2 flex flex-wrap items-center justify-between gap-x-6 gap-y-1'}>
          {showChartData && lead && drawable && <button type="button" aria-expanded={dataOpen} aria-controls={`${id}-chart-data`} className={isV8 ? 'min-h-8 rounded-sm text-copy-14 font-medium text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11' : 'min-h-8 rounded-sm text-button-14 text-secondary hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400 pointer-coarse:min-h-11'} onClick={() => setDataOpen(open => !open)}>Chart data</button>}
          {(hasPrevious || legendExtra || !compact) && <fieldset className="flex flex-wrap gap-x-5 text-label-13 text-secondary">
            <legend className="sr-only">{lead ? `${lead.label} series` : `${name} options`}</legend>
            {mode === 'single' && lead && drawable && currentLabel && previous && (
              <>
                <SeriesToggle label={currentLabel} checked={showCurrent} disabled={!hasPrevious || (showCurrent && !showPrevious)} onChange={() => toggleSeries(SERIES.current)} dash={undefined} stroke={lineStroke} variant={variant} />
                <SeriesToggle label={hasPrevious ? previous.label : `${previous.label}: no earlier data`} checked={showPrevious} disabled={!hasPrevious || (showPrevious && !showCurrent)} onChange={() => toggleSeries(SERIES.previous)} dash="4 3" stroke={previousStroke} variant={variant} />
              </>
            )}
            {legendExtra}
          </fieldset>}
          <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1">
            {span && !hideSpan && <p className={isV8 ? 'text-copy-14 text-secondary' : 'text-copy-13 text-secondary'}>{span}</p>}
            {controls}
          </div>
        </div>
      ) : null}

      {mode === 'single' && lead && drawable && (
          <div id={`${id}-chart-data`} className={showChartData && dataOpen ? `border-t ${isV8 ? 'border-(--line-row)' : 'border-subtle'} pt-2` : 'sr-only'}>
            <table className={showChartData && dataOpen ? `w-full text-label-13 [&_td]:py-2 [&_td]:text-right [&_td]:tabular-nums [&_th:first-child]:text-left [&_th:not(:first-child)]:text-right [&_tr]:border-b ${isV8 ? '[&_tr]:border-(--line-row)' : '[&_tr]:border-subtle'}` : undefined}>
              <caption className={showChartData && dataOpen ? 'sr-only' : undefined}>{summary}</caption>
              <thead>
                <tr>
                  <th scope="col">{rows.some(row => row.label) ? 'Release' : 'Date'}</th>
                  <th scope="col">{lead.label}</th>
                  {hasPrevious && <th scope="col">{previous!.label}</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map(row => (
                  <tr key={row.date}>
                    <th scope="row">{rowLabel(row)}</th>
                    <td>{row.current === null ? 'Not recorded' : exactReading(lead, row.current)}</td>
                    {hasPrevious && <td>{hasValue(row.previous) ? exactReading(lead, row.previous) : 'Not recorded'}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
      )}
    </div>
  )

  return (
    <div className={isV8
      ? `transition-opacity duration-200 ${refreshing ? 'opacity-60' : ''}`
      : `${frame === 'card' ? 'overflow-hidden material-base' : '-mx-4'} transition-opacity duration-200 ${refreshing ? 'opacity-60' : ''}`
    }>
      {isV8 ? v8Header : (
        <div className="flex flex-col lg:flex-row">
          {groups.map((group, index) => {
            // A lone indexed-pages figure can still be compared with the other group's series.
            const interactive = (!compact || group.figures.length > 1 || (mode === 'compare' && interactiveKeys.length > 1))
              && group.figures.some(isTrendFigureInteractive)
            const labelId = `${id}-group-${group.key}`
            const mobileGrid = compact ? ({ 1: 'grid-cols-1', 3: 'grid-cols-3' }[group.figures.length] ?? 'grid-cols-2') : 'grid-cols-2'
            const grid = `grid ${mobileGrid} ${SM_COLUMNS[Math.min(group.figures.length, 3)]} ${LG_COLUMNS[Math.min(group.figures.length, 6)]}`
            return (
              <div
                key={group.key}
                role={group.label ? 'group' : undefined}
                aria-labelledby={group.label ? labelId : undefined}
                className={`min-w-0 lg:basis-0 ${index > 0 ? 'border-t border-default lg:border-l lg:border-t-0' : ''}`}
                style={{ flexGrow: group.figures.length }}
              >
                {(group.label || (group.basis && !basisInNotice)) && (
                  <div className="flex flex-wrap items-center justify-between gap-x-3 px-4 pt-3">
                    <span className="flex items-center gap-1.5">
                      <span id={labelId} className="text-label-13 text-secondary">{group.label}</span>
                      {group.help && <InfoTooltip text={group.help} />}
                    </span>
                    {group.basis && !basisInNotice && <span className="text-label-13 text-secondary">{group.basis}</span>}
                  </div>
                )}
                {interactive ? (
                  <div role={mode === 'single' ? 'tablist' : undefined} aria-label={mode === 'single' ? name : undefined} className={grid}>
                    {group.figures.map(figure => cell(figure, group, true))}
                  </div>
                ) : (
                  <dl className={grid}>{group.figures.map(figure => cell(figure, group, false))}</dl>
                )}
              </div>
            )
          })}
        </div>
      )}

      {isV8 && rail ? (
        <div className="grid grid-cols-1 gap-8 @min-[860px]:grid-cols-[minmax(0,1fr)_344px] @min-[860px]:gap-x-14">
          <div className="min-w-0">{panel}</div>
          <div className="min-w-0 @min-[860px]:pt-8">{rail}</div>
        </div>
      ) : panel}
    </div>
  )
}

function SeriesToggle({ label, checked, disabled, onChange, dash, stroke, variant = 'classic' }: { label: string; checked: boolean; disabled: boolean; onChange: () => void; dash: string | undefined; stroke: string; variant?: 'classic' | 'v8' }) {
  return (
    <label className="flex min-h-9 items-center gap-2 pointer-coarse:min-h-11">
      <input
        type="checkbox"
        className={variant === 'v8'
          ? 'size-4 accent-(--you) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)'
          : 'size-4 accent-mono-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400'}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
      <svg aria-hidden="true" width="18" height="10" viewBox="0 0 18 10" className="shrink-0">
        <line x1="0" y1="5" x2="18" y2="5" stroke={stroke} strokeWidth={dash ? 1.5 : 2.5} strokeDasharray={dash} />
      </svg>
      {label}
    </label>
  )
}
