import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import {
  rankedDomain,
  RunKinds,
  TrendSurfaces,
  type TrendsResponse,
} from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameBacklinksDomains } from '@canonry/canonry-api-client'

import { usePageChoice } from '../../hooks/use-page-choice.js'
import { useAccount } from '../../contexts/account-context.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { isTerminalRunStatus } from '../../lib/run-tracker-store.js'
import { safeExternalUrl } from '../../lib/safe-url.js'
import { cn } from '../../lib/utils.js'
import {
  ApiError,
  fetchBacklinksStatus,
  fetchBacklinkSummary,
  fetchLatestReleaseSync,
  fetchProjectRuns,
  fetchRunDetail,
  fetchTrends,
  heyClient,
  invokeWeb,
  isEmbed,
  isPublicDemo,
  triggerBacklinkExtract,
  triggerReleaseSync,
  type ApiRun,
  type BacklinkDomainDto,
  type BacklinkListResponse,
  type BacklinksInstallStatusDto,
  type BacklinkSummaryDto,
  type CcReleaseSyncDto,
} from '../../api.js'
import {
  CartesianGrid,
  CHART_AXIS_STROKE,
  CHART_AXIS_TICK,
  CHART_GRID_STROKE,
  CHART_NEUTRAL,
  ComposedChart,
  connectNullsPolicy,
  Line,
  RechartsTooltip,
  ResponsiveContainer,
  v8TooltipClassName,
  XAxis,
  YAxis,
} from '../shared/ChartPrimitives.js'
import { Button } from '../ui/button.js'
import { DataTableSearch, ShowMoreRows } from '../shared/DataTableControls.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { PageHead } from './page-head.js'
import { prefersReducedMotion } from '../../lib/reduced-motion.js'

const INITIAL_ROWS = 10
const SHOW_MORE_STEP = 100

type BacklinkMetric = 'score' | 'sites'
type BacklinkListTab = 'all' | 'new' | 'gone'

function publicPath(path: string): string {
  if (typeof window === 'undefined') return path
  const base = window.__CANONRY_CONFIG__?.basePath?.replace(/\/$/, '') ?? ''
  return `${base}${path}`
}

function capitalizeWord(word: string): string {
  return word ? word.charAt(0).toUpperCase() + word.slice(1).toLowerCase() : word
}

/**
 * Formats a Common Crawl release id like `cc-main-2026-sep-oct-nov` into
 * `'Sep to Nov'` (appending the year when outside the current year; no dashes).
 */
function formatReleaseName(release: string): string {
  const match = /^cc-main-(\d{4})-([a-z]+)-[a-z]+-([a-z]+)$/i.exec(release.trim())
  if (!match) return release
  const year = Number(match[1])
  const start = capitalizeWord(match[2]!)
  const end = capitalizeWord(match[3]!)
  const suffix = year === new Date().getFullYear() ? '' : ` ${year}`
  return `${start} to ${end}${suffix}`
}

/** Formats a release date (`YYYY-MM-DD`) or release id into a short month (`'Oct'` or `'Oct 2025'`). */
function formatReleaseMonth(dateOrRelease: string): string {
  const releaseMatch = /^cc-main-(\d{4})-[a-z]+-[a-z]+-([a-z]+)$/i.exec(dateOrRelease.trim())
  if (releaseMatch) {
    const year = Number(releaseMatch[1])
    const month = capitalizeWord(releaseMatch[2]!)
    return year === new Date().getFullYear() ? month : `${month} ${year}`
  }
  const dateMatch = /^(\d{4})-(\d{2})/.exec(dateOrRelease.trim())
  if (!dateMatch) return dateOrRelease
  const year = Number(dateMatch[1])
  const probe = new Date(`${dateMatch[1]}-${dateMatch[2]}-15T12:00:00Z`)
  if (Number.isNaN(probe.getTime())) return dateOrRelease
  return probe.toLocaleDateString('en-US', {
    month: 'short',
    ...(year === new Date().getFullYear() ? {} : { year: 'numeric' }),
    timeZone: 'UTC',
  })
}

function findActiveExtractRun(runs: ApiRun[]): ApiRun | null {
  const inFlight = runs.filter(
    (r) => r.kind === RunKinds['backlink-extract'] && !isTerminalRunStatus(r.status),
  )
  if (inFlight.length === 0) return null
  return inFlight.reduce((a, b) => (a.createdAt > b.createdAt ? a : b))
}

function isRunningSync(sync: CcReleaseSyncDto | null): boolean {
  return Boolean(
    sync && (sync.status === 'queued' || sync.status === 'downloading' || sync.status === 'querying'),
  )
}

async function fetchDomains(
  projectName: string,
  opts: { limit: number; offset: number; q?: string; change?: BacklinkListTab },
): Promise<BacklinkListResponse> {
  return invokeWeb<BacklinkListResponse>(() =>
    getApiV1ProjectsByNameBacklinksDomains({
      client: heyClient,
      path: { name: projectName },
      query: {
        excludeCrawlers: '1',
        limit: String(opts.limit),
        offset: String(opts.offset),
        ...(opts.q ? { q: opts.q } : {}),
        ...(opts.change && opts.change !== 'all' ? { change: opts.change } : {}),
      },
    }),
  )
}

