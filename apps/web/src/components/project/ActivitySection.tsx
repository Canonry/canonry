import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, RefreshCw, Unplug, Upload } from 'lucide-react'
import { Link } from '@tanstack/react-router'
import { Button } from '../ui/button.js'
import { Card } from '../ui/card.js'
import {
  DataTablePagination,
  DataTableSearch,
  MiddleTruncatedText,
  ShowMoreRows,
  urlSearchText,
  useClientTable,
} from '../shared/DataTableControls.js'
import { ConnectionsLink } from '../shared/ConnectionsLink.js'
import { EmptyState } from '../shared/EmptyState.js'
import { AnalyticsSources, type SourceSelection } from './AnalyticsSources.js'
import {
  activityDailyCountChange,
  ActivityErrorState,
  ActivityLoadingState,
  activityPageLabel,
  activityPointDeltaChange,
  activityRelativeRatioChange,
  formatDateSpan,
  platformColors,
  PlatformColumnsChart,
  SectionHeading,
  SortHeader,
} from './ActivityParts.js'
import { AiVisitsTwoWays, LandingPagesBySource } from './ActivityDepth.js'
import { ActivityPagesReport, type ActivityPagesSortKey } from './ActivityPagesReport.js'
import { SegmentedRadioGroup } from '../shared/SegmentedRadioGroup.js'
import type { SortDir } from '../shared/SortableHeader.js'
import { PeriodMenu } from '../shared/PeriodMenu.js'
import { RankedList, type RankedListItem } from '../shared/RankedList.js'
import { TrendCard, type TrendCardFigure } from '../shared/TrendCard.js'
import { FailedReads } from '../shared/FailedReads.js'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet.js'
import { MetricsWindowPicker } from '../shared/MetricsWindowPicker.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { ExportRows } from './ReportTools.js'
import { PageHead } from './page-head.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import {
  formatCalendarDay,
  formatGaOverviewValue,
  formatNumber,
  formatPercent,
  formatPerThousand,
  GA_OVERVIEW_WINDOW_DAYS,
  GA_OVERVIEW_WINDOWS,
  GA_SEARCH_LANDING_DEFAULT_WINDOW,
  GA_SEARCH_LANDING_MAX_LIMIT,
  GA_SEARCH_LANDING_WINDOWS,
  gaSearchLandingHasSearchData,
  gaSearchLandingPageLabel,
  GoogleApps,
  isGaOverviewWindow,
  RatioUnits,
  StatusIntegrations,
  type GA4PropertySummaryDto,
  type GaOverviewResponse,
  type GaOverviewWindow,
  type GaSearchLandingPageRow,
  type GaSearchLandingPagesResponse,
  type GaSearchLandingWindow,
} from '@canonry/canonry-contracts'
import {
  connectGa,
  disconnectGa,
  fetchGaProperties,
  fetchGaStatus,
  fetchGoogleConnections,
  fetchSettings,
  heyClient,
  isEmbed,
  isPublicDemo,
  triggerGaSync,
} from '../../api.js'
import {
  getApiV1ProjectsByNameGaAcquisitionOptions,
  getApiV1ProjectsByNameGaAiReferralDailyOptions,
  getApiV1ProjectsByNameGaOverviewOptions,
  getApiV1ProjectsByNameGaSearchLandingPagesOptions,
  getApiV1ProjectsByNameGaStatusOptions,
  getApiV1ProjectsByNameGaTrafficOptions,
  getApiV1ProjectsByNameQueryKey,
  getApiV1ProjectsQueryKey,
  getApiV1StatusOptions,
} from '@canonry/canonry-api-client/react-query'
import type {
  ApiGaSocialPlatformPerformance,
  ApiGaSocialPlatformRow,
  ApiGaSocialPlatformSource,
  ApiGaStatus,
  ApiGaTraffic,
  ApiProject,
  GA4AiReferralDailyDto,
} from '../../api.js'
import { usePageChoice } from '../../hooks/use-page-choice.js'
import { TRAFFIC_STALE_MS } from '../../queries/query-client.js'
import { useAccount } from '../../contexts/account-context.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { extractApiErrorInfo, extractErrorMessage } from '../../lib/extract-error-message.js'
import { googleSignInApp } from '../../lib/google-sign-in.js'
import { OneClickSignInHelp } from './GoogleSignIn.js'
import { startGoogleOAuthPopup } from '../../lib/google-oauth-popup.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { formatSweepDay } from '../../lib/format-helpers.js'
import { decodeSocialSourceLabel } from '../../lib/social-source-label.js'
import { sourceUpdates } from '../../lib/source-updates.js'
import { trafficTimeAgo } from '../server-traffic/TrafficSourceTable.js'

const TRAFFIC_WINDOWS = GA_OVERVIEW_WINDOWS

const EMPTY_AI_DAILY: GA4AiReferralDailyDto = {
  days: [],
  sources: [],
  totalSessions: 0,
  totalPaidSessions: 0,
  totalOrganicSessions: 0,
  byEngine: { series: [], otherCount: 0, days: [] },
}

export const ACTIVITY_COPY = {
  siteTrafficTooltip: 'GA4\'s own figures for the complete days ending yesterday, as GA4 counts them, each against the period of the same length before it. Pick a figure in any slot to chart it by day.',
  siteTrafficFallbackTooltip: 'Sessions, Google organic search sessions and distinct users from GA4. Distinct users are unavailable when the selected range has no stored GA4 aggregate.',
  channelTooltip: 'GA4 sessions split into five channels that do not overlap. AI sessions are taken out of the channel GA4 filed them under before the rest is counted.',
  organicTooltip: 'Sessions from Google organic search, after AI sessions are taken out.',
  socialTooltip: 'Organic Social and Paid Social sessions, after AI sessions are taken out.',
  directTooltip: 'Sessions with no source: bookmarks, typed URLs, untagged email and in-app browsers. AI visits that send no referrer land here too.',
  aiTooltip: 'Sessions in GA4\'s AI Assistant channel or from a known AI source. Paid AI comes from paid UTM values or a GA4 paid channel group. AI visits that send no referrer count as Direct, so this is a floor.',
  otherTooltip: 'Every other GA4 channel, such as Referral, Email, Paid Search, Display and Video.',
  aiEnginesTooltip: 'AI referral sessions by engine. Open an engine to see the sources GA4 reported. Unattributed AI is AI traffic whose source names no engine.',
  aiChartLabel: 'AI sessions by engine',
  socialTooltip2: 'Sessions GA4 classifies as Organic Social or Paid Social, grouped by platform. Open a platform to see the sources GA4 reported for it.',
  platformsTooltip: 'Platforms with sessions in this period. A source no platform matches counts as its own platform.',
  paidSocialTooltip: 'Sessions in GA4\'s Paid Social channel.',
  socialChartLabel: 'Social sessions by platform',
  unmatchedDestinations: 'Landing pages could not be matched to this source’s sessions for this period.',
  socialPlatformTooltip: 'Sessions from social and creator platforms in every GA4 channel, grouped by platform. Tagged ads and creator links count under their platform even when GA4 files them elsewhere, such as fb_ads under Paid Other, so this can be more than the Social channel in Traffic. Open a platform to see its sources.',
  platformPaidTooltip: 'Platform sessions with a paid signal: a GA4 paid channel group, or a paid source or medium such as fb_ads, cpc or paid.',
  bestConvertingTooltip: 'The ranked platform with the most conversions per 1,000 sessions.',
  conversionsHelp: (events: readonly string[]) => (events.length > 0
    ? `Counted GA4 events: ${events.join(', ')}. Each is credited to the source of the session it happened in.`
    : 'No conversion events are measured for this project.'),
  perThousandHelp: (minSessions: number) => `Conversions for every 1,000 sessions: what a visit from the platform is worth, before you know its cost per click. Platforms with fewer than ${minSessions.toLocaleString()} sessions are shown but not ranked. Whole site counts every channel.`,
  rankHelp: (minSessions: number) => `Platforms ordered by conversions per 1,000 sessions, then by conversions. Only platforms with at least ${minSessions.toLocaleString()} sessions are ranked.`,
  tooFewSessions: (minSessions: number) => `Fewer than ${minSessions.toLocaleString()} sessions, so not ranked`,
  notRanked: 'Too few sessions',
  notMeasured: 'Not measured',
  siteLabel: 'Whole site',
  siteScope: 'every channel',
  paidClassTitle: 'A GA4 paid channel group, or a paid source or medium',
  organicClassTitle: 'No paid signal in the channel group, source or medium',
  noneRanked: 'None ranked',
  rateReasons: {
    'no-data': 'No conversion events are measured for this project yet, so platforms are not ranked.',
    'sync-not-ready': 'The latest GA4 sessions or conversions sync did not finish, so rates are hidden until both are current.',
    'channel-leads-unfiltered': 'Conversions cannot follow the host or path filter here, so rates are hidden.',
    'paid-split-needs-landing-page': 'The paid and organic split needs landing pages GA4 did not report here, so rates are hidden.',
    'sessions-behind-leads': 'Conversions run past the last stored sessions, so rates are hidden until the GA4 sync catches up.',
    'sessions-missing-on-lead-days': 'Some days in this period have conversions but no stored sessions, so rates are hidden.',
    'sessions-before-leads': 'This period starts before conversions were first stored, so rates are hidden. Pick a shorter period.',
  } satisfies Record<NonNullable<ApiGaSocialPlatformPerformance['conversionRateUnavailableReason']>, string>,
  noAiReferrals: 'No AI referrals in this period.',
  noAiLandingPages: 'No AI landing pages in this period.',
  noSocial: 'No social sessions in this period.',
  noneInPeriod: 'None in this period',
  aiHistoryTooltip: 'Daily AI crawls, page fetches and visits from connected traffic sources, with GA4 visits beside server visits.',
} as const

export type ActivityReport = 'visitors' | 'pages' | 'social'
export type ActivityChannelKey = 'organic' | 'social' | 'direct' | 'ai' | 'other'
export type ActivityFullList = 'assistants' | 'pages' | `channel:${ActivityChannelKey}`
const VISITOR_METRICS = ['sessions', 'organicSessions', 'ai', 'engagementRate', 'keyEvents'] as const
/** One click further: who the visitors are and how they read. */
const MORE_VISITOR_METRICS = ['activeUsers', 'newUsers', 'views', 'averageEngagementTimeSeconds', 'bounceRate'] as const
type MoreVisitorMetric = (typeof MORE_VISITOR_METRICS)[number]
type VisitorMetricKey = (typeof VISITOR_METRICS)[number] | MoreVisitorMetric
const isMoreMetric = (key: VisitorMetricKey): key is MoreVisitorMetric => (MORE_VISITOR_METRICS as readonly string[]).includes(key)
const MORE_METRIC_WORDS: Record<MoreVisitorMetric, { label: string; help?: string }> = {
  activeUsers: { label: 'Visitors', help: 'Active users in Google Analytics: people who engaged with the site at least once' },
  newUsers: { label: 'New visitors', help: 'People Google Analytics had not seen on this site before' },
  views: { label: 'Page views' },
  averageEngagementTimeSeconds: { label: 'Time per visitor', help: 'Average engagement time: how long pages were open and in view, for each active user' },
  bounceRate: { label: 'Left at once', help: 'Bounce rate: visits under 10 seconds with one page and no key event' },
}

type ActivitySelection = SourceSelection & {
  activityReport?: ActivityReport
  activityWindow?: GaOverviewWindow
  activitySocialSource?: 'server' | 'ga4'
  activityList?: string
  activityPagesBy?: ActivityPagesSortKey
}

const CHANNEL_LABELS: Record<ActivityChannelKey, string> = {
  organic: 'Organic search',
  social: 'Social',
  direct: 'Direct',
  ai: 'AI assistants',
  other: 'Other',
}

function parseActivityReport(value: unknown): ActivityReport {
  if (value === 'pages' || value === 'social') return value
  return 'visitors'
}

function parseActivityList(value: unknown): ActivityFullList | undefined {
  if (value === 'assistants' || value === 'pages') return value
  if (typeof value === 'string' && value.startsWith('channel:')) {
    const channel = value.slice('channel:'.length)
    if (channel === 'organic' || channel === 'social' || channel === 'direct' || channel === 'ai' || channel === 'other') {
      return `channel:${channel}`
    }
  }
  return undefined
}

function formatWindow(start: string | null, end: string | null): string | null {
  return start && end ? formatDateSpan(start, end) : null
}

/** Map the sticky Activity period to GA4's Search Console landing-page report windows (30d uses GA4's 28d snapshot). */
function searchWindowForOverview(window: GaOverviewWindow): GaSearchLandingWindow {
  switch (window) {
    case '7d': return '7d'
    case '30d': return '28d'
    case '90d': return '90d'
    case '180d': return '180d'
  }
}

function resolveCachedProjectDomain(queryClient: ReturnType<typeof useQueryClient>, projectName: string): string | undefined {
  const project = queryClient.getQueryData<ApiProject>(
    getApiV1ProjectsByNameQueryKey({ client: heyClient, path: { name: projectName } }),
  )
  if (project?.canonicalDomain) return project.canonicalDomain
  const projects = queryClient.getQueryData<ApiProject[]>(getApiV1ProjectsQueryKey({ client: heyClient }))
  return projects?.find(item => item.name === projectName)?.canonicalDomain
}

/**
 * Activity report (`ACT-1`..`ACT-7`): GA4-only report with `Visitors | Pages | Social`
 * switch and a single `PeriodMenu` (`7d | 30d | 90d | 180d`).
 */
