import { useEffect, useId, useState, type ReactNode } from 'react'
import { ChevronRight, RefreshCw, Zap } from 'lucide-react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BingApps,
  BingAuthMethods,
  bingProjectSiteUrl,
  calendarDateRange,
  formatPercent,
  formatRunErrorOneLine,
  formatTenthsMagnitude,
  RatioUnits,
  RunKinds,
  RunStatuses,
  type BingConnectResponseDto,
  type BingCrawlStatsDayDto,
  type BingSearchComparisonDto,
  type BingSiteSnapshotDto,
  type BingSiteSnapshotKind,
  type BingUrlInspectionDto,
  type MetricsWindow,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameBingCoverageOptions,
  getApiV1ProjectsByNameBingCrawlStatsOptions,
  getApiV1ProjectsByNameBingInspectionsOptions,
  getApiV1ProjectsByNameBingKeywordDemandOptions,
  getApiV1ProjectsByNameBingPageQueriesOptions,
  getApiV1ProjectsByNameBingPagesOptions,
  getApiV1ProjectsByNameBingQueriesOptions,
  getApiV1ProjectsByNameBingQueryPagesOptions,
  getApiV1ProjectsByNameBingSiteOptions,
  getApiV1ProjectsByNameBingSitemapsOptions,
  getApiV1ProjectsByNameSitemapsOptions,
  getApiV1ProjectsByNameBingStatusOptions,
  getApiV1ProjectsByNameBingTrafficOptions,
  getApiV1ProjectsByNameRunsOptions,
  getApiV1ProjectsByNameTrendsOptions,
} from '@canonry/canonry-api-client/react-query'

import { Button } from '../ui/button.js'
import { WriteButton } from '../shared/AccessControls.js'
import { CountTabs, type CountTab } from '../shared/CountTabs.js'
import { DataTableSearch, MiddleTruncatedText, matchesSearch, urlSearchText } from '../shared/DataTableControls.js'
import { EmptyState } from '../shared/EmptyState.js'
import { FailedReads } from '../shared/FailedReads.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { Notice } from '../shared/Notice.js'
import { PeriodMenu } from '../shared/PeriodMenu.js'
import { Field, SettingRow, SettingSection } from '../shared/SettingRows.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import { WorkspaceTabs } from '../shared/WorkspaceTabs.js'
import { MultiAxisTrendChart, formatChartDateLabel, formatChartDateTick, type TrendChartSeries } from '../shared/ChartPrimitives.js'
import { TrendCard, levelTrendChange, sharedLevelBasis, trendSpanLabel, type TrendCardChange, type TrendCardFigure, type TrendCardGroup } from '../shared/TrendCard.js'
import { BingConnectionPanel } from './BingConnectionPanel.js'
import { useCanConnectGoogle } from './GoogleConnectionPanel.js'
import { PageHead } from './page-head.js'
import { SitemapsCard } from './SitemapsCard.js'
import { ReportRows, ReportUrl, RowFacts, RowSheet, TrendToggle, useReportTable, type ReportColumn, type ReportOrder } from './GscReportTable.js'
import { ColumnsMenu, ExportRows, useReportColumns } from './ReportTools.js'
import { SideBySideCharts, SideBySideSwitch } from './SearchChartPair.js'
import { useDebouncedValue } from '../../hooks/use-debounced-value.js'
import { usePageChoice } from '../../hooks/use-page-choice.js'
import { useAccount } from '../../contexts/account-context.js'
import { gscComparisonBasisText, gscTrendChange } from './GscPerformance.js'
import { formatTimestamp } from '../../lib/format-helpers.js'
import { extractErrorMessage } from '../../lib/extract-error-message.js'
import { addToast } from '../../lib/toast-store.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { cn } from '../../lib/utils.js'
import { GSC_STALE_MS } from '../../queries/query-client.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { invalidateQueriesForRunKind } from '../../queries/run-invalidations.js'
import { trackRun } from '../../lib/run-tracker-store.js'
import {
  bingConnect as apiBingConnect,
  bingDisconnect as apiBingDisconnect,
  bingRequestIndexing,
  bingSetSite as apiBingSetSite,
  bingSubmitSitemap,
  heyClient,
  inspectBingSitemap,
  inspectBingUrl,
  isEmbed,
  isPublicDemo,
  triggerBingSync,
  type ApiBingConnection,
  type ApiBingInspection,
} from '../../api.js'

const BING_PERIODS = ['7d', '30d', '90d', 'all'] as const satisfies readonly MetricsWindow[]
/** How many rows each search list loads. Its column order covers these; its search asks Bing's whole saved list. */
const LIST_LIMIT = 500
const MOST_CLICKS: ReportOrder = { key: 'clicks', dir: 'desc' }

/**
 * The Bing search figures, charted one at a time like Search Console's.
 * Clicks, impressions and CTR are Bing's daily site totals; position comes from
 * the weekly query stats, because Bing's daily totals carry none.
 */
const BING_CHART_METRICS = [
  {
    key: 'clicks' as const,
    label: 'Clicks',
    format: (v: number) => v.toLocaleString(),
  },
  {
    key: 'impressions' as const,
    label: 'Impressions',
    title: 'How often Bing showed the site',
    format: (v: number) => v.toLocaleString(),
  },
  {
    key: 'ctr' as const,
    label: 'Click rate',
    title: 'CTR: clicks out of impressions',
    format: (v: number) => formatPercent(v),
  },
  {
    key: 'position' as const,
    label: 'Avg position',
    inverted: true,
    format: (v: number) => v.toFixed(1),
  },
]
type BingChartMetric = (typeof BING_CHART_METRICS)[number]['key']
const BING_INDEXED_KEY = 'bing-indexed'
type BingChartKey = BingChartMetric | typeof BING_INDEXED_KEY
const BING_CHART_KEYS: readonly BingChartKey[] = [...BING_CHART_METRICS.map(metric => metric.key), BING_INDEXED_KEY]

const BING_POSITION_HELP = 'Impression-weighted across the queries Bing names. Bing reports these per week, so the line moves weekly.'
const BING_LIVE_HELP = 'Asks Bing directly. Counts against the shared Bing request limit for this key.'

/** The position figure's change, from the API's weekly comparison. A smaller number is a better rank. */
export function bingPositionChange(comparison: BingSearchComparisonDto | null | undefined): TrendCardChange {
  if (!comparison) return { kind: 'note', text: 'No comparison period' }
  const difference = comparison.difference.avgImpressionPosition
  const basis = `vs prior ${comparison.days} ${comparison.days === 1 ? 'day' : 'days'}`
  if (difference === null)
    return {
      kind: 'note',
      text: `No position in the prior ${comparison.days} days`,
    }
  if (difference === 0)
    return {
      kind: 'delta',
      amount: '0',
      direction: 'flat',
      tone: 'neutral',
      basis,
    }
  return {
    kind: 'delta',
    amount: formatTenthsMagnitude(difference),
    direction: difference > 0 ? 'up' : 'down',
    tone: difference > 0 ? 'worse' : 'better',
    basis,
  }
}

function formatPosition(value: number | null | undefined): string {
  return value === null || value === undefined ? 'Not reported' : value.toFixed(1)
}

function formatCount(value: number | null | undefined): string {
  return value === null || value === undefined ? 'Not reported' : Math.round(value).toLocaleString()
}

/** The site as a reader names it: no scheme, no trailing slash. */
function siteHost(siteUrl: string): string {
  return siteUrl.replace(/^https?:\/\//, '').replace(/\/+$/, '')
}

/** A page URL shown by its path on the selected site, full URL in the title. */
function sitePath(url: string, siteUrl: string): string {
  const base = siteUrl.replace(/\/+$/, '')
  return url.startsWith(base) ? url.slice(base.length) || '/' : url
}

// ── Site settings payloads ───────────────────────────────────────────────────
// The API documents one normalised payload per kind; anything else reads as
// absent rather than crashing the tab.

interface QuotaPayload {
  dailyQuota: number
  monthlyQuota: number
}
interface CrawlSettingsPayload {
  crawlBoostAvailable: boolean
  crawlBoostEnabled: boolean
  crawlRate: number[]
}
type Row = Record<string, unknown>

function snapshotOf(snapshots: readonly BingSiteSnapshotDto[] | undefined, kind: BingSiteSnapshotKind): BingSiteSnapshotDto | undefined {
  return snapshots?.find((snapshot) => snapshot.kind === kind)
}

function quotaPayload(snapshot: BingSiteSnapshotDto | undefined): QuotaPayload | null {
  const payload = snapshot?.payload as Partial<QuotaPayload> | null | undefined
  return payload && typeof payload.dailyQuota === 'number' && typeof payload.monthlyQuota === 'number'
    ? { dailyQuota: payload.dailyQuota, monthlyQuota: payload.monthlyQuota }
    : null
}

function crawlSettingsPayload(snapshot: BingSiteSnapshotDto | undefined): CrawlSettingsPayload | null {
  const payload = snapshot?.payload as Partial<CrawlSettingsPayload> | null | undefined
  return payload && typeof payload.crawlBoostAvailable === 'boolean'
    ? {
        crawlBoostAvailable: payload.crawlBoostAvailable,
        crawlBoostEnabled: payload.crawlBoostEnabled === true,
        crawlRate: Array.isArray(payload.crawlRate) ? payload.crawlRate : [],
      }
    : null
}

function rowsPayload(snapshot: BingSiteSnapshotDto | undefined): Row[] | null {
  return Array.isArray(snapshot?.payload) ? (snapshot.payload as unknown[]).filter((row): row is Row => typeof row === 'object' && row !== null) : null
}

/** Columns that hold one of the API's enum words (`full-removal`), shown as words. */
const ENUM_COLUMNS = new Set(['entityType', 'requestType', 'type', 'role'])

function cellText(value: unknown, column: string): string {
  if (value === null || value === undefined || value === '') return 'Not reported'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'number') return value.toLocaleString()
  if (typeof value === 'string') {
    // Bing's settings carry calendar dates; the API sends them as midnight UTC.
    if (/^\d{4}-\d{2}-\d{2}(?:T00:00:00(?:\.000)?Z)?$/.test(value)) return formatChartDateLabel(value.slice(0, 10))
    if (ENUM_COLUMNS.has(column) && /^[a-z]+(?:-[a-z]+)*$/.test(value)) return value.charAt(0).toUpperCase() + value.slice(1).replaceAll('-', ' ')
    return value
  }
  return JSON.stringify(value)
}

