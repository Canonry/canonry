import { useAccount } from '../../contexts/account-context.js'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { MetricsWindowPicker } from '../shared/MetricsWindowPicker.js'
import { WorkspaceTabs } from '../shared/WorkspaceTabs.js'
import { Link } from '@tanstack/react-router'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import type { GscPerformanceDailyDto, MetricsWindow } from '@canonry/canonry-contracts'

import { Button } from '../ui/button.js'
import { Card } from '../ui/card.js'
import {
  DataTablePagination,
  DataTableSearch,
  DEFAULT_TABLE_PAGE_SIZE,
  MiddleTruncatedText,
  useClientTable,
} from '../shared/DataTableControls.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { ActionMenu } from '../shared/ActionMenu.js'
import { SitemapsCard } from './SitemapsCard.js'
import { GSC_CHART_METRICS, type GscChartMetric } from './gsc-chart-metrics.js'
import { GscLiveReport } from './GscLiveReport.js'
import { GoogleApps, type GoogleApp, isGscPlatformProperty } from '@canonry/canonry-contracts'
import { GoogleMark } from '../shared/GoogleMark.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import {
  CHART_NEUTRAL,
  CHART_TONE,
  CHART_SERIES_COLORS,
  MultiAxisTrendChart,
  formatChartDateLabel,
  formatChartDateTick,
  type TrendChartSeries,
} from '../shared/ChartPrimitives.js'
import { TrendCard, levelTrendChange, sharedLevelBasis, type TrendCardChange, type TrendCardFigure, type TrendCardGroup, type TrendCardTone } from '../shared/TrendCard.js'
import { calendarDateRange, describeError, formatPercent, formatPointDelta, formatRunErrorOneLine, formatTenthsMagnitude, RunKinds, RunStatuses, type GscPeriodComparison } from '@canonry/canonry-contracts'
import { formatTimestamp, formatBooleanState, SearchMetric, SEARCH_METRIC_LABELS } from '../../lib/format-helpers.js'
import { addToast } from '../../lib/toast-store.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { extractApiErrorInfo } from '../../lib/extract-error-message.js'
import { gscActionNeededFromError, type GscActionNeeded } from '../../lib/gsc-remediation.js'
import { safeExternalUrl } from '../../lib/safe-url.js'
import {
  fetchSettings,
  googleDisconnect,
  saveGoogleProperty,
  inspectGscUrl,
  saveSitemapUrl,
  submitGscSitemaps,
  requestIndexing,
  isPublicDemo,
  isEmbed,
  heyClient,
  type ApiGoogleConnection,
  type ApiGoogleProperty,
  type ApiGscPerformanceRow,
  type ApiGscInspection,
  type ApiGscDeindexedRow,
  type ApiGscCoverageSummary,
} from '../../api.js'
import {
  getApiV1ProjectsOptions,
  getApiV1ProjectsByNameRunsOptions,
  getApiV1ProjectsByNameGoogleConnectionsOptions,
  getApiV1ProjectsByNameGoogleGscCoverageHistoryOptions,
  getApiV1ProjectsByNameGoogleGscCoverageOptions,
  getApiV1ProjectsByNameGoogleGscDeindexedOptions,
  getApiV1ProjectsByNameGoogleGscInspectionsOptions,
  getApiV1ProjectsByNameGoogleGscPerformanceDailyOptions,
  getApiV1ProjectsByNameGoogleGscPerformanceOptions,
  getApiV1ProjectsByNameGooglePropertiesOptions,
  getApiV1ProjectsByNameTrendsOptions,
  getApiV1ProjectsByNameSitemapsOptions,
} from '@canonry/canonry-api-client/react-query'
import {
  useTriggerGscSync,
  useTriggerInspectSitemap,
} from '../../queries/mutations.js'
import { GSC_STALE_MS } from '../../queries/query-client.js'
import { invalidateProjectQueryDomain, PROJECT_QUERY_DOMAINS } from '../../queries/query-invalidation.js'
import { googleSignInApp } from '../../lib/google-sign-in.js'
import { startGoogleOAuthPopup } from '../../lib/google-oauth-popup.js'

export const GSC_MANAGED_EMPTY_COPY = 'Search Console is not connected yet. Your Canonry team can set this up.'

const GSC_WINDOWS: MetricsWindow[] = ['7d', '30d', '90d', 'all']
const EXPANDED_PERFORMANCE_LIMIT = 500

const COVERAGE_PAGE_SIZE = 25

/**
 * The trailing period's change against the equal period before it, as a trend
 * card change line.
 *
 * Both periods are stretches the property actually recorded. This replaced a
 * percentage taken off the fitted trend line's own start value, a value the
 * property never had: the unconstrained fit predicted a NEGATIVE day-one figure
 * for impressions on a real property, and read average position as a 45.8%
 * improvement across a window in which the real position got worse.
 *
 * Clicks and impressions move as a percentage. CTR moves in points and position
 * in places when the server sent `difference`: a ratio of a rate or a rank says
 * little. The arrow follows the number; `inverted` (position, where a smaller
 * number is a better rank) flips only whether that is good news.
 *
 * `comparison.days` is the length of ONE period, and under `basis:
 * 'split-window'` that is half the selected window, which is why pressing `90d`
 * can read "vs prior 45 days". Every string names the period it measured, and
 * the heading tooltip explains which basis is in force.
 */
export function gscTrendChange(
  comparison: GscPeriodComparison | null | undefined,
  metric: GscChartMetric,
  inverted: boolean | undefined,
): TrendCardChange {
  // A server older than this field, or a window too short to split, gives us
  // nothing to compare. Say so plainly rather than imply a flat period.
  if (!comparison) return { kind: 'note', text: 'No comparison period' }
  // Any dimensioned fallback makes property totals unavailable. This can be
  // true even when both halves carry the same source.
  if (!comparison.comparable) return { kind: 'note', text: 'Property-level comparison unavailable' }

  const span = `${comparison.days} ${comparison.days === 1 ? 'day' : 'days'}`
  const basis = `vs prior ${span}`
  const tone = (rising: boolean): TrendCardTone => rising !== Boolean(inverted) ? 'better' : 'worse'

  const difference = metric === 'ctr' || metric === 'position' ? comparison.difference?.[metric] : undefined
  if (difference !== undefined && difference !== null && Number.isFinite(difference)) {
    if (difference === 0) return { kind: 'delta', amount: metric === 'ctr' ? '0 pts' : '0', direction: 'flat', tone: 'neutral', basis }
    return {
      kind: 'delta',
      // Points for CTR, places for position: either way a real movement under a tenth reads <0.1, never 0.0.
      amount: metric === 'ctr' ? `${formatPointDelta(Math.abs(difference)).magnitude} pts` : formatTenthsMagnitude(difference),
      direction: difference > 0 ? 'up' : 'down',
      tone: tone(difference > 0),
      basis,
    }
  }

  const ratio = comparison.change[metric]
  // The prior period was zero or unmeasured. Growth from nothing has no
  // percentage; naming the two figures is more use than "no baseline" was.
  if (ratio === null || !Number.isFinite(ratio)) {
    const prior = comparison.prior[metric]
    const trailing = comparison.trailing[metric]
    if (prior !== null && trailing !== null && prior <= 0 && trailing > 0) return { kind: 'note', text: `New in the last ${span}` }
    if (prior === null || prior <= 0) return { kind: 'note', text: `No prior ${span} to compare` }
    if (trailing === null) return { kind: 'note', text: `No value in the last ${span}` }
    return { kind: 'note', text: 'Comparison unavailable' }
  }
  if (ratio === 0) return { kind: 'delta', amount: '0%', direction: 'flat', tone: 'neutral', basis }
  // The arrow carries the direction, so the size is formatted unsigned. A real
  // movement never reads as flat: `formatPercent` prints `<0.1%` below a tenth.
  return { kind: 'delta', amount: formatPercent(Math.abs(ratio)), direction: ratio > 0 ? 'up' : 'down', tone: tone(ratio > 0), basis }
}

/** Indexed pages per search engine, from the stored coverage trend; a never-connected engine has no entry. */
const INDEXED_METRICS = [
  { key: 'google-indexed' as const, engine: 'google', color: CHART_SERIES_COLORS[0] },
  { key: 'bing-indexed' as const, engine: 'bing', color: CHART_SERIES_COLORS[6] },
]
type GscChartKey = GscChartMetric | (typeof INDEXED_METRICS)[number]['key']

/**
 * The sentence in the section tooltip that says which two periods the tiles
 * compare, and — when they are not the ones the window control implies — why.
 *
 * Pressing `90d` and reading "vs prior 45d" was the whole confusion this
 * answers: the tile names the period it measured, and under `split-window` that
 * period is half the selection. Naming both date ranges outright means a reader
 * never has to infer it from a length.
 */
export function gscComparisonBasisText(
  comparison: GscPeriodComparison | null | undefined,
): string {
  if (!comparison) {
    return 'Tile percentages compare the selected window with the equal-length period before it.'
  }
  const { days, basis, prior, trailing } = comparison
  const unit = days === 1 ? 'day' : 'days'
  const priorRange = `${prior.startDate} to ${prior.endDate}`
  const trailingRange = `${trailing.startDate} to ${trailing.endDate}`
  // True under either basis: the two periods are always adjacent and equal
  // length, and naming both ranges is what makes the percentage checkable.
  const ranges = `Tile percentages compare these ${days} ${unit} (${trailingRange})`
    + ` with the ${days} ${unit} before them (${priorRange}).`
  // Only an EXPLICIT split-window earns the explanation. Absent basis is a
  // server older than the field: it did not say the window was split, so
  // neither do we — the ranges above already say everything it sent.
  if (basis !== 'split-window') return ranges
  // Either the selection has no lower bound (all history) or the period before
  // it was never synced, and unsynced days counted as zero would manufacture
  // growth. Both come out as one honest statement.
  return `${ranges} That is the trailing half of the selected window against its own`
    + ' earlier half: there is no equal-length period before the window with synced data'
    + ' to compare it against.'
}

/**
 * A sitemap URL as a list reads it: just the path when it sits on the
 * property's own site, otherwise the host and path without the scheme (a
 * domain property can hold sitemaps on several hosts). The full URL stays in
 * the row's title.
 */
export function sitemapPathLabel(url: string, propertyId: string | null | undefined): string {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return url
  }
  const path = `${parsed.pathname}${parsed.search}`
  if (propertyId?.startsWith('sc-domain:')) {
    if (parsed.hostname === propertyId.slice('sc-domain:'.length)) return path
  } else if (propertyId && url.startsWith(propertyId.replace(/\/?$/, '/'))) {
    return `/${url.slice(propertyId.replace(/\/?$/, '/').length)}`
  }
  return `${parsed.host}${path}`
}


type GscSectionProps = { projectName: string; refreshNonce: number }

export function GscSection(props: GscSectionProps) {
  const [revision, setRevision] = useState(0)
  // A site change swaps the stored evidence on the server. Remount the local
  // snapshots too, so late reads from the old property cannot repopulate them.
  return <GscWorkspace key={JSON.stringify([props.projectName, revision])} {...props}
    onSiteChange={() => setRevision(value => value + 1)} />
}