export function ActivitySection({
  projectName,
  projectDomain,
  report,
  window,
  list,
  pagesBy,
  onSelectionChange,
  source,
  targetKey,
}: {
  source?: unknown
  targetKey?: unknown
  projectName: string
  projectDomain?: string
  report?: unknown
  window?: unknown
  list?: unknown
  pagesBy?: unknown
  onSelectionChange?: (selection: ActivitySelection) => void
}) {
  const [selection, setSelection] = useState<ActivitySelection>({})

  const active = parseActivityReport(onSelectionChange ? report : selection.activityReport)
  const range = onSelectionChange ? window : selection.activityWindow
  const trafficWindow = isGaOverviewWindow(range) ? range : '30d'
  const activeList = parseActivityList(onSelectionChange ? list : selection.activityList)
  const activePagesBy = onSelectionChange ? pagesBy : selection.activityPagesBy

  function change(patch: ActivitySelection) {
    if (onSelectionChange) onSelectionChange(patch)
    else setSelection(current => ({ ...current, ...patch }))
  }

  const selected = onSelectionChange ? {
    activitySource: typeof source === 'string' ? source : undefined,
    activityTargetKey: typeof targetKey === 'string' ? targetKey : undefined,
  } : selection

  const periodControl = (
    <PeriodMenu
      presets={TRAFFIC_WINDOWS}
      value={trafficWindow}
      onChange={activityWindow => change({ activityWindow })}
      label="Traffic time period"
      align="right"
    />
  )

  const gaReport = (
    <ClickThroughActivity
      key={projectName}
      projectName={projectName}
      projectDomain={projectDomain}
      report={active}
      window={trafficWindow}
      activeList={activeList}
      pagesBy={activePagesBy}
      onReportChange={activityReport => change({ activityReport, activityList: undefined })}
      onWindowChange={activityWindow => change({ activityWindow })}
      onListChange={activityList => change({ activityList })}
      onPagesByChange={activityPagesBy => change({ activityPagesBy })}
      periodControl={periodControl}
    />
  )

  return (
    <div className="min-w-0">
      <AnalyticsSources
        projectName={projectName}
        selected={selected}
        onChange={change}
        social={active !== 'visitors'}
        window={trafficWindow}
        periodControl={periodControl}
        serverHistory={null}
      >
        {gaReport}
      </AnalyticsSources>
    </div>
  )
}

