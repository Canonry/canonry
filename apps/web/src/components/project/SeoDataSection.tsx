import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { keepPreviousData, queryOptions, skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate, useSearch } from '@tanstack/react-router'
import { AlertTriangle, ChevronRight, Earth, Search } from 'lucide-react'
import {
  RunKinds,
  SeoAvailability,
  SeoCapabilities,
  SeoKeywordGapKinds,
  SeoKeywordGapSorts,
  SeoMarketRankingFilters,
  SeoMarketRankingGroupKinds,
  SeoMarketRankingOutcomes,
  SeoMarketRankingSorts,
  SeoRankedKeywordBands,
  SeoRankedKeywordSorts,
  SeoRunStatuses,
  SEO_MARKET_RANKING_LOWER_FILTER,
  SEO_TREND_DEFAULT_DAYS,
  formatCalendarDay,
  hostOf,
  seoMarketRankingSortSchema,
  seoRankedKeywordBandSchema,
  seoRankedKeywordSortSchema,
  seoTrendDaysSchema,
  type SeoCompetitor,
  type SeoCompetitorList,
  type SeoContext,
  type SeoDomainIntelligence,
  type SeoDomainIntelligenceList,
  type SeoKeywordGap,
  type SeoKeywordGapKind,
  type SeoKeywordGapList,
  type SeoKeywordMetrics,
  type SeoKeywordMetricsList,
  type SeoMonthlyDemand,
  type SeoMarketRankingFilterWithLower,
  type SeoMarketRankingList,
  type SeoMarketRankingCounts,
  type SeoMarketRankingRow,
  type SeoOverview,
  type SeoProfile,
  type SeoProfileInput,
  type SeoQuote,
  type SeoRankedKeywordBand,
  type SeoRankedKeywordList,
  type SeoRankedKeywordPage,
  type SeoRankedKeywordRow,
  type SeoRankedKeywordSort,
  type SeoRun,
  type SeoSyncInput,
  type SeoTrendDays,
  type SeoTrendMetric,
  type SeoTrends,
} from '@canonry/canonry-contracts'
import {
  getApiV1ProjectsByNameSeoCompetitors,
  getApiV1ProjectsByNameSeoDomainIntelligence,
  getApiV1ProjectsByNameSeoKeywordGaps,
  getApiV1ProjectsByNameSeoKeywordMetrics,
  getApiV1ProjectsByNameSeoMarketRankings,
  getApiV1ProjectsByNameSeoRankedKeywords,
  postApiV1ProjectsByNameSeoRefreshIntents,
} from '@canonry/canonry-api-client'
import {
  getApiV1ProjectsByNameSeoContextOptions,
  getApiV1ProjectsByNameSeoMarketRankingsSummaryOptions,
  getApiV1ProjectsByNameSeoOverviewOptions,
  getApiV1ProjectsByNameSeoProfilesByIdOptions,
  getApiV1ProjectsByNameSeoProfilesOptions,
  getApiV1ProjectsByNameSeoRunsByIdOptions,
  getApiV1ProjectsByNameSeoTrendsOptions,
  postApiV1ProjectsByNameSeoSyncMutation,
  putApiV1ProjectsByNameSeoProfilesByIdMutation,
} from '@canonry/canonry-api-client/react-query'
import {
  appendCompetitors,
  fetchCompetitors,
  heyClient,
  invokeWeb,
  isEmbed,
  isPublicDemo,
} from '../../api.js'
import { useDebouncedValue } from '../../hooks/use-debounced-value.js'
import { usePageChoice } from '../../hooks/use-page-choice.js'
import { useRowRevealFocus } from '../../hooks/use-row-reveal-focus.js'
import { useAccount } from '../../contexts/account-context.js'
import { usePublishAeroView } from '../../contexts/aero-view-context.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { extractApiErrorInfo, extractErrorMessage } from '../../lib/extract-error-message.js'
import { formatSweepDay, viewerIsoDay } from '../../lib/format-helpers.js'
import { trackRun } from '../../lib/run-tracker-store.js'
import { safeExternalUrl } from '../../lib/safe-url.js'
import { seoReportNames } from '../../lib/seo-report-names.js'
import { addToast } from '../../lib/toast-store.js'
import { trackUiFilterChange } from '../../lib/ui-telemetry.js'
import { cn } from '../../lib/utils.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { ActionMenu } from '../shared/ActionMenu.js'
import { CountTabs } from '../shared/CountTabs.js'
import { DataTableSearch, DEFAULT_SHOW_MORE_STEP, MiddleTruncatedText, ShowMoreRows } from '../shared/DataTableControls.js'
import { EmptyState } from '../shared/EmptyState.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { PageHead } from './page-head.js'
import { PeriodMenu } from '../shared/PeriodMenu.js'
import { RankedList, type RankedListItem } from '../shared/RankedList.js'
import { SortableHeader, compareNullsLast, nextSort, type TableSort } from '../shared/SortableHeader.js'
import { TrendCard, type TrendCardFigure } from '../shared/TrendCard.js'
import { WorkspaceTabs } from '../shared/WorkspaceTabs.js'
import { Button } from '../ui/button.js'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '../ui/sheet.js'
import { RankingsStart, languageChoices, supportedReports } from './RankingsSetup.js'
import { SeoOverviewLists, seoReportSearch } from './SeoOverviewLists.js'
import { byFullestProfile } from '../../lib/seo-profiles.js'
import { dailyReadings, seoTrendSeries, sourceChangeNote, type DomainTrendMetricKey } from '../../lib/seo-trend-series.js'
import { SeoMissingRankings } from './SeoMissingRankings.js'
import { OtherSourceReports, SeoSourceMenu, seoSourceLabel } from './SeoSourceMenu.js'

const INITIAL_ROWS = 10
const BATCH_STEP = DEFAULT_SHOW_MORE_STEP

const INTEGER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 0 })
const NUMBER = new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 })
const COMPACT_NUMBER = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 })
const USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 2 })
const WHOLE_USD = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })

type RankingsReportView = 'overview' | 'searches' | 'tracked' | 'pages' | 'demand' | 'gaps' | 'rivals'
type TrackedFilterTab = 'all' | 'first' | 'lower' | 'none' | 'ahead'
type RivalsTab = 'sites' | 'found'

const REPORT_VIEW_LABELS: Record<RankingsReportView, string> = {
  overview: 'Overview',
  searches: 'Searches',
  tracked: 'Tracked',
  pages: 'Pages',
  demand: 'Demand',
  gaps: 'Gaps',
  rivals: 'Competitors',
}

const UNRANKED_STATE_LABELS: Partial<Record<SeoMarketRankingRow['outcome'], string>> = {
  [SeoMarketRankingOutcomes['not-ranked']]: 'Not found',
  [SeoMarketRankingOutcomes['partly-checked']]: 'Not finished',
  [SeoMarketRankingOutcomes.failed]: 'Not read',
  [SeoMarketRankingOutcomes.cancelled]: 'Not read',
}

const RANK_BAND_ITEMS: ReadonlyArray<{ key: SeoRankedKeywordBand; label: string; pickedLabel: string }> = [
  { key: SeoRankedKeywordBands['top-3'], label: 'Top 3', pickedLabel: 'Position 1 to 3' },
  { key: SeoRankedKeywordBands['4-10'], label: '4 to 10', pickedLabel: 'Position 4 to 10' },
  { key: SeoRankedKeywordBands['11-20'], label: '11 to 20', pickedLabel: 'Position 11 to 20' },
  { key: SeoRankedKeywordBands['21-plus'], label: '21 and lower', pickedLabel: 'Position 21 and lower' },
]

const SEO_TREND_PRESETS = ['30d', '90d', '180d'] as const

interface RankingsSearchParams {
  seoProfileId?: string
  seoRunId?: string
  seoView?: string
  seoTrendDays?: SeoTrendDays
  seoTrendMetric?: SeoTrendMetric
  seoTrendKeyword?: string
  seoDemandKeyword?: string
  seoDemandPage?: number
  seoRegion?: string
  seoMarket?: string
  seoShow?: string
  seoSort?: string
  seoQ?: string
  seoBand?: string
  seoGroup?: 'pages'
  seoGapKind?: string
}

function isRunActive(run: SeoRun | undefined | null): boolean {
  return run?.status === SeoRunStatuses.queued || run?.status === SeoRunStatuses.running
}

function readingDay(iso: string | null | undefined): string | null {
  return iso && Number.isFinite(Date.parse(iso)) ? formatSweepDay(iso) : null
}

function formatShortNumber(value: number): string {
  if (!Number.isFinite(value)) return '0'
  return Math.abs(value) >= 1000 ? COMPACT_NUMBER.format(value) : INTEGER.format(Math.round(value))
}

function formatVisits(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return ''
  if (value > 0 && value < 0.5) return 'Under 1'
  return INTEGER.format(Math.round(value))
}

function formatPathOnly(rawUrl: string | null | undefined): string {
  if (!rawUrl) return ''
  try {
    const parsed = new URL(rawUrl)
    return `${parsed.pathname}${parsed.search}${parsed.hash}` || '/'
  } catch {
    return rawUrl.replace(/^https?:\/\/[^/]+/i, '') || rawUrl
  }
}

function formatIntent(intent: string | null): string {
  if (!intent) return ''
  return intent.charAt(0).toUpperCase() + intent.slice(1)
}

function normalizeHost(raw: string | null | undefined): string | null {
  if (!raw) return null
  const host = hostOf(raw) ?? raw.trim().toLowerCase().replace(/^www\./, '')
  return host || null
}

function profileSiteHost(profile: SeoProfile, projectDomain: string | null | undefined, projectName: string): string {
  const firstTarget = profile.targets[0]?.value
  return normalizeHost(firstTarget) ?? normalizeHost(projectDomain) ?? projectName
}

function profileRefreshIssue(
  profile: SeoProfile,
  context: SeoContext,
  connection: SeoContext['connections'][number] | undefined,
  scope: SeoContext['scopes'][number] | undefined,
): string | null {
  if (!context.available) return context.reason || 'Configure a search data source in Settings.'
  if (!connection) return 'This data source is unavailable.'
  if (!scope) return 'The saved measurement scope is no longer available.'
  if (!scope.supported) return scope.reason || 'This scope is not supported for domain data.'
  if (scope.planRevision !== profile.scope.expectedPlanRevision) {
    return 'The measurement plan changed before this profile updated.'
  }
  const allowed = supportedReports(connection, scope)
  if (profile.capabilities.some(cap => !allowed.includes(cap))) {
    return 'This source and scope no longer support every part of this update.'
  }
  return null
}

function latestRefreshCaveat(latest: SeoRun | null | undefined, evidence: SeoRun | null | undefined): { label: string; text: string } | null {
  if (latest && latest.id !== evidence?.id) {
    if (latest.status === SeoRunStatuses.failed) {
      return {
        label: 'Last update failed',
        text: `Last update failed. ${latest.error ?? 'Try updating again.'}${evidence ? ' Showing the results from before it.' : ''}`,
      }
    }
    if (latest.status === SeoRunStatuses.cancelled) {
      return {
        label: 'Last update cancelled',
        text: `Last update cancelled.${evidence ? ' Showing the results from before it.' : ''}`,
      }
    }
    if (latest.status === SeoRunStatuses['reconciliation-required']) {
      return {
        label: 'Last update incomplete',
        text: `Last update needs review.${evidence ? ' Showing the results from before it.' : ''}`,
      }
    }
  }
  if (!evidence) return null
  if (evidence.failedTasks > 0) {
    const noun = evidence.capabilities.includes(SeoCapabilities['market-rankings'])
      ? (evidence.failedTasks === 1 ? 'search' : 'searches')
      : (evidence.failedTasks === 1 ? 'task' : 'tasks')
    return {
      label: `${INTEGER.format(evidence.failedTasks)} ${noun} failed`,
      text: `${INTEGER.format(evidence.failedTasks)} of ${INTEGER.format(evidence.taskCount)} returned no results in this update.`,
    }
  }
  if (evidence.status === SeoRunStatuses.partial) {
    return {
      label: 'Partial results',
      text: `Partial results: ${evidence.error ?? 'some searches returned only part of their results or did not run.'}`,
    }
  }
  return null
}

function hasSummaryBands(summary: SeoOverview['summary']): boolean {
  if (!summary) return false
  return [summary.top1, summary.top2To3, summary.top4To10, summary.top11To20, summary.beyond20]
    .some(value => value != null && value > 0)
}

/**
 * The report an address asks for. Links saved while one view held the totals and both lists say `ranks`:
 * the ones that filtered a list open that list.
 */
function requestedView({ seoView, seoGroup, seoBand, seoQ, seoSort }: RankingsSearchParams): RankingsReportView | null {
  switch (seoView) {
    case 'overview':
    case 'searches':
    case 'tracked':
    case 'pages':
    case 'demand':
    case 'gaps':
    case 'rivals':
      return seoView
    case 'market-rankings':
      return 'tracked'
    case 'keyword-metrics':
      return 'demand'
    case 'keyword-gaps':
      return 'gaps'
    case 'competitor-discovery':
    case 'domain-intelligence':
      return 'rivals'
    case 'ranked-keywords':
      return seoGroup === 'pages' ? 'pages' : 'searches'
    case 'ranks':
    case 'latest-rankings':
    case undefined:
      if (seoGroup === 'pages') return 'pages'
      if (seoBand || (seoView && (seoQ || seoSort))) return 'searches'
      return seoView ? 'overview' : null
    default:
      return null
  }
}

/** How many searches sit in each range of positions: the site's totals, else the saved searches. */
function whereYouRank(overview: SeoOverview): { items: RankedListItem[]; footer: string; allTotal: number } | null {
  const s = overview.summary
  if (s && hasSummaryBands(s)) {
    const top3 = (s.top1 ?? 0) + (s.top2To3 ?? 0)
    const b4To10 = s.top4To10 ?? 0
    const b11To20 = s.top11To20 ?? 0
    const b21Plus = s.beyond20 ?? 0
    const total = top3 + b4To10 + b11To20 + b21Plus
    if (total === 0) return null
    return {
      items: [
        { key: 'top3', label: 'Top 3', value: INTEGER.format(top3), ratio: top3 / total },
        { key: '4-10', label: '4 to 10', value: INTEGER.format(b4To10), ratio: b4To10 / total },
        { key: '11-20', label: '11 to 20', value: INTEGER.format(b11To20), ratio: b11To20 / total },
        { key: '21+', label: '21 and lower', value: INTEGER.format(b21Plus), ratio: b21Plus / total },
      ] satisfies RankedListItem[],
      footer: `All ${INTEGER.format(total)} ${total === 1 ? 'search' : 'searches'}`,
      allTotal: total,
    }
  }
  const b = overview.rankedKeywordBands
  if (!b || overview.rankedKeywordCount === 0) return null
  const total = b.top3 + b.pos4To10 + b.pos11To20 + b.pos21Plus
  if (total === 0) return null
  return {
    items: [
      { key: 'top3', label: 'Top 3', value: INTEGER.format(b.top3), ratio: b.top3 / total },
      { key: '4-10', label: '4 to 10', value: INTEGER.format(b.pos4To10), ratio: b.pos4To10 / total },
      { key: '11-20', label: '11 to 20', value: INTEGER.format(b.pos11To20), ratio: b.pos11To20 / total },
      { key: '21+', label: '21 and lower', value: INTEGER.format(b.pos21Plus), ratio: b.pos21Plus / total },
    ] satisfies RankedListItem[],
    footer: `${INTEGER.format(total)} saved ${total === 1 ? 'search' : 'searches'}`,
    allTotal: total,
  }
}

function parseLegacyTrackedShow(seoShow: string | undefined): TrackedFilterTab | null {
  switch (seoShow) {
    case 'all':
      return 'all'
    case SeoMarketRankingFilters['page-1']:
      return 'first'
    case SEO_MARKET_RANKING_LOWER_FILTER:
    case SeoMarketRankingFilters['ranks-11-20']:
    case SeoMarketRankingFilters['ranks-21-plus']:
      return 'lower'
    case SeoMarketRankingFilters['not-ranked']:
      return 'none'
    case SeoMarketRankingFilters['rival-ahead']:
      return 'ahead'
    default:
      return null
  }
}

