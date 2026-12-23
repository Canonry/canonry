import { Fragment, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useRouter } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Check,
  ChevronRight,
  MapPin,
} from 'lucide-react'
import {
  getApiV1ProjectsByNameGbpReviewsAttempt,
  postApiV1ProjectsByNameGbpReviewsReply,
} from '@canonry/canonry-api-client'
import type {
  GbpLocationDto,
  GbpReviewReplyAttempt,
  GbpSummaryDto,
} from '@canonry/canonry-api-client'
import {
  getApiV1ProjectsByNameGbpKeywordsOptions,
  getApiV1ProjectsByNameGbpLocationsOptions,
  getApiV1ProjectsByNameGbpLodgingOptions,
  getApiV1ProjectsByNameGbpMetricsOptions,
  getApiV1ProjectsByNameGbpPlaceActionsOptions,
  getApiV1ProjectsByNameGbpReviewsOptions,
  getApiV1ProjectsByNameGbpSummaryOptions,
  getApiV1ProjectsByNameGoogleConnectionsOptions,
  getApiV1ProjectsByNameOptions,
} from '@canonry/canonry-api-client/react-query'
import {
  deltaPercent,
  formatCalendarDay,
  formatIsoDateInTimeZone,
  formatNumber,
  formatPercent,
  inclusiveDayCount,
  isRealDailyChange,
  RatioUnits,
  shareOf,
  shiftIsoCalendarDate,
  type GbpDailyMetricDto,
  type GbpLodgingDto,
  type GbpPlaceActionDto,
  type GbpReviewDto,
  type GbpReviewLocationDto,
} from '@canonry/canonry-contracts'

import { heyClient, isEmbed, isPublicDemo } from '../../api.js'
import { usePageChoice } from '../../hooks/use-page-choice.js'
import { useAccount } from '../../contexts/account-context.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { extractApiErrorInfo, extractErrorMessage } from '../../lib/extract-error-message.js'
import { safeExternalUrl } from '../../lib/safe-url.js'
import { addToast } from '../../lib/toast-store.js'
import { cn } from '../../lib/utils.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { ActionMenu, type ActionMenuItem } from '../shared/ActionMenu.js'
import {
  CHART_AXIS_STROKE,
  CHART_AXIS_TICK,
  CHART_GRID_STROKE,
  CHART_NEUTRAL,
  CartesianGrid,
  ComposedChart,
  Line,
  RechartsTooltip,
  ResponsiveContainer,
  XAxis,
  YAxis,
  formatChartDateLabel,
  formatChartDateMonthDay,
  formatChartDateTick,
  shouldConnectSeries,
  v8TooltipClassName,
} from '../shared/ChartPrimitives.js'
import { DataTableSearch, ShowMoreRows } from '../shared/DataTableControls.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { PageHead } from './page-head.js'
import { RankedList, type RankedListItem } from '../shared/RankedList.js'
import { Field, Fields, Saves } from '../shared/SettingRows.js'
import { WorkspaceTabs } from '../shared/WorkspaceTabs.js'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet.js'

type LocalMetricKey = 'shown' | 'site' | 'calls' | 'way'
type LocalListTab = 'kw' | 'rev' | 'prof'

export interface GbpSectionProps {
  projectName: string
  projectId?: string
  projectDomain?: string
  localPlace?: string | null
  onLocalPlaceChange?: (place: string | null) => void
  hasPageTitle?: boolean
}

const GBP_STALE_MS = 30_000
const INITIAL_ROWS = 10
const EASTERN_TIME_ZONE = 'America/New_York'
const STALE_DATA_DAYS_THRESHOLD = 9
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

const IMPRESSION_METRICS = [
  'BUSINESS_IMPRESSIONS_MOBILE_SEARCH',
  'BUSINESS_IMPRESSIONS_DESKTOP_SEARCH',
  'BUSINESS_IMPRESSIONS_MOBILE_MAPS',
  'BUSINESS_IMPRESSIONS_DESKTOP_MAPS',
] as const

const LOCAL_METRIC_META: Record<LocalMetricKey, { label: string }> = {
  shown: { label: 'Times shown' },
  site: { label: 'Website clicks' },
  calls: { label: 'Calls' },
  way: { label: 'Directions' },
}

const WHERE_PEOPLE_SAW_IT_ROWS: ReadonlyArray<{ metric: typeof IMPRESSION_METRICS[number]; label: string }> = [
  { metric: 'BUSINESS_IMPRESSIONS_MOBILE_SEARCH', label: 'Search on phones' },
  { metric: 'BUSINESS_IMPRESSIONS_DESKTOP_SEARCH', label: 'Search on computers' },
  { metric: 'BUSINESS_IMPRESSIONS_MOBILE_MAPS', label: 'Maps on phones' },
  { metric: 'BUSINESS_IMPRESSIONS_DESKTOP_MAPS', label: 'Maps on computers' },
]

function readInitialLocalPlace(): string | null {
  if (typeof window === 'undefined') return null
  const val = new URLSearchParams(window.location.search).get('localPlace')
  return val && val.trim().length > 0 ? val : null
}

function writeLocalPlaceUrl(next: string | null): void {
  if (typeof window === 'undefined') return
  const url = new URL(window.location.href)
  if (next) url.searchParams.set('localPlace', next)
  else url.searchParams.delete('localPlace')
  window.history.replaceState(null, '', url.toString())
}

function formatDateSpan(start: string, end: string): string {
  const from = start.slice(0, 10)
  const to = end.slice(0, 10)
  return `${from.slice(0, 4) === to.slice(0, 4) ? formatChartDateMonthDay(from) : formatCalendarDay(from)} to ${formatCalendarDay(to)}`
}

function formatMonthCode(ym: string, withYear = false): string {
  const match = /^(\d{4})-(\d{2})/.exec(ym.trim())
  if (!match) return ym
  const year = Number(match[1])
  const monthIdx = Number(match[2]) - 1
  const name = MONTH_NAMES[monthIdx] as string | undefined
  if (!name) return ym
  const currentYear = new Date().getFullYear()
  return withYear || year !== currentYear ? `${name} ${year}` : name
}

function formatMonthSpan(startYm: string, endYm: string): string {
  const startYear = startYm.slice(0, 4)
  const endYear = endYm.slice(0, 4)
  if (startYm === endYm) return formatMonthCode(endYm)
  return `${formatMonthCode(startYm, startYear !== endYear)} to ${formatMonthCode(endYm)}`
}

function formatEasternCalendarDay(isoInstant: string): string {
  const day = formatIsoDateInTimeZone(isoInstant, EASTERN_TIME_ZONE)
  return formatCalendarDay(day)
}

function extractCity(address: string | null | undefined): string | null {
  if (!address) return null
  const parts = address.split(',').map((part) => part.trim()).filter(Boolean)
  if (parts.length >= 3) return parts[1] ?? null
  if (parts.length === 2) return parts[0] ?? null
  return null
}

function hasText(value: string | null | undefined): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isLodgingCategory(category: string | null | undefined): boolean {
  return typeof category === 'string' && /\b(?:hotel|lodging|motel|inn|resort|hostel|bed and breakfast)\b/i.test(category)
}

function isBookingPlaceAction(action: GbpPlaceActionDto): boolean {
  return /book|reserv/i.test(action.placeActionType)
}

function metricValueFor(totals: Record<string, number | undefined>, key: LocalMetricKey): number {
  switch (key) {
    case 'shown':
      return IMPRESSION_METRICS.reduce((sum, metric) => sum + (totals[metric] ?? 0), 0)
    case 'site':
      return totals.WEBSITE_CLICKS ?? 0
    case 'calls':
      return totals.CALL_CLICKS ?? 0
    case 'way':
      return totals.BUSINESS_DIRECTION_REQUESTS ?? 0
  }
}

