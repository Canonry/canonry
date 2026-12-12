import { useAccount } from '../../contexts/account-context.js'
import { useEffect, useId, useRef, useState } from 'react'
import { MetricsWindowPicker } from '../shared/MetricsWindowPicker.js'
import { WorkspaceTabs } from '../shared/WorkspaceTabs.js'
import { Link } from '@tanstack/react-router'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import type { MetricsWindow } from '@canonry/canonry-contracts'

import { Button } from '../ui/button.js'
import { Card } from '../ui/card.js'
import { DataTableSearch, urlSearchText } from '../shared/DataTableControls.js'
import { ReportPager, ReportRows, ReportSort, ReportUrl, TrendToggle, reportSelect, useReportTable, type ReportColumn, type ReportOrder } from './GscReportTable.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { ActionMenu } from '../shared/ActionMenu.js'
import { SitemapsCard } from './SitemapsCard.js'
import { GSC_CHART_METRICS, type GscChartMetric } from './gsc-chart-metrics.js'
import { ReportFrame } from '../shared/ReportFrame.js'
import { GscCustomPeriod, GscLiveReport } from './GscLiveReport.js'
import { isGscPlatformProperty } from '@canonry/canonry-contracts'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import {
  CHART_SERIES_COLORS,
  MultiAxisTrendChart,
  formatChartDateLabel,
  formatChartDateTick,
  type TrendChartSeries,
} from '../shared/ChartPrimitives.js'
import { TrendCard, levelTrendChange, sharedLevelBasis, trendSpanLabel, type TrendCardChange, type TrendCardFigure, type TrendCardGroup, type TrendCardTone } from '../shared/TrendCard.js'
import { calendarDateRange, describeError, formatPercent, formatPointDelta, formatRunErrorOneLine, formatTenthsMagnitude, RunKinds, RunStatuses, type GscPeriodComparison } from '@canonry/canonry-contracts'
import { formatTimestamp, formatBooleanState } from '../../lib/format-helpers.js'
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
import { startGoogleOAuthPopup } from '../../lib/google-oauth-popup.js'

export const GSC_MANAGED_EMPTY_COPY = 'Search Console is not connected yet. Your Canonry team can set this up.'

const GSC_WINDOWS = ['7d', '30d', '90d', 'all', 'custom'] as const
const EXPANDED_PERFORMANCE_LIMIT = 500

const INSPECTION_LIMIT = 100
const EMPTY_RANGE = { startDate: '', endDate: '' }
const EMPTY_FILTERS = { query: '', page: '' }
const DEFAULT_ORDER: ReportOrder = { key: 'clicks', dir: 'desc' }

const performanceColumns: ReportColumn<ApiGscPerformanceRow>[] = [
  { key: 'query', label: 'Query', value: row => row.query },
  { key: 'page', label: 'Page URL', value: row => row.page, render: row => (
    <ReportUrl url={row.page} title="Search result" facts={[
      ['Query', row.query], ['Date', row.date], ['Country', row.country], ['Device', row.device],
      ...GSC_CHART_METRICS.map(metric => [metric.label, metric.format(row[metric.key])] as const),
    ]} />
  ) },
  { key: 'date', label: 'Date', first: 'desc', value: row => row.date, render: row =>
    <time dateTime={row.date} className="whitespace-nowrap">{formatChartDateLabel(row.date)}</time> },
  ...GSC_CHART_METRICS.map((metric): ReportColumn<ApiGscPerformanceRow> => ({
    key: metric.key, label: metric.label, right: true, value: row => row[metric.key], render: row => metric.format(row[metric.key]),
  })),
]

function inspectionUrlCell(row: ApiGscInspection) {
  return <ReportUrl url={row.url} title="Saved inspection" facts={[
    ['Inspected', formatTimestamp(row.inspectedAt)], ['Indexing', row.indexingState], ['Coverage', row.coverageState],
    ['Verdict', row.verdict], ['Robots', row.robotsTxtState], ['Page fetch', row.pageFetchState],
    ['Last crawl', formatTimestamp(row.crawlTime)], ['Crawl result', row.lastCrawlResult],
    ['Mobile friendly', formatBooleanState(row.isMobileFriendly ?? null)],
    ['Referring URLs', row.referringUrls?.join(' · ') || 'None reported'], ['Rich results', row.richResults?.join(', ') || 'None reported'],
  ]} />
}

const inspectionColumns: ReportColumn<ApiGscInspection>[] = [
  { key: 'url', label: 'Page URL', value: row => row.url, render: inspectionUrlCell },
  { key: 'indexingState', label: 'Indexing', value: row => row.indexingState },
  { key: 'verdict', label: 'Verdict', value: row => row.verdict },
  { key: 'coverageState', label: 'Coverage', value: row => row.coverageState },
  { key: 'mobile', label: 'Mobile', value: row => row.isMobileFriendly == null ? null : Number(row.isMobileFriendly),
    render: row => formatBooleanState(row.isMobileFriendly ?? null) },
  { key: 'inspectedAt', label: 'Inspected', first: 'desc', value: row => Date.parse(row.inspectedAt), render: row => formatTimestamp(row.inspectedAt) },
]

