import crypto from 'node:crypto'
import {
  AI_REFERRAL_ENGINE_DEFINITIONS,
  GA4_AI_ASSISTANT_CHANNEL_GROUP,
  GA_OVERVIEW_HISTORY_DAYS,
  GA_OVERVIEW_WINDOWS,
  GA_OVERVIEW_WINDOW_DAYS,
  GA_SEARCH_LANDING_WINDOWS,
  GA_SEARCH_LANDING_WINDOW_DAYS,
  classifyAiReferralTrafficClass,
  compactDateToIso,
  describeError,
  describeFetchError,
  escapeRegExp,
  gaOverviewComparisonDaysAgo,
  gaOverviewComparisonRanges,
  googleApiDisabledRepair,
  googleRepairText,
  isoDateDaysBeforeInTimeZone,
  inclusiveDayCount,
  parseBoundedRate,
  readGoogleApiDisabled,
  shiftIsoCalendarDate,
  withRetry,
} from '@canonry/canonry-contracts'
import type { GaOverviewWindow, GaSearchLandingWindow, GoogleApiDisabled } from '@canonry/canonry-contracts'

async function fetchWithContext(input: string | URL, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init)
  } catch (error) {
    const contextual = new Error(describeFetchError(error, input), { cause: error })
    if (error instanceof Error) contextual.name = error.name
    throw contextual
  }
}
import {
  GA4_ADMIN_API,
  GA4_ADMIN_API_BASE,
  GA4_DATA_API,
  GA4_DATA_API_BASE,
  GA4_SCOPE,
  GOOGLE_TOKEN_URL,
  resolveGa4SyncDays,
  GA4_REQUEST_TIMEOUT_MS,
  GA4_REPORT_TIMEOUT_MS,
  GA4_MAX_TIMEOUT_RETRIES,
  GA4_MAX_PAGES,
  GA4_MAX_SYNC_DAYS,
  GA4_MAX_CONCURRENT_REQUESTS,
  GA4_MAX_RETRIES,
  GA4_INITIAL_RETRY_DELAY_MS,
  GA4_SEARCH_LANDING_MAX_ROWS,
  GA4_SEARCH_LANDING_PAGE_SIZE,
  GA4_DIMENSIONS as DIM,
  GA4_METRICS as MET,
} from './constants.js'
import type {
  GA4AiReferralRow,
  GA4SocialReferralRow,
  GA4ReportRow,
  GA4RunReportRequest,
  GA4RunReportResponse,
  GA4PageMetricRow,
  GA4PageMetricsReport,
  GA4PageMetricsTotals,
  GA4PageMetricsWindowReport,
  GA4SearchLandingMetrics,
  GA4SearchLandingPageRow,
  GA4SearchLandingReport,
  GA4SearchLandingWindowReport,
  GA4SourceDimension,
  GA4StringFilter,
  GA4TrafficRow,
  GA4AcquisitionReport,
  GA4LeadEventReport,
  GA4LeadEventRow,
} from './types.js'
import { GA4ApiError } from './types.js'

function validateClientEmail(clientEmail: string): void {
  if (!clientEmail || typeof clientEmail !== 'string' || clientEmail.trim().length === 0) {
    throw new GA4ApiError('Client email is required and must be a non-empty string', 400)
  }
  // Simple email format check
  if (!clientEmail.includes('@')) {
    throw new GA4ApiError('Client email must be a valid email address', 400)
  }
}

function validatePrivateKey(privateKey: string): void {
  if (!privateKey || typeof privateKey !== 'string' || privateKey.trim().length === 0) {
    throw new GA4ApiError('Private key is required and must be a non-empty string', 400)
  }
}

function validatePropertyId(propertyId: string): void {
  if (!propertyId || typeof propertyId !== 'string' || propertyId.trim().length === 0) {
    throw new GA4ApiError('Property ID is required and must be a non-empty string', 400)
  }
  // GA4 property ID format: numeric only (GA4 property IDs are numbers)
  if (!/^\d+$/.test(propertyId)) {
    throw new GA4ApiError('Property ID must be a numeric string', 400)
  }
}

function validateAccessToken(accessToken: string): void {
  if (!accessToken || typeof accessToken !== 'string' || accessToken.trim().length === 0) {
    throw new GA4ApiError('Access token is required and must be a non-empty string', 400)
  }
}

function validateScope(scope: string): void {
  if (!scope || typeof scope !== 'string' || scope.trim().length === 0) {
    throw new GA4ApiError('Scope is required and must be a non-empty string', 400)
  }
}

function ga4Log(level: 'info' | 'error', action: string, ctx?: Record<string, unknown>): void {
  const entry: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    module: 'GA4Client',
    action,
    ...ctx,
  }
  // Sanitize potential secrets
  if (entry.accessToken) entry.accessToken = '***'
  if (entry.privateKey) entry.privateKey = '***'

  const stream = level === 'error' ? process.stderr : process.stdout
  stream.write(JSON.stringify(entry) + '\n')
}

/**
 * Create a signed JWT for Google service account authentication.
 * Uses Node.js built-in crypto — no external dependencies.
 */
export function createServiceAccountJwt(clientEmail: string, privateKey: string, scope: string): string {
  validateClientEmail(clientEmail)
  validatePrivateKey(privateKey)
  validateScope(scope)
  const now = Math.floor(Date.now() / 1000)
  const header = { alg: 'RS256', typ: 'JWT' }
  const payload = {
    iss: clientEmail,
    scope,
    aud: GOOGLE_TOKEN_URL,
    iat: now,
    exp: now + 3600, // 1 hour
  }

  const encode = (obj: object) =>
    Buffer.from(JSON.stringify(obj)).toString('base64url')

  const headerB64 = encode(header)
  const payloadB64 = encode(payload)
  const signingInput = `${headerB64}.${payloadB64}`

  const sign = crypto.createSign('RSA-SHA256')
  sign.update(signingInput)
  const signature = sign.sign(privateKey, 'base64url')

  return `${signingInput}.${signature}`
}

/**
 * Exchange a signed JWT for a Google OAuth2 access token.
 */
export async function getAccessToken(clientEmail: string, privateKey: string): Promise<string> {
  const jwt = createServiceAccountJwt(clientEmail, privateKey, GA4_SCOPE)

  const res = await fetchWithContext(GOOGLE_TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: jwt,
    }),
    signal: AbortSignal.timeout(GA4_REQUEST_TIMEOUT_MS),
  })

  if (!res.ok) {
    const body = await res.text().catch(() => '')
    ga4Log('error', 'token.failed', { httpStatus: res.status })
    // Sanitize: avoid leaking private key or client email details from OAuth error responses
    const detail = body.length <= 200 ? body : `${body.slice(0, 200)}... [truncated]`
    const sanitizedDetail = detail
      .replace(new RegExp(escapeRegExp(clientEmail), 'g'), '***')
      .replace(new RegExp(escapeRegExp(privateKey.slice(0, 32)), 'g'), '***')
    throw new GA4ApiError(`Failed to get access token: ${sanitizedDetail}`, res.status)
  }

  const data = (await res.json()) as { access_token: string; expires_in: number }
  return data.access_token
}

// --- Concurrency limiter ------------------------------------------------------
// A single GA4 sync fans out into 5-7 top-level fetches, each of which then
// paginates serially. With unbounded concurrency we routinely burst over GA4's
// 10-concurrent-requests-per-property cap. The semaphore below pins the in-flight
// count for *all* GA4 fetches in this process to GA4_MAX_CONCURRENT_REQUESTS,
// regardless of which top-level call originated them.
let gaInFlight = 0
const gaWaitQueue: Array<() => void> = []

async function acquireGa4Slot(): Promise<void> {
  if (gaInFlight < GA4_MAX_CONCURRENT_REQUESTS) {
    gaInFlight++
    return
  }
  await new Promise<void>((resolve) => gaWaitQueue.push(resolve))
  // Slot was handed off — see releaseGa4Slot — so gaInFlight already reflects us.
}

function releaseGa4Slot(): void {
  const next = gaWaitQueue.shift()
  if (next) {
    // Hand the slot straight to the waiter; in-flight count stays the same.
    next()
  } else {
    gaInFlight--
  }
}

async function withGa4Limit<T>(fn: () => Promise<T>): Promise<T> {
  await acquireGa4Slot()
  try {
    return await fn()
  } finally {
    releaseGa4Slot()
  }
}

// Exposed for tests that want to assert the semaphore is empty / reset state
// after exercising error paths. Not part of the public API.
export function _resetGa4ConcurrencyStateForTests(): void {
  gaInFlight = 0
  gaWaitQueue.length = 0
}

// --- Retry with exponential backoff ------------------------------------------
// Retries 429 and 5xx responses up to GA4_MAX_RETRIES times with delays of
// 1s, 2s, 4s … (doubling). If GA4 returned a `Retry-After` header, we honor
// that value instead of the computed backoff.
function parseRetryAfter(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined
  const trimmed = headerValue.trim()
  // Numeric form: "Retry-After: 30"
  const asNum = Number(trimmed)
  if (Number.isFinite(asNum) && asNum >= 0) return asNum
  // HTTP-date form: "Retry-After: Wed, 21 Oct 2026 07:28:00 GMT"
  const asDate = Date.parse(trimmed)
  if (!Number.isNaN(asDate)) {
    const seconds = Math.max(0, (asDate - Date.now()) / 1000)
    return seconds
  }
  return undefined
}

/** A request the client itself aborted on its own timer. */
function isGa4Timeout(err: unknown): boolean {
  return err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError')
}

function isRetryableGa4Error(err: unknown): boolean {
  if (err instanceof GA4ApiError) {
    return err.status === 429 || err.status >= 500
  }
  // A request the client aborted on its own timeout is a transient condition,
  // not a decision by Google. Rejecting it immediately spent an attempt
  // budget on nothing.
  return isGa4Timeout(err)
}

async function withGa4Retry<T>(fn: () => Promise<T>, errLabel: string): Promise<T> {
  // Timeouts draw on a smaller budget (GA4_MAX_TIMEOUT_RETRIES): each one has
  // already waited out a full request timeout.
  let timeoutRetries = 0
  return withRetry(fn, {
    maxRetries: GA4_MAX_RETRIES,
    baseDelayMs: GA4_INITIAL_RETRY_DELAY_MS,
    // Retry loop predates jittered backoff; preserve the deterministic
    // schedule operators have been seeing in production until we have a
    // reason to introduce variance.
    jitter: false,
    isRetryable: (err) => {
      if (!isRetryableGa4Error(err)) return false
      if (!isGa4Timeout(err)) return true
      timeoutRetries++
      return timeoutRetries <= GA4_MAX_TIMEOUT_RETRIES
    },
    // Honor `Retry-After` when the server supplies it; fall back to the
    // computed exponential delay otherwise.
    computeDelayMs: (_attempt, err, defaultMs) => {
      const ga4Err = err as GA4ApiError
      if (ga4Err?.retryAfterSeconds !== undefined) {
        return Math.max(0, ga4Err.retryAfterSeconds * 1000)
      }
      return defaultMs
    },
    onRetry: ({ attempt, err, delayMs }) => {
      const ga4Err = err as GA4ApiError
      ga4Log('info', `${errLabel}.retry`, {
        attempt: attempt + 1,
        maxAttempts: GA4_MAX_RETRIES + 1,
        status: ga4Err?.status,
        timedOut: isGa4Timeout(err),
        delayMs,
        usedRetryAfter: ga4Err?.retryAfterSeconds !== undefined,
      })
    },
  })
}

