import { WEB_ANALYTICS_OTHER_LANDING_PAGES, WEB_ANALYTICS_UNKNOWN_LANDING_PAGE, WebAnalyticsSignals, type WebAnalyticsSignal } from '@canonry/canonry-contracts'
import type {
  WebAnalyticsConnection,
  WebAnalyticsDateRange,
  WebAnalyticsProviderDefinition,
  WebAnalyticsReportRow,
  WebAnalyticsRequestContext,
} from '../../core/types.js'
import { WebAnalyticsAdapterError } from '../../core/report.js'
import { amplitudeDescriptor } from './descriptor.js'
import { parseAmplitudeEventTypes, parseAmplitudeSegmentation } from './parse.js'
import {
  AMPLITUDE_GROUP_LIMIT,
  AMPLITUDE_NONE,
  amplitudeEventsListRequest,
  amplitudeMaxRequestDays,
  amplitudeRequestRanges,
  amplitudeSegmentationRequest,
  referrerPagesEvent,
  referrerSourcesEvent,
  siteTotalEvent,
  utmPagesEvent,
  utmSourcesEvent,
  type AmplitudeEventDefinition,
} from './request.js'

export { amplitudeDescriptor, AMPLITUDE_DEFAULT_SETTINGS } from './descriptor.js'

/** One query's answer over the whole range, merged from its requests. */
interface RangeSegmentation {
  /** Every date the requests answered for, oldest first. */
  dates: string[]
  /** Group label to its count per date. A request with no group-by has one label. */
  series: Map<string, Map<string, number>>
  /** Dates of a request whose group list Amplitude cut at `AMPLITUDE_GROUP_LIMIT`. */
  cappedDates: Set<string>
}

/** Keep the source total intact when the page breakdown is capped. */
function amplitudeUnattributedCount(source: number, pages: number): number {
  return Math.max(0, source - pages)
}

function amplitudeDayComplete(referrer: boolean, utm: boolean, capped: boolean): boolean {
  return referrer && utm && !capped
}

function total(byDate: ReadonlyMap<string, number>): number {
  let sum = 0
  for (const count of byDate.values()) sum += count
  return sum
}

/** The page as stored: Amplitude's `(none)` is the shared "not set" page. */
function landingPageOf(label: string): string {
  return label === AMPLITUDE_NONE || label === '' ? WEB_ANALYTICS_UNKNOWN_LANDING_PAGE : label
}

/**
 * The AI-referral plan, every request one Event Segmentation of the
 * configured page-view event with `m=totals`:
 *
 * 1. Referrer values containing an AI fragment, grouped by referrer.
 * 2. `utm_source` values containing an AI fragment on page views with no
 *    referrer, grouped by `utm_source`.
 * 3. For each value from 1 and 2 the shared classification calls AI, its page
 *    views grouped by page (an exact `is` filter, so a lookalike host matched
 *    by a fragment never reaches a page count).
 * 4. Daily totals of every page view (the site total), read last.
 *
 * A day in a request whose source list Amplitude cut at its group limit is
 * reported incomplete: its AI count is a lower bound, never a measured zero.
 *
 * Each query is split into consecutive date ranges sized so one request stays
 * within `AMPLITUDE_REQUEST_COST_BUDGET` by Amplitude's documented cost
 * formula, and requests run one at a time. Each request has at most one
 * group-by, so every label is one value. A day whose pages add up to less
 * than its source count keeps the rest as the `(other)` landing page:
 * Amplitude returns at most `AMPLITUDE_GROUP_LIMIT` pages, and later requests
 * can see newer events.
 */