// ── Section ──────────────────────────────────────────────────────────────────

/** The next step inside a sentence. */
function TextButton({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return <button type="button" onClick={onClick} className="link rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)">{children}</button>
}

/** A short table in a row's sheet or an opened setting: nothing to sort, nothing to page. */
function PlainTable({ label, head, rows }: { label: string; head: readonly string[]; rows: readonly (readonly ReactNode[])[] }) {
  return (
    <div className="overflow-x-auto">
      <table aria-label={label} className="w-full border-collapse text-copy-14 tabular-nums">
        <thead>
          <tr className="border-b border-(--line-control) text-left text-secondary">
            {head.map(name => <th key={name} scope="col" className="h-10 whitespace-nowrap pr-4 font-normal">{name}</th>)}
          </tr>
        </thead>
        <tbody>{rows.map((cells, row) => (
          <tr key={row} className="h-11 border-b border-(--line-row)">
            {cells.map((cell, column) => <td key={column} className={cn('py-2 pr-4', column === 0 ? 'text-primary [overflow-wrap:anywhere]' : 'whitespace-nowrap text-secondary')}>{cell}</td>)}
          </tr>
        ))}</tbody>
      </table>
    </div>
  )
}

export function BingSection({ projectName, refreshNonce }: { projectName: string; refreshNonce: number }) {
  const queryClient = useQueryClient()
  const { canWrite } = useAccount()
  const canConnect = canWrite && !isEmbed() && !isPublicDemo()
  const canSignIn = useCanConnectGoogle()
  const [connectedSites, setConnectedSites] = useState<{ project: string; sites: BingConnectResponseDto['availableSites'] }>()
  const offeredSites = canConnect && connectedSites?.project === projectName ? connectedSites.sites : undefined
  const status = useQuery({
    ...getApiV1ProjectsByNameBingStatusOptions({
      client: heyClient,
      path: { name: projectName },
    }),
    staleTime: GSC_STALE_MS,
  })
  const connection = status.data ?? null
  const [apiKeyInput, setApiKeyInput] = useState('')
  const [selectedSite, setSelectedSite] = useState('')
  const [error, setError] = useState<string | null>(null)

  // The page-level refresh invalidates the Bing reads before bumping this; the
  // refetch here covers a status read that was not stale yet.
  useEffect(() => {
    if (refreshNonce > 0) {
      setConnectedSites(undefined)
      void status.refetch()
    }
  }, [refreshNonce])

  async function handleConnect() {
    if (!canConnect || !apiKeyInput.trim()) return
    setError(null)
    try {
      const result = await apiBingConnect(projectName, apiKeyInput.trim())
      const projectSite = bingProjectSiteUrl(result.domain)
      const eligible = result.availableSites.filter(site =>
        site.verified && projectSite !== null && bingProjectSiteUrl(site.url) === projectSite)
      setConnectedSites({ project: projectName, sites: eligible })
      setApiKeyInput('')
      await invalidateProjectQueryDomain(queryClient, 'bing')
    } catch (e) {
      setError(extractErrorMessage(e))
    }
  }

  async function handleDisconnect() {
    setError(null)
    try {
      await apiBingDisconnect(projectName)
      setConnectedSites(undefined)
      setSelectedSite('')
      await invalidateProjectQueryDomain(queryClient, 'bing')
    } catch (e) {
      setError(extractErrorMessage(e))
    }
  }

  async function handleSetSite() {
    if (!canConnect || !selectedSite.trim()) return
    setError(null)
    try {
      await apiBingSetSite(projectName, selectedSite.trim())
      await invalidateProjectQueryDomain(queryClient, 'bing')
    } catch (e) {
      setError(extractErrorMessage(e))
    }
  }

  if (status.isPending) {
    return <p role="status" className="grid min-h-[280px] place-items-center text-copy-15 text-secondary">Loading Bing data…</p>
  }

  if (status.isError) {
    return <FailedReads reads={[status]}>Could not load the Bing connection: {extractErrorMessage(status.error)}</FailedReads>
  }

  const failure = error && <Notice tone="negative" role="alert">{error}</Notice>
  // An administrator signs in and picks the site in one place. The panel stays up
  // through both, and hands over to the report once a site is selected.
  if (canSignIn && !connection?.siteUrl) {
    return (
      <div className="space-y-6">
        {failure}
        <EmptyState
          title={connection?.connected ? 'Choose your Bing site' : 'Bing Webmaster Tools is not connected'}
          setup={(
            <>
              <BingConnectionPanel projectName={projectName} domain={connection?.domain} />
              {connection?.connected && <WriteButton size="lg" variant="ghost" className="-ml-4 mt-2" onClick={asyncHandler(handleDisconnect)}>Disconnect</WriteButton>}
            </>
          )}
        >
          It brings your clicks and queries on Bing and which pages Bing has indexed. Copilot answers draw on the same index.
        </EmptyState>
      </div>
    )
  }

  if (!connection?.connected) {
    return (
      <div className="space-y-6">
        {failure}
        <EmptyState
          title="Bing Webmaster Tools is not connected"
          action={canConnect && (
            <div className="grid justify-items-start gap-4 text-left">
              <Field
                label="API key"
                htmlFor="bing-api-key"
                help={<>Get one from <a href="https://www.bing.com/webmasters/" target="_blank" rel="noopener noreferrer" className="link underline-offset-4 hover:underline">Bing Webmaster Tools</a>, under Settings, API access.</>}
              >
                <input
                  id="bing-api-key"
                  type="password"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void handleConnect()
                  }}
                />
              </Field>
              <WriteButton size="lg" disabled={!apiKeyInput.trim()} onClick={asyncHandler(handleConnect)}>
                Connect Bing
              </WriteButton>
            </div>
          )}
        >
          {canConnect
            ? 'It brings your clicks and queries on Bing and which pages Bing has indexed, and it can send new pages to Bing. Copilot answers draw on the same index.'
            : 'An administrator of this project can connect it.'}
        </EmptyState>
      </div>
    )
  }

  if (!connection.siteUrl) {
    const siteList = offeredSites ?? []
    const manualEntry = canConnect && !offeredSites
    return (
      <div className="space-y-6">
        {failure}
        <EmptyState
          title="Choose a Bing site"
          action={canConnect && (
            <div className="grid justify-items-start gap-4 text-left">
              {(manualEntry || siteList.length > 0) && (
                <form className="grid justify-items-start gap-4" onSubmit={asyncHandler(async (event: React.FormEvent) => {
                  event.preventDefault()
                  await handleSetSite()
                })}>
                  {manualEntry ? (
                    <Field label="Site address">
                      <input type="url" required placeholder={bingProjectSiteUrl(connection.domain) ?? 'https://example.com/'}
                        value={selectedSite} onChange={event => setSelectedSite(event.target.value)} />
                    </Field>
                  ) : (
                    <Field label="Bing site">
                      <select value={selectedSite} onChange={(e) => setSelectedSite(e.target.value)}>
                        <option value="">Choose a site</option>
                        {siteList.map((s) => <option key={s.url} value={s.url}>{s.url}{s.verified ? ' (verified)' : ''}</option>)}
                      </select>
                    </Field>
                  )}
                  <Button type="submit" size="lg" disabled={!selectedSite.trim()}>Use this site</Button>
                </form>
              )}
              <WriteButton size="lg" variant="ghost" className="-ml-4" onClick={asyncHandler(handleDisconnect)}>Disconnect</WriteButton>
            </div>
          )}
        >
          {!canConnect ? 'Bing is connected, but no site is chosen yet. Ask a project administrator to choose the verified site.'
            : manualEntry || siteList.length > 0 ? `Bing is connected. Choose the verified site that ${connection.domain} uses.`
              : `The API key works, but Bing lists no verified site for ${connection.domain}. Verify the site in Bing Webmaster Tools, then refresh the search data.`}
        </EmptyState>
      </div>
    )
  }

  return <BingWorkspace projectName={projectName} connection={connection} siteUrl={connection.siteUrl} onDisconnect={handleDisconnect} error={error} />
}

// ── Workspace ────────────────────────────────────────────────────────────────

