import { WEB_ANALYTICS_OTHER_LANDING_PAGES, WEB_ANALYTICS_UNKNOWN_LANDING_PAGE, WebAnalyticsSignals, type WebAnalyticsSignal } from '@canonry/canonry-contracts'
import type {
  WebAnalyticsConnection,
  WebAnalyticsDateRange,
  WebAnalyticsProviderDefinition,
  WebAnalyticsReportRow,
  WebAnalyticsRequestContext,
} from '../../core/types.js'
import { amplitudeDescriptor } from './descriptor.js'
import { parseAmplitudeEventTypes, parseAmplitudeSegmentation, type AmplitudeSegmentation, type AmplitudeSeries } from './parse.js'
import {
  AMPLITUDE_GROUP_LIMIT,
  AMPLITUDE_NONE,
  amplitudeEventsListRequest,
  amplitudeSegmentationRequest,
  referrerPagesEvent,
  referrerSourcesEvent,
  siteTotalEvent,
  utmPagesEvent,
  utmSourcesEvent,
  type AmplitudeEventDefinition,
} from './request.js'

export { amplitudeDescriptor, AMPLITUDE_DEFAULT_SETTINGS } from './descriptor.js'

function sum(values: readonly number[]): number {
  return values.reduce((total, value) => total + value, 0)
}

interface AiSource {
  label: string
  byDate: Map<string, number>
}

function countsByDate(dates: readonly string[], series: AmplitudeSeries): Map<string, number> {
  return new Map(dates.map((date, day) => [date, series.values[day] ?? 0] as const))
}

/** The page as stored: Amplitude's `(none)` is the shared "not set" page. */
function landingPageOf(label: string): string {
  return label === AMPLITUDE_NONE || label === '' ? WEB_ANALYTICS_UNKNOWN_LANDING_PAGE : label
}

/**
 * The AI-referral plan, every request one Event Segmentation of the
 * configured page-view event with `m=totals`:
 *
 * 1. Daily totals of every page view (the site total).
 * 2. Referrer values containing an AI fragment, grouped by referrer.
 * 3. `utm_source` values containing an AI fragment on page views with no
 *    referrer, grouped by `utm_source`.
 * 4. For each value from 2 and 3 the shared classification calls AI, its page
 *    views grouped by page (an exact `is` filter, so a lookalike host matched
 *    by a fragment never reaches a page count).
 *
 * Each request has at most one group-by, so every label is one value. A day
 * whose pages add up to less than its source count keeps the rest as the
 * `(other)` landing page: Amplitude returns at most `AMPLITUDE_GROUP_LIMIT`
 * pages, and later requests can see newer events.
 */
async function fetchAiReferrals(connection: WebAnalyticsConnection, range: WebAnalyticsDateRange, context: WebAnalyticsRequestContext) {
  const segmentation = async (event: AmplitudeEventDefinition): Promise<AmplitudeSegmentation> => (
    parseAmplitudeSegmentation(await context.getJson(amplitudeSegmentationRequest(connection, event, range)))
  )

  const totals = await segmentation(siteTotalEvent(connection))
  const totalSeries = totals.series[0]
  const dailyTotals = totals.dates.map((date, day) => ({ date, count: totalSeries?.values[day] ?? 0 }))

  let breakdownCapped = false
  /** Each AI value of a grouped request, with its count per date. */
  const aiSources = (result: AmplitudeSegmentation): AiSource[] => {
    if (result.series.length >= AMPLITUDE_GROUP_LIMIT) breakdownCapped = true
    return result.series
      .filter(series => series.label !== AMPLITUDE_NONE && context.isAiSource(series.label) && sum(series.values) > 0)
      .map(series => ({ label: series.label, byDate: countsByDate(result.dates, series) }))
  }
  const referrers = aiSources(await segmentation(referrerSourcesEvent(connection, context.aiSourceFragments)))
  const utmSources = aiSources(await segmentation(utmSourcesEvent(connection, context.aiSourceFragments)))

  const rows: WebAnalyticsReportRow[] = []
  const addSource = async (signal: WebAnalyticsSignal, source: AiSource, event: AmplitudeEventDefinition) => {
    const pages = await segmentation(event)
    if (pages.series.length >= AMPLITUDE_GROUP_LIMIT) breakdownCapped = true
    const counted = new Map<string, number>()
    for (const page of pages.series) {
      pages.dates.forEach((date, day) => {
        const count = page.values[day] ?? 0
        if (count === 0) return
        rows.push({ date, signal, source: source.label, landingPage: landingPageOf(page.label), count })
        counted.set(date, (counted.get(date) ?? 0) + count)
      })
    }
    for (const [date, sourceCount] of source.byDate) {
      const remainder = sourceCount - (counted.get(date) ?? 0)
      if (remainder > 0) rows.push({ date, signal, source: source.label, landingPage: WEB_ANALYTICS_OTHER_LANDING_PAGES, count: remainder })
    }
  }
  // One request at a time: Amplitude allows 5 concurrent requests per key and
  // a shared hourly cost budget, which other tools on the same key also spend.
  for (const source of referrers) await addSource(WebAnalyticsSignals.referrer, source, referrerPagesEvent(connection, source.label))
  for (const source of utmSources) await addSource(WebAnalyticsSignals.utm, source, utmPagesEvent(connection, source.label))

  return { dailyTotals, rows, breakdownCapped }
}

export const amplitudeProvider: WebAnalyticsProviderDefinition = {
  descriptor: amplitudeDescriptor,
  verify: async (connection, context) => {
    const eventTypes = parseAmplitudeEventTypes(await context.getJson(amplitudeEventsListRequest(connection)))
    const eventType = connection.settings.eventType ?? ''
    const seen = eventTypes.includes(eventType)
    return {
      trackedEventSeen: seen,
      notes: seen
        ? []
        : [`Amplitude lists no "${eventType}" event in this project, so syncs will count nothing. Turn on page-view tracking in the Amplitude Browser SDK, or set eventType to the event this site sends for a page view.`],
    }
  },
  fetchAiReferrals,
}