const primaryBtnClass =
  'inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg bg-accent px-4 text-copy-15-strong text-on-inverse transition-opacity hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50 pointer-coarse:min-h-11'
const secondaryBtnClass =
  'inline-flex h-10 items-center justify-center gap-2 whitespace-nowrap rounded-lg border border-(--line-control) bg-bg px-4 text-copy-15-strong text-primary transition-colors hover:bg-(--picked) focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:pointer-events-none disabled:opacity-50 pointer-coarse:min-h-11'
const selectFieldClass =
  'h-10 w-full rounded-lg border border-(--line-control) bg-bg px-3 text-copy-15 text-primary outline-none focus:border-(--you) focus:ring-1 focus:ring-(--you) disabled:opacity-50 pointer-coarse:min-h-11'

function RankingsError({ what, error, retry }: { what: string; error: unknown; retry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-3 border-t border-(--line-row) py-4 text-copy-14 text-negative">
      <p>Could not load {what}: {extractErrorMessage(error)}</p>
      <button type="button" onClick={retry} className={secondaryBtnClass}>
        Try again
      </button>
    </div>
  )
}

/** An update is paid for, so an administrator starts it, never somebody in an embed or the public demo. */
function mayUpdateRankings(isAdmin: boolean, canRun: boolean, embedded: boolean, publicDemo: boolean): boolean {
  return isAdmin && canRun && !embedded && !publicDemo
}

export function SeoDataSection({
  projectName,
  projectDomain,
  hasPageTitle = false,
}: {
  projectName: string
  projectDomain?: string | null
  hasPageTitle?: boolean
}) {
  const embedded = isEmbed()
  const publicDemo = isPublicDemo()
  const { isAdmin } = useAccount()
  const search = useSearch({ strict: false }) as RankingsSearchParams
  const navigate = useNavigate()

  const context = useQuery(getApiV1ProjectsByNameSeoContextOptions({ client: heyClient, path: { name: projectName } }))
  const profiles = useQuery(getApiV1ProjectsByNameSeoProfilesOptions({ client: heyClient, path: { name: projectName } }))
  const selectedRun = useQuery({
    ...getApiV1ProjectsByNameSeoRunsByIdOptions({
      client: heyClient,
      path: { name: projectName, id: search.seoRunId ?? '' },
    }),
    enabled: Boolean(search.seoRunId),
  })

  // Group profiles by distinct target site, project's own domain first, the fullest profile of each site leading.
  const sites = useMemo(() => {
    const allProfiles = profiles.data?.profiles ?? []
    const bySite = new Map<string, SeoProfile[]>()
    for (const profile of allProfiles) {
      const site = profileSiteHost(profile, projectDomain, projectName)
      const list = bySite.get(site) ?? []
      list.push(profile)
      bySite.set(site, list)
    }
    const ownSite = normalizeHost(projectDomain)
    const entries = [...bySite.entries()].map(([site, list]) => {
      const sorted = [...list].sort(byFullestProfile)
      return { site, primary: sorted[0]!, profiles: sorted }
    })
    entries.sort((a, b) => {
      if (ownSite && a.site === ownSite && b.site !== ownSite) return -1
      if (ownSite && b.site === ownSite && a.site !== ownSite) return 1
      return a.site.localeCompare(b.site)
    })
    return entries
  }, [profiles.data?.profiles, projectDomain, projectName])

  const requestedProfileId = search.seoProfileId ?? selectedRun.data?.profileId
  const selectedProfile = useMemo(() => {
    const all = profiles.data?.profiles ?? []
    if (requestedProfileId) {
      const match = all.find(profile => profile.id === requestedProfileId)
      if (match) return match
    }
    if (search.seoRunId) return undefined
    return sites[0]?.primary ?? all[0]
  }, [profiles.data?.profiles, requestedProfileId, search.seoRunId, sites])

  // Auto-sync seoProfileId in URL if absent and a profile is resolved.
  useEffect(() => {
    if (!search.seoProfileId && selectedProfile && !search.seoRunId) {
      void navigate({
        to: '/projects/$projectName/seo-data',
        params: { projectName },
        search: previous => ({ ...previous, seoProfileId: selectedProfile.id }),
        replace: true,
      })
    }
  }, [navigate, projectName, search.seoProfileId, search.seoRunId, selectedProfile])

  const selectSiteProfile = useCallback((profileId: string, view?: string) => {
    void navigate({
      to: '/projects/$projectName/seo-data',
      params: { projectName },
      search: previous => ({
        ...previous,
        seoProfileId: profileId,
        seoRunId: undefined,
        seoView: view,
        seoRegion: undefined,
        seoMarket: undefined,
        seoShow: undefined,
        seoSort: undefined,
        seoQ: undefined,
        seoBand: undefined,
        seoGroup: undefined,
        seoGapKind: undefined,
        seoTrendKeyword: undefined,
        seoDemandKeyword: undefined,
        seoDemandPage: undefined,
      }),
    })
  }, [navigate, projectName])

  // The profile whose latest data is on screen. The page of an old update shows none, and starts no other one.
  const latestOf = search.seoRunId ? null : selectedProfile?.id ?? null
  // The profile whose update panel is open. The first setup opens it. The report below is drawn anew for
  // every address, so the choice is kept here. Another address ends it: Back never opens a panel by itself.
  const [updating, setUpdating] = useState<string | null>(null)
  useEffect(() => setUpdating(open => (open === latestOf ? open : null)), [latestOf])
  const returnToLatest = useCallback(() => {
    if (!selectedProfile) return
    void navigate({
      to: '/projects/$projectName/seo-data',
      params: { projectName },
      search: previous => ({
        ...previous,
        seoProfileId: selectedProfile.id,
        seoRunId: undefined,
        seoRegion: undefined,
        seoMarket: undefined,
        seoShow: undefined,
      }),
    })
  }, [navigate, projectName, selectedProfile])

  // A re-read that fails leaves the report, and an open panel, as they were.
  if (context.error && !context.data) {
    return (
      <section aria-label="SEO" className="min-w-0 space-y-6">
        <h2 className={embedded || hasPageTitle ? 'sr-only' : 'text-heading-30 text-primary'}>SEO</h2>
        <RankingsError what="rankings" error={context.error} retry={() => { void context.refetch() }} />
      </section>
    )
  }

  if (profiles.error && !profiles.data) {
    return (
      <section aria-label="SEO" className="min-w-0 space-y-6">
        <h2 className={embedded || hasPageTitle ? 'sr-only' : 'text-heading-30 text-primary'}>SEO</h2>
        <RankingsError what="rankings" error={profiles.error} retry={() => { void profiles.refetch() }} />
      </section>
    )
  }

  if (!context.data || !profiles.data) {
    return (
      <section aria-label="SEO" className="min-w-0 space-y-6" aria-busy="true">
        <h2 className={embedded || hasPageTitle ? 'sr-only' : 'text-heading-30 text-primary'}>SEO</h2>
        <div className="h-4 w-56 rounded-md bg-(--row-fill)" />
        <div className="h-64 rounded-xl bg-(--row-fill)" />
      </section>
    )
  }

  if (search.seoRunId && selectedRun.error) {
    return (
      <section aria-label="SEO" className="min-w-0 space-y-6">
        <h2 className={embedded || hasPageTitle ? 'sr-only' : 'text-heading-30 text-primary'}>SEO</h2>
        <RankingsError what="this update" error={selectedRun.error} retry={() => { void selectedRun.refetch() }} />
        {selectedProfile && (
          <button type="button" onClick={returnToLatest} className={secondaryBtnClass}>
            View latest data
          </button>
        )}
      </section>
    )
  }

  if (search.seoRunId && selectedRun.isPending) {
    return (
      <section aria-label="SEO" className="min-w-0 space-y-6" aria-busy="true">
        <h2 className={embedded || hasPageTitle ? 'sr-only' : 'text-heading-30 text-primary'}>SEO</h2>
        <p role="status" className="text-copy-15 text-secondary">Loading update results…</p>
      </section>
    )
  }

  const canAdminRun = mayUpdateRankings(isAdmin, context.data.access.canRun, embedded, publicDemo)
  if (!selectedProfile) {
    return (
      <section aria-label="SEO" className="min-w-0 space-y-6">
        <PageHead
          heading={<h2 className={embedded || hasPageTitle ? 'sr-only' : 'mb-1.5 text-heading-30 text-primary'}>SEO</h2>}
          line={[normalizeHost(projectDomain) ?? projectName]}
        />
        <RankingsStart
          projectName={projectName}
          site={normalizeHost(projectDomain)}
          context={context.data}
          mayUpdate={canAdminRun}
          onSaved={saved => setUpdating(saved.id)}
        />
      </section>
    )
  }

  return (
    <RankingsWorkspace
      key={`${selectedProfile.id}:${search.seoRunId ?? ''}`}
      projectName={projectName}
      projectDomain={projectDomain}
      profile={selectedProfile}
      sites={sites.map(entry => ({ site: entry.site, profileId: entry.primary.id }))}
      profiles={profiles.data.profiles}
      context={context.data}
      selectedRunId={search.seoRunId}
      canAdminRun={canAdminRun}
      updating={latestOf !== null && updating === latestOf}
      onUpdatingChange={open => setUpdating(now => open ? selectedProfile.id : now === selectedProfile.id ? null : now)}
      canWriteProject={context.data.access.canWrite && !embedded && !publicDemo}
      embedded={embedded}
      hasPageTitle={hasPageTitle}
      onSelectSiteProfile={selectSiteProfile}
      onReturnToLatest={returnToLatest}
    />
  )
}