/** The error for an API that is off: it names the API and the page that enables it, because no access to the property fixes it. */
function apiDisabledError(api: GoogleApiDisabled, status: number, lead = ''): GA4ApiError {
  return new GA4ApiError(`${lead}${googleRepairText(googleApiDisabledRepair(api))}`, status, undefined, api)
}

/**
 * Run a GA4 Data API report.
 */
async function runReport(
  accessToken: string,
  propertyId: string,
  request: GA4RunReportRequest,
): Promise<GA4RunReportResponse> {
  validatePropertyId(propertyId)
  const safePropertyId = encodeURIComponent(propertyId)
  const url = `${GA4_DATA_API_BASE}/properties/${safePropertyId}:runReport`

  return withGa4Limit(() => withGa4Retry(async () => {
    const res = await fetchWithContext(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(request),
      signal: AbortSignal.timeout(GA4_REPORT_TIMEOUT_MS),
    })

    if (res.status === 401 || res.status === 403) {
      const body = await res.text().catch(() => '')
      const disabledApi = readGoogleApiDisabled(body, GA4_DATA_API)
      if (disabledApi) {
        ga4Log('error', 'report.api-disabled', { propertyId, httpStatus: res.status, service: disabledApi.service })
        throw apiDisabledError(disabledApi, res.status)
      }
      let detail = ''
      try {
        const parsed = JSON.parse(body) as { error?: { message?: string } }
        if (parsed.error?.message) detail = ` ${parsed.error.message}`
      } catch {
        // not JSON — use raw body if short enough
        if (body.length < 200) detail = ` ${body}`
      }
      let sanitizedDetail = detail
      if (accessToken) {
        sanitizedDetail = sanitizedDetail.replace(new RegExp(escapeRegExp(accessToken), 'g'), '***')
      }
      ga4Log('error', 'report.auth-failed', { propertyId, httpStatus: res.status })
      throw new GA4ApiError(
        `GA4 API authentication failed — check service account permissions.${sanitizedDetail}`,
        res.status,
      )
    }

    if (res.status === 429) {
      const retryAfterSeconds = parseRetryAfter(res.headers.get('retry-after'))
      ga4Log('error', 'report.rate-limited', { propertyId, retryAfterSeconds })
      throw new GA4ApiError('GA4 API rate limit exceeded', 429, retryAfterSeconds)
    }

    if (!res.ok) {
      const body = await res.text()
      const retryAfterSeconds = res.status >= 500 ? parseRetryAfter(res.headers.get('retry-after')) : undefined
      ga4Log('error', 'report.error', { propertyId, httpStatus: res.status, retryAfterSeconds })
      const detail = body.length <= 500 ? body : `${body.slice(0, 500)}... [truncated]`
      let sanitizedDetail = detail
      if (accessToken) {
        sanitizedDetail = sanitizedDetail.replace(new RegExp(escapeRegExp(accessToken), 'g'), '***')
      }
      throw new GA4ApiError(`GA4 API error (${res.status}): ${sanitizedDetail}`, res.status, retryAfterSeconds)
    }

    return (await res.json()) as GA4RunReportResponse
  }, 'report'))
}

/**
 * Batch multiple GA4 reports into a single HTTP request.
 * Reduces API quota usage vs. making individual runReport calls.
 */
async function batchRunReports(
  accessToken: string,
  propertyId: string,
  requests: GA4RunReportRequest[],
): Promise<GA4RunReportResponse[]> {
  const url = `${GA4_DATA_API_BASE}/properties/${propertyId}:batchRunReports`

  return withGa4Limit(() => withGa4Retry(async () => {
    const res = await fetchWithContext(url, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ requests }),
      signal: AbortSignal.timeout(GA4_REPORT_TIMEOUT_MS),
    })

    if (res.status === 401 || res.status === 403) {
      const body = await res.text().catch(() => '')
      const disabledApi = readGoogleApiDisabled(body, GA4_DATA_API)
      if (disabledApi) {
        ga4Log('error', 'batch-report.api-disabled', { propertyId, httpStatus: res.status, service: disabledApi.service })
        throw apiDisabledError(disabledApi, res.status)
      }
      ga4Log('error', 'batch-report.auth-failed', { propertyId, httpStatus: res.status })
      let sanitizedDetail = body
      if (accessToken) {
        sanitizedDetail = sanitizedDetail.replace(new RegExp(escapeRegExp(accessToken), 'g'), '***')
      }
      throw new GA4ApiError(
        `GA4 API authentication failed — check service account permissions. ${sanitizedDetail}`,
        res.status,
      )
    }

    if (res.status === 429) {
      const retryAfterSeconds = parseRetryAfter(res.headers.get('retry-after'))
      ga4Log('error', 'batch-report.rate-limited', { propertyId, retryAfterSeconds })
      throw new GA4ApiError('GA4 API rate limit exceeded', 429, retryAfterSeconds)
    }

    if (!res.ok) {
      const body = await res.text()
      const retryAfterSeconds = res.status >= 500 ? parseRetryAfter(res.headers.get('retry-after')) : undefined
      ga4Log('error', 'batch-report.error', { propertyId, httpStatus: res.status, retryAfterSeconds })
      const detail = body.length <= 500 ? body : `${body.slice(0, 500)}... [truncated]`
      let sanitizedDetail = detail
      if (accessToken) {
        sanitizedDetail = sanitizedDetail.replace(new RegExp(escapeRegExp(accessToken), 'g'), '***')
      }
      throw new GA4ApiError(`GA4 API error (${res.status}): ${sanitizedDetail}`, res.status, retryAfterSeconds)
    }

    const data = (await res.json()) as { reports: GA4RunReportResponse[] }
    return data.reports
  }, 'batch-report'))
}

function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10)
}

/**
 * A GA4 relative date. GA4 resolves it in the property's reporting time zone,
 * which is how its own "Last N days" ranges count days.
 */
function ga4RelativeDate(daysAgo: number): string {
  if (daysAgo === 0) return 'today'
  if (daysAgo === 1) return 'yesterday'
  return `${daysAgo}daysAgo`
}

/** The property's reporting time zone, as GA4 states it on its responses. */
function reportTimeZone(...responses: Array<GA4RunReportResponse | undefined>): string | null {
  for (const res of responses) {
    const zone = res?.metadata?.timeZone?.trim()
    if (zone) return zone
  }
  return null
}

export interface GA4DateRange { startDate: string; endDate: string }

function measurementDateRange(days?: number, requestedRange?: GA4DateRange, maxDays = GA4_MAX_SYNC_DAYS) {
  if (requestedRange) {
    const count = inclusiveDayCount(requestedRange.startDate, requestedRange.endDate)
    if (count === null || count > maxDays + 1) throw new GA4ApiError('Invalid GA4 sync date range', 400)
    return { syncDays: count, dateRange: requestedRange }
  }
  const { effectiveDays: syncDays } = resolveGa4SyncDays(days)
  const endDate = new Date()
  const startDate = new Date()
  startDate.setUTCDate(startDate.getUTCDate() - syncDays)
  return { syncDays, dateRange: { startDate: formatDate(startDate), endDate: formatDate(endDate) } }
}

/** Reads of one day (or of a range that cannot be split) before rows that keep moving between pages fail the sync. */
const GA4_PAGED_READ_ATTEMPTS = 3

/**
 * A total order over a report's rows: every requested dimension, by Unicode
 * code point. GA4 returns one row per dimension tuple, so no two rows tie, and
 * a row's place never depends on a count that changes while GA4 is still
 * collecting the day.
 */
function orderByEveryDimension(dimensions: GA4RunReportRequest['dimensions']): NonNullable<GA4RunReportRequest['orderBys']> {
  return dimensions.map(({ name }) => ({ dimension: { dimensionName: name, orderType: 'ALPHANUMERIC' } }))
}

/**
 * Every row of a report, read in `limit` / `offset` pages.
 *
 * Offset paging is only safe over a stable order. GA4 promises none between
 * page requests, and the days it is still collecting change while a sync pages
 * through them, so a row can come back on two pages (and another be skipped).
 * Stored daily grains are unique, so one repeated row failed a whole sync (seen
 * live: 64k acquisition rows over 7 pages on a high-traffic day). The read
 * therefore orders rows by every dimension unless the caller chose an order,
 * and never returns a read in which a page repeated a row.
 *
 * Only the days GA4 is still collecting move, and they move most on a busy
 * evening in the property's time zone (seen live: three moving reads in a row
 * at 10pm on Black Friday). Reading the whole range again then fails again, so
 * a range whose rows are ordered by date first is read again in two halves:
 * the settled days read once, and the moving day narrows to a read of its own,
 * which usually fits on one page and so comes back whole. A single day, or a
 * range that cannot be split, is read `GA4_PAGED_READ_ATTEMPTS` times before
 * the read throws rather than return rows it cannot vouch for.
 */
async function fetchPagedReport(
  accessToken: string,
  propertyId: string,
  baseRequest: Omit<GA4RunReportRequest, 'limit' | 'offset'>,
  pageSize = 10_000,
): Promise<GA4ReportRow[]> {
  const request = baseRequest.orderBys?.length
    ? baseRequest
    : { ...baseRequest, orderBys: orderByEveryDimension(baseRequest.dimensions) }
  return readSettledRows(accessToken, propertyId, request, pageSize)
}

async function readSettledRows(
  accessToken: string,
  propertyId: string,
  request: Omit<GA4RunReportRequest, 'limit' | 'offset'>,
  pageSize: number,
): Promise<GA4ReportRow[]> {
  const halves = splitByDate(request)
  const range = request.dateRanges.length === 1 ? request.dateRanges[0] : undefined
  for (let attempt = 1; attempt <= GA4_PAGED_READ_ATTEMPTS; attempt++) {
    const rows = await readReportPages(accessToken, propertyId, request, pageSize)
    if (rows) return rows
    ga4Log('info', 'paged-report.rows-moved', {
      propertyId,
      startDate: range?.startDate,
      endDate: range?.endDate,
      attempt,
      next: halves ? 'split' : attempt < GA4_PAGED_READ_ATTEMPTS ? 'retry' : 'fail',
    })
    if (halves) {
      // Halves of a date-first order cover disjoint days in order, so joined
      // they are the rows, in the order, that one read of the range returns.
      const earlier = await readSettledRows(accessToken, propertyId, halves[0], pageSize)
      const later = await readSettledRows(accessToken, propertyId, halves[1], pageSize)
      return [...earlier, ...later]
    }
  }
  const day = range && range.startDate === range.endDate ? ` for ${range.startDate}` : ''
  throw new GA4ApiError(
    `GA4 report rows${day} moved between pages on ${GA4_PAGED_READ_ATTEMPTS} reads in a row, so no consistent copy could be read. The next sync will try again.`,
    502,
  )
}

/**
 * The request as two requests over the earlier and later days of its range, or
 * `null` when splitting could change the rows or their order: more than one
 * range (GA4 then adds a `dateRange` dimension), a relative or one-day range,
 * or rows not ordered by `date` first.
 */
function splitByDate(
  request: Omit<GA4RunReportRequest, 'limit' | 'offset'>,
): [Omit<GA4RunReportRequest, 'limit' | 'offset'>, Omit<GA4RunReportRequest, 'limit' | 'offset'>] | null {
  if (request.dateRanges.length !== 1) return null
  const [range] = request.dateRanges
  if (request.orderBys?.[0]?.dimension?.dimensionName !== DIM.date) return null
  const days = inclusiveDayCount(range.startDate, range.endDate)
  if (days === null || days < 2) return null
  const earlierDays = Math.floor(days / 2)
  return [
    { ...request, dateRanges: [{ ...range, endDate: shiftIsoCalendarDate(range.startDate, earlierDays - 1) }] },
    { ...request, dateRanges: [{ ...range, startDate: shiftIsoCalendarDate(range.startDate, earlierDays) }] },
  ]
}

