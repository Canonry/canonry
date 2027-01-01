import crypto from 'node:crypto'
import { gbpLocalPostsRoutes } from './gbp-local-posts.js'
import { type SQL, isNotNull, eq, and, desc, sql, inArray } from 'drizzle-orm'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { ZodType } from 'zod'
import { gscSearchData, gscUrlInspections, gscCoverageSnapshots, gbpLocations, gbpDailyMetrics, gbpKeywordImpressions, gbpKeywordMonthly, gbpPlaceActions, gbpLodgingSnapshots, gbpAttributesSnapshots, gbpPlaceDetails, gbpReviews, gbpReviewRatings, readNegativeReviewMaxStars, runs, projects, type DatabaseClient } from '@canonry/canonry-db'
import {
  parseDecimalInteger,
  validationError, googleOAuthNotConfigured, integrationNotConnected, notConnectedRefusal, connectSteps, shellQuote, notFound, normalizeProjectDomain, parseWindow,
  forbidden, operationInProgress, quotaExceeded, providerError, providerRateLimited, isRateLimitError, escapeLikePattern, AppError,
  googleApiDisabledRepair, googleApiEnableUrl, googleReconnectSteps, googleRepairText, type GoogleSignIn,
  isSitemapOwnedByProperty, normalizeHostname, searchSiteUrl,
  effectiveDomains,
  gbpWebsiteHost,
  gbpWebsiteMatchesProject,
  hostOf,
  type GoogleConnectionType,
  gbpDiscoverRequestSchema, gbpLocationSelectionRequestSchema, gbpSyncRequestSchema,
  type GbpLocationDto, type GbpLocationListResponse, type GbpAccountListResponse,
  type GbpPlaceDetailsListResponse,
  type GbpReviewListResponse,
  businessProfileReviewsCover,
  isNegativeReviewRating,
  resolveNegativeReviewMaxStars,
  gscSubmitSitemapsRequestDtoSchema,
  gscPerformanceOrderBySchema, gscPositionBandSchema, GscPositionBands, reportMonthSchema,
  GSC_AI_START_DATE, GSC_AI_PAGES_DEFAULT_LIMIT, GscAiPagesSorts, gscAiPagesQuerySchema, GSC_DASHBOARD_MAX_DAYS, GscReportScopes, GscReportTypes, GscReportDimensions,
  gscAiPerformanceTextParamsSchema, gscReportTextParamsSchema, gscReportValidationError, isGscPlatformProperty,
  type GscAiPerformanceDto, type GscReportDto,
  formatIsoDateInTimeZone,
  linearTrend,
  calendarDateRange,
  describeError,
  batchItemErrorCode,
  batchItemSent,
  type BatchItemErrorCode,
  inclusiveDayCount,
  percentOf,
  shiftIsoCalendarDate,
  CANONRY_GOOGLE_APP_SOURCES,
  GoogleApps,
  GOOGLE_SOURCE_NAMES,
  builtInGoogleSignInOff,
  googleAppForSignIn,
  googleAppOfConnection,
  googleOwnAppNeeded,
  googleSignInNeedsSafeAddress,
  isGoogleSignInReturnAddress,
  type GoogleApp,
  classifyOutcomeError,
  FeatureNames,
  OutcomeReasonCodes,
  OutcomeStatuses,
  RunKinds,
  RunStatuses,
  latestPageInspections,
  lostIndexing,
  parseRichResultIssues,
  parseRichResultTypes,
} from '@canonry/canonry-contracts'
import { buildRichResultIssues } from './gsc-rich-result-issues.js'
import { extractPlaceAmenities, type PlaceDetails } from '@canonry/canonry-integration-google-places'
import { computeGscPeriodComparison, type GscComparisonBasis } from './gsc-period-comparison.js'
import { readGscAiPerformance } from './gsc-ai-performance.js'
import { readGscGenerativeAi } from './gsc-generative-ai.js'
import { readGscReport } from './gsc-report.js'
import { readGscAiPages, readGscSurfaces } from './gsc-surfaces.js'
import { parseGbpMetricsDays, readGbpDailyMetrics } from './gbp-daily-metrics.js'
import { buildGbpSummary, computeFreshness } from './gbp-summary.js'
import {
  mergeGscDailyTotalsWithFallback, readGscDailyTotals,
  readGscQueryTotalsPage,
  readEarliestGscDataDate, readEarliestGscQueryDataDate, readLatestGscDataDate,
  resolveGscRequestWindow, resolveGscWindowRange, resolveGscWindowDays, type GscWindowRange,
} from './gsc-totals.js'
import { assertNotProjectScoped, requireAdminSession, requirePaidReadScope, isInstanceAdministrator, requireGooglePropertyDiscovery, requireInstanceAdministrator } from './auth.js'
import type { Ga4CredentialStore } from './ga.js'
import { moveGaHistory, projectsSharingGoogleConnection, readGa4Properties } from './ga-property-data.js'
import { changeSearchSite, claimSearchSite, isSameSearchSite } from './search-site-change.js'
import { madeByAnotherProject, ownsConnectionAlone, reconnectProject, resolveProject, syncRunTrigger, writeAuditLog } from './helpers.js'
import type { ScheduledSyncClaim } from './helpers.js'
import { isSameGrant, listReusableSignIns, reusableSource, signInReuse } from './google-sign-in-reuse.js'
import { startRouteOutcome } from './feature-outcome.js'
import { verifySignedGoogleOAuthState } from './google-oauth-state.js'
import { createPkcePair, escapeHtml, PendingOAuthFlows } from './oauth-flow.js'
import {
  connectionRoute,
  googleConnectionMethod,
  oauthStateAttribution,
  startConnectionAttempt,
  telemetryRead,
  unverifiedOAuthStateField,
  type ConnectionAttempt,
} from './connection-telemetry.js'

const GOOGLE_INTEGRATIONS = { gsc: 'gsc', ga4: 'ga4', gbp: 'gbp' } as const

/** The Search Console connection has no property chosen, so nothing can be read or submitted for it. */
function gscPropertyNotSet(projectName: string) {
  const project = shellQuote(projectName)
  const remediation = "Pick one in the project's Search Console section and choose Save property. "
    + `From the CLI: \`canonry google properties ${project}\` lists them, then \`canonry google set-property ${project} <url>\`.`
  return validationError(`No GSC property configured for this connection. ${remediation}`, { reason: 'gsc-property-not-set', remediation })
}

/** A read-only Search Console grant cannot submit sitemaps; reconnecting asks for the full scope. */
function gscReadOnlyScope(projectName: string) {
  const remediation = connectSteps('gsc', projectName, { reconnect: true })
  return validationError(
    `This GSC connection has the read-only webmasters scope, which cannot submit sitemaps; a new connection asks for the full scope. ${remediation}`,
    { reason: 'gsc-scope-read-only', remediation },
  )
}

/** The outcome integration a Google connection type names, or undefined for anything else. */
function googleIntegration(type: unknown): (typeof GOOGLE_INTEGRATIONS)[keyof typeof GOOGLE_INTEGRATIONS] | undefined {
  return typeof type === 'string' && Object.hasOwn(GOOGLE_INTEGRATIONS, type)
    ? GOOGLE_INTEGRATIONS[type as keyof typeof GOOGLE_INTEGRATIONS]
    : undefined
}

/**
 * The window to REPORT, given what the caller actually asked for.
 *
 * An explicit bound always wins over the label's computed one. The two are only
 * combined when the result is a real, forward range; otherwise the computed
 * side is dropped to `null`, because a caller reading `2030-01-01 to
 * 2026-01-06` would be told the data covers a period that runs backwards.
 */
export function resolveReportedWindow(
  resolved: GscWindowRange,
  startDate: string | undefined,
  endDate: string | undefined,
): GscWindowRange {
  const start = startDate ?? resolved.startDate
  const end = endDate ?? resolved.endDate
  if (start === null || end === null || start <= end) {
    return { ...resolved, startDate: start, endDate: end }
  }
  // Reversed, and only ONE side is the caller's (a fully explicit reversed pair
  // is already refused by `assertForwardRange` before we get here). Drop the
  // computed opposite: absent is honest about being unspecified, reversed is
  // not.
  return {
    ...resolved,
    startDate: startDate ? start : null,
    endDate: endDate ? end : null,
  }
}

/**
 * Refuse a caller-supplied range that runs backwards.
 *
 * Answering it with an empty result would be technically true and useless: the
 * caller asked for a period that does not exist, and every route taking
 * explicit bounds should say so rather than return zeros.
 */
export function assertForwardRange(startDate?: string, endDate?: string): void {
  for (const [field, value] of [['startDate', startDate], ['endDate', endDate]] as const) {
    if (value === undefined) continue
    const parsed = /^\d{4}-\d{2}-\d{2}$/.test(value)
      ? new Date(`${value}T00:00:00Z`)
      : null
    if (parsed === null || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) {
      throw validationError(`Invalid ${field} "${value}". Expected a calendar date as YYYY-MM-DD.`)
    }
  }
  if (startDate && endDate && startDate > endDate) {
    throw validationError(`startDate "${startDate}" is after endDate "${endDate}".`)
  }
}

/**
 * Today's date on Search Console's own reporting calendar.
 *
 * GSC buckets by Pacific Time, so a UTC `toISOString().slice(0, 10)` names the
 * wrong day between 00:00 and 08:00 UTC and would misreport freshness by a
 * full day for a third of the clock.
 */
function gscToday(): string {
  return formatIsoDateInTimeZone(new Date().toISOString(), GSC_REPORTING_TIME_ZONE)
}
import {
  getAuthUrl,
  getSignInServiceUrl,
  type GoogleClient,
  exchangeCode,
  refreshAccessToken, commitGoogleTokenRefresh,
  listSites,
  listSitemaps,
  submitSitemap,
  inspectUrl as gscInspectUrl,
  publishUrlNotification,
  GSC_SCOPE,
  INDEXING_SCOPE,
  INDEXING_API_DAILY_LIMIT,
  INDEXING_API,
  GoogleApiError,
  GoogleAuthError,
  describeGoogleFailure, disabledSearchConsoleApi, googleAuthErrorStatus, googleRefreshRepair,
  GSC_REPORTING_TIME_ZONE,
} from '@canonry/canonry-integration-google'
import { GA4_SCOPE } from '@canonry/canonry-integration-google-analytics'
import {
  GBP_SCOPE,
  GbpApiError,
  listAccounts as gbpListAccounts,
  listLocations as gbpListLocations,
  formatStorefrontAddress,
  buildLocationProfileFields,
} from '@canonry/canonry-integration-google-business-profile'

const GOOGLE_OAUTH_COMPLETE_MESSAGE = 'canonry:google-oauth-complete'

/** A connection is removed only from the project that made it. Another project gets this instead. */
export function googleConnectionOwnedElsewhere(type: GoogleConnectionType) {
  return validationError(
    `This Google ${type.toUpperCase()} connection is owned by a different project. Disconnect from the owning project instead.`,
  )
}

/**
 * Connecting from another project gets this. It never asks for a disconnect:
 * that takes the saved data away from every project on the domain.
 */
function googleConnectedElsewhere(type: GoogleConnectionType): string {
  const again = type === 'gbp' ? 'Connect again from that project instead.' : googleReconnectSteps(type, null)
  return `This Google ${type.toUpperCase()} connection is owned by a different project. ${again}`
}

export function googleOAuthDisconnectShouldRevoke(
  hasExistingConnection: boolean,
  isAdmin: boolean,
  sharingProjectCount: number,
): boolean {
  return hasExistingConnection || isAdmin || sharingProjectCount <= 1
}

function resolveGoogleOAuthRedirectUri(
  request: FastifyRequest,
  projectName: string,
  publicUrl: unknown,
  opts: GoogleRoutesOptions,
): string {
  if (publicUrl !== undefined && typeof publicUrl !== 'string') {
    throw validationError('publicUrl must be a valid HTTP or HTTPS URL.')
  }
  const configuredBase = publicUrl || opts.publicUrl
  let redirectUri: string
  if (configuredBase) {
    let base: URL
    try {
      base = new URL(configuredBase)
    } catch {
      throw validationError('publicUrl must be a valid HTTP or HTTPS URL.')
    }
    if ((base.protocol !== 'http:' && base.protocol !== 'https:') || base.search || base.hash || base.username || base.password) {
      throw validationError('publicUrl must be an HTTP or HTTPS origin or base path without query, hash, or credentials.')
    }
    redirectUri = configuredBase.replace(/\/$/, '') + '/api/v1/google/callback'
  } else {
    const protoHeader = request.headers['x-forwarded-proto']
    const firstProto = (Array.isArray(protoHeader) ? protoHeader[0] : protoHeader)?.split(',')[0]?.trim().toLowerCase()
    const proto = firstProto === 'https' || firstProto === 'http' ? firstProto : 'http'
    const host = request.headers.host ?? 'localhost:4100'
    redirectUri = `${proto}://${host}${opts.routePrefix ?? '/api/v1'}/projects/${encodeURIComponent(projectName)}/google/callback`
  }

  let parsedRedirect: URL
  try {
    parsedRedirect = new URL(redirectUri)
  } catch {
    throw validationError('Invalid redirect URI for Google OAuth.')
  }
  if (parsedRedirect.protocol !== 'http:' && parsedRedirect.protocol !== 'https:') {
    throw validationError('Invalid redirect URI protocol for Google OAuth.')
  }
  return redirectUri
}

/** The app that asked and the PKCE verifier. The callback uses these, even if Settings changed meanwhile. */
interface GoogleSignInContext {
  googleApp: GoogleApp
  codeVerifier: string
}

/** Google's pending sign-ins, shared with the sibling routes that disconnect one of its connections. */
export function createPendingGoogleOAuthFlows(): PendingOAuthFlows<GoogleConnectionType, GoogleSignInContext> {
  return new PendingOAuthFlows(['gsc', 'ga4', 'gbp'], { name: 'Google', cookiePrefix: 'canonry_google_oauth_' })
}

export function googleOAuthSuccessHtml(type: GoogleConnectionType): string {
  const message = JSON.stringify({
    type: GOOGLE_OAUTH_COMPLETE_MESSAGE,
    connectionType: type,
  })

  return `<html><body style="font-family:system-ui;text-align:center;padding:60px">
    <h2>Connected successfully!</h2>
    <p>Google ${type.toUpperCase()} has been linked to your domain.</p>
    <p style="color:#888">This window closes automatically.</p>
    <script>
      if (window.opener && !window.opener.closed) {
        window.opener.postMessage(${message}, '*')
        window.close()
      }
    </script>
  </body></html>`
}

/**
 * Does a URL sit on the project's canonical host?
 *
 * The Indexing API only accepts URLs on the exact verified host, so a
 * subdomain is as unusable as an unrelated domain even when a `sc-domain:`
 * property covers it. Shared by the request-indexing gather step and its
 * validation so the two can never disagree about what "on the domain" means.
 * `www.` is stripped on both sides; an unparseable URL is not on the domain.
 */
function isOnProjectDomain(url: string, projectDomain: string): boolean {
  const urlHost = hostOf(url)
  const projectHost = hostOf(projectDomain)
  return urlHost !== null && projectHost !== null && urlHost === projectHost
}

/**
 * The addresses that bulk indexing sends to Google, newest inspections first.
 * Coverage counts pages, but Google is asked about addresses: two queries of
 * one path can be two real pages, so only http and https are merged here.
 */
