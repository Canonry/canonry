import { Fragment, useEffect, useId, useMemo, useState, type MouseEvent } from 'react'
import { AlertTriangle, ArrowDownRight, ArrowUpDown, ArrowUpRight, ChevronRight, Plus } from 'lucide-react'
import { Link, useLocation, useNavigate } from '@tanstack/react-router'
import { useQueries, useQuery } from '@tanstack/react-query'
import { getApiV1ProjectsByNameVisibilityReport } from '@canonry/canonry-api-client'
import {
  getApiV1ProjectsByNameGaOverviewOptions,
  getApiV1ProjectsByNameGoogleGscPerformanceDailyOptions,
  getApiV1ProjectsByNameVisibilityReportQueryKey,
  getApiV1StatusOptions,
} from '@canonry/canonry-api-client/react-query'
import {
  calendarDateRange,
  formatCalendarDay,
  formatNumber,
  formatPercent,
  formatPointDelta,
  IntegrationStates,
  isRealChange,
  isRealDailyChange,
  onePerDay,
  QueryClasses,
  RatioUnits,
  shiftIsoCalendarDate,
  StatusIntegrations,
  windowCutoff,
  type GaOverviewResponse,
  type GscPerformanceDailyDto,
  type IntegrationStatusRow,
  type QueryClass,
  type VisibilityReportPopulation,
  type VisibilityReportPopulationClass,
  type VisibilityReportRate,
  type VisibilityReportTrendPoint,
} from '@canonry/canonry-contracts'

import { excludedAnswersLabel, formatSweepDay, formatSweepInstant, type ExcludedAnswerCounts } from '../lib/format-helpers.js'
import { shouldNavigateFromRowClick } from '../lib/row-navigation.js'
import { cn } from '../lib/utils.js'
import { Button } from '../components/ui/button.js'
import { EmptyState } from '../components/shared/EmptyState.js'
import { FailedReads } from '../components/shared/FailedReads.js'
import { ActionMenu } from '../components/shared/ActionMenu.js'
import { ConnectionsLink } from '../components/shared/ConnectionsLink.js'
import { DataTableSearch } from '../components/shared/DataTableControls.js'
import { SegmentedRadioGroup } from '../components/shared/SegmentedRadioGroup.js'
import { SortableHeader, type SortDir } from '../components/shared/SortableHeader.js'
import { SentimentOverviewMetric, showsFavorableShare, showsSentimentOverview } from '../components/shared/SentimentOverviewMetric.js'
import { StoppedUpdates } from '../components/shared/StoppedUpdates.js'
import { apiErrorDetails, heyClient, isEmbed, isPublicDemo } from '../api.js'
import { sourceUpdates, type SourceUpdates } from '../lib/source-updates.js'
import { useDashboardOverview as useDashboard } from '../queries/use-dashboard-overview.js'
import { useAccount } from '../contexts/account-context.js'
import { useInitialDashboard } from '../contexts/dashboard-context.js'
import type { PortfolioProjectVm } from '../view-models.js'

const OVERVIEW_PREFS_KEY = 'canonry:overview'

const VIEW_VALUES = ['charts', 'table'] as const
type OverviewView = typeof VIEW_VALUES[number]

const METRIC_VALUES = ['mentioned', 'cited', 'visits', 'impressions'] as const
type OverviewMetric = typeof METRIC_VALUES[number]

/** The server refuses a client embed the visits and the impressions. */
const metricsHere = (): readonly OverviewMetric[] => isEmbed() ? ['mentioned', 'cited'] : METRIC_VALUES

const METRIC_LABELS: Record<OverviewMetric, string> = { mentioned: 'Mentioned', cited: 'Cited', visits: 'Visits', impressions: 'Impressions' }

/** The table's columns that hold a number, each one a metric of the cards. */
const OVERVIEW_COLUMNS: readonly { metric: OverviewMetric; label: string }[] = [
  { metric: 'mentioned', label: 'Mentioned' },
  { metric: 'cited', label: 'Cited' },
  { metric: 'visits', label: 'Visits, 30 days' },
  { metric: 'impressions', label: 'Impressions, 30 days' },
]

const QUERY_CLASS_VALUES = [QueryClasses['non-brand'], QueryClasses.branded] as const
type OverviewQueryClass = typeof QUERY_CLASS_VALUES[number]

const ORDER_VALUES = ['biggest-drop', 'biggest-gain', 'lowest', 'highest', 'name'] as const
type OverviewOrder = typeof ORDER_VALUES[number]

const ORDER_LABELS: Record<OverviewOrder, string> = {
  'biggest-drop': 'Biggest drop first',
  'biggest-gain': 'Biggest gain first',
  lowest: 'Lowest first',
  highest: 'Highest first',
  name: 'A to Z',
}

interface OverviewPrefs {
  view: OverviewView
  metric: OverviewMetric
  queryClass: OverviewQueryClass
  order: OverviewOrder
}

const DEFAULT_PREFS: OverviewPrefs = {
  view: 'charts',
  metric: 'mentioned',
  queryClass: QueryClasses['non-brand'],
  order: 'biggest-drop',
}

function pickAllowed<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? (value as T) : fallback
}

function urlOverviewViewOverride(searchStr: string): OverviewView | null {
  try {
    const raw = new URLSearchParams(searchStr).get('overviewView')
    return raw === 'table' ? 'table' : null
  } catch {
    return null
  }
}

function readStoredPrefs(searchStr: string): OverviewPrefs {
  let stored: Partial<Record<keyof OverviewPrefs, unknown>> = {}
  try {
    const raw = typeof window !== 'undefined' ? window.localStorage.getItem(OVERVIEW_PREFS_KEY) : null
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        stored = parsed as Record<string, unknown>
      }
    }
  } catch {
    // Ignore unreadable or malformed localStorage values.
  }
  const viewOverride = urlOverviewViewOverride(searchStr)
  return {
    view: viewOverride ?? pickAllowed(stored.view, VIEW_VALUES, DEFAULT_PREFS.view),
    metric: pickAllowed(stored.metric, metricsHere(), DEFAULT_PREFS.metric),
    queryClass: pickAllowed(stored.queryClass, QUERY_CLASS_VALUES, DEFAULT_PREFS.queryClass),
    order: pickAllowed(stored.order, ORDER_VALUES, DEFAULT_PREFS.order),
  }
}

function writeStoredPrefs(prefs: OverviewPrefs): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(OVERVIEW_PREFS_KEY, JSON.stringify(prefs))
    }
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

type SignalField = 'mentionCoverage' | 'citationCoverage'

function signalFieldOf(metric: 'mentioned' | 'cited'): SignalField {
  return metric === 'cited' ? 'citationCoverage' : 'mentionCoverage'
}

interface SparkPoint {
  time: number
  value: number
}

const SPARK_WIDTH = 324

/**
 * Lightweight inline SVG sparkline for Overview cards. Kept free of Recharts
 * so the initial Overview chunk stays under the 1 MiB startup budget.
 */
/** Reads one project's numbers again. It keeps its click from the card around it, which is a link. */
function RetryButton({ label, onRetry }: { label: string; onRetry: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      className="link inline-flex items-center rounded-sm text-copy-14 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
      onClick={(event: MouseEvent<HTMLButtonElement>) => {
        event.preventDefault()
        event.stopPropagation()
        onRetry()
      }}
    >
      Retry
    </button>
  )
}

/** Two or more days as a line over a fill, from zero to their own highest. */
function SparkArea({ points, height, color, top, bottom }: {
  points: readonly SparkPoint[]
  height: number
  color: string
  top: number
  bottom: number
}) {
  const gradId = useId()
  const maxVal = Math.max(...points.map(point => point.value))
  const tMin = points[0]!.time
  const tMax = points[points.length - 1]!.time
  const tSpan = tMax > tMin ? tMax - tMin : 0
  const plotHeight = height - top - bottom

  const coords = points.map((point, index) => {
    const x = tSpan > 0
      ? ((point.time - tMin) / tSpan) * SPARK_WIDTH
      : (index / (points.length - 1)) * SPARK_WIDTH
    const y = maxVal > 0
      ? height - bottom - plotHeight * (point.value / maxVal)
      : height - bottom
    return { x, y }
  })

  const linePath = coords
    .map((coord, index) => `${index === 0 ? 'M' : 'L'} ${coord.x.toFixed(2)},${coord.y.toFixed(2)}`)
    .join(' ')
  const first = coords[0]!
  const last = coords[coords.length - 1]!
  const areaPath = `${linePath} L ${last.x.toFixed(2)},${height} L ${first.x.toFixed(2)},${height} Z`

  return (
    <svg
      viewBox={`0 0 ${SPARK_WIDTH} ${height}`}
      preserveAspectRatio="none"
      className="block w-full"
      style={{ height }}
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={color} stopOpacity={0.24} />
          <stop offset="100%" stopColor={color} stopOpacity={0} />
        </linearGradient>
      </defs>
      <path d={areaPath} fill={`url(#${gradId})`} />
      <path
        d={linePath}
        fill="none"
        stroke={color}
        strokeWidth={2}
        strokeLinejoin="round"
        strokeLinecap="round"
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  )
}

function OverviewSparkline({
  points,
  height,
  color,
  isPending,
  isError,
  retryLabel,
  onRetry,
}: {
  points: readonly SparkPoint[]
  height: number
  color: string
  isPending?: boolean
  isError: boolean
  retryLabel: string
  onRetry: () => void
}) {
  if (isError) {
    return (
      <div className="flex items-center px-6" style={{ height }}>
        <RetryButton label={retryLabel} onRetry={onRetry} />
      </div>
    )
  }

  if (isPending && points.length === 0) {
    return (
      <div className="flex items-end px-6 pb-3" style={{ height }} aria-busy="true">
        <div className="h-6 w-full animate-pulse rounded bg-(--picked)" />
      </div>
    )
  }

  if (points.length === 0) {
    return <div style={{ height }} aria-hidden="true" />
  }

  if (points.length === 1) {
    const yLine = Math.max(12, Math.min(height - 12, height - 36))
    return (
      <svg className="block w-full" height={height} aria-hidden="true">
        <line
          x1="0"
          x2="100%"
          y1={yLine}
          y2={yLine}
          stroke="var(--line-control)"
          strokeWidth={2}
          strokeDasharray="2 6"
          strokeLinecap="round"
        />
        <circle cx={24} cy={yLine} r={4} fill={color} />
      </svg>
    )
  }

  return <SparkArea points={points} height={height} color={color} top={12} bottom={10} />
}