// GA4 can return fewer than the requested number of rows. A reported total
// takes precedence over page size. Never request an unchanged offset.
function gaPageState(received: number, limit: number, offset: number, reported: number | undefined): 'complete' | 'stalled' | 'more' {
  if (reported === undefined) return received < limit ? 'complete' : 'more'
  if (offset >= reported) return 'complete'
  return received === 0 ? 'stalled' : 'more'
}

/** One read of every page, or `null` when the row set moved between pages. */
async function readReportPages(
  accessToken: string,
  propertyId: string,
  request: Omit<GA4RunReportRequest, 'limit' | 'offset'>,
  pageSize: number,
): Promise<GA4ReportRow[] | null> {
  const rows: GA4ReportRow[] = []
  const seen = new Set<string>()
  let reported: number | undefined
  let offset = 0
  for (let page = 0; page < GA4_MAX_PAGES; page++) {
    const response: GA4RunReportResponse | null = await runReport(accessToken, propertyId, { ...request, limit: pageSize, offset })
    if (!response) throw new GA4ApiError('GA4 returned an empty report response', 502)
    const pageRows = response.rows ?? []
    for (const row of pageRows) {
      const key = JSON.stringify(row.dimensionValues.map(({ value }) => value))
      if (seen.has(key)) return null
      seen.add(key)
    }
    rows.push(...pageRows)
    offset += pageRows.length
    if (reported !== undefined && response.rowCount !== undefined && reported !== response.rowCount) return null
    reported = response.rowCount ?? reported
    if (reported !== undefined && offset > reported) return null
    const state = gaPageState(pageRows.length, pageSize, offset, reported)
    if (state === 'complete') return rows
    if (state === 'stalled') return null
  }
  throw new Error(`GA4 report truncated: page limit (${GA4_MAX_PAGES}) reached before all rows were fetched`)
}

/**
 * `fetchPagedReport` for a report whose first page also carries what the rows
 * cannot rebuild: GA4's `totals` (from `metricAggregations`), `metadata` and
 * `rowCount`. Keep the largest reported size so callers can compare it with
 * the number of distinct rows after deduplication. `maxRows` is clamped to
 * what `GA4_MAX_PAGES` pages of `pageSize` can read, so a small page size caps
 * the window rather than hitting the page limit.
 */
async function fetchPagedReportWithTotals(
  accessToken: string,
  propertyId: string,
  baseRequest: Omit<GA4RunReportRequest, 'limit' | 'offset'>,
  options: { pageSize: number; maxRows: number },
): Promise<{ rows: GA4ReportRow[]; firstPage: GA4RunReportResponse; reportRowCount: number }> {
  const pageSize = Math.max(1, Math.trunc(options.pageSize))
  const maxRows = Math.min(Math.max(1, Math.trunc(options.maxRows)), pageSize * GA4_MAX_PAGES)
  const rows: GA4ReportRow[] = []
  let firstPage: GA4RunReportResponse | undefined
  let reportedRowCount: number | undefined
  let offset = 0
  for (let page = 0; page < GA4_MAX_PAGES; page++) {
    const limit = Math.min(pageSize, maxRows - rows.length)
    const response = await runReport(accessToken, propertyId, { ...baseRequest, limit, offset })
    firstPage ??= response
    if (response.rowCount !== undefined) reportedRowCount = Math.max(reportedRowCount ?? 0, response.rowCount)
    const pageRows = response.rows ?? []
    rows.push(...pageRows)
    offset += pageRows.length
    // A stalled read remains explicitly capped, as does reaching either bound.
    if (rows.length >= maxRows || gaPageState(pageRows.length, limit, offset, reportedRowCount) !== 'more') break
  }
  // The loop always runs at least once, so the first page is set.
  const first = firstPage as GA4RunReportResponse
  const reportRowCount = Math.max(reportedRowCount ?? rows.length, rows.length)
  return { rows, firstPage: first, reportRowCount }
}

export async function fetchAcquisitionByChannel(
  accessToken: string,
  propertyId: string,
  days?: number,
  options?: { pageSize?: number; dateRange?: GA4DateRange },
): Promise<GA4AcquisitionReport> {
  validateAccessToken(accessToken)
  validatePropertyId(propertyId)
  const { syncDays, dateRange } = measurementDateRange(days, options?.dateRange)
  const rows = await fetchPagedReport(accessToken, propertyId, {
    dateRanges: [dateRange],
    dimensions: [
      { name: DIM.date },
      { name: DIM.sessionDefaultChannelGroup },
      { name: DIM.sessionSource },
      { name: DIM.sessionMedium },
      { name: DIM.hostName },
      { name: DIM.landingPagePlusQueryString },
    ],
    metrics: [{ name: MET.sessions }],
  }, options?.pageSize)
  ga4Log('info', 'fetch-acquisition.done', { propertyId, days: syncDays, rowCount: rows.length })
  return { ...dateRange, rows: rows.map((row) => ({
    date: compactDateToIso(row.dimensionValues[0]?.value ?? ''),
    channelGroup: row.dimensionValues[1]?.value ?? '(not set)',
    source: row.dimensionValues[2]?.value ?? '(not set)',
    medium: row.dimensionValues[3]?.value ?? '(not set)',
    hostName: row.dimensionValues[4]?.value ?? '(not set)',
    landingPage: row.dimensionValues[5]?.value ?? '(not set)',
    sessions: parseInt(row.metricValues[0]?.value ?? '0', 10) || 0,
  })) }
}

function isLandingPageDimensionIncompatibility(error: unknown): boolean {
  return error instanceof GA4ApiError
    && error.status === 400
    && /landingPagePlusQueryString/i.test(error.message)
    && /incompatib/i.test(error.message)
}

export async function fetchLeadEvents(
  accessToken: string,
  propertyId: string,
  eventNames: string[],
  days?: number,
  dateRangeOverride?: GA4DateRange,
): Promise<GA4LeadEventReport> {
  validateAccessToken(accessToken)
  validatePropertyId(propertyId)
  const { dateRange } = measurementDateRange(days, dateRangeOverride)
  const filter = { orGroup: { expressions: eventNames.map((value) => ({ filter: {
    fieldName: DIM.eventName,
    stringFilter: { matchType: 'EXACT', value },
  } })) } }
  const dimensions = [
    { name: DIM.date }, { name: DIM.eventName }, { name: DIM.sessionDefaultChannelGroup },
    { name: DIM.sessionSource }, { name: DIM.sessionMedium },
  ]
  const request = (landingPage: boolean): Omit<GA4RunReportRequest, 'limit' | 'offset'> => ({
    dateRanges: [dateRange],
    dimensions: landingPage
      ? [...dimensions, { name: DIM.hostName }, { name: DIM.landingPagePlusQueryString }]
      : dimensions,
    metrics: [{ name: MET.eventCount }],
    dimensionFilter: filter,
  })
  let attributionScope: GA4LeadEventReport['attributionScope'] = 'landing-page'
  let rawRows: NonNullable<GA4RunReportResponse['rows']>
  try {
    rawRows = await fetchPagedReport(accessToken, propertyId, request(true))
  } catch (error) {
    if (!isLandingPageDimensionIncompatibility(error)) throw error
    attributionScope = 'channel'
    rawRows = await fetchPagedReport(accessToken, propertyId, request(false))
  }
  const rows: GA4LeadEventRow[] = rawRows.map((row) => ({
    date: compactDateToIso(row.dimensionValues[0]?.value ?? ''),
    eventName: row.dimensionValues[1]?.value ?? '(not set)',
    channelGroup: row.dimensionValues[2]?.value ?? '(not set)',
    source: row.dimensionValues[3]?.value ?? '(not set)',
    medium: row.dimensionValues[4]?.value ?? '(not set)',
    hostName: attributionScope === 'landing-page' ? row.dimensionValues[5]?.value ?? '(not available)' : '(not available)',
    landingPage: attributionScope === 'landing-page' ? row.dimensionValues[6]?.value ?? '(not available)' : '(not available)',
    eventCount: parseInt(row.metricValues[0]?.value ?? '0', 10) || 0,
  }))
  return { ...dateRange, attributionScope, rows }
}

interface AiReferralSourceFilter {
  matchType: 'EXACT' | 'BEGINS_WITH' | 'ENDS_WITH'
  value: string
}

// AI referral source patterns matched against each attribution pass's source
// dimension (sessionSource, firstUserSource, sessionManualSource).
// sessionSource: the referrer/utm_source for the session that triggered the hit.
// firstUserSource: the referrer/utm_source from the user's very first visit (lifetime).
// Using both ensures we catch AI traffic whether it arrives via referrer header or
// utm_source parameter (e.g. ?utm_source=chatgpt.com).
//
// They stay alongside GA4's AI Assistant channel (`AI_REFERRAL_PASSES`): the
// channel only exists from 2026-05-13 and is not retroactive, Google has not
// published the referrers it recognizes, and it may leave some AI sources in
// Referral. The patterns cover that history and those sources.
//
// GA4 applies them server side, so an engine name matched as a substring
// selects every source that merely contains it: `grok` in ngrok tunnels,
// `anthropic` in `philanthropic.org`, `openai` in `openair` festival sites,
// `gemini` in the Gemini exchange. They are built from the engine definitions
// `aiEngineForReferralSource` attributes with, each anchored at the start or
// end of the source:
// - every engine: its hosts (`chatgpt.com`) and their subdomains
//   (`www.perplexity.ai`), its bare names (`chatgpt`, `gemini`), and its
//   official Android app ids, bare or as `android-app://` (`com.microsoft.copilot`,
//   `android-app://com.openai.chatgpt/`);
// - only engines whose `labels` the classifier trusts inside tags: campaign
//   tags that start with the name or host (`perplexity_ai`, `chatgpt.com_ads`).
//   No hostname holds an underscore.
const AI_REFERRAL_SOURCE_FILTERS: readonly AiReferralSourceFilter[] = AI_REFERRAL_ENGINE_DEFINITIONS.flatMap(
  ({ domains, tokens, labels, appIds }): AiReferralSourceFilter[] => {
    const filters: AiReferralSourceFilter[] = [
      ...domains.flatMap((domain): AiReferralSourceFilter[] => [
        { matchType: 'EXACT', value: domain },
        { matchType: 'ENDS_WITH', value: `.${domain}` },
      ]),
      ...tokens.map((token): AiReferralSourceFilter => ({ matchType: 'EXACT', value: token })),
      ...appIds.flatMap((appId): AiReferralSourceFilter[] => [
        { matchType: 'EXACT', value: appId },
        { matchType: 'EXACT', value: `android-app://${appId}` },
        { matchType: 'BEGINS_WITH', value: `android-app://${appId}/` },
      ]),
    ]
    if (labels.length === 0) return filters
    return [
      ...filters,
      ...labels.map((label): AiReferralSourceFilter => ({ matchType: 'BEGINS_WITH', value: `${label}_` })),
      ...domains.map((domain): AiReferralSourceFilter => ({ matchType: 'BEGINS_WITH', value: `${domain}_` })),
    ]
  },
)

/** One of the three attribution passes `fetchAiReferrals` runs. */
interface AiReferralPass {
  /** Stored as `ga_ai_referrals.source_dimension`. */
  label: GA4SourceDimension
  sourceDimension: string
  mediumDimension: string
  /**
   * The channel group GA4 derives from THIS pass's source and medium, ORed into
   * the source filter as `AI Assistant`; null when GA4 has none.
   *
   * It must be the pass's own channel. Rows are deduplicated per (date,
   * source) across passes, and each pass reports its own source (see
   * `resolveWinningDimensions` in api-routes). Filtered on another lens's
   * channel, a pass can return a visit under a different source than that
   * lens reports, and the visit is then counted once per source. GA4 has no
   * channel group for the manual UTM fields (getMetadata, captured live), so
   * that pass matches sources only.
   */
  channelDimension: string | null
}

