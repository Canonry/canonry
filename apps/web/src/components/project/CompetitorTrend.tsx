import {
  formatPercent,
  onePerDay,
  RatioUnits,
  type CompetitorLandscapeResponse,
} from '@canonry/canonry-contracts'
import { ChartLine, Table2 } from 'lucide-react'
import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
} from 'react'

import {
  CHART_AXIS_TICK,
  CHART_GRID_STROKE,
  filterNotesInRange,
  formatChartDateLabel,
  formatNoteHoverTitle,
  noteTimestamp,
  ProjectTrendPlot,
  teamNotesToWhyItems,
  v8TooltipClassName,
  WhyList,
  type ChartTeamNote,
  type WhyListItem,
} from '../shared/ChartPrimitives.js'
import { SegmentedRadioGroup } from '../shared/SegmentedRadioGroup.js'
import { formatSweepDay, formatSweepInstant } from '../../lib/format-helpers.js'
import { cn } from '../../lib/utils.js'
import { notCompared } from '../../lib/visibility-checks.js'
import { citedRateBase } from '../../lib/visibility-trend-helpers.js'

type History = NonNullable<CompetitorLandscapeResponse['trend']>
type TrendPoint = History['points'][number]
type LegacyBrand = { domain: string; label: string; color?: string }

export type CompetitorTrendMetric = 'share' | 'mentioned' | 'cited'

export interface CompetitorTrendBrandMeta {
  domain: string
  label: string
}

export interface CompetitorCrowdChartProps {
  trend: History
  metric: CompetitorTrendMetric
  project: CompetitorTrendBrandMeta
  competitors: readonly CompetitorTrendBrandMeta[]
  focusedDomain?: string | null
  /** The one check on the chart is the project's only one. */
  isOnlyCheck?: boolean
  notes?: readonly ChartTeamNote[]
  ariaLabel?: string
}

export interface CompetitorPickerTrendProps {
  trend: History
  brands: LegacyBrand[]
  scope: string
}

export type CompetitorTrendProps = CompetitorCrowdChartProps | CompetitorPickerTrendProps

const MAX_END_LABEL_CHARS = 22
const END_LABEL_MIN_GAP_PX = 18
/** Room for the scale's labels at the left. */
const SCALE_PX = 40
/** A rival keeps one gray, so the pattern of its line is what tells it from the others. */
const RIVAL_DASHES = [undefined, '7 5', '1 5'] as const

/** Even steps in percent from 0 to the first one that holds `max`, at most five levels. */
export function percentLevels(max: number): number[] {
  const step = [5, 10, 20, 25].find(size => max <= size * 4) ?? 25
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, index) => index * step)
}

const LEGACY_VIEWS = [
  { value: 'chart', label: 'Line chart', icon: <ChartLine size={16} /> },
  { value: 'table', label: 'Check values', icon: <Table2 size={16} /> },
] as const

function truncateBrandLabel(name: string): string {
  const trimmed = name.trim()
  if (trimmed.length <= MAX_END_LABEL_CHARS) return trimmed
  return `${trimmed.slice(0, MAX_END_LABEL_CHARS - 1).trimEnd()}…`
}

/** The line of one brand, as short as a word, so a list of names says which line is whose. */
function LineSample({ stroke, dash }: { stroke: string; dash?: string }) {
  return (
    <svg width={28} height={8} viewBox="0 0 28 8" aria-hidden="true" className="shrink-0">
      <line x1={2} x2={26} y1={4} y2={4} stroke={stroke} strokeWidth={2.5} strokeLinecap="round" strokeDasharray={dash} />
    </svg>
  )
}