function BingWorkspace({
  projectName,
  connection,
  siteUrl,
  onDisconnect,
  error,
}: {
  projectName: string
  connection: ApiBingConnection
  siteUrl: string
  onDisconnect: () => Promise<void>
  error: string | null
}) {
  const [range, setRange] = usePageChoice<MetricsWindow>('bingPeriod', '30d', BING_PERIODS)
  const reportId = useId()
  const [report, setReport] = usePageChoice<string>('bingReport', 'performance', ['performance', 'index', 'sitemaps', 'demand', 'settings'])
  const demo = isPublicDemo()
  // Canonry's own Bing app only reads, so nothing here offers to submit.
  const readOnlySignIn = connection.bingApp === BingApps.canonry
  const path = { name: projectName }
  const traffic = useQuery({
    ...getApiV1ProjectsByNameBingTrafficOptions({
      client: heyClient,
      path,
      query: { window: range },
    }),
    staleTime: GSC_STALE_MS,
    placeholderData: keepPreviousData,
    enabled: !demo,
  })
  const site = useQuery({
    ...getApiV1ProjectsByNameBingSiteOptions({ client: heyClient, path }),
    staleTime: GSC_STALE_MS,
    enabled: !demo,
  })
  const sitemaps = useQuery({
    ...getApiV1ProjectsByNameBingSitemapsOptions({ client: heyClient, path }),
    staleTime: GSC_STALE_MS,
    enabled: !demo,
  })

  const synced = !demo && Boolean(traffic.data?.latestAvailableDate || site.data?.syncedAt || sitemaps.data?.syncedAt)
  const loaded = !traffic.isPending && !site.isPending && !sitemaps.isPending
  // A failed read is not "never synced": say it failed, with a way to retry.
  const loadFailure = [traffic, site, sitemaps].find((read) => read.isError)?.error ?? null
  const blocked = rowsPayload(snapshotOf(site.data?.snapshots, 'blocked-urls'))?.length ?? 0

  const heading = [siteHost(siteUrl), 'Bing Webmaster Tools']
  const { startDate, endDate } = traffic.data?.window ?? {}
  if (!demo && !loaded) return <p role="status" className="grid min-h-[280px] place-items-center text-copy-15 text-secondary">Loading Bing data…</p>

  return (
    <section className="space-y-6">
      {error && <Notice tone="negative" role="alert">{error}</Notice>}
      {synced && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <WorkspaceTabs id={reportId} label="Bing reports" value={report} onChange={setReport} menuOnPhone
            options={[['performance', 'Performance'], ['index', 'Index and crawl'], ['sitemaps', 'Sitemaps'], ['demand', 'Search demand'], ['settings', 'Site settings']]} />
          {report === 'performance' && <PeriodMenu presets={BING_PERIODS} value={range} onChange={setRange} label="Bing time period" />}
        </div>
      )}
      {synced && report !== 'index' && (
        <PageHead line={[...heading, report === 'performance'
          ? startDate && endDate && trendSpanLabel({ date: startDate }, { date: endDate })
          : site.data?.syncedAt && `Updated ${formatTimestamp(site.data.syncedAt)}`]} />
      )}
      {synced && blocked > 0 && report !== 'settings' && (
        <Notice tone="caution">
          Bing is keeping {blocked === 1 ? '1 URL' : `${blocked.toLocaleString()} URLs`} out of its results, which also keeps {blocked === 1 ? 'it' : 'them'} out of Copilot answers.{' '}
          <TextButton onClick={() => setReport('settings')}>See {blocked === 1 ? 'it' : 'them'} in Site settings</TextButton>
        </Notice>
      )}
      <div id={`${reportId}-panel`} role={synced ? 'tabpanel' : undefined}
        aria-labelledby={synced ? `${reportId}-${report}` : undefined} className="space-y-10">
        {!demo && (!synced && loadFailure ? (
          <FailedReads reads={[traffic, site, sitemaps]}>Could not load Bing data: {extractErrorMessage(loadFailure)}</FailedReads>
        ) : !synced ? (
          <BingFirstSyncCard projectName={projectName} loadedAt={site.dataUpdatedAt} />
        ) : (
          <div hidden={synced && report !== 'performance'}>
            <BingPerformanceCard projectName={projectName} siteUrl={siteUrl} range={range} />
          </div>
        ))}
        {/* Keep the URL draft and in-flight inspection mounted across report switches. */}
        <div hidden={synced && report !== 'index'}>
          <BingIndexCard projectName={projectName} siteUrl={siteUrl} readOnlySignIn={readOnlySignIn} snapshots={site.data?.snapshots}
            heading={!synced || report === 'index' ? heading : null} titled={!synced} />
        </div>
        {synced && <div hidden={report !== 'sitemaps'}><BingSitemapsCard projectName={projectName} siteUrl={siteUrl} readOnlySignIn={readOnlySignIn} /></div>}
        {synced && report === 'demand' && <BingDemandCard projectName={projectName} />}
        {synced && report === 'settings' && <BingSiteSettingsCard siteUrl={siteUrl} snapshots={site.data?.snapshots ?? []} />}
      </div>
      {!isEmbed() && !demo && (
        <div className="pt-8">
          <SettingSection title="Setup">
            <SettingRow name="Connection" value={connection.domain} quiet="Authorized">
              <p>
                This project reads {siteUrl}.{connection.updatedAt && connection.authMethod !== BingAuthMethods.oauth ? ` The API key was last saved ${formatTimestamp(connection.updatedAt)}.` : ''} Disconnecting keeps the saved history, which returns when you choose the same site again.
              </p>
              <div>
                <WriteButton variant="outline" size="lg" className="text-negative" onClick={asyncHandler(onDisconnect)}>Disconnect</WriteButton>
              </div>
            </SettingRow>
          </SettingSection>
        </div>
      )}
    </section>
  )
}

/** How often the card checks a queued or running Bing sync. */
const BING_SYNC_POLL_MS = 5_000

function isActiveRun(run: { status: string } | undefined): boolean {
  return run?.status === RunStatuses.queued || run?.status === RunStatuses.running
}

function BingFirstSyncCard({ projectName, loadedAt }: { projectName: string; loadedAt: number }) {
  const queryClient = useQueryClient()
  // The latest bing-sync run decides what the card shows, not this card's own
  // state, so a sync still reads as running after leaving the tab, a reload,
  // or when Refresh search data or a schedule started it.
  const latestRun = useQuery({
    ...getApiV1ProjectsByNameRunsOptions({ client: heyClient, path: { name: projectName }, query: { kind: RunKinds['bing-sync'], limit: 1 } }),
    refetchInterval: (query) => (isActiveRun(query.state.data?.[0]) ? BING_SYNC_POLL_MS : false),
    // An embed has no sync button and reads only its own surfaces.
    enabled: !isEmbed(),
  })
  const latest = latestRun.data?.[0]
  const running = isActiveRun(latest)
  const [starting, setStarting] = useState(false)

  // A sync that finished after Bing's data was last read stored new data: read
  // it again. Also covers a sync that finished while this tab was elsewhere.
  const finishedAt = latest && !running && latest.finishedAt ? Date.parse(latest.finishedAt) : 0
  useEffect(() => {
    if (finishedAt > loadedAt) invalidateQueriesForRunKind(queryClient, RunKinds['bing-sync'], projectName)
  }, [finishedAt, loadedAt, queryClient, projectName])

  async function handleSync() {
    setStarting(true)
    try {
      const run = await triggerBingSync(projectName)
      // The run tracker announces the finish and refreshes Bing's data even if
      // this card is gone by then.
      trackRun({ id: run.id, projectId: run.projectId, kind: RunKinds['bing-sync'], projectLabel: projectName, sourceAction: 'bing-sync' })
      await latestRun.refetch()
      addToast({
        title: 'Bing sync started',
        detail: 'Search data appears here when it finishes.',
        tone: 'neutral',
        dedupeKey: `bing:sync:${projectName}`,
        dedupeMode: 'replace',
      })
    } catch (e) {
      addToast({
        title: 'Bing sync could not start',
        detail: extractErrorMessage(e),
        tone: 'negative',
        dedupeKey: `bing:sync:${projectName}`,
        dedupeMode: 'replace',
      })
    } finally {
      setStarting(false)
    }
  }
  const lastFailed = !running && latest?.status === RunStatuses.failed
  return (
    <EmptyState
      title="No Bing search data yet"
      action={!isEmbed() && (
        <WriteButton size="lg" disabled={running || starting} onClick={asyncHandler(handleSync)}>
          {running || starting ? 'Sync running…' : lastFailed ? 'Try the sync again' : 'Sync Bing data now'}
        </WriteButton>
      )}
    >
      {running ? `Bing sync ${latest?.status === RunStatuses.queued ? 'queued' : 'running'}. Search data appears here when it finishes.` : 'It arrives with the daily refresh.'}
      {lastFailed && <span className="mt-2 block text-negative">Last sync failed{latest?.error ? `: ${formatRunErrorOneLine(latest.error)}` : '.'}</span>}
    </EmptyState>
  )
}

// ── Search performance ───────────────────────────────────────────────────────

