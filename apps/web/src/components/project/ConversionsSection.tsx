import { Fragment, useEffect, useId, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useRouter } from '@tanstack/react-router'
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  ChevronRight,
  Plus,
  Sparkles,
} from 'lucide-react'
import {
  deltaPercent,
  formatCalendarDay,
  formatMicros,
  formatNumber,
  formatPercent,
  GA_OVERVIEW_WINDOW_DAYS,
  GA_OVERVIEW_WINDOWS,
  googleAdsMetricsWindowSchema,
  isGaOverviewWindow,
  isRealDailyChange,
  ProviderNames,
  RatioUnits,
  type AiEngineLeadRateUnavailableReason,
  type ConversionTrackingContract,
  type ConversionTrackingContractWriteRequest,
  type ConversionTrackingOptionsDto,
  type GaMeasurementAnalysisDto,
  type GaOverviewResponse,
  type GaOverviewWindow,
  type GoogleAdsMetricsWindow,
} from '@canonry/canonry-contracts'
import {
  deleteApiV1ProjectsByNameConversionTrackingContractsByContractIdMutation,
  getApiV1ProjectsByNameConversionTrackingContractsOptions,
  getApiV1ProjectsByNameConversionTrackingOptionsOptions,
  getApiV1ProjectsByNameGaMeasurementAnalysisOptions,
  getApiV1ProjectsByNameGaOverviewOptions,
  getApiV1ProjectsByNameGaStatusOptions,
  getApiV1ProjectsByNameGoogleAdsPerformanceOptions,
  getApiV1ProjectsByNameGoogleAdsStatusOptions,
  getApiV1ProjectsByNameGtmStatusOptions,
  getApiV1ProjectsByNameOptions,
  postApiV1ProjectsByNameConversionTrackingContractsMutation,
  putApiV1ProjectsByNameConversionTrackingContractsByContractIdMutation,
} from '@canonry/canonry-api-client/react-query'

import { heyClient, isEmbed, isPublicDemo } from '../../api.js'
import { useAccount } from '../../contexts/account-context.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { extractApiErrorInfo, extractErrorMessage } from '../../lib/extract-error-message.js'
import { addToast } from '../../lib/toast-store.js'
import { cn } from '../../lib/utils.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { ConnectionMark } from '../settings/ConnectionMark.js'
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
import { PeriodMenu } from '../shared/PeriodMenu.js'
import { RankedList, type RankedListItem } from '../shared/RankedList.js'
import { SegmentedRadioGroup } from '../shared/SegmentedRadioGroup.js'
import { Field, Fields, Saves } from '../shared/SettingRows.js'
import { TrendCard, type TrendCardChange, type TrendCardFigure } from '../shared/TrendCard.js'
import { WorkspaceTabs } from '../shared/WorkspaceTabs.js'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet.js'

type ConversionsReport = '' | 'ads'
type AdsListTab = 'camps' | 'linked' | 'actions' | 'tags'
type AdsChartMetric = 'spent' | 'clicks' | 'conversions'
type ChannelSortKey = 'channel' | 'events' | 'rate' | 'change'
type SortDir = 'asc' | 'desc'

export interface ConversionsSelection {
  conversionsReport?: string
  conversionsWindow?: string
  conversionsList?: string
  conversionsQ?: string
}

export interface ConversionsSectionProps {
  projectName: string
  projectId?: string
  projectDomain?: string
  report?: unknown
  window?: unknown
  list?: unknown
  q?: unknown
  onSelectionChange?: (selection: ConversionsSelection) => void
  hasPageTitle?: boolean
}

const CONVERSIONS_STALE_MS = 30_000
const INITIAL_ROWS = 10
const ADS_WINDOWS: readonly GoogleAdsMetricsWindow[] = ['7d', '14d', '30d']
const ADS_WINDOW_DAYS: Record<GoogleAdsMetricsWindow, number> = { '7d': 7, '14d': 14, '30d': 30 }
const CONVERSION_FORMAT = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 })
const AMOUNT_FORMAT_DECIMALS = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const AMOUNT_FORMAT_WHOLE = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })

const LEAD_RATE_REASONS: Record<AiEngineLeadRateUnavailableReason, string> = {
  'no-data': 'No conversion events are measured for this project yet.',
  'sync-not-ready': 'The latest GA4 sessions or conversions sync did not finish, so rates are hidden until both are current.',
  'channel-leads-unfiltered': 'Conversions cannot follow the host or path filter here, so rates are hidden.',
  'paid-split-needs-landing-page': 'The paid and organic split needs landing pages GA4 did not report here, so rates are hidden.',
  'sessions-behind-leads': 'Conversions run past the last stored sessions, so rates are hidden until the GA4 sync catches up.',
  'sessions-missing-on-lead-days': 'Some days in this period have conversions but no stored sessions, so rates are hidden.',
  'sessions-before-leads': 'This period starts before conversions were first stored, so rates are hidden. Pick a shorter period.',
}

const ENGINE_CONNECTION_MARK: Record<string, string> = {
  chatgpt: `provider-${ProviderNames.openai}`,
  perplexity: `provider-${ProviderNames.perplexity}`,
  claude: `provider-${ProviderNames.claude}`,
  gemini: `provider-${ProviderNames.gemini}`,
}

function parseReport(raw: unknown): ConversionsReport {
  return raw === 'ads' ? 'ads' : ''
}

function parseGaWindow(raw: unknown): GaOverviewWindow {
  return isGaOverviewWindow(raw) ? raw : '30d'
}

function parseAdsWindow(raw: unknown): GoogleAdsMetricsWindow {
  const parsed = googleAdsMetricsWindowSchema.safeParse(raw)
  return parsed.success ? parsed.data : '30d'
}

function parseAdsListTab(raw: unknown): AdsListTab | null {
  return raw === 'camps' || raw === 'linked' || raw === 'actions' || raw === 'tags' ? raw : null
}

function formatDateSpan(start: string, end: string): string {
  const from = start.slice(0, 10)
  const to = end.slice(0, 10)
  return `${from.slice(0, 4) === to.slice(0, 4) ? formatChartDateMonthDay(from) : formatCalendarDay(from)} to ${formatCalendarDay(to)}`
}

function formatAdsMoney(micros: number | null, currency: string | null): string {
  if (micros === null || !Number.isFinite(micros)) return 'None'
  const wholeFromThousand = Math.abs(micros) >= 1_000_000_000
  if (currency === null) {
    return (wholeFromThousand ? AMOUNT_FORMAT_WHOLE : AMOUNT_FORMAT_DECIMALS).format(micros / 1_000_000)
  }
  return formatMicros(micros, currency, wholeFromThousand ? { fractionDigits: 0 } : {})
}

function formatAdsRatio(ratio: number | null): string {
  if (ratio === null || !Number.isFinite(ratio)) return 'None'
  return formatPercent(ratio, RatioUnits.fraction)
}

function formatRatePerHundred(events: number, sessions: number): string {
  if (sessions <= 0) return '0'
  return ((events / sessions) * 100).toFixed(1)
}

