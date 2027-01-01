import { useDebouncedValue } from '../../hooks/use-debounced-value.js'
import { useNewestSync } from '../../hooks/use-latest-sync.js'
import { usePageChoice } from '../../hooks/use-page-choice.js'
import { useAccount } from '../../contexts/account-context.js'
import { useEffect, useId, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { describeError, formatPercent, formatRunErrorOneLine, GoogleApps, isGscPlatformProperty, normalizeProjectDomain, RunKinds, RunStatuses, type GoogleApp } from '@canonry/canonry-contracts'

import { Button } from '../ui/button.js'
import { ActionMenu } from '../shared/ActionMenu.js'
import { ChoiceMenu } from '../shared/ChoiceMenu.js'
import { CountTabs } from '../shared/CountTabs.js'
import { DataTableSearch, matchesSearch, truncateMiddleText, urlSearchText } from '../shared/DataTableControls.js'
import { EmptyState } from '../shared/EmptyState.js'
import { FailedReads } from '../shared/FailedReads.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { Notice } from '../shared/Notice.js'
import { Field, Fields, SettingRow, SettingSection, Tick } from '../shared/SettingRows.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { TrendCard, type TrendCardFigure } from '../shared/TrendCard.js'
import { PageHead } from './page-head.js'
import { ReportRows, ReportUrl, useReportTable, type ReportColumn } from './GscReportTable.js'
import { GscPerformance, GscPeriodMenu, gscPerformanceLine, useGscPerformance } from './GscPerformance.js'
import { GscReports } from './GscReports.js'
import { GoogleConnectionPanel, SEARCH_CONSOLE_ONLY } from './GoogleConnectionPanel.js'
import { SitemapsCard } from './SitemapsCard.js'
import { formatTimestamp, formatBooleanState } from '../../lib/format-helpers.js'
import { addToast } from '../../lib/toast-store.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { extractApiErrorInfo, isAccessRefused } from '../../lib/extract-error-message.js'
import { googleSignInApp } from '../../lib/google-sign-in.js'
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
  getApiV1ProjectsByNameGooglePropertiesOptions,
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

const INSPECTION_LIMIT = 100

/** Google's own state names in words: "BLOCKED_BY_ROBOTS_TXT" reads "Blocked by robots.txt". */
function stateWords(state: string | null | undefined): string | null {
  if (!state || !/^[A-Z0-9_]+$/.test(state)) return state ?? null
  if (state.endsWith('_UNSPECIFIED')) return 'Unknown'
  const words = state.toLowerCase().replaceAll('_', ' ').replace('robots txt', 'robots.txt').replace('http', 'HTTP')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

function inspectionUrlCell(row: ApiGscInspection) {
  return <ReportUrl url={row.url} title="Saved inspection" facts={[
    ['Inspected', formatTimestamp(row.inspectedAt)], ['Indexing', stateWords(row.indexingState)], ['Coverage', row.coverageState],
    ['Verdict', stateWords(row.verdict)], ['Robots', stateWords(row.robotsTxtState)], ['Page fetch', stateWords(row.pageFetchState)],
    ['Last crawl', formatTimestamp(row.crawlTime)], ['Crawl result', row.lastCrawlResult],
    ['Mobile friendly', formatBooleanState(row.isMobileFriendly ?? null)],
    ['Referring URLs', row.referringUrls?.join(' · ') || 'None reported'], ['Rich results', row.richResults?.join(', ') || 'None reported'],
  ]} />
}

const inspectionColumns: ReportColumn<ApiGscInspection>[] = [
  { key: 'url', label: 'Page', value: row => row.url, render: inspectionUrlCell },
  { key: 'indexingState', label: 'Indexing', width: 'w-[160px]', value: row => stateWords(row.indexingState) },
  { key: 'verdict', label: 'Verdict', width: 'w-[110px]', value: row => stateWords(row.verdict) },
  { key: 'coverageState', label: 'Coverage', width: 'w-[200px]', value: row => row.coverageState },
  { key: 'mobile', label: 'Mobile', width: 'w-[100px]', value: row => row.isMobileFriendly == null ? null : Number(row.isMobileFriendly),
    render: row => formatBooleanState(row.isMobileFriendly ?? null) },
  { key: 'inspectedAt', label: 'Inspected', first: 'desc', width: 'w-[190px]', value: row => Date.parse(row.inspectedAt), render: row => formatTimestamp(row.inspectedAt) },
]

const lossColumns: ReportColumn<ApiGscDeindexedRow>[] = [
  { key: 'url', label: 'Page', value: row => row.url, render: row => (
    <ReportUrl url={row.url} title="Indexing loss" facts={[
      ['Lost on', formatTimestamp(row.transitionDate)], ['Previous', stateWords(row.previousState)], ['Current', stateWords(row.currentState)],
    ]} />
  ) },
  { key: 'previousState', label: 'Previous', width: 'w-[200px]', value: row => stateWords(row.previousState) },
  { key: 'currentState', label: 'Current', width: 'w-[200px]', value: row => stateWords(row.currentState) },
  { key: 'transitionDate', label: 'Lost on', first: 'desc', width: 'w-[190px]', value: row => Date.parse(row.transitionDate), render: row => formatTimestamp(row.transitionDate) },
]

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


type GscCoverageTab = 'all' | 'indexed' | 'notIndexed' | 'deindexed'
type GscSectionProps = {
  projectName: string
  /** The project's website, to suggest the property that covers it. */
  projectDomain?: string
  refreshNonce: number
}

export function GscSection(props: GscSectionProps) {
  const [revision, setRevision] = useState(0)
  // A site change swaps the stored evidence on the server. Remount the local
  // snapshots too, so late reads from the old property cannot repopulate them.
  return <GscWorkspace key={JSON.stringify([props.projectName, revision])} {...props}
    onSiteChange={() => setRevision(value => value + 1)} />
}

function GscWorkspace({ projectName, projectDomain, refreshNonce, onSiteChange }: GscSectionProps & { onSiteChange: () => void }) {
  const queryClient = useQueryClient()
  const { isAdmin, canWrite } = useAccount()
  const publicDemo = isPublicDemo()
  const canManage = canWrite && !publicDemo && !isEmbed()
  // Property discovery and live reports span the entire Google account.
  const canQueryGoogle = canManage && isAdmin
  const sectionLoadRevision = useRef(0)
  const [googleApp, setGoogleApp] = useState<GoogleApp | null>(null)
  const [connections, setConnections] = useState<ApiGoogleConnection[]>([])
  const [properties, setProperties] = useState<ApiGoogleProperty[]>([])
  const [inspectionResult, setInspectionResult] = useState<ApiGscInspection | null>(null)
  const [selectedProperty, setSelectedProperty] = useState('')
  const [inspectionUrl, setInspectionUrl] = useState('')
  const [syncDays, setSyncDays] = useState('')
  const [fullSync, setFullSync] = useState(false)
  /** 0 asks for all the days that are new. */
  const importDays = Math.max(0, parseInt(syncDays, 10) || 0)
  const performance = useGscPerformance(projectName)
  const [inspectionFind, setInspectionFind] = useState('')
  // A whole address also asks for the inspections of that one page, which can be older than the latest of all pages.
  const exactUrl = useDebouncedValue(/^https?:\/\/[^/\s.]+\.\S+$/.test(inspectionFind.trim()) ? inspectionFind : '', 400)
  const [inspectionState, setInspectionState] = useState('')
  const [referrer, setReferrer] = useState('')
  const [coverageTab, setCoverageTab] = usePageChoice<GscCoverageTab>('googleList', 'all', ['all', 'indexed', 'notIndexed', 'deindexed'])
  const [selectedReason, setSelectedReason] = useState('')
  const [coverageFigure, setCoverageFigure] = useState<'indexed' | 'notIndexed'>('indexed')
  const coverageTabsId = useId()
  const path = { name: projectName }
  const inspected = useQuery({
    ...getApiV1ProjectsByNameGoogleGscInspectionsOptions({ client: heyClient, path, query: { limit: INSPECTION_LIMIT } }),
    staleTime: GSC_STALE_MS,
  })
  const inspectedPage = useQuery({
    ...getApiV1ProjectsByNameGoogleGscInspectionsOptions({ client: heyClient, path, query: { limit: INSPECTION_LIMIT, url: exactUrl } }),
    staleTime: GSC_STALE_MS,
    enabled: Boolean(exactUrl),
  })
  const latestInspections = inspected.data ?? []
  const inspections = exactUrl && inspectedPage.data
    ? [...latestInspections, ...inspectedPage.data.filter(row => !latestInspections.some(known => known.id === row.id))]
    : latestInspections
  const inspectionTable = useReportTable(inspections.filter(row =>
    (!inspectionState || row.indexingState === inspectionState) && (!referrer || row.referringUrls?.includes(referrer))
    && matchesSearch(urlSearchText(row.url), inspectionFind)),
    inspectionColumns, { initialOrder: { key: 'inspectedAt', dir: 'desc' } })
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
  const indexingUrls = coverage?.indexingUrls ?? []
  const snapshots = historyRead.data ?? []
  // Snapshots also count a page as indexed when Google showed it in search;
  // the figures here count inspections only. Explain it when the two differ.
  const latestSnapshot = snapshots.at(-1)
  const coverageCountsDiffer = latestSnapshot !== undefined && coverage !== undefined
    && latestSnapshot.derivedFromImpressions > 0 && latestSnapshot.indexed !== coverage.summary.indexed
  const groups = coverage?.reasonGroups ?? []
  const group = groups.find(entry => entry.reason === selectedReason)
  const coverageRows = [
    ...(coverageTab === 'all' || coverageTab === 'indexed' ? coverage?.indexed ?? [] : []).map(row => ({ ...row, status: 'Indexed' })),
    ...(coverageTab === 'all' || coverageTab === 'notIndexed' ? coverage?.notIndexed ?? [] : []).map(row => ({ ...row, status: 'Not indexed' })),
  ]
  const coverageTable = useReportTable(coverageRows.filter(row => !selectedReason || (row.coverageState ?? 'Unknown') === selectedReason), [
    { key: 'url', label: 'Page', value: row => row.url, render: inspectionUrlCell },
    { key: 'status', label: 'Status', width: 'w-[140px]', value: row => row.status, render: row => <ToneBadge tone={row.status === 'Indexed' ? 'positive' : 'caution'}>{row.status}</ToneBadge> },
    { key: 'reason', label: 'Coverage reason', value: row => row.coverageState },
    { key: 'inspectedAt', label: 'Last checked', first: 'desc', width: 'w-[190px]', value: row => Date.parse(row.inspectedAt), render: row => formatTimestamp(row.inspectedAt) },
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
  const [openSetup, setOpenSetup] = useState<'property' | 'import' | 'connection' | null>(null)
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
  // Canonry's own Google app only reads, so nothing here offers to submit with it.
  const builtInSignIn = gscConn?.googleApp === GoogleApps.canonry
  const choosesProperty = canQueryGoogle && !gscConn?.propertyId
  // The panel in the empty page signs in and saves the property itself. This reads what it saved, and asks nothing.
  const savedConnections = useQuery({
    ...getApiV1ProjectsByNameGoogleConnectionsOptions({ client: heyClient, path: { name: projectName } }),
    enabled: false,
  })
  // After a failed read the cache keeps what it had, also once access is gone. `loadSection` tells those apart.
  const panelConn = savedConnections.isError ? gscConn : savedConnections.data?.find(connection => connection.connectionType === 'gsc')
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
  // Disconnected projects can still have saved results.
  const firstSync = useNewestSync(projectName, RunKinds['gsc-sync'], canManage && Boolean(gscConn?.propertyId))
  const showStoredReports = performance.hasData || inspections.length > 0 || Boolean(coverage?.summary.total || losses.data?.length)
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
          // A failed background read cannot establish that the grant changed.
          if (refreshConnection && !isAccessRefused(error)) return undefined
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
      if (!publicDemo && currentConn) await loadSavedSyncStatus(revision)
    } finally {
      if (revision === sectionLoadRevision.current) setLoading(false)
    }
  }

  useEffect(() => {
    setProperties([])
    setOpenSetup(null)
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
      void performance.coverageTrend.refetch()
    }
    return () => { sectionLoadRevision.current += 1 }
  }, [projectName, refreshNonce, canQueryGoogle])

  async function handleConnect() {
    if (googleApp === null) {
      setError('One-click sign-in does not work at this address. Add your own Google app in Settings first.')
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
          days: fullSync || !importDays ? undefined : importDays,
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

  const engine = 'Google Search Console'
  const connectionLine = [gscConn?.domain, engine, !gscConn && 'Not connected']
  const reportsKey = JSON.stringify([projectName, canUseLiveReport, gscConn?.id, gscConn?.propertyId, gscConn?.grantId, gscConn?.createdAt])
  const ownGoogleApp = builtInSignIn && googleApp !== GoogleApps.own && canQueryGoogle && (
    <Button asChild variant="outline" size="lg"><Link to="/settings" hash="google-app">Use your own Google app</Link></Button>
  )
  // Freshness must describe the DATA, not the credential. `gscConn.updatedAt` moves when the access token
  // is refreshed: an idle hour moved it, and a sync that inspected every URL did not. `lastInspectedAt` is
  // the newest stored inspection, the moment a URL was genuinely last measured.
  const coverageLine = `Coverage measured ${coverage?.lastInspectedAt ? formatTimestamp(coverage.lastInspectedAt) : 'never'}`
  const reasons = [...new Set([...coverageRows.map(row => row.coverageState ?? 'Unknown'), ...(selectedReason ? [selectedReason] : [])])].sort()
  const coverageFiltered = activeCoverage.hasQuery || Boolean(selectedReason)
  // Both send pages that are not indexed, so they stand where such pages are listed.
  const canRequestAll = (coverageTab === 'all' || coverageTab === 'notIndexed') && indexingUrls.length > 0
  const canRequestReason = coverageTab === 'notIndexed' && group !== undefined
  const reloadCoverage = () => {
    void coverageRead.refetch()
    void historyRead.refetch()
    void losses.refetch()
  }
  const inspectionFiltered = Boolean(inspectionFind || inspectionState || referrer)

  return (
    <section className="space-y-6">
      {savedSyncError && <Notice tone="caution">{savedSyncError}</Notice>}
      {actionNeeded && (
        <Notice tone="caution" role="alert" action={(
          <div className="flex flex-wrap items-center gap-3">
            {safeExternalUrl(actionNeeded.enableUrl) && (
              <Button asChild size="lg">
                <a href={safeExternalUrl(actionNeeded.enableUrl)!} target="_blank" rel="noopener noreferrer">{'Enable Search Console API ↗'}</a>
              </Button>
            )}
            {safeExternalUrl(actionNeeded.indexingApiUrl) && (
              <Button asChild variant="outline" size="lg">
                <a href={safeExternalUrl(actionNeeded.indexingApiUrl)!} target="_blank" rel="noopener noreferrer">{'Enable Indexing API ↗'}</a>
              </Button>
            )}
            <Button type="button" variant="ghost" size="lg" onClick={() => setActionNeeded(null)}>Dismiss</Button>
          </div>
        )}>
          <p className="text-copy-15-strong">{actionNeeded.title}</p>
          <p className="text-secondary">{actionNeeded.message}</p>
        </Notice>
      )}
      {error && (
        <Notice tone="negative" role="alert" action={<Button type="button" variant="outline" size="lg" onClick={() => setError(null)}>Dismiss</Button>}>{error}</Notice>
      )}
      {notice && <p role="status" className="text-copy-15 text-secondary">{notice}</p>}

      {loading ? (
        <p role="status" className="grid min-h-[280px] place-items-center text-copy-15 text-secondary">Loading search data…</p>
      ) : (
        <>
          {choosesProperty ? (
            <EmptyState
              title={!panelConn ? `${engine} is not connected` : panelConn.propertyId ? `${engine} is connected` : `Choose your ${engine} property`}
              setup={(
                <>
                  <GoogleConnectionPanel projectName={projectName} domain={projectDomain && normalizeProjectDomain(projectDomain)} sources={SEARCH_CONSOLE_ONLY} onConnected={resetSite} />
                  {panelConn && <Button type="button" variant="ghost" size="lg" className="-ml-4 mt-2" onClick={asyncHandler(handleDisconnect)}>Disconnect</Button>}
                </>
              )}
            >
              It brings the queries people search before they reach your site, your position in Google, and which pages Google has indexed.
            </EmptyState>
          ) : !gscConn && <EmptyState title={`${engine} is not connected`}>{GSC_MANAGED_EMPTY_COPY}</EmptyState>}

          {firstSync.running && !showStoredReports && (
            <p role="status" className="text-copy-15 text-secondary">The first sync is running. The report fills in when it finishes.</p>
          )}

          {(gscConn || showStoredReports) && (
            <GscReports
              key={reportsKey}
              connection={reportsKey}
              projectName={projectName}
              website={gscConn?.propertyId && !isGscPlatformProperty(gscConn.propertyId) ? gscConn.propertyId : undefined}
              line={connectionLine}
              connected={Boolean(gscConn)}
              canAskGoogle={canUseLiveReport}
              tools={tab => tab === 'performance' ? <GscPeriodMenu {...performance} /> : null}
            >
              {tab => <>
                <PageHead line={[...connectionLine, ...(tab === 'performance' ? gscPerformanceLine(performance) : [coverageLine])]} />
                {tab === 'performance' && <GscPerformance projectName={projectName} report={performance} />}

                {tab === 'coverage' && <div className="space-y-10">
                  <h2 className="sr-only">Index coverage</h2>
                  {coverageRead.isError && <FailedReads reads={[coverageRead, historyRead, losses]}>Could not load saved coverage.</FailedReads>}
                  {coverage && coverage.summary.total > 0 ? (
                    <>
                      <div>
                        <TrendCard
                          variant="v8"
                          name="Index coverage"
                          groups={[{ key: 'coverage', figures: [
                            { key: 'indexed', label: 'Indexed', value: coverage.summary.indexed.toLocaleString(),
                              detail: `${formatPercent(coverage.summary.indexedShare, 'fraction')} of ${coverage.summary.total.toLocaleString()} inspected ${coverage.summary.total === 1 ? 'page' : 'pages'}`,
                              series: snapshots.map(snapshot => ({ date: snapshot.date, current: snapshot.indexed })) },
                            { key: 'notIndexed', label: 'Not indexed', value: coverage.summary.notIndexed.toLocaleString(),
                              detail: formatPercent(coverage.summary.notIndexedShare, 'fraction'),
                              series: snapshots.map(snapshot => ({ date: snapshot.date, current: snapshot.notIndexed })) },
                            { key: 'deindexed', label: 'Deindexed', value: coverage.summary.deindexed.toLocaleString(), detail: 'lost since the check before' },
                          ] satisfies TrendCardFigure[] }]}
                          selected={[coverageFigure]}
                          onSelect={key => setCoverageFigure(key === 'notIndexed' ? 'notIndexed' : 'indexed')}
                          cadence="scan"
                          showChartData
                          emptyChartMessage={snapshots.length < 2 ? 'The line starts with the second coverage check.' : undefined}
                          controls={(
                            <Button type="button" variant="ghost" size="sm" disabled={coverageRead.isFetching} onClick={reloadCoverage}>Reload saved coverage</Button>
                          )}
                        />
                        {coverageCountsDiffer && (
                          <p className="mt-3 text-copy-14 text-secondary">
                            {snapshots.length > 1 ? 'The chart and the Performance tab' : 'The Performance tab'} can show a different number of indexed pages, because {snapshots.length > 1 ? 'they also count' : 'it also counts'} pages that appeared in Google results in the last 30 days.
                          </p>
                        )}
                        {historyRead.isError && <p role="alert" className="mt-2 text-copy-14 text-negative">Coverage history unavailable.</p>}
                      </div>
                      <div className="space-y-4">
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                          <CountTabs id={coverageTabsId} label="Coverage status" value={coverageTab} menuOnPhone
                            onChange={next => {
                              setCoverageTab(next)
                              setSelectedReason('')
                              coverageTable.setQuery('')
                              lossTable.setQuery('')
                            }}
                            tabs={[
                              { key: 'all', label: 'All', count: coverage.summary.total },
                              { key: 'indexed', label: 'Indexed', count: coverage.summary.indexed },
                              { key: 'notIndexed', label: 'Not indexed', count: coverage.summary.notIndexed },
                              { key: 'deindexed', label: 'Deindexed', count: coverage.summary.deindexed },
                            ]} />
                          <div className="ml-auto flex min-w-0 flex-wrap items-center gap-3 max-sm:ml-0">
                            {coverageFiltered && <Button type="button" variant="ghost" size="lg" onClick={() => { activeCoverage.setQuery(''); setSelectedReason('') }}>Clear filters</Button>}
                            {coverageTab !== 'deindexed' && <ChoiceMenu label="Coverage reason" align="right" value={selectedReason}
                              onChange={next => { setSelectedReason(next); coverageTable.setPage(1) }}
                              options={[{ value: '', label: 'All reasons' }, ...reasons.map(reason => {
                                const match = groups.find(item => item.reason === reason)
                                return { value: reason, label: `${reason}${coverageTab === 'notIndexed' && match ? ` (${match.count})` : ''}` }
                              })]} />}
                            <DataTableSearch label="Find a page" placeholder="Find a page" value={activeCoverage.query} onChange={activeCoverage.setQuery} />
                          </div>
                        </div>
                        <div id={`${coverageTabsId}-panel`} role="tabpanel" aria-labelledby={`${coverageTabsId}-${coverageTab}`} className="space-y-4">
                          {canManage && (canRequestAll || canRequestReason) && (
                            <div className="flex flex-wrap items-center gap-3">
                              {canRequestAll && (
                                <Button type="button" variant="outline" size="lg" disabled={requestingIndexing || builtInSignIn} onClick={() => void handleRequestIndexing(indexingUrls)}>
                                  {requestingIndexing ? 'Requesting…' : `Request indexing for all unindexed project URLs (${indexingUrls.length})`}
                                </Button>
                              )}
                              {canRequestReason && (
                                <Button type="button" variant="outline" size="lg" disabled={requestingIndexing || builtInSignIn} onClick={() => void handleRequestIndexing(group.urls.map(row => row.url))}>
                                  Request indexing for reason ({group.count})
                                </Button>
                              )}
                              {builtInSignIn
                                ? <InfoTooltip tone="caution" label="Read-only access" text="The built-in sign-in is read-only. Configure your own Google app to request indexing." />
                                : <InfoTooltip text="Google's Indexing API is intended for eligible JobPosting and BroadcastEvent pages. Sitemap resubmission is the general-site bulk path." />}
                              {ownGoogleApp}
                            </div>
                          )}
                          {coverageTab === 'deindexed' && <p className="text-copy-14 text-secondary">Previously indexed pages that lost coverage in the latest inspection.</p>}
                          {!activeCoverage.totalRows ? <p className="border-t border-(--line-control) py-6 text-copy-15 text-secondary">{coverageFiltered ? 'No pages match these filters.' : 'No pages here.'}</p>
                            : coverageTab === 'deindexed' ? <ReportRows table={lossTable} label="Recent indexing losses" itemLabel="pages" rowKey={row => row.url} />
                            : <ReportRows table={coverageTable} label="Index coverage" itemLabel="pages" rowKey={row => row.id}
                                actions={canManage && coverageTab === 'notIndexed' ? row => (
                                  <Button size="sm" variant="ghost" disabled={requestingIndexing || builtInSignIn} onClick={() => void handleRequestIndexing([row.url])}>Index</Button>
                                ) : undefined} />}
                        </div>
                      </div>
                    </>
                  ) : coverageRead.isPending ? (
                    <p role="status" className="grid min-h-[280px] place-items-center text-copy-15 text-secondary">Loading coverage data…</p>
                  ) : !coverageRead.isError && (
                    <EmptyState as="h3" title="No coverage data yet"
                      action={<Button type="button" variant="outline" size="lg" disabled={coverageRead.isFetching} onClick={reloadCoverage}>Reload saved coverage</Button>}>
                      {canManage ? 'Inspect a sitemap under Sitemaps to see which pages Google has indexed.' : 'It shows which pages Google has indexed, once a sitemap has been inspected.'}
                    </EmptyState>
                  )}
                  {(!coverage?.summary.total || coverageTab === 'deindexed') && exactLossTable.totalRows > 0 && (
                    <section className="space-y-2">
                      <h3 className="text-heading-18 text-primary">Losses by exact address</h3>
                      <p className="text-copy-14 text-secondary">These transitions keep different spellings of a URL separate.</p>
                      <ReportRows table={exactLossTable} label="Exact URL indexing losses" itemLabel="losses" rowKey={row => row.url} />
                    </section>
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
                        <InfoTooltip tone="caution" label="Read-only access" text={builtInSignIn ? 'The built-in sign-in is read-only. Configure your own Google app to submit sitemaps.' : "Canonry's Google access can read Search Console but not submit sitemaps. Reconnect to allow submitting."} />
                        {ownGoogleApp || (canQueryGoogle && <Button type="button" variant="outline" size="lg" disabled={connecting} onClick={asyncHandler(handleConnect)}>Reconnect</Button>)}
                      </>
                    ) : undefined}
                    onSubmit={handleSubmitSitemaps}
                    submitting={submittingSitemaps}
                    defaultUrl={gscConn?.sitemapUrl ?? null}
                    onSetDefault={(url) => void handleSetDefaultSitemap(url)}
                    settingDefault={savingSitemap}
                    onInspect={(url) => void handleInspectSitemap(url)}
                    inspecting={triggerInspectSitemapMutation.isPending}
                    notRead={<EmptyState as="h3" title="No sitemap list yet">Google&apos;s list arrives with the next Google sync. Refresh search data to read it now.</EmptyState>}
                    bulk={canManage && topLevelSitemaps.length > 0 ? (
                      <ActionMenu
                        label={sitemapSubmissionProgress ? `Submitting ${sitemapSubmissionProgress.completed} of ${sitemapSubmissionProgress.total}` : 'Resubmit all'}
                        menuLabel="Resubmit sitemaps to Google"
                        align="right"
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

                {tab === 'inspections' && <div className="space-y-10">
                  {canManage && (
                    <section className="space-y-4">
                      <h2 className="text-heading-18 text-primary">Inspect a URL</h2>
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                        <Field label="Page address" wide>
                          <input
                            type="url"
                            aria-label="URL for a new inspection"
                            placeholder="https://example.com/page"
                            value={inspectionUrl}
                            onChange={(e) => setInspectionUrl(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && gscConn?.propertyId && void handleInspect()}
                          />
                        </Field>
                        <Button type="button" size="lg" disabled={inspecting || !gscConn?.propertyId || !inspectionUrl.trim()} onClick={asyncHandler(handleInspect)}>
                          {inspecting ? 'Inspecting…' : 'Inspect URL'}
                        </Button>
                      </div>
                      {inspectionResult && (
                        <dl className="grid grid-cols-2 gap-x-6 gap-y-4 border-t border-(--line-control) pt-4 lg:grid-cols-4">
                          {([
                            ['Indexing state', stateWords(inspectionResult.indexingState) ?? 'Unknown'],
                            ['Verdict', stateWords(inspectionResult.verdict) ?? 'Unknown'],
                            ['Mobile friendly', formatBooleanState(inspectionResult.isMobileFriendly ?? null)],
                            ['Last crawl', formatTimestamp(inspectionResult.crawlTime)],
                          ] as const).map(([name, value]) => (
                            <div key={name} className="min-w-0">
                              <dt className="text-copy-14 text-secondary">{name}</dt>
                              <dd className="mt-1 text-copy-15-strong text-primary">{value}</dd>
                            </div>
                          ))}
                        </dl>
                      )}
                    </section>
                  )}
                  <section className="space-y-4">
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
                      <h2 className="text-heading-18 text-primary">Inspection log</h2>
                      <div className="ml-auto flex min-w-0 flex-wrap items-center gap-3 max-sm:ml-0">
                        {inspectionFiltered && <Button type="button" variant="ghost" size="lg" onClick={() => { setInspectionFind(''); setInspectionState(''); setReferrer('') }}>Clear filters</Button>}
                        <ChoiceMenu label="Indexing state" value={inspectionState} onChange={next => { setInspectionState(next); inspectionTable.setPage(1) }}
                          options={[{ value: '', label: 'All states' }, ...[...new Set(inspections.flatMap(row => row.indexingState ? [row.indexingState] : []))].map(state => ({ value: state, label: stateWords(state) ?? state }))]} />
                        <ChoiceMenu label="Referring URL" align="right" value={referrer} onChange={next => { setReferrer(next); inspectionTable.setPage(1) }}
                          options={[{ value: '', label: 'All referring pages' }, ...[...new Set(inspections.flatMap(row => row.referringUrls ?? []))].map(url => ({ value: url, label: truncateMiddleText(url, 28, 14) }))]} />
                        <DataTableSearch label="Find a page" placeholder="Find a page" value={inspectionFind} onChange={value => { setInspectionFind(value); inspectionTable.setPage(1) }} />
                      </div>
                    </div>
                    {inspected.isError || inspectedPage.isError ? <FailedReads reads={[inspected, inspectedPage]}>Could not read inspections.</FailedReads>
                      : inspected.isPending || (inspectedPage.isLoading && !inspectionTable.totalRows) ? <p role="status" className="py-6 text-copy-15 text-secondary">Loading history…</p>
                        : !inspectionTable.totalRows ? <p className="border-t border-(--line-control) py-6 text-copy-15 text-secondary">{inspectionFiltered ? 'No inspections match these filters.' : 'No saved inspections yet.'}</p>
                          : <ReportRows table={inspectionTable} label="Inspection log" itemLabel="inspections" rowKey={row => row.id} />}
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <p className="text-copy-14 text-secondary">
                        {latestInspections.length === INSPECTION_LIMIT && `These are the latest ${INSPECTION_LIMIT} saved inspections. Search for a full page address to find older ones of that page.`}
                      </p>
                      <Button type="button" variant="ghost" size="sm" disabled={inspected.isFetching} onClick={() => void inspected.refetch()}>Refresh history</Button>
                    </div>
                  </section>
                </div>}
              </>}
            </GscReports>
          )}

          {gscConn && canManage && !choosesProperty && (
            <div className="pt-8">
              <SettingSection title="Setup">
                {canQueryGoogle && (
                  <SettingRow name="Property" value={gscConn.propertyId ?? 'Not selected'} open={openSetup === 'property'} onToggle={open => {
                    if (open) void loadProperties(gscConn)
                    setOpenSetup(open ? 'property' : null)
                  }}>
                    <p>Syncs and URL inspections of this project use it.</p>
                    <Fields>
                      <Field label="Search Console property" wide>
                        <select value={selectedProperty} disabled={propertiesLoading || properties.length === 0} onChange={(e) => setSelectedProperty(e.target.value)}>
                          {properties.length > 0 && !selectedProperty && <option value="" disabled>Choose a website</option>}
                          {properties.length === 0 ? (
                            <option value="">{propertiesLoading ? 'Loading properties…' : 'No properties available'}</option>
                          ) : (
                            properties.map((site) => (
                              <option key={site.siteUrl} value={site.siteUrl}>
                                {site.siteUrl} · {site.permissionLevel}
                              </option>
                            ))
                          )}
                        </select>
                      </Field>
                    </Fields>
                    <div className="flex flex-wrap items-center gap-3">
                      <Button type="button" size="lg" disabled={!canSaveProperty} onClick={asyncHandler(handleSaveProperty)}>
                        {savingProperty ? 'Saving…' : 'Save property'}
                      </Button>
                      <Button type="button" size="lg" variant="outline" disabled={propertiesLoading} onClick={() => void loadProperties(gscConn, true)}>
                        {propertiesLoading ? 'Refreshing…' : 'Refresh properties'}
                      </Button>
                    </div>
                  </SettingRow>
                )}
                <SettingRow name="Import" value={fullSync ? 'All 16 months' : importDays ? `${importDays} ${importDays === 1 ? 'day' : 'days'}` : 'All new days'} quiet={fullSync ? 'Replaces imported rows' : undefined}
                  open={openSetup === 'import'} onToggle={open => setOpenSetup(open ? 'import' : null)}>
                  <Fields>
                    <Field label="Days" third>
                      <input type="number" min="1" placeholder="All new" disabled={fullSync} value={fullSync ? '' : syncDays} onChange={(e) => setSyncDays(e.target.value)} />
                    </Field>
                  </Fields>
                  <Tick label="Read all 16 months again" checked={fullSync} onChange={setFullSync} />
                  <div className="flex flex-wrap items-center gap-3">
                    <Button type="button" size="lg" disabled={triggerGscSyncMutation.isPending || !gscConn.propertyId} onClick={asyncHandler(handleSync)}>
                      {triggerGscSyncMutation.isPending ? 'Queueing…' : 'Queue sync'}
                    </Button>
                    {!gscConn.propertyId && (
                      <span className="text-copy-14 text-caution">{canQueryGoogle ? 'Select a Search Console property first.' : 'Ask an administrator to select a Search Console property.'}</span>
                    )}
                  </div>
                </SettingRow>
                <SettingRow name="Connection" value={gscConn.domain} quiet="Authorized"
                  open={openSetup === 'connection'} onToggle={open => setOpenSetup(open ? 'connection' : null)}>
                  <p>
                    Disconnects Google Search Console for {projectName} and for every other project on its domain. The saved history is kept, and returns when you select the same property again.
                  </p>
                  <div>
                    <Button type="button" variant="outline" size="lg" className="text-negative" onClick={asyncHandler(handleDisconnect)}>Disconnect</Button>
                  </div>
                </SettingRow>
              </SettingSection>
            </div>
          )}
        </>
      )}
    </section>
  )
}
