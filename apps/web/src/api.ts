import { postApiV1ProjectsByNameSchedulePreview } from '@canonry/canonry-api-client'
import type { ChatGptModelListDto, ChatGptStatusDto, ProjectPatchRequest } from '@canonry/canonry-contracts'
import type { SchedulePreviewRequest, SchedulePreviewDto } from '@canonry/canonry-contracts'
import type { GscReportDto, GscReportParams, GscSiteDto } from '@canonry/canonry-contracts'
import type { AgentConversation, AgentConversationList, AgentConversationDelete, ProviderCatalogEntryDto, ProviderConnectionSettingsDto, ProviderConnectionTestResultDto, ProviderConnectionsUnavailableDto, ProviderSettingsUpdateRequest, ProviderReloadResponseDto } from '@canonry/canonry-contracts'
import { getApiV1ProjectsByNameAgentConversations, getApiV1ProjectsByNameAgentConversationsById, postApiV1ProjectsByNameAgentConversations, postApiV1ProjectsByNameAgentConversationsByIdResume, deleteApiV1ProjectsByNameAgentConversationsById } from '@canonry/canonry-api-client'
import { isLoopbackHostname, mcpHealthSchema, DEFAULT_VIEWER_RESEARCH_DAILY_RUN_LIMIT, INTEGRATION_SCHEDULES_HEADER, KNOWN_SCHEDULE_KINDS, RunKinds, SCHEDULE_KINDS_HEADER, isRetryableHttpError } from '@canonry/canonry-contracts'
import { extractApiErrorInfo } from './lib/extract-error-message.js'
import type { InstalledBuild } from './lib/installed-update.js'
import type { ProjectOverviewSummaryDto } from '@canonry/canonry-contracts'
import { recordUiApiResult, trackUiAction } from './lib/ui-telemetry.js'
import type { GA4StatusDto, GA4SyncResponseDto, GA4PropertiesDto, GaConnectResponse } from '@canonry/canonry-contracts'
import type { BingSettingsSummaryDto, GoogleSettingsSummaryDto, ApiKeyDto, CalendarRecurrence, SchedulableRunKind, EmbedClientConfig, ErrorCode, GroundingSource, ProjectOverviewDto, ScheduleDto, NotificationDto, GscCoverageSummaryDto, GscCoverageSnapshotDto, GscPerformanceDailyDto, IndexingRequestResultDto, MetricsWindow, BrandMetricsDto, GA4AiReferralDailyDto, GA4AiReferralHistoryEntry, GA4ChannelBreakdownDto, GA4ChannelBucketDto, GA4SessionHistoryEntry, GA4SocialReferralHistoryEntry, GaTrafficResponse, InsightDto, ResultsExportFormat, CitationVisibilityResponse, BacklinkSource, BacklinkSummaryDto, BacklinkDomainDto, BacklinkListResponse, BacklinksInstallStatusDto, BacklinksInstallResultDto, CcAvailableRelease, CcCachedRelease, CcReleaseSyncDto, TrafficSourceDto, TrafficSourceDetailDto, TrafficSourceListResponse, TrafficStatusResponse, TrafficEventsResponse, TrafficConnectCloudRunRequest, TrafficConnectWordpressRequest, TrafficConnectVercelRequest, TrafficSyncResponse, TrafficBackfillResponse, DiscoveryRunRequest, DiscoverySessionDto, DiscoverySessionDetailDto, DiscoveryPromotePreview, DiscoveryPromoteRequest, DiscoveryPromoteResult, ProjectDto, ProjectCreateRequest, ProjectUpsertRequest, QueryDto, CompetitorDto, LocationContext, GoogleConnectionDto, GoogleOAuthStartResponse, BingOAuthStartResponse, BingSettingsUpdateRequest, GscUrlInspectionDto, GscDeindexedRowDto, BingUrlInspectionDto, BingCoverageSummaryDto, BingKeywordStatsDto, BingStatusDto, BingConnectResponseDto, BingSetSiteResponseDto, BingSitesResponseDto, BingSubmitSitemapResponseDto, GscSearchDataDto, GscPerformanceResponseDto, GscPerformanceOrderBy, SiteAuditRunRequest, SiteAuditRunResponseDto, GscSitemapDto, GscSitemapListResponseDto, GscSubmitSitemapsResponseDto, GscDiscoverSitemapsResponseDto, OnboardingTelemetryEvent, TelemetryEventAcceptedDto, TrendSurface, TrendsResponse } from '@canonry/canonry-contracts'
import {
  createClient as createHeyClient,
  // Projects + queries + competitors + locations + runs + apply + settings + telemetry
  getApiV1Projects,
  postApiV1Projects,
  getApiV1ProjectsByName,
  patchApiV1ProjectsByName,
  putApiV1ProjectsByName,
  deleteApiV1ProjectsByName,
  getApiV1ProjectsByNameOverview,
  getApiV1ProjectsByNameOverviewSummary,
  getApiV1ProjectsByNameQueries,
  putApiV1ProjectsByNameQueries,
  postApiV1ProjectsByNameQueries,
  deleteApiV1ProjectsByNameQueries,
  postApiV1ProjectsByNameQueriesGenerate,
  deleteApiV1ProjectsByNameCompetitorsById,
  getApiV1ProjectsByNameCompetitors,
  postApiV1ProjectsByNameCompetitors,
  putApiV1ProjectsByNameCompetitors,
  postApiV1ProjectsByNameLocations,
  deleteApiV1ProjectsByNameLocationsByLabel,
  putApiV1ProjectsByNameLocationsDefault,
  getApiV1Runs,
  postApiV1Runs,
  getApiV1ProjectsByNameRuns,
  getApiV1RunsById,
  postApiV1ProjectsByNameRuns,
  getApiV1ProjectsByNameTimeline,
  postApiV1Apply,
  getApiV1Settings,
  putApiV1SettingsProvidersByName,
  getApiV1SettingsProvidersByName,
  deleteApiV1SettingsProvidersByName,
  postApiV1SettingsProvidersReload,
  postApiV1SettingsProvidersByNameTest,
  putApiV1SettingsGoogle,
  putApiV1SettingsBing,
  putApiV1SettingsCdp,
  // Schedules / notifications
  getApiV1ProjectsByNameSchedule,
  getApiV1ProjectsByNameSchedules,
  putApiV1ProjectsByNameSchedule,
  deleteApiV1ProjectsByNameSchedule,
  getApiV1ProjectsByNameNotifications,
  postApiV1ProjectsByNameNotifications,
  deleteApiV1ProjectsByNameNotificationsById,
  postApiV1ProjectsByNameNotificationsByIdTest,
  // CDP
  getApiV1CdpStatus,
  // Analytics
  getApiV1ProjectsByNameAnalyticsMetrics,
  // Google connections + GSC + Indexing
  postApiV1ProjectsByNameGoogleConnect,
  getApiV1ProjectsByNameGoogleConnections,
  deleteApiV1ProjectsByNameGoogleConnectionsByType,
  postApiV1ProjectsByNameGoogleConnectionsByTypeReuse,
  getApiV1ProjectsByNameGoogleProperties,
  putApiV1ProjectsByNameGoogleConnectionsByTypeProperty,
  putApiV1ProjectsByNameGoogleConnectionsByTypeSitemap,
  postApiV1ProjectsByNameGoogleGscSync,
  getApiV1ProjectsByNameGoogleGscPerformance,
  getApiV1ProjectsByNameGoogleGscPerformanceDaily,
  getApiV1ProjectsByNameGoogleGscReport,
  postApiV1ProjectsByNameGoogleGscInspect,
  getApiV1ProjectsByNameGoogleGscInspections,
  getApiV1ProjectsByNameGoogleGscDeindexed,
  getApiV1ProjectsByNameGoogleGscCoverage,
  getApiV1ProjectsByNameGoogleGscCoverageHistory,
  postApiV1ProjectsByNameGoogleGscInspectSitemap,
  getApiV1ProjectsByNameGoogleGscSitemaps,
  postApiV1ProjectsByNameGoogleGscDiscoverSitemaps,
  postApiV1ProjectsByNameGoogleGscSitemapsSubmit,
  postApiV1ProjectsByNameGoogleIndexingRequest,
  // Discovery
  postApiV1ProjectsByNameDiscoverRun,
  // Agent Readiness (site-audit)
  postApiV1ProjectsByNameAgentReadinessRuns,
  getApiV1ProjectsByNameDiscoverSessions,
  getApiV1ProjectsByNameDiscoverSessionsById,
  getApiV1ProjectsByNameDiscoverSessionsByIdPromote,
  postApiV1ProjectsByNameDiscoverSessionsByIdPromote,
  // Bing
  postApiV1ProjectsByNameBingConnect,
  postApiV1ProjectsByNameBingOauthConnect,
  deleteApiV1ProjectsByNameBingDisconnect,
  getApiV1ProjectsByNameBingStatus,
  getApiV1ProjectsByNameBingSites,
  postApiV1ProjectsByNameBingSetSite,
  getApiV1ProjectsByNameBingCoverage,
  getApiV1ProjectsByNameBingInspections,
  postApiV1ProjectsByNameBingInspectUrl,
  postApiV1ProjectsByNameBingSitemaps,
  postApiV1ProjectsByNameBingSync,
  postApiV1ProjectsByNameBingInspectSitemap,
  postApiV1ProjectsByNameBingRequestIndexing,
  getApiV1ProjectsByNameBingPerformance,
  // GA4
  getApiV1ProjectsByNameGaStatus,
  getApiV1ProjectsByNameGaProperties,
  postApiV1ProjectsByNameGaConnect,
  deleteApiV1ProjectsByNameGaDisconnect,
  postApiV1ProjectsByNameGaSync,
  getApiV1ProjectsByNameGaTraffic,
  getApiV1ProjectsByNameGaAiReferralHistory,
  getApiV1ProjectsByNameGaSocialReferralHistory,
  getApiV1ProjectsByNameGaSessionHistory,
  // Traffic — server-side
  getApiV1ProjectsByNameTrafficSources,
  getApiV1ProjectsByNameTrafficStatus,
  getApiV1ProjectsByNameTrafficSourcesById,
  getApiV1ProjectsByNameTrafficEvents,
  postApiV1ProjectsByNameTrafficConnectCloudRun,
  postApiV1ProjectsByNameTrafficConnectWordpress,
  postApiV1ProjectsByNameTrafficConnectVercel,
  postApiV1ProjectsByNameTrafficSourcesByIdSync,
  postApiV1ProjectsByNameTrafficSourcesByIdBackfill,
  // Intelligence
  getApiV1ProjectsByNameInsights,
  getApiV1ProjectsByNameCitationsVisibility,
  // Backlinks
  getApiV1BacklinksStatus,
  postApiV1BacklinksInstall,
  getApiV1BacklinksSyncsLatest,
  getApiV1BacklinksSyncs,
  postApiV1BacklinksSyncs,
  getApiV1BacklinksReleases,
  getApiV1BacklinksLatestRelease,
  deleteApiV1BacklinksCacheByRelease,
  getApiV1ProjectsByNameBacklinksSummary,
  getApiV1ProjectsByNameBacklinksDomains,
  postApiV1ProjectsByNameBacklinksExtract,
  getApiV1ProjectsByNameTrends,
  postApiV1TelemetryOnboarding,
  getApiV1KeysSelf,
  getApiV1AuthChatgptStatus,
  getApiV1AuthChatgptModels,
  putApiV1AuthChatgptModel,
  postApiV1AuthChatgptDisconnect,
} from '@canonry/canonry-api-client'
import type { RunDto, RunDetailDto } from '@canonry/canonry-api-client'
import type { TrafficLogImportRequest, TrafficLogImportResponse } from '@canonry/canonry-contracts'
import { postApiV1ProjectsByNameTrafficImport, postApiV1ProjectsByNameTrafficSourcesByIdActivate } from '@canonry/canonry-api-client'
export type { ProjectOverviewDto }
export type { BacklinkSource, BacklinkSummaryDto, BacklinkDomainDto, BacklinkListResponse, BacklinksInstallStatusDto, BacklinksInstallResultDto, CcAvailableRelease, CcCachedRelease, CcReleaseSyncDto }
export type { TrafficSourceDto, TrafficSourceDetailDto, TrafficSourceListResponse, TrafficStatusResponse, TrafficEventsResponse, TrafficConnectCloudRunRequest, TrafficConnectWordpressRequest, TrafficConnectVercelRequest, TrafficSyncResponse, TrafficBackfillResponse }
export type { DiscoveryRunRequest, DiscoverySessionDto, DiscoverySessionDetailDto, DiscoveryPromotePreview, DiscoveryPromoteRequest, DiscoveryPromoteResult }

export type { GroundingSource }

/**
 * Client-side error that preserves the structured error code from the API.
 * Components can check `err.code` to distinguish error types (e.g. NOT_FOUND vs AUTH_REQUIRED).
 */
