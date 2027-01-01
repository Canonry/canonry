export const GA4_DATA_API_BASE = 'https://analyticsdata.googleapis.com/v1beta'
export const GA4_ADMIN_API_BASE = 'https://analyticsadmin.googleapis.com/v1beta'
/** The two Analytics APIs as Google Cloud names them, for a refusal that one is off. */
export const GA4_DATA_API = { service: 'analyticsdata.googleapis.com', apiName: 'Google Analytics Data API' } as const
export const GA4_ADMIN_API = { service: 'analyticsadmin.googleapis.com', apiName: 'Google Analytics Admin API' } as const
export const GA4_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly'
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
export const GA4_DEFAULT_SYNC_DAYS = 30
export const GA4_MAX_SYNC_DAYS = 180

interface Ga4SyncWindow {
  /** What the caller asked for, after defaulting. Never `NaN`. */
  requestedDays: number
  /** What will actually be fetched — `requestedDays` bounded to `[1, GA4_MAX_SYNC_DAYS]`. */
  effectiveDays: number
  /** True when the bound moved the window, i.e. the caller did not get the range they asked for. */
  clamped: boolean
}

function boundSyncWindow(requestedDays: number): Ga4SyncWindow {
  const effectiveDays = Math.min(Math.max(1, requestedDays), GA4_MAX_SYNC_DAYS)
  return { requestedDays, effectiveDays, clamped: effectiveDays !== requestedDays }
}

/**
 * Resolve a caller-supplied sync window into the window that will actually be
 * fetched, and say whether the two differ.
 *
 * Detail reports bound `days` to `[1, GA4_MAX_SYNC_DAYS]`.
 * The sync response reports the effective window alongside the requested
 * window. Callers can distinguish a clamped request from sparse property data.
 * This helper keeps the route and report fetches on the same bound.
 *
 * A non-finite `days` (e.g. `parseInt('abc')`) falls back to the default
 * rather than propagating `NaN` into the response contract.
 */
export function resolveGa4SyncDays(days?: number | null): Ga4SyncWindow {
  const requestedDays = days != null && Number.isFinite(days)
    ? Math.trunc(days)
    : GA4_DEFAULT_SYNC_DAYS
  return boundSyncWindow(requestedDays)
}

// Timeout for the OAuth token exchange and Admin API reads (30 s): small
// requests that answer in about a second. Keeps a stalled endpoint from
// hanging a sync.
export const GA4_REQUEST_TIMEOUT_MS = 30_000

// Timeout for a Data API report (60 s). GA4 counts distinct users over each
// whole date range, so the 90- and 180-day overview reports are the slow ones:
// one property's took 20 to 30 s for days, then ran past 30 s on every attempt
// and failed the whole sync. This is twice that observed worst case.
export const GA4_REPORT_TIMEOUT_MS = 60_000

// How many times a request that ran out its timeout is tried again. Each retry
// waits out the full timeout once more, so a report GA4 is still computing is
// given one more chance, not three: four 30 s attempts at the same report all
// ran out. 429 and 5xx answers keep the full GA4_MAX_RETRIES budget.
export const GA4_MAX_TIMEOUT_RETRIES = 1

// Safety limit: max pagination iterations to prevent infinite loops.
export const GA4_MAX_PAGES = 50

// GA4 Data API caps concurrent requests per property at 10. We hold the in-flight
// budget well under that — a sync fires 5-7 top-level fetches (`fetchAggregateSummary`
// + 3x `fetchWindowSummary` + traffic + AI + social) in parallel, each of which
// then paginates serially, so bursts of 6+ concurrent calls were routinely
// crossing the limit and surfacing as 429 QUOTA_EXCEEDED.
export const GA4_MAX_CONCURRENT_REQUESTS = 4

// Retry budget for transient failures (429, 5xx). With initialDelay=1s and
// doubling: 1s, 2s, 4s — total worst-case sleep ~7s before giving up. Honors
// the GA4 API's `Retry-After` header when present, overriding the computed delay.
export const GA4_MAX_RETRIES = 3
export const GA4_INITIAL_RETRY_DELAY_MS = 1000