function GscWorkspace({ projectName, refreshNonce, onSiteChange }: GscSectionProps & { onSiteChange: () => void }) {
  const queryClient = useQueryClient()
  const { isAdmin } = useAccount()
  const publicDemo = isPublicDemo()
  const sectionLoadRevision = useRef(0)
  const [googleApp, setGoogleApp] = useState<GoogleApp | null>(null)
  const googleConfigured = googleApp !== null
  const [connections, setConnections] = useState<ApiGoogleConnection[]>([])
  const [properties, setProperties] = useState<ApiGoogleProperty[]>([])
  const [performance, setPerformance] = useState<ApiGscPerformanceRow[]>([])
  const [performanceDaily, setPerformanceDaily] = useState<GscPerformanceDailyDto | null>(null)
  const [inspections, setInspections] = useState<ApiGscInspection[]>([])
  const [deindexed, setDeindexed] = useState<ApiGscDeindexedRow[]>([])
  const [inspectionResult, setInspectionResult] = useState<ApiGscInspection | null>(null)
  const [selectedProperty, setSelectedProperty] = useState('')
  const [inspectionUrl, setInspectionUrl] = useState('')
  const [syncDays, setSyncDays] = useState('')
  const [fullSync, setFullSync] = useState(false)
  const [gscWindow, setGscWindow] = useState<MetricsWindow>('30d')
  // The custom Start/End range the chart's daily read last used, or null for the window.
  const [chartRange, setChartRange] = useState<{ startDate?: string; endDate?: string } | null>(null)
  // Indexed pages over the same period as the chart, from the stored coverage
  // trend. A failed read leaves the performance figures standing without them,
  // and a window change keeps the old figures until the new ones arrive.
  const coverageTrend = useQuery({
    ...getApiV1ProjectsByNameTrendsOptions({
      client: heyClient,
      path: { name: projectName },
      query: chartRange ? { surface: 'index-coverage', ...chartRange } : { surface: 'index-coverage', window: gscWindow },
    }),
    staleTime: GSC_STALE_MS,
    placeholderData: keepPreviousData,
  })
  // Clicks + impressions selected by default, matching Search Console.
  const [chartMetrics, setChartMetrics] = useState<GscChartKey[]>(['clicks', 'impressions'])
  const [showTrend, setShowTrend] = useState(true)
  // The day the table is drilled into, or null for the whole window. Bumping
  // the nonce is what re-runs the fetch, so re-clicking the same day still
  // reloads and the effect never reads a stale filter value.
  const [drillDay, setDrillDay] = useState<string | null>(null)
  const [drillNonce, setDrillNonce] = useState(0)
  const [performanceFilters, setPerformanceFilters] = useState({
    startDate: '',
    endDate: '',
    query: '',
    page: '',
  })
  const [performanceOffset, setPerformanceOffset] = useState(0)
  const [performanceHasMore, setPerformanceHasMore] = useState(false)
  const [performanceTotalLoaded, setPerformanceTotalLoaded] = useState(0)
  // Mode the *currently displayed* rows were fetched in. Decoupled from the
  // live filter inputs so the footer stays consistent with the table until
  // the user clicks Apply filters.
  const [performanceDisplayedExpanded, setPerformanceDisplayedExpanded] = useState(false)
  const [inspectionFilterUrl, setInspectionFilterUrl] = useState('')
  const [loading, setLoading] = useState(true)
  const [connecting, setConnecting] = useState(false)
  const [propertiesLoading, setPropertiesLoading] = useState(false)
  const [savingProperty, setSavingProperty] = useState(false)
  const [loadingPerformance, setLoadingPerformance] = useState(false)
  const [loadingInspections, setLoadingInspections] = useState(false)
  const [inspecting, setInspecting] = useState(false)
  const [coverage, setCoverage] = useState<ApiGscCoverageSummary | null>(null)
  const [loadingCoverage, setLoadingCoverage] = useState(false)
  const [sitemapSubmissionProgress, setSitemapSubmissionProgress] = useState<{ completed: number; total: number } | null>(null)
  const [savingSitemap, setSavingSitemap] = useState(false)
  const [submittingSitemaps, setSubmittingSitemaps] = useState(false)
  const [setupExpanded, setSetupExpanded] = useState(false)
  const [coverageHistoryExpanded, setCoverageHistoryExpanded] = useState(false)
  const [coverageTab, setCoverageTab] = useState<'indexed' | 'notIndexed' | 'deindexed'>('indexed')
  const coverageTabsId = useId()
  const [perfSort, setPerfSort] = useState<{ key: SearchMetric; dir: 'asc' | 'desc' } | null>(null)

  // Expanded mode: when any filter or sort is active, fetch up to EXPANDED_PERFORMANCE_LIMIT
  // rows so client-side sort/filter operates over the full matching set instead of one page.
  const isPerformanceExpanded = Boolean(
    performanceFilters.query.trim() ||
      performanceFilters.page.trim() ||
      perfSort,
  )
  const hasPerfSort = perfSort !== null

  const sortedPerformance = useMemo(() => {
    if (!perfSort) return performance
    const { key, dir } = perfSort
    return [...performance].sort((a, b) => {
      const av = key === SearchMetric.CTR ? (Number.isFinite(a.ctr) ? a.ctr : 0) : a[key]
      const bv = key === SearchMetric.CTR ? (Number.isFinite(b.ctr) ? b.ctr : 0) : b[key]
      return dir === 'asc' ? av - bv : bv - av
    })
  }, [performance, perfSort])
  const performanceTable = useClientTable({
    rows: sortedPerformance,
    pageSize: DEFAULT_TABLE_PAGE_SIZE,
  })
  const displayedPerformanceRows = performanceDisplayedExpanded ? performanceTable.rows : sortedPerformance
  const [_coverageHistory, setCoverageHistory] = useState<Array<{ date: string; indexed: number; notIndexed: number; reasonBreakdown: Record<string, number> }>>([])
  const [selectedReason, setSelectedReason] = useState<string | null>(null)
  const [coveragePage, setCoveragePage] = useState<number>(1)
  const coverageHistoryDelta = useMemo(() => {
    if (_coverageHistory.length < 2) return null
    const current = _coverageHistory[_coverageHistory.length - 1]!
    const previous = _coverageHistory[_coverageHistory.length - 2]!
    return { indexed: current.indexed - previous.indexed, notIndexed: current.notIndexed - previous.notIndexed }
  }, [_coverageHistory])

  // Reset to page 1 whenever the active URL list changes (tab switch, drill-down
  // enter/exit, or a fresh coverage sync), so the user doesn't land on a stale
  // (now empty) page after the underlying slice shrinks or shifts.
  useEffect(() => {
    setCoveragePage(1)
  }, [coverage, coverageTab, selectedReason])

  const activeReasonGroup = useMemo(
    () => (selectedReason ? (coverage?.reasonGroups ?? []).find((g) => g.reason === selectedReason) : undefined),
    [coverage, selectedReason],
  )

  // The active paginated URL list — the one being displayed as a URL table.
  // The reason-groups summary view (a small roll-up by reason) is intentionally
  // not paginated; it's a category index, not a URL list.
  const coverageList = useMemo<readonly unknown[]>(() => {
    if (!coverage) return []
    if (coverageTab === 'indexed') return coverage.indexed
    if (coverageTab === 'deindexed') return coverage.deindexed
    if (coverageTab === 'notIndexed') {
      if (selectedReason) return activeReasonGroup?.urls ?? []
      if ((coverage.reasonGroups ?? []).length === 0) return coverage.notIndexed
      return []
    }
    return []
  }, [coverage, coverageTab, selectedReason, activeReasonGroup])

  const coverageTotalPages = Math.max(1, Math.ceil(coverageList.length / COVERAGE_PAGE_SIZE))
  const coverageCurrentPage = Math.min(Math.max(1, coveragePage), coverageTotalPages)
  const coveragePageStart = (coverageCurrentPage - 1) * COVERAGE_PAGE_SIZE

  const pagedIndexed = useMemo(
    () => coverage?.indexed.slice(coveragePageStart, coveragePageStart + COVERAGE_PAGE_SIZE) ?? [],
    [coverage, coveragePageStart],
  )
  const pagedNotIndexedFlat = useMemo(
    () => coverage?.notIndexed.slice(coveragePageStart, coveragePageStart + COVERAGE_PAGE_SIZE) ?? [],
    [coverage, coveragePageStart],
  )
  const pagedDeindexed = useMemo(
    () => coverage?.deindexed.slice(coveragePageStart, coveragePageStart + COVERAGE_PAGE_SIZE) ?? [],
    [coverage, coveragePageStart],
  )
  const pagedReasonUrls = useMemo(
    () => (activeReasonGroup?.urls ?? []).slice(coveragePageStart, coveragePageStart + COVERAGE_PAGE_SIZE),
    [activeReasonGroup, coveragePageStart],
  )
  const [requestingIndexing, setRequestingIndexing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // First-class remediation for the self-hosted "I used my own OAuth client but
  // never enabled the Search Console API" 403 — rendered as a one-click banner
  // instead of a raw error string. Mutually exclusive with `error`.
  const [actionNeeded, setActionNeeded] = useState<GscActionNeeded | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [savedSyncError, setSavedSyncError] = useState<string | null>(null)

  // Classify a thrown GSC error: a recognized "Action needed" remediation
  // (enable-API) renders as the amber banner; everything else is a plain inline
  // error. Reading `details` works whether the throw was an ApiError (api.ts
  // wrappers) or the raw envelope the generated SDK throws via fetchQuery.
  function reportGscError(err: unknown, fallback: string) {
    const info = extractApiErrorInfo(err)
    const action = gscActionNeededFromError(info)
    if (action) {
      setActionNeeded(action)
      setError(null)
    } else {
      setActionNeeded(null)
      setError(info.message || fallback)
    }
  }

  const gscConn = connections.find((c) => c.connectionType === 'gsc')
  const builtInSignIn = gscConn?.googleApp === GoogleApps.canonry
  const canUseLiveReport = Boolean(gscConn && !isEmbed() && (publicDemo || isAdmin))
  const canSaveProperty = !propertiesLoading && !savingProperty && Boolean(selectedProperty)
    && properties.some(site => site.siteUrl === selectedProperty)
  const canSubmitSitemaps = (gscConn?.scopes ?? []).includes('https://www.googleapis.com/auth/webmasters')
  // Google's stored list (read by every Google sync); null until the first read.
  const sitemapCoverage = useQuery({
    ...getApiV1ProjectsByNameSitemapsOptions({ client: heyClient, path: { name: projectName } }),
    staleTime: GSC_STALE_MS,
    enabled: Boolean(gscConn?.propertyId) && !publicDemo,
  })
  const storedSitemaps = sitemapCoverage.data?.google?.sitemaps ?? []
  const topLevelSitemaps = storedSitemaps.filter((sitemap) => sitemap.parentUrl === null)
  // Resubmitting an index rereads every file it lists, so the indexes go first.
  const storedIndexUrls = topLevelSitemaps.filter((sitemap) => sitemap.isIndex).map((sitemap) => sitemap.url)
  const primarySitemapSubmissionUrls = storedIndexUrls.length > 0 ? storedIndexUrls : topLevelSitemaps.map((sitemap) => sitemap.url)
  const preferredIndexCount = storedIndexUrls.length
  const primarySitemapSubmissionLabel = preferredIndexCount === 1
    ? 'Resubmit sitemap index'
    : preferredIndexCount > 1
      ? 'Resubmit sitemap indexes'
      : 'Resubmit all sitemaps'
  const hasHistoricalData = performance.length > 0 || inspections.length > 0 || deindexed.length > 0
  const triggerGscSyncMutation = useTriggerGscSync()
  const triggerInspectSitemapMutation = useTriggerInspectSitemap()

  async function loadProperties(currentConn: ApiGoogleConnection | undefined, force = false) {
    if (publicDemo) {
      setProperties([])
      return
    }
    if (!currentConn) {
      setProperties([])
      setSelectedProperty('')
      return
    }

    setPropertiesLoading(true)
    try {
      const { sites } = await queryClient.fetchQuery({
        ...getApiV1ProjectsByNameGooglePropertiesOptions({ client: heyClient, path: { name: projectName } }),
        staleTime: force ? 0 : GSC_STALE_MS,
      })
      const websites = sites.filter(site => !isGscPlatformProperty(site.siteUrl))
      setProperties(websites)
      const selected = currentConn.propertyId
        ? websites.find(site => site.siteUrl === currentConn.propertyId)
        : websites[0]
      setSelectedProperty(selected?.siteUrl ?? '')
      setActionNeeded(null)
    } catch (err) {
      setProperties([])
      setSelectedProperty('')
      reportGscError(err, 'Failed to load Search Console properties')
    } finally {
      setPropertiesLoading(false)
    }
  }

  async function loadPerformanceRows(offsetOverride?: number) {
    setLoadingPerformance(true)
    const offset = offsetOverride ?? performanceOffset
    try {
      // Expanded mode (filter or sort active) fetches up to EXPANDED_PERFORMANCE_LIMIT
      // so client-side sort/filter sees the full matching set, not just one page.
      // Paged mode fetches pageSize+1 to detect "has more" without a COUNT query.
      // No sentinel row: `totalMatching` answers "is there more" exactly, so
      // fetching PAGE_SIZE + 1 and then rendering PAGE_SIZE made the last row
      // of an exactly-PAGE_SIZE+1 result set unreachable (fetched, counted
      // toward "no more pages", never displayed).
      const fetchLimit = isPerformanceExpanded ? EXPANDED_PERFORMANCE_LIMIT : DEFAULT_TABLE_PAGE_SIZE
      const fetchOffset = isPerformanceExpanded ? 0 : offset
      // URL-string query params per the spec — empty strings stripped so the
      // generated cache key only varies on values the server actually sees.
      const queryParams: Record<string, string> = {
        limit: String(fetchLimit),
      }
      if (performanceFilters.startDate) queryParams.startDate = performanceFilters.startDate
      if (performanceFilters.endDate) queryParams.endDate = performanceFilters.endDate
      if (performanceFilters.query) queryParams.query = performanceFilters.query
      if (performanceFilters.page) queryParams.page = performanceFilters.page
      if (fetchOffset > 0) queryParams.offset = String(fetchOffset)
      if (gscWindow && gscWindow !== 'all' && !performanceFilters.startDate) queryParams.window = gscWindow
      const data = await queryClient.fetchQuery({
        ...getApiV1ProjectsByNameGoogleGscPerformanceOptions({
          client: heyClient,
          path: { name: projectName },
          query: queryParams as never,
        }),
        staleTime: GSC_STALE_MS,
      })
      const rows = data.rows
      if (isPerformanceExpanded) {
        setPerformanceHasMore(false)
        setPerformance(rows)
        setPerformanceTotalLoaded(rows.length)
        setPerformanceDisplayedExpanded(true)
      } else {
        // `totalMatching` is the COUNT over the same WHERE, so "has more" no
        // longer depends on over-fetching a sentinel row.
        setPerformanceHasMore(fetchOffset + rows.length < data.totalMatching)
        setPerformance(rows)
        setPerformanceTotalLoaded(0)
        setPerformanceDisplayedExpanded(false)
      }
    } catch (err) {
      setPerformance([])
      setPerformanceHasMore(false)
      setPerformanceTotalLoaded(0)
      setError(err instanceof Error ? err.message : 'Failed to load GSC performance data')
    } finally {
      setLoadingPerformance(false)
    }
  }

  async function loadPerformanceDaily() {
    try {
      const queryParams: Record<string, string> = {}
      if (performanceFilters.startDate) queryParams.startDate = performanceFilters.startDate
      if (performanceFilters.endDate) queryParams.endDate = performanceFilters.endDate
      if (gscWindow && gscWindow !== 'all' && !performanceFilters.startDate) queryParams.window = gscWindow
      const data = await queryClient.fetchQuery({
        ...getApiV1ProjectsByNameGoogleGscPerformanceDailyOptions({
          client: heyClient,
          path: { name: projectName },
          query: queryParams as never,
        }),
        staleTime: GSC_STALE_MS,
      })
      setPerformanceDaily(data)
      // Indexed pages follow the chart's own period: a custom range when it used one.
      setChartRange(queryParams.startDate || queryParams.endDate
        ? { ...(queryParams.startDate ? { startDate: queryParams.startDate } : {}), ...(queryParams.endDate ? { endDate: queryParams.endDate } : {}) }
        : null)
    } catch {
      setPerformanceDaily(null)
    }
  }

  async function loadInspectionHistory(force = false) {
    setLoadingInspections(true)
    try {
      const filterUrl = inspectionFilterUrl.trim() || undefined
      const inspectionsQuery: Record<string, string> = { limit: '20' }
      if (filterUrl) inspectionsQuery.url = filterUrl
      const [history, deindexedRows] = await Promise.all([
        queryClient.fetchQuery({
          ...getApiV1ProjectsByNameGoogleGscInspectionsOptions({
            client: heyClient,
            path: { name: projectName },
            query: inspectionsQuery as never,
          }),
          staleTime: force ? 0 : GSC_STALE_MS,
        }),
        queryClient.fetchQuery({
          ...getApiV1ProjectsByNameGoogleGscDeindexedOptions({ client: heyClient, path: { name: projectName } }),
          staleTime: force ? 0 : GSC_STALE_MS,
        }),
      ])
      setInspections(history)
      setDeindexed(deindexedRows)
    } catch (err) {
      setInspections([])
      setDeindexed([])
      setError(err instanceof Error ? err.message : 'Failed to load GSC inspection history')
    } finally {
      setLoadingInspections(false)
    }
  }

  async function loadCoverage(force = false) {
    setLoadingCoverage(true)
    try {
      const [data, history] = await Promise.all([
        queryClient.fetchQuery({
          ...getApiV1ProjectsByNameGoogleGscCoverageOptions({ client: heyClient, path: { name: projectName } }),
          staleTime: force ? 0 : GSC_STALE_MS,
        }),
        queryClient.fetchQuery({
          ...getApiV1ProjectsByNameGoogleGscCoverageHistoryOptions({ client: heyClient, path: { name: projectName } }),
          staleTime: force ? 0 : GSC_STALE_MS,
        }).catch(() => []),
      ])
      setCoverage(data)
      setCoverageHistory(history)
    } catch (err) {
      setCoverage(null)
      setCoverageHistory([])
      setError(err instanceof Error ? err.message : 'Failed to load coverage data')
    } finally {
      setLoadingCoverage(false)
    }
  }

  async function handleRequestIndexing(urls: string[]) {
    setRequestingIndexing(true)
    setError(null)
    try {
      const result = await requestIndexing(projectName, { urls })
      const { succeeded, failed, total } = result.summary
      addToast({
        title: 'Indexing requested',
        detail: failed === 0
          ? `${succeeded} URL${succeeded !== 1 ? 's' : ''} submitted for indexing.`
          : `${succeeded}/${total} submitted successfully, ${failed} failed.`,
        tone: failed === 0 ? 'positive' : 'caution',
        dedupeKey: `gsc:indexing:${projectName}`,
        dedupeMode: 'replace',
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to request indexing')
    } finally {
      setRequestingIndexing(false)
    }
  }

  async function handleRequestIndexingAllUnindexed() {
    setRequestingIndexing(true)
    setError(null)
    try {
      const result = await requestIndexing(projectName, { urls: [], allUnindexed: true })
      const { succeeded, failed, total } = result.summary
      addToast({
        title: 'Indexing requested',
        detail: failed === 0
          ? `${succeeded} unindexed URL${succeeded !== 1 ? 's' : ''} submitted for indexing.`
          : `${succeeded}/${total} submitted successfully, ${failed} failed.`,
        tone: failed === 0 ? 'positive' : 'caution',
        dedupeKey: `gsc:indexing-all:${projectName}`,
        dedupeMode: 'replace',
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to request indexing')
    } finally {
      setRequestingIndexing(false)
    }
  }

  /** Submit to Google in batches; resolves with the sitemaps Google accepted, so a caller never marks a failure as sent. */
  async function handleSubmitSitemaps(sitemapUrls: string[]): Promise<string[]> {
    const acceptedUrls: string[] = []
    if (!canSubmitSitemaps || sitemapUrls.length === 0) return acceptedUrls
    const uniqueUrls = [...new Set(sitemapUrls)]
    setSubmittingSitemaps(true)
    setError(null)
    setSitemapSubmissionProgress({ completed: 0, total: uniqueUrls.length })
    let accepted = 0
    let failed = 0
    let attempted = 0
    let partialFailureMessage: string | null = null
    try {
      for (let start = 0; start < uniqueUrls.length; start += 50) {
        const batch = uniqueUrls.slice(start, start + 50)
        try {
          const result = await submitGscSitemaps(projectName, batch)
          acceptedUrls.push(...result.results.filter((entry) => entry.status === 'accepted').map((entry) => entry.sitemapUrl))
          accepted += result.summary.accepted
          failed += result.summary.failed
          attempted += batch.length
          setSitemapSubmissionProgress({ completed: attempted, total: uniqueUrls.length })
        } catch (err) {
          attempted += batch.length
          const unconfirmed = batch.length
          const remaining = uniqueUrls.length - attempted
          const reason = err instanceof Error ? err.message : 'The batch request failed'
          const detail = `${accepted} accepted, ${failed} failed, ${unconfirmed} unconfirmed, ${remaining} not attempted. Google may still process accepted sitemaps; indexing is not guaranteed.`
          partialFailureMessage = `Sitemap submission stopped after a batch request failed. ${detail} ${reason}`
          setError(partialFailureMessage)
          addToast({
            title: 'Sitemap resubmission partially completed',
            detail,
            tone: 'caution',
            dedupeKey: `gsc:sitemap-submit:${projectName}`,
            dedupeMode: 'replace',
          })
          return acceptedUrls
        }
      }
      const total = uniqueUrls.length
      addToast({
        title: failed === 0 ? 'Sitemap submitted to Google' : 'Some sitemap submissions need attention',
        detail: failed === 0
          ? 'Google accepted the sitemap submission/refetch request; indexing is not guaranteed.'
          : `Google accepted ${accepted}/${total} sitemap submissions; ${failed} failed. Indexing is not guaranteed.`,
        tone: failed === 0 ? 'positive' : 'caution',
        dedupeKey: `gsc:sitemap-submit:${projectName}`,
        dedupeMode: 'replace',
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit sitemap to Google')
    } finally {
      setSubmittingSitemaps(false)
      setSitemapSubmissionProgress(null)
      if (partialFailureMessage) setError(partialFailureMessage)
    }
    return acceptedUrls
  }

  /** Every file Google reads: each file on its own, and an index with no stored files as itself. */
  async function handleResubmitAllFiles() {
    const files = storedSitemaps.filter((sitemap) => !sitemap.isIndex).map((sitemap) => sitemap.url)
    const emptyIndexes = storedIndexUrls.filter((index) => !storedSitemaps.some((sitemap) => sitemap.parentUrl === index))
    await handleSubmitSitemaps([...files, ...emptyIndexes])
  }

  async function handleSetDefaultSitemap(sitemapUrl: string) {
    setSavingSitemap(true)
    setError(null)
    try {
      await saveSitemapUrl(projectName, 'gsc', sitemapUrl)
      await invalidateProjectQueryDomain(queryClient, 'google')
      setConnections((prev) => prev.map((connection) => (
        connection.connectionType === 'gsc' ? { ...connection, sitemapUrl } : connection
      )))
      addToast({ title: 'Default sitemap updated', detail: sitemapUrl, tone: 'positive', dedupeKey: `gsc:sitemap-default:${projectName}`, dedupeMode: 'replace' })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to set the default sitemap')
    } finally {
      setSavingSitemap(false)
    }
  }

  async function handleInspectSitemap(sitemapUrl?: string) {
    try {
      await triggerInspectSitemapMutation.mutateAsync({
        projectName,
        projectLabel: projectName,
        opts: sitemapUrl ? { sitemapUrl } : undefined,
      })
    } catch {
      // Mutation hook presents failures and keeps the current table available.
    }
  }

  async function loadSavedSyncStatus(revision: number) {
    try {
      const runs = await queryClient.fetchQuery({
        ...getApiV1ProjectsByNameRunsOptions({ client: heyClient, path: { name: projectName }, query: { kind: RunKinds['gsc-sync'], limit: 1 } }),
        staleTime: GSC_STALE_MS,
      })
      if (revision !== sectionLoadRevision.current) return
      const latest = runs[0]
      setSavedSyncError(latest?.status === RunStatuses.failed && latest.error
        ? `Last saved Search Console sync failed: ${formatRunErrorOneLine(latest.error)}`
        : null)
    } catch {
      if (revision === sectionLoadRevision.current) setSavedSyncError('Saved Search Console sync status is unavailable.')
    }
  }

  async function loadSection(refreshConnection = false) {
    const revision = ++sectionLoadRevision.current
    setError(null)
    try {
      const [settings, conns] = await Promise.all([
        publicDemo || !isAdmin ? Promise.resolve(null) : fetchSettings().catch(() => null),
        queryClient.fetchQuery({
          ...getApiV1ProjectsByNameGoogleConnectionsOptions({ client: heyClient, path: { name: projectName } }),
          staleTime: refreshConnection ? 0 : GSC_STALE_MS,
        }).catch((error: unknown) => {
          const { code } = extractApiErrorInfo(error)
          // A failed background read cannot establish that the grant changed.
          const accessLost = code === 'AUTH_REQUIRED' || code === 'AUTH_INVALID' || code === 'FORBIDDEN' || code === 'NOT_FOUND'
          if (refreshConnection && !accessLost) return undefined
          return []
        }),
      ])
      // Settings can settle after a newer read has already replaced the grant.
      if (revision !== sectionLoadRevision.current) return
      setGoogleApp(googleSignInApp(settings?.google, 'gsc'))
      const currentConn = (conns ?? connections).find((c) => c.connectionType === 'gsc')
      if (conns) {
        setConnections(conns)
        setSelectedProperty(currentConn?.propertyId ?? '')
        if (!currentConn) setSavedSyncError(null)
      }
      await Promise.all([
        !publicDemo && currentConn && !currentConn.propertyId ? loadProperties(currentConn) : Promise.resolve(),
        !publicDemo && currentConn ? loadSavedSyncStatus(revision) : Promise.resolve(),
        loadPerformanceRows(),
        loadPerformanceDaily(),
        loadInspectionHistory(),
        loadCoverage(),
      ])
    } finally {
      if (revision === sectionLoadRevision.current) setLoading(false)
    }
  }

  useEffect(() => {
    setProperties([])
    setSetupExpanded(false)
    setSavedSyncError(null)
    setActionNeeded(null)
    setNotice(null)
  }, [projectName])

  // Reloads on mount, on project switch, and when a project-level "Refresh search data"
  // bumps refreshNonce (after it syncs Google data and invalidates the cache).
  // The coverage query loads itself on mount and on a project switch, so only
  // a refresh asks it again.
  const coverageRefreshNonce = useRef(refreshNonce)
  useEffect(() => {
    const refreshing = coverageRefreshNonce.current !== refreshNonce
    void loadSection(refreshing)
    if (refreshing) {
      coverageRefreshNonce.current = refreshNonce
      void coverageTrend.refetch()
    }
    return () => { sectionLoadRevision.current += 1 }
  }, [projectName, refreshNonce, isAdmin])

  useEffect(() => {
    setPerformanceOffset(0)
    // Clear the drill's DATE FILTERS too, not just the highlight. Dropping only
    // `drillDay` left the request pinned to that one date while the header said
    // 30d, so the table showed a single day under a month's label.
    setDrillDay(null)
    setPerformanceFilters((prev) => (
      prev.startDate || prev.endDate ? { ...prev, startDate: '', endDate: '' } : prev
    ))
    setDrillNonce((n) => n + 1)
    void loadPerformanceDaily()
  }, [gscWindow])

  // Drill into (or out of) a single day. Only the table reloads — the chart
  // keeps the whole window so the selected day stays in context.
  const drillMountRef = useRef(false)
  useEffect(() => {
    if (!drillMountRef.current) {
      drillMountRef.current = true
      return
    }
    setPerformanceOffset(0)
    performanceTable.setPage(1)
    void loadPerformanceRows(0)
  }, [drillNonce])

  function selectDay(date: string) {
    const next = drillDay === date ? null : date
    setDrillDay(next)
    setPerformanceFilters((prev) => ({
      ...prev,
      startDate: next ?? '',
      endDate: next ?? '',
    }))
    setDrillNonce((n) => n + 1)
  }

  // Refetch when sort toggles between "off" and "on" so the fetched row set
  // matches the mode (paged vs expanded). Direction flips within "on" don't
  // refetch — client-side sort handles those over the already-fetched 500.
  const perfSortMountRef = useRef(false)
  useEffect(() => {
    if (!perfSortMountRef.current) {
      perfSortMountRef.current = true
      return
    }
    setPerformanceOffset(0)
    void loadPerformanceRows(0)
  }, [hasPerfSort])

  async function handleConnect() {
    if (!googleConfigured) {
      setError('Google OAuth app credentials are not configured yet. Set them on the Settings page first.')
      return
    }

    setConnecting(true)
    setError(null)
    setNotice(null)
    try {
      const opened = await startGoogleOAuthPopup(projectName, 'gsc', (completed) => {
        void (async () => {
          setNotice(completed ? 'Google connected. Refreshing access…' : 'Refreshing Google connection…')
          try {
            await invalidateProjectQueryDomain(queryClient, 'google')
            await loadSection()
          } finally {
            setNotice(null)
          }
        })()
      })
      if (opened === 'popup') setNotice('Finish the Google consent flow in the popup. This page will refresh automatically.')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start OAuth flow')
    } finally {
      setConnecting(false)
    }
  }

  function resetSite() {
    sectionLoadRevision.current += 1
    // Clear stored data for every project sharing this domain. Reset active
    // reads too, so a sitemap refetch cannot display its old rows for the new site.
    const projects = queryClient.getQueryData(getApiV1ProjectsOptions({ client: heyClient }).queryKey)
    void queryClient.resetQueries({ predicate: query => {
      const key = query.queryKey[0] as { _id?: string; path?: { name?: string }; query?: { surface?: string } } | undefined
      const name = key?.path?.name
      const id = key?._id
      if (!name || !id) return false
      if (!(id.startsWith(PROJECT_QUERY_DOMAINS.gsc) || id === `${PROJECT_QUERY_DOMAINS.google}Connections`
        || id === `${PROJECT_QUERY_DOMAINS.google}Properties` || id === PROJECT_QUERY_DOMAINS.sitemaps
        || (id === PROJECT_QUERY_DOMAINS.trends && key.query?.surface === 'index-coverage'))) return false
      if (name === projectName) return true
      const cached = queryClient.getQueryData(getApiV1ProjectsByNameGoogleConnectionsOptions({ client: heyClient, path: { name } }).queryKey)
      const domain = cached?.[0]?.domain ?? projects?.find(project => project.name === name || project.id === name)?.canonicalDomain
      // On a first visit both the connection and performance can still be pending.
      return domain === undefined || domain === gscConn?.domain
    } })
    onSiteChange()
  }

  async function handleDisconnect() {
    setError(null)
    setNotice(null)
    try {
      await googleDisconnect(projectName, 'gsc')
      resetSite()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to disconnect')
    }
  }

  async function handleSaveProperty() {
    if (!canSaveProperty) return
    setSavingProperty(true)
    setError(null)
    try {
      await saveGoogleProperty(projectName, 'gsc', selectedProperty)
      resetSite()
      addToast({
        title: 'GSC property updated',
        detail: `${projectName} is now linked to ${selectedProperty}.`,
        tone: 'positive',
        dedupeKey: `gsc:property:${projectName}`,
        dedupeMode: 'drop',
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save GSC property')
    } finally {
      setSavingProperty(false)
    }
  }

  async function handleSync() {
    setError(null)
    setNotice(null)
    try {
      await triggerGscSyncMutation.mutateAsync({
        projectName,
        projectLabel: projectName,
        opts: {
          days: parseInt(syncDays, 10) || undefined,
          full: fullSync || undefined,
        },
      })
      await invalidateProjectQueryDomain(queryClient, 'gsc')
    } catch {
      // Mutation hook handles the toast-only failure path for queued syncs.
    }
  }

  async function handleInspect() {
    if (!inspectionUrl.trim()) return
    setInspecting(true)
    setError(null)
    setNotice(null)
    try {
      const result = await inspectGscUrl(projectName, inspectionUrl.trim())
      await invalidateProjectQueryDomain(queryClient, 'gsc')
      setInspectionResult(result)
      setInspectionUrl('')
      await loadInspectionHistory()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to inspect URL')
    } finally {
      setInspecting(false)
    }
  }

  return (
    <section className="page-section">
      <div className="section-head section-head-inline">
        <div>
          <h2>Google Search Console</h2>
        </div>
      </div>

      {savedSyncError && <p role="status" className="mb-3 text-copy-14 text-caution">{savedSyncError}</p>}

      {actionNeeded && (
        <div className="mb-3 rounded-md border border-caution-800/40 bg-caution-950/20 px-3 py-2.5 text-label-14 text-caution-200">
          <div className="flex items-start justify-between gap-2">
            <div>
              <p className="text-copy-14-strong text-caution-100">{actionNeeded.title}</p>
              <p className="mt-0.5 text-caution-200/90">{actionNeeded.message}</p>
              {(safeExternalUrl(actionNeeded.enableUrl) || safeExternalUrl(actionNeeded.indexingApiUrl)) && (
                <div className="mt-2 flex flex-wrap gap-3">
                  {safeExternalUrl(actionNeeded.enableUrl) && (
                    <a
                      href={safeExternalUrl(actionNeeded.enableUrl)!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-label-14-strong text-caution-100 underline decoration-caution-500/50 underline-offset-2 hover:text-caution-50"
                    >
                      {'Enable Search Console API ↗'}
                    </a>
                  )}
                  {safeExternalUrl(actionNeeded.indexingApiUrl) && (
                    <a
                      href={safeExternalUrl(actionNeeded.indexingApiUrl)!}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-label-14-strong text-caution-100 underline decoration-caution-500/50 underline-offset-2 hover:text-caution-50"
                    >
                      {'Enable Indexing API ↗'}
                    </a>
                  )}
                </div>
              )}
            </div>
            <button type="button" className="text-caution-400 hover:text-caution-200" onClick={() => setActionNeeded(null)}>×</button>
          </div>
        </div>
      )}
      {error && (
        <div className="mb-3 rounded-md border border-negative-800/40 bg-negative-950/20 px-3 py-2 text-label-14 text-negative">
          {error}
          <button type="button" className="ml-2 text-negative-400 hover:text-negative-200" onClick={() => setError(null)}>×</button>
        </div>
      )}
      {notice && (
        <div className="mb-3 rounded-md border border-positive-800/40 bg-positive-950/20 px-3 py-2 text-label-14 text-positive">
          {notice}
          <button type="button" className="ml-2 text-positive-400 hover:text-positive-200" onClick={() => setNotice(null)}>×</button>
        </div>
      )}

      {loading ? (
        <p className="text-copy-14 text-muted">{'Loading\u2026'}</p>
      ) : (
        <div className="space-y-3">
          {gscConn ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-label-12 text-muted">
              <span className="flex items-center gap-1.5">
                <span className="h-1.5 w-1.5 rounded-full bg-positive-500" />
                <span className="text-neutral">Authorized</span>
              </span>
              <span className="text-mono-700">·</span>
              <code className="text-secondary">{gscConn.domain}</code>
              <span className="text-mono-700">·</span>
              {/*
                * Freshness must describe the DATA, not the credential.
                *
                * This read `gscConn.updatedAt`, which is when the OAuth
                * connection row was last written — i.e. when the access token
                * was last refreshed. A sync that inspected every URL left it
                * untouched (the token was still valid), while an idle hour that
                * happened to rotate the token moved it. A user pressed refresh,
                * watched the sync succeed, and saw "Last updated" stay pinned to
                * the token's rotation time.
                *
                * `lastInspectedAt` is the newest `inspectedAt` across stored
                * inspections — the moment a URL was genuinely last measured.
                */}
              <span>
                Coverage measured{' '}
                {coverage?.lastInspectedAt ? formatTimestamp(coverage.lastInspectedAt) : 'never'}
              </span>
              {!publicDemo && <button
                type="button"
                className="ml-auto text-muted transition-colors hover:text-negative-400"
                onClick={asyncHandler(handleDisconnect)}
              >
                Disconnect
              </button>}
            </div>
          ) : !isAdmin ? (
            <Card className="surface-card"><p className="text-copy-14 text-secondary">{GSC_MANAGED_EMPTY_COPY}</p></Card>
          ) : (
            <Card className="surface-card">
              <div className="section-head section-head-inline">
                <div>
                  <h3>Domain authorization</h3>
                </div>
                <ToneBadge tone={googleConfigured ? 'caution' : 'negative'}>
                  {googleConfigured ? 'Ready to connect' : 'App credentials missing'}
                </ToneBadge>
              </div>
              <div className="mt-3">
                <p className="text-copy-14 text-neutral">
                  {googleConfigured
                    ? 'Sign in with a Google account that already has access to your Search Console property. Disconnecting keeps its saved history.'
                    : 'Set Google OAuth client credentials first. Once configured, you can generate a consent link for this project domain.'}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {googleConfigured ? (
                    <Button type="button" variant="secondary" disabled={connecting} onClick={asyncHandler(handleConnect)}>
                      <GoogleMark />
                      {connecting ? 'Opening\u2026' : 'Sign in with Google'}
                    </Button>
                  ) : (
                    <Button type="button" variant="outline" size="sm" asChild>
                      <Link to="/settings" hash="google-app">Open Settings</Link>
                    </Button>
                  )}
                  {googleApp === GoogleApps.canonry && (
                    <p className="text-copy-13 text-secondary">
                      Read-only, with no Google Cloud project. <a href="https://canonry.ai/privacy" className="text-link hover:underline" target="_blank" rel="noreferrer">Privacy</a>. To submit sitemaps or request indexing, <Link to="/settings" hash="google-app" className="text-link hover:underline">use your own Google app</Link>.
                    </p>
                  )}
                  {!googleConfigured && (
                    <p className="text-copy-13 text-muted">The same Google OAuth app credentials are shared across all projects.</p>
                  )}
                </div>
              </div>
            </Card>
          )}

          {/* ── DATA SECTIONS (shown first for connected projects) ── */}

          {(gscConn || hasHistoricalData) && (
           <GscLiveReport
             key={JSON.stringify([projectName, canUseLiveReport, gscConn?.id, gscConn?.propertyId, gscConn?.grantId, gscConn?.createdAt])}
             enabled={canUseLiveReport}
             projectName={projectName}
             website={gscConn?.propertyId && !isGscPlatformProperty(gscConn.propertyId) ? gscConn.propertyId : undefined}
           >
            <div className="space-y-3">
              {/* Performance summary + charts */}
              <Card className="surface-card">
                <div className="section-head section-head-inline flex-wrap">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <h3>Search performance</h3>
                      <InfoTooltip text={`${gscComparisonBasisText(performanceDaily?.periodComparison)} The optional trend line shows the fitted direction. Click any day to filter the table below to that date. Query and page filters match case-insensitive substrings and run on Apply filters. Filtering and sorting examine up to ${EXPANDED_PERFORMANCE_LIMIT.toLocaleString()} matching rows while the table shows ${DEFAULT_TABLE_PAGE_SIZE} per page.`} />
                    </div>
                    {/* The window ends where Google's data ends, not today.
                        Naming the real range is what stops a lagging tail
                        reading as a drop, and lets this be compared against
                        the Search Console UI, which anchors the same way. */}
                    {/* Optional at RUNTIME even though the DTO requires it: a
                        cached response from a server older than this field
                        must degrade to no label, never take the section down. */}
                    {performanceDaily?.window?.startDate && performanceDaily.window.endDate && (
                      <p className="text-copy-13 text-muted">
                        {performanceDaily.window.startDate} to {performanceDaily.window.endDate}
                        {/* "data through X", never "Google is N days behind":
                            a zero-traffic day returns no row, so a quiet tail
                            is indistinguishable from an unpublished one. */}
                        {(performanceDaily.window.daysSinceLatestData ?? 0) > 0
                          && ` · latest data ${performanceDaily.window.daysSinceLatestData} day${performanceDaily.window.daysSinceLatestData === 1 ? '' : 's'} ago`}
                      </p>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <MetricsWindowPicker
                      windows={GSC_WINDOWS}
                      value={gscWindow}
                      onChange={(next) => {
                        setGscWindow(next)
                        setPerformanceOffset(0)
                        performanceTable.setPage(1)
                      }}
                      label="Search Console time period"
                      formatOption={(w) => (w === 'all' ? 'All' : w)}
                    />
                    <Button type="button" variant="outline" size="sm" disabled={loadingPerformance} onClick={() => { setPerformanceOffset(0); performanceTable.setPage(1); void loadPerformanceRows(0); void loadPerformanceDaily() }}>
                      {loadingPerformance ? 'Loading\u2026' : 'Apply filters'}
                    </Button>
                  </div>
                </div>

                {/* Search performance: the figures are the trend card's toggles, as in
                    Search Console, and the chart gives each metric its own axis, driven
                    by the daily aggregate endpoint so it reflects the whole window, not
                    the current page. The dashed fits come from the API. */}
                {performanceDaily && performanceDaily.daily.length > 0 && (() => {
                  // `trends`, `window` and `periodComparison` are optional at RUNTIME: a
                  // server older than the field omits it, and the card must degrade to
                  // plain lines and a stated absence rather than crash.
                  const { totals, daily, trends, periodComparison } = performanceDaily
                  // `undefined` when the server predates the field; a missing metric is
                  // the same "not measured" as an explicit null, and must never reach a
                  // formatter.
                  const totalFor = (key: GscChartMetric): number | null => totals[key] ?? null
                  const indexed = INDEXED_METRICS.flatMap((metric) => {
                    const group = coverageTrend.data?.groups.find((g) => g.key === metric.engine)
                    const figure = group?.figures.find((f) => f.key === 'indexed')
                    return group && figure ? [{ ...metric, label: group.label, figure }] : []
                  })

                  // Plot one row per CALENDAR DAY, not per returned row, from the first
                  // day with data. `daily` holds only dates that produced data, but the
                  // server fits over the calendar, so its `startIndex`/`endIndex` line up
                  // only with a calendar-dense series that starts where `daily` starts.
                  // It is also the honest x-axis: a six-day quiet stretch should look
                  // like six days. Indexed pages can run past Google's latest data; the
                  // range extends forward only, so every fit index stays put.
                  const byDate = new Map(daily.map((d) => [d.date, d]))
                  const coverageByDate = new Map(indexed.map((metric) => [metric.key, new Map(metric.figure.series.map((point) => [point.date, point.value]))]))
                  const lastPerformance = daily[daily.length - 1]!.date
                  const lastIndexed = indexed
                    .filter((metric) => chartMetrics.includes(metric.key))
                    .map((metric) => metric.figure.series.at(-1)?.date)
                    .filter((date): date is string => Boolean(date))
                    .sort()
                    .at(-1)
                  const endDate = lastIndexed && lastIndexed > lastPerformance ? lastIndexed : lastPerformance
                  const chartRows = calendarDateRange(daily[0]!.date, endDate).map((date) => {
                    const row: Record<string, unknown> = { ...(byDate.get(date) ?? { date }) }
                    for (const metric of indexed) row[metric.key] = coverageByDate.get(metric.key)?.get(date) ?? null
                    return row
                  })
                  const series: TrendChartSeries[] = [
                    ...GSC_CHART_METRICS.filter((m) => chartMetrics.includes(m.key)).map((m) => ({
                      dataKey: m.key,
                      label: m.label,
                      color: m.color,
                      axisId: m.key,
                      inverted: m.inverted,
                      formatValue: m.format,
                      trend: showTrend ? trends?.[m.key] ?? null : null,
                    })),
                    ...indexed.filter((metric) => chartMetrics.includes(metric.key)).map((metric) => ({
                      dataKey: metric.key,
                      label: `${metric.label} indexed pages`,
                      color: metric.color,
                      axisId: metric.key,
                      formatValue: (v: number) => v.toLocaleString(),
                      connectNulls: true,
                    })),
                  ]
                  const performanceGroup: TrendCardGroup = {
                    key: 'performance',
                    label: 'Google search',
                    basis: periodComparison?.comparable ? `vs prior ${periodComparison.days} ${periodComparison.days === 1 ? 'day' : 'days'}` : undefined,
                    figures: GSC_CHART_METRICS.map((m): TrendCardFigure => {
                      const value = totalFor(m.key)
                      return {
                        key: m.key,
                        label: m.label,
                        color: m.color,
                        value: value === null ? '\u2014' : m.format(value),
                        change: gscTrendChange(periodComparison, m.key, m.inverted),
                        // An unmeasured metric is shown as absent and cannot be charted:
                        // never as 0, which would read as an impossibly good rank.
                        interactive: true,
                        disabled: value === null,
                      }
                    }),
                  }
                  const indexedGroup: TrendCardGroup | null = indexed.length === 0 ? null : {
                    key: 'indexed',
                    label: 'Indexed pages',
                    basis: sharedLevelBasis(indexed.map((metric) => metric.figure)),
                    figures: indexed.map((metric): TrendCardFigure => ({
                      key: metric.key,
                      label: metric.label,
                      color: metric.color,
                      value: metric.figure.value === null ? '\u2014' : metric.figure.value.toLocaleString(),
                      change: levelTrendChange(metric.figure.change, metric.figure.unit),
                      interactive: true,
                      disabled: metric.figure.value === null,
                    })),
                  }

                  return (
                    <div className="mt-3">
                      <TrendCard
                        name="Search performance figures"
                        frame="none"
                        mode="compare"
                        groups={indexedGroup ? [performanceGroup, indexedGroup] : [performanceGroup]}
                        selected={chartMetrics}
                        // As in Search Console, pressing a figure adds or removes its
                        // line. The last one cannot be turned off: an empty chart is a
                        // dead end, not a state worth reaching.
                        onSelect={(key) => setChartMetrics((current) => current.includes(key as GscChartKey)
                          ? (current.length === 1 ? current : current.filter((k) => k !== key))
                          : [...current, key as GscChartKey])}
                        chart={(
                          <MultiAxisTrendChart
                            data={chartRows}
                            xKey="date"
                            series={series}
                            xTickFormatter={formatChartDateTick}
                            labelFormatter={formatChartDateLabel}
                            onSelectX={selectDay}
                            selectedX={drillDay}
                          />
                        )}
                        legendExtra={(
                          <label className="flex min-h-9 cursor-pointer items-center gap-2 pointer-coarse:min-h-11">
                            <input
                              type="checkbox"
                              className="size-4 accent-mono-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400"
                              checked={showTrend}
                              onChange={(e) => setShowTrend(e.target.checked)}
                            />
                            Trend line
                          </label>
                        )}
                      />

                      {/* Keyboard + screen-reader path to the same drill-in the
                          chart offers on click. Recharts owns the SVG and gives
                          no focusable day, so the accessible control is a real
                          button per day: reachable by Tab, visible on focus. */}
                      <div role="group" aria-label="Filter the table to a single day">
                        {daily.map((d) => (
                          <button
                            key={d.date}
                            type="button"
                            className="sr-only focus:not-sr-only focus:inline-block focus:rounded focus:border focus:border-strong focus:bg-surface-active focus:px-2 focus:py-1 focus:text-button-14 focus:text-strong"
                            aria-pressed={drillDay === d.date}
                            onClick={() => selectDay(d.date)}
                          >
                            {formatChartDateLabel(d.date)}: {d.clicks} clicks, {d.impressions} impressions
                          </button>
                        ))}
                      </div>

                      {drillDay && (
                        <div className="mt-1 flex items-center gap-2 text-label-12">
                          <span className="text-secondary">
                            Table showing {formatChartDateLabel(drillDay)}
                          </span>
                          <button
                            type="button"
                            className="text-link hover:underline"
                            onClick={() => selectDay(drillDay)}
                          >
                            Show all {totals.days} days
                          </button>
                        </div>
                      )}

                      {totals.position !== null
                        && (totals.positionDays ?? totals.days) < totals.days && (
                        <p className="mt-1 text-copy-13 text-muted">
                          Average position covers {totals.positionDays} of {totals.days} days. The
                          rest have no property-level position recorded.
                        </p>
                      )}

                      {(totals.position === null || totals.position === undefined) && (
                        <p className="mt-1 text-copy-13 text-muted">
                          Average position needs a property-level sync. Run <code>canonry google sync</code> to record it.
                        </p>
                      )}
                    </div>
                  )
                })()}

                <div className="mt-3 grid gap-2 lg:grid-cols-4">
                  <input
                    className="rounded border border-strong bg-transparent px-2 py-1.5 text-label-14 text-strong placeholder-mono-400 focus:border-mono-500 focus:outline-none"
                    type="date"
                    aria-label="Start date"
                    title="Start date (inclusive). Leave blank to use the window above."
                    value={performanceFilters.startDate}
                    onChange={(e) => setPerformanceFilters((prev) => ({ ...prev, startDate: e.target.value }))}
                  />
                  <input
                    className="rounded border border-strong bg-transparent px-2 py-1.5 text-label-14 text-strong placeholder-mono-400 focus:border-mono-500 focus:outline-none"
                    type="date"
                    aria-label="End date"
                    title="End date (inclusive)."
                    value={performanceFilters.endDate}
                    onChange={(e) => setPerformanceFilters((prev) => ({ ...prev, endDate: e.target.value }))}
                  />
                  <DataTableSearch
                    value={performanceFilters.query}
                    onChange={(value) => setPerformanceFilters((prev) => ({ ...prev, query: value }))}
                    label="Filter search queries"
                    placeholder="Contains query…"
                  />
                  <DataTableSearch
                    value={performanceFilters.page}
                    onChange={(value) => setPerformanceFilters((prev) => ({ ...prev, page: value }))}
                    label="Filter page URLs"
                    placeholder="Contains page URL…"
                  />
                </div>
                {performance.length > 0 ? (
                  <>
                    <div className="mt-3 overflow-x-auto">
                      <table className="data-table w-full text-label-14">
                        <thead>
                          <tr>
                            <th className="text-left">Date</th>
                            <th className="text-left">Query</th>
                            <th className="text-left">Page</th>
                            {Object.values(SearchMetric).map((col) => (
                              <th
                                key={col}
                                className="text-right"
                                aria-sort={perfSort?.key === col ? (perfSort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}
                              >
                                <button
                                  type="button"
                                  className="w-full cursor-pointer select-none text-right hover:text-strong focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-mono-400 rounded px-1 -mx-1"
                                  onClick={() => {
                                    performanceTable.setPage(1)
                                    setPerfSort((prev) =>
                                      prev?.key === col
                                        ? prev.dir === 'desc'
                                          ? { key: col, dir: 'asc' }
                                          : null
                                        : { key: col, dir: 'desc' },
                                    )
                                  }}
                                >
                                  {SEARCH_METRIC_LABELS[col]}
                                  {perfSort?.key === col ? (perfSort.dir === 'desc' ? ' \u2193' : ' \u2191') : ''}
                                </button>
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {displayedPerformanceRows.map((row, i) => (
                            <tr key={`${row.date}:${row.query}:${row.page}:${i}`}>
                              <td className="text-secondary">{row.date}</td>
                              <td className="max-w-xs truncate text-strong">{row.query}</td>
                              <td className="max-w-xs text-secondary">
                                <MiddleTruncatedText value={row.page} />
                              </td>
                              <td className="text-right tabular-nums text-neutral">{row.clicks.toLocaleString()}</td>
                              <td className="text-right tabular-nums text-secondary">{row.impressions.toLocaleString()}</td>
                              <td className="text-right tabular-nums text-secondary">{formatPercent(row.ctr)}</td>
                              <td className="text-right tabular-nums text-secondary">{row.position.toFixed(1)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <DataTablePagination
                      page={performanceDisplayedExpanded
                        ? performanceTable.page
                        : Math.floor(performanceOffset / DEFAULT_TABLE_PAGE_SIZE) + 1}
                      pageSize={DEFAULT_TABLE_PAGE_SIZE}
                      visibleRows={displayedPerformanceRows.length}
                      totalRows={performanceDisplayedExpanded ? performanceTotalLoaded : undefined}
                      hasNextPage={performanceDisplayedExpanded ? undefined : performanceHasMore}
                      disabled={loadingPerformance}
                      itemLabel={performanceDisplayedExpanded ? 'matches' : 'rows'}
                      onPageChange={(nextPage) => {
                        if (performanceDisplayedExpanded) {
                          performanceTable.setPage(nextPage)
                          return
                        }
                        const nextOffset = (nextPage - 1) * DEFAULT_TABLE_PAGE_SIZE
                        setPerformanceOffset(nextOffset)
                        void loadPerformanceRows(nextOffset)
                      }}
                    />
                    {performanceDisplayedExpanded && performanceTotalLoaded >= EXPANDED_PERFORMANCE_LIMIT ? (
                      <p className="mt-2 text-copy-13 text-muted">
                        Results are capped at {EXPANDED_PERFORMANCE_LIMIT.toLocaleString()}; narrow the filters to search beyond this set.
                      </p>
                    ) : null}
                  </>
                ) : (
                  <p className="mt-3 text-copy-14 text-muted">No performance rows match the current filters yet.</p>
                )}
              </Card>

             <Card className="surface-card">
                <div className="section-head section-head-inline">
                  <div>
                    <div className="flex items-center gap-1.5">
                      <h3>Index coverage</h3>
                      <InfoTooltip text="Google's Indexing API is intended for eligible JobPosting and BroadcastEvent pages. Sitemap resubmission is the general-site bulk path." />
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    {coverage && coverage.notIndexed.length > 0 && (
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={requestingIndexing || builtInSignIn}
                        onClick={() => void handleRequestIndexingAllUnindexed()}
                      >
                        {requestingIndexing ? 'Requesting\u2026' : `Request indexing (${coverage.notIndexed.length})`}
                      </Button>
                    )}
                    <Button type="button" variant="outline" size="sm" disabled={loadingCoverage} onClick={() => void loadCoverage(true)}>
                      {loadingCoverage ? 'Loading\u2026' : 'Reload saved coverage'}
                    </Button>
                  </div>
                </div>

                {coverage && coverage.summary.total > 0 ? (
                  <>
                    {/* Hero donut — centered, front and center */}
                    <div className="mt-6 flex flex-col items-center">
                      {(() => {
                        // The server's shares of the inspected pages. Arc
                        // lengths are drawn from them; nothing is divided here.
                        const pct = coverage.summary.indexedShare ?? 0
                        const notPct = coverage.summary.notIndexedShare ?? 0
                        const r = 54
                        const circ = 2 * Math.PI * r
                        const indexedOffset = circ * (1 - pct)
                        const notIndexedArc = circ * notPct
                        const notIndexedStart = circ * pct
                        return (
                          <>
                            <div className="relative h-48 w-48">
                              <svg viewBox="0 0 128 128" className="h-full w-full" aria-hidden="true">
                                {/* Background track */}
                                <circle cx="64" cy="64" r={r} fill="none" stroke={CHART_NEUTRAL.trackSubtle} strokeWidth="14" />
                                {/* Indexed arc — emerald */}
                                <circle
                                  cx="64" cy="64" r={r} fill="none"
                                  stroke={CHART_TONE.positiveDeep} strokeWidth="14"
                                  strokeDasharray={circ} strokeDashoffset={indexedOffset}
                                  strokeLinecap="round"
                                  transform="rotate(-90 64 64)"
                                  style={{ transition: 'stroke-dashoffset 0.6s ease' }}
                                />
                                {/* Not-indexed arc — zinc */}
                                {coverage.summary.notIndexed > 0 && (
                                  <circle
                                    cx="64" cy="64" r={r} fill="none"
                                    stroke={CHART_NEUTRAL.textFaint} strokeWidth="14"
                                    strokeDasharray={`${notIndexedArc} ${circ - notIndexedArc}`}
                                    strokeDashoffset={-notIndexedStart}
                                    transform="rotate(-90 64 64)"
                                    style={{ transition: 'stroke-dasharray 0.6s ease, stroke-dashoffset 0.6s ease' }}
                                  />
                                )}
                              </svg>
                              <div className="absolute inset-0 flex flex-col items-center justify-center">
                                <span className="text-heading-32 tabular-nums text-primary">{formatPercent(coverage.summary.indexedShare)}</span>
                                <span className="text-label-12 normal-case text-muted mt-0.5">Indexed</span>
                              </div>
                            </div>

                            {/* Counts row beneath donut */}
                            <div className="mt-4 flex items-center justify-center gap-8">
                              <div className="flex items-center gap-2">
                                <span className="inline-block h-2.5 w-2.5 rounded-full bg-positive-500" />
                                <div>
                                  <p className="text-copy-24-strong tabular-nums text-primary">{coverage.summary.indexed.toLocaleString()}</p>
                                  <p className="text-label-12 normal-case text-muted">Indexed</p>
                                </div>
                              </div>
                              <div className="h-8 w-px bg-mono-800" />
                              <div className="flex items-center gap-2">
                                <span className="inline-block h-2.5 w-2.5 rounded-full bg-mono-500" />
                                <div>
                                  <p className="text-copy-24-strong tabular-nums text-primary">{coverage.summary.notIndexed.toLocaleString()}</p>
                                  <p className="text-label-12 normal-case text-muted">
                                    Not indexed
                                    {(coverage.reasonGroups ?? []).length > 0 && (
                                      <span className="ml-1 text-faint">
                                        · {(coverage.reasonGroups ?? []).length} {(coverage.reasonGroups ?? []).length === 1 ? 'reason' : 'reasons'}
                                      </span>
                                    )}
                                  </p>
                                </div>
                              </div>
                              {coverage.summary.deindexed > 0 && (
                                <>
                                  <div className="h-8 w-px bg-mono-800" />
                                  <div className="flex items-center gap-2">
                                    <span className="inline-block h-2.5 w-2.5 rounded-full bg-negative-500" />
                                    <div>
                                      <p className="text-copy-24-strong tabular-nums text-primary">{coverage.summary.deindexed.toLocaleString()}</p>
                                      <p className="text-label-12 normal-case text-muted">Deindexed</p>
                                    </div>
                                  </div>
                                </>
                              )}
                            </div>
                          </>
                        )
                      })()}
                    </div>


                    <WorkspaceTabs
                      id={coverageTabsId}
                      label="Coverage status"
                      value={coverageTab}
                      onChange={(tab) => { setCoverageTab(tab); setSelectedReason(null) }}
                      className="mt-3 flex border-b border-default"
                      tabClassName="border-b-2 px-3 py-2 text-button-14 transition-colors"
                      activeTabClassName="border-accent text-heading"
                      inactiveTabClassName="border-transparent text-secondary hover:border-mono-600 hover:text-strong"
                      options={[
                        ['indexed', `Indexed (${coverage.indexed.length})`],
                        ['notIndexed', `Not Indexed (${coverage.notIndexed.length})`],
                        ['deindexed', `Deindexed (${coverage.deindexed.length})`],
                      ]}
                    />

                    <div id={`${coverageTabsId}-panel`} role="tabpanel" aria-labelledby={`${coverageTabsId}-${coverageTab}`} tabIndex={0} className="mt-3 overflow-x-auto">
                      {/* Indexed URL table */}
                      {coverageTab === 'indexed' && coverage.indexed.length > 0 && (
                        <table className="data-table w-full text-label-14">
                          <thead>
                            <tr>
                              <th className="text-left">URL</th>
                              <th className="text-left">Verdict</th>
                              <th className="text-left">Last Crawl</th>
                              <th className="text-left">Mobile</th>
                            </tr>
                          </thead>
                          <tbody>
                            {pagedIndexed.map((row) => (
                              <tr key={row.id}>
                                <td className="max-w-sm truncate text-strong">{row.url}</td>
                                <td className="text-secondary">{row.verdict ?? 'Unknown'}</td>
                                <td className="text-secondary">{row.crawlTime ? row.crawlTime.split('T')[0] : '\u2014'}</td>
                                <td className="text-secondary">{row.isMobileFriendly === true ? 'Yes' : row.isMobileFriendly === false ? 'No' : '\u2014'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}

                      {/* Not Indexed — reason groups + detail drill-down */}
                      {coverageTab === 'notIndexed' && !selectedReason && (coverage.reasonGroups ?? []).length > 0 && (
                        <table className="data-table w-full text-label-14">
                          <thead>
                            <tr>
                              <th className="text-left">Reason</th>
                              <th className="text-right">Pages</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(coverage.reasonGroups ?? []).map((group) => (
                              <tr
                                key={group.reason}
                                className="cursor-pointer hover:bg-surface-inset-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400"
                                onClick={() => setSelectedReason(group.reason)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter' || e.key === ' ') {
                                    e.preventDefault()
                                    setSelectedReason(group.reason)
                                  }
                                }}
                                tabIndex={0}
                                role="button"
                                aria-label={`View ${group.reason} pages`}
                              >
                                <td className="text-strong">{group.reason}</td>
                                <td className="text-right tabular-nums text-secondary">{group.count}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}

                      {/* Not Indexed — no reason groups, show flat list */}
                      {coverageTab === 'notIndexed' && !selectedReason && (coverage.reasonGroups ?? []).length === 0 && coverage.notIndexed.length > 0 && (
                        <table className="data-table w-full text-label-14">
                          <thead>
                            <tr>
                              <th className="text-left">URL</th>
                              <th className="text-left">Indexing State</th>
                              <th className="text-left">Coverage</th>
                            </tr>
                          </thead>
                          <tbody>
                            {pagedNotIndexedFlat.map((row) => (
                              <tr key={row.id}>
                                <td className="max-w-sm truncate text-strong">{row.url}</td>
                                <td className="text-secondary">{row.indexingState ?? 'Unknown'}</td>
                                <td className="text-secondary">{row.coverageState ?? 'Unknown'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}

                      {/* Reason detail view — drill-down for a specific reason */}
                      {coverageTab === 'notIndexed' && selectedReason && (() => {
                        const group = (coverage.reasonGroups ?? []).find((g) => g.reason === selectedReason)
                        if (!group) return null
                        return (
                          <div>
                            <div className="flex items-center gap-2 mb-3">
                              <button
                                type="button"
                                className="text-button-14 text-secondary hover:text-strong transition-colors"
                                onClick={() => setSelectedReason(null)}
                              >
                                {'\u2190'} Back to reasons
                              </button>
                            </div>
                            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                              <div>
                                <p className="text-copy-14-strong text-strong">{group.reason}</p>
                                <p className="mt-1 text-copy-13 text-muted">{group.count} affected page{group.count !== 1 ? 's' : ''}</p>
                              </div>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={requestingIndexing || builtInSignIn}
                                onClick={() => void handleRequestIndexing(group.urls.map((u) => u.url))}
                              >
                                {requestingIndexing ? 'Requesting\u2026' : `Request indexing (${group.count})`}
                              </Button>
                            </div>

                            <table className="data-table w-full text-label-14">
                              <thead>
                                <tr>
                                  <th className="text-left">URL</th>
                                  <th className="text-left">Last Crawl</th>
                                  <th className="w-8"></th>
                                </tr>
                              </thead>
                              <tbody>
                                {pagedReasonUrls.map((row) => (
                                  <tr key={row.id}>
                                    <td className="max-w-sm truncate text-strong">{row.url}</td>
                                    <td className="text-secondary">{row.crawlTime ? row.crawlTime.split('T')[0] : '\u2014'}</td>
                                    <td>
                                      <button
                                        type="button"
                                        className="text-button-14 text-muted hover:text-strong transition-colors"
                                        disabled={requestingIndexing || builtInSignIn}
                                        onClick={() => void handleRequestIndexing([row.url])}
                                        title="Request indexing"
                                      >
                                        Index
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )
                      })()}

                      {/* Deindexed table */}
                      {coverageTab === 'deindexed' && coverage.deindexed.length > 0 && (
                        <table className="data-table w-full text-label-14">
                          <thead>
                            <tr>
                              <th className="text-left">URL</th>
                              <th className="text-left">Previous</th>
                              <th className="text-left">Current</th>
                              <th className="text-left">Detected</th>
                            </tr>
                          </thead>
                          <tbody>
                            {pagedDeindexed.map((row, i) => (
                              <tr key={`${row.url}-${i}`}>
                                <td className="max-w-sm truncate text-strong">{row.url}</td>
                                <td className="text-secondary">{row.previousState}</td>
                                <td className="text-secondary">{row.currentState}</td>
                                <td className="text-secondary">{row.transitionDate.split('T')[0]}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      )}
                      {((coverageTab === 'indexed' && coverage.indexed.length === 0) ||
                        (coverageTab === 'notIndexed' && !selectedReason && coverage.notIndexed.length === 0) ||
                        (coverageTab === 'deindexed' && coverage.deindexed.length === 0)) && (
                        <p className="text-copy-14 text-muted">No URLs in this category.</p>
                      )}

                      <DataTablePagination
                        page={coverageCurrentPage}
                        pageSize={COVERAGE_PAGE_SIZE}
                        visibleRows={Math.min(COVERAGE_PAGE_SIZE, coverageList.length - coveragePageStart)}
                        totalRows={coverageList.length}
                        onPageChange={setCoveragePage}
                        itemLabel="URLs"
                      />
                    </div>

                    <div className="mt-4 border-t border-default pt-3">
                      <button
                        type="button"
                        className="flex w-full items-center justify-between text-left text-button-14 text-secondary hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400"
                        aria-expanded={coverageHistoryExpanded}
                        onClick={() => setCoverageHistoryExpanded((value) => !value)}
                      >
                        <span>Coverage history</span>
                        <span>{coverageHistoryExpanded ? 'Hide snapshots' : _coverageHistory.length > 0 ? `View ${_coverageHistory.length} snapshots` : 'View history'}</span>
                      </button>
                      <p className="mt-1 text-copy-13 text-muted">Current: {coverage.summary.indexed.toLocaleString()} indexed, {coverage.summary.notIndexed.toLocaleString()} not indexed.{coverageHistoryDelta && <> Since the last snapshot: {coverageHistoryDelta.indexed >= 0 ? '+' : ''}{coverageHistoryDelta.indexed.toLocaleString()} indexed, {coverageHistoryDelta.notIndexed >= 0 ? '+' : ''}{coverageHistoryDelta.notIndexed.toLocaleString()} not indexed.</>}</p>
                      {coverageHistoryExpanded && (
                        <div className="mt-3 overflow-x-auto">
                          {_coverageHistory.length > 0 ? (
                            <table className="data-table w-full text-label-14">
                              <thead><tr><th className="text-left">Date</th><th className="text-right">Indexed</th><th className="text-right">Not indexed</th></tr></thead>
                              <tbody>{_coverageHistory.map((snapshot) => <tr key={snapshot.date}><td className="text-secondary">{snapshot.date}</td><td className="text-right tabular-nums text-neutral">{snapshot.indexed.toLocaleString()}</td><td className="text-right tabular-nums text-secondary">{snapshot.notIndexed.toLocaleString()}</td></tr>)}</tbody>
                            </table>
                          ) : <p className="text-copy-14 text-muted">No saved coverage snapshots yet.</p>}
                        </div>
                      )}
                    </div>
                  </>
                ) : (
                  <p className="mt-3 text-copy-14 text-muted">
                    {loadingCoverage ? 'Loading coverage data\u2026' : 'No coverage data yet. Inspect your sitemap to populate this view.'}
                  </p>
                )}
              </Card>

              {!publicDemo && <>
              <SitemapsCard
                engine="Google"
                data={sitemapCoverage.isError ? null : sitemapCoverage.isPending && sitemapCoverage.fetchStatus !== 'idle' ? undefined : (sitemapCoverage.data?.google ?? null)}
                loadError={sitemapCoverage.isError ? describeError(sitemapCoverage.error) : null}
                label={(url) => sitemapPathLabel(url, gscConn?.propertyId)}
                canSubmit={canSubmitSitemaps}
                submitBlocked={gscConn ? (
                  <>
                    <InfoTooltip tone="caution" label="Read-only access" text={builtInSignIn ? 'The built-in sign-in is read-only. Configure your own Google app to submit sitemaps.' : "Canonry's Google access can read Search Console but not submit sitemaps. Reconnect to allow submitting."} />
                    {builtInSignIn && googleApp !== GoogleApps.own ? <Button asChild variant="outline" size="sm"><Link to="/settings" hash="google-app">Use your own Google app</Link></Button> : <Button type="button" variant="outline" size="sm" onClick={asyncHandler(handleConnect)}>Reconnect</Button>}
                  </>
                ) : undefined}
                onSubmit={handleSubmitSitemaps}
                submitting={submittingSitemaps}
                defaultUrl={gscConn?.sitemapUrl ?? null}
                onSetDefault={(url) => void handleSetDefaultSitemap(url)}
                settingDefault={savingSitemap}
                onInspect={(url) => void handleInspectSitemap(url)}
                inspecting={triggerInspectSitemapMutation.isPending}
                notRead={<p className="text-copy-14 text-secondary">Google&apos;s sitemap list arrives with the next Google sync. Refresh search data to read it now.</p>}
                bulk={topLevelSitemaps.length > 0 ? (
                  <ActionMenu
                    label={sitemapSubmissionProgress ? `Submitting ${sitemapSubmissionProgress.completed} of ${sitemapSubmissionProgress.total}` : 'Resubmit all'}
                    menuLabel="Resubmit sitemaps to Google"
                    disabled={!canSubmitSitemaps || submittingSitemaps}
                    items={[
                      {
                        key: 'primary',
                        label: primarySitemapSubmissionLabel,
                        description: preferredIndexCount > 0 ? 'Google rereads every sitemap the index lists.' : 'Each sitemap in the list, once.',
                        disabled: primarySitemapSubmissionUrls.length === 0,
                        onSelect: () => void handleSubmitSitemaps(primarySitemapSubmissionUrls),
                      },
                      {
                        key: 'files',
                        label: 'Resubmit all files',
                        description: 'Every file inside each index, one by one.',
                        onSelect: () => void handleResubmitAllFiles(),
                      },
                    ]}
                  />
                ) : undefined}
              />

             {/* URL Inspection */}
              <Card className="surface-card">
                <div className="section-head">
                  <div>
                    <h3>Inspect a URL</h3>
                  </div>
                </div>
                <div className="mt-3 flex flex-col gap-2 lg:flex-row">
                  <input
                    className="flex-1 rounded border border-strong bg-transparent px-2 py-1.5 text-label-14 text-strong placeholder-mono-400 focus:border-mono-500 focus:outline-none"
                    type="url"
                    placeholder="https://example.com/page"
                    value={inspectionUrl}
                    onChange={(e) => setInspectionUrl(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && void handleInspect()}
                  />
                  <Button type="button" size="sm" disabled={inspecting || !gscConn?.propertyId || !inspectionUrl.trim()} onClick={asyncHandler(handleInspect)}>
                    {inspecting ? 'Inspecting\u2026' : 'Inspect URL'}
                  </Button>
                </div>
                {inspectionResult && (
                  <div className="mt-3 grid gap-3 md:grid-cols-2 xl:grid-cols-4">
                    <div className="min-w-0">
                      <p className="text-label-12 normal-case text-muted">Indexing state</p>
                      <p className="mt-1 text-copy-14 text-strong">{inspectionResult.indexingState ?? 'Unknown'}</p>
                    </div>
                    <div className="min-w-0">
                      <p className="text-label-12 normal-case text-muted">Verdict</p>
                      <p className="mt-1 text-copy-14 text-strong">{inspectionResult.verdict ?? 'Unknown'}</p>
                    </div>
                    <div className="min-w-0">
                      <p className="text-label-12 normal-case text-muted">Mobile friendly</p>
                      <p className="mt-1 text-copy-14 text-strong">{formatBooleanState(inspectionResult.isMobileFriendly ?? null)}</p>
                    </div>
                    <div className="min-w-0">
                      <p className="text-label-12 normal-case text-muted">Last crawl</p>
                      <p className="mt-1 text-copy-14 text-strong">{formatTimestamp(inspectionResult.crawlTime)}</p>
                    </div>
                  </div>
                )}
              </Card>
              </>}

              {/* Inspection log */}
              <Card className="surface-card">
                <div className="section-head section-head-inline">
                  <div>
                    <h3>Inspection log</h3>
                  </div>
                  <Button type="button" variant="outline" size="sm" disabled={loadingInspections} onClick={() => void loadInspectionHistory(true)}>
                    {loadingInspections ? 'Loading\u2026' : 'Refresh history'}
                  </Button>
                </div>
                <div className="mt-3 flex flex-col gap-2 lg:flex-row">
                  <label className="flex flex-1 flex-col gap-1 text-label-13 text-secondary">
                    Filter exact URL
                    <input
                      className="w-full rounded border border-strong bg-transparent px-2 py-1.5 text-label-14 text-strong placeholder-mono-400 focus:border-mono-500 focus:outline-none"
                      type="text"
                      placeholder="https://example.com/page"
                      value={inspectionFilterUrl}
                      onChange={(e) => setInspectionFilterUrl(e.target.value)}
                    />
                  </label>
                  <Button type="button" size="sm" variant="outline" className="self-end" disabled={loadingInspections} onClick={() => void loadInspectionHistory(true)}>
                    Apply filter
                  </Button>
                </div>
                {inspections.length > 0 ? (
                  <div className="mt-3 overflow-x-auto">
                    <table className="data-table w-full text-label-14">
                      <thead>
                        <tr>
                          <th className="text-left">URL</th>
                          <th className="text-left">Indexing</th>
                          <th className="text-left">Verdict</th>
                          <th className="text-left">Coverage</th>
                          <th className="text-left">Mobile</th>
                          <th className="text-left">Inspected</th>
                        </tr>
                      </thead>
                      <tbody>
                        {inspections.map((row) => (
                          <tr key={row.id}>
                            <td className="max-w-sm truncate text-strong">{row.url}</td>
                            <td className="text-neutral">{row.indexingState ?? 'Unknown'}</td>
                            <td className="text-secondary">{row.verdict ?? 'Unknown'}</td>
                            <td className="text-secondary">{row.coverageState ?? 'Unknown'}</td>
                            <td className="text-secondary">{formatBooleanState(row.isMobileFriendly ?? null)}</td>
                            <td className="text-secondary">{formatTimestamp(row.inspectedAt)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="mt-3 text-copy-14 text-muted">No inspection history yet.</p>
                )}
              </Card>

              {/* Recent indexing losses */}
              <Card className="surface-card">
                <div className="section-head">
                  <div>
                    <h3>Recent indexing losses</h3>
                  </div>
                </div>
                {deindexed.length > 0 ? (
                  <div className="mt-3 overflow-x-auto">
                    <table className="data-table w-full text-label-14">
                      <thead>
                        <tr>
                          <th className="text-left">URL</th>
                          <th className="text-left">Previous</th>
                          <th className="text-left">Current</th>
                          <th className="text-left">Changed at</th>
                        </tr>
                      </thead>
                      <tbody>
                        {deindexed.map((row) => (
                          <tr key={`${row.url}:${row.transitionDate}`}>
                            <td className="max-w-sm truncate text-strong">{row.url}</td>
                            <td className="text-secondary">{row.previousState ?? 'Unknown'}</td>
                            <td className="text-neutral">{row.currentState ?? 'Unknown'}</td>
                            <td className="text-secondary">{formatTimestamp(row.transitionDate)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : (
                  <p className="mt-3 text-copy-14 text-muted">No deindexed transitions recorded.</p>
                )}
              </Card>
            </div>
           </GscLiveReport>
          )}

          {/* ── SETUP SECTION (at bottom, collapsible for connected projects) ── */}
          {gscConn && !publicDemo && (
            <>
              <div className="border-t border-default pt-3">
                <button
                  type="button"
                  className="flex w-full items-center gap-2 text-left"
                  onClick={() => {
                    if (!setupExpanded) void loadProperties(gscConn)
                    setSetupExpanded((prev) => !prev)
                  }}
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 20" fill="currentColor"
                    className={`h-4 w-4 text-muted transition-transform ${setupExpanded ? 'rotate-90' : ''}`}
                    aria-hidden="true"
                  >
                    <path fillRule="evenodd" d="M7.21 14.77a.75.75 0 01.02-1.06L11.168 10 7.23 6.29a.75.75 0 111.04-1.08l4.5 4.25a.75.75 0 010 1.08l-4.5 4.25a.75.75 0 01-1.06-.02z" clipRule="evenodd" />
                  </svg>
                  <span className="text-label-12 normal-case text-muted">Setup &amp; Configuration</span>
                </button>
              </div>

              {setupExpanded && (
                <div className="space-y-3">
                  <div className="grid gap-3 xl:grid-cols-2">
                    <Card className="surface-card">
                      <div className="section-head">
                        <div>
                          <div className="flex items-center gap-1.5">
                            <h3>Pick the Search Console property</h3>
                            <InfoTooltip text="The selected property is used for future syncs and URL inspections for this project." />
                          </div>
                        </div>
                      </div>
                      <div className="mt-3 space-y-2">
                        <label className="text-label-12 text-muted" htmlFor={`gsc-property-${projectName}`}>Property URL</label>
                        <select
                          id={`gsc-property-${projectName}`}
                          className="w-full rounded border border-strong bg-transparent px-2 py-1.5 text-label-14 text-strong focus:border-mono-500 focus:outline-none"
                          value={selectedProperty}
                          disabled={propertiesLoading || properties.length === 0}
                          onChange={(e) => setSelectedProperty(e.target.value)}
                        >
                          {properties.length > 0 && !selectedProperty && <option value="" disabled>Choose a website</option>}
                          {properties.length === 0 ? (
                            <option value="">{propertiesLoading ? 'Loading properties\u2026' : 'No properties available'}</option>
                          ) : (
                            properties.map((site) => (
                              <option key={site.siteUrl} value={site.siteUrl}>
                                {site.siteUrl} · {site.permissionLevel}
                              </option>
                            ))
                          )}
                        </select>
                        <div className="flex flex-wrap items-center gap-2">
                          <Button type="button" size="sm" variant="outline" disabled={propertiesLoading} onClick={() => void loadProperties(gscConn, true)}>
                            {propertiesLoading ? 'Refreshing\u2026' : 'Refresh properties'}
                          </Button>
                          <Button type="button" size="sm" disabled={!canSaveProperty} onClick={asyncHandler(handleSaveProperty)}>
                            {savingProperty ? 'Saving\u2026' : 'Save property'}
                          </Button>
                        </div>
                      </div>
                    </Card>

                    <Card className="surface-card">
                      <div className="section-head">
                        <div>
                          <h3>Import GSC performance data</h3>
                        </div>
                      </div>
                      <div className="mt-3 space-y-3">
                        <div className="grid gap-3 sm:grid-cols-[160px_1fr]">
                          <div>
                            <label className="text-label-12 text-muted" htmlFor={`gsc-sync-days-${projectName}`}>Days</label>
                            <input
                              id={`gsc-sync-days-${projectName}`}
                              type="number"
                              min="1"
                              className="mt-0.5 w-full rounded border border-strong bg-transparent px-2 py-1.5 text-label-14 text-strong placeholder-mono-400 focus:border-mono-500 focus:outline-none"
                              placeholder="Default"
                              value={syncDays}
                              onChange={(e) => setSyncDays(e.target.value)}
                            />
                          </div>
                          <label className="flex items-center gap-2 rounded-md border border-default bg-surface-subtle px-3 py-2 text-label-14 text-neutral">
                            <input
                              type="checkbox"
                              checked={fullSync}
                              onChange={(e) => setFullSync(e.target.checked)}
                            />
                            Replace existing imported rows for the requested range
                          </label>
                        </div>
                        <Button
                          type="button"
                          size="sm"
                          disabled={triggerGscSyncMutation.isPending || !gscConn.propertyId}
                          onClick={asyncHandler(handleSync)}
                        >
                          {triggerGscSyncMutation.isPending ? 'Queueing\u2026' : 'Queue sync'}
                        </Button>
                        {!gscConn.propertyId && (
                          <p className="text-copy-13 text-caution-400">Select a Search Console property before queueing a sync.</p>
                        )}
                      </div>
                    </Card>
                  </div>

                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  )
}
