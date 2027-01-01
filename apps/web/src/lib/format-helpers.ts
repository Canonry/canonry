import {
  CITATION_NOT_MEASURED_REASON,
  NAME_UNCONFIRMED_REASON,
  VISIBILITY_DISPLAY_COPY,
  citationNotMeasuredLabel,
  formatIsoDateInTimeZone,
  formatRunErrorOneLine,
  unattributedAnswersLabel,
  uncheckedSourcesLabel,
  type CitationState as AnswerCitationState,
  type VisibilityReportRate,
} from '@canonry/canonry-contracts'
import { CITATION_NOT_MEASURED } from './citation-not-measured-copy.js'

/** Common search-analytics metrics shared across GSC, Bing, etc. */
export enum SearchMetric {
  Clicks = 'clicks',
  Impressions = 'impressions',
  CTR = 'ctr',
  Position = 'position',
}

export const SEARCH_METRIC_LABELS: Record<SearchMetric, string> = {
  [SearchMetric.Clicks]: 'Clicks',
  [SearchMetric.Impressions]: 'Impressions',
  [SearchMetric.CTR]: 'CTR',
  [SearchMetric.Position]: 'Position',
}

export const SEARCH_METRIC_SHORT_LABELS: Record<SearchMetric, string> = {
  [SearchMetric.Clicks]: 'Clicks',
  [SearchMetric.Impressions]: 'Impr',
  [SearchMetric.CTR]: 'CTR',
  [SearchMetric.Position]: 'Pos',
}

/** One-line summary of a `RunErrorDto`, suitable for tight UI surfaces. */
export const summarizeRunError = formatRunErrorOneLine

/**
 * A figure and its percent sign, split so a hero can set the sign apart
 * (rendered faint): `66.7%` is `{ figure: '66.7', sign: '%' }`. Text with no
 * trailing sign (`No data`, a count) comes back whole with an empty sign. Both
 * halves are the input's own characters; nothing is reformatted.
 */
export function splitPercentSign(text: string): { figure: string; sign: string } {
  return text.endsWith('%') ? { figure: text.slice(0, -1), sign: '%' } : { figure: text, sign: '' }
}

/** The signal a coverage rate reads: the answer text (`mentioned`) or its source links (`cited`). */
export type CoverageSignal = 'mentioned' | 'cited'

/** The answers a rate left out of both its sides, as the server counts them. */
export interface ExcludedAnswerCounts {
  denominator?: number | null
  unattributed?: number
  unchecked?: number
  citationNotMeasured?: number
}

/**
 * The server's count of saved answers a rate left out of both its sides, as the
 * shared label for that rate's own signal: a mention rate names the answers it
 * could not tie to one property (`unattributed`), a citation rate the answers
 * whose sources could not be checked (`unchecked`) and those whose engine
 * returns no sources (`citationNotMeasured`). Each count belongs to one signal,
 * so its line never shows under the other.
 */
export function excludedAnswersLabel(value: ExcludedAnswerCounts, signal: CoverageSignal): string | null {
  if (signal !== 'cited') return unattributedAnswersLabel(value)
  const notes = [uncheckedSourcesLabel(value), citationNotMeasuredLabel(value)].filter((note): note is string => note !== null)
  return notes.length === 0 ? null : notes.join('; ')
}

/**
 * The same caveat as a flag beside the rate: a count and one word to show,
 * and the full sentence for its bubble. Null when the rate left nothing out.
 */
export function excludedAnswersFlag(value: ExcludedAnswerCounts, signal: CoverageSignal): { label: string; text: string } | null {
  const sentence = excludedAnswersLabel(value, signal)
  if (sentence === null) return null
  const parts = signal === 'cited'
    ? [
        ...(value.unchecked ? [`${value.unchecked} unchecked`] : []),
        ...(value.citationNotMeasured ? [`${value.citationNotMeasured} not measured`] : []),
      ]
    : value.unattributed ? [`${value.unattributed} unattributed`] : []
  const count = signal === 'cited' ? (value.unchecked ?? 0) + (value.citationNotMeasured ?? 0) : value.unattributed ?? 0
  if (parts.length === 0) return null
  const label = parts.join(', ')
  return { label, text: `${label}. ${sentence}, so this rate leaves ${count === 1 ? 'it' : 'them'} out.` }
}

