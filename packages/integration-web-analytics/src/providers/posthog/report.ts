import { asRecord, isCalendarDate, normalizeHostname, validationError, WebAnalyticsSignals, WEB_ANALYTICS_UNKNOWN_LANDING_PAGE } from '@canonry/canonry-contracts'
import { WebAnalyticsAdapterError } from '../../core/report.js'
import type { WebAnalyticsDateRange, WebAnalyticsReport, WebAnalyticsReportRow } from '../../core/types.js'

export const REPORT_LIMIT = 10_000
const COLUMNS = ['day', 'signal', 'source', 'host', 'pathname', 'sessions']

/**
 * Fixed rolling report. Avoid creating project variables or sending arbitrary
 * SQL to /query. Pad both ends for the project timezone and cache rollover.
 * All non-candidate traffic shares one anonymous bucket per day. The shared
 * matcher makes the final decision on candidates, including lookalikes.
 */
export function sessionQuery(fragments: readonly string[], host?: string, omitPages = false): string {
  if (host !== undefined && normalizeHostname(host) !== host) {
    throw validationError('Use an exact lowercase entry hostname without a scheme or path.', { field: 'host' })
  }
  const tokens = fragments.map(value => {
    if (!/^[a-z0-9.-]+$/.test(value)) throw new WebAnalyticsAdapterError('PostHog', 'invalid source fragment')
    return `'${value}'`
  }).join(', ')
  // path() can mistake a slash in a query or fragment for a homepage path.
  // Strip the fragment first (it can itself contain '?'). Check for literal
  // backslashes via unhex so JS, HogQL and ClickHouse agree on the character.
  return `SELECT
  session_day AS day,
  if(candidate, entry_signal, 'other') AS signal,
  if(candidate, entry_source, '') AS source,
  ${omitPages ? "''" : "if(candidate AND entry_path != '', entry_host, '')"} AS host,
  ${omitPages ? "''" : "if(candidate, entry_path, '')"} AS pathname,
  count() AS sessions
FROM (
  SELECT session_day, entry_signal, entry_source, entry_host,
    if(raw_path = '' AND entry_host != '', '/',
      if(NOT startsWith(raw_path, '/') OR position(raw_path, unhex('5C')) > 0
        OR match(raw_path, '([?#@]|%40|[0-9]{6,}|[0-9a-fA-F-]{24,})'), '', raw_path)) AS entry_path,
    multiSearchAnyCaseInsensitive(entry_source, [${tokens}]) AS candidate
  FROM (
    SELECT
      toString(toDate(started_at)) AS session_day,
      lower(domain(entry_url)) AS entry_host,
      path(entry_url) AS raw_path,
      if(no_referrer, 'utm', 'referrer') AS entry_signal,
      if(no_referrer, if(match(campaign, '^[a-zA-Z0-9_.-]{1,100}$'), campaign, ''),
        if(match(referring_host, '^[a-z0-9_.-]{1,255}(:[0-9]{1,5})?$'), referring_host, '')) AS entry_source
    FROM (
      SELECT
        $start_timestamp AS started_at,
        cutQueryString(cutFragment(coalesce($entry_current_url, ''))) AS entry_url,
        lower(trim(coalesce($entry_referring_domain, ''))) AS referring_host,
        trim(coalesce($entry_utm_source, '')) AS campaign,
        lower(trim(coalesce($entry_referring_domain, ''))) IN ('', '$direct', 'direct', '(direct)') AS no_referrer
      FROM sessions
      WHERE $pageview_count > 0
        AND $start_timestamp >= subtractDays(today(), 31)
        AND $start_timestamp < today() + INTERVAL 2 DAY
    )
  )${host ? `\n  WHERE entry_host = '${host}'` : ''}
)
GROUP BY day, signal, source, host, pathname
ORDER BY day, signal, source, host, pathname`
}

function invalid(reason: string): never {
  throw new WebAnalyticsAdapterError('PostHog', reason)
}

/** Fail the whole fetch on a partial result. A missing group changes the denominator too. */
export function parseSessionReport(input: unknown, name: string, range?: WebAnalyticsDateRange, omitPages = false): WebAnalyticsReport {
  const result = asRecord(input)
  if (result?.error != null) invalid('the Endpoint reported a query error')
  if (!result || result.name !== name || result.endpoint_version !== 1 || !Array.isArray(result.results)
    || !Array.isArray(result.columns) || JSON.stringify(result.columns) !== JSON.stringify(COLUMNS)) {
    invalid('unexpected Endpoint version or report columns')
  }
  if (result.hasMore !== false || result.results.length >= REPORT_LIMIT) {
    invalid('incomplete session breakdown. Check the Endpoint result limit, narrow the entry host or reconnect with landingPages=omit.')
  }
  const rows: WebAnalyticsReportRow[] = []
  const counts = new Map<string, number>()
  const groups = new Set<string>()
  for (const row of result.results) {
    if (!Array.isArray(row) || row.length !== COLUMNS.length) invalid('invalid session group')
    const [date, signal, source, host, path, count] = row as unknown[]
    if (typeof date !== 'string' || !isCalendarDate(date) || typeof count !== 'number' || !Number.isSafeInteger(count) || count < 1
      || typeof host !== 'string' || typeof source !== 'string' || typeof path !== 'string') invalid('invalid session group')
    if (omitPages && (host || path)) invalid('unexpected page detail in a report with landing pages disabled')
    const other = signal === 'other'
    if (other ? (host || source || path) : (
      (signal !== WebAnalyticsSignals.referrer && signal !== WebAnalyticsSignals.utm)
      || !/^[\w.-]{1,255}(?::\d{1,5})?$/.test(source)
      || (path && (!path.startsWith('/') || /[?#\\]/.test(path)))
    )) invalid('invalid referral dimensions')
    const key = JSON.stringify(row.slice(0, -1))
    if (groups.has(key)) invalid('duplicate session group')
    groups.add(key)
    if (range && (date < range.startDate || date > range.endDate)) continue
    const total = (counts.get(date) ?? 0) + count
    if (!Number.isSafeInteger(total)) invalid('session count exceeds the safe integer range')
    counts.set(date, total)
    if (signal === WebAnalyticsSignals.referrer || signal === WebAnalyticsSignals.utm) {
      // IP addresses and non-DNS entry hosts still contribute to site sessions,
      // but cannot be safely assigned to a Property by hostname.
      const entryHost = normalizeHostname(host)
      const landingPage = !path || (!entryHost && path.startsWith('//')) ? WEB_ANALYTICS_UNKNOWN_LANDING_PAGE
        : entryHost ? `https://${entryHost}${path}` : path
      rows.push({ date, signal, source, landingPage, count })
    }
  }
  return { dailyTotals: Array.from(counts, ([date, count]) => ({ date, count })), rows, breakdownCapped: false }
}