function unindexedAddresses(allInspections: (typeof gscUrlInspections.$inferSelect)[], domain: string) {
  const latestByUrl = new Map<string, typeof allInspections[number]>()
  for (const row of allInspections) {
    const key = row.url.replace(/^http:\/\//, 'https://')
    const existing = latestByUrl.get(key)
    if (!existing || (existing.url.startsWith('http://') && row.url.startsWith('https://'))) latestByUrl.set(key, row)
  }
  // Site migrations and domain properties can leave inspections on other hosts.
  const projectDomain = normalizeProjectDomain(domain)
  const indexingUrls: string[] = []
  let skippedOtherHost = 0
  for (const row of latestByUrl.values()) {
    if (row.indexingState === 'INDEXING_ALLOWED') continue
    if (isOnProjectDomain(row.url, projectDomain)) indexingUrls.push(row.url)
    else skippedOtherHost++
  }
  return { indexingUrls, skippedOtherHost }
}

/**
 * Scopes requested per connection type. Centralized so all OAuth surface
 * (connect + callback + token refresh) speaks the same language. Add new
 * connection types here, not as inline ternaries.
 */
function scopesForConnectionType(type: GoogleConnectionType): string[] {
  switch (type) {
    case 'gsc': return [GSC_SCOPE, INDEXING_SCOPE]
    case 'ga4': return [GA4_SCOPE]
    case 'gbp': return [GBP_SCOPE]
  }
}

export interface GoogleConnectionRecord {
  /** Rotated on OAuth consent, including a reconnect that reuses the refresh token. */
  grantId?: string
  domain: string
  connectionType: GoogleConnectionType
  propertyId?: string | null
  sitemapUrl?: string | null
  accessToken?: string
  refreshToken?: string | null
  tokenExpiresAt?: string | null
  /** The Google app that signed in, and the only one that can refresh the token. Absent on older rows, which used the saved app. */
  googleApp?: GoogleApp
  scopes?: string[]
  /**
   * Project ID that first established this connection. `null`/`undefined` on
   * legacy rows written before the column existed — treated as "unowned" so
   * the first new connect call can claim them. The OAuth callback refuses to
   * overwrite a row whose owner doesn't match the requesting project, and the
   * DELETE route refuses to remove one for the same reason.
   */
  createdByProjectId?: string | null
  gbpAccountName?: string | null
  createdAt: string
  updatedAt: string
}

export function assertWebsiteSelection(type: string, propertyId: string | null | undefined) {
  if (type !== 'gsc' || propertyId == null) return
  if (typeof propertyId === 'string') {
    if (isGscPlatformProperty(propertyId.trim().toLowerCase())) {
      throw validationError('Select a website for Search Console sync. Use google report --site-url to read a platform profile.')
    }
    // Validate the format while preserving the provider's exact property identifier.
    if (!/[\s\\?#\p{Cc}]|%(?![\da-f]{2})/iu.test(propertyId)) {
      if (/^\d+$/.test(propertyId)) return
      if (propertyId.startsWith('sc-domain:')) {
        if (normalizeHostname(propertyId.slice('sc-domain:'.length))?.includes('.')) return
      } else if (/^https?:\/\/[^/]/i.test(propertyId) && searchSiteUrl(propertyId)) return
    }
  }
  throw validationError('Select a valid Search Console website. Copy its exact property ID from Google properties.')
}

export function retainedGscSitemap(connection: GoogleConnectionRecord | undefined, propertyId: string | null): string | null {
  if (!connection?.sitemapUrl) return null
  return !propertyId || isSitemapOwnedByProperty(connection.sitemapUrl, propertyId, connection.domain)
    ? connection.sitemapUrl
    : null
}

/** Public connection fields only. Tokens stay in the connection store. */
function googleConnectionDto(connection: GoogleConnectionRecord) {
  return {
    id: `${connection.domain}:${connection.connectionType}`,
    domain: connection.domain,
    connectionType: connection.connectionType,
    propertyId: connection.propertyId ?? null,
    sitemapUrl: connection.sitemapUrl ?? null,
    grantId: connection.grantId,
    googleApp: connection.googleApp ?? GoogleApps.own,
    scopes: connection.scopes ?? [],
    createdAt: connection.createdAt,
    updatedAt: connection.updatedAt,
  }
}

export interface GoogleConnectionStore {
  listConnections: (domain: string) => GoogleConnectionRecord[]
  getConnection: (domain: string, connectionType: GoogleConnectionType) => GoogleConnectionRecord | undefined
  upsertConnection: (connection: GoogleConnectionRecord) => GoogleConnectionRecord
  updateConnection: (
    domain: string,
    connectionType: GoogleConnectionType,
    patch: Partial<Omit<GoogleConnectionRecord, 'domain' | 'connectionType' | 'createdAt'>>,
  ) => GoogleConnectionRecord | undefined
  deleteConnection: (domain: string, connectionType: GoogleConnectionType) => boolean
}

export interface GoogleRoutesOptions {
  claimScheduledSync?: ScheduledSyncClaim
  /** The app saved in Settings. */
  getGoogleAuthConfig?: () => { clientId?: string; clientSecret?: string }
  /** The address of the service that signs in with Canonry's own Google app. Without it, only the saved app can. */
  googleSignInService?: string
  /** What that app may read here (`canonryGoogleAppSources`). Defaults to the sources that Google approved. */
  googleSignInSources?: readonly GoogleConnectionType[]
  googleConnectionStore?: GoogleConnectionStore
  /**
   * GA4 service-account connections. A project's service account outranks the
   * domain's OAuth `ga4` connection, so a write to that connection reads it to
   * tell which projects actually change GA4 property.
   */
  ga4CredentialStore?: Ga4CredentialStore
  googleStateSecret?: string
  publicUrl?: string
  onGscSyncRequested?: (runId: string, projectId: string, opts?: { days?: number; full?: boolean }) => void
  onInspectSitemapRequested?: (runId: string, projectId: string, opts?: { sitemapUrl?: string }) => void
  onGbpSyncRequested?: (runId: string, projectId: string, opts?: { locationNames?: string[]; daysOfMetrics?: number; monthsOfKeywords?: number }) => void
  /** API route prefix (default: '/api/v1') */
  routePrefix?: string
  /** Shared pending-flow store so sibling routes (e.g. GA4 disconnect) can revoke in-flight Google OAuth starts. */
  pendingOAuthFlows?: PendingOAuthFlows<GoogleConnectionType, GoogleSignInContext>
}

async function getValidToken(
  store: GoogleConnectionStore,
  domain: string,
  connectionType: GoogleConnectionType,
  client: GoogleClient,
): Promise<{ accessToken: string; connectionId: string; propertyId: string | null }> {
  const conn = store.getConnection(domain, connectionType)

  if (!conn) {
    throw notFound('Google connection', connectionType)
  }

  if (!conn.accessToken || !conn.refreshToken) {
    throw validationError('Google connection is incomplete — please reconnect')
  }

  const expiresAt = conn.tokenExpiresAt ? new Date(conn.tokenExpiresAt).getTime() : 0
  const fiveMinutes = 5 * 60 * 1000
  if (Date.now() > expiresAt - fiveMinutes) {
    // Some stores update records in place. Snapshot the grant before releasing control to Google.
    const before = { ...conn }
    const tokens = await refreshAccessToken(client, conn.refreshToken)
    const updated = commitGoogleTokenRefresh(before, store.getConnection(domain, connectionType), tokens,
      patch => store.updateConnection(domain, connectionType, patch))
    return { ...updated, connectionId: `${domain}:${connectionType}` }
  }

  return {
    accessToken: conn.accessToken,
    connectionId: `${domain}:${connectionType}`,
    propertyId: conn.propertyId ?? null,
  }
}

/**
 * The refusal for a token refresh that trying again cannot fix, or null (see
 * `googleRefreshRepair`). Pass `forbidden`, or the 4xx factory the route
 * already refuses with. Never a 401, which ends the caller's own session, or
 * a 5xx, which tells an agent to try again.
 */
export function googleRefreshRefusal(
  err: unknown,
  signIn: GoogleSignIn,
  context: string,
  reconnectFrom: string | null,
  factory: (message: string, details: Record<string, unknown>) => AppError = forbidden,
  details?: Record<string, unknown>,
): AppError | null {
  const repair = googleRefreshRepair(err, signIn, reconnectFrom)
  if (!repair || !(err instanceof GoogleAuthError)) return null
  return factory(googleRepairText(repair, context), {
    ...details, reason: `${signIn}-reconnect`, upstreamStatus: googleAuthErrorStatus(err), remediation: repair.remediation,
  })
}

/** Why a Search Console call failed, read from the error before it becomes an API error. */
function gscOutcomeFailure(err: unknown): ReturnType<typeof classifyOutcomeError> {
  const classified = classifyOutcomeError(err)
  if (err instanceof AppError && (err.code === 'NOT_FOUND' || err.code === 'VALIDATION_ERROR')) {
    return { ...classified, reasonCode: OutcomeReasonCodes.NOT_CONNECTED }
  }
  if (err instanceof GoogleAuthError) {
    const status = googleAuthErrorStatus(err)
    const reasonCode = status === 429
      ? OutcomeReasonCodes.RATE_LIMITED
      : status !== null && status >= 500 ? OutcomeReasonCodes.HTTP_5XX : OutcomeReasonCodes.INVALID_CREDENTIALS
    return { ...classified, reasonCode }
  }
  if (err instanceof GoogleApiError && err.status === 404) return { ...classified, reasonCode: OutcomeReasonCodes.PROPERTY_NOT_FOUND }
  return classified
}

/**
 * Map a failure from a LIVE Google Search Console call into a canonry AppError.
 *
 * The GSC proxy routes (`/google/properties`, `/google/gsc/sitemaps`, …) are a
 * gateway: canonry calls Google on the operator's behalf, so a Google failure
 * is the UPSTREAM's fault, not a canonry-auth failure. The mapping is chosen so
 * the HTTP status carries the right *actionability* signal to every client:
 *
 *   - A config problem that the operator must fix and that a retry will NOT
 *     resolve (Search Console API not enabled, no property access, revoked
 *     credentials) → `forbidden` (403, FORBIDDEN). Non-retryable → CLI exit
 *     code 1 (user error). The dashboard renders these inline; it only forces
 *     logout on a genuine canonry 401, never on a FORBIDDEN carrying a provider
 *     message, so a Google permission error no longer boots the operator.
 *   - A transient upstream failure a retry MIGHT fix (a rate limit, a 5xx) →
 *     `providerRateLimited` / `providerError`, both 502 PROVIDER_ERROR.
 *     Retryable → CLI exit 2. A rate limit is tested before the 403 branch:
 *     Google answers some (`rateLimitExceeded`, a quota) with 403, and those
 *     are not an access problem to reconnect for.
 *
 * Crucially this NEVER returns 401: a leaked Google 401 would be
 * indistinguishable from a canonry session expiry and would log the operator
 * out. AppErrors raised before the network call (e.g. `notFound` /
 * `validationError` from `getValidToken`) are genuine canonry-side errors and
 * pass through unchanged.
 */
function gscErrorToAppError(err: unknown, context: string, reconnectFrom: string | null): AppError {
  if (err instanceof AppError) return err

  if (err instanceof GoogleApiError) {
    const disabled = disabledSearchConsoleApi(err)
    if (!disabled && err.status < 500 && isRateLimitError(err)) {
      return providerRateLimited(
        `${context}: Google Search Console is rate-limiting this connection. Try again later.`,
        { upstreamStatus: err.status },
      )
    }
    if (err.status === 403) {
      if (disabled) {
        // The most common live failure with the operator's own Google app. The
        // links are fields too, so the dashboard can show them as buttons.
        const repair = googleApiDisabledRepair(disabled)
        const { projectNumber, enableUrl } = disabled
        return forbidden(googleRepairText(repair, context), {
          reason: 'gsc-api-disabled', upstreamStatus: 403, projectNumber, enableUrl,
          indexingApiUrl: googleApiEnableUrl(INDEXING_API.service, projectNumber),
          remediation: repair.remediation,
        })
      }
      return forbidden(
        `${context}: the connected Google account does not have access to a verified Search Console property `
          + 'for this domain. Connect the account that owns the property.',
        { reason: 'gsc-no-property-access', upstreamStatus: 403 },
      )
    }
    if (err.status === 401) {
      const remediation = googleReconnectSteps('gsc', reconnectFrom)
      return forbidden(
        `${context}: the Google connection has expired or was revoked. ${remediation}`,
        { reason: 'gsc-reconnect', upstreamStatus: 401, remediation },
      )
    }
    return providerError(`${context}: ${err.message}`, { upstreamStatus: err.status })
  }

  if (err instanceof GoogleAuthError) {
    // A 4xx is a non-retryable reconnect signal, and invalid_grant says why:
    // the sign-in ended. A 429 is a rate limit; anything else is treated as a
    // transient upstream error.
    const refused = googleRefreshRefusal(err, 'gsc', context, reconnectFrom)
    if (refused) return refused
    const status = googleAuthErrorStatus(err)
    if (status === 429) {
      return providerRateLimited(
        `${context}: Google is rate-limiting token refreshes for this connection. Try again later.`,
        { upstreamStatus: 429 },
      )
    }
    return providerError(
      `${context}: ${err.message}. Reconnect Google Search Console if this persists.`,
      status != null ? { upstreamStatus: status } : undefined,
    )
  }

  return providerError(`${context}: ${describeError(err)}`)
}

/**
 * Every synced Business Profile table keyed by project and location. Disconnect
 * and an account switch clear them for a project, and a deselect for one
 * location. A test fails when a table with a location column is missing here.
 */
export const GBP_LOCATION_DATA_TABLES = [
  gbpDailyMetrics,
  gbpKeywordImpressions,
  gbpKeywordMonthly,
  gbpPlaceActions,
  gbpLodgingSnapshots,
  gbpAttributesSnapshots,
  gbpPlaceDetails,
  gbpReviews,
  gbpReviewRatings,
] as const

export async function googleRoutes(app: FastifyInstance, opts: GoogleRoutesOptions) {
  // State signing is the only thing keeping an attacker from forging an OAuth
  // callback that lands a connection on an account they control — there is no
  // safe "default" secret. Three states:
  //
  //   - undefined: operator hasn't wired Google at all. Skip route
  //     registration with a warning; Google endpoints respond 404, no attack
  //     surface. Cloud (apps/api) inherits this when GOOGLE_STATE_SECRET is
  //     unset — secure default.
  //
  //   - empty string OR the legacy literal 'insecure-default-secret': active
  //     misconfiguration. Throw at registration so the operator catches it at
  //     boot.
  //
  //   - any other value: register normally.
  if (opts.googleStateSecret === undefined) {
    app.log.warn(
      'googleStateSecret is not configured — Google OAuth routes will not be registered. Set GOOGLE_STATE_SECRET to enable Google integrations.',
    )
    return
  }
  if (opts.googleStateSecret === '') {
    throw new Error(
      'googleStateSecret is empty. Set a non-empty secret (e.g. `openssl rand -hex 32`) via the GOOGLE_STATE_SECRET environment variable.',
    )
  }
  if (opts.googleStateSecret === 'insecure-default-secret') {
    throw new Error(
      'googleStateSecret is set to the legacy insecure default. Generate a real secret (e.g. `openssl rand -hex 32`) and set GOOGLE_STATE_SECRET.',
    )
  }
  const stateSecret = opts.googleStateSecret
  const pendingOAuthFlows = opts.pendingOAuthFlows ?? createPendingGoogleOAuthFlows()

  await gbpLocalPostsRoutes(app, {
    token: async domain => {
      const store = opts.googleConnectionStore
      const auth = opts.getGoogleAuthConfig?.()
      if (!store || !auth?.clientId || !auth.clientSecret) throw validationError('Google connection is not configured.')
      return (await getValidToken(store, domain, 'gbp', { clientId: auth.clientId, clientSecret: auth.clientSecret })).accessToken
    },
    captureReviewGrant: domain => {
      const store = requireConnectionStore()
      const before = { ...store.getConnection(domain, 'gbp') }
      return token => {
        const current = store.getConnection(domain, 'gbp')
        return !!current?.refreshToken && current.accessToken === token && current.refreshToken === before.refreshToken &&
          current.grantId === before.grantId && current.createdAt === before.createdAt &&
          current.createdByProjectId === before.createdByProjectId && current.gbpAccountName === before.gbpAccountName
      }
    },
  })

  /** The client of the app saved in Settings, or null when there is none. */
  function ownClient() {
    const { clientId, clientSecret } = opts.getGoogleAuthConfig?.() ?? {}
    return clientId && clientSecret ? { clientId, clientSecret } : null
  }

  /** The client of one Google app for one source, or null when this server does not have it. */
  function googleClient(googleApp: GoogleApp, type: GoogleConnectionType): GoogleClient | null {
    if (googleApp === GoogleApps.own) return ownClient()
    return opts.googleSignInService && (opts.googleSignInSources ?? CANONRY_GOOGLE_APP_SOURCES).includes(type) ? { signInService: opts.googleSignInService } : null
  }

  /** The client of the app that a source's connection signed in with. */
  function requireGoogleClient(domain: string, type: GoogleConnectionType) {
    const connection = opts.googleConnectionStore?.getConnection(domain, type)
    const googleApp = googleAppOfConnection(connection !== undefined, connection?.googleApp, ownClient() !== null)
    const client = googleClient(googleApp, type)
    if (client) return client
    throw connection && googleApp === GoogleApps.canonry ? builtInGoogleSignInOff(type) : googleOAuthNotConfigured(type)
  }

  function requireConnectionStore(): GoogleConnectionStore {
    if (opts.googleConnectionStore) return opts.googleConnectionStore
    throw validationError('Google auth storage is not configured for this deployment')
  }

  // A connection is a domain-wide setting. A project key may change only its
  // own unshared one, including when a sibling appears during discovery.
  function requireConnectionAuthority(
    request: FastifyRequest, project: { id: string; canonicalDomain: string }, connection?: GoogleConnectionRecord,
  ) {
    if (!ownsConnectionAlone(app.db, project, connection)) requireInstanceAdministrator(request)
  }

  // The grant is keyed by exact domain. Only the owner can remove it, and
  // affecting another project also requires instance-wide authority.
  function disconnectProjects(
    request: FastifyRequest, project: { id: string; canonicalDomain: string }, connection: GoogleConnectionRecord, confirmShared?: string,
  ) {
    if (madeByAnotherProject(app.db, project, connection)) throw googleConnectionOwnedElsewhere(connection.connectionType)
    requireConnectionAuthority(request, project, connection)
    const sharing = projectsSharingGoogleConnection(app.db, project.canonicalDomain)
    if (connection.connectionType === 'gbp' && sharing.length > 1) {
      // Bind approval to the exact projects shown and the grant. Recheck it
      // synchronously on both DELETE routes before changing either store.
      sharing.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
      const affectedProjects = sharing.map(row => row.name)
      const expected = crypto.createHash('sha256').update(JSON.stringify([
        project.id, project.canonicalDomain, connection.grantId, connection.createdAt, connection.createdByProjectId, sharing,
      ])).digest('hex')
      if (confirmShared !== expected) {
        const remediation = `After approval, retry with confirmShared=${expected} (CLI --confirm-shared ${expected}).`
        throw validationError(
          `Disconnecting Google Business Profile permanently clears locations, reviews and metrics for all these projects: ${affectedProjects.join(', ')}. ${remediation}`,
          { reason: 'gbp-shared-disconnect-unconfirmed', affectedProjects, confirmShared: expected, remediation },
        )
      }
    } else if (confirmShared !== undefined) {
      throw validationError('This confirmation does not match a shared Business Profile connection. Check the connection before retrying.')
    }
    return sharing
  }

  // A write to a domain's OAuth `ga4` connection can move every project on
  // that domain to another GA4 property, or to none. Read where each stands
  // first, so `moveGaHistory` can put away the rows of the ones that moved.
  function ga4PropertiesBefore(type: string, domain: string) {
    return type === 'ga4' ? readGa4Properties(opts, projectsSharingGoogleConnection(app.db, domain)) : []
  }

  function changeConnection<T>(
    type: string, domain: string, previous: string | null | undefined, next: string | null | undefined,
    write: (tx: Parameters<Parameters<typeof app.db.transaction>[0]>[0]) => T, actor = 'api',
  ): T {
    return type === 'gsc' ? changeSearchSite(app.db, 'google', domain, previous, next, write, actor) : app.db.transaction(write)
  }

  /** Save a Google sign-in as this website's own connection. It keeps the chosen property unless a new one comes with it. */
  function saveGrant(
    store: GoogleConnectionStore,
    project: { id: string; canonicalDomain: string },
    type: GoogleConnectionType,
    grant: Pick<GoogleConnectionRecord, 'accessToken' | 'refreshToken' | 'googleApp' | 'tokenExpiresAt' | 'scopes'>,
    { existing, propertyId, actor, reusedFrom }: { existing: GoogleConnectionRecord | undefined; propertyId?: string; actor: 'oauth' | 'api'; reusedFrom?: string },
  ): GoogleConnectionRecord {
    const domain = project.canonicalDomain
    const now = new Date().toISOString()
    const ga4Before = ga4PropertiesBefore(type, domain)
    const nextPropertyId = propertyId ?? existing?.propertyId ?? null
    return changeConnection(type, domain, existing?.propertyId, nextPropertyId, (tx) => {
      const saved = store.upsertConnection({
        domain,
        connectionType: type,
        propertyId: nextPropertyId,
        ...(type === 'gsc' ? { sitemapUrl: retainedGscSitemap(existing, nextPropertyId) } : {}),
        grantId: crypto.randomUUID(),
        ...grant,
        createdByProjectId: project.id,
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
      })
      moveGaHistory(tx, opts, ga4Before, actor)
      writeAuditLog(tx, {
        projectId: null,
        actor,
        action: 'google.connected',
        entityType: 'google_connection',
        entityId: type,
        diff: { domain, type, propertyId, ...(reusedFrom ? { reusedFrom } : {}) },
      })
      return saved
    }, actor)
  }

  // GET /projects/:name/google/connections
  app.get<{ Params: { name: string } }>('/projects/:name/google/connections', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const conns = opts.googleConnectionStore?.listConnections(project.canonicalDomain) ?? []
    return conns.map(googleConnectionDto)
  })

  // POST /projects/:name/google/connect
  app.post<{
    Params: { name: string }
    Body: { type: string; propertyId?: string; publicUrl?: string }
  }>('/projects/:name/google/connect', connectionRoute(app, (request) => {
    const integration = googleIntegration((request.body as { type?: unknown } | undefined)?.type)
    return integration ? { integration, action: 'connect' } : undefined
  }, async (request, reply, attempt) => {
    // Business Profile connects through this route too (`canonry gbp connect`),
    // so the next step names the source the request was for. A type this
    // route refuses below reads as Search Console, its default.
    const source = googleIntegration((request.body as { type?: unknown } | undefined)?.type) ?? 'gsc'
    const ownApp = ownClient()
    const service = googleClient(GoogleApps.canonry, source) ? opts.googleSignInService : undefined
    if (!ownApp && !service) throw googleOAuthNotConfigured(source)

    const { type, propertyId, publicUrl } = request.body ?? {}
    if (!type || (type !== 'gsc' && type !== 'ga4' && type !== 'gbp')) {
      throw validationError('type must be "gsc", "ga4", or "gbp"')
    }
    if (propertyId !== undefined && propertyId !== null && typeof propertyId !== 'string') {
      throw validationError('propertyId must be a string')
    }
    const selectedPropertyId = propertyId ?? undefined

    const project = resolveProject(app.db, request.params.name)
    if (telemetryRead(() => opts.googleConnectionStore?.getConnection(project.canonicalDomain, type), undefined)) attempt.update({ action: 'reauth' })
    const adminGrant = isInstanceAdministrator(request)
    const stored = opts.googleConnectionStore?.getConnection(project.canonicalDomain, type)
    // Nobody may take over the connection of a live project, so say it before the
    // consent screen. The callback checks again, because this can change meanwhile.
    if (madeByAnotherProject(app.db, project, stored)) {
      attempt.failed(undefined, 'ALREADY_CONNECTED')
      throw validationError(googleConnectedElsewhere(type))
    }
    if (!adminGrant) {
      if (type !== 'gbp' && selectedPropertyId !== undefined) throw forbidden('Selecting a Google property requires an instance administrator.')
      if (!ownsConnectionAlone(app.db, project, stored)) {
        throw forbidden('Authorizing a Google connection that another project uses, or that a deleted or moved project left, requires an instance administrator.')
      }
    }

    assertWebsiteSelection(type, selectedPropertyId)

    const redirectUri = resolveGoogleOAuthRedirectUri(request, request.params.name, publicUrl, opts)

    const chosen = googleAppForSignIn(ownApp !== null, service !== undefined, isGoogleSignInReturnAddress(redirectUri))
    // An address the one-click sign-in cannot use is still a one-click attempt.
    const method = googleConnectionMethod(chosen === GoogleApps.own ? chosen : GoogleApps.canonry)
    attempt.update({ method })
    const pkce = createPkcePair()
    let authorizeUrl: (state: string) => string
    if (chosen === GoogleApps.own && ownApp) {
      authorizeUrl = state => getAuthUrl(ownApp.clientId, redirectUri, scopesForConnectionType(type), state, pkce.challenge)
    } else if (chosen === GoogleApps.canonry && service) {
      // The service asks for read-only access and nothing more.
      authorizeUrl = state => getSignInServiceUrl(service, type, redirectUri, state, pkce.challenge)
    } else {
      throw googleSignInNeedsSafeAddress(source)
    }
    const authUrl = pendingOAuthFlows.start(request, reply, {
      project,
      type,
      propertyId: selectedPropertyId,
      redirectUri,
      callbackPath: `${(opts.routePrefix ?? '/api/v1').replace(/\/$/, '')}/google/callback`,
      instanceAdministrator: adminGrant,
      stateSecret,
      authorizeUrl,
      context: { googleApp: chosen, codeVerifier: pkce.verifier },
      method,
    })
    attempt.started()
    return { authUrl, redirectUri }
  }))

  type OAuthCallbackRequest = FastifyRequest<{ Querystring: { code?: string; state?: string; error?: string } }>

  // Shared OAuth callback handler — used by both legacy per-project and new shared routes
  async function handleOAuthCallback(request: OAuthCallbackRequest, reply: FastifyReply) {
    // An invalid or expired state still names its integration, read unverified for telemetry only.
    const verifiedState = request.query.state ? verifySignedGoogleOAuthState(request.query.state, stateSecret) : null
    const integration = googleIntegration(verifiedState?.type ?? unverifiedOAuthStateField(request.query.state, 'type'))
    const replacesConnection = integration && typeof verifiedState?.domain === 'string'
      && telemetryRead(() => opts.googleConnectionStore?.getConnection(verifiedState.domain as string, integration), undefined)
    const attempt = startConnectionAttempt(app, integration
      ? { integration, action: replacesConnection ? 'reauth' : 'connect', ...oauthStateAttribution(verifiedState) }
      : undefined)
    try {
      return await completeOAuthCallback(request, reply, attempt, verifiedState)
    } catch (err) {
      attempt.failed(err)
      throw err
    }
  }

  async function completeOAuthCallback(
    request: OAuthCallbackRequest,
    reply: FastifyReply,
    attempt: ConnectionAttempt,
    verifiedState: Record<string, unknown> | null,
  ) {
    reply.header('cache-control', 'no-store')
    reply.header('referrer-policy', 'no-referrer')

    const store = requireConnectionStore()

    const { code, state, error } = request.query
    if (error) {
      pendingOAuthFlows.abandon(request, reply, verifiedState)
      if (error === 'access_denied') attempt.cancelled('OAUTH_CANCELLED')
      else attempt.failed(undefined, 'AUTH_DENIED')
      const safeError = escapeHtml(String(error))
      const verifiedRedirectUri = typeof verifiedState?.redirectUri === 'string' ? verifiedState.redirectUri : null
      const errorHtml = error === 'redirect_uri_mismatch'
        ? `<html><body style="font-family:system-ui;padding:40px;max-width:600px;margin:0 auto">
            <h2 style="color:#ef4444">Redirect URI mismatch</h2>
            <p>Google rejected the OAuth callback because the redirect URI is not registered.</p>
            <p><strong>To fix this:</strong></p>
            <ol>
              <li>Go to the <a href="https://console.cloud.google.com/apis/credentials" target="_blank">Google Cloud Console → Credentials</a></li>
              <li>Click your OAuth 2.0 Client ID</li>
              <li>Under "Authorized redirect URIs", add:<br><code style="background:#1e1e1e;color:#e0e0e0;padding:4px 8px;border-radius:4px;display:inline-block;margin-top:4px">${escapeHtml(verifiedRedirectUri ?? 'Could not determine URI')}</code></li>
              <li>Click Save, then retry the connection</li>
            </ol>
            <p style="color:#888">You can close this tab.</p>
          </body></html>`
        : `<html><body style="font-family:system-ui;text-align:center;padding:60px">
            <h2>Authorization failed</h2><p>${safeError}</p><p style="color:#888">You can close this tab.</p>
          </body></html>`
      return reply.type('text/html').send(errorHtml)
    }

    if (!code || !state) {
      if (state) pendingOAuthFlows.abandon(request, reply, verifiedState)
      attempt.failed(undefined, state ? 'VALIDATION' : 'OAUTH_STATE_INVALID')
      return reply.status(400).send('Missing code or state parameter')
    }

    const stateData = verifiedState
    if (!stateData) {
      attempt.failed(undefined, 'OAUTH_STATE_INVALID')
      return reply.status(400).send('Invalid or tampered state parameter')
    }

    // Signed states minted before `projectId` was added to the payload carry
    // no owner binding. Reject them explicitly before pending-flow lookup.
    if (typeof stateData.projectId !== 'string' || stateData.projectId.length === 0) {
      attempt.failed(undefined, 'OAUTH_STATE_INVALID')
      return reply.status(400).send('Stale OAuth state — restart the connect flow.')
    }

    const parsedState = pendingOAuthFlows.parse(stateData)
    if (!parsedState) {
      attempt.failed(undefined, 'OAUTH_STATE_INVALID')
      return reply.status(400).send('Stale or invalid OAuth state — restart the connect flow.')
    }

    // Consume synchronously before the first await so concurrent or replayed
    // callbacks cannot exchange or persist a second code.
    const pending = pendingOAuthFlows.take(request, reply, parsedState)
    if (!pending) {
      attempt.failed(undefined, 'OAUTH_STATE_INVALID')
      return reply.status(400).send('OAuth state is unknown, expired, already used, or was opened in a different browser. Restart the connect flow.')
    }

    const { domain, type, propertyId, redirectUri, projectId, projectName } = parsedState
    const { googleApp, codeVerifier } = pending.context

    try {
      const client = googleClient(googleApp, type)
      if (!client) {
        attempt.failed(undefined, 'UNSUPPORTED')
        return reply.status(500).send('Google OAuth not configured')
      }
      // Re-resolve the initiating project at callback time and refuse the
      // attach if the project has been deleted or renamed-against-canonical
      // since the OAuth flow started. This blocks the most direct takeover
      // path — `PUT /projects/<attacker> { canonicalDomain: victim.com }` →
      // start OAuth → callback writes tokens under "victim.com" — by requiring
      // that the project ID in the signed state still maps to a project that
      // owns this canonical domain at attach time.
      const project = app.db
        .select()
        .from(projects)
        .where(eq(projects.id, projectId))
        .get()
      if (!project) {
        attempt.failed(undefined, 'NOT_FOUND')
        return reply.status(400).send('Project no longer exists. Restart the connect flow.')
      }
      if (project.canonicalDomain.toLowerCase() !== domain.toLowerCase()) {
        attempt.failed(undefined, 'OAUTH_STATE_INVALID')
        return reply
          .status(400)
          .send(
            `Project "${projectName}" canonical domain changed since this OAuth flow started. ` +
              `Expected "${domain}", got "${project.canonicalDomain}". Restart the connect flow.`,
          )
      }

      let tokens
      try {
        tokens = await exchangeCode(client, code, redirectUri, codeVerifier)
      } catch (err) {
        attempt.failed(err)
        const msg = describeError(err)
        return reply.type('text/html').send(
          `<html><body style="font-family:system-ui;padding:40px;max-width:600px;margin:0 auto">
            <h2 style="color:#ef4444">Token exchange failed</h2>
            <p>${escapeHtml(msg)}</p>
            <p><strong>Redirect URI used:</strong><br>
              <code style="background:#1e1e1e;color:#e0e0e0;padding:4px 8px;border-radius:4px">${escapeHtml(redirectUri)}</code>
            </p>
            ${googleApp === GoogleApps.canonry
              ? '<p>Go back to Canonry and connect again.</p>'
              : `<p>Ensure this URI is listed in your <a href="https://console.cloud.google.com/apis/credentials" target="_blank">Google Cloud Console</a> OAuth client's authorized redirect URIs.</p>`}
            <p style="color:#888">You can close this tab.</p>
          </body></html>`,
        )
      }

      // A disconnect or newer connect can happen while Google's token endpoint
      // is awaited. Do not let a superseded callback resurrect credentials.
      if (!pendingOAuthFlows.isCurrent(pending)) {
        attempt.failed(undefined, 'OAUTH_STATE_INVALID')
        return reply.status(400).send('This OAuth flow was replaced or disconnected. Restart the connect flow.')
      }

      const expiresAt = new Date(Date.now() + tokens.expires_in * 1000).toISOString()
      const existing = store.getConnection(domain, type)

      // Refuse to overwrite a connection owned by a different project. One
      // without an owner is claimable, such as a legacy row (NULL
      // `createdByProjectId`) or one whose project is gone; the first connect
      // to land on it sets the owner and locks future writes.
      if (madeByAnotherProject(app.db, { id: projectId, canonicalDomain: domain }, existing)) {
        attempt.failed(undefined, 'ALREADY_CONNECTED')
        return reply.status(403).send(googleConnectedElsewhere(type))
      }
      // Check after the remote token exchange. The project may have moved or another project may now share its connection.
      const sharing = projectsSharingGoogleConnection(app.db, domain)
      if (!sharing.some(other => other.id === projectId)) {
        attempt.failed(undefined, 'OAUTH_STATE_INVALID')
        return reply.status(400).send('The project or its domain changed. Restart Google authorization.')
      }
      if (!parsedState.instanceAdministrator && ((type !== 'gbp' && propertyId !== undefined)
        || !ownsConnectionAlone(app.db, { id: projectId, canonicalDomain: domain }, existing))) {
        attempt.failed(undefined, 'AUTH_DENIED')
        return reply.status(403).send('Selecting a property, or authorizing a connection that another project made or uses, requires an instance administrator. Restart Google authorization.')
      }

      assertWebsiteSelection(type, propertyId)
      // A project that takes a connection over never goes on with the token of
      // the Google account that signed in for the project before it.
      const takesOver = !!existing?.createdByProjectId && existing.createdByProjectId !== projectId
      // Google refreshes a token only for the app that asked for it.
      const changesApp = existing !== undefined && (existing.googleApp ?? GoogleApps.own) !== googleApp
      saveGrant(store, { id: projectId, canonicalDomain: domain }, type, {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token ?? (takesOver || changesApp ? null : existing?.refreshToken) ?? null,
        googleApp,
        tokenExpiresAt: expiresAt,
        scopes: tokens.scope?.split(' ') ?? [],
      }, { existing, propertyId, actor: 'oauth' })

      attempt.succeeded()
      return reply.type('text/html').send(googleOAuthSuccessHtml(type))
    } finally {
      pendingOAuthFlows.finish(pending)
    }
  }

  // GET /google/callback — shared OAuth redirect target (excluded from auth middleware)
  app.get<{
    Querystring: { code?: string; state?: string; error?: string }
  }>('/google/callback', { config: { skipInstanceAuth: true } }, async (request, reply) => {
    return handleOAuthCallback(request, reply)
  })

  // GET /projects/:name/google/callback — legacy per-project OAuth redirect (kept for backward compat)
  app.get<{
    Params: { name: string }
    Querystring: { code?: string; state?: string; error?: string }
  }>('/projects/:name/google/callback', { config: { skipInstanceAuth: true } }, async (request, reply) => {
    return handleOAuthCallback(request, reply)
  })

  // GET /projects/:name/google/connections/:type/sign-ins
  // Google accounts already connected for other websites. It names other
  // projects, so it is for administrators.
  app.get<{ Params: { name: string; type: string } }>('/projects/:name/google/connections/:type/sign-ins', async (request) => {
    requireInstanceAdministrator(request)
    const project = resolveProject(app.db, request.params.name)
    const type = reusableSource(request.params.type)
    return { signIns: listReusableSignIns(app.db, requireConnectionStore(), project, type, googleApp => googleClient(googleApp, type) !== null) }
  })

  // POST /projects/:name/google/connections/:type/reuse
  // Gives this website its own copy of a sign-in, so disconnecting either
  // website leaves the other connected. The person then chooses a property.
  app.post<{
    Params: { name: string; type: string }
    Body: { fromProject?: string }
  }>('/projects/:name/google/connections/:type/reuse', connectionRoute(app, (request) => {
    const integration = googleIntegration(request.params.type)
    return integration ? { integration, action: 'connect' } : undefined
  }, async (request, _reply, attempt) => {
    requireInstanceAdministrator(request)
    const type = reusableSource(request.params.type)
    const { fromProject } = request.body ?? {}
    if (typeof fromProject !== 'string' || !fromProject) throw validationError('fromProject is required')
    const store = requireConnectionStore()
    const name = GOOGLE_SOURCE_NAMES[type]

    const read = () => {
      const project = resolveProject(app.db, request.params.name)
      const source = resolveProject(app.db, fromProject)
      const from = store.getConnection(source.canonicalDomain, type)
      const existing = store.getConnection(project.canonicalDomain, type)
      const verdict = signInReuse(source.canonicalDomain === project.canonicalDomain, !!from?.refreshToken, madeByAnotherProject(app.db, project, existing))
      if (verdict === 'connected-elsewhere') attempt.failed(undefined, 'ALREADY_CONNECTED')
      if (verdict === 'no-sign-in') attempt.failed(undefined, 'NOT_CONNECTED')
      if (verdict !== 'allowed' || !from) {
        throw validationError(verdict === 'same-website'
          ? `"${source.name}" and "${project.name}" are the same website, so they already share one ${name} connection.`
          : verdict === 'connected-elsewhere' ? googleConnectedElsewhere(type)
            : `"${source.name}" has no Google sign-in for ${name}.`)
      }
      return { project, source, from: { ...from }, existing: existing && { ...existing } }
    }

    const before = read()
    attempt.update({ method: googleConnectionMethod(before.from.googleApp), ...(before.existing ? { action: 'reauth' as const } : {}) })
    const client = requireGoogleClient(before.source.canonicalDomain, type)
    try {
      // A sign-in that Google ended is refused here, before it replaces anything.
      await getValidToken(store, before.source.canonicalDomain, type, client)
    } catch (err) {
      if (err instanceof AppError) throw err
      const context = `Could not use the Google account from "${before.source.name}"`
      const refused = googleRefreshRefusal(err, type, context, reconnectProject(app.db, before.source, before.from))
      if (refused) throw refused
      if (err instanceof GoogleAuthError && googleAuthErrorStatus(err) === 429) {
        throw providerRateLimited(`${context}: Google is rate-limiting this connection. Try again later.`, { upstreamStatus: 429 })
      }
      throw providerError(`${context}: ${describeError(err)}`)
    }

    // Either website may have signed in again or disconnected while Google answered.
    const now = read()
    if (now.project.id !== before.project.id || now.project.canonicalDomain !== before.project.canonicalDomain
      || !isSameGrant(before.from, now.from) || !isSameGrant(before.existing, now.existing)) {
      throw operationInProgress('A Google connection changed while this one was being set up. Try again.')
    }
    const { accessToken, refreshToken, googleApp, tokenExpiresAt, scopes } = now.from
    const saved = saveGrant(store, now.project, type, { accessToken, refreshToken, googleApp, tokenExpiresAt, scopes: [...(scopes ?? [])] },
      { existing: now.existing, actor: 'api', reusedFrom: now.source.canonicalDomain })
    // A Google window left open must not replace the account chosen here.
    pendingOAuthFlows.revoke(now.project.canonicalDomain, type)
    return googleConnectionDto(saved)
  }))

  // DELETE /projects/:name/google/connections/:type
  app.delete<{ Params: { name: string; type: string }; Querystring: { confirmShared?: string } }>('/projects/:name/google/connections/:type', connectionRoute(app, (request) => {
    const integration = googleIntegration(request.params.type)
    return integration ? { integration, action: 'disconnect' } : undefined
  }, async (request, reply, attempt) => {
    const store = requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)
    const type = request.params.type as GoogleConnectionType

    // Cross-project takeover defense: only the owning project (or no-owner
    // legacy rows) may disconnect. Without this, an attacker who created a
    // rogue project with the victim's canonical_domain could wipe the
    // legitimate connection and re-OAuth into the freed slot.
    const existing = store.getConnection(project.canonicalDomain, type)
    if (!existing) {
      attempt.failed(undefined, 'NOT_CONNECTED')
      throw notFound('Google connection', type)
    }
    const sharing = disconnectProjects(request, project, existing, request.query.confirmShared)
    const ga4Before = ga4PropertiesBefore(type, project.canonicalDomain)
    changeConnection(type, project.canonicalDomain, existing.propertyId, null, (tx) => {
      // Business Profile grants live in config, outside this transaction.
      // Drop the grant only after the shared evidence clear commits.
      if (type !== 'gbp' && !store.deleteConnection(project.canonicalDomain, type)) {
        attempt.failed(undefined, 'NOT_CONNECTED')
        throw notFound('Google connection', type)
      }
      moveGaHistory(tx, opts, ga4Before)
      if (type === 'gbp') {
        for (const affected of sharing) clearGbpProjectData(tx, affected.id)
      }
      writeAuditLog(tx, {
        projectId: project.id,
        actor: 'api',
        action: 'google.disconnected',
        entityType: 'google_connection',
        entityId: type,
      })
    })
    if (type === 'gbp' && !store.deleteConnection(project.canonicalDomain, type)) attempt.cancelled('NOT_CONNECTED')
    pendingOAuthFlows.revoke(project.canonicalDomain, type)

    return reply.status(204).send()
  }))

  // GET /projects/:name/google/properties
  app.get<{ Params: { name: string } }>('/projects/:name/google/properties', { config: { paidRead: true } }, async (request) => {
    // Answers for the OAuth PRINCIPAL, not this project: every verified
    // Search Console property the operator can see, other clients included.
    requireGooglePropertyDiscovery(request)

    const store = requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)
    const client = requireGoogleClient(project.canonicalDomain, 'gsc')
    try {
      const { accessToken } = await getValidToken(store, project.canonicalDomain, 'gsc', client)
      const sites = await listSites(accessToken)
      return { sites }
    } catch (err) {
      throw gscErrorToAppError(err, 'Failed to list Search Console properties', reconnectProject(app.db, project, store.getConnection(project.canonicalDomain, 'gsc')))
    }
  })

  // A platform belongs to the OAuth account, independently of the website selected for sync.
  app.get<{ Params: { name: string }; Querystring: Record<string, unknown> }>(
    '/projects/:name/google/gsc/report', { config: { paidRead: true } }, async (request, reply): Promise<GscReportDto> => {
      assertNotProjectScoped(request, 'live Search Console reporting')
      requireAdminSession(request)
      requirePaidReadScope(request, [], 'Live Search Console reports require full-instance authority.')
      const project = resolveProject(app.db, request.params.name)
      const {
        startDate, endDate, siteUrl: platform, scope = GscReportScopes.generativeAi, view,
        type = GscReportTypes.web, dimension = GscReportDimensions.date, limit = 100, offset = 0,
      } = parseGscReportParams(gscReportTextParamsSchema, request.query)
      assertForwardRange(startDate, endDate)
      if (scope === GscReportScopes.generativeAi && startDate < GSC_AI_START_DATE) {
        throw validationError(`Generative AI data starts on ${GSC_AI_START_DATE}. Choose a later start date.`)
      }
      const problem = gscReportValidationError({ scope, type, dimension })
      if (problem) throw validationError(problem)
      if (view && inclusiveDayCount(startDate, endDate)! > GSC_DASHBOARD_MAX_DAYS) {
        throw validationError(`Choose at most ${GSC_DASHBOARD_MAX_DAYS} days for the Search Console dashboard.`)
      }

      const client = requireGoogleClient(project.canonicalDomain, 'gsc')
      const store = requireConnectionStore()
      try {
        const { accessToken, propertyId } = await getValidToken(store, project.canonicalDomain, 'gsc', client)
        const siteUrl = platform ?? (propertyId && !isGscPlatformProperty(propertyId) ? propertyId : null)
        if (!siteUrl) throw gscPropertyNotSet(project.name)
        reply.header('Cache-Control', 'private, no-store')
        return await readGscReport(accessToken, siteUrl, { startDate, endDate, scope, type, dimension, limit, offset }, view)
      } catch (err) {
        throw gscErrorToAppError(err, 'Failed to read Search Console performance', reconnectProject(app.db, project, store.getConnection(project.canonicalDomain, 'gsc')))
      }
    },
  )

  // The same report as every sync saves it, for the website the project follows.
  app.get<{ Params: { name: string }; Querystring: Record<string, unknown> }>(
    '/projects/:name/google/gsc/ai-performance', async (request): Promise<GscAiPerformanceDto> => {
      const project = resolveProject(app.db, request.params.name)
      const {
        window = 'all', startDate, endDate, scope = GscReportScopes.generativeAi, type = GscReportTypes.web,
        dimension = GscReportDimensions.page, limit = 100, offset = 0,
      } = parseGscReportParams(gscAiPerformanceTextParamsSchema, request.query)
      assertForwardRange(startDate, endDate)
      const problem = gscReportValidationError({ scope, type, dimension })
      if (problem) throw validationError(problem)
      // Every saved day includes those past the last one with search data.
      const latest = window === 'all' ? null : readLatestGscDataDate(app.db, project.id)
      const range = resolveGscRequestWindow(window, latest, gscToday(), startDate, endDate)
      return readGscAiPerformance(app.db, project.id, range, { scope, type, dimension, limit, offset })
    },
  )

  // POST /projects/:name/google/gsc/sync
  app.post<{
    Params: { name: string }
    Body: { days?: number; full?: boolean }
  }>('/projects/:name/google/gsc/sync', async (request) => {
    const store = requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)
    const conn = store.getConnection(project.canonicalDomain, 'gsc')
    if (!conn) {
      throw notConnectedRefusal(integrationNotConnected, 'No GSC connection found for this domain.', 'gsc', project.name)
    }

    const now = new Date().toISOString()
    const runId = crypto.randomUUID()
    app.db.insert(runs).values({
      id: runId,
      projectId: project.id,
      kind: RunKinds['gsc-sync'],
      status: RunStatuses.queued,
      trigger: syncRunTrigger(opts.claimScheduledSync, project.name, RunKinds['gsc-sync']),
      createdAt: now,
    }).run()

    const { days, full } = request.body ?? {}
    if (opts.onGscSyncRequested) {
      opts.onGscSyncRequested(runId, project.id, { days, full })
    }

    const run = app.db.select().from(runs).where(eq(runs.id, runId)).get()
    return run
  })

  // GET /projects/:name/google/gsc/performance
  //
  // Ordering, not the limit, is what made this read return a single day. The
  // dimensioned table holds hundreds of rows per date (measured: newest day
  // 671 rows, median day 724), so `ORDER BY date DESC LIMIT 500` spent the
  // whole page before the first date boundary. The default order is now
  // clicks descending, `date` stays available for time-series consumers, and
  // the response reports `totalMatching` / `truncated` so a caller can tell a
  // page from a complete answer.
  app.get<{
    Params: { name: string }
    Querystring: { startDate?: string; endDate?: string; days?: string; query?: string; page?: string; limit?: string; offset?: string; window?: string; orderBy?: string }
  }>('/projects/:name/google/gsc/performance', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const { startDate, endDate, query, page, limit, offset } = request.query

    const parsedOrderBy = gscPerformanceOrderBySchema.safeParse(request.query.orderBy ?? 'clicks')
    if (!parsedOrderBy.success) {
      throw validationError(
        `orderBy must be one of: ${gscPerformanceOrderBySchema.options.join(', ')}`,
      )
    }
    const orderBy = parsedOrderBy.data

    // Window-based filtering: when no explicit startDate is provided, resolve
    // the labelled window against the last day Google actually published, not
    // against the clock. See `resolveGscWindowRange`.
    assertForwardRange(startDate, endDate)
    // `days` is a SPAN, resolved HERE against the published frontier. The CLI
    // used to turn `--days N` into client-computed UTC dates and send them as
    // explicit bounds, which the route honours over its own anchor — so the
    // relative window skipped the anchoring entirely, could end a Pacific day
    // in the future, and covered N+1 inclusive dates.
    const daysParam = request.query.days === undefined ? null : parseDecimalInteger(request.query.days)
    if (request.query.days !== undefined && (daysParam === null || daysParam < 1)) {
      throw validationError('"days" must be a positive integer')
    }
    const latestDataDate = readLatestGscDataDate(app.db, project.id)
    const resolvedWindow = daysParam === null
      ? resolveGscWindowRange(parseWindow(request.query.window), latestDataDate, gscToday())
      : resolveGscWindowDays(daysParam, endDate ?? latestDataDate, gscToday())
    const cutoffDate = startDate ? null : resolvedWindow.startDate
    // A span bounds the TOP of the range too; a label-only request leaves the
    // upper edge to the caller's explicit `endDate`, exactly as before.
    const effectiveEndDate = endDate ?? (daysParam === null ? undefined : resolvedWindow.endDate ?? undefined)

    const conditions = [eq(gscSearchData.projectId, project.id)]
    if (startDate) conditions.push(sql`${gscSearchData.date} >= ${startDate}`)
    else if (cutoffDate) conditions.push(sql`${gscSearchData.date} >= ${cutoffDate}`)
    if (effectiveEndDate) conditions.push(sql`${gscSearchData.date} <= ${effectiveEndDate}`)
    // Escape LIKE wildcards so a literal `%`/`_` in the filter matches itself
    // instead of acting as a wildcard (a `%` filter would otherwise match every
    // row — wrong results + a needless full scan). The value is already bound.
    if (query) conditions.push(sql`${gscSearchData.query} LIKE ${'%' + escapeLikePattern(query) + '%'} ESCAPE '\\'`)
    if (page) conditions.push(sql`${gscSearchData.page} LIKE ${'%' + escapeLikePattern(page) + '%'} ESCAPE '\\'`)

    const limitVal = Math.max(gscPageInteger(limit, 'limit', 500), 1)
    const offsetVal = Math.max(gscPageInteger(offset, 'offset', 0), 0)

    // Every ordering carries `date` as a tiebreaker so a page boundary is
    // stable across calls when the metric ties (it ties constantly: most rows
    // have 0 clicks).
    const orderColumns = {
      clicks: [desc(gscSearchData.clicks), desc(gscSearchData.date), gscSearchData.query],
      impressions: [desc(gscSearchData.impressions), desc(gscSearchData.date), gscSearchData.query],
      date: [desc(gscSearchData.date), desc(gscSearchData.clicks), gscSearchData.query],
    }[orderBy]

    // Always chain `.offset()` in a single expression — drizzle 0.45 on
    // better-sqlite3 silently drops `.offset()` when called separately on a
    // saved query builder (issue #470). The single-expression chain matches
    // the working pattern used in backlinks.ts.
    const rows = app.db
      .select()
      .from(gscSearchData)
      .where(and(...conditions))
      .orderBy(...orderColumns)
      .limit(limitVal)
      .offset(offsetVal)
      .all()

    // COUNT over the same WHERE, ignoring limit/offset.
    const totalMatching = app.db
      .select({ total: sql<number>`COUNT(*)` })
      .from(gscSearchData)
      .where(and(...conditions))
      .get()?.total ?? 0

    // MAX(date) for the project, ignoring the date filter. This is what lets a
    // caller say "you asked past the GSC reporting lag" instead of "no data".
    const latestAvailableDate = app.db
      .select({ latest: sql<string | null>`MAX(${gscSearchData.date})` })
      .from(gscSearchData)
      .where(eq(gscSearchData.projectId, project.id))
      .get()?.latest ?? null

    return {
      rows: rows.map((r) => ({
        date: r.date,
        query: r.query,
        page: r.page,
        country: r.country,
        device: r.device,
        clicks: r.clicks,
        impressions: r.impressions,
        ctr: parseFloat(r.ctr),
        position: parseFloat(r.position),
      })),
      totalMatching,
      // Account for the offset: `rows.length < totalMatching` alone reports
      // truncated=true for a page that sits past the end, where there is
      // nothing further to fetch. Truncation means "more rows follow this
      // page", so it has to measure from where this page ends.
      truncated: offsetVal + rows.length < totalMatching,
      latestAvailableDate,
    }
  })

  // GET /projects/:name/google/gsc/performance/daily
  // Returns one row per date with the property-level clicks + impressions for
  // the window, plus window totals. Sourced from the un-dimensioned daily-totals
  // table (matches Google's property total); falls back to summing the
  // dimensioned `gsc_search_data` rows by date for projects not yet re-synced.
  // The chart and headline metrics in the dashboard render from this — never
  // recomputed from the paged /performance rows, which only cover one page.
  app.get<{
    Params: { name: string }
    Querystring: { startDate?: string; endDate?: string; window?: string }
  }>('/projects/:name/google/gsc/performance/daily', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const { startDate, endDate } = request.query
    assertForwardRange(startDate, endDate)
    const resolvedWindow = resolveGscWindowRange(
      parseWindow(request.query.window),
      readLatestGscDataDate(app.db, project.id),
      gscToday(),
    )
    const cutoffDate = startDate ? null : resolvedWindow.startDate
    const reportedWindow = resolveReportedWindow(resolvedWindow, startDate, endDate)

    // Prefer the property-level daily totals on dates where they exist (match
    // Google's property total). Fall back to summing `gsc_search_data` for
    // missing dates so upgraded installs do not shorten longer/custom windows
    // after their first post-migration sync.
    const windowStart = startDate ?? cutoffDate ?? ''
    const windowEnd = endDate ?? resolvedWindow.endDate ?? '9999-12-31'

    // The equal-length period immediately BEFORE the selected window — what the
    // tile percentages should be measured against.
    //
    // Pressing `90d` and reading "vs prior 45d" is what happens when the only
    // evidence on hand is the window itself: the comparison has to come from
    // somewhere, so it splits the selection. Reaching one window further back
    // makes the percentage answer the question the button asked.
    //
    // Only a BOUNDED selection has such a period. `window=all` has no lower
    // bound, so there is nothing before it to fetch, and it keeps the split.
    const priorPeriodStart = reportedWindow.startDate !== null && reportedWindow.endDate !== null
      ? (() => {
          const span = inclusiveDayCount(reportedWindow.startDate, reportedWindow.endDate)
          return span !== null && span > 0
            ? shiftIsoCalendarDate(reportedWindow.startDate, -span)
            : null
        })()
      : null

    // A period the sync never reached is not a period of zeroes. Search
    // Analytics omits days with no data, so a prior window that only PARTIALLY
    // predates the earliest stored row aggregates its unsynced days as zero,
    // halves its own baseline, and prints a rise that never happened. The
    // top-end frontier already refuses the mirror case (dates past the last
    // published day cannot support a decline); this is the same refusal at the
    // other end, and it applies ONLY to the days this change newly reaches for.
    // Read only when there is a prior period to validate, so the default
    // unbounded window does not pay for two aggregates it cannot use.
    const earliestDataDate = priorPeriodStart === null
      ? null
      : readEarliestGscDataDate(app.db, project.id)
    const priorWindowIsSynced = priorPeriodStart !== null
      && earliestDataDate !== null
      && priorPeriodStart >= earliestDataDate

    // Read back to the prior period so the comparison has real rows to
    // aggregate. Everything the RESPONSE reports — daily, totals, trends,
    // window — stays scoped to the selected window below.
    const fetchStart = priorWindowIsSynced ? priorPeriodStart : windowStart
    const dailyTotals = readGscDailyTotals(app.db, project.id, fetchStart, windowEnd)

    const conditions = [eq(gscSearchData.projectId, project.id)]
    if (fetchStart) conditions.push(sql`${gscSearchData.date} >= ${fetchStart}`)
    if (endDate) conditions.push(sql`${gscSearchData.date} <= ${endDate}`)

    const dimensionedRows = app.db
      .select({
        date: gscSearchData.date,
        clicks: sql<number>`COALESCE(SUM(${gscSearchData.clicks}), 0)`,
        impressions: sql<number>`COALESCE(SUM(${gscSearchData.impressions}), 0)`,
      })
      .from(gscSearchData)
      .where(and(...conditions))
      .groupBy(gscSearchData.date)
      .orderBy(gscSearchData.date)
      .all()

    // Position exists ONLY on the property-level rows. The dimensioned fallback
    // has no property position to offer (a mean of per-row positions is not the
    // property's mean), so those dates report `null` rather than a `0` that
    // would read as rank #0 on an inverted axis.
    const propertyDates = new Set(dailyTotals.map((d) => d.date))
    // Spans the selected window AND the prior period, so the comparison has
    // both sides to aggregate.
    const comparisonDaily = mergeGscDailyTotalsWithFallback(
      dailyTotals,
      dimensionedRows.map((r) => ({
        date: r.date,
        clicks: r.clicks,
        impressions: r.impressions,
        position: 0,
      })),
    ).map((d) => ({
      date: d.date,
      clicks: d.clicks,
      impressions: d.impressions,
      ctr: d.impressions > 0 ? d.clicks / d.impressions : 0,
      position: propertyDates.has(d.date) ? d.position : null,
    }))
    // Everything the response REPORTS covers the selected window only. The
    // prior period is evidence for the percentage, not extra days of chart:
    // widening `daily` would move the totals and the fitted trend too, and the
    // window label above them would then name a shorter range than the data.
    const daily = fetchStart === windowStart
      ? comparisonDaily
      : comparisonDaily.filter((d) => d.date >= windowStart && d.date <= windowEnd)
    const totalClicks = daily.reduce((sum, d) => sum + d.clicks, 0)
    const totalImpressions = daily.reduce((sum, d) => sum + d.impressions, 0)

    // Impression-weighted, because position is non-additive: a day with one
    // impression must not pull the window mean as hard as a day with a thousand.
    // Days with no property position, and days with no impressions to weight by,
    // are excluded from both the numerator and the denominator.
    let positionWeight = 0
    let positionWeighted = 0
    for (const d of daily) {
      if (d.position === null || d.impressions <= 0) continue
      positionWeight += d.impressions
      positionWeighted += d.position * d.impressions
    }

    // Fit over one entry PER CALENDAR DAY, with `null` where a day has no row.
    //
    // `daily` contains only dates that produced data, and Search Analytics omits
    // zero-data days entirely, so consecutive entries are not consecutive dates.
    // Feeding that straight to a fit whose x is the array index compresses every
    // quiet stretch into a single step and overstates the slope: three days
    // falling 100 -> 80 then one day at 70 a week later reads as -10/day
    // compressed and -2.8/day on the real calendar.
    const byDate = new Map(daily.map((d) => [d.date, d]))
    // `calendarDateRange` is shared with the chart so both derive the SAME index
    // space. They used to compute it separately and disagree.
    const denseDates = daily.length === 0
      ? []
      : calendarDateRange(daily[0]!.date, daily[daily.length - 1]!.date)
    const densify = (pick: (d: (typeof daily)[number]) => number | null): (number | null)[] =>
      denseDates.map((date) => {
        const row = byDate.get(date)
        return row ? pick(row) : null
      })
    const comparisonEnd = reportedWindow.endDate ?? daily[daily.length - 1]?.date
    // A missing row INSIDE the monotonic observed-data frontier is a real
    // zero-count day. A date AFTER that frontier is ambiguous: it may be quiet
    // or unpublished, so it cannot support a decline. Do not clip silently,
    // because then the percentage would describe a different period from the
    // requested/reported window.
    const comparisonEndsWithinKnownData = reportedWindow.latestDataDate !== null
      && comparisonEnd <= reportedWindow.latestDataDate

    // The span the comparison divides, tagged with each day's source. Fed from
    // `comparisonDaily` (which reaches back over the prior period); `daily`
    // alone would leave that half empty and read as growth from nothing. The
    // tag is the module's INPUT — `daily` on the wire stays what the DTO says.
    const taggedComparisonDaily = comparisonDaily.map((d) => ({
      ...d,
      fromPropertyTotals: propertyDates.has(d.date),
    }))
    // `prior-window` reaches one window earlier so the halves land on the
    // selection and the period before it; `split-window` divides the selection
    // itself into its own two halves (the `reportedWindow.startDate` fallback,
    // matching an unbounded `window=all` with no lower bound of its own).
    const comparisonFor = (basis: GscComparisonBasis, startDate: string | null | undefined) =>
      startDate && comparisonEnd && comparisonEndsWithinKnownData
        ? computeGscPeriodComparison(taggedComparisonDaily, { startDate, endDate: comparisonEnd, basis })
        : null
    // Prefer the prior-window comparison, but keep it only if it actually
    // COMPARES. Only property-daily (or empty) evidence in the prior period can
    // support the ratio; a prior period that lands on dimensioned-only history
    // comes back non-comparable, and that blank is strictly worse than the
    // number the fully-property-daily selection still yields when split. The
    // `comparable` verdict is the arbiter because the reach test behind
    // `priorWindowIsSynced` reads the observed frontier — which includes the
    // invalid-for-totals dimensioned table — and so cannot see the source.
    const priorWindowComparison = priorWindowIsSynced
      ? comparisonFor('prior-window', priorPeriodStart)
      : null
    const periodComparison = priorWindowComparison?.comparable
      ? priorWindowComparison
      : comparisonFor('split-window', reportedWindow.startDate ?? daily[0]?.date)

    return {
      totals: {
        clicks: totalClicks,
        impressions: totalImpressions,
        ctr: totalImpressions > 0 ? totalClicks / totalImpressions : 0,
        position: positionWeight > 0 ? positionWeighted / positionWeight : null,
        /**
         * How many days actually carried a property-level position. Below
         * `days`, the position figure describes a SUBSET of the window, and a
         * surface must say so rather than present it as the window's average.
         */
        positionDays: daily.filter((d) => d.position !== null).length,
        days: daily.length,
      },
      daily,
      // The period actually returned. An explicit start/end wins over the
      // label, so echo what was used rather than what the window would have
      // chosen — a caller must be able to label the data it got.
      //
      // Mixing one explicit bound with the computed opposite one can invert the
      // range (an explicit `startDate` of 2030-01-01 against a computed
      // `endDate` of 2026-01-06), which would describe a period that cannot
      // contain the rows beside it. When only one side is given, the other is
      // dropped rather than reported reversed: an absent bound is honest about
      // being unspecified, a reversed pair is not.
      window: reportedWindow,
      // Fitted server-side so the dashboard, the CLI, and the report all draw
      // the SAME line (UI/CLI parity — a chart-only regression is invisible to
      // an agent), and fitted over the CALENDAR, not over the rows.
      trends: {
        clicks: linearTrend(densify((d) => d.clicks)),
        impressions: linearTrend(densify((d) => d.impressions)),
        ctr: linearTrend(densify((d) => d.ctr)),
        position: linearTrend(densify((d) => d.position)),
      },
      // The headline percentages come from HERE, not from `trends`. The fitted
      // line answers "which way is it going"; it cannot answer "by how much"
      // without a baseline, and its own start value is not one — unconstrained,
      // it goes negative for a metric that cannot be. Computed server-side for
      // the same UI/CLI parity reason as the fit: a percentage derived in a
      // chart component is invisible to an agent.
      periodComparison,
      // An unbounded window has not read the earliest day. It starts with it.
      generativeAi: readGscGenerativeAi(app.db, project.id, windowStart, windowEnd, earliestDataDate ?? daily[0]?.date ?? null),
    }
  })

  // Google AI, Discover, News, image and video impressions the sync stored, per day and per month. No call to Google.
  app.get<{
    Params: { name: string }
    Querystring: { startDate?: string; endDate?: string }
  }>('/projects/:name/google/gsc/surfaces', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const { startDate, endDate } = request.query
    assertForwardRange(startDate, endDate)
    return readGscSurfaces(app.db, project.id, startDate ?? null, endDate ?? null)
  })

  // The same for each page, one month beside the month before. AI reports only.
  app.get<{ Params: { name: string }; Querystring: Record<string, string> }>('/projects/:name/google/gsc/ai-pages', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = gscAiPagesQuerySchema.safeParse(request.query)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!
      throw validationError(`Invalid ${issue.path.join('.') || 'parameters'}: ${issue.message}`)
    }
    const { type = GscReportTypes.web, sort = GscAiPagesSorts.impressions, limit = GSC_AI_PAGES_DEFAULT_LIMIT, offset = 0, month } = parsed.data
    return readGscAiPages(app.db, project.id, type, { month, sort, limit, offset })
  })

  // GET /projects/:name/google/gsc/top-pages
  //
  // One row per page, ranked by summed clicks descending. The aggregation runs
  // in SQL (`GROUP BY page`) so the response is bounded by the number of
  // distinct pages, not by the number of dimensioned rows behind them: the
  // previous workaround pulled 18,014 rows over the wire to produce 31.
  //
  // TOTALS ARE NOT A SUM OF THE ROWS. The dimensioned table is valid for
  // RANKING and invalid for TOTALS: Google withholds rare/anonymised queries
  // (clicks under-count) and one impression fans out across every query x page
  // x country x device combination (impressions over-count). Measured on one
  // real property-month: 792 summed clicks vs 1,142 actual, 45,266 summed
  // impressions vs 34,916 actual. `totals` therefore reads the un-dimensioned
  // property-level daily table and says so via `totalsSource`; when that table
  // has no rows in the window it is `null` rather than a plausible wrong number.
  app.get<{
    Params: { name: string }
    Querystring: { startDate?: string; endDate?: string; limit?: string; window?: string }
  }>('/projects/:name/google/gsc/top-pages', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const { startDate, endDate, limit } = request.query
    assertForwardRange(startDate, endDate)
    const resolvedWindow = resolveGscWindowRange(
      parseWindow(request.query.window),
      readLatestGscDataDate(app.db, project.id),
      gscToday(),
    )
    const cutoffDate = startDate ? null : resolvedWindow.startDate

    const conditions = [eq(gscSearchData.projectId, project.id)]
    if (startDate) conditions.push(sql`${gscSearchData.date} >= ${startDate}`)
    else if (cutoffDate) conditions.push(sql`${gscSearchData.date} >= ${cutoffDate}`)
    if (endDate) conditions.push(sql`${gscSearchData.date} <= ${endDate}`)

    const limitVal = Math.max(gscPageInteger(limit, 'limit', 50), 1)

    const rows = app.db
      .select({
        page: gscSearchData.page,
        clicks: sql<number>`COALESCE(SUM(${gscSearchData.clicks}), 0)`,
        impressions: sql<number>`COALESCE(SUM(${gscSearchData.impressions}), 0)`,
      })
      .from(gscSearchData)
      .where(and(...conditions))
      .groupBy(gscSearchData.page)
      .orderBy(desc(sql`SUM(${gscSearchData.clicks})`), desc(sql`SUM(${gscSearchData.impressions})`))
      .limit(limitVal)
      .all()

    const windowStart = startDate ?? cutoffDate ?? ''
    const windowEnd = endDate ?? resolvedWindow.endDate ?? '9999-12-31'
    const dailyTotals = readGscDailyTotals(app.db, project.id, windowStart, windowEnd)
    const totalClicks = dailyTotals.reduce((sum, d) => sum + d.clicks, 0)
    const totalImpressions = dailyTotals.reduce((sum, d) => sum + d.impressions, 0)

    // The two tables are synced independently and can cover different spans:
    // a normal 30-day sync leaves months of dimensioned rows next to 30 days of
    // property-level totals. Reporting those totals beside a ranking drawn from
    // a longer span reads as one period when it is two, so the covered range is
    // disclosed and `complete` says whether it matches the ranked data.
    const rankedSpan = app.db
      .select({
        first: sql<string | null>`MIN(${gscSearchData.date})`,
        last: sql<string | null>`MAX(${gscSearchData.date})`,
      })
      .from(gscSearchData)
      .where(and(...conditions))
      .get()
    const coveredFrom = dailyTotals.length > 0 ? dailyTotals[0]!.date : null
    const coveredThrough = dailyTotals.length > 0 ? dailyTotals[dailyTotals.length - 1]!.date : null
    const totalsComplete = Boolean(
      coveredFrom && coveredThrough && rankedSpan?.first && rankedSpan?.last
      && coveredFrom <= rankedSpan.first && coveredThrough >= rankedSpan.last,
    )

    return {
      rows: rows.map((r) => ({
        page: r.page,
        clicks: r.clicks,
        impressions: r.impressions,
        ctr: r.impressions > 0 ? r.clicks / r.impressions : 0,
      })),
      totals: dailyTotals.length > 0
        ? {
          clicks: totalClicks,
          impressions: totalImpressions,
          ctr: totalImpressions > 0 ? totalClicks / totalImpressions : 0,
          days: dailyTotals.length,
          coveredFrom,
          coveredThrough,
          // False when the property-level totals span less than the rows above.
          complete: totalsComplete,
        }
        : null,
      totalsSource: 'property-daily' as const,
      rankedFrom: rankedSpan?.first ?? null,
      rankedThrough: rankedSpan?.last ?? null,
    }
  })

  // GET /projects/:name/google/gsc/query-totals
  //
  // One row per query over the window, read from stored rows only: no call to
  // Google and no writes. The fold is `readGscQueryTotalsPage`, the SQL form of
  // `mergeGscQueryTotalsWithFallback` (used by suggested queries and content
  // data), held to identical numbers by a parity test: the accurate
  // `['date','query']` table wins per day and the legacy page-dimensioned table
  // fills days it does not cover.
  //
  // The rows are the queries Google NAMES. Their sum is not the property total
  // (Google leaves rare queries out); `performance/daily` carries that.
  app.get<{
    Params: { name: string }
    Querystring: { startDate?: string; endDate?: string; window?: string; limit?: string; offset?: string }
  }>('/projects/:name/google/gsc/query-totals', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const { startDate, endDate, limit, offset } = request.query
    assertForwardRange(startDate, endDate)
    // One range for the read AND the report: a label paired with an explicit
    // end is anchored on that end, so the SQL never applies a bound the
    // response leaves out. See `resolveGscRequestWindow`.
    const window = resolveGscRequestWindow(
      parseWindow(request.query.window),
      readLatestGscDataDate(app.db, project.id),
      gscToday(),
      startDate,
      endDate,
    )

    const limitVal = Math.max(gscPageInteger(limit, 'limit', 500), 1)
    const offsetVal = Math.max(gscPageInteger(offset, 'offset', 0), 0)
    // Merged, aggregated, ordered and paged in SQLite, so a page reads only its
    // own rows. Ties break on the query by code point, so a page boundary never
    // moves between calls and never depends on the server's locale.
    const { rows, totalMatching } = readGscQueryTotalsPage(
      app.db, project.id, window.startDate, window.endDate, limitVal, offsetVal,
    )

    return {
      rows: rows.map((r) => ({
        query: r.query,
        clicks: r.clicks,
        impressions: r.impressions,
        ctr: r.impressions > 0 ? r.clicks / r.impressions : 0,
        position: r.position,
        days: r.days,
        source: r.source,
      })),
      totalMatching,
      // Measured from where this page ends, so a page past the end is not
      // reported as truncated.
      truncated: offsetVal + rows.length < totalMatching,
      // The floor beside the frontier, so a caller can tell a window the store
      // does not reach from one with little traffic.
      window: { ...window, earliestDataDate: readEarliestGscQueryDataDate(app.db, project.id) },
    }
  })

  // GET /projects/:name/google/gsc/query-pages
  //
  // One row per query and page over the window. Only the page-dimensioned table knows which page was
  // shown, so the rows are never added up into a query or property total.
  app.get<{
    Params: { name: string }
    Querystring: { startDate?: string; endDate?: string; window?: string; query?: string; page?: string; position?: string; limit?: string; offset?: string }
  }>('/projects/:name/google/gsc/query-pages', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const { startDate, endDate, query, page, limit, offset } = request.query
    assertForwardRange(startDate, endDate)
    const band = request.query.position === undefined ? null : gscPositionBandSchema.safeParse(request.query.position)
    if (band && !band.success) {
      throw validationError(`position must be one of: ${gscPositionBandSchema.options.join(', ')}`)
    }
    const window = resolveGscRequestWindow(
      parseWindow(request.query.window), readLatestGscDataDate(app.db, project.id), gscToday(), startDate, endDate,
    )

    const conditions = [eq(gscSearchData.projectId, project.id)]
    if (window.startDate) conditions.push(sql`${gscSearchData.date} >= ${window.startDate}`)
    if (window.endDate) conditions.push(sql`${gscSearchData.date} <= ${window.endDate}`)
    if (query) conditions.push(sql`${gscSearchData.query} LIKE ${'%' + escapeLikePattern(query) + '%'} ESCAPE '\\'`)
    if (page) conditions.push(sql`${gscSearchData.page} LIKE ${'%' + escapeLikePattern(page) + '%'} ESCAPE '\\'`)

    const limitVal = Math.max(gscPageInteger(limit, 'limit', 500), 1)
    const offsetVal = Math.max(gscPageInteger(offset, 'offset', 0), 0)
    const place = sql<number>`CASE WHEN SUM(${gscSearchData.impressions}) > 0
      THEN SUM(CAST(${gscSearchData.position} AS REAL) * ${gscSearchData.impressions}) / SUM(${gscSearchData.impressions})
      ELSE AVG(CAST(${gscSearchData.position} AS REAL)) END`
    const inBand = !band ? undefined
      : band.data === GscPositionBands['beyond-10'] ? sql`${place} > 10`
        : sql`${place} <= ${band.data === GscPositionBands['top-3'] ? 3 : 10}`
    const pairs = app.db
      .select({
        query: gscSearchData.query,
        page: gscSearchData.page,
        clicks: sql<number>`COALESCE(SUM(${gscSearchData.clicks}), 0)`.as('clicks_sum'),
        impressions: sql<number>`COALESCE(SUM(${gscSearchData.impressions}), 0)`.as('impressions_sum'),
        position: place.as('place'),
        days: sql<number>`COUNT(DISTINCT ${gscSearchData.date})`.as('days_seen'),
      })
      .from(gscSearchData)
      .where(and(...conditions))
      .groupBy(gscSearchData.query, gscSearchData.page)
      .having(inBand)
      .as('pairs')
    const rows = app.db.select().from(pairs)
      .orderBy(desc(pairs.clicks), desc(pairs.impressions), pairs.query, pairs.page)
      .limit(limitVal).offset(offsetVal).all()
    const totalMatching = app.db.select({ total: sql<number>`COUNT(*)` }).from(pairs).get()?.total ?? 0

    return {
      rows: rows.map(row => ({ ...row, ctr: row.impressions > 0 ? row.clicks / row.impressions : 0 })),
      totalMatching,
      truncated: offsetVal + rows.length < totalMatching,
      window,
    }
  })

  // POST /projects/:name/google/gsc/inspect
  app.post<{
    Params: { name: string }
    Body: { url: string }
  }>('/projects/:name/google/gsc/inspect', async (request) => {
    const store = requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)
    const client = requireGoogleClient(project.canonicalDomain, 'gsc')
    const { url } = request.body ?? {}
    if (!url) {
      throw validationError('url is required')
    }

    const outcome = startRouteOutcome(app, FeatureNames.search_console, 'inspect')
    let result
    try {
      const { accessToken, propertyId } = await getValidToken(store, project.canonicalDomain, 'gsc', client)
      if (!propertyId) {
        throw outcome.refuse(OutcomeReasonCodes.PROPERTY_NOT_FOUND, gscPropertyNotSet(project.name))
      }
      result = await gscInspectUrl(accessToken, url, propertyId)
      // The project may have changed domain meanwhile, and with it the property.
      const current = app.db.select({ domain: projects.canonicalDomain }).from(projects).where(eq(projects.id, project.id)).get()
      if (!current || !isSameSearchSite(store.getConnection(current.domain, 'gsc')?.propertyId, propertyId)) {
        throw operationInProgress('The Search Console property changed during inspection. Retry with the current property.')
      }
      claimSearchSite(app.db, 'google', { id: project.id, canonicalDomain: current.domain }, propertyId)
    } catch (err) {
      outcome.report({ status: OutcomeStatuses.failed, ...gscOutcomeFailure(err) })
      throw gscErrorToAppError(err, 'Failed to inspect URL in Search Console', reconnectProject(app.db, project, store.getConnection(project.canonicalDomain, 'gsc')))
    }
    const ir = result.inspectionResult
    const idx = ir.indexStatusResult
    const mob = ir.mobileUsabilityResult
    const rich = ir.richResultsResult

    const richResultIssues = parseRichResultIssues(rich, idx)

    const now = new Date().toISOString()
    const id = crypto.randomUUID()

    app.db.insert(gscUrlInspections).values({
      id,
      projectId: project.id,
      syncRunId: null,
      url,
      indexingState: idx?.indexingState ?? null,
      verdict: idx?.verdict ?? null,
      coverageState: idx?.coverageState ?? null,
      pageFetchState: idx?.pageFetchState ?? null,
      robotsTxtState: idx?.robotsTxtState ?? null,
      crawlTime: idx?.lastCrawlTime ?? null,
      lastCrawlResult: idx?.crawlResult ?? null,
      isMobileFriendly: mob?.verdict === 'PASS' ? true : mob?.verdict === 'FAIL' ? false : null,
      richResults: parseRichResultTypes(rich),
      richResultIssues,
      referringUrls: idx?.referringUrls ?? [],
      inspectedAt: now,
      createdAt: now,
    }).run()
    outcome.report({ status: OutcomeStatuses.succeeded, counts: { urls: 1 } })

    return {
      id,
      url,
      indexingState: idx?.indexingState,
      verdict: idx?.verdict,
      coverageState: idx?.coverageState,
      pageFetchState: idx?.pageFetchState,
      robotsTxtState: idx?.robotsTxtState,
      crawlTime: idx?.lastCrawlTime,
      lastCrawlResult: idx?.crawlResult,
      isMobileFriendly: mob?.verdict === 'PASS',
      richResults: parseRichResultTypes(rich),
      richResultIssues,
      referringUrls: idx?.referringUrls ?? [],
      inspectedAt: now,
    }
  })

  // GET /projects/:name/google/gsc/inspections
  app.get<{
    Params: { name: string }
    Querystring: { url?: string; limit?: string }
  }>('/projects/:name/google/gsc/inspections', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const { url, limit } = request.query

    const pageSize = gscPageInteger(limit, 'limit', 100)
    if (pageSize < 0) throw validationError('"limit" must be a non-negative integer')
    const conditions = [eq(gscUrlInspections.projectId, project.id)]
    if (url) conditions.push(eq(gscUrlInspections.url, url))

    const rows = app.db
      .select()
      .from(gscUrlInspections)
      .where(and(...conditions))
      .orderBy(desc(gscUrlInspections.inspectedAt))
      .limit(pageSize)
      .all()

    return rows.map((r) => ({
      id: r.id,
      url: r.url,
      indexingState: r.indexingState,
      verdict: r.verdict,
      coverageState: r.coverageState,
      pageFetchState: r.pageFetchState,
      robotsTxtState: r.robotsTxtState,
      crawlTime: r.crawlTime,
      lastCrawlResult: r.lastCrawlResult,
      isMobileFriendly: r.isMobileFriendly,
      richResults: r.richResults,
      richResultIssues: r.richResultIssues,
      referringUrls: r.referringUrls,
      localBlocked: r.localBlocked,
      localBlockReason: r.localBlockReason,
      inspectedAt: r.inspectedAt,
    }))
  })

  // GET /projects/:name/google/gsc/rich-result-issues
  app.get<{ Params: { name: string } }>('/projects/:name/google/gsc/rich-result-issues', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    // SQLite reads the other columns from the row that holds MAX(inspected_at).
    const newest = (...where: SQL[]) => app.db
      .select({
        url: gscUrlInspections.url,
        indexingState: gscUrlInspections.indexingState,
        crawlTime: gscUrlInspections.crawlTime,
        richResultIssues: gscUrlInspections.richResultIssues,
        inspectedAt: sql<string>`MAX(${gscUrlInspections.inspectedAt})`,
      })
      .from(gscUrlInspections)
      .where(and(eq(gscUrlInspections.projectId, project.id), ...where))
      .groupBy(gscUrlInspections.url)
      .all()
    return buildRichResultIssues(newest(), newest(isNotNull(gscUrlInspections.richResultIssues)), project.canonicalDomain)
  })

  // GET /projects/:name/google/gsc/deindexed
  app.get<{ Params: { name: string } }>('/projects/:name/google/gsc/deindexed', async (request) => {
    const project = resolveProject(app.db, request.params.name)

    const allInspections = app.db
      .select()
      .from(gscUrlInspections)
      .where(eq(gscUrlInspections.projectId, project.id))
      .orderBy(desc(gscUrlInspections.inspectedAt))
      .all()

    const byUrl = new Map<string, typeof allInspections>()
    for (const row of allInspections) {
      const existing = byUrl.get(row.url)
      if (existing) {
        existing.push(row)
      } else {
        byUrl.set(row.url, [row])
      }
    }

    const deindexed: Array<{
      url: string
      previousState: string | null
      currentState: string | null
      transitionDate: string
    }> = []

    for (const [url, inspections] of byUrl) {
      if (inspections.length < 2) continue
      const latest = inspections[0]!
      const previous = inspections[1]!

      if (
        previous.indexingState === 'INDEXING_ALLOWED' &&
        latest.indexingState !== 'INDEXING_ALLOWED'
      ) {
        deindexed.push({
          url,
          previousState: previous.indexingState,
          currentState: latest.indexingState,
          transitionDate: latest.inspectedAt,
        })
      }
    }

    return deindexed
  })

  // GET /projects/:name/google/gsc/coverage
  app.get<{ Params: { name: string } }>('/projects/:name/google/gsc/coverage', async (request) => {
    const project = resolveProject(app.db, request.params.name)

    const allInspections = app.db
      .select()
      .from(gscUrlInspections)
      .where(eq(gscUrlInspections.projectId, project.id))
      .orderBy(desc(gscUrlInspections.inspectedAt))
      .all()

    const pages = [...latestPageInspections(allInspections, project.canonicalDomain).values()]
    const { indexingUrls } = unindexedAddresses(allInspections, project.canonicalDomain)

    const indexedUrls: typeof allInspections = []
    const notIndexedUrls: typeof allInspections = []
    let lastInspectedAt: string | null = null

    for (const { latest: row } of pages) {
      if (row.indexingState === 'INDEXING_ALLOWED') {
        indexedUrls.push(row)
      } else {
        notIndexedUrls.push(row)
      }
      if (!lastInspectedAt || row.inspectedAt > lastInspectedAt) {
        lastInspectedAt = row.inspectedAt
      }
    }

    // Compute deindexed
    const deindexedUrls: Array<{
      url: string
      previousState: string | null
      currentState: string | null
      transitionDate: string
    }> = []
    for (const page of pages) {
      if (!lostIndexing(page)) continue
      deindexedUrls.push({
        url: page.latest.url,
        previousState: page.previous?.indexingState ?? null,
        currentState: page.latest.indexingState,
        transitionDate: page.latest.inspectedAt,
      })
    }

    const total = pages.length
    const indexed = indexedUrls.length
    const notIndexed = notIndexedUrls.length

    // The most recent coverage snapshot's createdAt records when the sync
    // last wrote data. This is distinct from lastInspectedAt — a sync that
    // re-fetched coverage but found no newly-crawled URLs still updates
    // lastSyncedAt while leaving lastInspectedAt unchanged.
    const latestSnapshot = app.db
      .select({ createdAt: gscCoverageSnapshots.createdAt })
      .from(gscCoverageSnapshots)
      .where(eq(gscCoverageSnapshots.projectId, project.id))
      .orderBy(desc(gscCoverageSnapshots.createdAt))
      .limit(1)
      .get()
    const lastSyncedAt = latestSnapshot?.createdAt ?? null

    const formatRow = (r: typeof allInspections[number]) => ({
      id: r.id,
      url: r.url,
      indexingState: r.indexingState,
      verdict: r.verdict,
      coverageState: r.coverageState,
      pageFetchState: r.pageFetchState,
      robotsTxtState: r.robotsTxtState,
      crawlTime: r.crawlTime,
      lastCrawlResult: r.lastCrawlResult,
      isMobileFriendly: r.isMobileFriendly,
      richResults: r.richResults,
      richResultIssues: r.richResultIssues,
      referringUrls: r.referringUrls,
      localBlocked: r.localBlocked,
      localBlockReason: r.localBlockReason,
      inspectedAt: r.inspectedAt,
    })

    // Group not-indexed by coverageState reason
    const reasonMap = new Map<string, typeof allInspections>()
    for (const row of notIndexedUrls) {
      const reason = row.coverageState ?? 'Unknown'
      const existing = reasonMap.get(reason)
      if (existing) {
        existing.push(row)
      } else {
        reasonMap.set(reason, [row])
      }
    }
    const reasonGroups = Array.from(reasonMap.entries())
      .map(([reason, urls]) => ({
        reason,
        count: urls.length,
        urls: urls.map(formatRow),
      }))
      .sort((a, b) => b.count - a.count)

    return {
      summary: {
        total,
        indexed,
        notIndexed,
        deindexed: deindexedUrls.length,
        percentage: percentOf(indexed, total) ?? 0,
        // The coverage donut's two arcs and the CLI summary. Every latest
        // inspection lands in exactly one bucket, so the two shares sum to 1.
        // Unrounded, so the two arcs add up to 1.
        indexedShare: total > 0 ? indexed / total : null,
        notIndexedShare: total > 0 ? notIndexed / total : null,
      },
      lastInspectedAt,
      lastSyncedAt,
      indexed: indexedUrls.map(formatRow),
      notIndexed: notIndexedUrls.map(formatRow),
      indexingUrls,
      deindexed: deindexedUrls,
      reasonGroups,
    }
  })

  // GET /projects/:name/google/gsc/coverage/history
  app.get<{
    Params: { name: string }
    Querystring: { limit?: string }
  }>('/projects/:name/google/gsc/coverage/history', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const parsed = parseDecimalInteger(request.query.limit)
    const limit = parsed === null || parsed <= 0 ? 90 : parsed

    const rows = app.db
      .select()
      .from(gscCoverageSnapshots)
      .where(eq(gscCoverageSnapshots.projectId, project.id))
      .orderBy(desc(gscCoverageSnapshots.date))
      .limit(limit)
      .all()

    return rows
      .map((r) => ({
        date: r.date,
        indexed: r.indexed,
        notIndexed: r.notIndexed,
        unknownPages: r.unknownPages,
        verifiedByInspection: r.verifiedByInspection,
        derivedFromImpressions: r.derivedFromImpressions,
        reasonBreakdown: r.reasonBreakdown,
      }))
      .reverse()
  })

  // GET /projects/:name/google/gsc/sitemaps
  app.get<{
    Params: { name: string }
    Querystring: { sitemapIndex?: string }
  }>('/projects/:name/google/gsc/sitemaps', async (request) => {
    const store = requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)
    const client = requireGoogleClient(project.canonicalDomain, 'gsc')
    const conn = store.getConnection(project.canonicalDomain, 'gsc')
    if (!conn?.propertyId) {
      throw gscPropertyNotSet(project.name)
    }
    const sitemapIndex = request.query.sitemapIndex
    if (sitemapIndex && !isSitemapOwnedByProperty(sitemapIndex, conn.propertyId, project.canonicalDomain)) {
      throw validationError(`sitemapIndex must belong to the configured GSC property "${conn.propertyId}".`)
    }
    try {
      const { accessToken, propertyId } = await getValidToken(store, project.canonicalDomain, 'gsc', client)
      if (!propertyId) {
        throw gscPropertyNotSet(project.name)
      }

      const entries = await listSitemaps(accessToken, propertyId, sitemapIndex)
      const sitemaps = sitemapIndex
        ? entries.map((sitemap) => ({ ...sitemap, parentSitemapUrl: sitemapIndex }))
        : entries
      const indexes = sitemaps.filter((sitemap) => sitemap.isSitemapsIndex).length
      return {
        sitemaps,
        summary: { total: sitemaps.length, indexes, files: sitemaps.length - indexes },
        preferredSubmissionUrls: indexes > 0
          ? sitemaps.filter((sitemap) => sitemap.isSitemapsIndex).map((sitemap) => sitemap.path)
          : sitemaps.map((sitemap) => sitemap.path),
      }
    } catch (err) {
      throw gscErrorToAppError(err, 'Failed to list Search Console sitemaps', reconnectProject(app.db, project, store.getConnection(project.canonicalDomain, 'gsc')))
    }
  })

  // POST /projects/:name/google/gsc/sitemaps/submit
  app.post<{
    Params: { name: string }
    Body: { sitemapUrls: string[] }
  }>('/projects/:name/google/gsc/sitemaps/submit', async (request) => {
    const parsed = gscSubmitSitemapsRequestDtoSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      throw validationError('sitemapUrls must contain between 1 and 50 valid sitemap URLs')
    }
    const sitemapUrls = [...new Set(parsed.data.sitemapUrls)]
    const project = resolveProject(app.db, request.params.name)
    const store = requireConnectionStore()
    const outcome = startRouteOutcome(app, FeatureNames.search_console, 'sitemap_submit')
    const conn = store.getConnection(project.canonicalDomain, 'gsc')
    if (!conn) {
      throw outcome.refuse(OutcomeReasonCodes.NOT_CONNECTED, notConnectedRefusal(validationError, 'No GSC connection found for this domain.', 'gsc', project.name))
    }
    if (!conn.propertyId) {
      throw outcome.refuse(
        OutcomeReasonCodes.PROPERTY_NOT_FOUND,
        gscPropertyNotSet(project.name),
      )
    }
    const invalidUrls = sitemapUrls.filter((url) => !isSitemapOwnedByProperty(url, conn.propertyId!, project.canonicalDomain))
    if (invalidUrls.length > 0) {
      throw outcome.refuse(
        OutcomeReasonCodes.VALIDATION,
        validationError(`Sitemap URLs must belong to the configured GSC property "${conn.propertyId}". Invalid: ${invalidUrls.slice(0, 5).join(', ')}`),
      )
    }
    if (!(conn.scopes ?? []).includes(GSC_SCOPE)) {
      throw outcome.refuse(
        OutcomeReasonCodes.PERMISSION_MISSING,
        conn.googleApp === GoogleApps.canonry
          ? googleOwnAppNeeded('submit sitemaps', project.name, ownClient() !== null)
          : gscReadOnlyScope(project.name),
      )
    }

    const client = googleClient(conn.googleApp ?? GoogleApps.own, 'gsc')
    if (!client) {
      throw outcome.refuse(OutcomeReasonCodes.NOT_CONNECTED, googleOAuthNotConfigured())
    }
    let accessToken: string
    try {
      ({ accessToken } = await getValidToken(store, project.canonicalDomain, 'gsc', client))
    } catch (err) {
      outcome.report({ status: OutcomeStatuses.failed, ...gscOutcomeFailure(err) })
      throw gscErrorToAppError(err, 'Failed to authorize Search Console sitemap submission', reconnectProject(app.db, project, store.getConnection(project.canonicalDomain, 'gsc')))
    }

    const results: Array<{ sitemapUrl: string; status: 'accepted' | 'error'; submittedAt?: string; error?: string; code?: BatchItemErrorCode }> = []
    let lastSubmitError: unknown
    for (const sitemapUrl of sitemapUrls) {
      try {
        await submitSitemap(accessToken, conn.propertyId, sitemapUrl)
        const submittedAt = new Date().toISOString()
        writeAuditLog(app.db, {
          projectId: project.id,
          actor: 'api',
          action: 'google.sitemap.submitted',
          entityType: 'sitemap',
          entityId: sitemapUrl,
        })
        results.push({ sitemapUrl, status: 'accepted', submittedAt })
      } catch (err) {
        lastSubmitError = err
        results.push({ sitemapUrl, status: 'error', error: describeGoogleFailure(err, 'gsc'), code: batchItemErrorCode(err) })
      }
    }
    const accepted = results.filter((result) => result.status === 'accepted').length
    const failed = results.length - accepted
    const counts = { urls: accepted, failures: failed }
    outcome.report(failed === 0
      ? { status: OutcomeStatuses.succeeded, counts }
      : { status: accepted > 0 ? OutcomeStatuses.partial : OutcomeStatuses.failed, ...gscOutcomeFailure(lastSubmitError), counts })
    return { summary: { total: results.length, accepted, failed }, results }
  })

  // POST /projects/:name/google/gsc/discover-sitemaps
  app.post<{ Params: { name: string } }>('/projects/:name/google/gsc/discover-sitemaps', async (request) => {
    const store = requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)
    const client = requireGoogleClient(project.canonicalDomain, 'gsc')
    const conn = store.getConnection(project.canonicalDomain, 'gsc')
    if (!conn) {
      throw notConnectedRefusal(validationError, 'No GSC connection found for this domain.', 'gsc', project.name)
    }

    if (!conn.propertyId) {
      throw gscPropertyNotSet(project.name)
    }

    requireConnectionAuthority(request, project, conn)
    // Config-backed stores can update the same object in place. Keep the
    // selection we queried across the token refresh and provider request.
    const { propertyId, sitemapUrl: previousSitemap, createdByProjectId, createdAt, grantId } = conn
    let sitemaps
    try {
      const { accessToken } = await getValidToken(store, project.canonicalDomain, 'gsc', client)
      sitemaps = await listSitemaps(accessToken, propertyId)
    } catch (err) {
      throw gscErrorToAppError(err, 'Failed to discover Search Console sitemaps', reconnectProject(app.db, project, store.getConnection(project.canonicalDomain, 'gsc')))
    }

    if (sitemaps.length === 0) {
      const remediation = `Submit one from the project's Search Console section, then retry. From the CLI: \`canonry google submit-sitemap ${shellQuote(project.name)} <url>\`.`
      throw validationError(`No sitemaps found for this GSC property. ${remediation}`, { reason: 'gsc-no-sitemaps', remediation })
    }

    // A sitemap index gives inspection the complete site surface; use it first.
    const primary = sitemaps.find((s) => s.isSitemapsIndex) ?? sitemaps[0]!
    const sitemapUrl = primary.path

    const currentProject = resolveProject(app.db, request.params.name)
    const current = store.getConnection(project.canonicalDomain, 'gsc')
    if (currentProject.id !== project.id || currentProject.canonicalDomain !== project.canonicalDomain
      || !current || current.grantId !== grantId || current.createdAt !== createdAt || current.createdByProjectId !== createdByProjectId
      || !isSameSearchSite(current.propertyId, propertyId) || current.sitemapUrl !== previousSitemap) {
      throw operationInProgress('The project, Search Console connection or sitemap changed during discovery. Retry with the current settings.')
    }
    requireConnectionAuthority(request, currentProject, current)
    store.updateConnection(project.canonicalDomain, 'gsc', {
      sitemapUrl,
      updatedAt: new Date().toISOString(),
    })

    // Queue a sitemap inspection run
    const now = new Date().toISOString()
    const runId = crypto.randomUUID()
    app.db.insert(runs).values({
      id: runId,
      projectId: project.id,
      kind: 'inspect-sitemap',
      status: 'queued',
      trigger: 'manual',
      createdAt: now,
    }).run()

    if (opts.onInspectSitemapRequested) {
      opts.onInspectSitemapRequested(runId, project.id, { sitemapUrl })
    }

    const run = app.db.select().from(runs).where(eq(runs.id, runId)).get()
    return { sitemaps, primarySitemapUrl: sitemapUrl, run }
  })

  // POST /projects/:name/google/gsc/inspect-sitemap
  app.post<{
    Params: { name: string }
    Body: { sitemapUrl?: string }
  }>('/projects/:name/google/gsc/inspect-sitemap', async (request) => {
    const store = requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)
    const conn = store.getConnection(project.canonicalDomain, 'gsc')
    if (!conn) {
      throw notConnectedRefusal(validationError, 'No GSC connection found for this domain.', 'gsc', project.name)
    }

    if (!conn.propertyId) {
      throw gscPropertyNotSet(project.name)
    }

    const now = new Date().toISOString()
    const runId = crypto.randomUUID()
    app.db.insert(runs).values({
      id: runId,
      projectId: project.id,
      kind: 'inspect-sitemap',
      status: 'queued',
      trigger: 'manual',
      createdAt: now,
    }).run()

    const { sitemapUrl } = request.body ?? {}
    if (opts.onInspectSitemapRequested) {
      opts.onInspectSitemapRequested(runId, project.id, { sitemapUrl: sitemapUrl ?? undefined })
    }

    const run = app.db.select().from(runs).where(eq(runs.id, runId)).get()
    return run
  })

  // PUT /projects/:name/google/connections/:type/sitemap
  app.put<{
    Params: { name: string; type: string }
    Body: { sitemapUrl: string }
  }>('/projects/:name/google/connections/:type/sitemap', async (request) => {
    const store = requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)
    const { sitemapUrl } = request.body ?? {}
    if (!sitemapUrl || !sitemapUrl.trim()) {
      throw validationError('sitemapUrl is required')
    }

    const type = request.params.type as GoogleConnectionType
    requireConnectionAuthority(request, project, store.getConnection(project.canonicalDomain, type))
    const conn = store.updateConnection(
      project.canonicalDomain,
      type,
      { sitemapUrl: sitemapUrl.trim(), updatedAt: new Date().toISOString() },
    )
    if (!conn) {
      throw notFound('Google connection', request.params.type)
    }

    return googleConnectionDto(conn)
  })

  // PUT /projects/:name/google/connections/:type/property
  app.put<{
    Params: { name: string; type: string }
    Body: { propertyId: string }
  }>('/projects/:name/google/connections/:type/property', connectionRoute(app, (request) => {
    const integration = googleIntegration(request.params.type)
    return integration ? { integration, action: 'select' } : undefined
  }, async (request, _reply, attempt) => {
    if (request.params.type === 'gsc' || request.params.type === 'ga4') requireInstanceAdministrator(request)
    const store = requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)
    const { propertyId } = request.body ?? {}
    if (!propertyId) {
      throw validationError('propertyId is required')
    }
    assertWebsiteSelection(request.params.type, propertyId)

    const ga4Before = ga4PropertiesBefore(request.params.type, project.canonicalDomain)
    const type = request.params.type as GoogleConnectionType
    const previous = store.getConnection(project.canonicalDomain, type)
    if (previous) attempt.update({ method: googleConnectionMethod(previous.googleApp) })
    return changeConnection(type, project.canonicalDomain, previous?.propertyId, propertyId, (tx) => {
      const conn = store.updateConnection(project.canonicalDomain, type, {
        propertyId,
        ...(type === 'gsc' ? { sitemapUrl: retainedGscSitemap(previous, propertyId) } : {}),
        updatedAt: new Date().toISOString(),
      })
      if (!conn) {
        attempt.failed(undefined, 'NOT_CONNECTED')
        throw notFound('Google connection', type)
      }
      moveGaHistory(tx, opts, ga4Before)
      return googleConnectionDto(conn)
    })
  }))

  // POST /projects/:name/google/indexing/request
  app.post<{
    Params: { name: string }
    Body: { urls: string[]; allUnindexed?: boolean }
  }>('/projects/:name/google/indexing/request', async (request) => {
    const store = requireConnectionStore()

    const project = resolveProject(app.db, request.params.name)
    const client = requireGoogleClient(project.canonicalDomain, 'gsc')
    const gscConnection = store.getConnection(project.canonicalDomain, 'gsc')
    if (gscConnection?.googleApp === GoogleApps.canonry) {
      throw googleOwnAppNeeded('request indexing', project.name, ownClient() !== null)
    }
    const { accessToken } = await getValidToken(store, project.canonicalDomain, 'gsc', client).catch((err: unknown) => {
      throw gscErrorToAppError(err, 'Failed to request indexing', reconnectProject(app.db, project, store.getConnection(project.canonicalDomain, 'gsc')))
    })

    let urlsToNotify: string[] = request.body?.urls ?? []

    if (request.body?.allUnindexed) {
      // Gather all not-indexed URLs from latest inspections
      const allInspections = app.db
        .select()
        .from(gscUrlInspections)
        .where(eq(gscUrlInspections.projectId, project.id))
        .orderBy(desc(gscUrlInspections.inspectedAt))
        .all()

      const { indexingUrls: unindexedUrls, skippedOtherHost } = unindexedAddresses(allInspections, project.canonicalDomain)
      if (unindexedUrls.length === 0) {
        const remediation = `If the sitemap has not been inspected recently, inspect it from the project's Search Console section first. From the CLI: \`canonry google inspect-sitemap ${shellQuote(project.name)}\`.`
        throw validationError(
          skippedOtherHost > 0
            ? `No unindexed URLs found on "${project.canonicalDomain}" (skipped ${skippedOtherHost} on other hosts). ${remediation}`
            : `No unindexed URLs found. ${remediation}`,
          { reason: 'no-unindexed-urls', remediation },
        )
      }

      urlsToNotify = unindexedUrls
    }

    if (urlsToNotify.length === 0) {
      throw validationError('At least one URL is required (or use allUnindexed: true)')
    }

    if (urlsToNotify.length > INDEXING_API_DAILY_LIMIT) {
      throw validationError(`Cannot request indexing for more than ${INDEXING_API_DAILY_LIMIT} URLs per request (got ${urlsToNotify.length})`)
    }

    // Validate that all URLs belong to the project's canonical domain. Reached
    // only for caller-supplied URLs now — the allUnindexed path filters above,
    // so a stale inspection row cannot fail a request the caller did not make.
    const projectDomain = normalizeProjectDomain(project.canonicalDomain)
    const invalidUrls = urlsToNotify.filter((url) => !isOnProjectDomain(url, projectDomain))
    if (invalidUrls.length > 0) {
      throw validationError(
        `URLs must belong to project domain "${project.canonicalDomain}". Invalid: ${invalidUrls.slice(0, 5).join(', ')}`,
      )
    }

    const results: Array<{
      url: string
      type: string
      notifiedAt: string
      status: 'success' | 'error'
      error?: string
      code?: BatchItemErrorCode
      /** False when Google never took the request: it was rate limited. */
      sent: boolean
    }> = []

    for (const url of urlsToNotify) {
      try {
        const response = await publishUrlNotification(accessToken, url, 'URL_UPDATED')
        const notifyTime = response.urlNotificationMetadata?.latestUpdate?.notifyTime ?? new Date().toISOString()
        results.push({
          url,
          type: 'URL_UPDATED',
          notifiedAt: notifyTime,
          status: 'success',
          sent: true,
        })
      } catch (err) {
        const msg = describeGoogleFailure(err, 'gsc')
        results.push({
          url,
          type: 'URL_UPDATED',
          notifiedAt: new Date().toISOString(),
          status: 'error',
          error: msg,
          code: batchItemErrorCode(err),
          sent: batchItemSent(err),
        })
      }
    }

    const succeeded = results.filter((r) => r.status === 'success').length
    const failed = results.filter((r) => r.status === 'error').length

    return {
      summary: { total: results.length, succeeded, failed },
      results,
    }
  })

  // ---------------------------------------------------------------------------
  // Google Business Profile — Phase 1 (auth + discovery)
  // ---------------------------------------------------------------------------

  /**
   * Map a `GbpApiError` to the most appropriate `AppError`. The error's
   * structured `reason` field distinguishes scope problems from the 0-QPM
   * access-form gate so the CLI/UI can show a tailored message.
   */
  function gbpErrorToAppError(err: GbpApiError, context: string) {
    if (err.reason === 'ACCESS_TOKEN_SCOPE_INSUFFICIENT') {
      // The project name is not known here, so the command keeps `<project>`.
      const remediation = connectSteps('gbp', undefined, { reconnect: true })
      return validationError(
        `${context}: OAuth token is missing the business.manage scope. ${remediation}`,
        { reason: 'gbp-scope-missing', remediation },
      )
    }
    if (err.reason === 'RATE_LIMIT_EXCEEDED' || /quota/i.test(err.message)) {
      // `quotaLimitValue === 0` is the access-form gate — the project has
      // not been approved by Google yet. Any other value (typically 300)
      // means an approved project briefly exceeded its per-minute cap;
      // gbpFetchGet already retries those with exponential backoff per
      // Google's guidance, so seeing one here means the retries exhausted.
      // The gate stays QUOTA_EXCEEDED (exit 1): waiting does not lift it.
      // The per-minute cap is a provider throttle that passes (exit 2).
      if (err.quotaLimitValue === 0) {
        return quotaExceeded(
          'Google Business Profile API (0 QPM — access form pending approval). See https://support.google.com/business/contact/api_default',
        )
      }
      return providerRateLimited(
        `Google Business Profile API rate limit exceeded${err.quotaLimitValue ? ` (${err.quotaLimitValue} QPM cap)` : ''}. Retries exhausted; try again shortly.`,
        { upstreamStatus: err.status, ...(err.quotaLimitValue ? { quotaLimitValue: err.quotaLimitValue } : {}) },
      )
    }
    if (err.reason === 'API_DISABLED' || err.reason === 'CONSUMER_INVALID') {
      return providerError(
        `${context}: required Business Profile API is not enabled on the configured GCP project.`,
        { reason: err.reason, body: err.body },
      )
    }
    if (err.status === 401) {
      return forbidden(
        `${context}: the Google connection has expired or was revoked. Reconnect Google Business Profile.`,
        { reason: 'gbp-reconnect', upstreamStatus: 401 },
      )
    }
    return providerError(`${context}: ${err.message}`, { reason: err.reason ?? undefined, status: err.status })
  }

  /** The domains a location's website is checked against: canonical plus owned. */
  function projectDomainsOf(project: { canonicalDomain: string; ownedDomains?: string[] | null }): string[] {
    return effectiveDomains({ canonicalDomain: project.canonicalDomain, ownedDomains: project.ownedDomains ?? [] })
  }

  function rowToDto(row: typeof gbpLocations.$inferSelect, projectDomains: readonly string[]): GbpLocationDto {
    return {
      id: row.id,
      projectId: row.projectId,
      accountName: row.accountName,
      locationName: row.locationName,
      displayName: row.displayName,
      primaryCategoryDisplayName: row.primaryCategoryDisplayName ?? null,
      storefrontAddress: row.storefrontAddress ?? null,
      websiteUri: row.websiteUri ?? null,
      placeId: row.placeId ?? null,
      mapsUri: row.mapsUri ?? null,
      additionalCategories: row.additionalCategories ?? [],
      description: row.description ?? null,
      serviceArea: row.serviceArea ?? null,
      regularHours: row.regularHours ?? null,
      primaryPhone: row.primaryPhone ?? null,
      openStatus: row.openStatus ?? null,
      openingDate: row.openingDate ?? null,
      selected: Boolean(row.selected),
      websiteMatchesProject: gbpWebsiteMatchesProject(row.websiteUri, projectDomains),
      websiteDomain: gbpWebsiteHost(row.websiteUri),
      syncedAt: row.syncedAt ?? null,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    }
  }

  function listSelectionResponse(project: { id: string; canonicalDomain: string; ownedDomains?: string[] | null }): GbpLocationListResponse {
    const rows = app.db.select().from(gbpLocations).where(eq(gbpLocations.projectId, project.id)).all()
    const projectDomains = projectDomainsOf(project)
    const dtos = rows.map((row) => rowToDto(row, projectDomains))
    return {
      locations: dtos,
      totalDiscovered: dtos.length,
      totalSelected: dtos.filter((d) => d.selected).length,
    }
  }

  // Clear a project's entire GBP footprint inside a transaction: discovered
  // locations + every synced surface. Used by disconnect and by an account
  // switch (where the old account's data must not linger). These data tables
  // cascade only on PROJECT deletion, so they have to be cleared explicitly.
  function clearGbpProjectData(tx: Pick<DatabaseClient, 'delete'>, projectId: string): void {
    for (const table of GBP_LOCATION_DATA_TABLES) {
      tx.delete(table).where(eq(table.projectId, projectId)).run()
    }
    tx.delete(gbpLocations).where(eq(gbpLocations.projectId, projectId)).run()
  }

  // Clear one location's synced data from a project, keeping the location row.
  // Deselecting a location calls this, so data from a location tracked by
  // mistake (for example another business on the same Google account) leaves
  // the project's reviews, stats and reports. Selecting it again fetches the
  // current sync windows only: rating history, older snapshots, older keyword
  // months and reviews Google no longer returns do not come back. Its reviews
  // start from a silent baseline because the rating rows that mark one are
  // cleared too.
  function clearGbpLocationData(tx: Pick<DatabaseClient, 'delete'>, projectId: string, locationName: string): void {
    for (const table of GBP_LOCATION_DATA_TABLES) {
      tx.delete(table).where(and(eq(table.projectId, projectId), eq(table.locationName, locationName))).run()
    }
  }

  // The account a project currently tracks, derived from its locations (they
  // all share one account under the one-account-per-project model). Null before
  // the first discover.
  function currentProjectAccount(projectId: string): string | null {
    const row = app.db.select({ accountName: gbpLocations.accountName })
      .from(gbpLocations)
      .where(eq(gbpLocations.projectId, projectId))
      .limit(1)
      .get()
    return row?.accountName ?? null
  }

  // POST /projects/:name/gbp/locations/discover
  // Re-discover locations from Google and upsert them. New rows get
  // `selected = body.selectAllNew`, except a location whose website is not one
  // of the project's domains, which stays unselected until someone tracks it.
  // Existing rows keep their selected state.
  // Account selection is per project: an explicit `accountName` discovers that
  // account's locations; omitting it reuses the account the project already
  // tracks (falling back to the first visible account on the first discover).
  // Pointing a project at a DIFFERENT account is destructive and requires
  // `switchAccount: true`.
  app.post<{
    Params: { name: string }
    Body: { selectAllNew?: boolean; accountName?: string; switchAccount?: boolean }
  }>('/projects/:name/gbp/locations/discover', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const client = requireGoogleClient(project.canonicalDomain, 'gbp')
    const store = requireConnectionStore()

    const parsed = gbpDiscoverRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      throw validationError(parsed.error.issues[0]?.message ?? 'Invalid discover request')
    }
    const { selectAllNew, accountName: requestedAccount, switchAccount } = parsed.data
    const conn = store.getConnection(project.canonicalDomain, 'gbp')
    if (!conn) throw notFound('Google connection', 'gbp')
    // Some stores mutate the record in place. Capture identity before the
    // first await so a response from a retired grant cannot repopulate data.
    const { grantId, createdAt, createdByProjectId, gbpAccountName } = conn
    const current = currentProjectAccount(project.id)

    const { accessToken } = await getValidToken(
      store, project.canonicalDomain, 'gbp', client,
    )

    const fetchAccounts = async () => {
      try {
        return await gbpListAccounts(accessToken)
      } catch (err) {
        if (err instanceof GbpApiError) throw gbpErrorToAppError(err, 'list accounts')
        throw err
      }
    }

    // Resolve the account this discover should target. Source of truth for a
    // project's current account is its existing locations (they all share one);
    // the connection's gbpAccountName is only a last-used cache.
    let accountName: string
    if (requestedAccount) {
      // Validate the explicit account is one the OAuth user can actually see —
      // otherwise gbpListLocations would 403/404 with a less helpful message.
      const accounts = await fetchAccounts()
      if (!accounts.some((a) => a.name === requestedAccount)) {
        const remediation = `List the accounts it can see from the CLI: \`canonry gbp accounts ${shellQuote(project.name)}\`.`
        throw validationError(`GBP account "${requestedAccount}" is not accessible to this connection. ${remediation}`, { reason: 'gbp-account-not-accessible', remediation })
      }
      accountName = requestedAccount
    } else {
      const remembered = current ?? gbpAccountName ?? null
      if (remembered) {
        accountName = remembered
      } else {
        const accounts = await fetchAccounts()
        if (accounts.length === 0) {
          throw validationError('No GBP accounts are visible to this OAuth user. Confirm the user has manager/owner access on the target Business Profile.')
        }
        accountName = accounts[0]!.name
      }
    }

    // Switching a project to a different account is destructive — it drops the
    // old account's locations + synced data. Require explicit opt-in.
    const switching = current !== null && current !== accountName
    if (switching && !switchAccount) {
      const remediation = `Send switchAccount=true to confirm (from the CLI: \`canonry gbp locations discover ${shellQuote(project.name)} --account ${shellQuote(accountName)} --switch-account\`), or disconnect Google Business Profile from the project first (from the CLI: \`canonry gbp disconnect ${shellQuote(project.name)}\`).`
      throw validationError(`This project currently tracks GBP account "${current}". Re-pointing it at "${accountName}" would replace its locations and all synced data. ${remediation}`, { reason: 'gbp-account-switch-unconfirmed', remediation })
    }

    let remoteLocations
    try {
      remoteLocations = await gbpListLocations(accessToken, accountName)
    } catch (err) {
      if (err instanceof GbpApiError) throw gbpErrorToAppError(err, 'list locations')
      throw err
    }

    const currentProject = resolveProject(app.db, request.params.name)
    const grant = store.getConnection(project.canonicalDomain, 'gbp')
    const changed = () => operationInProgress('The project, Business Profile connection or account changed during discovery. Retry with the current settings.')
    if (currentProject.id !== project.id || currentProject.canonicalDomain !== project.canonicalDomain
      || !grant || grant.grantId !== grantId || grant.createdAt !== createdAt || grant.createdByProjectId !== createdByProjectId
      || currentProjectAccount(project.id) !== current) throw changed()

    const projectDomains = projectDomainsOf(currentProject)
    // Remember the resolved account on the connection as a last-used cache.
    if (!store.updateConnection(project.canonicalDomain, 'gbp', {
      gbpAccountName: accountName,
      updatedAt: new Date().toISOString(),
    })) throw changed()

    const now = new Date().toISOString()
    app.db.transaction((tx) => {
      // On an account switch, clear the old account's footprint first so its
      // locations + synced data don't linger alongside the new account's.
      if (switching) clearGbpProjectData(tx, project.id)
      for (const remote of remoteLocations) {
        const existing = tx.select()
          .from(gbpLocations)
          .where(and(eq(gbpLocations.projectId, project.id), eq(gbpLocations.locationName, remote.name)))
          .get()
        // Owner-content profile fields (categories, description, hours, service
        // area, phone, open state), derived once and applied to both branches.
        const profile = buildLocationProfileFields(remote)
        if (existing) {
          tx.update(gbpLocations).set({
            accountName,
            displayName: remote.title ?? existing.displayName,
            primaryCategoryDisplayName: remote.categories?.primaryCategory?.displayName ?? null,
            storefrontAddress: formatStorefrontAddress(remote),
            websiteUri: remote.websiteUri ?? null,
            placeId: remote.metadata?.placeId ?? null,
            mapsUri: remote.metadata?.mapsUri ?? null,
            ...profile,
            updatedAt: now,
          }).where(eq(gbpLocations.id, existing.id)).run()
        } else {
          tx.insert(gbpLocations).values({
            id: crypto.randomUUID(),
            projectId: project.id,
            accountName,
            locationName: remote.name,
            displayName: remote.title ?? remote.name,
            primaryCategoryDisplayName: remote.categories?.primaryCategory?.displayName ?? null,
            storefrontAddress: formatStorefrontAddress(remote),
            websiteUri: remote.websiteUri ?? null,
            placeId: remote.metadata?.placeId ?? null,
            mapsUri: remote.metadata?.mapsUri ?? null,
            ...profile,
            selected: selectAllNew && gbpWebsiteMatchesProject(remote.websiteUri ?? null, projectDomains) !== false,
            createdAt: now,
            updatedAt: now,
          }).run()
        }
      }
      writeAuditLog(tx, {
        projectId: project.id,
        actor: 'api',
        action: switching ? 'gbp.account.switched' : 'gbp.locations.discovered',
        entityType: 'gbp_locations',
        diff: { account: accountName, switchedFrom: switching ? current : null, count: remoteLocations.length, selectAllNew },
      })
    })

    return listSelectionResponse(currentProject)
  })

  // GET /projects/:name/gbp/accounts — accounts the OAuth user can access, so
  // the operator can pick which one a project tracks (discover --account).
  app.get<{ Params: { name: string } }>('/projects/:name/gbp/accounts', async (request) => {
    // Same boundary: every Business Profile account the OAuth principal can
    // reach, not just this project's.
    assertNotProjectScoped(request, 'listing Business Profile accounts')

    const project = resolveProject(app.db, request.params.name)
    const client = requireGoogleClient(project.canonicalDomain, 'gbp')
    const store = requireConnectionStore()
    const conn = store.getConnection(project.canonicalDomain, 'gbp')
    if (!conn) {
      throw notConnectedRefusal(integrationNotConnected, 'No GBP connection found for this project.', 'gbp', project.name)
    }
    const { accessToken } = await getValidToken(
      store, project.canonicalDomain, 'gbp', client,
    )
    let accounts
    try {
      accounts = await gbpListAccounts(accessToken)
    } catch (err) {
      if (err instanceof GbpApiError) throw gbpErrorToAppError(err, 'list accounts')
      throw err
    }
    const response: GbpAccountListResponse = {
      accounts: accounts.map((a) => ({
        name: a.name,
        accountName: a.accountName ?? null,
        type: a.type ?? null,
        role: a.role ?? null,
      })),
      total: accounts.length,
    }
    return response
  })

  // GET /projects/:name/gbp/locations
  app.get<{
    Params: { name: string }
    Querystring: { selected?: string }
  }>('/projects/:name/gbp/locations', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const response = listSelectionResponse(project)
    const filter = request.query.selected
    if (filter === 'true' || filter === 'false') {
      const want = filter === 'true'
      response.locations = response.locations.filter((l) => l.selected === want)
    }
    return response
  })

  // PUT /projects/:name/gbp/locations/:locationName/selection
  // Note: locationName is "locations/{n}" which contains a slash. The CLI
  // and ApiClient URL-encode it.
  app.put<{
    Params: { name: string; locationName: string }
    Body: { selected?: boolean }
  }>('/projects/:name/gbp/locations/:locationName/selection', connectionRoute(app, () => ({ integration: 'gbp', action: 'select' }), async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const locationName = decodeURIComponent(request.params.locationName)

    const parsed = gbpLocationSelectionRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      throw validationError(parsed.error.issues[0]?.message ?? 'Invalid selection request')
    }
    const { selected } = parsed.data

    const existing = app.db.select().from(gbpLocations)
      .where(and(eq(gbpLocations.projectId, project.id), eq(gbpLocations.locationName, locationName)))
      .get()
    if (!existing) throw notFound('GBP location', locationName)

    const now = new Date().toISOString()
    app.db.transaction((tx) => {
      tx.update(gbpLocations).set({ selected, updatedAt: now }).where(eq(gbpLocations.id, existing.id)).run()
      // Also on a repeat deselect, so data left by an earlier deselect is cleared.
      if (!selected) clearGbpLocationData(tx, project.id, locationName)
      writeAuditLog(tx, {
        projectId: project.id,
        actor: 'api',
        action: selected ? 'gbp.location.selected' : 'gbp.location.deselected',
        entityType: 'gbp_location',
        entityId: locationName,
        ...(selected ? {} : { diff: { clearedLocationData: true } }),
      })
    })

    const refreshed = app.db.select().from(gbpLocations).where(eq(gbpLocations.id, existing.id)).get()!
    return rowToDto(refreshed, projectDomainsOf(project))
  }))

  // DELETE /projects/:name/gbp/connection
  // Removes the OAuth connection + every GBP row for the affected projects: locations and
  // all synced performance data. These data tables only cascade on project
  // deletion, so disconnect must clear them explicitly — otherwise reads
  // (metrics / keywords / place-actions / lodging / summary) keep returning
  // stale data after a disconnect, and reconnecting a different account mixes
  // the old account's rows into the project-scoped aggregates.
  app.delete<{ Params: { name: string }; Querystring: { confirmShared?: string } }>('/projects/:name/gbp/connection', connectionRoute(app, () => ({ integration: 'gbp', action: 'disconnect' }), async (request, reply, attempt) => {
    const project = resolveProject(app.db, request.params.name)
    const store = requireConnectionStore()

    const existing = store.getConnection(project.canonicalDomain, 'gbp')
    // A repeated disconnect cleans this project's orphaned data only.
    if (!existing && request.query.confirmShared !== undefined) throw notFound('Google connection', 'gbp')
    const sharing = existing ? disconnectProjects(request, project, existing, request.query.confirmShared) : [project]
    app.db.transaction((tx) => {
      for (const affected of sharing) clearGbpProjectData(tx, affected.id)
      writeAuditLog(tx, {
        projectId: project.id,
        actor: 'api',
        action: 'gbp.disconnected',
        entityType: 'gbp_connection',
      })
    })
    // The grant write is not in the transaction above. Delete it only after
    // that clear commits, so a rollback can retry the same shared project list.
    if (!existing || !store.deleteConnection(project.canonicalDomain, 'gbp')) attempt.cancelled('NOT_CONNECTED')
    const sharingCount = existing ? sharing.length : projectsSharingGoogleConnection(app.db, project.canonicalDomain).length
    if (googleOAuthDisconnectShouldRevoke(!!existing, isInstanceAdministrator(request), sharingCount)) {
      pendingOAuthFlows.revoke(project.canonicalDomain, 'gbp')
    }

    return reply.status(204).send()
  }))

  // POST /projects/:name/gbp/sync — trigger a gbp-sync run (performance data).
  app.post<{
    Params: { name: string }
    Body: { locationNames?: string[]; daysOfMetrics?: number; monthsOfKeywords?: number }
  }>('/projects/:name/gbp/sync', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const store = requireConnectionStore()
    const conn = store.getConnection(project.canonicalDomain, 'gbp')
    if (!conn) {
      throw notConnectedRefusal(integrationNotConnected, 'No GBP connection found for this project.', 'gbp', project.name)
    }

    const parsed = gbpSyncRequestSchema.safeParse(request.body ?? {})
    if (!parsed.success) {
      throw validationError(parsed.error.issues[0]?.message ?? 'Invalid sync request')
    }

    const now = new Date().toISOString()
    const runId = crypto.randomUUID()
    app.db.insert(runs).values({
      id: runId,
      projectId: project.id,
      kind: RunKinds['gbp-sync'],
      status: RunStatuses.queued,
      trigger: syncRunTrigger(opts.claimScheduledSync, project.name, RunKinds['gbp-sync']),
      createdAt: now,
    }).run()

    opts.onGbpSyncRequested?.(runId, project.id, parsed.data)
    return { runId, status: 'running' }
  })

  // GET /projects/:name/gbp/metrics — stored daily performance metrics for the
  // `days` (default 30) up to the newest stored day.
  app.get<{
    Params: { name: string }
    Querystring: { locationName?: string; metric?: string; days?: string }
  }>('/projects/:name/gbp/metrics', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const { locationName, metric } = request.query
    const rows = readGbpDailyMetrics(app.db, {
      projectId: project.id,
      locationNames: locationName ? [locationName] : undefined,
      metric,
      days: parseGbpMetricsDays(request.query.days),
    })
    return {
      metrics: rows.map((r) => ({ locationName: r.locationName, date: r.date, metric: r.metric, value: r.value })),
      total: rows.length,
    }
  })

  // GET /projects/:name/gbp/keywords — stored keyword impressions (each row
  // is one keyword aggregated over its [periodStart, periodEnd] window).
  app.get<{
    Params: { name: string }
    Querystring: { locationName?: string; month?: string }
  }>('/projects/:name/gbp/keywords', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const { month, locationName } = request.query
    if (month !== undefined && !reportMonthSchema.safeParse(month).success) throw validationError('Expected month in YYYY-MM format.')
    // Google aggregates an entire requested range. A month must use its own
    // saved series, never a trailing window that happens to contain it.
    const rows = month === undefined
      ? app.db.select().from(gbpKeywordImpressions).where(and(
          eq(gbpKeywordImpressions.projectId, project.id),
          locationName ? eq(gbpKeywordImpressions.locationName, locationName) : undefined,
        )).all()
      : app.db.select({
          locationName: gbpKeywordMonthly.locationName, keyword: gbpKeywordMonthly.keyword,
          periodStart: gbpKeywordMonthly.month, periodEnd: gbpKeywordMonthly.month,
          valueCount: gbpKeywordMonthly.valueCount, valueThreshold: gbpKeywordMonthly.valueThreshold,
        }).from(gbpKeywordMonthly).where(and(
          eq(gbpKeywordMonthly.projectId, project.id), eq(gbpKeywordMonthly.month, month),
          locationName ? eq(gbpKeywordMonthly.locationName, locationName) : undefined,
        )).all()
    // Lead with exact-value keywords (highest impressions first); thresholded
    // rows have no exact count so they sort last.
    rows.sort((a, b) => (b.valueCount ?? -1) - (a.valueCount ?? -1))
    const thresholded = rows.filter((r) => r.valueThreshold !== null).length
    return {
      keywords: rows.map((r) => ({
        locationName: r.locationName,
        periodStart: r.periodStart,
        periodEnd: r.periodEnd,
        keyword: r.keyword,
        valueCount: r.valueCount ?? null,
        valueThreshold: r.valueThreshold ?? null,
      })),
      total: rows.length,
      thresholdedPct: percentOf(thresholded, rows.length) ?? 0,
    }
  })

  // GET /projects/:name/gbp/place-actions — stored booking / reservation CTAs.
  app.get<{
    Params: { name: string }
    Querystring: { locationName?: string }
  }>('/projects/:name/gbp/place-actions', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const conditions = [eq(gbpPlaceActions.projectId, project.id)]
    if (request.query.locationName) conditions.push(eq(gbpPlaceActions.locationName, request.query.locationName))
    const rows = app.db.select().from(gbpPlaceActions).where(and(...conditions)).all()
    return {
      placeActions: rows.map((r) => ({
        locationName: r.locationName,
        placeActionLinkName: r.placeActionLinkName,
        placeActionType: r.placeActionType,
        uri: r.uri ?? null,
        isPreferred: Boolean(r.isPreferred),
        providerType: r.providerType ?? null,
      })),
      total: rows.length,
    }
  })

  // GET /projects/:name/gbp/lodging — latest lodging snapshot per location.
  app.get<{
    Params: { name: string }
    Querystring: { locationName?: string }
  }>('/projects/:name/gbp/lodging', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const conditions = [eq(gbpLodgingSnapshots.projectId, project.id)]
    if (request.query.locationName) conditions.push(eq(gbpLodgingSnapshots.locationName, request.query.locationName))
    const rows = app.db.select().from(gbpLodgingSnapshots)
      .where(and(...conditions))
      .orderBy(desc(gbpLodgingSnapshots.syncedAt))
      .all()
    // Collapse to the latest snapshot per location.
    const latestByLocation = new Map<string, typeof rows[number]>()
    for (const row of rows) {
      if (!latestByLocation.has(row.locationName)) latestByLocation.set(row.locationName, row)
    }
    const lodging = [...latestByLocation.values()].map((r) => ({
      locationName: r.locationName,
      populatedGroupCount: r.populatedGroupCount,
      syncedAt: r.syncedAt,
      attributes: r.attributes,
    }))
    return { lodging, total: lodging.length }
  })

  // GET /projects/:name/gbp/attributes — latest owner-set attributes snapshot
  // per location. Generic across business categories (distinct from the
  // hotels-only /gbp/lodging and the public-side /gbp/places).
  app.get<{
    Params: { name: string }
    Querystring: { locationName?: string }
  }>('/projects/:name/gbp/attributes', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const conditions = [eq(gbpAttributesSnapshots.projectId, project.id)]
    if (request.query.locationName) conditions.push(eq(gbpAttributesSnapshots.locationName, request.query.locationName))
    const rows = app.db.select().from(gbpAttributesSnapshots)
      .where(and(...conditions))
      .orderBy(desc(gbpAttributesSnapshots.syncedAt))
      .all()
    // Collapse to the latest snapshot per location.
    const latestByLocation = new Map<string, typeof rows[number]>()
    for (const row of rows) {
      if (!latestByLocation.has(row.locationName)) latestByLocation.set(row.locationName, row)
    }
    type StoredGbpAttribute = {
      name: string
      valueType: string
      values: (boolean | string)[]
      unsetValues?: string[]
      uris: string[]
    }
    const attributes = [...latestByLocation.values()].map((r) => ({
      locationName: r.locationName,
      attributeCount: r.attributeCount,
      syncedAt: r.syncedAt,
      attributes: (r.attributes as StoredGbpAttribute[]).map((attr) => ({
        ...attr,
        unsetValues: attr.unsetValues ?? [],
      })),
    }))
    return { attributes, total: attributes.length }
  })

  // GET /projects/:name/gbp/places — latest Places (New) rendered-listing
  // snapshot per location, with the server-derived `amenities` cross-reference
  // signal (#648). Mirrors /gbp/lodging: collapses to the latest snapshot.
  app.get<{
    Params: { name: string }
    Querystring: { locationName?: string }
  }>('/projects/:name/gbp/places', async (request): Promise<GbpPlaceDetailsListResponse> => {
    const project = resolveProject(app.db, request.params.name)
    const conditions = [eq(gbpPlaceDetails.projectId, project.id)]
    if (request.query.locationName) conditions.push(eq(gbpPlaceDetails.locationName, request.query.locationName))
    const rows = app.db.select().from(gbpPlaceDetails)
      .where(and(...conditions))
      .orderBy(desc(gbpPlaceDetails.syncedAt))
      .all()
    const latestByLocation = new Map<string, typeof rows[number]>()
    for (const row of rows) {
      if (!latestByLocation.has(row.locationName)) latestByLocation.set(row.locationName, row)
    }
    const places = [...latestByLocation.values()].map((r) => ({
      locationName: r.locationName,
      placeId: r.placeId,
      tier: r.tier,
      // Derived server-side so agents/UI consume the same amenity list.
      amenities: extractPlaceAmenities(r.attributes as PlaceDetails),
      syncedAt: r.syncedAt,
      place: r.attributes,
    }))
    return { places, total: places.length }
  })

  // GET /projects/:name/gbp/reviews — stored reviews newest first, from the
  // Business Profile v4 API or the public Places fallback (a review both stored
  // is listed once, see `withoutRepeatedPlacesReviews`), plus each location's
  // v4 access state and latest rating. `negative` means at or below the
  // project's threshold (`negativeReviewMaxStars`, 3 by default), the one the
  // `review.negative` webhook uses, so reads and alerts never disagree.
  app.get<{
    Params: { name: string }
    Querystring: { locationName?: string; negative?: string; limit?: string }
  }>('/projects/:name/gbp/reviews', async (request): Promise<GbpReviewListResponse> => {
    const project = resolveProject(app.db, request.params.name)
    const { locationName } = request.query
    const negativeOnly = parseReviewNegativeFlag(request.query.negative)
    if (negativeOnly === null) throw validationError('"negative" must be "true" or "false"')
    const limit = parseReviewLimit(request.query.limit)
    const negativeMaxStars = resolveNegativeReviewMaxStars(readNegativeReviewMaxStars(app.db, project.id))

    // Selected locations, or the one asked for even if it is no longer selected.
    const locationRows = app.db.select().from(gbpLocations)
      .where(and(
        eq(gbpLocations.projectId, project.id),
        locationName ? eq(gbpLocations.locationName, locationName) : eq(gbpLocations.selected, true),
      ))
      .orderBy(gbpLocations.displayName)
      .all()
    // Only the source still being fetched keeps advancing `observed_at`, so the
    // most recent row per location is the current rating.
    const latestRating = new Map<string, typeof gbpReviewRatings.$inferSelect>()
    for (const row of app.db.select().from(gbpReviewRatings)
      .where(eq(gbpReviewRatings.projectId, project.id))
      .orderBy(desc(gbpReviewRatings.observedAt))
      .all()) {
      if (!latestRating.has(row.locationName)) latestRating.set(row.locationName, row)
    }
    const locations = locationRows.map((loc) => {
      const rating = latestRating.get(loc.locationName)
      return {
        locationName: loc.locationName,
        displayName: loc.displayName,
        reviewsAccess: loc.reviewsAccess ?? null,
        reviewsAccessReason: loc.reviewsAccessReason ?? null,
        reviewsCheckedAt: loc.reviewsCheckedAt ?? null,
        rating: rating?.rating ?? null,
        reviewCount: rating?.reviewCount ?? null,
        ratingOrigin: rating?.origin ?? null,
        ratingObservedAt: rating?.observedAt ?? null,
      }
    })

    const conditions = [eq(gbpReviews.projectId, project.id)]
    if (locationName) conditions.push(eq(gbpReviews.locationName, locationName))
    const scoped = app.db.select().from(gbpReviews)
      .where(and(...conditions))
      .orderBy(desc(gbpReviews.updateTime), gbpReviews.reviewName)
      .all()
    const listed = withoutRepeatedPlacesReviews(app.db, project.id, scoped)
      .filter((r) => !negativeOnly || isNegativeReviewRating(r.starRating, negativeMaxStars))
    const total = listed.length
    const reviews = listed.slice(0, limit)
      .map((r) => ({
        locationName: r.locationName,
        origin: r.origin,
        reviewName: r.reviewName,
        starRating: r.starRating,
        negative: isNegativeReviewRating(r.starRating, negativeMaxStars),
        comment: r.comment,
        reviewerName: r.reviewerName,
        createTime: r.createTime,
        updateTime: r.updateTime,
        // Places does not expose owner replies, so "no reply stored" means unknown there.
        replied: r.origin === 'places' ? null : r.replyComment !== null,
        replyComment: r.replyComment,
        replyUpdateTime: r.replyUpdateTime,
        reviewUri: r.reviewUri,
        firstSeenAt: r.firstSeenAt,
        lastSeenAt: r.lastSeenAt,
        alertState: r.alertState,
        alertStateAt: r.alertStateAt,
      }))
    return { negativeMaxStars, locations, reviews, total }
  })

  // GET /projects/:name/gbp/summary — composite, all derived numbers server-side.
  app.get<{
    Params: { name: string }
    Querystring: { locationName?: string }
  }>('/projects/:name/gbp/summary', async (request) => {
    const project = resolveProject(app.db, request.params.name)
    const locationName = request.query.locationName ?? null

    // The summary describes the locations the project actually tracks. With no
    // explicit location it covers the SELECTED locations only — a deselected
    // location's stale synced rows must not pollute the aggregates, and the
    // reported locationCount has to match the data the numbers came from. An
    // explicit locationName narrows to that one location regardless of its
    // selection state (operator inspecting a specific location).
    const locationNames = locationName
      ? [locationName]
      : app.db.select({ n: gbpLocations.locationName })
          .from(gbpLocations)
          .where(and(eq(gbpLocations.projectId, project.id), eq(gbpLocations.selected, true)))
          .all().map((r) => r.n)

    const today = new Date().toISOString().slice(0, 10)
    if (locationNames.length === 0) {
      return buildGbpSummary({
        locationName, locationCount: 0, asOfDate: today,
        dailyMetrics: [], keywords: [], placeActions: [], lodging: [], locationProfiles: [],
      })
    }

    const metricRows = readGbpDailyMetrics(app.db, { projectId: project.id, locationNames })
    const dailyMetrics = metricRows.map((r) => ({ metric: r.metric, date: r.date, value: r.value }))
    const freshness = computeFreshness(dailyMetrics, today)
    const window28Rows = freshness.dataThroughDate
      ? readGbpDailyMetrics(app.db, {
          projectId: project.id,
          locationNames,
          endDate: freshness.dataThroughDate,
          days: 56,
        })
      : []
    const keywordRows = app.db.select().from(gbpKeywordImpressions)
      .where(and(eq(gbpKeywordImpressions.projectId, project.id), inArray(gbpKeywordImpressions.locationName, locationNames))).all()
    const placeActionRows = app.db.select().from(gbpPlaceActions)
      .where(and(eq(gbpPlaceActions.projectId, project.id), inArray(gbpPlaceActions.locationName, locationNames))).all()
    const lodgingRows = app.db.select().from(gbpLodgingSnapshots)
      .where(and(eq(gbpLodgingSnapshots.projectId, project.id), inArray(gbpLodgingSnapshots.locationName, locationNames)))
      .orderBy(desc(gbpLodgingSnapshots.syncedAt))
      .all()
    const latestLodgingByLocation = new Map<string, { locationName: string; populatedGroupCount: number }>()
    for (const row of lodgingRows) {
      if (!latestLodgingByLocation.has(row.locationName)) {
        latestLodgingByLocation.set(row.locationName, { locationName: row.locationName, populatedGroupCount: row.populatedGroupCount })
      }
    }
    // Owner-content profile completeness over the in-scope locations.
    const profileRows = app.db.select({
      additionalCategories: gbpLocations.additionalCategories,
      description: gbpLocations.description,
      serviceArea: gbpLocations.serviceArea,
      regularHours: gbpLocations.regularHours,
      primaryPhone: gbpLocations.primaryPhone,
      openStatus: gbpLocations.openStatus,
    }).from(gbpLocations)
      .where(and(eq(gbpLocations.projectId, project.id), inArray(gbpLocations.locationName, locationNames))).all()

    // Pass the server "today"; buildGbpSummary derives the complete-day anchor
    // from the data (latest non-zero day) so the reporting-lag tail never
    // contaminates the recent-vs-prior deltas, and reports freshness explicitly.
    return buildGbpSummary({
      locationName,
      locationCount: locationNames.length,
      asOfDate: today,
      dailyMetrics,
      window28DailyMetrics: window28Rows.map((r) => ({ metric: r.metric, date: r.date, value: r.value })),
      keywords: keywordRows.map((r) => ({ valueCount: r.valueCount ?? null, valueThreshold: r.valueThreshold ?? null })),
      placeActions: placeActionRows.map((r) => ({ placeActionType: r.placeActionType, providerType: r.providerType ?? null })),
      lodging: [...latestLodgingByLocation.values()],
      locationProfiles: profileRows,
    })
  })

}

