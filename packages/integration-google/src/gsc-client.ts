import { GSC_API_BASE, URL_INSPECTION_API, GSC_MAX_ROWS_PER_REQUEST, INDEXING_API, INDEXING_API_BASE, SEARCH_CONSOLE_API, GOOGLE_REQUEST_TIMEOUT_MS, GSC_MAX_PAGES } from './constants.js'
import {
  describeFetchError, gscPlatformPropertyIdSchema, GscReportDimensions, GscReportScopes, gscReportValidationError,
  inclusiveDayCount, isRetryableHttpError, retryAfterDelayMs, withRetry,
  type GscReportBreakdown, type GscReportParams,
} from '@canonry/canonry-contracts'
import type {
  GscReportBreakdownRow,
  GscReportResponse,
  GscSite,
  GscSitemap,
  GscSearchAnalyticsRequest,
  GscSearchAnalyticsRow,
  GscSearchAnalyticsResponse,
  GscUrlInspectionResult,
  IndexingApiResponse,
} from './types.js'
import { GoogleApiError } from './types.js'

function validateAccessToken(accessToken: string): void {
  if (!accessToken || typeof accessToken !== 'string' || accessToken.trim().length === 0) {
    throw new GoogleApiError('Access token is required and must be a non-empty string', 400)
  }
}

function validateSiteUrl(siteUrl: string): void {
  if (!siteUrl || typeof siteUrl !== 'string' || siteUrl.trim().length === 0) {
    throw new GoogleApiError('Site URL is required and must be a non-empty string', 400)
  }
  // Accept three formats GSC's API uses for the {siteUrl} path segment:
  //   - sc-domain:example.com   (domain property)
  //   - https://example.com/    (URL-prefix property)
  //   - 364127269               (numeric property ID returned by some GSC accounts)
  if (/^\d+$/.test(siteUrl)) {
    return
  }
  if (siteUrl.startsWith('sc-domain:')) {
    const domain = siteUrl.slice('sc-domain:'.length)
    if (!domain) {
      throw new GoogleApiError('Site URL sc-domain must include a domain', 400)
    }
    // Domain validation: simple check for at least one dot
    if (!domain.includes('.')) {
      throw new GoogleApiError('Site URL sc-domain must be a valid domain', 400)
    }
  } else {
    try {
      const url = new URL(siteUrl)
      if (!url.protocol.startsWith('http')) {
        throw new GoogleApiError('Site URL must be an HTTP or HTTPS URL', 400)
      }
    } catch {
      throw new GoogleApiError('Site URL must be a valid URL', 400)
    }
  }
}

function validateUrl(urlParam: string): void {
  if (!urlParam || typeof urlParam !== 'string' || urlParam.trim().length === 0) {
    throw new GoogleApiError('URL is required and must be a non-empty string', 400)
  }
  try {
    const url = new URL(urlParam)
    if (!url.protocol.startsWith('http')) {
      throw new GoogleApiError('URL must be an HTTP or HTTPS URL', 400)
    }
  } catch {
    throw new GoogleApiError('URL must be a valid URL', 400)
  }
}

function validateDate(date: string, label: string): void {
  if (!date || typeof date !== 'string' || date.trim().length === 0) {
    throw new GoogleApiError(`${label} is required and must be a non-empty string`, 400)
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new GoogleApiError(`${label} must be in YYYY-MM-DD format, got "${date}"`, 400)
  }
  const parsed = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsed.getTime())) {
    throw new GoogleApiError(`${label} is not a valid date, got "${date}"`, 400)
  }
}

function gscClientLog(level: 'info' | 'error', action: string, ctx?: Record<string, unknown>): void {
  const entry: Record<string, unknown> = {
    ts: new Date().toISOString(),
    level,
    module: 'GscClient',
    action,
    ...ctx,
  }
  // Sanitize potential secrets
  if (entry.accessToken) entry.accessToken = '***'
  if (typeof entry.siteUrl === 'string') {
    // Basic sanitization if siteUrl happens to contain query params with tokens (unlikely for GSC but good practice)
    try {
      const url = new URL(entry.siteUrl)
      if (url.search) {
        url.searchParams.forEach((_, key) => {
          if (key.toLowerCase().includes('token') || key.toLowerCase().includes('key') || key.toLowerCase().includes('auth')) {
            url.searchParams.set(key, '***')
          }
        })
        entry.siteUrl = url.toString()
      }
    } catch {
      // ignore
    }
  }

  const stream = level === 'error' ? process.stderr : process.stdout
  stream.write(JSON.stringify(entry) + '\n')
}

function escapeRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