export class ApiError extends Error {
  readonly code: ErrorCode | 'UNKNOWN'
  readonly statusCode: number
  /**
   * Structured `error.details` from the API envelope, when present. Carries
   * machine-readable remediation (e.g. a FORBIDDEN from a disabled Google API
   * ships `{ reason: 'gsc-api-disabled', enableUrl, projectNumber }`) so a
   * component can render a first-class "Action needed" affordance instead of a
   * raw message.
   */
  readonly details?: Record<string, unknown>
  /** The answer's `Retry-After`, which `retryAfterDelayMs` turns into a wait. */
  readonly retryAfter?: string

  constructor(message: string, statusCode: number, code?: ErrorCode, details?: Record<string, unknown>, retryAfter?: string) {
    super(message)
    this.name = 'ApiError'
    this.code = code ?? 'UNKNOWN'
    this.statusCode = statusCode
    this.details = details
    this.retryAfter = retryAfter
  }
}

/**
 * Structured `error.details` from a failed API read, whichever shape carried
 * it: an `ApiError` from `invokeWeb`, the `{ error: { details } }` body that a
 * generated TanStack query throws, or a flat `{ details }` body. Anything else
 * is `undefined`; callers validate the details they expect.
 */
export function apiErrorDetails(error: unknown): Record<string, unknown> | undefined {
  return extractApiErrorInfo(error, 'Request failed').details
}

function responseError(response: Response, body: unknown): ApiError {
  const info = extractApiErrorInfo(body, `API ${response.status}: ${response.statusText}`)
  return new ApiError(info.message, response.status, info.code as ErrorCode | undefined, info.details, response.headers.get('retry-after') ?? undefined)
}

/**
 * The error for a web page where JSON was due, else null: a network sign-in, a proxy's error page, or
 * this app itself under a wrong base path. Taken for an answer it would break the dashboard, and its
 * source is no message. Only a page for a server that is busy or down keeps its status.
 */
function webPageError(response: Response): Error | null {
  if (!response.headers.get('content-type')?.toLowerCase().startsWith('text/html')) return null
  return !response.ok && isRetryableHttpError({ status: response.status })
    ? responseError(response, undefined)
    : new SyntaxError('Another page answered in place of Canonry.')
}

declare global {
  interface Window {
    __CANONRY_CONFIG__?: {
      /**
       * Sub-path prefix injected by `canonry serve --base-path /canonry/`.
       * When set, API requests are sent relative to this path so they route
       * correctly through reverse proxies that strip the prefix.
       * Example: '/canonry/' → API calls go to '/canonry/api/v1/...'
       */
      basePath?: string
      /** Build that served this dashboard document. Fixed until the next page load. */
      build?: InstalledBuild
      /** Only the dedicated synthetic demo server sets this disclosure. */
      demo?: { enabled: boolean; readOnly: boolean; sampleData: boolean }
      /** Present only when dashboard chrome differs from its defaults. */
      dashboard?: {
        showResourceLinks?: boolean
        showFeedback?: boolean
        managedInstance?: boolean
        showLocalAgentSetup?: boolean
        showUpdateNotification?: boolean
        whatsNewOnly?: boolean
        managedSweeps?: boolean
        managedRunKinds?: SchedulableRunKind[]
        showAgentBar?: boolean
        /** Runtime rollout selection for the first-open setup experience. */
        onboardingMode?: OnboardingMode
        /** Present only as `icon`: the deployment shows the plugin icon, not the mascot. */
        brandMark?: 'icon'
      }
      /** Present only when this deployment lets viewer accounts use Aero. */
      agent?: {
        allowViewers?: boolean
      }
      /** Present only when this deployment grants viewer accounts paid research. */
      research?: {
        allowViewers?: boolean
        viewerDailyRunLimit?: number
      }
      /** @deprecated Accept the early flat rollout shape during the transition. */
      onboardingMode?: OnboardingMode
      /**
       * Read-only embed block injected by `canonry serve --embed` (#716). Present
       * only when embed mode is enabled; drives the chromeless render + the
       * optional view allowlist / theming. Carries NO origins or credentials.
       */
      embed?: EmbedClientConfig
    }
  }
}

export function isPublicDemo(): boolean {
  if (typeof window === 'undefined') return false
  const demo = window.__CANONRY_CONFIG__?.demo
  return demo?.enabled === true && demo.readOnly === true && demo.sampleData === true
}

/** Runtime-selected first-open experience with an operator-configurable override. */
export type OnboardingMode = 'legacy' | 'platform' | 'auto'

/**
 * Fresh installs use the domain-first flow by default. `auto` enters it only
 * after an authoritative empty project-list response, while existing installs
 * retain the established setup wizard. Operators can still force `legacy`.
 */
export function getOnboardingMode(): OnboardingMode {
  // Server rendering has no authoritative project-list query. Preserve the
  // established surface there; the browser resolves fresh installs to auto.
  if (typeof window === 'undefined') return 'legacy'
  const candidate = window.__CANONRY_CONFIG__?.dashboard?.onboardingMode
    ?? window.__CANONRY_CONFIG__?.onboardingMode
  return candidate === 'platform' || candidate === 'auto' || candidate === 'legacy'
    ? candidate
    : 'auto'
}

function getEmbedRenderToken(): string | undefined {
  if (typeof window === 'undefined') return undefined
  const token = window.__CANONRY_CONFIG__?.embed?.renderToken
  return typeof token === 'string' && token.length > 0 ? token : undefined
}

export function appendEmbedRenderToken(url: string): string {
  const token = getEmbedRenderToken()
  if (!token) return url

  let parsed: URL
  const base = typeof window !== 'undefined' && window.location ? window.location.href : 'http://localhost/'
  try {
    parsed = new URL(url, base)
  } catch {
    return url
  }

  const currentOrigin = new URL(base).origin
  if (parsed.origin !== currentOrigin) return url

  const publicBase = getPublicBase().replace(/\/$/, '')
  const apiPath = `${publicBase}/api/v1`
  if (parsed.pathname !== apiPath && !parsed.pathname.startsWith(`${apiPath}/`)) return url

  parsed.searchParams.set('token', token)

  return /^[a-z][a-z\d+.-]*:/i.test(url)
    ? parsed.toString()
    : `${parsed.pathname}${parsed.search}${parsed.hash}`
}

/**
 * Copy a request to another address. The body is copied as bytes, never as the
 * `request.body` stream, which many browsers can't send: Firefox before 162 has
 * no `Request.body`, Safari before 27.3 refuses a stream, and Chrome sends one
 * only over HTTP/2.
 */
async function requestWithUrl(request: Request, url: string): Promise<Request> {
  const canHaveBody = request.method !== 'GET' && request.method !== 'HEAD'
  return new Request(url, {
    method: request.method,
    headers: request.headers,
    body: canHaveBody ? await request.arrayBuffer() : undefined,
    cache: request.cache,
    credentials: request.credentials,
    integrity: request.integrity,
    keepalive: request.keepalive,
    mode: request.mode,
    redirect: request.redirect,
    referrer: request.referrer,
    referrerPolicy: request.referrerPolicy,
    signal: request.signal,
  })
}

/**
 * The read-only embed config (#716) when the server has enabled embed mode.
 * Returns `null` outside the browser or when embed is off, so callers can treat
 * a truthy result as "render chromeless". Mirrors `getPublicBase` —
 * `typeof window` guarded so it is safe in SSR / `renderToStaticMarkup`.
 */
export function getEmbedConfig(): EmbedClientConfig | null {
  if (typeof window === 'undefined') return null
  const embed = window.__CANONRY_CONFIG__?.embed
  return embed?.enabled ? embed : null
}

/** Whether the dashboard shows optional resource links. */
export function shouldShowDashboardResourceLinks(): boolean {
  if (typeof window === 'undefined') return true
  return window.__CANONRY_CONFIG__?.dashboard?.showResourceLinks !== false
}

/** Whether the operator lets the dashboard point to product feedback (`dashboard.showFeedback`). */
export function shouldShowDashboardFeedback(): boolean {
  if (typeof window === 'undefined') return true
  return window.__CANONRY_CONFIG__?.dashboard?.showFeedback !== false
}

export function isManagedDashboard(): boolean {
  return typeof window !== 'undefined' && window.__CANONRY_CONFIG__?.dashboard?.managedInstance === true
}

/** Whether the full dashboard offers Canonry community links on this deployment. */
export function shouldShowDashboardCommunityLinks(): boolean {
  return shouldShowDashboardResourceLinks() && !isManagedDashboard() && !isPublicDemo()
}

/** Whether local plugin, CLI, and stdio MCP onboarding instructions render. */
export function shouldShowDashboardLocalAgentSetup(): boolean {
  if (typeof window === 'undefined') return true
  return window.__CANONRY_CONFIG__?.dashboard?.showLocalAgentSetup !== false
}

/** Whether this deployment shows the plugin icon instead of the mascot (`dashboard.brandMark: icon`). */
export function dashboardShowsIconMark(): boolean {
  if (typeof window === 'undefined') return false
  return window.__CANONRY_CONFIG__?.dashboard?.brandMark === 'icon'
}

/**
 * Whether the Aero command bar renders. The server clears this when the agent
 * kill-switch is on, because the routes are gone and a bar that only 404s is
 * worse than no bar.
 */
export function shouldShowDashboardAgentBar(): boolean {
  if (typeof window === 'undefined') return true
  return window.__CANONRY_CONFIG__?.dashboard?.showAgentBar !== false
}

/**
 * Whether signed-in viewer accounts may use Aero. The server enforces the
 * viewer lane either way; this only decides whether to offer the bar.
 */
export function isAeroOpenToViewers(): boolean {
  if (typeof window === 'undefined') return false
  return window.__CANONRY_CONFIG__?.agent?.allowViewers === true
}

/** The app shell and the bar host must agree on who may use Aero. */
export function aeroAllowedFor({ isAdmin, account }: { isAdmin: boolean; account: { role: 'admin' | 'viewer' } | null }): boolean {
  return isAdmin || (account?.role === 'viewer' && isAeroOpenToViewers())
}

/**
 * Whether the Aero bar runs as a scripted preview: the public demo, which has
 * no agent routes and no model. The bar plays the demo server's prebuilt
 * answers and never calls the live Aero endpoints.
 */
export function isAeroPreview(): boolean {
  return isPublicDemo()
}

/** Hosted dashboards expose product highlights while administrators manage releases. */
export function dashboardShowsWhatsNewOnly(): boolean {
  return isManagedDashboard() || (typeof window !== 'undefined' && window.__CANONRY_CONFIG__?.dashboard?.whatsNewOnly === true)
}

/** Master switch for dashboard release notices. */
export function shouldShowDashboardUpdateNotification(): boolean {
  if (typeof window === 'undefined') return true
  return window.__CANONRY_CONFIG__?.dashboard?.showUpdateNotification !== false
}

/** Presentation only; manual operator sweeps remain available through the CLI. */
export function isDashboardManagedSweeps(): boolean {
  return isDashboardManagedRunKind(RunKinds['answer-visibility'])
}

/** Presentation only; API permissions never depend on this deployment setting. */
export function isDashboardManagedRunKind(kind: SchedulableRunKind): boolean {
  if (typeof window === 'undefined') return false
  const dashboard = window.__CANONRY_CONFIG__?.dashboard
  if (dashboard?.managedRunKinds !== undefined) return dashboard.managedRunKinds.includes(kind)
  return kind === RunKinds['answer-visibility'] && dashboard?.managedSweeps === true
}

export interface ViewerResearchConfig {
  allowViewers: true
  viewerDailyRunLimit: number
}

/** Paid viewer research is fail-closed unless the server injects the grant. */
export function getViewerResearchConfig(): ViewerResearchConfig | null {
  if (typeof window === 'undefined') return null
  const research = window.__CANONRY_CONFIG__?.research
  if (research?.allowViewers !== true) return null
  const limit = research.viewerDailyRunLimit
  return {
    allowViewers: true,
    viewerDailyRunLimit: Number.isInteger(limit) && (limit ?? 0) > 0 ? limit! : DEFAULT_VIEWER_RESEARCH_DAILY_RUN_LIMIT,
  }
}

/**
 * What to call a viewer account in the sidebar.
 *
 * "View only" is accurate when the account can genuinely only read. Once a
 * deployment grants viewer research the account can run real queries against
 * an answer engine, and telling that person they are view-only contradicts the
 * surface in front of them. The label follows the CAPABILITY rather than the
 * role, so it stays true on both kinds of deployment without a second role.
 *
 * The disabled-control tooltip (VIEW_ONLY_LABEL) does NOT change: sweeps,
 * scans and settings really are unavailable, and that message is about one
 * control rather than about the account.
 */
export function viewerRoleLabel(): string {
  return getViewerResearchConfig() ? 'Analyst' : 'View only'
}

/**
 * True in the read-only embed render. embed presence == read-only for v1 (the
 * embed key is the read-only project-scoped key), so operator/write controls hide
 * while every read-only view still renders. NOT a security boundary (the API key
 * scope is) - purely white-label UI cleanliness.
 */