interface ResolvedRate {
  rate: number | null
  numerator: number | null
  denominator: number | null
  excluded?: ExcludedAnswerCounts
  classLabel: string
  queryClass: VisibilityReportPopulationClass
}

interface SignalDelta {
  direction: 'up' | 'down' | 'none'
  deltaFraction: number
  real: boolean
  title: string
  previousDate?: string
  unavailableText?: string
  unavailableTitle?: string
}

interface OtherRealMove {
  queryClass: QueryClass
  signal: 'mentioned' | 'cited'
  /** Where this class and signal stand now, so a drop never reads as a change of the number beside it. */
  rate: ResolvedRate
  deltaFraction: number
  title: string
}

interface VisitsVm {
  /** The read answered, so Google Analytics is connected. */
  connected: boolean
  isPending: boolean
  /** The read failed for another reason than a missing connection. */
  failed: boolean
  retry: () => void
  sessions: number | null
  previousSessions: number | null
  changePct: number | null
  updates: SourceUpdates
  syncedAt: string | null
  dailyPoints: SparkPoint[]
}

type ImpressionsState = 'loading' | 'not-connected' | 'failed' | 'not-synced' | 'no-data' | 'shown'

interface AiImpressionsVm {
  total: number
  change: CountChange | null
  dailyPoints: SparkPoint[]
  /** Their last day, when the impressions themselves go on for longer than Google may take to publish one. */
  endedAt: string | null
}

/** How often Google showed a project's site, from Search Console. It never stands in for visits. */
type ImpressionsVm = {
  retry: () => void
  clicks: number
  change: CountChange | null
  clicksChange: CountChange | null
  /** The last day with a search is longer ago than Google takes to publish one. */
  quiet: boolean
  updates: SourceUpdates
  syncedAt: string | null
  dailyPoints: SparkPoint[]
  /** The part of the impressions in Google's AI features. Null where no sync has read them. */
  ai: AiImpressionsVm | null
} & (
  | { state: Exclude<ImpressionsState, 'shown'>; total: null; through: null }
  /** `through` is the last of the 30 days: the last one with a search. */
  | { state: 'shown'; total: number; through: string }
)

interface ProjectRowVm {
  item: PortfolioProjectVm
  index: number
  name: string
  displayName: string
  domain: string
  hasBrandAlias: boolean
  isMeasured: boolean
  latestCheckAt: string | null
  reportPending: boolean
  reportError: boolean
  retryReport: () => void
  selectedMention: ResolvedRate
  selectedCitation: ResolvedRate
  selectedMentionDelta: SignalDelta | null
  selectedCitationDelta: SignalDelta | null
  otherRealDrop: OtherRealMove | null
  biggestRealDrop: number | null
  biggestRealGain: number | null
  anyNegativeMove: number | null
  anyPositiveMove: number | null
  trendPoints: Record<'mentioned' | 'cited', SparkPoint[]>
  visits: VisitsVm
  impressions: ImpressionsVm
}

const CLASS_WORD: Record<VisibilityReportPopulationClass, string> = {
  [QueryClasses['non-brand']]: 'non-brand',
  [QueryClasses.branded]: 'branded',
  unknown: 'all',
}

const CLASS_TITLE_WORD: Record<QueryClass, string> = {
  [QueryClasses['non-brand']]: 'Non-brand',
  [QueryClasses.branded]: 'Branded',
}

/** Cards and cells round a move to whole points. The exact counts are in its title. */
function formatPointsLabel(deltaFraction: number): string {
  const points = Math.round(Math.abs(deltaFraction) * 100)
  return points === 0 ? '<1 pt' : points === 1 ? '1 pt' : `${points} pts`
}

function buildRateTitle(rate: ResolvedRate, signal: 'mentioned' | 'cited'): string {
  const parts: string[] = []
  if (rate.numerator !== null && rate.denominator !== null && rate.denominator > 0) {
    const classPart = rate.classLabel === 'all' ? '' : ` ${rate.classLabel}`
    parts.push(`${rate.numerator} of ${rate.denominator}${classPart} answers`)
  }
  if (rate.excluded) {
    const excluded = excludedAnswersLabel(rate.excluded, signal)
    if (excluded) parts.push(excluded)
  }
  return parts.join(' · ')
}

interface MeasuredChange {
  previous: { numerator: number; denominator: number }
  current: { numerator: number; denominator: number }
  delta: number
  previousAt: string
  real: boolean
  /** Only part of the check shown is compared: the answers the check before has too. */
  partly: boolean
}

/**
 * One signal's change since the check before. The server counts a Simple project's on the answers both
 * checks have, as that project's own page does, so an added query never hides it or moves it. Where it
 * does not (Advanced projects), the two checks compare as a whole.
 */
function measuredChange(pop: VisibilityReportPopulation | undefined, signal: SignalField): MeasuredChange | null {
  const between = (previous: MeasuredChange['previous'], current: MeasuredChange['current'], previousAt: string): MeasuredChange => ({
    previous,
    current,
    delta: current.numerator / current.denominator - previous.numerator / previous.denominator,
    previousAt,
    real: isRealChange(previous, current, true),
    partly: current.denominator < (pop?.summary[signal].denominator ?? 0),
  })
  const matched = pop?.matchedChange
  if (matched) {
    const counts = matched.state === 'available' && matched.sameModels ? matched[signal] : null
    return matched.state === 'available' && counts ? between(
      { numerator: counts.previous, denominator: counts.total },
      { numerator: counts.current, denominator: counts.total },
      matched.previousRun.createdAt,
    ) : null
  }
  const comparison = pop?.comparison
  const change = comparison?.state === 'available' ? comparison[signal] : undefined
  if (!pop || comparison?.state !== 'available' || change?.state !== 'available') return null
  const { numerator, denominator } = pop.summary[signal]
  const previous = change.previous
  if (numerator === null || !denominator || previous.numerator === null || !previous.denominator) return null
  return between(
    { numerator: previous.numerator, denominator: previous.denominator },
    { numerator, denominator },
    comparison.previousRun.createdAt,
  )
}

/** Both sides of a change as counts with their days, for its hover text. */
function changeCounts({ previous, current, previousAt, partly }: MeasuredChange, currentDate: string | null): string {
  const day = currentDate ? formatSweepDay(currentDate) : 'latest check'
  return `${previous.numerator} of ${previous.denominator} on ${formatSweepDay(previousAt)}, ${current.numerator} of ${current.denominator} on ${day}`
    + (partly ? `, on the ${current.denominator} answers both checks have` : '')
}

function buildComparisonDelta(
  pop: VisibilityReportPopulation | undefined,
  whatChanged: PortfolioProjectVm['whatChanged'],
  signal: SignalField,
  currentDate: string | null,
): SignalDelta | null {
  const change = measuredChange(pop, signal)
  if (change) {
    const counts = changeCounts(change, currentDate)
    return {
      direction: formatPointDelta(change.delta, RatioUnits.fraction).direction,
      deltaFraction: change.delta,
      real: change.real,
      title: change.real ? counts : `Within normal swing: ${counts}`,
      previousDate: formatSweepDay(change.previousAt),
    }
  }

  const without = (unavailableText: string, title: string): SignalDelta => ({
    direction: 'none', deltaFraction: 0, real: false, title, unavailableText, unavailableTitle: title,
  })
  const { matchedChange: matched, comparison } = pop ?? {}
  const reasons: (string | undefined)[] = matched
    ? [matched.state === 'unavailable' ? matched.reason : matched.sameModels ? undefined : 'model-changed']
    : [
        comparison?.state === 'unavailable' ? comparison.reason : undefined,
        comparison?.state !== 'available' && whatChanged?.comparison.state === 'unavailable' ? whatChanged.comparison.reason : undefined,
      ]

  if (reasons.includes('no-previous-run') || reasons.includes('no-previous-check')) {
    return without('First check', 'Nothing to compare it with yet')
  }
  if (reasons.includes('no-shared-answers') || reasons.includes('definition-changed')) {
    const previousRun = (matched ?? comparison)?.previousRun
    return without('New queries', matched && previousRun && currentDate
      ? `Nothing was asked both on ${formatSweepDay(previousRun.createdAt)} and on ${formatSweepDay(currentDate)}`
      : 'Setup changed since the previous check')
  }
  if (reasons.includes('model-changed')) return without('New engine or model', 'New engine or model, so compare with care')
  return null
}

function DeltaBadge({
  direction,
  text,
  real,
  title,
}: {
  direction: 'up' | 'down' | 'none'
  text: string
  real: boolean
  title?: string
}) {
  if (direction === 'none') {
    return <span className="text-copy-14 text-secondary" title={title}>{text}</span>
  }
  const Icon = direction === 'up' ? ArrowUpRight : ArrowDownRight
  const toneClass = !real ? 'text-secondary' : direction === 'up' ? 'text-positive' : 'text-negative'
  return (
    <span className={cn('inline-flex items-baseline gap-1 text-copy-14 font-medium whitespace-nowrap', toneClass)} title={title}>
      <Icon className="size-3.5 shrink-0 self-center" aria-hidden="true" />
      <span className="sr-only">{direction === 'up' ? 'Up' : 'Down'}</span>
      <span>{text}</span>
    </span>
  )
}

function projectInitials(label: string): string {
  return label
    .trim()
    .split(/\s+/, 2)
    .map(part => Array.from(part)[0] ?? '')
    .join('')
    .toUpperCase()
}

function resolvePopulation(
  populations: readonly VisibilityReportPopulation[] | undefined,
  summaryPopulations: PortfolioProjectVm['mentionPopulations'],
  targetClass: OverviewQueryClass,
): {
  hasBrandAlias: boolean
  queryClass: VisibilityReportPopulationClass
  reportPop?: VisibilityReportPopulation
  summaryPop?: NonNullable<PortfolioProjectVm['mentionPopulations']>[number]
} {
  const hasSplit = Boolean(
    populations?.some(pop => (pop.queryClass === 'non-brand' || pop.queryClass === 'branded') && pop.summary.queryCount > 0)
    || summaryPopulations?.some(pop => (pop.queryClass === 'non-brand' || pop.queryClass === 'branded') && pop.queryCount > 0),
  )
  const hasUnknown = Boolean(
    populations?.some(pop => pop.queryClass === 'unknown' && pop.summary.queryCount > 0)
    || summaryPopulations?.some(pop => pop.queryClass === 'unknown' && pop.queryCount > 0),
  )
  if (hasSplit || !hasUnknown) {
    return {
      hasBrandAlias: hasSplit || !hasUnknown,
      queryClass: targetClass,
      reportPop: populations?.find(pop => pop.queryClass === targetClass),
      summaryPop: summaryPopulations?.find(pop => pop.queryClass === targetClass),
    }
  }
  // Never pool when classified non-brand/branded queries exist; only fall back to 'unknown' when the project has no split.
  const reportPop = populations?.find(pop => pop.queryClass === 'unknown')
    ?? populations?.find(pop => pop.queryClass === targetClass)
    ?? populations?.[0]
  const summaryPop = summaryPopulations?.find(pop => pop.queryClass === 'unknown')
    ?? summaryPopulations?.find(pop => pop.queryClass === targetClass)
    ?? summaryPopulations?.[0]
  return {
    hasBrandAlias: false,
    queryClass: reportPop?.queryClass ?? summaryPop?.queryClass ?? 'unknown',
    reportPop,
    summaryPop,
  }
}