function BingPerformanceCard({ projectName, siteUrl, range }: { projectName: string; siteUrl: string; range: MetricsWindow }) {
  const path = { name: projectName }
  const traffic = useQuery({
    ...getApiV1ProjectsByNameBingTrafficOptions({
      client: heyClient,
      path,
      query: { window: range },
    }),
    staleTime: GSC_STALE_MS,
    placeholderData: keepPreviousData,
  })
  // Weekly totals over every named query: the position figure, its change and its line.
  const weekly = useQuery({
    ...getApiV1ProjectsByNameBingQueriesOptions({
      client: heyClient,
      path,
      query: { window: range, groupBy: 'week' },
    }),
    staleTime: GSC_STALE_MS,
    placeholderData: keepPreviousData,
  })
  const coverageTrend = useQuery({
    ...getApiV1ProjectsByNameTrendsOptions({
      client: heyClient,
      path,
      query: { surface: 'index-coverage', window: range },
    }),
    staleTime: GSC_STALE_MS,
    placeholderData: keepPreviousData,
  })
  // One figure at a time, so the chart keeps one scale.
  const [shown, setShown] = usePageChoice<BingChartKey>('bingShow', 'clicks', BING_CHART_KEYS)
  const [showTrend, setShowTrend] = useState(true)
  const [pair, setPair] = usePageChoice<'one' | 'both'>('bingPair', 'one', ['one', 'both'])
  const [chartOpen, setChartOpen] = useState(true)

  const data = traffic.data
  const bingIndexed = coverageTrend.data?.groups.find((group) => group.key === 'bing')?.figures.find((figure) => figure.key === 'indexed') ?? null
  const comparison = data?.periodComparison ?? null

  if (traffic.isPending) {
    return <p role="status" className="grid min-h-[280px] place-items-center text-copy-15 text-secondary">Loading Bing search data…</p>
  }
  if (traffic.isError || !data) {
    return <FailedReads reads={[traffic]}>Could not load Bing search data: {extractErrorMessage(traffic.error)}</FailedReads>
  }
  const positionValue = weekly.data?.totals?.avgImpressionPosition ?? null
  const positionChange = bingPositionChange(weekly.data?.comparison)
  const trafficBasis = comparison?.comparable ? `vs prior ${comparison.days} ${comparison.days === 1 ? 'day' : 'days'}` : undefined
  // The card prints one basis for the group and hides each figure's own, so
  // share it only when position was compared over the same period. Traffic can
  // split its window in half while the weekly position compares the full one.
  const sharedBasis = trafficBasis !== undefined && (positionChange.kind !== 'delta' || positionChange.basis === trafficBasis) ? trafficBasis : undefined
  const performanceGroup: TrendCardGroup = {
    key: 'performance',
    label: 'Bing search',
    help: `${gscComparisonBasisText(comparison)} Clicks, impressions and click rate are Bing’s daily totals for the whole site. The queries and pages below are the ones Bing names, reported per week, so they do not add up to the site total.`,
    basis: sharedBasis,
    figures: BING_CHART_METRICS.map((metric): TrendCardFigure => {
      if (metric.key === 'position') {
        return {
          key: metric.key,
          label: metric.label,
          help: BING_POSITION_HELP,
          value: positionValue === null ? 'Not recorded' : metric.format(positionValue),
          stateValue: positionValue === null,
          change: positionChange,
          interactive: true,
          disabled: positionValue === null,
        }
      }
      const value = data.totals[metric.key]
      return {
        key: metric.key,
        label: metric.label,
        value: metric.format(value),
        change: gscTrendChange(comparison, metric.key, false),
        interactive: true,
        disabled: data.rows.length === 0,
      }
    }),
  }
  const indexedGroup: TrendCardGroup | null = bingIndexed
    ? {
        key: 'indexed',
        label: 'Indexed pages',
        basis: sharedLevelBasis([bingIndexed]),
        figures: [
          {
            key: BING_INDEXED_KEY,
            label: 'Bing',
            value: bingIndexed.value === null ? 'Not recorded' : bingIndexed.value.toLocaleString(),
            stateValue: bingIndexed.value === null,
            change: levelTrendChange(bingIndexed.change, bingIndexed.unit),
            interactive: true,
            disabled: bingIndexed.value === null,
          },
        ],
      }
    : null

  // One chart row per calendar day, from where the server's fit starts: the
  // window start, or the first stored day when the window reaches further
  // back than the sync. A day Bing sent no row for is a zero day.
  const first = data.rows[0]?.date
  const last = data.rows.at(-1)?.date
  const earliest = data.earliestAvailableDate
  const start = data.window.startDate && earliest && data.window.startDate > earliest ? data.window.startDate : (earliest ?? data.window.startDate ?? first)
  const end = data.window.endDate ?? last
  const byDate = new Map(data.rows.map((row) => [row.date, row]))
  const positionByWeek = new Map((weekly.data?.weekly ?? []).map((row) => [row.date, row.avgImpressionPosition]))
  const indexedByDate = new Map((bingIndexed?.series ?? []).map((point) => [point.date, point.value]))
  const chartRows =
    start && end
      ? calendarDateRange(start, end).map((date) => {
          const row = byDate.get(date)
          return {
            date,
            clicks: row?.clicks ?? 0,
            impressions: row?.impressions ?? 0,
            ctr: row && row.impressions > 0 ? row.ctr : null,
            position: positionByWeek.get(date) ?? null,
            [BING_INDEXED_KEY]: indexedByDate.get(date) ?? null,
          }
        })
      : []
  const metric = BING_CHART_METRICS.find(entry => entry.key === shown)
  const series: TrendChartSeries[] = metric ? [{
    dataKey: metric.key, label: metric.label, color: 'var(--you)', axisId: metric.key,
    inverted: 'inverted' in metric ? metric.inverted : undefined, formatValue: metric.format,
    trend: showTrend && metric.key !== 'position' ? data.trends[metric.key] : null,
    // Position arrives once a week, so its line joins the weeks.
    connectNulls: metric.key === 'position',
  }] : bingIndexed ? [{
    dataKey: BING_INDEXED_KEY, label: 'Bing indexed pages', color: 'var(--you)', axisId: BING_INDEXED_KEY,
    formatValue: (v: number) => v.toLocaleString(), connectNulls: true,
  }] : []

  return (
    <div className="space-y-10">
      <h2 className="sr-only">Search performance</h2>
      <TrendCard
        variant="v8"
        name="Bing search figures"
        mode="compare"
        groups={indexedGroup ? [performanceGroup, indexedGroup] : [performanceGroup]}
        selected={pair === 'both' ? ['clicks', 'impressions'] : [shown]}
        refreshing={traffic.isFetching && traffic.isPlaceholderData}
        onSelect={key => { setShown(key as BingChartKey); setPair('one') }}
        chart={!chartOpen ? null : chartRows.length > 0 ? pair === 'both' ? (
          <SideBySideCharts engine="Bing" data={chartRows} trends={showTrend ? data.trends : undefined} />
        ) : (
          <MultiAxisTrendChart
            height={336}
            data={chartRows}
            xKey="date"
            series={series}
            xTickFormatter={formatChartDateTick}
            labelFormatter={formatChartDateLabel}
            ariaLabel="Daily Bing search figures"
          />
        ) : <p className="grid min-h-[280px] place-items-center text-center text-copy-15 text-secondary">Bing reported no search traffic in this period.</p>}
        legendExtra={chartOpen ? <>
          <SideBySideSwitch on={pair === 'both'} onChange={on => setPair(on ? 'both' : 'one')} />
          {(pair === 'both' || (metric && metric.key !== 'position')) && <label className="flex min-h-9 cursor-pointer items-center gap-2 text-copy-14 pointer-coarse:min-h-11">
            <input
              type="checkbox"
              className="size-4 accent-(--you) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you)"
              checked={showTrend}
              onChange={(e) => setShowTrend(e.target.checked)}
            />
            Trend line
          </label>}
        </> : undefined}
        controls={<TrendToggle expanded={chartOpen} onChange={setChartOpen} />}
      />
      <BingSearchTable projectName={projectName} siteUrl={siteUrl} range={range} />
    </div>
  )
}

type SearchTab = 'queries' | 'pages'

type BingSearchRow = { key: string; clicks: number; impressions: number; ctr: number; avgImpressionPosition: number | null; avgClickPosition: number | null; weeks: number }