export function isEmbed(): boolean {
  return getEmbedConfig() !== null
}

function getApiBase(): string {
  if (typeof window !== 'undefined' && window.__CANONRY_CONFIG__?.basePath) {
    // Strip trailing slash then append /api/v1 so we never get double slashes
    return window.__CANONRY_CONFIG__.basePath.replace(/\/$/, '') + '/api/v1'
  }
  return '/api/v1'
}

const API_BASE = getApiBase()

/**
 * Absolute origin (scheme://host[:port]) plus any configured basePath.
 * The generated SDK builds requests through `new Request(url, …)` which
 * rejects relative URLs — `fetch('/api/v1/…')` works at runtime in a
 * browser but `new Request('/api/v1/…')` throws ERR_INVALID_URL. Anchoring
 * to `window.location.origin` keeps the URL absolute in every environment
 * (jsdom tests included).
 */
function getApiOrigin(): string {
  const origin = typeof window !== 'undefined' && window.location ? window.location.origin : ''
  if (typeof window !== 'undefined' && window.__CANONRY_CONFIG__?.basePath) {
    return origin + window.__CANONRY_CONFIG__.basePath.replace(/\/$/, '')
  }
  return origin
}

export function getPublicBase(): string {
  if (typeof window !== 'undefined' && window.__CANONRY_CONFIG__?.basePath) {
    return window.__CANONRY_CONFIG__.basePath.replace(/\/$/, '')
  }
  return ''
}

export { isLoopbackHostname }

export function resolveLocalGooglePublicUrl(location: Pick<Location, 'protocol' | 'hostname' | 'port'>, basePath?: string): string | undefined {
  if (location.protocol !== 'http:' && location.protocol !== 'https:') return undefined
  if (!isLoopbackHostname(location.hostname)) return undefined
  const port = location.port ? `:${location.port}` : ''
  const path = basePath ? basePath.replace(/\/$/, '') : ''
  return `${location.protocol}//localhost${port}${path}`
}

export function buildGoogleRedirectUri(publicUrl: string): string {
  return `${publicUrl.replace(/\/$/, '')}/api/v1/google/callback`
}

export function buildGoogleMarketingRedirectUri(publicUrl: string): string {
  return `${publicUrl.replace(/\/$/, '')}/api/v1/google-marketing/callback`
}

function getGoogleConnectPublicUrl(): string | undefined {
  if (typeof window === 'undefined') return undefined
  return resolveLocalGooglePublicUrl(window.location, getPublicBase())
}

function publicPath(path: string): string {
  return `${getPublicBase()}${path}`
}

function healthFailureHint(path: string, statusCode: number): string | undefined {
  if (path === '/health' && statusCode === 404) {
    return 'Health endpoint returned 404. Check basePath or reverse-proxy configuration and make sure the dashboard reaches /health instead of an API-prefixed route.'
  }
  return undefined
}

function getApiKey(): string {
  return (import.meta.env.VITE_API_KEY as string | undefined) ?? ''
}

export function hasExplicitBrowserApiKey(): boolean {
  return Boolean(getApiKey())
}

let _onAuthExpired: (() => void) | null = null

/**
 * Register a handler to call when an API request returns 401 (session expired
 * / invalid). Pass null to clear. Only one handler is active at a time.
 */
export function setOnAuthExpired(handler: (() => void) | null): void {
  _onAuthExpired = handler
}

/**
 * Trigger the registered auth-expiry handler. Called automatically on 401
 * responses (never 403 — see the heyClient interceptor); also callable from tests.
 */
export function handleAuthExpired(): void {
  _onAuthExpired?.()
}

/**
 * Module-level hey-api client preconfigured with the dashboard's basePath
 * and `VITE_API_KEY` (when set). Operations call it explicitly via the
 * `client` option; we don't rely on the SDK's default global client because
 * tests can stub this module's client and the dashboard's basePath is known
 * at import time.
 *
 * Exported so TanStack Query hooks can pass it to the generated
 * `<op>Options(...)` / `<op>Mutation(...)` helpers from
 * `@canonry/canonry-api-client/react-query`. The hooks import this client
 * rather than re-creating one so the dashboard's auth + basePath + test
 * stubs stay in one place.
 */
export const heyClient = createHeyClient({
  baseUrl: getApiOrigin(),
  apiKey: getApiKey() || undefined,
})

// Session-expiry interceptor — runs for every response regardless of who
// called the SDK (invokeWeb wrapper, generated TanStack Query options, raw
// SDK call). Without this, hooks that bypass `invokeWeb` (e.g. components
// using `useQuery(getApiV1...Options(...))`) would silently 401 and leave
// the user staring at a broken dashboard instead of being kicked to login.
//
// ONLY 401 forces logout. A 401 is the single status canonry's auth layer
// emits for an invalid/expired session or API key — re-authenticating fixes
// it. A 403 (FORBIDDEN) never means "your session expired": it's either a
// missing scope or, more commonly, an upstream provider that forbade a proxied
// call (e.g. Google Search Console returning 403 because the operator's GCP
// project hasn't enabled the API). Logging out on those is wrong — re-login
// changes nothing — and it produced the "connect GSC → instantly booted to
// login" bug. Those surface to the calling component to render inline instead.
// Skips /session/* — a 401 there means "wrong password," not "session expired."
heyClient.interceptors.response.use((res, req) => {
  if (res.status === 401 && !req.url.includes('/api/v1/session')) {
    handleAuthExpired()
  }
  const page = webPageError(res)
  if (page) throw page
  return res
})

heyClient.interceptors.request.use((req, opts) => {
  // Cover direct SDK and React Query reads without changing schedule cache keys.
  if (opts.url === '/api/v1/projects/{name}/schedules') {
    req.headers.set(INTEGRATION_SCHEDULES_HEADER, 'true')
    req.headers.set(SCHEDULE_KINDS_HEADER, KNOWN_SCHEDULE_KINDS)
  }
  const url = appendEmbedRenderToken(req.url)
  return url === req.url ? req : requestWithUrl(req, url)
})

/**
 * Result shape returned by every generated SDK operation. `data` is typed
 * `unknown` here — see `packages/canonry/src/client.ts` for the rationale
 * (looseObjectSchema routes generate `{ [k]: unknown }` data; tightening
 * forces hand-written DTOs to widen). `invokeWeb()` consumes this and
 * either throws an `ApiError` or returns `data as T`.
 */
type SdkResult = {
  data?: unknown
  error?: unknown
  request?: Request
  response?: Response
}

/**
 * Wrap a generated SDK call with `ApiError` mapping.
 *
 * 401 → `handleAuthExpired()` is handled by the `heyClient.interceptors.response`
 * hook (declared at module top) so generated TanStack Query options get the
 * same redirect-on-expiry behavior. Don't dispatch it here too — that would
 * fire the handler twice for every expired-session request that flows through
 * this wrapper.
 */
export async function invokeWeb<T>(call: () => Promise<SdkResult>): Promise<T> {
  const result = await call()
  // The SDK returns transport and parsing failures in its result envelope.
  if (!result.response || result.error instanceof Error) {
    throw result.error ?? new Error('API request failed before receiving a response')
  }
  if (result.error !== undefined && result.error !== null) {
    throw responseError(result.response, result.error)
  }
  if (result.response.status === 204) return undefined as T
  return result.data as T
}

/**
 * Raw HTTP — used for routes that aren't in the OpenAPI spec
 * (`/session*` login + setup flows, `/health` and other public probes
 * that live outside `/api/v1`). Everything else goes through the
 * generated SDK via `invokeWeb()`.
 */
async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const key = getApiKey()
  const hasBody = options?.body != null
  const res = await fetch(appendEmbedRenderToken(`${API_BASE}${path}`), {
    ...options,
    credentials: options?.credentials ?? 'same-origin',
    headers: {
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
      ...options?.headers,
    },
  })
  if (!res.ok) {
    const bodyText = await res.text()
    let body: unknown
    if (bodyText) {
      try {
        body = JSON.parse(bodyText)
      } catch {
        body = bodyText
      }
    }
    // Only 401 forces logout — see the heyClient interceptor above for the full
    // rationale. A 403 never means "session expired" (re-login can't fix a
    // missing scope or an upstream provider 403), so it surfaces to the caller.
    // Skip /session/* — a 401 there means "wrong password", not "session expired".
    if (res.status === 401 && !path.startsWith('/session') && !path.startsWith('/auth/')) {
      handleAuthExpired()
    }
    throw webPageError(res) ?? responseError(res, body)
  }
  const page = webPageError(res)
  if (page) throw page
  if (res.status === 204) {
    return undefined as T
  }
  return res.json() as Promise<T>
}

/** Re-export of the contracts `LocationContext` — identical fields. */
export type ApiLocation = LocationContext

/**
 * Re-export of the generated `ProjectDto` from the spec.
 * `displayName`, `createdAt`, `updatedAt` are optional (`?: string`) — all
 * consumers already coalesce with `displayName || name` / `?? name`.
 * `locations` is inlined (no longer references the local `ApiLocation`).
 */
export type ApiProject = ProjectDto

/**
 * Re-export of the generated `RunDto`. Spec marks `location`/`startedAt`/
 * `finishedAt`/`error` as `?: T | null` (optional + nullable); consumers
 * already coalesce / nullable-check.
 */
export type ApiRun = RunDto

export interface ApiDiscoveryRunStartResponse {
  runId: string
  sessionId: string
  status: 'running'
}

export interface ApiTriggerAllRunsConflict {
  projectName: string
  projectId: string
  status: 'conflict'
  error: string
}

export interface ApiTriggerAllRunsError {
  projectName: string
  projectId: string
  status: 'error'
  error: string
  errorCode: ErrorCode
}

export type ApiTriggerAllRunsResult =
  | (ApiRun & { projectName: string })
  | ApiTriggerAllRunsConflict
  | ApiTriggerAllRunsError

/**
 * Snapshot shape returned inside `RunDetailDto.snapshots[]`. There's no
 * standalone `SnapshotDto` in the spec — the snapshot fields are only
 * defined as an inline array element on the run-detail response. Use
 * `NonNullable<...>` because `snapshots?: Array<...>` is optional in the
 * spec (a queued/running run has no snapshots yet).
 */
export type ApiSnapshot = NonNullable<RunDetailDto['snapshots']>[number]

/**
 * Re-export of the generated `RunDetailDto`. Consumers that destructure
 * `.snapshots` must guard for `undefined` (queued/running runs have none).
 */
export type ApiRunDetail = RunDetailDto

/**
 * Re-export of the generated `QueryDto` from the spec.
 * Shape matches; zero consumer migration needed.
 */
export type ApiQuery = QueryDto

/**
 * Re-export of the generated `CompetitorDto` from the spec.
 * Shape matches; zero consumer migration needed.
 */
export type ApiCompetitor = CompetitorDto

export interface ApiTimelineRunEntry {
  runId: string
  createdAt: string
  /** `not-measured` when the engine returns no sources (never a miss). */
  citationState: string
  /** `not-measured` for such an answer: it never reads as lost or new. */
  transition: string
  answerMentioned?: boolean
  /** @deprecated legacy alias for `mentionState`. */
  visibilityState?: string
  /** @deprecated legacy alias for `mentionTransition`. */
  visibilityTransition?: string
  mentionState?: string
  mentionTransition?: string
  location?: string | null
}

export interface ApiTimelineEntry {
  query: string
  runs: ApiTimelineRunEntry[]
  providerRuns?: Record<string, ApiTimelineRunEntry[]>
  modelRuns?: Record<string, ApiTimelineRunEntry[]>
  /** Exact identities for ambiguous modelRuns keys, including a model literally named "unknown". */
  modelRunIdentities?: Record<string, { provider: string; model: string | null }>
}

export function fetchProjects(): Promise<ApiProject[]> {
  return invokeWeb<ApiProject[]>(() => getApiV1Projects({ client: heyClient }))
}

export function fetchProject(name: string): Promise<ApiProject> {
  return invokeWeb<ApiProject>(() => getApiV1ProjectsByName({ client: heyClient, path: { name } }))
}

export function fetchAllRuns(): Promise<ApiRun[]> {
  return invokeWeb<ApiRun[]>(() => getApiV1Runs({ client: heyClient }))
}

export function fetchProjectRuns(name: string): Promise<ApiRun[]> {
  return invokeWeb<ApiRun[]>(() => getApiV1ProjectsByNameRuns({ client: heyClient, path: { name } }))
}

export function fetchRunDetail(id: string): Promise<ApiRunDetail> {
  return invokeWeb<ApiRunDetail>(() => getApiV1RunsById({ client: heyClient, path: { id } }))
}

export function fetchQueries(name: string): Promise<ApiQuery[]> {
  return invokeWeb<ApiQuery[]>(() => getApiV1ProjectsByNameQueries({ client: heyClient, path: { name } }))
}