// Every channel and source dimension here was COMPATIBLE with these dimensions
// and metrics in checkCompatibility, and the `AI Assistant` filter matched in
// lower case with `caseSensitive: false` (live, 2026-10-20).
const AI_REFERRAL_PASSES: readonly AiReferralPass[] = [
  {
    label: 'session',
    sourceDimension: DIM.sessionSource,
    mediumDimension: DIM.sessionMedium,
    // Same name as the channel the report requests, so the filter matches the
    // stored `channelGroup` value exactly.
    channelDimension: DIM.sessionDefaultChannelGrouping,
  },
  {
    label: 'first_user',
    sourceDimension: DIM.firstUserSource,
    mediumDimension: DIM.firstUserMedium,
    channelDimension: DIM.firstUserDefaultChannelGroup,
  },
  {
    label: 'manual_utm',
    sourceDimension: DIM.sessionManualSource,
    mediumDimension: DIM.sessionManualMedium,
    channelDimension: null,
  },
]

/**
 * True when GA4 refused to run a request as asked (HTTP 400 INVALID_ARGUMENT):
 * an unknown field ("Field … is not a valid dimension") or fields it cannot
 * combine ("The request's dimensions & metrics are incompatible"). The second
 * message names one field to remove, which need not be the field that caused
 * it (captured live), so the message cannot say whether a filter was the cause.
 */
function isInvalidGa4Request(error: unknown): boolean {
  return error instanceof GA4ApiError && error.status === 400
}

/** Sessions in one default channel group, keyed `<GA4 date>::<landing page>`. */
async function fetchSessionsByDateAndPage(
  accessToken: string,
  propertyId: string,
  dateRange: GA4DateRange,
  channelGroup: string,
): Promise<Map<string, number>> {
  const rows = await fetchPagedReport(accessToken, propertyId, {
    dateRanges: [dateRange],
    dimensions: [{ name: DIM.date }, { name: DIM.landingPagePlusQueryString }],
    metrics: [{ name: MET.sessions }],
    dimensionFilter: {
      filter: {
        fieldName: DIM.sessionDefaultChannelGrouping,
        stringFilter: { matchType: 'EXACT', value: channelGroup },
      },
    },
  })
  return new Map(rows.map(row => [
    `${row.dimensionValues[0]!.value}::${row.dimensionValues[1]!.value}`,
    parseInt(row.metricValues[0]!.value, 10) || 0,
  ]))
}

/**
 * Fetch landing page traffic data for the given number of days.
 * Returns per-day, per-page traffic rows.
 */
export async function fetchTrafficByLandingPage(
  accessToken: string,
  propertyId: string,
  days?: number,
  dateRangeOverride?: GA4DateRange,
): Promise<GA4TrafficRow[]> {
  validateAccessToken(accessToken)
  validatePropertyId(propertyId)
  const { syncDays, dateRange } = measurementDateRange(days, dateRangeOverride)

  ga4Log('info', 'fetch-traffic.start', { propertyId, days: syncDays })

  const rows: GA4TrafficRow[] = (await fetchPagedReport(accessToken, propertyId, {
    dateRanges: [dateRange],
    dimensions: [
      { name: DIM.date },
      { name: DIM.landingPagePlusQueryString },
    ],
    metrics: [
      { name: MET.sessions },
      { name: MET.totalUsers },
    ],
  })).map((row) => ({
    date: row.dimensionValues[0]!.value,
    landingPage: row.dimensionValues[1]!.value,
    sessions: parseInt(row.metricValues[0]!.value, 10) || 0,
    organicSessions: 0, // populated by organic-only pass below
    directSessions: 0, // populated by direct-only pass below
    users: parseInt(row.metricValues[1]!.value, 10) || 0,
  }))

  // Second pass: organic-only report filtered to "Organic Search" channel.
  // `organicGoogleSearchSessions` is only available when Search Console is linked;
  // using a dimensionFilter on sessionDefaultChannelGrouping works for all properties.
  const organicMap = await fetchSessionsByDateAndPage(accessToken, propertyId, dateRange, 'Organic Search')

  // Third pass: direct-only report filtered to "Direct" channel.
  // GA4's Direct channel is everything with no source — bookmarks,
  // typed URLs, untagged email, in-app browsers, and (the reason this
  // pass exists) AI-driven traffic that lost its referrer header.
  const directMap = await fetchSessionsByDateAndPage(accessToken, propertyId, dateRange, 'Direct')

  // Merge organic and direct session counts back into the rows
  for (const row of rows) {
    const key = `${row.date}::${row.landingPage}`
    row.organicSessions = organicMap.get(key) ?? 0
    row.directSessions = directMap.get(key) ?? 0
  }

  for (const row of rows) {
    row.date = compactDateToIso(row.date)
  }

  ga4Log('info', 'fetch-traffic.done', { propertyId, rowCount: rows.length })
  return rows
}

/**
 * Verify that the service account credentials work by requesting a minimal report.
 */
export async function verifyConnection(
  clientEmail: string,
  privateKey: string,
  propertyId: string,
): Promise<boolean> {
  validateClientEmail(clientEmail)
  validatePrivateKey(privateKey)
  validatePropertyId(propertyId)
  const accessToken = await getAccessToken(clientEmail, privateKey)
  return verifyConnectionWithToken(accessToken, propertyId)
}

/**
 * Verify that an OAuth access token grants access to the given GA4 property.
 * Used for the OAuth auth path (canonry google connect --type ga4).
 */
export async function verifyConnectionWithToken(
  accessToken: string,
  propertyId: string,
): Promise<boolean> {
  validateAccessToken(accessToken)
  validatePropertyId(propertyId)
  const endDate = new Date()
  const startDate = new Date()
  startDate.setDate(startDate.getDate() - 1)

  await runReport(accessToken, propertyId, {
    dateRanges: [{ startDate: formatDate(startDate), endDate: formatDate(endDate) }],
    dimensions: [{ name: DIM.date }],
    metrics: [{ name: MET.sessions }],
    limit: 1,
  })

  return true
}

export interface GA4PropertySummary {
  /** Numeric id, e.g. "123456789". This is what `ga connect --property-id` takes. */
  propertyId: string
  displayName: string
  /** Display name of the GA4 account that owns the property. */
  accountName: string
}

/**
 * List every GA4 property the OAuth principal can read, via the Admin API's
 * accountSummaries.
 *
 * This exists because the numeric property id is the one thing `ga connect`
 * cannot derive: it is not in the OAuth grant, not on the connection row, and
 * not guessable from the domain. Without a listing the operator has to open
 * the GA4 UI, which is not an option for an agent.
 *
 * Needs only `analytics.readonly` — the same scope the OAuth connect flow
 * already requests, so no re-consent.
 */