/**
 * GA4 dimension names used in `runReport` requests. Centralized so a typo or
 * naming change (e.g. the `sessionDefaultChannelGroup` vs. `…Grouping` drift
 * that broke CI when source/test diverged) is impossible — every call site
 * and every test imports the same identifier.
 *
 * Lint blocks raw use of these string values outside this file via
 * `canonry-guards/no-inline-ga4-dimension` in `.oxlintrc.json`.
 */
export const GA4_DIMENSIONS = {
  date: 'date',
  landingPagePlusQueryString: 'landingPagePlusQueryString',
  sessionSource: 'sessionSource',
  sessionMedium: 'sessionMedium',
  sessionManualSource: 'sessionManualSource',
  sessionManualMedium: 'sessionManualMedium',
  firstUserSource: 'firstUserSource',
  firstUserMedium: 'firstUserMedium',
  /**
   * The channel group of the source and medium that first acquired the user,
   * the first-user counterpart of `sessionDefaultChannelGroup` (deprecated
   * name `firstUserDefaultChannelGrouping`, getMetadata, captured live).
   */
  firstUserDefaultChannelGroup: 'firstUserDefaultChannelGroup',
  sessionDefaultChannelGrouping: 'sessionDefaultChannelGrouping',
  sessionDefaultChannelGroup: 'sessionDefaultChannelGroup',
  hostName: 'hostName',
  eventName: 'eventName',
  pagePath: 'pagePath',
} as const

/** GA4 metric names used in `runReport` requests. Same rationale as `GA4_DIMENSIONS`. */
export const GA4_METRICS = {
  sessions: 'sessions',
  totalUsers: 'totalUsers',
  eventCount: 'eventCount',
  /** Share of sessions that were engaged. A real GA4 metric — request it directly. */
  engagementRate: 'engagementRate',
  /**
   * First-time users, a real GA4 metric requested directly.
   *
   * Not an input to a returning-users figure: a visitor can be first-seen and
   * return inside the same range, so subtracting this from totalUsers does not
   * reconstruct one.
   */
  newUsers: 'newUsers',
  /**
   * GA4's "Active users". In the Search Console landing-page report it is the
   * plain metric from the same request as the Search Console metrics: that
   * reproduced GA4's own report exactly, while filtering it to google / organic
   * sessions did not (captured live, 2026-10-08).
   */
  activeUsers: 'activeUsers',
  /** GA4's "Views": web pages and app screens viewed. */
  screenPageViews: 'screenPageViews',
  /** GA4's "Key events" (named "conversions" until 2024). */
  keyEvents: 'keyEvents',
  /**
   * Engaged time in seconds, summed. GA4's "Average engagement time" is this
   * divided by `activeUsers` over the same span.
   */
  userEngagementDuration: 'userEngagementDuration',
  /** Share of sessions that were not engaged (0-1), GA4's own figure. */
  bounceRate: 'bounceRate',
  /**
   * Search Console metrics a GA4 property exposes once it is linked to Search
   * Console. Compatible only with the landing page, device and country
   * dimensions: `date`, `sessionSource`, `sessionMedium` and
   * `sessionDefaultChannelGroup` are INCOMPATIBLE (checkCompatibility, captured
   * live), so the report is one request per window with no daily rows and no
   * source filter.
   */
  organicGoogleSearchClicks: 'organicGoogleSearchClicks',
  organicGoogleSearchImpressions: 'organicGoogleSearchImpressions',
  organicGoogleSearchClickThroughRate: 'organicGoogleSearchClickThroughRate',
  organicGoogleSearchAveragePosition: 'organicGoogleSearchAveragePosition',
} as const

/**
 * Most landing-page rows stored per window of the Search Console landing-page
 * report. Rows are requested by clicks, then impressions (both descending), so
 * a capped window keeps the pages with the most search traffic, and the stored
 * window says it was capped.
 */
export const GA4_SEARCH_LANDING_MAX_ROWS = 10_000

/** Rows requested per page of the Search Console landing-page report. */
export const GA4_SEARCH_LANDING_PAGE_SIZE = 10_000

/** Change when the report's request or parsing semantics invalidate stored window reuse. */
export const GA4_SEARCH_LANDING_REPORT_DEFINITION = 'search-landing-v2'
