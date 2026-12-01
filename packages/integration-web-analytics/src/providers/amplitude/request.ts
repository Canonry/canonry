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