export function fetchCompetitors(name: string): Promise<ApiCompetitor[]> {
  return invokeWeb<ApiCompetitor[]>(() => getApiV1ProjectsByNameCompetitors({ client: heyClient, path: { name } }))
}

export function fetchTimeline(name: string, location?: string, limit?: number): Promise<ApiTimelineEntry[]> {
  return invokeWeb<ApiTimelineEntry[]>(() =>
    getApiV1ProjectsByNameTimeline({ client: heyClient, path: { name }, query: { location, limit } }),
  )
}

export function fetchProjectOverview(
  name: string,
  opts?: { location?: string; since?: string },
): Promise<ProjectOverviewDto> {
  return invokeWeb<ProjectOverviewDto>(() =>
    getApiV1ProjectsByNameOverview({
      client: heyClient,
      path: { name },
      query: { location: opts?.location, since: opts?.since } as never,
    }),
  )
}

export function fetchProjectOverviewSummary(name: string): Promise<ProjectOverviewSummaryDto> {
  return invokeWeb<ProjectOverviewSummaryDto>(() =>
    getApiV1ProjectsByNameOverviewSummary({ client: heyClient, path: { name } }),
  )
}

export function createProject(name: string, body: ProjectUpsertRequest): Promise<ApiProject> {
  return invokeWeb<ApiProject>(() =>
    putApiV1ProjectsByName({ client: heyClient, path: { name }, body: body as never }),
  )
}

/**
 * First-open creation is deliberately distinct from `createProject()`: the
 * established PUT route is an upsert for CLI/dashboard edits, whereas this
 * POST must reject a normalized name collision instead of overwriting it.
 */
export type OnboardingProjectCreateRequest = ProjectCreateRequest

export function createOnboardingProject(body: OnboardingProjectCreateRequest): Promise<ApiProject> {
  return invokeWeb<ApiProject>(() =>
    postApiV1Projects({ client: heyClient, body }),
  )
}

export function setQueries(projectName: string, queries: string[], expectedQueries?: string[]): Promise<ApiQuery[]> {
  return invokeWeb<ApiQuery[]>(() =>
    putApiV1ProjectsByNameQueries({ client: heyClient, path: { name: projectName }, body: expectedQueries === undefined ? { queries } : { replacement: queries, expectedQueries } }),
  )
}

export function appendQueries(projectName: string, queries: string[]): Promise<ApiQuery[]> {
  return invokeWeb<ApiQuery[]>(() =>
    postApiV1ProjectsByNameQueries({ client: heyClient, path: { name: projectName }, body: { queries } }),
  )
}

/**
 * Stop tracking specific queries. `DELETE /projects/:name/queries` removes the
 * named queries by text and returns the remaining set. The server preserves the
 * deleted queries' text on their historical snapshots, so analytics history is
 * not lost — only future tracking stops.
 */
export function removeQueries(projectName: string, queries: string[]): Promise<ApiQuery[]> {
  return invokeWeb<ApiQuery[]>(() =>
    deleteApiV1ProjectsByNameQueries({ client: heyClient, path: { name: projectName }, body: { queries } }),
  )
}

export function setCompetitors(projectName: string, competitors: string[], options?: { acknowledgeBulkAdd?: boolean }): Promise<ApiCompetitor[]> {
  return invokeWeb<ApiCompetitor[]>(() =>
    putApiV1ProjectsByNameCompetitors({
      client: heyClient,
      path: { name: projectName },
      body: { competitors, ...(options?.acknowledgeBulkAdd !== undefined ? { acknowledgeBulkAdd: options.acknowledgeBulkAdd } : {}) },
    }),
  )
}

export function appendCompetitors(projectName: string, competitors: string[], options?: { acknowledgeBulkAdd?: boolean }): Promise<ApiCompetitor[]> {
  return invokeWeb<ApiCompetitor[]>(() =>
    postApiV1ProjectsByNameCompetitors({
      client: heyClient,
      path: { name: projectName },
      body: { competitors, ...(options?.acknowledgeBulkAdd !== undefined ? { acknowledgeBulkAdd: options.acknowledgeBulkAdd } : {}) },
    }),
  )
}

export function removeCompetitorById(projectName: string, id: string): Promise<void> {
  return invokeWeb<void>(() =>
    deleteApiV1ProjectsByNameCompetitorsById({
      client: heyClient,
      path: { name: projectName, id },
    }),
  )
}

export async function updateOwnedDomains(projectName: string, ownedDomains: string[]): Promise<ApiProject> {
  const project = await fetchProject(projectName)
  return createProject(projectName, {
    displayName: project.displayName ?? project.name,
    canonicalDomain: project.canonicalDomain,
    ownedDomains,
    aliases: project.aliases,
    country: project.country,
    language: project.language,
    tags: project.tags,
    labels: project.labels,
    providers: project.providers,
    providerModels: project.providerModels ?? {},
    locations: project.locations,
    defaultLocation: project.defaultLocation,
    autoExtractBacklinks: project.autoExtractBacklinks,
  })
}

export async function updateAliases(projectName: string, aliases: string[]): Promise<ApiProject> {
  const project = await fetchProject(projectName)
  return createProject(projectName, {
    displayName: project.displayName ?? project.name,
    canonicalDomain: project.canonicalDomain,
    ownedDomains: project.ownedDomains,
    aliases,
    country: project.country,
    language: project.language,
    tags: project.tags,
    labels: project.labels,
    providers: project.providers,
    providerModels: project.providerModels ?? {},
    locations: project.locations,
    defaultLocation: project.defaultLocation,
    autoExtractBacklinks: project.autoExtractBacklinks,
  })
}

export type ProjectSettingsPatch = Pick<ProjectPatchRequest,
  'displayName' | 'canonicalDomain' | 'ownedDomains' | 'ownedUrlPrefixes' | 'aliases' | 'country' | 'language'
> & { expectedConfigRevision: number }

export async function updateProject(projectName: string, updates: ProjectSettingsPatch | {
  displayName?: string
  canonicalDomain?: string
  ownedDomains?: string[]
  aliases?: string[]
  country?: string
  language?: string
  locations?: ApiLocation[]
  defaultLocation?: string | null
  providers?: string[]
  providerModels?: Record<string, string>
  /** Agent Readiness page budget; null means the full site. Omitted keeps the stored value. */
  siteAuditMaxPages?: number | null
  /** Owned domains every Agent Readiness scan covers besides the main domain. Omitted keeps the stored list. */
  siteAuditDomains?: string[]
}): Promise<ApiProject> {
  if ('expectedConfigRevision' in updates) {
    return invokeWeb<ApiProject>(() =>
      patchApiV1ProjectsByName({ client: heyClient, path: { name: projectName }, body: updates }),
    )
  }
  const project = await fetchProject(projectName)
  return createProject(projectName, {
    displayName: updates.displayName ?? project.displayName ?? project.name,
    canonicalDomain: updates.canonicalDomain ?? project.canonicalDomain,
    ownedDomains: updates.ownedDomains ?? project.ownedDomains,
    aliases: updates.aliases ?? project.aliases,
    country: updates.country ?? project.country,
    language: updates.language ?? project.language,
    tags: project.tags,
    labels: project.labels,
    providers: updates.providers ?? project.providers,
    providerModels: updates.providerModels ?? project.providerModels ?? {},
    locations: updates.locations ?? project.locations,
    defaultLocation: updates.defaultLocation !== undefined ? updates.defaultLocation : project.defaultLocation,
    autoExtractBacklinks: project.autoExtractBacklinks,
    // Sent only when this save sets it. The server keeps the stored budget when
    // the field is omitted, so a save of any other setting can neither drop it
    // nor overwrite a budget changed elsewhere since the read above.
    ...(updates.siteAuditMaxPages !== undefined ? { siteAuditMaxPages: updates.siteAuditMaxPages } : {}),
    // Same rule: an omitted list keeps the stored one, less domains no longer owned.
    ...(updates.siteAuditDomains !== undefined ? { siteAuditDomains: updates.siteAuditDomains } : {}),
  })
}

export function triggerRun(name: string, opts?: { previewToken?: string; location?: string; allLocations?: boolean; noLocation?: boolean }): Promise<ApiRun> {
  const body: Record<string, unknown> = {}
  if (opts?.previewToken) body.previewToken = opts.previewToken
  if (opts?.location) body.location = opts.location
  if (opts?.allLocations) body.allLocations = true
  if (opts?.noLocation) body.noLocation = true
  return invokeWeb<ApiRun>(() =>
    postApiV1ProjectsByNameRuns({ client: heyClient, path: { name }, body: body as never }),
  )
}

export function addLocation(project: string, location: ApiLocation): Promise<ApiLocation> {
  return invokeWeb<ApiLocation>(() =>
    postApiV1ProjectsByNameLocations({ client: heyClient, path: { name: project }, body: location }),
  )
}

export async function removeLocation(project: string, label: string): Promise<void> {
  await invokeWeb<unknown>(() =>
    deleteApiV1ProjectsByNameLocationsByLabel({ client: heyClient, path: { name: project, label } }),
  )
}

export function setDefaultLocation(project: string, label: string): Promise<{ defaultLocation: string }> {
  return invokeWeb<{ defaultLocation: string }>(() =>
    putApiV1ProjectsByNameLocationsDefault({
      client: heyClient,
      path: { name: project },
      body: { label },
    }),
  )
}

export async function deleteProject(name: string): Promise<void> {
  await invokeWeb<unknown>(() =>
    deleteApiV1ProjectsByName({ client: heyClient, path: { name } }),
  )
}

export interface ApiProviderSummary {
  name: string
  displayName?: string
  keyUrl?: string
  modelHint?: string
  model?: string
  defaultModel?: string
  configured: boolean
  quota?: {
    maxConcurrency: number
    maxRequestsPerMinute: number
    maxRequestsPerDay: number
  }
  /** Absent means an answer engine. */
  kind?: ProviderCatalogEntryDto['kind']
}

export interface ApiSettings {
  providers: ApiProviderSummary[]
  providerConnections?: ProviderConnectionSettingsDto[]
  /** Present instead of `providerConnections` when the server could not build the list (for example an unreadable config.yaml). */
  providerConnectionsUnavailable?: ProviderConnectionsUnavailableDto
  /** Credential-free adapter metadata, including routed connections and answer-service profiles. */
  providerCatalog: ProviderCatalogEntryDto[]
  google: GoogleSettingsSummaryDto
  bing: BingSettingsSummaryDto
}

export function fetchSettings(): Promise<ApiSettings> {
  return invokeWeb<ApiSettings>(() => getApiV1Settings({ client: heyClient }))
}

export interface ApiSessionState {
  authenticated: boolean
  setupRequired?: boolean
  /** No password is set and this browser runs on the server's own machine, so the dashboard opens without one. */
  localAccess?: boolean
}

// /session* routes are not in the OpenAPI spec — keep on raw apiFetch.

export function fetchSession(): Promise<ApiSessionState> {
  return apiFetch('/session')
}

/**
 * First-run password setup. A server reached through a proxy or over the
 * network refuses it without the install's root API key (401
 * `AUTH_REQUIRED`); `rootApiKey` is then sent as the bearer on this one
 * request. It is never stored, and no later request carries it.
 */
export function setupDashboardPassword(password: string, rootApiKey?: string): Promise<ApiSessionState> {
  return apiFetch('/session/setup', {
    method: 'POST',
    body: JSON.stringify({ password }),
    ...(rootApiKey ? { headers: { Authorization: `Bearer ${rootApiKey}` } } : {}),
  })
}

/**
 * First-run setup with the one-time token `canonry serve` prints on the
 * setup URL (#1176). The token is single-use and only works from a direct
 * local request; anything else answers 401, and the password form stays.
 */
export function setupWithToken(token: string): Promise<ApiSessionState> {
  return apiFetch('/session/setup-token', {
    method: 'POST',
    body: JSON.stringify({ token }),
  })
}

/** Sign in without a password. The server accepts it only while `/session` answers `localAccess`. */
export function openLocalSession(): Promise<ApiSessionState> {
  return apiFetch('/session/local', { method: 'POST' })
}

export function loginWithPassword(password: string): Promise<ApiSessionState> {
  return apiFetch('/session', {
    method: 'POST',
    body: JSON.stringify({ password }),
  })
}

/**
 * Supported recovery path for the legacy shared-password gate. The server
 * binds the browser session to this exact key, so its existing scopes and
 * project boundary remain authoritative; the dashboard password is unchanged.
 */
export function loginWithApiKey(apiKey: string): Promise<ApiSessionState> {
  return apiFetch('/session', {
    method: 'POST',
    body: JSON.stringify({ apiKey }),
  })
}

/** End the legacy shared-password/API-key browser session. */
export function clearDashboardSession(): Promise<void> {
  return apiFetch('/session', { method: 'DELETE' })
}

/** Safe metadata for the key bound to the current browser session. */
export function fetchCurrentApiKey(): Promise<ApiKeyDto> {
  return invokeWeb<ApiKeyDto>(() => getApiV1KeysSelf({ client: heyClient }))
}