export async function listProperties(accessToken: string): Promise<GA4PropertySummary[]> {
  validateAccessToken(accessToken)

  const properties: GA4PropertySummary[] = []
  let pageToken: string | undefined

  do {
    const url = new URL(`${GA4_ADMIN_API_BASE}/accountSummaries`)
    url.searchParams.set('pageSize', '200')
    if (pageToken) url.searchParams.set('pageToken', pageToken)

    const body: GA4AccountSummariesResponse = await withGa4Limit(() => withGa4Retry(async () => {
      const res = await fetchWithContext(url, {
        headers: { 'Authorization': `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(GA4_REQUEST_TIMEOUT_MS),
      })

      if (!res.ok) throw await adminApiError(res, accessToken, 'admin.account-summaries-failed', 'Failed to list GA4 properties.')

      return await res.json() as GA4AccountSummariesResponse
    }, 'GA4 accountSummaries'))

    for (const account of body.accountSummaries ?? []) {
      for (const summary of account.propertySummaries ?? []) {
        // The Admin API returns "properties/123456789"; callers want the id.
        const propertyId = (summary.property ?? '').split('/').pop() ?? ''
        if (!propertyId) continue
        properties.push({
          propertyId,
          displayName: summary.displayName ?? '',
          accountName: account.displayName ?? '',
        })
      }
    }

    pageToken = body.nextPageToken
  } while (pageToken)

  return properties
}

/**
 * Turn a failed Admin API response into a `GA4ApiError`. Analytics reports
 * quota exhaustion as 403 as often as 429, and a 403 is otherwise a permanent
 * permission failure, so only the reason separates "slow down" from "you may
 * not do this": a quota 403 is surfaced as 429 so the retry predicate and the
 * route's error mapper read it as rate limiting.
 */
async function adminApiError(res: Response, accessToken: string, logAction: string, message: string): Promise<GA4ApiError> {
  const raw = await res.text().catch(() => '')
  const disabledApi = readGoogleApiDisabled(raw, GA4_ADMIN_API)
  if (disabledApi) {
    ga4Log('error', logAction, { httpStatus: res.status, service: disabledApi.service })
    return apiDisabledError(disabledApi, res.status, `${message} `)
  }
  let detail = ''
  let quotaReason = false
  try {
    const parsed = JSON.parse(raw) as {
      error?: { message?: string; status?: string; errors?: { reason?: string }[] }
    }
    if (parsed.error?.message) detail = ` ${parsed.error.message}`
    quotaReason = (parsed.error?.errors ?? []).some((e) =>
      e.reason === 'rateLimitExceeded' || e.reason === 'quotaExceeded' || e.reason === 'userRateLimitExceeded',
    ) || parsed.error?.status === 'RESOURCE_EXHAUSTED'
  } catch {
    if (raw.length < 200) detail = ` ${raw}`
  }
  // The token can appear in an upstream echo; never let it reach a log.
  const sanitized = detail.replace(new RegExp(escapeRegExp(accessToken), 'g'), '***')
  const retryAfterSeconds =
    res.status === 429 || res.status >= 500 || (res.status === 403 && quotaReason)
      ? parseRetryAfter(res.headers.get('retry-after'))
      : undefined
  ga4Log('error', logAction, { httpStatus: res.status, retryAfterSeconds, quotaReason })
  return new GA4ApiError(`${message}${sanitized}`, res.status === 403 && quotaReason ? 429 : res.status, retryAfterSeconds)
}

/**
 * The event names a GA4 property marks as key events (GA4's conversions),
 * from the Admin API's `properties/{id}/keyEvents`. Site owners maintain this
 * list in GA4, so it names a property's conversions (purchase, booking, form)
 * without any setup in Canonry. Sorted and unique. Needs only
 * `analytics.readonly`.
 */
export async function fetchKeyEventNames(accessToken: string, propertyId: string): Promise<string[]> {
  validateAccessToken(accessToken)
  validatePropertyId(propertyId)

  const names = new Set<string>()
  let pageToken: string | undefined
  do {
    const url = new URL(`${GA4_ADMIN_API_BASE}/properties/${propertyId}/keyEvents`)
    url.searchParams.set('pageSize', '200')
    if (pageToken) url.searchParams.set('pageToken', pageToken)

    const body: GA4KeyEventsResponse = await withGa4Limit(() => withGa4Retry(async () => {
      const res = await fetchWithContext(url, {
        headers: { 'Authorization': `Bearer ${accessToken}` },
        signal: AbortSignal.timeout(GA4_REQUEST_TIMEOUT_MS),
      })
      if (!res.ok) throw await adminApiError(res, accessToken, 'admin.key-events-failed', 'Failed to list GA4 key events.')
      return await res.json() as GA4KeyEventsResponse
    }, 'GA4 keyEvents'))

    for (const keyEvent of body.keyEvents ?? []) {
      const name = keyEvent.eventName?.trim()
      if (name) names.add(name)
    }
    pageToken = body.nextPageToken
  } while (pageToken)

  return [...names].sort()
}

/** The fields Canonry reads from `properties/{id}/keyEvents`; the response carries more. */
interface GA4KeyEventsResponse {
  keyEvents?: { name?: string; eventName?: string }[]
  nextPageToken?: string
}

interface GA4AccountSummariesResponse {
  accountSummaries?: {
    displayName?: string
    propertySummaries?: { property?: string; displayName?: string }[]
  }[]
  nextPageToken?: string
}

export interface GA4AggregateSummary {
  periodStart: string
  periodEnd: string
  totalSessions: number
  totalOrganicSessions: number
  totalUsers: number
}

/**
 * Fetch true aggregate totals for the given period.
 * Uses no landing-page dimension so totalUsers reflects actual unique visitors,
 * not a sum-of-per-page counts which inflates the metric.
 */
export async function fetchAggregateSummary(
  accessToken: string,
  propertyId: string,
  days?: number,
): Promise<GA4AggregateSummary> {
  validateAccessToken(accessToken)
  validatePropertyId(propertyId)
  const { effectiveDays: syncDays } = resolveGa4SyncDays(days)
  const endDate = new Date()
  const startDate = new Date()
  startDate.setDate(startDate.getDate() - syncDays)

  ga4Log('info', 'fetch-aggregate.start', { propertyId, days: syncDays })

  const dateRange = { startDate: formatDate(startDate), endDate: formatDate(endDate) }

  // Use batchRunReports to combine both queries into a single HTTP request,
  // reducing GA4 API quota consumption (property-level rate limits).
  const batchRes = await batchRunReports(accessToken, propertyId, [
    {
      dateRanges: [dateRange],
      dimensions: [],
      metrics: [{ name: MET.sessions }, { name: MET.totalUsers }],
      limit: 1,
    },
    {
      dateRanges: [dateRange],
      dimensions: [],
      metrics: [{ name: MET.sessions }],
      dimensionFilter: {
        filter: {
          fieldName: DIM.sessionDefaultChannelGrouping,
          stringFilter: { matchType: 'EXACT', value: 'Organic Search' },
        },
      },
      limit: 1,
    },
  ])

  const totalRow = batchRes[0]?.rows?.[0]
  const organicRow = batchRes[1]?.rows?.[0]

  const summary: GA4AggregateSummary = {
    periodStart: formatDate(startDate),
    periodEnd: formatDate(endDate),
    totalSessions: parseInt(totalRow?.metricValues[0]?.value ?? '0', 10) || 0,
    totalUsers: parseInt(totalRow?.metricValues[1]?.value ?? '0', 10) || 0,
    totalOrganicSessions: parseInt(organicRow?.metricValues[0]?.value ?? '0', 10) || 0,
  }

  ga4Log('info', 'fetch-aggregate.done', { propertyId, ...summary })
  return summary
}

export interface GA4DailyTotalRow {
  date: string
  sessions: number
  users: number
  /**
   * GA4's `engagementRate` for the day (0-1). `null` when the response carried
   * no value for the metric — an unavailable reading is never reported as 0,
   * which would render as a real "nobody engaged" day.
   */
  engagementRate: number | null
  /** GA4's `newUsers` for the day. `null` when the response omitted it. */
  newUsers: number | null
  /**
   * The overview's daily figures, each `null` when GA4 sent no value: GA4's
   * `activeUsers`, sessions in the Organic Search channel, `screenPageViews`,
   * `eventCount`, `keyEvents`, `userEngagementDuration` (seconds) and
   * `bounceRate` (0-1).
   */
  activeUsers: number | null
  organicSessions: number | null
  views: number | null
  eventCount: number | null
  keyEvents: number | null
  engagementSeconds: number | null
  bounceRate: number | null
}

/** The days `fetchDailyTotals` asked GA4 for, inclusive and in the property's time zone, and what came back. */
export interface GA4DailyTotals {
  startDate: string
  endDate: string
  rows: GA4DailyTotalRow[]
}

/**
 * Parses a GA4 metric value, returning `null` for an absent (not zero) reading.
 *
 * The empty-string guard is load-bearing: `Number('')` is 0, so without it an
 * omitted value would land as a real zero measurement.
 */
function parseOptionalMetric(value: string | undefined): number | null {
  if (value === undefined || value.trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/** As `parseOptionalMetric`, for a count that must stay a whole number. */
function parseOptionalCountMetric(value: string | undefined): number | null {
  const parsed = parseOptionalMetric(value)
  return parsed === null ? null : Math.round(parsed)
}

/**
 * Fetch per-day totals with `date` as the ONLY dimension.
 *
 * This is `fetchAggregateSummary`'s rationale applied at daily granularity:
 * `totalUsers` is deduplicated by GA within whatever dimensions the report
 * carries, so adding a landing-page dimension turns one visitor who read three
 * pages into three counted users. Requesting only `date` makes GA do the dedup
 * per day, which is what the GA UI's "Active users" reports.
 *
 * `sessions` is returned alongside because it IS additive (GA4 attributes one
 * landing page per session), which makes it a free consistency check against
 * the landing-page sum.
 */
export async function fetchDailyTotals(
  accessToken: string,
  propertyId: string,
  days: number = GA_OVERVIEW_HISTORY_DAYS,
  options: { now?: Date; dateRange?: GA4DateRange } = {},
): Promise<GA4DailyTotals> {
  validateAccessToken(accessToken)
  validatePropertyId(propertyId)

  // Bounded by the overview history, not the sync cap: daily totals are the
  // foundation read every window and its previous period draw from.
  const historyDays = Math.min(Math.max(1, Number.isFinite(days) ? Math.trunc(days) : GA_OVERVIEW_HISTORY_DAYS), GA_OVERVIEW_HISTORY_DAYS)
  // Relative dates, so GA4 counts days in the property's reporting time zone,
  // as the overview's periods do. Today stays in while it fills: the session
  // history reads each day's users from here.
  const requestedAt = (options.now ?? new Date()).toISOString()
  const dateRange = options.dateRange
    ? measurementDateRange(days, options.dateRange, GA_OVERVIEW_HISTORY_DAYS).dateRange
    : { startDate: ga4RelativeDate(historyDays), endDate: ga4RelativeDate(0) }

  const rowLimit = options.dateRange ? inclusiveDayCount(dateRange.startDate, dateRange.endDate)! : historyDays + 1

  ga4Log('info', 'fetch-daily-totals.start', { propertyId, days: historyDays })

  // One row per day in the range, so the window itself bounds each response —
  // `+ 1` covers both endpoints being inclusive. No paging needed. GA4 takes
  // at most ten metrics per report, which is exactly what the first one asks.
  const [totalsRes, organicRes] = await batchRunReports(accessToken, propertyId, [
    {
      dateRanges: [dateRange],
      dimensions: [{ name: DIM.date }],
      metrics: [
        { name: MET.sessions },
        { name: MET.totalUsers },
        { name: MET.engagementRate },
        { name: MET.newUsers },
        { name: MET.activeUsers },
        { name: MET.screenPageViews },
        { name: MET.eventCount },
        { name: MET.keyEvents },
        { name: MET.userEngagementDuration },
        { name: MET.bounceRate },
      ],
      limit: rowLimit,
    },
    {
      dateRanges: [dateRange],
      dimensions: [{ name: DIM.date }],
      metrics: [{ name: MET.sessions }],
      dimensionFilter: {
        filter: {
          fieldName: DIM.sessionDefaultChannelGrouping,
          stringFilter: { matchType: 'EXACT', value: 'Organic Search' },
        },
      },
      limit: rowLimit,
    },
  ])

  // GA4 sends no row for a day with no organic session. The report itself ran,
  // so a day the totals carry and this one omits had zero organic sessions.
  const organicByDate = new Map<string, number>()
  for (const row of organicRes?.rows ?? []) {
    const date = compactDateToIso(row.dimensionValues[0]?.value ?? '')
    if (date) organicByDate.set(date, parseOptionalCountMetric(row.metricValues[0]?.value) ?? 0)
  }

  const rows: GA4DailyTotalRow[] = (totalsRes?.rows ?? []).map((row) => {
    const date = compactDateToIso(row.dimensionValues[0]?.value ?? '')
    const metric = (index: number) => parseOptionalMetric(row.metricValues[index]?.value)
    const count = (index: number) => parseOptionalCountMetric(row.metricValues[index]?.value)
    return {
      date,
      sessions: parseInt(row.metricValues[0]?.value ?? '0', 10) || 0,
      users: parseInt(row.metricValues[1]?.value ?? '0', 10) || 0,
      engagementRate: parseBoundedRate(metric(2)),
      newUsers: count(3),
      activeUsers: count(4),
      organicSessions: organicRes ? (organicByDate.get(date) ?? 0) : null,
      views: count(5),
      eventCount: count(6),
      keyEvents: metric(7),
      engagementSeconds: metric(8),
      bounceRate: parseBoundedRate(metric(9)),
    }
  }).filter((row) => row.date.length > 0)

  // The dates GA4 resolved the range to, so a sync replaces exactly those days.
  const timeZone = reportTimeZone(totalsRes, organicRes) ?? 'UTC'
  ga4Log('info', 'fetch-daily-totals.done', { propertyId, days: historyDays, timeZone, rows: rows.length })
  return {
    startDate: options.dateRange?.startDate ?? isoDateDaysBeforeInTimeZone(requestedAt, historyDays, timeZone),
    endDate: options.dateRange?.endDate ?? isoDateDaysBeforeInTimeZone(requestedAt, 0, timeZone),
    rows,
  }
}

export interface GA4WindowSummary {
  windowKey: string
  periodStart: string
  periodEnd: string
  totalSessions: number
  totalOrganicSessions: number
  totalDirectSessions: number
  totalUsers: number
}

/**
 * Fetch deduplicated totals for a fixed window (no landing-page dimension).
 * Used to back the windowed `totalUsers` headline on the dashboard — summing
 * `gaTrafficSnapshots.users` overcounts users who land on multiple pages.
 *
 * Returns sessions/organic/direct totals as well so the windowed view is
 * consistent across all four channel buckets without re-aggregating snapshots.
 */
export async function fetchWindowSummary(
  accessToken: string,
  propertyId: string,
  windowKey: GaOverviewWindow,
): Promise<GA4WindowSummary> {
  validateAccessToken(accessToken)
  validatePropertyId(propertyId)

  const days = GA_OVERVIEW_WINDOW_DAYS[windowKey]
  if (!days) {
    throw new GA4ApiError(`Unsupported windowKey "${windowKey}" — must be 7d, 30d, 90d, or 180d`, 400)
  }

  const endDate = new Date()
  const startDate = new Date()
  startDate.setDate(startDate.getDate() - days)
  const dateRange = { startDate: formatDate(startDate), endDate: formatDate(endDate) }

  ga4Log('info', 'fetch-window-summary.start', { propertyId, windowKey, days })

  // Three reports in one batch — total + organic + direct, no landing-page dim.
  const batchRes = await batchRunReports(accessToken, propertyId, [
    {
      dateRanges: [dateRange],
      dimensions: [],
      metrics: [{ name: MET.sessions }, { name: MET.totalUsers }],
      limit: 1,
    },
    {
      dateRanges: [dateRange],
      dimensions: [],
      metrics: [{ name: MET.sessions }],
      dimensionFilter: {
        filter: {
          fieldName: DIM.sessionDefaultChannelGrouping,
          stringFilter: { matchType: 'EXACT', value: 'Organic Search' },
        },
      },
      limit: 1,
    },
    {
      dateRanges: [dateRange],
      dimensions: [],
      metrics: [{ name: MET.sessions }],
      dimensionFilter: {
        filter: {
          fieldName: DIM.sessionDefaultChannelGrouping,
          stringFilter: { matchType: 'EXACT', value: 'Direct' },
        },
      },
      limit: 1,
    },
  ])

  const totalRow = batchRes[0]?.rows?.[0]
  const organicRow = batchRes[1]?.rows?.[0]
  const directRow = batchRes[2]?.rows?.[0]

  const summary: GA4WindowSummary = {
    windowKey,
    periodStart: formatDate(startDate),
    periodEnd: formatDate(endDate),
    totalSessions: parseInt(totalRow?.metricValues[0]?.value ?? '0', 10) || 0,
    totalUsers: parseInt(totalRow?.metricValues[1]?.value ?? '0', 10) || 0,
    totalOrganicSessions: parseInt(organicRow?.metricValues[0]?.value ?? '0', 10) || 0,
    totalDirectSessions: parseInt(directRow?.metricValues[0]?.value ?? '0', 10) || 0,
  }

  ga4Log('info', 'fetch-window-summary.done', { propertyId, ...summary })
  return summary
}

/** GA4's totals for one period of an overview window. Every figure is `null` when GA4 sent no value. */
export interface GA4WindowMetricsPeriod {
  startDate: string
  endDate: string
  activeUsers: number | null
  newUsers: number | null
  totalUsers: number | null
  sessions: number | null
  organicSessions: number | null
  views: number | null
  eventCount: number | null
  keyEvents: number | null
  engagementRate: number | null
  bounceRate: number | null
  engagementSeconds: number | null
}

export interface GA4WindowMetrics {
  /** Reporting identity for incremental daily coverage; older adapters may omit it. */
  timeZone?: string
  windowKey: GaOverviewWindow
  current: GA4WindowMetricsPeriod
  previous: GA4WindowMetricsPeriod
}

const COMPARISON_RANGE_NAMES = { current: 'current', previous: 'previous' } as const

/**
 * Fetch GA4's own totals for a window and the period before it: one report
 * with both date ranges, so GA4 computes distinct users and every rate over
 * each whole period (no sum of days can), plus the Organic Search sessions.
 * Both periods are complete days in the property's reporting time zone.
 */
export async function fetchWindowMetrics(
  accessToken: string,
  propertyId: string,
  windowKey: GaOverviewWindow,
  options: { now?: Date } = {},
): Promise<GA4WindowMetrics> {
  validateAccessToken(accessToken)
  validatePropertyId(propertyId)

  // Relative dates resolve in the property's time zone. UTC dates would end a
  // New York window on its unfinished today each evening once UTC passes
  // midnight.
  const requestedAt = options.now ?? new Date()
  const daysAgo = gaOverviewComparisonDaysAgo(windowKey)
  const dateRanges = [
    { startDate: ga4RelativeDate(daysAgo.current.start), endDate: ga4RelativeDate(daysAgo.current.end), name: COMPARISON_RANGE_NAMES.current },
    { startDate: ga4RelativeDate(daysAgo.previous.start), endDate: ga4RelativeDate(daysAgo.previous.end), name: COMPARISON_RANGE_NAMES.previous },
  ]

  ga4Log('info', 'fetch-window-metrics.start', { propertyId, windowKey })

  // With two date ranges GA4 adds a `dateRange` dimension to each row, valued
  // with the range's name. No row comes back for a range with no data.
  const [totalsRes, organicRes] = await batchRunReports(accessToken, propertyId, [
    {
      dateRanges,
      dimensions: [],
      metrics: [
        { name: MET.activeUsers },
        { name: MET.newUsers },
        { name: MET.totalUsers },
        { name: MET.sessions },
        { name: MET.screenPageViews },
        { name: MET.eventCount },
        { name: MET.keyEvents },
        { name: MET.engagementRate },
        { name: MET.bounceRate },
        { name: MET.userEngagementDuration },
      ],
      limit: dateRanges.length,
    },
    {
      dateRanges,
      dimensions: [],
      metrics: [{ name: MET.sessions }],
      dimensionFilter: {
        filter: {
          fieldName: DIM.sessionDefaultChannelGrouping,
          stringFilter: { matchType: 'EXACT', value: 'Organic Search' },
        },
      },
      limit: dateRanges.length,
    },
  ])

  const rowFor = (res: GA4RunReportResponse | undefined, name: string): GA4ReportRow | undefined => {
    const index = Math.max(0, (res?.dimensionHeaders ?? []).findIndex((header) => header.name === 'dateRange'))
    return res?.rows?.find((row) => row.dimensionValues[index]?.value === name)
  }

  const period = (name: string, range: { startDate: string; endDate: string }): GA4WindowMetricsPeriod => {
    const totals = rowFor(totalsRes, name)
    const organic = rowFor(organicRes, name)
    const metric = (index: number) => parseOptionalMetric(totals?.metricValues[index]?.value)
    const count = (index: number) => parseOptionalCountMetric(totals?.metricValues[index]?.value)
    return {
      ...range,
      activeUsers: count(0),
      newUsers: count(1),
      totalUsers: count(2),
      sessions: count(3),
      views: count(4),
      eventCount: count(5),
      keyEvents: metric(6),
      engagementRate: parseBoundedRate(metric(7)),
      bounceRate: parseBoundedRate(metric(8)),
      engagementSeconds: metric(9),
      // A period with sessions but no Organic Search row had none; a period
      // GA4 sent nothing for stays unknown.
      organicSessions: organic
        ? parseOptionalCountMetric(organic.metricValues[0]?.value)
        : (totals ? 0 : null),
    }
  }

  // The dates GA4 resolved the ranges to, in the zone it reports.
  const timeZone = reportTimeZone(totalsRes, organicRes) ?? 'UTC'
  const ranges = gaOverviewComparisonRanges(windowKey, requestedAt, timeZone)
  const result: GA4WindowMetrics = {
    windowKey,
    current: period(COMPARISON_RANGE_NAMES.current, ranges.current),
    previous: period(COMPARISON_RANGE_NAMES.previous, ranges.previous),
  }

  ga4Log('info', 'fetch-window-metrics.done', { propertyId, windowKey, timeZone })
  return { ...result, timeZone }
}

/**
 * Fetch traffic specifically from AI referral sources.
 */
export async function fetchAiReferrals(
  accessToken: string,
  propertyId: string,
  days?: number,
  dateRangeOverride?: GA4DateRange,
): Promise<GA4AiReferralRow[]> {
  validateAccessToken(accessToken)
  validatePropertyId(propertyId)
  const { syncDays, dateRange } = measurementDateRange(days, dateRangeOverride)

  ga4Log('info', 'fetch-ai-referrals.start', { propertyId, days: syncDays })

  // Use explicit AI referrer patterns only. Generic search-engine sources such as
  // plain "bing" are intentionally excluded because they would misclassify normal
  // search traffic as AI traffic.
  //
  // GA4 has three layers of source attribution we check:
  //
  // 1. sessionSource — GA4's resolved session source. Combines auto-detected
  //    referrer headers AND utm_source parameters (utm_source takes priority).
  //    This is the primary dimension and catches most AI traffic.
  //
  // 2. firstUserSource — the source from the user's very first visit (lifetime).
  //    Catches users who first discovered the site via an AI engine but return
  //    later through other channels.
  //
  // 3. sessionManualSource — explicitly the utm_source parameter value for the
  //    session that led to the visit. GA4's plain manualSource/manualMedium
  //    dimensions are key-event scoped, which can miss AI-tagged visits that
  //    never converted. This catches edge cases where:
  //    - The referrer header was stripped (browser privacy settings)
  //    - GA4's session attribution resolved to a different source but the
  //      utm_source was still set to an AI engine
  //    - Custom UTM tags were used (e.g. ?utm_source=chatgpt-recommendation)
  //
  // Querying all three ensures comprehensive AI traffic detection regardless of
  // whether it arrives via referrer header or utm_source parameter.
  //
  // The session and first-user passes also select GA4's own `AI Assistant`
  // channel, so an AI referral GA4 recognizes under a source no pattern names
  // is synced too. Its source may map to no engine; it is stored as reported
  // and still counts as AI traffic. A row matching both the channel and a
  // pattern is one row of one report, so it is returned once.
  const rows: GA4AiReferralRow[] = []

  for (const pass of AI_REFERRAL_PASSES) {
    let passRows: GA4AiReferralRow[]
    try {
      passRows = await fetchAiReferralPass(accessToken, propertyId, dateRange, pass, pass.channelDimension)
    } catch (error) {
      if (pass.channelDimension === null || !isInvalidGa4Request(error)) throw error
      // Retry once without the channel, from the first page so no page mixes
      // the two filters: a pass the channel broke still gets the source
      // patterns, and a request invalid for any other reason fails again here.
      ga4Log('error', 'fetch-ai-referrals.channel-filter-rejected', {
        propertyId,
        sourceDimension: pass.label,
        channelDimension: pass.channelDimension,
        error: describeError(error),
      })
      passRows = await fetchAiReferralPass(accessToken, propertyId, dateRange, pass, null)
    }
    rows.push(...passRows)
  }

  // Deduplicate within each dimension: if the same date+source+medium+channel+page+dimension
  // appears multiple times (shouldn't happen, but defensive), keep the higher count.
  const deduped = new Map<string, GA4AiReferralRow>()
  for (const row of rows) {
    const key = `${row.date}::${row.source}::${row.medium}::${row.sourceDimension}::${row.channelGroup}::${row.landingPage}`
    const existing = deduped.get(key)
    if (!existing) {
      deduped.set(key, row)
    } else {
      // Take the max of each metric independently to avoid discarding higher counts
      deduped.set(key, {
        ...existing,
        sessions: Math.max(existing.sessions, row.sessions),
        users: Math.max(existing.users, row.users),
      })
    }
  }
  const dedupedRows = [...deduped.values()]

  for (const row of dedupedRows) {
    row.date = compactDateToIso(row.date)
  }

  ga4Log('info', 'fetch-ai-referrals.done', { propertyId, rowCount: dedupedRows.length })
  return dedupedRows
}

/**
 * Every row of one attribution pass: the AI source patterns on the pass's
 * source dimension, ORed with `AI Assistant` on `channelDimension` when given.
 */
async function fetchAiReferralPass(
  accessToken: string,
  propertyId: string,
  dateRange: { startDate: string; endDate: string },
  pass: AiReferralPass,
  channelDimension: string | null,
): Promise<GA4AiReferralRow[]> {
  const PAGE_SIZE = 1000
  const expressions: Array<{ filter: { fieldName: string; stringFilter: GA4StringFilter } }> =
    AI_REFERRAL_SOURCE_FILTERS.map(({ matchType, value }) => ({
      filter: {
        fieldName: pass.sourceDimension,
        stringFilter: { matchType, value },
      },
    }))
  if (channelDimension) {
    expressions.push({
      filter: {
        fieldName: channelDimension,
        stringFilter: { matchType: 'EXACT', value: GA4_AI_ASSISTANT_CHANNEL_GROUP, caseSensitive: false },
      },
    })
  }

  const rawRows = await fetchPagedReport(accessToken, propertyId, {
    dateRanges: [dateRange],
    dimensions: [
      { name: DIM.date },
      { name: pass.sourceDimension },
      { name: pass.mediumDimension },
      { name: DIM.sessionDefaultChannelGrouping },
      { name: DIM.landingPagePlusQueryString },
    ],
    metrics: [
      { name: MET.sessions },
      { name: MET.totalUsers },
    ],
    dimensionFilter: { orGroup: { expressions } },
  }, PAGE_SIZE)

  return rawRows.map((row) => {
    const source = row.dimensionValues[1]!.value
    const medium = row.dimensionValues[2]!.value
    const channelGroup = row.dimensionValues[3]?.value ?? '(not set)'
    const landingPage = row.dimensionValues[4]?.value ?? '(not set)'
    return {
      date: row.dimensionValues[0]!.value,
      source,
      medium,
      trafficClass: classifyAiReferralTrafficClass({ source, medium, channelGroup, landingPage }),
      channelGroup,
      landingPage,
      sessions: parseInt(row.metricValues[0]!.value, 10) || 0,
      users: parseInt(row.metricValues[1]!.value, 10) || 0,
      sourceDimension: pass.label,
    }
  })
}

// Social channel groups from GA4's default channel grouping.
// Google maintains the source→channel mapping; we filter on their classification
// rather than hardcoding source patterns. See:
// https://support.google.com/analytics/answer/9756891
const SOCIAL_CHANNEL_GROUPS = ['Organic Social', 'Paid Social']

/**
 * Fetch traffic from social media referral sources using GA4's native
 * sessionDefaultChannelGroup classification. This uses Google's maintained
 * source→channel mapping rather than hardcoded source patterns.
 *
 * Uses sessionSource/sessionMedium for per-source breakdowns within the
 * social channel groups. Does NOT query firstUserSource (acquisition, not
 * referral) or sessionManualSource (UTM-only edge case).
 */
export async function fetchSocialReferrals(
  accessToken: string,
  propertyId: string,
  days?: number,
  dateRangeOverride?: GA4DateRange,
): Promise<GA4SocialReferralRow[]> {
  validateAccessToken(accessToken)
  validatePropertyId(propertyId)
  const { syncDays, dateRange } = measurementDateRange(days, dateRangeOverride)

  ga4Log('info', 'fetch-social-referrals.start', { propertyId, days: syncDays })

  const rawRows = await fetchPagedReport(accessToken, propertyId, {
    dateRanges: [dateRange],
    dimensions: [
      { name: DIM.date },
      { name: DIM.sessionSource },
      { name: DIM.sessionMedium },
      { name: DIM.sessionDefaultChannelGroup },
    ],
    metrics: [
      { name: MET.sessions },
      { name: MET.totalUsers },
    ],
    dimensionFilter: {
      orGroup: {
        expressions: SOCIAL_CHANNEL_GROUPS.map((value) => ({
          filter: {
            fieldName: DIM.sessionDefaultChannelGroup,
            stringFilter: { matchType: 'EXACT' as const, value },
          },
        })),
      },
    },
  }, 1000)

  const rows: GA4SocialReferralRow[] = rawRows.map((row) => ({
    date: compactDateToIso(row.dimensionValues[0]!.value),
    source: row.dimensionValues[1]!.value,
    medium: row.dimensionValues[2]!.value,
    sessions: parseInt(row.metricValues[0]!.value, 10) || 0,
    users: parseInt(row.metricValues[1]!.value, 10) || 0,
    channelGroup: row.dimensionValues[3]!.value,
  }))

  ga4Log('info', 'fetch-social-referrals.done', { propertyId, rowCount: rows.length })
  return rows
}

// --- Search Console landing pages ---------------------------------------------
// GA4's "Google organic search traffic: Landing page + query string" report
// (Search Console collection). Verified live on 2026-10-08 against a property
// linked to Search Console: ONE runReport per window, dimension
// `landingPagePlusQueryString`, the four `organicGoogleSearch*` metrics plus
// `activeUsers`, and `metricAggregations: ['TOTAL']`, reproduced GA4's own
// report exactly, Total row included. `date`, `sessionSource`, `sessionMedium`
// and `sessionDefaultChannelGroup` are incompatible with these metrics, so
// there are no daily rows and no source filter.

const SEARCH_LANDING_METRIC_NAMES = [
  MET.organicGoogleSearchClicks,
  MET.organicGoogleSearchImpressions,
  MET.organicGoogleSearchClickThroughRate,
  MET.organicGoogleSearchAveragePosition,
  MET.activeUsers,
] as const
type SearchLandingMetricName = typeof SEARCH_LANDING_METRIC_NAMES[number]

const RESERVED_TOTAL = 'RESERVED_TOTAL'
const NOT_SET_LANDING_PAGE = '(not set)'

/**
 * Where each metric sits in a row. GA4 returns metric values in request order;
 * when the response names its headers, they decide, and a header missing from
 * the response is an error rather than a column read from the wrong place.
 */
function searchLandingMetricIndex(response: GA4RunReportResponse): Record<SearchLandingMetricName, number> {
  const headers = response.metricHeaders?.map((header) => header.name)
  const index = {} as Record<SearchLandingMetricName, number>
  for (const [position, name] of SEARCH_LANDING_METRIC_NAMES.entries()) {
    if (!headers) {
      index[name] = position
      continue
    }
    const found = headers.indexOf(name)
    if (found < 0) {
      throw new Error(`GA4 Search Console landing-page report is missing the ${name} metric`)
    }
    index[name] = found
  }
  return index
}

/** A count metric; absent or unreadable reads as 0 and a count is never negative. */
function parseSearchLandingCount(value: string | undefined): number {
  return Math.max(0, parseOptionalCountMetric(value) ?? 0)
}

/**
 * GA4's metrics for one row or the Total. CTR and position are ratios over
 * impressions, so with no impressions they are undefined and read as null,
 * never 0, whatever GA4 sent for them.
 */
function parseSearchLandingMetrics(
  row: GA4ReportRow,
  index: Record<SearchLandingMetricName, number>,
): GA4SearchLandingMetrics {
  const read = (name: SearchLandingMetricName) => row.metricValues[index[name]]?.value
  const impressions = parseSearchLandingCount(read(MET.organicGoogleSearchImpressions))
  const position = parseOptionalMetric(read(MET.organicGoogleSearchAveragePosition))
  return {
    clicks: parseSearchLandingCount(read(MET.organicGoogleSearchClicks)),
    impressions,
    ctr: impressions > 0 ? parseBoundedRate(parseOptionalMetric(read(MET.organicGoogleSearchClickThroughRate))) : null,
    averagePosition: impressions > 0 && position !== null && position > 0 ? position : null,
    activeUsers: parseSearchLandingCount(read(MET.activeUsers)),
  }
}

/**
 * A 400 that says GA4 will not serve the Search Console metrics for this
 * property. NOT CAPTURED LIVE: what an unlinked property returns has not been
 * observed. This mirrors `isLandingPageDimensionIncompatibility`: GA4 reports
 * an unusable field as a 400 naming it or calling the request incompatible.
 * The message is kept verbatim on the stored state, so a request-shape bug
 * that also reads this way stays visible.
 */
function isSearchConsoleUnavailable(error: unknown): boolean {
  return error instanceof GA4ApiError
    && error.status === 400
    && (/organicGoogleSearch/i.test(error.message)
      || /search ?console/i.test(error.message)
      || /incompatib/i.test(error.message))
}

async function fetchSearchLandingWindow(
  accessToken: string,
  propertyId: string,
  window: GaSearchLandingWindow,
  options: { requestedAt: string; pageSize: number; maxRows: number; timeZone?: string },
): Promise<GA4SearchLandingWindowReport & { emptyReason: string | null }> {
  const days = GA_SEARCH_LANDING_WINDOW_DAYS[window]
  const explicitRange = options.timeZone === undefined ? null : {
    startDate: isoDateDaysBeforeInTimeZone(options.requestedAt, days, options.timeZone),
    endDate: isoDateDaysBeforeInTimeZone(options.requestedAt, 1, options.timeZone),
  }
  const { rows: rawRows, firstPage, reportRowCount } = await fetchPagedReportWithTotals(accessToken, propertyId, {
    // A known reporting zone pins the planner's calendar bounds across I/O.
    // Otherwise GA4 resolves the relative range in its own reporting zone.
    dateRanges: [explicitRange ?? { startDate: `${days}daysAgo`, endDate: 'yesterday' }],
    dimensions: [{ name: DIM.landingPagePlusQueryString }],
    metrics: SEARCH_LANDING_METRIC_NAMES.map((name) => ({ name })),
    metricAggregations: ['TOTAL'],
    // Most clicks, then most impressions, first: a capped window keeps the
    // pages with search traffic before 0-click pages with no impressions. The
    // landing page breaks ties so paging is deterministic. Same order as the
    // stored read.
    orderBys: [
      { metric: { metricName: MET.organicGoogleSearchClicks }, desc: true },
      { metric: { metricName: MET.organicGoogleSearchImpressions }, desc: true },
      { dimension: { dimensionName: DIM.landingPagePlusQueryString } },
    ],
  }, options)

  const index = searchLandingMetricIndex(firstPage)
  const seen = new Set<string>()
  const rows: GA4SearchLandingPageRow[] = []
  for (const row of rawRows) {
    // `??`, not `||`: GA4 can return an empty landing page next to a real
    // `(not set)` row. Folding '' into `(not set)` made the two collide and
    // the dedup below dropped one of them. Only a missing value is `(not set)`.
    const landingPage = row.dimensionValues[0]?.value ?? NOT_SET_LANDING_PAGE
    // GA4 data can move between two page requests; keep one row per page so a
    // shifted row is not stored twice.
    if (seen.has(landingPage)) continue
    seen.add(landingPage)
    rows.push({ landingPage, ...parseSearchLandingMetrics(row, index) })
  }

  const totalRow = firstPage.totals?.find((row) => row.dimensionValues[0]?.value === RESERVED_TOTAL)
    ?? firstPage.totals?.[0]
  if (!totalRow && rows.length > 0) {
    // The Total is GA4's own aggregate; rows cannot rebuild it (users are
    // distinct per grain, CTR and position are ratios), so it is never summed.
    throw new Error(`GA4 Search Console landing-page report (${window}) returned rows without a TOTAL row`)
  }
  const total: GA4SearchLandingMetrics = totalRow
    ? parseSearchLandingMetrics(totalRow, index)
    : { clicks: 0, impressions: 0, ctr: null, averagePosition: null, activeUsers: 0 }

  const timeZone = firstPage.metadata?.timeZone?.trim() || null
  const zone = timeZone ?? 'UTC'
  return {
    window,
    periodStart: explicitRange?.startDate ?? isoDateDaysBeforeInTimeZone(options.requestedAt, days, zone),
    periodEnd: explicitRange?.endDate ?? isoDateDaysBeforeInTimeZone(options.requestedAt, 1, zone),
    timeZone,
    total,
    rows,
    reportRowCount,
    rowsCapped: rows.length < reportRowCount,
    subjectToThresholding: firstPage.metadata?.subjectToThresholding === true,
    dataLossFromOtherRow: firstPage.metadata?.dataLossFromOtherRow === true,
    emptyReason: firstPage.metadata?.emptyReason?.trim() || null,
  }
}

/**
 * Fetch GA4's "Google organic search traffic: Landing page + query string"
 * report for the 7, 28, 90 and 180 days ending yesterday (property time zone):
 * one request per selected complete window, paged until every row is read or
 * `GA4_SEARCH_LANDING_MAX_ROWS` is reached.
 *
 * Returns `unavailable` (never throws) when GA4 refuses the Search Console
 * metrics, or answers every window empty with an `emptyReason`. Both are how a
 * property without a Search Console link is EXPECTED to answer; neither has
 * been captured live. Auth, quota, network and parse failures throw.
 */
export async function fetchSearchLandingPages(
  accessToken: string,
  propertyId: string,
  options: { now?: Date; pageSize?: number; maxRows?: number; windows?: readonly GaSearchLandingWindow[]; timeZone?: string } = {},
): Promise<GA4SearchLandingReport> {
  validateAccessToken(accessToken)
  validatePropertyId(propertyId)
  const requestedWindows = options.windows ?? GA_SEARCH_LANDING_WINDOWS
  if (requestedWindows.length === 0
    || new Set(requestedWindows).size !== requestedWindows.length
    || requestedWindows.some(window => !GA_SEARCH_LANDING_WINDOWS.includes(window))) {
    throw new GA4ApiError('Search landing windows must be a non-empty selection of unique supported windows', 400)
  }
  const requestedAt = (options.now ?? new Date()).toISOString()
  const pageSize = options.pageSize ?? GA4_SEARCH_LANDING_PAGE_SIZE
  const maxRows = options.maxRows ?? GA4_SEARCH_LANDING_MAX_ROWS

  ga4Log('info', 'fetch-search-landing.start', { propertyId })
  let windows: Array<GA4SearchLandingWindowReport & { emptyReason: string | null }>
  try {
    windows = await Promise.all(requestedWindows.map((window) =>
      fetchSearchLandingWindow(accessToken, propertyId, window, { requestedAt, pageSize, maxRows, timeZone: options.timeZone })))
  } catch (error) {
    if (!isSearchConsoleUnavailable(error)) throw error
    ga4Log('info', 'fetch-search-landing.unavailable', { propertyId, httpStatus: 400 })
    return { status: 'unavailable', reason: describeError(error) }
  }

  const emptyReason = windows.every((window) => window.rows.length === 0)
    ? windows.map((window) => window.emptyReason).find((reason) => reason !== null) ?? null
    : null
  if (emptyReason) {
    ga4Log('info', 'fetch-search-landing.unavailable', { propertyId, emptyReason })
    return { status: 'unavailable', reason: `GA4 returned no Search Console rows (${emptyReason})` }
  }

  ga4Log('info', 'fetch-search-landing.done', {
    propertyId,
    rowCounts: windows.map((window) => `${window.window}:${window.rows.length}`).join(','),
  })
  return {
    status: 'ready',
    windows: windows.map(({ emptyReason: _emptyReason, ...window }) => window),
  }
}

// --- Per-page metrics ---------------------------------------------------------
// GA4 per-page report for `pagePath` × `screenPageViews`, `activeUsers`,
// `userEngagementDuration`, and `sessions`. Kept raw (never normalized or
// merged) because GA4 counts distinct users per row.

/** Most page rows stored per window of the per-page metrics report. */
export const GA4_PAGE_METRICS_MAX_ROWS = 10_000
/** Rows requested per page of the per-page metrics report. */
export const GA4_PAGE_METRICS_PAGE_SIZE = 10_000
/** Change when the per-page report's request or parsing semantics invalidate stored window reuse. */
export const GA4_PAGE_METRICS_REPORT_DEFINITION = 'page-metrics-v1'

// Mirror `GA4_DIMENSIONS.pagePath` until the integrator adds it to `constants.ts`.
const PAGE_PATH_DIMENSION = 'pagePath'
const GA4_MAX_BATCH_REPORTS = 5

const PAGE_METRIC_NAMES = [
  MET.screenPageViews,
  MET.activeUsers,
  MET.userEngagementDuration,
  MET.sessions,
] as const
type PageMetricName = typeof PAGE_METRIC_NAMES[number]

function pageMetricIndex(response: GA4RunReportResponse): Record<PageMetricName, number> {
  const headers = response.metricHeaders?.map((header) => header.name)
  const index = {} as Record<PageMetricName, number>
  for (const [position, name] of PAGE_METRIC_NAMES.entries()) {
    if (!headers) {
      index[name] = position
      continue
    }
    const found = headers.indexOf(name)
    if (found < 0) {
      throw new Error(`GA4 page-metrics report is missing the ${name} metric`)
    }
    index[name] = found
  }
  return index
}

function parsePageMetrics(
  row: GA4ReportRow,
  index: Record<PageMetricName, number>,
): GA4PageMetricsTotals {
  const read = (name: PageMetricName) => row.metricValues[index[name]]?.value
  const sessions = Math.max(0, parseOptionalCountMetric(read(MET.sessions)) ?? 0)
  const activeUsers = Math.max(0, parseOptionalCountMetric(read(MET.activeUsers)) ?? 0)
  const screenPageViews = Math.max(0, parseOptionalCountMetric(read(MET.screenPageViews)) ?? 0)
  const rawDuration = parseOptionalMetric(read(MET.userEngagementDuration))
  const userEngagementDuration = rawDuration !== null && rawDuration > 0 ? rawDuration : 0
  return {
    sessions,
    activeUsers,
    screenPageViews,
    userEngagementDuration,
    averageEngagementSeconds: activeUsers > 0 ? userEngagementDuration / activeUsers : null,
    pagesPerSession: sessions > 0 ? screenPageViews / sessions : null,
  }
}

const ZERO_PAGE_METRICS_TOTALS: GA4PageMetricsTotals = {
  sessions: 0,
  activeUsers: 0,
  screenPageViews: 0,
  userEngagementDuration: 0,
  averageEngagementSeconds: null,
  pagesPerSession: null,
}

function parsePageMetricsWindowResponse(
  window: GaOverviewWindow,
  rawRows: GA4ReportRow[],
  firstPage: GA4RunReportResponse,
  reportRowCount: number,
  explicitRange: { startDate: string; endDate: string } | null,
  requestedAt: Date,
): GA4PageMetricsWindowReport {
  const totalRow = firstPage.totals?.find((row) => row.dimensionValues[0]?.value === RESERVED_TOTAL)
    ?? firstPage.totals?.[0]
  if (!totalRow && rawRows.length > 0) {
    throw new Error(`GA4 page-metrics report (${window}) returned rows without a TOTAL row`)
  }

  let rows: GA4PageMetricRow[] = []
  let total: GA4PageMetricsTotals = ZERO_PAGE_METRICS_TOTALS
  if (rawRows.length > 0 || totalRow) {
    const index = pageMetricIndex(firstPage)
    const seen = new Set<string>()
    rows = []
    for (const row of rawRows) {
      // Keep `pagePath` raw and use `??` (never `||`) so '' and '(not set)' stay distinct.
      const pagePath = row.dimensionValues[0]?.value ?? NOT_SET_LANDING_PAGE
      if (seen.has(pagePath)) continue
      seen.add(pagePath)
      rows.push({ pagePath, ...parsePageMetrics(row, index) })
    }
    total = totalRow ? parsePageMetrics(totalRow, index) : ZERO_PAGE_METRICS_TOTALS
  }

  const timeZone = firstPage.metadata?.timeZone?.trim() || null
  const range = explicitRange ?? gaOverviewComparisonRanges(window, requestedAt, timeZone ?? 'UTC').current
  return {
    window,
    periodStart: range.startDate,
    periodEnd: range.endDate,
    timeZone,
    total,
    rows,
    reportRowCount,
    rowsCapped: rows.length < reportRowCount,
    subjectToThresholding: firstPage.metadata?.subjectToThresholding === true,
    dataLossFromOtherRow: firstPage.metadata?.dataLossFromOtherRow === true,
  }
}

/**
 * Fetch per-page GA4 metrics (`pagePath` × `screenPageViews`, `activeUsers`,
 * `userEngagementDuration`, `sessions`) for the 7d, 30d, 90d, and 180d windows
 * ending yesterday in the property's reporting time zone. Uses a single
 * `batchRunReports` request when all windows fit within GA4's 5-report batch
 * limit and a single page (`maxRows <= pageSize`); otherwise pages each window.
 *
 * Zero-row responses return cleanly with `rows: []`, `reportRowCount: 0`, and
 * null ratios so callers can persist an explicit synced-empty window row.
 */
export async function fetchPageMetrics(
  accessToken: string,
  propertyId: string,
  options: {
    now?: Date
    pageSize?: number
    maxRows?: number
    windows?: readonly GaOverviewWindow[]
    timeZone?: string
  } = {},
): Promise<GA4PageMetricsReport> {
  validateAccessToken(accessToken)
  validatePropertyId(propertyId)
  const requestedWindows = options.windows ?? GA_OVERVIEW_WINDOWS
  if (requestedWindows.length === 0
    || new Set(requestedWindows).size !== requestedWindows.length
    || requestedWindows.some(window => !GA_OVERVIEW_WINDOWS.includes(window))) {
    throw new GA4ApiError('Page metric windows must be a non-empty selection of unique supported windows', 400)
  }
  const requestedAt = options.now ?? new Date()
  const pageSize = Math.max(1, Math.trunc(options.pageSize ?? GA4_PAGE_METRICS_PAGE_SIZE))
  const maxRows = Math.max(1, Math.trunc(options.maxRows ?? GA4_PAGE_METRICS_MAX_ROWS))

  const explicitRanges = requestedWindows.map((window) => (
    options.timeZone === undefined
      ? null
      : gaOverviewComparisonRanges(window, requestedAt, options.timeZone).current
  ))
  const requests: Omit<GA4RunReportRequest, 'limit' | 'offset'>[] = requestedWindows.map((window, i) => {
    const days = GA_OVERVIEW_WINDOW_DAYS[window]
    const explicitRange = explicitRanges[i] ?? null
    return {
      dateRanges: [explicitRange ?? { startDate: ga4RelativeDate(days), endDate: 'yesterday' }],
      dimensions: [{ name: PAGE_PATH_DIMENSION }],
      metrics: PAGE_METRIC_NAMES.map((name) => ({ name })),
      metricAggregations: ['TOTAL'],
      orderBys: [
        { metric: { metricName: MET.screenPageViews }, desc: true },
        { dimension: { dimensionName: PAGE_PATH_DIMENSION } },
      ],
    }
  })

  ga4Log('info', 'fetch-page-metrics.start', { propertyId, windows: requestedWindows.join(',') })

  let windows: GA4PageMetricsWindowReport[]
  if (requestedWindows.length <= GA4_MAX_BATCH_REPORTS && maxRows <= pageSize) {
    const responses = await batchRunReports(
      accessToken,
      propertyId,
      requests.map((request) => ({ ...request, limit: maxRows, offset: 0 })),
    )
    if (!Array.isArray(responses) || responses.length !== requestedWindows.length) {
      throw new GA4ApiError(
        `GA4 batch page-metrics report returned ${Array.isArray(responses) ? responses.length : 0} reports for ${requestedWindows.length} requested windows`,
        502,
      )
    }
    windows = requestedWindows.map((window, i) => {
      const response = responses[i]!
      const rawRows = response.rows ?? []
      const reportRowCount = Math.max(response.rowCount ?? rawRows.length, rawRows.length)
      return parsePageMetricsWindowResponse(window, rawRows, response, reportRowCount, explicitRanges[i] ?? null, requestedAt)
    })
  } else {
    windows = await Promise.all(requestedWindows.map(async (window, i) => {
      const { rows: rawRows, firstPage, reportRowCount } = await fetchPagedReportWithTotals(
        accessToken,
        propertyId,
        requests[i]!,
        { pageSize, maxRows },
      )
      return parsePageMetricsWindowResponse(window, rawRows, firstPage, reportRowCount, explicitRanges[i] ?? null, requestedAt)
    }))
  }

  ga4Log('info', 'fetch-page-metrics.done', {
    propertyId,
    rowCounts: windows.map((window) => `${window.window}:${window.rows.length}`).join(','),
  })
  return { windows }
}
