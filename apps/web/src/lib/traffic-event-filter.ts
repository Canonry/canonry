import { TrafficEventKinds, VerificationStatuses, WEB_BOT_AUTH_MANIFEST_PREFIX, type TrafficEventEntry, type VerificationStatus } from '@canonry/canonry-contracts'

export type EventGranularity = 'hour' | 'day'

/**
 * Status-class filter values. `'all'` is the no-op default. The numbered
 * values match an HTTP status's hundreds digit so the filter check is a
 * cheap `Math.floor(status / 100)` comparison instead of a range lookup.
 */
export type StatusClassFilter = 'all' | '2xx' | '3xx' | '4xx' | '5xx'

export const STATUS_CLASS_OPTIONS: ReadonlyArray<{ value: StatusClassFilter; label: string }> = [
  { value: 'all', label: 'All status' },
  { value: '2xx', label: '2xx success' },
  { value: '3xx', label: '3xx redirect' },
  { value: '4xx', label: '4xx client error' },
  { value: '5xx', label: '5xx server error' },
]

/**
 * Verification-class filter for crawler / AI-user-fetch claims. `'all'` is the
 * no-op default. The three concrete values mirror `VerificationStatuses` —
 * `verified` (published IP match or valid Web Bot Auth signature), `claimed_unverified`
 * (UA-only match), and `unknown_ai_like` (behavioral heuristic, reserved). Picking
 * a concrete value excludes `ai-referral` events, which have no verification
 * concept (they're session referrers, not bot fetches).
 */
export type VerificationFilter = 'all' | VerificationStatus

export const VERIFICATION_OPTIONS: ReadonlyArray<{ value: VerificationFilter; label: string }> = [
  { value: 'all', label: 'All claims' },
  { value: VerificationStatuses.verified, label: 'Verified' },
  { value: VerificationStatuses.claimed_unverified, label: 'Claimed unverified' },
  { value: VerificationStatuses.unknown_ai_like, label: 'Unknown AI-like' },
]

export interface TrafficEventFilters {
  selectedBucket?: string | null
  identity?: string
  operator?: string
  pathQuery?: string
  /** Free-text search over page path, identity (who), operator, kind (what), and result. */
  query?: string
  statusClass?: StatusClassFilter
  verification?: VerificationFilter
}

/** Human-readable action label for a traffic event row (`What` column). */
export function eventKindLabel(kind: TrafficEventEntry['kind']): string {
  switch (kind) {
    case TrafficEventKinds.crawler:
      return 'Crawler read'
    case TrafficEventKinds['ai-user-fetch']:
      return 'Opened for an answer'
    case TrafficEventKinds['ai-referral']:
      return 'Arrival'
    case TrafficEventKinds['social-referral']:
      return 'Social arrival'
  }
}

/** Plain-language HTTP result label for a traffic event row (`Result` column). */
export function trafficResultLabel(status: number): { label: string; quiet: boolean } {
  if (status === 0) return { label: 'Not recorded', quiet: true }
  if (status === 304 || Math.floor(status / 100) === 2) return { label: 'Loaded', quiet: true }
  if (status === 301 || status === 302 || status === 303 || status === 307 || status === 308) {
    return { label: 'Redirected', quiet: false }
  }
  if (status === 404 || status === 410) return { label: 'Missing page', quiet: false }
  if (status === 401 || status === 403 || status === 429) return { label: 'Blocked', quiet: false }
  if (Math.floor(status / 100) === 5) return { label: 'Server error', quiet: false }
  return { label: `HTTP ${status}`, quiet: false }
}

const STATUS_WORDS: Readonly<Record<number, string>> = {
  0: 'Not recorded', 200: 'OK', 206: 'Part of a file', 301: 'Moved', 302: 'Moved for now', 304: 'Not changed', 307: 'Moved for now', 308: 'Moved',
  400: 'Bad request', 401: 'Needs a login', 403: 'Blocked', 404: 'Not found', 405: 'Not allowed', 410: 'Removed', 429: 'Too many requests',
  500: 'Server error', 502: 'Bad gateway', 503: 'Unavailable', 504: 'Too slow',
}

/** The code the server answered with, and what it means: "404 Not found". */
export function statusCodeLabel(status: number): string {
  const words = STATUS_WORDS[status] ?? (Math.floor(status / 100) === 5 ? 'Server error' : undefined)
  if (status === 0) return STATUS_WORDS[0]!
  return words ? `${status} ${words}` : String(status)
}

/** Whether the bot's own signature (Web Bot Auth) proved any request in the row. */
export function isSigned(event: TrafficEventEntry): boolean {
  return 'verificationManifests' in event
    && Boolean(event.verificationManifests?.some(({ manifestId }) => manifestId.startsWith(WEB_BOT_AUTH_MANIFEST_PREFIX)))
}

/** Whether a bot is who it says: it signed the request, its address is on its company's list, or only its name says so. */
export function verificationLabel(event: TrafficEventEntry): string {
  const verification = verificationOf(event)
  if (!verification) return ''
  if (verification !== VerificationStatuses.verified) return 'Not proven'
  return isSigned(event) ? 'Yes, signed' : 'Yes'
}