function RankingsWorkspace({
  projectName,
  projectDomain,
  profile,
  sites,
  profiles,
  context,
  selectedRunId,
  canAdminRun,
  updating,
  onUpdatingChange,
  canWriteProject,
  embedded,
  hasPageTitle = false,
  onSelectSiteProfile,
  onReturnToLatest,
}: {
  projectName: string
  projectDomain?: string | null
  profile: SeoProfile
  sites: ReadonlyArray<{ site: string; profileId: string }>
  profiles: readonly SeoProfile[]
  context: SeoContext
  selectedRunId?: string
  canAdminRun: boolean
  /** The update panel is open. */
  updating: boolean
  onUpdatingChange: (open: boolean) => void
  canWriteProject: boolean
  embedded: boolean
  hasPageTitle?: boolean
  onSelectSiteProfile: (profileId: string, view?: string) => void
  onReturnToLatest: () => void
}) {
  const queryClient = useQueryClient()
  const search = useSearch({ strict: false }) as RankingsSearchParams
  const navigate = useNavigate()
  const viewTabsId = useId()

  const path = { name: projectName }
  const overviewOptions = getApiV1ProjectsByNameSeoOverviewOptions({
    client: heyClient,
    path,
    query: { profileId: profile.id, runId: selectedRunId },
  })
  const overview = useQuery({
    ...overviewOptions,
    refetchInterval: query => (isRunActive(query.state.data?.latestRun) ? 2000 : false),
  })

  const seenActiveRunRef = useRef<string | null>(null)
  const latestRun = overview.data?.latestRun
  const evidenceRun = overview.data?.evidenceRun
  const activeRun = isRunActive(latestRun)

  useEffect(() => {
    if (!latestRun) return
    if (isRunActive(latestRun)) {
      seenActiveRunRef.current = latestRun.id
    } else if (seenActiveRunRef.current === latestRun.id) {
      seenActiveRunRef.current = null
      void invalidateProjectQueryDomain(queryClient, 'seo', { projectName, profileId: profile.id })
    }
  }, [latestRun, profile.id, projectName, queryClient])

  const openUpdate = () => {
    onUpdatingChange(true)
    // Another person or a schedule may have started one since this page read the newest update.
    void overview.refetch({ cancelRefetch: false })
  }
  const connection = context.connections.find(item => item.id === profile.connectionId)
  const scope = context.scopes.find(
    item => item.kind === profile.scope.kind && item.key === (profile.scope.key ?? null),
  )
  const sourceIssue = isPublicDemo() ? null : profileRefreshIssue(profile, context, connection, scope)

  const siteLabel = profileSiteHost(profile, projectDomain, projectName)
  const countryLabel = useMemo(() => {
    const code = evidenceRun?.locationCode ?? profile.locationCode
    const match = connection?.locations?.find(loc => loc.code === code)
    if (match) return match.label
    if (profile.rankings?.locations.length === 1) return profile.rankings.locations[0]!.label
    return code === 2840 ? 'United States' : `Location ${code}`
  }, [connection?.locations, evidenceRun?.locationCode, profile.locationCode, profile.rankings?.locations])

  const updatedDate = evidenceRun?.finishedAt ? readingDay(evidenceRun.finishedAt) : null
  const caveat = activeRun ? null : latestRefreshCaveat(latestRun, evidenceRun)

  // Determine available report views in canonical order.
  const views = useMemo<ReadonlyArray<{ value: RankingsReportView; label: string }>>(() => {
    const data = overview.data
    if (!data) return []
    const items: Array<{ value: RankingsReportView; label: string }> = []
    if (data.summary !== null || data.rankedKeywordCount > 0 || data.marketRankingCount > 0) {
      items.push({ value: 'overview', label: REPORT_VIEW_LABELS.overview })
    }
    if (data.rankedKeywordCount > 0) {
      items.push({ value: 'searches', label: REPORT_VIEW_LABELS.searches })
    }
    if (data.marketRankingCount > 0) {
      items.push({ value: 'tracked', label: REPORT_VIEW_LABELS.tracked })
    }
    if (data.rankedKeywordCount > 0) {
      items.push({ value: 'pages', label: REPORT_VIEW_LABELS.pages })
    }
    if (data.keywordMetricsCount > 0) {
      items.push({ value: 'demand', label: REPORT_VIEW_LABELS.demand })
    }
    if (data.keywordGapCount > 0) {
      items.push({ value: 'gaps', label: REPORT_VIEW_LABELS.gaps })
    }
    if (data.competitorCount > 0 || data.domainIntelligenceCount > 0) {
      items.push({ value: 'rivals', label: REPORT_VIEW_LABELS.rivals })
    }
    return items
  }, [overview.data])

  const hasMarketLegacyParams = Boolean(search.seoRegion || search.seoMarket || search.seoShow)
  const mappedRequested = requestedView(search)
  const activeView: RankingsReportView | null = useMemo(() => {
    if (views.length === 0) return null
    if (mappedRequested && views.some(v => v.value === mappedRequested)) return mappedRequested
    if (!search.seoView && hasMarketLegacyParams && views.some(v => v.value === 'tracked')) {
      return 'tracked'
    }
    return views[0]!.value
  }, [views, mappedRequested, search.seoView, hasMarketLegacyParams])

  const selectView = useCallback((nextView: RankingsReportView) => {
    void navigate({
      to: '/projects/$projectName/seo-data',
      params: { projectName },
      search: previous => seoReportSearch(previous, { seoView: nextView }),
      resetScroll: false,
    })
  }, [navigate, projectName])

  const days: SeoTrendDays = seoTrendDaysSchema.safeParse(search.seoTrendDays).data ?? SEO_TREND_DEFAULT_DAYS
  const hasTrendCap = Boolean(
    overview.data?.summary !== null
    || (overview.data?.domainIntelligenceCount ?? 0) > 0
    || (overview.data?.rankedKeywordCount ?? 0) > 0,
  )

  const trends = useQuery({
    ...getApiV1ProjectsByNameSeoTrendsOptions({
      client: heyClient,
      path,
      query: { profileId: profile.id, days },
    }),
    enabled: !selectedRunId && hasTrendCap,
    placeholderData: keepPreviousData,
  })

  // Count how many distinct readings exist across the full 180d window so Days menu never disappears at 30d.
  const fullTrends = useQuery({
    ...getApiV1ProjectsByNameSeoTrendsOptions({
      client: heyClient,
      path,
      query: { profileId: profile.id, days: SEO_TREND_DEFAULT_DAYS },
    }),
    enabled: !selectedRunId && hasTrendCap && days !== SEO_TREND_DEFAULT_DAYS,
  })

  const fullWindowPointCount = useMemo(() => {
    const source = days === SEO_TREND_DEFAULT_DAYS ? trends.data : (fullTrends.data ?? trends.data)
    if (!source?.points) return 0
    const seenDays = new Set<string>()
    for (const pt of [...source.points, ...(source.earlierSources ?? []).flatMap(item => item.points)]) {
      if (pt.organicKeywords != null || pt.inTop10 != null || pt.estimatedOrganicTraffic != null) {
        seenDays.add(viewerIsoDay(pt.observedAt))
      }
    }
    return seenDays.size
  }, [days, fullTrends.data, trends.data])

  const hasMultipleReadings = fullWindowPointCount > 1

  const setDays = useCallback((nextToken: string) => {
    const numeric = Number(nextToken.replace(/d$/, ''))
    const parsed = seoTrendDaysSchema.safeParse(numeric)
    if (!parsed.success) return
    void navigate({
      to: '/projects/$projectName/seo-data',
      params: { projectName },
      search: previous => ({ ...previous, seoTrendDays: parsed.data }),
      replace: true,
      resetScroll: false,
    })
  }, [navigate, projectName])

  usePublishAeroView(projectName, {
    view: 'seo',
    seoProfileId: profile.id,
    ...(activeView ? { seoView: activeView } : {}),
  })

  const showPeriod = activeView === 'overview' && hasMultipleReadings && !selectedRunId && hasTrendCap
  const siteProfiles = useMemo(
    () => profiles.filter(item => profileSiteHost(item, projectDomain, projectName) === siteLabel
      && item.scope.kind === profile.scope.kind && item.scope.key === profile.scope.key),
    [profile.scope.key, profile.scope.kind, profiles, projectDomain, projectName, siteLabel],
  )
  // The saved settings an old update came from are what the page shows, so its source is not a choice.
  const sourceMenu = selectedRunId ? null : (
    <SeoSourceMenu
      projectName={projectName}
      profile={profile}
      siteProfiles={siteProfiles}
      context={context}
      canSave={canWriteProject && canAdminRun}
      onOpenProfile={onSelectSiteProfile}
    />
  )

  return (
    <section aria-label="SEO" className="min-w-0 space-y-8">
      <PageHead
        heading={<h2 className={embedded || hasPageTitle ? 'sr-only' : 'mb-1.5 text-heading-30 text-primary'}>SEO</h2>}
        line={[
          siteLabel,
          `Google, ${countryLabel}`,
          updatedDate ? `Updated ${updatedDate}` : overview.data && 'Never updated',
          caveat && (
            <InfoTooltip trigger="word" tone="caution" placement="bottom" text={caveat.text}>
              <span className="inline-flex items-center gap-1">
                <AlertTriangle className="size-3.5 shrink-0" aria-hidden="true" />
                <span>{caveat.label}</span>
              </span>
            </InfoTooltip>
          ),
        ]}
        actions={selectedRunId ? (
          <button type="button" onClick={onReturnToLatest} className={secondaryBtnClass}>
            View latest data
          </button>
        ) : canAdminRun && views.length > 0 ? (
          <button
            type="button"
            onClick={openUpdate}
            className={secondaryBtnClass}
          >
            <Search className="size-4 text-secondary" aria-hidden="true" />
            <span>Update</span>
          </button>
        ) : null}
      />
      {activeRun && latestRun && views.length > 0 && (
        <p role="status" className="text-copy-14 text-secondary">
          Updating… {INTEGER.format(latestRun.completedTasks)} of {INTEGER.format(latestRun.taskCount)}
        </p>
      )}

      {overview.error && (
        <RankingsError what="the ranking totals" error={overview.error} retry={() => { void overview.refetch() }} />
      )}

      {overview.isPending ? (
        <div className="space-y-6" aria-busy="true">
          <div className="flex gap-8 border-b border-(--line-row) pb-6">
            <div className="h-20 w-40 rounded-lg bg-(--row-fill)" />
            <div className="h-20 w-40 rounded-lg bg-(--row-fill)" />
            <div className="h-20 w-40 rounded-lg bg-(--row-fill)" />
          </div>
          <div className="h-72 rounded-xl bg-(--row-fill)" />
        </div>
      ) : overview.data && views.length === 0 ? (
        activeRun && latestRun ? (
          <EmptyState title="Reading search data">
            <span role="status">{INTEGER.format(latestRun.completedTasks)} of {INTEGER.format(latestRun.taskCount)} searches done. The results appear here when it finishes.</span>
          </EmptyState>
        ) : (
          <EmptyState
            title={selectedRunId ? 'This update saved no results' : 'No search data yet'}
            action={canAdminRun && !selectedRunId && <Button type="button" size="lg" onClick={openUpdate}>Get search data</Button>}
          >
            {caveat ? caveat.text : 'See where this site ranks on Google, how many people make those searches, and which competitors rank beside it.'}
          </EmptyState>
        )
      ) : overview.data && activeView ? (
        <>
          <div className="controls flex flex-wrap items-center gap-3 empty:hidden">
              {sites.length > 1 && (
                <ActionMenu
                  icon={<Earth className="size-4" />}
                  label={siteLabel}
                  menuLabel="Site"
                  items={sites.map(entry => ({
                    key: entry.profileId,
                    label: entry.site,
                    selected: entry.site === siteLabel,
                    onSelect: () => onSelectSiteProfile(entry.profileId),
                  }))}
                />
              )}
              {views.length > 1 && (
                <WorkspaceTabs
                  id={viewTabsId}
                  label="Report"
                  value={activeView}
                  onChange={selectView}
                  options={views.map(view => [view.value, view.label] as const)}
                  menuOnPhone
                />
              )}
              <div className="flex flex-wrap items-center gap-3 empty:hidden sm:ml-auto">
                {sourceMenu}
                {showPeriod && (
                  <PeriodMenu
                    presets={SEO_TREND_PRESETS}
                    value={`${days}d`}
                    onChange={setDays}
                    label="Time period"
                  />
                )}
              </div>
          </div>

          {!views.some(view => view.value === 'overview') && (
            <SeoMissingRankings
              projectName={projectName}
              site={siteLabel}
              profile={profile}
              context={context}
              evidenceRun={overview.data.evidenceRun}
              oldUpdate={selectedRunId !== undefined}
              mayAdd={canAdminRun && canWriteProject && !activeRun}
              onUpdate={openUpdate}
            />
          )}

          <div {...(views.length > 1 ? { id: `${viewTabsId}-panel`, role: 'tabpanel', 'aria-labelledby': `${viewTabsId}-${activeView}` } : {})}>
            {activeView === 'overview' && (
              <SeoOverviewView
                projectName={projectName}
                profile={profile}
                runId={overview.data.evidenceRunId}
                overview={overview.data}
                trends={trends.data}
                trendsFetching={trends.isFetching}
                hasMultipleReadings={hasMultipleReadings}
                otherSources={selectedRunId ? [] : siteProfiles
                  .filter(item => item.id !== profile.id && item.connectionId !== profile.connectionId)
                  .map(item => ({ profile: item, label: seoSourceLabel(context, item) }))}
                onOpenSource={onSelectSiteProfile}
              />
            )}

            {(activeView === 'searches' || activeView === 'pages') && overview.data.evidenceRunId && (
              <RankedSearchesAndPagesList
                key={`${activeView}:${overview.data.evidenceRunId}`}
                projectName={projectName}
                profileId={profile.id}
                runId={overview.data.evidenceRunId}
                selectedRunId={selectedRunId}
                byPage={activeView === 'pages'}
                rankedTotal={overview.data.rankedKeywordCount}
                allSearchesTotal={whereYouRank(overview.data)?.allTotal ?? overview.data.summary?.organicKeywords ?? overview.data.rankedKeywordCount}
                hasPastReadings={hasMultipleReadings}
                days={days}
              />
            )}

            {activeView === 'tracked' && (
              <TrackedQueriesView
                projectName={projectName}
                profileId={profile.id}
                runId={overview.data.evidenceRunId}
              />
            )}

            {activeView === 'demand' && (
              <SearchDemandView
                projectName={projectName}
                profileId={profile.id}
                runId={overview.data.evidenceRunId}
              />
            )}

            {activeView === 'gaps' && (
              <KeywordGapsView
                projectName={projectName}
                profileId={profile.id}
                runId={overview.data.evidenceRunId}
                gapCounts={overview.data.keywordGapCounts}
              />
            )}

            {activeView === 'rivals' && (
              <SearchCompetitorsView
                projectName={projectName}
                profileId={profile.id}
                runId={overview.data.evidenceRunId}
                siteHost={siteLabel}
                overview={overview.data}
                canWriteProject={canWriteProject}
              />
            )}
          </div>
        </>
      ) : null}

      {canAdminRun && (
        <UpdateRankingsSheet
          open={updating}
          onOpenChange={onUpdatingChange}
          projectName={projectName}
          siteLabel={siteLabel}
          profile={profile}
          connection={connection}
          sourceIssue={sourceIssue}
          latestRun={latestRun ?? null}
          readingLatestRun={overview.isFetching}
          latestRunError={overview.error}
          readLatestRun={async () => {
            const { data, isSuccess } = await overview.refetch({ cancelRefetch: false })
            return isSuccess ? data.latestRun : undefined
          }}
          first={overview.data !== undefined && views.length === 0}
          onStartedRun={run => {
            seenActiveRunRef.current = run.id
            queryClient.setQueryData(overviewOptions.queryKey, current => current && { ...current, latestRun: run })
            void overview.refetch({ cancelRefetch: false })
          }}
        />
      )}
    </section>
  )
}

/**
 * A paid start that was sent, until the server answers it. The update may be running, so only this same
 * request may go out again: the server starts it once. It lives in the tab's query cache, because closing
 * the panel, another address and leaving the page answer nothing.
 */
interface SentStart {
  request: SeoSyncInput
  /** What it buys, as the reader saw it. */
  quote: SeoQuote
  /** The newest update the page knew when it was sent. Once there is a newer one, the question is settled. */
  latestRunId: string | null
  /** Why no answer came. Null while it is still on its way. */
  failure: string | null
}

function sentStartOptions(projectName: string, profileId: string) {
  return queryOptions<SentStart | null>({
    queryKey: ['seo-sent-start', projectName, profileId],
    queryFn: skipToken,
    staleTime: Infinity,
    gcTime: Infinity,
  })
}

