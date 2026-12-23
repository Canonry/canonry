import { citationNotMeasuredLabel, formatRunErrorOneLine, unattributedAnswersLabel, uncheckedSourcesLabel, type CalendarRecurrence, type CitationState as AnswerCitationState, type RunErrorDto, type ScheduleDto } from '@canonry/canonry-contracts'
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

/** One stored answer's citation state as a plain label, such as a run's activity log. */
export const ANSWER_CITATION_LABEL: Record<AnswerCitationState, string> = {
  cited: 'Cited',
  'not-cited': 'Not cited',
  'not-measured': CITATION_NOT_MEASURED.label,
}

export function formatErrorLog(error: RunErrorDto): string {
  const sections: string[] = []
  if (error.message) sections.push(error.message)
  if (error.providers) {
    for (const [provider, detail] of Object.entries(error.providers)) {
      const head = `[${provider}] ${detail.message}`
      if (detail.raw !== undefined) {
        sections.push(`${head}\n\n${JSON.stringify(detail.raw, null, 2)}`)
      } else {
        sections.push(head)
      }
    }
  }
  return sections.length > 0 ? sections.join('\n\n') : 'Run failed.'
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

/**
 * A sweep's time in the viewer's zone: "Sep 29, 5:41 AM", the time alone when
 * it falls on the same day as `sameDayAs` (the sentence already names that
 * day), and the year only outside the current one ("Sep 29, 2025, 5:41 AM").
 */
export function formatSweepInstant(iso: string, sameDayAs?: string | null, now: Date = new Date()): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  const time = date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })
  if (sameDayAs && new Date(sameDayAs).toDateString() === date.toDateString()) return time
  return `${formatSweepDay(iso, now)}, ${time}`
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

export function formatTimestamp(value: string | null | undefined): string {
  if (!value) return '—'
  try {
    return new Date(value).toLocaleString()
  } catch {
    return value
  }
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

function shortTimeZone(timezone: string): string {
  return timezone === 'UTC' ? 'UTC' : (timezone.split('/').pop()?.replace(/_/g, ' ') ?? timezone)
}

/** A calendar repeat: by its weekday when weekly, otherwise by the day it counts from. */
function calendarRecurrenceLabel(recurrence: CalendarRecurrence, timezone: string): string {
  const tzShort = shortTimeZone(timezone)
  const start = new Date(`${recurrence.startDate}T00:00:00Z`)
  const startOn = (options: Intl.DateTimeFormatOptions) => Number.isNaN(start.getTime())
    ? recurrence.startDate
    : new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' }).format(start)
  const [hours, minutes] = recurrence.time.split(':').map(Number)
  const time = Number.isInteger(hours) && Number.isInteger(minutes)
    ? new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(new Date(Date.UTC(1970, 0, 1, hours, minutes)))
    : recurrence.time
  if (recurrence.everyDays === 1) return `Every day at ${time} · ${tzShort}`
  if (recurrence.everyDays === 7) return `Every ${startOn({ weekday: 'long' })} at ${time} · ${tzShort}`
  return `Every ${recurrence.everyDays} days starting ${startOn({ month: 'short', day: 'numeric', year: 'numeric' })} at ${time} · ${tzShort}`
}

/** A schedule's timing as one phrase: its calendar repeat, its preset, or its cron expression. */
export function scheduleTimingLabel(schedule: Pick<ScheduleDto, 'recurrence' | 'preset' | 'cronExpr' | 'timezone'>): string {
  return schedule.recurrence
    ? calendarRecurrenceLabel(schedule.recurrence, schedule.timezone)
    : scheduleLabel(schedule.preset ?? null, schedule.cronExpr, schedule.timezone)
}

export function scheduleLabel(preset: string | null, cronExpr: string, timezone: string): string {
  const tzShort = shortTimeZone(timezone)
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
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone
  const abbrev = new Intl.DateTimeFormat('en-US', { timeZoneName: 'short' })
    .formatToParts()
    .find((part) => part.type === 'timeZoneName')?.value
  return formatTimeZoneLabel(zone, abbrev)
}