function BingSearchTable({ projectName, siteUrl, range }: { projectName: string; siteUrl: string; range: MetricsWindow }) {
  const [tab, setTab] = usePageChoice<SearchTab>('bingList', 'queries', ['queries', 'pages'])
  const tabsId = useId()
  const [search, setSearch] = useState('')
  // The server searches every saved row. It is asked once typing pauses, so each keystroke is not a read.
  const filter = useDebouncedValue(search.trim(), 300) || undefined
  const path = { name: projectName }
  const queriesRead = useQuery({
    ...getApiV1ProjectsByNameBingQueriesOptions({ client: heyClient, path, query: { window: range, query: tab === 'queries' ? filter : undefined, limit: LIST_LIMIT } }),
    staleTime: GSC_STALE_MS,
    placeholderData: keepPreviousData,
  })
  const pagesRead = useQuery({
    ...getApiV1ProjectsByNameBingPagesOptions({ client: heyClient, path, query: { window: range, page: tab === 'pages' ? filter : undefined, limit: LIST_LIMIT } }),
    staleTime: GSC_STALE_MS,
    placeholderData: keepPreviousData,
  })
  const read = tab === 'queries' ? queriesRead : pagesRead
  const rows: BingSearchRow[] = tab === 'queries'
    ? (queriesRead.data?.rows ?? []).map(row => ({ key: row.query, ...row }))
    : (pagesRead.data?.rows ?? []).map(row => ({ key: row.page, ...row }))
  const total = read.data?.totalMatching ?? 0
  const columns: ReportColumn<BingSearchRow>[] = [
    { key: 'key', label: tab === 'queries' ? 'Query' : 'Page', value: row => row.key, render: row => (
      <RowSheet
        label={tab === 'pages' ? <MiddleTruncatedText value={sitePath(row.key, siteUrl)} title={row.key} /> : row.key}
        title={tab === 'pages' ? sitePath(row.key, siteUrl) : row.key}
        description={tab === 'pages' ? row.key : 'Query on Bing'}
      >
        <BingRowDetail projectName={projectName} siteUrl={siteUrl} range={range} tab={tab} rowKey={row.key} />
      </RowSheet>
    ) },
    ...BING_CHART_METRICS.map((metric): ReportColumn<BingSearchRow> => {
      const value = (row: BingSearchRow) => metric.key === 'position' ? row.avgImpressionPosition : row[metric.key]
      return {
        key: metric.key, label: metric.label, title: metric.title, number: true, first: metric.inverted ? 'asc' : 'desc', width: 'w-[124px]',
        value, render: row => { const reading = value(row); return reading === null ? 'Not reported' : metric.format(reading) },
      }
    }),
    { key: 'clickPosition', label: 'Click position', title: 'Average position when someone clicked', number: true, first: 'asc', width: 'w-[136px]', more: true,
      value: row => row.avgClickPosition, render: row => formatPosition(row.avgClickPosition) },
    { key: 'weeks', label: 'Weeks shown', title: 'Weeks Bing named it in this period', number: true, first: 'desc', width: 'w-[136px]', more: true, value: row => row.weeks },
  ]
  const view = useReportColumns('bing-search', columns)
  const table = useReportTable(rows, view.shown, { initialOrder: MOST_CLICKS })

  return (
    <section aria-label="Queries and pages on Bing" className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <CountTabs
          id={tabsId}
          label="Bing search rows"
          value={tab}
          onChange={next => { setTab(next); setSearch(''); table.setPage(1) }}
          tabs={[
            { key: 'queries', label: 'Queries', count: queriesRead.data?.totalMatching },
            { key: 'pages', label: 'Pages', count: pagesRead.data?.totalMatching },
          ]}
        />
        <div className="ml-auto flex flex-wrap items-center gap-3 max-sm:ml-0 max-sm:w-full">
          {search && <Button type="button" variant="ghost" size="lg" onClick={() => setSearch('')}>Clear filters</Button>}
          <DataTableSearch
            value={search}
            onChange={setSearch}
            label={tab === 'queries' ? 'Find a Bing query' : 'Find a Bing page'}
            placeholder={tab === 'queries' ? 'Find a query' : 'Find a page'}
          />
          <ColumnsMenu columns={view} />
          <ExportRows key={tab} project={projectName} name={`bing-${tab}`} columns={columns} rows={rows} />
        </div>
      </div>
      <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tab}`} className={cn('transition-opacity', read.isPlaceholderData && 'opacity-60')}>
        {read.isError ? <FailedReads reads={[read]}>Could not load Bing {tab}: {extractErrorMessage(read.error)}</FailedReads>
          : read.isPending ? <p role="status" className="py-6 text-copy-15 text-secondary">Loading…</p>
            : table.totalRows === 0 ? (
              <p className="border-t border-(--line-control) py-6 text-copy-15 text-secondary">{filter ? `No ${tab} match “${filter}” in this period.` : `Bing named no ${tab} in this period.`}</p>
            ) : (
              <ReportRows table={table} label={tab === 'queries' ? 'Bing queries' : 'Bing pages'} itemLabel={tab} rowKey={row => row.key}
                note={total > rows.length ? `The ${rows.length.toLocaleString()} ${tab} with the most clicks of ${total.toLocaleString()}. Sorting covers these, and the search covers all.` : undefined} />
            )}
      </div>
    </section>
  )
}

/** A row's own weeks from the store, and on request the other side of the pair live from Bing. */
function BingRowDetail({ projectName, siteUrl, range, tab, rowKey }: { projectName: string; siteUrl: string; range: MetricsWindow; tab: SearchTab; rowKey: string }) {
  const path = { name: projectName }
  const [live, setLive] = useState(false)
  const queryWeeks = useQuery({
    ...getApiV1ProjectsByNameBingQueriesOptions({
      client: heyClient,
      path,
      query: { window: range, query: rowKey, match: 'exact', groupBy: 'week' },
    }),
    staleTime: GSC_STALE_MS,
    enabled: tab === 'queries',
  })
  const pageWeeks = useQuery({
    ...getApiV1ProjectsByNameBingPagesOptions({
      client: heyClient,
      path,
      query: { window: range, page: rowKey, match: 'exact', groupBy: 'week' },
    }),
    staleTime: GSC_STALE_MS,
    enabled: tab === 'pages',
  })
  const queryPages = useQuery({
    ...getApiV1ProjectsByNameBingQueryPagesOptions({
      client: heyClient,
      path,
      query: { query: rowKey },
    }),
    staleTime: GSC_STALE_MS,
    retry: false,
    enabled: live && tab === 'queries',
  })
  const pageQueries = useQuery({
    ...getApiV1ProjectsByNameBingPageQueriesOptions({
      client: heyClient,
      path,
      query: { page: rowKey },
    }),
    staleTime: GSC_STALE_MS,
    retry: false,
    enabled: live && tab === 'pages',
  })
  const weeks = (tab === 'queries' ? queryWeeks.data?.weekly : pageWeeks.data?.weekly) ?? []
  const liveRead = tab === 'queries' ? queryPages : pageQueries
  const liveRows = liveRead.data?.rows ?? []
  const otherNoun = tab === 'queries' ? 'Pages' : 'Queries'
  const weeksRead = tab === 'queries' ? queryWeeks : pageWeeks

  return (
    <div className="space-y-10">
      <section className="space-y-2">
        <h3 className="text-copy-15-strong text-primary">By week</h3>
        {weeksRead.isError ? <FailedReads reads={[weeksRead]}>Could not load the weeks.</FailedReads>
          : weeks.length === 0 ? <p className="text-copy-14 text-secondary">{weeksRead.isPending ? 'Loading…' : 'No weeks in this period.'}</p>
            : <PlainTable label="By week" head={['Week', 'Clicks', 'Impressions', 'Avg position']}
                rows={weeks.map(week => [formatChartDateLabel(week.date), week.clicks.toLocaleString(), week.impressions.toLocaleString(), formatPosition(week.avgImpressionPosition)])} />}
      </section>
      <section className="space-y-3">
        <h3 className="text-copy-15-strong text-primary">
          {otherNoun} for this {tab === 'queries' ? 'query' : 'page'}
          {liveRead.isSuccess && <span className="ml-2 text-copy-14 text-secondary">from Bing, by week</span>}
        </h3>
        {!live && (isEmbed() ? (
          <p className="text-copy-14 text-secondary">Not available here.</p>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" variant="outline" size="lg" onClick={() => setLive(true)}>
              <Zap className="size-4" aria-hidden="true" />
              Load {otherNoun.toLowerCase()} from Bing
            </Button>
            <InfoTooltip text={BING_LIVE_HELP} />
          </div>
        ))}
        {live && liveRead.isPending && <p role="status" className="text-copy-14 text-secondary">Asking Bing…</p>}
        {live && liveRead.isError && (
          <Notice tone="caution" action={(
            <Button type="button" variant="outline" size="lg" onClick={() => void liveRead.refetch()}>
              <RefreshCw className="size-4" aria-hidden="true" />
              Try again
            </Button>
          )}>
            Bing refused this read: {extractErrorMessage(liveRead.error)} Nothing was stored.
          </Notice>
        )}
        {live && liveRead.isSuccess && (liveRows.length === 0
          ? <p className="text-copy-14 text-secondary">Bing named no {otherNoun.toLowerCase()} for this {tab === 'queries' ? 'query' : 'page'}.</p>
          : <PlainTable label={`${otherNoun} from Bing`} head={[tab === 'queries' ? 'Page' : 'Query', 'Week', 'Clicks', 'Impressions', 'Avg position']}
              rows={liveRows.map(row => [
                tab === 'queries' ? <MiddleTruncatedText value={sitePath(row.key, siteUrl)} title={row.key} /> : row.key,
                row.date ? formatChartDateLabel(row.date) : 'No date', row.clicks.toLocaleString(), row.impressions.toLocaleString(), formatPosition(row.avgImpressionPosition),
              ])} />)}
      </section>
    </div>
  )
}

// ── Search demand ────────────────────────────────────────────────────────────

function BingDemandCard({ projectName }: { projectName: string }) {
  const demand = useQuery({
    ...getApiV1ProjectsByNameBingKeywordDemandOptions({
      client: heyClient,
      path: { name: projectName },
    }),
    staleTime: GSC_STALE_MS,
  })
  const [find, setFind] = useState('')
  const market = demand.data?.market
  const stored = demand.data?.rows ?? []
  const table = useReportTable(stored.filter(row => matchesSearch(row.query, find)), [
    { key: 'query', label: 'Tracked query', value: row => row.query, render: row => (
      <RowSheet label={row.query} title={row.query} description="Searches on Bing by week">
        <BingDemandHistory projectName={projectName} query={row.query} />
      </RowSheet>
    ) },
    // A measured zero still sorts above missing evidence.
    { key: 'average', label: 'Searches a week', number: true, width: 'w-[180px]', value: row => row.avgWeeklyImpressions, render: row => formatCount(row.avgWeeklyImpressions) },
    { key: 'latest', label: 'Latest week', number: true, width: 'w-[180px]', value: row => row.latestImpressions, render: row => formatCount(row.latestImpressions) },
  ], { initialOrder: { key: 'average', dir: 'desc' } })
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
        <h2 className="flex items-center gap-2 text-heading-18 text-primary">
          Search demand
          {market && (
            <InfoTooltip
              label={`${market.country.toUpperCase()} · ${market.language}`}
              text="Exact-match Bing searches per week for your tracked queries, averaged over the weeks stored. This is demand, not your traffic. Refreshed weekly."
            />
          )}
        </h2>
        {stored.length > 0 && <DataTableSearch className="sm:ml-auto" label="Find a tracked query" placeholder="Find a query" value={find} onChange={next => { setFind(next); table.setPage(1) }} />}
      </div>
      {demand.isError ? <FailedReads reads={[demand]}>Could not load search demand: {extractErrorMessage(demand.error)}</FailedReads>
        : demand.isPending ? <p role="status" className="py-6 text-copy-15 text-secondary">Loading…</p>
          : table.totalRows === 0 ? <p className="border-t border-(--line-control) py-6 text-copy-15 text-secondary">{find ? 'No queries match this search.' : 'No search demand stored yet. It is read weekly for tracked queries.'}</p>
            : <ReportRows table={table} label="Search demand" itemLabel="queries" rowKey={row => row.query} />}
    </section>
  )
}

function BingDemandHistory({ projectName, query }: { projectName: string; query: string }) {
  const history = useQuery({
    ...getApiV1ProjectsByNameBingKeywordDemandOptions({
      client: heyClient,
      path: { name: projectName },
      query: { query },
    }),
    staleTime: GSC_STALE_MS,
  })
  const weeks = history.data?.history ?? []
  if (history.isError) return <FailedReads reads={[history]}>Could not load the weeks.</FailedReads>
  if (history.isPending) return <p role="status" className="text-copy-14 text-secondary">Loading…</p>
  if (weeks.length === 0) return <p className="text-copy-14 text-secondary">No weeks stored.</p>
  return <PlainTable label="Searches by week" head={['Week', 'Exact', 'Broad']}
    rows={weeks.map(week => [formatChartDateLabel(week.date), week.impressions.toLocaleString(), week.broadImpressions.toLocaleString()])} />
}

// ── Index and crawl ──────────────────────────────────────────────────────────

type IndexTab = 'not-indexed' | 'unknown' | 'indexed' | 'inspections' | 'crawl'

const LIST_COLUMN = { width: 'w-[190px]' } as const
const indexState = (row: Pick<BingUrlInspectionDto, 'inIndex'>) => row.inIndex == null ? 'Unknown' : row.inIndex ? 'Yes' : 'No'

function BingIndexCard({ projectName, siteUrl, readOnlySignIn, snapshots, heading, titled }: {
  projectName: string
  siteUrl: string
  readOnlySignIn: boolean
  snapshots: readonly BingSiteSnapshotDto[] | undefined
  /** Site and source, for the line under the page title. Null while another report is on screen. */
  heading: readonly string[] | null
  /** No tab names the report, so it needs a heading of its own. */
  titled: boolean
}) {
  const queryClient = useQueryClient()
  const demo = isPublicDemo()
  const { canWrite } = useAccount()
  const canAct = canWrite && !isEmbed() && !demo
  const path = { name: projectName }
  const coverage = useQuery({
    ...getApiV1ProjectsByNameBingCoverageOptions({ client: heyClient, path }),
    staleTime: GSC_STALE_MS,
  })
  const inspections = useQuery({
    ...getApiV1ProjectsByNameBingInspectionsOptions({
      client: heyClient,
      path,
    }),
    staleTime: GSC_STALE_MS,
  })
  const crawl = useQuery({
    ...getApiV1ProjectsByNameBingCrawlStatsOptions({
      client: heyClient,
      path,
      query: { days: '30' },
    }),
    staleTime: GSC_STALE_MS,
    enabled: !demo,
  })
  const [tab, setTab] = usePageChoice<IndexTab>('bingIndexList', 'not-indexed', ['not-indexed', 'unknown', 'indexed', 'inspections', 'crawl'])
  const tabsId = useId()
  const [submitting, setSubmitting] = useState(false)
  const [inspectionUrl, setInspectionUrl] = useState('')
  // Bing can make a page check wait up to a minute for the next one to start.
  const [inspecting, setInspecting] = useState(false)
  const [inspectionResult, setInspectionResult] = useState<ApiBingInspection | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [find, setFind] = useState('')
  const quota = quotaPayload(snapshotOf(snapshots, 'url-submission-quota'))
  const summary = coverage.data?.summary
  const latestCrawl = crawl.data?.rows[0]
  const notIndexed = coverage.data?.notIndexed ?? []
  const unknown = coverage.data?.unknown ?? []
  const indexed = coverage.data?.indexed ?? []
  const inspectionRows = inspections.data ?? []

  async function submit(body: { urls: string[] } | { allUnindexed: true }, key: string) {
    if (!canAct) return
    setSubmitting(true)
    setError(null)
    try {
      const result = await bingRequestIndexing(projectName, body)
      const { succeeded, failed, total } = result.summary
      addToast({
        title: failed === 0 ? 'Sent to Bing' : 'Some URLs were not sent',
        detail: failed === 0 ? `${succeeded} of ${total} URL${total === 1 ? '' : 's'} submitted.` : `${succeeded} of ${total} submitted, ${failed} not sent.`,
        tone: failed === 0 ? 'positive' : 'caution',
        dedupeKey: `bing:indexing:${projectName}:${key}`,
        dedupeMode: 'replace',
      })
      await invalidateProjectQueryDomain(queryClient, 'bing')
    } catch (e) {
      const message = extractErrorMessage(e)
      setError(message)
      addToast({
        title: 'Bing submission failed',
        detail: message,
        tone: 'negative',
        dedupeKey: `bing:indexing:${projectName}:${key}`,
        dedupeMode: 'replace',
      })
    } finally {
      setSubmitting(false)
    }
  }

  async function inspect() {
    if (!canAct || inspecting || !inspectionUrl.trim()) return
    setInspecting(true)
    setError(null)
    try {
      const result = await inspectBingUrl(projectName, inspectionUrl.trim())
      setInspectionResult(result)
      await invalidateProjectQueryDomain(queryClient, 'bing')
    } catch (e) {
      setError(extractErrorMessage(e))
    } finally {
      setInspecting(false)
    }
  }

  const lists = { 'not-indexed': notIndexed, unknown, indexed }
  const listRows = tab === 'inspections' ? inspectionRows : tab === 'crawl' ? [] : lists[tab]
  const pageColumn: ReportColumn<BingUrlInspectionDto> = { key: 'url', label: 'Page', value: row => sitePath(row.url, siteUrl), render: row => (
    <ReportUrl url={row.url} path={sitePath(row.url, siteUrl)} title="Page on Bing" facts={[
      ['In the index', indexState(row)], ['HTTP', row.httpCode ?? 'Not reported'],
      ['Last crawled', row.lastCrawledDate ? formatTimestamp(row.lastCrawledDate) : 'No crawl date'],
      ['Indexed on', row.inIndexDate ? formatTimestamp(row.inIndexDate) : 'Not reported'],
      ['Inspected', formatTimestamp(row.inspectedAt)],
    ]} />
  ) }
  const httpColumn: ReportColumn<BingUrlInspectionDto> = { key: 'http', label: 'HTTP', ...LIST_COLUMN, value: row => row.httpCode, render: row => row.httpCode ?? 'Not reported' }
  const table = useReportTable(listRows.filter(row => matchesSearch(urlSearchText(row.url), find)), [
    pageColumn,
    ...(tab === 'inspections' ? [
      { key: 'inIndex', label: 'In the index', width: 'w-[140px]', value: indexState, render: (row: BingUrlInspectionDto) => (
        <ToneBadge tone={row.inIndex == null ? 'neutral' : row.inIndex ? 'positive' : 'negative'}>{indexState(row)}</ToneBadge>
      ) },
      httpColumn,
      { key: 'inspected', label: 'Inspected', first: 'desc' as const, ...LIST_COLUMN, value: (row: BingUrlInspectionDto) => Date.parse(row.inspectedAt), render: (row: BingUrlInspectionDto) => formatTimestamp(row.inspectedAt) },
    ] : tab === 'not-indexed' ? [httpColumn] : [
      { key: 'crawled', label: 'Last crawled', first: 'desc' as const, ...LIST_COLUMN, value: (row: BingUrlInspectionDto) => row.lastCrawledDate ? Date.parse(row.lastCrawledDate) : null,
        render: (row: BingUrlInspectionDto) => row.lastCrawledDate ? formatTimestamp(row.lastCrawledDate) : 'No crawl date' },
    ]),
  ])
  const crawlTable = useReportTable(crawl.data?.rows ?? [], crawlColumns, { initialOrder: { key: 'date', dir: 'desc' } })

  const tabs: CountTab<IndexTab>[] = [
    { key: 'not-indexed', label: 'Not indexed', count: coverage.isSuccess ? notIndexed.length : null },
    { key: 'unknown', label: 'Status unknown', count: coverage.isSuccess ? unknown.length : null },
    { key: 'indexed', label: 'Indexed', count: coverage.isSuccess ? indexed.length : null },
    { key: 'inspections', label: 'Inspections', count: inspections.isSuccess ? inspectionRows.length : null },
  ]
  if (!demo) tabs.push({ key: 'crawl', label: 'Crawl by day' })
  const submits = canAct && (tab === 'not-indexed' || tab === 'unknown') && coverage.isSuccess
  const canSubmit = submits && !readOnlySignIn
  const read = tab === 'crawl' ? crawl : tab === 'inspections' ? inspections : coverage

  return (
    <section className="space-y-10">
      {heading && <PageHead line={[...heading, coverage.isSuccess && (coverage.data.lastInspectedAt ? `Last inspected ${formatTimestamp(coverage.data.lastInspectedAt)}` : 'No inspection history yet')]} />}
      <h2 className={titled ? 'flex items-center gap-2 text-heading-18 text-primary' : 'sr-only'}>
        {demo ? 'Index coverage' : 'Index and crawl'}
        {demo && <InfoTooltip text="This demo includes saved index coverage and URL inspections." />}
      </h2>
      {latestCrawl && latestCrawl.crawlErrors > 0 && (
        <Notice tone="caution">
          Bingbot got errors from {latestCrawl.crawlErrors === 1 ? '1 URL' : `${latestCrawl.crawlErrors.toLocaleString()} URLs`} on {formatChartDateLabel(latestCrawl.date)}.{' '}
          {tab !== 'crawl' && <TextButton onClick={() => { setTab('crawl'); setFind('') }}>See the crawl by day</TextButton>}
        </Notice>
      )}
      {coverage.isError ? <FailedReads reads={[coverage]}>Could not load index coverage.</FailedReads>
        : coverage.isPending ? <p role="status" className="grid min-h-[120px] place-items-center text-copy-15 text-secondary">Loading index coverage…</p>
          : !summary?.total ? (
            <p className="text-copy-15 text-secondary">{demo ? 'No saved coverage data.' : 'No coverage data yet. Inspect URLs to build it.'}</p>
          ) : (
            <TrendCard variant="v8" name="Bing index coverage" selected={[]} onSelect={() => {}} groups={[{ key: 'coverage', figures: [
              { key: 'indexed', label: 'Indexed', value: summary.indexed.toLocaleString(), detail: `${formatPercent(summary.percentage, RatioUnits.percent)} of ${summary.total.toLocaleString()} inspected ${summary.total === 1 ? 'page' : 'pages'}` },
              { key: 'not-indexed', label: 'Not indexed', value: summary.notIndexed.toLocaleString() },
              { key: 'unknown', label: 'Status unknown', value: (summary.unknown ?? 0).toLocaleString(), help: 'Bing gave no clear answer about these pages.' },
            ] }]} />
          )}

      <section aria-label="Bing pages and crawl" className="space-y-4">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <CountTabs
            id={tabsId}
            label="Bing index and crawl lists"
            value={tab}
            onChange={(key) => {
              setTab(key)
              setFind('')
              table.setPage(1)
            }}
            tabs={tabs}
            menuOnPhone
          />
          {tab !== 'crawl' && (
            <div className="ml-auto flex flex-wrap items-center gap-3 max-sm:ml-0 max-sm:w-full">
              {canSubmit && listRows.length > 0 && !find && (
                <>
                  {quota && <span className="text-copy-14 text-secondary">{quota.dailyQuota.toLocaleString()} submissions left today</span>}
                  <WriteButton size="lg" variant="outline" disabled={submitting} onClick={asyncHandler(() => submit({ allUnindexed: true }, 'all'))}>
                    {submitting ? 'Submitting…' : 'Submit all to Bing'}
                  </WriteButton>
                </>
              )}
              {submits && readOnlySignIn && listRows.length > 0 && (
                <InfoTooltip tone="caution" label="Read-only access" text="The built-in sign-in is read-only. Connect with an API key to submit pages." />
              )}
              <DataTableSearch value={find} onChange={next => { setFind(next); table.setPage(1) }}
                label="Find a page on Bing" placeholder="Find a page" />
            </div>
          )}
        </div>
        {error && <Notice tone="negative" role="alert">{error}</Notice>}

        <div id={`${tabsId}-panel`} role="tabpanel" aria-labelledby={`${tabsId}-${tab}`} className="space-y-4">
          {tab === 'inspections' && canAct && (
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Page address" wide>
                <input
                  type="url"
                  aria-label="URL to inspect"
                  placeholder={`${siteUrl.replace(/\/+$/, '')}/page`}
                  value={inspectionUrl}
                  onChange={(e) => setInspectionUrl(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void inspect()
                  }}
                />
              </Field>
              <WriteButton size="lg" disabled={inspecting || !inspectionUrl.trim()} onClick={asyncHandler(inspect)}>
                {inspecting ? 'Inspecting…' : 'Inspect URL'}
              </WriteButton>
            </div>
          )}
          {tab === 'inspections' && inspectionResult && (
            <div className="border-t border-(--line-control) pt-3">
              <p className="text-copy-15-strong text-primary [overflow-wrap:anywhere]">{inspectionResult.url}</p>
              <RowFacts facts={[
                ['In the index', indexState(inspectionResult)], ['HTTP', inspectionResult.httpCode ?? 'Not reported'],
                ['Last crawled', inspectionResult.lastCrawledDate ? formatTimestamp(inspectionResult.lastCrawledDate) : 'No crawl date'],
              ]} />
            </div>
          )}
          {read.isError ? tab !== 'inspections' && tab !== 'crawl' ? null : <FailedReads reads={[read]}>Could not load {tab === 'crawl' ? 'the crawl' : 'inspections'}.</FailedReads>
            : read.isPending ? <p role="status" className="py-6 text-copy-15 text-secondary">Loading…</p>
              : tab === 'crawl' ? crawlTable.totalRows > 0
                ? <ReportRows table={crawlTable} label="Crawl by day" itemLabel="days" rowKey={row => row.date} />
                : <p className="border-t border-(--line-control) py-6 text-copy-15 text-secondary">No crawl stats stored yet.</p>
                : table.totalRows === 0
                  ? <p className="border-t border-(--line-control) py-6 text-copy-15 text-secondary">{find ? 'No pages match this search.' : tab === 'inspections' ? 'No inspections yet.' : 'None.'}</p>
                  : <ReportRows table={table} label={tabs.find(entry => entry.key === tab)!.label} itemLabel={tab === 'inspections' ? 'inspections' : 'pages'} rowKey={row => row.id}
                      actions={canSubmit ? row => (
                        <WriteButton size="sm" variant="ghost" disabled={submitting} onClick={asyncHandler(() => submit({ urls: [row.url] }, row.url))}>Submit</WriteButton>
                      ) : undefined} />}
        </div>
      </section>
    </section>
  )
}

/** The counts to compare day by day. The day itself opens the rest. */
const crawlColumns: ReportColumn<BingCrawlStatsDayDto>[] = [
  { key: 'date', label: 'Day', first: 'desc', value: row => row.date, render: row => (
    <RowSheet label={formatChartDateLabel(row.date)} title={`Crawl on ${formatChartDateLabel(row.date)}`} description="What Bingbot met on the site that day">
      <RowFacts facts={([
        ['Crawled', row.crawledPages], ['In the index', row.inIndex], ['Errors', row.crawlErrors],
        ['Answered 2xx', row.code2xx], ['Moved (301)', row.code301], ['Moved for now (302)', row.code302], ['Answered 4xx', row.code4xx], ['Answered 5xx', row.code5xx], ['Other answers', row.allOtherCodes],
        ['Blocked by robots.txt', row.blockedByRobotsTxt], ['Timeouts', row.connectionTimeout], ['DNS failures', row.dnsFailures], ['Malware', row.containsMalware], ['Inbound links', row.inLinks],
      ] as const).map(([name, count]) => [name, count.toLocaleString()] as const)} />
    </RowSheet>
  ) },
  ...([
    ['crawledPages', 'Crawled'], ['inIndex', 'In the index'], ['crawlErrors', 'Errors'], ['code4xx', '4xx'], ['code5xx', '5xx'], ['inLinks', 'Inbound links'],
  ] as const).map(([key, label]): ReportColumn<BingCrawlStatsDayDto> => ({
    key, label, number: true, width: 'w-[124px]', value: row => row[key], render: row => row[key].toLocaleString(),
  })),
]

// ── Sitemaps ─────────────────────────────────────────────────────────────────

function BingSitemapsCard({ projectName, siteUrl, readOnlySignIn }: { projectName: string; siteUrl: string; readOnlySignIn: boolean }) {
  const { canWrite } = useAccount()
  const coverage = useQuery({
    ...getApiV1ProjectsByNameSitemapsOptions({ client: heyClient, path: { name: projectName } }),
    staleTime: GSC_STALE_MS,
  })
  const [submitting, setSubmitting] = useState(false)
  const [inspecting, setInspecting] = useState(false)

  /** Submit one at a time; resolves with the sitemaps Bing accepted, stopping at the first refusal. */
  async function submit(urls: string[]): Promise<string[]> {
    setSubmitting(true)
    const acceptedUrls: string[] = []
    try {
      for (const url of urls) {
        await bingSubmitSitemap(projectName, url)
        acceptedUrls.push(url)
      }
      const accepted = acceptedUrls.length
      addToast({
        title: accepted === 1 ? 'Sent to Bing' : `${accepted} sitemaps sent to Bing`,
        detail: 'Bing reads it soon. A new sitemap shows in the list after the next Bing sync.',
        tone: 'positive',
        dedupeKey: `bing:submit-sitemap:${projectName}`,
        dedupeMode: 'replace',
      })
    } catch (e) {
      addToast({
        title: acceptedUrls.length > 0 ? `Bing took ${acceptedUrls.length} of ${urls.length}` : 'Bing did not take the sitemap',
        detail: extractErrorMessage(e),
        tone: 'negative',
        dedupeKey: `bing:submit-sitemap:${projectName}`,
        dedupeMode: 'replace',
      })
    } finally {
      setSubmitting(false)
    }
    return acceptedUrls
  }

  async function inspect(sitemapUrl: string) {
    setInspecting(true)
    try {
      await inspectBingSitemap(projectName, { sitemapUrl })
      addToast({
        title: 'Checking sitemap URLs in Bing',
        detail: 'Coverage updates when the check finishes.',
        tone: 'neutral',
        dedupeKey: `bing:inspect-sitemap:${projectName}`,
        dedupeMode: 'replace',
      })
    } catch (e) {
      addToast({
        title: 'Sitemap check could not start',
        detail: extractErrorMessage(e),
        tone: 'negative',
        dedupeKey: `bing:inspect-sitemap:${projectName}`,
        dedupeMode: 'replace',
      })
    } finally {
      setInspecting(false)
    }
  }

  return (
    <SitemapsCard
      engine="Bing"
      data={coverage.isError ? null : coverage.isPending ? undefined : coverage.data.bing}
      loadError={coverage.isError ? extractErrorMessage(coverage.error) : null}
      label={(url) => sitePath(url, siteUrl)}
      canSubmit={canWrite && !readOnlySignIn}
      submitBlocked={readOnlySignIn ? <InfoTooltip tone="caution" label="Read-only access" text="The built-in sign-in is read-only. Connect with an API key to submit sitemaps." /> : undefined}
      onSubmit={submit}
      submitting={submitting}
      onInspect={(url) => void inspect(url)}
      inspecting={inspecting}
      notRead={<p className="text-copy-15 text-secondary">Bing’s sitemap list arrives with the next Bing sync.</p>}
      readOnly={isEmbed()}
    />
  )
}

// ── Site settings ────────────────────────────────────────────────────────────

const OWNER_ONLY_HELP = 'Bing shows this only to the site owner key. Not a failure.'

function BingSiteSettingsCard({ siteUrl, snapshots }: { siteUrl: string; snapshots: readonly BingSiteSnapshotDto[] }) {
  const urlQuota = quotaPayload(snapshotOf(snapshots, 'url-submission-quota'))
  const contentQuota = quotaPayload(snapshotOf(snapshots, 'content-submission-quota'))
  const crawlSettings = crawlSettingsPayload(snapshotOf(snapshots, 'crawl-settings'))
  const listKinds: Array<{
    kind: BingSiteSnapshotKind
    label: string
    columns: Array<{ key: string; label: string }>
  }> = [
    {
      kind: 'blocked-urls',
      label: 'Blocked URLs',
      columns: [
        { key: 'url', label: 'URL' },
        { key: 'entityType', label: 'Type' },
        { key: 'requestType', label: 'Removal' },
        { key: 'daysToExpire', label: 'Days left' },
        { key: 'date', label: 'Added' },
      ],
    },
    { kind: 'page-preview-blocks', label: 'Preview blocks', columns: [] },
    { kind: 'deep-link-blocks', label: 'Sitelink blocks', columns: [] },
    {
      kind: 'query-parameters',
      label: 'URL parameters',
      columns: [
        { key: 'parameter', label: 'Parameter' },
        { key: 'isEnabled', label: 'Enabled' },
        { key: 'source', label: 'Source' },
        { key: 'date', label: 'Added' },
      ],
    },
    {
      kind: 'country-region-settings',
      label: 'Geo-targeting',
      columns: [
        { key: 'url', label: 'URL' },
        { key: 'countryCode', label: 'Country' },
        { key: 'type', label: 'Applies to' },
        { key: 'date', label: 'Added' },
      ],
    },
    {
      kind: 'crawl-issues',
      label: 'Crawl issues',
      columns: [
        { key: 'url', label: 'URL' },
        { key: 'httpCode', label: 'HTTP' },
        { key: 'issues', label: 'Issues' },
        { key: 'inLinks', label: 'Inbound links' },
      ],
    },
    {
      kind: 'fetched-urls',
      label: 'Fetch as Bingbot',
      columns: [
        { key: 'url', label: 'URL' },
        { key: 'fetched', label: 'Fetched' },
        { key: 'expired', label: 'Expired' },
        { key: 'date', label: 'Requested' },
      ],
    },
    { kind: 'connected-pages', label: 'Connected pages', columns: [] },
    {
      kind: 'site-roles',
      label: 'Users and roles',
      columns: [
        { key: 'email', label: 'User' },
        { key: 'role', label: 'Role' },
        { key: 'expired', label: 'Expired' },
        { key: 'date', label: 'Added' },
      ],
    },
  ]

  /** A list setting's row value: its count, or why there is none. */
  function listValue(snapshot: BingSiteSnapshotDto | undefined, rows: Row[] | null): { value: string; help?: string } {
    if (!snapshot) return { value: 'Not read yet' }
    if (snapshot.status === 'unauthorized') return { value: 'Owner key needed', help: OWNER_ONLY_HELP }
    if (snapshot.status === 'failed' && rows === null) return { value: 'Read failed', help: `The last read failed: ${snapshot.error ?? 'no detail'}` }
    const count = rows?.length ?? 0
    return { value: count === 0 ? 'None' : count.toLocaleString() }
  }

  const listRows = listKinds.map(({ kind, label, columns }) => {
    const snapshot = snapshotOf(snapshots, kind)
    const rows = rowsPayload(snapshot)
    const { value, help } = listValue(snapshot, rows)
    const stale = snapshot?.status === 'failed' && rows !== null
    const keys = columns.length > 0 || !rows ? columns : [...new Set(rows.flatMap((row) => Object.keys(row)))].filter((key) => key !== '__type').map((key) => ({ key, label: key }))
    return (
      <SiteSetting key={kind} label={label} value={value} help={help} note={stale ? 'from an earlier sync' : undefined}>
        {rows && rows.length > 0 ? (
          <>
            {stale && <p className="mb-2 text-copy-14 text-caution">The last read failed, so these rows are from an earlier sync: {snapshot?.error ?? 'no detail'}</p>}
            <PlainTable label={label} head={keys.map(column => column.label)} rows={rows.map(row => keys.map((column) => {
              const cell = row[column.key] ?? row[column.key.charAt(0).toUpperCase() + column.key.slice(1)]
              return column.key.toLowerCase() === 'url' && typeof cell === 'string'
                ? <MiddleTruncatedText value={sitePath(cell, siteUrl)} title={cell} /> : cellText(cell, column.key)
            }))} />
          </>
        ) : undefined}
      </SiteSetting>
    )
  })
  const byKind = (kind: BingSiteSnapshotKind) => listRows[listKinds.findIndex((entry) => entry.kind === kind)]
  /** A setting row with no value: why Canonry has none, in the words the list rows above use. */
  const unreadValue = (snapshot: BingSiteSnapshotDto | undefined) => !snapshot ? 'Not read yet' : snapshot.status === 'unauthorized' ? 'Owner key needed' : snapshot.status === 'failed' ? 'Read failed' : 'Not reported'
  const quotaValue = (quota: QuotaPayload | null, snapshot: BingSiteSnapshotDto | undefined) => (quota ? `${quota.dailyQuota.toLocaleString()} today \u00b7 ${quota.monthlyQuota.toLocaleString()} this month` : unreadValue(snapshot))

  return (
    <section className="space-y-4">
      <h2 className="sr-only">Site settings</h2>
      <div role="list" aria-label="Bing site settings" className="border-t border-(--line-control)">
        {byKind('blocked-urls')}
        {byKind('crawl-issues')}
        <SiteSetting label="URL submissions left" value={quotaValue(urlQuota, snapshotOf(snapshots, 'url-submission-quota'))} help="URL submissions Bing will still accept, as of the last sync." />
        <SiteSetting label="Content submissions left" value={quotaValue(contentQuota, snapshotOf(snapshots, 'content-submission-quota'))} />
        <SiteSetting label="Crawl boost" value={crawlSettings ? (crawlSettings.crawlBoostEnabled ? 'On' : crawlSettings.crawlBoostAvailable ? 'Off' : 'Not offered') : unreadValue(snapshotOf(snapshots, 'crawl-settings'))} />
        {crawlSettings && crawlSettings.crawlRate.length === 24 && (
          <SiteSetting label="Crawl rate by hour" value="24 hours">
            <PlainTable label="Crawl rate by hour" head={crawlSettings.crawlRate.map((_, hour) => String(hour))} rows={[crawlSettings.crawlRate]} />
          </SiteSetting>
        )}
        {byKind('fetched-urls')}
        {byKind('query-parameters')}
        {byKind('country-region-settings')}
        {byKind('page-preview-blocks')}
        {byKind('deep-link-blocks')}
        {byKind('connected-pages')}
        {byKind('site-roles')}
      </div>
    </section>
  )
}

/**
 * One setting of the site at Bing: its name and value on a line. A setting with rows opens in
 * place to show them. Help sits beside the value, never inside the toggle.
 */
function SiteSetting({ label, value, help, note, children }: { label: string; value: string; help?: string; note?: string; children?: ReactNode }) {
  const [open, setOpen] = useState(false)
  const line = 'grid min-h-14 grid-cols-[minmax(0,336px)_minmax(0,1fr)_32px] items-center gap-x-6 gap-y-1 py-2 max-sm:grid-cols-[minmax(0,1fr)_32px] max-sm:gap-x-3'
  const name = <span className="text-copy-15-strong text-primary">{label}</span>
  const reading = (
    <span className="flex min-w-0 flex-wrap items-center gap-x-3 text-copy-15 tabular-nums text-primary max-sm:col-start-1 max-sm:row-start-2">
      {value}
      {note && <span className="text-copy-14 text-caution">{note}</span>}
      {!children && help && <InfoTooltip text={help} />}
    </span>
  )
  if (!children) return <div role="listitem" className={cn(line, 'border-b border-(--line-row)')}>{name}{reading}</div>
  return (
    // A <details> may not take the listitem role, so the row wraps it.
    <div role="listitem" className="border-b border-(--line-row)">
      <details className="group" onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary className={cn(line, 'cursor-pointer list-none rounded-lg focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) [&::-webkit-details-marker]:hidden')}>
          {name}
          {reading}
          <ChevronRight className="mx-2 size-4 text-secondary transition-transform group-open:rotate-90" aria-hidden="true" />
        </summary>
        {open && <div className="pb-6">{children}</div>}
      </details>
    </div>
  )
}