export function BacklinksSection({ projectName, projectDomain }: { projectName: string; projectDomain?: string }) {
  const publicDemo = isPublicDemo()
  const embedded = isEmbed()
  const { canWrite } = useAccount()
  const canEdit = canWrite && !embedded && !publicDemo

  const [summary, setSummary] = useState<BacklinkSummaryDto | null>(null)
  const [trend, setTrend] = useState<TrendsResponse | null>(null)
  const [latestSync, setLatestSync] = useState<CcReleaseSyncDto | null>(null)
  const [installStatus, setInstallStatus] = useState<BacklinksInstallStatusDto | null>(null)
  const [activeRun, setActiveRun] = useState<ApiRun | null>(null)
  const [justCompletedRun, setJustCompletedRun] = useState<ApiRun | null>(null)
  const [loading, setLoading] = useState(true)
  /** Why the summary could not be read. A failed read is not a site no release was read for. */
  const [loadError, setLoadError] = useState<string | null>(null)
  const [extracting, setExtracting] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [selectedMetric, setSelectedMetric] = usePageChoice<BacklinkMetric>('backlinksShow', 'score', ['score', 'sites'])
  const [activeTab, setActiveTab] = usePageChoice<BacklinkListTab>('backlinksList', 'all', ['all', 'new', 'gone'])
  // `null` when a count could not be read: its tab stays, without a number.
  const [newTotal, setNewTotal] = useState<number | null>(0)
  const [goneTotal, setGoneTotal] = useState<number | null>(0)

  const [searchInput, setSearchInput] = useState('')
  const [debouncedQuery, setDebouncedQuery] = useState('')
  const [rows, setRows] = useState<BacklinkDomainDto[]>([])
  const [listTotal, setListTotal] = useState(0)
  const [listLoading, setListLoading] = useState(true)
  // Set only when the list itself did not load, so an unread list never says that no site links here.
  const [listError, setListError] = useState<string | null>(null)
  const [listAttempt, setListAttempt] = useState(0)
  const [loadingMore, setLoadingMore] = useState(false)
  /** Counts the lists asked for, so rows that arrive for an earlier one are dropped. */
  const listRef = useRef(0)

  const tabsId = useId()
  const numbersId = useId()
  const tableBodyRef = useRef<HTMLTableSectionElement>(null)
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const pendingFocusIndexRef = useRef<number | null>(null)

  // Debounce search input so each keystroke does not fire a backend query.
  useEffect(() => {
    const trimmed = searchInput.trim()
    if (trimmed === '') {
      setDebouncedQuery('')
      return
    }
    const timer = window.setTimeout(() => setDebouncedQuery(trimmed), 250)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  const loadSummaryAndTrends = useCallback(async () => {
    setLoading(true)
    setError(null)
    setLoadError(null)
    try {
      const [sync, sum, releases, runs, status] = await Promise.all([
        fetchLatestReleaseSync().catch(() => null),
        fetchBacklinkSummary(projectName, { excludeCrawlers: true }),
        fetchTrends(projectName, { surface: TrendSurfaces.backlinks }).catch(() => null),
        fetchProjectRuns(projectName).catch(() => [] as ApiRun[]),
        fetchBacklinksStatus().catch(() => null),
      ])
      setLatestSync(sync)
      setSummary(sum)
      setTrend(releases)
      setInstallStatus(status)
      setActiveRun(findActiveExtractRun(runs))
    } catch (err) {
      setSummary(null)
      setLoadError(extractErrorMessage(err))
    } finally {
      setLoading(false)
    }
  }, [projectName])

  useEffect(() => {
    void loadSummaryAndTrends()
  }, [loadSummaryAndTrends])

  const group = trend?.groups.find((g) => g.key === 'backlinks')
  const domainAuthorityFigure = group?.figures.find((f) => f.key === 'domain-authority')
  const referringDomainsFigure = group?.figures.find((f) => f.key === 'referring-domains')
  const releaseSeries = referringDomainsFigure?.series ?? []
  const hasMultipleReleases = releaseSeries.length > 1

  // Probe New and Gone counts when 2+ releases exist so empty tabs stay hidden.
  useEffect(() => {
    if (!summary || !hasMultipleReleases) {
      setNewTotal(0)
      setGoneTotal(0)
      return
    }
    let cancelled = false
    void Promise.all([
      fetchDomains(projectName, { limit: 1, offset: 0, change: 'new' }).catch(() => null),
      fetchDomains(projectName, { limit: 1, offset: 0, change: 'gone' }).catch(() => null),
    ]).then(([newRes, goneRes]) => {
      if (cancelled) return
      setNewTotal(newRes?.total ?? null)
      setGoneTotal(goneRes?.total ?? null)
    })
    return () => { cancelled = true }
  }, [projectName, summary, hasMultipleReleases])

  // Fall back to `all` if the active diff tab has no items.
  const effectiveTab: BacklinkListTab = useMemo(() => {
    if (activeTab === 'new' && (!hasMultipleReleases || newTotal === 0)) return 'all'
    if (activeTab === 'gone' && (!hasMultipleReleases || goneTotal === 0)) return 'all'
    return activeTab
  }, [activeTab, hasMultipleReleases, newTotal, goneTotal])

  // Fetch initial 10 rows whenever project, tab, summary, or debounced query changes.
  useEffect(() => {
    listRef.current += 1
    setLoadingMore(false)
    if (!summary) {
      setRows([])
      setListTotal(0)
      return
    }
    let cancelled = false
    setListLoading(true)
    setListError(null)
    fetchDomains(projectName, {
      limit: INITIAL_ROWS,
      offset: 0,
      q: debouncedQuery || undefined,
      change: effectiveTab,
    })
      .then((res) => {
        if (cancelled) return
        setRows(res.rows)
        setListTotal(res.total)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        if (err instanceof ApiError && err.code === 'NOT_FOUND') {
          setRows([])
          setListTotal(0)
          return
        }
        setRows([])
        setListTotal(0)
        setListError(extractErrorMessage(err))
      })
      .finally(() => {
        if (!cancelled) setListLoading(false)
      })
    return () => { cancelled = true }
  }, [projectName, summary, effectiveTab, debouncedQuery, listAttempt])

  // Move focus to the first newly revealed row after "Show all" / "Show 100 more".
  useEffect(() => {
    const focusIndex = pendingFocusIndexRef.current
    if (focusIndex === null) return
    if (rows.length <= focusIndex) return
    pendingFocusIndexRef.current = null
    const rowEl = tableBodyRef.current?.querySelectorAll<HTMLTableRowElement>('tr')[focusIndex]
    const focusable = rowEl?.querySelector<HTMLElement>('a, button')
    focusable?.focus()
  }, [rows.length])

  // Poll active extract run until terminal.
  useEffect(() => {
    if (!activeRun) return
    const runId = activeRun.id
    let cancelled = false
    const tick = async () => {
      try {
        const detail = await fetchRunDetail(runId)
        if (cancelled) return
        if (isTerminalRunStatus(detail.status)) {
          setActiveRun(null)
          setJustCompletedRun(detail)
          await loadSummaryAndTrends()
        } else {
          setActiveRun((prev) => (prev?.id === detail.id ? { ...prev, ...detail } : prev))
        }
      } catch {
        // Ignore transient polling failures; next tick retries.
      }
    }
    const interval = window.setInterval(() => { void tick() }, 3000)
    return () => {
      cancelled = true
      window.clearInterval(interval)
    }
  }, [activeRun, loadSummaryAndTrends])

  // Poll workspace release sync while running.
  useEffect(() => {
    if (!isRunningSync(latestSync)) return
    let cancelled = false
    const tick = async () => {
      try {
        const next = await fetchLatestReleaseSync()
        if (cancelled) return
        setLatestSync(next)
        if (next && !isRunningSync(next)) {
          await loadSummaryAndTrends()
        }
      } catch {
        // Ignore transient polling failures.
      }
    }
    const interval = window.setInterval(() => { void tick() }, 3000)
    return () => {
      cancelled = true
      window.clearInterval(interval)
    }
  }, [latestSync, loadSummaryAndTrends])

  async function handleReadNewestRelease() {
    if (!canEdit || extracting || activeRun || isRunningSync(latestSync)) return
    setExtracting(true)
    setError(null)
    try {
      const hasReadySync = latestSync?.status === 'ready'
      if (!hasReadySync) {
        const sync = await triggerReleaseSync()
        setLatestSync(sync)
      } else {
        const run = await triggerBacklinkExtract(projectName)
        setActiveRun(run)
      }
    } catch (err) {
      setError(extractErrorMessage(err))
    } finally {
      setExtracting(false)
    }
  }

  async function handleShowMore() {
    if (loadingMore) return
    const nextBatch = Math.min(SHOW_MORE_STEP, Math.max(0, listTotal - rows.length))
    if (nextBatch <= 0) return
    const prevLength = rows.length
    const list = listRef.current
    setLoadingMore(true)
    try {
      const res = await fetchDomains(projectName, {
        limit: nextBatch,
        offset: prevLength,
        q: debouncedQuery || undefined,
        change: effectiveTab,
      })
      if (list !== listRef.current) return
      pendingFocusIndexRef.current = prevLength
      setRows((prev) => [...prev, ...res.rows])
      setListTotal(res.total)
    } catch (err) {
      if (list === listRef.current) setError(`Could not load more linking sites: ${extractErrorMessage(err)}`)
    } finally {
      if (list === listRef.current) setLoadingMore(false)
    }
  }

  function handleShowFewer() {
    setRows((prev) => prev.slice(0, INITIAL_ROWS))
    queueMicrotask(() => moreButtonRef.current?.focus())
  }

  const domainLabel = summary?.targetDomain ?? (projectDomain || projectName)
  // A release lists whole domains. A site on a subdomain has its domain's score, one on a shared platform
  // has none, and neither has its links listed, so a 0 there is a count nobody made.
  const scoredDomain = rankedDomain(domainLabel)
  const linksCounted = scoredDomain === domainLabel || (summary?.totalLinkingDomains ?? 0) > 0
  const scoreName = scoredDomain && scoredDomain !== domainLabel ? `Domain authority of ${scoredDomain}` : 'Domain authority'
  const runningSync = isRunningSync(latestSync)
  const runningRelease = latestSync?.release ? formatReleaseName(latestSync.release) : summary?.release ? formatReleaseName(summary.release) : 'newest'
  const showRunningLine = Boolean(activeRun || runningSync)

  // Chart data preparation: one unbroken line per release.
  const daSeries = useMemo(
    () => (domainAuthorityFigure?.series ?? []).map((pt) => ({
      date: pt.date,
      label: pt.label ?? formatReleaseName(pt.date),
      value: pt.value,
    })),
    [domainAuthorityFigure],
  )
  const sitesSeries = useMemo(
    () => (referringDomainsFigure?.series ?? []).map((pt) => ({
      date: pt.date,
      label: pt.label ?? formatReleaseName(pt.date),
      value: pt.value,
    })),
    [referringDomainsFigure],
  )

  const daMeasured = daSeries.filter((p) => p.value !== null)
  const sitesMeasured = linksCounted ? sitesSeries.filter((p) => p.value !== null) : []
  const daInteractive = daMeasured.length >= 2
  const sitesInteractive = sitesMeasured.length >= 2
  const activeMetric: BacklinkMetric =
    selectedMetric === 'score' && daInteractive
      ? 'score'
      : selectedMetric === 'sites' && sitesInteractive
        ? 'sites'
        : daInteractive
          ? 'score'
          : sitesInteractive
            ? 'sites'
            : selectedMetric

  const currentDomainAuthority = summary?.domainAuthority ?? null
  const prevDaReading = daMeasured.length >= 2 ? daMeasured[daMeasured.length - 2] : undefined
  const prevSitesReading = sitesMeasured.length >= 2 ? sitesMeasured[sitesMeasured.length - 2] : undefined

  const daBase = useMemo(() => {
    if (currentDomainAuthority === null) return scoredDomain ? 'Comes with the next release' : 'Only whole domains are ranked'
    if (trend === null) return 'out of 100'
    if (!prevDaReading || prevDaReading.value === null) return 'out of 100, first reading'
    const mon = formatReleaseMonth(prevDaReading.date)
    if (prevDaReading.value === currentDomainAuthority) return `out of 100, same as ${mon}`
    return `out of 100, was ${prevDaReading.value} in ${mon}`
  }, [currentDomainAuthority, prevDaReading, scoredDomain, trend])

  const sitesBase = useMemo(() => {
    if (!summary || trend === null) return ''
    if (!prevSitesReading || prevSitesReading.value === null) return 'First reading'
    const mon = formatReleaseMonth(prevSitesReading.date)
    if (prevSitesReading.value === summary.totalLinkingDomains) return `Same as ${mon}`
    return `Was ${prevSitesReading.value.toLocaleString('en-US')} in ${mon}`
  }, [summary, prevSitesReading, trend])

  const prevReleaseMonth = useMemo(() => {
    if (releaseSeries.length < 2) return null
    const prev = releaseSeries[releaseSeries.length - 2]
    return prev ? formatReleaseMonth(prev.date) : null
  }, [releaseSeries])

  const daDomainAuthorityPoint = daSeries.length > 0 ? daSeries : []
  const activeChartSeries = activeMetric === 'score' ? daDomainAuthorityPoint : sitesSeries
  const activeChartMeasuredCount = activeMetric === 'score' ? daMeasured.length : sitesMeasured.length
  const chartTickLabels = useMemo(
    () => new Map(activeChartSeries.map((pt) => [pt.date, pt.label])),
    [activeChartSeries],
  )
  const animateChart = !prefersReducedMotion()

  const daHelpText = 'Canonry’s own score: where this site stands among every site in Common Crawl’s ranking by links, from 0 to 100 on a log scale. Moz, Ahrefs and Semrush each count their own, so their numbers differ'

  const listTabs: ReadonlyArray<{ key: BacklinkListTab; label: string; count: number | null }> = useMemo(() => {
    if (!summary) return []
    const items: Array<{ key: BacklinkListTab; label: string; count: number | null }> = [
      { key: 'all', label: 'All', count: summary.totalLinkingDomains },
    ]
    if (hasMultipleReleases && newTotal !== 0) {
      items.push({ key: 'new', label: 'New', count: newTotal })
    }
    if (hasMultipleReleases && goneTotal !== 0) {
      items.push({ key: 'gone', label: 'Gone', count: goneTotal })
    }
    return items
  }, [summary, hasMultipleReleases, newTotal, goneTotal])

  const partNote = useMemo(() => {
    if (!summary) return undefined
    if (effectiveTab === 'new' && prevReleaseMonth) {
      return `Not in the release of ${prevReleaseMonth}`
    }
    if (effectiveTab === 'gone' && prevReleaseMonth) {
      return `In the release of ${prevReleaseMonth} and not in this one`
    }
    if (effectiveTab === 'all' && !debouncedQuery && summary.totalLinkingDomains > listTotal && listTotal > 0) {
      return `The ${listTotal.toLocaleString('en-US')} with the most pages`
    }
    return undefined
  }, [summary, effectiveTab, prevReleaseMonth, debouncedQuery, listTotal])

  const showSearchBox = Boolean(
    searchInput.trim().length > 0
    || (summary && (summary.totalLinkingDomains > INITIAL_ROWS || listTotal > INITIAL_ROWS)),
  )

  return (
    <section aria-label="Backlinks" className="min-w-0 space-y-8">
      <PageHead line={[domainLabel, summary && `Common Crawl, ${formatReleaseName(summary.release)}`]} />
      {showRunningLine && (
        <p className="text-copy-14 text-secondary" role="status">
          Reading the {runningRelease} release
        </p>
      )}

      {error && (
        <p role="alert" className="text-copy-14 text-negative">
          {error}
        </p>
      )}

      {justCompletedRun?.status === 'failed' && !activeRun && (
        <p role="alert" className="text-copy-14 text-negative">
          Reading the newest release failed. Try again when ready.
        </p>
      )}

      {loading ? (
        <div className="space-y-6" aria-busy="true" aria-live="polite">
          <div className="flex gap-10 border-b border-(--line-row) pb-6">
            <div className="h-28 w-36 rounded-lg bg-(--row-fill)" />
            <div className="h-28 w-36 rounded-lg bg-(--row-fill)" />
          </div>
          <div className="h-[280px] rounded-lg bg-(--row-fill)" />
        </div>
      ) : loadError ? (
        <div role="alert" className="border-t border-(--line-row) py-10">
          <h2 className="text-heading-18 text-primary">Backlinks could not load</h2>
          <p className="mt-1 text-copy-15 text-secondary">{loadError}</p>
          <Button type="button" variant="outline" className="mt-4 h-10 rounded-lg px-4 text-copy-15-strong" onClick={() => { void loadSummaryAndTrends() }}>
            Retry
          </Button>
        </div>
      ) : !summary ? (
        <div className="empty grid min-h-[260px] content-center justify-items-start gap-2 border-t border-(--line-row) py-10">
          <h2 className="text-heading-18 text-primary">No release read yet</h2>
          <p className="max-w-lg text-copy-15 text-secondary">
            Canonry looks up who links to this site each time a new public copy of the web comes out, about once a month
          </p>
          {canEdit && (
            installStatus && !installStatus.duckdbInstalled ? (
              <a
                href={publicPath('/settings#backlinks')}
                className="mt-3 inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-accent px-4 text-copy-15-strong text-on-inverse transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11"
              >
                Read the newest release
              </a>
            ) : (
              <button
                type="button"
                disabled={extracting || Boolean(activeRun) || runningSync}
                onClick={asyncHandler(handleReadNewestRelease)}
                className="mt-3 inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-accent px-4 text-copy-15-strong text-on-inverse transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50 pointer-coarse:min-h-11"
              >
                {activeRun || runningSync ? 'Reading release…' : extracting ? 'Starting…' : 'Read the newest release'}
              </button>
            )
          )}
        </div>
      ) : (
        <>
          <div>
            <div data-numbers="" className="tabs flex flex-col border-b border-(--line-row) min-[960px]:flex-row min-[960px]:items-end">
              <div
                role={daInteractive || sitesInteractive ? 'tablist' : undefined}
                aria-label="Backlinks figures"
                className="flex flex-wrap items-stretch gap-x-8 gap-y-3 min-[1400px]:gap-x-12"
              >
                {/* Domain authority ring */}
                <div
                  className={cn(
                    'tab relative grid min-w-[152px] min-[1400px]:min-w-[184px] grid-rows-[auto_1fr_auto] items-center justify-items-start pb-6 pr-2 text-left',
                    (daInteractive || sitesInteractive) && "after:content-[''] after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:transition-colors after:duration-150",
                    daInteractive && activeMetric === 'score'
                      ? 'after:bg-(--color-text-primary)'
                      : daInteractive
                        ? 'after:bg-transparent hover:after:bg-(--line-control)'
                        : 'after:bg-transparent',
                  )}
                >
                  <span className="k flex min-h-6 items-center gap-1.5 self-start text-copy-15 font-medium text-secondary">
                    <InfoTooltip trigger="word" text={daHelpText}>
                      <span className={activeMetric === 'score' && daInteractive ? 'text-primary' : 'text-secondary'}>
                        {scoreName}
                      </span>
                    </InfoTooltip>
                  </span>
                  {daInteractive ? (
                    <button
                      type="button"
                      id={`${numbersId}-tab-score`}
                      role="tab"
                      aria-selected={activeMetric === 'score'}
                      aria-controls={`${numbersId}-panel`}
                      aria-label={`${scoreName} ${currentDomainAuthority !== null ? `${currentDomainAuthority} out of 100` : 'Not measured'}`}
                      onClick={() => setSelectedMetric('score')}
                      className="block w-full cursor-pointer text-left focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-[6px] focus-visible:outline-(--you)"
                    >
                      <DomainAuthorityValue score={currentDomainAuthority} release={summary.release} />
                    </button>
                  ) : (
                    <DomainAuthorityValue score={currentDomainAuthority} release={summary.release} />
                  )}
                  <span className="b mt-1 block min-h-6 self-end whitespace-nowrap text-copy-14 text-secondary">
                    {daBase}
                  </span>
                </div>

                {/* Sites linking to you */}
                {sitesInteractive ? (
                  <button
                    type="button"
                    id={`${numbersId}-tab-sites`}
                    role="tab"
                    aria-selected={activeMetric === 'sites'}
                    aria-controls={`${numbersId}-panel`}
                    aria-label={`Sites linking to you ${summary.totalLinkingDomains.toLocaleString('en-US')}`}
                    onClick={() => setSelectedMetric('sites')}
                    className={cn(
                      'tab relative grid min-w-[152px] min-[1400px]:min-w-[184px] cursor-pointer grid-rows-[auto_1fr_auto] items-center justify-items-start pb-6 pr-2 text-left focus-visible:rounded-lg focus-visible:outline-2 focus-visible:outline-offset-[6px] focus-visible:outline-(--you)',
                      "after:content-[''] after:absolute after:inset-x-0 after:-bottom-px after:h-0.5 after:transition-colors after:duration-150",
                      activeMetric === 'sites'
                        ? 'after:bg-(--color-text-primary)'
                        : 'after:bg-transparent hover:after:bg-(--line-control)',
                    )}
                  >
                    <span className={cn('k flex min-h-6 items-center self-start text-copy-15 font-medium', activeMetric === 'sites' ? 'text-primary' : 'text-secondary')}>
                      Sites linking to you
                    </span>
                    <span className="v flex items-center text-heading-32 min-[1400px]:text-heading-40 tabular-nums text-primary">
                      {summary.totalLinkingDomains.toLocaleString('en-US')}
                    </span>
                    <span className="b mt-1 block min-h-6 self-end whitespace-nowrap text-copy-14 text-secondary">
                      {sitesBase}
                    </span>
                  </button>
                ) : (
                  <div className="tab relative grid min-w-[152px] min-[1400px]:min-w-[184px] grid-rows-[auto_1fr_auto] items-center justify-items-start pb-6 pr-2 text-left">
                    <span className="k flex min-h-6 items-center self-start text-copy-15 font-medium text-secondary">
                      Sites linking to you
                    </span>
                    {linksCounted ? (
                      <span className="v flex items-center text-heading-32 min-[1400px]:text-heading-40 tabular-nums text-primary">
                        {summary.totalLinkingDomains.toLocaleString('en-US')}
                      </span>
                    ) : <NotMeasured />}
                    <span className="b mt-1 block min-h-6 self-end whitespace-nowrap text-copy-14 text-secondary">
                      {linksCounted ? sitesBase : 'Only whole domains are counted'}
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Chart panel */}
            <div
              id={`${numbersId}-panel`}
              role={daInteractive || sitesInteractive ? 'tabpanel' : 'region'}
              aria-labelledby={
                activeMetric === 'score' && daInteractive
                  ? `${numbersId}-tab-score`
                  : activeMetric === 'sites' && sitesInteractive
                    ? `${numbersId}-tab-sites`
                    : undefined
              }
              aria-label={
                activeMetric === 'score'
                  ? 'Domain authority, in each release'
                  : 'Sites linking to you, in each release'
              }
              className="pt-8"
            >
              {activeChartMeasuredCount >= 2 ? (
                <>
                  <div
                    role="img"
                    aria-label={
                      activeMetric === 'score'
                        ? 'Domain authority, in each release'
                        : 'Sites linking to you, in each release'
                    }
                    className="h-[348px]"
                  >
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart
                        data={activeChartSeries}
                        margin={{ top: 12, right: 0, bottom: 0, left: 4 }}
                      >
                        <CartesianGrid stroke={CHART_GRID_STROKE} strokeDasharray="3 4" vertical={false} />
                        <XAxis
                          dataKey="date"
                          tick={CHART_AXIS_TICK}
                          tickLine={false}
                          axisLine={{ stroke: CHART_AXIS_STROKE }}
                          tickFormatter={(value: string) => chartTickLabels.get(value) ?? formatReleaseMonth(value)}
                          minTickGap={32}
                          padding={{ left: 40, right: 40 }}
                        />
                        <YAxis
                          orientation="right"
                          domain={activeMetric === 'score' ? [0, 100] : ['auto', 'auto']}
                          tick={CHART_AXIS_TICK}
                          tickLine={false}
                          axisLine={false}
                          width={52}
                          allowDecimals={false}
                          tickFormatter={(value: number) => value.toLocaleString('en-US')}
                        />
                        <RechartsTooltip
                          cursor={{ stroke: CHART_NEUTRAL.textFaint, strokeWidth: 1 }}
                          wrapperStyle={{ outline: 'none' }}
                          content={({ active, payload }) => {
                            const point = payload?.[0]?.payload as { label?: string; value?: number | null } | undefined
                            if (!active || !point) return null
                            return (
                              <div className={v8TooltipClassName}>
                                <p className="mb-1.5 font-semibold text-primary">
                                  {activeMetric === 'score' ? 'Domain authority' : 'Sites linking to you'}
                                </p>
                                <p className="flex items-center justify-between gap-6">
                                  <span className="text-secondary">{point.label}</span>
                                  <span className="tabular-nums text-primary">
                                    {point.value === null || point.value === undefined
                                      ? 'Not measured'
                                      : point.value.toLocaleString('en-US')}
                                  </span>
                                </p>
                              </div>
                            )
                          }}
                        />
                        <Line
                          type="linear"
                          dataKey="value"
                          stroke="var(--you)"
                          strokeWidth={2.25}
                          dot={{ r: 3.5, strokeWidth: 1.5, stroke: 'var(--ds-background-100)', fill: 'var(--you)' }}
                          activeDot={{ r: 5, strokeWidth: 2, stroke: 'var(--you)', fill: 'var(--ds-background-100)' }}
                          connectNulls={connectNullsPolicy('per-check')}
                          isAnimationActive={animateChart}
                          animationDuration={320}
                          animationEasing="ease-out"
                        />
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                  <div className="sr-only">
                    <table>
                      <caption>
                        {activeMetric === 'score'
                          ? 'Domain authority per release'
                          : 'Sites linking to you per release'}
                      </caption>
                      <thead>
                        <tr>
                          <th scope="col">Release</th>
                          <th scope="col">
                            {activeMetric === 'score' ? 'Domain authority' : 'Sites linking to you'}
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {activeChartSeries.map((pt) => (
                          <tr key={pt.date}>
                            <th scope="row">{pt.label}</th>
                            <td>
                              {pt.value === null || pt.value === undefined
                                ? 'Not measured'
                                : pt.value.toLocaleString('en-US')}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <div className="solo grid min-h-[280px] place-items-center px-6 text-center text-copy-15 text-secondary">
                  {trend === null ? (
                    <p role="alert" className="flex flex-wrap items-center justify-center gap-3">
                      <span>Release history could not be loaded</span>
                      <button type="button" onClick={() => { void loadSummaryAndTrends() }} className="link text-copy-15">Try again</button>
                    </p>
                  ) : (
                    <p>{scoredDomain ? 'The trend starts with the next release' : `Common Crawl lists whole domains, so it has nothing for ${domainLabel}`}</p>
                  )}
                </div>
              )}
            </div>
          </div>

          {/* Sites list */}
          {linksCounted && (summary.totalLinkingDomains > 0 || listTotal > 0 || debouncedQuery.length > 0 || newTotal !== 0 || goneTotal !== 0) && (
            <section className="pt-4" aria-label="Sites linking to you">
              <div className="flex flex-wrap items-center justify-between gap-4 pb-4">
                {listTabs.length > 1 ? (
                  <div role="tablist" aria-label="Sites filter" className="flex flex-wrap items-center gap-1">
                    {listTabs.map((tab) => {
                      const selected = effectiveTab === tab.key
                      return (
                        <button
                          key={tab.key}
                          id={`${tabsId}-${tab.key}`}
                          type="button"
                          role="tab"
                          aria-selected={selected}
                          aria-controls={`${tabsId}-panel`}
                          onClick={() => setActiveTab(tab.key)}
                          className={cn(
                            'inline-flex h-9 items-center gap-2 rounded-lg px-3 text-copy-14 transition-colors pointer-coarse:min-h-11',
                            'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)',
                            selected
                              ? 'bg-(--picked) font-medium text-primary'
                              : 'text-secondary hover:bg-(--picked)/50 hover:text-primary',
                          )}
                        >
                          <span>{tab.label}</span>
                          {tab.count === null ? null : (
                            <span className="tabular-nums text-secondary">
                              {tab.count.toLocaleString('en-US')}
                            </span>
                          )}
                        </button>
                      )
                    })}
                  </div>
                ) : (
                  <h2 className="text-heading-18 text-primary">Sites</h2>
                )}

                {showSearchBox && (
                  <DataTableSearch
                    value={searchInput}
                    onChange={setSearchInput}
                    label="Find a site"
                    placeholder="Find a site"
                    className="ml-auto"
                  />
                )}
              </div>

              <div
                id={`${tabsId}-panel`}
                role={listTabs.length > 1 ? 'tabpanel' : undefined}
                aria-labelledby={listTabs.length > 1 ? `${tabsId}-${effectiveTab}` : undefined}
              >
                <div className="overflow-x-auto">
                  <table className="w-full border-collapse text-left">
                    <thead>
                      <tr className="h-11 border-b border-(--line-control) text-label-13 text-secondary">
                        <th scope="col" className="pr-4 font-medium">Site</th>
                        <th scope="col" className="w-[110px] pl-4 text-right font-medium">
                          <span className="sr-only">Visit site</span>
                        </th>
                      </tr>
                    </thead>
                    <tbody ref={tableBodyRef} className={listLoading ? 'opacity-60' : undefined}>
                      {rows.map((row) => {
                        const visitHref = safeExternalUrl(`https://${row.linkingDomain}`)
                        return (
                          <tr key={row.linkingDomain} className="h-15 border-b border-(--line-row)">
                            <th scope="row" className="pr-4 text-left text-copy-15-strong font-medium text-primary [overflow-wrap:anywhere]">
                              <span data-quote="">{row.linkingDomain}</span>
                            </th>
                            <td className="w-[110px] pl-4 text-right">
                              {visitHref ? (
                                <a
                                  href={visitHref}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  aria-label={`Visit ${row.linkingDomain}`}
                                  title={`Visit ${row.linkingDomain}`}
                                  className="link inline-flex size-10 items-center justify-center rounded-lg text-link transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:size-11"
                                >
                                  <ExternalLink className="size-4" aria-hidden="true" />
                                </a>
                              ) : null}
                            </td>
                          </tr>
                        )
                      })}
                      {!listLoading && listError && (
                        <tr className="h-15 border-b border-(--line-row)">
                          <td colSpan={2} className="py-3 text-copy-14">
                            <div role="alert" className="flex flex-wrap items-center gap-3">
                              <span className="text-negative">Could not load the linking sites: {listError}</span>
                              <Button type="button" variant="outline" size="sm" onClick={() => setListAttempt(attempt => attempt + 1)}>Try again</Button>
                            </div>
                          </td>
                        </tr>
                      )}
                      {!listLoading && !listError && rows.length === 0 && (
                        <tr className="h-15 border-b border-(--line-row)">
                          <td colSpan={2} className="text-copy-14 text-secondary">
                            {debouncedQuery
                              ? 'No matches'
                              : effectiveTab === 'new'
                                ? 'No new sites in this release'
                                : effectiveTab === 'gone'
                                  ? 'No sites dropped in this release'
                                  : 'No sites link here in this release'}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                <ShowMoreRows
                  visibleCount={rows.length}
                  totalCount={listTotal}
                  itemLabel="sites"
                  initialLimit={INITIAL_ROWS}
                  step={SHOW_MORE_STEP}
                  disabled={loadingMore || listLoading}
                  buttonRef={moreButtonRef}
                  onShowMore={asyncHandler(handleShowMore)}
                  onShowFewer={handleShowFewer}
                  note={partNote}
                />
              </div>
            </section>
          )}
        </>
      )}
    </section>
  )
}

function NotMeasured() {
  return (
    <span className="v flex min-h-12 items-center">
      <span className="soft v8-soft text-copy-15 font-medium text-secondary">Not measured</span>
    </span>
  )
}

function DomainAuthorityValue({ score, release }: { score: number | null; release: string }) {
  if (score === null) return <NotMeasured />

  const clamped = Math.max(0, Math.min(100, Math.round(score)))
  // A site near the bottom of the ranking rounds to 0 too, so a 0 never reads as "not ranked".
  const tip = `Domain authority ${clamped} of 100 in Common Crawl (${formatReleaseName(release)})`

  return (
    <span className="v mt-1.5 flex items-center">
      <span
        className="relative my-[6px] mb-[2px] grid size-[96px] min-[1400px]:size-[112px] place-items-center"
        title={tip}
      >
        <svg viewBox="0 0 112 112" aria-hidden="true" className="absolute inset-0 size-full overflow-visible">
          <circle
            className="track"
            cx="56"
            cy="56"
            r="50"
            fill="none"
            stroke="var(--line-control)"
            strokeWidth={8}
          />
          {clamped > 0 && (
            <circle
              className="arc"
              cx="56"
              cy="56"
              r="50"
              pathLength={100}
              strokeDasharray={`${clamped} 100`}
              transform="rotate(-90 56 56)"
              fill="none"
              stroke="var(--you)"
              strokeWidth={8}
              strokeLinecap="round"
            />
          )}
        </svg>
        <span className="n text-heading-32 min-[1400px]:text-heading-40 tabular-nums text-primary">
          {clamped}
        </span>
      </span>
    </span>
  )
}