function isOtherChannelName(name: string): boolean {
  const normalized = name.trim().toLowerCase()
  return normalized === '(other)' || normalized === 'other'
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

function DailyDelta({
  current,
  previous,
  basis,
  neutralOnly = false,
}: {
  current: number
  previous: number | null
  basis: string
  neutralOnly?: boolean
}) {
  if (previous === null) return <span className="text-secondary">No earlier data</span>
  if (previous === 0) return <span className="text-secondary">Was 0</span>
  const pct = deltaPercent(current, previous)
  if (pct === null) return <span className="text-secondary">No earlier data</span>
  if (Math.abs(pct) > 999) {
    return <span className="text-secondary">Was {previous.toLocaleString('en-US')} {basis}</span>
  }
  if (pct === 0) {
    return <span className="delta text-secondary">No change {basis}</span>
  }
  const realMove = !neutralOnly && isRealDailyChange(previous, current)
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

function ReportSkeleton() {
  return (
    <div className="mt-8 space-y-8" aria-busy="true">
      <div className="flex flex-wrap gap-10 border-b border-(--line-row) pb-6">
        {[0, 1, 2, 3].map((idx) => (
          <div key={idx} className="min-w-[160px] space-y-2">
            <div className="h-4 w-24 animate-pulse rounded bg-(--card)" />
            <div className="h-10 w-28 animate-pulse rounded bg-(--card)" />
            <div className="h-4 w-32 animate-pulse rounded bg-(--card)" />
          </div>
        ))}
      </div>
      <div className="h-[336px] w-full animate-pulse rounded-xl bg-(--card)" />
      <p role="status" className="sr-only">Loading conversions…</p>
    </div>
  )
}

function KeyEventsChart({
  days,
  previousDaysCount,
}: {
  days: GaOverviewResponse['days']
  previousDaysCount: number
}) {
  const chartRows = useMemo(
    () => days.map((day) => ({
      date: day.date,
      previousDate: day.previousDate,
      current: day.values.keyEvents,
      previous: day.previousValues.keyEvents,
    })),
    [days],
  )
  const measuredCount = chartRows.filter((row) => row.current !== null).length
  const hasPrevious = chartRows.some((row) => row.previous !== null)
  const previousLabel = `${previousDaysCount} days before`

  if (measuredCount < 2) {
    return (
      <div className="solo">
        <p className="text-copy-15 text-secondary">The trend starts with the next check</p>
      </div>
    )
  }

  return (
    <div>
      <div role="img" aria-label="Key events per day" className="h-[336px] w-full">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={chartRows} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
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
                const row = (payload.length > 0 ? payload[0].payload : undefined) as (typeof chartRows)[number] | undefined
                if (!active || !row) return null
                return (
                  <div className={v8TooltipClassName}>
                    <p className="mb-1.5 font-semibold text-primary">Key events</p>
                    <p className="flex items-center justify-between gap-6">
                      <span className="text-secondary">{formatChartDateLabel(row.date)}</span>
                      <span className="tabular-nums text-primary">
                        {row.current === null ? 'Not recorded' : row.current.toLocaleString('en-US', { maximumFractionDigits: 1 })}
                      </span>
                    </p>
                    {hasPrevious ? (
                      <p className="flex items-center justify-between gap-6">
                        <span className="text-secondary">{row.previousDate ? formatChartDateLabel(row.previousDate) : previousLabel}</span>
                        <span className="tabular-nums text-secondary">
                          {row.previous === null ? 'Not recorded' : row.previous.toLocaleString('en-US', { maximumFractionDigits: 1 })}
                        </span>
                      </p>
                    ) : null}
                  </div>
                )
              }}
            />
            {hasPrevious ? (
              <Line
                type="linear"
                dataKey="previous"
                name={previousLabel}
                stroke="var(--rival)"
                strokeWidth={1.5}
                strokeDasharray="2 5"
                dot={false}
                activeDot={{ r: 3, strokeWidth: 0, fill: 'var(--rival)' }}
                connectNulls={shouldConnectSeries(chartRows.map((row) => row.previous))}
                isAnimationActive={false}
              />
            ) : null}
            <Line
              type="linear"
              dataKey="current"
              name="This period"
              stroke="var(--you)"
              strokeWidth={2.25}
              dot={false}
              activeDot={{ r: 5, strokeWidth: 2, stroke: 'var(--you)', fill: 'var(--ds-background-100)' }}
              connectNulls={shouldConnectSeries(chartRows.map((row) => row.current))}
              isAnimationActive={false}
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      {hasPrevious ? (
        <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-label-13 text-secondary">
          <span className="inline-flex items-center gap-2">
            <svg aria-hidden="true" width="18" height="10" viewBox="0 0 18 10">
              <line x1="0" y1="5" x2="18" y2="5" stroke="var(--you)" strokeWidth="2.25" />
            </svg>
            This period
          </span>
          <span className="inline-flex items-center gap-2">
            <svg aria-hidden="true" width="18" height="10" viewBox="0 0 18 10">
              <line x1="0" y1="5" x2="18" y2="5" stroke="var(--rival)" strokeWidth="1.5" strokeDasharray="3 3" />
            </svg>
            {previousLabel}
          </span>
        </div>
      ) : null}
      <div className="sr-only">
        <table>
          <caption>Key events per day</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">This period</th>
              {hasPrevious ? <th scope="col">{previousLabel}</th> : null}
            </tr>
          </thead>
          <tbody>
            {chartRows.map((row) => (
              <tr key={row.date}>
                <th scope="row">{formatChartDateLabel(row.date)}</th>
                <td>{row.current === null ? 'Not recorded' : row.current.toLocaleString('en-US', { maximumFractionDigits: 1 })}</td>
                {hasPrevious ? <td>{row.previous === null ? 'Not recorded' : row.previous.toLocaleString('en-US', { maximumFractionDigits: 1 })}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

interface ChannelRowVm {
  key: string
  label: string
  isOther: boolean
  eventCount: number
  prevEventCount: number | null
  sessions: number
  rate: number | null
}

function buildChannelRows(analysis: GaMeasurementAnalysisDto): {
  rows: ChannelRowVm[]
  latestBlock: { startDate: string; endDate: string } | null
} {
  const leadsChannels = analysis.leads.channels
  const acqChannels = analysis.acquisition.channels
  const latestBlock = analysis.leads.periods.find((p) => p.label === 'latest') ?? analysis.leads.periods.at(-1) ?? null

  const byKey = new Map<string, {
    label: string
    isOther: boolean
    eventCount: number
    prevEventCount: number | null
    sessions: number
  }>()

  for (const ch of leadsChannels) {
    const isOther = isOtherChannelName(ch.channelGroup)
    const key = isOther ? '__other__' : ch.channelGroup
    const label = isOther ? 'Other' : ch.channelGroup
    const latest = ch.periods.find((p) => p.label === 'latest') ?? ch.periods.at(-1)
    const prev = ch.periods.find((p) => p.label === 'previous') ?? (ch.periods.length >= 2 ? ch.periods.at(-2) : undefined)
    const existing = byKey.get(key)
    const ev = latest?.eventCount ?? 0
    const pv = prev ? prev.eventCount : null
    if (existing) {
      existing.eventCount += ev
      if (pv !== null) existing.prevEventCount = (existing.prevEventCount ?? 0) + pv
    } else {
      byKey.set(key, { label, isOther, eventCount: ev, prevEventCount: pv, sessions: 0 })
    }
  }

  for (const acq of acqChannels) {
    const isOther = isOtherChannelName(acq.channelGroup)
    const key = isOther ? '__other__' : acq.channelGroup
    const label = isOther ? 'Other' : acq.channelGroup
    const latest = acq.periods.find((p) => p.label === 'latest') ?? acq.periods.at(-1)
    const sess = latest?.sessions ?? 0
    const existing = byKey.get(key)
    if (existing) {
      existing.sessions += sess
    } else {
      byKey.set(key, { label, isOther, eventCount: 0, prevEventCount: null, sessions: sess })
    }
  }

  const rows: ChannelRowVm[] = [...byKey.entries()].map(([key, item]) => ({
    key,
    label: item.label,
    isOther: item.isOther,
    eventCount: item.eventCount,
    prevEventCount: item.prevEventCount,
    sessions: item.sessions,
    rate: item.sessions > 0 ? (item.eventCount / item.sessions) * 100 : null,
  }))

  return {
    rows,
    latestBlock: latestBlock ? { startDate: latestBlock.startDate, endDate: latestBlock.endDate } : null,
  }
}

function KeyEventsView({
  projectName,
  gaWindow,
  searchQ,
  onSearchQChange,
}: {
  projectName: string
  gaWindow: GaOverviewWindow
  searchQ: string
  onSearchQChange: (next: string) => void
}) {
  const { canWrite } = useAccount()
  const canManage = canWrite && !isEmbed() && !isPublicDemo()
  const [sortKey, setSortKey] = useState<ChannelSortKey>('events')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [visibleChannelsCount, setVisibleChannelsCount] = useState(INITIAL_ROWS)
  const [showAllAiAssistants, setShowAllAiAssistants] = useState(false)
  const channelsMoreRef = useRef<HTMLButtonElement>(null)

  const gaStatusQuery = useQuery({
    ...getApiV1ProjectsByNameGaStatusOptions({ client: heyClient, path: { name: projectName } }),
    staleTime: CONVERSIONS_STALE_MS,
  })
  const gaConnected = Boolean(gaStatusQuery.data?.connected)

  const overviewQuery = useQuery({
    ...getApiV1ProjectsByNameGaOverviewOptions({
      client: heyClient,
      path: { name: projectName },
      query: { window: gaWindow },
    }),
    enabled: gaConnected,
    staleTime: CONVERSIONS_STALE_MS,
  })

  const analysisQuery = useQuery({
    ...getApiV1ProjectsByNameGaMeasurementAnalysisOptions({
      client: heyClient,
      path: { name: projectName },
      query: { window: '60d', hostScope: 'all' },
    }),
    enabled: gaConnected,
    staleTime: CONVERSIONS_STALE_MS,
  })

  if (gaStatusQuery.isLoading) return <ReportSkeleton />

  if (gaStatusQuery.isError) {
    return (
      <EmptyPanel
        title="Could not load Google Analytics status"
        body={extractErrorMessage(gaStatusQuery.error)}
        action={(
          <button
            type="button"
            onClick={() => void gaStatusQuery.refetch()}
            className="inline-flex h-10 items-center rounded-lg border border-(--line-control) px-4 text-copy-15-strong text-primary hover:bg-(--picked)"
          >
            Try again
          </button>
        )}
      />
    )
  }

  if (!gaConnected) {
    return (
      <EmptyPanel
        title="Google Analytics is not connected"
        body="Connect it to see the key events each channel and AI assistant brings"
        action={canManage ? (
          <SettingsConnectionsLink
            projectName={projectName}
            className="inline-flex h-10 items-center rounded-lg bg-accent px-4 text-copy-15-strong text-on-inverse hover:opacity-90"
          >
            Connect Google Analytics
          </SettingsConnectionsLink>
        ) : undefined}
      />
    )
  }

  if (overviewQuery.isLoading) return <ReportSkeleton />

  if (overviewQuery.isError || !overviewQuery.data) {
    return (
      <EmptyPanel
        title="Key events did not load"
        body={overviewQuery.error ? extractErrorMessage(overviewQuery.error) : 'Try again in a moment.'}
        action={(
          <button
            type="button"
            onClick={() => {
              void overviewQuery.refetch()
              void analysisQuery.refetch()
            }}
            className="inline-flex h-10 items-center rounded-lg border border-(--line-control) px-4 text-copy-15-strong text-primary hover:bg-(--picked)"
          >
            Try again
          </button>
        )}
      />
    )
  }

  const overview = overviewQuery.data
  const analysis = analysisQuery.data
  const notSyncedYet = overview.syncedAt === null
  const totalKeyEvents = overview.totals.keyEvents
  const prevKeyEvents = overview.previousTotals.keyEvents
  const totalSessions = overview.totals.sessions
  const prevSessions = overview.previousTotals.sessions

  const perHundredRate = totalKeyEvents !== null && totalSessions !== null && totalSessions > 0
    ? (totalKeyEvents / totalSessions) * 100
    : totalKeyEvents !== null && totalSessions === 0
      ? 0
      : null
  const prevPerHundredRate = prevKeyEvents !== null && prevSessions !== null && prevSessions > 0
    ? (prevKeyEvents / prevSessions) * 100
    : null

  const previousSpan = overview.previous.startDate && overview.previous.endDate
    ? `from ${formatDateSpan(overview.previous.startDate, overview.previous.endDate)}`
    : ''

  const leadsNeverSynced = !analysis || analysis.leads.status === 'never-synced'
  const leadRateAvailable = analysis?.leads.aiEngines.leadRateAvailable ?? false
  const leadRateReason = analysis?.leads.aiEngines.leadRateUnavailableReason ?? null
  const leadRateReasonText = leadRateReason ? LEAD_RATE_REASONS[leadRateReason] : null

  const latestLeadBlock = analysis?.leads.periods.find((p) => p.label === 'latest') ?? analysis?.leads.periods.at(-1)
  const blockStart = latestLeadBlock?.startDate ?? null
  const blockSuffix = gaWindow !== '30d' && blockStart ? `, from ${formatCalendarDay(blockStart)}` : ''

  const searchLeadChannel = analysis?.leads.channels.find((ch) => ch.channelGroup.trim().toLowerCase() === 'organic search')
  const searchAcqChannel = analysis?.acquisition.channels.find((ch) => ch.channelGroup.trim().toLowerCase() === 'organic search')
  const searchEvents = (searchLeadChannel?.periods.find((p) => p.label === 'latest') ?? searchLeadChannel?.periods.at(-1))?.eventCount ?? 0
  const searchSessions = (searchAcqChannel?.periods.find((p) => p.label === 'latest') ?? searchAcqChannel?.periods.at(-1))?.sessions ?? 0

  const aiOrganicLatest = analysis?.leads.aiEngines.organic.periods.find((p) => p.label === 'latest')
    ?? analysis?.leads.aiEngines.organic.periods.at(-1)
  const aiEvents = aiOrganicLatest?.eventCount ?? 0
  const aiSessions = aiOrganicLatest?.sessions ?? 0

  // AI assistants rail rows: organic engines + unattributed merged into one "Other" sorted last
  const rawAiEntries: Array<{ key: string; engineId: string | null; label: string; count: number; rate: number | null }> = []
  if (analysis) {
    for (const eng of analysis.leads.aiEngines.organic.engines) {
      const latest = eng.periods.find((p) => p.label === 'latest') ?? eng.periods.at(-1)
      const count = latest?.eventCount ?? 0
      if (count > 0) {
        rawAiEntries.push({
          key: eng.engine,
          engineId: eng.engine,
          label: eng.label,
          count,
          rate: leadRateAvailable ? (latest?.leadRate ?? null) : null,
        })
      }
    }
    const unattrLatest = analysis.leads.aiEngines.organic.unattributed.periods.find((p) => p.label === 'latest')
      ?? analysis.leads.aiEngines.organic.unattributed.periods.at(-1)
    const unattrCount = unattrLatest?.eventCount ?? 0
    if (unattrCount > 0) {
      rawAiEntries.push({
        key: 'other',
        engineId: null,
        label: 'Other',
        count: unattrCount,
        rate: leadRateAvailable ? (unattrLatest?.leadRate ?? null) : null,
      })
    }
  }
  const mergedAiMap = new Map<string, { key: string; engineId: string | null; label: string; count: number; rate: number | null }>()
  for (const entry of rawAiEntries) {
    const isOther = entry.label.trim().toLowerCase() === 'other'
    const mapKey = isOther ? '__other__' : entry.key
    const existing = mergedAiMap.get(mapKey)
    if (existing) {
      existing.count += entry.count
    } else {
      mergedAiMap.set(mapKey, { ...entry, label: isOther ? 'Other' : entry.label })
    }
  }
  const sortedAiRows = [...mergedAiMap.values()].sort((a, b) => {
    const aOther = a.label === 'Other' ? 1 : 0
    const bOther = b.label === 'Other' ? 1 : 0
    if (aOther !== bOther) return aOther - bOther
    return b.count - a.count
  })
  const maxAiCount = Math.max(...sortedAiRows.map((r) => r.count), 0)
  const shownAiRows = showAllAiAssistants ? sortedAiRows : sortedAiRows.slice(0, 6)
  const aiItems: RankedListItem[] = shownAiRows.map((row) => {
    const markId = row.engineId ? ENGINE_CONNECTION_MARK[row.engineId] : undefined
    const icon = markId ? (
      <ConnectionMark id={markId} fallback={Sparkles} />
    ) : (
      <Sparkles aria-hidden="true" className="size-[18px] text-secondary" />
    )
    const hoverTitle = row.rate !== null
      ? `${(row.rate * 100).toFixed(1)} per 100 visits from ${row.label}`
      : row.label
    return {
      key: row.key,
      icon,
      label: row.label,
      title: hoverTitle,
      value: row.count.toLocaleString('en-US'),
      ratio: maxAiCount > 0 ? row.count / maxAiCount : 0,
    }
  })

  // Channels table
  const { rows: channelRows, latestBlock: channelsBlock } = analysis
    ? buildChannelRows(analysis)
    : { rows: [] as ChannelRowVm[], latestBlock: null }

  const normalizedQ = searchQ.trim().toLocaleLowerCase()
  const filteredChannels = normalizedQ
    ? channelRows.filter((row) => row.label.toLocaleLowerCase().includes(normalizedQ))
    : channelRows

  const sortedChannels = [...filteredChannels].sort((a, b) => {
    if (sortKey === 'events') {
      const aOther = a.isOther ? 1 : 0
      const bOther = b.isOther ? 1 : 0
      if (aOther !== bOther) return aOther - bOther
      const diff = sortDir === 'desc' ? b.eventCount - a.eventCount : a.eventCount - b.eventCount
      return diff !== 0 ? diff : a.label.localeCompare(b.label)
    }
    if (sortKey === 'channel') {
      return sortDir === 'asc' ? a.label.localeCompare(b.label) : b.label.localeCompare(a.label)
    }
    if (sortKey === 'rate') {
      if (a.rate === null && b.rate === null) return 0
      if (a.rate === null) return 1
      if (b.rate === null) return -1
      return sortDir === 'desc' ? b.rate - a.rate : a.rate - b.rate
    }
    // sortKey === 'change'
    const aChange = a.prevEventCount && a.prevEventCount > 0 ? deltaPercent(a.eventCount, a.prevEventCount) : null
    const bChange = b.prevEventCount && b.prevEventCount > 0 ? deltaPercent(b.eventCount, b.prevEventCount) : null
    if (aChange === null && bChange === null) return 0
    if (aChange === null) return 1
    if (bChange === null) return -1
    return sortDir === 'desc' ? bChange - aChange : aChange - bChange
  })

  const visibleChannels = sortedChannels.slice(0, visibleChannelsCount)

  function toggleChannelSort(nextKey: ChannelSortKey) {
    if (sortKey === nextKey) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))
    } else {
      setSortKey(nextKey)
      setSortDir(nextKey === 'channel' ? 'asc' : 'desc')
    }
  }

  return (
    <>
      <div data-numbers="" className="tabs flex flex-col border-b border-(--line-row) min-[960px]:flex-row min-[960px]:items-end">
        <div role="tablist" aria-label="Key events metrics" className="flex flex-wrap items-stretch gap-x-6 min-[1400px]:gap-x-10">
          <button
            type="button"
            role="tab"
            aria-selected="true"
            tabIndex={0}
            className="tab relative flex min-w-[136px] min-[1400px]:min-w-[176px] flex-col pb-6 pr-2 min-[1400px]:pr-6 text-left after:content-[''] after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:bg-(--color-text-primary) focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-[6px] focus-visible:outline-(--you)"
          >
            <span className="text-copy-15 font-medium text-primary">Key events</span>
            <span className="v mt-1.5 flex min-h-10 min-[1400px]:min-h-12 items-baseline whitespace-nowrap">
              {notSyncedYet || totalKeyEvents === null ? (
                <span className="soft v8-soft self-center">Not read yet</span>
              ) : (
                <span
                  className="text-heading-32 min-[1400px]:text-heading-40 tabular-nums text-primary"
                  title={totalKeyEvents.toLocaleString('en-US')}
                >
                  {formatNumber(totalKeyEvents)}
                </span>
              )}
            </span>
            <span className="b mt-1 block min-h-6 text-copy-14 text-secondary whitespace-nowrap">
              {notSyncedYet || totalKeyEvents === null ? (
                <span aria-hidden="true">&nbsp;</span>
              ) : (
                <DailyDelta current={totalKeyEvents} previous={prevKeyEvents} basis={previousSpan} />
              )}
            </span>
          </button>

          <div className="tab relative flex min-w-[136px] min-[1400px]:min-w-[176px] flex-col pb-6 pr-2 min-[1400px]:pr-6">
            <span className="text-copy-15 font-medium text-secondary">Per 100 visits</span>
            <span className="v mt-1.5 flex min-h-10 min-[1400px]:min-h-12 items-baseline whitespace-nowrap">
              {notSyncedYet || perHundredRate === null ? (
                <span className="soft v8-soft self-center">Not read yet</span>
              ) : (
                <span className="text-heading-32 min-[1400px]:text-heading-40 tabular-nums text-primary">
                  {perHundredRate.toFixed(1)}
                </span>
              )}
            </span>
            <span className="b mt-1 block min-h-6 text-copy-14 text-secondary whitespace-nowrap">
              {notSyncedYet || perHundredRate === null ? (
                <span aria-hidden="true">&nbsp;</span>
              ) : prevPerHundredRate === null ? (
                'No earlier data'
              ) : Math.abs(perHundredRate - prevPerHundredRate) < 0.05 ? (
                'No change'
              ) : (
                `Was ${prevPerHundredRate.toFixed(1)}`
              )}
            </span>
          </div>

          <div className="tab relative flex min-w-[136px] min-[1400px]:min-w-[176px] flex-col pb-6 pr-2 min-[1400px]:pr-6">
            <span className="text-copy-15 font-medium text-secondary">From search</span>
            <span className="v mt-1.5 flex min-h-10 min-[1400px]:min-h-12 items-baseline whitespace-nowrap">
              {notSyncedYet || leadsNeverSynced ? (
                <span className="soft v8-soft self-center">Not read yet</span>
              ) : (
                <span
                  className="text-heading-32 min-[1400px]:text-heading-40 tabular-nums text-primary"
                  title={searchEvents.toLocaleString('en-US')}
                >
                  {formatNumber(searchEvents)}
                </span>
              )}
            </span>
            <span className="b mt-1 block min-h-6 text-copy-14 text-secondary whitespace-nowrap">
              {notSyncedYet || leadsNeverSynced ? (
                <span aria-hidden="true">&nbsp;</span>
              ) : !leadRateAvailable && leadRateReasonText ? (
                <InfoTooltip text={leadRateReasonText}>Rate withheld</InfoTooltip>
              ) : (
                `${formatRatePerHundred(searchEvents, searchSessions)} per 100 search visits${blockSuffix}`
              )}
            </span>
          </div>

          <div className="tab relative flex min-w-[136px] min-[1400px]:min-w-[176px] flex-col pb-6 pr-2 min-[1400px]:pr-6">
            <span className="text-copy-15 font-medium text-secondary">From AI assistants</span>
            <span className="v mt-1.5 flex min-h-10 min-[1400px]:min-h-12 items-baseline whitespace-nowrap">
              {notSyncedYet || leadsNeverSynced ? (
                <span className="soft v8-soft self-center">Not read yet</span>
              ) : (
                <span
                  className="text-heading-32 min-[1400px]:text-heading-40 tabular-nums text-primary"
                  title={aiEvents.toLocaleString('en-US')}
                >
                  {formatNumber(aiEvents)}
                </span>
              )}
            </span>
            <span className="b mt-1 block min-h-6 text-copy-14 text-secondary whitespace-nowrap">
              {notSyncedYet || leadsNeverSynced ? (
                <span aria-hidden="true">&nbsp;</span>
              ) : !leadRateAvailable && leadRateReasonText ? (
                <InfoTooltip text={leadRateReasonText}>Rate withheld</InfoTooltip>
              ) : (
                `${formatRatePerHundred(aiEvents, aiSessions)} per 100 AI visits${blockSuffix}`
              )}
            </span>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-10 pt-8 min-[960px]:grid-cols-[minmax(0,1fr)_344px] min-[960px]:gap-16">
        <KeyEventsChart
          days={overview.days}
          previousDaysCount={GA_OVERVIEW_WINDOW_DAYS[gaWindow]}
        />
        <aside aria-labelledby="ai-assistants-heading" className="min-w-0">
          <h2 id="ai-assistants-heading" className="mb-4 text-heading-18 text-primary">AI assistants</h2>
          <RankedList
            ariaLabelledBy="ai-assistants-heading"
            items={aiItems}
            empty={
              analysisQuery.isLoading ? 'Loading AI assistants…'
                : 'No key events from AI assistants'
            }
            footer={
              <>
                <span>
                  {gaWindow !== '30d' && blockStart
                    ? `Key events from ${formatCalendarDay(blockStart)}`
                    : 'Key events, 30 days'}
                </span>
                {sortedAiRows.length > 6 ? (
                  <button
                    type="button"
                    onClick={() => setShowAllAiAssistants((v) => !v)}
                    className="link text-copy-14"
                  >
                    {showAllAiAssistants ? 'Show fewer' : `All ${sortedAiRows.length} assistants`}
                  </button>
                ) : null}
              </>
            }
          />
        </aside>
      </div>

      <section aria-labelledby="channels-list-heading" className="mt-[72px]">
        <div className="mb-3 flex min-h-10 flex-wrap items-center gap-4">
          <h2 id="channels-list-heading" className="text-heading-18 text-primary">Channels</h2>
          {channelsBlock ? (
            <span className="text-copy-14 text-secondary">
              {formatDateSpan(channelsBlock.startDate, channelsBlock.endDate)}
            </span>
          ) : null}
          <span className="flex-1" />
          {(channelRows.length > INITIAL_ROWS || searchQ.trim().length > 0) ? (
            <DataTableSearch
              value={searchQ}
              onChange={(next) => {
                onSearchQChange(next)
                setVisibleChannelsCount(INITIAL_ROWS)
              }}
              label="Find a channel"
              placeholder="Find a channel"
            />
          ) : null}
        </div>

        {analysisQuery.isLoading ? (
          <p role="status" className="py-6 text-copy-15 text-secondary">Loading channels…</p>
        ) : analysisQuery.isError ? (
          <p role="alert" className="py-6 text-copy-15 text-negative">
            Could not load channels: {extractErrorMessage(analysisQuery.error)}
          </p>
        ) : analysis?.leads.status === 'never-synced' ? (
          <p className="py-6 text-copy-15 text-secondary">Key events are not read yet</p>
        ) : analysis?.leads.status === 'error' ? (
          <p className="py-6 text-copy-15 text-negative" title={analysis.leads.error ?? undefined}>
            Failed
          </p>
        ) : sortedChannels.length === 0 ? (
          <p className="py-6 text-copy-15 text-secondary">
            {searchQ.trim() ? 'No matches' : 'No channel key events recorded yet'}
          </p>
        ) : (
          <>
            <div className="stack-table overflow-x-auto">
              <table className="w-full table-fixed border-collapse">
                <thead>
                  <tr>
                    <th
                      scope="col"
                      aria-sort={sortKey === 'channel' ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}
                      className="h-11 border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary whitespace-nowrap"
                    >
                      <button
                        type="button"
                        onClick={() => toggleChannelSort('channel')}
                        className="inline-flex items-center gap-1 text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                      >
                        Channel
                      </button>
                    </th>
                    <th
                      scope="col"
                      aria-sort={sortKey === 'events' ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}
                      className="h-11 w-[140px] border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary whitespace-nowrap"
                    >
                      <button
                        type="button"
                        onClick={() => toggleChannelSort('events')}
                        className="inline-flex items-center gap-1 text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                      >
                        Key events
                      </button>
                    </th>
                    <th
                      scope="col"
                      aria-sort={sortKey === 'rate' ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}
                      className="h-11 w-[160px] border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary whitespace-nowrap"
                    >
                      <button
                        type="button"
                        onClick={() => toggleChannelSort('rate')}
                        className="inline-flex items-center gap-1 text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                      >
                        Per 100 visits
                      </button>
                    </th>
                    <th
                      scope="col"
                      aria-sort={sortKey === 'change' ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}
                      className="h-11 w-[180px] border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary whitespace-nowrap"
                    >
                      <button
                        type="button"
                        onClick={() => toggleChannelSort('change')}
                        className="inline-flex items-center gap-1 text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                      >
                        Change
                      </button>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visibleChannels.map((row) => (
                    <tr key={row.key} className="h-15">
                      <td className="h-15 border-b border-(--line-row) pr-4 text-copy-15 font-medium text-primary">
                        <span data-quote="" className="block truncate" title={row.label}>{row.label}</span>
                      </td>
                      <td data-label="Key events" className="h-15 border-b border-(--line-row) pr-4 text-copy-15 tabular-nums text-primary">
                        {row.eventCount.toLocaleString('en-US')}
                      </td>
                      <td data-label="Per 100 visits" className="h-15 border-b border-(--line-row) pr-4 text-copy-15 tabular-nums text-primary">
                        {row.sessions > 0
                          ? (row.eventCount > 0 ? ((row.eventCount / row.sessions) * 100).toFixed(1) : '0')
                          : ''}
                      </td>
                      <td data-label="Change" className="h-15 border-b border-(--line-row) pr-4 text-copy-14">
                        <DailyDelta
                          current={row.eventCount}
                          previous={row.prevEventCount}
                          basis="in the 30 days before"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <ShowMoreRows
              buttonRef={channelsMoreRef}
              visibleCount={visibleChannels.length}
              totalCount={sortedChannels.length}
              itemLabel="channels"
              initialLimit={INITIAL_ROWS}
              onShowMore={() => {
                const nextCount = visibleChannelsCount + 100
                setVisibleChannelsCount(nextCount >= sortedChannels.length ? sortedChannels.length : nextCount)
              }}
              onShowFewer={() => setVisibleChannelsCount(INITIAL_ROWS)}
            />
          </>
        )}
      </section>
    </>
  )
}

function ConversionOptionField({
  id,
  label,
  options,
  synced,
  loading,
  failed,
  onRetry,
  emptyHint,
  value,
  onChange,
}: {
  id: string
  label: string
  options: ConversionTrackingOptionsDto['googleAds']['conversionActions']
  synced: boolean
  loading: boolean
  failed: boolean
  onRetry: () => void
  emptyHint: string
  value: string
  onChange: (next: string) => void
}) {
  const known = options.some((option) => option.id === value)
  const [manual, setManual] = useState(false)
  const useManual = manual || (value !== '' && !known && options.length > 0)

  if (loading) {
    return (
      <Field label={label} htmlFor={id} wide>
        <select id={id} disabled>
          <option>Loading…</option>
        </select>
      </Field>
    )
  }

  if (failed) {
    return (
      <Field
        label={label}
        htmlFor={id}
        wide
        error={(
          <span>
            Could not load the list.{' '}
            <button type="button" onClick={onRetry} className="link">Try again</button>
          </span>
        )}
      >
        <input id={id} required value={value} onChange={(event) => onChange(event.target.value)} />
      </Field>
    )
  }

  if (!synced || options.length === 0) {
    return (
      <Field label={label} htmlFor={id} wide help={synced ? 'Synced, but nothing to choose from yet.' : emptyHint}>
        <input id={id} required value={value} onChange={(event) => onChange(event.target.value)} />
      </Field>
    )
  }

  return (
    <div className="grid gap-1.5">
      <Field label={label} htmlFor={id} wide>
        {useManual ? (
          <input id={id} required value={value} onChange={(event) => onChange(event.target.value)} />
        ) : (
          <select id={id} required value={value} onChange={(event) => onChange(event.target.value)}>
            <option value="">Select {label.toLowerCase()}</option>
            {options.map((option) => (
              <option key={option.id} value={option.id}>
                {option.name}
                {option.detail ? ` (${option.detail})` : ''}
                {option.active ? '' : ', off'}
              </option>
            ))}
          </select>
        )}
      </Field>
      <button
        type="button"
        onClick={() => { setManual(!useManual); onChange('') }}
        className="w-fit text-copy-14 font-medium text-link hover:underline"
      >
        {useManual ? 'Choose from synced list' : 'Enter an ID manually'}
      </button>
    </div>
  )
}

function buildContractBody({
  name,
  eventName,
  conversionActionId,
  tagId,
  customerId,
  gtmAccountId,
  gtmContainerId,
  editingContract,
}: {
  name: string
  eventName: string
  conversionActionId: string
  tagId: string
  customerId: string
  gtmAccountId: string
  gtmContainerId: string
  editingContract: ConversionTrackingContract | null
}): ConversionTrackingContractWriteRequest {
  return {
    name: name.trim(),
    eventName: eventName.trim(),
    googleAds: {
      customerId: editingContract?.googleAds.customerId ?? customerId,
      conversionActionId: conversionActionId.trim(),
      ...(editingContract?.googleAds.conversionId ? { conversionId: editingContract.googleAds.conversionId } : {}),
      ...(editingContract?.googleAds.conversionLabel ? { conversionLabel: editingContract.googleAds.conversionLabel } : {}),
      campaignIds: editingContract?.googleAds.campaignIds ?? [],
      requireBiddableGoal: editingContract?.googleAds.requireBiddableGoal ?? true,
      requirePrimaryAction: editingContract?.googleAds.requirePrimaryAction ?? true,
    },
    gtm: {
      accountId: editingContract?.gtm.accountId ?? gtmAccountId,
      containerId: editingContract?.gtm.containerId ?? gtmContainerId,
      tagId: tagId.trim(),
      triggerIds: editingContract?.gtm.triggerIds ?? [],
      variableIds: editingContract?.gtm.variableIds ?? [],
    },
    runtime: editingContract?.runtime ?? {
      verificationRequired: true,
      requireTransactionId: true,
      requireValue: true,
      requireCurrency: true,
      productionHosts: [],
    },
  }
}

function GoogleAdsView({
  projectName,
  adsWindow,
  requestedTab,
  onTabChange,
  searchQ,
  onSearchQChange,
  linkSheetOpen,
  editingContract,
  onOpenLinkSheet,
  onCloseLinkSheet,
}: {
  projectName: string
  adsWindow: GoogleAdsMetricsWindow
  requestedTab: AdsListTab | null
  onTabChange: (tab: AdsListTab) => void
  searchQ: string
  onSearchQChange: (next: string) => void
  linkSheetOpen: boolean
  editingContract: ConversionTrackingContract | null
  onOpenLinkSheet: (contract: ConversionTrackingContract | null, opener?: HTMLElement | null) => void
  onCloseLinkSheet: () => void
}) {
  const queryClient = useQueryClient()
  const { canWrite } = useAccount()
  const canManage = canWrite && !isEmbed() && !isPublicDemo()
  const tabsId = useId()
  const [selectedMetric, setSelectedMetric] = useState<AdsChartMetric>('spent')
  const [expandedRow, setExpandedRow] = useState<string | null>(null)
  const [visibleRowsCount, setVisibleRowsCount] = useState(INITIAL_ROWS)
  const [lastUnlinked, setLastUnlinked] = useState<{ name: string; body: ConversionTrackingContractWriteRequest } | null>(null)
  const moreRowsRef = useRef<HTMLButtonElement>(null)

  // Sheet form state
  const [formName, setFormName] = useState('')
  const [formActionId, setFormActionId] = useState('')
  const [formTagId, setFormTagId] = useState('')
  const [formEventName, setFormEventName] = useState('')
  const [formError, setFormError] = useState<string | null>(null)

  useEffect(() => {
    if (!linkSheetOpen) return
    setFormError(null)
    if (editingContract) {
      setFormName(editingContract.name)
      setFormActionId(editingContract.googleAds.conversionActionId)
      setFormTagId(editingContract.gtm.tagId)
      setFormEventName(editingContract.eventName)
    } else {
      setFormName('')
      setFormActionId('')
      setFormTagId('')
      setFormEventName('')
    }
  }, [linkSheetOpen, editingContract])

  const googleAdsStatusQuery = useQuery({
    ...getApiV1ProjectsByNameGoogleAdsStatusOptions({ client: heyClient, path: { name: projectName } }),
    staleTime: CONVERSIONS_STALE_MS,
  })
  const gtmStatusQuery = useQuery({
    ...getApiV1ProjectsByNameGtmStatusOptions({ client: heyClient, path: { name: projectName } }),
    staleTime: CONVERSIONS_STALE_MS,
  })

  const adsConnected = Boolean(googleAdsStatusQuery.data?.connected)
  const performanceQuery = useQuery({
    ...getApiV1ProjectsByNameGoogleAdsPerformanceOptions({
      client: heyClient,
      path: { name: projectName },
      query: { window: adsWindow },
    }),
    enabled: adsConnected,
    staleTime: CONVERSIONS_STALE_MS,
  })

  const contractsQuery = useQuery({
    ...getApiV1ProjectsByNameConversionTrackingContractsOptions({ client: heyClient, path: { name: projectName } }),
    staleTime: CONVERSIONS_STALE_MS,
  })
  const optionsQuery = useQuery({
    ...getApiV1ProjectsByNameConversionTrackingOptionsOptions({ client: heyClient, path: { name: projectName } }),
    staleTime: CONVERSIONS_STALE_MS,
  })

  const createContractMutation = useMutation(postApiV1ProjectsByNameConversionTrackingContractsMutation({ client: heyClient }))
  const updateContractMutation = useMutation(putApiV1ProjectsByNameConversionTrackingContractsByContractIdMutation({ client: heyClient }))
  const deleteContractMutation = useMutation(deleteApiV1ProjectsByNameConversionTrackingContractsByContractIdMutation({ client: heyClient }))

  if (googleAdsStatusQuery.isLoading) return <ReportSkeleton />

  if (googleAdsStatusQuery.isError) {
    return (
      <EmptyPanel
        title="Could not load Google Ads status"
        body={extractErrorMessage(googleAdsStatusQuery.error)}
        action={(
          <button
            type="button"
            onClick={() => void googleAdsStatusQuery.refetch()}
            className="inline-flex h-10 items-center rounded-lg border border-(--line-control) px-4 text-copy-15-strong text-primary hover:bg-(--picked)"
          >
            Try again
          </button>
        )}
      />
    )
  }

  if (!adsConnected) {
    return (
      <EmptyPanel
        title="Google Ads is not connected"
        body="Connect it to see what ads cost and which conversions they bring"
        action={canManage ? (
          <SettingsConnectionsLink
            projectName={projectName}
            className="inline-flex h-10 items-center rounded-lg bg-accent px-4 text-copy-15-strong text-on-inverse hover:opacity-90"
          >
            Connect Google Ads
          </SettingsConnectionsLink>
        ) : undefined}
      />
    )
  }

  if (performanceQuery.isLoading) return <ReportSkeleton />

  if (performanceQuery.isError || !performanceQuery.data) {
    return (
      <EmptyPanel
        title="Google Ads data did not load"
        body={performanceQuery.error ? extractErrorMessage(performanceQuery.error) : 'Try again in a moment.'}
        action={(
          <button
            type="button"
            onClick={() => void performanceQuery.refetch()}
            className="inline-flex h-10 items-center rounded-lg border border-(--line-control) px-4 text-copy-15-strong text-primary hover:bg-(--picked)"
          >
            Try again
          </button>
        )}
      />
    )
  }

  const performance = performanceQuery.data
  const contracts = contractsQuery.data ?? []
  const options = optionsQuery.data
  const actions = options?.googleAds.conversionActions ?? []
  const tags = options?.gtm.tags ?? []
  const adsActionsSynced = options?.googleAds.syncedAt != null
  const gtmTagsSynced = options?.gtm.syncedAt != null
  const actionsById = new Map(actions.map((item) => [item.id, item]))
  const tagsById = new Map(tags.map((item) => [item.id, item]))

  const sortedCampaigns = [...performance.campaigns].sort((a, b) => b.totals.costMicros - a.totals.costMicros)
  const availableTabs: Array<readonly [AdsListTab, string]> = [
    ...(sortedCampaigns.length > 0 ? [['camps', `Campaigns ${sortedCampaigns.length}`] as const] : []),
    ...(contracts.length > 0 ? [['linked', `Linked conversions ${contracts.length}`] as const] : []),
    ...(actions.length > 0 ? [['actions', `In Google Ads ${actions.length}`] as const] : []),
    ...(tags.length > 0 ? [['tags', `Website tags ${tags.length}`] as const] : []),
  ]
  const activeTab: AdsListTab | null = availableTabs.some(([key]) => key === requestedTab)
    ? requestedTab
    : (availableTabs[0]?.[0] ?? null)

  const normalizedQ = searchQ.trim().toLocaleLowerCase()
  const filteredCampaigns = normalizedQ
    ? sortedCampaigns.filter((c) => (c.name ?? c.campaignId).toLocaleLowerCase().includes(normalizedQ))
    : sortedCampaigns
  const filteredActions = normalizedQ
    ? actions.filter((a) => `${a.name} ${a.detail}`.toLocaleLowerCase().includes(normalizedQ))
    : actions
  const filteredTags = normalizedQ
    ? tags.filter((t) => `${t.name} ${t.detail}`.toLocaleLowerCase().includes(normalizedQ))
    : tags

  const adsDays = ADS_WINDOW_DAYS[adsWindow]
  const source = performance.source
  const totals = performance.totals
  const comparison = performance.comparison
  const currency = source?.currencyCode ?? null
  const priorDaily = comparison?.priorDaily ?? []
  const hasPriorDaily = priorDaily.length > 0

  function buildAdsChange(current: number, prior: number | null, neutralOnly: boolean, ratio: number | null): TrendCardChange {
    if (!comparison || prior === null) return { kind: 'note', text: 'No earlier data' }
    if (prior === 0) return { kind: 'note', text: 'Was 0' }
    const basis = `in the ${comparison.days} days before`
    const pct = ratio !== null && Number.isFinite(ratio) ? ratio * 100 : deltaPercent(current, prior)
    if (pct === null || !Number.isFinite(pct)) return { kind: 'note', text: 'No earlier data' }
    if (Math.abs(pct) > 999) return { kind: 'note', text: `Was ${prior.toLocaleString('en-US')} ${basis}` }
    if (pct === 0) return { kind: 'delta', amount: '0%', direction: 'flat', tone: 'neutral', basis }
    return {
      kind: 'delta',
      amount: formatPercent(Math.abs(pct), RatioUnits.percent),
      direction: pct > 0 ? 'up' : 'down',
      tone: neutralOnly ? 'neutral' : pct > 0 ? 'better' : 'worse',
      basis,
    }
  }

  const adsFigures: TrendCardFigure[] = source ? [
    {
      key: 'spent',
      label: 'Spent',
      value: formatAdsMoney(totals.costMicros, currency),
      change: buildAdsChange(totals.costMicros, comparison?.prior.totals.costMicros ?? null, true, comparison?.change.costMicros ?? null),
      series: performance.daily.map((d, index) => ({
        date: d.date,
        current: d.costMicros,
        previous: hasPriorDaily ? (priorDaily[index]?.costMicros ?? null) : undefined,
        previousDate: hasPriorDaily ? priorDaily[index]?.date : undefined,
      })),
      formatValue: (v) => formatAdsMoney(v, currency),
      formatExact: (v) => formatAdsMoney(v, currency),
      allowDecimals: true,
    },
    {
      key: 'clicks',
      label: 'Clicks',
      value: formatNumber(totals.clicks),
      exactValue: totals.clicks.toLocaleString('en-US'),
      detail: totals.impressions > 0
        ? `${formatAdsRatio(totals.ctr)} of ${formatNumber(totals.impressions)} times shown`
        : '0 times shown',
      change: buildAdsChange(totals.clicks, comparison?.prior.totals.clicks ?? null, false, comparison?.change.clicks ?? null),
      changeMeta: comparison ? { kind: 'daily', previous: comparison.prior.totals.clicks, current: totals.clicks } : undefined,
      series: performance.daily.map((d, index) => ({
        date: d.date,
        current: d.clicks,
        previous: hasPriorDaily ? (priorDaily[index]?.clicks ?? null) : undefined,
        previousDate: hasPriorDaily ? priorDaily[index]?.date : undefined,
      })),
      formatValue: (v) => formatNumber(v),
      formatExact: (v) => v.toLocaleString('en-US'),
    },
    {
      key: 'conversions',
      label: 'Conversions',
      value: CONVERSION_FORMAT.format(totals.conversions),
      exactValue: !Number.isInteger(totals.conversions)
        ? 'Google Ads splits one conversion between the ads that led to it, so a count can end in .5'
        : totals.conversions.toLocaleString('en-US'),
      detail: totals.clicks > 0
        ? `${formatAdsRatio(totals.conversionRate)} of clicks`
        : '0 clicks',
      change: buildAdsChange(totals.conversions, comparison?.prior.totals.conversions ?? null, false, comparison?.change.conversions ?? null),
      changeMeta: comparison ? { kind: 'daily', previous: comparison.prior.totals.conversions, current: totals.conversions } : undefined,
      series: performance.daily.map((d, index) => ({
        date: d.date,
        current: d.conversions,
        previous: hasPriorDaily ? (priorDaily[index]?.conversions ?? null) : undefined,
        previousDate: hasPriorDaily ? priorDaily[index]?.date : undefined,
      })),
      formatValue: (v) => CONVERSION_FORMAT.format(v),
      formatExact: (v) => CONVERSION_FORMAT.format(v),
      allowDecimals: true,
    },
    {
      key: 'cost-per-conversion',
      label: 'Cost per conversion',
      value: totals.costPerConversionMicros !== null ? formatAdsMoney(totals.costPerConversionMicros, currency) : 'None',
      soft: totals.costPerConversionMicros === null,
      detail: totals.costPerConversionMicros !== null ? 'spent on each one' : 'no conversion yet',
    },
  ] : []

  const activeListTotal = activeTab === 'camps' ? filteredCampaigns.length
    : activeTab === 'linked' ? contracts.length
      : activeTab === 'actions' ? filteredActions.length
        : activeTab === 'tags' ? filteredTags.length
          : 0
  const showSearchForTab = activeTab !== null && activeTab !== 'linked' && (
    (activeTab === 'camps' && sortedCampaigns.length > INITIAL_ROWS)
    || (activeTab === 'actions' && actions.length > INITIAL_ROWS)
    || (activeTab === 'tags' && tags.length > INITIAL_ROWS)
    || searchQ.trim().length > 0
  )
  const searchPlaceholder = activeTab === 'camps' ? 'Find a campaign'
    : activeTab === 'actions' ? 'Find an action'
      : 'Find a tag'

  const tabMenuItems: ActionMenuItem[] = availableTabs.map(([key, label]) => ({
    key,
    label,
    selected: key === activeTab,
    onSelect: () => {
      setExpandedRow(null)
      setVisibleRowsCount(INITIAL_ROWS)
      onTabChange(key)
    },
  }))

  const adsStatus = googleAdsStatusQuery.data
  const gtmStatus = gtmStatusQuery.data
  const adsCustomerId = adsStatus?.connected ? adsStatus.connection.selection.customerId : null
  const gtmAccountId = gtmStatus?.connected ? gtmStatus.selection.accountId : null
  const gtmContainerId = gtmStatus?.connected ? gtmStatus.selection.containerId : null
  const missingConnectionMessage = !adsStatus?.connected || !adsCustomerId
    ? (!gtmStatus?.connected || !gtmAccountId || !gtmContainerId
        ? 'Google Ads and Tag Manager are not connected.'
        : 'Google Ads is not connected or has no selected customer.')
    : (!gtmStatus?.connected || !gtmAccountId || !gtmContainerId
        ? 'Tag Manager is not connected or has no selected container.'
        : null)

  async function handleSaveContract(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canManage) return
    const resolvedCustomerId = editingContract?.googleAds.customerId ?? adsCustomerId
    const resolvedAccountId = editingContract?.gtm.accountId ?? gtmAccountId
    const resolvedContainerId = editingContract?.gtm.containerId ?? gtmContainerId
    if (!resolvedCustomerId || !resolvedAccountId || !resolvedContainerId) {
      setFormError('Connect Google Ads and Tag Manager in Project settings, Connections first.')
      return
    }
    setFormError(null)
    const body = buildContractBody({
      name: formName,
      eventName: formEventName,
      conversionActionId: formActionId,
      tagId: formTagId,
      customerId: resolvedCustomerId,
      gtmAccountId: resolvedAccountId,
      gtmContainerId: resolvedContainerId,
      editingContract,
    })
    try {
      if (editingContract) {
        await updateContractMutation.mutateAsync({
          client: heyClient,
          path: { name: projectName, contractId: editingContract.id },
          body,
        })
      } else {
        await createContractMutation.mutateAsync({
          client: heyClient,
          path: { name: projectName },
          body,
        })
      }
      void invalidateProjectQueryDomain(queryClient, 'conversionTracking', { projectName })
      onCloseLinkSheet()
    } catch (err) {
      setFormError(extractApiErrorInfo(err).message)
    }
  }

  async function handleUnlink(contract: ConversionTrackingContract) {
    if (!canManage) return
    const restoreBody: ConversionTrackingContractWriteRequest = {
      name: contract.name,
      eventName: contract.eventName,
      googleAds: contract.googleAds,
      gtm: contract.gtm,
      runtime: contract.runtime,
    }
    try {
      await deleteContractMutation.mutateAsync({
        client: heyClient,
        path: { name: projectName, contractId: contract.id },
      })
      void invalidateProjectQueryDomain(queryClient, 'conversionTracking', { projectName })
      setExpandedRow(null)
      setLastUnlinked({ name: contract.name, body: restoreBody })
      addToast({
        title: `Unlinked ${contract.name}`,
        tone: 'neutral',
        dedupeKey: `unlink-contract:${contract.id}`,
        dedupeMode: 'replace',
      })
    } catch (err) {
      addToast({
        title: extractApiErrorInfo(err).message,
        tone: 'negative',
        dedupeKey: `unlink-contract-err:${contract.id}`,
        dedupeMode: 'replace',
      })
    }
  }

  async function handleUndoUnlink() {
    if (!lastUnlinked || !canManage) return
    try {
      await createContractMutation.mutateAsync({
        client: heyClient,
        path: { name: projectName },
        body: lastUnlinked.body,
      })
      void invalidateProjectQueryDomain(queryClient, 'conversionTracking', { projectName })
      setLastUnlinked(null)
    } catch (err) {
      addToast({
        title: extractApiErrorInfo(err).message,
        tone: 'negative',
        dedupeKey: 'undo-unlink-contract-err',
        dedupeMode: 'replace',
      })
    }
  }

  const savingContract = createContractMutation.isPending || updateContractMutation.isPending

  return (
    <>
      {!source ? (
        <EmptyPanel title="Google Ads data is not read yet" />
      ) : totals.costMicros === 0 ? (
        <EmptyPanel
          title={`No ads ran in the last ${adsDays} days`}
          body="Spend and conversions show here once an ad runs"
        />
      ) : (
        <TrendCard
          variant="v8"
          name="Google Ads figures"
          groups={[{ key: 'google-ads', figures: adsFigures }]}
          selected={[selectedMetric]}
          onSelect={(key) => {
            if (key === 'spent' || key === 'clicks' || key === 'conversions') setSelectedMetric(key)
          }}
          cadence="day"
          currentLabel="This period"
          previous={{
            label: `${comparison?.days ?? adsDays} days before`,
            available: hasPriorDaily,
          }}
          span={formatDateSpan(performance.startDate, performance.endDate)}
          hideSpan
          emptyChartMessage="No daily Google Ads figures yet."
          refreshing={performanceQuery.isFetching}
        />
      )}

      {lastUnlinked ? (
        <div role="status" className="mt-8 flex flex-wrap items-center gap-3 border-y border-(--line-row) py-3 text-copy-14 text-secondary">
          <span>Unlinked <span data-quote="" className="font-medium text-primary">{lastUnlinked.name}</span></span>
          {canManage ? (
            <button
              type="button"
              disabled={createContractMutation.isPending}
              onClick={asyncHandler(handleUndoUnlink)}
              className="link"
            >
              Undo
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setLastUnlinked(null)}
            className="ml-auto text-copy-14 text-secondary hover:text-primary"
          >
            Dismiss
          </button>
        </div>
      ) : null}

      {availableTabs.length > 0 && activeTab !== null ? (
        <section aria-label="Google Ads details" className="mt-[72px]">
          <div className="mb-3 flex min-h-10 flex-wrap items-center gap-4">
            <div className="hidden sm:block">
              <WorkspaceTabs
                id={tabsId}
                label="Google Ads lists"
                options={availableTabs}
                value={activeTab}
                onChange={(next) => {
                  setExpandedRow(null)
                  setVisibleRowsCount(INITIAL_ROWS)
                  onTabChange(next)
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
                menuLabel="Google Ads lists"
                items={tabMenuItems}
              />
            </div>
            <span className="flex-1" />
            {showSearchForTab ? (
              <DataTableSearch
                value={searchQ}
                onChange={(next) => {
                  onSearchQChange(next)
                  setVisibleRowsCount(INITIAL_ROWS)
                }}
                label={searchPlaceholder}
                placeholder={searchPlaceholder}
              />
            ) : null}
          </div>

          <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${activeTab}`}>
            {activeTab === 'camps' ? (
              filteredCampaigns.length === 0 ? (
                <p className="py-6 text-copy-15 text-secondary">No matches</p>
              ) : (
                <>
                  <div className="stack-table overflow-x-auto">
                    <table className="w-full table-fixed border-collapse">
                      <thead>
                        <tr>
                          <th scope="col" className="h-11 border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">Campaign</th>
                          <th scope="col" className="h-11 w-[130px] border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">Spent</th>
                          <th scope="col" className="h-11 w-[110px] border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">Clicks</th>
                          <th scope="col" className="h-11 w-[140px] border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">Conversions</th>
                          <th scope="col" className="h-11 w-11 border-b border-(--line-control)"><span className="sr-only">Details</span></th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredCampaigns.slice(0, visibleRowsCount).map((campaign) => {
                          const displayName = campaign.name ?? campaign.campaignId
                          const rowKey = `camp:${campaign.campaignId}`
                          const isOpen = expandedRow === rowKey
                          const statusWord = campaign.status === 'paused' ? 'Paused' : campaign.status === 'removed' ? 'Removed' : null
                          return (
                            <Fragment key={campaign.campaignId}>
                              <tr
                                className={cn('h-15 cursor-pointer group', isOpen && 'open')}
                                onClick={(event) => {
                                  if ((event.target as HTMLElement).closest('button, a')) return
                                  setExpandedRow((curr) => (curr === rowKey ? null : rowKey))
                                }}
                              >
                                <td className={cn('h-15 pr-4 text-copy-15', isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)')}>
                                  <div className="who flex flex-wrap items-center gap-x-3.5 gap-y-0.5 min-w-0">
                                    <span data-quote="" title={displayName} className="truncate font-medium text-primary group-hover:underline underline-offset-4 decoration-(--ds-gray-900)">
                                      {displayName}
                                    </span>
                                    {statusWord ? <span className="text-copy-14 text-secondary">{statusWord}</span> : null}
                                  </div>
                                </td>
                                <td data-label="Spent" className={cn('h-15 pr-4 text-copy-15 tabular-nums text-primary', isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)')}>
                                  {formatAdsMoney(campaign.totals.costMicros, currency)}
                                </td>
                                <td data-label="Clicks" className={cn('h-15 pr-4 text-copy-15 tabular-nums text-primary', isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)')}>
                                  {campaign.totals.clicks.toLocaleString('en-US')}
                                </td>
                                <td data-label="Conversions" className={cn('h-15 pr-4 text-copy-15 tabular-nums text-primary', isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)')}>
                                  {CONVERSION_FORMAT.format(campaign.totals.conversions)}
                                </td>
                                <td className={cn('h-15 w-11 text-right', isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)')}>
                                  <button
                                    type="button"
                                    aria-expanded={isOpen}
                                    aria-label={isOpen ? `Hide ${displayName}` : `Show ${displayName}`}
                                    onClick={() => setExpandedRow((curr) => (curr === rowKey ? null : rowKey))}
                                    className="ml-auto grid size-8 place-items-center rounded-lg text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                                  >
                                    <ChevronRight aria-hidden="true" className={cn('size-4 transition-transform duration-150', isOpen && 'rotate-90')} />
                                  </button>
                                </td>
                              </tr>
                              {isOpen ? (
                                <tr data-opened="" className="er">
                                  <td colSpan={5} data-opened="" className="border-b border-(--line-row) pb-5 pt-1 pl-4 text-copy-14 text-primary">
                                    <p className="facts-line flex flex-wrap gap-x-8 gap-y-1">
                                      <span><span className="text-secondary">Times shown</span> {campaign.totals.impressions.toLocaleString('en-US')}</span>
                                      <span><span className="text-secondary">Click rate</span> {formatAdsRatio(campaign.totals.ctr)}</span>
                                      <span><span className="text-secondary">Cost per click</span> {formatAdsMoney(campaign.totals.cpcMicros, currency)}</span>
                                      <span><span className="text-secondary">Cost per conversion</span> {formatAdsMoney(campaign.totals.costPerConversionMicros, currency)}</span>
                                    </p>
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
                    visibleCount={Math.min(visibleRowsCount, filteredCampaigns.length)}
                    totalCount={filteredCampaigns.length}
                    itemLabel="campaigns"
                    initialLimit={INITIAL_ROWS}
                    onShowMore={() => setVisibleRowsCount((c) => c + 100)}
                    onShowFewer={() => setVisibleRowsCount(INITIAL_ROWS)}
                    note={source && (source.truncated || (source.campaignsInInventory > 0 && source.campaignsQueried < source.campaignsInInventory))
                      ? source.campaignsInInventory > 0
                        ? `Totals cover the ${source.campaignsQueried.toLocaleString('en-US')} campaigns Google returned of ${source.campaignsInInventory.toLocaleString('en-US')}`
                        : `Totals cover the ${source.campaignsQueried.toLocaleString('en-US')} campaigns Google returned`
                      : undefined}
                  />
                </>
              )
            ) : activeTab === 'linked' ? (
              <div className="stack-table overflow-x-auto">
                <table className="w-full table-fixed border-collapse">
                  <thead>
                    <tr>
                      <th scope="col" className="h-11 border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">Conversion</th>
                      <th scope="col" className="h-11 w-[220px] border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">In Google Ads</th>
                      <th scope="col" className="h-11 w-[240px] border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">Website tag</th>
                      <th scope="col" className="h-11 w-[240px] border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">Event in Google Analytics</th>
                      <th scope="col" className="h-11 w-11 border-b border-(--line-control)"><span className="sr-only">Details</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {contracts.map((contract) => {
                      const rowKey = `linked:${contract.id}`
                      const isOpen = expandedRow === rowKey
                      const adsAction = actionsById.get(contract.googleAds.conversionActionId)
                      const gtmTag = tagsById.get(contract.gtm.tagId)
                      return (
                        <Fragment key={contract.id}>
                          <tr
                            className={cn('h-15 cursor-pointer group', isOpen && 'open')}
                            onClick={(event) => {
                              if ((event.target as HTMLElement).closest('button, a')) return
                              setExpandedRow((curr) => (curr === rowKey ? null : rowKey))
                            }}
                          >
                            <td className={cn('h-15 pr-4 text-copy-15 font-medium text-primary', isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)')}>
                              <span data-quote="" title={contract.name} className="block truncate group-hover:underline underline-offset-4 decoration-(--ds-gray-900)">
                                {contract.name}
                              </span>
                            </td>
                            <td data-label="In Google Ads" className={cn('h-15 pr-4 text-copy-15', isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)')}>
                              {adsAction ? (
                                <span data-quote="" title={adsAction.name} className="block truncate text-primary">{adsAction.name}</span>
                              ) : !adsActionsSynced ? (
                                <span className="text-secondary">Not read yet</span>
                              ) : (
                                <InfoTooltip tone="caution" label="Gone" text="It was linked and no longer exists">
                                  <span className="inline-flex items-center gap-1.5 text-caution">
                                    <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" />
                                    <span>Gone</span>
                                  </span>
                                </InfoTooltip>
                              )}
                            </td>
                            <td data-label="Website tag" className={cn('h-15 pr-4 text-copy-15', isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)')}>
                              {gtmTag ? (
                                <span data-quote="" title={gtmTag.name} className="block truncate text-primary">{gtmTag.name}</span>
                              ) : !gtmTagsSynced ? (
                                <span className="text-secondary">Not read yet</span>
                              ) : (
                                <InfoTooltip tone="caution" label="Gone" text="It was linked and no longer exists">
                                  <span className="inline-flex items-center gap-1.5 text-caution">
                                    <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0" />
                                    <span>Gone</span>
                                  </span>
                                </InfoTooltip>
                              )}
                            </td>
                            <td data-label="Event in Google Analytics" className={cn('h-15 pr-4 text-copy-15 text-primary', isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)')}>
                              <span data-quote="" title={contract.eventName} className="block truncate">{contract.eventName}</span>
                            </td>
                            <td className={cn('h-15 w-11 text-right', isOpen ? 'border-b border-transparent' : 'border-b border-(--line-row)')}>
                              <button
                                type="button"
                                aria-expanded={isOpen}
                                aria-label={isOpen ? `Hide ${contract.name}` : `Show ${contract.name}`}
                                onClick={() => setExpandedRow((curr) => (curr === rowKey ? null : rowKey))}
                                className="ml-auto grid size-8 place-items-center rounded-lg text-secondary hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                              >
                                <ChevronRight aria-hidden="true" className={cn('size-4 transition-transform duration-150', isOpen && 'rotate-90')} />
                              </button>
                            </td>
                          </tr>
                          {isOpen ? (
                            <tr data-opened="" className="er">
                              <td colSpan={5} data-opened="" className="border-b border-(--line-row) pb-5 pt-1 pl-4 text-copy-14 text-secondary">
                                <div className="grid gap-4">
                                  <p className="max-w-[760px] text-copy-15 text-primary">
                                    Canonry checks that each <span data-quote="">{contract.name.toLowerCase()}</span> reaches all three
                                  </p>
                                  {canManage ? (
                                    <div className="flex flex-wrap items-center gap-3">
                                      <button
                                        type="button"
                                        onClick={(event) => onOpenLinkSheet(contract, event.currentTarget)}
                                        className="inline-flex h-10 items-center rounded-lg border border-(--line-control) px-4 text-copy-15-strong text-primary hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
                                      >
                                        Change
                                      </button>
                                      <button
                                        type="button"
                                        disabled={deleteContractMutation.isPending}
                                        onClick={asyncHandler(() => handleUnlink(contract))}
                                        className="inline-flex h-10 items-center rounded-lg px-4 text-copy-15-strong text-negative hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:opacity-50"
                                      >
                                        Unlink
                                      </button>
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
            ) : (
              (() => {
                const items = activeTab === 'actions' ? filteredActions : filteredTags
                const noun = activeTab === 'actions' ? 'actions' : 'tags'
                const colLabel = activeTab === 'actions' ? 'Action' : 'Tag'
                if (items.length === 0) return <p className="py-6 text-copy-15 text-secondary">No matches</p>
                return (
                  <>
                    <div className="stack-table overflow-x-auto">
                      <table className="w-full table-fixed border-collapse">
                        <thead>
                          <tr>
                            <th scope="col" className="h-11 border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">{colLabel}</th>
                            <th scope="col" className="h-11 w-[140px] border-b border-(--line-control) pr-4 text-left text-label-14 font-normal text-secondary">State</th>
                          </tr>
                        </thead>
                        <tbody>
                          {items.slice(0, visibleRowsCount).map((item) => (
                            <tr key={item.id} className="h-15">
                              <td className="h-15 border-b border-(--line-row) pr-4 text-copy-15">
                                <div className="who flex flex-wrap items-center gap-x-3.5 gap-y-0.5 min-w-0">
                                  <span data-quote="" title={item.name} className="truncate font-medium text-primary">{item.name}</span>
                                  {item.detail ? <span className="truncate text-copy-14 text-secondary">{item.detail}</span> : null}
                                </div>
                              </td>
                              <td data-label="State" className={cn('h-15 border-b border-(--line-row) pr-4 text-copy-15', item.active ? 'text-primary' : 'text-secondary')}>
                                {item.active ? 'On' : 'Off'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <ShowMoreRows
                      buttonRef={moreRowsRef}
                      visibleCount={Math.min(visibleRowsCount, items.length)}
                      totalCount={activeListTotal}
                      itemLabel={noun}
                      initialLimit={INITIAL_ROWS}
                      onShowMore={() => setVisibleRowsCount((c) => c + 100)}
                      onShowFewer={() => setVisibleRowsCount(INITIAL_ROWS)}
                    />
                  </>
                )
              })()
            )}
          </div>
        </section>
      ) : null}

      <Sheet open={linkSheetOpen} onOpenChange={(open) => { if (!open) onCloseLinkSheet() }}>
        <SheetContent defaultWidth={480} className="sheet bg-bg">
          <SheetHeader className="border-b border-(--line-row) pb-4">
            <SheetTitle>{editingContract ? 'Change linked conversion' : 'Link a conversion'}</SheetTitle>
            <SheetDescription>
              Match a conversion in Google Ads, its website tag, and its event in Google Analytics.
            </SheetDescription>
          </SheetHeader>
          <div className="flex-1 overflow-y-auto py-6">
            {missingConnectionMessage ? (
              <div className="space-y-4">
                <p className="text-copy-15 text-secondary">{missingConnectionMessage}</p>
                {canManage ? (
                  <SettingsConnectionsLink
                    projectName={projectName}
                    className="link text-copy-15-strong"
                  >
                    Project settings, Connections
                  </SettingsConnectionsLink>
                ) : null}
              </div>
            ) : (
              <form id="link-conversion-form" className="grid gap-6" onSubmit={asyncHandler(handleSaveContract)}>
                <Fields one>
                  <Field label="Conversion name" htmlFor="link-conversion-name" wide>
                    <input
                      id="link-conversion-name"
                      required
                      maxLength={120}
                      placeholder="Booking completed"
                      value={formName}
                      onChange={(event) => setFormName(event.target.value)}
                    />
                  </Field>
                  <ConversionOptionField
                    id="link-conversion-ads-action"
                    label="Google Ads conversion action"
                    options={actions}
                    synced={adsActionsSynced}
                    loading={optionsQuery.isLoading}
                    failed={optionsQuery.isError}
                    onRetry={() => void optionsQuery.refetch()}
                    emptyHint="Sync Google Ads in Connections to list conversion actions."
                    value={formActionId}
                    onChange={setFormActionId}
                  />
                  <ConversionOptionField
                    id="link-conversion-gtm-tag"
                    label="Website tag"
                    options={tags}
                    synced={gtmTagsSynced}
                    loading={optionsQuery.isLoading}
                    failed={optionsQuery.isError}
                    onRetry={() => void optionsQuery.refetch()}
                    emptyHint="Sync Tag Manager in Connections to list website tags."
                    value={formTagId}
                    onChange={setFormTagId}
                  />
                  <Field label="Event in Google Analytics" htmlFor="link-conversion-ga-event" wide>
                    <input
                      id="link-conversion-ga-event"
                      required
                      placeholder="generate_lead"
                      value={formEventName}
                      onChange={(event) => setFormEventName(event.target.value)}
                    />
                  </Field>
                </Fields>
                {formError ? (
                  <p role="alert" className="text-copy-14 text-negative">{formError}</p>
                ) : null}
                <Saves
                  primaryType="submit"
                  primaryLabel={savingContract ? 'Saving…' : editingContract ? 'Save changes' : 'Link conversion'}
                  saving={savingContract}
                  onCancel={onCloseLinkSheet}
                />
              </form>
            )}
          </div>
        </SheetContent>
      </Sheet>
    </>
  )
}

export function ConversionsSection({
  projectName,
  projectDomain,
  report: reportProp,
  window: windowProp,
  list: listProp,
  q: qProp,
  onSelectionChange,
  hasPageTitle = false,
}: ConversionsSectionProps) {
  const { canWrite } = useAccount()
  const canManage = canWrite && !isEmbed() && !isPublicDemo()

  const [localReport, setLocalReport] = useState<ConversionsReport>(() => parseReport(reportProp))
  const [localGaWindow, setLocalGaWindow] = useState<GaOverviewWindow>(() => parseGaWindow(windowProp))
  const [localAdsWindow, setLocalAdsWindow] = useState<GoogleAdsMetricsWindow>(() => parseAdsWindow(windowProp))
  const [localListTab, setLocalListTab] = useState<AdsListTab | null>(() => parseAdsListTab(listProp))
  const [localQ, setLocalQ] = useState<string>(() => (typeof qProp === 'string' ? qProp : ''))

  const [linkSheetOpen, setLinkSheetOpen] = useState(false)
  const [editingContract, setEditingContract] = useState<ConversionTrackingContract | null>(null)
  const linkOpenerRef = useRef<HTMLElement | null>(null)

  const report = reportProp !== undefined ? parseReport(reportProp) : localReport
  const gaWindow = windowProp !== undefined ? parseGaWindow(windowProp) : localGaWindow
  const adsWindow = windowProp !== undefined ? parseAdsWindow(windowProp) : localAdsWindow
  const listTab = listProp !== undefined ? parseAdsListTab(listProp) : localListTab
  const searchQ = typeof qProp === 'string' ? qProp : localQ

  const projectQuery = useQuery({
    ...getApiV1ProjectsByNameOptions({ client: heyClient, path: { name: projectName } }),
    enabled: !projectDomain,
    staleTime: CONVERSIONS_STALE_MS,
  })
  const domain = projectDomain ?? projectQuery.data?.canonicalDomain ?? projectName

  const gaStatusQuery = useQuery({
    ...getApiV1ProjectsByNameGaStatusOptions({ client: heyClient, path: { name: projectName } }),
    enabled: report === '',
    staleTime: CONVERSIONS_STALE_MS,
  })
  const gaOverviewQuery = useQuery({
    ...getApiV1ProjectsByNameGaOverviewOptions({
      client: heyClient,
      path: { name: projectName },
      query: { window: gaWindow },
    }),
    enabled: report === '' && Boolean(gaStatusQuery.data?.connected),
    staleTime: CONVERSIONS_STALE_MS,
  })

  const googleAdsStatusQuery = useQuery({
    ...getApiV1ProjectsByNameGoogleAdsStatusOptions({ client: heyClient, path: { name: projectName } }),
    enabled: report === 'ads',
    staleTime: CONVERSIONS_STALE_MS,
  })
  const adsPerformanceQuery = useQuery({
    ...getApiV1ProjectsByNameGoogleAdsPerformanceOptions({
      client: heyClient,
      path: { name: projectName },
      query: { window: adsWindow },
    }),
    enabled: report === 'ads' && Boolean(googleAdsStatusQuery.data?.connected),
    staleTime: CONVERSIONS_STALE_MS,
  })

  const headerSub = (() => {
    if (report === '') {
      const ov = gaOverviewQuery.data
      if (gaStatusQuery.data?.connected && ov?.current.startDate && ov.current.endDate) {
        return `${domain} · Google Analytics, ${formatDateSpan(ov.current.startDate, ov.current.endDate)}`
      }
      return domain
    }
    const perf = adsPerformanceQuery.data
    if (googleAdsStatusQuery.data?.connected && perf?.source) {
      return `${domain} · Google Ads, ${formatDateSpan(perf.startDate, perf.endDate)}`
    }
    return domain
  })()

  function handleReportChange(next: ConversionsReport) {
    if (onSelectionChange) {
      onSelectionChange({
        conversionsReport: next === 'ads' ? 'ads' : undefined,
        conversionsList: undefined,
        conversionsQ: undefined,
      })
    } else {
      setLocalReport(next)
      setLocalListTab(null)
      setLocalQ('')
    }
  }

  function handleGaWindowChange(next: GaOverviewWindow) {
    if (onSelectionChange) onSelectionChange({ conversionsWindow: next })
    else setLocalGaWindow(next)
  }

  function handleAdsWindowChange(next: GoogleAdsMetricsWindow) {
    if (onSelectionChange) onSelectionChange({ conversionsWindow: next })
    else setLocalAdsWindow(next)
  }

  function handleTabChange(next: AdsListTab) {
    if (onSelectionChange) onSelectionChange({ conversionsList: next, conversionsQ: undefined })
    else {
      setLocalListTab(next)
      setLocalQ('')
    }
  }

  function handleQChange(next: string) {
    if (onSelectionChange) onSelectionChange({ conversionsQ: next || undefined })
    else setLocalQ(next)
  }

  function openLinkSheet(contract: ConversionTrackingContract | null, opener?: HTMLElement | null) {
    linkOpenerRef.current = opener ?? (document.activeElement as HTMLElement | null)
    setEditingContract(contract)
    setLinkSheetOpen(true)
  }

  function closeLinkSheet() {
    setLinkSheetOpen(false)
    setEditingContract(null)
    queueMicrotask(() => linkOpenerRef.current?.focus())
  }

  const showKeyEventsPeriod = report === '' && Boolean(gaStatusQuery.data?.connected) && Boolean(gaOverviewQuery.data)
  const showAdsPeriod = report === 'ads' && Boolean(googleAdsStatusQuery.data?.connected) && Boolean(adsPerformanceQuery.data?.source)

  return (
    <section className="min-w-0" aria-labelledby="conversions-page-title">
      <header className="mb-10 flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <h2 id="conversions-page-title" className={hasPageTitle ? 'sr-only' : 'text-heading-30 text-primary'}>Conversions</h2>
          <p className="sub text-copy-15 text-secondary">
            <span data-quote="">{domain}</span>
            {headerSub.length > domain.length ? headerSub.slice(domain.length) : null}
          </p>
        </div>
        {report === 'ads' && canManage && googleAdsStatusQuery.data?.connected ? (
          <button
            type="button"
            onClick={(event) => openLinkSheet(null, event.currentTarget)}
            className="inline-flex h-10 shrink-0 items-center gap-2 whitespace-nowrap rounded-lg bg-accent px-4 text-copy-15-strong text-on-inverse transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
          >
            <Plus aria-hidden="true" className="size-4" />
            <span>Link a conversion</span>
          </button>
        ) : null}
      </header>

      <div className="controls mb-10 flex flex-wrap items-center gap-3">
        <SegmentedRadioGroup
          label="Report"
          value={report}
          onChange={handleReportChange}
          options={[
            { value: '', label: 'Key events' },
            { value: 'ads', label: 'Google Ads' },
          ]}
        />
        <span className="flex-1" />
        {showKeyEventsPeriod ? (
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-copy-14 text-secondary">
              Compared with the {GA_OVERVIEW_WINDOW_DAYS[gaWindow]} days before
            </span>
            <PeriodMenu
              presets={GA_OVERVIEW_WINDOWS}
              value={gaWindow}
              onChange={handleGaWindowChange}
              label="Time period"
            />
          </div>
        ) : null}
        {showAdsPeriod ? (
          <PeriodMenu
            presets={ADS_WINDOWS}
            value={adsWindow}
            onChange={handleAdsWindowChange}
            label="Time period"
          />
        ) : null}
      </div>

      {report === '' ? (
        <KeyEventsView
          projectName={projectName}
          gaWindow={gaWindow}
          searchQ={searchQ}
          onSearchQChange={handleQChange}
        />
      ) : (
        <GoogleAdsView
          projectName={projectName}
          adsWindow={adsWindow}
          requestedTab={listTab}
          onTabChange={handleTabChange}
          searchQ={searchQ}
          onSearchQChange={handleQChange}
          linkSheetOpen={linkSheetOpen}
          editingContract={editingContract}
          onOpenLinkSheet={openLinkSheet}
          onCloseLinkSheet={closeLinkSheet}
        />
      )}
    </section>
  )
}
