import { isCalendarDate, shiftIsoCalendarDate } from '@canonry/canonry-contracts'
import type { WebAnalyticsConnection, WebAnalyticsDateRange, WebAnalyticsHttpRequest } from '../../core/types.js'

/**
 * Request builders for Amplitude's Dashboard REST API
 * (https://amplitude.com/docs/apis/analytics/dashboard-rest). Pure: no I/O.
 */

/** "Requests go to https://amplitude.com (default) or https://analytics.eu.amplitude.com (EU)." */
export const AMPLITUDE_HOSTS = {
  us: 'https://amplitude.com',
  eu: 'https://analytics.eu.amplitude.com',
} as const

/**
 * Group-by values one Event Segmentation request returns. The docs page says
 * the default is 1,000; Amplitude's OpenAPI document caps it at 1,000. Sent on
 * every grouped request so neither default matters.
 */
export const AMPLITUDE_GROUP_LIMIT = 1_000

/** Amplitude's value for an unset property, usable as a filter value. */
export const AMPLITUDE_NONE = '(none)'

/**
 * The most cost one request may spend: half of Amplitude's limit of 1,000
 * cost for queries running at the same time, so dashboards and other tools
 * using the same key keep the other half.
 */
export const AMPLITUDE_REQUEST_COST_BUDGET = 500

/** "Daily displays up to 365 days of data." */
const AMPLITUDE_MAX_DAYS_PER_REQUEST = 365

/** The Event Segmentation `i` value for daily counts. */
const DAILY_INTERVAL = '1'

export type AmplitudeFilterOperator = 'is' | 'contains'

/** One entry of an event's `filters` list. Values in one filter are ORed. */
export interface AmplitudeFilter {
  subprop_type: 'event'
  subprop_key: string
  subprop_op: AmplitudeFilterOperator
  subprop_value: string[]
}

/** The `e` parameter: one event, its filters (ANDed) and at most two group-bys. */
export interface AmplitudeEventDefinition {
  event_type: string
  filters?: AmplitudeFilter[]
  group_by?: Array<{ type: 'event'; value: string }>
}

export function amplitudeHost(connection: WebAnalyticsConnection): string {
  return connection.settings.region === 'eu' ? AMPLITUDE_HOSTS.eu : AMPLITUDE_HOSTS.us
}

/** "Use the project's API key as the username and its secret key as the password." */
export function amplitudeAuthHeaders(connection: WebAnalyticsConnection): Record<string, string> {
  const token = Buffer.from(`${connection.credentials.apiKey ?? ''}:${connection.credentials.secretKey ?? ''}`, 'utf8').toString('base64')
  return { Authorization: `Basic ${token}` }
}

function compactDate(date: string): string {
  return date.replaceAll('-', '')
}

/** `GET /api/2/events/list`: the project's visible event types. The cheap read that proves a key pair. */
export function amplitudeEventsListRequest(connection: WebAnalyticsConnection): WebAnalyticsHttpRequest {
  return {
    url: `${amplitudeHost(connection)}/api/2/events/list`,
    headers: amplitudeAuthHeaders(connection),
    operation: 'events list',
  }
}

/**
 * `GET /api/2/events/segmentation` for daily event totals (`m=totals`,
 * `i=1`) of one event over an inclusive range. Aggregate only: no user
 * metric, no export.
 */
export function amplitudeSegmentationRequest(
  connection: WebAnalyticsConnection,
  event: AmplitudeEventDefinition,
  range: WebAnalyticsDateRange,
): WebAnalyticsHttpRequest {
  const params = new URLSearchParams({
    e: JSON.stringify(event),
    m: 'totals',
    start: compactDate(range.startDate),
    end: compactDate(range.endDate),
    i: DAILY_INTERVAL,
  })
  if (event.group_by?.length) params.set('limit', String(AMPLITUDE_GROUP_LIMIT))
  return {
    url: `${amplitudeHost(connection)}/api/2/events/segmentation?${params.toString()}`,
    headers: amplitudeAuthHeaders(connection),
    operation: 'event segmentation',
  }
}

/**
 * Amplitude's documented cost of one Event Segmentation request
 * (https://amplitude.com/docs/apis/analytics/dashboard-rest#endpoint-costs):
 * `days × conditions × query-type cost`, never below 10, a range shorter than
 * 7 days counting as 7. Conditions are the segments plus their conditions; a
 * group-by counts as 4 segments and event filters are free. The query-type
 * cost is the number of events plus 4 per group-by on an event. Read
 * conservatively: the default all-users segment counts as one condition.
 */
export function amplitudeSegmentationCost(event: AmplitudeEventDefinition, days: number): number {
  const groupBys = event.group_by?.length ?? 0
  const conditions = 1 + 4 * groupBys
  const queryTypeCost = 1 + 4 * groupBys
  return Math.max(10, Math.max(7, days) * conditions * queryTypeCost)
}