/**
 * `'5xx'` → `5`. Returns null when the filter is `'all'` so callers can
 * skip the check entirely.
 */
function statusClassDigit(filter: StatusClassFilter): number | null {
  if (filter === 'all') return null
  return Number.parseInt(filter[0]!, 10)
}

export function identityOf(event: TrafficEventEntry): string {
  switch (event.kind) {
    case TrafficEventKinds.crawler:
    case TrafficEventKinds['ai-user-fetch']:
      return event.botId
    case TrafficEventKinds['ai-referral']:
      return event.product
    case TrafficEventKinds['social-referral']:
      return event.platform
  }
}

export function pathOf(event: TrafficEventEntry): string {
  switch (event.kind) {
    case TrafficEventKinds.crawler:
    case TrafficEventKinds['ai-user-fetch']:
      return event.pathNormalized
    case TrafficEventKinds['ai-referral']:
    case TrafficEventKinds['social-referral']:
      return event.landingPathNormalized
  }
}

/**
 * Returns the event's verification status, or `null` for ai-referral events
 * (which lack the concept). A `null` return means "not subject to the
 * verification filter" — picking a concrete verification class will exclude
 * these events.
 */
export function verificationOf(event: TrafficEventEntry): string | null {
  switch (event.kind) {
    case TrafficEventKinds.crawler:
    case TrafficEventKinds['ai-user-fetch']:
      return event.verificationStatus
    case TrafficEventKinds['ai-referral']:
    case TrafficEventKinds['social-referral']:
      return null
  }
}

export function bucketKeyFor(tsHour: string, granularity: EventGranularity): string {
  if (granularity === 'hour') return tsHour
  // The server buckets days by UTC date (`substr(ts_hour, 1, 10)`). A local
  // date put an evening row under the next or previous day's bar.
  return tsHour.slice(0, 10)
}

/**
 * The exact span of one chart bucket, as the `since`/`until` of the events
 * route (both inclusive, compared against each row's hour). An hour bucket is
 * its own hour; a day bucket is that UTC day. Fetching a clicked bar's rows by
 * its span finds them however many newer rows the window holds.
 */
export function bucketTimeRange(bucket: string, granularity: EventGranularity): { since: string; until: string } {
  if (granularity === 'hour') return { since: bucket, until: bucket }
  return { since: `${bucket}T00:00:00.000Z`, until: `${bucket}T23:59:59.999Z` }
}

export function filterTrafficEvents(
  events: readonly TrafficEventEntry[],
  filters: TrafficEventFilters,
  granularity: EventGranularity,
): TrafficEventEntry[] {
  const pathNeedle = (filters.pathQuery ?? '').trim().toLowerCase()
  const queryTokens = (filters.query ?? '').trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  const statusDigit = statusClassDigit(filters.statusClass ?? 'all')
  const verification = filters.verification ?? 'all'
  return events.filter((event) => {
    if (filters.selectedBucket && bucketKeyFor(event.tsHour, granularity) !== filters.selectedBucket) return false
    if (filters.identity && identityOf(event) !== filters.identity) return false
    if (filters.operator && event.operator !== filters.operator) return false
    const path = pathOf(event)
    if (pathNeedle && !path.toLowerCase().includes(pathNeedle)) return false
    if (queryTokens.length > 0) {
      const displayPath = path === '(not set)' ? 'Page not recorded' : path
      const haystack = `${path} ${displayPath} ${identityOf(event)} ${event.operator} ${eventKindLabel(event.kind)} ${trafficResultLabel(event.status).label}`.toLocaleLowerCase()
      if (!queryTokens.every((token) => haystack.includes(token))) return false
    }
    if (statusDigit !== null && Math.floor(event.status / 100) !== statusDigit) return false
    if (verification !== 'all' && verificationOf(event) !== verification) return false
    return true
  })
}

// Recharts 3.x BarChart onClick passes `MouseHandlerDataParam` (activeTooltipIndex /
// activeLabel), not the v2 shape with `activePayload`. Look up the bucket from chartData
// using the index instead.
//
// The runtime value of `activeTooltipIndex` is always a string (e.g. `"5"`) — recharts
// internals wrap numeric indices via `String()` (see `combineActiveTooltipIndex.js` and
// `selectors.js`) even though the TS type advertises `number | TooltipIndex | undefined`.
// Accept both shapes so the function works against the real recharts output, not just
// the type.
export function bucketForChartClick(
  state: unknown,
  chartData: readonly { bucket: string }[],
): string | null {
  if (!state || typeof state !== 'object') return null
  const raw = (state as { activeTooltipIndex?: unknown }).activeTooltipIndex
  let idx: number
  if (typeof raw === 'number') {
    idx = raw
  } else if (typeof raw === 'string' && raw !== '') {
    idx = Number(raw)
  } else {
    return null
  }
  if (!Number.isInteger(idx)) return null
  if (idx < 0 || idx >= chartData.length) return null
  return chartData[idx]?.bucket ?? null
}