function toResolvedRate(
  reportRate: VisibilityReportRate | undefined,
  summaryRate: { rate: number | null; numerator: number | null; denominator: number | null; unattributed?: number; unchecked?: number; citationNotMeasured?: number } | undefined,
  queryClass: VisibilityReportPopulationClass,
): ResolvedRate {
  const source = reportRate ?? summaryRate
  return {
    rate: source?.rate ?? null,
    numerator: source?.numerator ?? null,
    denominator: source?.denominator ?? null,
    excluded: source ? {
      denominator: source.denominator,
      unattributed: source.unattributed,
      unchecked: source.unchecked,
      citationNotMeasured: source.citationNotMeasured,
    } : undefined,
    classLabel: CLASS_WORD[queryClass],
    queryClass,
  }
}

function buildTrendPoints(trend: readonly VisibilityReportTrendPoint[] | undefined, signal: SignalField): SparkPoint[] {
  const points: SparkPoint[] = []
  for (const { last: pt } of onePerDay(trend ?? [])) {
    const rate = pt[signal].rate
    if (rate === null) continue
    const time = Date.parse(pt.createdAt)
    points.push({ time: Number.isFinite(time) ? time : points.length, value: rate })
  }
  return points
}

function hasProjectChecks(item: PortfolioProjectVm): boolean {
  if (item.hasMeasurement === false) return false
  if (item.whatChanged?.latestCheck) return true
  const nonBrandPop = item.mentionPopulations?.find(pop => pop.queryClass === QueryClasses['non-brand'])
  const anyPop = item.mentionPopulations?.some(pop => (pop.mentionCoverage.denominator ?? 0) > 0 || pop.answerCount > 0)
  return Boolean((nonBrandPop && (nonBrandPop.mentionCoverage.denominator ?? 0) > 0) || anyPop)
}

/** Whether a project's visits are not the last 30 days any more. Those of updates switched off today still are. */
function visitsEnded({ updates }: Pick<VisitsVm, 'updates'>): boolean {
  return updates.last !== null && (updates.state === 'stopped' || updates.old)
}

/** The day the visits end at: amber when a person has to look, gray when there is nothing to fix. */
function VisitsEnded({ visits: { updates, syncedAt }, source = 'Google Analytics' }: { visits: Pick<VisitsVm, 'updates' | 'syncedAt'>; source?: string }) {
  const synced = syncedAt ? `${source} last synced ${formatSweepInstant(syncedAt)}` : undefined
  if (updates.state === 'paused') {
    return <span title={['Updates are switched off', synced].filter(Boolean).join('. ')}>Paused since {updates.last}</span>
  }
  if (updates.state !== 'stopped') return <span title={synced}>Updated {updates.last}</span>
  return (
    <span className="inline-flex items-center gap-1.5 text-caution" title={synced}>
      <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
      <span>Stopped {updates.last}</span>
    </span>
  )
}

interface CountChange {
  kind: 'none' | 'was' | 'delta'
  text: string
  direction: 'up' | 'down' | 'none'
  real: boolean
  title?: string
  /** In percent, for the order. */
  pct: number
}

/** A count of `days` days against as many days before. */
function countChange(prev: number | null, current: number, pct: number, days = 30): CountChange {
  const title = prev !== null ? `${formatNumber(prev)} in the ${days} days before` : undefined
  const real = prev !== null ? isRealDailyChange(prev, current) : false
  if (Math.abs(pct) > 999 && prev !== null) {
    return { kind: 'was', text: `Was ${prev.toLocaleString('en-US')}`, direction: 'none', real, title, pct }
  }
  if (pct === 0) return { kind: 'none', text: 'No change', direction: 'none', real: false, title, pct }
  return {
    kind: 'delta',
    text: formatPercent(Math.abs(pct), RatioUnits.percent),
    direction: pct > 0 ? 'up' : 'down',
    real,
    title,
    pct,
  }
}

function visitsChangeDelta(visits: VisitsVm): CountChange | null {
  if (!visits.connected || visitsEnded(visits) || visits.sessions === null || visits.changePct === null) return null
  return countChange(visits.previousSessions, visits.sessions, visits.changePct)
}

/**
 * What there is to say about a project's impressions. `connected` is null where nothing says it: the
 * public demo and a failed status know no connections. Google names no day without a search, so an
 * answer without days is not a measured zero.
 */
function impressionsState(loading: boolean, connected: boolean | null, failed: boolean, hasDays: boolean, synced: boolean): ImpressionsState {
  if (loading) return 'loading'
  if (connected === false) return 'not-connected'
  if (failed) return 'failed'
  if (hasDays) return 'shown'
  return connected && !synced ? 'not-synced' : 'no-data'
}

/** Google publishes a day within this many. */
const PUBLISHED_AFTER_DAYS = 3
/** A site with no search for this long may not be shown any more. */
const QUIET_AFTER_DAYS = 7

/** A change stands beside the number of all 30 days, so it needs the 30 before, and a site that is still searched and updated. */
function showsImpressionsChange(periodBefore: boolean, coversDays: boolean, quiet: boolean, stopped: boolean): boolean {
  return periodBefore && coversDays && !quiet && !stopped
}

/** Search Console's last 30 days up to the last search. `status` is null where nothing says whether it is connected. */
function impressionsOf(
  read: { data?: GscPerformanceDailyDto; isPending: boolean; isEnabled: boolean; isError: boolean; refetch: () => unknown },
  status: IntegrationStatusRow | undefined | null,
  statusReading: boolean,
): ImpressionsVm {
  const { data } = read
  const daily = data?.daily ?? []
  const updates = sourceUpdates(status ?? { integration: StatusIntegrations.gsc, state: IntegrationStates.ok, lastSuccessAt: null, dataThrough: null })
  const state = impressionsState(
    statusReading || (read.isPending && read.isEnabled),
    status === null ? null : status !== undefined,
    read.isError && !data,
    daily.length > 0,
    Boolean(status?.lastSuccessAt),
  )
  const common = { retry: () => { void read.refetch() }, updates, syncedAt: status?.lastSuccessAt ?? null }
  // An answer from before the source was disconnected may still be at hand. It counts no longer.
  if (state !== 'shown') {
    return { ...common, state, total: null, clicks: 0, change: null, clicksChange: null, through: null, quiet: false, dailyPoints: [], ai: null }
  }
  const { window: range, totals, periodComparison: comparison, generativeAi } = data!
  const through = range?.endDate ?? daily.at(-1)!.date
  const quiet = (range?.daysSinceLatestData ?? 0) > QUIET_AFTER_DAYS
  // Only the 30 days before are a fair comparison. A first month has none, and the server then halves it.
  const wholeWindow = comparison?.basis === 'prior-window'
  const change = (count: 'impressions' | 'clicks', periods = comparison, coversDays = true) => {
    const ratio = periods?.change[count] ?? null
    return periods && ratio !== null && showsImpressionsChange(periods.basis === 'prior-window', coversDays, quiet, visitsEnded({ updates }))
      ? countChange(periods.prior[count], periods.trailing[count], ratio * 100, periods.days) : null
  }
  // Google leaves out the days without a search, so a missing one is a zero. Before a first month nothing is known.
  const byDay = new Map(daily.map(day => [day.date, day.impressions]))
  const from = (wholeWindow && range?.startDate) || daily[0]!.date
  const aiDays = generativeAi?.window
  const aiEndedAt = aiDays && shiftIsoCalendarDate(aiDays.endDate, PUBLISHED_AFTER_DAYS) < through ? aiDays.endDate : null
  return {
    ...common,
    state,
    total: totals.impressions,
    clicks: totals.clicks,
    change: change('impressions'),
    clicksChange: change('clicks'),
    through,
    quiet,
    dailyPoints: calendarDateRange(from, through).map(day => ({ time: Date.parse(day), value: byDay.get(day) ?? 0 })),
    ai: generativeAi ? {
      total: generativeAi.totals.impressions,
      change: change('impressions', generativeAi.periodComparison, !aiEndedAt && aiDays?.startDate === range?.startDate),
      dailyPoints: generativeAi.daily.map(day => ({ time: Date.parse(day.date), value: day.impressions })),
      endedAt: aiEndedAt,
    } : null,
  }
}

/** Whether this reader may change projects from here. Some changes the server keeps for administrators. */
function mayChange(needsAdmin: boolean, isAdmin: boolean, canWrite: boolean, embedded: boolean, publicDemo: boolean): boolean {
  return canWrite && (isAdmin || !needsAdmin) && !embedded && !publicDemo
}