/** What stands in place of a rate the report withheld. */
export function withheldRateLabel(value: Pick<VisibilityReportRate, 'reason'>): string {
  return value.reason === 'identity-ambiguous' ? VISIBILITY_DISPLAY_COPY.ambiguous : value.reason === 'not-applicable' ? 'Not applicable' : 'Not measured'
}

/** Why the report withheld a rate, where the label alone would leave a reader guessing. */
export function withheldRateReason(value: Pick<VisibilityReportRate, 'reason'>): string | null {
  return value.reason === 'citation-not-measured' ? CITATION_NOT_MEASURED_REASON : value.reason === 'name-unconfirmed' ? NAME_UNCONFIRMED_REASON : null
}

/** One stored answer's citation state as a plain label, such as a run's activity log. */
export const ANSWER_CITATION_LABEL: Record<AnswerCitationState, string> = {
  cited: 'Cited',
  'not-cited': 'Not cited',
  'not-measured': CITATION_NOT_MEASURED.label,
}

export function toTitleCase(value: string): string {
  return value
    .split('-')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')
}

export type ObservedInstant = string & { readonly __observedInstant: unique symbol }

/** Mark only real observation times from the API, never a bucket boundary or grouping key. */
export function observedInstant(iso: string): ObservedInstant {
  return iso as ObservedInstant
}

/** The zone every day and clock time of the app is in: the viewer's own. */
export function viewerTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

/** The viewer's day a moment falls on, as `YYYY-MM-DD`: a key, not a label. */
export function viewerIsoDay(iso: string): string {
  return formatIsoDateInTimeZone(iso, viewerTimeZone())
}

/**
 * A clock time in the viewer's zone, which it names: "5:41 AM EST". People in
 * different zones read the same page and send each other its times. An hour
 * bucket leaves out the minutes ("5 AM EST"), unless the zone puts it on the
 * half hour ("10:30 AM GMT+5:30").
 */
export function formatClock(iso: string, precision: 'hour' | 'minute' | 'second' = 'minute'): string {
  const date = new Date(iso)
  return date.toLocaleTimeString('en-US', {
    hour: 'numeric',
    ...(precision === 'hour' && date.getMinutes() === 0 ? {} : { minute: '2-digit' }),
    ...(precision === 'second' ? { second: '2-digit' } : {}),
    timeZoneName: 'short',
  })
}

/**
 * A sweep's time in the viewer's zone: "Sep 29, 5:41 AM EST", the time alone
 * when it falls on the same day as `sameDayAs` (the sentence already names that
 * day), and the year only outside the current one ("Sep 29, 2025, 5:41 AM EST").
 */
export function formatSweepInstant(iso: string, sameDayAs?: string | null, now: Date = new Date()): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const time = formatClock(iso)
  if (sameDayAs && new Date(sameDayAs).toDateString() === date.toDateString()) return time
  return `${formatSweepDay(iso, now)}, ${time}`
}

/** An hour's bucket in the viewer's zone: "Sep 29, 5 AM EST". */
export function formatSweepHour(iso: string): string {
  return Number.isNaN(Date.parse(iso)) ? iso : `${formatSweepDay(iso)}, ${formatClock(iso, 'hour')}`
}

/**
 * A sweep's day in the viewer's zone, in the same style as
 * {@link formatSweepInstant}: "Sep 29", with the year only outside the current
 * one ("Sep 29, 2025"). Always en-US, so a card's dates read one way whatever
 * the browser's locale.
 */
export function formatSweepDay(iso: string, now: Date = new Date()): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.getFullYear() === now.getFullYear()
    ? formatMonthDay(iso)
    : date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