const REVIEW_LIST_DEFAULT_LIMIT = 50
const REVIEW_LIST_MAX_LIMIT = 500

function parseReviewNegativeFlag(value: string | undefined): boolean | null {
  if (value === undefined || value === '' || value === 'false' || value === '0') return false
  if (value === 'true' || value === '1') return true
  return null
}

/**
 * The stored reviews a read lists. Business Profile v4 returns every review on
 * a listing and the Places fallback at most five, and both stay stored because
 * Places rows carry alert history. Where v4 covers a location (the rule the
 * alert dispatcher applies), its Places rows are left out. Where it no longer
 * does, a Places row is left out only when it repeats a stored v4 review, so
 * one review never counts twice.
 */
/**
 * Reusable per-project Places review dedup filter. Loads coverage + v4 copy
 * identities lazily on the first Places review seen so callers batching over
 * multiple candidate windows pay at most one lookup per request.
 */
export function createPlacesReviewFilter(
  db: DatabaseClient,
  projectId: string,
): <T extends { locationName: string; origin: string; reviewerName: string | null; createTime: string | null }>(rows: T[]) => T[] {
  let state: { covered: Set<string>; v4Copies: Set<string> } | null = null
  const load = () => {
    if (state !== null) return state
    const v4Locations = new Set(db.select({ locationName: gbpReviewRatings.locationName }).from(gbpReviewRatings)
      .where(and(eq(gbpReviewRatings.projectId, projectId), eq(gbpReviewRatings.origin, 'gbp')))
      .all()
      .map((row) => row.locationName))
    const covered = new Set(db.select({ locationName: gbpLocations.locationName, reviewsAccess: gbpLocations.reviewsAccess })
      .from(gbpLocations)
      .where(eq(gbpLocations.projectId, projectId))
      .all()
      .filter((loc) => businessProfileReviewsCover(loc.reviewsAccess ?? null, v4Locations.has(loc.locationName)))
      .map((loc) => loc.locationName))
    const v4Copies = new Set(db.select({ locationName: gbpReviews.locationName, reviewerName: gbpReviews.reviewerName, createTime: gbpReviews.createTime })
      .from(gbpReviews)
      .where(and(eq(gbpReviews.projectId, projectId), eq(gbpReviews.origin, 'gbp')))
      .all()
      .map(reviewIdentity)
      .filter((key): key is string => key !== null))
    state = { covered, v4Copies }
    return state
  }
  return (rows) => {
    if (!rows.some((r) => r.origin === 'places')) return rows
    const { covered, v4Copies } = load()
    return rows.filter((r) => {
      if (r.origin !== 'places') return true
      if (covered.has(r.locationName)) return false
      const identity = reviewIdentity(r)
      return identity === null || !v4Copies.has(identity)
    })
  }
}