async function fetchAiReferrals(connection: WebAnalyticsConnection, range: WebAnalyticsDateRange, context: WebAnalyticsRequestContext) {
  const query = async (event: AmplitudeEventDefinition): Promise<RangeSegmentation> => {
    const merged: RangeSegmentation = { dates: [], series: new Map(), cappedDates: new Set() }
    for (const requestRange of amplitudeRequestRanges(range, amplitudeMaxRequestDays(event))) {
      const result = parseAmplitudeSegmentation(await context.getJson(amplitudeSegmentationRequest(connection, event, requestRange)))
      const dates = new Set<string>()
      for (const date of result.dates) {
        if (date < requestRange.startDate || date > requestRange.endDate) {
          throw new WebAnalyticsAdapterError('Amplitude', `date ${date} outside request range`)
        }
        if (dates.has(date)) throw new WebAnalyticsAdapterError('Amplitude', `duplicate date ${date}`)
        dates.add(date)
        merged.dates.push(date)
      }
      if (event.group_by?.length && result.series.length >= AMPLITUDE_GROUP_LIMIT) {
        for (const date of result.dates) merged.cappedDates.add(date)
      }
      for (const series of result.series) {
        const byDate = merged.series.get(series.label) ?? new Map<string, number>()
        result.dates.forEach((date, day) => byDate.set(date, (byDate.get(date) ?? 0) + (series.values[day] ?? 0)))
        merged.series.set(series.label, byDate)
      }
    }
    return merged
  }

  let breakdownCapped = false
  // Days whose AI source list Amplitude cut short: their AI count is only a lower bound.
  const incompleteDates = new Set<string>()
  /** Each AI value of a grouped query with a count, by date. */
  const aiSources = (result: RangeSegmentation): Array<{ label: string; byDate: Map<string, number> }> => {
    if (result.cappedDates.size > 0) breakdownCapped = true
    for (const date of result.cappedDates) incompleteDates.add(date)
    for (const [label, byDate] of result.series) {
      if (!label.trim() && total(byDate) > 0) {
        throw new WebAnalyticsAdapterError('Amplitude', 'positive source count has no group label')
      }
    }
    return [...result.series.entries()]
      .filter(([label, byDate]) => label !== AMPLITUDE_NONE && context.isAiSource(label) && total(byDate) > 0)
      .map(([label, byDate]) => ({ label, byDate }))
  }
  const referrerResult = await query(referrerSourcesEvent(connection, context.aiSourceFragments))
  const utmResult = await query(utmSourcesEvent(connection, context.aiSourceFragments))
  const referrers = aiSources(referrerResult)
  const utmSources = aiSources(utmResult)
  // An empty group list can mean zero only when both queries answered for
  // that date. A page breakdown or the site total cannot establish coverage.
  const referrerDates = new Set(referrerResult.dates)
  const utmDates = new Set(utmResult.dates)

  const rows: WebAnalyticsReportRow[] = []
  const addSource = async (signal: WebAnalyticsSignal, source: { label: string; byDate: Map<string, number> }, event: AmplitudeEventDefinition) => {
    const pages = await query(event)
    if (pages.cappedDates.size > 0) breakdownCapped = true
    const counted = new Map<string, number>()
    for (const [page, byDate] of pages.series) {
      for (const [date, count] of byDate) {
        if (count === 0) continue
        rows.push({ date, signal, source: source.label, landingPage: landingPageOf(page), count })
        counted.set(date, (counted.get(date) ?? 0) + count)
      }
    }
    for (const [date, sourceCount] of source.byDate) {
      const remainder = amplitudeUnattributedCount(sourceCount, counted.get(date) ?? 0)
      if (remainder > 0) rows.push({ date, signal, source: source.label, landingPage: WEB_ANALYTICS_OTHER_LANDING_PAGES, count: remainder })
    }
  }
  // One request at a time: Amplitude allows 5 concurrent requests per key and
  // a shared hourly cost budget, which other tools on the same key also spend.
  for (const source of referrers) await addSource(WebAnalyticsSignals.referrer, source, referrerPagesEvent(connection, source.label))
  for (const source of utmSources) await addSource(WebAnalyticsSignals.utm, source, utmPagesEvent(connection, source.label))

  // The totals come last: events keep arriving during a sync, so totals read
  // after the AI counts include every event those counts saw.
  const totals = await query(siteTotalEvent(connection))
  const dailyTotals = totals.dates.map((date) => {
    let count = 0
    for (const byDate of totals.series.values()) count += byDate.get(date) ?? 0
    const aiComplete = amplitudeDayComplete(referrerDates.has(date), utmDates.has(date), incompleteDates.has(date))
    return { date, count, aiComplete }
  })

  return { dailyTotals, rows, breakdownCapped }
}

export const amplitudeProvider: WebAnalyticsProviderDefinition = {
  descriptor: amplitudeDescriptor,
  // Mapping changes invalidate stored rows, but do not split the population
  // of page views counted by the site total.
  sameTraffic: (left, right) => left.credentials.apiKey === right.credentials.apiKey
    && left.settings.region === right.settings.region
    && left.settings.eventType === right.settings.eventType,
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