/**
 * Whether this install has named accounts, and who is signed in.
 *
 * `authRequired: false` is an install with no accounts at all: no sign-in
 * screen, the dashboard opens straight up. This is asked BEFORE anything else,
 * because the answer decides which of the two sign-in surfaces even applies.
 */
export interface ApiAccountSession {
  authRequired: boolean
  user: { name: string; role: 'admin' | 'viewer' } | null
  /** Sign-in methods beyond name and password; absent when there are none. */
  signInMethods?: { chatgpt: boolean }
}

export function fetchAccountSession(): Promise<ApiAccountSession> {
  return apiFetch('/auth/session')
}

export function signInWithAccount(name: string, password: string): Promise<ApiAccountSession> {
  return apiFetch('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ name, password }),
  })
}

export function signOutOfAccount(): Promise<void> {
  return apiFetch('/auth/logout', { method: 'POST' })
}

/**
 * Where the browser goes to sign in with ChatGPT, or to connect a signed-in
 * person's ChatGPT plan. A navigation, not a request: the server answers with
 * a redirect to OpenAI and later back to `returnTo`, which it only honours
 * inside the dashboard.
 */
export function chatGptStartUrl(intent: 'login' | 'connect', returnTo?: string): string {
  const params = new URLSearchParams({ intent })
  if (returnTo) params.set('returnTo', returnTo)
  return `${API_BASE}/auth/chatgpt/start?${params.toString()}`
}

/** What the install offers for ChatGPT, and the signed-in person's link and plan. */
export function fetchChatGptStatus(): Promise<ChatGptStatusDto> {
  return invokeWeb<ChatGptStatusDto>(() => getApiV1AuthChatgptStatus({ client: heyClient }))
}

/** The models the signed-in person's ChatGPT plan offers, and the one Aero uses. */
export function fetchChatGptModels(): Promise<ChatGptModelListDto> {
  return invokeWeb<ChatGptModelListDto>(() => getApiV1AuthChatgptModels({ client: heyClient }))
}

export function chooseChatGptModel(modelId: string): Promise<{ modelId: string }> {
  return invokeWeb<{ modelId: string }>(() => putApiV1AuthChatgptModel({ client: heyClient, body: { modelId } }))
}

/** Stop using the signed-in person's ChatGPT plan. `revoked` is false when OpenAI did not confirm. */
export function disconnectChatGpt(): Promise<{ disconnected: boolean; revoked: boolean }> {
  return invokeWeb<{ disconnected: boolean; revoked: boolean }>(() => postApiV1AuthChatgptDisconnect({ client: heyClient }))
}

// /health is outside /api/v1 — keep on raw fetch.

export async function fetchHealthCheck(): Promise<{ status: string }> {
  const res = await fetch(publicPath('/health'), { credentials: 'same-origin' })
  if (!res.ok) {
    throw new Error(`Health check failed: ${res.status} ${res.statusText}`)
  }
  return res.json() as Promise<{ status: string }>
}

export function updateProviderConfig(provider: string, body: ProviderSettingsUpdateRequest): Promise<ApiProviderSummary> {
  return invokeWeb<ApiProviderSummary>(() =>
    putApiV1SettingsProvidersByName({
      client: heyClient,
      path: { name: provider },
      body,
    }),
  )
}

export function fetchProviderConnection(provider: string): Promise<ProviderConnectionSettingsDto> {
  return invokeWeb<ProviderConnectionSettingsDto>(() => getApiV1SettingsProvidersByName({ client: heyClient, path: { name: provider } }))
}

export function disconnectProvider(provider: string, expectedImpactRevision: string): Promise<ProviderConnectionSettingsDto> {
  return invokeWeb<ProviderConnectionSettingsDto>(() => deleteApiV1SettingsProvidersByName({ client: heyClient, path: { name: provider }, body: { expectedImpactRevision } }))
}

export function reloadProviderConnections(): Promise<ProviderReloadResponseDto> {
  return invokeWeb<ProviderReloadResponseDto>(() => postApiV1SettingsProvidersReload({ client: heyClient, body: {} }))
}

/** A live check of the saved connection. A failed check resolves with `ok: false`; only a refused request rejects. */
export function testProviderConnection(provider: string): Promise<ProviderConnectionTestResultDto> {
  return invokeWeb<ProviderConnectionTestResultDto>(() => postApiV1SettingsProvidersByNameTest({ client: heyClient, path: { name: provider } }))
}

/**
 * Best-effort onboarding measurement. The local API validates the allowlisted
 * event shape and forwards it through the same opt-in telemetry path as CLI
 * events. One retry reuses the event id so downstream collection can dedupe a
 * response-loss replay. Measurement never blocks or surfaces an error in setup.
 */
export async function recordOnboardingEvent(event: OnboardingTelemetryEvent): Promise<void> {
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      await invokeWeb<TelemetryEventAcceptedDto>(() =>
        postApiV1TelemetryOnboarding({ client: heyClient, body: event }),
      )
      return
    } catch (error) {
      const retryable = !(error instanceof ApiError) || error.statusCode >= 500
      if (!retryable || attempt === 1) return
    }
  }
}

export function updateGoogleAuthConfig(body: {
  clientId: string
  clientSecret: string
}): Promise<{ configured: boolean }> {
  return invokeWeb<{ configured: boolean }>(() =>
    putApiV1SettingsGoogle({ client: heyClient, body }),
  )
}

export type ApiSchedule = ScheduleDto

/** Browser-friendly schedule discovery: absence is an empty list, never a 404. */
export function fetchSchedules(project: string): Promise<ApiSchedule[]> {
  return invokeWeb<ApiSchedule[]>(() =>
    getApiV1ProjectsByNameSchedules({ client: heyClient, path: { name: project } }),
  )
}

export async function fetchSchedule(project: string): Promise<ApiSchedule | null> {
  try {
    return await invokeWeb<ApiSchedule>(() =>
      getApiV1ProjectsByNameSchedule({ client: heyClient, path: { name: project } }),
    )
  } catch (e) {
    if (e instanceof ApiError && e.statusCode === 404) return null
    throw e
  }
}

export function previewSchedule(project: string, body: SchedulePreviewRequest): Promise<SchedulePreviewDto> {
  return invokeWeb<SchedulePreviewDto>(() => postApiV1ProjectsByNameSchedulePreview({ client: heyClient, path: { name: project }, body }))
}

export function saveSchedule(project: string, body: {
  kind?: SchedulableRunKind
  preset?: string
  cron?: string
  recurrence?: CalendarRecurrence
  timezone?: string
  providers?: string[]
  enabled?: boolean
  expectedUpdatedAt?: string | null
}): Promise<ApiSchedule> {
  return invokeWeb<ApiSchedule>(() =>
    putApiV1ProjectsByNameSchedule({
      client: heyClient,
      path: { name: project },
      body,
    }),
  )
}

export async function removeSchedule(project: string, expectedUpdatedAt?: string, kind?: SchedulableRunKind): Promise<void> {
  await invokeWeb<unknown>(() =>
    deleteApiV1ProjectsByNameSchedule({
      client: heyClient,
      path: { name: project },
      query: { expectedUpdatedAt, kind },
    }),
  )
}

export type ApiNotification = Omit<NotificationDto, 'webhookSecret'>

export function listNotifications(project: string): Promise<ApiNotification[]> {
  return invokeWeb<ApiNotification[]>(() =>
    getApiV1ProjectsByNameNotifications({ client: heyClient, path: { name: project } }),
  )
}

export function addNotification(project: string, body: {
  channel: string
  url: string
  events: string[]
}): Promise<ApiNotification> {
  return invokeWeb<ApiNotification>(() =>
    postApiV1ProjectsByNameNotifications({
      client: heyClient,
      path: { name: project },
      body: body as never,
    }),
  )
}

export async function removeNotification(project: string, id: string): Promise<void> {
  await invokeWeb<unknown>(() =>
    deleteApiV1ProjectsByNameNotificationsById({
      client: heyClient,
      path: { name: project, id },
    }),
  )
}

export async function sendTestNotification(project: string, id: string): Promise<{ status: number; ok: boolean }> {
  const result = await invokeWeb<{ status: number; ok: boolean }>(() =>
    postApiV1ProjectsByNameNotificationsByIdTest({
      client: heyClient,
      path: { name: project, id },
    }),
  )
  // The route answers 200 even when the destination refused, so only a real delivery counts.
  if (result.ok) trackUiAction('notification.test')
  return result
}

export function generateQueries(projectName: string, provider: string, count?: number): Promise<{ queries: string[]; provider: string }> {
  return invokeWeb<{ queries: string[]; provider: string }>(() =>
    postApiV1ProjectsByNameQueriesGenerate({
      client: heyClient,
      path: { name: projectName },
      body: { provider, count },
    }),
  )
}

export interface ApiApplyResult {
  id: string
  name: string
  displayName: string
  configRevision: number
}

export function applyProjectConfig(config: object): Promise<ApiApplyResult> {
  return invokeWeb<ApiApplyResult>(() => postApiV1Apply({ client: heyClient, body: config as never }))
}

export function triggerAllRuns(body?: { providers?: string[] }): Promise<ApiTriggerAllRunsResult[]> {
  return invokeWeb<ApiTriggerAllRunsResult[]>(() =>
    postApiV1Runs({ client: heyClient, body: (body ?? {}) as never }),
  )
}

/**
 * Re-export of the generated `GoogleConnectionDto`. Spec marks
 * `propertyId` / `sitemapUrl` as optional (`?: string | null`); consumers
 * already nullable-coalesce so no consumer changes needed.
 */
export type ApiGoogleConnection = GoogleConnectionDto

export type ApiGoogleProperty = GscSiteDto

/** Re-export of the generated `GscSearchDataDto`. */
export type ApiGscPerformanceRow = GscSearchDataDto

/**
 * Re-export of the generated `GscUrlInspectionDto`. After PR #568 added
 * `referringUrls` to the contracts schema, this is now field-equivalent
 * to the hand-typed interface. Spec marks several fields as optional
 * (`?: T | null`); consumers already nullable-coalesce.
 */
export type ApiGscInspection = GscUrlInspectionDto

/** Re-export of the generated `GscDeindexedRowDto`. Identical shape. */
export type ApiGscDeindexedRow = GscDeindexedRowDto

export function fetchGoogleConnections(project: string): Promise<ApiGoogleConnection[]> {
  return invokeWeb<ApiGoogleConnection[]>(() =>
    getApiV1ProjectsByNameGoogleConnections({ client: heyClient, path: { name: project } }),
  )
}

export function googleConnect(project: string, type: 'gsc' | 'ga4' | 'gbp'): Promise<GoogleOAuthStartResponse> {
  const publicUrl = getGoogleConnectPublicUrl()
  return invokeWeb<GoogleOAuthStartResponse>(() =>
    postApiV1ProjectsByNameGoogleConnect({
      client: heyClient,
      path: { name: project },
      body: { type, ...(publicUrl ? { publicUrl } : {}) } as never,
    }),
  )
}

/** Connects this website with the Google account another project already uses. */
export function reuseGoogleSignIn(project: string, type: 'gsc' | 'ga4', fromProject: string): Promise<ApiGoogleConnection> {
  return invokeWeb<ApiGoogleConnection>(() =>
    postApiV1ProjectsByNameGoogleConnectionsByTypeReuse({ client: heyClient, path: { name: project, type }, body: { fromProject } }),
  )
}

export function googleDisconnect(project: string, type: string): Promise<void> {
  return invokeWeb<void>(() =>
    deleteApiV1ProjectsByNameGoogleConnectionsByType({
      client: heyClient,
      path: { name: project, type } as never,
    }),
  )
}

export function fetchGoogleProperties(project: string): Promise<{ sites: ApiGoogleProperty[] }> {
  return invokeWeb<{ sites: ApiGoogleProperty[] }>(() =>
    getApiV1ProjectsByNameGoogleProperties({ client: heyClient, path: { name: project } }),
  )
}

export function fetchGscReport(project: string, query: GscReportParams): Promise<GscReportDto> {
  return invokeWeb<GscReportDto>(() =>
    getApiV1ProjectsByNameGoogleGscReport({ client: heyClient, path: { name: project }, query }),
  )
}

export function saveGoogleProperty(project: string, type: 'gsc' | 'ga4', propertyId: string): Promise<ApiGoogleConnection> {
  return invokeWeb<ApiGoogleConnection>(() =>
    putApiV1ProjectsByNameGoogleConnectionsByTypeProperty({
      client: heyClient,
      path: { name: project, type } as never,
      body: { propertyId },
    }),
  )
}

export function saveSitemapUrl(project: string, type: 'gsc' | 'ga4', sitemapUrl: string): Promise<ApiGoogleConnection> {
  return invokeWeb<ApiGoogleConnection>(() =>
    putApiV1ProjectsByNameGoogleConnectionsByTypeSitemap({
      client: heyClient,
      path: { name: project, type } as never,
      body: { sitemapUrl },
    }),
  )
}