export function withoutRepeatedPlacesReviews<
  T extends { locationName: string; origin: string; reviewerName: string | null; createTime: string | null },
>(db: DatabaseClient, projectId: string, rows: T[]): T[] {
  return createPlacesReviewFilter(db, projectId)(rows)
}

/**
 * One review's identity across both sources, which name it differently:
 * location, reviewer, and the second it was created. Null when either is
 * missing, so an unidentifiable review is never taken for a copy.
 */
function reviewIdentity(review: { locationName: string; reviewerName: string | null; createTime: string | null }): string | null {
  const reviewer = review.reviewerName?.trim().toLowerCase()
  const created = review.createTime === null ? Number.NaN : Date.parse(review.createTime)
  if (!reviewer || !Number.isFinite(created)) return null
  return `${review.locationName}\n${reviewer}\n${Math.floor(created / 1000)}`
}

function parseGscReportParams<Params>(schema: ZodType<Params>, query: Record<string, unknown>): Params {
  const parsed = schema.safeParse(query)
  if (parsed.success) return parsed.data
  const issue = parsed.error.issues[0]!
  throw validationError(`Invalid Search Console report ${issue.path.join('.') || 'parameters'}: ${issue.message}`)
}

/** Large decimal page bounds mean all rows or a page beyond the end. */
function gscPageInteger(raw: string | undefined, key: 'limit' | 'offset', fallback: number): number {
  if (raw === undefined) return fallback
  const parsed = parseDecimalInteger(raw)
  if (parsed !== null) return parsed
  // The query totals API accepts bounds even wider than SQLite integers.
  if (typeof raw === 'string' && /^\+?\d+$/.test(raw.trim())) return Number.MAX_SAFE_INTEGER
  // Invalid GSC offsets have always selected the first page.
  if (key === 'offset') return 0
  throw validationError('"limit" must be an integer')
}

function parseReviewLimit(value: string | undefined): number {
  if (value === undefined || value === '') return REVIEW_LIST_DEFAULT_LIMIT
  const parsed = parseDecimalInteger(value)
  if (parsed === null || parsed < 1 || parsed > REVIEW_LIST_MAX_LIMIT) {
    throw validationError(`"limit" must be an integer from 1 to ${REVIEW_LIST_MAX_LIMIT}`)
  }
  return parsed
}