interface ComputedWindow28 {
  startDate: string
  endDate: string
  totals: Record<string, number>
  priorTotals: Record<string, number> | null
  daily: Array<{ date: string; metrics: Record<string, number> }>
}

function computeFallbackWindow28(
  metrics: readonly GbpDailyMetricDto[],
  dataThroughDate: string | null,
): ComputedWindow28 | null {
  if (!dataThroughDate) return null
  const startDate = shiftIsoCalendarDate(dataThroughDate, -27)
  const priorEnd = shiftIsoCalendarDate(startDate, -1)
  const priorStart = shiftIsoCalendarDate(priorEnd, -27)
  const totals: Record<string, number> = {}
  const priorTotals: Record<string, number> = {}
  const priorDates = new Set<string>()
  const byDate = new Map<string, Record<string, number>>()

  for (const row of metrics) {
    if (row.date >= startDate && row.date <= dataThroughDate) {
      totals[row.metric] = (totals[row.metric] ?? 0) + row.value
      const day = byDate.get(row.date) ?? {}
      day[row.metric] = (day[row.metric] ?? 0) + row.value
      byDate.set(row.date, day)
    } else if (row.date >= priorStart && row.date <= priorEnd) {
      priorTotals[row.metric] = (priorTotals[row.metric] ?? 0) + row.value
      priorDates.add(row.date)
    }
  }

  const daily = [...byDate.keys()].sort().map((date) => ({
    date,
    metrics: byDate.get(date)!,
  }))

  return {
    startDate,
    endDate: dataThroughDate,
    totals,
    priorTotals: priorDates.size >= 28 ? priorTotals : null,
    daily,
  }
}

async function sha256Hex(value: string): Promise<string> {
  const bytes = new TextEncoder().encode(value)
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}

function SettingsConnectionsLink({
  projectName,
  children,
  className,
}: {
  projectName: string
  children: ReactNode
  className: string
}) {
  const hasRouter = Boolean(useRouter({ warn: false }) as unknown)
  if (!hasRouter) {
    return (
      <a href={`/projects/${encodeURIComponent(projectName)}/settings#connections`} className={className}>
        {children}
      </a>
    )
  }
  return (
    <Link to="/projects/$projectName/settings" params={{ projectName }} hash="connections" className={className}>
      {children}
    </Link>
  )
}

