import { AppError, withRetry, isRetryableHttpError, retryAfterDelayMs, escapeRegExp, describeFetchError } from '@canonry/canonry-contracts'
import crypto from 'node:crypto'
import { BING_WMT_API_BASE, BING_SUBMIT_URL_BATCH_LIMIT, BING_SUBMIT_URL_DAILY_LIMIT, BING_REQUEST_TIMEOUT_MS, BING_MAX_RETRIES, BING_RETRY_BASE_DELAY_MS, BING_RETRY_MAX_DELAY_MS, BING_MINUTE_TURN_MARGIN_MS, BING_THROTTLE_COOLDOWN_MS } from './constants.js'
import type {
  BingSite,
  BingUrlInfo,
  BingCrawlStats,
  BingCrawlIssue,
  BingQueryStats,
  BingRankAndTrafficStats,
  BingDetailedQueryStats,
  BingUrlTrafficInfo,
  BingFeed,
  BingSubmissionQuota,
  BingCrawlSettings,
  BingBlockedUrl,
  BingQueryParameter,
  BingCountryRegionSettings,
  BingFetchedUrl,
  BingFetchedUrlDetails,
  BingSiteRole,
  BingLinkCounts,
  BingLinkDetails,
  BingKeyword,
  BingKeywordHistory,
  BingUrlFilterProperties,
} from './types.js'
import { bingClientLog } from './log.js'
import { BingAuthError } from './oauth.js'
import { bingAccountKey, type BingCredential } from './sign-in.js'
import { BingApiError, BingErrorCodes } from './types.js'

function validateCredential(credential: BingCredential): void {
  if (!credential || (typeof credential === 'string' && credential.trim().length === 0)) {
    throw new BingApiError('API key is required and must be a non-empty string', 400)
  }
}

function validateSiteUrl(siteUrl: string): void {
  if (!siteUrl || typeof siteUrl !== 'string' || siteUrl.trim().length === 0) {
    throw new BingApiError('Site URL is required and must be a non-empty string', 400)
  }
  try {
    const url = new URL(siteUrl)
    if (!url.protocol.startsWith('http')) {
      throw new BingApiError('Site URL must be an HTTP or HTTPS URL', 400)
    }
  } catch {
    throw new BingApiError('Site URL must be a valid URL', 400)
  }
}

function validateUrl(urlParam: string): void {
  if (!urlParam || typeof urlParam !== 'string' || urlParam.trim().length === 0) {
    throw new BingApiError('URL is required and must be a non-empty string', 400)
  }
  try {
    const url = new URL(urlParam)
    if (!url.protocol.startsWith('http')) {
      throw new BingApiError('URL must be an HTTP or HTTPS URL', 400)
    }
  } catch {
    throw new BingApiError('URL must be a valid URL', 400)
  }
}

function validateUrls(urls: string[]): void {
  if (!Array.isArray(urls)) {
    throw new BingApiError('URLs must be an array', 400)
  }
  for (const url of urls) {
    validateUrl(url)
  }
}

/**
 * Pull Bing's `ErrorCode` out of an error body.
 *
 * Bing sometimes wraps the payload (`{"d":{...}}`) and sometimes does not, and
 * a throttle body is small, so a tolerant parse beats a schema here — the
 * caller only needs the number, and a miss degrades to "not a throttle".
 */
function parseBingErrorCode(body: string): number | null {
  try {
    const parsed = JSON.parse(body) as unknown
    const root = parsed != null && typeof parsed === 'object' && 'd' in parsed
      ? (parsed as { d: unknown }).d
      : parsed
    if (root != null && typeof root === 'object' && 'ErrorCode' in root) {
      const code = (root as { ErrorCode: unknown }).ErrorCode
      if (typeof code === 'number') return code
    }
  } catch {
    // Non-JSON body (an HTML error page, say) — nothing to read.
  }
  return null
}

/** Bing takes an API key in the address, and the access token of a sign-in in a header. */
type RequestAuth = { apiKey: string } | { accessToken: string }