/** GA4 reads and actions for Activity and Project settings. */
function useGaActivity(projectName: string, trafficWindow: GaOverviewWindow | 'all', settingsOnly = false) {
  const queryClient = useQueryClient()
  const { account, canWrite, isAdmin } = useAccount()
  const actor = account?.name
  const context = useMemo(() => ({ projectName, trafficWindow, actor, canWrite, isAdmin }),
    [projectName, trafficWindow, actor, canWrite, isAdmin])
  const active = useRef<typeof context | null>(null)
  useLayoutEffect(() => {
    active.current = context
    return () => { active.current = null }
  }, [context])
  const currentAction = () => active.current === context && canWrite && !isEmbed() && !isPublicDemo()
  const [actionError, setActionError] = useState<string | null>(null)
  const [syncError, setSyncError] = useState<string | null>(null)
  const days = isGaOverviewWindow(trafficWindow) ? GA_OVERVIEW_WINDOW_DAYS[trafficWindow] : 30
  const [status, setStatus] = useState<ApiGaStatus | null>(null)
  const [traffic, setTraffic] = useState<ApiGaTraffic | null>(null)
  const [loading, setLoading] = useState(true)
  const [reload, setReload] = useState(0)
  const [syncing, setSyncing] = useState(false)
  const [disconnecting, setDisconnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [aiDaily, setAiDaily] = useState<GA4AiReferralDailyDto>(EMPTY_AI_DAILY)
  const [overview, setOverview] = useState<GaOverviewResponse | null>(null)
  // Why the daily readings behind the chart did not load; the totals can still be right.
  const [dailyError, setDailyError] = useState<string | null>(null)
  /** The project and period the numbers on screen were read for. */
  const loadedFor = useRef<string | null>(null)

  async function loadData(cancelled: () => boolean) {
    const reading = `${projectName}:${trafficWindow}`
    setLoading(true)
    setError(null)
    try {
      const s = await queryClient.fetchQuery({
        ...getApiV1ProjectsByNameGaStatusOptions({ client: heyClient, path: { name: projectName } }),
        staleTime: TRAFFIC_STALE_MS,
      })
      if (cancelled()) return
      if (status?.connected && s.propertyId !== status.propertyId) {
        setTraffic(null)
        setAiDaily(EMPTY_AI_DAILY)
        setOverview(null)
        await invalidateProjectQueryDomain(queryClient, 'ga', { projectName })
        if (cancelled()) return
      }
      setStatus(s)

      if (!s.connected || settingsOnly) {
        setTraffic(null)
        setAiDaily(EMPTY_AI_DAILY)
        setOverview(null)
        setLoading(false)
        return
      }

      const windowParam = trafficWindow === 'all' ? undefined : trafficWindow
      let dailyFailure: string | null = null
      const noteDailyFailure = (cause: unknown) => { dailyFailure ??= extractErrorMessage(cause) }
      const overviewRead = queryClient.fetchQuery({
        ...getApiV1ProjectsByNameGaOverviewOptions({
          client: heyClient,
          path: { name: projectName },
          query: { window: isGaOverviewWindow(trafficWindow) ? trafficWindow : '30d' },
        }),
        staleTime: TRAFFIC_STALE_MS,
      }).catch((cause: unknown) => { noteDailyFailure(cause); return null })
      const spanRead = overviewRead.then((overviewData) => {
        const span = windowParam ? overviewData?.current : null
        return span?.startDate && span.endDate
          ? { window: windowParam, startDate: span.startDate, endDate: span.endDate }
          : windowParam ? { window: windowParam } : undefined
      })
      const [trafficData, aiDailyData, overviewData] = await Promise.all([
        spanRead.then(query => queryClient.fetchQuery({
          ...getApiV1ProjectsByNameGaTrafficOptions({ client: heyClient, path: { name: projectName }, query }),
          staleTime: TRAFFIC_STALE_MS,
        })),
        spanRead.then(query => queryClient.fetchQuery({
          ...getApiV1ProjectsByNameGaAiReferralDailyOptions({ client: heyClient, path: { name: projectName }, query }),
          staleTime: TRAFFIC_STALE_MS,
        })).catch((cause: unknown) => { noteDailyFailure(cause); return EMPTY_AI_DAILY }),
        overviewRead,
      ])
      if (cancelled()) return
      setTraffic(trafficData)
      setAiDaily(aiDailyData)
      setOverview(overviewData)
      setDailyError(dailyFailure)
      loadedFor.current = reading
      setLoading(false)
    } catch (err) {
      if (cancelled()) return
      // Numbers read for another period never stand under this one.
      if (loadedFor.current !== reading) {
        setTraffic(null)
        setAiDaily(EMPTY_AI_DAILY)
        setOverview(null)
      }
      setError(extractErrorMessage(err))
      setLoading(false)
    }
  }

  useEffect(() => {
    let cancelled = false
    void loadData(() => cancelled)
    return () => { cancelled = true }
  }, [projectName, trafficWindow, queryClient, reload, settingsOnly])

  function reloadReports() {
    setReload(current => current + 1)
  }

  const refreshConnections = useCallback(async () => {
    await Promise.all([invalidateProjectQueryDomain(queryClient, 'ga'), invalidateProjectQueryDomain(queryClient, 'google')])
  }, [queryClient])

  const reloadConnection = useCallback(async () => {
    setStatus(null)
    setTraffic(null)
    setAiDaily(EMPTY_AI_DAILY)
    setOverview(null)
    setLoading(true)
    await refreshConnections()
    setReload(current => current + 1)
  }, [refreshConnections])

  const handleGaConflict = useCallback(async () => {
    if (active.current !== context) return
    setActionError('The GA4 connection changed. Review the current property before trying again.')
    setNotice(null)
    await reloadConnection()
  }, [context, reloadConnection])

  async function handleSync() {
    if (!currentAction()) return
    setSyncing(true)
    setActionError(null)
    setSyncError(null)
    setNotice(null)
    try {
      const result = await triggerGaSync(projectName, days)
      const { measurement, keptWindows } = result
      const incomplete = [
        measurement?.acquisition.status === 'error' && 'acquisition',
        measurement?.leads.status === 'error' && 'conversions',
        measurement?.leads.keyEvents?.status === 'error' && 'key events',
        measurement?.searchLandingPages?.status === 'error' && 'Search Console landing pages',
        ...(keptWindows ?? []).map(item => item.window + ' overview'),
      ].filter(Boolean)
      if (incomplete.length) {
        setSyncError(`GA4 synced partially. Could not refresh ${incomplete.join(', ')}. Sync again to retry.`)
      } else {
        setNotice(`Synced ${result.rowCount.toLocaleString()} page rows, ${result.aiReferralCount.toLocaleString()} AI and ${result.socialReferralCount.toLocaleString()} social referral rows (${result.days} days)`)
      }
      await invalidateProjectQueryDomain(queryClient, 'ga', { projectName })
    } catch (err) {
      setSyncError(`GA4 sync failed. ${extractErrorMessage(err)}`)
    } finally {
      reloadReports()
      setSyncing(false)
    }
  }

  async function handleDisconnect(reviewed: ApiGaStatus) {
    setDisconnecting(true)
    setActionError(null)
    setSyncError(null)
    setNotice(null)
    try {
      const current = await fetchGaStatus(projectName)
      if (!currentAction()) return
      if (!reviewed.revision || current.revision !== reviewed.revision || !current.connected
        || current.propertyId !== reviewed.propertyId || current.authMethod !== reviewed.authMethod
        || current.clientEmail !== reviewed.clientEmail || current.updatedAt !== reviewed.updatedAt) {
        await handleGaConflict()
        return
      }
      await disconnectGa(projectName, reviewed.revision)
      if (!currentAction()) return
      setNotice('GA4 disconnected')
      await reloadConnection()
    } catch (err) {
      if (extractApiErrorInfo(err).details?.reason === 'ga4-connection-changed') await handleGaConflict()
      else setActionError(extractErrorMessage(err))
    } finally {
      setDisconnecting(false)
    }
  }

  async function handleConnected(propertyId: string, method: ApiGaStatus['authMethod']) {
    setNotice(null)
    setActionError(null)
    setSyncError(null)
    try {
      await refreshConnections()
      if (!currentAction()) { reloadReports(); return }
      const current = await fetchGaStatus(projectName)
      if (!currentAction()) { reloadReports(); return }
      if (!current.connected || current.propertyId !== propertyId || current.authMethod !== method) {
        setActionError('The active GA4 connection changed. Review the property before syncing.')
        reloadReports()
        return
      }
      setStatus(current)
      await handleSync()
    } catch (err) {
      setActionError(`GA4 saved. Could not check the active property. ${extractErrorMessage(err)}`)
      reloadReports()
    }
  }

  return {
    status, traffic, loading, syncing, disconnecting, error, notice, actionError, syncError, days,
    aiDaily, overview, dailyError, handleSync, handleDisconnect, handleConnected, handleGaConflict, reloadReports,
  }
}

type GaActivity = ReturnType<typeof useGaActivity>

export function ClickThroughActivity({
  projectName,
  projectDomain,
  report: reportProp,
  window: windowProp,
  activeList: activeListProp,
  pagesBy,
  onReportChange,
  onWindowChange,
  onListChange,
  onPagesByChange,
  periodControl,
  social: legacySocialProp,
}: {
  projectName: string
  projectDomain?: string
  report?: ActivityReport
  window?: GaOverviewWindow | 'all'
  activeList?: ActivityFullList
  pagesBy?: unknown
  onReportChange?: (report: ActivityReport) => void
  onWindowChange?: (window: GaOverviewWindow) => void
  onListChange?: (list: ActivityFullList | undefined) => void
  onPagesByChange?: (sort: ActivityPagesSortKey) => void
  periodControl?: ReactNode
  social?: boolean
}) {
  const queryClient = useQueryClient()
  const [localReport, setLocalReport] = useState<ActivityReport>(legacySocialProp ? 'social' : 'visitors')
  const [localWindow, setLocalWindow] = useState<GaOverviewWindow>('30d')
  const [localList, setLocalList] = useState<ActivityFullList | undefined>(undefined)

  const activeReport = reportProp ?? (legacySocialProp ? 'social' : localReport)
  const activeWindow: GaOverviewWindow = isGaOverviewWindow(windowProp) ? windowProp : localWindow
  const activeList = onListChange ? activeListProp : localList

  const ga = useGaActivity(projectName, activeWindow)
  const canManage = useAccount().canWrite && !isPublicDemo() && !isEmbed()
  const connected = ga.status?.connected === true

  const statusQuery = useQuery({
    ...getApiV1StatusOptions({ client: heyClient }),
    enabled: connected && !isEmbed() && !isPublicDemo(),
    retry: false,
    staleTime: TRAFFIC_STALE_MS,
  })

  const gaIntegration = useMemo(() => {
    const projectRow = statusQuery.data?.projects.find(item => item.project === projectName)
    return projectRow?.integrations.find(row => row.integration === StatusIntegrations.ga)
  }, [statusQuery.data, projectName])

  const updates = gaIntegration ? sourceUpdates(gaIntegration) : null

  const domain = projectDomain ?? resolveCachedProjectDomain(queryClient, projectName)

  const overviewSpan = ga.overview?.current.startDate && ga.overview.current.endDate
    ? formatDateSpan(ga.overview.current.startDate, ga.overview.current.endDate)
    : ga.traffic ? formatWindow(ga.traffic.windowStart, ga.traffic.windowEnd) : null

  const aiStart = useMemo(() => {
    const candidates = [
      ...ga.aiDaily.days.map(day => day.date),
      ...(ga.aiDaily.measuredZeroDates ?? []),
      ...(ga.traffic?.listCoverage?.ai?.from ? [ga.traffic.listCoverage.ai.from] : []),
    ].filter(Boolean).sort()
    return candidates[0] ?? null
  }, [ga.aiDaily.days, ga.aiDaily.measuredZeroDates, ga.traffic?.listCoverage?.ai?.from])

  const listBounds = useMemo(() => {
    const coverage = ga.traffic?.listCoverage
    const starts = [coverage?.traffic?.from, coverage?.ai?.from, coverage?.channels.from, aiStart]
      .filter((value): value is string => Boolean(value))
      .sort()
    const ends = [coverage?.traffic?.to, coverage?.ai?.to, coverage?.channels.to]
      .filter((value): value is string => Boolean(value))
      .sort()
    return {
      from: starts[0] ?? null,
      to: ends.at(-1) ?? null,
    }
  }, [ga.traffic?.listCoverage, aiStart])

  const listsPartialNote = Boolean(
    activeReport === 'visitors'
    && connected
    && ga.overview?.current.startDate
    && listBounds.from
    && listBounds.from > ga.overview.current.startDate,
  )

  // No sync covered these days and nothing is stored for them, so a total of 0 is not a count.
  const unread = ga.overview?.syncedAt === null && ga.traffic?.listCoverage?.channels.from === null

  const setReport = (next: ActivityReport) => {
    setLocalReport(next)
    setLocalList(undefined)
    onReportChange?.(next)
  }

  const setList = (next: ActivityFullList | undefined) => {
    setLocalList(next)
    onListChange?.(next)
  }

  const resolvedPeriodControl = periodControl ?? (
    <PeriodMenu
      presets={TRAFFIC_WINDOWS}
      value={activeWindow}
      onChange={next => {
        setLocalWindow(next)
        onWindowChange?.(next)
      }}
      label="Traffic time period"
      align="right"
    />
  )

  const reportSyncedAt = ga.overview?.syncedAt ?? ga.status?.lastSyncedAt ?? null
  const stoppedDate = updates?.last ?? (reportSyncedAt ? formatSweepDay(reportSyncedAt) : null)
  const stoppedDays = unread ? 'these days are not read yet' : `these are its last ${GA_OVERVIEW_WINDOW_DAYS[activeWindow]} days`

  const subline = (
    <PageHead
      className="mb-5"
      line={[
        domain && <span data-quote="">{domain}</span>,
        connected && `Google Analytics${overviewSpan ? `, ${overviewSpan}` : ''}`,
        listsPartialNote && listBounds.from ? (
          <InfoTooltip
            trigger="word"
            text={`Canonry stored AI visits, channels and pages for ${formatDateSpan(
              listBounds.from,
              listBounds.to ?? ga.overview?.current.endDate ?? listBounds.from,
            )} only, so those say their own dates`}
          >
            AI visits and lists from {formatCalendarDay(listBounds.from)}
          </InfoTooltip>
        ) : null,
        updates?.state === 'paused' && stoppedDate ? (
          <InfoTooltip trigger="word" text={`Updates are switched off and Google Analytics last synced ${stoppedDate}, so ${stoppedDays}`}>
            Paused since {stoppedDate}
          </InfoTooltip>
        ) : updates?.state === 'stopped' ? (
          <InfoTooltip
            className="-ml-1"
            tone="caution"
            label={stoppedDate ? `Stopped ${stoppedDate}` : 'Stopped updating'}
            text={stoppedDate ? `Google Analytics last synced ${stoppedDate}, so ${stoppedDays}` : 'Google Analytics stopped updating'}
          />
        ) : updates?.old && stoppedDate ? (
          <InfoTooltip trigger="word" text={`Google Analytics last synced ${stoppedDate}, so ${stoppedDays}`}>
            Updated {stoppedDate}
          </InfoTooltip>
        ) : null,
      ]}
    />
  )

  if (connected && activeList && ga.traffic) {
    return (
      <ActivityFullListView
        projectName={projectName}
        window={activeWindow}
        windowSpan={overviewSpan}
        traffic={ga.traffic}
        list={activeList}
        onBack={() => setList(undefined)}
      />
    )
  }

  const controlsBar = (
    <div className="mb-10 flex flex-wrap items-center justify-between gap-3">
      <SegmentedRadioGroup<ActivityReport>
        label="Report"
        value={activeReport}
        onChange={setReport}
        options={[
          { value: 'visitors', label: 'Visitors' },
          { value: 'pages', label: 'Pages' },
          { value: 'social', label: 'Social' },
        ]}
      />
      <div className="flex flex-wrap items-center gap-3">
        {activeReport === 'social' && connected && ga.traffic ? (
          <span className="text-copy-14 text-secondary">
            <InfoTooltip
              trigger="word"
              text="Google files many social ads under Other, so its own Social channel is smaller"
            >
              Counted by platform, ads included
            </InfoTooltip>
          </span>
        ) : null}
        {resolvedPeriodControl}
      </div>
    </div>
  )

  const neverSynced = connected
    && ga.status?.lastSyncedAt === null
    && ga.overview?.syncedAt == null
    && !ga.traffic?.lastSyncedAt
    && (ga.traffic?.totalSessions ?? 0) === 0

  let body: ReactNode
  if (!ga.status && ga.error) {
    body = (
      <ActivityErrorState
        title="Could not check Google Analytics"
        message={ga.error}
        onRetry={ga.reloadReports}
      />
    )
  } else if (ga.loading && !ga.status) {
    body = <ActivityLoadingState />
  } else if (!connected) {
    body = (
      <EmptyState
        title="Google Analytics is not connected"
        action={canManage && (
          <Button asChild size="lg">
            <ConnectionsLink projectName={projectName} source="analytics">Connect Google Analytics</ConnectionsLink>
          </Button>
        )}
      >
        Connect it to see visits, and which AI assistants send them
      </EmptyState>
    )
  } else if (ga.loading && !ga.traffic && !ga.overview) {
    body = <ActivityLoadingState />
  } else if (ga.error && !ga.traffic && !ga.overview) {
    body = (
      <ActivityErrorState
        title="Could not load Google Analytics"
        message={ga.error}
        onRetry={ga.reloadReports}
      />
    )
  } else if (neverSynced) {
    body = (
      <EmptyState
        title="No Google Analytics data yet"
        action={canManage && (
          <Button type="button" size="lg" disabled={ga.syncing || ga.loading} onClick={asyncHandler(ga.handleSync)}>
            <RefreshCw className={`size-4 ${ga.syncing ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{ga.syncing ? 'Syncing…' : 'Sync from GA4'}</span>
          </Button>
        )}
      >
        Sync your Google Analytics property to see visits, pages, and AI assistant referrals.
      </EmptyState>
    )
  } else if (activeReport === 'pages') {
    body = (
      <ActivityPagesReport
        projectName={projectName}
        window={activeWindow}
        overview={ga.overview}
        overviewError={ga.dailyError}
        onRetryOverview={ga.reloadReports}
        refreshing={ga.loading && Boolean(ga.overview)}
        pagesBy={pagesBy}
        onPagesByChange={onPagesByChange}
      />
    )
  } else if (activeReport === 'social') {
    body = (
      <ActivitySocialReport
        projectName={projectName}
        traffic={ga.traffic}
        overview={ga.overview}
        window={activeWindow}
        unread={unread}
        refreshing={ga.loading && Boolean(ga.traffic)}
      />
    )
  } else {
    body = (
      <ActivityVisitorsReport
        projectName={projectName}
        window={activeWindow}
        overview={ga.overview}
        traffic={ga.traffic}
        aiDaily={ga.aiDaily}
        dailyError={ga.dailyError}
        onRetryDaily={ga.reloadReports}
        aiStart={aiStart}
        unread={unread}
        refreshing={ga.loading && Boolean(ga.traffic || ga.overview)}
        onOpenList={setList}
        syncPrompt={canManage && ga.overview?.syncedAt === null ? (
          <button
            type="button"
            disabled={ga.syncing || ga.loading}
            onClick={asyncHandler(ga.handleSync)}
            className="link text-copy-14"
          >
            {ga.syncing ? 'Syncing…' : 'Sync from GA4'}
          </button>
        ) : undefined}
      />
    )
  }

  return (
    <div aria-busy={ga.loading && Boolean(ga.traffic || ga.overview)}>
      {(domain || connected) ? subline : null}
      {controlsBar}
      {ga.syncError ? (
        <div role="alert" className="mb-4 flex flex-wrap items-center gap-3 text-copy-14 text-negative">
          <span>{ga.syncError}</span>
          {canManage ? (
            <button
              type="button"
              disabled={ga.syncing || ga.loading}
              onClick={asyncHandler(ga.handleSync)}
              className="link text-copy-14"
            >
              Retry sync
            </button>
          ) : null}
        </div>
      ) : null}
      {ga.error && (ga.traffic || ga.overview) ? (
        <FailedReads reads={[{ refetch: ga.reloadReports }]}>Could not refresh Google Analytics. These are the last numbers read.</FailedReads>
      ) : null}
      {ga.actionError ? <p role="alert" className="mb-4 text-copy-14 text-negative">{ga.actionError}</p> : null}
      {ga.notice ? <p role="status" className="mb-4 text-copy-14 text-secondary">{ga.notice}</p> : null}
      {body}
    </div>
  )
}

function mergeAiAssistants(engines: ApiGaTraffic['aiEngines']) {
  const named: Array<{ key: string; label: string; sessions: number; share: number }> = []
  let otherSessions = 0
  let otherShare = 0
  for (const group of engines) {
    if (group.engine === null || group.label === 'Other') {
      otherSessions += group.sessions
      otherShare += group.share
    } else {
      named.push({
        key: group.engine,
        label: group.label,
        sessions: group.sessions,
        share: group.share,
      })
    }
  }
  const filtered = named.filter(item => item.sessions > 0)
  if (otherSessions > 0) {
    filtered.push({ key: 'other', label: 'Other', sessions: otherSessions, share: otherShare })
  }
  return filtered
}

function aggregateAiLandingPages(pages: ApiGaTraffic['aiReferralLandingPages']) {
  const byPage = new Map<string, number>()
  for (const row of pages) {
    byPage.set(row.landingPage, (byPage.get(row.landingPage) ?? 0) + row.sessions)
  }
  return [...byPage.entries()]
    .filter(([, sessions]) => sessions > 0)
    .map(([landingPage, sessions]) => ({ landingPage, sessions }))
    .sort((a, b) => b.sessions - a.sessions || a.landingPage.localeCompare(b.landingPage))
}

function ActivityVisitorsReport({
  projectName,
  window,
  overview,
  traffic,
  aiDaily,
  dailyError,
  onRetryDaily,
  aiStart,
  unread,
  refreshing,
  onOpenList,
  syncPrompt,
}: {
  projectName: string
  window: GaOverviewWindow
  overview: GaOverviewResponse | null
  traffic: ApiGaTraffic | null
  aiDaily: GA4AiReferralDailyDto
  dailyError: string | null
  onRetryDaily: () => void
  aiStart: string | null
  unread: boolean
  refreshing: boolean
  onOpenList: (list: ActivityFullList) => void
  syncPrompt?: ReactNode
}) {
  const [selectedMetric, setSelectedMetric] = usePageChoice<VisitorMetricKey>('activityShow', 'sessions', [...VISITOR_METRICS, ...MORE_VISITOR_METRICS])
  const showsMore = isMoreMetric(selectedMetric)

  const windowDays = GA_OVERVIEW_WINDOW_DAYS[window]
  const totals = overview?.totals
  const previousTotals = overview?.previousTotals
  const previousSpan = overview?.previous.startDate && overview.previous.endDate
    ? formatDateSpan(overview.previous.startDate, overview.previous.endDate)
    : `prior ${windowDays} days`
  const changeBasis = `from ${previousSpan}`

  const aiDayMap = useMemo(() => new Map(aiDaily.days.map(day => [day.date, day.sessions])), [aiDaily.days])
  const measuredZeroSet = useMemo(() => new Set(aiDaily.measuredZeroDates ?? []), [aiDaily.measuredZeroDates])
  const days = overview?.days ?? []

  const aiSeries = useMemo(() => {
    if (days.length > 0) {
      return days.map(day => {
        if (aiStart && day.date < aiStart) return { date: day.date, current: null }
        if (aiDayMap.has(day.date)) return { date: day.date, current: aiDayMap.get(day.date)! }
        if (measuredZeroSet.has(day.date)) return { date: day.date, current: 0 }
        return { date: day.date, current: null }
      })
    }
    const allDates = [...new Set([...aiDaily.days.map(d => d.date), ...(aiDaily.measuredZeroDates ?? [])])].sort()
    return allDates.map(date => ({
      date,
      current: aiDayMap.has(date) ? aiDayMap.get(date)! : 0,
    }))
  }, [days, aiStart, aiDayMap, measuredZeroSet, aiDaily.days, aiDaily.measuredZeroDates])

  const aiListsClipped = Boolean(
    aiStart && overview?.current.startDate && aiStart > overview.current.startDate,
  )
  const aiSessions = traffic?.channelBreakdown?.ai?.sessions ?? aiDaily.totalSessions
  const aiShareDisplay = traffic?.channelBreakdown?.ai?.sharePctDisplay ?? '0%'
  const aiDetail = aiListsClipped && aiStart
    ? `${aiShareDisplay} of visits from ${formatCalendarDay(aiStart)}`
    : `${aiShareDisplay} of visits`

  const currentSessions = totals?.sessions ?? (unread ? null : traffic?.totalSessions) ?? null
  const currentOrganic = totals?.organicSessions ?? (unread ? null : traffic?.totalOrganicSessions) ?? null
  const currentEngagement = totals?.engagementRate ?? null
  const currentKeyEvents = totals?.keyEvents ?? null
  // Only the overview says whether a number was recorded, so without it nobody knows.
  const missingText = overview === null && dailyError ? 'Could not load' : unread ? 'Not read yet' : 'Not recorded'

  const hasPreviousData = Boolean(
    previousTotals && (
      previousTotals.sessions !== null
      || previousTotals.organicSessions !== null
      || previousTotals.engagementRate !== null
      || previousTotals.keyEvents !== null
    ),
  )

  const figures: TrendCardFigure[] = [
    {
      key: 'sessions',
      label: 'Visits',
      value: currentSessions === null ? missingText : formatNumber(currentSessions),
      exactValue: currentSessions === null ? undefined : currentSessions.toLocaleString('en-US'),
      soft: currentSessions === null,
      interactive: true,
      change: activityDailyCountChange(currentSessions, previousTotals?.sessions ?? null, changeBasis),
      series: days.map(day => ({
        date: day.date,
        previousDate: day.previousDate,
        current: day.values.sessions,
        previous: day.previousValues.sessions,
      })),
      formatValue: value => formatNumber(value),
      formatExact: value => Math.round(value).toLocaleString('en-US'),
      allowDecimals: false,
    },
    {
      key: 'organicSessions',
      label: 'From search',
      value: currentOrganic === null ? missingText : formatNumber(currentOrganic),
      exactValue: currentOrganic === null ? undefined : currentOrganic.toLocaleString('en-US'),
      soft: currentOrganic === null,
      interactive: true,
      change: activityDailyCountChange(currentOrganic, previousTotals?.organicSessions ?? null, changeBasis),
      series: days.map(day => ({
        date: day.date,
        previousDate: day.previousDate,
        current: day.values.organicSessions,
        previous: day.previousValues.organicSessions,
      })),
      formatValue: value => formatNumber(value),
      formatExact: value => Math.round(value).toLocaleString('en-US'),
      allowDecimals: false,
    },
    {
      key: 'ai',
      label: 'From AI assistants',
      value: unread ? missingText : formatNumber(aiSessions),
      exactValue: unread ? undefined : aiSessions.toLocaleString('en-US'),
      soft: unread,
      detail: unread ? undefined : aiDetail,
      interactive: true,
      series: aiSeries,
      formatValue: value => formatNumber(value),
      formatExact: value => Math.round(value).toLocaleString('en-US'),
      allowDecimals: false,
    },
    {
      key: 'engagementRate',
      label: 'Engaged visits',
      value: currentEngagement === null ? missingText : formatPercent(currentEngagement, RatioUnits.fraction),
      soft: currentEngagement === null,
      interactive: true,
      change: activityPointDeltaChange(
        currentEngagement,
        previousTotals?.engagementRate ?? null,
        previousTotals?.sessions ?? null,
        changeBasis,
      ),
      series: days.map(day => ({
        date: day.date,
        previousDate: day.previousDate,
        current: day.values.sessions === 0 ? 0 : day.values.engagementRate,
        previous: day.previousValues.sessions === 0 ? 0 : day.previousValues.engagementRate,
      })),
      formatValue: (value: number) => formatPercent(value, RatioUnits.fraction).replace(/\.0%$/, '%'),
      formatExact: (value: number) => formatPercent(value, RatioUnits.fraction),
      allowDecimals: true,
    },
    {
      key: 'keyEvents',
      label: 'Key events',
      value: currentKeyEvents === null ? missingText : formatGaOverviewValue('keyEvents', currentKeyEvents, { compact: true }),
      exactValue: currentKeyEvents === null ? undefined : formatGaOverviewValue('keyEvents', currentKeyEvents),
      soft: currentKeyEvents === null,
      interactive: true,
      change: activityDailyCountChange(
        currentKeyEvents,
        previousTotals?.keyEvents ?? null,
        changeBasis,
        { emptyWhenZero: 'None recorded' },
      ),
      series: days.map(day => ({
        date: day.date,
        previousDate: day.previousDate,
        current: day.values.keyEvents,
        previous: day.previousValues.keyEvents,
      })),
      formatValue: (value: number) => formatNumber(value),
      formatExact: (value: number) => value.toLocaleString('en-US', { maximumFractionDigits: 1 }),
      allowDecimals: false,
    },
  ]

  const moreFigures = MORE_VISITOR_METRICS.map((key): TrendCardFigure => {
    const { label, help } = MORE_METRIC_WORDS[key]
    const current = totals?.[key] ?? null
    const previous = previousTotals?.[key] ?? null
    const seconds = key === 'averageEngagementTimeSeconds'
    const exact = (value: number) => formatGaOverviewValue(key, value)
    // A day without a visit has no rate, and one bounce fewer is good news.
    const change = seconds
      ? activityRelativeRatioChange(current, previous, previousTotals?.activeUsers ?? null, changeBasis, exact)
      : key === 'bounceRate'
        ? activityPointDeltaChange(current, previous, previousTotals?.sessions ?? null, changeBasis)
        : activityDailyCountChange(current, previous, changeBasis)
    return {
      key, label, help,
      value: current === null ? missingText : formatGaOverviewValue(key, current, { compact: true }),
      exactValue: current === null ? undefined : exact(current),
      soft: current === null,
      interactive: true,
      change: key === 'bounceRate' && change.kind === 'delta' && change.tone !== 'neutral'
        ? { ...change, tone: change.tone === 'better' ? 'worse' : 'better' } : change,
      series: days.map(day => ({ date: day.date, previousDate: day.previousDate, current: day.values[key], previous: day.previousValues[key] })),
      formatValue: value => formatGaOverviewValue(key, value, { compact: true }),
      formatExact: exact,
      allowDecimals: key === 'bounceRate',
    }
  })

  const coverage = traffic?.listCoverage
  const defaultSpan = traffic ? formatWindow(traffic.windowStart, traffic.windowEnd) : null
  const channelsDateLabel = coverage?.channels.from && coverage.channels.to
    ? formatDateSpan(coverage.channels.from, coverage.channels.to)
    : defaultSpan
  // GA4 stores no row for a day without an AI visit, so the last AI visit is not where this list's data ends.
  // It starts where the AI chart starts and ends with the lists beside it.
  const assistantsDateLabel = aiStart && coverage?.channels.to && aiStart <= coverage.channels.to
    ? formatDateSpan(aiStart, coverage.channels.to)
    : channelsDateLabel
  const pagesDateLabel = coverage?.landingPages.from && coverage.landingPages.to
    ? formatDateSpan(coverage.landingPages.from, coverage.landingPages.to)
    : coverage?.traffic?.from && coverage.traffic.to
      ? formatDateSpan(coverage.traffic.from, coverage.traffic.to)
      : defaultSpan

  const channelRows: RankedListItem[] = useMemo(() => {
    if (!traffic?.channelBreakdown) return []
    const breakdown = traffic.channelBreakdown
    const total = traffic.totalSessions
    const entries: Array<{ key: ActivityChannelKey; sessions: number; sharePctDisplay: string }> = [
      { key: 'organic', sessions: breakdown.organic.sessions, sharePctDisplay: breakdown.organic.sharePctDisplay },
      { key: 'social', sessions: breakdown.social.sessions, sharePctDisplay: breakdown.social.sharePctDisplay },
      { key: 'direct', sessions: breakdown.direct.sessions, sharePctDisplay: breakdown.direct.sharePctDisplay },
      { key: 'ai', sessions: breakdown.ai.sessions, sharePctDisplay: breakdown.ai.sharePctDisplay },
      { key: 'other', sessions: breakdown.other.sessions, sharePctDisplay: breakdown.other.sharePctDisplay },
    ]
    return entries
      .filter(entry => entry.sessions > 0)
      .sort((a, b) => b.sessions - a.sessions)
      .map(entry => ({
        key: entry.key,
        label: CHANNEL_LABELS[entry.key],
        title: `${entry.sessions.toLocaleString('en-US')} ${entry.sessions === 1 ? 'visit' : 'visits'}`,
        value: entry.sharePctDisplay,
        ratio: total > 0 ? entry.sessions / total : 0,
        onClick: () => onOpenList(`channel:${entry.key}`),
      }))
  }, [traffic, onOpenList])

  const allAssistants = useMemo(() => mergeAiAssistants(traffic?.aiEngines ?? []), [traffic?.aiEngines])
  const assistantRows: RankedListItem[] = useMemo(() => {
    const total = allAssistants.reduce((sum, item) => sum + item.sessions, 0)
    return allAssistants.slice(0, 5).map(item => {
      const ratio = total > 0 ? item.sessions / total : 0
      return {
        key: item.key,
        label: item.label,
        title: `${formatPercent(ratio, RatioUnits.fraction)} of ${total.toLocaleString('en-US')}`,
        value: item.sessions.toLocaleString('en-US'),
        ratio,
        interactive: false,
      }
    })
  }, [allAssistants])

  const allAiLandingPages = useMemo(
    () => aggregateAiLandingPages(traffic?.aiReferralLandingPages ?? []),
    [traffic?.aiReferralLandingPages],
  )
  const aiPageRows: RankedListItem[] = useMemo(() => {
    const total = allAiLandingPages.reduce((sum, item) => sum + item.sessions, 0)
    return allAiLandingPages.slice(0, 5).map(item => {
      const ratio = total > 0 ? item.sessions / total : 0
      const label = activityPageLabel(item.landingPage)
      return {
        key: item.landingPage,
        label,
        title: item.landingPage,
        value: item.sessions.toLocaleString('en-US'),
        ratio,
        interactive: false,
      }
    })
  }, [allAiLandingPages])

  const chartNotice = dailyError
    ? (
      <span role="alert" className="flex flex-wrap items-center gap-3">
        <span className="text-negative">Could not load every daily reading: {dailyError}</span>
        <button type="button" onClick={onRetryDaily} className="link text-copy-14">Try again</button>
      </span>
    )
    : overview?.syncedAt === null
    ? (
      <span className="flex flex-wrap items-center gap-3">
        <span>These figures fill in after the next GA4 sync.</span>
        {syncPrompt}
      </span>
    )
    : selectedMetric === 'ai' && aiListsClipped && aiStart
      ? `Saved from ${formatCalendarDay(aiStart)}`
      : undefined

  return (
    <div>
      <TrendCard
        name="Site traffic figures"
        variant="v8"
        frame="none"
        mode="single"
        showChartData={false}
        groups={[{ key: showsMore ? 'more' : 'visitors', figures: showsMore ? moreFigures : figures }]}
        selected={[selectedMetric]}
        onSelect={key => setSelectedMetric(key as VisitorMetricKey)}
        controls={overview && (
          <Button type="button" variant="ghost" size="lg" onClick={() => setSelectedMetric(showsMore ? 'sessions' : 'activeUsers')}>
            {showsMore ? 'Back to visits' : 'More figures'}
          </Button>
        )}
        aside={selectedMetric !== 'ai' && hasPreviousData ? `Compared with the ${windowDays} days before` : undefined}
        currentLabel="This period"
        previous={selectedMetric === 'ai' ? undefined : { label: `${windowDays} days before`, available: true }}
        notice={chartNotice}
        emptyChartMessage={
          dailyError
            ? 'The daily readings did not load.'
            : selectedMetric === 'ai' && !unread
              ? 'No daily AI assistant visits in these days.'
              : 'No daily readings in these days.'
        }
        refreshing={refreshing}
      />

      <div className="mt-16 grid grid-cols-1 gap-10 lg:grid-cols-3 lg:gap-14">
        <section aria-labelledby="activity-channels-heading" className="min-w-0">
          <h2 id="activity-channels-heading" className="text-heading-18 text-primary">Channels</h2>
          <p className="mt-0.5 mb-4 text-copy-14 text-secondary">
            {channelsDateLabel ? `Share of visits, ${channelsDateLabel}` : 'Share of visits'}
          </p>
          <RankedList
            ariaLabelledBy="activity-channels-heading"
            items={channelRows}
            empty={<span className="text-secondary">Nothing yet</span>}
          />
        </section>

        <section aria-labelledby="activity-assistants-heading" className="min-w-0">
          <h2 id="activity-assistants-heading" className="text-heading-18 text-primary">AI assistants</h2>
          <p className="mt-0.5 mb-4 text-copy-14 text-secondary">
            {assistantsDateLabel ? `Visits, ${assistantsDateLabel}` : 'Visits'}
          </p>
          <RankedList
            ariaLabelledBy="activity-assistants-heading"
            items={assistantRows}
            empty={<span className="text-secondary">Nothing yet</span>}
            footer={allAssistants.length > 5 || coverage?.aiAssistants.capped ? (
              <>
                {allAssistants.length > 5 ? (
                  <button type="button" className="link" onClick={() => onOpenList('assistants')}>
                    All {allAssistants.length.toLocaleString('en-US')} assistants
                  </button>
                ) : null}
                {coverage?.aiAssistants.capped ? (
                  <span>
                    Top {coverage.aiAssistants.returnedCount.toLocaleString('en-US')} of {coverage.aiAssistants.totalCount.toLocaleString('en-US')}
                  </span>
                ) : null}
              </>
            ) : undefined}
          />
        </section>

        <section aria-labelledby="activity-ai-pages-heading" className="min-w-0">
          <h2 id="activity-ai-pages-heading" className="text-heading-18 text-primary">Pages AI visitors land on</h2>
          <p className="mt-0.5 mb-4 text-copy-14 text-secondary">
            {pagesDateLabel ? `Visits, ${pagesDateLabel}` : 'Visits'}
          </p>
          <RankedList
            ariaLabelledBy="activity-ai-pages-heading"
            items={aiPageRows}
            empty={<span className="text-secondary">Nothing yet</span>}
            footer={allAiLandingPages.length > 5 || coverage?.landingPages.capped ? (
              <>
                {allAiLandingPages.length > 5 ? (
                  <button type="button" className="link" onClick={() => onOpenList('pages')}>
                    All {allAiLandingPages.length.toLocaleString('en-US')} pages
                  </button>
                ) : null}
                {coverage?.landingPages.capped ? (
                  <span>
                    The {coverage.landingPages.returnedCount.toLocaleString('en-US')} most visited of {coverage.landingPages.totalCount.toLocaleString('en-US')}
                  </span>
                ) : null}
              </>
            ) : undefined}
          />
        </section>
      </div>

      <div className="mt-14 space-y-4">
        {traffic && <LandingPagesBySource projectName={projectName} traffic={traffic} dates={pagesDateLabel} />}
        {overview?.current.startDate && overview.current.endDate && !unread && (
          <AiVisitsTwoWays projectName={projectName} start={overview.current.startDate} end={overview.current.endDate} google={aiSeries} googleVisits={aiSessions} />
        )}
      </div>
    </div>
  )
}

interface FullListRow {
  key: string
  label: string
  rawLabel: string
  sessions: number
}

function ActivityFullListView({
  projectName,
  window,
  windowSpan,
  traffic,
  list,
  onBack,
}: {
  projectName: string
  window: GaOverviewWindow
  windowSpan: string | null
  traffic: ApiGaTraffic
  list: ActivityFullList
  onBack: () => void
}) {
  const headingId = useId()
  const [searchQuery, setSearchQuery] = useState('')
  const [visibleLimit, setVisibleLimit] = useState(10)
  const moreButtonRef = useRef<HTMLButtonElement>(null)

  const channelKey = list.startsWith('channel:') ? (list.slice('channel:'.length) as ActivityChannelKey) : null
  const isAssistants = list === 'assistants'
  const isAiPages = list === 'pages' || channelKey === 'ai'
  const isOrganicChannel = channelKey === 'organic'
  const needsAcquisition = channelKey === 'direct' || channelKey === 'social' || channelKey === 'other'

  const acquisitionQuery = useQuery({
    ...getApiV1ProjectsByNameGaAcquisitionOptions({
      client: heyClient,
      path: { name: projectName },
      query: {
        groupBy: channelKey === 'direct' ? 'landingPage' : 'landingPage,channelGroup',
        ...(channelKey === 'direct' ? { channel: 'Direct' } : {}),
        ...(traffic.windowStart && traffic.windowEnd
          ? { startDate: traffic.windowStart, endDate: traffic.windowEnd }
          : { window: window === '180d' ? 'all' : window }),
        limit: 1000,
      },
    }),
    enabled: needsAcquisition,
    staleTime: TRAFFIC_STALE_MS,
  })

  const title = isAssistants
    ? 'AI assistants'
    : isAiPages
      ? 'Pages AI visitors land on'
      : `Pages people land on from ${CHANNEL_LABELS[channelKey!]}`

  const rows: FullListRow[] = useMemo(() => {
    if (isAssistants) {
      const merged = mergeAiAssistants(traffic.aiEngines)
      return merged.map(item => ({
        key: item.key,
        label: item.label,
        rawLabel: item.label,
        sessions: item.sessions,
      }))
    }
    if (isAiPages) {
      return aggregateAiLandingPages(traffic.aiReferralLandingPages).map(item => ({
        key: item.landingPage,
        label: activityPageLabel(item.landingPage),
        rawLabel: item.landingPage,
        sessions: item.sessions,
      }))
    }
    if (channelKey === 'direct' && (!acquisitionQuery.data || acquisitionQuery.data.status === 'never-synced')) {
      return traffic.topPages
        .filter(page => page.directSessions > 0)
        .sort((a, b) => b.directSessions - a.directSessions)
        .map(page => ({
          key: page.landingPage,
          label: activityPageLabel(page.landingPage),
          rawLabel: page.landingPage,
          sessions: page.directSessions,
        }))
    }
    if (acquisitionQuery.data) {
      const byPage = new Map<string, number>()
      for (const row of acquisitionQuery.data.rows) {
        const group = row.channelGroup ?? ''
        if (channelKey === 'social' && group !== 'Organic Social' && group !== 'Paid Social') continue
        if (channelKey === 'other' && (group === 'Organic Search' || group === 'Direct' || group === 'Organic Social' || group === 'Paid Social')) continue
        const path = row.landingPage ?? '(not set)'
        byPage.set(path, (byPage.get(path) ?? 0) + row.sessions)
      }
      return [...byPage.entries()]
        .filter(([, sessions]) => sessions > 0)
        .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
        .map(([landingPage, sessions]) => ({
          key: landingPage,
          label: activityPageLabel(landingPage),
          rawLabel: landingPage,
          sessions,
        }))
    }
    return []
  }, [isAssistants, isAiPages, channelKey, traffic.aiEngines, traffic.aiReferralLandingPages, traffic.topPages, acquisitionQuery.data])

  const totalSessions = useMemo(
    () => rows.reduce((sum, row) => sum + row.sessions, 0),
    [rows],
  )

  const filteredRows = useMemo(() => {
    const tokens = searchQuery.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
    if (tokens.length === 0) return rows
    return rows.filter(row => {
      const text = urlSearchText(row.label).toLocaleLowerCase()
      return tokens.every(token => text.includes(token))
    })
  }, [rows, searchQuery])

  const visibleRows = filteredRows.slice(0, visibleLimit)
  const noun = isAssistants ? 'assistant' : 'page'
  const countLabel = `${rows.length.toLocaleString('en-US')} ${rows.length === 1 ? noun : `${noun}s`}`
  const showSearch = !isAssistants && !isOrganicChannel && (rows.length > 10 || searchQuery.trim().length > 0)

  return (
    <div>
      <div className="mb-10 flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <h2 id={headingId} className="text-heading-30 text-primary">{title}</h2>
          <p className="mt-1.5 text-copy-14 text-secondary">
            Google Analytics{windowSpan ? `, ${windowSpan}` : ''}
          </p>
        </div>
        <button
          type="button"
          onClick={onBack}
          className="inline-flex h-10 cursor-pointer items-center justify-center rounded-lg border border-(--line-control) bg-bg px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
        >
          Back to Activity
        </button>
      </div>

      {isOrganicChannel ? (
        <GoogleOrganicSearchPagesPanel projectName={projectName} syncedWindow={window} embedded />
      ) : needsAcquisition && acquisitionQuery.isPending ? (
        <p role="status" className="py-6 text-copy-14 text-secondary">Loading pages…</p>
      ) : needsAcquisition && acquisitionQuery.isError ? (
        <ActivityErrorState
          title="Could not load channel pages"
          message={extractErrorMessage(acquisitionQuery.error)}
          onRetry={() => { void acquisitionQuery.refetch() }}
        />
      ) : (
        <section aria-labelledby={headingId}>
          <div className="mb-3 flex min-h-10 flex-wrap items-center justify-between gap-4">
            <h3 className="text-heading-18 text-primary">{countLabel}</h3>
            {showSearch ? (
              <DataTableSearch
                label="Find a page"
                placeholder="Find a page"
                value={searchQuery}
                onChange={value => {
                  setSearchQuery(value)
                  setVisibleLimit(10)
                }}
              />
            ) : null}
            <div className={showSearch ? undefined : 'ml-auto'}>
              <ExportRows project={projectName} name={isAssistants ? 'ai-assistants' : 'landing-pages'} rows={filteredRows} columns={[
                { key: 'name', label: isAssistants ? 'Assistant' : 'Page', value: (row: FullListRow) => row.rawLabel },
                { key: 'visits', label: 'Visits', value: (row: FullListRow) => row.sessions },
              ]} />
            </div>
          </div>

          {filteredRows.length === 0 ? (
            <p className="border-t border-(--line-row) py-6 text-copy-14 text-secondary">
              {searchQuery.trim() ? 'No matches' : 'Nothing yet'}
            </p>
          ) : (
            <>
              <div className="overflow-x-auto">
                <table className="w-full table-fixed border-collapse" aria-labelledby={headingId}>
                  <colgroup>
                    <col />
                    <col className="w-[140px]" />
                    <col className="w-[140px]" />
                  </colgroup>
                  <thead>
                    <tr className="border-b border-(--line-control)">
                      <th scope="col" className="h-11 pr-4 text-left text-copy-14 font-normal text-secondary">
                        {isAssistants ? 'Assistant' : 'Page'}
                      </th>
                      <th scope="col" className="h-11 pl-4 text-right text-copy-14 font-normal text-secondary">
                        Visits
                      </th>
                      <th scope="col" className="h-11 pl-4 text-right text-copy-14 font-normal text-secondary">
                        Share
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleRows.map(row => (
                      <tr key={row.key} className="border-b border-(--line-row)">
                        <td className="h-15 pr-4 text-copy-15 font-medium text-primary">
                          <MiddleTruncatedText value={row.label} title={row.rawLabel} className="block truncate" />
                        </td>
                        <td className="h-15 pl-4 text-right text-copy-15 tabular-nums text-primary">
                          {row.sessions.toLocaleString('en-US')}
                        </td>
                        <td className="h-15 pl-4 text-right text-copy-15 tabular-nums text-secondary">
                          {totalSessions > 0 ? formatPercent(row.sessions / totalSessions, RatioUnits.fraction) : '0%'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <ShowMoreRows
                visibleCount={visibleRows.length}
                totalCount={filteredRows.length}
                itemLabel={isAssistants ? 'assistants' : 'pages'}
                initialLimit={10}
                step={100}
                buttonRef={moreButtonRef}
                onShowMore={() => setVisibleLimit(current => Math.min(filteredRows.length, current + 100))}
                onShowFewer={() => {
                  setVisibleLimit(10)
                  queueMicrotask(() => moreButtonRef.current?.focus())
                }}
              />
            </>
          )}
        </section>
      )}
    </div>
  )
}

function ActivitySocialReport({
  projectName,
  traffic,
  overview,
  window,
  unread,
  refreshing,
}: {
  projectName: string
  traffic: ApiGaTraffic | null
  overview: GaOverviewResponse | null
  window: GaOverviewWindow
  unread: boolean
  refreshing: boolean
}) {
  const headingId = useId()
  const [expandedPlatform, setExpandedPlatform] = useState<string | null>(null)
  const [visibleLimit, setVisibleLimit] = useState(10)
  const moreButtonRef = useRef<HTMLButtonElement>(null)

  const performance = traffic?.socialPlatformPerformance?.status === 'ready'
    ? traffic.socialPlatformPerformance
    : null

  const socialSessions = performance?.sessions ?? traffic?.socialSessions ?? 0
  const paidSessions = performance?.paidSessions ?? traffic?.paidSocialSessions ?? 0
  const paidShare = performance?.paidShare ?? traffic?.paidSocialShare ?? 0
  const sharePctDisplay = performance?.sharePctDisplay ?? traffic?.socialSharePctDisplay ?? '0%'
  const conversions = performance?.conversions ?? null
  const conversionRateAvailable = performance?.conversionRateAvailable ?? false
  const minSessions = performance?.minSessions ?? 1000

  const span = traffic
    ? formatWindow(traffic.windowStart, traffic.windowEnd)
    : overview?.current.startDate && overview.current.endDate
      ? formatDateSpan(overview.current.startDate, overview.current.endDate)
      : null

  const dailyInput = performance?.daily ?? traffic?.socialPlatformDaily
  const dates = useMemo(() => (overview?.days ?? []).map(day => day.date), [overview?.days])
  const colorOf = platformColors(dailyInput?.series)

  const platforms = useMemo(() => {
    if (performance) {
      const withVisits = performance.platforms.filter(row => row.sessions > 0)
      const hasRanked = withVisits.some(row => row.rank !== null)
      if (!hasRanked) return withVisits
      return [...withVisits].sort((a, b) => {
        if (a.rank !== null && b.rank !== null) return a.rank - b.rank
        if (a.rank !== null) return -1
        if (b.rank !== null) return 1
        return b.sessions - a.sessions
      })
    }
    return (traffic?.socialPlatforms ?? [])
      .filter(row => row.sessions > 0)
      .map((row): ApiGaSocialPlatformRow => ({
        key: row.platform ?? `source:${row.label}`,
        platform: row.platform,
        label: row.label,
        sessions: row.sessions,
        organicSessions: row.organicSessions,
        paidSessions: row.paidSessions,
        share: row.share,
        conversions: null,
        conversionsPerThousandSessions: null,
        conversionsPerThousandSessionsDisplay: '—',
        enoughSessions: false,
        rank: null,
        paid: { sessions: row.paidSessions, conversions: null, conversionsPerThousandSessions: null, conversionsPerThousandSessionsDisplay: '—' },
        organic: { sessions: row.organicSessions, conversions: null, conversionsPerThousandSessions: null, conversionsPerThousandSessionsDisplay: '—' },
        channelGroups: [],
        sources: row.sources.map(src => ({
          source: src.source,
          medium: src.medium,
          channelGroup: src.channelGroup,
          trafficClass: src.channelGroup === 'Paid Social' ? 'paid' : 'organic',
          sessions: src.sessions,
          share: src.share,
          conversions: null,
          conversionsPerThousandSessions: null,
          conversionsPerThousandSessionsDisplay: '—',
        })),
      }))
  }, [performance, traffic?.socialPlatforms])

  if (socialSessions === 0) {
    return (
      <EmptyState title={unread ? 'Social visits not read yet' : 'No visits from social platforms'}>
        {span ? `Between ${span.replace(' to ', ' and ')}` : `Last ${GA_OVERVIEW_WINDOW_DAYS[window]} days`}
      </EmptyState>
    )
  }

  const conversionRateDisplay = conversions === null || conversions === 0
    ? 'None recorded'
    : conversionRateAvailable && socialSessions > 0
      ? `${formatPerThousand((conversions / socialSessions) * 1000)} per 1,000 visits`
      : 'Too few visits'

  const figures: TrendCardFigure[] = [
    {
      key: 'socialVisits',
      label: 'Social visits',
      value: formatNumber(socialSessions),
      exactValue: socialSessions.toLocaleString('en-US'),
      detail: `${sharePctDisplay} of all visits`,
      interactive: false,
    },
    {
      key: 'fromAds',
      label: 'From ads',
      value: formatNumber(paidSessions),
      exactValue: paidSessions.toLocaleString('en-US'),
      detail: `${formatPercent(paidShare, RatioUnits.fraction)} of social visits`,
      interactive: false,
    },
    {
      key: 'conversions',
      label: 'Conversions',
      value: conversions === null ? '0' : formatNumber(conversions),
      exactValue: conversions === null ? undefined : conversions.toLocaleString('en-US'),
      detail: conversionRateDisplay,
      interactive: false,
    },
  ]

  const hasConversions = Boolean(
    (conversions !== null && conversions > 0)
    || platforms.some(row => (row.conversions ?? 0) > 0),
  )
  const visiblePlatforms = platforms.slice(0, visibleLimit)
  const context = { projectName, startDate: traffic?.windowStart ?? null, endDate: traffic?.windowEnd ?? null }

  return (
    <div>
      <TrendCard
        name="Social visits"
        variant="v8"
        frame="none"
        mode="compare"
        groups={[{ key: 'social', figures }]}
        selected={[]}
        onSelect={() => {}}
        chart={<PlatformColumnsChart input={dailyInput} dates={dates} label="Social visits per day, by platform" />}
        refreshing={refreshing}
      />

      <section aria-labelledby={headingId} className="mt-16">
        <div className="mb-3 flex min-h-10 items-center justify-between gap-4">
          <h2 id={headingId} className="text-heading-18 text-primary">Platforms</h2>
        </div>

        <div className="stack-table overflow-x-auto">
          <table className="w-full table-fixed border-collapse" aria-labelledby={headingId}>
            <colgroup>
              <col />
              <col className="w-[140px]" />
              <col className="w-[140px]" />
              <col className="w-[140px]" />
              {hasConversions ? (
                <>
                  <col className="w-[140px]" />
                  <col className="w-[180px]" />
                </>
              ) : null}
            </colgroup>
            <thead>
              <tr className="border-b border-(--line-control)">
                <th scope="col" className="h-11 pr-4 text-left text-copy-14 font-normal text-secondary">Platform</th>
                <th scope="col" className="h-11 pl-4 text-right text-copy-14 font-normal text-secondary">Visits</th>
                <th scope="col" className="h-11 pl-4 text-right text-copy-14 font-normal text-secondary">From ads</th>
                <th scope="col" className="h-11 pl-4 text-right text-copy-14 font-normal text-secondary">Other</th>
                {hasConversions ? (
                  <>
                    <th scope="col" className="h-11 pl-4 text-right text-copy-14 font-normal text-secondary">Conversions</th>
                    <th scope="col" className="h-11 pl-4 text-right text-copy-14 font-normal text-secondary">Per 1,000 visits</th>
                  </>
                ) : null}
              </tr>
            </thead>
            <tbody>
              {visiblePlatforms.map((row, index) => {
                const open = expandedPlatform === row.key
                const panelId = `${headingId}-platform-${index}`
                const otherSessions = Math.max(0, row.sessions - row.paidSessions)
                const colSpan = hasConversions ? 6 : 4
                return (
                  <Fragment key={row.key}>
                    <tr className={`border-b ${open ? 'border-transparent' : 'border-(--line-row)'}`}>
                      <td className="h-15 pr-4 text-copy-15 font-medium text-primary">
                        {row.sources.length > 0 ? (
                          <button
                            type="button"
                            aria-expanded={open}
                            aria-controls={open ? panelId : undefined}
                            onClick={() => setExpandedPlatform(current => current === row.key ? null : row.key)}
                            className="inline-flex min-h-10 max-w-full cursor-pointer items-center gap-2 rounded-sm text-left text-primary hover:underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
                          >
                            {open
                              ? <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-secondary" />
                              : <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-secondary" />}
                            <PlatformName label={row.label} color={colorOf(row.key)} />
                          </button>
                        ) : (
                          <PlatformName label={row.label} color={colorOf(row.key)} />
                        )}
                      </td>
                      <td data-label="Visits" className="h-15 pl-4 text-right text-copy-15 tabular-nums text-primary">
                        {row.sessions.toLocaleString('en-US')}
                      </td>
                      <td data-label="From ads" className="h-15 pl-4 text-right text-copy-15 tabular-nums text-secondary">
                        {row.paidSessions.toLocaleString('en-US')}
                      </td>
                      <td data-label="Other" className="h-15 pl-4 text-right text-copy-15 tabular-nums text-secondary">
                        {otherSessions.toLocaleString('en-US')}
                      </td>
                      {hasConversions ? (
                        <>
                          <td data-label="Conversions" className="h-15 pl-4 text-right text-copy-15 tabular-nums text-primary">
                            {row.conversions === null ? '—' : row.conversions.toLocaleString('en-US')}
                          </td>
                          <td data-label="Per 1,000 visits" className="h-15 pl-4 text-right text-copy-15 tabular-nums text-primary">
                            {!conversionRateAvailable ? (
                              <span className="text-copy-14 text-secondary">Not measured</span>
                            ) : !row.enoughSessions || row.conversionsPerThousandSessions === null ? (
                              <span className="text-copy-14 text-secondary" title={ACTIVITY_COPY.tooFewSessions(minSessions)}>
                                Too few visits
                              </span>
                            ) : (
                              row.conversionsPerThousandSessionsDisplay
                            )}
                          </td>
                        </>
                      ) : null}
                    </tr>
                    {open ? (
                      <tr id={panelId} className="border-b border-(--line-row)">
                        <td colSpan={colSpan} className="pb-4 pl-6">
                          <div data-opened="" className="overflow-x-auto">
                            <table className="w-full text-copy-14" aria-label={`${row.label} sources`}>
                              <thead>
                                <tr className="border-b border-(--line-control) text-secondary">
                                  <th scope="col" className="h-10 pr-3 text-left font-normal">Source</th>
                                  <th scope="col" className="h-10 pr-3 text-left font-normal">Medium</th>
                                  <th scope="col" className="h-10 pr-3 text-left font-normal">Class</th>
                                  <th scope="col" className="h-10 pr-3 text-left font-normal">Channel</th>
                                  <th scope="col" className="h-10 pl-4 text-right font-normal">Visits</th>
                                  <th scope="col" className="h-10 pl-4 text-right font-normal">Share</th>
                                </tr>
                              </thead>
                              <tbody>
                                {row.sources.map(src => (
                                  <tr
                                    key={`${src.source}:${src.medium}:${src.channelGroup}`}
                                    className="border-b border-(--line-row) last:border-b-0"
                                  >
                                    <td className="h-12 pr-3">
                                      <div className="flex flex-wrap items-center gap-x-3">
                                        <span className="truncate font-medium text-primary" title={src.source}>
                                          {decodeSocialSourceLabel(src.source)}
                                        </span>
                                        {!isPublicDemo() && !isEmbed() ? (
                                          <SocialDestinations
                                            key={JSON.stringify([context.startDate, context.endDate])}
                                            {...context}
                                            row={src}
                                          />
                                        ) : null}
                                      </div>
                                    </td>
                                    <td className="h-12 truncate pr-3 text-secondary" title={src.medium}>
                                      {decodeSocialSourceLabel(src.medium)}
                                    </td>
                                    <td className="h-12 pr-3 text-secondary">
                                      {src.trafficClass === 'paid' ? 'Paid' : 'Organic'}
                                    </td>
                                    <td className="h-12 truncate pr-3 text-secondary">
                                      {src.channelGroup}
                                    </td>
                                    <td className="h-12 pl-4 text-right tabular-nums text-primary">
                                      {src.sessions.toLocaleString('en-US')}
                                    </td>
                                    <td className="h-12 pl-4 text-right tabular-nums text-secondary">
                                      {formatPercent(src.share, RatioUnits.fraction)}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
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
          visibleCount={visiblePlatforms.length}
          totalCount={platforms.length}
          itemLabel="platforms"
          initialLimit={10}
          step={100}
          buttonRef={moreButtonRef}
          onShowMore={() => setVisibleLimit(current => Math.min(platforms.length, current + 100))}
          onShowFewer={() => {
            setVisibleLimit(10)
            queueMicrotask(() => moreButtonRef.current?.focus())
          }}
        />
      </section>
    </div>
  )
}

/** A platform by the color of its part of each column. */
function PlatformName({ label, color }: { label: string; color: string }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-2">
      <span aria-hidden="true" className="size-2.5 shrink-0 rounded-sm" style={{ backgroundColor: color }} />
      <span data-quote="" className="truncate">{label}</span>
    </span>
  )
}

type SocialContext = { projectName: string; startDate: string | null; endDate: string | null }

function SocialDestinations({ projectName, startDate, endDate, row }: SocialContext & { row: ApiGaSocialPlatformSource }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const [page, setPage] = useState(1)
  const query = useQuery({
    ...getApiV1ProjectsByNameGaAcquisitionOptions({
      client: heyClient,
      path: { name: projectName },
      query: {
        source: row.source,
        medium: row.medium,
        channel: row.channelGroup,
        groupBy: 'landingPage',
        startDate: startDate ?? undefined,
        endDate: endDate ?? undefined,
        limit: 10,
        offset: (page - 1) * 10,
      },
    }),
    staleTime: TRAFFIC_STALE_MS,
    enabled: open && Boolean(startDate && row.sessions),
  })
  if (!startDate || !row.sessions) return null
  const period = endDate ? formatWindow(startDate, endDate) : `Since ${formatCalendarDay(startDate.slice(0, 10))}`
  const data = query.data
  const matched = data && data.status === 'ready' && data.scope.project === projectName && String(data.scope.attribution) === 'project-only'
    && data.totalSessions === row.sessions && data.groupBy.length === 1 && data.groupBy[0] === 'landingPage'
    && data.filters.hostName === null && data.filters.landingPage === null && data.filters.pathPrefix === null
    && data.filters.channel === row.channelGroup && data.filters.source === row.source && data.filters.medium === row.medium
    && data.coverage.latestDate && data.coverage.latestDate >= startDate
    && data.coverage.earliestDate && (!endDate || data.coverage.earliestDate <= endDate)
    && data.window.startDate === startDate && data.window.endDate === endDate

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <button
        type="button"
        ref={trigger}
        className="link min-h-7 text-copy-13 pointer-coarse:min-h-11"
        onClick={() => setOpen(true)}
      >
        Landing pages
      </button>
      <SheetContent onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus() }}>
        <SheetHeader>
          <SheetTitle>Landing pages</SheetTitle>
          <SheetDescription className="[overflow-wrap:anywhere]">
            {row.source} · {row.medium} · {row.channelGroup} · {period}
          </SheetDescription>
        </SheetHeader>
        <div className="mt-4 overflow-y-auto">
          {query.isPending ? <p role="status">Loading destinations…</p> : query.isError ? (
            <p role="alert">
              Could not load destinations.{' '}
              <Button size="sm" variant="outline" onClick={() => void query.refetch()}>Retry</Button>
            </p>
          ) : !matched || !data.rows.length ? (
            <p className="text-copy-14 text-secondary">{ACTIVITY_COPY.unmatchedDestinations}</p>
          ) : (
            <>
              <table className="data-table" aria-label="Attributed landing pages">
                <thead><tr><th>Landing page</th><th className="text-right">Visits</th></tr></thead>
                <tbody>{data.rows.map(item => (
                  <tr key={item.landingPage}>
                    <td className="[overflow-wrap:anywhere]">{item.landingPage || '(empty)'}</td>
                    <td className="text-right tabular-nums">{item.sessions.toLocaleString()}</td>
                  </tr>
                ))}</tbody>
              </table>
              <DataTablePagination
                page={page}
                pageSize={10}
                visibleRows={data.rows.length}
                totalRows={data.totalRows}
                onPageChange={setPage}
              />
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

type SearchLandingSortKey = 'landingPage' | 'clicks' | 'impressions' | 'ctr' | 'position' | 'activeUsers'

const SEARCH_LANDING_PAGE_SIZE = 25
const SEARCH_LANDING_NOT_AVAILABLE = 'Not available'

export const SEARCH_LANDING_COPY = {
  heading: 'Google organic search traffic',
  tooltip: 'GA4\'s "Google organic search traffic: Landing page + query string" report, from the property\'s Search Console link. Each window ends yesterday in the property time zone, as GA4\'s own date ranges do. The Total row is GA4\'s own total for all pages, not a sum of the rows, and it does not change with the filter. Search Console data arrives about two days late.',
  windowLabel: 'Google organic search time period',
  loading: 'Loading Google organic search pages…',
  loadError: 'Could not load Google organic search pages.',
  neverSynced: 'No Google organic search data has been synced yet.',
  neverSyncedAction: 'Sync GA4 to load the Search Console landing-page report.',
  unavailable: 'GA4 did not return Search Console data for this property.',
  unavailableAction: 'Link Search Console to this GA4 property (Admin, Product links, Search Console links), then sync GA4 again.',
  refreshFailed: 'The last refresh failed.',
  noSearchTraffic: 'No landing pages had Google organic search traffic in this window.',
  noSearchTrafficAction: 'If this property should have some, check its Search Console link in GA4 (Admin, Product links, Search Console links).',
  noSearchTrafficConfirmed: 'Search Console also recorded no impressions for these days.',
  notLinkedBadge: 'Search Console not linked',
  notLinked: (impressions: number) => `GA4 has no Search Console data for this site, but Search Console recorded ${impressions.toLocaleString()} impressions in this window. Link the site's Search Console property in GA4 (Admin, Product links, Search Console links).`,
  thresholded: 'GA4 applied thresholding to this report, so it may withhold some rows.',
  retry: 'Retry',
  refreshFailedBadge: 'Last refresh failed',
  unavailableBadge: 'Search Console unavailable',
  thresholdedBadge: 'Thresholded',
  previousSnapshot: 'Showing the last good snapshot, synced',
  totalLabel: 'Total',
  totalScope: 'all pages',
  noFilterMatch: 'No landing pages match this filter',
  noFilterMatchInLoaded: (loaded: number) => `No landing pages in the top ${loaded.toLocaleString()} by clicks match this filter. The filter searches only the pages loaded here.`,
} as const

function searchLandingSortValue(row: GaSearchLandingPageRow, key: SearchLandingSortKey): string | number | null {
  switch (key) {
    case 'landingPage': return row.landingPage
    case 'clicks': return row.organicGoogleSearchClicks
    case 'impressions': return row.organicGoogleSearchImpressions
    case 'ctr': return row.organicGoogleSearchClickThroughRate
    case 'position': return row.organicGoogleSearchAveragePosition
    case 'activeUsers': return row.activeUsers
  }
}

function formatSearchLandingPosition(value: number | null): string {
  return value === null ? SEARCH_LANDING_NOT_AVAILABLE : value.toFixed(1)
}

function formatSearchLandingCtr(value: number | null): string {
  return value === null ? SEARCH_LANDING_NOT_AVAILABLE : formatPercent(value)
}

/**
 * GA4's "Google organic search traffic: Landing page + query string" report as
 * the last GA sync stored it. Preserved for the `Google organic search` channel
 * drill-in and existing Search Landing tests.
 */
export function GoogleOrganicSearchPagesPanel({
  projectName,
  syncedWindow,
  embedded = false,
}: {
  projectName: string
  syncedWindow?: GaOverviewWindow
  embedded?: boolean
}) {
  const [localWindow, setLocalWindow] = useState<GaSearchLandingWindow>(GA_SEARCH_LANDING_DEFAULT_WINDOW)
  const searchWindow = syncedWindow ? searchWindowForOverview(syncedWindow) : localWindow
  const [sortKey, setSortKey] = useState<SearchLandingSortKey>('clicks')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const query = useQuery({
    ...getApiV1ProjectsByNameGaSearchLandingPagesOptions({
      client: heyClient,
      path: { name: projectName },
      query: { window: searchWindow, limit: GA_SEARCH_LANDING_MAX_LIMIT },
    }),
    staleTime: TRAFFIC_STALE_MS,
    placeholderData: keepPreviousData,
  })
  const data: GaSearchLandingPagesResponse | undefined = query.data

  const sortedRows = useMemo(() => {
    const rows = data?.rows ?? []
    return [...rows].sort((a, b) => {
      const av = searchLandingSortValue(a, sortKey)
      const bv = searchLandingSortValue(b, sortKey)
      if (av === null || bv === null) return av === bv ? 0 : av === null ? 1 : -1
      if (typeof av === 'string' && typeof bv === 'string') {
        return sortDir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av)
      }
      return sortDir === 'asc' ? (av as number) - (bv as number) : (bv as number) - (av as number)
    })
  }, [data?.rows, sortKey, sortDir])

  const table = useClientTable({
    rows: sortedRows,
    getSearchText: (row) => urlSearchText(gaSearchLandingPageLabel(row.landingPage)),
    pageSize: SEARCH_LANDING_PAGE_SIZE,
  })

  function handleSort(key: SearchLandingSortKey) {
    table.setPage(1)
    if (sortKey === key) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'))
    } else {
      setSortKey(key)
      setSortDir(key === 'landingPage' ? 'asc' : 'desc')
    }
  }

  const total = data?.total ?? null
  const searchConsoleNotLinked = data?.searchConsoleLink?.state === 'not-linked'
  const canSync = useAccount().canWrite && !isEmbed() && !isPublicDemo()

  const content = (
    <section
      aria-labelledby="ga-search-landing-heading"
      className={query.isPlaceholderData ? 'opacity-60 transition-opacity' : undefined}
      aria-busy={query.isPlaceholderData}
    >
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-1.5">
            {embedded ? (
              <h3 id="ga-search-landing-heading" className="text-heading-14 text-primary">
                {SEARCH_LANDING_COPY.heading}
              </h3>
            ) : (
              <h2 id="ga-search-landing-heading" className="text-heading-16 text-primary">
                {SEARCH_LANDING_COPY.heading}
              </h2>
            )}
            <InfoTooltip text={SEARCH_LANDING_COPY.tooltip} />
          </div>
          {(data?.windowStart && data.windowEnd) || syncedWindow === '30d' ? (
            <p className="mt-1 text-copy-13 tabular-nums text-secondary">
              {data?.windowStart && data.windowEnd ? (
                <>
                  {formatWindow(data.windowStart, data.windowEnd)}
                  {data.timeZone ? ` (${data.timeZone})` : ''}
                </>
              ) : null}
              {syncedWindow === '30d' && (
                <span className={data?.windowStart && data.windowEnd ? 'ml-2 text-muted' : 'text-muted'}>
                  Uses GA4’s 28-day Search Console report.
                </span>
              )}
            </p>
          ) : null}
        </div>
        {!syncedWindow && (
          <MetricsWindowPicker
            windows={GA_SEARCH_LANDING_WINDOWS}
            value={searchWindow}
            onChange={(next) => {
              table.setPage(1)
              setLocalWindow(next)
            }}
            label={SEARCH_LANDING_COPY.windowLabel}
          />
        )}
      </div>

      {query.isPending ? (
        <p className="py-6 text-center text-copy-14 text-secondary">{SEARCH_LANDING_COPY.loading}</p>
      ) : query.isError || !data ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-negative-800/60 bg-negative-900/20 px-4 py-2 text-label-14 text-negative">
          <span>{SEARCH_LANDING_COPY.loadError}</span>
          <Button variant="outline" size="sm" onClick={() => { void query.refetch() }}>
            {SEARCH_LANDING_COPY.retry}
          </Button>
        </div>
      ) : (
        <>
          {(data.status === 'error' || data.status === 'unavailable' || data.subjectToThresholding || searchConsoleNotLinked) && (
            <div className="mb-3 flex flex-wrap items-center gap-2" data-testid="ga-search-landing-status">
              {searchConsoleNotLinked && (
                <span className="inline-flex items-center gap-1" data-testid="ga-search-landing-not-linked">
                  <ToneBadge tone="caution">{SEARCH_LANDING_COPY.notLinkedBadge}</ToneBadge>
                  <InfoTooltip text={SEARCH_LANDING_COPY.notLinked(data.searchConsoleLink?.searchConsoleImpressions ?? 0)} />
                </span>
              )}
              {data.status === 'error' && (
                <span className="inline-flex items-center gap-1">
                  <ToneBadge tone="negative">{SEARCH_LANDING_COPY.refreshFailedBadge}</ToneBadge>
                  {data.error && <InfoTooltip text={data.error} />}
                </span>
              )}
              {data.status === 'unavailable' && (
                <span className="inline-flex items-center gap-1">
                  <ToneBadge tone="caution">{SEARCH_LANDING_COPY.unavailableBadge}</ToneBadge>
                  {data.error && <InfoTooltip text={data.error} />}
                </span>
              )}
              {data.subjectToThresholding && (
                <span className="inline-flex items-center gap-1">
                  <ToneBadge tone="caution">{SEARCH_LANDING_COPY.thresholdedBadge}</ToneBadge>
                  <InfoTooltip text={SEARCH_LANDING_COPY.thresholded} />
                </span>
              )}
              {data.status !== 'ready' && total && data.syncedAt && (
                <span className="text-label-14 text-secondary">
                  {SEARCH_LANDING_COPY.previousSnapshot} {trafficTimeAgo(data.syncedAt)}.
                </span>
              )}
              {data.status === 'unavailable' && total && (
                <p className="w-full text-copy-14 text-secondary">{SEARCH_LANDING_COPY.unavailableAction}</p>
              )}
            </div>
          )}

          {!total ? (
            <Card className="p-5">
              {data.status === 'unavailable' ? (
                <div className="space-y-1 text-label-14 text-secondary">
                  <p className="text-neutral">{SEARCH_LANDING_COPY.unavailable}</p>
                  <p>{SEARCH_LANDING_COPY.unavailableAction}</p>
                </div>
              ) : data.status === 'error' ? (
                <div className="space-y-1 text-label-14 text-secondary">
                  <p className="text-neutral">{SEARCH_LANDING_COPY.refreshFailed}</p>
                  {data.error && <p>{data.error}</p>}
                </div>
              ) : (
                <div className="space-y-1 text-label-14 text-secondary">
                  <p className="text-neutral">{SEARCH_LANDING_COPY.neverSynced}</p>
                  {canSync && <p>{SEARCH_LANDING_COPY.neverSyncedAction}</p>}
                </div>
              )}
            </Card>
          ) : (
            <>
              <DataTableSearch
                value={table.query}
                onChange={table.setQuery}
                label="Filter Google organic search landing pages"
                placeholder="Filter landing pages"
                className="mb-4 max-w-md"
              />

              <div className="overflow-x-auto">
                <table className="w-full min-w-[40rem] text-label-14" aria-labelledby="ga-search-landing-heading">
                  <thead>
                    <tr className="border-b border-default">
                      <SortHeader label="Landing page" sortKey="landingPage" current={sortKey} dir={sortDir} onSort={handleSort} align="left" />
                      <SortHeader label="Clicks" sortKey="clicks" current={sortKey} dir={sortDir} onSort={handleSort} align="right" />
                      <SortHeader label="Impressions" sortKey="impressions" current={sortKey} dir={sortDir} onSort={handleSort} align="right" />
                      <SortHeader label="CTR" sortKey="ctr" current={sortKey} dir={sortDir} onSort={handleSort} align="right" />
                      <SortHeader label="Avg. position" sortKey="position" current={sortKey} dir={sortDir} onSort={handleSort} align="right" />
                      <SortHeader label="Active users" sortKey="activeUsers" current={sortKey} dir={sortDir} onSort={handleSort} align="right" />
                    </tr>
                  </thead>
                  <tbody>
                    <tr className="border-t border-subtle text-label-14-strong" data-testid="ga-search-landing-total">
                      <td className="py-1.5 text-primary">
                        {SEARCH_LANDING_COPY.totalLabel} <span className="text-label-14 text-secondary">{SEARCH_LANDING_COPY.totalScope}</span>
                      </td>
                      <td className="py-1.5 pl-4 text-right text-primary tabular-nums">{total.organicGoogleSearchClicks.toLocaleString()}</td>
                      <td className="py-1.5 pl-4 text-right text-primary tabular-nums">{total.organicGoogleSearchImpressions.toLocaleString()}</td>
                      <td className="py-1.5 pl-4 text-right text-primary tabular-nums">{formatSearchLandingCtr(total.organicGoogleSearchClickThroughRate)}</td>
                      <td className="py-1.5 pl-4 text-right text-primary tabular-nums">{formatSearchLandingPosition(total.organicGoogleSearchAveragePosition)}</td>
                      <td className="py-1.5 pl-4 text-right text-primary tabular-nums">{total.activeUsers.toLocaleString()}</td>
                    </tr>
                    {table.rows.map((row) => (
                      <tr key={row.landingPage} className="border-t border-subtle">
                        <td className="h-11 max-w-[400px] truncate py-1.5 text-copy-14-strong text-primary" title={gaSearchLandingPageLabel(row.landingPage)}>{gaSearchLandingPageLabel(row.landingPage)}</td>
                        <td className="py-1.5 pl-4 text-right text-strong tabular-nums">{row.organicGoogleSearchClicks.toLocaleString()}</td>
                        <td className="py-1.5 pl-4 text-right text-secondary tabular-nums">{row.organicGoogleSearchImpressions.toLocaleString()}</td>
                        <td className="py-1.5 pl-4 text-right text-secondary tabular-nums">{formatSearchLandingCtr(row.organicGoogleSearchClickThroughRate)}</td>
                        <td className="py-1.5 pl-4 text-right text-secondary tabular-nums">{formatSearchLandingPosition(row.organicGoogleSearchAveragePosition)}</td>
                        <td className="py-1.5 pl-4 text-right text-secondary tabular-nums">{row.activeUsers.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {!gaSearchLandingHasSearchData(total) && !searchConsoleNotLinked && (
                <div className="mt-3 space-y-1 text-label-14 text-secondary">
                  <p>{SEARCH_LANDING_COPY.noSearchTraffic}</p>
                  <p>
                    {data.searchConsoleLink?.state === 'no-search-data'
                      ? SEARCH_LANDING_COPY.noSearchTrafficConfirmed
                      : SEARCH_LANDING_COPY.noSearchTrafficAction}
                  </p>
                </div>
              )}
              {table.totalRows === 0 && table.hasQuery && (
                <div className="report-empty gap-3">
                  <p>
                    {data.totalRows > data.rows.length
                      ? SEARCH_LANDING_COPY.noFilterMatchInLoaded(data.rows.length)
                      : SEARCH_LANDING_COPY.noFilterMatch}
                  </p>
                  <Button variant="outline" size="sm" onClick={() => table.setQuery('')}>Clear filter</Button>
                </div>
              )}

              <DataTablePagination
                page={table.page}
                pageSize={table.pageSize}
                visibleRows={table.rows.length}
                totalRows={table.totalRows}
                onPageChange={table.setPage}
                itemLabel={table.hasQuery ? 'matches' : 'pages'}
              />

              {(data.totalRows > data.rows.length || data.rowsCapped) && (
                <p className="mt-3 text-copy-14 text-secondary">
                  {data.totalRows > data.rows.length
                    ? `Showing the top ${data.rows.length.toLocaleString()} of ${data.totalRows.toLocaleString()} stored pages by clicks.`
                    : ''}
                  {data.totalRows > data.rows.length && data.rowsCapped ? ' ' : ''}
                  {data.rowsCapped && data.reportRowCount !== null
                    ? `GA4 reported ${data.reportRowCount.toLocaleString()} pages; the ${data.totalRows.toLocaleString()} with the most clicks are stored.`
                    : ''}
                </p>
              )}
              {!embedded && data.syncedAt && (
                <p className="mt-2 text-copy-13 text-muted">Synced {trafficTimeAgo(data.syncedAt)}</p>
              )}
            </>
          )}
        </>
      )}
    </section>
  )

  if (embedded) return content
  return (
    <>
      <div className="page-section-divider" />
      {content}
    </>
  )
}

/* ── Project settings GA4 management (used by ProjectPage #analytics) ── */

function GaOverviewSettings({ ga, projectName }: { ga: GaActivity; projectName: string }) {
  const { status, syncing, disconnecting, handleSync, handleDisconnect } = ga
  const [reviewed, setReviewed] = useState<ApiGaStatus | null>(null)
  const disconnectButton = useRef<HTMLButtonElement>(null)
  const connected = status?.connected === true
  const canManage = useAccount().canWrite && !isEmbed() && !isPublicDemo()
  const syncedAt = status?.lastSyncedAt ?? null

  let body: ReactNode
  if (!status && ga.error) {
    body = <Button size="sm" variant="outline" onClick={ga.reloadReports}>Retry connection check</Button>
  } else if (ga.loading && !status) {
    body = <p className="text-copy-14 text-secondary">Loading traffic data…</p>
  } else if (connected) {
    body = <p className="text-copy-14 text-secondary">This property supplies site traffic, referral and conversion reports for this project.</p>
  } else {
    body = !canManage
      ? <p className="report-empty">No Google Analytics 4 property connected.</p>
      : status?.revision
        ? <Ga4ConnectForm key={JSON.stringify([projectName, status.revision])} projectName={projectName} days={ga.days}
            expectedRevision={status.revision} onConnected={ga.handleConnected} onConflict={ga.handleGaConflict} />
        : <p className="report-empty">Update the Canonry server to connect a GA4 property safely.</p>
  }

  return (
    <section aria-labelledby="site-traffic-heading" className="scroll-mt-32 sm:scroll-mt-24">
      <SectionHeading
        id="site-traffic-heading"
        title="Google Analytics 4"
        meta={connected ? (
          <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span aria-hidden="true" className="inline-block size-2 rounded-full bg-positive-500" />
            GA4 property <span className="text-strong">{status.propertyId}</span>
            {status.authMethod && <span>· {status.authMethod === 'oauth' ? 'Google OAuth' : 'Service account'}</span>}
            {status.clientEmail && <span className="text-secondary">· {status.clientEmail}</span>}
            <span className="text-muted">· {syncedAt ? `Last synced ${trafficTimeAgo(syncedAt)}` : 'Never synced'}</span>
          </span>
        ) : undefined}
        actions={connected && canManage ? (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={syncing || disconnecting || ga.loading} onClick={asyncHandler(handleSync)}>
              <RefreshCw className={`mr-1.5 size-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Syncing…' : ga.syncError ? 'Retry sync' : 'Sync'}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="text-secondary hover:text-negative"
              disabled={disconnecting || syncing || ga.loading || !status.revision}
              title={status.revision ? undefined : 'Update the Canonry server to disconnect this property safely.'}
              ref={disconnectButton}
              onClick={() => setReviewed(status)}
            >
              <Unplug className="mr-1.5 size-3.5" />
              Disconnect
            </Button>
          </div>
        ) : undefined}
      />
      {canManage && reviewed && (
        <Sheet open onOpenChange={open => { if (!open && !disconnecting) setReviewed(null) }}>
          <SheetContent onCloseAutoFocus={event => { event.preventDefault(); disconnectButton.current?.focus() }}>
            <SheetHeader>
              <SheetTitle>Disconnect GA4 property {reviewed.propertyId}?</SheetTitle>
              <SheetDescription>
                The saved GA4 reports for {projectName} are kept, and return when you connect the same property again.
                A Google sign-in that this project made for its domain goes too, so other projects that use it are disconnected.
                One that another project made stays. Your data in Google Analytics stays intact.
              </SheetDescription>
            </SheetHeader>
            <div className="mt-5 flex flex-wrap gap-2">
              <Button variant="outline" disabled={disconnecting} onClick={() => setReviewed(null)}>Keep connection</Button>
              <Button variant="destructive" disabled={disconnecting || syncing} onClick={asyncHandler(async () => {
                await handleDisconnect(reviewed)
                setReviewed(null)
              })}>{disconnecting ? 'Disconnecting…' : 'Disconnect GA4'}</Button>
            </div>
          </SheetContent>
        </Sheet>
      )}
      {ga.syncError && <p role="alert" className="mb-3 text-copy-14 text-negative">{ga.syncError}</p>}
      {ga.actionError && <p role="alert" className="mb-3 text-copy-14 text-negative">{ga.actionError}</p>}
      {ga.error && (
        <div role="alert" className="mb-4 rounded-md border border-negative-800/60 bg-negative-900/20 px-4 py-2 text-label-14 text-negative">
          {ga.error}
        </div>
      )}
      {ga.notice && (
        <div role="status" className="mb-4 rounded-md border border-positive-800/60 bg-positive-900/20 px-4 py-2 text-label-14 text-positive">
          {ga.notice}
        </div>
      )}
      {body}
    </section>
  )
}

type Ga4ConnectProps = {
  projectName: string
  days: number
  expectedRevision: string
  onConnected: GaActivity['handleConnected']
  onConflict: GaActivity['handleGaConflict']
}

function Ga4ConnectForm(props: Ga4ConnectProps) {
  const { isAdmin } = useAccount()
  const [google, setGoogle] = useState(false)
  return (
    <Card className="surface-card space-y-4 p-5">
      <h3 className="text-heading-16 text-primary">Connect Google Analytics 4</h3>
      {isAdmin && google ? (
        <GoogleAnalyticsSetup {...props} onCancel={() => setGoogle(false)} />
      ) : (
        <Ga4ServiceAccountForm {...props} onGoogle={isAdmin ? () => setGoogle(true) : undefined} />
      )}
    </Card>
  )
}

function GoogleAnalyticsSetup({ projectName, days, onConnected, onConflict, onCancel }: Ga4ConnectProps & { onCancel: () => void }) {
  const [stage, setStage] = useState<'checking' | 'missing' | 'ready' | 'authorizing' | 'granted' | 'failed'>('checking')
  const [properties, setProperties] = useState<GA4PropertySummaryDto[] | null>(null)
  const [grantRevision, setGrantRevision] = useState<string>()
  const [propertyId, setPropertyId] = useState('')
  const [listing, setListing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const queryClient = useQueryClient()
  const settingsQuery = useQuery({ queryKey: ['settings'], queryFn: fetchSettings, staleTime: 60_000, retry: false })
  const revision = useRef(0)

  const checkGrant = useCallback(async () => {
    const request = ++revision.current
    setStage('checking')
    setError(null)
    setProperties(null)
    setPropertyId('')
    setGrantRevision(undefined)
    try {
      const [connections, reviewed] = await Promise.all([fetchGoogleConnections(projectName), fetchGaStatus(projectName)])
      if (revision.current !== request) return
      const grant = connections.find(item => item.connectionType === 'ga4')
      if (reviewed.connected || grant?.propertyId || !reviewed.revision) {
        await onConflict()
        return
      }
      setGrantRevision(reviewed.revision)
      setStage(grant ? 'granted' : 'ready')
    } catch (cause) {
      if (revision.current !== request) return
      setError(extractErrorMessage(cause))
      setStage('failed')
    }
  }, [projectName, onConflict])

  useEffect(() => {
    void checkGrant()
    return () => { revision.current += 1 }
  }, [checkGrant])

  async function authorize() {
    setStage('authorizing')
    setError(null)
    const request = revision.current
    try {
      await startGoogleOAuthPopup(projectName, 'ga4', () => {
        void invalidateProjectQueryDomain(queryClient, 'google')
        if (request === revision.current) void checkGrant()
      })
    } catch (cause) {
      if (extractApiErrorInfo(cause).details?.reason === 'google-oauth-not-configured') {
        setStage('missing')
        return
      }
      setError(extractErrorMessage(cause))
      setStage('failed')
    }
  }

  async function listProperties() {
    setListing(true)
    setError(null)
    setProperties(null)
    setPropertyId('')
    try {
      setProperties((await fetchGaProperties(projectName)).properties)
    } catch (cause) {
      if (extractApiErrorInfo(cause).details?.reason === 'google-oauth-not-configured') {
        setStage('missing')
        return
      }
      setError(extractErrorMessage(cause))
    } finally {
      setListing(false)
    }
  }

  async function connect() {
    const id = propertyId.trim()
    if (!/^\d+$/.test(id) || stage !== 'granted' || !grantRevision || saving || listing) return
    setSaving(true)
    setError(null)
    try {
      await connectGa(projectName, { propertyId: id, expectedRevision: grantRevision })
      await onConnected(id, 'oauth')
    } catch (cause) {
      if (extractApiErrorInfo(cause).details?.reason === 'ga4-connection-changed') {
        await onConflict()
        return
      }
      if (extractApiErrorInfo(cause).details?.reason === 'google-oauth-not-configured') {
        setStage('missing')
        return
      }
      setError(extractErrorMessage(cause))
    } finally {
      setSaving(false)
    }
  }

  const busy = saving || listing || stage === 'authorizing'
  return (
    <div className="space-y-3">
      {stage === 'checking' && <p role="status" className="text-copy-14 text-secondary">Checking Google access…</p>}
      {stage === 'missing' && <p className="text-copy-14 text-secondary">
        Configure the shared Google OAuth app in <Link to="/settings" hash="google" className="text-link hover:underline">Settings</Link> or ask your host to enable it.
      </p>}
      {stage === 'authorizing' && <p role="status" className="text-copy-14 text-secondary">Finish Google sign-in in the popup.</p>}
      {stage === 'failed' && <Button size="sm" variant="outline" onClick={asyncHandler(checkGrant)}>Retry connection check</Button>}
      {(stage === 'ready' || stage === 'granted') && <>
        <p className="max-w-prose text-copy-14 text-secondary">Projects on this domain share Google access and the selected GA4 property. Changing the property puts their saved GA4 reports away until you select it again, unless they use a service account.</p>
        <div className="flex flex-wrap items-center gap-2">
          {stage === 'granted' && <Button size="sm" variant="outline" disabled={busy} onClick={asyncHandler(listProperties)}>
            {listing ? 'Loading properties…' : 'List properties'}
          </Button>}
          <Button size="sm" variant="outline" disabled={busy} onClick={asyncHandler(authorize)}>
            {stage === 'granted' ? 'Reconnect Google account' : 'Sign in with Google'}
          </Button>
          {googleSignInApp(settingsQuery.data?.google, 'ga4') === GoogleApps.canonry && <OneClickSignInHelp />}
        </div>
        {stage === 'granted' && <>
          {properties?.length === 0 && <p className="text-copy-14 text-secondary">No properties found. Check the Google account or enter a property ID.</p>}
          {properties && properties.length > 0 && (
            <label className="block text-label-14 text-heading">Google Analytics property
              <select className="setup-input mt-1 w-full" disabled={busy}
                value={properties.some(item => item.propertyId === propertyId) ? propertyId : ''}
                onChange={event => setPropertyId(event.target.value)}>
                <option value="">Choose a property</option>
                {properties.map(item => <option key={item.propertyId} value={item.propertyId}>{item.accountName} · {item.displayName} ({item.propertyId})</option>)}
              </select>
            </label>
          )}
          <label className="block text-label-14 text-heading">GA4 Property ID
            <input className="setup-input mt-1 w-full" inputMode="numeric" placeholder="e.g. 123456789"
              disabled={busy} value={propertyId} onChange={event => setPropertyId(event.target.value)} />
          </label>
          <p className="text-copy-13 text-secondary">Use the numeric ID in GA4 property settings. Connecting verifies access and syncs {days} days.</p>
          <Button size="sm" disabled={busy || !/^\d+$/.test(propertyId.trim())} onClick={asyncHandler(connect)}>
            {saving ? 'Connecting & syncing…' : 'Connect GA4'}
          </Button>
        </>}
      </>}
      {error && <p className="text-copy-14 text-negative" role="alert">{error}</p>}
      <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>Use a service account</Button>
    </div>
  )
}

function Ga4ServiceAccountForm({ projectName, days, expectedRevision, onConnected, onConflict, onGoogle }: Ga4ConnectProps & { onGoogle?: () => void }) {
  const [propertyId, setPropertyId] = useState('')
  const [fileName, setFileName] = useState<string | null>(null)
  const [keyJson, setKeyJson] = useState<string | null>(null)
  const [connecting, setConnecting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)

  const handleFileSelect = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    setError(null)
    setKeyJson(null)
    setFileName(file.name)
    const reader = new FileReader()
    reader.onload = () => {
      if (fileInputRef.current?.files?.[0] !== file) return
      const text = reader.result as string
      try {
        const parsed = JSON.parse(text) as { client_email?: string; private_key?: string }
        if (!parsed.client_email || !parsed.private_key) {
          setError('JSON file is missing required fields: client_email and private_key. Make sure you downloaded a service account key (not an OAuth client).')
          setKeyJson(null)
          return
        }
        setKeyJson(text)
      } catch {
        setError('File is not valid JSON. Please upload a service account key file (.json) downloaded from Google Cloud Console.')
        setKeyJson(null)
      }
    }
    reader.onerror = () => {
      if (fileInputRef.current?.files?.[0] !== file) return
      setError('Failed to read file.')
      setKeyJson(null)
    }
    reader.readAsText(file)
  }, [])

  async function handleConnect() {
    setError(null)
    if (!propertyId.trim()) {
      setError('Property ID is required.')
      return
    }
    if (!keyJson) {
      setError('Please upload a service account key file.')
      return
    }
    setConnecting(true)
    try {
      await connectGa(projectName, { propertyId: propertyId.trim(), keyJson, expectedRevision })
      await onConnected(propertyId.trim(), 'service-account')
    } catch (err) {
      if (extractApiErrorInfo(err).details?.reason === 'ga4-connection-changed') await onConflict()
      else setError(extractErrorMessage(err))
    } finally {
      setConnecting(false)
    }
  }

  const validPropertyId = /^\d+$/.test(propertyId.trim())

  return (
    <div>
      {onGoogle && <Button type="button" size="sm" className="mb-4" disabled={connecting} onClick={onGoogle}>Connect with Google</Button>}
      <p className="mb-4 text-copy-14 text-secondary">Use a service account key to verify this property and sync {days} days.</p>

      {error && (
        <div role="alert" className="mb-4 px-4 py-2 rounded-md bg-negative-900/20 border border-negative-800/60 text-label-14 text-negative">
          {error}
        </div>
      )}

      <div className="mb-4">
        <label htmlFor="ga4-property-id" className="block text-label-12-strong text-secondary mb-1.5">
          GA4 Property ID
        </label>
        <input
          id="ga4-property-id"
          type="text"
          disabled={connecting}
          inputMode="numeric"
          placeholder="e.g. 123456789"
          value={propertyId}
          onChange={(e) => setPropertyId(e.target.value)}
          className="setup-input w-full"
        />
        <p className="mt-1 text-copy-13 text-secondary">
          Find this in GA4 → Admin → Property Settings. It's a numeric ID, not the Measurement ID (G-XXXXXX).
        </p>
      </div>

      <div className="mb-5">
        <label className="block text-label-12-strong text-secondary mb-1.5">
          Service Account Key File
        </label>
        <input
          ref={fileInputRef}
          type="file"
          disabled={connecting}
          accept=".json,application/json"
          onChange={handleFileSelect}
          className="hidden"
        />
        <button
          type="button"
          disabled={connecting}
          onClick={() => fileInputRef.current?.click()}
          className="flex items-center gap-2 w-full rounded-md bg-bg-elevated/60 border border-default border-dashed px-4 py-3 text-button-14 text-secondary hover:border-mono-600 hover:text-neutral transition-colors cursor-pointer"
        >
          <Upload className="w-4 h-4 shrink-0" />
          {fileName ? (
            <span className="text-strong truncate">{fileName}</span>
          ) : (
            <span>Upload .json key file</span>
          )}
        </button>
        <p className="mt-1 text-copy-13 text-secondary">
          Download from Google Cloud Console → IAM & Admin → Service Accounts → Keys → Add Key → JSON.
          The service account must have <span className="text-secondary">Viewer</span> access on the GA4 property.
        </p>
      </div>

      <Button
        variant="default"
        size="sm"
        disabled={connecting || !validPropertyId || !keyJson}
        onClick={asyncHandler(handleConnect)}
      >
        {connecting ? 'Connecting & syncing…' : 'Connect GA4'}
      </Button>
    </div>
  )
}

export function Ga4Management({ projectName, window }: { projectName: string; window?: unknown }) {
  return <ProjectAnalyticsSettings key={projectName} projectName={projectName} initialWindow={isGaOverviewWindow(window) ? window : '30d'} />
}

function ProjectAnalyticsSettings({ projectName, initialWindow }: { projectName: string; initialWindow: GaOverviewWindow }) {
  const [range, setRange] = useState<GaOverviewWindow>(initialWindow)
  const ga = useGaActivity(projectName, range, true)
  const canManage = useAccount().canWrite && !isEmbed() && !isPublicDemo()
  return (
    <div className="space-y-3">
      {canManage && <div className="flex flex-wrap items-center gap-3">
        <span className="text-label-14 text-secondary">GA4 sync period</span>
        <MetricsWindowPicker windows={TRAFFIC_WINDOWS} value={range} onChange={setRange}
          disabled={ga.syncing || ga.disconnecting} label="GA4 sync period" />
      </div>}
      <GaOverviewSettings ga={ga} projectName={projectName} />
    </div>
  )
}