function EmptyPanel({
  title,
  body,
  action,
}: {
  title: string
  body?: string
  action?: ReactNode
}) {
  return (
    <div className="mt-6 grid min-h-[360px] place-content-center justify-items-center gap-3 rounded-2xl bg-(--card) px-12 py-12 text-center">
      <h2 className="text-heading-18 text-primary">{title}</h2>
      {body ? <p className="max-w-[480px] text-copy-15 text-secondary">{body}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  )
}

function LocalSkeleton() {
  return (
    <div className="mt-8 space-y-8" aria-busy="true">
      <div className="flex flex-wrap gap-10 border-b border-(--line-row) pb-6">
        {[0, 1, 2, 3, 4].map((idx) => (
          <div key={idx} className="min-w-[140px] space-y-2">
            <div className="h-4 w-24 animate-pulse rounded bg-(--card)" />
            <div className="h-10 w-24 animate-pulse rounded bg-(--card)" />
            <div className="h-4 w-28 animate-pulse rounded bg-(--card)" />
          </div>
        ))}
      </div>
      <div className="h-[336px] w-full animate-pulse rounded-xl bg-(--card)" />
      <p role="status" className="sr-only">Loading Local presence…</p>
    </div>
  )
}

function LocalDailyDelta({
  current,
  previous,
  days,
}: {
  current: number
  previous: number | null
  days: number
}) {
  if (previous === null) return <span className="text-secondary">No earlier data</span>
  if (previous === 0) return <span className="text-secondary">Was 0</span>
  const basis = `in the ${days} days before`
  const pct = deltaPercent(current, previous)
  if (pct === null) return <span className="text-secondary">No earlier data</span>
  if (Math.abs(pct) > 999) {
    return <span className="text-secondary">Was {previous.toLocaleString('en-US')} {basis}</span>
  }
  if (pct === 0) {
    return <span className="delta text-secondary">No change {basis}</span>
  }
  const realMove = isRealDailyChange(previous, current)
  const toneClass = !realMove ? 'text-secondary' : pct > 0 ? 'text-positive' : 'text-negative'
  const Icon = pct > 0 ? ArrowUpRight : ArrowDownRight
  return (
    <span className={cn('delta inline-flex items-center gap-1 whitespace-nowrap font-medium tabular-nums', toneClass)}>
      <Icon aria-hidden="true" className="size-3.5 shrink-0" strokeWidth={2} />
      <span>{formatPercent(Math.abs(pct), RatioUnits.percent)}</span>
      <span className="font-normal text-secondary">{basis}</span>
    </span>
  )
}

function LocalDaysChart({
  metricLabel,
  points,
}: {
  metricLabel: string
  points: ReadonlyArray<{ date: string; value: number }>
}) {
  if (points.length < 2) {
    return (
      <div className="solo">
        <p className="text-copy-15 text-secondary">The trend starts with the next check</p>
      </div>
    )
  }

  return (
    <div>
      <div role="img" aria-label={`${metricLabel} per day`} className="h-[336px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={[...points]} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
            <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 4" vertical={false} />
            <XAxis
              dataKey="date"
              tick={CHART_AXIS_TICK}
              tickLine={false}
              axisLine={{ stroke: CHART_AXIS_STROKE }}
              tickFormatter={formatChartDateTick}
              minTickGap={32}
              padding={{ left: 12, right: 12 }}
            />
            <YAxis
              orientation="left"
              tick={CHART_AXIS_TICK}
              tickLine={false}
              axisLine={false}
              width={44}
              allowDecimals={false}
              tickFormatter={(value: number) => formatNumber(value)}
            />
            <RechartsTooltip
              cursor={{ stroke: CHART_NEUTRAL.textFaint, strokeWidth: 1 }}
              wrapperStyle={{ outline: 'none' }}
              content={({ active, payload }) => {
                const row = (payload.length > 0 ? payload[0].payload : undefined) as { date: string; value: number } | undefined
                if (!active || !row) return null
                return (
                  <div className={v8TooltipClassName}>
                    <p className="mb-1.5 font-semibold text-primary">{metricLabel}</p>
                    <p className="flex items-center justify-between gap-6">
                      <span className="text-secondary">{formatChartDateLabel(row.date)}</span>
                      <span className="tabular-nums text-primary">{row.value.toLocaleString('en-US')}</span>
                    </p>
                  </div>
                )
              }}
            />
            <Line
              type="linear"
              dataKey="value"
              name={metricLabel}
              stroke="var(--you)"
              strokeWidth={2.25}
              dot={points.length < 14 ? { r: 3, strokeWidth: 0, fill: 'var(--you)' } : false}
              activeDot={{ r: 5, strokeWidth: 2, stroke: 'var(--you)', fill: 'var(--ds-background-100)' }}
              connectNulls={shouldConnectSeries(points.map((p) => p.value))}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="sr-only">
        <table>
          <caption>{metricLabel} per day</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">{metricLabel}</th>
            </tr>
          </thead>
          <tbody>
            {points.map((row) => (
              <tr key={row.date}>
                <th scope="row">{formatChartDateLabel(row.date)}</th>
                <td>{row.value.toLocaleString('en-US')}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function computeWeightedRating(locations: readonly GbpReviewLocationDto[]): {
  rating: number | null
  totalReviews: number
} {
  let weightedSum = 0
  let totalReviews = 0
  for (const loc of locations) {
    if (loc.rating !== null && loc.reviewCount !== null && loc.reviewCount > 0) {
      weightedSum += loc.rating * loc.reviewCount
      totalReviews += loc.reviewCount
    }
  }
  if (totalReviews <= 0) return { rating: null, totalReviews: 0 }
  return { rating: weightedSum / totalReviews, totalReviews }
}

interface ProfileChecklistRow {
  key: string
  label: string
  missingCount: number
  totalCount: number
}

function buildProfileRows({
  locations,
  lodging,
  placeActions,
}: {
  locations: readonly GbpLocationDto[]
  lodging: readonly GbpLodgingDto[]
  placeActions: readonly GbpPlaceActionDto[]
}): ProfileChecklistRow[] {
  if (locations.length === 0) return []
  const lodgingByLocation = new Map(lodging.map((l) => [l.locationName, l]))
  const actionsByLocation = new Map<string, GbpPlaceActionDto[]>()
  for (const action of placeActions) {
    const existing = actionsByLocation.get(action.locationName) ?? []
    existing.push(action)
    actionsByLocation.set(action.locationName, existing)
  }

  const total = locations.length
  const rows: ProfileChecklistRow[] = [
    {
      key: 'phone',
      label: 'Phone',
      missingCount: locations.filter((l) => !hasText(l.primaryPhone)).length,
      totalCount: total,
    },
    {
      key: 'website',
      label: 'Website',
      missingCount: locations.filter((l) => !hasText(l.websiteUri)).length,
      totalCount: total,
    },
    {
      key: 'description',
      label: 'Description',
      missingCount: locations.filter((l) => !hasText(l.description)).length,
      totalCount: total,
    },
    {
      key: 'hours',
      label: 'Opening hours',
      missingCount: locations.filter((l) => l.regularHours === null).length,
      totalCount: total,
    },
    {
      key: 'categories',
      label: 'Other categories',
      missingCount: locations.filter((l) => l.additionalCategories.length === 0).length,
      totalCount: total,
    },
  ]

  const hasServiceArea = locations.some((l) => l.serviceArea !== null)
  if (hasServiceArea) {
    rows.push({
      key: 'service-area',
      label: 'Service area',
      missingCount: locations.filter((l) => l.serviceArea === null).length,
      totalCount: total,
    })
  }

  rows.push({
    key: 'booking-link',
    label: 'Booking link',
    missingCount: locations.filter((l) => !(actionsByLocation.get(l.locationName) ?? []).some(isBookingPlaceAction)).length,
    totalCount: total,
  })

  const lodgingLocations = locations.filter(
    (l) => lodgingByLocation.has(l.locationName) || isLodgingCategory(l.primaryCategoryDisplayName),
  )
  if (lodgingLocations.length > 0) {
    rows.push({
      key: 'hotel-details',
      label: 'Hotel details',
      missingCount: lodgingLocations.filter((l) => (lodgingByLocation.get(l.locationName)?.populatedGroupCount ?? 0) === 0).length,
      totalCount: lodgingLocations.length,
    })
  }

  return rows
}

function attemptOutcomeCopy(attempt: GbpReviewReplyAttempt): string {
  switch (attempt.status) {
    case 'accepted':
      return 'Google accepted this reply. It can take a moment to appear publicly.'
    case 'rejected':
      return 'Google refused this reply. Check access and reply in Business Profile.'
    case 'uncertain':
      return 'Google has not confirmed this reply yet. Check Business Profile and do not resend.'
  }
}

export function GbpSection({
  projectName,
  projectDomain,
  localPlace: localPlaceProp,
  onLocalPlaceChange,
  hasPageTitle = false,
}: GbpSectionProps) {
  const queryClient = useQueryClient()
  const { canWrite, isAdmin } = useAccount()
  const canManage = canWrite && !isEmbed() && !isPublicDemo()
  const canReplyToReviews = isAdmin && canManage
  const tabsId = useId()

  const [uncontrolledPlace, setUncontrolledPlace] = useState<string | null>(() => readInitialLocalPlace())
  const scopeLocation = localPlaceProp !== undefined ? localPlaceProp : uncontrolledPlace

  const [selectedMetric, setSelectedMetric] = usePageChoice<LocalMetricKey>('localShow', 'shown', ['shown', 'site', 'calls', 'way'])
  const [requestedTab, setRequestedTab] = usePageChoice<LocalListTab | ''>('localList', '')
  const [searchQ, setSearchQ] = useState('')
  const [visibleRowsCount, setVisibleRowsCount] = useState(INITIAL_ROWS)
  const [expandedReview, setExpandedReview] = useState<string | null>(null)
  const moreRowsRef = useRef<HTMLButtonElement>(null)

  // Answer sheet state (LOCAL-06: one attemptId generated when the panel opens)
  const [answerReview, setAnswerReview] = useState<GbpReviewDto | null>(null)
  const [answerAttemptId, setAnswerAttemptId] = useState<string>('')
  const [answerDraft, setAnswerDraft] = useState('')
  const [answerError, setAnswerError] = useState<string | null>(null)
  const [uncertainAttempt, setUncertainAttempt] = useState<{
    attemptId: string
    reviewName: string
    comment: string
  } | null>(null)
  const [attemptLookupResult, setAttemptLookupResult] = useState<GbpReviewReplyAttempt | null>(null)
  const [checkingAttempt, setCheckingAttempt] = useState(false)
  const answerOpenerRef = useRef<HTMLElement | null>(null)

  function setScopeLocation(next: string | null) {
    setExpandedReview(null)
    setVisibleRowsCount(INITIAL_ROWS)
    if (onLocalPlaceChange) {
      onLocalPlaceChange(next)
    } else {
      setUncontrolledPlace(next)
      writeLocalPlaceUrl(next)
    }
  }

  const projectQuery = useQuery({
    ...getApiV1ProjectsByNameOptions({ client: heyClient, path: { name: projectName } }),
    enabled: !projectDomain,
    staleTime: GBP_STALE_MS,
  })
  const connectionsQuery = useQuery({
    ...getApiV1ProjectsByNameGoogleConnectionsOptions({ client: heyClient, path: { name: projectName } }),
    staleTime: GBP_STALE_MS,
  })
  const gbpConnection = connectionsQuery.data?.find((c) => c.connectionType === 'gbp')
  const connected = Boolean(gbpConnection)

  const locationsQuery = useQuery({
    ...getApiV1ProjectsByNameGbpLocationsOptions({ client: heyClient, path: { name: projectName } }),
    enabled: connected,
    staleTime: GBP_STALE_MS,
  })

  const locations = locationsQuery.data?.locations ?? []
  const trackedLocations = useMemo(() => locations.filter((l) => l.selected), [locations])

  // Fall back to All places when the requested location is untracked or <= 1 locations are tracked
  const effectiveScopeLocation = useMemo(() => {
    if (!scopeLocation || trackedLocations.length <= 1) return null
    return trackedLocations.some((l) => l.locationName === scopeLocation) ? scopeLocation : null
  }, [scopeLocation, trackedLocations])

  useEffect(() => {
    if (!scopeLocation || !locationsQuery.data) return
    if (trackedLocations.length <= 1 || !trackedLocations.some((l) => l.locationName === scopeLocation)) {
      setScopeLocation(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeLocation, locationsQuery.data])

  const scopeQuery = effectiveScopeLocation ? { locationName: effectiveScopeLocation } : undefined
  const hasTracked = connected && trackedLocations.length > 0

  const summaryQuery = useQuery({
    ...getApiV1ProjectsByNameGbpSummaryOptions({ client: heyClient, path: { name: projectName }, query: scopeQuery }),
    enabled: hasTracked,
    staleTime: GBP_STALE_MS,
  })
  const summary: GbpSummaryDto | undefined = summaryQuery.data

  const needsMetricsFallback = Boolean(summary && !summary.performance.window28 && summary.freshness.dataThroughDate)
  const metricsFallbackQuery = useQuery({
    ...getApiV1ProjectsByNameGbpMetricsOptions({
      client: heyClient,
      path: { name: projectName },
      query: { ...(scopeQuery ?? {}), days: 56 + (summary?.freshness.pendingDays ?? 0) },
    }),
    enabled: hasTracked && needsMetricsFallback,
    staleTime: GBP_STALE_MS,
  })

  const keywordsQuery = useQuery({
    ...getApiV1ProjectsByNameGbpKeywordsOptions({ client: heyClient, path: { name: projectName }, query: scopeQuery }),
    enabled: hasTracked,
    staleTime: GBP_STALE_MS,
  })
  const reviewsQuery = useQuery({
    ...getApiV1ProjectsByNameGbpReviewsOptions({ client: heyClient, path: { name: projectName }, query: scopeQuery }),
    enabled: hasTracked,
    staleTime: GBP_STALE_MS,
  })
  const lodgingQuery = useQuery({
    ...getApiV1ProjectsByNameGbpLodgingOptions({ client: heyClient, path: { name: projectName }, query: scopeQuery }),
    enabled: hasTracked,
    staleTime: GBP_STALE_MS,
  })
  const placeActionsQuery = useQuery({
    ...getApiV1ProjectsByNameGbpPlaceActionsOptions({ client: heyClient, path: { name: projectName }, query: scopeQuery }),
    enabled: hasTracked,
    staleTime: GBP_STALE_MS,
  })

  const replyMutation = useMutation({
    mutationFn: async (input: {
      review: GbpReviewDto
      accountName: string
      comment: string
      attemptId: string
    }) => {
      const { data } = await postApiV1ProjectsByNameGbpReviewsReply({
        client: heyClient,
        throwOnError: true,
        path: { name: projectName },
        body: {
          accountName: input.accountName,
          locationName: input.review.locationName,
          reviewName: input.review.reviewName,
          expectedUpdateTime: input.review.updateTime,
          expectedStarRating: input.review.starRating ?? 5,
          expectedComment: input.review.comment,
          expectedReviewerName: input.review.reviewerName,
          comment: input.comment,
          attemptId: input.attemptId,
        },
      })
      return data
    },
  })

  const domain = projectDomain ?? projectQuery.data?.canonicalDomain ?? gbpConnection?.domain ?? projectName

  // Resolve place menu labels (disambiguate duplicate displayNames with city)
  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>()
    for (const loc of trackedLocations) {
      counts.set(loc.displayName, (counts.get(loc.displayName) ?? 0) + 1)
    }
    return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([name]) => name))
  }, [trackedLocations])

  function placeOptionLabel(loc: GbpLocationDto): string {
    if (!duplicateNames.has(loc.displayName)) return loc.displayName
    const city = extractCity(loc.storefrontAddress)
    return city ? `${loc.displayName} (${city})` : loc.displayName
  }

  const activeSingleLocation = effectiveScopeLocation
    ? trackedLocations.find((l) => l.locationName === effectiveScopeLocation) ?? null
    : trackedLocations.length === 1
      ? trackedLocations[0]!
      : null

  const placeLabelForHeader = activeSingleLocation ? activeSingleLocation.displayName : domain

  // Resolve window28 (prefer server summary.performance.window28, fall back to /gbp/metrics)
  const dataThroughDate = summary?.freshness.dataThroughDate ?? null
  const serverWindow28 = summary?.performance.window28 ?? null
  const fallbackWindow28 = useMemo(
    () => (needsMetricsFallback && metricsFallbackQuery.data
      ? computeFallbackWindow28(metricsFallbackQuery.data.metrics, dataThroughDate)
      : null),
    [needsMetricsFallback, metricsFallbackQuery.data, dataThroughDate],
  )

  const window28Start = serverWindow28?.startDate ?? fallbackWindow28?.startDate ?? null
  const window28End = serverWindow28?.endDate ?? fallbackWindow28?.endDate ?? dataThroughDate
  const totals28 = serverWindow28?.totals ?? fallbackWindow28?.totals ?? null
  const priorTotals28 = serverWindow28 ? serverWindow28.priorTotals : (fallbackWindow28?.priorTotals ?? null)

  // Stopped warning when dataThroughDate is more than 9 days before today (Eastern)
  const todayEastern = formatIsoDateInTimeZone(new Date().toISOString(), EASTERN_TIME_ZONE)
  const staleDays = dataThroughDate ? (inclusiveDayCount(dataThroughDate, todayEastern) ?? 1) - 1 : 0
  const isStopped = Boolean(dataThroughDate && staleDays > STALE_DATA_DAYS_THRESHOLD)

  const pageHeader = (
    <PageHead
      className="mb-10"
      heading={<h2 id="local-presence-title" className={hasPageTitle ? 'sr-only' : 'text-heading-30 text-primary'}>Local presence</h2>}
      line={[
        <span key="place" data-quote="">{placeLabelForHeader}</span>,
        connected && hasTracked && window28Start && window28End && `Google Business Profile, ${formatDateSpan(window28Start, window28End)}`,
        connected && hasTracked && isStopped && dataThroughDate ? (
          <InfoTooltip
            key="stopped"
            tone="caution"
            label={`Stopped ${formatChartDateLabel(dataThroughDate)}`}
            text={`Stopped ${formatChartDateLabel(dataThroughDate)}. Google Business Profile has no newer data here.`}
          >
            <span className="inline-flex items-center gap-1.5 text-caution">
              <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" />
              <span>Stopped {formatChartDateLabel(dataThroughDate)}</span>
            </span>
          </InfoTooltip>
        ) : null,
      ]}
    />
  )

  if (connectionsQuery.isLoading) {
    return (
      <section className="min-w-0" aria-labelledby="local-presence-title">
        {pageHeader}
        <LocalSkeleton />
      </section>
    )
  }

  if (connectionsQuery.isError) {
    return (
      <section className="min-w-0" aria-labelledby="local-presence-title">
        {pageHeader}
        <EmptyPanel
          title="Could not load Google Business Profile"
          body={extractErrorMessage(connectionsQuery.error)}
          action={(
            <button
              type="button"
              onClick={() => void connectionsQuery.refetch()}
              className="inline-flex h-10 items-center rounded-lg border border-(--line-control) px-4 text-copy-15-strong text-primary hover:bg-(--picked)"
            >
              Try again
            </button>
          )}
        />
      </section>
    )
  }

  if (!gbpConnection) {
    return (
      <section className="min-w-0" aria-labelledby="local-presence-title">
        {pageHeader}
        <EmptyPanel
          title="Google Business Profile is not connected"
          body="Connect it to see how people find this business on Google Search and Maps"
          action={canManage ? (
            <SettingsConnectionsLink
              projectName={projectName}
              className="inline-flex h-10 items-center rounded-lg bg-accent px-4 text-copy-15-strong text-on-inverse hover:opacity-90"
            >
              Connect Business Profile
            </SettingsConnectionsLink>
          ) : undefined}
        />
      </section>
    )
  }

  if (locationsQuery.isLoading) {
    return (
      <section className="min-w-0" aria-labelledby="local-presence-title">
        {pageHeader}
        <LocalSkeleton />
      </section>
    )
  }

  if (locationsQuery.isError) {
    return (
      <section className="min-w-0" aria-labelledby="local-presence-title">
        {pageHeader}
        <EmptyPanel
          title="Could not load places"
          body={extractErrorMessage(locationsQuery.error)}
          action={(
            <button
              type="button"
              onClick={() => void locationsQuery.refetch()}
              className="inline-flex h-10 items-center rounded-lg border border-(--line-control) px-4 text-copy-15-strong text-primary hover:bg-(--picked)"
            >
              Try again
            </button>
          )}
        />
      </section>
    )
  }

  if (trackedLocations.length === 0) {
    return (
      <section className="min-w-0" aria-labelledby="local-presence-title">
        {pageHeader}
        <EmptyPanel
          title="No place is followed yet"
          body="Choose which Business Profile locations this project tracks."
          action={canManage ? (
            <SettingsConnectionsLink
              projectName={projectName}
              className="inline-flex h-10 items-center rounded-lg bg-accent px-4 text-copy-15-strong text-on-inverse hover:opacity-90"
            >
              Choose places
            </SettingsConnectionsLink>
          ) : undefined}
        />
      </section>
    )
  }

  if (summaryQuery.isLoading) {
    return (
      <section className="min-w-0" aria-labelledby="local-presence-title">
        {pageHeader}
        <LocalSkeleton />
      </section>
    )
  }

  if (summaryQuery.isError || !summary) {
    return (
      <section className="min-w-0" aria-labelledby="local-presence-title">
        {pageHeader}
        <EmptyPanel
          title="Local presence did not load"
          body={summaryQuery.error ? extractErrorMessage(summaryQuery.error) : 'Try again in a moment.'}
          action={(
            <button
              type="button"
              onClick={() => void summaryQuery.refetch()}
              className="inline-flex h-10 items-center rounded-lg border border-(--line-control) px-4 text-copy-15-strong text-primary hover:bg-(--picked)"
            >
              Try again
            </button>
          )}
        />
      </section>
    )
  }

  // Place menu
  const placeMenuItems: ActionMenuItem[] = [
    {
      key: 'all',
      label: 'All places',
      selected: effectiveScopeLocation === null,
      onSelect: () => setScopeLocation(null),
    },
    ...trackedLocations.map((loc) => ({
      key: loc.locationName,
      label: placeOptionLabel(loc),
      selected: effectiveScopeLocation === loc.locationName,
      onSelect: () => setScopeLocation(loc.locationName),
    })),
  ]
  const selectedPlaceLabel = activeSingleLocation ? placeOptionLabel(activeSingleLocation) : 'All places'

  // Daily chart points: complete days in the 28-day window (leave out pending lag tail)
  const rawSeriesDays = fallbackWindow28
    ? fallbackWindow28.daily
    : summary.timeseries
        .filter((d) => !d.pending && (!window28Start || d.date >= window28Start) && (!window28End || d.date <= window28End))
  const chartPoints = rawSeriesDays.map((d) => ({
    date: d.date,
    value: metricValueFor(d.metrics, selectedMetric),
  }))
  const windowDaysCount = window28Start && window28End ? (inclusiveDayCount(window28Start, window28End) ?? 28) : 28

  const activeTotals = totals28 ?? summary.performance.totals
  const timesShownTotal = metricValueFor(activeTotals, 'shown')

  // Rating (weighted mean across locations in scope)
  const reviewLocations = reviewsQuery.data?.locations ?? []
  const scopedReviewLocations = effectiveScopeLocation
    ? reviewLocations.filter((l) => l.locationName === effectiveScopeLocation)
    : reviewLocations
  const { rating: weightedRating } = computeWeightedRating(scopedReviewLocations)

  // Where people saw it rail (left out when Times shown is 0)
  const whereItems: RankedListItem[] = timesShownTotal > 0
    ? (() => {
        const rows = WHERE_PEOPLE_SAW_IT_ROWS
          .map((item) => ({ ...item, count: activeTotals[item.metric] ?? 0 }))
          .sort((a, b) => b.count - a.count)
        const maxVal = Math.max(...rows.map((r) => r.count), 0)
        return rows.map((row) => ({
          key: row.metric,
          label: row.label,
          title: `${row.count.toLocaleString('en-US')} times`,
          value: formatPercent(shareOf(row.count, timesShownTotal), RatioUnits.fraction),
          ratio: maxVal > 0 ? row.count / maxVal : 0,
        }))
      })()
    : []

  // List tabs data
  const evidenceLocations = effectiveScopeLocation
    ? trackedLocations.filter((l) => l.locationName === effectiveScopeLocation)
    : trackedLocations
  const evidenceLocationSet = new Set(evidenceLocations.map((l) => l.locationName))

  const allKeywords = (keywordsQuery.data?.keywords ?? []).filter((kw) =>
    effectiveScopeLocation ? kw.locationName === effectiveScopeLocation : evidenceLocationSet.has(kw.locationName),
  )
  const sortedKeywords = [...allKeywords].sort((a, b) => {
    if (a.valueCount === null && b.valueCount === null) return a.keyword.localeCompare(b.keyword)
    if (a.valueCount === null) return 1
    if (b.valueCount === null) return -1
    const diff = b.valueCount - a.valueCount
    return diff !== 0 ? diff : a.keyword.localeCompare(b.keyword)
  })
  const keywordTotal = keywordsQuery.data?.total ?? sortedKeywords.length
  const keywordPeriodNote = sortedKeywords.length > 0
    ? formatMonthSpan(sortedKeywords[0]!.periodStart, sortedKeywords[0]!.periodEnd)
    : null

  const allReviews = reviewsQuery.data?.reviews ?? []
  const reviewTotal = reviewsQuery.data?.total ?? allReviews.length
  const placesReviewTotal = scopedReviewLocations
    .filter((l) => l.ratingOrigin === 'places' && (l.reviewCount ?? 0) > 0)
    .reduce((sum, l) => sum + (l.reviewCount ?? 0), 0)

  const evidenceLodging = (lodgingQuery.data?.lodging ?? []).filter((l) => evidenceLocationSet.has(l.locationName))
  const evidencePlaceActions = (placeActionsQuery.data?.placeActions ?? []).filter((a) => evidenceLocationSet.has(a.locationName))
  const profileRows = buildProfileRows({
    locations: evidenceLocations,
    lodging: evidenceLodging,
    placeActions: evidencePlaceActions,
  })
  const missingProfileRows = profileRows.filter((row) => row.missingCount > 0).length

  const availableTabs: Array<readonly [LocalListTab, string]> = [
    ...(keywordTotal > 0 ? [['kw', `Searches ${keywordTotal}`] as const] : []),
    ...(reviewTotal > 0 ? [['rev', `Reviews ${reviewTotal}`] as const] : []),
    ...(profileRows.length > 0 ? [['prof', 'Profile'] as const] : []),
  ]
  const activeTab: LocalListTab | null = requestedTab && availableTabs.some(([key]) => key === requestedTab)
    ? requestedTab
    : (availableTabs[0]?.[0] ?? null)

  const normalizedQ = searchQ.trim().toLocaleLowerCase()
  const filteredKeywords = normalizedQ
    ? sortedKeywords.filter((kw) => kw.keyword.toLocaleLowerCase().includes(normalizedQ))
    : sortedKeywords
  const filteredReviews = normalizedQ
    ? allReviews.filter((r) => `${r.reviewerName ?? ''} ${r.comment ?? ''}`.toLocaleLowerCase().includes(normalizedQ))
    : allReviews

  const showSearch = activeTab === 'kw'
    ? (sortedKeywords.length > INITIAL_ROWS || searchQ.trim().length > 0)
    : activeTab === 'rev'
      ? (allReviews.length > INITIAL_ROWS || searchQ.trim().length > 0)
      : false

  const tabMenuItems: ActionMenuItem[] = availableTabs.map(([key, label]) => ({
    key,
    label,
    selected: key === activeTab,
    onSelect: () => {
      setRequestedTab(key)
      setSearchQ('')
      setVisibleRowsCount(INITIAL_ROWS)
      setExpandedReview(null)
    },
  }))

  function openAnswerSheet(review: GbpReviewDto, opener: HTMLElement | null) {
    answerOpenerRef.current = opener
    setAnswerReview(review)
    setAnswerAttemptId(crypto.randomUUID())
    setAnswerDraft(review.replyComment ?? '')
    setAnswerError(null)
    setUncertainAttempt(null)
    setAttemptLookupResult(null)
  }

  function closeAnswerSheet() {
    setAnswerReview(null)
    setAnswerError(null)
    setUncertainAttempt(null)
    setAttemptLookupResult(null)
    queueMicrotask(() => answerOpenerRef.current?.focus())
  }

  async function lookupAttemptStatus(attempt: { attemptId: string; reviewName: string; comment: string }) {
    setCheckingAttempt(true)
    try {
      const commentDigest = await sha256Hex(attempt.comment)
      const { data } = await getApiV1ProjectsByNameGbpReviewsAttempt({
        client: heyClient,
        throwOnError: true,
        path: { name: projectName },
        query: {
          attemptId: attempt.attemptId,
          reviewName: attempt.reviewName,
          commentDigest,
        },
      })
      setAttemptLookupResult(data)
      if (data.status === 'accepted') {
        void invalidateProjectQueryDomain(queryClient, 'gbp', { projectName })
      }
    } catch (lookupErr) {
      setAnswerError(extractApiErrorInfo(lookupErr).message)
    } finally {
      setCheckingAttempt(false)
    }
  }

  async function handleSubmitAnswer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!answerReview || !canReplyToReviews || uncertainAttempt) return
    const trimmed = answerDraft.trim()
    if (!trimmed) {
      setAnswerError('Write a reply before sending.')
      return
    }
    if (new TextEncoder().encode(trimmed).length > 4096) {
      setAnswerError('Google replies cannot exceed 4096 UTF-8 bytes.')
      return
    }
    const matchingLocation = locations.find((l) => l.locationName === answerReview.locationName)
    if (!matchingLocation) {
      setAnswerError('Location account details are not loaded yet.')
      return
    }
    if (answerReview.starRating === null) {
      setAnswerError('Google requires a star rating on the review to reply through the API.')
      return
    }

    setAnswerError(null)
    try {
      await replyMutation.mutateAsync({
        review: answerReview,
        accountName: matchingLocation.accountName,
        comment: trimmed,
        attemptId: answerAttemptId,
      })
      void invalidateProjectQueryDomain(queryClient, 'gbp', { projectName })
      addToast({ title: 'Reply sent', tone: 'positive', dedupeKey: `gbp-reply:${answerReview.reviewName}` })
      closeAnswerSheet()
    } catch (err) {
      const info = extractApiErrorInfo(err)
      const reason = typeof info.details?.reason === 'string' ? info.details.reason : null
      const isUncertainOrTimeout = reason === 'gbp-reply-uncertain'
        || !info.code
        || info.message.toLowerCase().includes('timeout')
        || info.message.toLowerCase().includes('network')

      if (isUncertainOrTimeout) {
        const nextUncertain = {
          attemptId: answerAttemptId,
          reviewName: answerReview.reviewName,
          comment: trimmed,
        }
        setUncertainAttempt(nextUncertain)
        setAnswerError('Reply status is uncertain. Do not resend — checking the saved attempt.')
        await lookupAttemptStatus(nextUncertain)
      } else {
        setAnswerError(info.message)
      }
    }
  }

  return (
    <section className="min-w-0" aria-labelledby="local-presence-title">
      {pageHeader}

      {trackedLocations.length > 1 ? (
        <div className="controls mb-10 flex flex-wrap items-center gap-3">
          <ActionMenu
            label={selectedPlaceLabel}
            menuLabel="Choose a place"
            icon={<MapPin aria-hidden="true" className="size-4" />}
            items={placeMenuItems}
          />
        </div>
      ) : null}

      <div data-numbers="" className="tabs flex flex-col border-b border-(--line-row) min-[960px]:flex-row min-[960px]:items-end">
        <div role="tablist" aria-label="Local presence figures" className="flex flex-wrap items-stretch gap-x-6 gap-y-3 min-[1400px]:gap-x-10">
          {(['shown', 'site', 'calls', 'way'] as const).map((key) => {
            const active = selectedMetric === key
            const currentVal = metricValueFor(activeTotals, key)
            const priorVal = priorTotals28 ? metricValueFor(priorTotals28, key) : null
            return (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={active}
                tabIndex={active ? 0 : -1}
                onClick={() => setSelectedMetric(key)}
                className={cn(
                  'tab relative flex min-w-[136px] min-[1400px]:min-w-[176px] flex-col pb-6 pr-2 min-[1400px]:pr-6 text-left',
                  "after:content-[''] after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:transition-colors after:duration-150",
                  active ? 'after:bg-(--color-text-primary)' : 'after:bg-transparent hover:after:bg-(--line-control)',
                  'focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-[6px] focus-visible:outline-(--you)',
                )}
              >
                <span className={cn('text-copy-15 font-medium transition-colors', active ? 'text-primary' : 'text-secondary')}>
                  {LOCAL_METRIC_META[key].label}
                </span>
                <span className="v mt-1.5 flex min-h-10 min-[1400px]:min-h-12 items-baseline whitespace-nowrap">
                  <span
                    className="text-heading-32 min-[1400px]:text-heading-40 tabular-nums text-primary"
                    title={currentVal.toLocaleString('en-US')}
                  >
                    {formatNumber(currentVal)}
                  </span>
                </span>
                <span className="b mt-1 block min-h-6 text-copy-14 text-secondary whitespace-nowrap">
                  <LocalDailyDelta current={currentVal} previous={priorVal} days={windowDaysCount} />
                </span>
              </button>
            )
          })}

          <div className="tab relative flex min-w-[136px] min-[1400px]:min-w-[176px] flex-col pb-6 pr-2 min-[1400px]:pr-6">
            <span className="text-copy-15 font-medium text-secondary">Rating</span>
            <span className="v mt-1.5 flex min-h-10 min-[1400px]:min-h-12 items-baseline whitespace-nowrap">
              {weightedRating === null ? (
                <span className="soft v8-soft self-center">No reviews yet</span>
              ) : (
                <span className="text-heading-32 min-[1400px]:text-heading-40 tabular-nums text-primary">
                  {weightedRating.toFixed(1)}
                </span>
              )}
            </span>
            <span className="b mt-1 block min-h-6 text-copy-14 text-secondary whitespace-nowrap">
              {weightedRating === null ? 'on Google' : 'out of 5 on Google'}
            </span>
          </div>
        </div>
      </div>

      <div
        className={cn(
          'grid grid-cols-1 gap-10 pt-8',
          whereItems.length > 0 && 'min-[960px]:grid-cols-[minmax(0,1fr)_344px] min-[960px]:gap-16',
        )}
      >
        <LocalDaysChart
          metricLabel={LOCAL_METRIC_META[selectedMetric].label}
          points={chartPoints}
        />
        {whereItems.length > 0 ? (
          <aside aria-labelledby="where-people-saw-heading" className="min-w-0">
            <h2 id="where-people-saw-heading" className="mb-4 text-heading-18 text-primary">Where people saw it</h2>
            <RankedList
              ariaLabelledBy="where-people-saw-heading"
              items={whereItems}
            />
          </aside>
        ) : null}
      </div>

      {availableTabs.length > 0 && activeTab !== null ? (
        <section aria-label="Local presence details" className="mt-[72px]">
          <div className="mb-3 flex min-h-10 flex-wrap items-center gap-4">
            <div className="hidden sm:block">
              <WorkspaceTabs
                id={tabsId}
                label="Local presence lists"
                options={availableTabs}
                value={activeTab}
                onChange={(next) => {
                  setRequestedTab(next)
                  setSearchQ('')
                  setVisibleRowsCount(INITIAL_ROWS)
                  setExpandedReview(null)
                }}
                className="flex flex-none items-center gap-0.5 whitespace-nowrap"
                tabClassName="inline-flex h-9 items-center rounded-lg px-3 text-copy-15-strong transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
                activeTabClassName="bg-(--picked) text-primary"
                inactiveTabClassName="text-secondary hover:text-primary"
              />
            </div>
            <div className="sm:hidden">
              <ActionMenu
                label={availableTabs.find(([key]) => key === activeTab)?.[1] ?? ''}
                menuLabel="Local presence lists"
                items={tabMenuItems}
              />
            </div>
            {activeTab === 'kw' && keywordPeriodNote ? (
              <span className="text-copy-14 text-secondary">{keywordPeriodNote}</span>
            ) : null}
            {activeTab === 'prof' ? (
              <span className="text-copy-14 text-secondary">
                {missingProfileRows > 0 ? `${missingProfileRows} missing` : 'All filled in'}
              </span>
            ) : null}
            <span className="flex-1" />
            {showSearch ? (
              <DataTableSearch
                value={searchQ}
                onChange={(next) => {
                  setSearchQ(next)
                  setVisibleRowsCount(INITIAL_ROWS)
                }}
                label={activeTab === 'kw' ? 'Find a search' : 'Find a review'}
                placeholder={activeTab === 'kw' ? 'Find a search' : 'Find a review'}
              />
            ) : null}
          </div>

          <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${activeTab}`}>
            {activeTab === 'kw' ? (
              filteredKeywords.length === 0 ? (
                <p className="py-6 text-copy-15 text-secondary">No matches</p>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full table-fixed border-collapse">
                      <thead>
                        <tr>
                          <th scope="col" className="h-11 border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">Search</th>
                          <th scope="col" className="h-11 w-[160px] border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">Times shown</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredKeywords.slice(0, visibleRowsCount).map((kw) => (
                          <tr key={`${kw.locationName}:${kw.keyword}`} className="h-15">
                            <td className="h-15 border-b border-(--line-row) pr-4 text-copy-15 font-medium text-primary">
                              <span data-quote="" title={kw.keyword} className="block truncate">{kw.keyword}</span>
                            </td>
                            <td className="h-15 border-b border-(--line-row) pr-4 text-copy-15 tabular-nums text-primary">
                              {kw.valueCount !== null ? (
                                kw.valueCount.toLocaleString('en-US')
                              ) : (
                                <span className="text-secondary">Under {kw.valueThreshold ?? 15}</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  <ShowMoreRows
                    buttonRef={moreRowsRef}
                    visibleCount={Math.min(visibleRowsCount, filteredKeywords.length)}
                    totalCount={filteredKeywords.length}
                    itemLabel="searches"
                    initialLimit={INITIAL_ROWS}
                    onShowMore={() => setVisibleRowsCount((c) => c + 100)}
                    onShowFewer={() => setVisibleRowsCount(INITIAL_ROWS)}
                    note={keywordTotal > sortedKeywords.length
                      ? `The ${sortedKeywords.length.toLocaleString('en-US')} with most views of ${keywordTotal.toLocaleString('en-US')}`
                      : undefined}
                  />
                </>
              )
            ) : activeTab === 'rev' ? (
              filteredReviews.length === 0 ? (
                <p className="py-6 text-copy-15 text-secondary">No matches</p>
              ) : (
                <>
                  <div className="overflow-x-auto">
                    <table className="w-full table-fixed border-collapse">
                      <thead>
                        <tr>
                          <th scope="col" className="h-11 w-[130px] border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">Rating</th>
                          <th scope="col" className="h-11 border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">Review</th>
                          <th scope="col" className="h-11 w-[190px] border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">From</th>
                          <th scope="col" className="h-11 w-[120px] border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">When</th>
                          <th scope="col" className="h-11 w-[110px] border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">Answered</th>
                          <th scope="col" className="h-11 w-11 border-b border-(--line-control)"><span className="sr-only">Details</span></th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredReviews.slice(0, visibleRowsCount).map((review) => {
                          const isOpen = expandedReview === review.reviewName
                          const reviewExternalUrl = safeExternalUrl(review.reviewUri)
                          return (
                            <Fragment key={review.reviewName}>
                              <tr
                                className={cn('h-15 cursor-pointer group', isOpen && 'open')}
                                onClick={(event) => {
                                  if ((event.target as HTMLElement).closest('button, a')) return
                                  setExpandedReview((curr) => (curr === review.reviewName ? null : review.reviewName))
                                }}
                              >
                                <td className={cn('h-15 pr-4 text-copy-15 tabular-nums', isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)')}>
                                  {review.starRating !== null ? (
                                    <span className="text-primary">{review.starRating} of 5</span>
                                  ) : (
                                    <span className="text-secondary">No rating</span>
                                  )}
                                </td>
                                <td className={cn('h-15 pr-4 text-copy-15', isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)')}>
                                  {review.comment ? (
                                    <span data-quote="" title={review.comment} className="block truncate text-primary group-hover:underline underline-offset-4 decoration-(--ds-gray-900)">
                                      {review.comment}
                                    </span>
                                  ) : (
                                    <span className="text-secondary">No words</span>
                                  )}
                                </td>
                                <td className={cn('h-15 pr-4 text-copy-15 text-primary', isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)')}>
                                  <span data-quote="" title={review.reviewerName ?? undefined} className="block truncate">
                                    {review.reviewerName ?? 'Anonymous'}
                                  </span>
                                </td>
                                <td className={cn('h-15 pr-4 text-copy-14 text-secondary whitespace-nowrap', isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)')}>
                                  {formatEasternCalendarDay(review.updateTime)}
                                </td>
                                <td className={cn('h-15 pr-4 text-copy-15', isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)')}>
                                  {review.replied === true ? (
                                    <span className="text-primary">Yes</span>
                                  ) : review.replied === false ? (
                                    <span className="text-secondary">No</span>
                                  ) : (
                                    <span className="text-secondary">Not known</span>
                                  )}
                                </td>
                                <td className={cn('h-15 w-11 text-right', isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)')}>
                                  <button
                                    type="button"
                                    aria-expanded={isOpen}
                                    aria-label={isOpen ? `Hide review from ${review.reviewerName ?? 'customer'}` : `Show review from ${review.reviewerName ?? 'customer'}`}
                                    onClick={() => setExpandedReview((curr) => (curr === review.reviewName ? null : review.reviewName))}
                                    className="ml-auto grid size-8 place-items-center rounded-lg text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                                  >
                                    <ChevronRight aria-hidden="true" className={cn('size-4 transition-transform duration-150', isOpen && 'rotate-90')} />
                                  </button>
                                </td>
                              </tr>
                              {isOpen ? (
                                <tr data-opened="" className="er">
                                  <td colSpan={6} data-opened="" className="border-b border-(--line-row) pb-5 pt-1 pl-4 text-copy-15 text-primary">
                                    <div className="grid gap-4">
                                      {review.comment ? (
                                        <p className="max-w-[760px] whitespace-pre-wrap text-copy-15 text-primary">
                                          <span data-quote="">{review.comment}</span>
                                        </p>
                                      ) : (
                                        <p className="max-w-[760px] text-copy-15 text-secondary">
                                          This person left stars and no words
                                        </p>
                                      )}
                                      {review.replyComment ? (
                                        <div className="max-w-[760px] border-l border-(--line-control) pl-4">
                                          <p className="text-label-13 text-secondary">Your answer</p>
                                          <p className="mt-1 whitespace-pre-wrap text-copy-14 text-primary">
                                            <span data-quote="">{review.replyComment}</span>
                                          </p>
                                        </div>
                                      ) : null}
                                      {((review.origin === 'gbp' && canReplyToReviews) || (review.origin === 'places' && reviewExternalUrl)) ? (
                                        <div className="flex flex-wrap items-center gap-3">
                                          {review.origin === 'gbp' && canReplyToReviews ? (
                                            <button
                                              type="button"
                                              onClick={(event) => openAnswerSheet(review, event.currentTarget)}
                                              className="inline-flex h-10 items-center rounded-lg border border-(--line-control) px-4 text-copy-15-strong text-primary hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                                            >
                                              {review.replied ? 'Edit answer' : 'Answer'}
                                            </button>
                                          ) : null}
                                          {review.origin === 'places' && reviewExternalUrl ? (
                                            <a
                                              href={reviewExternalUrl}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="link text-copy-15-strong"
                                            >
                                              Open on Google
                                            </a>
                                          ) : null}
                                        </div>
                                      ) : null}
                                    </div>
                                  </td>
                                </tr>
                              ) : null}
                            </Fragment>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                  <ShowMoreRows
                    buttonRef={moreRowsRef}
                    visibleCount={Math.min(visibleRowsCount, filteredReviews.length)}
                    totalCount={filteredReviews.length}
                    itemLabel="reviews"
                    initialLimit={INITIAL_ROWS}
                    onShowMore={() => setVisibleRowsCount((c) => c + 100)}
                    onShowFewer={() => setVisibleRowsCount(INITIAL_ROWS)}
                    note={placesReviewTotal > allReviews.length
                      ? `The ${allReviews.length.toLocaleString('en-US')} reviews Google shows of ${placesReviewTotal.toLocaleString('en-US')}`
                      : undefined}
                  />
                </>
              )
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full table-fixed border-collapse">
                  <thead>
                    <tr>
                      <th scope="col" className="h-11 border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">On the profile</th>
                      <th scope="col" className="h-11 w-[200px] border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">State</th>
                    </tr>
                  </thead>
                  <tbody>
                    {profileRows.map((row) => (
                      <tr key={row.key} className="h-15">
                        <td className="h-15 border-b border-(--line-row) pr-4 text-copy-15 font-medium text-primary">
                          {row.label}
                        </td>
                        <td className="h-15 border-b border-(--line-row) pr-4 text-copy-15">
                          {row.missingCount === 0 ? (
                            <span className="inline-flex items-center gap-2 font-medium text-primary">
                              <Check aria-hidden="true" className="size-4 text-positive" />
                              <span>Filled in</span>
                            </span>
                          ) : row.totalCount > 1 ? (
                            <span className="text-secondary">
                              Missing on {row.missingCount} of {row.totalCount}
                            </span>
                          ) : (
                            <span className="text-secondary">Missing</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </section>
      ) : null}

      <Sheet open={Boolean(answerReview)} onOpenChange={(open) => { if (!open) closeAnswerSheet() }}>
        <SheetContent defaultWidth={480} className="sheet bg-bg">
          <SheetHeader className="border-b border-(--line-row) pb-4">
            <SheetTitle>{answerReview?.replied ? 'Edit answer' : 'Answer review'}</SheetTitle>
            <SheetDescription>
              {answerReview?.reviewerName ? (
                <span>
                  Reply to <span data-quote="">{answerReview.reviewerName}</span>
                </span>
              ) : (
                'Send a reply to Google Business Profile.'
              )}
            </SheetDescription>
          </SheetHeader>
          {answerReview ? (
            <div className="flex-1 overflow-y-auto py-6">
              <div className="mb-6 border-b border-(--line-row) pb-4">
                <p className="text-label-13 text-secondary">
                  {answerReview.starRating !== null ? `${answerReview.starRating} of 5` : 'No rating'} · {formatEasternCalendarDay(answerReview.updateTime)}
                </p>
                <p className="mt-2 whitespace-pre-wrap text-copy-15 text-primary">
                  {answerReview.comment ? (
                    <span data-quote="">{answerReview.comment}</span>
                  ) : (
                    <span className="text-secondary">This person left stars and no words</span>
                  )}
                </p>
              </div>

              {uncertainAttempt ? (
                <div className="space-y-4">
                  {answerError ? (
                    <p role="alert" className="text-copy-14 text-caution">{answerError}</p>
                  ) : null}
                  {attemptLookupResult ? (
                    <p
                      role="status"
                      className={cn(
                        'text-copy-15',
                        attemptLookupResult.status === 'accepted'
                          ? 'text-positive'
                          : attemptLookupResult.status === 'rejected'
                            ? 'text-negative'
                            : 'text-caution',
                      )}
                    >
                      {attemptOutcomeCopy(attemptLookupResult)}
                    </p>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-3">
                    <button
                      type="button"
                      disabled={checkingAttempt}
                      onClick={asyncHandler(() => lookupAttemptStatus(uncertainAttempt))}
                      className="inline-flex h-10 items-center rounded-lg border border-(--line-control) px-4 text-copy-15-strong text-primary hover:bg-(--picked) disabled:opacity-50"
                    >
                      {checkingAttempt ? 'Checking…' : 'Check reply status'}
                    </button>
                    <button
                      type="button"
                      onClick={closeAnswerSheet}
                      className="inline-flex h-10 items-center rounded-lg px-4 text-copy-15-strong text-secondary hover:text-primary"
                    >
                      Close
                    </button>
                  </div>
                </div>
              ) : (
                <form className="grid gap-6" onSubmit={asyncHandler(handleSubmitAnswer)}>
                  <Fields one>
                    <Field label="Your answer" htmlFor="gbp-review-answer" wide>
                      <textarea
                        id="gbp-review-answer"
                        rows={5}
                        required
                        value={answerDraft}
                        onChange={(event) => setAnswerDraft(event.target.value)}
                        placeholder="Thank you for visiting…"
                      />
                    </Field>
                  </Fields>
                  {answerError ? (
                    <p role="alert" className="text-copy-14 text-negative">{answerError}</p>
                  ) : null}
                  <Saves
                    primaryType="submit"
                    primaryLabel={replyMutation.isPending ? 'Sending…' : answerReview.replied ? 'Save answer' : 'Send answer'}
                    saving={replyMutation.isPending}
                    onCancel={closeAnswerSheet}
                  />
                </form>
              )}
            </div>
          ) : null}
        </SheetContent>
      </Sheet>
    </section>
  )
}