function UpdateRankingsSheet({
  open,
  onOpenChange,
  projectName,
  siteLabel,
  profile,
  connection,
  sourceIssue,
  latestRun,
  readingLatestRun,
  latestRunError,
  readLatestRun,
  first,
  onStartedRun,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  projectName: string
  siteLabel: string
  profile: SeoProfile
  connection?: SeoContext['connections'][number]
  sourceIssue: string | null
  latestRun: SeoRun | null
  readingLatestRun: boolean
  latestRunError: unknown
  /** Reads the newest update again. Undefined when it could not be read. */
  readLatestRun: () => Promise<SeoRun | null | undefined>
  /** Nothing was ever saved, so this is no update yet. */
  first: boolean
  onStartedRun: (run: SeoRun) => void
}) {
  const queryClient = useQueryClient()
  const countryId = useId()
  const languageId = useId()
  const path = { name: projectName }
  const latestRunId = latestRun?.id ?? null
  const activeRun = isRunActive(latestRun)

  const sentStart = sentStartOptions(projectName, profile.id)
  const lastSent = useQuery(sentStart).data
  const remember = (start: SentStart | null) => queryClient.setQueryData(sentStart.queryKey, start)
  const sent = lastSent?.latestRunId === latestRunId ? lastSent : null
  const starting = sent !== null && sent.failure === null

  // A country or language on its way to the server. The saved profile takes over as soon as it changes.
  const [choice, setChoice] = useState<{ on: SeoProfile; locationCode: string; languageCode: string } | null>(null)
  const saving = choice?.on === profile
  const locationCode = saving ? choice.locationCode : String(profile.locationCode)
  const languageCode = saving ? choice.languageCode : profile.languageCode
  const [problem, setProblem] = useState<string | null>(null)

  // The size is read whenever an update could start now, and it counts for one revision of the settings.
  const sizeWanted = open && !sourceIssue && !activeRun && !sent
  const sizeKey = ['seo-update-size', projectName, profile.id]
  const size = useQuery({
    queryKey: [...sizeKey, profile.revision],
    queryFn: async () => {
      const quote = await invokeWeb<SeoQuote>(() => postApiV1ProjectsByNameSeoRefreshIntents({ client: heyClient, path, body: { profileId: profile.id } }))
      // Somebody changed the settings since this page read them. Show those before naming a size for them.
      if (quote.profileRevision !== profile.revision) await invalidateProjectQueryDomain(queryClient, 'seo', { projectName })
      return quote
    },
    enabled: sizeWanted,
    retry: false,
    staleTime: 0,
    gcTime: 0,
  })
  const checking = saving || (sizeWanted && (size.isPending || size.isFetching || readingLatestRun))
  const current = sizeWanted && !checking && size.isSuccess && size.data.profileRevision === profile.revision ? size.data : null
  const quote = sent?.quote ?? current
  const checkAgain = sizeWanted && !checking && (!current || latestRunError !== null)

  const saveProfile = useMutation({
    ...putApiV1ProjectsByNameSeoProfilesByIdMutation({ client: heyClient }),
    meta: { skipGlobalErrorToast: true },
  })
  const syncMutation = useMutation({
    ...postApiV1ProjectsByNameSeoSyncMutation({ client: heyClient }),
    meta: { skipGlobalErrorToast: true },
  })

  const locationChoices = useMemo(() => {
    const base = connection?.locations ?? []
    const currentNum = Number(locationCode)
    if (Number.isFinite(currentNum) && currentNum > 0 && !base.some(item => item.code === currentNum)) {
      return [
        { code: currentNum, label: currentNum === 2840 ? 'United States' : `Location ${currentNum}` },
        ...base,
      ]
    }
    return base
  }, [connection?.locations, locationCode])

  const title = first ? 'Get search data' : 'Update'
  const changeOpen = (next: boolean) => {
    setProblem(null)
    onOpenChange(next)
  }

  const saveLocale = async (next: { locationCode: string; languageCode: string }) => {
    setProblem(null)
    setChoice({ on: profile, ...next })
    try {
      const saved = await queryClient.fetchQuery({
        ...getApiV1ProjectsByNameSeoProfilesByIdOptions({ client: heyClient, path: { name: projectName, id: profile.id } }),
        staleTime: 0,
      })
      const input: SeoProfileInput = {
        name: saved.name,
        connectionId: saved.connectionId,
        capabilities: saved.capabilities,
        targets: saved.targets,
        ...(saved.competitors ? { competitors: saved.competitors } : {}),
        keywords: saved.keywords,
        locationCode: Number(next.locationCode),
        languageCode: next.languageCode,
        limit: saved.limit,
        scope: saved.scope,
        ...(saved.rankings ? { rankings: saved.rankings } : {}),
      }
      const updated = await saveProfile.mutateAsync({
        path: { name: projectName, id: profile.id },
        body: { profile: input, expectedRevision: saved.revision },
      })
      const profilesKey = getApiV1ProjectsByNameSeoProfilesOptions({ client: heyClient, path: { name: projectName } }).queryKey
      queryClient.setQueryData(profilesKey, existing => existing && ({
        profiles: existing.profiles.map(item => (item.id === updated.id ? updated : item)),
      }))
    } catch (cause) {
      const { code, message } = extractApiErrorInfo(cause)
      // Somebody else saved at the same moment. The panel goes on with their settings.
      if (code === 'CONFLICT') await invalidateProjectQueryDomain(queryClient, 'seo', { projectName })
      setProblem(`Could not save the country and language: ${message}`)
      setChoice(null)
    }
  }

  // Cancel and another page take a press back while the newest update is still being read.
  const pressed = useRef(false)
  useEffect(() => () => { pressed.current = false }, [open])

  const handleStartUpdate = async () => {
    setProblem(null)
    let start = sent
    if (!start) {
      if (!current) return
      // Another tab or person may have started one since the panel opened. While that one runs, the panel says so.
      pressed.current = true
      const newest = await readLatestRun()
      if (!pressed.current || newest === undefined) return
      if ((newest?.id ?? null) !== latestRunId) {
        setProblem(`Another update has just finished, so nothing was started. Press ${title} if you still want a new one.`)
        return
      }
      start = { request: { quoteToken: current.token, idempotencyKey: crypto.randomUUID() }, quote: current, latestRunId, failure: null }
    }
    remember({ ...start, failure: null })
    try {
      const run = await syncMutation.mutateAsync({ path, body: start.request })
      remember(null)
      if (isRunActive(run)) {
        trackRun({
          id: run.id,
          projectId: run.projectId,
          projectName,
          projectLabel: projectName,
          kind: RunKinds['seo-sync'],
          sourceAction: 'seo-sync',
          lastAnnouncedStatus: run.status,
        })
      }
      onStartedRun(run)
      changeOpen(false)
    } catch (cause) {
      const { code, message, details } = extractApiErrorInfo(cause)
      if (code !== 'VALIDATION_ERROR') {
        remember({ ...start, failure: message })
        // The update may have started. If it did, the newest update says so.
        void readLatestRun()
        return
      }
      // Refused, so nothing started, and this size is not accepted any more.
      remember(null)
      setProblem(details?.reason ? message : 'Nothing was started, because the size was out of date. It has been checked again.')
      void queryClient.resetQueries({ queryKey: sizeKey })
      void invalidateProjectQueryDomain(queryClient, 'seo', { projectName })
    }
  }

  const readAgain = () => {
    if (latestRunError) void readLatestRun()
    if (!current) void size.refetch({ cancelRefetch: false })
  }

  const failure = sent
    ? sent.failure && `${sent.failure.replace(/[^.!?]$/, '$&.')} Try again sends the same request, so it never starts a second update.`
    : checking || activeRun ? null
      : sizeWanted && size.isError ? `Could not check the size of this update: ${extractErrorMessage(size.error)}`
        : sizeWanted && latestRunError ? `Could not check for an update in progress: ${extractErrorMessage(latestRunError)}`
          : checkAgain ? 'The search settings changed elsewhere, and the new ones could not be read.'
            : problem

  const busy = checking || starting
  const ready = sent !== null || (current?.availability === SeoAvailability.ready && !latestRunError)

  return (
    <Sheet open={open} onOpenChange={changeOpen}>
      <SheetContent variant="beside">
        <SheetHeader className="border-b border-(--line-row) pb-4">
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription className="sr-only">
            Review country, language, and estimated request count before starting a Google rankings update.
          </SheetDescription>
        </SheetHeader>

        <div className="-mx-1 flex-1 space-y-6 overflow-y-auto px-1 py-6">
          <div className="space-y-1">
            <span className="text-copy-14 text-secondary">Site</span>
            <p className="text-copy-15-strong text-primary [overflow-wrap:anywhere]">{siteLabel}</p>
          </div>

          <div className="grid gap-5 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label htmlFor={countryId} className="block text-copy-14 font-medium text-primary">
                Country
              </label>
              <select
                id={countryId}
                value={locationCode}
                disabled={busy || sent !== null}
                onChange={asyncHandler(event => saveLocale({ locationCode: event.currentTarget.value, languageCode }))}
                className={selectFieldClass}
              >
                {locationChoices.map(item => (
                  <option key={item.code} value={String(item.code)}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor={languageId} className="block text-copy-14 font-medium text-primary">
                Language
              </label>
              <select
                id={languageId}
                value={languageCode}
                disabled={busy || sent !== null}
                onChange={asyncHandler(event => saveLocale({ locationCode, languageCode: event.currentTarget.value }))}
                className={selectFieldClass}
              >
                {languageChoices(languageCode).map(item => (
                  <option key={item.code} value={item.code}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="space-y-2 border-t border-(--line-row) pt-5">
            {checking ? (
              <p role="status" className="text-copy-14 text-secondary">Checking update size…</p>
            ) : activeRun ? (
              <p role="status" className="text-copy-14 text-secondary">An update is running. Start the next one when it has finished.</p>
            ) : quote ? (
              <>
                <p className="text-copy-15-strong text-primary tabular-nums">
                  {INTEGER.format(quote.taskCount)} {quote.taskCount === 1 ? 'search' : 'searches'}
                </p>
                <p className="text-copy-14 text-secondary">{seoReportNames(quote.capabilities).join(', ')}</p>
                <p className="text-copy-14 text-secondary">Charges may apply</p>
              </>
            ) : null}
          </div>

          {sourceIssue && (
            <p role="alert" className="text-copy-14 text-caution">{sourceIssue}</p>
          )}
          {quote && quote.availability !== SeoAvailability.ready && (
            <p role="alert" className="text-copy-14 text-caution">
              {quote.reason ?? 'This update is currently unavailable.'}
            </p>
          )}
          {failure && <p role="alert" className="text-copy-14 text-negative">{failure}</p>}
        </div>

        <footer className="flex items-center gap-3 border-t border-(--line-row) pt-4">
          {checkAgain ? (
            <button type="button" onClick={readAgain} className={primaryBtnClass}>Check again</button>
          ) : (
            <button
              type="button"
              disabled={busy || activeRun || Boolean(sourceIssue) || !ready}
              onClick={asyncHandler(handleStartUpdate)}
              className={primaryBtnClass}
            >
              {starting ? 'Starting…' : sent ? 'Try again' : title}
            </button>
          )}
          <button type="button" onClick={() => changeOpen(false)} className={secondaryBtnClass}>
            Cancel
          </button>
        </footer>
      </SheetContent>
    </Sheet>
  )
}

/* ---------- Overview ---------- */


function SeoOverviewView({
  projectName,
  profile,
  runId,
  overview,
  trends,
  trendsFetching,
  hasMultipleReadings,
  otherSources,
  onOpenSource,
}: {
  projectName: string
  profile: SeoProfile
  runId: string | null
  overview: SeoOverview
  trends: SeoTrends | undefined
  trendsFetching: boolean
  hasMultipleReadings: boolean
  otherSources: readonly { profile: SeoProfile; label: string }[]
  onOpenSource: (profileId: string, view: string) => void
}) {
  const navigate = useNavigate()
  const search = useSearch({ strict: false }) as RankingsSearchParams
  const whereHeadingId = useId()

  const [selectedMetric, setSelectedMetric] = useState<DomainTrendMetricKey>(() => {
    const req = search.seoTrendMetric
    if (req === 'inTop10' || req === 'organicKeywords' || req === 'estimatedOrganicTraffic') return req
    return 'organicKeywords'
  })

  const dailyPoints = useMemo(() => dailyReadings(trends?.points ?? []), [trends?.points])
  // Readings from the source used before this one. They get a line of their own and never a change.
  const earlier = trends?.earlierSources?.[0]

  const domainMeasured = useMemo(
    () => dailyPoints.filter(entry => entry.pt.organicKeywords != null || entry.pt.inTop10 != null || entry.pt.estimatedOrganicTraffic != null),
    [dailyPoints],
  )

  const latestPt = domainMeasured.at(-1)
  const firstPt = domainMeasured[0]

  const baseFor = useCallback((key: DomainTrendMetricKey): string => {
    if (domainMeasured.length <= 1) {
      return hasMultipleReadings ? 'One reading in this period' : 'First reading'
    }
    if (!latestPt || !firstPt) return hasMultipleReadings ? 'No readings in this period' : 'First reading'
    const endVal = latestPt.pt[key]
    const firstVal = firstPt.pt[key]
    const firstDay = formatCalendarDay(firstPt.day)
    if (endVal == null || firstVal == null) return 'First reading'
    if (formatShortNumber(endVal) === formatShortNumber(firstVal)) {
      return `Same as ${firstDay}`
    }
    return `Was ${INTEGER.format(Math.round(firstVal))} on ${firstDay}`
  }, [domainMeasured.length, firstPt, hasMultipleReadings, latestPt])

  const adValue = overview.summary?.estimatedOrganicTrafficValueUsd
  const trendFigures: TrendCardFigure[] = useMemo(() => {
    if (!latestPt) {
      return [{
        key: 'organicKeywords',
        label: 'Searches you rank for',
        value: INTEGER.format(overview.rankedKeywordCount),
        detail: 'saved here',
        interactive: false,
      }]
    }

    const specs: ReadonlyArray<{ key: DomainTrendMetricKey; label: string }> = [
      { key: 'organicKeywords', label: 'Searches you rank for' },
      { key: 'inTop10', label: 'On the first page' },
      { key: 'estimatedOrganicTraffic', label: 'Estimated visits a month' },
    ]

    const figures: TrendCardFigure[] = specs.map(spec => {
      const val = latestPt.pt[spec.key]
      const series = seoTrendSeries(trends?.points ?? [], earlier?.points ?? [], spec.key)
      return {
        key: spec.key,
        label: spec.label,
        value: val == null ? 'Not supplied' : formatShortNumber(val),
        exactValue: val == null ? undefined : INTEGER.format(Math.round(val)),
        soft: val == null,
        detail: baseFor(spec.key),
        interactive: series.length >= 2,
        series,
        allowDecimals: false,
        formatValue: formatShortNumber,
        formatExact: n => INTEGER.format(Math.round(n)),
      }
    })
    if (adValue != null) {
      figures.push({
        key: 'adValue',
        label: 'Worth in ads',
        value: WHOLE_USD.format(adValue),
        detail: 'a month, to buy these visits',
        interactive: false,
      })
    }
    return figures
  }, [adValue, baseFor, earlier?.points, latestPt, overview.rankedKeywordCount, trends?.points])

  const emptyTrendMessage = useMemo(() => {
    if (!latestPt) return 'Only single searches are saved here, so there is no trend'
    if (hasMultipleReadings) {
      return domainMeasured.length === 1 ? 'One reading in this period' : 'No readings in this period'
    }
    return 'The trend starts with the next reading'
  }, [domainMeasured.length, hasMultipleReadings, latestPt])

  const whereRank = useMemo(() => whereYouRank(overview), [overview])
  const activeTrendTitle = trendFigures.find(f => f.key === selectedMetric)?.label ?? 'Searches you rank for'

  // A source that only checks tracked queries has no site totals to lead with.
  const tracked = overview.summary === null && overview.rankedKeywordCount === 0 ? overview.marketRankingSummary : null

  return (
    <div className="@container space-y-16">
      {tracked ? (
        <TrendCard
          name="Tracked query outcomes"
          variant="v8"
          frame="none"
          mode="single"
          showChartData={false}
          groups={[{ key: 'tracked', figures: trackedFigures(tracked.totals, tracked.depth) }]}
          selected={[]}
          onSelect={() => {}}
          minimumReadings={999999}
        />
      ) : (
        <TrendCard
          name={`${activeTrendTitle} at each reading`}
          variant="v8"
          frame="none"
          mode="single"
          chartHeight={348}
          minimumReadings={earlier ? 1 : 2}
          currentLabel={earlier ? trends?.source?.label ?? 'Current source' : undefined}
          previous={earlier && { label: earlier.label ?? 'Removed source', available: true, spoken: 'the source used before' }}
          notice={trends && sourceChangeNote(trends)}
          showChartData={false}
          hideSpan
          refreshing={trendsFetching}
          groups={[{ key: 'rankings', figures: trendFigures }]}
          selected={[selectedMetric]}
          onSelect={key => {
            if (key === 'organicKeywords' || key === 'inTop10' || key === 'estimatedOrganicTraffic') {
              setSelectedMetric(key)
              void navigate({
                to: '/projects/$projectName/seo-data',
                params: { projectName },
                search: previous => ({ ...previous, seoTrendMetric: key }),
                replace: true,
                resetScroll: false,
              })
              trackUiFilterChange('other')
            }
          }}
          emptyChartMessage={emptyTrendMessage}
          rail={whereRank && (
          <aside aria-labelledby={whereHeadingId}>
            <h2 id={whereHeadingId} className="mb-4 text-heading-18 text-primary">
              Where you rank
            </h2>
            <RankedList
              ariaLabelledBy={whereHeadingId}
              items={whereRank.items}
              footer={<span>{whereRank.footer}</span>}
            />
          </aside>
          )}
        />
      )}

      <SeoOverviewLists projectName={projectName} profileId={profile.id} runId={runId} overview={overview} />

      {otherSources.map(other => (
        <OtherSourceReports key={other.profile.id} projectName={projectName} profile={profile} other={other.profile} label={other.label} onOpen={onOpenSource} />
      ))}
    </div>
  )
}

function RankedSearchesAndPagesList({
  projectName,
  profileId,
  runId,
  selectedRunId,
  byPage,
  rankedTotal,
  allSearchesTotal,
  hasPastReadings,
  days,
}: {
  projectName: string
  profileId: string
  runId: string
  selectedRunId?: string
  /** The pages these searches lead to, in place of the searches. */
  byPage: boolean
  rankedTotal: number
  allSearchesTotal: number
  hasPastReadings: boolean
  days: SeoTrendDays
}) {
  const search = useSearch({ strict: false }) as RankingsSearchParams
  const navigate = useNavigate()
  const activeBand = seoRankedKeywordBandSchema.safeParse(search.seoBand).data
  const sort: SeoRankedKeywordSort = seoRankedKeywordSortSchema.safeParse(search.seoSort).data ?? SeoRankedKeywordSorts['-traffic']

  const listId = useId()
  const [searchInput, setSearchInput] = useState(search.seoQ ?? '')
  const debouncedQuery = useDebouncedValue(searchInput)
  const [rows, setRows] = useState<SeoRankedKeywordRow[]>([])
  const [filteredTotal, setFilteredTotal] = useState(rankedTotal)
  const [bandCounts, setBandCounts] = useState<Partial<Record<SeoRankedKeywordBand, number>>>({})
  const [pages, setPages] = useState<SeoRankedKeywordPage[]>([])
  const [totalPages, setTotalPages] = useState<number | null>(null)
  const [visiblePageCount, setVisiblePageCount] = useState(INITIAL_ROWS)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retryKey, setRetryKey] = useState(0)
  const [expandedKeyword, setExpandedKeyword] = useState<string | null>(null)
  const [expandedPageUrl, setExpandedPageUrl] = useState<string | null>(null)

  const { tbodyRef, buttonRef, expectRevealAt, restoreControlFocus } = useRowRevealFocus(
    byPage ? Math.min(visiblePageCount, pages.length) : rows.length,
  )

  const updateSearchParams = useCallback((patch: Partial<RankingsSearchParams>) => {
    void navigate({
      to: '/projects/$projectName/seo-data',
      params: { projectName },
      search: previous => ({ ...previous, ...patch }),
      replace: true,
      resetScroll: false,
    })
  }, [navigate, projectName])

  // Which list is on screen. "Show more" can answer after another tab, search or order took its place.
  const listRef = useRef(0)

  // Fetch initial unfiltered page count so tab counts remain stable.
  useEffect(() => {
    let cancelled = false
    void invokeWeb<SeoRankedKeywordList>(() => getApiV1ProjectsByNameSeoRankedKeywords({
      client: heyClient,
      path: { name: projectName },
      query: { profileId, runId, limit: 1, offset: 0, includePages: true },
    }))
      .then(res => {
        if (cancelled) return
        setTotalPages(res.totalPages ?? res.pages?.length ?? 0)
        if (res.bandCounts) {
          setBandCounts({
            [SeoRankedKeywordBands['top-3']]: res.bandCounts.top3,
            [SeoRankedKeywordBands['4-10']]: res.bandCounts.pos4To10,
            [SeoRankedKeywordBands['11-20']]: res.bandCounts.pos11To20,
            [SeoRankedKeywordBands['21-plus']]: res.bandCounts.pos21Plus,
          })
        }
      })
      .catch(() => { /* Handled by main read below if needed */ })
    return () => { cancelled = true }
  }, [projectName, profileId, runId, retryKey])

  // Sync URL query when debounced text changes.
  useEffect(() => {
    const currentUrlQ = (search.seoQ ?? '').trim()
    if (debouncedQuery !== currentUrlQ) {
      updateSearchParams({ seoQ: debouncedQuery || undefined })
    }
  }, [debouncedQuery, search.seoQ, updateSearchParams])

  // Load first page of Searches or server-aggregated Pages summary.
  useEffect(() => {
    listRef.current += 1
    setLoadingMore(false)
    let cancelled = false
    setLoading(true)
    setError(null)
    setExpandedKeyword(null)
    setExpandedPageUrl(null)
    setVisiblePageCount(INITIAL_ROWS)

    void invokeWeb<SeoRankedKeywordList>(() => getApiV1ProjectsByNameSeoRankedKeywords({
      client: heyClient,
      path: { name: projectName },
      query: {
        profileId,
        runId,
        limit: byPage ? 1 : INITIAL_ROWS,
        offset: 0,
        q: debouncedQuery || undefined,
        band: byPage ? undefined : activeBand,
        sort: byPage ? undefined : sort,
        includePages: byPage || undefined,
      },
    }))
      .then(res => {
        if (cancelled) return
        if (byPage) {
          const allPages = res.pages ?? []
          setPages(allPages)
          setTotalPages(allPages.length)
        } else {
          setRows(res.items)
          setFilteredTotal(res.total)
          if (res.bandCounts) {
            setBandCounts({
              [SeoRankedKeywordBands['top-3']]: res.bandCounts.top3,
              [SeoRankedKeywordBands['4-10']]: res.bandCounts.pos4To10,
              [SeoRankedKeywordBands['11-20']]: res.bandCounts.pos11To20,
              [SeoRankedKeywordBands['21-plus']]: res.bandCounts.pos21Plus,
            })
          }
        }
      })
      .catch(cause => {
        if (cancelled) return
        // Rows read for another filter would pass for this one's.
        if (byPage) setPages([])
        else setRows([])
        setError(extractErrorMessage(cause))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [projectName, profileId, runId, byPage, debouncedQuery, activeBand, sort, retryKey])

  const handleShowMoreSearches = async () => {
    if (loadingMore) return
    const nextBatch = Math.min(BATCH_STEP, Math.max(0, filteredTotal - rows.length))
    if (nextBatch <= 0) return
    const prevCount = rows.length
    const list = listRef.current
    setLoadingMore(true)
    setError(null)
    try {
      const res = await invokeWeb<SeoRankedKeywordList>(() => getApiV1ProjectsByNameSeoRankedKeywords({
        client: heyClient,
        path: { name: projectName },
        query: {
          profileId,
          runId,
          limit: nextBatch,
          offset: prevCount,
          q: debouncedQuery || undefined,
          band: activeBand,
          sort,
        },
      }))
      if (list !== listRef.current) return
      expectRevealAt(prevCount)
      setRows(prev => [...prev, ...res.items])
      setFilteredTotal(res.total)
    } catch (cause) {
      if (list === listRef.current) setError(extractErrorMessage(cause))
    } finally {
      if (list === listRef.current) setLoadingMore(false)
    }
  }

  const handleShowMorePages = () => {
    const prevCount = Math.min(visiblePageCount, pages.length)
    expectRevealAt(prevCount)
    setVisiblePageCount(prev => Math.min(pages.length, prev + BATCH_STEP))
  }

  const handleShowFewer = () => {
    if (byPage) {
      setVisiblePageCount(INITIAL_ROWS)
    } else {
      setRows(prev => prev.slice(0, INITIAL_ROWS))
    }
    restoreControlFocus()
  }

  const toggleSort = (asc: SeoRankedKeywordSort, desc: SeoRankedKeywordSort, defaultDesc = false) => {
    const next = sort === asc ? desc : sort === desc ? asc : (defaultDesc ? desc : asc)
    updateSearchParams({ seoSort: next })
  }

  const bandButtonLabel = useMemo(() => {
    const picked = RANK_BAND_ITEMS.find(item => item.key === activeBand)
    return picked ? picked.pickedLabel : 'Any position'
  }, [activeBand])

  const bandMenuItems = useMemo(() => [
    {
      key: 'any',
      label: 'Any position',
      selected: !activeBand,
      onSelect: () => updateSearchParams({ seoBand: undefined }),
    },
    ...RANK_BAND_ITEMS
      .filter(item => item.key === activeBand || (bandCounts[item.key] ?? 0) > 0)
      .map(item => ({
        key: item.key,
        label: item.label,
        selected: activeBand === item.key,
        onSelect: () => updateSearchParams({ seoBand: item.key }),
      })),
  ], [activeBand, bandCounts, updateSearchParams])

  const visiblePages = useMemo(() => pages.slice(0, visiblePageCount), [pages, visiblePageCount])
  // With rows on screen, only "Show more" failed.
  const listFailed = error !== null && (byPage ? pages : rows).length === 0

  const listCount = byPage ? totalPages ?? undefined : !debouncedQuery && !activeBand ? rankedTotal : listFailed ? undefined : filteredTotal
  const partNote = allSearchesTotal > rankedTotal
    ? byPage
      ? `From the ${INTEGER.format(rankedTotal)} searches with most visits of ${INTEGER.format(allSearchesTotal)}`
      : `The ${INTEGER.format(rankedTotal)} searches with most visits of ${INTEGER.format(allSearchesTotal)}`
    : undefined

  return (
    <div className="list space-y-4">
      <div className="listhead flex flex-wrap items-center gap-4">
        <h2 className="text-heading-18 text-primary">
          <span id={listId}>{byPage ? 'Pages that rank' : 'Searches you rank for'}</span>
          {listCount !== undefined && <span className="ml-2 font-normal tabular-nums text-secondary">{INTEGER.format(listCount)}</span>}
        </h2>
        <div className="flex flex-wrap items-center gap-3 max-sm:w-full sm:ml-auto">
          {!byPage && (
            <ActionMenu
              label={bandButtonLabel}
              menuLabel="Position range"
              items={bandMenuItems}
            />
          )}
          <DataTableSearch
            value={searchInput}
            onChange={value => setSearchInput(value.slice(0, 200))}
            label={byPage ? 'Find a page' : 'Find a search'}
            placeholder={byPage ? 'Find a page' : 'Find a search'}
          />
        </div>
      </div>

      <div className="space-y-4">
        {error && <RankingsError what="this list" error={error} retry={() => { if (listFailed) setRetryKey(key => key + 1); else void handleShowMoreSearches() }} />}

        {byPage ? (
          <>
            <div className="stack-table overflow-x-auto">
              <table aria-labelledby={listId} className="w-full table-fixed border-collapse text-copy-15">
                <thead>
                  <tr className="border-b border-(--line-control) text-left text-copy-14 text-secondary">
                    <th scope="col" className="h-11 pr-4 font-normal">Page</th>
                    <th scope="col" className="h-11 w-[130px] pr-4 font-normal">Searches</th>
                    <th scope="col" className="h-11 w-[150px] pr-4 font-normal">Best position</th>
                    <th scope="col" className="h-11 w-[160px] pr-4 font-normal">Visits a month</th>
                    <th scope="col" className="h-11 w-11 pr-0"><span className="sr-only">Searches on page</span></th>
                  </tr>
                </thead>
                <tbody ref={tbodyRef}>
                  {visiblePages.map((page, index) => {
                    const key = page.url ?? `page-${index}`
                    const isOpen = expandedPageUrl === key
                    const pathText = formatPathOnly(page.url)
                    return (
                      <Fragment key={key}>
                        <tr
                          className={cn(
                            'h-15 border-b border-(--line-row) transition-colors hover:bg-(--picked)',
                            isOpen && 'border-b-transparent',
                          )}
                        >
                          <td className="min-w-0 pr-4 font-medium text-primary">
                            {page.url ? (
                              <MiddleTruncatedText value={pathText} headLength={36} tailLength={18} title={page.url} />
                            ) : (
                              <span className="text-secondary">Not supplied</span>
                            )}
                          </td>
                          <td data-label="Searches" className="pr-4 tabular-nums text-primary">{INTEGER.format(page.keywordCount)}</td>
                          <td data-label="Best position" className="pr-4 tabular-nums text-primary">
                            {page.bestRank != null ? INTEGER.format(page.bestRank) : ''}
                          </td>
                          <td data-label="Visits a month" className="pr-4 tabular-nums text-primary">
                            {formatVisits(page.totalEstimatedTraffic)}
                          </td>
                          <td className="w-11 pr-0 text-right">
                            <button
                              type="button"
                              aria-expanded={isOpen}
                              aria-label={`Searches for ${pathText || 'this page'}`}
                              onClick={() => setExpandedPageUrl(isOpen ? null : key)}
                              className="ml-auto inline-grid size-8 place-items-center rounded-lg text-secondary transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                            >
                              <ChevronRight
                                className={cn('size-4 transition-transform', isOpen && 'rotate-90')}
                                aria-hidden="true"
                              />
                            </button>
                          </td>
                        </tr>
                        {isOpen && page.url && (
                          <tr className="border-b border-(--line-row)">
                            <td colSpan={5} className="pb-6 pl-4 pt-1">
                              <ExpandedPageSearches
                                projectName={projectName}
                                profileId={profileId}
                                runId={runId}
                                pageUrl={page.url}
                                totalOnPage={page.keywordCount}
                              />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                  {!loading && !error && visiblePages.length === 0 && (
                    <tr className="h-15 border-b border-(--line-row)">
                      <td colSpan={5} className="text-copy-14 text-secondary">No matching pages</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <ShowMoreRows
              visibleCount={visiblePages.length}
              totalCount={pages.length}
              itemLabel="pages"
              initialLimit={INITIAL_ROWS}
              step={BATCH_STEP}
              disabled={loading}
              buttonRef={buttonRef}
              onShowMore={handleShowMorePages}
              onShowFewer={handleShowFewer}
              note={listFailed ? undefined : partNote}
            />
          </>
        ) : (
          <>
            <div className="stack-table overflow-x-auto">
              <table aria-labelledby={listId} className="w-full table-fixed border-collapse text-copy-15">
                <thead>
                  <tr className="border-b border-(--line-control) text-left text-copy-14 text-secondary">
                    <SortableHeader
                      label="Search"
                      dir={sort === SeoRankedKeywordSorts.keyword ? 'asc' : sort === SeoRankedKeywordSorts['-keyword'] ? 'desc' : null}
                      onClick={() => toggleSort(SeoRankedKeywordSorts.keyword, SeoRankedKeywordSorts['-keyword'])}
                    />
                    <SortableHeader
                      label="Position"
                      className="w-[92px]"
                      dir={sort === SeoRankedKeywordSorts.rank ? 'asc' : sort === SeoRankedKeywordSorts['-rank'] ? 'desc' : null}
                      onClick={() => toggleSort(SeoRankedKeywordSorts.rank, SeoRankedKeywordSorts['-rank'])}
                    />
                    <SortableHeader
                      label="Volume"
                      className="w-[150px]"
                      dir={sort === SeoRankedKeywordSorts.volume ? 'asc' : sort === SeoRankedKeywordSorts['-volume'] ? 'desc' : null}
                      onClick={() => toggleSort(SeoRankedKeywordSorts.volume, SeoRankedKeywordSorts['-volume'], true)}
                    />
                    <SortableHeader
                      label="Visits a month"
                      className="w-[132px]"
                      dir={sort === SeoRankedKeywordSorts.traffic ? 'asc' : sort === SeoRankedKeywordSorts['-traffic'] ? 'desc' : null}
                      onClick={() => toggleSort(SeoRankedKeywordSorts.traffic, SeoRankedKeywordSorts['-traffic'], true)}
                    />
                    <th scope="col" className="h-11 w-[200px] pr-4 font-normal">Page</th>
                    {hasPastReadings && !selectedRunId && (
                      <th scope="col" className="h-11 w-11 pr-0"><span className="sr-only">Position at each reading</span></th>
                    )}
                  </tr>
                </thead>
                <tbody ref={tbodyRef}>
                  {rows.map((row, index) => {
                    const canExpand = hasPastReadings && !selectedRunId
                    const isOpen = canExpand && expandedKeyword === row.keyword
                    const pathText = formatPathOnly(row.url)
                    return (
                      <Fragment key={`${row.keyword}:${row.target.value}:${index}`}>
                        <tr
                          className={cn(
                            'h-15 border-b border-(--line-row) transition-colors hover:bg-(--picked)',
                            isOpen && 'border-b-transparent',
                          )}
                        >
                          <td className="min-w-0 pr-4">
                            <div className="who flex items-center gap-3 overflow-hidden">
                              <span className="truncate font-medium text-primary" title={row.keyword}>
                                {row.keyword}
                              </span>
                              {row.trackedInAiVisibility && (
                                <span className="shrink-0 text-copy-14 text-secondary">In AI Visibility</span>
                              )}
                            </div>
                          </td>
                          <td data-label="Position" className="pr-4 tabular-nums text-primary">
                            {row.rankOrganic != null ? INTEGER.format(row.rankOrganic) : ''}
                          </td>
                          <td data-label="Volume" className="pr-4 tabular-nums text-primary">
                            {row.searchVolume != null ? INTEGER.format(row.searchVolume) : ''}
                          </td>
                          <td data-label="Visits a month" className="pr-4 tabular-nums text-primary">
                            {formatVisits(row.estimatedTraffic)}
                          </td>
                          <td data-label="Page" className="min-w-0 truncate pr-4 text-copy-14 text-secondary" title={row.url ?? undefined}>
                            {pathText}
                          </td>
                          {canExpand && (
                            <td className="w-11 pr-0 text-right">
                              <button
                                type="button"
                                aria-expanded={isOpen}
                                aria-label={`Position history for ${row.keyword}`}
                                onClick={() => setExpandedKeyword(isOpen ? null : row.keyword)}
                                className="ml-auto inline-grid size-8 place-items-center rounded-lg text-secondary transition-colors hover:text-primary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) pointer-coarse:min-h-11 pointer-coarse:min-w-11"
                              >
                                <ChevronRight
                                  className={cn('size-4 transition-transform', isOpen && 'rotate-90')}
                                  aria-hidden="true"
                                />
                              </button>
                            </td>
                          )}
                        </tr>
                        {isOpen && (
                          <tr className="border-b border-(--line-row)">
                            <td colSpan={6} className="pb-6 pl-4 pt-1">
                              <ExpandedKeywordReadings
                                projectName={projectName}
                                profileId={profileId}
                                keyword={row.keyword}
                                days={days}
                                fallbackUrl={row.url}
                              />
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    )
                  })}
                  {!loading && !error && rows.length === 0 && (
                    <tr className="h-15 border-b border-(--line-row)">
                      <td colSpan={hasPastReadings && !selectedRunId ? 6 : 5} className="text-copy-14 text-secondary">
                        No matching searches
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            <ShowMoreRows
              visibleCount={rows.length}
              totalCount={listFailed ? 0 : filteredTotal}
              itemLabel="searches"
              initialLimit={INITIAL_ROWS}
              step={BATCH_STEP}
              disabled={loading || loadingMore}
              buttonRef={buttonRef}
              onShowMore={asyncHandler(handleShowMoreSearches)}
              onShowFewer={handleShowFewer}
              note={listFailed ? undefined : partNote}
            />
          </>
        )}
      </div>
    </div>
  )
}

function ExpandedKeywordReadings({
  projectName,
  profileId,
  keyword,
  days,
  fallbackUrl,
}: {
  projectName: string
  profileId: string
  keyword: string
  days: SeoTrendDays
  fallbackUrl: string | null
}) {
  const history = useQuery(getApiV1ProjectsByNameSeoTrendsOptions({
    client: heyClient,
    path: { name: projectName },
    query: { profileId, days, keyword },
  }))
  const pageHref = safeExternalUrl(fallbackUrl)

  return (
    <div className="inside space-y-4">
      <p className="facts-line flex flex-wrap items-center gap-x-8 gap-y-1 text-copy-15 text-primary">
        <span>Position at each reading</span>
        {history.isPending ? (
          <span className="text-secondary">Loading…</span>
        ) : history.error ? (
          <span className="text-negative">{extractErrorMessage(history.error)}</span>
        ) : (
          (history.data?.points ?? []).map((pt, index) => {
            const label = readingDay(pt.observedAt)
            if (!label) return null
            return (
              <span key={`${pt.runId}:${index}`} className="tabular-nums">
                <span className="mr-1.5 text-secondary">{label}</span>
                {pt.rankOrganic != null ? INTEGER.format(pt.rankOrganic) : '—'}
              </span>
            )
          })
        )}
      </p>
      {pageHref && (
        <div className="saves">
          <a
            href={pageHref}
            target="_blank"
            rel="noopener noreferrer"
            className={secondaryBtnClass}
          >
            Open page
          </a>
        </div>
      )}
    </div>
  )
}

function ExpandedPageSearches({
  projectName,
  profileId,
  runId,
  pageUrl,
  totalOnPage,
}: {
  projectName: string
  profileId: string
  runId: string
  pageUrl: string
  totalOnPage: number
}) {
  const [items, setItems] = useState<SeoRankedKeywordRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    void invokeWeb<SeoRankedKeywordList>(() => getApiV1ProjectsByNameSeoRankedKeywords({
      client: heyClient,
      path: { name: projectName },
      query: {
        profileId,
        runId,
        q: pageUrl.slice(0, 200),
        limit: 50,
        offset: 0,
        sort: SeoRankedKeywordSorts['-traffic'],
      },
    }))
      .then(res => {
        if (cancelled) return
        setItems(res.items.filter(row => row.url === pageUrl).slice(0, 8))
      })
      .catch(cause => {
        if (!cancelled) setError(extractErrorMessage(cause))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [pageUrl, profileId, projectName, runId])

  if (loading) return <p className="text-copy-14 text-secondary">Loading searches…</p>
  if (error) return <p className="text-copy-14 text-negative">{error}</p>

  const remaining = Math.max(0, totalOnPage - items.length)
  return (
    <ul className="plain divide-y divide-(--line-row)">
      {items.map((item, idx) => (
        <li key={`${item.keyword}:${idx}`} className="flex flex-wrap items-center gap-6 py-3 text-copy-15">
          <span className="min-w-0 flex-1 font-medium text-primary">{item.keyword}</span>
          <span className="w-[140px] text-secondary tabular-nums">
            {item.rankOrganic != null ? `Position ${INTEGER.format(item.rankOrganic)}` : ''}
          </span>
          <span className="w-[160px] text-secondary tabular-nums">
            {item.estimatedTraffic != null ? `${formatVisits(item.estimatedTraffic)} visits a month` : ''}
          </span>
        </li>
      ))}
      {remaining > 0 && (
        <li className="py-3 text-copy-14 text-secondary">
          and {INTEGER.format(remaining)} more
        </li>
      )}
    </ul>
  )
}

/* ---------- View 2: Tracked queries ---------- */

/** Where the tracked queries landed, for a check that read `depth` results. */
function trackedFigures(totals: SeoMarketRankingCounts, depth: number | null): TrendCardFigure[] {
  const lowerCount = totals.ranks11To20 + totals.ranks21Plus
  const notReadCount = totals.failed + totals.cancelled
  const readCount = Math.max(0, totals.queries - notReadCount)
  return [
    {
      key: 'page1',
      label: 'On the first page',
      value: INTEGER.format(totals.page1),
      detail: `of ${INTEGER.format(readCount)} ${readCount === 1 ? 'query' : 'queries'}`,
      interactive: false,
    },
    // A check that read only the first 10 results never looked lower, as `marketRankingBands` says.
    ...(depth === null || depth > 10 || lowerCount > 0 ? [{
      key: 'lower',
      label: 'Lower',
      value: INTEGER.format(lowerCount),
      detail: 'position 11 and below',
      interactive: false,
    }] : []),
    {
      key: 'notRanked',
      label: 'Not found',
      value: INTEGER.format(totals.notRanked),
      detail: depth ? `in the first ${INTEGER.format(depth)}` : undefined,
      interactive: false,
    },
    {
      key: 'rivalAhead',
      label: 'Competitor ahead',
      value: INTEGER.format(totals.rivalAhead),
      detail: 'a tracked one is higher',
      interactive: false,
    },
    // With a search read only in part, as the list calls it. Without it the outcomes don't add up to every query.
    ...(notReadCount + totals.partlyChecked > 0 ? [{
      key: 'notRead',
      label: totals.partlyChecked > 0 ? 'Not finished' : 'Not read',
      value: INTEGER.format(notReadCount + totals.partlyChecked),
      detail: totals.partlyChecked === 0 ? 'update stopped early'
        : notReadCount === 0 ? 'read only in part' : `${INTEGER.format(notReadCount)} not read at all`,
      interactive: false,
    } satisfies TrendCardFigure] : []),
  ]
}

function TrackedQueriesView({
  projectName,
  profileId,
  runId,
}: {
  projectName: string
  profileId: string
  runId: string | null
}) {
  const search = useSearch({ strict: false }) as RankingsSearchParams
  const listId = useId()
  const summaryHeadingId = useId()
  const queriesHeadingId = useId()

  // Parse legacy URL params read-only; no region/market drill-in or Show select UI.
  const regionKey = search.seoRegion
  const marketKey = search.seoMarket
  const legacySort = seoMarketRankingSortSchema.safeParse(search.seoSort).data ?? SeoMarketRankingSorts.rank

  const [activeTab, setActiveTab] = usePageChoice<TrackedFilterTab>('seoTracked', parseLegacyTrackedShow(search.seoShow) ?? 'all', ['all', 'first', 'lower', 'none', 'ahead'])
  const [searchInput, setSearchInput] = useState(search.seoQ ?? '')
  const debouncedQuery = useDebouncedValue(searchInput)
  const [rows, setRows] = useState<SeoMarketRankingRow[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retryKey, setRetryKey] = useState(0)

  const summary = useQuery({
    ...getApiV1ProjectsByNameSeoMarketRankingsSummaryOptions({
      client: heyClient,
      path: { name: projectName },
      query: { profileId, runId: runId ?? undefined, regionKey, marketKey },
    }),
    enabled: Boolean(runId),
  })

  const totals = summary.data?.totals
  const depth = summary.data?.depth ?? null
  const lowerCount = totals ? totals.ranks11To20 + totals.ranks21Plus : 0

  const filterTabs = useMemo<ReadonlyArray<{ key: TrackedFilterTab; label: string; count: number }>>(() => {
    if (!totals) return []
    const allTabs: Array<{ key: TrackedFilterTab; label: string; count: number }> = [
      { key: 'all', label: 'All', count: totals.queries },
    ]
    if (totals.page1 > 0) allTabs.push({ key: 'first', label: 'First page', count: totals.page1 })
    if (lowerCount > 0) allTabs.push({ key: 'lower', label: 'Lower', count: lowerCount })
    if (totals.notRanked > 0) allTabs.push({ key: 'none', label: 'Not found', count: totals.notRanked })
    if (totals.rivalAhead > 0) allTabs.push({ key: 'ahead', label: 'Competitor ahead', count: totals.rivalAhead })
    return allTabs
  }, [lowerCount, totals])

  const effectiveTab: TrackedFilterTab = useMemo(() => {
    if (filterTabs.some(t => t.key === activeTab)) return activeTab
    return 'all'
  }, [activeTab, filterTabs])

  const outcomeForTab = (tab: TrackedFilterTab): SeoMarketRankingFilterWithLower | undefined => {
    switch (tab) {
      case 'first': return SeoMarketRankingFilters['page-1']
      case 'lower': return SEO_MARKET_RANKING_LOWER_FILTER
      case 'none': return SeoMarketRankingFilters['not-ranked']
      case 'ahead': return SeoMarketRankingFilters['rival-ahead']
      default: return undefined
    }
  }

  const { tbodyRef, buttonRef, expectRevealAt, restoreControlFocus } = useRowRevealFocus(rows.length)
  // Which list is on screen. "Show more" can answer after another tab or search took its place.
  const listRef = useRef(0)

  useEffect(() => {
    listRef.current += 1
    setLoadingMore(false)
    if (!runId) return
    let cancelled = false
    setLoading(true)
    setError(null)
    void invokeWeb<SeoMarketRankingList>(() => getApiV1ProjectsByNameSeoMarketRankings({
      client: heyClient,
      path: { name: projectName },
      query: {
        profileId,
        runId,
        regionKey,
        marketKey,
        outcome: outcomeForTab(effectiveTab) as never,
        q: debouncedQuery || undefined,
        sort: legacySort,
        limit: INITIAL_ROWS,
        offset: 0,
      },
    }))
      .then(res => {
        if (cancelled) return
        setRows(res.items)
        setTotal(res.total)
      })
      .catch(cause => {
        if (cancelled) return
        // Rows read for another tab or search would pass for this one's.
        setRows([])
        setTotal(0)
        setError(extractErrorMessage(cause))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [projectName, profileId, runId, regionKey, marketKey, effectiveTab, debouncedQuery, legacySort, retryKey])

  const handleShowMore = async () => {
    if (!runId || loadingMore) return
    const nextBatch = Math.min(BATCH_STEP, Math.max(0, total - rows.length))
    if (nextBatch <= 0) return
    const prevCount = rows.length
    const list = listRef.current
    setLoadingMore(true)
    setError(null)
    try {
      const res = await invokeWeb<SeoMarketRankingList>(() => getApiV1ProjectsByNameSeoMarketRankings({
        client: heyClient,
        path: { name: projectName },
        query: {
          profileId,
          runId,
          regionKey,
          marketKey,
          outcome: outcomeForTab(effectiveTab) as never,
          q: debouncedQuery || undefined,
          sort: legacySort,
          limit: nextBatch,
          offset: prevCount,
        },
      }))
      if (list !== listRef.current) return
      expectRevealAt(prevCount)
      setRows(prev => [...prev, ...res.items])
      setTotal(res.total)
    } catch (cause) {
      if (list === listRef.current) setError(extractErrorMessage(cause))
    } finally {
      if (list === listRef.current) setLoadingMore(false)
    }
  }

  const handleShowFewer = () => {
    setRows(prev => prev.slice(0, INITIAL_ROWS))
    restoreControlFocus()
  }

  const hasPlaces = useMemo(() => {
    const groups = summary.data?.groups ?? []
    if (groups.some(g => g.kind === SeoMarketRankingGroupKinds.market || g.key !== 'project')) return true
    return rows.some(r => r.marketKey !== 'project')
  }, [rows, summary.data?.groups])

  if (summary.error) {
    return <RankingsError what="places" error={summary.error} retry={() => { void summary.refetch() }} />
  }
  if (!totals) {
    return <p role="status" className="text-copy-14 text-secondary">Loading tracked queries…</p>
  }

  const figures = trackedFigures(totals, depth)

  return (
    <div className="space-y-16">
      <section aria-labelledby={summaryHeadingId}>
        <h3 id={summaryHeadingId} className="sr-only">Tracked query outcomes</h3>
        <TrendCard
          name="Tracked query outcomes"
          variant="v8"
          frame="none"
          mode="single"
          showChartData={false}
          groups={[{ key: 'tracked', figures }]}
          selected={[]}
          onSelect={() => {}}
          minimumReadings={999999}
        />
      </section>

      <div className="list space-y-4">
        <h2 id={queriesHeadingId} className="text-heading-18 text-primary">Queries</h2>
        <div className="listhead flex flex-wrap items-center gap-4">
          <CountTabs
            id={listId}
            label="Query position filters"
            tabs={filterTabs}
            value={effectiveTab}
            onChange={setActiveTab}
            menuOnPhone
          />
          <div className="max-sm:w-full sm:ml-auto">
            <DataTableSearch
              value={searchInput}
              onChange={value => setSearchInput(value.slice(0, 200))}
              label="Search queries"
              placeholder="Search queries"
            />
          </div>
        </div>

        <div id={`${listId}-panel`} role="tabpanel" aria-labelledby={`${listId}-${effectiveTab}`} className="space-y-4">
          {error && <RankingsError what="the tracked queries" error={error} retry={() => { if (rows.length === 0) setRetryKey(key => key + 1); else void handleShowMore() }} />}

          <div className="stack-table overflow-x-auto">
            <table aria-labelledby={queriesHeadingId} className="w-full table-fixed border-collapse text-copy-15">
              <thead>
                <tr className="border-b border-(--line-control) text-left text-copy-14 text-secondary">
                  <th scope="col" className="h-11 pr-4 font-normal">Query</th>
                  {hasPlaces && <th scope="col" className="h-11 w-[140px] pr-4 font-normal">Place</th>}
                  <th scope="col" className="h-11 w-[126px] pr-4 font-normal">Your position</th>
                  <th scope="col" className="h-11 w-[210px] pr-4 font-normal">Best competitor</th>
                  <th scope="col" className="h-11 w-[120px] pr-0 font-normal">Their position</th>
                </tr>
              </thead>
              <tbody ref={tbodyRef}>
                {rows.map((row, index) => {
                  const stateLabel = UNRANKED_STATE_LABELS[row.outcome] ?? 'Not found'
                  return (
                    <tr
                      key={`${row.marketKey}:${row.queryId ?? row.queryText}:${index}`}
                      className="h-15 border-b border-(--line-row) transition-colors hover:bg-(--picked)"
                    >
                      <td className="min-w-0 truncate pr-4 font-medium text-primary" title={row.queryText}>
                        {row.queryText}
                      </td>
                      {hasPlaces && (
                        <td data-label="Place" className="min-w-0 truncate pr-4 text-copy-14 text-secondary" title={row.marketLabel}>
                          {row.marketKey === 'project' ? '' : row.marketLabel}
                        </td>
                      )}
                      <td data-label="Your position" className="pr-4 tabular-nums">
                        {row.rankOrganic != null ? (
                          <span className="text-primary">{INTEGER.format(row.rankOrganic)}</span>
                        ) : (
                          <span className="text-copy-14 text-secondary">{stateLabel}</span>
                        )}
                      </td>
                      <td data-label="Best competitor" className="min-w-0 truncate pr-4" title={row.topCompetitor?.domain}>
                        {row.topCompetitor ? (
                          <span className="text-primary">{row.topCompetitor.domain}</span>
                        ) : (
                          <span className="text-copy-14 text-secondary">None</span>
                        )}
                      </td>
                      <td data-label="Their position" className="pr-0 tabular-nums text-primary">
                        {row.topCompetitor ? INTEGER.format(row.topCompetitor.rankOrganic) : ''}
                      </td>
                    </tr>
                  )
                })}
                {!loading && !error && rows.length === 0 && (
                  <tr className="h-15 border-b border-(--line-row)">
                    <td colSpan={hasPlaces ? 5 : 4} className="text-copy-14 text-secondary">
                      No matching queries
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <ShowMoreRows
            visibleCount={rows.length}
            totalCount={total}
            itemLabel="queries"
            initialLimit={INITIAL_ROWS}
            step={BATCH_STEP}
            disabled={loading || loadingMore}
            buttonRef={buttonRef}
            onShowMore={asyncHandler(handleShowMore)}
            onShowFewer={handleShowFewer}
          />
        </div>
      </div>
    </div>
  )
}

/* ---------- View 3: Search demand ---------- */

const MONTH_NAME = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })

function monthName({ year, month }: { year: number; month: number }): string {
  return MONTH_NAME.format(Date.UTC(year, month - 1, 1))
}

/** The months the server added up: how often people made the same saved searches in each one. */
function DemandByMonth({ demand }: { demand: SeoMonthlyDemand }) {
  const { points, latest, busiest, searchCount, totalSearchCount } = demand
  const figures: TrendCardFigure[] = [
    {
      key: 'volume',
      label: 'Monthly volume',
      value: formatShortNumber(latest.searchVolume),
      exactValue: INTEGER.format(latest.searchVolume),
      detail: `in ${monthName(latest)}${searchCount < totalSearchCount ? `, ${INTEGER.format(searchCount)} of ${INTEGER.format(totalSearchCount)} searches` : ''}`,
      series: points.map(point => ({
        date: `${point.year}-${String(point.month).padStart(2, '0')}-01`,
        label: monthName(point),
        current: point.searchVolume,
      })),
      formatValue: formatShortNumber,
      formatExact: value => INTEGER.format(value),
      allowDecimals: false,
    },
    {
      key: 'busiest',
      label: 'Busiest month',
      value: monthName(busiest),
      detail: `${INTEGER.format(busiest.searchVolume)} searches`,
      interactive: false,
    },
  ]
  return (
    <TrendCard
      name="Volume by month"
      variant="v8"
      frame="none"
      mode="single"
      cadence="month"
      chartHeight={280}
      showChartData={false}
      hideSpan
      groups={[{ key: 'demand', figures }]}
      selected={['volume']}
      onSelect={() => {}}
      emptyChartMessage="Only one month is saved, so there is no trend"
    />
  )
}

type DemandSortKey = 'volume' | 'cpc' | 'difficulty'
const DEMAND_VALUES: Record<DemandSortKey, (row: SeoKeywordMetrics) => number | null> = {
  volume: row => row.searchVolume,
  cpc: row => row.cpcUsd,
  difficulty: row => row.keywordDifficulty,
}
const DEMAND_COLUMNS: ReadonlyArray<{ key: DemandSortKey; label: string; title: string; className: string }> = [
  { key: 'volume', label: 'Volume', title: 'How often people search this on Google in an average month', className: 'w-[120px]' },
  { key: 'cpc', label: 'CPC', title: 'Cost per click: what advertisers pay for one click on this search', className: 'w-[110px]' },
  { key: 'difficulty', label: 'Difficulty', title: 'How hard it is to reach the first page, from 0 to 100', className: 'w-[120px]' },
]

function SearchDemandView({
  projectName,
  profileId,
  runId,
}: {
  projectName: string
  profileId: string
  runId: string | null
}) {
  const headingId = useId()
  const [searchInput, setSearchInput] = useState('')
  const needle = searchInput.trim().toLowerCase()
  const [loadedRows, setLoadedRows] = useState<SeoKeywordMetrics[]>([])
  const [total, setTotal] = useState(0)
  const [monthlyDemand, setMonthlyDemand] = useState<SeoMonthlyDemand>()
  const [sort, setSort] = useState<TableSort<DemandSortKey>>({ key: 'volume', dir: 'desc' })
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_ROWS)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retryKey, setRetryKey] = useState(0)

  // Fetch initial rows (or remaining rows when searching across all entries).
  useEffect(() => {
    if (!runId) return
    let cancelled = false
    setLoading(true)
    setError(null)
    void invokeWeb<SeoKeywordMetricsList>(() => getApiV1ProjectsByNameSeoKeywordMetrics({
      client: heyClient,
      path: { name: projectName },
      query: { profileId, runId, limit: 100, offset: 0 },
    }))
      .then(async res => {
        if (cancelled) return
        let all = res.items
        while (!cancelled && all.length < res.total && all.length < 700) {
          const next = await invokeWeb<SeoKeywordMetricsList>(() => getApiV1ProjectsByNameSeoKeywordMetrics({
            client: heyClient,
            path: { name: projectName },
            query: { profileId, runId, limit: 100, offset: all.length },
          }))
          if (next.items.length === 0) break
          all = [...all, ...next.items]
        }
        if (cancelled) return
        setLoadedRows(all)
        setTotal(res.total)
        setMonthlyDemand(res.monthlyDemand)
      })
      .catch(cause => {
        if (cancelled) return
        setLoadedRows([])
        setTotal(0)
        setMonthlyDemand(undefined)
        setError(extractErrorMessage(cause))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [projectName, profileId, runId, retryKey])

  const filtered = useMemo(() => {
    const matching = needle ? loadedRows.filter(item => item.keyword.toLowerCase().includes(needle)) : [...loadedRows]
    return matching.sort(compareNullsLast(DEMAND_VALUES[sort.key], sort.dir))
  }, [loadedRows, needle, sort])

  const visibleRows = useMemo(() => filtered.slice(0, visibleLimit), [filtered, visibleLimit])
  const { tbodyRef, buttonRef, expectRevealAt, restoreControlFocus } = useRowRevealFocus(visibleRows.length)

  const handleShowMore = () => {
    if (loadingMore) return
    setLoadingMore(true)
    const prev = visibleRows.length
    expectRevealAt(prev)
    setVisibleLimit(curr => Math.min(filtered.length, curr + BATCH_STEP))
    setLoadingMore(false)
  }

  const handleShowFewer = () => {
    setVisibleLimit(INITIAL_ROWS)
    restoreControlFocus()
  }

  return (
    <div className="space-y-12">
      {monthlyDemand ? <DemandByMonth demand={monthlyDemand} /> : loadedRows.length > 0 && (
        <p className="text-copy-14 text-secondary">This update has no month-by-month volume to chart.</p>
      )}
      <div className="list first space-y-4">
        <div className="listhead flex flex-wrap items-center gap-4">
          <h2 id={headingId} className="text-heading-18 text-primary">
            {loadedRows.length === 0 && (loading || error)
              ? 'Searches'
              : `${INTEGER.format(total || loadedRows.length)} ${(total || loadedRows.length) === 1 ? 'search' : 'searches'}`}
          </h2>
          <div className="max-sm:w-full sm:ml-auto">
            <DataTableSearch
              value={searchInput}
              onChange={value => {
                setSearchInput(value.slice(0, 200))
                setVisibleLimit(INITIAL_ROWS)
              }}
              label="Find a search"
              placeholder="Find a search"
            />
          </div>
        </div>

        {error && <RankingsError what="search demand" error={error} retry={() => setRetryKey(key => key + 1)} />}

        <div className="stack-table overflow-x-auto">
          <table aria-labelledby={headingId} className="w-full table-fixed border-collapse text-copy-15">
            <thead>
              <tr className="border-b border-(--line-control) text-left text-copy-14 text-secondary">
                <th scope="col" className="h-11 pr-4 font-normal">Search</th>
                {DEMAND_COLUMNS.map(column => (
                  <SortableHeader
                    key={column.key}
                    label={column.label}
                    title={column.title}
                    className={column.className}
                    dir={sort.key === column.key ? sort.dir : null}
                    onClick={() => setSort(current => nextSort(current, column.key))}
                  />
                ))}
                <th scope="col" className="h-11 w-[150px] pr-0 font-normal" title="What the person searching is after">Intent</th>
              </tr>
            </thead>
            <tbody ref={tbodyRef}>
              {visibleRows.map((row, index) => (
                <tr
                  key={`${row.keyword}:${index}`}
                  className="h-15 border-b border-(--line-row) transition-colors hover:bg-(--picked)"
                >
                  <td className="min-w-0 truncate pr-4 font-medium text-primary" title={row.keyword}>
                    {row.keyword}
                  </td>
                  <td data-label="Volume" className="pr-4 tabular-nums">
                    {row.searchVolume != null ? (
                      <span className="text-primary">{INTEGER.format(row.searchVolume)}</span>
                    ) : (
                      <span className="text-copy-14 text-secondary">Not known</span>
                    )}
                  </td>
                  <td data-label="CPC" className="pr-4 tabular-nums">
                    {row.cpcUsd != null ? (
                      <span className="text-primary">{USD.format(row.cpcUsd)}</span>
                    ) : (
                      <span className="text-copy-14 text-secondary">Not known</span>
                    )}
                  </td>
                  <td data-label="Difficulty" className="pr-4 tabular-nums">
                    {row.keywordDifficulty != null ? (
                      <span className="text-primary">{INTEGER.format(row.keywordDifficulty)}</span>
                    ) : (
                      <span className="text-copy-14 text-secondary">Not known</span>
                    )}
                  </td>
                  <td data-label="Intent" className="pr-0 text-copy-14 text-secondary">
                    {formatIntent(row.searchIntent)}
                  </td>
                </tr>
              ))}
              {!loading && !error && visibleRows.length === 0 && (
                <tr className="h-15 border-b border-(--line-row)">
                  <td colSpan={5} className="text-copy-14 text-secondary">No matching searches</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <ShowMoreRows
          visibleCount={visibleRows.length}
          totalCount={filtered.length}
          itemLabel="searches"
          initialLimit={INITIAL_ROWS}
          step={BATCH_STEP}
          disabled={loading || loadingMore}
          buttonRef={buttonRef}
          onShowMore={handleShowMore}
          onShowFewer={handleShowFewer}
        />
      </div>
    </div>
  )
}

/* ---------- View 4: Gaps ---------- */

function KeywordGapsView({
  projectName,
  profileId,
  runId,
  gapCounts,
}: {
  projectName: string
  profileId: string
  runId: string | null
  gapCounts?: SeoOverview['keywordGapCounts']
}) {
  const search = useSearch({ strict: false }) as RankingsSearchParams
  const [activeTab, setActiveTab] = usePageChoice<SeoKeywordGapKind>('seoGapKind', SeoKeywordGapKinds.missing, Object.values(SeoKeywordGapKinds))
  const listId = useId()
  const [searchInput, setSearchInput] = useState(search.seoQ ?? '')
  const debouncedQuery = useDebouncedValue(searchInput)
  const [rows, setRows] = useState<SeoKeywordGap[]>([])
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_ROWS)
  const visibleRows = rows.slice(0, visibleLimit)
  const [rawOffset, setRawOffset] = useState(0)
  const [rawTotal, setRawTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [retryKey, setRetryKey] = useState(0)

  const tabs = useMemo<ReadonlyArray<{ key: SeoKeywordGapKind; label: string; count?: number }>>(() => {
    if (!gapCounts) {
      return [{ key: SeoKeywordGapKinds.missing, label: 'You don’t rank', count: rawTotal || undefined }]
    }
    const items: Array<{ key: SeoKeywordGapKind; label: string; count: number }> = []
    if (gapCounts.missing > 0) items.push({ key: SeoKeywordGapKinds.missing, label: 'You don’t rank', count: gapCounts.missing })
    if (gapCounts.outranked > 0) items.push({ key: SeoKeywordGapKinds.outranked, label: 'They rank higher', count: gapCounts.outranked })
    if (gapCounts.shared > 0) items.push({ key: SeoKeywordGapKinds.shared, label: 'You rank higher', count: gapCounts.shared })
    return items
  }, [gapCounts, rawTotal])

  const effectiveTab = tabs.some(t => t.key === activeTab) ? activeTab : (tabs[0]?.key ?? SeoKeywordGapKinds.missing)
  const isMissingTab = effectiveTab === SeoKeywordGapKinds.missing

  const { tbodyRef, buttonRef, expectRevealAt, restoreControlFocus } = useRowRevealFocus(visibleRows.length)
  // Which list is on screen. "Show more" can answer after another tab or search took its place.
  const listRef = useRef(0)

  // Note: backend `/seo/keyword-gaps?kind=shared` returns both `shared` and `outranked`.
  // When effectiveTab === 'shared', we strictly keep `item.kind === SeoKeywordGapKinds.shared`.
  const fetchGapBatch = useCallback(async (targetCount: number, startingOffset: number, existing: SeoKeywordGap[]) => {
    if (!runId) return { items: existing, nextOffset: startingOffset, backendTotal: 0 }
    let accumulated = [...existing]
    let offset = startingOffset
    let backendTotal = 0
    const batchLimit = effectiveTab === SeoKeywordGapKinds.shared ? 100 : Math.min(BATCH_STEP, targetCount - accumulated.length || INITIAL_ROWS)

    while (accumulated.length < targetCount) {
      const res = await invokeWeb<SeoKeywordGapList>(() => getApiV1ProjectsByNameSeoKeywordGaps({
        client: heyClient,
        path: { name: projectName },
        query: {
          profileId,
          runId,
          kind: effectiveTab,
          q: debouncedQuery || undefined,
          sort: SeoKeywordGapSorts['-volume'],
          limit: batchLimit,
          offset,
        },
      }))
      backendTotal = res.total
      const filtered = effectiveTab === SeoKeywordGapKinds.shared
        ? res.items.filter(item => item.kind === SeoKeywordGapKinds.shared)
        : res.items
      accumulated = [...accumulated, ...filtered]
      offset += res.items.length
      if (offset >= res.total || res.items.length === 0) break
    }
    return { items: accumulated, nextOffset: offset, backendTotal }
  }, [debouncedQuery, effectiveTab, profileId, projectName, runId])

  useEffect(() => {
    listRef.current += 1
    setLoadingMore(false)
    setVisibleLimit(INITIAL_ROWS)
    if (!runId) return
    let cancelled = false
    setLoading(true)
    setError(null)
    void fetchGapBatch(INITIAL_ROWS, 0, [])
      .then(({ items, nextOffset, backendTotal }) => {
        if (cancelled) return
        setRows(items)
        setRawOffset(nextOffset)
        setRawTotal(backendTotal)
      })
      .catch(cause => {
        if (cancelled) return
        // Rows read for another tab or search would pass for this one's.
        setRows([])
        setRawOffset(0)
        setRawTotal(0)
        setError(extractErrorMessage(cause))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => { cancelled = true }
  }, [fetchGapBatch, runId, retryKey])

  // "You rank higher" is picked out of a longer list, so a search there has no total until all of it is read.
  const pickedOut = effectiveTab === SeoKeywordGapKinds.shared && Boolean(debouncedQuery)
  const totalKnown = !pickedOut || rawOffset >= rawTotal
  const tabTotalCount = !totalKnown ? visibleRows.length
    : pickedOut ? rows.length : (debouncedQuery ? undefined : gapCounts?.[effectiveTab]) ?? rawTotal

  const handleShowMore = async () => {
    if (loadingMore) return
    const prevCount = visibleRows.length
    const target = prevCount + BATCH_STEP
    // Rows that "Show fewer" hid are still here, so only what comes after them is read.
    if (rows.length < target && rawOffset < rawTotal) {
      const list = listRef.current
      setLoadingMore(true)
      setError(null)
      try {
        const { items, nextOffset, backendTotal } = await fetchGapBatch(target, rawOffset, rows)
        if (list !== listRef.current) return
        setRows(items)
        setRawOffset(nextOffset)
        setRawTotal(backendTotal)
      } catch (cause) {
        if (list === listRef.current) setError(extractErrorMessage(cause))
        return
      } finally {
        if (list === listRef.current) setLoadingMore(false)
      }
    }
    expectRevealAt(prevCount)
    setVisibleLimit(target)
  }

  const handleShowFewer = () => {
    setVisibleLimit(INITIAL_ROWS)
    restoreControlFocus()
  }

  return (
    <div className="list first space-y-4">
      <div className="listhead flex flex-wrap items-center gap-4">
        <CountTabs
          id={listId}
          label="Search gap categories"
          tabs={tabs}
          value={effectiveTab}
          onChange={next => setActiveTab(next)}
          menuOnPhone
        />
        <div className="max-sm:w-full sm:ml-auto">
          <DataTableSearch
            value={searchInput}
            onChange={value => setSearchInput(value.slice(0, 200))}
            label="Find a search"
            placeholder="Find a search"
          />
        </div>
      </div>

      <div id={`${listId}-panel`} role="tabpanel" aria-labelledby={`${listId}-${effectiveTab}`} className="space-y-4">
        {error && <RankingsError what="the keyword gaps" error={error} retry={() => { if (rows.length === 0) setRetryKey(key => key + 1); else void handleShowMore() }} />}

        <div className="stack-table overflow-x-auto">
          <table className="w-full table-fixed border-collapse text-copy-15">
            <caption className="sr-only">Search gaps</caption>
            <thead>
              <tr className="border-b border-(--line-control) text-left text-copy-14 text-secondary">
                <th scope="col" className="h-11 pr-4 font-normal">Search</th>
                <th scope="col" className="h-11 w-[140px] pr-4 font-normal">Volume</th>
                <th scope="col" className="h-11 w-[190px] pr-4 font-normal">Competitor</th>
                <th scope="col" className="h-11 w-[116px] pr-4 font-normal">Their position</th>
                {!isMissingTab && (
                  <th scope="col" className="h-11 w-[112px] pr-4 font-normal">Your position</th>
                )}
                <th scope="col" className="h-11 w-[130px] pr-0 font-normal">Difficulty</th>
              </tr>
            </thead>
            <tbody ref={tbodyRef}>
              {visibleRows.map((row, index) => (
                <tr
                  key={`${row.keyword}:${row.competitor.value}:${index}`}
                  className="h-15 border-b border-(--line-row) transition-colors hover:bg-(--picked)"
                >
                  <td className="min-w-0 truncate pr-4 font-medium text-primary" title={row.keyword}>
                    {row.keyword}
                  </td>
                  <td data-label="Volume" className="pr-4 tabular-nums">
                    {row.searchVolume != null ? (
                      <span className="text-primary">{INTEGER.format(row.searchVolume)}</span>
                    ) : (
                      <span className="text-copy-14 text-secondary">Not known</span>
                    )}
                  </td>
                  <td data-label="Competitor" className="min-w-0 truncate pr-4 text-primary" title={row.competitor.value}>
                    {row.competitor.value}
                  </td>
                  <td data-label="Their position" className="pr-4 tabular-nums text-primary">
                    {INTEGER.format(row.competitorRankOrganic)}
                  </td>
                  {!isMissingTab && (
                    <td data-label="Your position" className="pr-4 tabular-nums text-primary">
                      {row.targetRankOrganic != null ? INTEGER.format(row.targetRankOrganic) : ''}
                    </td>
                  )}
                  <td data-label="Difficulty" className="pr-0 tabular-nums">
                    {row.keywordDifficulty != null ? (
                      <span className="text-primary">{INTEGER.format(row.keywordDifficulty)}</span>
                    ) : (
                      <span className="text-copy-14 text-secondary">Not known</span>
                    )}
                  </td>
                </tr>
              ))}
              {!loading && !error && rows.length === 0 && (
                <tr className="h-15 border-b border-(--line-row)">
                  <td colSpan={isMissingTab ? 5 : 6} className="text-copy-14 text-secondary">
                    No matching searches
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <ShowMoreRows
          visibleCount={visibleRows.length}
          totalCount={tabTotalCount}
          itemLabel="searches"
          initialLimit={INITIAL_ROWS}
          step={BATCH_STEP}
          hasMore={!totalKnown}
          disabled={loading || loadingMore}
          buttonRef={buttonRef}
          onShowMore={asyncHandler(handleShowMore)}
          onShowFewer={handleShowFewer}
        />
      </div>
    </div>
  )
}

/* ---------- View 5: Search competitors ---------- */

function SearchCompetitorsView({
  projectName,
  profileId,
  runId,
  siteHost,
  overview,
  canWriteProject,
}: {
  projectName: string
  profileId: string
  runId: string | null
  siteHost: string
  overview: SeoOverview
  canWriteProject: boolean
}) {
  const queryClient = useQueryClient()
  const listId = useId()
  const headingId = useId()
  const hasTrackedSites = overview.domainIntelligenceCount > 0
  const hasDiscovered = overview.competitorCount > 0
  const [activeTab, setActiveTab] = usePageChoice<RivalsTab>('seoRivals', hasTrackedSites ? 'sites' : 'found', ['sites', 'found'])
  const [searchInput, setSearchInput] = useState('')
  const needle = searchInput.trim().toLowerCase()

  const [domainRows, setDomainRows] = useState<SeoDomainIntelligence[]>([])
  const [competitorRows, setCompetitorRows] = useState<SeoCompetitor[]>([])
  const [competitorTotal, setCompetitorTotal] = useState(overview.competitorCount)
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_ROWS)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [trackingDomain, setTrackingDomain] = useState<string | null>(null)
  const [retryKey, setRetryKey] = useState(0)

  const existingCompetitors = useQuery({
    queryKey: ['project-competitors', projectName],
    queryFn: () => fetchCompetitors(projectName),
    enabled: canWriteProject,
  })

  const trackedDomainSet = useMemo(() => {
    const set = new Set<string>()
    for (const c of existingCompetitors.data ?? []) {
      const normalized = normalizeHost(c.domain)
      if (normalized) set.add(normalized)
    }
    return set
  }, [existingCompetitors.data])

  const effectiveTab: RivalsTab = activeTab === 'sites' && !hasTrackedSites
    ? 'found'
    : activeTab === 'found' && !hasDiscovered
      ? 'sites'
      : activeTab

  const tabs = useMemo<ReadonlyArray<{ key: RivalsTab; label: string; count: number }>>(() => {
    const items: Array<{ key: RivalsTab; label: string; count: number }> = []
    if (hasTrackedSites) items.push({ key: 'sites', label: 'Tracked', count: domainRows.length || overview.domainIntelligenceCount })
    if (hasDiscovered) items.push({ key: 'found', label: 'Rank for the same searches', count: competitorTotal || overview.competitorCount })
    return items
  }, [competitorTotal, domainRows.length, hasDiscovered, hasTrackedSites, overview.competitorCount, overview.domainIntelligenceCount])

  useEffect(() => {
    if (!runId) return
    let cancelled = false
    setLoading(true)
    setError(null)
    setVisibleLimit(INITIAL_ROWS)

    if (effectiveTab === 'sites') {
      void invokeWeb<SeoDomainIntelligenceList>(() => getApiV1ProjectsByNameSeoDomainIntelligence({
        client: heyClient,
        path: { name: projectName },
        query: { profileId, runId, limit: 100, offset: 0 },
      }))
        .then(res => {
          if (cancelled) return
          const sorted = [...res.items].sort((a, b) => {
            const aOwn = normalizeHost(a.target.value) === siteHost
            const bOwn = normalizeHost(b.target.value) === siteHost
            if (aOwn && !bOwn) return -1
            if (bOwn && !aOwn) return 1
            return 0
          })
          setDomainRows(sorted)
        })
        .catch(cause => {
          if (cancelled) return
          setDomainRows([])
          setError(extractErrorMessage(cause))
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    } else {
      void invokeWeb<SeoCompetitorList>(() => getApiV1ProjectsByNameSeoCompetitors({
        client: heyClient,
        path: { name: projectName },
        query: { profileId, runId, limit: 100, offset: 0 },
      }))
        .then(async res => {
          if (cancelled) return
          let all = res.items
          while (!cancelled && all.length < res.total && all.length < 500) {
            const next = await invokeWeb<SeoCompetitorList>(() => getApiV1ProjectsByNameSeoCompetitors({
              client: heyClient,
              path: { name: projectName },
              query: { profileId, runId, limit: 100, offset: all.length },
            }))
            if (next.items.length === 0) break
            all = [...all, ...next.items]
          }
          if (cancelled) return
          setCompetitorRows(all)
          setCompetitorTotal(res.total)
        })
        .catch(cause => {
          if (cancelled) return
          setCompetitorRows([])
          setError(extractErrorMessage(cause))
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }
    return () => { cancelled = true }
  }, [effectiveTab, profileId, projectName, retryKey, runId, siteHost])

  const filteredDomainRows = useMemo(() => {
    if (!needle) return domainRows
    return domainRows.filter(row => row.target.value.toLowerCase().includes(needle))
  }, [domainRows, needle])

  const filteredCompetitorRows = useMemo(() => {
    if (!needle) return competitorRows
    return competitorRows.filter(row => row.domain.toLowerCase().includes(needle))
  }, [competitorRows, needle])

  const visibleDomainRows = useMemo(
    () => filteredDomainRows.slice(0, visibleLimit),
    [filteredDomainRows, visibleLimit],
  )
  const visibleCompetitorRows = useMemo(
    () => filteredCompetitorRows.slice(0, visibleLimit),
    [filteredCompetitorRows, visibleLimit],
  )

  const currentVisibleLength = effectiveTab === 'sites' ? visibleDomainRows.length : visibleCompetitorRows.length
  const currentFilteredLength = effectiveTab === 'sites' ? filteredDomainRows.length : filteredCompetitorRows.length
  const { tbodyRef, buttonRef, expectRevealAt, restoreControlFocus } = useRowRevealFocus(currentVisibleLength)

  const handleShowMore = () => {
    if (loadingMore) return
    setLoadingMore(true)
    expectRevealAt(currentVisibleLength)
    setVisibleLimit(curr => Math.min(currentFilteredLength, curr + BATCH_STEP))
    setLoadingMore(false)
  }

  const handleShowFewer = () => {
    setVisibleLimit(INITIAL_ROWS)
    restoreControlFocus()
  }

  const handleTrackSingle = async (domain: string) => {
    if (!canWriteProject || trackingDomain) return
    setTrackingDomain(domain)
    try {
      await appendCompetitors(projectName, [domain])
      await queryClient.invalidateQueries({ queryKey: ['project-competitors', projectName] })
      await invalidateProjectQueryDomain(queryClient, 'project', { projectName })
      addToast({ tone: 'positive', title: `Tracking ${domain}` })
    } catch (cause) {
      addToast({ tone: 'negative', title: `Could not track ${domain}`, detail: extractErrorMessage(cause) })
    } finally {
      setTrackingDomain(null)
    }
  }

  const partNote = effectiveTab === 'found' && competitorTotal > competitorRows.length && !needle && competitorRows.length > 0
    ? `The ${INTEGER.format(competitorRows.length)} closest of ${INTEGER.format(competitorTotal)}`
    : undefined

  return (
    <div className="list first space-y-4">
      <div className="listhead flex flex-wrap items-center gap-4">
        {tabs.length > 1 ? (
          <CountTabs
            id={listId}
            label="Competitor sets"
            tabs={tabs}
            value={effectiveTab}
            onChange={setActiveTab}
          />
        ) : (
          <h2 id={headingId} className="text-heading-18 text-primary">
            {effectiveTab === 'sites' ? 'Tracked competitors' : 'Rank for the same searches'}
          </h2>
        )}
        <div className="max-sm:w-full sm:ml-auto">
          <DataTableSearch
            value={searchInput}
            onChange={value => {
              setSearchInput(value.slice(0, 200))
              setVisibleLimit(INITIAL_ROWS)
            }}
            label="Find a site"
            placeholder="Find a site"
          />
        </div>
      </div>

      <div {...(tabs.length > 1 ? { id: `${listId}-panel`, role: 'tabpanel', 'aria-labelledby': `${listId}-${effectiveTab}` } : {})} className="space-y-4">
        {error && <RankingsError what="the search competitors" error={error} retry={() => setRetryKey(v => v + 1)} />}

        <div className="stack-table overflow-x-auto">
          {effectiveTab === 'sites' ? (
            <table aria-labelledby={tabs.length > 1 ? undefined : headingId} className="w-full table-fixed border-collapse text-copy-15">
              {tabs.length > 1 && <caption className="sr-only">Tracked competitors</caption>}
              <thead>
                <tr className="border-b border-(--line-control) text-left text-copy-14 text-secondary">
                  <th scope="col" className="h-11 pr-4 font-normal">Site</th>
                  <th scope="col" className="h-11 w-[200px] pr-4 font-normal">Searches it ranks for</th>
                  <th scope="col" className="h-11 w-[180px] pr-4 font-normal">On the first page</th>
                  <th scope="col" className="h-11 w-[220px] pr-0 font-normal">Estimated visits a month</th>
                </tr>
              </thead>
              <tbody ref={tbodyRef}>
                {visibleDomainRows.map((row, index) => {
                  const isYou = normalizeHost(row.target.value) === siteHost
                  const inTop10 = (row.top1 ?? 0) + (row.top2To3 ?? 0) + (row.top4To10 ?? 0)
                  const hasTop10Data = row.top1 != null || row.top2To3 != null || row.top4To10 != null
                  return (
                    <tr
                      key={`${row.target.value}:${index}`}
                      className={cn(
                        'h-15 border-b border-(--line-row) transition-colors hover:bg-(--picked)',
                        isYou && 'font-semibold',
                      )}
                    >
                      <td className="min-w-0 truncate pr-4 text-primary" title={row.target.value}>
                        {isYou ? `${row.target.value}, you` : row.target.value}
                      </td>
                      <td data-label="Searches it ranks for" className="pr-4 tabular-nums text-primary">
                        {row.organicKeywords != null ? INTEGER.format(row.organicKeywords) : ''}
                      </td>
                      <td data-label="On the first page" className="pr-4 tabular-nums text-primary">
                        {hasTop10Data ? INTEGER.format(inTop10) : ''}
                      </td>
                      <td data-label="Estimated visits a month" className="pr-0 tabular-nums text-primary">
                        {row.estimatedOrganicTraffic != null ? INTEGER.format(Math.round(row.estimatedOrganicTraffic)) : ''}
                      </td>
                    </tr>
                  )
                })}
                {!loading && !error && visibleDomainRows.length === 0 && (
                  <tr className="h-15 border-b border-(--line-row)">
                    <td colSpan={4} className="text-copy-14 text-secondary">No matching sites</td>
                  </tr>
                )}
              </tbody>
            </table>
          ) : (
            <table aria-labelledby={tabs.length > 1 ? undefined : headingId} className="w-full table-fixed border-collapse text-copy-15">
              {tabs.length > 1 && <caption className="sr-only">Sites ranking for the same searches</caption>}
              <thead>
                <tr className="border-b border-(--line-control) text-left text-copy-14 text-secondary">
                  <th scope="col" className="h-11 pr-4 font-normal">Site</th>
                  <th scope="col" className="h-11 w-[200px] pr-4 font-normal">Searches you share</th>
                  <th scope="col" className="h-11 w-[180px] pr-4 font-normal">Average position</th>
                  <th scope="col" className="h-11 w-[220px] pr-4 font-normal">Estimated visits a month</th>
                  {canWriteProject && (
                    <th scope="col" className="h-11 w-[100px] pr-0"><span className="sr-only">Track site</span></th>
                  )}
                </tr>
              </thead>
              <tbody ref={tbodyRef}>
                {visibleCompetitorRows.map((row, index) => {
                  const alreadyTracked = trackedDomainSet.has(normalizeHost(row.domain) ?? row.domain)
                  return (
                    <tr
                      key={`${row.domain}:${index}`}
                      className="h-15 border-b border-(--line-row) transition-colors hover:bg-(--picked)"
                    >
                      <td className="min-w-0 truncate pr-4 font-medium text-primary" title={row.domain}>
                        {row.domain}
                      </td>
                      <td data-label="Searches you share" className="pr-4 tabular-nums text-primary">
                        {row.sharedKeywords != null ? INTEGER.format(row.sharedKeywords) : ''}
                      </td>
                      <td data-label="Average position" className="pr-4 tabular-nums text-primary">
                        {row.averagePosition != null ? NUMBER.format(row.averagePosition) : ''}
                      </td>
                      <td data-label="Estimated visits a month" className="pr-4 tabular-nums text-primary">
                        {row.estimatedOrganicTraffic != null ? INTEGER.format(Math.round(row.estimatedOrganicTraffic)) : ''}
                      </td>
                      {canWriteProject && (
                        <td className="w-[100px] pr-0 text-right">
                          {alreadyTracked ? (
                            <span className="text-copy-14 text-secondary">Tracked</span>
                          ) : (
                            <button
                              type="button"
                              disabled={trackingDomain !== null}
                              onClick={asyncHandler(() => handleTrackSingle(row.domain))}
                              className="link text-copy-15-strong text-link focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--you) disabled:opacity-50 pointer-coarse:min-h-11"
                            >
                              {trackingDomain === row.domain ? 'Tracking…' : 'Track'}
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  )
                })}
                {!loading && !error && visibleCompetitorRows.length === 0 && (
                  <tr className="h-15 border-b border-(--line-row)">
                    <td colSpan={canWriteProject ? 5 : 4} className="text-copy-14 text-secondary">
                      No matching sites
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
        </div>

        <ShowMoreRows
          visibleCount={currentVisibleLength}
          totalCount={currentFilteredLength}
          itemLabel="sites"
          initialLimit={INITIAL_ROWS}
          step={BATCH_STEP}
          disabled={loading || loadingMore}
          buttonRef={buttonRef}
          onShowMore={handleShowMore}
          onShowFewer={handleShowFewer}
          note={partNote}
        />
      </div>
    </div>
  )
}
