import { asRecord } from '@canonry/canonry-contracts'
import { WebAnalyticsAdapterError } from '../../core/report.js'

/**
 * Parsers for Amplitude's Dashboard REST API responses. Pure: no I/O.
 *
 * Event Segmentation answers `{ data: { series, seriesLabels, seriesCollapsed,
 * xValues } }`: one `series` row of daily values per group, `seriesLabels` in
 * the same order, and `xValues` as `YYYY-MM-DD` dates, one per day of the range.
 */

const PROVIDER = 'Amplitude'
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/

export interface AmplitudeSeries {
  /** The group-by value; empty for a request without a group-by. */
  label: string
  /** One value per date, in `dates` order. */
  values: number[]
}

export interface AmplitudeSegmentation {
  dates: string[]
  series: AmplitudeSeries[]
}

/**
 * A group's label. The documented example labels each group with a string
 * (`["United States", "Germany"]`); clients of the inline `group_by` report
 * `[index, "value"]` pairs, so the last string of an array is the value. A bare
 * number labels a request with no group-by.
 */
function seriesLabel(label: unknown): string {
  if (typeof label === 'string') return label
  if (Array.isArray(label)) {
    for (let index = label.length - 1; index >= 0; index -= 1) {
      const part: unknown = label[index]
      if (typeof part === 'string') return part
    }
    return ''
  }
  return ''
}

function seriesValue(value: unknown, where: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new WebAnalyticsAdapterError(PROVIDER, `${where} is not a count: ${String(value)}`)
  }
  // `m=totals` counts events, so every value is whole; anything else is not a count this adapter asked for.
  if (!Number.isInteger(value)) throw new WebAnalyticsAdapterError(PROVIDER, `${where} is not a whole count: ${value}`)
  return value
}

export function parseAmplitudeSegmentation(body: unknown): AmplitudeSegmentation {
  const data = asRecord(asRecord(body)?.data)
  if (!data) throw new WebAnalyticsAdapterError(PROVIDER, 'event segmentation response has no data object')
  const dates = data.xValues
  const series = data.series
  const labels = data.seriesLabels
  if (!Array.isArray(dates) || !dates.every((date): date is string => typeof date === 'string' && CALENDAR_DATE.test(date))) {
    throw new WebAnalyticsAdapterError(PROVIDER, 'event segmentation xValues are not YYYY-MM-DD dates')
  }
  if (!Array.isArray(series)) throw new WebAnalyticsAdapterError(PROVIDER, 'event segmentation series is not a list')
  if (!Array.isArray(labels) || labels.length !== series.length) {
    throw new WebAnalyticsAdapterError(PROVIDER, 'event segmentation seriesLabels do not match series')
  }
  return {
    dates,
    series: series.map((row: unknown, index) => {
      if (!Array.isArray(row) || row.length !== dates.length) {
        throw new WebAnalyticsAdapterError(PROVIDER, `event segmentation series ${index} has ${Array.isArray(row) ? row.length : 'no'} values for ${dates.length} dates`)
      }
      return {
        label: seriesLabel(labels[index]),
        values: row.map((value: unknown, day) => seriesValue(value, `series ${index} on ${dates[day]}`)),
      }
    }),
  }
}

/** The event type names `GET /api/2/events/list` returns (`data[].value`). */
export function parseAmplitudeEventTypes(body: unknown): string[] {
  const data = asRecord(body)?.data
  if (!Array.isArray(data)) throw new WebAnalyticsAdapterError(PROVIDER, 'events list response has no data list')
  return data.flatMap((entry: unknown) => {
    const value = asRecord(entry)?.value
    return typeof value === 'string' ? [value] : []
  })
}