export function triggerGscSync(project: string, opts?: { days?: number; full?: boolean }): Promise<ApiRun> {
  return invokeWeb<ApiRun>(() =>
    postApiV1ProjectsByNameGoogleGscSync({
      client: heyClient,
      path: { name: project },
      body: opts ?? {},
    }),
  )
}

export function fetchGscPerformance(
  project: string,
  params?: { startDate?: string; endDate?: string; query?: string; page?: string; limit?: number; offset?: number; orderBy?: GscPerformanceOrderBy; window?: MetricsWindow },
): Promise<GscPerformanceResponseDto> {
  const query: Record<string, string> = {}
  if (params?.startDate) query.startDate = params.startDate
  if (params?.endDate) query.endDate = params.endDate
  if (params?.window && params.window !== 'all' && !params.startDate) query.window = params.window
  if (params?.query) query.query = params.query
  if (params?.page) query.page = params.page
  if (params?.limit !== undefined) query.limit = String(params.limit)
  if (params?.offset !== undefined && params.offset > 0) query.offset = String(params.offset)
  if (params?.orderBy) query.orderBy = params.orderBy
  return invokeWeb<GscPerformanceResponseDto>(() =>
    getApiV1ProjectsByNameGoogleGscPerformance({
      client: heyClient,
      path: { name: project },
      query: query as never,
    }),
  )
}

export function fetchAnalyticsMetrics(
  project: string,
  window?: MetricsWindow,
  /** Branded or non-brand answers only; omitted or `all` pools both. */
  queryClass?: 'all' | 'branded' | 'non-brand',
): Promise<BrandMetricsDto> {
  const query: Record<string, string> = {}
  if (window && window !== 'all') query.window = window
  if (queryClass && queryClass !== 'all') query.queryClass = queryClass
  return invokeWeb<BrandMetricsDto>(() =>
    getApiV1ProjectsByNameAnalyticsMetrics({
      client: heyClient,
      path: { name: project },
      query: query as never,
    }),
  )
}

export function fetchGscPerformanceDaily(
  project: string,
  params?: { startDate?: string; endDate?: string; window?: MetricsWindow },
): Promise<GscPerformanceDailyDto> {
  const query: Record<string, string> = {}
  if (params?.startDate) query.startDate = params.startDate
  if (params?.endDate) query.endDate = params.endDate
  if (params?.window && params.window !== 'all' && !params.startDate) query.window = params.window
  return invokeWeb<GscPerformanceDailyDto>(() =>
    getApiV1ProjectsByNameGoogleGscPerformanceDaily({
      client: heyClient,
      path: { name: project },
      query: query as never,
    }),
  )
}

export function inspectGscUrl(project: string, url: string): Promise<ApiGscInspection> {
  return invokeWeb<ApiGscInspection>(() =>
    postApiV1ProjectsByNameGoogleGscInspect({
      client: heyClient,
      path: { name: project },
      body: { url },
    }),
  )
}

export function fetchGscInspections(
  project: string,
  params?: { url?: string; limit?: number },
): Promise<ApiGscInspection[]> {
  const query: Record<string, string> = {}
  if (params?.url) query.url = params.url
  if (params?.limit !== undefined) query.limit = String(params.limit)
  return invokeWeb<ApiGscInspection[]>(() =>
    getApiV1ProjectsByNameGoogleGscInspections({
      client: heyClient,
      path: { name: project },
      query: query as never,
    }),
  )
}

export function fetchGscDeindexed(project: string): Promise<ApiGscDeindexedRow[]> {
  return invokeWeb<ApiGscDeindexedRow[]>(() =>
    getApiV1ProjectsByNameGoogleGscDeindexed({ client: heyClient, path: { name: project } }),
  )
}

export type { GscCoverageSummaryDto as ApiGscCoverageSummary }

export function fetchGscCoverage(project: string): Promise<GscCoverageSummaryDto> {
  return invokeWeb<GscCoverageSummaryDto>(() =>
    getApiV1ProjectsByNameGoogleGscCoverage({ client: heyClient, path: { name: project } }),
  )
}

export function fetchGscCoverageHistory(
  project: string,
  params?: { limit?: number },
): Promise<GscCoverageSnapshotDto[]> {
  return invokeWeb<GscCoverageSnapshotDto[]>(() =>
    getApiV1ProjectsByNameGoogleGscCoverageHistory({
      client: heyClient,
      path: { name: project },
      query: { limit: params?.limit !== undefined ? String(params.limit) : undefined } as never,
    }),
  )
}

export function triggerInspectSitemap(project: string, opts?: { sitemapUrl?: string }): Promise<ApiRun> {
  return invokeWeb<ApiRun>(() =>
    postApiV1ProjectsByNameGoogleGscInspectSitemap({
      client: heyClient,
      path: { name: project },
      body: opts ?? {},
    }),
  )
}

export type ApiGscSitemap = GscSitemapDto
export type ApiGscSitemapListResponse = GscSitemapListResponseDto

export function fetchGscSitemaps(project: string, sitemapIndex?: string): Promise<ApiGscSitemapListResponse> {
  return invokeWeb<ApiGscSitemapListResponse>(() =>
    getApiV1ProjectsByNameGoogleGscSitemaps({ client: heyClient, path: { name: project }, query: sitemapIndex ? { sitemapIndex } : undefined }),
  )
}

export function submitGscSitemaps(project: string, sitemapUrls: string[]): Promise<GscSubmitSitemapsResponseDto> {
  return invokeWeb<GscSubmitSitemapsResponseDto>(() =>
    postApiV1ProjectsByNameGoogleGscSitemapsSubmit({
      client: heyClient,
      path: { name: project },
      body: { sitemapUrls },
    }),
  )
}

export function triggerDiscoverSitemaps(project: string): Promise<Omit<GscDiscoverSitemapsResponseDto, 'run'> & { run: ApiRun }> {
  return invokeWeb<Omit<GscDiscoverSitemapsResponseDto, 'run'> & { run: ApiRun }>(() =>
    postApiV1ProjectsByNameGoogleGscDiscoverSitemaps({ client: heyClient, path: { name: project } }),
  )
}

export function triggerSiteAudit(
  project: string,
  body?: Partial<SiteAuditRunRequest>,
): Promise<SiteAuditRunResponseDto> {
  return invokeWeb<SiteAuditRunResponseDto>(() =>
    postApiV1ProjectsByNameAgentReadinessRuns({
      client: heyClient,
      path: { name: project },
      body: (body ?? {}) as never,
    }),
  )
}

export function triggerDiscoveryRun(
  project: string,
  body?: DiscoveryRunRequest,
): Promise<ApiDiscoveryRunStartResponse> {
  return invokeWeb<ApiDiscoveryRunStartResponse>(() =>
    postApiV1ProjectsByNameDiscoverRun({
      client: heyClient,
      path: { name: project },
      body: (body ?? {}) as never,
    }),
  )
}

export function fetchDiscoverySessions(
  project: string,
  opts?: { limit?: number },
): Promise<DiscoverySessionDto[]> {
  return invokeWeb<DiscoverySessionDto[]>(() =>
    getApiV1ProjectsByNameDiscoverSessions({
      client: heyClient,
      path: { name: project },
      query: { limit: opts?.limit !== undefined ? String(opts.limit) : undefined } as never,
    }),
  )
}

export function fetchDiscoverySession(
  project: string,
  sessionId: string,
): Promise<DiscoverySessionDetailDto> {
  return invokeWeb<DiscoverySessionDetailDto>(() =>
    getApiV1ProjectsByNameDiscoverSessionsById({
      client: heyClient,
      path: { name: project, id: sessionId },
    }),
  )
}

export function previewDiscoveryPromote(
  project: string,
  sessionId: string,
): Promise<DiscoveryPromotePreview> {
  return invokeWeb<DiscoveryPromotePreview>(() =>
    getApiV1ProjectsByNameDiscoverSessionsByIdPromote({
      client: heyClient,
      path: { name: project, id: sessionId },
    }),
  )
}

export function promoteDiscovery(
  project: string,
  sessionId: string,
  body?: DiscoveryPromoteRequest,
): Promise<DiscoveryPromoteResult> {
  return invokeWeb<DiscoveryPromoteResult>(() =>
    postApiV1ProjectsByNameDiscoverSessionsByIdPromote({
      client: heyClient,
      path: { name: project, id: sessionId },
      body: (body ?? {}) as never,
    }),
  )
}

export interface ApiIndexingRequestResponse {
  summary: { total: number; succeeded: number; failed: number }
  results: IndexingRequestResultDto[]
}

export interface ApiCdpTarget {
  name: string
  alive: boolean
  lastUsed: string | null
}

export interface ApiCdpStatus {
  connected: boolean
  endpoint: string
  version?: string
  browserVersion?: string
  targets: ApiCdpTarget[]
}

export function fetchCdpStatus(): Promise<ApiCdpStatus> {
  return invokeWeb<ApiCdpStatus>(() => getApiV1CdpStatus({ client: heyClient }))
}

export function configureCdp(host: string, port: number): Promise<{ endpoint: string }> {
  return invokeWeb<{ endpoint: string }>(() =>
    putApiV1SettingsCdp({ client: heyClient, body: { host, port } }),
  )
}

export function requestIndexing(
  project: string,
  body: { urls: string[]; allUnindexed?: boolean },
): Promise<ApiIndexingRequestResponse> {
  return invokeWeb<ApiIndexingRequestResponse>(() =>
    postApiV1ProjectsByNameGoogleIndexingRequest({
      client: heyClient,
      path: { name: project },
      body,
    }),
  )
}

// ── Bing Webmaster Tools ─────────────────────────────────────────────────────

/** Re-export of the generated `BingStatusDto`. */
export type ApiBingConnection = BingStatusDto

/** Inline-array item shape from `BingSitesResponseDto.sites` — the spec
 * inlines it rather than $ref-ing a `BingSiteDto` component. */
export type ApiBingSite = BingSitesResponseDto['sites'][number]

/** Re-export of the generated `BingUrlInspectionDto`. */
export type ApiBingInspection = BingUrlInspectionDto

/** Re-export of the generated `BingCoverageSummaryDto`. */
export type ApiBingCoverageSummary = BingCoverageSummaryDto

/** Re-export of the generated `BingKeywordStatsDto`. */
export type ApiBingKeywordStats = BingKeywordStatsDto

export function fetchBingStatus(project: string): Promise<ApiBingConnection> {
  return invokeWeb<ApiBingConnection>(() =>
    getApiV1ProjectsByNameBingStatus({ client: heyClient, path: { name: project } }),
  )
}

export function bingConnect(project: string, apiKey?: string): Promise<BingConnectResponseDto> {
  return invokeWeb<BingConnectResponseDto>(() =>
    postApiV1ProjectsByNameBingConnect({
      client: heyClient,
      path: { name: project },
      body: apiKey ? { apiKey } : { useSavedKey: true },
    }),
  )
}

/** Starts a sign-in to Bing. The answer holds the address to open, never a token. */
export function bingSignIn(project: string): Promise<BingOAuthStartResponse> {
  return invokeWeb<BingOAuthStartResponse>(() =>
    postApiV1ProjectsByNameBingOauthConnect({ client: heyClient, path: { name: project } }),
  )
}

export function bingDisconnect(project: string): Promise<void> {
  return invokeWeb<void>(() =>
    deleteApiV1ProjectsByNameBingDisconnect({ client: heyClient, path: { name: project } }),
  )
}

export function fetchBingSites(project: string): Promise<BingSitesResponseDto> {
  return invokeWeb<BingSitesResponseDto>(() =>
    getApiV1ProjectsByNameBingSites({ client: heyClient, path: { name: project } }),
  )
}

export function bingSetSite(project: string, siteUrl: string): Promise<BingSetSiteResponseDto> {
  return invokeWeb<BingSetSiteResponseDto>(() =>
    postApiV1ProjectsByNameBingSetSite({
      client: heyClient,
      path: { name: project },
      body: { siteUrl },
    }),
  )
}

export function fetchBingCoverage(project: string): Promise<ApiBingCoverageSummary> {
  return invokeWeb<ApiBingCoverageSummary>(() =>
    getApiV1ProjectsByNameBingCoverage({ client: heyClient, path: { name: project } }),
  )
}

/**
 * Dashboard-safe Bing summary read. Coverage requires a durable Bing
 * connection and answers 400 when none exists, so resolve the cheap status
 * endpoint first instead of turning a normal unconfigured state into console
 * noise on every project visit.
 */
export async function fetchConnectedBingCoverage(project: string): Promise<ApiBingCoverageSummary | null> {
  // The status read exists only to keep an UNCONFIGURED install quiet, so it
  // stays in front deliberately. But a status read that FAILS has not answered
  // "not connected": letting it reject discarded coverage the coverage endpoint
  // would have returned fine, so an unknown status falls through to the real
  // read instead of suppressing it.
  const status = await fetchBingStatus(project).catch(() => null)
  if (status && !status.connected) return null
  return fetchBingCoverage(project)
}

