import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronDown, ChevronRight, RefreshCw, Unplug, Upload, X } from 'lucide-react'

import { Link } from '@tanstack/react-router'
import { Button } from '../ui/button.js'
import { Card } from '../ui/card.js'
import {
  DataTablePagination,
  DataTableSearch,
  MiddleTruncatedText,
  urlSearchText,
  useClientTable,
} from '../shared/DataTableControls.js'
import { ServerSocial } from './ServerSocial.js'
import { AnalyticsSources, type SourceSelection } from './AnalyticsSources.js'
import { AiTrafficHistoryPanel } from './AiTrafficHistoryPanel.js'
import {
  DisclosureRow,
  DisclosureRows,
  GroupedReferralTable,
  KpiRow,
  PlainHeader,
  SectionHeading,
  SiteTrafficCard,
  SortHeader,
  StackedSeriesChart,
  type ReferralGroupColumn,
  type SortDir,
} from './ActivityParts.js'
import { WorkspaceTabs } from '../shared/WorkspaceTabs.js'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '../ui/sheet.js'
import { MetricsWindowPicker } from '../shared/MetricsWindowPicker.js'
import { InfoTooltip } from '../shared/InfoTooltip.js'
import { likelyFakeAgentHitsNote } from '../../lib/agent-trust-copy.js'
import { ToneBadge } from '../shared/ToneBadge.js'
import {
  describeError,
  type GA4PropertySummaryDto,
  GA_OVERVIEW_WINDOWS,
  GA_OVERVIEW_WINDOW_DAYS,
  GA_SEARCH_LANDING_DEFAULT_WINDOW,
  GA_SEARCH_LANDING_MAX_LIMIT,
  GA_SEARCH_LANDING_WINDOWS,
  formatCalendarDay,
  formatDate,
  formatPercent,
  gaSearchLandingHasSearchData,
  gaSearchLandingPageLabel,
  type GaSearchLandingPageRow,
  type GaSearchLandingPagesResponse,
  type GaOverviewResponse,
  type GaSearchLandingWindow,
  type GaOverviewWindow,
  isGaOverviewWindow,
} from '@canonry/canonry-contracts'
import {
  toneFromTrafficSourceStatus,
  useServerTrafficStatus,
} from '../../queries/server-traffic.js'
import {
  connectGa,
  fetchGaProperties,
  fetchGaStatus,
  fetchGoogleConnections,
  triggerGaSync,
  disconnectGa,
  heyClient,
  isEmbed,
  isPublicDemo,
} from '../../api.js'
import {
  getApiV1ProjectsByNameGaAcquisitionOptions,
  getApiV1ProjectsByNameGaAiReferralDailyOptions,
  getApiV1ProjectsByNameGaOverviewOptions,
  getApiV1ProjectsByNameGaSearchLandingPagesOptions,
  getApiV1ProjectsByNameGaSessionHistoryOptions,
  getApiV1ProjectsByNameGaStatusOptions,
  getApiV1ProjectsByNameGaTrafficOptions,
  getApiV1ProjectsByNameTrafficAnalyticsOptions,
} from '@canonry/canonry-api-client/react-query'
import type { ApiGaStatus, ApiGaTraffic, ApiGaTrafficAiLandingPage, ApiGaTrafficPage, ApiGaTrafficReferral, ApiGaSocialReferral, ApiGaSocialPlatformPerformance, ApiGaSocialPlatformRow, ApiGaSocialPlatformSource, GA4AiReferralDailyDto, GA4SessionHistoryEntry } from '../../api.js'
import { TRAFFIC_STALE_MS } from '../../queries/query-client.js'
import { useAccount } from '../../contexts/account-context.js'
import { invalidateProjectQueryDomain } from '../../queries/query-invalidation.js'
import { extractApiErrorInfo } from '../../lib/extract-error-message.js'
import { startGoogleOAuthPopup } from '../../lib/google-oauth-popup.js'
import { asyncHandler } from '../../lib/async-handler.js'
import { decodeSocialSourceLabel } from '../../lib/social-source-label.js'

// 'all' is deliberately absent. GA treats it as unbounded retention; the
// server lane is queried with `since`, which has no unbounded form (omitting it
// means 24h, not everything). One control offering 'all' therefore labelled two
// incomparable ranges identically. 7d/30d/90d/180d mean the same thing in both lanes.
const TRAFFIC_WINDOWS = GA_OVERVIEW_WINDOWS

// The server-side lane is queried in minutes, the GA lane by window name. One
// control drives both, so the mapping lives here rather than in either consumer.
const TRAFFIC_WINDOW_MINUTES: Record<GaOverviewWindow, number> = {
  '7d': 7 * 24 * 60,
  '30d': 30 * 24 * 60,
  '90d': 90 * 24 * 60,
  '180d': 180 * 24 * 60,
}

function aiLandingPageSearchText(row: ApiGaTrafficAiLandingPage): string {
  return urlSearchText(row.landingPage)
}
const AI_LANDING_PAGE_SIZE = 25
const TOP_PAGE_SIZE = 10

const EMPTY_AI_DAILY: GA4AiReferralDailyDto = {
  days: [],
  sources: [],
  totalSessions: 0,
  totalPaidSessions: 0,
  totalOrganicSessions: 0,
  byEngine: { series: [], otherCount: 0, days: [] },
}

// No 'users': GA counts users DISTINCT at the grain requested, so an AI
// landing-page user total cannot be summed and is no longer emitted.
type PageSortKey = 'landingPage' | 'sessions' | 'organicSessions' | 'directSessions'
type AiLandingPageSortKey = 'landingPage' | 'source' | 'sessions'
type LandingPagesTab = 'all' | 'ai' | 'search' | 'crawlers'
type LandingChannelFilter = 'organic' | 'direct' | null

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

