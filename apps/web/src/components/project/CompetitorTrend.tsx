import {
  formatPercent,
  formatZonedInstant,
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
  filterNotesInRange,
  formatNoteHoverTitle,
  noteTimestampEastern,
  ProjectTrendPlot,
  teamNotesToWhyItems,
  truncateNoteText,
  v8TooltipClassName,
  WhyList,
  type ChartTeamNote,
  type WhyListItem,
} from '../shared/ChartPrimitives.js'
import { SegmentedRadioGroup } from '../shared/SegmentedRadioGroup.js'
import { formatSweepDay, formatSweepInstant } from '../../lib/format-helpers.js'
import { cn } from '../../lib/utils.js'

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
  periodPreset?: '30d' | '90d' | null
  notes?: readonly ChartTeamNote[]
  ariaLabel?: string
}

export interface CompetitorPickerTrendProps {
  trend: History
  brands: LegacyBrand[]
  scope: string
}

export type CompetitorTrendProps = CompetitorCrowdChartProps | CompetitorPickerTrendProps

const EASTERN_TIME_ZONE = 'America/New_York'
const MAX_END_LABEL_CHARS = 22
const END_LABEL_MIN_GAP_PX = 18

const LEGACY_VIEWS = [
  { value: 'chart', label: 'Line chart', icon: <ChartLine size={16} /> },
  { value: 'table', label: 'Check values', icon: <Table2 size={16} /> },
] as const

function easternDayKey(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso.slice(0, 10)
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: EASTERN_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date)
}

function easternShortDay(iso: string, now: Date = new Date()): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const yearFmt = new Intl.DateTimeFormat('en-US', { timeZone: EASTERN_TIME_ZONE, year: 'numeric' })
  const sameYear = yearFmt.format(date) === yearFmt.format(now)
  return new Intl.DateTimeFormat('en-US', {
    timeZone: EASTERN_TIME_ZONE,
    month: 'short',
    day: 'numeric',
    ...(sameYear ? {} : { year: 'numeric' }),
  }).format(date)
}

function truncateBrandLabel(name: string): string {
  const trimmed = name.trim()
  if (trimmed.length <= MAX_END_LABEL_CHARS) return trimmed
  return `${trimmed.slice(0, MAX_END_LABEL_CHARS - 1).trimEnd()}…`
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
  if (point.sourceResults <= 0 || !entry) {
    return { value: null, countText: 'Not measured' }
  }
  return {
    value: (entry.citationCount / point.sourceResults) * 100,
    countText: `${entry.citationCount.toLocaleString('en-US')} of ${point.sourceResults.toLocaleString('en-US')}`,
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
  const groups: TrendPoint[][] = []
  let currentKey = ''
  for (const point of points) {
    const key = easternDayKey(point.createdAt)
    if (groups.length === 0 || key !== currentKey) {
      groups.push([point])
      currentKey = key
    } else {
      groups[groups.length - 1]!.push(point)
    }
  }
  return groups.map((group) => {
    const latest = group[group.length - 1]!
    const extraChecks = group.slice(0, -1)
    const comparableToPrevious = group.every(p => p.comparableToPrevious)
    return {
      point: latest,
      time: Date.parse(latest.createdAt),
      dayLabel: easternShortDay(latest.createdAt),
      extraChecks,
      comparableToPrevious,
    }
  })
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
  periodPreset = '90d',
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

    const top3Domains = new Set(
      [...rivalSeries]
        .filter(s => s.latestValue !== null)
        .sort((a, b) => (b.latestValue ?? -1) - (a.latestValue ?? -1) || a.label.localeCompare(b.label))
        .slice(0, 3)
        .map(s => s.domain),
    )

    const activeFocus = hoveredDomain ?? focusedDomain
    const all = [youSeries, ...rivalSeries].map((s) => {
      const isFocused = !s.isYou && s.domain === activeFocus
      const isTagged = s.isYou || isFocused || top3Domains.has(s.domain)
      return { ...s, isFocused, isTagged }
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
    const emptyCopy = plottedChecks.length === 0
      ? 'No checks in this period'
      : periodPreset === '90d'
        ? 'The trend starts with the next check'
        : 'One check in this period'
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
  const isCompact = width < 560
  const rightGutter = isCompact
    ? Math.min(168, Math.max(120, maxLabelChars * 7.2 + 22))
    : Math.min(248, Math.max(150, maxLabelChars * 7.8 + 28))
  const plotRight = Math.max(160, width - rightGutter)

  const tStart = checks[0]!.time
  const tEnd = checks[checks.length - 1]!.time
  const tSpan = tEnd > tStart ? tEnd - tStart : 0

  const maxVal = Math.max(
    10,
    ...seriesList.all.flatMap(s => s.readings.map(r => r.value ?? 0)),
  )

  const xOf = (index: number) => {
    const spanWidth = Math.max(1, plotRight - 2 * sidePad)
    if (tSpan > 0) return sidePad + spanWidth * ((checks[index]!.time - tStart) / tSpan)
    return sidePad + spanWidth * (checks.length > 1 ? index / (checks.length - 1) : 0.5)
  }

  const yOf = (val: number) => baselineY - ((baselineY - topPad) * val) / maxVal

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
    if (px - textWidth / 2 < 0) return { anchor: 'start', x: 0, left: 0 }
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
    const text = 'Setup changed'
    const textWidth = text.length * 7
    const { left } = anchorFor(xOf(idx), textWidth)
    return fitsRange(left, left + textWidth, 14, reasonRanges)
  })

  // Team notes inside chart time span
  const visibleNotes = Number.isFinite(tStart) && Number.isFinite(tEnd)
    ? filterNotesInRange(notes, { axisType: 'time', range: [tStart, tEnd] })
    : []
  const noteMarkers = visibleNotes
    .map((note) => {
      const ts = noteTimestampEastern(note.occurredOn)
      if (ts === null || tSpan <= 0) return null
      const spanWidth = Math.max(1, plotRight - 2 * sidePad)
      const x = sidePad + spanWidth * ((ts - tStart) / tSpan)
      return { note, x, ts }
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
        detail: 'Setup changed, so not compared with check before',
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
          label: easternShortDay(marker.note.occurredOn),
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
          <line x1={0} x2={plotRight} y1={baselineY} y2={baselineY} stroke="var(--line-control)" />

          {!isCompact && noteMarkers.map(({ note, x }) => (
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
              <text
                x={Math.min(plotRight - 4, x + 6)}
                y={topPad + 10}
                fill="var(--ds-gray-900)"
                fontSize={12}
                fontWeight={500}
              >
                {truncateNoteText(note.body, 26)}
              </text>
            </g>
          ))}

          {renderOrder.map((series) => {
            if (series.coords.length === 0) return null
            const stroke = series.isYou ? 'var(--you)' : 'var(--rival)'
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
                  stroke={stroke}
                  strokeWidth={strokeWidth}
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
                      fill={stroke}
                      stroke="var(--ds-background-100)"
                      strokeWidth={2}
                    />
                  )
                })}
              </g>
            )
          })}

          {endLabels.map(({ series, y, label }) => {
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
            const text = 'Setup changed'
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
                      fill={s.isYou ? 'var(--you)' : 'var(--rival)'}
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
              {formatZonedInstant(activeCheck.point.createdAt, EASTERN_TIME_ZONE)}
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
                  <span data-quote="" className="max-w-[180px] truncate">
                    {row.label}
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

      {isCompact && noteWhyItems.length > 0 ? (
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
                <td>{idx > 0 && !c.comparableToPrevious ? 'Setup changed' : ''}</td>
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