export function fetchBingInspections(
  project: string,
  params?: { url?: string; limit?: number },
): Promise<ApiBingInspection[]> {
  const query: Record<string, string> = {}
  if (params?.url) query.url = params.url
  if (params?.limit !== undefined) query.limit = String(params.limit)
  return invokeWeb<ApiBingInspection[]>(() =>
    getApiV1ProjectsByNameBingInspections({
      client: heyClient,
      path: { name: project },
      query: query as never,
    }),
  )
}

export function inspectBingUrl(project: string, url: string): Promise<ApiBingInspection> {
  return invokeWeb<ApiBingInspection>(() =>
    postApiV1ProjectsByNameBingInspectUrl({
      client: heyClient,
      path: { name: project },
      body: { url },
    }),
  )
}

/** Ask Bing to read a sitemap: adds a new one, rereads a listed one. */
export function bingSubmitSitemap(project: string, sitemapUrl: string): Promise<BingSubmitSitemapResponseDto> {
  return invokeWeb<BingSubmitSitemapResponseDto>(() =>
    postApiV1ProjectsByNameBingSitemaps({ client: heyClient, path: { name: project }, body: { sitemapUrl } }),
  )
}

/** Queue a full Bing data sync (`bing-sync`): search performance, crawl stats, sitemaps, site settings, demand. */
export function triggerBingSync(project: string): Promise<ApiRun> {
  return invokeWeb<ApiRun>(() =>
    postApiV1ProjectsByNameBingSync({ client: heyClient, path: { name: project } }),
  )
}

export function inspectBingSitemap(project: string, opts?: { sitemapUrl?: string }): Promise<ApiRun> {
  return invokeWeb<ApiRun>(() =>
    postApiV1ProjectsByNameBingInspectSitemap({
      client: heyClient,
      path: { name: project },
      body: opts?.sitemapUrl ? { sitemapUrl: opts.sitemapUrl } : {},
    }),
  )
}

export function bingRequestIndexing(
  project: string,
  body: { urls?: string[]; allUnindexed?: boolean },
): Promise<{
  summary: { total: number; succeeded: number; failed: number }
  results: Array<{ url: string; status: string; submittedAt: string; error?: string }>
}> {
  return invokeWeb<{
    summary: { total: number; succeeded: number; failed: number }
    results: Array<{ url: string; status: string; submittedAt: string; error?: string }>
  }>(() =>
    postApiV1ProjectsByNameBingRequestIndexing({
      client: heyClient,
      path: { name: project },
      body,
    }),
  )
}

export function fetchBingPerformance(project: string): Promise<ApiBingKeywordStats[]> {
  return invokeWeb<ApiBingKeywordStats[]>(() =>
    getApiV1ProjectsByNameBingPerformance({ client: heyClient, path: { name: project } }),
  )
}

/** Saves this server's Bing API key, its own OAuth client, or both. */
export function updateBingSettings(update: BingSettingsUpdateRequest): Promise<{ configured: boolean }> {
  return invokeWeb<{ configured: boolean }>(() =>
    putApiV1SettingsBing({ client: heyClient, body: update }),
  )
}

function parseFilenameFromContentDisposition(header: string | null): string | null {
  if (!header) return null
  const match = /filename\s*=\s*"?([^";]+)"?/i.exec(header)
  return match?.[1] ?? null
}