function relativeTime(iso: string): string {
  const diff = Date.now() - new Date(iso).getTime()
  const mins = Math.floor(diff / 60_000)
  if (mins < 1) return 'just now'
  if (mins < 60) return `${mins}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  return `${days}d ago`
}

function formatCompact(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return n.toLocaleString()
}

/** "Oct 7 to Oct 20, 2026" (or "Dec 20, 2025 to Jan 18, 2026" across years) in UTC calendar dates. */
function formatWindow(start: string | null, end: string | null): string | null {
  if (!start || !end) return null
  const sameYear = start.slice(0, 4) === end.slice(0, 4)
  const from = sameYear ? formatCalendarDay(start) : formatDate(start)
  return `${from} to ${formatDate(end)}`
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

function ServerActivityPanel({ projectName }: { projectName: string }) {
  const { data, isLoading, isError } = useServerTrafficStatus(projectName)
  const sources = data?.sources ?? []

  return (
    <section aria-labelledby="server-activity-heading">
      <SectionHeading
        id="server-activity-heading"
        title="Server activity"
        tooltip="Crawler, AI fetch and AI referral activity from connected traffic sources over the last 24 hours."
        meta="Last 24 hours"
        actions={!isEmbed() && sources.length > 0 ? <Link to="/projects/$projectName/traffic" params={{ projectName }} className="text-label-14 text-link hover:underline">Manage sources</Link> : undefined}
      />
      {isLoading ? (
        <p className="text-copy-14 text-secondary">Loading server activity…</p>
      ) : isError ? (
        <p role="alert" className="text-copy-14 text-negative">Could not load server activity.</p>
      ) : sources.length === 0 ? (
        <p className="text-copy-14 text-secondary">
          No traffic source connected.{' '}
          {!isEmbed() && <Link to="/projects/$projectName/traffic" params={{ projectName }} className="text-link hover:underline">Connect a source</Link>}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[36rem] text-label-14">
            <thead>
              <tr className="border-b border-default">
                <PlainHeader label="Source" align="left" />
                <PlainHeader label="Status" align="left" />
                <PlainHeader label="Crawler hits" align="right" />
                <PlainHeader label="AI hits" align="right" />
                <PlainHeader label="AI sessions" align="right" />
                <PlainHeader label="Last sync" align="right" />
                <th className="py-2" aria-label="Detail" />
              </tr>
            </thead>
            <tbody>
              {sources.map((s) => (
                <tr key={s.id} className="border-t border-subtle">
                  <td className="py-2 pr-3 text-strong">{s.displayName}</td>
                  <td className="py-2 pr-3">
                    <ToneBadge tone={toneFromTrafficSourceStatus(s.status)}>{s.status}</ToneBadge>
                  </td>
                  <td className="py-2 pl-4 text-right tabular-nums text-primary">{s.totals24h.crawlerHits.toLocaleString('en-US')}</td>
                  <td className="py-2 pl-4 text-right tabular-nums text-primary">
                    <span className="inline-flex items-center justify-end gap-1">
                      {s.totals24h.aiUserFetchHits.toLocaleString('en-US')}
                      {s.totals24h.aiUserFetchLikelyFakeHits > 0 && <InfoTooltip text={likelyFakeAgentHitsNote(s.totals24h.aiUserFetchLikelyFakeHits)} />}
                    </span>
                  </td>
                  <td className="py-2 pl-4 text-right tabular-nums text-primary">{s.totals24h.aiReferralLandedHits.toLocaleString('en-US')}</td>
                  <td className="py-2 pl-4 text-right text-secondary">{s.lastSyncedAt ? relativeTime(s.lastSyncedAt) : 'never'}</td>
                  <td className="py-2 pl-3 text-right">
                    {!isEmbed() && (
                      <Link
                        to="/traffic/$projectName/$sourceId"
                        params={{ projectName, sourceId: s.id }}
                        className="text-link hover:underline"
                        aria-label={`${s.displayName} detail`}
                      >
                        Detail
                      </Link>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

type ActivityReport = 'traffic' | 'social'
type ActivitySelection = SourceSelection & {
  activityReport?: ActivityReport
  activityWindow?: GaOverviewWindow
  activitySocialSource?: 'server' | 'ga4'
}

export function ActivitySection({ projectName, report, window, socialSource, onSelectionChange, managementLink, source, targetKey }: {
  source?: unknown
  targetKey?: unknown
  socialSource?: unknown
  managementLink?: ReactNode
  projectName: string
  report?: unknown
  window?: unknown
  onSelectionChange?: (selection: ActivitySelection) => void
}) {
  const id = useId()
  const [selection, setSelection] = useState<ActivitySelection>({})
  const active = (onSelectionChange ? report : selection.activityReport) === 'social' ? 'social' : 'traffic'
  const range = onSelectionChange ? window : selection.activityWindow
  const trafficWindow = isGaOverviewWindow(range) ? range : '30d'
  function change(patch: ActivitySelection) {
    if (onSelectionChange) onSelectionChange(patch)
    else setSelection(current => ({ ...current, ...patch }))
  }
  const social = active === 'social'
  const server = social && (onSelectionChange ? socialSource : selection.activitySocialSource) === 'server'
  const serverStatus = useServerTrafficStatus(social ? projectName : null)
  const periodControl = (
    <MetricsWindowPicker windows={TRAFFIC_WINDOWS} value={trafficWindow}
      onChange={activityWindow => change({ activityWindow })} label="Traffic time period" />
  )
  const selected = onSelectionChange ? {
    activitySource: typeof source === 'string' ? source : undefined,
    activityTargetKey: typeof targetKey === 'string' ? targetKey : undefined,
  } : selection
  const google = (
    <ClickThroughActivity
      key={projectName}
      projectName={projectName}
      window={trafficWindow}
      social={social}
      onOpenSocial={() => {
        change({ activityReport: 'social', activitySocialSource: 'ga4' })
        document.getElementById(`${id}-social`)?.focus()
      }}
      periodControl={periodControl}
      between={(
        <>
          <div className="page-section-divider" />
          <section aria-labelledby="ai-traffic-history-heading" className="scroll-mt-32 sm:scroll-mt-24">
            <SectionHeading
              id="ai-traffic-history-heading"
              title="AI traffic history"
              tooltip={ACTIVITY_COPY.aiHistoryTooltip}
              meta={`Last ${GA_OVERVIEW_WINDOW_DAYS[trafficWindow]} days`}
            />
            <AiTrafficHistoryPanel projectName={projectName} sinceMinutes={TRAFFIC_WINDOW_MINUTES[trafficWindow]} />
          </section>
        </>
      )}
    />
  )
  return (
    <div className="min-w-0">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-3 border-b border-default">
        <WorkspaceTabs id={id} label="Activity reports" options={[['traffic', 'Traffic'], ['social', 'Social']]}
          value={active} onChange={activityReport => change({ activityReport })}
          className="flex gap-3"
          tabClassName="project-subnav-link" activeTabClassName="project-subnav-link-active" />
        {managementLink}
      </div>
      <div id={`${id}-panel`} role="tabpanel" aria-labelledby={`${id}-${active}`}>
        {!social && <>
          <ServerActivityPanel projectName={projectName} />
          <div className="mt-5" />
        </>}
        {social && (server || Boolean(serverStatus.data?.sources.length)) && (
          <label className="mb-3 flex min-w-0 flex-wrap items-center gap-2 text-label-13 text-secondary">
            Social source
            <select className="setup-input max-w-full" value={server ? 'server' : 'ga4'}
              onChange={event => change({ activitySocialSource: event.target.value === 'server' ? 'server' : 'ga4' })}>
              <option value="ga4">Google Analytics 4 · Sessions</option>
              <option value="server">Server logs · Landings</option>
            </select>
          </label>
        )}
        {server ? <>
          <ActivityPeriodBar social periodControl={periodControl}
            periodLabel={`Last ${GA_OVERVIEW_WINDOW_DAYS[trafficWindow]} days`} refreshing={false} gaConnected={false} />
          <ServerSocial projectName={projectName} sinceMinutes={TRAFFIC_WINDOW_MINUTES[trafficWindow]} />
        </> : (
          <AnalyticsSources projectName={projectName} selected={selected} onChange={change} social={social}
            window={trafficWindow} periodControl={periodControl}
            serverHistory={<section aria-label="Server AI traffic history" className="page-section-divider">
              <SectionHeading title="Server AI traffic history" />
              <AiTrafficHistoryPanel serverOnly projectName={projectName} sinceMinutes={TRAFFIC_WINDOW_MINUTES[trafficWindow]} />
            </section>}>
            {google}
          </AnalyticsSources>
        )}
      </div>
    </div>
  )
}

const DIMENSION_LABELS: Record<string, string> = {
  session: 'Session',
  first_user: 'First visit',
  manual_utm: 'UTM',
}

const DIMENSION_TOOLTIPS: Record<string, string> = {
  session: 'Detected via GA4 sessionSource (referrer or utm_source for this session)',
  first_user: 'Detected via GA4 firstUserSource (referrer from the user\'s first-ever visit)',
  manual_utm: 'Detected via GA4 sessionManualSource (explicit utm_source parameter for the session)',
}

const AI_SOURCE_COLUMNS = [
  { label: 'Source', align: 'left' },
  { label: 'Medium', align: 'left' },
  { label: 'Class', align: 'left' },
  { label: 'Attribution', align: 'left' },
  { label: 'Sessions', align: 'right' },
  { label: 'Share', align: 'right' },
] as const

const SOCIAL_SOURCE_COLUMNS = [
  { label: 'Source', align: 'left' },
  { label: 'Medium', align: 'left' },
  { label: 'Channel', align: 'left' },
  { label: 'Sessions', align: 'right' },
  { label: 'Share', align: 'right' },
] as const

/** AI traffic whose source names no engine: counted, never given an engine, listed last. */
function isUnattributedAiGroup(group: { engine: string | null }): boolean {
  return group.engine === null
}

function AiSourceCells({ row }: { row: ApiGaTrafficReferral }) {
  return (
    <>
      <td className="max-w-[220px] truncate py-1.5 pr-3 text-strong" title={row.source}>{row.source}</td>
      <td className="max-w-[160px] truncate py-1.5 pr-3 text-secondary" title={row.medium}>{row.medium}</td>
      <td
        className="py-1.5 pr-3 text-secondary"
        title={row.trafficClass === 'paid'
          ? 'Paid AI traffic, from paid UTM values or a GA4 paid channel group'
          : 'AI traffic without a paid attribution signal'}
      >
        {row.trafficClass === 'paid' ? 'Paid' : 'Organic'}
      </td>
      <td className="py-1.5 pr-3 text-secondary" title={DIMENSION_TOOLTIPS[row.sourceDimension] ?? ''}>
        {DIMENSION_LABELS[row.sourceDimension] ?? row.sourceDimension}
      </td>
      <td className="py-1.5 pl-4 text-right text-primary tabular-nums">{row.sessions.toLocaleString()}</td>
      <td className="py-1.5 pl-4 text-right text-secondary tabular-nums">{formatPercent(row.share)}</td>
    </>
  )
}

function SocialSourceCells({ row }: { row: ApiGaSocialReferral }) {
  return (
    <>
      <td data-label="Source" className="max-w-[240px] truncate py-1.5 pr-3 text-strong" title={row.source}>{decodeSocialSourceLabel(row.source)}</td>
      <td data-label="Medium" className="max-w-[160px] truncate py-1.5 pr-3 text-secondary" title={row.medium}>{decodeSocialSourceLabel(row.medium)}</td>
      <td data-label="Channel" className="py-1.5 pr-3 text-secondary" title={`GA4 channel group: ${row.channelGroup}`}>
        {row.channelGroup === 'Paid Social' ? 'Paid social' : 'Organic social'}
      </td>
      <td data-label="Sessions" className="py-1.5 pl-4 text-right text-primary tabular-nums">{row.sessions.toLocaleString()}</td>
      <td data-label="Share" className="py-1.5 pl-4 text-right text-secondary tabular-nums">{formatPercent(row.share)}</td>
    </>
  )
}

const SOCIAL_PLATFORM_SOURCE_COLUMNS = [
  { label: 'Source', align: 'left' },
  { label: 'Medium', align: 'left' },
  { label: 'Class', align: 'left' },
  { label: 'Channel', align: 'left' },
  { label: 'Sessions', align: 'right' },
  { label: 'Share', align: 'right' },
  { label: 'Conversions', align: 'right' },
  { label: 'Per 1,000', align: 'right' },
] as const

const EMPTY_VALUE = '\u2014'

/** The empty value: a muted dash for sight, its meaning for screen readers. */
function EmptyValue({ label }: { label: string }) {
  return <><span aria-hidden="true" className="text-muted" title={label}>{EMPTY_VALUE}</span><span className="sr-only">{label}</span></>
}

type SocialContext = { projectName: string; startDate: string | null; endDate: string | null }

function SocialDestinations({ projectName, startDate, endDate, row }: SocialContext & { row: ApiGaSocialPlatformSource }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  const [page, setPage] = useState(1)
  const query = useQuery({
    ...getApiV1ProjectsByNameGaAcquisitionOptions({
      client: heyClient, path: { name: projectName },
      query: {
        source: row.source, medium: row.medium, channel: row.channelGroup, groupBy: 'landingPage',
        startDate: startDate ?? undefined, endDate: endDate ?? undefined, limit: 10, offset: (page - 1) * 10,
      },
    }),
    staleTime: TRAFFIC_STALE_MS,
    enabled: open && Boolean(startDate && row.sessions),
  })
  if (!startDate || !row.sessions) return null
  // A rolling report without a stored summary has an inclusive cutoff and no end bound.
  const period = endDate ? formatWindow(startDate, endDate) : `Since ${formatDate(startDate)}`
  const data = query.data
  // Acquisition sums host rows. The platform report deduplicates them, so
  // matching source filters alone cannot establish the same session count.
  const matched = data && data.status === 'ready' && data.scope.project === projectName && data.scope.attribution === 'project-only' &&
    data.totalSessions === row.sessions && data.groupBy.length === 1 && data.groupBy[0] === 'landingPage' &&
    data.filters.hostName === null && data.filters.landingPage === null && data.filters.pathPrefix === null &&
    data.filters.channel === row.channelGroup && data.filters.source === row.source && data.filters.medium === row.medium &&
    data.coverage.latestDate && data.coverage.latestDate >= startDate &&
    data.coverage.earliestDate && (!endDate || data.coverage.earliestDate <= endDate) &&
    data.window.startDate === startDate && data.window.endDate === endDate
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <button type="button" ref={trigger} className="block text-label-13 text-link hover:underline" onClick={() => setOpen(true)}>Landing pages</button>
      <SheetContent onCloseAutoFocus={event => { event.preventDefault(); trigger.current?.focus() }}>
        <SheetHeader>
          <SheetTitle>Landing pages</SheetTitle>
          <SheetDescription className="[overflow-wrap:anywhere]">{row.source} · {row.medium} · {row.channelGroup} · {period}</SheetDescription>
        </SheetHeader>
        <div className="mt-4 overflow-y-auto">
          {query.isPending ? <p role="status">Loading destinations…</p> : query.isError ? (
            <p role="alert">Could not load destinations. <Button size="sm" variant="outline" onClick={() => void query.refetch()}>Retry</Button></p>
          ) : !matched || !data.rows.length ? (
            <p className="text-copy-14 text-secondary">{ACTIVITY_COPY.unmatchedDestinations}</p>
          ) : (
            <>
              <table className="data-table" aria-label="Attributed landing pages">
                <thead><tr><th>Landing page</th><th className="text-right">Sessions</th></tr></thead>
                <tbody>{data.rows.map(item => <tr key={item.landingPage}>
                  <td className="[overflow-wrap:anywhere]">{item.landingPage || '(empty)'}</td>
                  <td className="text-right tabular-nums">{item.sessions.toLocaleString()}</td>
                </tr>)}</tbody>
              </table>
              <DataTablePagination page={page} pageSize={10} visibleRows={data.rows.length} totalRows={data.totalRows} onPageChange={setPage} />
            </>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}

function SocialPlatformSourceCells({ row, context }: { row: ApiGaSocialPlatformSource; context: SocialContext }) {
  return (
    <>
      <td data-label="Source" className="max-w-[240px] truncate py-1.5 pr-3 text-strong" title={row.source}>{decodeSocialSourceLabel(row.source)}
        {!isPublicDemo() && !isEmbed() && <SocialDestinations key={JSON.stringify([context.startDate, context.endDate])} {...context} row={row} />}
      </td>
      <td data-label="Medium" className="max-w-[160px] truncate py-1.5 pr-3 text-secondary" title={row.medium}>{decodeSocialSourceLabel(row.medium)}</td>
      <td data-label="Class"
        className="py-1.5 pr-3 text-secondary"
        title={row.trafficClass === 'paid' ? ACTIVITY_COPY.paidClassTitle : ACTIVITY_COPY.organicClassTitle}
      >
        {row.trafficClass === 'paid' ? 'Paid' : 'Organic'}
      </td>
      <td data-label="Channel" className="max-w-[160px] truncate py-1.5 pr-3 text-secondary" title={`GA4 channel group: ${row.channelGroup}`}>{row.channelGroup}</td>
      <td data-label="Sessions" className="py-1.5 pl-4 text-right text-primary tabular-nums">{row.sessions.toLocaleString()}</td>
      <td data-label="Share" className="py-1.5 pl-4 text-right text-secondary tabular-nums">{formatPercent(row.share)}</td>
      <td data-label="Conversions" className="py-1.5 pl-4 text-right text-secondary tabular-nums">
        {row.conversions === null ? <EmptyValue label={ACTIVITY_COPY.notMeasured} /> : row.conversions.toLocaleString()}
      </td>
      <td data-label="Per 1,000" className="py-1.5 pl-4 text-right text-secondary tabular-nums">{row.conversionsPerThousandSessionsDisplay}</td>
    </>
  )
}

/**
 * Social and creator platforms with their conversions and rank. Every figure,
 * the rank and the not-ranked flag come from the API; the table only lays them
 * out and reorders rows.
 */
function SocialPlatformTable({ performance, context }: { performance: ApiGaSocialPlatformPerformance; context: SocialContext }) {
  const columns = useMemo((): ReadonlyArray<ReferralGroupColumn<ApiGaSocialPlatformRow>> => [
    {
      key: 'conversions',
      label: 'Conversions',
      help: ACTIVITY_COPY.conversionsHelp(performance.countedEventNames),
      sortValue: (group) => group.conversions,
      render: (group) => (
        <td data-label="Conversions" className="py-2 pl-4 text-right text-primary tabular-nums">
          {group.conversions === null ? <EmptyValue label={ACTIVITY_COPY.notMeasured} /> : group.conversions.toLocaleString()}
        </td>
      ),
    },
    {
      key: 'perThousand',
      label: 'Per 1,000 sessions',
      help: ACTIVITY_COPY.perThousandHelp(performance.minSessions),
      // A rate from too few sessions never sorts ahead of a ranked one.
      sortValue: (group) => (group.enoughSessions ? group.conversionsPerThousandSessions : null),
      render: (group) => (
        <td data-label="Per 1,000"
          className={`py-2 pl-4 text-right tabular-nums ${group.enoughSessions ? 'text-primary' : 'text-muted'}`}
          title={group.enoughSessions ? undefined : ACTIVITY_COPY.tooFewSessions(performance.minSessions)}
        >
          {group.conversionsPerThousandSessionsDisplay}
        </td>
      ),
    },
    {
      key: 'rank',
      label: 'Rank',
      help: ACTIVITY_COPY.rankHelp(performance.minSessions),
      sortValue: (group) => group.rank,
      firstDir: 'asc',
      render: (group) => (
        <td data-label="Rank" className="py-2 pl-4 text-right tabular-nums">
          {group.rank !== null
            ? <span className="text-primary">{group.rank}</span>
            : !performance.conversionRateAvailable
              ? <EmptyValue label={ACTIVITY_COPY.notMeasured} />
              : <span className="text-label-13 text-muted" title={ACTIVITY_COPY.tooFewSessions(performance.minSessions)}>{ACTIVITY_COPY.notRanked}</span>}
        </td>
      ),
    },
  ], [performance])
  const site = performance.site
  const reason = performance.conversionRateUnavailableReason

  return (
    <>
      <p className="mb-3 text-copy-13 text-secondary [overflow-wrap:anywhere]">
        {performance.countedEventNames.length ? performance.countedEventNames.join(', ') : 'No conversion event selected'}
        {performance.conversions != null && ` · ${countOf(performance.conversions, 'conversion')}`}
        {` · Ranking requires ${performance.minSessions.toLocaleString()} sessions`}
      </p>
      {performance.platforms.length === 0 && <p className="mb-3 text-copy-14 text-secondary">{ACTIVITY_COPY.noSocial}</p>}
      <GroupedReferralTable
        platforms
        groups={performance.platforms}
        groupLabel="Platform"
        caption="Social and creator platforms by sessions and conversions"
        childColumns={SOCIAL_PLATFORM_SOURCE_COLUMNS}
        childRowKey={(row) => `${row.source}:${row.medium}:${row.channelGroup}`}
        renderChildCells={(row) => <SocialPlatformSourceCells row={row} context={context} />}
        extraColumns={columns}
        defaultSort={performance.conversionRateAvailable ? { key: 'rank', dir: 'asc' } : undefined}
        referenceRow={(
          <tr className="border-t border-subtle text-label-14-strong" data-testid="social-site-average">
            <td className="py-2 pr-3 text-primary">
              {ACTIVITY_COPY.siteLabel} <span className="text-label-14 text-secondary">{ACTIVITY_COPY.siteScope}</span>
            </td>
            <td data-label="Sessions" className="py-2 pl-4 text-right text-primary tabular-nums">
              {site.sessions === null ? <EmptyValue label={ACTIVITY_COPY.notMeasured} /> : site.sessions.toLocaleString()}
            </td>
            <td />
            <td />
            <td />
            <td data-label="Conversions" className="py-2 pl-4 text-right text-primary tabular-nums">
              {site.conversions === null ? <EmptyValue label={ACTIVITY_COPY.notMeasured} /> : site.conversions.toLocaleString()}
            </td>
            <td data-label="Per 1,000" className="py-2 pl-4 text-right text-primary tabular-nums">{site.conversionsPerThousandSessionsDisplay}</td>
            <td />
          </tr>
        )}
      />
      {reason && <p className="mt-3 text-copy-13 text-secondary">{ACTIVITY_COPY.rateReasons[reason]}</p>}
    </>
  )
}

/** The Social section when the API sends platforms across every GA4 channel. */
function SocialPlatformSection({ performance, context }: { performance: ApiGaSocialPlatformPerformance; context: SocialContext }) {
  const platforms = performance.platforms
  const topPlatform = platforms[0] ?? null
  const best = platforms.find((platform) => platform.rank === 1) ?? null
  const sourceCount = platforms.reduce((count, platform) => count + platform.sources.length, 0)
  return (
    <>
      <KpiRow
        label="Social sessions"
        items={[
          { label: 'Social sessions', value: performance.sessions.toLocaleString(), detail: `${performance.sharePctDisplay} of all sessions` },
          { label: 'Platforms', value: String(platforms.length), detail: countOf(sourceCount, 'source'), tooltip: ACTIVITY_COPY.platformsTooltip },
          {
            label: 'Paid social',
            value: performance.paidSessions.toLocaleString(),
            detail: `${formatPercent(performance.paidShare)} of social`,
            tooltip: ACTIVITY_COPY.platformPaidTooltip,
          },
          {
            label: 'Top platform',
            value: topPlatform?.label ?? 'None',
            detail: topPlatform ? countOf(topPlatform.sessions, 'session') : undefined,
          },
          {
            label: 'Best converting',
            value: best?.label ?? (performance.conversionRateAvailable ? ACTIVITY_COPY.noneRanked : ACTIVITY_COPY.notMeasured),
            detail: best ? `${best.conversionsPerThousandSessionsDisplay} per 1,000 sessions` : undefined,
            tooltip: ACTIVITY_COPY.bestConvertingTooltip,
          },
        ]}
      />

      <SocialChart daily={performance.daily} />
      <SocialPlatformTable performance={performance} context={context} />
    </>
  )
}

function SocialChart({ daily }: { daily: ApiGaTraffic['socialPlatformDaily'] }) {
  return daily?.days.length ? (
    <div className="material-base my-3 min-w-0 px-3 py-3 sm:px-5">
      <StackedSeriesChart input={daily} label={ACTIVITY_COPY.socialChartLabel} height={175} dailyBars />
    </div>
  ) : <p className="my-4 text-copy-14 text-secondary">No daily platform readings for this period.</p>
}

function SocialTraffic({ projectName, traffic, refreshing, error }: {
  projectName: string
  traffic: ApiGaTraffic
  refreshing: boolean
  error: string | null
}) {
  const performance = traffic.socialPlatformPerformance?.status === 'ready' ? traffic.socialPlatformPerformance : null
  const platforms = traffic.socialPlatforms ?? []
  const top = platforms[0]
  const context = { projectName, startDate: traffic.windowStart, endDate: traffic.windowEnd }
  return (
    <section aria-labelledby="social-heading" aria-busy={refreshing}>
      <SectionHeading id="social-heading" title="Social traffic"
        tooltip={performance ? ACTIVITY_COPY.socialPlatformTooltip : ACTIVITY_COPY.socialTooltip2}
        actions={<span className="text-label-13 text-secondary">GA4 · {traffic.lastSyncedAt ? `Last synced ${relativeTime(traffic.lastSyncedAt)}` : 'Never synced'}</span>} />
      {error && <p role="alert" className="mb-3 text-copy-14 text-negative">{error}</p>}
      {performance ? (
        <>
          <SocialPlatformSection performance={performance} context={context} />
          <p className="mt-3 text-copy-13 text-secondary">Platforms include social and creator links across all GA4 channels. Traffic counts only Organic Social and Paid Social after excluding AI sessions.</p>
        </>
      ) : (
        <>
          <p className="mb-3 text-copy-13 text-secondary">Organic Social and Paid Social only. Cross-channel platform data and conversion rankings are unavailable.</p>
          <KpiRow label="Social sessions" items={[
            { label: 'Social sessions', value: traffic.socialSessions.toLocaleString(), detail: `${traffic.socialSharePctDisplay} of all sessions` },
            { label: 'Platforms', value: String(platforms.length), detail: countOf(traffic.socialReferrals.length, 'source'), tooltip: ACTIVITY_COPY.platformsTooltip },
            { label: 'Paid social', value: traffic.paidSocialSessions?.toLocaleString() ?? ACTIVITY_COPY.notMeasured,
              detail: traffic.paidSocialShare == null ? undefined : `${formatPercent(traffic.paidSocialShare, 'fraction')} of social`, tooltip: ACTIVITY_COPY.paidSocialTooltip },
            { label: 'Top platform', value: top?.label ?? 'None', detail: top ? countOf(top.sessions, 'session') : undefined },
          ]} />
          {platforms.length > 0 ? <>
            <SocialChart daily={traffic.socialPlatformDaily} />
            <GroupedReferralTable platforms groups={platforms} groupLabel="Platform" caption="Social sessions by platform"
              childColumns={SOCIAL_SOURCE_COLUMNS} childRowKey={row => JSON.stringify([row.source, row.medium, row.channelGroup])}
              renderChildCells={row => <SocialSourceCells row={row} />} />
          </> : <p className="my-4 text-copy-14 text-secondary">{traffic.socialSessions > 0 ? 'Platform breakdown unavailable.' : ACTIVITY_COPY.noSocial}</p>}
        </>
      )}
    </section>
  )
}

/** GA4 reads and actions for the Activity tab, shared by its overview and its detail sections. */
function useGaActivity(projectName: string, trafficWindow: GaOverviewWindow | 'all', settingsOnly = false) {
  const queryClient = useQueryClient()
  // Never follow a delayed connect or disconnect review with a new action in a
  // different project, window or operator session, even after switching back.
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
  const [sessionHistory, setSessionHistory] = useState<GA4SessionHistoryEntry[]>([])
  const [overview, setOverview] = useState<GaOverviewResponse | null>(null)

  async function loadData(cancelled: () => boolean) {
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
        setSessionHistory([])
        setOverview(null)
        await invalidateProjectQueryDomain(queryClient, 'ga', { projectName })
        if (cancelled()) return
      }
      setStatus(s)

      if (!s.connected || settingsOnly) {
        setTraffic(null)
        setAiDaily(EMPTY_AI_DAILY)
        setSessionHistory([])
        setOverview(null)
        setLoading(false)
        return
      }

      // `window === 'all'` collapses to omitting the param; helper-level
      // contracts treat unset / 'all' identically. The Social chart rides in
      // the traffic response, so it shares that response's window by
      // construction.
      const windowParam = trafficWindow === 'all' ? undefined : trafficWindow
      const [trafficData, aiDailyData, sessionHistoryData, overviewData] = await Promise.all([
        queryClient.fetchQuery({
          ...getApiV1ProjectsByNameGaTrafficOptions({
            client: heyClient,
            path: { name: projectName },
            query: windowParam ? { window: windowParam } : undefined,
          }),
          staleTime: TRAFFIC_STALE_MS,
        }),
        queryClient.fetchQuery({
          ...getApiV1ProjectsByNameGaAiReferralDailyOptions({
            client: heyClient,
            path: { name: projectName },
            query: windowParam ? { window: windowParam } : undefined,
          }),
          staleTime: TRAFFIC_STALE_MS,
        }).catch(() => EMPTY_AI_DAILY),
        queryClient.fetchQuery({
          ...getApiV1ProjectsByNameGaSessionHistoryOptions({
            client: heyClient,
            path: { name: projectName },
            query: windowParam ? { window: windowParam } : undefined,
          }),
          staleTime: TRAFFIC_STALE_MS,
        }).catch(() => [] as GA4SessionHistoryEntry[]),
        // The GA4 overview has no 'all' window; the page never offers one.
        // A server too old for the read leaves the plain figures in its place.
        queryClient.fetchQuery({
          ...getApiV1ProjectsByNameGaOverviewOptions({
            client: heyClient,
            path: { name: projectName },
            query: { window: isGaOverviewWindow(trafficWindow) ? trafficWindow : '30d' },
          }),
          staleTime: TRAFFIC_STALE_MS,
        }).catch(() => null),
      ])
      if (cancelled()) return
      setTraffic(trafficData)
      setAiDaily(aiDailyData)
      setSessionHistory(sessionHistoryData)
      setOverview(overviewData)
      setLoading(false)
    } catch (err) {
      if (cancelled()) return
      setError(describeError(err))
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

  async function refreshConnections() {
    await Promise.all([invalidateProjectQueryDomain(queryClient, 'ga'), invalidateProjectQueryDomain(queryClient, 'google')])
  }

  async function handleSync() {
    if (!currentAction()) return
    setSyncing(true)
    setActionError(null)
    setSyncError(null)
    setNotice(null)
    try {
      const result = await triggerGaSync(projectName, days)
      const { measurement, keptWindows } = result
      // Older servers return counts alone. Keep those syncs readable.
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
      setSyncError(`GA4 sync failed. ${describeError(err)}`)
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
      if (!current.connected || current.propertyId !== reviewed.propertyId || current.authMethod !== reviewed.authMethod
        || current.clientEmail !== reviewed.clientEmail || current.updatedAt !== reviewed.updatedAt) {
        setActionError('The GA4 connection changed. Review the current property before disconnecting.')
      } else {
        await disconnectGa(projectName)
        setNotice('GA4 disconnected')
      }
      setStatus(null)
      setTraffic(null)
      setOverview(null)
      setLoading(true)
      await refreshConnections()
      reloadReports()
    } catch (err) {
      setActionError(describeError(err))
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
      setActionError(`GA4 saved. Could not check the active property. ${describeError(err)}`)
      reloadReports()
    }
  }

  return {
    status, traffic, loading, syncing, disconnecting, error, notice, actionError, syncError, days,
    aiDaily, sessionHistory, overview, handleSync, handleDisconnect, handleConnected, reloadReports,
  }
}

type GaActivity = ReturnType<typeof useGaActivity>

// Exported for focused testing of the GA4 panels (e.g. landing-page pagination)
// without standing up a router for the ServerActivityPanel's links.
export function ClickThroughActivity({ projectName, window: windowProp, periodControl, between, social = false, onOpenSocial }: {
  social?: boolean
  onOpenSocial?: () => void
  projectName: string
  /** Owned by ActivitySection, which renders the only picker on the page. */
  window?: GaOverviewWindow | 'all'
  /** That picker, pinned in the sticky Activity period bar above every panel it drives. */
  periodControl?: ReactNode
  /**
   * Rendered between the GA4 overview and the GA4 detail sections, and outside
   * every GA4 state: GaOverview and GaDetails own the loading state and the
   * connect prompt, so a disconnected GA4 cannot take this away. ActivitySection
   * puts the AI traffic history here, which needs no GA4 at all.
   */
  between?: ReactNode
}) {
  // Read-only here: ActivitySection owns the control. Defaulted so this
  // component stays independently mountable in tests.
  const activeWindow = windowProp ?? '30d'
  const ga = useGaActivity(projectName, activeWindow)
  const canManage = useAccount().canWrite && !isPublicDemo() && !isEmbed()
  const overviewSpan = ga.overview && !social
    ? formatWindow(ga.overview.current.startDate, ga.overview.current.endDate)
    : ga.traffic ? formatWindow(ga.traffic.windowStart, ga.traffic.windowEnd) : null
  const periodLabel = overviewSpan
    ? `${social ? 'GA4 data available · ' : ''}${overviewSpan} UTC`
    : isGaOverviewWindow(activeWindow) ? `Last ${GA_OVERVIEW_WINDOW_DAYS[activeWindow]} days` : 'All time'
  const connected = ga.status?.connected === true

  return (
    <>
      {periodControl && (
        <ActivityPeriodBar
          periodControl={periodControl}
          periodLabel={periodLabel}
          refreshing={ga.loading && Boolean(ga.traffic || ga.overview)}
          gaConnected={connected}
          social={social}
        />
      )}
      {social && connected && ga.traffic ? (
        <>
          {ga.syncError && <div className="mb-3 flex flex-wrap items-center gap-2">
            <p role="alert" className="text-copy-14 text-negative">{ga.syncError}</p>
            {canManage && <Button size="sm" variant="outline" disabled={ga.syncing || ga.loading} onClick={asyncHandler(ga.handleSync)}>Retry sync</Button>}
          </div>}
          {ga.notice && <p role="status" className="mb-3 text-copy-14 text-secondary">{ga.notice}</p>}
          <SocialTraffic projectName={projectName} traffic={ga.traffic} refreshing={ga.loading} error={ga.error ?? ga.actionError} />
        </>
      ) : (
        <>
          <GaOverview ga={ga} projectName={projectName} />
          {!social && <>
            {between}
            <GaDetails ga={ga} projectName={projectName} activeWindow={activeWindow} onOpenSocial={onOpenSocial} />
          </>}
        </>
      )}
    </>
  )
}

function jumpToSection(id: string) {
  const heading = document.getElementById(id)
  if (!heading) return
  const toolbar = heading.closest('main')?.querySelector<HTMLElement>('.report-toolbar')
  if (toolbar) heading.style.scrollMarginTop = `calc(var(--topbar-height, 0px) + ${toolbar.offsetHeight}px + 1rem)`
  heading.scrollIntoView({ block: 'start' })
}

/** Sticky period bar below Server activity: keeps the active window, UTC range, and section jumps visible while scrolling. */
function ActivityPeriodBar({
  periodControl,
  periodLabel,
  refreshing,
  gaConnected,
  social,
}: {
  social: boolean
  periodControl: ReactNode
  periodLabel: string
  refreshing: boolean
  gaConnected: boolean
}) {
  const sections: ReadonlyArray<{ id: string; label: string }> = [
    { id: 'site-traffic-heading', label: 'Site traffic' },
    { id: 'ai-traffic-history-heading', label: 'AI history' },
    ...(gaConnected
      ? [
          { id: 'traffic-by-channel-heading', label: 'Channels' },
          { id: 'landing-pages-heading', label: 'Landing pages' },
        ]
      : []),
  ]
  return (
    <div
      data-testid="activity-period-bar"
      className="report-toolbar -mx-1 mb-5 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-subtle bg-bg/95 px-1 py-2.5 backdrop-blur-sm"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        {periodControl}
        <span className="text-label-13 tabular-nums text-secondary">
          {periodLabel}
          {refreshing && <span className="ml-2 text-muted">Updating…</span>}
        </span>
      </div>
      {!social && <>
      <select aria-label="Jump to" value="" className="setup-input max-w-full sm:hidden" onChange={event => jumpToSection(event.target.value)}>
        <option value="" disabled>Jump to</option>
        {sections.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
      </select>
      <nav aria-label="Activity sections" className="hidden flex-wrap items-center gap-x-3 gap-y-1 sm:flex">
        {sections.map((item) => (
          <button
            key={item.id}
            type="button"
            onClick={() => jumpToSection(item.id)}
            className="cursor-pointer rounded-sm text-label-13 text-secondary transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400"
          >
            {item.label}
          </button>
        ))}
      </nav>
      </>}
    </div>
  )
}

/** "Site traffic": the GA4 figures and sessions per day, or the state that stands in for them. */
function GaOverview({ ga, projectName, settingsOnly = false }: {
  ga: GaActivity
  projectName: string
  settingsOnly?: boolean
}) {
  const { status, traffic, syncing, disconnecting, handleSync, handleDisconnect } = ga
  const [reviewed, setReviewed] = useState<ApiGaStatus | null>(null)
  const disconnectButton = useRef<HTMLButtonElement>(null)
  const connected = status?.connected === true
  const canManage = useAccount().canWrite && !isEmbed() && !isPublicDemo()
  const windowLabel = traffic ? formatWindow(traffic.windowStart, traffic.windowEnd) : null
  const syncedAt = traffic?.lastSyncedAt ?? status?.lastSyncedAt ?? null

  let body: ReactNode
  if (!status && ga.error) {
    body = <Button size="sm" variant="outline" onClick={ga.reloadReports}>Retry connection check</Button>
  } else if (ga.loading && !status) {
    body = <p className="text-copy-14 text-secondary">Loading traffic data…</p>
  } else if (settingsOnly && connected) {
    body = <p className="text-copy-14 text-secondary">This property supplies site traffic, referral and conversion reports for this project.</p>
  } else if (ga.loading && !traffic && connected) {
    body = <p className="text-copy-14 text-secondary">Loading traffic data…</p>
  } else if (!connected) {
    body = !canManage
      ? <p className="text-copy-14 text-secondary">No Google Analytics 4 property connected.</p>
      : <Ga4ConnectForm key={projectName} projectName={projectName} days={ga.days} onConnected={ga.handleConnected} />
  } else if (traffic && ga.overview) {
    body = <SiteTrafficCard overview={ga.overview} refreshing={ga.loading} />
  } else if (traffic) {
    body = (
      <>
        <KpiRow
          label="Site traffic"
          items={[
            { label: 'Total sessions', value: formatCompact(traffic.totalSessions), detail: traffic.totalSessions.toLocaleString() },
            { label: 'Organic sessions', value: formatCompact(traffic.totalOrganicSessions), detail: `${traffic.organicSharePctDisplay} of total` },
            {
              label: 'Total users',
              value: traffic.totalUsers === null ? 'n/a' : formatCompact(traffic.totalUsers),
              detail: traffic.totalUsers === null ? 'Unavailable for this range' : traffic.totalUsers.toLocaleString(),
            },
          ]}
        />
      </>
    )
  } else {
    body = ga.error
      ? <Button size="sm" variant="outline" onClick={ga.reloadReports}>Retry loading traffic</Button>
      : <p className="text-copy-14 text-secondary">No traffic data yet.</p>
  }

  return (
    <section aria-labelledby="site-traffic-heading" className="scroll-mt-32 sm:scroll-mt-24">
      <SectionHeading
        id="site-traffic-heading"
        title={settingsOnly ? 'Google Analytics 4' : 'Site traffic'}
        tooltip={settingsOnly ? undefined : ga.overview
          ? ACTIVITY_COPY.siteTrafficTooltip
          : windowLabel ? `${ACTIVITY_COPY.siteTrafficFallbackTooltip} Data covers ${windowLabel}.` : ACTIVITY_COPY.siteTrafficFallbackTooltip}
        meta={connected ? (
          <span className="inline-flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            <span aria-hidden="true" className="inline-block size-2 rounded-full bg-positive-500" />
            GA4 property <span className="text-strong">{status.propertyId}</span>
            {status.authMethod && <span>· {status.authMethod === 'oauth' ? 'Google OAuth' : 'Service account'}</span>}
            {status.clientEmail && <span className="text-secondary">· {status.clientEmail}</span>}
            <span className="text-muted">· {syncedAt ? `Last synced ${relativeTime(syncedAt)}` : 'Never synced'}</span>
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
              className="text-negative-400 hover:text-negative"
              disabled={disconnecting || syncing || ga.loading}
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
                This deletes the saved GA4 reports for {projectName} and removes any project service account.
                Any shared GA4 sign-in for this domain will also be removed. Other projects that depend on this sign-in will lose their saved GA4 reports.
                Your data in Google Analytics stays intact.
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

/** The GA4 sections under the overview. Each section's figures stay in view; its charts and tables open in place. */
function GaDetails({ ga, projectName, activeWindow, onOpenSocial }: { onOpenSocial?: () => void; ga: GaActivity; projectName: string; activeWindow: GaOverviewWindow | 'all' }) {
  const { traffic, aiDaily, sessionHistory } = ga
  const [pageSort, setPageSort] = useState<{ key: PageSortKey; dir: SortDir }>({ key: 'sessions', dir: 'desc' })
  const [aiLandingSort, setAiLandingSort] = useState<{ key: AiLandingPageSortKey; dir: SortDir }>({ key: 'sessions', dir: 'desc' })
  const [landingTab, setLandingTab] = useState<LandingPagesTab>('all')
  const [channelFilter, setChannelFilter] = useState<LandingChannelFilter>(null)
  const [expandedPage, setExpandedPage] = useState<string | null>(null)

  const filteredPages = useMemo(() => {
    const pages = traffic?.topPages ?? []
    if (channelFilter === 'organic') return pages.filter(page => page.organicSessions > 0)
    if (channelFilter === 'direct') return pages.filter(page => page.directSessions > 0)
    return pages
  }, [traffic?.topPages, channelFilter])

  const sortedPages = useMemo(() => {
    const { key, dir } = pageSort
    return [...filteredPages].sort((a, b) => {
      const av = a[key]
      const bv = b[key]
      const order = typeof av === 'string' && typeof bv === 'string' ? av.localeCompare(bv) : Number(av) - Number(bv)
      return dir === 'asc' ? order : -order
    })
  }, [filteredPages, pageSort])

  const topPagesTable = useClientTable({
    rows: sortedPages,
    getSearchText: (page) => urlSearchText(page.landingPage),
    pageSize: TOP_PAGE_SIZE,
  })

  const sortedAiLandingPages = useMemo(() => {
    if (!traffic?.aiReferralLandingPages) return []
    const { key, dir } = aiLandingSort
    return [...traffic.aiReferralLandingPages].sort((a, b) => {
      const av = a[key]
      const bv = b[key]
      const order = typeof av === 'string' && typeof bv === 'string' ? av.localeCompare(bv) : Number(av) - Number(bv)
      return dir === 'asc' ? order : -order
    })
  }, [traffic?.aiReferralLandingPages, aiLandingSort])

  const aiLandingTable = useClientTable({
    rows: sortedAiLandingPages,
    getSearchText: aiLandingPageSearchText,
    pageSize: AI_LANDING_PAGE_SIZE,
  })

  // The total-sessions reference line beside the AI stack. Kept above the
  // early returns so the hook order stays stable while connection state changes.
  const sessionBaseline = useMemo(
    () => sessionHistory.map((entry) => ({ date: entry.date, value: entry.sessions })),
    [sessionHistory],
  )

  function sortPages(key: PageSortKey) {
    topPagesTable.setPage(1)
    setPageSort((current) => (current.key === key ? { key, dir: current.dir === 'desc' ? 'asc' : 'desc' } : { key, dir: 'desc' }))
  }

  function sortAiLanding(key: AiLandingPageSortKey) {
    aiLandingTable.setPage(1)
    setAiLandingSort((current) => (current.key === key ? { key, dir: current.dir === 'desc' ? 'asc' : 'desc' } : { key, dir: 'desc' }))
  }

  function openChannelPages(channel: 'organic' | 'direct' | 'ai' | 'social' | 'other') {
    if (channel === 'social') {
      onOpenSocial?.()
      return
    }
    if (channel === 'ai') {
      setChannelFilter(null)
      setLandingTab('ai')
      jumpToSection('landing-pages-heading')
      return
    }
    if (channel === 'organic') {
      setChannelFilter('organic')
      setPageSort({ key: 'organicSessions', dir: 'desc' })
      topPagesTable.setPage(1)
      setLandingTab('all')
      jumpToSection('landing-pages-heading')
      return
    }
    if (channel === 'direct') {
      setChannelFilter('direct')
      setPageSort({ key: 'directSessions', dir: 'desc' })
      topPagesTable.setPage(1)
      setLandingTab('all')
      jumpToSection('landing-pages-heading')
      return
    }
    setChannelFilter(null)
    setPageSort({ key: 'sessions', dir: 'desc' })
    topPagesTable.setPage(1)
    setLandingTab('all')
    jumpToSection('landing-pages-heading')
  }

  if (!ga.status?.connected) return null

  const windowLabel = traffic ? formatWindow(traffic.windowStart, traffic.windowEnd) : null
  const breakdown = traffic?.channelBreakdown
  const paidAiSessions = traffic?.paidAiSessionsBySession ?? 0
  // Optional only for an API older than the grouping: a degraded table, not a crash.
  const aiEngines = traffic?.aiEngines ?? []
  // A row is one landing page under one source, so the count is of rows, not pages.
  const aiLandingRowCount = aiLandingTable.totalRows > 0
    ? `${aiLandingTable.totalRows.toLocaleString()} ${
      aiLandingTable.hasQuery
        ? (aiLandingTable.totalRows === 1 ? 'match' : 'matches')
        : (aiLandingTable.totalRows === 1 ? 'row' : 'rows')
    }`
    : aiLandingTable.hasQuery && (traffic?.aiReferralLandingPages.length ?? 0) > 0
      ? '0 matches'
      : null

  const overviewWindow: GaOverviewWindow = isGaOverviewWindow(activeWindow) ? activeWindow : '30d'
  const refreshingClass = ga.loading && traffic ? 'opacity-60 transition-opacity' : undefined

  const aiLandingTableView = traffic && traffic.aiReferralLandingPages.length > 0 ? (
    <>
      <DataTableSearch
        value={aiLandingTable.query}
        onChange={aiLandingTable.setQuery}
        label="Filter landing page URLs or query parameters"
        placeholder="Filter URL or query parameters"
        className="mb-4 max-w-md"
      />
      {aiLandingTable.totalRows > 0 ? (
        <>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-label-14">
              <thead>
                <tr className="border-b border-default">
                  <SortHeader label="Landing page" sortKey="landingPage" current={aiLandingSort.key} dir={aiLandingSort.dir} onSort={sortAiLanding} align="left" />
                  <SortHeader label="Source" sortKey="source" current={aiLandingSort.key} dir={aiLandingSort.dir} onSort={sortAiLanding} align="left" />
                  <PlainHeader label="Attribution" align="left" />
                  <SortHeader label="Sessions" sortKey="sessions" current={aiLandingSort.key} dir={aiLandingSort.dir} onSort={sortAiLanding} align="right" />
                </tr>
              </thead>
              <tbody>
                {aiLandingTable.rows.map((row) => (
                  <AiReferralLandingPageRow
                    key={`${row.landingPage}:${row.source}:${row.medium}:${row.sourceDimension}`}
                    row={row}
                  />
                ))}
              </tbody>
            </table>
          </div>
          <DataTablePagination
            page={aiLandingTable.page}
            pageSize={aiLandingTable.pageSize}
            visibleRows={aiLandingTable.rows.length}
            totalRows={aiLandingTable.totalRows}
            onPageChange={aiLandingTable.setPage}
            itemLabel={aiLandingTable.hasQuery ? 'matches' : 'rows'}
          />
        </>
      ) : (
        <div className="flex flex-wrap items-center gap-3 py-4">
          <p className="text-copy-14 text-secondary">No landing pages match this filter</p>
          <Button variant="outline" size="sm" onClick={() => aiLandingTable.setQuery('')}>Clear filter</Button>
        </div>
      )}
    </>
  ) : (
    <p className="text-copy-14 text-secondary">{ACTIVITY_COPY.noAiLandingPages}</p>
  )

  return (
    <div className={refreshingClass} aria-busy={ga.loading && Boolean(traffic)}>
      {traffic && breakdown && (
        <>
          <div className="page-section-divider" />

          <section aria-labelledby="traffic-by-channel-heading" className="scroll-mt-32 sm:scroll-mt-24">
            <SectionHeading
              id="traffic-by-channel-heading"
              title="Traffic by channel"
              tooltip={ACTIVITY_COPY.channelTooltip}
              meta={windowLabel}
            />
            <KpiRow
              label="Sessions by channel"
              items={[
                {
                  label: 'Organic search',
                  value: breakdown.organic.sharePctDisplay,
                  detail: `${breakdown.organic.sessions.toLocaleString()} sessions`,
                  tooltip: ACTIVITY_COPY.organicTooltip,
                  onAction: () => openChannelPages('organic'),
                  active: landingTab === 'all' && channelFilter === 'organic',
                  actionHint: 'Show landing pages with Google organic search sessions',
                },
                {
                  label: 'Social',
                  value: breakdown.social.sharePctDisplay,
                  detail: `${breakdown.social.sessions.toLocaleString()} sessions`,
                  tooltip: ACTIVITY_COPY.socialTooltip,
                  onAction: () => openChannelPages('social'),
                  actionHint: 'Jump to Social platforms breakdown',
                },
                {
                  label: 'Direct',
                  value: breakdown.direct.sharePctDisplay,
                  detail: `${breakdown.direct.sessions.toLocaleString()} sessions`,
                  tooltip: ACTIVITY_COPY.directTooltip,
                  onAction: () => openChannelPages('direct'),
                  active: landingTab === 'all' && channelFilter === 'direct',
                  actionHint: 'Show landing pages with direct sessions',
                },
                {
                  label: 'AI (at least)',
                  value: breakdown.ai.sharePctDisplay,
                  detail: paidAiSessions > 0
                    ? `${breakdown.ai.sessions.toLocaleString()} sessions · ${paidAiSessions.toLocaleString()} paid`
                    : `${breakdown.ai.sessions.toLocaleString()} sessions`,
                  tooltip: ACTIVITY_COPY.aiTooltip,
                  onAction: () => openChannelPages('ai'),
                  active: landingTab === 'ai',
                  actionHint: 'Show landing pages AI visitors arrived on',
                },
                {
                  label: 'Other channels',
                  value: breakdown.other.sharePctDisplay,
                  detail: `${breakdown.other.sessions.toLocaleString()} sessions`,
                  tooltip: ACTIVITY_COPY.otherTooltip,
                  onAction: () => openChannelPages('other'),
                  actionHint: 'Show all landing pages',
                },
              ]}
            />

            <DisclosureRows>
              <DisclosureRow
                label={ACTIVITY_COPY.aiChartLabel}
                meta={aiDaily.days.length > 0 ? countOf(aiDaily.totalSessions, 'session') : ACTIVITY_COPY.noneInPeriod}
              >
                {aiDaily.days.length > 0 ? (
                  <StackedSeriesChart
                    input={aiDaily.byEngine}
                    baseline={sessionBaseline}
                    baselineLabel="Total sessions"
                    label={ACTIVITY_COPY.aiChartLabel}
                  />
                ) : (
                  <p className="text-copy-14 text-secondary">{ACTIVITY_COPY.noAiReferrals}</p>
                )}
              </DisclosureRow>

              <DisclosureRow
                label="Where AI visitors came from"
                meta={aiEngines.length > 0
                  ? `${countOf(aiEngines.filter((group) => group.engine !== null).length, 'engine')} · ${countOf(traffic.aiReferrals.length, 'source')}`
                  : ACTIVITY_COPY.noneInPeriod}
              >
                {aiEngines.length > 0 ? (
                  // The help sits beside the table, never in the row: a button
                  // inside a summary toggles it and joins its accessible name.
                  <div className="flex items-start gap-3">
                    <div className="min-w-0 flex-1">
                      <GroupedReferralTable
                        groups={aiEngines}
                        groupLabel="Engine"
                        caption="AI referral sessions by engine"
                        childColumns={AI_SOURCE_COLUMNS}
                        childRowKey={(row) => `${row.source}:${row.medium}:${row.sourceDimension}:${row.trafficClass}`}
                        renderChildCells={(row) => <AiSourceCells row={row} />}
                        pinLast={isUnattributedAiGroup}
                      />
                    </div>
                    <InfoTooltip text={ACTIVITY_COPY.aiEnginesTooltip} />
                  </div>
                ) : (
                  <p className="text-copy-14 text-secondary">{ACTIVITY_COPY.noAiReferrals}</p>
                )}
              </DisclosureRow>

              <DisclosureRow label="Pages AI visitors landed on" meta={aiLandingRowCount ?? ACTIVITY_COPY.noneInPeriod}>
                {aiLandingTableView}
              </DisclosureRow>
            </DisclosureRows>
          </section>

          <div className="page-section-divider" />

          <section aria-labelledby="landing-pages-heading" className="scroll-mt-32 sm:scroll-mt-24">
            <SectionHeading
              id="landing-pages-heading"
              title="Landing pages"
              tooltip="Where site sessions, AI visitors, Google organic search clicks, and AI crawlers landed in the selected period. Expand any page under All traffic to inspect which channels and sources drove it."
              meta={windowLabel}
            />

            <div role="tablist" aria-label="Landing page views" className="mb-4 flex min-w-0 flex-wrap gap-x-5 border-b border-subtle">
              {(
                [
                  { id: 'all', label: 'All traffic', count: traffic.topPages.length },
                  { id: 'ai', label: 'AI visitors', count: traffic.aiReferralLandingPages.length },
                  { id: 'search', label: 'Google organic search', count: null },
                  { id: 'crawlers', label: 'AI crawlers', count: null },
                ] as const
              ).map((tab) => {
                const selected = landingTab === tab.id
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    id={`landing-tab-${tab.id}`}
                    aria-selected={selected}
                    aria-controls={`landing-panel-${tab.id}`}
                    onClick={() => setLandingTab(tab.id)}
                    className={`min-h-11 shrink-0 cursor-pointer border-b-2 whitespace-nowrap text-button-14 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mono-400 ${
                      selected ? 'border-strong text-primary' : 'border-transparent text-secondary hover:text-primary'
                    }`}
                  >
                    {tab.label}
                    {tab.count !== null && (
                      <span className="ml-1.5 text-label-12 tabular-nums text-muted">{tab.count.toLocaleString()}</span>
                    )}
                  </button>
                )
              })}
            </div>

            {landingTab === 'all' && (
              <div role="tabpanel" id="landing-panel-all" aria-labelledby="landing-tab-all">
                <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
                  <DataTableSearch
                    value={topPagesTable.query}
                    onChange={topPagesTable.setQuery}
                    label="Filter landing page URLs"
                    placeholder="Filter landing pages"
                    className="min-w-48 flex-1 max-w-md"
                  />
                  {channelFilter && (
                    <div className="flex items-center gap-2 text-label-13 text-secondary">
                      <span>Filtered to <strong className="text-primary">{channelFilter === 'organic' ? 'Organic search' : 'Direct'}</strong></span>
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => {
                          setChannelFilter(null)
                          setPageSort({ key: 'sessions', dir: 'desc' })
                          topPagesTable.setPage(1)
                        }}
                      >
                        <X aria-hidden="true" className="mr-1 size-3.5" />
                        Clear channel
                      </Button>
                    </div>
                  )}
                </div>

                {traffic.topPages.length === 0 ? (
                  <p className="py-4 text-copy-14 text-secondary">No landing pages recorded in this period.</p>
                ) : topPagesTable.totalRows === 0 ? (
                  <div className="flex flex-wrap items-center gap-3 py-4">
                    <p className="text-copy-14 text-secondary">No landing pages match this filter</p>
                    {topPagesTable.hasQuery && (
                      <Button variant="outline" size="sm" onClick={() => topPagesTable.setQuery('')}>Clear filter</Button>
                    )}
                    {channelFilter && (
                      <Button variant="outline" size="sm" onClick={() => setChannelFilter(null)}>Clear channel</Button>
                    )}
                  </div>
                ) : (
                  <>
                    <div className="overflow-x-auto">
                      <table className="w-full min-w-[40rem] text-label-14" aria-label="All traffic landing pages">
                        <thead>
                          <tr className="border-b border-default">
                            <SortHeader label="Landing page" sortKey="landingPage" current={pageSort.key} dir={pageSort.dir} onSort={sortPages} align="left" />
                            <SortHeader label="Sessions" sortKey="sessions" current={pageSort.key} dir={pageSort.dir} onSort={sortPages} align="right" />
                            <SortHeader label="Organic" sortKey="organicSessions" current={pageSort.key} dir={pageSort.dir} onSort={sortPages} align="right" />
                            <SortHeader label="Direct" sortKey="directSessions" current={pageSort.key} dir={pageSort.dir} onSort={sortPages} align="right" />
                            <PlainHeader label="Organic share" align="right" />
                          </tr>
                        </thead>
                        <tbody>
                          {topPagesTable.rows.map((page) => (
                            <LandingPageRow
                              key={page.landingPage}
                              page={page}
                              projectName={projectName}
                              startDate={traffic.windowStart}
                              endDate={traffic.windowEnd}
                              expanded={expandedPage === page.landingPage}
                              onToggle={() => setExpandedPage(current => current === page.landingPage ? null : page.landingPage)}
                            />
                          ))}
                        </tbody>
                      </table>
                    </div>
                    <DataTablePagination
                      page={topPagesTable.page}
                      pageSize={topPagesTable.pageSize}
                      visibleRows={topPagesTable.rows.length}
                      totalRows={topPagesTable.totalRows}
                      onPageChange={topPagesTable.setPage}
                      itemLabel={topPagesTable.hasQuery ? 'matches' : 'pages'}
                    />
                  </>
                )}
              </div>
            )}

            {landingTab === 'ai' && (
              <div role="tabpanel" id="landing-panel-ai" aria-labelledby="landing-tab-ai">
                {aiLandingTableView}
              </div>
            )}

            {landingTab === 'search' && (
              <div role="tabpanel" id="landing-panel-search" aria-labelledby="landing-tab-search">
                <GoogleOrganicSearchPagesPanel projectName={projectName} syncedWindow={overviewWindow} embedded />
              </div>
            )}

            {landingTab === 'crawlers' && (
              <div role="tabpanel" id="landing-panel-crawlers" aria-labelledby="landing-tab-crawlers">
                <AiCrawlerLandingPagesPanel projectName={projectName} window={overviewWindow} />
              </div>
            )}
          </section>


        </>
      )}
    </div>
  )
}

/** "1 engine", "8 engines": a row's count with its noun. */
function countOf(count: number, noun: string): string {
  return `${count.toLocaleString()} ${count === 1 ? noun : `${noun}s`}`
}

type SearchLandingSortKey = 'landingPage' | 'clicks' | 'impressions' | 'ctr' | 'position' | 'activeUsers'

const SEARCH_LANDING_PAGE_SIZE = 25
/** How a ratio with no impressions reads: undefined, never 0. */
const SEARCH_LANDING_NOT_AVAILABLE = 'n/a'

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
  /** The window's Total has 0 clicks and 0 impressions, whether or not pages are listed. */
  noSearchTraffic: 'No landing pages had Google organic search traffic in this window.',
  noSearchTrafficAction: 'If this property should have some, check its Search Console link in GA4 (Admin, Product links, Search Console links).',
  /** Search Console's own data confirms the site had no Google search traffic either. */
  noSearchTrafficConfirmed: 'Search Console also recorded no impressions for these days.',
  notLinkedBadge: 'Search Console not linked',
  /** GA4 has 0 clicks and 0 impressions while Canonry's Search Console data has impressions for the same days. */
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
  /** The filter and sorts see only the rows loaded, the top ones by clicks. */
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
 * the last GA sync stored it. Every figure is the API's: the Total row is GA4's
 * own Total, pinned above the rows and untouched by the filter, because a
 * filtered subset's Total cannot be rebuilt from its rows.
 */
export function GoogleOrganicSearchPagesPanel({
  projectName,
  syncedWindow,
  embedded = false,
}: {
  projectName: string
  /** When provided, follows the Activity page's sticky period bar (mapping 30d to GA4's 28d report). */
  syncedWindow?: GaOverviewWindow
  /** True when rendered inside the unified Landing pages tab panel. */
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
      // Rows with no reading stay last in either direction.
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
  // GA4 reports no search data while Canonry's own Search Console data has impressions.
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
          {/* The tooltip is the heading's SIBLING: the section and the table
              take their accessible name from this heading. */}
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
                  {formatDate(data.windowStart)} to {formatDate(data.windowEnd)}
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
              {/* A failed or refused refresh keeps the last good snapshot;
                  say so, or the old numbers read as current. */}
              {data.status !== 'ready' && total && data.syncedAt && (
                <span className="text-label-14 text-secondary">
                  {SEARCH_LANDING_COPY.previousSnapshot} {relativeTime(data.syncedAt)}.
                </span>
              )}
              {/* Same fix as the no-snapshot card and the CLI give. */}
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
                        <td className="max-w-[400px] truncate py-1.5 text-neutral" title={gaSearchLandingPageLabel(row.landingPage)}>{gaSearchLandingPageLabel(row.landingPage)}</td>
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

              {/* GA4's Total, not the row count: pages with active users
                  and no clicks or impressions are still listed. */}
              {/* The not-linked badge above already explains a zero Total. */}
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
                <div className="mt-3 flex flex-wrap items-center gap-3">
                  <p className="text-copy-14 text-secondary">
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
                <p className="mt-2 text-copy-13 text-muted">Synced {relativeTime(data.syncedAt)}</p>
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

type Ga4ConnectProps = {
  projectName: string
  days: number
  onConnected: GaActivity['handleConnected']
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

function GoogleAnalyticsSetup({ projectName, days, onConnected, onCancel }: Ga4ConnectProps & { onCancel: () => void }) {
  const [stage, setStage] = useState<'checking' | 'missing' | 'ready' | 'authorizing' | 'granted' | 'failed'>('checking')
  const [properties, setProperties] = useState<GA4PropertySummaryDto[] | null>(null)
  const [propertyId, setPropertyId] = useState('')
  const [listing, setListing] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const queryClient = useQueryClient()
  const revision = useRef(0)

  const checkGrant = useCallback(async () => {
    const request = ++revision.current
    setStage('checking')
    setError(null)
    setProperties(null)
    setPropertyId('')
    try {
      const connections = await fetchGoogleConnections(projectName)
      if (revision.current !== request) return
      const grant = connections.find(item => item.connectionType === 'ga4')
      setStage(grant ? 'granted' : 'ready')
    } catch (cause) {
      if (revision.current !== request) return
      setError(describeError(cause))
      setStage('failed')
    }
  }, [projectName])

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
      setError(describeError(cause))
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
      setError(describeError(cause))
    } finally {
      setListing(false)
    }
  }

  async function connect() {
    const id = propertyId.trim()
    if (!/^\d+$/.test(id) || stage !== 'granted' || saving || listing) return
    setSaving(true)
    setError(null)
    try {
      await connectGa(projectName, { propertyId: id })
      await onConnected(id, 'oauth')
    } catch (cause) {
      if (extractApiErrorInfo(cause).details?.reason === 'google-oauth-not-configured') {
        setStage('missing')
        return
      }
      setError(describeError(cause))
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
        <p className="max-w-prose text-copy-14 text-secondary">Projects on this domain share Google access and the selected GA4 property. Changing the property clears their saved GA4 reports unless they use a service account.</p>
        <div className="flex flex-wrap gap-2">
          {stage === 'granted' && <Button size="sm" variant="outline" disabled={busy} onClick={asyncHandler(listProperties)}>
            {listing ? 'Loading properties…' : 'List properties'}
          </Button>}
          <Button size="sm" variant="outline" disabled={busy} onClick={asyncHandler(authorize)}>
            {stage === 'granted' ? 'Reconnect Google account' : 'Sign in with Google'}
          </Button>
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

function Ga4ServiceAccountForm({ projectName, days, onConnected, onGoogle }: Ga4ConnectProps & { onGoogle?: () => void }) {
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
      await connectGa(projectName, { propertyId: propertyId.trim(), keyJson })
      await onConnected(propertyId.trim(), 'service-account')
    } catch (err) {
      setError(describeError(err))
    } finally {
      setConnecting(false)
    }
  }

  return (
    <div>
      {onGoogle && <Button type="button" size="sm" className="mb-4" disabled={connecting} onClick={onGoogle}>Connect with Google</Button>}
      <p className="mb-4 text-copy-14 text-secondary">Use a service account key to verify this property and sync {days} days.</p>

      {error && (
        <div role="alert" className="mb-4 px-4 py-2 rounded-md bg-negative-900/20 border border-negative-800/60 text-label-14 text-negative">
          {error}
        </div>
      )}

      {/* Step 1 — Property ID */}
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

      {/* Step 2 — Service account key file */}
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

      {/* Connect button */}
      <Button
        variant="default"
        size="sm"
        disabled={connecting || !/^\d+$/.test(propertyId.trim()) || !keyJson}
        onClick={asyncHandler(handleConnect)}
      >
        {connecting ? 'Connecting & syncing…' : 'Connect GA4'}
      </Button>
    </div>
  )
}

function LandingPageRow({
  page,
  projectName,
  startDate,
  endDate,
  expanded,
  onToggle,
}: {
  page: ApiGaTrafficPage
  projectName: string
  startDate: string | null
  endDate: string | null
  expanded: boolean
  onToggle: () => void
}) {
  const detailsId = useId()
  return (
    <Fragment>
      <tr className={`border-t border-subtle ${expanded ? 'bg-surface-subtle' : 'hover:bg-surface-hover/50'}`}>
        <td className="max-w-[420px] py-1.5 pr-3 text-strong">
          <button
            type="button"
            aria-expanded={expanded}
            aria-controls={detailsId}
            onClick={onToggle}
            className="flex w-full cursor-pointer items-center gap-1.5 rounded-sm text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mono-400"
          >
            {expanded
              ? <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-muted" />
              : <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted" />}
            <MiddleTruncatedText value={page.landingPage} className="min-w-0 truncate" />
          </button>
        </td>
        <td className="py-1.5 pl-4 text-right text-primary tabular-nums">{page.sessions.toLocaleString()}</td>
        <td className="py-1.5 pl-4 text-right text-secondary tabular-nums">{page.organicSessions.toLocaleString()}</td>
        <td className="py-1.5 pl-4 text-right text-secondary tabular-nums">{page.directSessions.toLocaleString()}</td>
        <td className="py-1.5 pl-4 text-right text-secondary tabular-nums">{formatPercent(page.organicShare)}</td>
      </tr>
      {expanded && (
        <tr id={detailsId} className="border-t border-subtle bg-surface-subtle">
          <td colSpan={5} className="px-4 py-3">
            <LandingPageSourcesPanel
              projectName={projectName}
              landingPage={page.landingPage}
              startDate={startDate}
              endDate={endDate}
            />
          </td>
        </tr>
      )}
    </Fragment>
  )
}

/** On-demand channel, source, and medium breakdown for one landing page from `/ga/acquisition`. */
function LandingPageSourcesPanel({
  projectName,
  landingPage,
  startDate,
  endDate,
}: {
  projectName: string
  landingPage: string
  startDate: string | null
  endDate: string | null
}) {
  const query = useQuery({
    ...getApiV1ProjectsByNameGaAcquisitionOptions({
      client: heyClient,
      path: { name: projectName },
      query: {
        groupBy: 'channelGroup,source,medium',
        landingPage,
        ...(startDate && endDate ? { startDate, endDate } : { window: '30d' }),
        limit: 20,
      },
    }),
    staleTime: TRAFFIC_STALE_MS,
    placeholderData: keepPreviousData,
  })

  if (query.isPending) {
    return <p className="text-copy-13 text-secondary">Loading traffic sources for {landingPage}…</p>
  }
  if (query.isError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 text-copy-13 text-negative">
        <span>Could not load source breakdown for this page.</span>
        <Button variant="outline" size="sm" onClick={() => { void query.refetch() }}>Retry</Button>
      </div>
    )
  }
  const data = query.data
  if (!data || data.status === 'never-synced') {
    return (
      <p className="text-copy-13 text-secondary">
        Channel, source, and medium attribution is not synced yet. Sync GA4 to inspect where sessions for this page came from.
      </p>
    )
  }
  if (data.rows.length === 0) {
    return (
      <p className="text-copy-13 text-secondary">
        No source attribution rows stored for this page in the selected window.
      </p>
    )
  }

  return (
    <div className={query.isPlaceholderData ? 'opacity-60 transition-opacity' : undefined} aria-busy={query.isPlaceholderData}>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <p className="text-label-12-strong text-secondary">Where sessions for this page came from</p>
        <p className="text-label-12 tabular-nums text-muted">
          {data.totalSessions.toLocaleString()} attributed {data.totalSessions === 1 ? 'session' : 'sessions'}
          {data.totalRows > data.rows.length ? ` · top ${data.rows.length} of ${data.totalRows} sources` : ''}
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[30rem] text-label-13" aria-label={`Traffic sources for ${landingPage}`}>
          <thead>
            <tr className="border-b border-default text-label-12-strong text-muted">
              <th scope="col" className="py-1.5 pr-3 text-left">Channel</th>
              <th scope="col" className="py-1.5 pr-3 text-left">Source</th>
              <th scope="col" className="py-1.5 pr-3 text-left">Medium</th>
              <th scope="col" className="py-1.5 pl-4 text-right">Sessions</th>
            </tr>
          </thead>
          <tbody>
            {data.rows.map((row, index) => (
              <tr key={`${row.channelGroup ?? ''}:${row.source ?? ''}:${row.medium ?? ''}:${index}`} className="border-t border-subtle">
                <td className="py-1.5 pr-3 text-primary">{row.channelGroup ?? '(not set)'}</td>
                <td className="max-w-[220px] truncate py-1.5 pr-3 text-secondary" title={row.source}>{row.source ?? '(not set)'}</td>
                <td className="max-w-[160px] truncate py-1.5 pr-3 text-secondary" title={row.medium}>{row.medium ?? '(not set)'}</td>
                <td className="py-1.5 pl-4 text-right tabular-nums text-primary">{row.sessions.toLocaleString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

/** Server-observed AI crawler paths and AI referral landing paths from `/traffic/analytics`. */
function AiCrawlerLandingPagesPanel({
  projectName,
  window,
}: {
  projectName: string
  window: GaOverviewWindow
}) {
  const period = GA_OVERVIEW_WINDOW_DAYS[window]
  const query = useQuery({
    ...getApiV1ProjectsByNameTrafficAnalyticsOptions({
      client: heyClient,
      path: { name: projectName },
      query: { period },
    }),
    staleTime: TRAFFIC_STALE_MS,
    placeholderData: keepPreviousData,
  })

  if (query.isPending) {
    return <p className="py-4 text-copy-14 text-secondary">Loading AI crawler pages…</p>
  }
  if (query.isError) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-negative-800/60 bg-negative-900/20 px-4 py-2 text-label-14 text-negative">
        <span>Could not load AI crawler activity.</span>
        <Button variant="outline" size="sm" onClick={() => { void query.refetch() }}>Retry</Button>
      </div>
    )
  }
  const activity = query.data?.activity ?? null
  if (!activity) {
    return (
      <p className="py-4 text-copy-14 text-secondary">
        No server-side traffic source connected yet. Connect a traffic source to see which pages AI crawlers fetch.
      </p>
    )
  }
  const crawled = activity.topCrawledPaths
  const referrals = activity.topReferralLandingPaths
  if (crawled.length === 0 && referrals.length === 0) {
    return (
      <p className="py-4 text-copy-14 text-secondary">
        No AI crawler hits or server-observed AI referral landings recorded in the last {period} days.
      </p>
    )
  }

  return (
    <div className={`space-y-6 ${query.isPlaceholderData ? 'opacity-60 transition-opacity' : ''}`} aria-busy={query.isPlaceholderData}>
      {crawled.length > 0 && (
        <div>
          <div className="mb-2 flex items-center gap-1.5">
            <h3 className="text-heading-14 text-primary">Most crawled pages by AI bots</h3>
            <InfoTooltip text="Top paths fetched by AI crawlers from your server traffic logs in this period. Verified hits match published operator IP ranges; unverified hits identify as an AI crawler without IP confirmation." />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[36rem] text-label-14" aria-label="Most crawled pages by AI bots">
              <thead>
                <tr className="border-b border-default">
                  <PlainHeader label="Path" align="left" />
                  <PlainHeader label="Verified hits" align="right" />
                  <PlainHeader label="Unverified hits" align="right" />
                  <PlainHeader label="Operators" align="right" />
                </tr>
              </thead>
              <tbody>
                {crawled.map((row) => (
                  <tr key={row.path} className="border-t border-subtle">
                    <td className="max-w-[420px] py-1.5 pr-3 text-strong">
                      <MiddleTruncatedText value={row.path} className="whitespace-nowrap" />
                    </td>
                    <td className="py-1.5 pl-4 text-right tabular-nums text-primary">{row.verifiedHits.toLocaleString()}</td>
                    <td className="py-1.5 pl-4 text-right tabular-nums text-secondary">{row.unverifiedHits.toLocaleString()}</td>
                    <td className="py-1.5 pl-4 text-right tabular-nums text-secondary">{row.distinctOperators.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {referrals.length > 0 && (
        <div>
          <div className="mb-2 flex items-center gap-1.5">
            <h3 className="text-heading-14 text-primary">Server-observed AI referral landings</h3>
            <InfoTooltip text="Top landing paths where visitors arrived from AI products according to your server logs, independent of GA4 tags." />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[30rem] text-label-14" aria-label="Server-observed AI referral landings">
              <thead>
                <tr className="border-b border-default">
                  <PlainHeader label="Path" align="left" />
                  <PlainHeader label="Arrivals" align="right" />
                  <PlainHeader label="AI products" align="right" />
                </tr>
              </thead>
              <tbody>
                {referrals.map((row) => (
                  <tr key={row.path} className="border-t border-subtle">
                    <td className="max-w-[420px] py-1.5 pr-3 text-strong">
                      <MiddleTruncatedText value={row.path} className="whitespace-nowrap" />
                    </td>
                    <td className="py-1.5 pl-4 text-right tabular-nums text-primary">{row.arrivals.toLocaleString()}</td>
                    <td className="py-1.5 pl-4 text-right tabular-nums text-secondary">{row.distinctProducts.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  )
}

function AiReferralLandingPageRow({ row }: { row: ApiGaTrafficAiLandingPage }) {
  return (
    <tr className="border-t border-subtle">
      <td className="max-w-[400px] py-1.5 pr-3 text-strong">
        <MiddleTruncatedText value={row.landingPage} className="whitespace-nowrap" />
      </td>
      <td className="max-w-[220px] truncate py-1.5 pr-3 text-secondary" title={row.source}>{row.source}</td>
      <td className="py-1.5 pr-3 text-secondary" title={DIMENSION_TOOLTIPS[row.sourceDimension] ?? ''}>
        {DIMENSION_LABELS[row.sourceDimension] ?? row.sourceDimension}
      </td>
      <td className="py-1.5 pl-4 text-right text-primary tabular-nums">{row.sessions.toLocaleString()}</td>
    </tr>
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
      <GaOverview ga={ga} projectName={projectName} settingsOnly />
    </div>
  )
}
