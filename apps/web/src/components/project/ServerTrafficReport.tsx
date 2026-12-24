import { useEffect, useId, useMemo, useRef, useState, type Key, type KeyboardEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import {
  ArrowDownRight,
  ArrowUpRight,
  Plus,
} from 'lucide-react'
import {
  formatAxisNumber,
  formatCalendarDay,
  formatNumber,
  formatPercent,
  isRealDailyChange,
  RatioUnits,
  StatusIntegrations,
  TRAFFIC_PAGES_MAX_LIMIT,
  TrafficEventGroupFields,
  TrafficEventKinds,
  TrafficPagesSorts,
  TrafficSeriesGranularities,
  TrafficSourceStatuses,
  TrafficSourceTypes,
  type CloudRunTrafficSetup,
  type IntegrationStatusRow,
  type TrafficEventEntry,
  type TrafficPageEntry,
  type TrafficPagesSort,
  type TrafficSeriesGranularity,
} from '@canonry/canonry-contracts'
import type { TrafficSourceDetailDto } from '@canonry/canonry-api-client'
import {
  getApiV1ProjectsByNameOptions,
  getApiV1StatusOptions,
} from '@canonry/canonry-api-client/react-query'

import { heyClient, isEmbed, isPublicDemo } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { usePageChoice } from '../../hooks/use-page-choice.js'
import { useProjectNotes } from '../../hooks/use-project-notes.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { likelyFakeAgentHitsNote } from '../../lib/agent-trust-copy.js'
import { formatSweepDay, formatSweepHour, formatSweepInstant } from '../../lib/format-helpers.js'
import { prefersReducedMotion } from '../../lib/reduced-motion.js'
import { sourceUpdates } from '../../lib/source-updates.js'
import {
  eventKindLabel,
  filterTrafficEvents,
  identityOf,
  pathOf,
  trafficResultLabel,
} from '../../lib/traffic-event-filter.js'
import { cn } from '../../lib/utils.js'
import {
  LatestSyncSection,
  SyncNowButton,
  trafficSyncSummary,
} from '../../pages/TrafficSourceDetailPage.js'
import {
  useServerTrafficEvents,
  useServerTrafficEventsInfinite,
  useServerTrafficPagesInfinite,
  useServerTrafficStatus,
  useSyncServerTrafficSource,
} from '../../queries/server-traffic.js'
import { AccessLogImportButton } from '../server-traffic/AccessLogImportForm.js'
import { ConnectSourceDrawer } from '../server-traffic/ConnectSourceDrawer.js'
import { TRAFFIC_SOURCE_NAMES } from '../server-traffic/TrafficSourceTable.js'
import {
  CartesianGrid,
  CHART_AXIS_STROKE,
  CHART_AXIS_TICK,
  CHART_GRID_STROKE,
  CHART_NEUTRAL,
  ComposedChart,
  connectNullsPolicy,
  filterNotesInRange,
  formatChartDateLabel,
  formatChartDateTick,
  Line,
  RechartsTooltip,
  ReferenceLine,
  ResponsiveContainer,
  TeamNoteMarkers,
  teamNotesToWhyItems,
  v8TooltipClassName,
  WhyList,
  XAxis,
  YAxis,
} from '../shared/ChartPrimitives.js'
import { CountTabs, type CountTab } from '../shared/CountTabs.js'
import { DataTableSearch, ShowMoreRows } from '../shared/DataTableControls.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { PageHead } from './page-head.js'
import { PeriodMenu } from '../shared/PeriodMenu.js'
import { RankedList, type RankedListItem } from '../shared/RankedList.js'
import { SortableHeader, nextSort, type TableSort } from '../shared/SortableHeader.js'
import type { TrendCardChange } from '../shared/TrendCard.js'
import { Button } from '../ui/button.js'

export type TrafficWindow = '24h' | '7d' | '30d' | '90d'
export const TRAFFIC_WINDOWS: readonly TrafficWindow[] = ['24h', '7d', '30d', '90d']

export type ServerTrafficMetricKey =
  | 'crawlerContentHits'
  | 'aiUserFetchHits'
  | 'aiReferralLandedHits'

type ServerTrafficListTab = 'pages' | 'missing' | 'requests'
type PagesCountKey = 'crawls' | 'fetches' | 'arrivals'
type PagesSortKey = 'path' | PagesCountKey
type MissingSortKey = 'path' | 'hits'

export interface ServerTrafficReportProps {
  projectName: string
  projectDomain?: string | null
  trafficWindow?: string
  onTrafficWindowChange?: (next: TrafficWindow) => void
  initialCloudRunTarget?: CloudRunTrafficSetup
  hasPageTitle?: boolean
}

const HOUR_MS = 3_600_000
const TWO_DAYS_MS = 2 * 86_400_000
const INITIAL_VISIBLE_ROWS = 10
const REQUESTS_PAGE_SIZE = 100
const RAIL_COLLAPSED_COUNT = 5

const AI_TRAFFIC_KINDS = [
  TrafficEventKinds.crawler,
  TrafficEventKinds['ai-user-fetch'],
  TrafficEventKinds['ai-referral'],
].join(',')

const WINDOW_HOURS: Record<TrafficWindow, number> = {
  '24h': 24,
  '7d': 7 * 24,
  '30d': 30 * 24,
  '90d': 90 * 24,
}

const WINDOW_WORDS: Record<TrafficWindow, string> = {
  '24h': '24 hours',
  '7d': '7 days',
  '30d': '30 days',
  '90d': '90 days',
}

const METRIC_LABELS: Record<ServerTrafficMetricKey, string> = {
  crawlerContentHits: 'Content crawls',
  aiUserFetchHits: 'Pages opened for an answer',
  aiReferralLandedHits: 'Arrivals from AI assistants',
}

const METRIC_ORDER: readonly ServerTrafficMetricKey[] = [
  'crawlerContentHits',
  'aiUserFetchHits',
  'aiReferralLandedHits',
]

function isTrafficWindow(value: string | undefined): value is TrafficWindow {
  return value === '24h' || value === '7d' || value === '30d' || value === '90d'
}

function formatNameList(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? ''
  if (names.length === 2) return `${names[0]} and ${names[1]}`
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
}

function formatHourTick(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleTimeString('en-US', { hour: 'numeric' })
}

function formatPagePath(path: string): string {
  return path === '(not set)' ? 'Page not recorded' : path
}

function formatCrawlerVerification(status: string, operator: string): string {
  if (status === 'verified') return `IP on ${operator}’s published list`
  if (status === 'claimed_unverified') return 'Unverified user-agent claim'
  return 'Unverified AI-like behavior'
}

function describeRequestWho(event: TrafficEventEntry): string {
  switch (event.kind) {
    case TrafficEventKinds.crawler:
      return `${event.operator}’s crawler · ${formatCrawlerVerification(event.verificationStatus, event.operator)}`
    case TrafficEventKinds['ai-user-fetch']:
      return `${event.operator}, opening the page to answer someone`
    case TrafficEventKinds['ai-referral']:
      return `A person who clicked a link in ${event.product}`
    case TrafficEventKinds['social-referral']:
      return `A person who clicked a link in ${event.platform}`
  }
}

function buildNumberChange(options: {
  current: number
  previous: number | undefined
  coverageStart: string | null | undefined
  countingChangedAt: string | null | undefined
  previousSinceIso: string
  previousAvailable: boolean
  basis: string
}): { change: TrendCardChange; noteTitle?: string } {
  const {
    current,
    previous,
    coverageStart,
    countingChangedAt,
    previousSinceIso,
    previousAvailable,
    basis,
  } = options

  const prevSinceMs = Date.parse(previousSinceIso)
  if (countingChangedAt && Date.parse(countingChangedAt) > prevSinceMs) {
    const label = formatSweepDay(countingChangedAt)
    return {
      change: { kind: 'note', text: `Counting changed ${label}` },
      noteTitle: 'Canonry changed how it counts these, so the two periods can’t be compared',
    }
  }

  if (!coverageStart) {
    return { change: { kind: 'note', text: 'No earlier data' } }
  }
  if (Date.parse(coverageStart) > prevSinceMs) {
    return { change: { kind: 'note', text: `Since ${formatSweepDay(coverageStart)}` } }
  }
  if (!previousAvailable || previous === undefined) {
    return { change: { kind: 'note', text: 'No earlier data' } }
  }
  if (previous === 0) {
    return { change: { kind: 'note', text: 'Was 0' } }
  }

  const pct = ((current - previous) / previous) * 100
  if (Math.abs(pct) > 999) {
    return { change: { kind: 'note', text: `Was ${previous.toLocaleString('en-US')}` } }
  }

  const rounded = Math.round(Math.abs(pct))
  const amount = current !== previous && rounded === 0 ? '<1%' : `${rounded}%`
  const direction = current > previous ? 'up' : current < previous ? 'down' : 'flat'
  const tone = !isRealDailyChange(previous, current)
    ? 'neutral'
    : current > previous
      ? 'better'
      : 'worse'

  return {
    change: { kind: 'delta', amount, direction, tone, basis },
  }
}

/** The three counts of a page's row, as the table shows them. */
const PAGE_COUNTS: Record<PagesCountKey, (row: TrafficPageEntry) => number> = {
  crawls: (row) => (row.aiCrawlerHits ?? 0) + (row.searchEngineCrawlerHits ?? 0),
  fetches: (row) => row.aiUserFetchHits ?? 0,
  arrivals: (row) => row.aiReferralArrivals ?? 0,
}
const PAGE_COLUMNS: readonly { key: PagesSortKey; label: string }[] = [
  { key: 'path', label: 'Page' },
  { key: 'crawls', label: 'Read by crawlers' },
  { key: 'fetches', label: 'Opened for an answer' },
  { key: 'arrivals', label: 'Arrivals' },
]

/** The pages list opens on the number picked above it. */
function pagesColumnForMetric(metric: ServerTrafficMetricKey): PagesCountKey {
  switch (metric) {
    case 'crawlerContentHits': return 'crawls'
    case 'aiUserFetchHits': return 'fetches'
    case 'aiReferralLandedHits': return 'arrivals'
  }
}

function comparePaths(a: { path: string }, b: { path: string }, dir: 'asc' | 'desc' = 'asc'): number {
  return dir === 'asc' ? a.path.localeCompare(b.path) : b.path.localeCompare(a.path)
}

/** Strongest first. Pages that tie rank by everything AI companies and their readers did there, then by address. */
function comparePages({ key, dir }: TableSort<PagesSortKey>) {
  const all = (row: TrafficPageEntry) => PAGE_COUNTS.crawls(row) + PAGE_COUNTS.fetches(row) + PAGE_COUNTS.arrivals(row)
  return (a: TrafficPageEntry, b: TrafficPageEntry): number => {
    if (key === 'path') return comparePaths(a, b, dir)
    const count = PAGE_COUNTS[key]
    return (dir === 'asc' ? count(a) - count(b) : count(b) - count(a)) || all(b) - all(a) || comparePaths(a, b)
  }
}

function pagesSortForMetric(metric: ServerTrafficMetricKey): TrafficPagesSort {
  switch (metric) {
    case 'crawlerContentHits':
      return TrafficPagesSorts.crawls
    case 'aiUserFetchHits':
      return TrafficPagesSorts['user-fetches']
    case 'aiReferralLandedHits':
      return TrafficPagesSorts.arrivals
  }
}

function pickLatestSyncInstant(sources: readonly TrafficSourceDetailDto[]): string | null {
  let latest: string | null = null
  let latestMs = Number.NEGATIVE_INFINITY
  for (const source of sources) {
    if (!source.lastSyncedAt) continue
    const ms = Date.parse(source.lastSyncedAt)
    if (Number.isFinite(ms) && ms > latestMs) {
      latestMs = ms
      latest = source.lastSyncedAt
    }
  }
  return latest
}

function pickStaleTrafficNote(
  integrations: readonly IntegrationStatusRow[] | undefined,
  sources: readonly TrafficSourceDetailDto[],
): { label: string; text: string } | null {
  if (!integrations || integrations.length === 0) return null
  const byId = new Map(sources.map((source) => [source.id, source]))
  let chosen: {
    ms: number
    dateText: string
    sourceName: string
  } | null = null

  for (const row of integrations) {
    if (row.integration !== StatusIntegrations.traffic) continue
    const source = row.sourceId ? byId.get(row.sourceId) : undefined
    if (source?.sourceType === TrafficSourceTypes['generic-log']) continue
    if (sourceUpdates(row).state !== 'stopped') continue

    const instant = row.lastSuccessAt ?? row.latestRunAt
    const dateText = instant
      ? formatSweepDay(instant)
      : row.dataThrough
        ? formatCalendarDay(row.dataThrough)
        : null
    if (!dateText) continue

    const ms = instant ? Date.parse(instant) : Number.NEGATIVE_INFINITY
    const sourceName = source
      ? (TRAFFIC_SOURCE_NAMES[source.sourceType] ?? source.displayName)
      : (row.label || 'Server')
    if (!chosen || ms > chosen.ms) {
      chosen = { ms, dateText, sourceName }
    }
  }

  if (!chosen) return null
  const label = `Stopped ${chosen.dateText}`
  return {
    label,
    text: `${label}. ${chosen.sourceName} logs were last read ${chosen.dateText}`,
  }
}

interface TrafficChartPoint {
  bucket: string
  label: string
  value: number | null
  partial: boolean
}

interface TrafficChartRow extends TrafficChartPoint {
  /** The value of a day or hour the logs cover in full. */
  whole: number | null
  /** The same value again under the name of each dashed piece it is on. */
  [piece: `part${number}`]: number | null
}

/**
 * Today is not over, and logs can start or stop inside a day, so such a day is no drop. The solid
 * line runs through the full ones, and a dashed piece joins each part day to the reading on either side.
 */
function drawPartDaysApart(points: readonly TrafficChartPoint[]): { rows: TrafficChartRow[]; pieces: `part${number}`[] } {
  const rows: TrafficChartRow[] = points.map(point => ({ ...point, whole: point.partial ? null : point.value }))
  const read = rows.filter(row => row.value !== null)
  const pieces: `part${number}`[] = []
  for (const [index, row] of read.entries()) {
    if (!row.partial) continue
    if (!read[index - 1]?.partial) pieces.push(`part${pieces.length}`)
    for (const joined of read.slice(Math.max(0, index - 1), index + 2)) joined[pieces.at(-1)!] = joined.value
  }
  return { rows, pieces }
}

/** A hollow dot on each part day, and none on the full days a dashed piece starts or ends at. */
function partDayDot({ cx, cy, key, payload }: { cx?: number; cy?: number; key?: Key | null; payload?: TrafficChartRow }) {
  return payload?.partial && cx !== undefined && cy !== undefined
    ? <circle key={key} cx={cx} cy={cy} r={3.5} fill="var(--ds-background-100)" stroke="var(--you)" strokeWidth={2} />
    : <g key={key} />
}

function TrafficChartTooltip({
  active,
  payload,
  metricLabel,
  notes,
}: {
  active?: boolean
  payload?: ReadonlyArray<{ payload?: TrafficChartPoint }>
  metricLabel: string
  notes: readonly { id: string; occurredOn: string; body: string }[]
}) {
  const row = payload?.[0]?.payload
  if (!active || !row) return null
  const matchingNotes = notes.filter((note) => note.occurredOn === row.bucket)
  return (
    <div className={v8TooltipClassName}>
      <p className="mb-1.5 font-semibold text-primary">{metricLabel}</p>
      <p className="flex items-center justify-between gap-6">
        <span className="text-secondary">
          {row.label}
          {row.partial ? ' · Partial' : ''}
        </span>
        <span className="tabular-nums text-primary">
          {row.value === null ? 'Not measured' : row.value.toLocaleString('en-US')}
        </span>
      </p>
      {matchingNotes.length > 0 && (
        <div className="mt-2 border-t border-(--line-row) pt-2">
          <WhyList items={teamNotesToWhyItems(matchingNotes)} />
        </div>
      )}
    </div>
  )
}

function SourceSyncFooterItem({
  projectName,
  source,
}: {
  projectName: string
  source: TrafficSourceDetailDto
}) {
  const sync = useSyncServerTrafficSource(projectName, source.id)
  const [syncError, setSyncError] = useState<string | null>(null)
  const [syncResult, setSyncResult] = useState<string | null>(null)

  const handleSync = async () => {
    setSyncError(null)
    setSyncResult(null)
    try {
      const result = await sync.mutateAsync({ sinceMinutes: 60 })
      setSyncResult(trafficSyncSummary(result))
    } catch (error) {
      setSyncError(extractErrorMessage(error))
    }
  }

  const action = source.sourceType === TrafficSourceTypes['generic-log']
    ? <AccessLogImportButton projectName={projectName} />
    : (
      <SyncNowButton
        sourceType={source.sourceType}
        canSync
        pending={sync.isPending}
        onSync={() => { void handleSync() }}
      />
    )

  return (
    <div className="space-y-3 border-t border-(--line-row) pt-6">
      <h3 className="text-copy-15-strong text-primary">{source.displayName}</h3>
      {syncError ? (
        <p role="alert" className="text-copy-14 text-negative">{syncError}</p>
      ) : null}
      {syncResult ? (
        <p role="status" className="text-copy-14 text-positive">{syncResult}</p>
      ) : null}
      <LatestSyncSection detail={source} canSync action={action} />
    </div>
  )
}

function TrafficReportSkeleton() {
  return (
    <div aria-busy="true" className="space-y-8">
      <span className="sr-only" role="status">Loading server traffic…</span>
      <div className="flex flex-wrap gap-10 border-b border-(--line-row) pb-6">
        {[1, 2, 3].map((idx) => (
          <div key={idx} className="space-y-2">
            <div className="h-4 w-32 animate-pulse rounded bg-(--card)" />
            <div className="h-10 w-24 animate-pulse rounded bg-(--card)" />
            <div className="h-4 w-28 animate-pulse rounded bg-(--card)" />
          </div>
        ))}
      </div>
      <div className="grid grid-cols-1 gap-10 min-[960px]:grid-cols-[minmax(0,1fr)_344px] min-[960px]:gap-16">
        <div className="h-[336px] animate-pulse rounded-xl bg-(--card)" />
        <div className="space-y-3">
          {[1, 2, 3, 4, 5].map((idx) => (
            <div key={idx} className="h-11 animate-pulse rounded-lg bg-(--card)" />
          ))}
        </div>
      </div>
    </div>
  )
}

export function ServerTrafficReport({
  projectName,
  projectDomain: providedDomain,
  trafficWindow: requestedWindow,
  onTrafficWindowChange,
  initialCloudRunTarget,
  hasPageTitle = false,
}: ServerTrafficReportProps) {
  const { canWrite } = useAccount()
  const embedded = isEmbed()
  const canConnect = canWrite && !embedded && !isPublicDemo()
  const animate = !prefersReducedMotion()

  const [localWindow, setLocalWindow] = usePageChoice<TrafficWindow | ''>('trafficPeriod', '', TRAFFIC_WINDOWS)
  const [selectedMetric, setSelectedMetric] = usePageChoice<ServerTrafficMetricKey>('trafficShow', 'crawlerContentHits', METRIC_ORDER)
  const [railExpanded, setRailExpanded] = useState(false)
  const [activeTab, setActiveTab] = usePageChoice<ServerTrafficListTab>('trafficList', 'pages', ['pages', 'missing', 'requests'])
  const [searchQuery, setSearchQuery] = useState('')
  const [visibleRowsLimit, setVisibleRowsLimit] = useState(INITIAL_VISIBLE_ROWS)
  const [pickedPagesSort, setPickedPagesSort] = useState<TableSort<PagesSortKey> | null>(null)
  const [missingSort, setMissingSort] = useState<TableSort<MissingSortKey>>({ key: 'hits', dir: 'desc' })
  const [connectOpen, setConnectOpen] = useState(initialCloudRunTarget !== undefined)

  const connectOpener = useRef<HTMLButtonElement | null>(null)
  const showMoreBtnRef = useRef<HTMLButtonElement | null>(null)
  const firstNewRowRef = useRef<HTMLTableRowElement | null>(null)
  const pendingFocusNewRowRef = useRef<number | null>(null)
  const numbersTabId = useId().replace(/:/g, '')
  const listTabId = useId().replace(/:/g, '')

  const projectQuery = useQuery({
    ...getApiV1ProjectsByNameOptions({ client: heyClient, path: { name: projectName } }),
    enabled: Boolean(projectName) && providedDomain === undefined,
  })
  const domain = providedDomain ?? projectQuery.data?.canonicalDomain ?? null

  const sourcesQuery = useServerTrafficStatus(projectName)
  const allSources = sourcesQuery.data?.sources ?? []
  const activeSources = useMemo(
    () => allSources.filter((source) => source.status !== TrafficSourceStatuses.archived),
    [allSources],
  )
  const subtitleSources = useMemo(() => {
    const nonPaused = activeSources.filter((source) => source.status !== TrafficSourceStatuses.paused)
    return nonPaused.length > 0 ? nonPaused : activeSources
  }, [activeSources])

  const statusQuery = useQuery({
    ...getApiV1StatusOptions({ client: heyClient }),
    enabled: !embedded && !isPublicDemo(),
    retry: false,
  })
  const staleNote = useMemo(() => {
    const projects = statusQuery.data?.projects ?? []
    const current = projects.find((item) => item.project === projectName)
    return pickStaleTrafficNote(current?.integrations, activeSources)
  }, [statusQuery.data, projectName, activeSources])

  // Snap window boundaries to whole UTC hours so /traffic/events and /traffic/pages align.
  const explicitWindow = isTrafficWindow(requestedWindow) ? requestedWindow : localWindow || null
  const provisionalWindow: TrafficWindow = explicitWindow ?? '30d'
  const provisionalSpanHours = WINDOW_HOURS[provisionalWindow]

  const hourAnchorMs = useMemo(
    () => Math.floor(Date.now() / HOUR_MS) * HOUR_MS,
    [projectName, explicitWindow],
  )

  const provisionalRange = useMemo(() => {
    const untilMs = hourAnchorMs
    const sinceMs = untilMs - (provisionalSpanHours - 1) * HOUR_MS
    return { since: new Date(sinceMs).toISOString(), until: new Date(untilMs).toISOString() }
  }, [hourAnchorMs, provisionalSpanHours])

  const provisionalGranularity: TrafficSeriesGranularity = provisionalWindow === '24h'
    ? TrafficSeriesGranularities.hour
    : TrafficSeriesGranularities.day

  const coverageProbeQuery = useServerTrafficEvents(
    projectName,
    {
      kind: AI_TRAFFIC_KINDS,
      range: provisionalRange,
      granularity: provisionalGranularity,
      limit: 1,
    },
    { enabled: activeSources.length > 0, keepPreviousData: true },
  )

  const coverageStart = coverageProbeQuery.data?.series.coverageStart ?? null
  const effectiveWindow: TrafficWindow = useMemo(() => {
    if (explicitWindow) return explicitWindow
    if (coverageStart) {
      const ageMs = Date.now() - Date.parse(coverageStart)
      if (Number.isFinite(ageMs) && ageMs < TWO_DAYS_MS) return '24h'
    }
    return '30d'
  }, [explicitWindow, coverageStart])

  const spanHours = WINDOW_HOURS[effectiveWindow]
  const granularity: TrafficSeriesGranularity = effectiveWindow === '24h'
    ? TrafficSeriesGranularities.hour
    : TrafficSeriesGranularities.day

  const { currentRange, previousRange } = useMemo(() => {
    const untilMs = hourAnchorMs
    const sinceMs = untilMs - (spanHours - 1) * HOUR_MS
    const prevUntilMs = sinceMs - HOUR_MS
    const prevSinceMs = sinceMs - spanHours * HOUR_MS
    return {
      currentRange: {
        since: new Date(sinceMs).toISOString(),
        until: new Date(untilMs).toISOString(),
      },
      previousRange: {
        since: new Date(prevSinceMs).toISOString(),
        until: new Date(prevUntilMs).toISOString(),
      },
    }
  }, [hourAnchorMs, spanHours])

  const eventsQuery = useServerTrafficEvents(
    projectName,
    {
      kind: AI_TRAFFIC_KINDS,
      range: currentRange,
      granularity,
      limit: 1,
    },
    { enabled: activeSources.length > 0, keepPreviousData: true },
  )

  const hasRecordedEarlierWindow = Boolean(
    eventsQuery.data?.series.coverageStart
      && Date.parse(eventsQuery.data.series.coverageStart) <= Date.parse(previousRange.since),
  )

  const prevEventsQuery = useServerTrafficEvents(
    projectName,
    {
      kind: AI_TRAFFIC_KINDS,
      range: previousRange,
      limit: 1,
    },
    { enabled: activeSources.length > 0 && hasRecordedEarlierWindow },
  )

  // Rail group query: `groupBy=operator` for crawlers (with pathClass=content) & user fetches;
  // `groupBy=agent` for AI-assistant arrivals so "Where they came from" lists assistants.
  const railKind = selectedMetric === 'crawlerContentHits'
    ? TrafficEventKinds.crawler
    : selectedMetric === 'aiUserFetchHits'
      ? TrafficEventKinds['ai-user-fetch']
      : TrafficEventKinds['ai-referral']
  const railGroupBy = selectedMetric === 'aiReferralLandedHits'
    ? TrafficEventGroupFields.agent
    : TrafficEventGroupFields.operator

  const railQuery = useServerTrafficEvents(
    projectName,
    {
      kind: railKind,
      groupBy: railGroupBy,
      ...(selectedMetric === 'crawlerContentHits' ? { pathClass: 'content' } : {}),
      range: currentRange,
      limit: 500,
    },
    { enabled: activeSources.length > 0, keepPreviousData: true },
  )

  // List queries
  const pagesQuery = useServerTrafficPagesInfinite(
    projectName,
    {
      range: currentRange,
      pathClass: 'content',
      sort: pagesSortForMetric(selectedMetric),
      limit: TRAFFIC_PAGES_MAX_LIMIT,
    },
    { enabled: activeSources.length > 0 },
  )

  const missingQuery = useServerTrafficEvents(
    projectName,
    {
      kind: `${TrafficEventKinds.crawler},${TrafficEventKinds['ai-user-fetch']}`,
      status: '404,410',
      groupBy: `${TrafficEventGroupFields.path},${TrafficEventGroupFields.status}`,
      range: currentRange,
      limit: 5000,
    },
    { enabled: activeSources.length > 0 },
  )

  const requestsQuery = useServerTrafficEventsInfinite(
    projectName,
    {
      kind: AI_TRAFFIC_KINDS,
      range: currentRange,
      limit: REQUESTS_PAGE_SIZE,
    },
    { enabled: activeSources.length > 0 },
  )

  const notesQuery = useProjectNotes(projectName, {
    enabled: activeSources.length > 0 && granularity === TrafficSeriesGranularities.day && !isPublicDemo(),
    clientVisible: embedded ? true : undefined,
  })
  const projectNotes = notesQuery.data?.notes ?? []

  const handleWindowChange = (next: TrafficWindow) => {
    setLocalWindow(next)
    setRailExpanded(false)
    setVisibleRowsLimit(INITIAL_VISIBLE_ROWS)
    onTrafficWindowChange?.(next)
  }

  const handleMetricSelect = (next: ServerTrafficMetricKey) => {
    setSelectedMetric(next)
    setRailExpanded(false)
    setPickedPagesSort(null)
  }

  const sortPagesBy = (key: PagesSortKey) => {
    setPickedPagesSort(nextSort(pagesSort, key, key === 'path' ? 'asc' : 'desc'))
    setVisibleRowsLimit(INITIAL_VISIBLE_ROWS)
  }

  const sortMissingBy = (key: MissingSortKey) => {
    setMissingSort((current) => nextSort(current, key, key === 'path' ? 'asc' : 'desc'))
    setVisibleRowsLimit(INITIAL_VISIBLE_ROWS)
  }

  const handleTabChange = (next: ServerTrafficListTab) => {
    setActiveTab(next)
    setSearchQuery('')
    setVisibleRowsLimit(INITIAL_VISIBLE_ROWS)
  }

  const handleSearchChange = (next: string) => {
    setSearchQuery(next)
    setVisibleRowsLimit(INITIAL_VISIBLE_ROWS)
  }

  // Derive subtitle window text
  const report = eventsQuery.data
  const sourceNamesText = useMemo(() => {
    const names = [...new Set(
      subtitleSources.map((source) => TRAFFIC_SOURCE_NAMES[source.sourceType] ?? source.displayName),
    )]
    return formatNameList(names)
  }, [subtitleSources])

  const windowSpanText = useMemo(() => {
    if (effectiveWindow === '24h') {
      const nowIso = new Date().toISOString()
      const recordedThrough = report?.series.recordedThrough
      const endIso = recordedThrough
        && Date.parse(recordedThrough) >= Date.parse(currentRange.since)
        && Date.parse(recordedThrough) <= Date.now()
        ? recordedThrough
        : nowIso
      return `${formatSweepInstant(currentRange.since)} to ${formatSweepInstant(endIso)}`
    }
    const startDay = report?.series.points[0]?.bucket ?? currentRange.since.slice(0, 10)
    const endDay = report?.series.points.at(-1)?.bucket ?? currentRange.until.slice(0, 10)
    return `${formatCalendarDay(startDay)} to ${formatCalendarDay(endDay)}`
  }, [effectiveWindow, report, currentRange.since, currentRange.until])

  const comparedNoteText = useMemo(() => {
    if (!hasRecordedEarlierWindow || !prevEventsQuery.data) return null
    return effectiveWindow === '24h'
      ? 'Compared with the 24 hours before'
      : `Compared with the ${WINDOW_WORDS[effectiveWindow]} before`
  }, [hasRecordedEarlierWindow, prevEventsQuery.data, effectiveWindow])

  // Build 3 numbers
  const totals = report?.totals
  const prevTotals = prevEventsQuery.data?.totals
  const prevAvailable = Boolean(hasRecordedEarlierWindow && prevEventsQuery.data)
  const changeBasis = effectiveWindow === '24h'
    ? 'from the 24 hours before'
    : `from the ${WINDOW_WORDS[effectiveWindow]} before`

  const numberItems = useMemo(() => {
    const crawlerVal = totals?.crawlerContentHits ?? 0
    const fetchVal = totals?.aiUserFetchHits ?? 0
    const referralVal = totals?.aiReferralLandedHits ?? 0

    const crawlerHelp = totals
      ? `Content and document paths only. Excludes sitemap ${totals.crawlerSegments.sitemap.toLocaleString('en-US')}, robots ${totals.crawlerSegments.robots.toLocaleString('en-US')}, assets ${totals.crawlerSegments.asset.toLocaleString('en-US')}, and ${totals.crawlerSegments.other.toLocaleString('en-US')} other requests such as feeds, API paths, or downloads. Total crawler hits: ${totals.crawlerHits.toLocaleString('en-US')}.`
      : 'Content and document paths only.'

    const likelyFakeHits = totals?.aiUserFetchLikelyFakeHits
    const fetchHelp = `Pages an AI assistant opened while it answered someone, such as ChatGPT-User and Perplexity-User.${
      likelyFakeHits !== undefined && likelyFakeHits > 0
        ? ` ${likelyFakeAgentHitsNote(likelyFakeHits)}`
        : ''
    }`

    const redirected = totals?.aiReferralRedirectedHits ?? 0
    const referralHelp = `Visits by people who clicked a link in an AI assistant’s answer, known by the site they came from.${
      totals
        ? ` Excludes ${redirected.toLocaleString('en-US')} ${redirected === 1 ? 'request' : 'requests'} answered with a redirect: a hop is not an arrival.`
        : ''
    }`

    const crawlerChange = buildNumberChange({
      current: crawlerVal,
      previous: prevTotals?.crawlerContentHits,
      coverageStart: report?.series.coverageStart,
      countingChangedAt: null,
      previousSinceIso: previousRange.since,
      previousAvailable: prevAvailable,
      basis: changeBasis,
    })

    const fetchChange = buildNumberChange({
      current: fetchVal,
      previous: prevTotals?.aiUserFetchHits,
      coverageStart: report?.series.coverageStart,
      countingChangedAt: report?.series.aiUserFetchCountingChangedAt,
      previousSinceIso: previousRange.since,
      previousAvailable: prevAvailable,
      basis: changeBasis,
    })

    const referralChange = buildNumberChange({
      current: referralVal,
      previous: prevTotals?.aiReferralLandedHits,
      coverageStart: report?.series.coverageStart,
      countingChangedAt: report?.series.aiReferralCountingChangedAt,
      previousSinceIso: previousRange.since,
      previousAvailable: prevAvailable,
      basis: changeBasis,
    })

    return [
      {
        key: 'crawlerContentHits' as const,
        label: METRIC_LABELS.crawlerContentHits,
        help: crawlerHelp,
        value: crawlerVal,
        ...crawlerChange,
      },
      {
        key: 'aiUserFetchHits' as const,
        label: METRIC_LABELS.aiUserFetchHits,
        help: fetchHelp,
        value: fetchVal,
        ...fetchChange,
      },
      {
        key: 'aiReferralLandedHits' as const,
        label: METRIC_LABELS.aiReferralLandedHits,
        help: referralHelp,
        value: referralVal,
        ...referralChange,
      },
    ]
  }, [totals, prevTotals, report, previousRange.since, prevAvailable, changeBasis])

  // Build chart data
  const partialBucketSet = useMemo(
    () => new Set(report?.series.partialBuckets ?? []),
    [report?.series.partialBuckets],
  )

  const chartPoints = useMemo<TrafficChartPoint[]>(() => {
    const rawPoints = report?.series.points ?? []
    return rawPoints.map((point) => {
      const measured = point.measured !== false
      const value = !measured
        ? null
        : selectedMetric === 'crawlerContentHits'
          ? point.crawlerContentHits
          : selectedMetric === 'aiUserFetchHits'
            ? point.aiUserFetchHits
            : point.aiReferralLandedHits
      const label = granularity === TrafficSeriesGranularities.hour
        ? formatSweepHour(point.bucket)
        : formatChartDateLabel(point.bucket)
      return {
        bucket: point.bucket,
        label,
        value,
        partial: measured && partialBucketSet.has(point.bucket),
      }
    })
  }, [report?.series.points, selectedMetric, granularity, partialBucketSet])
  const drawn = useMemo(() => drawPartDaysApart(chartPoints), [chartPoints])

  const firstMeasuredIndex = useMemo(
    () => chartPoints.findIndex((point) => point.value !== null),
    [chartPoints],
  )
  const measuredCount = useMemo(
    () => chartPoints.filter((point) => point.value !== null).length,
    [chartPoints],
  )
  const visibleDailyNotes = useMemo(() => {
    if (granularity !== TrafficSeriesGranularities.day || chartPoints.length === 0) return []
    const first = chartPoints[0]?.bucket
    const last = chartPoints.at(-1)?.bucket
    if (!first || !last) return []
    return filterNotesInRange(projectNotes, { axisType: 'date', range: [first, last] })
  }, [granularity, chartPoints, projectNotes])

  // Build Rail items
  const railEntries = useMemo(() => {
    const entries = railQuery.data?.groups?.entries ?? []
    const tally = new Map<string, number>()
    for (const entry of entries) {
      const name = selectedMetric === 'aiReferralLandedHits'
        ? (entry.agent || entry.operator || 'Unknown')
        : (entry.operator || entry.agent || 'Unknown')
      const count = selectedMetric === 'aiReferralLandedHits'
        ? (entry.landedHits ?? entry.hits)
        : entry.hits
      if (count <= 0) continue
      tally.set(name, (tally.get(name) ?? 0) + count)
    }
    return [...tally.entries()]
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  }, [railQuery.data?.groups?.entries, selectedMetric])

  const railMaxCount = railEntries[0]?.[1] ?? 0
  const railItems = useMemo<RankedListItem[]>(() => {
    const slice = railExpanded ? railEntries : railEntries.slice(0, RAIL_COLLAPSED_COUNT)
    return slice.map(([name, count]) => ({
      key: name,
      label: name,
      value: count.toLocaleString('en-US'),
      ratio: railMaxCount > 0 ? count / railMaxCount : 0,
      interactive: false,
    }))
  }, [railEntries, railExpanded, railMaxCount])

  const firstPagesBatch = pagesQuery.data?.pages[0]
  const verifiedShareInfo = useMemo(() => {
    if (selectedMetric !== 'crawlerContentHits') return null
    const traffic = firstPagesBatch?.traffic
    if (!traffic || traffic.aiCrawlerVerifiedHits === null || !traffic.aiCrawlerHits) {
      return null
    }
    const pct = formatPercent(traffic.aiCrawlerVerifiedHits / traffic.aiCrawlerHits, RatioUnits.fraction)
    return {
      text: `${pct} of AI crawler reads verified`,
      help: 'A read is verified when its sender’s address is on the list that company publishes. The rest only say they come from that company.',
    }
  }, [selectedMetric, firstPagesBatch?.traffic])

  // Build bottom list data: Pages, Missing pages, Requests
  const metricColumn = pagesColumnForMetric(selectedMetric)
  const pagesSort = useMemo<TableSort<PagesSortKey>>(
    () => pickedPagesSort ?? { key: metricColumn, dir: 'desc' },
    [pickedPagesSort, metricColumn],
  )
  const allLoadedPages = useMemo(
    () => (pagesQuery.data?.pages.flatMap((page) => page.pages) ?? []).sort(comparePages(pagesSort)),
    [pagesQuery.data?.pages, pagesSort],
  )
  // The server hands out a long list by the number picked above. Any other order covers the pages read so far.
  const pagesSortNote = pagesQuery.hasNextPage && (pagesSort.key !== metricColumn || pagesSort.dir === 'asc')
    ? `Sorted within the ${allLoadedPages.length.toLocaleString('en-US')} pages read so far`
    : undefined

  const missingPagesData = useMemo(() => {
    const groups = missingQuery.data?.groups
    const map = new Map<string, number>()
    for (const entry of groups?.entries ?? []) {
      if (entry.status !== 404 && entry.status !== 410) continue
      const path = entry.path ?? '(not set)'
      map.set(path, (map.get(path) ?? 0) + entry.hits)
    }
    const rows = [...map.entries()]
      .map(([path, hits]) => ({ path, hits }))
      .sort((a, b) => b.hits - a.hits || a.path.localeCompare(b.path))
    const totalRequests = rows.reduce((sum, row) => sum + row.hits, 0)
    return {
      rows,
      totalRequests,
      truncated: Boolean(groups?.truncated),
      totalGroups: groups?.total ?? rows.length,
    }
  }, [missingQuery.data?.groups])

  const loadedRequestRows = useMemo(
    () => requestsQuery.data?.pages.flatMap((page) => page.events) ?? [],
    [requestsQuery.data?.pages],
  )
  const firstRequestsBatch = requestsQuery.data?.pages[0]

  const pagesTotalCount = firstPagesBatch?.total ?? allLoadedPages.length
  const missingTotalCount = missingPagesData.rows.length
  const requestsTotalCount = firstRequestsBatch?.eventRows.total ?? loadedRequestRows.length

  const availableTabs = useMemo(() => {
    const tabs: CountTab<ServerTrafficListTab>[] = []
    if (pagesTotalCount > 0) tabs.push({ key: 'pages', label: 'Pages', count: pagesTotalCount })
    if (missingTotalCount > 0) tabs.push({ key: 'missing', label: 'Missing pages', count: missingTotalCount })
    if (requestsTotalCount > 0) tabs.push({ key: 'requests', label: 'Requests', count: requestsTotalCount })
    return tabs
  }, [pagesTotalCount, missingTotalCount, requestsTotalCount])

  const currentTab: ServerTrafficListTab = availableTabs.some(({ key }) => key === activeTab)
    ? activeTab
    : (availableTabs[0]?.key ?? 'pages')

  // Filtered rows for the active tab
  const filteredPages = useMemo(() => {
    const needle = searchQuery.trim().toLocaleLowerCase()
    if (!needle) return allLoadedPages
    return allLoadedPages.filter((row) =>
      row.path.toLocaleLowerCase().includes(needle)
        || formatPagePath(row.path).toLocaleLowerCase().includes(needle),
    )
  }, [allLoadedPages, searchQuery])

  const filteredMissing = useMemo(() => {
    const needle = searchQuery.trim().toLocaleLowerCase()
    const { key, dir } = missingSort
    return missingPagesData.rows
      .filter((row) => !needle
        || row.path.toLocaleLowerCase().includes(needle)
        || formatPagePath(row.path).toLocaleLowerCase().includes(needle))
      .sort((a, b) => key === 'path'
        ? comparePaths(a, b, dir)
        : (dir === 'asc' ? a.hits - b.hits : b.hits - a.hits) || comparePaths(a, b))
  }, [missingPagesData.rows, missingSort, searchQuery])

  const filteredRequests = useMemo(
    () => filterTrafficEvents(loadedRequestRows, { query: searchQuery }, granularity),
    [loadedRequestRows, searchQuery, granularity],
  )

  const activeRowsCount = currentTab === 'pages'
    ? filteredPages.length
    : currentTab === 'missing'
      ? filteredMissing.length
      : filteredRequests.length

  const activeUnfilteredCount = currentTab === 'pages'
    ? pagesTotalCount
    : currentTab === 'missing'
      ? missingTotalCount
      : requestsTotalCount

  const visiblePages = filteredPages.slice(0, visibleRowsLimit)
  const visibleMissing = filteredMissing.slice(0, visibleRowsLimit)
  const visibleRequests = filteredRequests.slice(0, visibleRowsLimit)

  const activeVisibleCount = currentTab === 'pages'
    ? visiblePages.length
    : currentTab === 'missing'
      ? visibleMissing.length
      : visibleRequests.length

  useEffect(() => {
    if (pendingFocusNewRowRef.current !== null && firstNewRowRef.current) {
      firstNewRowRef.current.focus()
      pendingFocusNewRowRef.current = null
    }
  }, [activeVisibleCount, currentTab])

  const activeHasMoreServer = currentTab === 'pages'
    ? (!searchQuery.trim() && Boolean(pagesQuery.hasNextPage))
    : currentTab === 'requests'
      ? (!searchQuery.trim() && Boolean(requestsQuery.hasNextPage))
      : false

  const activeLoadingMore = currentTab === 'pages'
    ? pagesQuery.isFetchingNextPage
    : currentTab === 'requests'
      ? requestsQuery.isFetchingNextPage
      : false

  const handleShowMore = () => {
    const currentVisible = activeVisibleCount
    pendingFocusNewRowRef.current = currentVisible
    if (visibleRowsLimit >= activeRowsCount) {
      if (currentTab === 'pages' && pagesQuery.hasNextPage) {
        setVisibleRowsLimit((current) => current + 100)
        void pagesQuery.fetchNextPage()
      } else if (currentTab === 'requests' && requestsQuery.hasNextPage) {
        setVisibleRowsLimit((current) => current + 100)
        void requestsQuery.fetchNextPage()
      }
      return
    }
    const nextLimit = visibleRowsLimit + 100
    setVisibleRowsLimit(nextLimit)
    if (currentTab === 'pages' && nextLimit > allLoadedPages.length && pagesQuery.hasNextPage) {
      void pagesQuery.fetchNextPage()
    } else if (currentTab === 'requests' && nextLimit > loadedRequestRows.length && requestsQuery.hasNextPage) {
      void requestsQuery.fetchNextPage()
    }
  }

  const handleShowFewer = () => {
    setVisibleRowsLimit(INITIAL_VISIBLE_ROWS)
    queueMicrotask(() => showMoreBtnRef.current?.focus())
  }

  // Keyboard navigation across the 3 number tabs
  const onNumberTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, key: ServerTrafficMetricKey) => {
    const index = METRIC_ORDER.indexOf(key)
    const last = METRIC_ORDER.length - 1
    const nextIndex = event.key === 'ArrowRight'
      ? (index === last ? 0 : index + 1)
      : event.key === 'ArrowLeft'
        ? (index <= 0 ? last : index - 1)
        : event.key === 'Home'
          ? 0
          : event.key === 'End'
            ? last
            : null
    if (nextIndex === null) return
    event.preventDefault()
    const nextKey = METRIC_ORDER[nextIndex]!
    handleMetricSelect(nextKey)
    document.getElementById(`${numbersTabId}-tab-${nextKey}`)?.focus()
  }

  const isLoadingReport = sourcesQuery.isLoading
    || (activeSources.length > 0 && eventsQuery.isLoading && !eventsQuery.data)

  const hasWindowRequests = Boolean(
    totals && (
      totals.crawlerHits > 0
      || totals.aiUserFetchHits > 0
      || totals.aiReferralHits > 0
      || requestsTotalCount > 0
    ),
  )

  const latestSyncedAt = pickLatestSyncInstant(activeSources)
  const showSearch = activeUnfilteredCount > 10 || searchQuery.trim().length > 0

  const chartMetricTitle = `${METRIC_LABELS[selectedMetric]} per ${granularity === TrafficSeriesGranularities.hour ? 'hour' : 'day'}`
  const railHeading = selectedMetric === 'aiReferralLandedHits' ? 'Where they came from' : 'Companies'
  const railEmptyLabel = selectedMetric === 'aiReferralLandedHits' ? 'assistants' : 'companies'
  const railSubtext = selectedMetric === 'crawlerContentHits'
    ? verifiedShareInfo
    : { text: `${METRIC_LABELS[selectedMetric]}, ${WINDOW_WORDS[effectiveWindow]}`, help: undefined }

  const listEmptyMessage = currentTab === 'requests' && firstRequestsBatch?.eventRows.truncated && searchQuery.trim()
    ? 'No matches in the rows loaded so far. More rows exist beyond the load limit, so narrow the time window to search them.'
    : 'No matches'

  return (
    <section aria-label="Server traffic" className="min-w-0">
      <PageHead
        className="mb-8"
        heading={(
          <h2 className={embedded || hasPageTitle ? 'sr-only' : 'page-title mb-1.5 text-heading-30 text-primary'}>
            Server traffic
          </h2>
        )}
        line={[
          domain,
          activeSources.length > 0 && `${sourceNamesText} logs${hasWindowRequests ? `, ${windowSpanText}` : ''}`,
          staleNote && <InfoTooltip className="-ml-1" tone="caution" label={staleNote.label} text={staleNote.text} />,
        ]}
      />

      {sourcesQuery.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 py-6">
          <p className="text-copy-15 text-negative">Could not load traffic sources.</p>
          <Button type="button" variant="outline" size="sm" onClick={() => { void sourcesQuery.refetch() }}>
            Retry
          </Button>
        </div>
      ) : isLoadingReport ? (
        <TrafficReportSkeleton />
      ) : activeSources.length === 0 ? (
        <div className="grid place-items-center gap-3 py-16 text-center">
          <h2 className="text-heading-18 text-primary">Server logs are not connected</h2>
          <p className="max-w-[480px] text-copy-15 text-secondary">
            Connect the site’s host to see which AI companies read it, and who arrives from their answers
          </p>
          {canConnect ? (
            <Button
              ref={connectOpener}
              type="button"
              className="mt-2 h-10 rounded-lg px-4 text-copy-15-strong"
              onClick={() => setConnectOpen(true)}
            >
              Connect server logs
            </Button>
          ) : null}
        </div>
      ) : (
        <>
          <div className="mb-8 flex flex-wrap items-center justify-end gap-4">
            <span className="flex-1" />
            {comparedNoteText ? (
              <span className="text-copy-14 text-secondary">{comparedNoteText}</span>
            ) : null}
            <PeriodMenu<TrafficWindow>
              presets={TRAFFIC_WINDOWS}
              value={effectiveWindow}
              onChange={handleWindowChange}
              label="Traffic time period"
              align="right"
            />
          </div>

          {eventsQuery.isError ? (
            <div role="alert" className="flex flex-wrap items-center gap-3 py-8">
              <p className="text-copy-15 text-negative">
                Could not load server traffic. {extractErrorMessage(eventsQuery.error)}
              </p>
              <Button type="button" variant="outline" size="sm" onClick={() => { void eventsQuery.refetch() }}>
                Retry
              </Button>
            </div>
          ) : !hasWindowRequests ? (
            <div className="grid place-items-center gap-3 py-16 text-center">
              <h2 className="text-heading-18 text-primary">
                No requests in the last {WINDOW_WORDS[effectiveWindow]}
              </h2>
              <p className="max-w-[480px] text-copy-15 text-secondary">
                {latestSyncedAt
                  ? `The ${sourceNamesText} connection last synced ${formatSweepInstant(latestSyncedAt)}`
                  : `The ${sourceNamesText} connection has not synced yet`}
              </p>
              {!embedded ? (
                <Button asChild variant="outline" className="mt-2 h-10 rounded-lg px-4 text-copy-15-strong">
                  <Link to="/traffic">Check the connection</Link>
                </Button>
              ) : null}
            </div>
          ) : (
            <div className={cn('transition-opacity duration-200', eventsQuery.isPlaceholderData && 'opacity-60')}>
              {/* Three frameless numbers as tabs */}
              <div data-numbers="" className="tabs flex flex-col border-b border-(--line-row) min-[960px]:flex-row min-[960px]:items-end">
                <div
                  role="tablist"
                  aria-label="Server traffic metrics"
                  className="flex flex-wrap items-stretch gap-x-6 gap-y-3 wide:gap-x-10"
                >
                  {numberItems.map((item) => {
                    const active = item.key === selectedMetric
                    const change = item.change
                    return (
                      <div
                        key={item.key}
                        className={cn(
                          'tab relative flex min-w-[160px] flex-col pb-6 pr-2 wide:min-w-[200px] wide:pr-6',
                          "after:content-[''] after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:transition-colors after:duration-150",
                          active ? 'after:bg-(--color-text-primary)' : 'after:bg-transparent hover:after:bg-(--line-control)',
                        )}
                      >
                        <div className="flex min-h-6 items-center gap-1.5">
                          <InfoTooltip text={item.help}>
                            <span
                              className={cn(
                                'text-copy-15 font-medium transition-colors duration-150',
                                active ? 'text-primary' : 'text-secondary',
                              )}
                            >
                              {item.label}
                            </span>
                          </InfoTooltip>
                        </div>
                        <button
                          type="button"
                          id={`${numbersTabId}-tab-${item.key}`}
                          role="tab"
                          aria-selected={active}
                          aria-controls={`${numbersTabId}-panel`}
                          tabIndex={active ? 0 : -1}
                          onClick={() => handleMetricSelect(item.key)}
                          onKeyDown={(event) => onNumberTabKeyDown(event, item.key)}
                          aria-label={`${item.label} ${item.value.toLocaleString('en-US')}`}
                          className="mt-1.5 block w-full cursor-pointer text-left focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-[6px] focus-visible:outline-(--you)"
                        >
                          <span
                            className="v flex min-h-10 wide:min-h-12 items-baseline whitespace-nowrap"
                            title={item.value.toLocaleString('en-US')}
                          >
                            <span className="text-heading-32 wide:text-heading-40 tabular-nums text-primary">
                              {formatNumber(item.value)}
                            </span>
                          </span>
                          <span
                            className="b mt-1 block min-h-6 text-copy-14 text-secondary whitespace-nowrap"
                            title={item.noteTitle}
                          >
                            {change.kind === 'note' ? (
                              <span className="delta">{change.text}</span>
                            ) : change.direction === 'flat' ? (
                              <span className="delta font-medium text-secondary">
                                No change {change.basis}
                              </span>
                            ) : (
                              <span
                                className={cn(
                                  'delta inline-flex items-center gap-1 font-medium tabular-nums',
                                  change.tone === 'better'
                                    ? 'text-positive'
                                    : change.tone === 'worse'
                                      ? 'text-negative'
                                      : 'text-secondary',
                                )}
                              >
                                {change.direction === 'up' ? (
                                  <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2} />
                                ) : (
                                  <ArrowDownRight aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2} />
                                )}
                                <span>{change.amount}</span>
                                <span className="font-normal text-secondary">{change.basis}</span>
                              </span>
                            )}
                          </span>
                        </button>
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* Chart + Companies / Where they came from rail */}
              <div
                id={`${numbersTabId}-panel`}
                role="tabpanel"
                aria-labelledby={`${numbersTabId}-tab-${selectedMetric}`}
                className="mt-8 grid grid-cols-1 gap-10 min-[960px]:grid-cols-[minmax(0,1fr)_344px] min-[960px]:gap-16"
              >
                <div className="min-w-0">
                  <h2 className="mb-4 text-heading-18 text-primary">{chartMetricTitle}</h2>
                  {measuredCount === 0 ? (
                    <p className="solo text-copy-15 text-secondary">
                      Traffic was not measured in this period
                    </p>
                  ) : measuredCount === 1 ? (
                    <p className="solo text-copy-15 text-secondary">
                      The trend starts with the next update
                    </p>
                  ) : (
                    <>
                      <div role="img" aria-label={chartMetricTitle} className="h-[336px] w-full">
                        <ResponsiveContainer width="100%" height="100%">
                          <ComposedChart
                            data={drawn.rows}
                            accessibilityLayer
                            margin={{ top: 18, right: 8, bottom: 0, left: 0 }}
                          >
                            <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 4" vertical={false} />
                            <XAxis
                              dataKey="bucket"
                              tick={CHART_AXIS_TICK}
                              tickLine={false}
                              axisLine={{ stroke: CHART_AXIS_STROKE }}
                              minTickGap={32}
                              padding={{ left: 12, right: 12 }}
                              tickFormatter={(value: string) =>
                                granularity === TrafficSeriesGranularities.hour
                                  ? formatHourTick(value)
                                  : formatChartDateTick(value)
                              }
                            />
                            <YAxis
                              orientation="left"
                              tick={CHART_AXIS_TICK}
                              tickLine={false}
                              axisLine={false}
                              width={44}
                              allowDecimals={false}
                              tickFormatter={formatAxisNumber}
                            />
                            {firstMeasuredIndex > 0 && chartPoints[firstMeasuredIndex] ? (
                              <ReferenceLine
                                x={chartPoints[firstMeasuredIndex]!.bucket}
                                stroke={CHART_NEUTRAL.text}
                                strokeDasharray="3 3"
                                label={{
                                  value: 'Connected',
                                  position: 'insideTopLeft',
                                  fill: CHART_NEUTRAL.text,
                                  fontSize: 12,
                                }}
                              />
                            ) : null}
                            {visibleDailyNotes.length > 0 && chartPoints[0] && chartPoints.at(-1) ? (
                              <TeamNoteMarkers
                                notes={visibleDailyNotes}
                                axisType="date"
                                range={[chartPoints[0].bucket, chartPoints.at(-1)!.bucket]}
                              />
                            ) : null}
                            <RechartsTooltip
                              cursor={{ stroke: CHART_NEUTRAL.textFaint, strokeWidth: 1 }}
                              wrapperStyle={{ outline: 'none' }}
                              // A day nobody read has no value, and says so.
                              filterNull={false}
                              content={
                                <TrafficChartTooltip
                                  metricLabel={METRIC_LABELS[selectedMetric]}
                                  notes={visibleDailyNotes}
                                />
                              }
                            />
                            {drawn.pieces.map(piece => (
                              <Line
                                key={piece}
                                type="linear"
                                dataKey={piece}
                                stroke="var(--you)"
                                strokeWidth={2.25}
                                strokeDasharray="3 5"
                                dot={partDayDot}
                                activeDot={false}
                                connectNulls
                                isAnimationActive={false}
                              />
                            ))}
                            <Line
                              type="linear"
                              dataKey="whole"
                              name={METRIC_LABELS[selectedMetric]}
                              stroke="var(--you)"
                              strokeWidth={2.25}
                              dot={measuredCount <= 14 ? { r: 3, strokeWidth: 0, fill: 'var(--you)' } : false}
                              activeDot={{ r: 5, strokeWidth: 2, stroke: 'var(--you)', fill: 'var(--ds-background-100)' }}
                              connectNulls={connectNullsPolicy('per-day')}
                              isAnimationActive={animate}
                              animationDuration={320}
                              animationEasing="ease-out"
                            />
                          </ComposedChart>
                        </ResponsiveContainer>
                      </div>
                      {visibleDailyNotes.length > 0 ? (
                        <div className="mt-3">
                          <WhyList items={teamNotesToWhyItems(visibleDailyNotes)} ariaLabel="Team notes" />
                        </div>
                      ) : null}
                      <div className="sr-only">
                        <table>
                          <caption>{chartMetricTitle}</caption>
                          <thead>
                            <tr>
                              <th scope="col">{granularity === TrafficSeriesGranularities.hour ? 'Hour' : 'Date'}</th>
                              <th scope="col">{METRIC_LABELS[selectedMetric]}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {chartPoints.map((point) => (
                              <tr key={point.bucket}>
                                <th scope="row">
                                  {point.label}
                                  {point.partial ? ' · Partial' : ''}
                                </th>
                                <td>
                                  {point.value === null ? 'Not measured' : point.value.toLocaleString('en-US')}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </>
                  )}
                </div>

                {/* RankedList Rail */}
                <aside aria-label={railHeading} className="min-w-0">
                  <h2 className="text-heading-18 text-primary">{railHeading}</h2>
                  {railSubtext ? (
                    <p className="mt-1 mb-4 text-copy-14 text-secondary">
                      {railSubtext.help ? (
                        <InfoTooltip text={railSubtext.help}>
                          <span>{railSubtext.text}</span>
                        </InfoTooltip>
                      ) : (
                        railSubtext.text
                      )}
                    </p>
                  ) : null}
                  {railQuery.isLoading ? (
                    <div className="space-y-2">
                      {[1, 2, 3, 4, 5].map((idx) => (
                        <div key={idx} className="h-11 animate-pulse rounded-lg bg-(--card)" />
                      ))}
                    </div>
                  ) : (
                    <RankedList
                      items={railItems}
                      ariaLabel={railHeading}
                      empty={<span>Nothing yet</span>}
                      footer={railEntries.length > RAIL_COLLAPSED_COUNT ? (
                        <button
                          type="button"
                          className="link cursor-pointer"
                          onClick={() => setRailExpanded((open) => !open)}
                        >
                          {railExpanded
                            ? 'Show fewer'
                            : `All ${railEntries.length.toLocaleString('en-US')} ${railEmptyLabel}`}
                        </button>
                      ) : undefined}
                    />
                  )}
                </aside>
              </div>

              {/* Bottom List: Pages | Missing pages | Requests */}
              <div className="mt-14">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-4">
                  <div className="flex flex-wrap items-center gap-4">
                    {availableTabs.length > 1 ? (
                      <CountTabs id={listTabId} label="Server traffic lists" tabs={availableTabs} value={currentTab} onChange={handleTabChange} />
                    ) : (
                      <h2 className="text-heading-18 text-primary">
                        {currentTab === 'missing'
                          ? 'Missing pages'
                          : currentTab === 'requests'
                            ? 'Requests'
                            : 'Pages'}
                      </h2>
                    )}
                    {currentTab === 'missing' && missingPagesData.totalRequests > 0 ? (
                      <span className="text-copy-14 text-secondary tabular-nums">
                        {missingPagesData.totalRequests.toLocaleString('en-US')}{' '}
                        {missingPagesData.totalRequests === 1 ? 'request' : 'requests'} in all
                      </span>
                    ) : null}
                  </div>
                  {showSearch ? (
                    <DataTableSearch
                      value={searchQuery}
                      onChange={handleSearchChange}
                      label={currentTab === 'requests' ? 'Find a page or a crawler' : 'Find a page'}
                      placeholder={currentTab === 'requests' ? 'Find a page or a crawler' : 'Find a page'}
                    />
                  ) : null}
                </div>

                <div
                  role={availableTabs.length > 1 ? 'tabpanel' : undefined}
                  id={`${listTabId}-panel`}
                  aria-labelledby={availableTabs.length > 1 ? `${listTabId}-${currentTab}` : undefined}
                >
                  {currentTab === 'pages' ? (
                    pagesQuery.isError ? (
                      <div role="alert" className="flex items-center gap-3 py-6">
                        <p className="text-copy-14 text-negative">
                          Could not load pages. {extractErrorMessage(pagesQuery.error)}
                        </p>
                        <Button type="button" variant="outline" size="sm" onClick={() => { void pagesQuery.refetch() }}>
                          Retry
                        </Button>
                      </div>
                    ) : (
                      <>
                        <div className="stack-table thirds overflow-x-auto">
                          <table className="w-full border-collapse table-fixed text-left">
                            <colgroup>
                              <col />
                              <col className="w-[170px]" />
                              <col className="w-[200px]" />
                              <col className="w-[160px]" />
                            </colgroup>
                            <thead>
                              <tr>
                                {PAGE_COLUMNS.map(({ key, label }) => (
                                  <SortableHeader
                                    key={key}
                                    label={label}
                                    align={key === 'path' ? 'left' : 'right'}
                                    dir={pagesSort.key === key ? pagesSort.dir : null}
                                    onClick={() => sortPagesBy(key)}
                                  />
                                ))}
                              </tr>
                            </thead>
                            <tbody>
                              {visiblePages.length === 0 ? (
                                <tr>
                                  <td colSpan={4} className="h-15 text-copy-15 text-secondary">
                                    {pagesQuery.isLoading ? 'Loading pages…' : listEmptyMessage}
                                  </td>
                                </tr>
                              ) : (
                                visiblePages.map((row, idx) => {
                                  const displayPath = formatPagePath(row.path)
                                  const crawls = PAGE_COUNTS.crawls(row)
                                  const fetches = PAGE_COUNTS.fetches(row)
                                  const arrivals = PAGE_COUNTS.arrivals(row)
                                  const isFirstNew = pendingFocusNewRowRef.current !== null && idx === pendingFocusNewRowRef.current
                                  return (
                                    <tr
                                      key={row.path}
                                      ref={isFirstNew ? firstNewRowRef : undefined}
                                      tabIndex={isFirstNew ? -1 : undefined}
                                      className="h-15 items-end border-b border-(--line-row) text-copy-15 text-primary"
                                    >
                                      <td className="pr-4">
                                        <span data-quote="" title={displayPath} className="block truncate">
                                          {displayPath}
                                        </span>
                                      </td>
                                      <td data-label="Read by crawlers" className={cn('pl-4 text-right tabular-nums', crawls === 0 && 'text-secondary')}>
                                        {crawls.toLocaleString('en-US')}
                                      </td>
                                      <td data-label="Opened for an answer" className={cn('pl-4 text-right tabular-nums', fetches === 0 && 'text-secondary')}>
                                        {fetches.toLocaleString('en-US')}
                                      </td>
                                      <td data-label="Arrivals" className={cn('pl-4 text-right tabular-nums', arrivals === 0 && 'text-secondary')}>
                                        {arrivals.toLocaleString('en-US')}
                                      </td>
                                    </tr>
                                  )
                                })
                              )}
                            </tbody>
                          </table>
                        </div>
                        <ShowMoreRows
                          buttonRef={showMoreBtnRef}
                          visibleCount={visiblePages.length}
                          totalCount={filteredPages.length}
                          itemLabel="pages"
                          hasMore={activeHasMoreServer}
                          note={pagesSortNote}
                          disabled={activeLoadingMore}
                          onShowMore={handleShowMore}
                          onShowFewer={handleShowFewer}
                        />
                      </>
                    )
                  ) : currentTab === 'missing' ? (
                    missingQuery.isError ? (
                      <div role="alert" className="flex items-center gap-3 py-6">
                        <p className="text-copy-14 text-negative">
                          Could not load missing pages. {extractErrorMessage(missingQuery.error)}
                        </p>
                        <Button type="button" variant="outline" size="sm" onClick={() => { void missingQuery.refetch() }}>
                          Retry
                        </Button>
                      </div>
                    ) : (
                      <>
                        <div className="overflow-x-auto">
                          <table className="w-full border-collapse table-fixed text-left">
                            <colgroup>
                              <col />
                              <col className="w-[110px] sm:w-[180px]" />
                            </colgroup>
                            <thead>
                              <tr>
                                <SortableHeader label="Page that doesn’t load" dir={missingSort.key === 'path' ? missingSort.dir : null} onClick={() => sortMissingBy('path')} />
                                <SortableHeader label="Requests" align="right" dir={missingSort.key === 'hits' ? missingSort.dir : null} onClick={() => sortMissingBy('hits')} />
                              </tr>
                            </thead>
                            <tbody>
                              {visibleMissing.length === 0 ? (
                                <tr>
                                  <td colSpan={2} className="h-15 text-copy-15 text-secondary">
                                    {missingQuery.isLoading ? 'Loading missing pages…' : listEmptyMessage}
                                  </td>
                                </tr>
                              ) : (
                                visibleMissing.map((row, idx) => {
                                  const displayPath = formatPagePath(row.path)
                                  const isFirstNew = pendingFocusNewRowRef.current !== null && idx === pendingFocusNewRowRef.current
                                  return (
                                    <tr
                                      key={row.path}
                                      ref={isFirstNew ? firstNewRowRef : undefined}
                                      tabIndex={isFirstNew ? -1 : undefined}
                                      className="h-15 border-b border-(--line-row) text-copy-15 text-primary"
                                    >
                                      <td className="pr-4">
                                        <span data-quote="" title={displayPath} className="block truncate">
                                          {displayPath}
                                        </span>
                                      </td>
                                      <td className="text-right tabular-nums">
                                        {row.hits.toLocaleString('en-US')}
                                      </td>
                                    </tr>
                                  )
                                })
                              )}
                            </tbody>
                          </table>
                        </div>
                        <ShowMoreRows
                          buttonRef={showMoreBtnRef}
                          visibleCount={visibleMissing.length}
                          totalCount={filteredMissing.length}
                          itemLabel="pages"
                          note={missingPagesData.truncated
                            ? `The ${missingPagesData.rows.length.toLocaleString('en-US')} most requested of ${missingPagesData.totalGroups.toLocaleString('en-US')}`
                            : undefined}
                          onShowMore={handleShowMore}
                          onShowFewer={handleShowFewer}
                        />
                      </>
                    )
                  ) : requestsQuery.isError ? (
                    <div role="alert" className="flex items-center gap-3 py-6">
                      <p className="text-copy-14 text-negative">
                        Could not load requests. {extractErrorMessage(requestsQuery.error)}
                      </p>
                      <Button type="button" variant="outline" size="sm" onClick={() => { void requestsQuery.refetch() }}>
                        Retry
                      </Button>
                    </div>
                  ) : (
                    <>
                      <div className="stack-table overflow-x-auto">
                        <table className="w-full border-collapse table-fixed text-left">
                          <colgroup>
                            <col className="w-[170px]" />
                            <col className="w-[180px]" />
                            <col className="w-[180px]" />
                            <col />
                            <col className="w-[130px]" />
                            <col className="w-[120px]" />
                          </colgroup>
                          <thead>
                            <tr className="h-11 border-b border-(--line-control) text-copy-14 text-secondary">
                              <th scope="col" className="pr-4 font-normal">When</th>
                              <th scope="col" className="pr-4 font-normal">Who</th>
                              <th scope="col" className="pr-4 font-normal">What</th>
                              <th scope="col" className="pr-4 font-normal">Page</th>
                              <th scope="col" className="pr-4 font-normal">Result</th>
                              <th scope="col" className="text-right font-normal">Requests</th>
                            </tr>
                          </thead>
                          <tbody>
                            {visibleRequests.length === 0 ? (
                              <tr>
                                <td colSpan={6} className="h-15 text-copy-15 text-secondary">
                                  {requestsQuery.isLoading ? 'Loading requests…' : listEmptyMessage}
                                </td>
                              </tr>
                            ) : (
                              visibleRequests.map((event, idx) => {
                                const who = identityOf(event)
                                const whoTitle = describeRequestWho(event)
                                const what = eventKindLabel(event.kind)
                                const displayPath = formatPagePath(pathOf(event))
                                const result = trafficResultLabel(event.status)
                                const isFirstNew = pendingFocusNewRowRef.current !== null && idx === pendingFocusNewRowRef.current
                                return (
                                  <tr
                                    key={`${event.kind}:${event.sourceId}:${event.tsHour}:${idx}`}
                                    ref={isFirstNew ? firstNewRowRef : undefined}
                                    tabIndex={isFirstNew ? -1 : undefined}
                                    className="h-15 border-b border-(--line-row) text-copy-15 text-primary"
                                  >
                                    <td className="pr-4 text-secondary whitespace-nowrap">
                                      {formatSweepHour(event.tsHour)}
                                    </td>
                                    <td data-label="Who" className="pr-4">
                                      <span data-quote="" title={whoTitle} className="block truncate">
                                        {who}
                                      </span>
                                    </td>
                                    <td data-label="What" className="pr-4 text-secondary whitespace-nowrap">{what}</td>
                                    <td data-label="Page" className="pr-4">
                                      <span data-quote="" title={displayPath} className="block truncate">
                                        {displayPath}
                                      </span>
                                    </td>
                                    <td data-label="Result" className={cn('pr-4 whitespace-nowrap', result.quiet && 'text-secondary')}>
                                      {result.label}
                                    </td>
                                    <td data-label="Requests" className="text-right tabular-nums">
                                      {event.hits.toLocaleString('en-US')}
                                    </td>
                                  </tr>
                                )
                              })
                            )}
                          </tbody>
                        </table>
                      </div>
                      <ShowMoreRows
                        buttonRef={showMoreBtnRef}
                        visibleCount={visibleRequests.length}
                        totalCount={filteredRequests.length}
                        itemLabel="requests"
                        hasMore={activeHasMoreServer}
                        disabled={activeLoadingMore}
                        onShowMore={handleShowMore}
                        onShowFewer={handleShowFewer}
                      />
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* A source's name, run and error are the operator's. Everyone else gets the last synced time alone. */}
          {canConnect ? (
            <section aria-label="Connected server log sources" className="mt-16 space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-4">
                <h2 className="text-heading-18 text-primary">Connected sources</h2>
                <Button
                  ref={connectOpener}
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setConnectOpen(true)}
                >
                  <Plus className="size-3.5" aria-hidden="true" />
                  Connect a source
                </Button>
              </div>
              {activeSources.map((source) => (
                <SourceSyncFooterItem key={source.id} projectName={projectName} source={source} />
              ))}
            </section>
          ) : hasWindowRequests && latestSyncedAt ? (
            <p className="mt-16 text-copy-14 text-secondary">Last synced {formatSweepInstant(latestSyncedAt)}</p>
          ) : null}
        </>
      )}

      {canConnect ? (
        <ConnectSourceDrawer
          initialCloudRunTarget={initialCloudRunTarget}
          open={connectOpen}
          onOpenChange={(open) => {
            setConnectOpen(open)
            if (!open && allSources.length === 0 && !sourcesQuery.isFetching) {
              void sourcesQuery.refetch()
            }
          }}
          onClosed={() => connectOpener.current?.focus()}
          projectName={projectName}
        />
      ) : null}
    </section>
  )
}