/** Download the historical query × provider results attachment from Project Settings. */
export async function downloadResultsExport(project: string, format: ResultsExportFormat): Promise<void> {
  const key = getApiKey()
  const res = await fetch(`${API_BASE}/projects/${encodeURIComponent(project)}/results/export?format=${format}`, {
    credentials: 'same-origin',
    headers: key ? { Authorization: `Bearer ${key}` } : {},
  })
  if (!res.ok) {
    recordUiApiResult({ method: 'GET', route: '/api/v1/projects/{name}/results/export', status: res.status })
    throw new ApiError(`Failed to download results: ${res.status}`, res.status)
  }
  trackUiAction('export.download', { format })
  const blob = await res.blob()
  const url = URL.createObjectURL(blob)
  const filename =
    parseFilenameFromContentDisposition(res.headers.get('Content-Disposition'))
    ?? `canonry-results-${project}.${format}`
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

// ── GA4 Traffic ─────────────────────────────────────────────────────────────

export type ApiGaStatus = GA4StatusDto

/**
 * `/ga/traffic` and its rows, typed from the response's registered schema.
 * Every share on it (the channel shares, each referral row's `share`, each top
 * page's `organicShare`) is computed by the API; the dashboard only formats it.
 */
export type ApiGaTraffic = GaTrafficResponse
export type ApiGaTrafficPage = GaTrafficResponse['topPages'][number]
export type ApiGaTrafficReferral = GaTrafficResponse['aiReferrals'][number]
export type ApiGaTrafficAiLandingPage = GaTrafficResponse['aiReferralLandingPages'][number]
export type ApiGaSocialReferral = GaTrafficResponse['socialReferrals'][number]
/** Social and creator platforms across every GA4 channel, with conversions and a rank. Absent from an older server. */
export type ApiGaSocialPlatformPerformance = NonNullable<GaTrafficResponse['socialPlatformPerformance']>
export type ApiGaSocialPlatformRow = ApiGaSocialPlatformPerformance['platforms'][number]
export type ApiGaSocialPlatformSource = ApiGaSocialPlatformRow['sources'][number]
export type ApiGaChannelBucket = GA4ChannelBucketDto
export type ApiGaChannelBreakdown = GA4ChannelBreakdownDto

// A dashboard connecting to an older server may receive the sync counts without per-report outcomes.
export type ApiGaSyncResult = Omit<GA4SyncResponseDto, 'measurement'> & { measurement?: GA4SyncResponseDto['measurement'] }

export function fetchGaProperties(project: string): Promise<GA4PropertiesDto> {
  return invokeWeb<GA4PropertiesDto>(() =>
    getApiV1ProjectsByNameGaProperties({ client: heyClient, path: { name: project } }),
  )
}

export function fetchGaStatus(project: string): Promise<ApiGaStatus> {
  return invokeWeb<ApiGaStatus>(() =>
    getApiV1ProjectsByNameGaStatus({ client: heyClient, path: { name: project } }),
  )
}

export function fetchGaTraffic(project: string, limit?: number, window?: MetricsWindow): Promise<ApiGaTraffic> {
  const query: Record<string, string> = {}
  if (limit) query.limit = String(limit)
  if (window && window !== 'all') query.window = window
  return invokeWeb<ApiGaTraffic>(() =>
    getApiV1ProjectsByNameGaTraffic({
      client: heyClient,
      path: { name: project },
      query: query as never,
    }),
  )
}

export function triggerGaSync(project: string, days?: number): Promise<ApiGaSyncResult> {
  return invokeWeb<ApiGaSyncResult>(() =>
    postApiV1ProjectsByNameGaSync({
      client: heyClient,
      path: { name: project },
      body: days ? { days } : {},
    }),
  )
}

export function connectGa(project: string, body: { propertyId: string; keyJson?: string; expectedRevision?: string }): Promise<GaConnectResponse> {
  return invokeWeb<GaConnectResponse>(() =>
    postApiV1ProjectsByNameGaConnect({
      client: heyClient,
      path: { name: project },
      body,
    }),
  )
}

export type { GA4AiReferralDailyDto, GA4AiReferralHistoryEntry, GA4SessionHistoryEntry, GA4SocialReferralHistoryEntry }

export function fetchGaAiReferralHistory(project: string, window?: MetricsWindow): Promise<GA4AiReferralHistoryEntry[]> {
  const query: Record<string, string> = {}
  if (window && window !== 'all') query.window = window
  return invokeWeb<GA4AiReferralHistoryEntry[]>(() =>
    getApiV1ProjectsByNameGaAiReferralHistory({
      client: heyClient,
      path: { name: project },
      query: query as never,
    }),
  )
}

export function fetchGaSocialReferralHistory(project: string, window?: MetricsWindow): Promise<GA4SocialReferralHistoryEntry[]> {
  const query: Record<string, string> = {}
  if (window && window !== 'all') query.window = window
  return invokeWeb<GA4SocialReferralHistoryEntry[]>(() =>
    getApiV1ProjectsByNameGaSocialReferralHistory({
      client: heyClient,
      path: { name: project },
      query: query as never,
    }),
  )
}

export function fetchGaSessionHistory(project: string, window?: MetricsWindow): Promise<GA4SessionHistoryEntry[]> {
  const query: Record<string, string> = {}
  if (window && window !== 'all') query.window = window
  return invokeWeb<GA4SessionHistoryEntry[]>(() =>
    getApiV1ProjectsByNameGaSessionHistory({
      client: heyClient,
      path: { name: project },
      query: query as never,
    }),
  )
}

export function disconnectGa(project: string, expectedRevision: string): Promise<void> {
  return invokeWeb<void>(() =>
    deleteApiV1ProjectsByNameGaDisconnect({ client: heyClient, path: { name: project }, query: { expectedRevision } }),
  )
}

// ── Server traffic (Cloud Run / log-based ingestion) ────────────────────────

export type ApiTrafficSourceDetail = TrafficSourceDetailDto
export type ApiTrafficSourceList = TrafficSourceListResponse
export type ApiTrafficStatus = TrafficStatusResponse
export type ApiTrafficEvents = TrafficEventsResponse
export type ApiTrafficSyncResult = TrafficSyncResponse

export function fetchServerTrafficSources(project: string): Promise<TrafficSourceListResponse> {
  return invokeWeb<TrafficSourceListResponse>(() =>
    getApiV1ProjectsByNameTrafficSources({ client: heyClient, path: { name: project } }),
  )
}

export function importServerTrafficLog(
  project: string,
  body: TrafficLogImportRequest,
  signal: AbortSignal,
): Promise<TrafficLogImportResponse> {
  return invokeWeb<TrafficLogImportResponse>(() =>
    postApiV1ProjectsByNameTrafficImport({ client: heyClient, path: { name: project }, body, signal }),
  )
}

export function activateServerTrafficSource(project: string, sourceId: string): Promise<TrafficSourceDto> {
  return invokeWeb<TrafficSourceDto>(() =>
    postApiV1ProjectsByNameTrafficSourcesByIdActivate({ client: heyClient, path: { name: project, id: sourceId } }),
  )
}

export function fetchServerTrafficStatus(project: string): Promise<TrafficStatusResponse> {
  return invokeWeb<TrafficStatusResponse>(() =>
    getApiV1ProjectsByNameTrafficStatus({ client: heyClient, path: { name: project } }),
  )
}

export function fetchServerTrafficSource(project: string, sourceId: string): Promise<TrafficSourceDetailDto> {
  return invokeWeb<TrafficSourceDetailDto>(() =>
    getApiV1ProjectsByNameTrafficSourcesById({
      client: heyClient,
      path: { name: project, id: sourceId },
    }),
  )
}

export function fetchServerTrafficEvents(
  project: string,
  params?: { since?: string; until?: string; kind?: 'all' | 'crawler' | 'ai-referral'; sourceId?: string; limit?: number },
): Promise<TrafficEventsResponse> {
  const query: Record<string, string> = {}
  if (params?.since) query.since = params.since
  if (params?.until) query.until = params.until
  if (params?.kind) query.kind = params.kind
  if (params?.sourceId) query.sourceId = params.sourceId
  if (params?.limit !== undefined) query.limit = String(params.limit)
  return invokeWeb<TrafficEventsResponse>(() =>
    getApiV1ProjectsByNameTrafficEvents({
      client: heyClient,
      path: { name: project },
      query: query as never,
    }),
  )
}

export function connectServerTrafficCloudRun(
  project: string,
  body: TrafficConnectCloudRunRequest,
): Promise<TrafficSourceDto> {
  return invokeWeb<TrafficSourceDto>(() =>
    postApiV1ProjectsByNameTrafficConnectCloudRun({
      client: heyClient,
      path: { name: project },
      body,
    }),
  )
}

export function connectServerTrafficWordpress(
  project: string,
  body: TrafficConnectWordpressRequest,
): Promise<TrafficSourceDto> {
  return invokeWeb<TrafficSourceDto>(() =>
    postApiV1ProjectsByNameTrafficConnectWordpress({
      client: heyClient,
      path: { name: project },
      body,
    }),
  )
}

export function connectServerTrafficVercel(
  project: string,
  body: TrafficConnectVercelRequest,
): Promise<TrafficSourceDto> {
  return invokeWeb<TrafficSourceDto>(() =>
    postApiV1ProjectsByNameTrafficConnectVercel({
      client: heyClient,
      path: { name: project },
      body,
    }),
  )
}

export function triggerServerTrafficSync(
  project: string,
  sourceId: string,
  body?: { sinceMinutes?: number },
): Promise<TrafficSyncResponse> {
  return invokeWeb<TrafficSyncResponse>(() =>
    postApiV1ProjectsByNameTrafficSourcesByIdSync({
      client: heyClient,
      path: { name: project, id: sourceId },
      body: body ?? {},
    }),
  )
}

export function triggerServerTrafficBackfill(
  project: string,
  sourceId: string,
  body?: { days?: number },
): Promise<TrafficBackfillResponse> {
  return invokeWeb<TrafficBackfillResponse>(() =>
    postApiV1ProjectsByNameTrafficSourcesByIdBackfill({
      client: heyClient,
      path: { name: project, id: sourceId },
      body: body ?? {},
    }),
  )
}

// ── Intelligence ────────────────────────────────────────────────────────────

export function fetchInsights(project: string, runId?: string): Promise<InsightDto[]> {
  return invokeWeb<InsightDto[]>(() =>
    getApiV1ProjectsByNameInsights({
      client: heyClient,
      path: { name: project },
      query: { runId } as never,
    }),
  )
}

export function fetchCitationVisibility(project: string): Promise<CitationVisibilityResponse> {
  return invokeWeb<CitationVisibilityResponse>(() =>
    getApiV1ProjectsByNameCitationsVisibility({ client: heyClient, path: { name: project } }),
  )
}

// ── Health ──────────────────────────────────────────────────────────────────

import type { ServiceStatus, UpdateAvailable } from './view-models.js'

function parseUpdateAvailable(value: unknown): UpdateAvailable | undefined {
  if (!value || typeof value !== 'object') return undefined
  const v = value as Record<string, unknown>
  if (
    typeof v.current !== 'string' ||
    typeof v.latest !== 'string' ||
    typeof v.url !== 'string' ||
    typeof v.upgradeCommand !== 'string'
  ) return undefined
  return {
    current: v.current,
    latest: v.latest,
    url: v.url,
    upgradeCommand: v.upgradeCommand,
  }
}

export async function fetchServiceStatus(path: string, label: string): Promise<ServiceStatus> {
  const requestPath = publicPath(path)

  try {
    const res = await fetch(requestPath, { credentials: 'same-origin' })
    if (!res.ok) {
      return {
        label,
        state: 'error',
        detail: `${label} ${res.status}: ${res.statusText}`,
        statusCode: res.status,
        hint: healthFailureHint(path, res.status),
      }
    }

    const payload = await res.json() as Record<string, unknown>
    const version = typeof payload.version === 'string' ? payload.version : 'unknown'
    const databaseConfigured =
      typeof payload.databaseUrlConfigured === 'boolean' ? payload.databaseUrlConfigured : undefined
    const lastHeartbeatAt = typeof payload.lastHeartbeatAt === 'string' ? payload.lastHeartbeatAt : undefined
    const updateAvailable = parseUpdateAvailable(payload.updateAvailable)
    const mcp = mcpHealthSchema.safeParse(payload.mcp)
    const detail = [
      version,
      databaseConfigured === false ? 'database not configured' : 'database configured',
      lastHeartbeatAt ? `heartbeat ${lastHeartbeatAt}` : undefined,
    ]
      .filter(Boolean)
      .join(' · ')

    return {
      label,
      state: 'ok',
      detail,
      version,
      databaseConfigured,
      lastHeartbeatAt,
      ...(updateAvailable ? { updateAvailable } : {}),
      ...(mcp.success ? { mcp: mcp.data } : {}),
    }
  } catch (error) {
    return {
      label,
      state: 'error',
      detail: error instanceof Error ? error.message : 'unreachable',
      hint: path === '/health'
        ? `Request failed while checking ${requestPath}. If this instance is served behind a sub-path, verify the dashboard basePath and reverse-proxy rewrites.`
        : undefined,
    }
  }
}

// --- Backlinks (Common Crawl) ---

export function fetchBacklinksStatus(): Promise<BacklinksInstallStatusDto> {
  return invokeWeb<BacklinksInstallStatusDto>(() => getApiV1BacklinksStatus({ client: heyClient }))
}

export function installBacklinks(): Promise<BacklinksInstallResultDto> {
  return invokeWeb<BacklinksInstallResultDto>(() => postApiV1BacklinksInstall({ client: heyClient }))
}

export function fetchLatestReleaseSync(): Promise<CcReleaseSyncDto | null> {
  return invokeWeb<CcReleaseSyncDto | null>(() => getApiV1BacklinksSyncsLatest({ client: heyClient }))
}

export function fetchReleaseSyncs(): Promise<CcReleaseSyncDto[]> {
  return invokeWeb<CcReleaseSyncDto[]>(() => getApiV1BacklinksSyncs({ client: heyClient }))
}

export function triggerReleaseSync(release?: string): Promise<CcReleaseSyncDto> {
  return invokeWeb<CcReleaseSyncDto>(() =>
    postApiV1BacklinksSyncs({ client: heyClient, body: release ? { release } : {} }),
  )
}

export function fetchCachedReleases(): Promise<CcCachedRelease[]> {
  return invokeWeb<CcCachedRelease[]>(() => getApiV1BacklinksReleases({ client: heyClient }))
}

export function fetchLatestAvailableRelease(): Promise<CcAvailableRelease | null> {
  return invokeWeb<CcAvailableRelease | null>(() => getApiV1BacklinksLatestRelease({ client: heyClient }))
}

export function pruneCachedRelease(release: string): Promise<{ ok: boolean }> {
  return invokeWeb<{ ok: boolean }>(() =>
    deleteApiV1BacklinksCacheByRelease({ client: heyClient, path: { release } }),
  )
}

export function fetchBacklinkSummary(
  projectName: string,
  opts: { release?: string; excludeCrawlers?: boolean; source?: BacklinkSource } = {},
): Promise<BacklinkSummaryDto | null> {
  return invokeWeb<BacklinkSummaryDto | null>(() =>
    getApiV1ProjectsByNameBacklinksSummary({
      client: heyClient,
      path: { name: projectName },
      query: {
        release: opts.release,
        excludeCrawlers: opts.excludeCrawlers ? '1' : undefined,
        source: opts.source,
      } as never,
    }),
  )
}

export function fetchBacklinkDomains(
  projectName: string,
  opts: { limit?: number; offset?: number; release?: string; excludeCrawlers?: boolean; source?: BacklinkSource } = {},
): Promise<BacklinkListResponse> {
  return invokeWeb<BacklinkListResponse>(() =>
    getApiV1ProjectsByNameBacklinksDomains({
      client: heyClient,
      path: { name: projectName },
      query: {
        limit: opts.limit !== undefined ? String(opts.limit) : undefined,
        offset: opts.offset !== undefined ? String(opts.offset) : undefined,
        release: opts.release,
        excludeCrawlers: opts.excludeCrawlers ? '1' : undefined,
        source: opts.source,
      } as never,
    }),
  )
}

/** A tab's trend figures from stored history: the same read as `canonry trends` and `canonry_trends`. */
export function fetchTrends(
  projectName: string,
  params: { surface: TrendSurface; window?: MetricsWindow },
): Promise<TrendsResponse> {
  return invokeWeb<TrendsResponse>(() =>
    getApiV1ProjectsByNameTrends({
      client: heyClient,
      path: { name: projectName },
      query: { surface: params.surface, window: params.window },
    }),
  )
}

export function triggerBacklinkExtract(projectName: string, release?: string): Promise<ApiRun> {
  return invokeWeb<ApiRun>(() =>
    postApiV1ProjectsByNameBacklinksExtract({
      client: heyClient,
      path: { name: projectName },
      body: { release: release ?? undefined },
    }),
  )
}

export async function listAgentConversations(project: string, query?: { offset?: number; limit?: number }): Promise<AgentConversationList> {
  return invokeWeb<AgentConversationList>(() => getApiV1ProjectsByNameAgentConversations({ client: heyClient, path: { name: project }, query }))
}

export async function getAgentConversation(project: string, id: string): Promise<AgentConversation> {
  return invokeWeb<AgentConversation>(() => getApiV1ProjectsByNameAgentConversationsById({ client: heyClient, path: { name: project, id } }))
}

export async function createAgentConversation(project: string, id: string): Promise<AgentConversation> {
  return invokeWeb<AgentConversation>(() => postApiV1ProjectsByNameAgentConversations({ client: heyClient, path: { name: project }, body: { id } }))
}

export async function resumeAgentConversation(project: string, id: string): Promise<AgentConversation> {
  return invokeWeb<AgentConversation>(() => postApiV1ProjectsByNameAgentConversationsByIdResume({ client: heyClient, path: { name: project, id } }))
}

export async function deleteAgentConversation(project: string, id: string): Promise<AgentConversationDelete> {
  return invokeWeb<AgentConversationDelete>(() => deleteApiV1ProjectsByNameAgentConversationsById({ client: heyClient, path: { name: project, id } }))
}

// Sentiment reads are stored results; provider spend requires explicit preview and admission.
import {
  getApiV1ProjectsByNameSentiment, getApiV1ProjectsByNameSentimentSettings,
  putApiV1ProjectsByNameSentimentSettings, getApiV1ProjectsByNameSentimentEvidence,
  getApiV1ProjectsByNameSentimentBackfillPreview, postApiV1ProjectsByNameSentimentBackfills,
  getApiV1ProjectsByNameSentimentJobs, getApiV1ProjectsByNameSentimentCompare, getApiV1ProjectsByNameSentimentJobsByJobId,
} from '@canonry/canonry-api-client'
import { SENTIMENT_QUERY_PAGE_MAX } from '@canonry/canonry-contracts'
import type { SentimentSelection, SentimentSummary, SentimentSettings, SentimentBackfillSelection, SentimentBackfillPreview, SentimentJob, SentimentJobSummary, SentimentEvidenceSelection, SentimentEvidencePage, SentimentComparison } from '@canonry/canonry-contracts'

/**
 * The dashboard lays out every query row with its per-engine assessments and
 * locations, so it asks for both and follows the query pages to the end.
 */
export async function fetchSentiment(project: string, selection: SentimentSelection): Promise<SentimentSummary> {
  const read = (queryCursor?: string) => invokeWeb<SentimentSummary>(() => getApiV1ProjectsByNameSentiment({ client: heyClient, path: { name: project }, query: { ...selection, include: ['assessments', 'locations'], queryLimit: SENTIMENT_QUERY_PAGE_MAX, queryCursor } }))
  const first = await read()
  const queries = [...first.queries]
  let cursor = first.queryPage?.nextCursor ?? null
  while (cursor) {
    const page = await read(cursor)
    queries.push(...page.queries)
    cursor = page.queryPage?.nextCursor ?? null
  }
  return { ...first, queries, ...(first.queryPage ? { queryPage: { ...first.queryPage, nextCursor: null } } : {}) }
}
export function fetchSentimentSettings(project: string): Promise<SentimentSettings> {
  return invokeWeb(() => getApiV1ProjectsByNameSentimentSettings({ client: heyClient, path: { name: project } }))
}
export function updateSentimentSettings(project: string, body: { enabled?: boolean }): Promise<SentimentSettings> {
  return invokeWeb(() => putApiV1ProjectsByNameSentimentSettings({ client: heyClient, path: { name: project }, body }))
}
export function fetchSentimentEvidence(project: string, selection: SentimentEvidenceSelection, cursor?: string): Promise<SentimentEvidencePage> {
  return invokeWeb(() => getApiV1ProjectsByNameSentimentEvidence({ client: heyClient, path: { name: project }, query: { ...selection, cursor, limit: 50 } }))
}
export function previewSentimentBackfill(project: string, selection: SentimentBackfillSelection): Promise<SentimentBackfillPreview> {
  return invokeWeb(() => getApiV1ProjectsByNameSentimentBackfillPreview({ client: heyClient, path: { name: project }, query: selection }))
}
export function submitSentimentBackfill(project: string, previewToken: string, idempotencyKey: string): Promise<SentimentJob> {
  return invokeWeb(() => postApiV1ProjectsByNameSentimentBackfills({ client: heyClient, path: { name: project }, body: { previewToken, idempotencyKey } }))
}
export function fetchSentimentJobs(project: string): Promise<{ jobs: SentimentJobSummary[] }> {
  return invokeWeb(() => getApiV1ProjectsByNameSentimentJobs({ client: heyClient, path: { name: project } }))
}
/** One page of a job's attempt receipts, newest first. */
export function fetchSentimentJob(project: string, jobId: string, attemptCursor?: string): Promise<SentimentJob> {
  return invokeWeb(() => getApiV1ProjectsByNameSentimentJobsByJobId({ client: heyClient, path: { name: project, jobId }, query: { attemptCursor } }))
}
export function fetchSentimentComparison(project: string, selection: SentimentSelection, fromRunId: string, toRunId: string): Promise<SentimentComparison> {
  return invokeWeb(() => getApiV1ProjectsByNameSentimentCompare({ client: heyClient, path: { name: project }, query: { ...selection, fromRunId, toRunId } }))
}