function buildPolylinePath(points: readonly { x: number; y: number }[]): string {
  return points
    .map((pt, index) => `${index === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
    .join(' ')
}

function extractMetricPoint(
  point: TrendPoint,
  domain: string,
  metric: CompetitorTrendMetric,
): { value: number | null; countText: string } {
  const entry = point.brands.find(b => b.domain === domain)
  if (metric === 'share') {
    if (point.mentionCredits <= 0 || !entry || entry.shareOfVoice === null) {
      return {
        value: null,
        countText: point.mentionCredits <= 0 ? 'No brand named' : 'Not measured',
      }
    }
    return {
      value: entry.shareOfVoice,
      countText: `${entry.mentionCount.toLocaleString('en-US')} of ${point.mentionCredits.toLocaleString('en-US')}`,
    }
  }
  if (metric === 'mentioned') {
    if (point.answeredResults <= 0 || !entry) {
      return { value: null, countText: 'Not measured' }
    }
    return {
      value: (entry.mentionCount / point.answeredResults) * 100,
      countText: `${entry.mentionCount.toLocaleString('en-US')} of ${point.answeredResults.toLocaleString('en-US')}`,
    }
  }
  const citedBase = citedRateBase(point)
  if (citedBase <= 0 || !entry) {
    return { value: null, countText: 'Not measured' }
  }
  return {
    value: (entry.citationCount / citedBase) * 100,
    countText: `${entry.citationCount.toLocaleString('en-US')} of ${citedBase.toLocaleString('en-US')}`,
  }
}

interface MergedCheck {
  point: TrendPoint
  time: number
  dayLabel: string
  extraChecks: TrendPoint[]
  comparableToPrevious: boolean
}

function mergeDailyChecks(points: readonly TrendPoint[]): MergedCheck[] {
  return onePerDay(points).map(({ last, others }) => ({
    point: last,
    time: Date.parse(last.createdAt),
    dayLabel: formatSweepDay(last.createdAt),
    extraChecks: others,
    comparableToPrevious: last.comparableToPrevious && others.every(point => point.comparableToPrevious),
  }))
}

/** Legacy two-series picker view kept for embed AI Visibility (`CompetitorLandscape`). */
export function CompetitorPickerTrend({ trend, brands, scope }: CompetitorPickerTrendProps) {
  const [view, setView] = useState<'chart' | 'table'>('chart')
  const points = trend.points
  const series = brands.map(({ domain, color, label }, slot) => ({
    label,
    slot,
    color,
    points: points.map(point => ({
      time: Date.parse(point.createdAt),
      rate: point.brands.find(brand => brand.domain === domain)?.shareOfVoice ?? null,
      continuity: point.comparableToPrevious ? 'comparable' : 'break',
    })),
  }))
  const first = points[0]!
  const last = points[points.length - 1]!
  const label = `Share of voice over time, ${scope}, ${brands.map(brand => brand.label).join(', ')}`

  return (
    <div className="competitor-trend">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h3 className="text-heading-16 text-heading">Share of voice over time</h3>
          <p className="av-card-meta mt-1">
            {trend.truncated ? 'Last ' : ''}
            {points.length} checks · {formatSweepDay(first.createdAt)} to {formatSweepDay(last.createdAt)}
          </p>
        </div>
        <SegmentedRadioGroup label="Share history view" options={LEGACY_VIEWS} value={view} onChange={setView} />
      </div>
      {view === 'chart' ? (
        <ProjectTrendPlot series={series} unit={RatioUnits.percent} label={label} />
      ) : (
        <div className="competitor-values" tabIndex={0} role="region" aria-label="Check values">
          <table className="engine-comparison" aria-label={label}>
            <thead>
              <tr>
                <th scope="col">Check</th>
                {brands.map(brand => (
                  <th scope="col" key={brand.domain}>{brand.label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {points.map((point, index) => (
                <tr key={point.runId}>
                  <th scope="row">{formatSweepInstant(point.createdAt)}</th>
                  {series.map((line) => {
                    const share = line.points[index]!.rate
                    return (
                      <td key={line.slot}>
                        {share === null ? 'Not measured' : formatPercent(share, RatioUnits.percent)}
                      </td>
                    )
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {trend.truncated && (
        <p className="av-card-meta">
          History is limited to the latest 50 checks and 100 competitors. Shares include the full comparison set.
        </p>
      )}
      {points.some((point, index) => index > 0 && !point.comparableToPrevious) && (
        <p className="av-card-meta">
          Some checks can’t be compared with the one before. Hover a point to see which.
        </p>
      )}
    </div>
  )
}

/**
 * Canonry v8 crowd chart: draws your brand (`--you`) and every tracked competitor
 * (`--rival`) across checks with clean de-conflicted end-of-line labels, crosshair
 * tooltip, keyboard scrubbing, and a hidden accessible data table.
 */
export function CompetitorCrowdChart({
  trend,
  metric,
  project,
  competitors,
  focusedDomain = null,
  isOnlyCheck = false,
  notes = [],
  ariaLabel,
}: CompetitorCrowdChartProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(860)
  const [hoveredDomain, setHoveredDomain] = useState<string | null>(null)
  const [activeIndex, setActiveIndex] = useState<number | null>(null)

  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const updateWidth = () => {
      if (el.clientWidth > 0) setWidth(el.clientWidth)
    }
    updateWidth()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(updateWidth)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  const checks = useMemo(() => mergeDailyChecks(trend.points), [trend.points])

  const seriesList = useMemo(() => {
    const knownMeta = new Map<string, string>()
    knownMeta.set(project.domain, project.label)
    for (const rival of competitors) {
      knownMeta.set(rival.domain, rival.label)
    }
    // Include any brand seen in trend points (in case a domain wasn't in the list yet)
    for (const pt of checks) {
      for (const b of pt.point.brands) {
        if (!knownMeta.has(b.domain)) {
          knownMeta.set(b.domain, b.domain)
        }
      }
    }

    const buildSeries = (domain: string, label: string, isYou: boolean) => {
      const readings = checks.map(c => extractMetricPoint(c.point, domain, metric))
      let latestIndex = -1
      for (let i = readings.length - 1; i >= 0; i--) {
        if (readings[i]!.value !== null) {
          latestIndex = i
          break
        }
      }
      return {
        domain,
        label,
        isYou,
        readings,
        latestIndex,
        latestValue: latestIndex >= 0 ? readings[latestIndex]!.value : null,
      }
    }

    const youSeries = buildSeries(project.domain, project.label, true)
    const rivalSeries = [...knownMeta.entries()]
      .filter(([domain]) => domain !== project.domain)
      .map(([domain, label]) => buildSeries(domain, label, false))
      .filter(s => s.readings.some(r => r.value !== null))

    const top3Domains = [...rivalSeries]
      .filter(s => s.latestValue !== null)
      .sort((a, b) => (b.latestValue ?? -1) - (a.latestValue ?? -1) || a.label.localeCompare(b.label))
      .slice(0, RIVAL_DASHES.length)
      .map(s => s.domain)

    const activeFocus = hoveredDomain ?? focusedDomain
    // Blue counts mentions and teal counts citations, as on AI Visibility.
    const youStroke = metric === 'cited' ? 'var(--cited)' : 'var(--you)'
    const all = [youSeries, ...rivalSeries].map((s) => {
      const isFocused = !s.isYou && s.domain === activeFocus
      const place = top3Domains.indexOf(s.domain)
      const isTagged = s.isYou || isFocused || place >= 0
      return { ...s, isFocused, isTagged, stroke: s.isYou ? youStroke : 'var(--rival)', dash: RIVAL_DASHES[place] }
    })

    return { all, youSeries, rivalSeries, activeFocus }
  }, [checks, competitors, focusedDomain, hoveredDomain, metric, project.domain, project.label])

  const plottedChecks = useMemo(
    () => checks.filter((_, idx) => seriesList.all.some(s => s.readings[idx]!.value !== null)),
    [checks, seriesList.all],
  )

  const metricName = metric === 'share'
    ? 'Share of voice'
    : metric === 'mentioned'
      ? 'Mentioned'
      : 'Cited'
  const chartLabel = ariaLabel ?? `${metricName} at each check, by brand`

  if (plottedChecks.length < 2) {
    let emptyCopy = isOnlyCheck ? 'The trend starts with the next check' : 'One check in this period'
    if (checks.length === 0) emptyCopy = 'No checks in this period'
    // A check without this number is still a check.
    else if (plottedChecks.length === 0) emptyCopy = 'Not measured in this period'
    else if (checks.length > 1) emptyCopy = `Only one check in this period ${metric === 'share' ? 'named a brand' : 'was measured'}`
    return (
      <div ref={containerRef} className="mt-8">
        <p className="solo grid min-h-[280px] place-items-center text-center text-copy-15 text-secondary">
          {emptyCopy}
        </p>
        {trend.truncated ? (
          <p className="mt-2 text-copy-14 text-secondary">The latest 50 checks</p>
        ) : null}
      </div>
    )
  }

  const hasBreaks = checks.some((c, i) => i > 0 && !c.comparableToPrevious)
  const height = 348 + (hasBreaks ? 24 : 0)
  const sidePad = 7
  const topPad = 24
  const baselineY = height - (hasBreaks ? 62 : 38)

  const taggedSeries = seriesList.all.filter(s => s.isTagged && s.latestValue !== null)
  const maxLabelChars = taggedSeries.reduce((maxLen, s) => {
    const pctText = s.latestValue !== null ? formatPercent(s.latestValue, RatioUnits.percent) : ''
    const text = `${truncateBrandLabel(s.label)} ${pctText}`
    return Math.max(maxLen, text.length)
  }, 12)
  // Beside the lines the names would take half of a phone's chart, so there they stand below it.
  const isCompact = width < 560
  const rightGutter = isCompact ? 0 : Math.min(248, Math.max(150, maxLabelChars * 7.8 + 28))
  const plotRight = Math.max(160, width - rightGutter)

  const tStart = checks[0]!.time
  const tEnd = checks[checks.length - 1]!.time
  const tSpan = tEnd > tStart ? tEnd - tStart : 0

  const maxVal = Math.max(
    10,
    ...seriesList.all.flatMap(s => s.readings.map(r => r.value ?? 0)),
  )

  const levels = percentLevels(maxVal)
  const topLevel = levels.at(-1)!

  const plotLeft = SCALE_PX + sidePad
  const spanWidth = Math.max(1, plotRight - sidePad - plotLeft)
  const xAt = (fraction: number) => plotLeft + spanWidth * fraction
  const xOf = (index: number) => xAt(tSpan > 0
    ? (checks[index]!.time - tStart) / tSpan
    : checks.length > 1 ? index / (checks.length - 1) : 0.5)

  const yOf = (val: number) => baselineY - ((baselineY - topPad) * val) / topLevel

  const plottedSeries = seriesList.all.map((s) => {
    const coords = s.readings
      .map((r, i) => (r.value === null ? null : { index: i, x: xOf(i), y: yOf(r.value), value: r.value }))
      .filter((pt): pt is NonNullable<typeof pt> => pt !== null)
    return { ...s, coords }
  })

  // Painter's order: untagged -> other tagged -> focused -> you
  const renderOrder = [
    ...plottedSeries.filter(s => !s.isTagged),
    ...plottedSeries.filter(s => s.isTagged && !s.isYou && !s.isFocused),
    ...plottedSeries.filter(s => s.isFocused),
    ...plottedSeries.filter(s => s.isYou),
  ]

  // De-conflicted right-side end labels for tagged lines
  const endLabels = plottedSeries
    .filter(s => s.isTagged && s.coords.length > 0 && s.latestValue !== null)
    .map((s) => {
      const lastPt = s.coords[s.coords.length - 1]!
      const label = `${truncateBrandLabel(s.label)} ${formatPercent(s.latestValue!, RatioUnits.percent)}`
      return { series: s, y: lastPt.y, label }
    })
    .sort((a, b) => a.y - b.y)

  for (let i = 1; i < endLabels.length; i++) {
    endLabels[i]!.y = Math.max(endLabels[i]!.y, endLabels[i - 1]!.y + END_LABEL_MIN_GAP_PX)
  }
  const overflowBottom = endLabels.length > 0 ? endLabels[endLabels.length - 1]!.y - (baselineY - 6) : 0
  if (overflowBottom > 0) {
    for (const item of endLabels) {
      item.y = Math.max(topPad, item.y - overflowBottom)
    }
  }

  // Date & break label placement without horizontal overlap
  const anchorFor = (px: number, textWidth: number): { anchor: 'start' | 'middle' | 'end'; x: number; left: number } => {
    if (px - textWidth / 2 < SCALE_PX) return { anchor: 'start', x: SCALE_PX, left: SCALE_PX }
    if (px + textWidth / 2 > plotRight) return { anchor: 'end', x: plotRight, left: plotRight - textWidth }
    return { anchor: 'middle', x: px, left: px - textWidth / 2 }
  }
  const dateRanges: [number, number][] = []
  const fitsRange = (l: number, r: number, gap: number, list: [number, number][]) => {
    if (list.some(([a, b]) => l < b + gap && r > a - gap)) return false
    list.push([l, r])
    return true
  }
  const candidateDateIndices = [
    checks.length - 1,
    0,
    ...checks.map((_, i) => i).filter(i => i > 0 && !checks[i]!.comparableToPrevious),
    ...checks.map((_, i) => checks.length - 1 - i),
  ]
  const visibleDateIndices: number[] = []
  const seenDates = new Set<number>()
  for (const idx of candidateDateIndices) {
    if (seenDates.has(idx) || idx < 0 || idx >= checks.length) continue
    seenDates.add(idx)
    const labelText = checks[idx]!.dayLabel
    const textWidth = labelText.length * 7
    const { left } = anchorFor(xOf(idx), textWidth)
    if (fitsRange(left, left + textWidth, 10, dateRanges)) {
      visibleDateIndices.push(idx)
    }
  }
  const reasonRanges: [number, number][] = []
  const visibleReasonIndices = visibleDateIndices.filter((idx) => {
    if (idx === 0 || checks[idx]!.comparableToPrevious) return false
    const textWidth = notCompared(checks[idx]!.point).length * 7
    const { left } = anchorFor(xOf(idx), textWidth)
    return fitsRange(left, left + textWidth, 14, reasonRanges)
  })

  // Team notes inside chart time span
  const visibleNotes = Number.isFinite(tStart) && Number.isFinite(tEnd)
    ? filterNotesInRange(notes, { axisType: 'time', range: [tStart, tEnd] })
    : []
  const noteMarkers = visibleNotes
    .map((note) => {
      const ts = noteTimestamp(note.occurredOn)
      return ts === null || tSpan <= 0 ? null : { note, x: xAt((ts - tStart) / tSpan), ts }
    })
    .filter((entry): entry is NonNullable<typeof entry> => entry !== null)
  const noteWhyItems: WhyListItem[] = teamNotesToWhyItems(visibleNotes)

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const el = containerRef.current
    if (!el || checks.length === 0) return
    const rect = el.getBoundingClientRect()
    const px = event.clientX - rect.left
    if (px > plotRight + 8) {
      setActiveIndex(null)
      return
    }
    let best = 0
    let bestDist = Infinity
    for (let i = 0; i < checks.length; i++) {
      const dist = Math.abs(xOf(i) - px)
      if (dist < bestDist) {
        bestDist = dist
        best = i
      }
    }
    setActiveIndex(best)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (checks.length === 0) return
    const cur = activeIndex ?? checks.length - 1
    let next: number | null = null
    if (event.key === 'ArrowRight') next = Math.min(checks.length - 1, cur + 1)
    else if (event.key === 'ArrowLeft') next = Math.max(0, cur - 1)
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = checks.length - 1
    else if (event.key === 'Escape') {
      setActiveIndex(null)
      return
    }
    if (next === null) return
    event.preventDefault()
    setActiveIndex(next)
  }

  const activeCheck = activeIndex !== null ? checks[activeIndex] : undefined
  const activeX = activeIndex !== null ? xOf(activeIndex) : 0
  const activeRows = activeIndex !== null
    ? plottedSeries
        .map(s => ({
          domain: s.domain,
          label: s.label,
          isYou: s.isYou,
          stroke: s.stroke,
          dash: s.dash,
          reading: s.readings[activeIndex]!,
        }))
        .filter(item => item.reading.value !== null)
        .sort((a, b) => (b.reading.value ?? -1) - (a.reading.value ?? -1))
    : []

  const tooltipWhyItems: WhyListItem[] = []
  if (activeCheck && activeIndex !== null) {
    if (activeIndex > 0 && !activeCheck.comparableToPrevious) {
      tooltipWhyItems.push({
        key: 'continuity',
        label: activeCheck.dayLabel,
        detail: activeCheck.point.mentionCredits === 0
          ? 'No brand named, so not compared with the check before' : 'Not compared with the check before',
      })
    }
    if (activeCheck.extraChecks.length > 0) {
      tooltipWhyItems.push({
        key: 'same-day',
        label: 'Earlier',
        detail: `${activeCheck.extraChecks.length} other ${activeCheck.extraChecks.length === 1 ? 'check' : 'checks'} on this day`,
      })
    }
    const prevTime = activeIndex > 0 ? checks[activeIndex - 1]!.time : -Infinity
    for (const marker of noteMarkers) {
      if (marker.ts > prevTime && marker.ts <= activeCheck.time) {
        tooltipWhyItems.push({
          key: marker.note.id,
          label: formatChartDateLabel(marker.note.occurredOn),
          detail: formatNoteHoverTitle(marker.note),
        })
      }
    }
  }

  const showTooltipRight = activeX < plotRight * 0.55

  return (
    <div className="mt-8">
      <div
        ref={containerRef}
        tabIndex={0}
        role="img"
        aria-label={chartLabel}
        onPointerMove={handlePointerMove}
        onPointerLeave={() => {
          setActiveIndex(null)
          setHoveredDomain(null)
        }}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setActiveIndex(null)
          }
        }}
        onKeyDown={handleKeyDown}
        className="relative touch-pan-y select-none rounded-lg focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-(--you)"
      >
        <svg
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          aria-hidden="true"
          className="block w-full overflow-visible"
        >
          {levels.map(level => (
            <g key={level}>
              <line
                x1={SCALE_PX}
                x2={plotRight}
                y1={yOf(level)}
                y2={yOf(level)}
                stroke={level === 0 ? 'var(--line-control)' : CHART_GRID_STROKE}
                strokeDasharray={level === 0 ? undefined : '3 4'}
              />
              <text x={0} y={yOf(level) + 4.5} {...CHART_AXIS_TICK}>{level}%</text>
            </g>
          ))}

          {noteMarkers.map(({ note, x }) => (
            <g key={note.id} className="cursor-help">
              <title>{formatNoteHoverTitle(note)}</title>
              <line
                x1={x}
                x2={x}
                y1={topPad}
                y2={baselineY}
                stroke="var(--ds-gray-900)"
                strokeWidth={1}
                strokeDasharray="2 4"
                strokeOpacity={0.8}
              />
            </g>
          ))}

          {renderOrder.map((series) => {
            if (series.coords.length === 0) return null
            const strokeWidth = series.isYou || series.isFocused ? 2.5 : series.isTagged ? 2 : 1.5
            const hasFocus = Boolean(seriesList.activeFocus)
            const opacity = series.isYou || series.isFocused
              ? 1
              : !series.isTagged
                ? hasFocus ? 0.2 : 0.35
                : hasFocus ? 0.5 : 1

            const dotCoords = series.isYou || series.isFocused
              ? series.coords
              : series.isTagged
                ? [series.coords[series.coords.length - 1]!]
                : []

            return (
              <g
                key={series.domain}
                opacity={opacity}
                onPointerEnter={() => {
                  if (!series.isYou) setHoveredDomain(series.domain)
                }}
                onPointerLeave={() => {
                  if (!series.isYou) setHoveredDomain(null)
                }}
                className={series.isYou ? undefined : 'cursor-pointer transition-opacity duration-150'}
              >
                <path
                  d={buildPolylinePath(series.coords)}
                  fill="none"
                  stroke={series.stroke}
                  strokeWidth={strokeWidth}
                  strokeDasharray={series.dash}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
                {!series.isYou && (
                  <path
                    d={buildPolylinePath(series.coords)}
                    fill="none"
                    stroke="transparent"
                    strokeWidth={12}
                  />
                )}
                {dotCoords.map((pt, idx) => {
                  const isNewest = idx === dotCoords.length - 1
                  const r = series.isYou && isNewest ? 5.5 : series.isYou ? 4 : 3.5
                  return (
                    <circle
                      key={pt.index}
                      cx={pt.x}
                      cy={pt.y}
                      r={r}
                      fill={series.stroke}
                      stroke="var(--ds-background-100)"
                      strokeWidth={2}
                    />
                  )
                })}
              </g>
            )
          })}

          {isCompact ? null : endLabels.map(({ series, y, label }) => {
            const fill = series.isYou || series.isFocused ? 'var(--ds-gray-1000)' : 'var(--ds-gray-900)'
            const fontWeight = series.isYou || series.isFocused ? 600 : 500
            const fontSize = series.isYou ? 15 : 14
            const opacity = series.isYou || series.isFocused || !seriesList.activeFocus ? 1 : 0.7
            return (
              <text
                key={series.domain}
                x={plotRight + 14}
                y={y + 5}
                fill={fill}
                fontSize={fontSize}
                fontWeight={fontWeight}
                opacity={opacity}
                onPointerEnter={() => {
                  if (!series.isYou) setHoveredDomain(series.domain)
                }}
                onPointerLeave={() => {
                  if (!series.isYou) setHoveredDomain(null)
                }}
                className={series.isYou ? undefined : 'cursor-pointer'}
              >
                <title>{series.label}</title>
                {label}
              </text>
            )
          })}

          {visibleDateIndices.map((idx) => {
            const text = checks[idx]!.dayLabel
            const { anchor, x } = anchorFor(xOf(idx), text.length * 7)
            return (
              <text
                key={`day-${checks[idx]!.point.runId}`}
                x={x}
                y={baselineY + 26}
                textAnchor={anchor}
                fill="var(--ds-gray-900)"
                fontSize={13}
              >
                {text}
              </text>
            )
          })}

          {visibleReasonIndices.map((idx) => {
            const text = notCompared(checks[idx]!.point)
            const { anchor, x } = anchorFor(xOf(idx), text.length * 7)
            return (
              <text
                key={`why-${checks[idx]!.point.runId}`}
                x={x}
                y={baselineY + 48}
                textAnchor={anchor}
                fill="var(--ds-gray-1000)"
                fontSize={13}
              >
                {text}
              </text>
            )
          })}

          {activeIndex !== null && (
            <g>
              <line
                x1={activeX}
                x2={activeX}
                y1={topPad - 12}
                y2={baselineY}
                stroke="var(--ds-gray-900)"
                strokeOpacity={0.6}
                strokeWidth={1}
              />
              {plottedSeries
                .filter(s => s.isTagged)
                .map((s) => {
                  const reading = s.readings[activeIndex]!
                  if (reading.value === null) return null
                  return (
                    <circle
                      key={`cross-${s.domain}`}
                      cx={activeX}
                      cy={yOf(reading.value)}
                      r={5}
                      fill={s.stroke}
                      stroke="var(--ds-background-100)"
                      strokeWidth={2}
                    />
                  )
                })}
            </g>
          )}
        </svg>

        {activeCheck && activeRows.length > 0 && (
          <div
            className={cn(v8TooltipClassName, 'absolute top-2 z-20')}
            style={showTooltipRight ? { left: Math.min(width - 240, activeX + 16) } : { right: Math.max(8, width - activeX + 16) }}
          >
            <p className="mb-2 font-semibold text-primary">
              {formatSweepInstant(activeCheck.point.createdAt)}
            </p>
            <ul className="space-y-1">
              {activeRows.map(row => (
                <li
                  key={row.domain}
                  className={cn(
                    'flex items-center justify-between gap-6 whitespace-nowrap',
                    row.isYou ? 'font-medium text-primary' : 'text-secondary',
                  )}
                >
                  <span className="flex min-w-0 items-center gap-2">
                    <LineSample stroke={row.stroke} dash={row.dash} />
                    <span data-quote="" className="max-w-[180px] truncate">{row.label}</span>
                  </span>
                  <span className="tabular-nums">
                    {formatPercent(row.reading.value!, RatioUnits.percent)} · {row.reading.countText}
                  </span>
                </li>
              ))}
            </ul>
            {tooltipWhyItems.length > 0 ? (
              <div className="mt-2.5 border-t border-(--line-row) pt-2">
                <WhyList items={tooltipWhyItems} />
              </div>
            ) : null}
          </div>
        )}
      </div>

      {isCompact ? (
        <ul aria-label="Latest check" className="mt-4 mb-6 space-y-2.5">
          {[...taggedSeries].sort((a, b) => b.latestValue! - a.latestValue!).map(s => (
            <li key={s.domain} className={cn('flex items-center gap-3 text-copy-14', s.isYou ? 'font-semibold text-primary' : 'text-secondary')}>
              <LineSample stroke={s.stroke} dash={s.dash} />
              <span data-quote="" className="min-w-0 flex-1 truncate">{s.label}</span>
              <span className="tabular-nums">{formatPercent(s.latestValue!, RatioUnits.percent)}</span>
            </li>
          ))}
        </ul>
      ) : null}

      {noteWhyItems.length > 0 ? (
        <WhyList items={noteWhyItems} className="mt-3" ariaLabel="Team notes in this period" />
      ) : null}

      {trend.truncated ? (
        <p className="mt-2 text-copy-14 text-secondary">The latest 50 checks</p>
      ) : null}

      <div className="sr-only">
        <table>
          <caption>{chartLabel}</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              {seriesList.all.map(s => (
                <th scope="col" key={s.domain}>{s.label}</th>
              ))}
              <th scope="col">What changed</th>
            </tr>
          </thead>
          <tbody>
            {checks.map((c, idx) => (
              <tr key={c.point.runId}>
                <th scope="row">{c.dayLabel}</th>
                {seriesList.all.map((s) => {
                  const reading = s.readings[idx]!
                  return (
                    <td key={s.domain}>
                      {reading.value === null
                        ? 'Not measured'
                        : `${formatPercent(reading.value, RatioUnits.percent)}, ${reading.countText}`}
                    </td>
                  )
                })}
                <td>{idx > 0 && !c.comparableToPrevious ? notCompared(c.point) : ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

export function CompetitorTrend(props: CompetitorTrendProps) {
  if ('brands' in props) {
    return <CompetitorPickerTrend {...props} />
  }
  return <CompetitorCrowdChart {...props} />
}