const lossColumns: ReportColumn<ApiGscDeindexedRow>[] = [
  { key: 'url', label: 'Page URL', value: row => row.url, render: row => (
    <ReportUrl url={row.url} title="Indexing loss" facts={[
      ['Lost on', formatTimestamp(row.transitionDate)], ['Previous', row.previousState], ['Current', row.currentState],
    ]} />
  ) },
  { key: 'previousState', label: 'Previous', value: row => row.previousState },
  { key: 'currentState', label: 'Current', value: row => row.currentState },
  { key: 'transitionDate', label: 'Lost on', first: 'desc', value: row => Date.parse(row.transitionDate), render: row => formatTimestamp(row.transitionDate) },
]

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
  // A site change clears stored evidence on the server. Remount the local
  // snapshots too, so late reads from the old property cannot repopulate them.
  return <GscWorkspace key={JSON.stringify([props.projectName, revision])} {...props}
    onSiteChange={() => setRevision(value => value + 1)} />
}

function GscWorkspace({ projectName, refreshNonce, onSiteChange }: GscSectionProps & { onSiteChange: () => void }) {
  const queryClient = useQueryClient()
  const { isAdmin, canWrite } = useAccount()
  const publicDemo = isPublicDemo()
  const canManage = canWrite && !publicDemo && !isEmbed()
  // Property discovery and live reports span the entire Google account.
  const canQueryGoogle = canManage && isAdmin
  const sectionLoadRevision = useRef(0)
  const [googleConfigured, setGoogleConfigured] = useState(false)
  const [connections, setConnections] = useState<ApiGoogleConnection[]>([])
  const [properties, setProperties] = useState<ApiGoogleProperty[]>([])
  const [inspectionResult, setInspectionResult] = useState<ApiGscInspection | null>(null)
  const [selectedProperty, setSelectedProperty] = useState('')
  const [inspectionUrl, setInspectionUrl] = useState('')
  const [syncDays, setSyncDays] = useState('30')
  const [fullSync, setFullSync] = useState(false)
  const [gscWindow, setGscWindow] = useState<MetricsWindow>('30d')
  const [range, setRange] = useState(EMPTY_RANGE)
  const [editingRange, setEditingRange] = useState(false)
  const hasRange = Boolean(range.startDate || range.endDate)
  const performanceHeading = useRef<HTMLHeadingElement>(null)
  const [chartMetrics, setChartMetrics] = useState<GscChartKey[]>(['clicks', 'impressions'])
  const [showTrend, setShowTrend] = useState(true)
  const [performanceOpen, setPerformanceOpen] = useState(true)
  const [coverageOpen, setCoverageOpen] = useState(true)
  // Applying dates changes the whole report. A single-day drill only changes the row query.
  const [drillDay, setDrillDay] = useState<string | null>(null)
  const [performanceFilters, setPerformanceFilters] = useState(EMPTY_FILTERS)
  const [applied, setApplied] = useState(EMPTY_FILTERS)
  const [position, setPosition] = useState('')
  const [perfSort, setPerfSort] = useState<ReportOrder>(DEFAULT_ORDER)
  const [pageSize, setPageSize] = useState(10)
  const [serverPage, setServerPage] = useState(1)
  const [inspectionFilterUrl, setInspectionFilterUrl] = useState('')
  const [exactUrl, setExactUrl] = useState('')
  const [inspectionState, setInspectionState] = useState('')
  const [referrer, setReferrer] = useState('')
  const [coverageTab, setCoverageTab] = useState<'all' | 'indexed' | 'notIndexed' | 'deindexed'>('all')
  const [selectedReason, setSelectedReason] = useState('')
  const coverageTabsId = useId()
  const path = { name: projectName }
  // An open-ended custom range belongs to every panel. A previous preset
  // would otherwise cut off the daily report but leave coverage unbounded.
  const dates = hasRange
    ? { startDate: range.startDate || undefined, endDate: range.endDate || undefined }
    : gscWindow === 'all' ? {} : { window: gscWindow }
  const coverageTrend = useQuery({
    ...getApiV1ProjectsByNameTrendsOptions({
      client: heyClient, path,
      query: { surface: 'index-coverage', ...(hasRange ? dates : { window: gscWindow }) },
    }),
    staleTime: GSC_STALE_MS,
    placeholderData: keepPreviousData,
  })
  const dailyRead = useQuery({
    ...getApiV1ProjectsByNameGoogleGscPerformanceDailyOptions({ client: heyClient, path, query: dates }),
    staleTime: GSC_STALE_MS,
    placeholderData: keepPreviousData,
  })
  const performanceDaily = dailyRead.data
  // Descending clicks, impressions and date can page through every stored row.
  // Other orderings and position filtering apply to a bounded extract.
  const serverSort = perfSort.dir === 'desc' && (perfSort.key === 'clicks' || perfSort.key === 'impressions' || perfSort.key === 'date')
    ? perfSort.key : undefined
  const expanded = !serverSort || Boolean(position)
  const performanceRead = useQuery({
    ...getApiV1ProjectsByNameGoogleGscPerformanceOptions({
      client: heyClient, path, query: {
        ...(drillDay ? { startDate: drillDay, endDate: drillDay } : dates),
        ...(applied.query && { query: applied.query }), ...(applied.page && { page: applied.page }),
        ...(serverSort && serverSort !== 'clicks' && { orderBy: serverSort }),
        limit: expanded ? EXPANDED_PERFORMANCE_LIMIT : pageSize,
        ...(!expanded && serverPage > 1 && { offset: (serverPage - 1) * pageSize }),
      },
    }),
    staleTime: GSC_STALE_MS,
  })
  const performance = performanceRead.data?.rows ?? []
  const performanceTable = useReportTable(
    position ? performance.filter(row => position === 'beyond' ? row.position > 10 : row.position <= Number(position)) : performance,
    performanceColumns, {
      size: pageSize, external: {
        order: perfSort,
        sort(next) { setServerPage(1); setPerfSort(next ?? DEFAULT_ORDER) },
        resize(next) { setServerPage(1); setPageSize(next) },
      },
    },
  )
  const resultCount = expanded ? performanceTable.totalRows : (performanceRead.data?.totalMatching ?? 0)
  const lastServerPage = Math.max(1, Math.ceil(resultCount / pageSize))
  const recoveringPage = !expanded && performanceRead.isSuccess && performanceRead.fetchStatus === 'idle' && serverPage > lastServerPage
  useEffect(() => {
    if (recoveringPage) setServerPage(lastServerPage)
  }, [recoveringPage, lastServerPage])

  function resetPages() {
    setServerPage(1)
    performanceTable.setPage(1)
  }
  function selectDay(date: string) {
    setDrillDay(drillDay === date || !date ? null : date)
    resetPages()
  }
  function clearPerformance() {
    setPerformanceFilters(EMPTY_FILTERS)
    setApplied(EMPTY_FILTERS)
    setDrillDay(null)
    setPosition('')
    setPerfSort(DEFAULT_ORDER)
    resetPages()
  }
  const inspected = useQuery({
    ...getApiV1ProjectsByNameGoogleGscInspectionsOptions({ client: heyClient, path, query: { limit: INSPECTION_LIMIT, ...(exactUrl && { url: exactUrl }) } }),
    staleTime: GSC_STALE_MS,
  })
  const inspections = inspected.data ?? []
  const inspectionTable = useReportTable(inspections.filter(row =>
    (!inspectionState || row.indexingState === inspectionState) && (!referrer || row.referringUrls?.includes(referrer))),
    inspectionColumns, { search: row => urlSearchText(row.url), initialOrder: { key: 'inspectedAt', dir: 'desc' } })
  const coverageRead = useQuery({
    ...getApiV1ProjectsByNameGoogleGscCoverageOptions({ client: heyClient, path }),
    staleTime: GSC_STALE_MS,
  })
  const historyRead = useQuery({
    ...getApiV1ProjectsByNameGoogleGscCoverageHistoryOptions({ client: heyClient, path }),
    staleTime: GSC_STALE_MS,
  })
  const losses = useQuery({
    ...getApiV1ProjectsByNameGoogleGscDeindexedOptions({ client: heyClient, path }),
    staleTime: GSC_STALE_MS,
  })
  const coverage = coverageRead.data
  const snapshots = historyRead.data ?? []
  const firstSnapshot = snapshots.at(0)
  const lastSnapshot = snapshots.at(-1)
  const groups = coverage?.reasonGroups ?? []
  const group = groups.find(entry => entry.reason === selectedReason)
  const coverageRows = [
    ...(coverageTab === 'all' || coverageTab === 'indexed' ? coverage?.indexed ?? [] : []).map(row => ({ ...row, status: 'Indexed' })),
    ...(coverageTab === 'all' || coverageTab === 'notIndexed' ? coverage?.notIndexed ?? [] : []).map(row => ({ ...row, status: 'Not indexed' })),
  ]
  const coverageTable = useReportTable(coverageRows.filter(row => !selectedReason || (row.coverageState ?? 'Unknown') === selectedReason), [
    { key: 'url', label: 'Page URL', value: row => row.url, render: inspectionUrlCell },
    { key: 'status', label: 'Status', value: row => row.status, render: row => <ToneBadge tone={row.status === 'Indexed' ? 'positive' : 'caution'}>{row.status}</ToneBadge> },
    { key: 'reason', label: 'Coverage reason', value: row => row.coverageState },
    { key: 'inspectedAt', label: 'Last checked', first: 'desc', value: row => Date.parse(row.inspectedAt), render: row => formatTimestamp(row.inspectedAt) },
  ], { search: row => urlSearchText(row.url), initialOrder: { key: 'inspectedAt', dir: 'desc' } })
  const lossTable = useReportTable(coverage?.deindexed ?? [], lossColumns,
    { search: row => urlSearchText(row.url), initialOrder: { key: 'transitionDate', dir: 'desc' } })
  const exactLossTable = useReportTable(losses.data ?? [], lossColumns,
    { initialOrder: { key: 'transitionDate', dir: 'desc' } })
  const activeCoverage = coverageTab === 'deindexed' ? lossTable : coverageTable
  const [loading, setLoading] = useState(true)
  const [connecting, setConnecting] = useState(false)
  const [propertiesLoading, setPropertiesLoading] = useState(false)
  const [savingProperty, setSavingProperty] = useState(false)
  const [inspecting, setInspecting] = useState(false)
  const [sitemapSubmissionProgress, setSitemapSubmissionProgress] = useState<{ completed: number; total: number } | null>(null)
  const [savingSitemap, setSavingSitemap] = useState(false)
  const [submittingSitemaps, setSubmittingSitemaps] = useState(false)
  const [setupExpanded, setSetupExpanded] = useState(false)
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
  const canUseLiveReport = Boolean(gscConn && (canQueryGoogle || (publicDemo && !isEmbed())))
  const canSaveProperty = canQueryGoogle && !propertiesLoading && !savingProperty && Boolean(selectedProperty)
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
  // Disconnected projects can still have saved results. An empty selection
  // must keep the controls available to get back to those results.
  const showStoredReports = performance.length > 0 || Boolean(performanceDaily?.daily.length) || inspections.length > 0
    || Boolean(performanceRead.data?.latestAvailableDate || performanceDaily?.window?.latestDataDate)
    || Boolean(coverage?.summary.total || losses.data?.length || exactUrl || expanded || drillDay)
    || hasRange || gscWindow !== '30d' || Boolean(applied.query || applied.page)
  const triggerGscSyncMutation = useTriggerGscSync()
  const triggerInspectSitemapMutation = useTriggerInspectSitemap()

  async function loadProperties(currentConn: ApiGoogleConnection | undefined, force = false) {
    if (!canQueryGoogle || !currentConn) {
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
        canQueryGoogle ? fetchSettings().catch(() => null) : Promise.resolve(null),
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
      setGoogleConfigured(Boolean(settings?.google?.configured))
      const currentConn = (conns ?? connections).find((c) => c.connectionType === 'gsc')
      if (conns) {
        setConnections(conns)
        setSelectedProperty(currentConn?.propertyId ?? '')
        if (!currentConn) setSavedSyncError(null)
      }
      await Promise.all([
        canQueryGoogle && currentConn && !currentConn.propertyId ? loadProperties(currentConn) : Promise.resolve(),
        !publicDemo && currentConn ? loadSavedSyncStatus(revision) : Promise.resolve(),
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
  }, [projectName, refreshNonce, canQueryGoogle])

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
    if (!inspectionUrl.trim() || inspecting) return
    setInspecting(true)
    setError(null)
    setNotice(null)
    try {
      const result = await inspectGscUrl(projectName, inspectionUrl.trim())
      await invalidateProjectQueryDomain(queryClient, 'gsc')
      setInspectionResult(result)
      setInspectionUrl('')

    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to inspect URL')
    } finally {
      setInspecting(false)
    }
  }

  return (
    <section className="page-section">
      {!gscConn && <h2>Google Search Console</h2>}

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
        <div className="space-y-2">
          {gscConn ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-label-12 text-muted">
              <h2 className="text-label-14-strong text-heading">Google Search Console</h2>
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
              {canManage && <button
                type="button"
                className="ml-auto text-muted transition-colors hover:text-negative-400"
                onClick={asyncHandler(handleDisconnect)}
              >
                Disconnect
              </button>}
            </div>
          ) : !canQueryGoogle ? (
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
                    ? 'Generate a Google OAuth link for this project and have the client sign in with a Google account that already has access to the correct Search Console property.'
                    : 'Set Google OAuth client credentials first. Once configured, you can generate a consent link for this project domain.'}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {googleConfigured ? (
                    <Button type="button" variant="outline" size="sm" disabled={connecting} onClick={asyncHandler(handleConnect)}>
                      {connecting ? 'Opening\u2026' : 'Connect Google Search Console'}
                    </Button>
                  ) : (
                    <Button type="button" variant="outline" size="sm" asChild>
                      <Link to="/settings">Open Settings</Link>
                    </Button>
                  )}
                  {!googleConfigured && (
                    <p className="text-copy-13 text-muted">The same Google OAuth app credentials are shared across all projects.</p>
                  )}
                </div>
              </div>
            </Card>
          )}

          {/* ── DATA SECTIONS (shown first for connected projects) ── */}

          {(gscConn || showStoredReports) && (
           <GscLiveReport
             key={JSON.stringify([projectName, canUseLiveReport, gscConn?.id, gscConn?.propertyId, gscConn?.grantId, gscConn?.createdAt])}
             enabled={canUseLiveReport}
             projectName={projectName}
             website={gscConn?.propertyId && !isGscPlatformProperty(gscConn.propertyId) ? gscConn.propertyId : undefined}
           >
            {tab => <div className="min-w-0 space-y-5">
              {tab === 'performance' && <div data-gsc-report>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <div className="flex items-center gap-1.5">
                      <h3 ref={performanceHeading} tabIndex={-1} className="text-heading-16 text-primary">Search performance</h3>
                      <InfoTooltip text={`${gscComparisonBasisText(performanceDaily?.periodComparison)} The optional trend line shows the fitted direction. Click any day to filter the table below to that date. Query and page filters match case-insensitive substrings and run on Apply filters. Local filters and sorting examine up to ${EXPANDED_PERFORMANCE_LIMIT.toLocaleString()} matching rows.`} />
                    </div>
                    {/* The window ends where Google's data ends, not today.
                        Naming the real range is what stops a lagging tail
                        reading as a drop, and lets this be compared against
                        the Search Console UI, which anchors the same way. */}
                    {/* Optional at RUNTIME even though the DTO requires it: a
                        cached response from a server older than this field
                        must degrade to no label, never take the section down. */}
                    {performanceDaily?.window?.startDate && performanceDaily.window.endDate ? (
                      <p className="text-copy-13 text-secondary">
                        {trendSpanLabel({ date: performanceDaily.window.startDate }, { date: performanceDaily.window.endDate })}
                        {/* "data through X", never "Google is N days behind":
                            a zero-traffic day returns no row, so a quiet tail
                            is indistinguishable from an unpublished one. */}
                        {(performanceDaily.window.daysSinceLatestData ?? 0) > 0
                          && ` · latest data ${performanceDaily.window.daysSinceLatestData} day${performanceDaily.window.daysSinceLatestData === 1 ? '' : 's'} ago`}
                      </p>
                    ) : hasRange && !dailyRead.isPlaceholderData && <p className="text-copy-13 text-secondary">
                      {range.startDate && range.endDate ? trendSpanLabel({ date: range.startDate }, { date: range.endDate })
                        : range.startDate ? `From ${formatChartDateLabel(range.startDate)}` : `Through ${formatChartDateLabel(range.endDate)}`}
                    </p>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <MetricsWindowPicker
                      windows={GSC_WINDOWS}
                      value={hasRange || editingRange ? 'custom' : gscWindow}
                      onChange={next => {
                        if (next === 'custom') { setEditingRange(open => !open); return }
                        setEditingRange(false)
                        setGscWindow(next)
                        setRange(EMPTY_RANGE)
                        setDrillDay(null)
                        resetPages()
                      }}
                      label="Search Console time period"
                      formatOption={w => w === 'custom' ? 'Custom' : w === 'all' ? 'All' : w}
                    />
                    {performanceOpen && performanceDaily?.daily.length ? (
                      <label className="flex min-h-9 cursor-pointer items-center gap-2 text-label-13 text-secondary pointer-coarse:min-h-11">
                        <input type="checkbox" checked={showTrend} onChange={event => setShowTrend(event.target.checked)}
                          className="size-4 accent-mono-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400" />
                        Trend line
                      </label>
                    ) : null}
                    <TrendToggle expanded={performanceOpen} onChange={setPerformanceOpen} />
                  </div>
                </div>
                {editingRange && <GscCustomPeriod allowOpenRange range={range} apply={next => {
                  setRange(next)
                  setEditingRange(false)
                  setDrillDay(null)
                  resetPages()
                  performanceHeading.current?.focus()
                }} />}
                {(dailyRead.isFetching || coverageTrend.isPlaceholderData) && <p role="status" className="text-copy-13 text-secondary">Updating trend…</p>}
                {dailyRead.isError && <p role="alert" className="text-copy-14 text-negative">
                  Could not load the daily trend. <Button size="sm" variant="outline" onClick={() => void dailyRead.refetch()}>Retry</Button>
                </p>}
                {performanceOpen && dailyRead.isSuccess && !performanceDaily?.daily.length && (
                  <p className="report-empty">No daily readings in this period. Try a longer period or refresh search data.</p>
                )}

                {/* Search performance: the figures are the trend card's toggles, as in
                    Search Console, and the chart gives each metric its own axis, driven
                    by the daily aggregate endpoint so it reflects the whole window, not
                    the current page. The dashed fits come from the API. */}
                {performanceOpen && performanceDaily && performanceDaily.daily.length > 0 && (() => {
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
                  const availableKeys = [
                    ...GSC_CHART_METRICS.filter(m => totalFor(m.key) != null).map(m => m.key),
                    ...indexed.filter(m => m.figure.value != null).map(m => m.key),
                  ]
                  const selected = chartMetrics.filter(key => availableKeys.includes(key))
                  if (!selected.length && availableKeys.length) selected.push(availableKeys[0]!)
                  const byDate = new Map(daily.map((d) => [d.date, d]))
                  const coverageByDate = new Map(indexed.map((metric) => [metric.key, new Map(metric.figure.series.map((point) => [point.date, point.value]))]))
                  const lastPerformance = daily[daily.length - 1]!.date
                  const lastIndexed = indexed
                    .filter((metric) => selected.includes(metric.key))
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
                    ...GSC_CHART_METRICS.filter((m) => selected.includes(m.key)).map((m) => ({
                      dataKey: m.key,
                      label: m.label,
                      color: m.color,
                      axisId: m.key,
                      inverted: m.inverted,
                      formatValue: m.format,
                      trend: showTrend ? trends?.[m.key] ?? null : null,
                    })),
                    ...indexed.filter((metric) => selected.includes(metric.key)).map((metric) => ({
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
                    <ReportFrame className="mt-3 sm:[&_button[aria-pressed]]:mt-0 [&_button[aria-pressed]]:text-balance">
                      <TrendCard
                        frame="none"
                        name="Search performance figures"
                        compact
                        mode="compare"
                        groups={indexedGroup ? [performanceGroup, indexedGroup] : [performanceGroup]}
                        selected={selected}
                        // As in Search Console, pressing a figure adds or removes its
                        // line. The last one cannot be turned off: an empty chart is a
                        // dead end, not a state worth reaching.
                        onSelect={key => setChartMetrics(selected.includes(key as GscChartKey)
                          ? (selected.length === 1 ? selected : selected.filter(k => k !== key))
                          : [...selected, key as GscChartKey])}
                        chart={(
                          <MultiAxisTrendChart
                            height={180}
                            ariaLabel="Google search performance by day"
                            data={chartRows}
                            xKey="date"
                            series={series}
                            xTickFormatter={formatChartDateTick}
                            labelFormatter={formatChartDateLabel}
                            onSelectX={dailyRead.isPlaceholderData ? undefined : selectDay}
                            selectedX={drillDay}
                          />
                        )}
                      />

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
                    </ReportFrame>
                  )
                })()}

                <form className="mt-6 space-y-3" onSubmit={event => {
                  event.preventDefault()
                  setApplied(performanceFilters)
                  resetPages()
                }}>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <h3 className="text-heading-16 text-primary">Queries and pages</h3>
                    <InfoTooltip placement="bottom" text="Filters here narrow the rows. The trend and totals cover the selected period." />
                    {performanceRead.isSuccess && <span className="ml-auto text-label-13 tabular-nums text-secondary">{resultCount.toLocaleString()} {resultCount === 1 ? 'result' : 'results'}</span>}
                  </div>
                  <div className="grid grid-cols-2 flex-wrap items-center gap-2 sm:flex">
                    <DataTableSearch value={performanceFilters.query} className="min-w-32 flex-[1_1_9rem] sm:max-w-60 [&_input:placeholder-shown]:pr-2"
                      onChange={query => setPerformanceFilters(current => ({ ...current, query }))} label="Filter search queries" placeholder="Search query" />
                    <DataTableSearch value={performanceFilters.page} className="min-w-32 flex-[1_1_9rem] sm:max-w-60 [&_input:placeholder-shown]:pr-2"
                      onChange={page => setPerformanceFilters(current => ({ ...current, page }))} label="Filter page URLs" placeholder="Page URL" />
                    <select aria-label="Position" className={reportSelect} value={position} onChange={event => { setPosition(event.target.value); resetPages() }}>
                      <option value="">All positions</option>
                      <option value="3">Top 3</option>
                      <option value="10">Top 10</option>
                      <option value="beyond">Beyond 10</option>
                    </select>
                    <select aria-label="Filter the table to a single day" disabled={dailyRead.isPlaceholderData} className={`${reportSelect} sm:w-32`} value={drillDay ?? ''} onChange={event => selectDay(event.target.value)}>
                      <option value="">All dates</option>
                      {drillDay && !performanceDaily?.daily.some(day => day.date === drillDay) && <option value={drillDay}>{drillDay}</option>}
                      {performanceDaily?.daily.map(day => <option key={day.date} value={day.date}>{formatChartDateLabel(day.date)} · {day.clicks} clicks · {day.impressions} impressions</option>)}
                    </select>
                    <Button type="submit" size="sm" variant="outline">Apply filters</Button>
                    <Button type="button" size="sm" variant="ghost" onClick={clearPerformance}>Clear filters</Button>
                    <ReportSort {...performanceTable} className="col-span-2 sm:hidden" />
                  </div>
                </form>
                {expanded && performanceRead.data && (
                  <p className="mt-2 text-copy-13 text-secondary">
                    Sorting and position filters cover {performance.length.toLocaleString()} loaded rows of {performanceRead.data.totalMatching.toLocaleString()} matches (limit {EXPANDED_PERFORMANCE_LIMIT}).
                    {performanceRead.data.truncated && ' Narrow the query or URL to see other matches.'}
                  </p>
                )}
                {performanceRead.isError ? (
                  <p role="alert" className="mt-3 text-copy-14 text-negative">Could not load performance rows. <Button variant="outline" size="sm" onClick={() => void performanceRead.refetch()}>Retry</Button></p>
                ) : performanceRead.isPending || recoveringPage ? (
                  <p role="status" className="mt-3 text-copy-14 text-secondary">Loading results…</p>
                ) : performanceTable.rows.length ? (
                  <>
                    <ReportRows table={performanceTable} label="Queries and pages" rowKey={(row, i) => JSON.stringify([row.date, row.query, row.page, row.country, row.device, i])} />
                    <ReportPager {...performanceTable} visibleRows={performanceTable.rows.length} totalRows={resultCount} label={expanded ? 'matches' : 'rows'}
                      page={expanded ? performanceTable.page : serverPage} setPage={expanded ? performanceTable.setPage : setServerPage} />
                  </>
                ) : (
                  <p className="report-empty">No performance rows match the current filters yet.</p>
                )}
              </div>}

              {tab === 'coverage' && <div data-gsc-report>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <h3 className="text-heading-16 text-primary">Index coverage</h3>
                    <InfoTooltip text="Google's Indexing API is intended for eligible JobPosting and BroadcastEvent pages. Sitemap resubmission is the general-site bulk path." />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {canManage && coverage && coverage.notIndexed.length > 0 && (
                      <Button type="button" variant="outline" size="sm" disabled={requestingIndexing} onClick={() => void handleRequestIndexingAllUnindexed()}>
                        {requestingIndexing ? 'Requesting…' : `Request indexing for all (${coverage.notIndexed.length})`}
                      </Button>
                    )}
                    <Button type="button" variant="outline" size="sm" disabled={coverageRead.isFetching} onClick={() => {
                      void coverageRead.refetch()
                      void historyRead.refetch()
                      void losses.refetch()
                    }}>Reload saved coverage</Button>
                    {snapshots.length > 0 && <TrendToggle expanded={coverageOpen} onChange={setCoverageOpen} />}
                  </div>
                </div>
                {coverageRead.isError && <p role="alert" className="my-3 text-copy-14 text-negative">Could not load saved coverage.</p>}
                {coverage && coverage.summary.total > 0 ? (
                  <>
                    <div className="material-base my-4 p-4">
                      <div className="flex flex-wrap items-baseline gap-x-5 gap-y-2 text-copy-13 text-secondary">
                        <span><strong className="text-heading-24 tabular-nums text-primary">{coverage.summary.indexed.toLocaleString()}</strong> of {coverage.summary.total.toLocaleString()} inspected {coverage.summary.total === 1 ? 'page' : 'pages'} indexed</span>
                        <span>Indexed <strong className="text-primary">{formatPercent(coverage.summary.indexedShare, 'fraction')}</strong></span>
                        <span>Not indexed <strong className="text-primary">{formatPercent(coverage.summary.notIndexedShare, 'fraction')}</strong></span>
                        {coverageOpen && firstSnapshot && lastSnapshot && <span className="ml-auto">{firstSnapshot.date === lastSnapshot.date ? formatChartDateLabel(firstSnapshot.date) : trendSpanLabel(firstSnapshot, lastSnapshot)}</span>}
                      </div>
                      {coverageOpen && snapshots.length > 1 && <MultiAxisTrendChart data={snapshots} xKey="date" height={180}
                        ariaLabel="Indexed pages by snapshot" labelFormatter={formatChartDateLabel} xTickFormatter={formatChartDateTick}
                        series={[{ dataKey: 'indexed', label: 'Indexed pages', color: CHART_SERIES_COLORS[0], axisId: 'indexed', formatValue: value => value.toLocaleString() }]} />}
                      {historyRead.isError && <p role="alert" className="text-copy-13 text-secondary">Coverage history unavailable.</p>}
                      {coverageOpen && snapshots.length > 0 && <details className="mt-2 text-copy-13 text-secondary">
                        <summary className="cursor-pointer">Coverage history · {snapshots.length} {snapshots.length === 1 ? 'snapshot' : 'snapshots'}</summary>
                        <table className="data-table mt-3 tabular-nums">
                          <thead><tr><th>Date</th><th className="text-right">Indexed</th><th className="text-right">Not indexed</th></tr></thead>
                          <tbody>{snapshots.map(snapshot => <tr key={snapshot.date}><td>{snapshot.date}</td><td className="text-right">{snapshot.indexed.toLocaleString()}</td><td className="text-right">{snapshot.notIndexed.toLocaleString()}</td></tr>)}</tbody>
                        </table>
                      </details>}
                    </div>
                    <WorkspaceTabs id={coverageTabsId} label="Coverage status" value={coverageTab}
                      onChange={next => {
                        setCoverageTab(next)
                        setSelectedReason('')
                        coverageTable.setQuery('')
                        lossTable.setQuery('')
                      }}
                      className="mb-3 flex flex-wrap gap-2" tabClassName="min-h-8 rounded-md border px-3 text-label-13 pointer-coarse:min-h-11"
                      activeTabClassName="border-strong bg-surface-active text-primary"
                      inactiveTabClassName="border-default text-secondary hover:bg-surface-hover"
                      options={[
                        ['all', `All (${coverage.summary.total})`],
                        ['indexed', `Indexed (${coverage.summary.indexed})`],
                        ['notIndexed', `Not indexed (${coverage.summary.notIndexed})`],
                        ['deindexed', `Deindexed (${coverage.summary.deindexed})`],
                      ]} />
                    <div id={`${coverageTabsId}-panel`} role="tabpanel" aria-labelledby={`${coverageTabsId}-${coverageTab}`}>
                      <div className="flex flex-wrap items-center gap-2">
                        <DataTableSearch className="min-w-0 grow sm:max-w-72" label="Search coverage URLs" placeholder="Search URL" value={activeCoverage.query} onChange={activeCoverage.setQuery} />
                        {coverageTab !== 'deindexed' && <select className={`${reportSelect} sm:max-w-80`} value={selectedReason} aria-label="Coverage reason"
                          onChange={event => { setSelectedReason(event.target.value); coverageTable.setPage(1) }}>
                          <option value="">All reasons</option>
                          {[...new Set([...coverageRows.map(row => row.coverageState ?? 'Unknown'), ...(selectedReason ? [selectedReason] : [])])].sort().map(reason => {
                            const match = groups.find(item => item.reason === reason)
                            return <option key={reason} value={reason}>{reason}{coverageTab === 'notIndexed' && match ? ` (${match.count})` : ''}</option>
                          })}
                        </select>}
                        {canManage && coverageTab === 'notIndexed' && group && (
                          <Button variant="outline" size="sm" disabled={requestingIndexing} onClick={() => void handleRequestIndexing(group.urls.map(row => row.url))}>
                            Request indexing for reason ({group.count})
                          </Button>
                        )}
                        <ReportSort {...activeCoverage} />
                        <Button type="button" variant="ghost" size="sm" onClick={() => { activeCoverage.setQuery(''); setSelectedReason('') }}>Clear filters</Button>
                        <span className="ml-auto text-label-13 tabular-nums text-secondary">{activeCoverage.totalRows.toLocaleString()} {activeCoverage.totalRows === 1 ? 'result' : 'results'}</span>
                      </div>
                      {coverageTab === 'deindexed' && <p className="mt-3 text-copy-13 text-secondary">Previously indexed pages that lost coverage in the latest inspection.</p>}
                      {!activeCoverage.totalRows ? <p className="report-empty">No matching URLs in this category.</p>
                        : coverageTab === 'deindexed' ? <ReportRows table={lossTable} label="Recent indexing losses" rowKey={row => row.url} />
                        : <ReportRows table={coverageTable} label="Index coverage" rowKey={row => row.id}
                            actions={canManage && coverageTab === 'notIndexed' ? row => (
                              <Button size="sm" variant="ghost" disabled={requestingIndexing} onClick={() => void handleRequestIndexing([row.url])}>Index</Button>
                            ) : undefined} />}
                      <ReportPager {...activeCoverage} label="URLs" visibleRows={activeCoverage.rows.length} />
                    </div>
                  </>
                ) : !coverageRead.isError && (
                  <p className="report-empty">{coverageRead.isPending ? 'Loading coverage data…' : 'No coverage data yet. Inspect your sitemap to populate this view.'}</p>
                )}
                {(!coverage?.summary.total || coverageTab === 'deindexed') && exactLossTable.totalRows > 0 && (
                  <details className="my-3 text-copy-13 text-secondary">
                    <summary className="cursor-pointer">Indexing losses by exact inspected URL ({exactLossTable.totalRows})</summary>
                    <p className="my-2">These transitions keep different spellings of a URL separate.</p>
                    <ReportSort {...exactLossTable} />
                    <ReportRows table={exactLossTable} label="Exact URL indexing losses" rowKey={row => row.url} />
                    <ReportPager {...exactLossTable} label="URLs" visibleRows={exactLossTable.rows.length} />
                  </details>
                )}
              </div>}

              {/* Keep accepted submissions across tabs until the report's grant or property changes. */}
              {!publicDemo && <div hidden={tab !== 'sitemaps'}>
              <SitemapsCard
                engine="Google"
                readOnly={!canManage}
                data={sitemapCoverage.isError ? null : sitemapCoverage.isPending && sitemapCoverage.fetchStatus !== 'idle' ? undefined : (sitemapCoverage.data?.google ?? null)}
                loadError={sitemapCoverage.isError ? describeError(sitemapCoverage.error) : null}
                label={(url) => sitemapPathLabel(url, gscConn?.propertyId)}
                canSubmit={canSubmitSitemaps}
                submitBlocked={gscConn ? (
                  <>
                    <InfoTooltip tone="caution" label="Read-only access" text="Canonry's Google access can read Search Console but not submit sitemaps. Reconnect to allow submitting." />
                    {canQueryGoogle && <Button type="button" variant="outline" size="sm" onClick={asyncHandler(handleConnect)}>Reconnect</Button>}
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
                bulk={canManage && topLevelSitemaps.length > 0 ? (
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
              </div>}

              {tab === 'inspections' && canManage && (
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
                    aria-label="URL for a new inspection"
                    placeholder="https://example.com/page"
                    value={inspectionUrl}
                    onChange={(e) => setInspectionUrl(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && gscConn?.propertyId && void handleInspect()}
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
              )}

              {tab === 'inspections' && <div>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-heading-16 text-primary">Inspection log</h3>
                  <Button type="button" variant="outline" size="sm" disabled={inspected.isFetching} onClick={() => void inspected.refetch()}>Refresh history</Button>
                </div>
                <form className="my-3 flex flex-wrap items-end gap-2" onSubmit={event => {
                  event.preventDefault()
                  setExactUrl(inspectionFilterUrl.trim())
                  setInspectionState('')
                  setReferrer('')
                  inspectionTable.setQuery('')
                }}>
                  <label className="flex min-w-0 max-w-full flex-col gap-1 text-label-13 text-secondary">
                    Filter exact URL
                    <input className={`${reportSelect} w-80`} type="text" placeholder="https://example.com/page" value={inspectionFilterUrl} onChange={event => setInspectionFilterUrl(event.target.value)} />
                  </label>
                  <Button type="submit" size="sm" variant="outline">Apply filter</Button>
                  <span className="min-w-0 text-copy-13 text-secondary [overflow-wrap:anywhere]">Latest {INSPECTION_LIMIT} saved inspections{exactUrl && ` for ${exactUrl}`}</span>
                </form>
                <div className="flex flex-wrap items-center gap-2">
                  <DataTableSearch label="Search inspection URLs" className="min-w-0 max-w-full" placeholder="Search URL" value={inspectionTable.query} onChange={inspectionTable.setQuery} />
                  <select className={reportSelect} aria-label="Indexing state" value={inspectionState} onChange={event => { setInspectionState(event.target.value); inspectionTable.setPage(1) }}>
                    <option value="">All states</option>
                    {[...new Set(inspections.map(row => row.indexingState).filter(Boolean))].map(state => <option key={state} value={state ?? ''}>{state}</option>)}
                  </select>
                  <select className={`${reportSelect} sm:max-w-64`} aria-label="Referring URL" value={referrer} onChange={event => { setReferrer(event.target.value); inspectionTable.setPage(1) }}>
                    <option value="">All referring URLs</option>
                    {[...new Set(inspections.flatMap(row => row.referringUrls ?? []))].map(url => <option key={url} value={url}>{url}</option>)}
                  </select>
                  <ReportSort {...inspectionTable} />
                  <Button variant="ghost" size="sm" onClick={() => {
                    setInspectionFilterUrl('')
                    setExactUrl('')
                    setInspectionState('')
                    setReferrer('')
                    inspectionTable.setQuery('')
                  }}>Clear filters</Button>
                  {inspected.isSuccess && <span className="ml-auto text-label-13 text-secondary">{inspectionTable.totalRows} {inspectionTable.totalRows === 1 ? 'result' : 'results'}</span>}
                </div>
                {inspected.isError ? <p role="alert" className="mt-3 text-copy-14 text-negative">Could not read inspections. Refresh history to retry.</p>
                  : inspected.isPending ? <p role="status" className="mt-3 text-copy-14 text-secondary">Loading history…</p>
                  : !inspectionTable.totalRows ? <p className="report-empty">No matching inspections.</p>
                  : <>
                    <ReportRows table={inspectionTable} label="Inspection log" rowKey={row => row.id} />
                    <ReportPager {...inspectionTable} visibleRows={inspectionTable.rows.length} label="inspections" />
                  </>}
              </div>}
            </div>}
           </GscLiveReport>
          )}

          {/* ── SETUP SECTION (at bottom, collapsible for connected projects) ── */}
          {gscConn && canManage && (
            <>
              <div className="border-t border-default pt-3">
                <button
                  type="button"
                  className="flex w-full items-center gap-2 text-left"
                  onClick={() => {
                    if (!setupExpanded && canQueryGoogle) void loadProperties(gscConn)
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
                  <div className={canQueryGoogle ? 'grid gap-3 xl:grid-cols-2' : undefined}>
                    {canQueryGoogle && <Card className="surface-card">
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
                    </Card>}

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
                          <p className="text-copy-13 text-caution-400">{canQueryGoogle ? 'Select a Search Console property before queueing a sync.' : 'Ask an administrator to select a Search Console property.'}</p>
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