/** The most days one request for this event may cover within the cost budget. */
export function amplitudeMaxRequestDays(event: AmplitudeEventDefinition): number {
  const groupBys = event.group_by?.length ?? 0
  const costPerDay = (1 + 4 * groupBys) * (1 + 4 * groupBys)
  const days = Math.min(AMPLITUDE_MAX_DAYS_PER_REQUEST, Math.floor(AMPLITUDE_REQUEST_COST_BUDGET / costPerDay))
  // Under 7 days a request is still charged as 7, so a smaller chunk saves nothing.
  if (amplitudeSegmentationCost(event, 7) > AMPLITUDE_REQUEST_COST_BUDGET) {
    throw new Error(`An Event Segmentation request with ${groupBys} group-bys costs more than ${AMPLITUDE_REQUEST_COST_BUDGET} even for 7 days`)
  }
  return Math.max(7, days)
}

/** Consecutive inclusive ranges of at most `maxDays` days covering `range` exactly once. */
export function amplitudeRequestRanges(range: WebAnalyticsDateRange, maxDays: number): WebAnalyticsDateRange[] {
  if (!Number.isSafeInteger(maxDays) || maxDays < 1) throw new RangeError('Expected a positive whole number of days')
  if (!isCalendarDate(range.startDate) || !isCalendarDate(range.endDate)) throw new RangeError('Expected calendar dates')
  const ranges: WebAnalyticsDateRange[] = []
  for (let startDate = range.startDate; startDate <= range.endDate;) {
    const chunkEnd = shiftIsoCalendarDate(startDate, maxDays - 1)
    const endDate = chunkEnd < range.endDate ? chunkEnd : range.endDate
    ranges.push({ startDate, endDate })
    if (endDate === range.endDate) break
    startDate = shiftIsoCalendarDate(endDate, 1)
  }
  return ranges
}

/** Every page view: the site total each AI-referral count is a share of. */
export function siteTotalEvent(connection: WebAnalyticsConnection): AmplitudeEventDefinition {
  return { event_type: connection.settings.eventType ?? '' }
}

/** Page views whose referrer contains an AI fragment, grouped by referrer. */
export function referrerSourcesEvent(connection: WebAnalyticsConnection, fragments: readonly string[]): AmplitudeEventDefinition {
  const referrer = connection.settings.referrerProperty ?? ''
  return {
    event_type: connection.settings.eventType ?? '',
    filters: [{ subprop_type: 'event', subprop_key: referrer, subprop_op: 'contains', subprop_value: [...fragments] }],
    group_by: [{ type: 'event', value: referrer }],
  }
}

/**
 * Page views with no referrer whose `utm_source` contains an AI fragment,
 * grouped by `utm_source`. A page view with a referrer is counted by its
 * referrer instead, so no page view counts twice.
 */
export function utmSourcesEvent(connection: WebAnalyticsConnection, fragments: readonly string[]): AmplitudeEventDefinition {
  const utmSource = connection.settings.utmSourceProperty ?? ''
  return {
    event_type: connection.settings.eventType ?? '',
    filters: [
      { subprop_type: 'event', subprop_key: utmSource, subprop_op: 'contains', subprop_value: [...fragments] },
      { subprop_type: 'event', subprop_key: connection.settings.referrerProperty ?? '', subprop_op: 'is', subprop_value: [AMPLITUDE_NONE] },
    ],
    group_by: [{ type: 'event', value: utmSource }],
  }
}

/** Page views from one exact referrer value, grouped by page. */
export function referrerPagesEvent(connection: WebAnalyticsConnection, source: string): AmplitudeEventDefinition {
  return {
    event_type: connection.settings.eventType ?? '',
    filters: [{ subprop_type: 'event', subprop_key: connection.settings.referrerProperty ?? '', subprop_op: 'is', subprop_value: [source] }],
    group_by: [{ type: 'event', value: connection.settings.pageProperty ?? '' }],
  }
}

/** Page views with no referrer and one exact `utm_source`, grouped by page. */
export function utmPagesEvent(connection: WebAnalyticsConnection, source: string): AmplitudeEventDefinition {
  return {
    event_type: connection.settings.eventType ?? '',
    filters: [
      { subprop_type: 'event', subprop_key: connection.settings.utmSourceProperty ?? '', subprop_op: 'is', subprop_value: [source] },
      { subprop_type: 'event', subprop_key: connection.settings.referrerProperty ?? '', subprop_op: 'is', subprop_value: [AMPLITUDE_NONE] },
    ],
    group_by: [{ type: 'event', value: connection.settings.pageProperty ?? '' }],
  }
}