async function sendRequest<T>(auth: RequestAuth, endpoint: string, opts?: { method?: string; body?: unknown }): Promise<T> {
  const method = opts?.method ?? 'GET'
  const separator = endpoint.includes('?') ? '&' : '?'
  const isKey = 'apiKey' in auth
  const secret = isKey ? auth.apiKey : auth.accessToken
  const url = `${BING_WMT_API_BASE}/${endpoint}${isKey ? `${separator}apikey=${encodeURIComponent(secret)}` : ''}`

  const headers: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    ...(isKey ? {} : { Authorization: `Bearer ${secret}` }),
  }

  let res: Response
  try {
    res = await fetch(url, {
      method,
      headers,
      body: opts?.body != null ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(BING_REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new Error(describeFetchError(error, url), { cause: error })
  }

  if (res.status === 401 || res.status === 403) {
    bingClientLog('error', 'http.auth-failed', { endpoint, method, httpStatus: res.status })
    throw new BingApiError(isKey ? 'Bing API key is invalid or unauthorized' : 'Bing refused this request for the account that signed in', res.status)
  }

  if (res.status === 429) {
    bingClientLog('error', 'http.rate-limited', { endpoint, method, httpStatus: 429 })
    throw new BingApiError('Bing API rate limit exceeded', 429, null, res.headers.get('retry-after'))
  }

  if (!res.ok) {
    const body = await res.text()
    // Sanitize: avoid leaking the key or token from error messages if it appears
    // in the body. Before the cut, which could leave a part of it behind.
    const clean = body.replace(new RegExp(escapeRegExp(secret), 'g'), '***')
    const detail = clean.length <= 500 ? clean : `${clean.slice(0, 500)}... [truncated]`

    // Bing reports throttling as a 400 with the condition in the body, so the
    // status alone cannot tell a throttle from a bad request. Pull out its
    // ErrorCode and let BingApiError classify it.
    const bingErrorCode = parseBingErrorCode(body)
    const err = new BingApiError(`Bing API error (${res.status}): ${detail}`, res.status, bingErrorCode, res.headers.get('retry-after'))
    bingClientLog('error', err.isThrottle ? 'http.throttled' : 'http.error', {
      endpoint,
      method,
      httpStatus: res.status,
      bingErrorCode,
    })
    throw err
  }

  const text = await res.text()
  if (!text || text.trim() === '') {
    return undefined as T
  }

  try {
    const parsed = JSON.parse(text) as { d?: T } | T
    // Bing API wraps responses in { d: ... }
    if (parsed && typeof parsed === 'object' && 'd' in parsed) {
      return parsed.d as T
    }
    return parsed as T
  } catch {
    throw new BingApiError('Bing API returned invalid JSON', 502)
  }
}

/** Not a 403: there Bing knows the account, which only lacks the right. */
function isTokenRefusal(status: number, code: number | null): boolean {
  return status === 401 || code === BingErrorCodes.InvalidToken
}

function isRefusedToken(err: unknown): boolean {
  return err instanceof BingApiError && isTokenRefusal(err.status, err.bingErrorCode)
}

/** `onSend` runs right before each request to Bing's API, so after a renewal that the request had to wait for. */
async function bingFetchOnce<T>(credential: BingCredential, endpoint: string, opts: { method?: string; body?: unknown } | undefined, onSend: () => void): Promise<T> {
  const send = (auth: RequestAuth) => {
    onSend()
    return sendRequest<T>(auth, endpoint, opts)
  }
  if (typeof credential === 'string') return send({ apiKey: credential })
  const accessToken = await credential.accessToken()
  try {
    return await send({ accessToken })
  } catch (err) {
    if (!isRefusedToken(err)) throw err
  }
  // Bing turns a token down before it acts, so a write is as safe to send again
  // as a read. Once: a new token that is refused too means the sign-in ended.
  const renewed = await credential.accessToken(accessToken)
  try {
    return await send({ accessToken: renewed })
  } catch (err) {
    if (isRefusedToken(err)) throw credential.ended()
    throw err
  }
}

/**
 * Per-account throttle cooldowns, keyed by a digest so the secret is never a
 * Map key. Module-level because the limit is on the ACCOUNT: every project,
 * run, and route on this instance shares one entry per API key, and sign-ins to
 * one Bing account share one (`bingAccountKey`).
 */
const throttleCooldownUntil = new Map<string, number>()

/** Injectable clock — tests move time instead of waiting ten minutes. */
let cooldownNow: () => number = () => Date.now()

function cooldownKey(credential: BingCredential): string {
  return crypto.createHash('sha256').update(bingAccountKey(credential)).digest('hex').slice(0, 12)
}

function throttleCooldownRemainingMs(credential: BingCredential): number {
  const until = throttleCooldownUntil.get(cooldownKey(credential))
  if (until == null) return 0
  const remaining = until - cooldownNow()
  if (remaining <= 0) {
    throttleCooldownUntil.delete(cooldownKey(credential))
    return 0
  }
  return remaining
}

function openThrottleCooldown(credential: BingCredential, err: BingApiError): void {
  const cooldownMs = Math.max(BING_THROTTLE_COOLDOWN_MS, retryAfterDelayMs(err) ?? 0)
  const key = cooldownKey(credential)
  const now = cooldownNow()
  // Calls admitted before the hold can finish in either order. A later
  // failure must never shorten another request's longer Retry-After.
  const retryAt = Math.max(throttleCooldownUntil.get(key) ?? 0, now + cooldownMs)
  throttleCooldownUntil.set(key, retryAt)
  bingClientLog('error', 'http.cooldown-open', { cooldownMs: retryAt - now })
}

/**
 * How long the account's throttle cooldown has left, in ms (0 when none is open).
 * A job about to make several calls reads this to wait the cooldown out first:
 * during it every call fails unattempted, so starting would only record a
 * failure for work that could succeed minutes later.
 */
export function bingThrottleCooldownRemainingMs(credential: BingCredential): number {
  return throttleCooldownRemainingMs(credential)
}

/** Test seam: reset cooldown state and optionally pin the clock. */
export function __resetBingThrottleCooldownForTest(now?: () => number): void {
  throttleCooldownUntil.clear()
  cooldownNow = now ?? (() => Date.now())
}

/**
 * How long to wait before retrying a refused page check.
 *
 * Bing refuses one because its minute's checks are used up, so only the next
 * minute helps. The backoff's four waits can all end inside the same minute,
 * and the call then gave up seconds early and paused the whole key. Count from
 * when the check was sent: a slow refusal can arrive after the minute turned.
 */
function nextMinuteDelayMs(sentAt: number): number {
  const minuteTurns = sentAt - (sentAt % 60_000) + 60_000
  return Math.max(0, minuteTurns + BING_MINUTE_TURN_MARGIN_MS - Date.now())
}

/**
 * Every Bing call goes through here, so retry is the default rather than
 * something each call site remembers.
 *
 * Bing throttles per host and per account, and a host limit is shared by every
 * project on the instance — so a refresh that inspects a few dozen URLs will
 * hit it no matter how careful one project is. Without backoff those calls
 * simply failed: a live instance logged 229 throttle failures in three days,
 * the first ten calls succeeding and the rest giving up immediately.
 *
 * `isRetryableHttpError` recognizes the throttle through `BingApiError`, which
 * carries Bing's own ErrorCode, and honours a `Retry-After` when one is sent.
 * Auth, validation, and not-found still fail on the first attempt.
 *
 * **What is retried depends on the method**, because not every Bing call is
 * safe to replay. `SubmitUrl` / `SubmitUrlBatch` spend a daily quota
 * (`BING_SUBMIT_URL_DAILY_LIMIT`) and `AddSite` mutates the account:
 *
 *   - A **throttle** is retried on any method. Bing rejects a throttled request
 *     at the gate rather than acting on it, so a repeat cannot double-submit.
 *     This is the case the retry exists for.
 *   - A **5xx or network failure** is retried only on GET. Those are ambiguous
 *     — the request may have been processed and the response lost — so
 *     replaying a POST could submit the same URLs twice and burn quota that
 *     cannot be reclaimed. A read costs nothing to repeat.
 *   - A **renewal of a sign-in** that Bing did not answer is retried on any
 *     method: the call that needed the token has not been sent.
 *
 * A refusal that an operator has to fix (`AppError`: the sign-in ended, or the
 * instance has no Bing app) is never retried.
 */
async function bingFetch<T>(credential: BingCredential, endpoint: string, opts?: { method?: string; body?: unknown; idempotent?: boolean; perMinute?: boolean }): Promise<T> {
  // A few Bing reads only accept POST (`GetChildrenUrlInfo`); they pass
  // `idempotent: true` so a 5xx is retried like any other read.
  const isIdempotent = opts?.idempotent ?? (opts?.method ?? 'GET') === 'GET'

  const cooling = throttleCooldownRemainingMs(credential)
  if (cooling > 0) {
    bingClientLog('warn', 'http.cooldown-skip', { endpoint, remainingMs: cooling })
    throw new BingApiError(
      `${typeof credential === 'string' ? 'Bing API key' : 'The Bing account that signed in'} is in a throttle cooldown for another ${Math.ceil(cooling / 1000)}s; ` +
        'the account was still throttled after a full retry budget, so this call was not attempted.',
      429,
      null,
      String(Math.ceil(cooling / 1000)),
    )
  }

  let retryCount = 0
  let retryWaitMs = 0
  let sentAt = 0
  try {
    const result = await withRetry(() => bingFetchOnce<T>(credential, endpoint, opts, () => { sentAt = Date.now() }), {
      maxRetries: BING_MAX_RETRIES,
      baseDelayMs: BING_RETRY_BASE_DELAY_MS,
      maxDelayMs: BING_RETRY_MAX_DELAY_MS,
      isRetryable: (err) => {
        if (err instanceof BingApiError && err.isThrottle) return true
        if (err instanceof BingAuthError) return err.isTemporary
        return isIdempotent && !(err instanceof AppError) && isRetryableHttpError(err)
      },
      computeDelayMs: (_attempt, err, defaultMs) => retryAfterDelayMs(err)
        ?? (opts?.perMinute && err instanceof BingApiError && err.bingErrorCode !== null && err.isThrottle ? nextMinuteDelayMs(sentAt) : defaultMs),
      onRetry: ({ attempt, err, delayMs }) => {
        retryCount += 1
        retryWaitMs += delayMs
        bingClientLog('warn', 'http.retry', {
          endpoint,
          attempt,
          delayMs: Math.round(delayMs),
          throttled: err instanceof BingApiError ? err.isThrottle : false,
        })
      },
    })
    if (retryCount > 0) bingClientLog('info', 'http.retry-recovered', { endpoint, retryCount, retryWaitMs: Math.round(retryWaitMs) })
    return result
  } catch (err) {
    // Still throttled after every retry: that is a statement about the ACCOUNT,
    // not about this URL. Continuing to call is what keeps the limit asserted,
    // so the key goes quiet for a while and every caller fails fast meanwhile.
    if (err instanceof BingApiError) {
      err.retryCount = retryCount
      if (err.isThrottle) openThrottleCooldown(credential, err)
    }
    if (err instanceof BingAuthError) throw renewalFailure(err, retryCount)
    throw err
  }
}

/**
 * A renewal that Bing could not answer, as the one error callers know Bing by.
 * A 4xx that only means "busy" becomes a 502, or callers would read it as a
 * refusal of their own request. No cooldown: the token address was busy, which
 * says nothing about the account.
 */
function renewalFailure(err: BingAuthError, retryCount: number): BingApiError {
  const passes = err.status !== null && (err.status === 429 || err.status >= 500)
  const failure = new BingApiError(`The Bing sign-in could not be renewed. ${err.message}`, passes ? err.status! : 502, null, err.retryAfter)
  failure.retryCount = retryCount
  failure.wasSent = false
  return failure
}

export async function getSites(credential: BingCredential): Promise<BingSite[]> {
  validateCredential(credential)
  const data = await bingFetch<BingSite[]>(credential, 'GetUserSites')
  return data ?? []
}

export async function addSite(credential: BingCredential, siteUrl: string): Promise<void> {
  validateCredential(credential)
  validateSiteUrl(siteUrl)
  await bingFetch<unknown>(credential, 'AddSite', {
    method: 'POST',
    body: { siteUrl },
  })
}

export async function getUrlInfo(credential: BingCredential, siteUrl: string, url: string): Promise<BingUrlInfo> {
  validateCredential(credential)
  validateSiteUrl(siteUrl)
  validateUrl(url)
  const encodedSite = encodeURIComponent(siteUrl)
  const encodedUrl = encodeURIComponent(url)
  return bingFetch<BingUrlInfo>(credential, `GetUrlInfo?siteUrl=${encodedSite}&url=${encodedUrl}`, { perMinute: true })
}

export async function submitUrl(credential: BingCredential, siteUrl: string, url: string): Promise<void> {
  validateCredential(credential)
  validateSiteUrl(siteUrl)
  validateUrl(url)
  await bingFetch<unknown>(credential, 'SubmitUrl', {
    method: 'POST',
    body: { siteUrl, url },
  })
}

export async function submitUrlBatch(credential: BingCredential, siteUrl: string, urls: string[]): Promise<void> {
  validateCredential(credential)
  validateSiteUrl(siteUrl)
  validateUrls(urls)
  if (urls.length > BING_SUBMIT_URL_DAILY_LIMIT) {
    throw new BingApiError(
      `URL batch exceeds daily limit of ${BING_SUBMIT_URL_DAILY_LIMIT}. Got ${urls.length} URLs.`,
      400,
    )
  }
  // Respect the 500 URL per batch limit
  for (let i = 0; i < urls.length; i += BING_SUBMIT_URL_BATCH_LIMIT) {
    const batch = urls.slice(i, i + BING_SUBMIT_URL_BATCH_LIMIT)
    await bingFetch<unknown>(credential, 'SubmitUrlbatch', {
      method: 'POST',
      body: { siteUrl, urlList: batch },
    })
  }
}

export async function getCrawlStats(credential: BingCredential, siteUrl: string): Promise<BingCrawlStats[]> {
  validateCredential(credential)
  validateSiteUrl(siteUrl)
  const encodedSite = encodeURIComponent(siteUrl)
  const data = await bingFetch<BingCrawlStats[]>(credential, `GetCrawlStats?siteUrl=${encodedSite}`)
  return data ?? []
}

export async function getCrawlIssues(credential: BingCredential, siteUrl: string): Promise<BingCrawlIssue[]> {
  validateCredential(credential)
  validateSiteUrl(siteUrl)
  const encodedSite = encodeURIComponent(siteUrl)
  const data = await bingFetch<BingCrawlIssue[]>(credential, `GetCrawlIssues?siteUrl=${encodedSite}`)
  return data ?? []
}

// ── Reads added for full API coverage ─────────────────────────────────────
//
// Every shape below was taken from a captured live response (see the test
// fixtures). Bing returns `{"d": ...}`; `bingFetch` unwraps it. List reads
// normalise a missing body to `[]` so callers never branch on `undefined`.

function query(params: Record<string, string | number | boolean>): string {
  return Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(String(value))}`)
    .join('&')
}

async function siteList<T>(credential: BingCredential, method: string, siteUrl: string, extra: Record<string, string | number | boolean> = {}): Promise<T[]> {
  validateCredential(credential)
  validateSiteUrl(siteUrl)
  const data = await bingFetch<T[]>(credential, `${method}?${query({ siteUrl, ...extra })}`)
  return data ?? []
}

async function siteObject<T>(credential: BingCredential, method: string, siteUrl: string, extra: Record<string, string | number | boolean> = {}): Promise<T> {
  validateCredential(credential)
  validateSiteUrl(siteUrl)
  return bingFetch<T>(credential, `${method}?${query({ siteUrl, ...extra })}`)
}

function validateText(value: string, label: string): void {
  if (!value || typeof value !== 'string' || value.trim().length === 0) {
    throw new BingApiError(`${label} is required and must be a non-empty string`, 400)
  }
}

function validatePage(page: number): void {
  if (!Number.isInteger(page) || page < 0) {
    throw new BingApiError('page must be a non-negative integer', 400)
  }
}

/** Daily site clicks and impressions (`GetRankAndTrafficStats`), about six months back. */
export async function getRankAndTrafficStats(credential: BingCredential, siteUrl: string): Promise<BingRankAndTrafficStats[]> {
  return siteList<BingRankAndTrafficStats>(credential, 'GetRankAndTrafficStats', siteUrl)
}

/** Weekly stats per search query (`GetQueryStats`). */
export async function getQueryStats(credential: BingCredential, siteUrl: string): Promise<BingQueryStats[]> {
  return siteList<BingQueryStats>(credential, 'GetQueryStats', siteUrl)
}

/** Weekly stats per page (`GetPageStats`). Bing puts the page URL in `Query`. */
export async function getPageStats(credential: BingCredential, siteUrl: string): Promise<BingQueryStats[]> {
  return siteList<BingQueryStats>(credential, 'GetPageStats', siteUrl)
}

/** Pages that showed for one query (`GetQueryPageStats`). Bing puts the page URL in `Query`. */
export async function getQueryPageStats(credential: BingCredential, siteUrl: string, searchQuery: string): Promise<BingQueryStats[]> {
  validateText(searchQuery, 'query')
  return siteList<BingQueryStats>(credential, 'GetQueryPageStats', siteUrl, { query: searchQuery })
}

/** Queries one page showed for (`GetPageQueryStats`). */
export async function getPageQueryStats(credential: BingCredential, siteUrl: string, page: string): Promise<BingQueryStats[]> {
  validateUrl(page)
  return siteList<BingQueryStats>(credential, 'GetPageQueryStats', siteUrl, { page })
}

/** Daily clicks and impressions for one query (`GetQueryTrafficStats`). */
export async function getQueryTrafficStats(credential: BingCredential, siteUrl: string, searchQuery: string): Promise<BingRankAndTrafficStats[]> {
  validateText(searchQuery, 'query')
  return siteList<BingRankAndTrafficStats>(credential, 'GetQueryTrafficStats', siteUrl, { query: searchQuery })
}

/** Weekly clicks, impressions and position for one query on one page (`GetQueryPageDetailStats`). */
export async function getQueryPageDetailStats(credential: BingCredential, siteUrl: string, searchQuery: string, page: string): Promise<BingDetailedQueryStats[]> {
  validateText(searchQuery, 'query')
  validateUrl(page)
  return siteList<BingDetailedQueryStats>(credential, 'GetQueryPageDetailStats', siteUrl, { query: searchQuery, page })
}

/** Clicks and impressions for one URL (`GetUrlTrafficInfo`). */
export async function getUrlTrafficInfo(credential: BingCredential, siteUrl: string, url: string): Promise<BingUrlTrafficInfo> {
  validateUrl(url)
  return siteObject<BingUrlTrafficInfo>(credential, 'GetUrlTrafficInfo', siteUrl, { url })
}

/** Clicks and impressions for the URLs under a directory (`GetChildrenUrlTrafficInfo`), 0-indexed pages. */
export async function getChildrenUrlTrafficInfo(credential: BingCredential, siteUrl: string, url: string, page = 0): Promise<BingUrlTrafficInfo[]> {
  validateUrl(url)
  validatePage(page)
  return siteList<BingUrlTrafficInfo>(credential, 'GetChildrenUrlTrafficInfo', siteUrl, { url, page })
}

/** Index details for the URLs under a directory (`GetChildrenUrlInfo`). Bing only accepts this as a POST. */
export async function getChildrenUrlInfo(
  credential: BingCredential,
  siteUrl: string,
  url: string,
  page = 0,
  filterProperties: BingUrlFilterProperties = { CrawlDateFilter: 0, DiscoveredDateFilter: 0, DocFlagsFilters: 0, HttpCodeFilters: 0 },
): Promise<BingUrlInfo[]> {
  validateCredential(credential)
  validateSiteUrl(siteUrl)
  validateUrl(url)
  validatePage(page)
  // A read sent as POST: safe to retry, so it is not marked as a write.
  const data = await bingFetch<BingUrlInfo[]>(credential, 'GetChildrenUrlInfo', {
    method: 'POST',
    body: { siteUrl, url, page, filterProperties },
    idempotent: true,
  })
  return data ?? []
}

/** Submitted sitemaps and feeds (`GetFeeds`). */
export async function getFeeds(credential: BingCredential, siteUrl: string): Promise<BingFeed[]> {
  return siteList<BingFeed>(credential, 'GetFeeds', siteUrl)
}

/**
 * Ask Bing to read a sitemap or feed (`SubmitFeed`). A sitemap Bing already
 * lists is simply read again; a new one is added to the site's list.
 */
export async function submitFeed(credential: BingCredential, siteUrl: string, feedUrl: string): Promise<void> {
  validateCredential(credential)
  validateSiteUrl(siteUrl)
  validateUrl(feedUrl)
  await bingFetch<unknown>(credential, 'SubmitFeed', {
    method: 'POST',
    body: { siteUrl, feedUrl },
  })
}

/** Details for one sitemap, or the children of a sitemap index (`GetFeedDetails`). */
export async function getFeedDetails(credential: BingCredential, siteUrl: string, feedUrl: string): Promise<BingFeed[]> {
  validateUrl(feedUrl)
  return siteList<BingFeed>(credential, 'GetFeedDetails', siteUrl, { feedUrl })
}

/** URL submissions left today and this month (`GetUrlSubmissionQuota`). */
export async function getUrlSubmissionQuota(credential: BingCredential, siteUrl: string): Promise<BingSubmissionQuota> {
  return siteObject<BingSubmissionQuota>(credential, 'GetUrlSubmissionQuota', siteUrl)
}

/** Content submissions left today and this month (`GetContentSubmissionQuota`). */
export async function getContentSubmissionQuota(credential: BingCredential, siteUrl: string): Promise<BingSubmissionQuota> {
  return siteObject<BingSubmissionQuota>(credential, 'GetContentSubmissionQuota', siteUrl)
}

export async function getCrawlSettings(credential: BingCredential, siteUrl: string): Promise<BingCrawlSettings> {
  return siteObject<BingCrawlSettings>(credential, 'GetCrawlSettings', siteUrl)
}

/** Pages and directories blocked from Bing results (`GetBlockedUrls`). */
export async function getBlockedUrls(credential: BingCredential, siteUrl: string): Promise<BingBlockedUrl[]> {
  return siteList<BingBlockedUrl>(credential, 'GetBlockedUrls', siteUrl)
}

/** URL normalization parameters (`GetQueryParameters`). */
export async function getQueryParameters(credential: BingCredential, siteUrl: string): Promise<BingQueryParameter[]> {
  return siteList<BingQueryParameter>(credential, 'GetQueryParameters', siteUrl)
}

/** Geo-targeting settings (`GetCountryRegionSettings`). */
export async function getCountryRegionSettings(credential: BingCredential, siteUrl: string): Promise<BingCountryRegionSettings[]> {
  return siteList<BingCountryRegionSettings>(credential, 'GetCountryRegionSettings', siteUrl)
}

/** Blocked sitelinks (`GetDeepLinkBlocks`). Bing documents no element contract, so rows stay as returned. */
export async function getDeepLinkBlocks(credential: BingCredential, siteUrl: string): Promise<Array<Record<string, unknown>>> {
  return siteList<Record<string, unknown>>(credential, 'GetDeepLinkBlocks', siteUrl)
}

/** Pages whose result preview is blocked (`GetActivePagePreviewBlocks`). Rows stay as returned. */
export async function getActivePagePreviewBlocks(credential: BingCredential, siteUrl: string): Promise<Array<Record<string, unknown>>> {
  return siteList<Record<string, unknown>>(credential, 'GetActivePagePreviewBlocks', siteUrl)
}

/** Pages registered as linking to the site (`GetConnectedPages`). Needs an owner-level key. */
export async function getConnectedPages(credential: BingCredential, siteUrl: string): Promise<Array<Record<string, unknown>>> {
  return siteList<Record<string, unknown>>(credential, 'GetConnectedPages', siteUrl)
}

/** Users with access to the site (`GetSiteRoles`). Needs an owner-level key. */
export async function getSiteRoles(credential: BingCredential, siteUrl: string, includeAllSubdomains = false): Promise<BingSiteRole[]> {
  return siteList<BingSiteRole>(credential, 'GetSiteRoles', siteUrl, { includeAllSubdomains })
}

/** Fetch as Bingbot history (`GetFetchedUrls`). */
export async function getFetchedUrls(credential: BingCredential, siteUrl: string): Promise<BingFetchedUrl[]> {
  return siteList<BingFetchedUrl>(credential, 'GetFetchedUrls', siteUrl)
}

/** What Bingbot received for one fetched URL (`GetFetchedUrlDetails`). */
export async function getFetchedUrlDetails(credential: BingCredential, siteUrl: string, url: string): Promise<BingFetchedUrlDetails> {
  validateUrl(url)
  return siteObject<BingFetchedUrlDetails>(credential, 'GetFetchedUrlDetails', siteUrl, { url })
}

/** Pages on the site with inbound links (`GetLinkCounts`), one 0-indexed page of results. */
export async function getLinkCounts(credential: BingCredential, siteUrl: string, page = 0): Promise<BingLinkCounts> {
  validatePage(page)
  const data = await siteObject<BingLinkCounts | undefined>(credential, 'GetLinkCounts', siteUrl, { page })
  return { Links: data?.Links ?? [], TotalPages: data?.TotalPages ?? 0 }
}

/** Inbound links to one page (`GetUrlLinks`), one 0-indexed page of results. */
export async function getUrlLinks(credential: BingCredential, siteUrl: string, link: string, page = 0): Promise<BingLinkDetails> {
  validateUrl(link)
  validatePage(page)
  const data = await siteObject<BingLinkDetails | undefined>(credential, 'GetUrlLinks', siteUrl, { link, page })
  return { Details: data?.Details ?? [], TotalPages: data?.TotalPages ?? 0 }
}

export interface BingKeywordMarket {
  /** Two-letter market country, lowercase as Bing takes it (`us`). */
  country: string
  /** Market language tag (`en-US`). */
  language: string
}

function validateMarket(market: BingKeywordMarket): void {
  validateText(market.country, 'country')
  validateText(market.language, 'language')
}

function validateDay(day: string, label: string): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    throw new BingApiError(`${label} must be a YYYY-MM-DD date`, 400)
  }
}

/** Bing search volume for one keyword over a date range (`GetKeyword`). Not tied to a site. */
export async function getKeyword(credential: BingCredential, keyword: string, market: BingKeywordMarket, startDate: string, endDate: string): Promise<BingKeyword | null> {
  validateCredential(credential)
  validateText(keyword, 'keyword')
  validateMarket(market)
  validateDay(startDate, 'startDate')
  validateDay(endDate, 'endDate')
  const data = await bingFetch<BingKeyword | undefined>(credential, `GetKeyword?${query({ q: keyword, country: market.country, language: market.language, startDate, endDate })}`)
  return data ?? null
}

/** Weekly Bing search volume history for one keyword (`GetKeywordStats`). Not tied to a site. */
export async function getKeywordHistory(credential: BingCredential, keyword: string, market: BingKeywordMarket): Promise<BingKeywordHistory[]> {
  validateCredential(credential)
  validateText(keyword, 'keyword')
  validateMarket(market)
  const data = await bingFetch<BingKeywordHistory[]>(credential, `GetKeywordStats?${query({ q: keyword, country: market.country, language: market.language })}`)
  return data ?? []
}

/** Related keywords with their Bing search volume (`GetRelatedKeywords`). Not tied to a site. */
export async function getRelatedKeywords(credential: BingCredential, keyword: string, market: BingKeywordMarket, startDate: string, endDate: string): Promise<BingKeyword[]> {
  validateCredential(credential)
  validateText(keyword, 'keyword')
  validateMarket(market)
  validateDay(startDate, 'startDate')
  validateDay(endDate, 'endDate')
  const data = await bingFetch<BingKeyword[]>(credential, `GetRelatedKeywords?${query({ q: keyword, country: market.country, language: market.language, startDate, endDate })}`)
  return data ?? []
}

/**
 * Convert a WCF JSON date (`/Date(ms)/`, `/Date(ms-0700)/`) to ISO 8601.
 * Null for a missing value and for Bing's "never" sentinel (any value <= 0).
 */
export function parseBingDate(value: string | null | undefined): string | null {
  if (!value) return null
  const match = /\/Date\((-?\d+)(?:[-+]\d+)?\)\//.exec(value)
  if (!match) return null
  const ms = Number.parseInt(match[1]!, 10)
  if (!Number.isFinite(ms) || ms <= 0) return null
  return new Date(ms).toISOString()
}

/**
 * The calendar day of a Bing stats row. Bing stamps daily and weekly rows at
 * UTC midnight (some contracts at Pacific midnight, still the same UTC day),
 * so the UTC date of the instant is the day Bing meant.
 */
export function bingDateToDay(value: string | null | undefined): string | null {
  const iso = parseBingDate(value)
  return iso ? iso.slice(0, 10) : null
}


/**
 * The Bing keyword-research market for a project's stored country and
 * language: Bing takes a lowercase country (`us`) and a full language tag
 * (`en-US`). A language that is already a tag is kept as is.
 */
export function bingKeywordMarket(country: string, language: string): BingKeywordMarket {
  const cc = (country || 'US').trim()
  const lang = (language || 'en').trim()
  return {
    country: cc.toLowerCase(),
    language: lang.includes('-') ? lang : `${lang.toLowerCase()}-${cc.toUpperCase()}`,
  }
}

/**
 * Bing sends `-1` (and sometimes `0`) for "no position". A real position is
 * a positive number; everything else reads as no value.
 */
export function bingPositionOrNull(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

/**
 * Whether a crawl issue keeps a URL out of Bing results. `IssueType` is a
 * space-separated list of flag names; anything other than None / SeoIssues /
 * SeoConcerns blocks serving, and a missing value is treated as blocking.
 */
export function isBlockingCrawlIssue(issueType: string | null | undefined): boolean {
  if (!issueType) return true
  const trimmed = issueType.trim()
  if (!trimmed) return true
  return trimmed.split(/\s+/).some((flag) => !/^(?:None|Seo(?:Issues|Concerns))$/i.test(flag))
}