async function gscFetchResponse(accessToken: string, url: string, opts?: { method?: string; body?: unknown }): Promise<Response> {
  const method = opts?.method ?? 'GET'
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
  }

  let res: Response
  try {
    res = await fetch(url, {
      method,
      headers,
      body: opts?.body != null ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new Error(describeFetchError(error, url), { cause: error })
  }

  if (res.status === 401) {
    gscClientLog('error', 'http.auth-expired', { url, method, httpStatus: 401 })
    throw new GoogleApiError('Access token expired or revoked', 401)
  }

  if (res.status === 429) {
    gscClientLog('error', 'http.rate-limited', { url, method, httpStatus: 429 })
    throw new GoogleApiError('Google API rate limit exceeded', 429, res.headers.get('retry-after'))
  }

  if (!res.ok) {
    const body = await res.text()
    gscClientLog('error', 'http.error', { url, method, httpStatus: res.status })
    // Truncate large error bodies to avoid carrying huge payloads in thrown errors
    const detail = body.length <= 500 ? body : `${body.slice(0, 500)}... [truncated]`
    let sanitizedDetail = detail
    if (accessToken) {
      sanitizedDetail = sanitizedDetail.replace(new RegExp(escapeRegExp(accessToken), 'g'), '***')
    }
    const api = url.startsWith(INDEXING_API_BASE) ? INDEXING_API : SEARCH_CONSOLE_API
    throw new GoogleApiError(`GSC API error (${res.status}): ${sanitizedDetail}`, res.status, res.headers.get('retry-after'), api)
  }

  return res
}

async function gscFetchJson<T>(accessToken: string, url: string, opts?: { method?: string; body?: unknown }): Promise<T> {
  const res = await gscFetchResponse(accessToken, url, opts)
  const text = await res.text()
  if (!text) {
    throw new GoogleApiError('GSC API returned an empty response where JSON was expected', res.status)
  }
  try {
    return JSON.parse(text) as T
  } catch {
    throw new GoogleApiError('GSC API returned invalid JSON', res.status)
  }
}

export async function listSites(accessToken: string): Promise<GscSite[]> {
  validateAccessToken(accessToken)
  const data = await gscFetchJson<{ siteEntry?: GscSite[] }>(
    accessToken,
    `${GSC_API_BASE}/sites`,
  )
  return data.siteEntry ?? []
}

export async function listSitemaps(accessToken: string, siteUrl: string, sitemapIndex?: string): Promise<GscSitemap[]> {
  validateAccessToken(accessToken)
  validateSiteUrl(siteUrl)
  if (sitemapIndex != null) validateUrl(sitemapIndex)
  const encodedSiteUrl = encodeURIComponent(siteUrl)
  const sitemapIndexQuery = sitemapIndex == null ? '' : `?sitemapIndex=${encodeURIComponent(sitemapIndex)}`
  const data = await gscFetchJson<{ sitemap?: GscSitemap[] }>(
    accessToken,
    `${GSC_API_BASE}/sites/${encodedSiteUrl}/sitemaps${sitemapIndexQuery}`,
  )
  return data.sitemap ?? []
}

/** Submit (or ask Google to refetch) a sitemap. A successful response only
 * confirms Google accepted the request; it does not imply indexing. */
export async function submitSitemap(accessToken: string, siteUrl: string, sitemapUrl: string): Promise<void> {
  validateAccessToken(accessToken)
  validateSiteUrl(siteUrl)
  validateUrl(sitemapUrl)
  await gscFetchResponse(
    accessToken,
    `${GSC_API_BASE}/sites/${encodeURIComponent(siteUrl)}/sitemaps/${encodeURIComponent(sitemapUrl)}`,
    { method: 'PUT' },
  )
}

export type FetchGscReportOptions = Required<Omit<GscReportParams, 'siteUrl' | 'view'>>

function reportRowLimit(dimension: FetchGscReportOptions['dimension'], limit: number): number {
  return dimension === GscReportDimensions.total ? 1 : limit
}

/** Position is absent for generative AI. A position would indicate an unscoped result. */
function matchesReportScope(
  scope: FetchGscReportOptions['scope'],
  finitePosition: boolean | undefined,
): boolean {
  return finitePosition === undefined || (scope !== GscReportScopes.generativeAi && finitePosition)
}

function isReportPage(
  data: unknown, scope: FetchGscReportOptions['scope'], keyCount: number, rowLimit: number,
): data is GscReportResponse {
  if (!data || typeof data !== 'object' || Array.isArray(data) || 'error' in data) return false
  if ('responseAggregationType' in data && typeof data.responseAggregationType !== 'string') return false
  // Google omits rows when a property has no impressions for the requested scope.
  if (!('rows' in data)) return true
  if (!Array.isArray(data.rows) || data.rows.length > rowLimit) return false
  return data.rows.every((row: unknown) =>
    typeof row === 'object' && row !== null
    && 'clicks' in row && typeof row.clicks === 'number' && Number.isFinite(row.clicks) && row.clicks >= 0
    && 'impressions' in row && typeof row.impressions === 'number' && Number.isFinite(row.impressions) && row.impressions >= 0
    && 'ctr' in row && typeof row.ctr === 'number' && row.ctr >= 0 && row.ctr <= 1
    && matchesReportScope(scope, 'position' in row ? Number.isFinite(row.position) : undefined)
    // Totals come without keys.
    && ('keys' in row
      ? Array.isArray(row.keys) && row.keys.length === keyCount && row.keys.every(key => typeof key === 'string')
      : keyCount === 0),
  )
}

/** One checked page of finalized results. A malformed answer throws, so it can never read as an empty report. */
async function queryGscReport(
  accessToken: string,
  siteUrl: string,
  { startDate, endDate, type, scope, dimension, limit, offset }: FetchGscReportOptions,
  byDay = false,
): Promise<GscReportResponse> {
  const dimensions = [
    ...(byDay ? [GscReportDimensions.date] : []),
    ...(dimension === GscReportDimensions.total ? [] : [dimension]),
  ]
  const data = await withRetry(() => gscFetchJson<unknown>(
    accessToken,
    `${GSC_API_BASE}/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`,
    { method: 'POST', body: { startDate, endDate, type, scope, dimensions, rowLimit: limit, startRow: offset } },
  ), {
    isRetryable: isRetryableHttpError,
    computeDelayMs: (_attempt, err, defaultMs) => retryAfterDelayMs(err) ?? defaultMs,
  })
  if (!isReportPage(data, scope, dimensions.length, reportRowLimit(dimension, limit))) {
    throw new GoogleApiError('Invalid Search Analytics report from Google', 502)
  }
  return data
}

type GscReportSelection = Pick<FetchGscReportOptions, 'startDate' | 'endDate' | 'type' | 'scope'>

function validateReport(
  accessToken: string, siteUrl: string, opts: GscReportSelection & Pick<FetchGscReportOptions, 'dimension'>,
): void {
  validateAccessToken(accessToken)
  if (!gscPlatformPropertyIdSchema.safeParse(siteUrl).success) validateSiteUrl(siteUrl)
  validateDate(opts.startDate, 'startDate')
  validateDate(opts.endDate, 'endDate')
  const invalid = gscReportValidationError(opts)
  if (invalid) throw new GoogleApiError(invalid, 400)
}

function isReportDate(date: string | undefined, { startDate, endDate }: GscReportSelection): boolean {
  return date !== undefined && date >= startDate && date <= endDate && inclusiveDayCount(date, date) !== null
}

/** One page of finalized results, separate from the website sync's query and position requirements. */
export async function fetchGscReport(
  accessToken: string,
  siteUrl: string,
  opts: FetchGscReportOptions,
): Promise<GscReportResponse> {
  validateReport(accessToken, siteUrl, opts)
  const data = await queryGscReport(accessToken, siteUrl, opts)
  if (opts.dimension === GscReportDimensions.date) {
    const dates = (data.rows ?? []).map(row => row.keys?.[0])
    if (!dates.every(date => isReportDate(date, opts)) || new Set(dates).size < dates.length) {
      throw new GoogleApiError('Invalid daily Search Analytics data from Google', 502)
    }
  }
  return data
}

export interface FetchGscReportBreakdownOptions extends GscReportSelection {
  dimension: GscReportBreakdown
  /** Runs before each page's request. A sync passes its run check: throwing stops paging. */
  beforeRequest?: () => void
}

/** The pages, countries or devices of every day in a report, all of them, for a sync to store. */
export async function fetchGscReportBreakdown(
  accessToken: string,
  siteUrl: string,
  opts: FetchGscReportBreakdownOptions,
): Promise<GscReportBreakdownRow[]> {
  validateReport(accessToken, siteUrl, opts)
  const all: GscReportBreakdownRow[] = []
  for (;;) {
    opts.beforeRequest?.()
    const offset = all.length
    const { rows = [] } = await queryGscReport(accessToken, siteUrl, { ...opts, limit: searchAnalyticsRowLimit(offset), offset }, true)
    const done = isLastSearchAnalyticsPage(siteUrl, offset, rows.length)
    for (const { keys, clicks, impressions, position } of rows) {
      const [date, value] = keys!
      if (!isReportDate(date, opts)) throw new GoogleApiError('Invalid daily Search Analytics data from Google', 502)
      all.push({ date: date!, value: value!, clicks, impressions, position: position ?? null })
    }
    if (done) return all
  }
}

export interface FetchSearchAnalyticsOptions {
  startDate: string
  endDate: string
  dimensions?: string[]
  query?: string
  page?: string
  /** Runs before each page's request. A sync passes its run check: throwing stops paging. */
  beforeRequest?: () => void
}

// A full last page cannot tell us whether a sync is complete. Probe one
// more row at the boundary before letting the sync replace stored rows.
function searchAnalyticsPage(offset: number, received: number): 'done' | 'more' | 'overflow' {
  if (offset + received > GSC_MAX_ROWS_PER_REQUEST * GSC_MAX_PAGES) return 'overflow'
  return received < GSC_MAX_ROWS_PER_REQUEST ? 'done' : 'more'
}

function searchAnalyticsRowLimit(startRow: number): number {
  return startRow >= GSC_MAX_ROWS_PER_REQUEST * GSC_MAX_PAGES ? 1 : GSC_MAX_ROWS_PER_REQUEST
}

/** Whether a sync has every row of a report now. Throws when Google has more than a sync reads. */
function isLastSearchAnalyticsPage(siteUrl: string, startRow: number, received: number): boolean {
  const action = searchAnalyticsPage(startRow, received)
  if (action === 'overflow') {
    const maxRows = GSC_MAX_ROWS_PER_REQUEST * GSC_MAX_PAGES
    gscClientLog('error', 'pagination.safety-limit', { siteUrl, startRow, maxRows })
    throw new GoogleApiError(`Search Console returned more than ${maxRows} rows. Sync a shorter date range.`, 502)
  }
  return action === 'done'
}

export async function fetchSearchAnalytics(
  accessToken: string,
  siteUrl: string,
  opts: FetchSearchAnalyticsOptions,
): Promise<GscSearchAnalyticsRow[]> {
  validateAccessToken(accessToken)
  validateSiteUrl(siteUrl)
  validateDate(opts.startDate, 'startDate')
  validateDate(opts.endDate, 'endDate')
  const allRows: GscSearchAnalyticsRow[] = []
  let startRow = 0
  const dimensions = opts.dimensions ?? ['query', 'page', 'country', 'device', 'date']

  for (;;) {
    opts.beforeRequest?.()
    const requestBody: GscSearchAnalyticsRequest = {
      startDate: opts.startDate,
      endDate: opts.endDate,
      dimensions,
      rowLimit: searchAnalyticsRowLimit(startRow),
      startRow,
    }

    if (opts.query || opts.page) {
      const filters: GscSearchAnalyticsRequest['dimensionFilterGroups'] = []
      const filterList: Array<{ dimension: string; operator: string; expression: string }> = []
      if (opts.query) filterList.push({ dimension: 'query', operator: 'contains', expression: opts.query })
      if (opts.page) filterList.push({ dimension: 'page', operator: 'contains', expression: opts.page })
      filters.push({ filters: filterList })
      requestBody.dimensionFilterGroups = filters
    }

    const encodedSiteUrl = encodeURIComponent(siteUrl)
    const data = await gscFetchJson<GscSearchAnalyticsResponse>(
      accessToken,
      `${GSC_API_BASE}/sites/${encodedSiteUrl}/searchAnalytics/query`,
      { method: 'POST', body: requestBody },
    )

    const rows = data.rows ?? []
    const done = isLastSearchAnalyticsPage(siteUrl, startRow, rows.length)
    allRows.push(...rows)
    if (done) break
    startRow += rows.length
  }

  return allRows
}

export async function publishUrlNotification(
  accessToken: string,
  url: string,
  type: 'URL_UPDATED' | 'URL_DELETED' = 'URL_UPDATED',
): Promise<IndexingApiResponse> {
  validateAccessToken(accessToken)
  validateUrl(url)
  return gscFetchJson<IndexingApiResponse>(
    accessToken,
    `${INDEXING_API_BASE}/urlNotifications:publish`,
    {
      method: 'POST',
      body: { url, type },
    },
  )
}

export async function inspectUrl(
  accessToken: string,
  inspectionUrl: string,
  siteUrl: string,
): Promise<GscUrlInspectionResult> {
  validateAccessToken(accessToken)
  validateUrl(inspectionUrl)
  validateSiteUrl(siteUrl)
  return gscFetchJson<GscUrlInspectionResult>(
    accessToken,
    URL_INSPECTION_API,
    {
      method: 'POST',
      body: {
        inspectionUrl,
        siteUrl,
      },
    },
  )
}