export function OverviewPage() {
  const { isAdmin, canWrite } = useAccount()
  const embedded = isEmbed()
  const demo = isPublicDemo()
  const canConnect = mayChange(false, isAdmin, canWrite, embedded, demo)
  // To add a project or sign in to Search Console, which has no other way in.
  const canAdminister = mayChange(true, isAdmin, canWrite, embedded, demo)
  const navigate = useNavigate()
  const location = useLocation({ select: loc => loc.searchStr })

  const [prefs, setPrefs] = useState<OverviewPrefs>(() => readStoredPrefs(location))
  const [searchQuery, setSearchQuery] = useState('')
  const { dashboard, isLoading, isError, pendingProjectIds, overviewRevisions, refetch } = useDashboard(
    undefined,
    { includeSettings: false, includeActivity: false },
  )
  const contextDashboard = useInitialDashboard()
  const safeDashboard = dashboard ?? contextDashboard?.dashboard

  // Honor ?overviewView=table when navigating from /projects redirect.
  useEffect(() => {
    const override = urlOverviewViewOverride(location)
    if (override) {
      setPrefs(current => (current.view === override ? current : { ...current, view: override }))
    }
  }, [location])

  const updatePrefs = (patch: Partial<OverviewPrefs>) => {
    setPrefs(current => {
      const next = { ...current, ...patch }
      writeStoredPrefs(next)
      return next
    })
  }

  const projects = safeDashboard?.portfolioOverview.projects ?? []
  const ninetyDaysFrom = useMemo(() => windowCutoff('90d') ?? undefined, [])

  const statusQuery = useQuery({
    ...getApiV1StatusOptions({ client: heyClient }),
    enabled: !embedded && !demo,
    retry: false,
  })

  const statusLoaded = Boolean(statusQuery.data)
  const statusReading = statusQuery.isLoading
  const statusByProject = useMemo(() => {
    const map = new Map<string, IntegrationStatusRow | undefined>()
    for (const entry of statusQuery.data?.projects ?? []) {
      map.set(entry.project, entry.integrations.find(row => row.integration === 'ga'))
    }
    return map
  }, [statusQuery.data])
  const searchByProject = useMemo(() => new Map((statusQuery.data?.projects ?? []).map(entry => [
    entry.project, entry.integrations.find(row => row.integration === StatusIntegrations.gsc),
  ])), [statusQuery.data])

  const reportQueries = useQueries({
    queries: projects.map(item => {
      const measured = hasProjectChecks(item)
      const request = {
        client: heyClient,
        path: { name: item.project.name },
        query: { scope: 'project', queryClass: 'all', limit: 1, from: ninetyDaysFrom },
      } as const
      return {
        queryKey: [
          ...getApiV1ProjectsByNameVisibilityReportQueryKey(request),
          item.project.id,
          overviewRevisions.get(item.project.id),
        ],
        queryFn: async ({ signal: abort }: { signal: AbortSignal }) => {
          const { data } = await getApiV1ProjectsByNameVisibilityReport({ ...request, signal: abort, throwOnError: true })
          if (
            data.selection.scope.kind !== request.query.scope
            || data.selection.market
            || data.selection.provider
            || data.selection.model
            || data.selection.location.kind !== 'all'
          ) {
            throw new Error('Project trend unavailable for the selected scope.')
          }
          return data
        },
        enabled: Boolean(safeDashboard) && measured && !pendingProjectIds.has(item.project.id),
        retry: false,
      }
    }),
  })

  const needAllGa = prefs.view === 'table' || prefs.metric === 'visits'
  const gaQueries = useQueries({
    queries: projects.map(item => {
      const measured = hasProjectChecks(item)
      // A project without checks shows its visits in their place, but not in place of impressions.
      const wantsGa = needAllGa || (!measured && prefs.metric !== 'impressions')
      const gaRow = statusByProject.get(item.project.name)
      const statusKnownDisconnected = statusLoaded && !gaRow
      const options = getApiV1ProjectsByNameGaOverviewOptions({
        client: heyClient,
        path: { name: item.project.name },
        query: { window: '30d' },
      })
      return {
        ...options,
        enabled: Boolean(safeDashboard) && !embedded && wantsGa && !statusKnownDisconnected,
        retry: false,
      }
    }),
  })

  const needSearch = !embedded && (prefs.view === 'table' || prefs.metric === 'impressions')
  const searchQueries = useQueries({
    queries: projects.map(item => ({
      ...getApiV1ProjectsByNameGoogleGscPerformanceDailyOptions({
        client: heyClient,
        path: { name: item.project.name },
        query: { window: '30d' },
      }),
      // This read answers without a connection too, so the status decides whether to ask.
      enabled: Boolean(safeDashboard) && needSearch && !statusReading && (!statusLoaded || Boolean(searchByProject.get(item.project.name))),
      retry: false,
    })),
  })

  const [loadFailed, setLoadFailed] = useState(false)
  useEffect(() => {
    if (safeDashboard) setLoadFailed(false)
    else if (isError) setLoadFailed(true)
  }, [isError, safeDashboard])

  const rowVms = useMemo<ProjectRowVm[]>(() => {
    return projects.map((item, index) => {
      const name = item.project.name
      const displayName = item.project.displayName || item.project.name
      const domain = item.project.canonicalDomain
      const measured = hasProjectChecks(item)
      const latestCheckAt = item.whatChanged?.latestCheck?.createdAt ?? null

      const reportRead = reportQueries[index]!
      const populations = reportRead.data?.populations
      const selectedPop = resolvePopulation(populations, item.mentionPopulations, prefs.queryClass)
      const hasBrandAlias = selectedPop.hasBrandAlias
      const selectedMention = toResolvedRate(selectedPop.reportPop?.summary.mentionCoverage, selectedPop.summaryPop?.mentionCoverage, selectedPop.queryClass)
      const selectedCitation = toResolvedRate(selectedPop.reportPop?.summary.citationCoverage, selectedPop.summaryPop?.citationCoverage, selectedPop.queryClass)

      const selectedMentionDelta = buildComparisonDelta(
        selectedPop.reportPop,
        item.whatChanged,
        'mentionCoverage',
        latestCheckAt,
      )
      const selectedCitationDelta = buildComparisonDelta(
        selectedPop.reportPop,
        item.whatChanged,
        'citationCoverage',
        latestCheckAt,
      )

      // Compute all real moves across (non-brand, branded) × (mentioned, cited) for ordering and cross-class card callouts.
      let biggestRealDrop: number | null = null
      let biggestRealGain: number | null = null
      let anyNegativeMove: number | null = null
      let anyPositiveMove: number | null = null
      let otherRealDrop: OtherRealMove | null = null

      const candidateClasses: QueryClass[] = hasBrandAlias ? [QueryClasses['non-brand'], QueryClasses.branded] : []
      for (const cls of candidateClasses) {
        const pop = populations?.find(p => p.queryClass === cls)
        for (const sig of ['mentioned', 'cited'] as const) {
          const change = measuredChange(pop, signalFieldOf(sig))
          if (!change) continue
          if (change.delta < 0 && (anyNegativeMove === null || change.delta < anyNegativeMove)) {
            anyNegativeMove = change.delta
          }
          if (change.delta > 0 && (anyPositiveMove === null || change.delta > anyPositiveMove)) {
            anyPositiveMove = change.delta
          }
          if (!change.real) continue
          if (change.delta < 0 && (biggestRealDrop === null || change.delta < biggestRealDrop)) {
            biggestRealDrop = change.delta
          }
          if (change.delta > 0 && (biggestRealGain === null || change.delta > biggestRealGain)) {
            biggestRealGain = change.delta
          }
          const isCurrentlyShown = cls === prefs.queryClass && (prefs.view === 'table' || prefs.metric === sig)
          if (!isCurrentlyShown && change.delta < 0 && (!otherRealDrop || change.delta < otherRealDrop.deltaFraction)) {
            otherRealDrop = {
              queryClass: cls,
              signal: sig,
              rate: toResolvedRate(pop?.summary[signalFieldOf(sig)], undefined, cls),
              deltaFraction: change.delta,
              title: changeCounts(change, latestCheckAt),
            }
          }
        }
      }

      const gaRow = statusByProject.get(name)
      const gaRead = gaQueries[index]!
      const gaData: GaOverviewResponse | undefined = gaRead.data
      const gaSessions = gaData?.totals?.sessions ?? null
      const gaFailed = !gaData
        && gaRead.isError
        && !(statusLoaded && !gaRow)
        && apiErrorDetails(gaRead.error)?.reason !== 'integration-not-connected'
      // The public demo cannot read the sources' status, and nobody there can fix one, so it only says how old the visits are.
      const updates: SourceUpdates = statusReading ? { state: 'working', last: null, old: false } : sourceUpdates(gaRow ?? {
        integration: StatusIntegrations.ga,
        state: IntegrationStates.ok,
        lastSuccessAt: gaData?.syncedAt ?? null,
        dataThrough: null,
      })

      const dailyPoints: SparkPoint[] = (gaData?.days ?? [])
        .filter((day): day is typeof day & { values: { sessions: number } } => day.values.sessions !== null)
        .map((day, i) => {
          const parsed = Date.parse(`${day.date}T00:00:00Z`)
          return { time: Number.isFinite(parsed) ? parsed : i, value: day.values.sessions }
        })

      return {
        item,
        index,
        name,
        displayName,
        domain,
        hasBrandAlias,
        isMeasured: measured,
        latestCheckAt,
        reportPending: Boolean(reportRead.isPending && measured),
        reportError: Boolean(reportRead.isError && measured),
        retryReport: () => { void reportRead.refetch() },
        selectedMention,
        selectedCitation,
        selectedMentionDelta,
        selectedCitationDelta,
        otherRealDrop,
        biggestRealDrop,
        biggestRealGain,
        anyNegativeMove,
        anyPositiveMove,
        trendPoints: {
          mentioned: buildTrendPoints(selectedPop.reportPop?.trend, 'mentionCoverage'),
          cited: buildTrendPoints(selectedPop.reportPop?.trend, 'citationCoverage'),
        },
        visits: {
          connected: Boolean(gaData),
          isPending: Boolean(gaRead.isPending && gaRead.isEnabled),
          failed: gaFailed,
          retry: () => { void gaRead.refetch() },
          sessions: gaSessions,
          previousSessions: gaData?.previousTotals?.sessions ?? null,
          changePct: gaData?.changePct?.sessions ?? null,
          updates,
          syncedAt: gaData?.syncedAt ?? gaRow?.lastSuccessAt ?? null,
          dailyPoints,
        },
        impressions: impressionsOf(searchQueries[index]!, statusLoaded ? searchByProject.get(name) : null, statusReading),
      }
    })
  }, [projects, reportQueries, gaQueries, searchQueries, prefs.queryClass, prefs.view, prefs.metric, statusByProject, searchByProject, statusLoaded, statusReading])

  const filteredRows = useMemo(() => {
    const tokens = searchQuery.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return rowVms
    return rowVms.filter(row => {
      const hay = `${row.displayName} ${row.name} ${row.domain}`.toLocaleLowerCase()
      return tokens.every(token => hay.includes(token))
    })
  }, [rowVms, searchQuery])

  // Without Search Console anywhere, the column would only say so in every row.
  const showImpressions = [...searchByProject.values()].some(Boolean) || rowVms.some(row => row.impressions.total !== null)
  // The table without that column has nothing to order by it.
  const orderMetric = prefs.view === 'table' && prefs.metric === 'impressions' && !showImpressions ? DEFAULT_PREFS.metric : prefs.metric

  const sortedRows = useMemo(() => {
    const byName = (a: ProjectRowVm, b: ProjectRowVm) => a.displayName.localeCompare(b.displayName)
    const byLatest = (a: ProjectRowVm, b: ProjectRowVm) => {
      if (!a.latestCheckAt && !b.latestCheckAt) return 0
      if (!a.latestCheckAt) return 1
      if (!b.latestCheckAt) return -1
      return b.latestCheckAt.localeCompare(a.latestCheckAt)
    }
    const metricValue = (row: ProjectRowVm): number | null => {
      if (orderMetric === 'visits') return row.visits.sessions
      if (orderMetric === 'impressions') return row.impressions.total
      return (orderMetric === 'cited' ? row.selectedCitation : row.selectedMention).rate
    }

    // Visits and impressions order by their own change: real moves first, then small ones, then projects that have none.
    const byCount = prefs.view === 'charts' && (prefs.metric === 'visits' || prefs.metric === 'impressions')
    const countMove = (row: ProjectRowVm, sign: 1 | -1): { real: boolean; size: number } | null => {
      const change = prefs.metric === 'impressions' ? row.impressions.change : visitsChangeDelta(row.visits)
      const size = sign * (change?.pct ?? 0)
      return change && size > 0 ? { real: change.real, size } : null
    }
    const connected = (row: ProjectRowVm) => Number(prefs.metric === 'impressions' ? row.impressions.state !== 'not-connected' : row.visits.connected)
    const byCountMove = (sign: 1 | -1) => (a: ProjectRowVm, b: ProjectRowVm) => {
      const [am, bm] = [countMove(a, sign), countMove(b, sign)]
      if (am && bm) return Number(bm.real) - Number(am.real) || bm.size - am.size || byName(a, b)
      if (am || bm) return am ? -1 : 1
      return connected(b) - connected(a) || (metricValue(b) ?? -1) - (metricValue(a) ?? -1) || byName(a, b)
    }

    return [...filteredRows].sort((a, b) => {
      if (prefs.order === 'name') return byName(a, b)
      if (prefs.order === 'lowest' || prefs.order === 'highest') {
        const av = metricValue(a)
        const bv = metricValue(b)
        if (av === null && bv === null) return byName(a, b)
        if (av === null) return 1
        if (bv === null) return -1
        if (av !== bv) return prefs.order === 'lowest' ? av - bv : bv - av
        return byName(a, b)
      }
      if (byCount) return byCountMove(prefs.order === 'biggest-gain' ? 1 : -1)(a, b)
      if (prefs.order === 'biggest-gain') {
        const ag = a.biggestRealGain
        const bg = b.biggestRealGain
        if (ag !== null && bg !== null && ag !== bg) return bg - ag
        if (ag !== null && bg === null) return -1
        if (ag === null && bg !== null) return 1
        const ap = a.anyPositiveMove
        const bp = b.anyPositiveMove
        if (ap !== null && bp !== null && ap !== bp) return bp - ap
        if (ap !== null && bp === null) return -1
        if (ap === null && bp !== null) return 1
        if (a.isMeasured !== b.isMeasured) return a.isMeasured ? -1 : 1
        return byLatest(a, b) || byName(a, b)
      }
      // Default: Biggest drop first
      const ad = a.biggestRealDrop
      const bd = b.biggestRealDrop
      if (ad !== null && bd !== null && ad !== bd) return ad - bd
      if (ad !== null && bd === null) return -1
      if (ad === null && bd !== null) return 1
      const an = a.anyNegativeMove
      const bn = b.anyNegativeMove
      if (an !== null && bn !== null && an !== bn) return an - bn
      if (an !== null && bn === null) return -1
      if (an === null && bn !== null) return 1
      if (a.isMeasured !== b.isMeasured) return a.isMeasured ? -1 : 1
      return byLatest(a, b) || byName(a, b)
    })
  }, [filteredRows, prefs.order, prefs.view, prefs.metric, orderMetric])

  if ((isError || loadFailed) && !safeDashboard) {
    return (
      <div className={embedded ? 'max-w-[1840px] px-6 py-5' : 'page-room'}>
        <h1 className="page-title mb-8 text-heading-30 text-primary">Overview</h1>
        <FailedReads reads={[{ refetch }]}>Could not load your projects.</FailedReads>
      </div>
    )
  }

  if (!safeDashboard || isLoading) {
    return (
      <div className={embedded ? 'max-w-[1840px] px-6 py-5' : 'page-room'} aria-busy="true">
        <div className="mb-10 flex items-start justify-between gap-4">
          <div className="space-y-2">
            <div className="h-8 w-36 animate-pulse rounded-lg bg-(--card)" />
            <div className="h-5 w-56 animate-pulse rounded-lg bg-(--card)" />
          </div>
          <div className="h-10 w-36 animate-pulse rounded-lg bg-(--card)" />
        </div>
        <div className="grid gap-6 [grid-template-columns:repeat(auto-fill,minmax(min(324px,100%),1fr))]">
          {[1, 2, 3].map(i => (
            <div key={i} className="h-52 animate-pulse rounded-2xl bg-(--card) p-6" />
          ))}
        </div>
      </div>
    )
  }

  const model = safeDashboard.portfolioOverview
  const waitingForSummaries = pendingProjectIds.size > 0
  const measuredCount = rowVms.filter(row => row.isMeasured).length
  // A summary that did not load says nothing about whether the project has AI checks.
  const unloadedCount = rowVms.filter(row => row.item.missingOverview).length
  // An embed has no visits, so there a project without checks stays among the others.
  const hasOrMayHaveChecks = (row: ProjectRowVm) => row.isMeasured || Boolean(row.item.missingOverview) || embedded
  const showSearch = projects.length > 10 || searchQuery.trim().length > 0

  const orderItems = ORDER_VALUES.map(value => ({
    key: value,
    label: ORDER_LABELS[value],
    selected: prefs.order === value,
    onSelect: () => updatePrefs({ order: value }),
  }))

  // Visits and impressions need no AI checks, so there every project gets a card of its own.
  const countsAnswers = prefs.metric === 'mentioned' || prefs.metric === 'cited'
  const measuredCards = countsAnswers ? sortedRows.filter(hasOrMayHaveChecks) : sortedRows
  const visitsOnlyCards = countsAnswers ? sortedRows.filter(row => !hasOrMayHaveChecks(row)) : []

  const tableMeasuredRows = prefs.order === 'biggest-drop' ? sortedRows.filter(hasOrMayHaveChecks) : sortedRows
  const tableVisitsOnlyRows = prefs.order === 'biggest-drop' ? sortedRows.filter(row => !hasOrMayHaveChecks(row)) : []

  const showFavorable = sortedRows.some(row => showsSentimentOverview(row.item.sentiment))
  const columnCount = 5 + Number(showFavorable) + Number(!embedded) + Number(showImpressions)

  // A column's own order: highest first, then lowest first. The menu's other orders belong to no column.
  const columnDir = (metric: OverviewMetric): SortDir | null =>
    orderMetric !== metric ? null : prefs.order === 'highest' ? 'desc' : prefs.order === 'lowest' ? 'asc' : null
  const sortByColumn = (metric: OverviewMetric) => updatePrefs({ metric, order: columnDir(metric) === 'desc' ? 'lowest' : 'highest' })

  return (
    <div className={embedded ? 'max-w-[1840px] px-6 py-5' : 'page-room'} data-overview>
      <header className="mb-10 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h1 className="page-title text-heading-30 text-primary">Overview</h1>
          {projects.length > 0 && (
            <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-copy-15 text-secondary">
              <span>
                {projects.length} {projects.length === 1 ? 'project' : 'projects'}
                {!waitingForSummaries ? `, ${measuredCount} with AI checks` : ''}
                {!waitingForSummaries && unloadedCount > 0 ? `, ${unloadedCount} could not load` : ''}
              </span>
              <StoppedUpdates prefix={<span aria-hidden="true">·</span>} />
            </div>
          )}
        </div>
        {projects.length > 0 && (
          <div className="flex shrink-0 items-center gap-2">
            <SegmentedRadioGroup<OverviewView>
              label="View"
              value={prefs.view}
              onChange={view => updatePrefs({ view })}
              options={[
                { value: 'charts', label: 'Charts' },
                { value: 'table', label: 'Table' },
              ]}
            />
            {canAdminister && (
              <Button asChild size="lg">
                <Link to="/setup" search={{ experience: 'platform' }}>
                  <Plus className="size-4" aria-hidden="true" />
                  Add project
                </Link>
              </Button>
            )}
          </div>
        )}
      </header>

      {projects.length === 0 ? (
        <EmptyState
          title={model.emptyState?.title ?? 'No projects yet'}
          action={canAdminister && (
            <Button asChild size="lg">
              <Link
                to={model.emptyState?.ctaHref === '/setup' || !model.emptyState?.ctaHref ? '/setup' : '/'}
                search={{ experience: 'platform' }}
              >
                {model.emptyState?.ctaLabel ?? 'Add a project'}
              </Link>
            </Button>
          )}
        >
          {model.emptyState?.detail ?? 'Add your site to track how AI answers mention and cite your brand.'}
        </EmptyState>
      ) : (
        <>
          <div className="mb-10 flex flex-wrap items-center gap-3">
            {prefs.view === 'charts' && (
              <SegmentedRadioGroup<OverviewMetric>
                label="Show"
                value={prefs.metric}
                onChange={metric => updatePrefs({ metric })}
                options={metricsHere().map(value => ({
                  value,
                  label: METRIC_LABELS[value],
                  ...(value === 'impressions' && { description: 'Times shown in Google Search' }),
                }))}
              />
            )}
            {(prefs.view === 'table' || countsAnswers) && (
              <SegmentedRadioGroup<OverviewQueryClass>
                label="Query type"
                value={prefs.queryClass}
                onChange={queryClass => updatePrefs({ queryClass })}
                options={[
                  { value: QueryClasses['non-brand'], label: 'Non-brand' },
                  { value: QueryClasses.branded, label: 'Branded' },
                ]}
              />
            )}
            <div className="flex-1" />
            <ActionMenu
              icon={<ArrowUpDown aria-hidden="true" />}
              label={ORDER_LABELS[prefs.order]}
              menuLabel="Order projects"
              align="right"
              items={orderItems}
            />
            {showSearch && (
              <DataTableSearch
                label="Find a project"
                placeholder="Find a project"
                value={searchQuery}
                onChange={setSearchQuery}
              />
            )}
          </div>

          {prefs.view === 'charts' ? (
            sortedRows.length === 0 ? (
              <p role="status" className="py-6 text-copy-15 text-secondary">No matches</p>
            ) : (
              <>
                {measuredCards.length > 0 && (
                  <div className="grid gap-6 [grid-template-columns:repeat(auto-fill,minmax(min(324px,100%),1fr))]">
                    {measuredCards.map(row => (
                      <OverviewProjectCard
                        key={row.item.project.id}
                        row={row}
                        metric={prefs.metric}
                        queryClass={prefs.queryClass}
                        canConnect={prefs.metric === 'impressions' ? canAdminister : canConnect}
                        pendingSummary={pendingProjectIds.has(row.item.project.id)}
                      />
                    ))}
                  </div>
                )}

                {visitsOnlyCards.length > 0 && (
                  <section aria-label="Visits only" className={measuredCards.length > 0 ? 'mt-14' : ''}>
                    <h2 className="mb-5 text-heading-18 text-primary">Visits only</h2>
                    <div className="grid grid-cols-2 gap-6 wide:grid-cols-4 max-sm:grid-cols-1">
                      {visitsOnlyCards.map(row => (
                        <OverviewProjectCard
                          key={row.item.project.id}
                          row={row}
                          metric="visits"
                          queryClass={prefs.queryClass}
                          canConnect={canConnect}
                          small
                          pendingSummary={pendingProjectIds.has(row.item.project.id)}
                        />
                      ))}
                    </div>
                  </section>
                )}
              </>
            )
          ) : (
            // `relative` keeps the visually hidden labels inside the box that scrolls. Without it they widen the page.
            <div className="@container relative overflow-x-auto">
              {/* The project column takes what the others leave, so the least width leaves room for a name. */}
              <table className={cn(
                'w-full border-collapse table-fixed',
                !showFavorable && !showImpressions ? 'min-w-[916px] @max-[920px]:min-w-[720px] max-sm:min-w-[650px]'
                  : !showImpressions ? 'min-w-[820px]' : showFavorable ? 'min-w-[970px]' : 'min-w-[908px]',
              )}>
                {showFavorable || showImpressions ? (
                  <colgroup>
                    <col />
                    <col className="w-[98px] @min-[1180px]:w-[112px]" />
                    <col className="w-[90px] @min-[1180px]:w-[104px]" />
                    {showFavorable && <col className="w-[98px] @min-[1180px]:w-[112px]" />}
                    <col className="w-[126px] @min-[1180px]:w-[150px]" />
                    {/* The part in Google AI fits on one line, unless ratings need the room. */}
                    {showImpressions && <col className={showFavorable ? 'w-[174px] @min-[1010px]:w-[212px]' : 'w-[212px]'} />}
                    <col className="w-[156px] @min-[1180px]:w-[196px]" />
                    <col className="w-11" />
                  </colgroup>
                ) : (
                  <colgroup>
                    <col />
                    <col className="w-[136px] @max-[920px]:w-[98px]" />
                    <col className="w-[128px] @max-[920px]:w-[98px]" />
                    {!embedded && <col className="w-[184px] @max-[920px]:w-[130px]" />}
                    <col className="w-[224px] @max-[920px]:w-[150px]" />
                    <col className="w-11" />
                  </colgroup>
                )}
                <thead>
                  <tr className="border-b border-(--line-control)">
                    <SortableHeader label="Project" dir={prefs.order === 'name' ? 'asc' : null}
                      onClick={() => updatePrefs({ order: prefs.order === 'name' ? 'biggest-drop' : 'name' })} />
                    {OVERVIEW_COLUMNS.filter(({ metric }) => metricsHere().includes(metric) && (metric !== 'impressions' || showImpressions)).map(({ metric, label }) => (
                      <Fragment key={metric}>
                        <SortableHeader label={label} dir={columnDir(metric)} onClick={() => sortByColumn(metric)} />
                        {metric === 'cited' && showFavorable && (
                          <th scope="col" className="h-11 pr-4 text-left text-copy-14 font-normal text-secondary" title="Of the ratings in answers to branded queries">Favorable</th>
                        )}
                      </Fragment>
                    ))}
                    <th scope="col" className="h-11 pr-4 text-left text-copy-14 font-normal text-secondary">
                      Latest check
                    </th>
                    <th scope="col" className="h-11 w-11 p-0">
                      <span className="sr-only">Open</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sortedRows.length === 0 ? (
                    <tr>
                      <td colSpan={columnCount} className="h-[60px] border-b border-(--line-row) text-copy-15 text-secondary">
                        <span role="status">No matches</span>
                      </td>
                    </tr>
                  ) : (
                    <>
                      {tableMeasuredRows.map(row => (
                        <OverviewTableRow
                          key={row.item.project.id}
                          row={row}
                          queryClass={prefs.queryClass}
                          canConnect={canConnect}
                          pendingSummary={pendingProjectIds.has(row.item.project.id)}
                          showFavorable={showFavorable}
                          showImpressions={showImpressions}
                          canConnectSearch={canAdminister}
                          onNavigate={to => { void navigate(to) }}
                        />
                      ))}
                      {tableVisitsOnlyRows.length > 0 && (
                        <>
                          {tableMeasuredRows.length > 0 && (
                            <tr className="border-b border-(--line-control)">
                              <td colSpan={columnCount} className="h-[72px] pt-6 align-middle text-copy-14 text-secondary">
                                {showImpressions ? 'No AI checks' : 'Visits only'}
                              </td>
                            </tr>
                          )}
                          {tableVisitsOnlyRows.map(row => (
                            <OverviewTableRow
                              key={row.item.project.id}
                              row={row}
                              queryClass={prefs.queryClass}
                              canConnect={canConnect}
                              pendingSummary={pendingProjectIds.has(row.item.project.id)}
                              showFavorable={showFavorable}
                              showImpressions={showImpressions}
                              canConnectSearch={canAdminister}
                              onNavigate={to => { void navigate(to) }}
                            />
                          ))}
                        </>
                      )}
                    </>
                  )}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  )
}

/** Google Analytics answered that it is not connected, or the status did. A read that failed says nothing about it. */
function lacksVisits({ visits }: ProjectRowVm): boolean {
  return !visits.connected && !visits.isPending && !visits.failed
}

/** To the setup of the source a project lacks. A table cell has room for the first word only. */
function ConnectLink({ row, source = 'analytics', short = false }: { row: ProjectRowVm; source?: 'analytics' | 'search-console'; short?: boolean }) {
  const words = source === 'analytics' ? 'Connect Google Analytics' : 'Connect Search Console'
  return (
    <ConnectionsLink
      projectName={row.name}
      source={source}
      aria-label={`${words} for ${row.displayName}`}
      className="link pointer-events-auto inline-flex items-center rounded-sm text-copy-14 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
    >
      {short ? 'Connect' : words}
    </ConnectionsLink>
  )
}

/** Why a project has no impressions to show. A table cell stands under the column's name, so it says less. */
const MISSING_IMPRESSIONS: Record<Exclude<ImpressionsState, 'loading' | 'shown'>, { card: string; cell: string }> = {
  'not-connected': { card: 'Search Console is not connected', cell: 'Not connected' },
  failed: { card: 'Impressions could not load', cell: 'Could not load' },
  'not-synced': { card: 'Impressions are not synced yet', cell: 'Not synced yet' },
  'no-data': { card: 'No Search Console data', cell: 'No data' },
}

const countOf = (count: number, one: string) => `${count.toLocaleString('en-US')} ${count === 1 ? one : `${one}s`}`
const timesShown = (total: number) => `${countOf(total, 'time')} shown in Google Search`

const timesInAi = (ai: AiImpressionsVm, total: number) =>
  `${ai.total.toLocaleString('en-US')} of the ${countOf(total, 'impression')} ${ai.total === 1 ? 'was' : 'were'} in AI Overviews or AI Mode`

/** The impressions of a card, with the clicks under them: more impressions often bring no more clicks. */
function ImpressionsFigure({ impressions }: { impressions: ImpressionsVm }) {
  const { state, total, clicks, change, clicksChange, quiet, ai } = impressions
  if (state === 'loading') return <div className="col-span-2 h-11 w-28 animate-pulse rounded bg-(--picked)" aria-busy="true" />
  if (state !== 'shown') {
    return <span className={cn('col-span-2 py-2 text-copy-15', state === 'failed' ? 'text-caution' : 'text-secondary')}>{MISSING_IMPRESSIONS[state].card}</span>
  }
  return (
    <div className="col-span-2 flex flex-wrap items-baseline gap-x-3">
      <span className="flex items-baseline gap-2 whitespace-nowrap text-heading-36 text-primary tabular-nums" title={timesShown(total)}>
        {formatNumber(total)}
        <span className="text-copy-15 font-normal tracking-normal text-secondary">{total === 1 ? 'impression' : 'impressions'}</span>
      </span>
      {change && <span className="ml-auto"><DeltaBadge {...change} /></span>}
      {ai && (
        <span className="mt-1 flex w-full items-center justify-between gap-x-3 text-copy-14 text-secondary tabular-nums" title={timesInAi(ai, total)}>
          <span>
            <span className="font-medium text-primary">{formatNumber(ai.total)}</span> in Google AI
            {ai.endedAt && <> <span className="whitespace-nowrap">to {formatCalendarDay(ai.endedAt)}</span></>}
          </span>
          <span className="flex flex-1 items-center justify-end gap-3">
            {ai.total > 0 && ai.dailyPoints.length > 1 && (
              <span className="min-w-6 max-w-20 flex-1"><SparkArea points={ai.dailyPoints} height={20} color="var(--you)" top={1} bottom={0} /></span>
            )}
            {ai.change && <DeltaBadge {...ai.change} />}
          </span>
        </span>
      )}
      <span className="mt-1 flex w-full items-center justify-between gap-x-3 text-copy-14 text-secondary tabular-nums">
        {countOf(clicks, 'click')}
        {visitsEnded(impressions) ? <VisitsEnded visits={impressions} source="Search Console" />
          // Not "no searches": Google leaves such days out, so they look like days it has not published.
          : quiet ? <span>No newer data</span>
            : clicksChange && <DeltaBadge {...clicksChange} />}
      </span>
    </div>
  )
}

function ImpressionsCell({ row, canConnect }: { row: ProjectRowVm; canConnect: boolean }) {
  const { state, retry, total, clicks, change, through, quiet, ai } = row.impressions
  if (state === 'loading') return <div className="h-4 w-16 animate-pulse rounded bg-(--picked)" aria-busy="true" />
  if (state !== 'shown') {
    return (
      <div className="flex flex-col items-start gap-0.5">
        <span className={cn('text-copy-14', state === 'failed' ? 'text-caution' : 'text-secondary')}>{MISSING_IMPRESSIONS[state].cell}</span>
        {state === 'not-connected' && canConnect && <ConnectLink row={row} source="search-console" short />}
        {state === 'failed' && <RetryButton label={`Retry impressions for ${row.displayName}`} onRetry={retry} />}
      </div>
    )
  }
  const period = `30 days to ${formatCalendarDay(through)}`
  const ended = visitsEnded(row.impressions) ? <VisitsEnded visits={row.impressions} source="Search Console" /> : quiet ? period : null
  return (
    <div className="flex flex-col gap-0.5 tabular-nums" title={`${timesShown(total)} and ${countOf(clicks, 'click')}, ${period}`}>
      <span className="flex flex-wrap items-baseline gap-x-2">
        <span className="text-copy-15 font-medium text-primary">{formatNumber(total)}</span>
        {change && <DeltaBadge {...change} />}
      </span>
      {ended && <span className="text-copy-14 text-secondary">{ended}</span>}
      {ai && (
        <span className="flex flex-wrap items-baseline gap-x-2 text-copy-14 text-secondary" title={timesInAi(ai, total)}>
          <span>
            <span className="whitespace-nowrap">{formatNumber(ai.total)} in Google AI</span>
            {ai.endedAt && <> <span className="whitespace-nowrap">to {formatCalendarDay(ai.endedAt)}</span></>}
          </span>
          {ai.change && <DeltaBadge {...ai.change} />}
        </span>
      )}
    </div>
  )
}

function OverviewProjectCard({
  row,
  metric,
  queryClass,
  canConnect,
  small = false,
  pendingSummary,
}: {
  row: ProjectRowVm
  metric: OverviewMetric
  queryClass: OverviewQueryClass
  canConnect: boolean
  small?: boolean
  pendingSummary: boolean
}) {
  // Visits and impressions come from their own reads, so they can still show when the summary did not load.
  const isImpressions = metric === 'impressions'
  const waiting = metric !== 'visits' && !isImpressions && pendingSummary
  const unavailable = metric !== 'visits' && !isImpressions && !pendingSummary && row.item.missingOverview
  const isVisits = !isImpressions && (metric === 'visits' || (!row.isMeasured && !isEmbed()))
  const isRate = !isVisits && !isImpressions
  const showOtherDrop = isRate
    && row.otherRealDrop !== null
    && ((metric === 'mentioned' ? row.selectedMentionDelta : row.selectedCitationDelta)?.real !== true)
  const otherDrop = showOtherDrop ? row.otherRealDrop : null
  const targetQueryClass = otherDrop?.queryClass ?? queryClass
  const rate = metric === 'cited' ? row.selectedCitation : row.selectedMention
  const delta = metric === 'cited' ? row.selectedCitationDelta : row.selectedMentionDelta
  const visitsDelta = visitsChangeDelta(row.visits)
  const favorable = !waiting && !unavailable && isRate && showsSentimentOverview(row.item.sentiment)

  const rateTitle = isVisits
    ? (row.visits.sessions !== null ? `${row.visits.sessions.toLocaleString('en-US')} visits` : undefined)
    : buildRateTitle(rate, metric === 'cited' ? 'cited' : 'mentioned')

  const sparkPoints = waiting || unavailable
    ? []
    : isImpressions
    ? row.impressions.dailyPoints
    : isVisits
    ? row.visits.dailyPoints
    : row.trendPoints[metric === 'cited' ? 'cited' : 'mentioned']

  const sparkHeight = small ? 60 : 84

  const linkSearch = isRate && row.hasBrandAlias && targetQueryClass === QueryClasses.branded
    ? { queryClass: QueryClasses.branded }
    : undefined

  return (
    <div className="relative grid min-w-0">
      <Link
        data-card=""
        to={row.isMeasured || unavailable || isEmbed() ? '/projects/$projectName' : isImpressions ? '/projects/$projectName/search-console' : '/projects/$projectName/activity'}
        params={{ projectName: row.name }}
        search={linkSearch}
        className="group flex min-w-0 flex-col overflow-hidden rounded-2xl bg-(--card) transition-colors hover:bg-(--card-on) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
      >
        <div className={cn(
          'grid grid-cols-[minmax(0,1fr)_auto] items-center',
          small ? 'gap-x-3 gap-y-2 px-5 pt-5' : 'gap-x-4 gap-y-3.5 px-6 pt-6',
        )}>
          {/* The day moves to its own line before it cuts the name short. */}
          <div className="col-span-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <span data-quote="" title={row.displayName} className="max-w-full truncate text-copy-15 font-semibold tracking-[-0.01em] text-primary">
              {row.displayName}
            </span>

            <span className="whitespace-nowrap text-copy-14 text-secondary">
              {waiting || unavailable ? null : isImpressions ? (
                row.impressions.through && (
                  <span title={row.impressions.quiet ? undefined : 'Google publishes a day’s searches two or three days later'}>30 days to {formatCalendarDay(row.impressions.through)}</span>
                )
              ) : isVisits ? (
                row.visits.sessions === null ? null
                  : visitsEnded(row.visits) ? <VisitsEnded visits={row.visits} /> : 'Last 30 days'
              ) : row.latestCheckAt ? (
                <time dateTime={row.latestCheckAt} title={formatSweepInstant(row.latestCheckAt)}>
                  {formatSweepDay(row.latestCheckAt)}
                </time>
              ) : (
                'Not checked'
              )}
            </span>
          </div>

          {waiting ? (
            <div className="col-span-2 h-11 w-28 animate-pulse rounded bg-(--picked)" aria-busy="true" />
          ) : unavailable ? (
            <span className="col-span-2 text-copy-15 text-caution">Could not load</span>
          ) : isImpressions ? (
            <ImpressionsFigure impressions={row.impressions} />
          ) : isVisits ? (
            row.visits.isPending ? (
              <div className="col-span-2 h-11 w-28 animate-pulse rounded bg-(--picked)" aria-busy="true" />
            ) : row.visits.failed ? (
              <span className="col-span-2 py-2 text-copy-15 text-caution">Visits could not load</span>
            ) : row.visits.sessions === null ? (
              <span className="col-span-2 py-2 text-copy-15 text-secondary">
                {!row.visits.connected ? 'Visits are not connected'
                  : visitsEnded(row.visits) ? <VisitsEnded visits={row.visits} /> : 'Visits are not synced yet'}
              </span>
            ) : (
              <div className="col-span-2 flex flex-wrap items-baseline gap-x-3">
                <span
                  className={cn('flex items-baseline gap-2 whitespace-nowrap text-primary tabular-nums', small ? 'text-heading-28' : 'text-heading-36')}
                  title={rateTitle}
                >
                  {formatNumber(row.visits.sessions)}
                  <span className="text-copy-15 font-normal tracking-normal text-secondary">visits</span>
                </span>
                <span className="ml-auto">
                  {visitsDelta && (
                    <DeltaBadge
                      direction={visitsDelta.direction}
                      text={visitsDelta.text}
                      real={visitsDelta.real}
                      title={visitsDelta.title}
                    />
                  )}
                </span>
              </div>
            )
          ) : (
            <div className="col-span-2 flex flex-wrap items-baseline gap-x-3">
              <span
                className={cn('flex items-baseline gap-2 whitespace-nowrap text-primary tabular-nums', small ? 'text-heading-28' : 'text-heading-36')}
                title={rateTitle}
              >
                {rate.rate === null ? 'Not measured' : formatPercent(rate.rate, RatioUnits.fraction)}
                <span className="sr-only"> · {rate.classLabel} queries</span>
                {rate.rate !== null && (
                  <span className="text-copy-15 font-normal tracking-normal text-secondary">
                    {metric === 'cited' ? 'cited' : 'mentioned'}
                  </span>
                )}
              </span>
              <span className="ml-auto">
                {delta?.unavailableText ? (
                  <span className="text-copy-14 text-secondary" title={delta.unavailableTitle}>
                    {delta.unavailableText}
                  </span>
                ) : delta ? (
                  delta.direction === 'none' ? (
                    <span className="text-copy-14 text-secondary" title={delta.title}>No change</span>
                  ) : (
                    <DeltaBadge
                      direction={delta.direction}
                      text={formatPointsLabel(delta.deltaFraction)}
                      real={delta.real}
                      title={delta.title}
                    />
                  )
                ) : null}
              </span>
              {otherDrop && (
                <span className="mt-1 flex w-full items-baseline justify-between gap-x-3 text-copy-14 text-secondary" title={otherDrop.title}>
                  <span className="min-w-0">
                    {otherDrop.queryClass === rate.queryClass ? null : `${CLASS_TITLE_WORD[otherDrop.queryClass]} `}
                    <span className="font-medium text-primary tabular-nums">{formatPercent(otherDrop.rate.rate, RatioUnits.fraction)}</span>
                    {` ${otherDrop.signal}`}
                  </span>
                  <DeltaBadge direction="down" text={formatPointsLabel(otherDrop.deltaFraction)} real />
                </span>
              )}
              {favorable && <span className="mt-1 w-full"><SentimentOverviewMetric value={row.item.sentiment} /></span>}
            </div>
          )}
        </div>

        {/* Cards in one row end on one line, also when one says more. */}
        <div className={cn('mt-auto', small ? 'pt-2' : 'pt-3')}>
          <OverviewSparkline
            points={sparkPoints}
            height={sparkHeight}
            // Teal counts citations, here as in the project's own reports.
            color={!isVisits && metric === 'cited' ? 'var(--cited)' : 'var(--you)'}
            isPending={waiting || (!unavailable && (isImpressions ? row.impressions.state === 'loading' : isVisits ? row.visits.isPending : row.reportPending))}
            isError={isImpressions ? row.impressions.state === 'failed' : isVisits ? row.visits.failed : row.reportError}
            retryLabel={`Retry ${isImpressions ? 'impressions' : isVisits ? 'visits' : 'trend'} for ${row.displayName}`}
            onRetry={isImpressions ? row.impressions.retry : isVisits ? row.visits.retry : row.retryReport}
          />
        </div>
      </Link>
      {/* Beside the card, not in it: the card is a link itself. It stands where the line would. */}
      {canConnect && (isImpressions ? row.impressions.state === 'not-connected' : isVisits && lacksVisits(row)) && (
        <div className={cn('pointer-events-none absolute bottom-0 left-0', small ? 'px-5' : 'px-6')} style={{ height: sparkHeight }}>
          <ConnectLink row={row} source={isImpressions ? 'search-console' : 'analytics'} />
        </div>
      )}
    </div>
  )
}

interface RowDestination {
  to: '/projects/$projectName' | '/projects/$projectName/activity' | '/projects/$projectName/search-console'
  params: { projectName: string }
  search?: { queryClass: 'branded' }
}

function OverviewTableRow({
  row,
  queryClass,
  canConnect,
  pendingSummary,
  showFavorable,
  showImpressions,
  canConnectSearch,
  onNavigate,
}: {
  row: ProjectRowVm
  /** Some project in the list has a branded sentiment figure. */
  showFavorable: boolean
  /** Some project in the list has Search Console. */
  showImpressions: boolean
  canConnectSearch: boolean
  queryClass: OverviewQueryClass
  canConnect: boolean
  pendingSummary: boolean
  onNavigate: (target: RowDestination) => void
}) {
  const unavailable = !pendingSummary && row.item.missingOverview
  const shownHeld = row.selectedMentionDelta?.real !== true && row.selectedCitationDelta?.real !== true
  const useOtherDropClass = row.isMeasured && shownHeld && row.otherRealDrop !== null
  const linkClass = useOtherDropClass && row.otherRealDrop ? row.otherRealDrop.queryClass : queryClass
  const destination: RowDestination = row.isMeasured || unavailable || isEmbed()
    ? {
        to: '/projects/$projectName',
        params: { projectName: row.name },
        search: row.hasBrandAlias && linkClass === QueryClasses.branded ? { queryClass: QueryClasses.branded } : undefined,
      }
    : {
        to: !row.visits.connected && row.impressions.state !== 'not-connected' ? '/projects/$projectName/search-console' : '/projects/$projectName/activity',
        params: { projectName: row.name },
      }

  const visitsDelta = visitsChangeDelta(row.visits)

  const sentiment = showsSentimentOverview(row.item.sentiment) ? row.item.sentiment.branded : null

  return (
    <tr
      className="group cursor-pointer transition-colors hover:bg-(--card)"
      onClick={(event) => {
        if (!shouldNavigateFromRowClick(event)) return
        onNavigate(destination)
      }}
    >
      <td className="h-[60px] border-b border-(--line-row) py-2 pr-4 align-middle">
        <div className="flex min-w-0 items-center gap-3.5">
          <span
            aria-hidden="true"
            className="grid size-8 shrink-0 place-items-center rounded-lg bg-(--picked) text-copy-13 font-semibold text-primary max-sm:hidden"
          >
            {projectInitials(row.displayName)}
          </span>
          <Link
            to={destination.to}
            params={destination.params}
            search={destination.search}
            data-quote=""
            title={row.displayName}
            className="shrink-0 max-w-[calc(100%-3rem)] wrap-anywhere text-copy-15 font-medium text-primary group-hover:underline group-hover:underline-offset-3 max-sm:max-w-full"
          >
            {row.displayName}
          </Link>
          {/* Beside a long name only its first letter would fit. Then it is left out. */}
          <span title={row.domain} className="@container hidden min-w-0 flex-1 text-copy-14 text-secondary @min-[1000px]:block">
            <span className="hidden truncate @min-[48px]:block">{row.domain}</span>
          </span>
        </div>
      </td>

      <td className="h-[60px] border-b border-(--line-row) pr-4 align-middle">
        {pendingSummary ? (
          <div className="h-4 w-12 animate-pulse rounded bg-(--picked)" aria-busy="true" />
        ) : unavailable ? (
          <span className="text-copy-14 text-caution">Could not load</span>
        ) : !row.isMeasured ? null : (
          <div className="flex flex-col gap-0.5 tabular-nums" title={buildRateTitle(row.selectedMention, 'mentioned')}>
            <span className="text-copy-15 font-medium text-primary">
              {row.selectedMention.rate === null ? (
                <span className="font-normal text-secondary">Not measured</span>
              ) : (
                formatPercent(row.selectedMention.rate, RatioUnits.fraction)
              )}
              <span className="sr-only"> · {row.selectedMention.classLabel} queries</span>
            </span>
            {row.selectedMentionDelta && row.selectedMentionDelta.direction !== 'none' && (
              <DeltaBadge
                direction={row.selectedMentionDelta.direction}
                text={formatPointsLabel(row.selectedMentionDelta.deltaFraction)}
                real={row.selectedMentionDelta.real}
                title={row.selectedMentionDelta.title}
              />
            )}
          </div>
        )}
      </td>

      <td className="h-[60px] border-b border-(--line-row) pr-4 align-middle">
        {pendingSummary ? (
          <div className="h-4 w-12 animate-pulse rounded bg-(--picked)" aria-busy="true" />
        ) : unavailable ? (
          <span className="text-copy-14 text-caution">Could not load</span>
        ) : !row.isMeasured ? null : (
          <div className="flex flex-col gap-0.5 tabular-nums" title={buildRateTitle(row.selectedCitation, 'cited')}>
            <span className="text-copy-15 font-medium text-primary">
              {row.selectedCitation.rate === null ? (
                <span className="font-normal text-secondary">Not measured</span>
              ) : (
                formatPercent(row.selectedCitation.rate, RatioUnits.fraction)
              )}
              <span className="sr-only"> · {row.selectedCitation.classLabel} queries</span>
            </span>
            {row.selectedCitationDelta && row.selectedCitationDelta.direction !== 'none' && (
              <DeltaBadge
                direction={row.selectedCitationDelta.direction}
                text={formatPointsLabel(row.selectedCitationDelta.deltaFraction)}
                real={row.selectedCitationDelta.real}
                title={row.selectedCitationDelta.title}
              />
            )}
          </div>
        )}
      </td>

      {showFavorable && (
        <td className="h-[60px] border-b border-(--line-row) pr-4 align-middle">
          {!pendingSummary && !unavailable && sentiment && (
            <div className="flex flex-col gap-0.5 tabular-nums">
              {showsFavorableShare(sentiment.coverage.judged)
                ? <span className="text-copy-15 font-medium text-primary">{sentiment.score.favorableDisplay}<span className="sr-only"> favorable, branded queries</span></span>
                : <span className="text-copy-14 text-secondary">Too few ratings<span className="sr-only">, branded queries</span></span>}
              <span className="text-copy-14 text-secondary">{sentiment.coverage.judged} {sentiment.coverage.judged === 1 ? 'rating' : 'ratings'}</span>
            </div>
          )}
        </td>
      )}

      {!isEmbed() && (
        <td className="h-[60px] border-b border-(--line-row) pr-4 align-middle">
          {row.visits.isPending ? (
            <div className="h-4 w-16 animate-pulse rounded bg-(--picked)" aria-busy="true" />
          ) : row.visits.failed ? (
            <div className="flex flex-col items-start gap-0.5">
              <span className="text-copy-14 text-caution">Could not load</span>
              <RetryButton label={`Retry visits for ${row.displayName}`} onRetry={row.visits.retry} />
            </div>
          ) : lacksVisits(row) ? (
            <div className="flex flex-col items-start gap-0.5">
              <span className="text-copy-14 text-secondary">Not connected</span>
              {canConnect && <ConnectLink row={row} short />}
            </div>
          ) : row.visits.sessions === null ? (
            <span className="text-copy-14 text-secondary">
              {visitsEnded(row.visits) ? <VisitsEnded visits={row.visits} /> : 'Not synced yet'}
            </span>
          ) : (
            <div className="flex flex-col gap-0.5 tabular-nums">
              <span className="text-copy-15 font-medium text-primary" title={`${row.visits.sessions.toLocaleString('en-US')} visits`}>
                {formatNumber(row.visits.sessions)}
              </span>
              {visitsEnded(row.visits) ? (
                <span className="text-copy-14 text-secondary"><VisitsEnded visits={row.visits} /></span>
              ) : visitsDelta ? (
                <DeltaBadge
                  direction={visitsDelta.direction}
                  text={visitsDelta.text}
                  real={visitsDelta.real}
                  title={visitsDelta.title}
                />
              ) : null}
            </div>
          )}
        </td>
      )}

      {showImpressions && (
        <td className="h-[60px] border-b border-(--line-row) py-1.5 pr-4 align-middle">
          <ImpressionsCell row={row} canConnect={canConnectSearch} />
        </td>
      )}

      <td className="h-[60px] border-b border-(--line-row) pr-4 align-middle">
        {pendingSummary ? (
          <div className="h-4 w-20 animate-pulse rounded bg-(--picked)" aria-busy="true" />
        ) : unavailable ? (
          <span className="text-copy-14 text-caution">Could not load</span>
        ) : !row.isMeasured || !row.latestCheckAt ? (
          <span className="text-copy-14 text-secondary">Not checked yet</span>
        ) : (
          <div className="flex flex-col gap-0.5">
            <time
              dateTime={row.latestCheckAt}
              title={formatSweepInstant(row.latestCheckAt)}
              className="text-copy-15 font-medium text-primary"
            >
              {formatSweepDay(row.latestCheckAt)}
            </time>
            {useOtherDropClass && row.otherRealDrop ? (
              <DeltaBadge
                direction="down"
                text={`${CLASS_TITLE_WORD[row.otherRealDrop.queryClass]} ${formatPointsLabel(row.otherRealDrop.deltaFraction)}${row.otherRealDrop.signal === 'cited' ? ' cited' : ''}`}
                real
                title={row.otherRealDrop.title}
              />
            ) : (row.selectedMentionDelta?.unavailableText || row.selectedCitationDelta?.unavailableText) ? (
              <span
                className="text-copy-14 text-secondary"
                title={row.selectedMentionDelta?.unavailableTitle ?? row.selectedCitationDelta?.unavailableTitle}
              >
                {row.selectedMentionDelta?.unavailableText ?? row.selectedCitationDelta?.unavailableText}
              </span>
            ) : (row.selectedMentionDelta?.previousDate || row.selectedCitationDelta?.previousDate) ? (
              <span className="text-copy-14 text-secondary">
                Change since {row.selectedMentionDelta?.previousDate ?? row.selectedCitationDelta?.previousDate}
              </span>
            ) : null}
          </div>
        )}
      </td>

      <td className="h-[60px] w-11 border-b border-(--line-row) p-0 text-right align-middle">
        <ChevronRight className="ml-auto size-4 text-secondary transition-colors group-hover:text-primary" aria-hidden="true" />
      </td>
    </tr>
  )
}