/** A sweep's day without its year ("Sep 29"), for chart ticks. en-US, like the rest. */
export function formatMonthDay(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** A stored time in the house style ("Dec 14, 6:01 AM EST", the year only outside the current one), or "Not recorded" when absent. */
export function formatTimestamp(value: string | null | undefined): string {
  if (!value) return 'Not recorded'
  return formatSweepInstant(value)
}

export function formatBooleanState(value: boolean | null): string {
  if (value === null) return 'Unknown'
  return value ? 'Pass' : 'Fail'
}

export function formatHour(h: number): string {
  if (h === 0) return '12:00 AM'
  if (h < 12) return `${h}:00 AM`
  if (h === 12) return '12:00 PM'
  return `${h - 12}:00 PM`
}

export function buildPreset(freq: string, hour: number): string {
  if (freq === 'twice-daily') return 'twice-daily'
  if (freq.startsWith('weekly@')) return `${freq}@${hour}`
  return `daily@${hour}`
}

export function parsePreset(preset: string | null, cronExpr: string): { freq: string; hour: number; customCron: string } {
  if (!preset) return { freq: 'custom', hour: 6, customCron: cronExpr }
  if (preset === 'twice-daily') return { freq: 'twice-daily', hour: 6, customCron: '' }
  const dailyMatch = preset.match(/^daily(?:@(\d+))?$/)
  if (dailyMatch) return { freq: 'daily', hour: dailyMatch[1] ? parseInt(dailyMatch[1]) : 6, customCron: '' }
  const weeklyMatch = preset.match(/^(weekly@(?:mon|tue|wed|thu|fri|sat|sun))(?:@(\d+))?$/)
  if (weeklyMatch) return { freq: weeklyMatch[1], hour: weeklyMatch[2] ? parseInt(weeklyMatch[2]) : 6, customCron: '' }
  return { freq: 'custom', hour: 6, customCron: cronExpr }
}

/** How often a cron line with one set time runs, or null when it does something else. */
export function cronRepeatLabel(cronExpr: string): string | null {
  const [minute = '', hour = '', day, month, weekday = ''] = cronExpr.trim().split(/\s+/)
  const one = /^\d{1,2}$/
  if (!one.test(minute) || !one.test(hour) || !day || month !== '*') return null
  if (weekday === '*') return day === '*' ? 'Every day' : one.test(day) ? 'Every month' : null
  return day === '*' && /^[0-7]$/.test(weekday) ? 'Every week' : null
}

export function scheduleLabel(preset: string | null, cronExpr: string, timezone: string): string {
  const tzShort = timezone === 'UTC' ? 'UTC' : (timezone.split('/').pop()?.replace(/_/g, ' ') ?? timezone)
  if (!preset) return `Custom: ${cronExpr} · ${tzShort}`
  if (preset === 'twice-daily') return `Twice a day (6am & 6pm) · ${tzShort}`
  const dailyMatch = preset.match(/^daily(?:@(\d+))?$/)
  if (dailyMatch) {
    const h = dailyMatch[1] ? parseInt(dailyMatch[1]) : 6
    return `Every day at ${formatHour(h)} · ${tzShort}`
  }
  const weeklyMatch = preset.match(/^weekly@(mon|tue|wed|thu|fri|sat|sun)(?:@(\d+))?$/)
  if (weeklyMatch) {
    const days: Record<string, string> = { mon: 'Monday', tue: 'Tuesday', wed: 'Wednesday', thu: 'Thursday', fri: 'Friday', sat: 'Saturday', sun: 'Sunday' }
    const h = weeklyMatch[2] ? parseInt(weeklyMatch[2]) : 6
    return `Every ${days[weeklyMatch[1]]} at ${formatHour(h)} · ${tzShort}`
  }
  return `${preset} · ${tzShort}`
}

/**
 * Combine an IANA zone name with its short abbreviation into a display label,
 * e.g. ("America/New_York", "EDT") → "America/New_York · EDT". Falls back to
 * the zone name alone when no distinct abbreviation is available.
 */
export function formatTimeZoneLabel(zone: string, abbrev: string | undefined): string {
  return abbrev && abbrev !== zone ? `${zone} · ${abbrev}` : zone
}

/**
 * The viewer's local timezone, for labeling times rendered in local time
 * (e.g. the server-traffic hourly rollups). Resolved from the browser's Intl
 * settings — a presentation concern, not server data.
 */
export function localTimeZoneLabel(): string {
  const zone = viewerTimeZone()
  const abbrev = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' })
    .formatToParts()
    .find((part) => part.type === 'timeZoneName')?.value
  return formatTimeZoneLabel(zone, abbrev)
}
