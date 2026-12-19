import { z } from 'zod'
import { RatioUnits, roundRatio, type RatioUnit } from './ratio-unit.js'

/** A ratio in percent units (or a change in points), with the float error of the scaling removed. */
function inPercentUnits(value: number, unit: RatioUnit): number {
  return Number((unit === RatioUnits.percent ? value : value * 100).toFixed(6))
}

/** A non-negative percent rounded half up to one decimal, after removing the float error of `* 10`. */
function roundedTenths(size: number): number {
  return Math.round(Number((size * 10).toFixed(4))) / 10
}

/**
 * The one way a ratio is shown: a percent with one decimal, `0.0207` → `2.1%`.
 *
 * `unit` is what the number is on the wire (declared on its schema, see
 * `ratio-unit.ts`): a 0..1 `fraction` (the default) or a 0..100 `percent`.
 *
 * Neither end ever shows a value that is not exact: only a true 0 reads `0%`
 * and only a true 100% reads `100%`. A non-zero value that rounds to 0.0 reads
 * `<0.1%`, and one short of 100% that rounds to 100.0 reads `>99.9%`, so a
 * branded rate moving from 99.6% to 99.8% stays visible. A missing or
 * non-finite value reads `—`, never `0%`. A value past 100% is shown as it is.
 *
 * Rounding is half up on the tenth. Neither `fraction * 100` nor a half tenth
 * is exact in binary (`0.0045 * 100` is `0.44999999999999996`), so both
 * products are cut to a few decimals before the rounding decision; that
 * removes the float error without lifting a value that is genuinely under
 * the boundary.
 */
export function formatPercent(value: number | null | undefined, unit: RatioUnit = RatioUnits.fraction): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const percent = inPercentUnits(value, unit)
  if (percent === 0) return '0%'
  const sign = percent < 0 ? '-' : ''
  const size = Math.abs(percent)
  if (size === 100) return `${sign}100%`
  const tenths = roundedTenths(size)
  if (tenths === 0) return `${sign}<0.1%`
  if (tenths === 100 && size < 100) return `${sign}>99.9%`
  return `${sign}${tenths.toFixed(1)}%`
}

/**
 * A count per 1,000 (conversions per 1,000 sessions) with one decimal: `3.7`,
 * `25.6`, `1,204.0`. A missing or non-finite value reads `—`, a true 0 reads
 * `0`, and a positive value that rounds to 0.0 reads `<0.1`, so a real
 * conversion never shows as none.
 */
export function formatPerThousand(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  if (value === 0) return '0'
  const tenths = roundedTenths(Math.abs(value))
  const sign = value < 0 ? '-' : ''
  if (tenths === 0) return `${sign}<0.1`
  return `${sign}${tenths.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 })}`
}

export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '—'
  if (Math.abs(value) >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (Math.abs(value) >= 1_000) return `${(value / 1_000).toFixed(1)}K`
  return value.toLocaleString('en-US')
}

/**
 * A chart axis tick: compact like `formatNumber`, but exact. A chart's nice
 * ticks below 10,000 step in multiples of 50, so one decimal would label the
 * 1,050 gridline `1.1K`; this reads `1.05K`. Round values keep `formatNumber`'s
 * form (`4.0K`), so a tick matches the totals beside its chart.
 */
export function formatAxisNumber(value: number): string {
  if (!Number.isFinite(value)) return '—'
  const size = Math.abs(value)
  if (size >= 1_000_000) return `${(value / 1_000_000).toFixed(size % 100_000 === 0 ? 1 : 2)}M`
  if (size >= 1_000) return `${(value / 1_000).toFixed(size % 100 === 0 ? 1 : 2)}K`
  return value.toLocaleString('en-US')
}

/**
 * A duration in seconds as GA4 shows engagement time: `45s`, `1m 05s`,
 * `1h 02m`. Rounded to the second; anything non-finite or negative is `—`.
 */
export function formatDurationSeconds(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '—'
  const total = Math.round(seconds)
  if (total < 60) return `${total}s`
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return `${minutes}m ${String(total % 60).padStart(2, '0')}s`
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, '0')}m`
}

/**
 * A span given in days, in the unit a person would say it: `under a minute`,
 * `40 minutes`, `2 hours`, `2.5 days`, `12 days`. Anything non-finite or
 * negative is `—`.
 */
export function formatDayDuration(days: number): string {
  if (!Number.isFinite(days) || days < 0) return '—'
  const minutes = Math.round(days * 1_440)
  if (minutes < 1) return 'under a minute'
  if (minutes < 60) return minutes === 1 ? '1 minute' : `${minutes} minutes`
  const hours = Math.round(days * 24)
  if (hours < 24) return hours === 1 ? '1 hour' : `${hours} hours`
  const shown = days < 10 ? Math.round(days * 10) / 10 : Math.round(days)
  return shown === 1 ? '1 day' : `${shown} days`
}

export function formatDate(iso: string): string {
  if (!iso) return '—'
  try {
    const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
    const options: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }
    const d = dateOnly && dateOnly[1] && dateOnly[2] && dateOnly[3]
      ? new Date(Date.UTC(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3])))
      : new Date(iso)
    if (Number.isNaN(d.getTime())) return iso
    return d.toLocaleDateString('en-US', dateOnly ? { ...options, timeZone: 'UTC' } : options)
  } catch {
    return iso
  }
}

const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const

/**
 * A calendar day ("2026-07-20") in the one date style every surface shares:
 * "Jul 20", with the year only outside the current one ("Jul 20, 2025"). A day
 * is a date rather than an instant, so no time zone moves it. Anything that is
 * not a calendar day comes back unchanged.
 */
export function formatCalendarDay(day: string, now: Date = new Date()): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  const month: string | undefined = match ? MONTH_NAMES[Number(match[2]) - 1] : undefined
  if (!match || !month) return day
  const label = `${month} ${Number(match[3])}`
  return Number(match[1]) === now.getFullYear() ? label : `${label}, ${match[1]}`
}

export function formatIsoDate(iso: string): string {
  if (!iso) return '—'
  try {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return iso
    const yyyy = d.getUTCFullYear()
    const mm = String(d.getUTCMonth() + 1).padStart(2, '0')
    const dd = String(d.getUTCDate()).padStart(2, '0')
    return `${yyyy}-${mm}-${dd}`
  } catch {
    return iso
  }
}

/**
 * The single place this package asks the platform what a named timezone's wall
 * clock reads. Everything zone-aware below is built on it, so there is one
 * formatter configuration to reason about rather than several near-copies.
 *
 * `hourCycle: 'h23'` is what makes the hour a plain 0-23 number: the default
 * for many locales is a 12-hour clock, which would render midnight as `12`.
 */
function zonedClockFormat(timeZone: string): Intl.DateTimeFormat {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  })
}

/** The formatted pieces of a zoned wall clock, keyed by part type. */
function readZonedParts(
  format: Intl.DateTimeFormat,
  date: Date,
): Partial<Record<Intl.DateTimeFormatPartTypes, string>> {
  const values: Partial<Record<Intl.DateTimeFormatPartTypes, string>> = {}
  for (const part of format.formatToParts(date)) values[part.type] = part.value
  return values
}

interface ZonedClockReading {
  year: number
  month: number
  day: number
  hour: number
  minute: number
  second: number
}

/**
 * The wall clock in the formatter's zone at `date` as numbers, or null if any
 * piece of it is missing or unparseable. Callers that only need the calendar
 * date use `readZonedParts` directly, so a missing time part can never cost
 * them a date they could have read.
 */
function readZonedClock(format: Intl.DateTimeFormat, date: Date): ZonedClockReading | null {
  const parts = readZonedParts(format, date)
  const value = (raw: string | undefined): number | null => {
    if (raw === undefined) return null
    const parsed = Number(raw)
    return Number.isFinite(parsed) ? parsed : null
  }
  const year = value(parts.year)
  const month = value(parts.month)
  const day = value(parts.day)
  const hour = value(parts.hour)
  const minute = value(parts.minute)
  const second = value(parts.second)
  if (year === null || month === null || day === null) return null
  if (hour === null || minute === null || second === null) return null
  return { year, month, day, hour, minute, second }
}

/**
 * `YYYY-MM-DD` for an instant as observed in `timeZone`, not in UTC.
 *
 * Use this, not `formatIsoDate`, whenever the resulting date has to line up
 * with a third party that buckets its data by its own local calendar day. For
 * a zone east of UTC the local day rolls over first, so a UTC-derived date is
 * a whole day behind for part of every day.
 *
 * An unusable input or zone falls back to the UTC date rather than throwing:
 * a window boundary should degrade, not take the request down.
 */
export function formatIsoDateInTimeZone(iso: string, timeZone: string): string {
  if (!iso) return formatIsoDate(iso)
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  try {
    const parts = readZonedParts(zonedClockFormat(timeZone), d)
    const yyyy = parts.year
    const mm = parts.month
    const dd = parts.day
    if (!yyyy || !mm || !dd) return formatIsoDate(iso)
    return `${yyyy}-${mm}-${dd}`
  } catch {
    return formatIsoDate(iso)
  }
}

/**
 * The calendar date `days` days after `isoDate`, both plain `YYYY-MM-DD`.
 *
 * Step a `YYYY-MM-DD` calendar date by `days`, forward or back.
 *
 * Pure calendar arithmetic. `Date.UTC` is only a convenient month/year rollover
 * engine here: UTC has no daylight saving, so adding to its day field cannot
 * gain or lose an hour and cannot land on a different date than a paper
 * calendar would. Doing the same step in milliseconds against a ZONED instant
 * is what produces the off-by-one this exists to prevent, which is why
 * `isoDateDaysBeforeInTimeZone` converts to a calendar date FIRST and steps
 * second.
 *
 * Use this directly when the input is ALREADY a calendar date with no instant
 * behind it — a GSC reporting day, a rollup's `tsHour` date. Those have no
 * clock reading, so there is no zone to resolve and
 * `isoDateDaysBeforeInTimeZone` would be asking a question the value cannot
 * answer.
 *
 * A value that is not a calendar date comes back untouched, so a degraded
 * upstream reading degrades once rather than turning into a wrong date.
 */
/**
 * Every `YYYY-MM-DD` from `startDate` to `endDate`, inclusive.
 *
 * The single source of the CALENDAR INDEX SPACE. Anything that fits, plots, or
 * indexes a dated series must derive its positions from this one function:
 * a series built from "rows that exist" and a fit built from "days that exist"
 * are different index spaces, and mixing them silently rescales the result.
 * That is not hypothetical — a trend fitted over a 10-day calendar and drawn
 * over 4 row positions traversed a third of its range and stopped at the wrong
 * value.
 *
 * `cap` bounds the walk so a corrupt or inverted range cannot spin; a reversed
 * range returns empty, since it names no days.
 */
export function calendarDateRange(startDate: string, endDate: string, cap = 800): string[] {
  const dates: string[] = []
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) return dates
  for (let cursor = startDate; cursor <= endDate; cursor = shiftIsoCalendarDate(cursor, 1)) {
    dates.push(cursor)
    if (dates.length >= cap) break
  }
  return dates
}

/**
 * How many calendar days a `YYYY-MM-DD` range covers, counting BOTH ends.
 *
 * The unit a window is labelled in. `2026-03-01`..`2026-03-30` is 30 days, not
 * 29: a window that names 30 dates contains 30 days of data, and an off-by-one
 * here turns a "30 days" label on a response into a claim the numbers do not
 * support. Pure calendar arithmetic on UTC midnights, so no local timezone and
 * no daylight-saving transition can move the count.
 *
 * `null` for a malformed or inverted range — those name no window, and a `0`
 * would read as a real, empty one.
 */
export function inclusiveDayCount(startDate: string, endDate: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate)) return null
  const startMs = Date.parse(`${startDate}T00:00:00.000Z`)
  const endMs = Date.parse(`${endDate}T00:00:00.000Z`)
  if (Number.isNaN(startMs) || Number.isNaN(endMs)) return null
  // Date.parse normalizes impossible dates (`2026-02-30` -> March 2). A
  // round-trip keeps a well-shaped but invalid boundary from naming a window.
  if (new Date(startMs).toISOString().slice(0, 10) !== startDate) return null
  if (new Date(endMs).toISOString().slice(0, 10) !== endDate) return null
  if (endMs < startMs) return null
  return Math.round((endMs - startMs) / 86_400_000) + 1
}

export function shiftIsoCalendarDate(isoDate: string, days: number): string {
  if (!Number.isFinite(days)) return isoDate
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate)
  if (!match?.[1] || !match[2] || !match[3]) return isoDate
  const shifted = new Date(Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]) + Math.trunc(days),
  ))
  if (Number.isNaN(shifted.getTime())) return isoDate
  const yyyy = shifted.getUTCFullYear()
  const mm = String(shifted.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(shifted.getUTCDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

/**
 * `YYYY-MM-DD` for the calendar date `days` CALENDAR days before the date that
 * `iso` falls on as observed in `timeZone`.
 *
 * Use this for every "N days back" window boundary that is a calendar date. The
 * tempting alternative, subtracting `days × 24h` from the instant and then
 * formatting in the zone, is not calendar arithmetic: a spring-forward local day
 * is 23 hours long and a fall-back local day is 25, so a fixed 24-hour step
 * skips the short day or fails to leave the long one. Concretely, a one-day
 * New York lookback from just after midnight on 2026-03-09 lands on March 7
 * instead of March 8, and from late on 2026-11-01 it lands on November 1 instead
 * of October 31, which silently adds a metric date to the window or drops one.
 *
 * Stepping the CALENDAR instead is exact by construction: the zone decides which
 * date the instant is, and the count is then applied to that date, so no
 * duration is ever converted into a number of days.
 *
 * Degrades the same way the rest of this module does: an unusable zone falls
 * back to the UTC date, and an unusable input comes back unchanged.
 */
export function isoDateDaysBeforeInTimeZone(iso: string, days: number, timeZone: string): string {
  return shiftIsoCalendarDate(formatIsoDateInTimeZone(iso, timeZone), -days)
}

const HOURS_PER_DAY = 24
const ONE_DAY_MS = 24 * 60 * 60 * 1_000

/**
 * Does the wall clock in the formatter's zone ever read exactly
 * `year-month-day hour:00:00`?
 *
 * A local wall-clock time is not guaranteed to exist. On the day a zone springs
 * forward, the clock jumps over a span of local time that no instant maps to.
 * The test is a round trip: guess the instant by removing the zone's offset
 * from the wall time, then ask the zone what that instant actually reads as. A
 * skipped wall time never reads back as itself.
 *
 * The offset has to be sampled a day to either side rather than at the wall
 * time itself, because near a transition the "wrong" side's offset is what
 * lands on the right instant. Both are tried, and a match on either proves
 * existence.
 */
function localHourExists(
  format: Intl.DateTimeFormat,
  year: number,
  month: number,
  day: number,
  hour: number,
): boolean {
  const asIfUtcMs = Date.UTC(year, month - 1, day, hour)
  for (const probeMs of [asIfUtcMs - ONE_DAY_MS, asIfUtcMs + ONE_DAY_MS]) {
    const probeClock = readZonedClock(format, new Date(probeMs))
    if (!probeClock) continue
    const offsetMs = Date.UTC(
      probeClock.year,
      probeClock.month - 1,
      probeClock.day,
      probeClock.hour,
      probeClock.minute,
      probeClock.second,
    ) - probeMs
    const candidate = readZonedClock(format, new Date(asIfUtcMs - offsetMs))
    if (!candidate) continue
    if (
      candidate.year === year && candidate.month === month && candidate.day === day
      && candidate.hour === hour && candidate.minute === 0 && candidate.second === 0
    ) return true
  }
  return false
}

/**
 * `YYYY-MM-DDTHH` for the start of the calendar day `isoDate` as the wall clock
 * in `timeZone` actually runs it: the day's first local hour that EXISTS.
 *
 * Almost always `${isoDate}T00`. It is not in a zone whose daylight-saving
 * transition happens AT midnight, where the clock goes straight from 23:59:59
 * to 01:00:00 and local hour 00 never occurs on that one day of the year
 * (America/Santiago and America/Havana both do this; the set is not fixed, so
 * it is derived from the zone rather than listed). Naming that hour to a third
 * party asks about a wall-clock time its own calendar does not contain, and
 * nothing in the request says what should happen to it. Walking forward to the
 * first hour that does exist asks for the day the zone really has.
 *
 * Degrades to `${isoDate}T00` on an unusable date or zone, and on the rare
 * whole day a zone skips (a date-line move), for the same reason the rest of
 * this module degrades: a window boundary must not take the request down.
 */
export function startOfDayHourInTimeZone(isoDate: string, timeZone: string): string {
  const hourBoundary = (hour: number): string => `${isoDate}T${String(hour).padStart(2, '0')}`
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate)
  if (!match?.[1] || !match[2] || !match[3]) return hourBoundary(0)
  const year = Number(match[1])
  const month = Number(match[2])
  const day = Number(match[3])
  try {
    const format = zonedClockFormat(timeZone)
    for (let hour = 0; hour < HOURS_PER_DAY; hour += 1) {
      if (localHourExists(format, year, month, day, hour)) return hourBoundary(hour)
    }
    return hourBoundary(0)
  } catch {
    return hourBoundary(0)
  }
}

/**
 * `YYYY-MM-DDTHH` for where the calendar day AFTER `isoDate` starts on the wall
 * clock in `timeZone`. This is the EXCLUSIVE upper edge of `isoDate` itself.
 *
 * Use it to say where a local day ENDS: whether a bucket is wholly inside a
 * window, how long a local day actually was, where the next one begins.
 *
 * NOT for the upper edge of a live request over the day currently in progress.
 * That edge is by definition in the future, and a third party may refuse it
 * outright rather than clamp it: the OpenAI Ads insights API answers
 * `400: time_ranges.end cannot be in the future`, which fails the whole call.
 * Bound such a request by the CURRENT day's start (`startOfDayHourInTimeZone`)
 * and read the open day some other way.
 *
 * The step is a CALENDAR step, never `+24h`: the local day a zone springs
 * forward on is 23 hours and the one it falls back on is 25, so adding a fixed
 * duration lands on the wrong date around a transition. Where the resulting day
 * actually starts is then resolved by `startOfDayHourInTimeZone`, which is hour
 * 00 except on the one day a year a zone that springs forward AT midnight has
 * no hour 00.
 *
 * Degrades the way the rest of this module does: an unusable date comes back as
 * its own hour 00 rather than throwing, so a window boundary never takes a read
 * down.
 */
export function startOfNextDayHourInTimeZone(isoDate: string, timeZone: string): string {
  return startOfDayHourInTimeZone(shiftIsoCalendarDate(isoDate, 1), timeZone)
}

/** Matches a date-only ISO calendar date with no time component, e.g. "2026-06-30". */
const DATE_ONLY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

/** A real calendar date, or a timestamp with seconds and `Z` or a `±HH:MM` offset. */
const ISO_INSTANT = z.union([z.iso.datetime({ offset: true }), z.iso.date()])

/**
 * Whether `value` names one instant without a guess: an ISO 8601 calendar
 * date (`2026-06-30`, that UTC day) or a timestamp with seconds and a zone
 * (`2026-06-30T14:00:00Z`, `2026-06-30T14:00:00+02:00`). `Date.parse` takes
 * more and guesses: `1` is 2001, `2026-02-30` is March 2, and a timestamp
 * with no zone is read in the server's local time.
 */
export function isIsoInstant(value: string): boolean {
  return ISO_INSTANT.safeParse(value).success
}

/**
 * Parse an ISO 8601 date or date-time into epoch milliseconds for use as an
 * INCLUSIVE upper bound on full-timestamp values. A date-only string (no time
 * component, parsed as UTC) is widened to the END of that UTC day
 * (`23:59:59.999`) so the whole day is included rather than just its midnight
 * instant; a date-time keeps its exact instant. Returns `null` when the input
 * cannot be parsed. The inclusive lower bound needs no helper — a date-only
 * value already parses to the day's start (`00:00:00`).
 */
export function parseInclusiveEndMs(iso: string): number | null {
  const ms = Date.parse(iso)
  if (Number.isNaN(ms)) return null
  return DATE_ONLY_PATTERN.test(iso) ? ms + 86_400_000 - 1 : ms
}

/**
 * Signed relative change from `baseline` to `current`, expressed as a ratio.
 * Returns null when either value is non-finite or the baseline is not positive,
 * because a relative change from zero or a negative baseline is undefined for
 * the count and rate metrics that consume this helper.
 */
export function relativeChangeRatio(current: number, baseline: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(baseline) || baseline <= 0) return null
  const ratio = (current - baseline) / baseline
  return Number.isFinite(ratio) ? ratio : null
}

/**
 * Signed relative change from `prior` to `current` in percent units (50 is
 * +50%), at the percent wire precision: 150 against 100 is
 * `50`, 4 against 3 is `33.333333`. Null when the change is undefined (see
 * `relativeChangeRatio`). Show it with `formatSignedPercent` or
 * `formatPercent(value, 'percent')`.
 */
export function deltaPercent(current: number, prior: number): number | null {
  const ratio = relativeChangeRatio(current, prior)
  return ratio === null ? null : roundRatio(ratio * 100, RatioUnits.percent)
}

/**
 * A signed percent through `formatPercent`: `+33.3%`, `-50.0%`, and `0%` with
 * no sign for no change. `unit` is the value's wire unit, as for
 * `formatPercent`.
 */
export function formatSignedPercent(value: number, unit: RatioUnit = RatioUnits.fraction): string {
  return `${value > 0 ? '+' : ''}${formatPercent(value, unit)}`
}

export type DeltaTone = 'positive' | 'negative' | 'neutral'

export function deltaTone(deltaPct: number | null): DeltaTone {
  if (deltaPct === null || deltaPct === 0) return 'neutral'
  return deltaPct > 0 ? 'positive' : 'negative'
}

/**
 * Smart-percent base threshold. When the PRIOR-window value is at least this
 * large, a delta is expressed as a percentage; below it, a raw rounded delta
 * is shown instead so a tiny base never produces a misleading percentage
 * (e.g. "+50%" off a base of 2). Same rule the Discord orchestrator uses.
 */
export const MIN_PCT_BASE = 30

export type PointDeltaDirection = 'up' | 'down' | 'none'

/**
 * A server rate delta as percentage points for a change line. Formats only:
 * the delta is the server's own `current - previous`. `unit` is the delta's
 * wire unit: a 0..1 `fraction` change (the default) or a change already in
 * 0..100 points (`percent`).
 *
 * A non-zero change below 0.05 points reads `<0.1`, so a real movement never
 * rounds to a misleading `0.0`. It rounds exactly like `formatPercent` (one
 * decimal, half up, float-safe) and keeps the trailing `.0` it keeps.
 */
export function formatPointDelta(delta: number, unit: RatioUnit = RatioUnits.fraction): { direction: PointDeltaDirection; magnitude: string } {
  const points = inPercentUnits(delta, unit)
  if (points === 0) return { direction: 'none', magnitude: '0' }
  return { direction: points > 0 ? 'up' : 'down', magnitude: formatTenthsMagnitude(points) }
}

/**
 * The size of a movement shown in tenths (percentage points, rank places),
 * unsigned: `2.0`, and `<0.1` for a real movement too small to show, never
 * `0.0` beside an arrow. Rounds half up like `formatPercent`; the caller owns
 * the direction and the unit.
 */
export function formatTenthsMagnitude(movement: number): string {
  const tenths = roundedTenths(Math.abs(movement))
  return tenths === 0 ? '<0.1' : tenths.toFixed(1)
}

/**
 * A server rate delta as signed percentage points, for a change with no words
 * around it: `+15.0 pts`, `-3.5 pts`, `+<0.1 pts`, or `0 pts`. Formats only,
 * rounding exactly like `formatPointDelta`; `unit` is the delta's wire unit.
 */
export function formatSignedPointDelta(delta: number, unit: RatioUnit = RatioUnits.fraction): string {
  const { direction, magnitude } = formatPointDelta(delta, unit)
  const sign = direction === 'up' ? '+' : direction === 'down' ? '-' : ''
  return `${sign}${magnitude} pts`
}

/**
 * Convert a compact `YYYYMMDD` calendar date to ISO `YYYY-MM-DD`.
 *
 * Google's reporting APIs return the `date` dimension in the compact form
 * while canonry stores and compares ISO dates everywhere. Values that are
 * already ISO (or any other shape) are returned unchanged, so this is safe to
 * apply to a mixed series and safe to re-apply.
 *
 * Pure string surgery — no Date construction, so no timezone can shift the day.
 */
export function compactDateToIso(value: string): string {
  if (value.length !== 8 || !/^\d{8}$/.test(value)) return value
  return `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
}

/**
 * Parse a GA4 rate metric that the contract bounds to 0..1.
 *
 * `parseOptionalMetric` accepts any finite number, so an out-of-range value
 * from GA4 would pass the client and only fail at the Zod boundary, throwing
 * instead of degrading. An out-of-range rate is not a usable measurement, so it
 * is reported as unavailable rather than as a wrong number or an exception.
 */
export function parseBoundedRate(value: number | null): number | null {
  if (value === null) return null
  return value >= 0 && value <= 1 ? value : null
}


/**
 * A project's market as people read it: "United States · English". A code the
 * runtime cannot name stays as written, and an empty value reads "Country" or
 * "Language", so the label never collapses to " · ".
 */
export function formatLocaleLabel(country: string, language: string): string {
  const region = country.trim()
  const lang = language.trim()
  const regionName = region.length === 2 ? localeDisplayName('region', region.toUpperCase()) : undefined
  const languageName = lang ? localeDisplayName('language', lang.toLowerCase()) : undefined
  return `${regionName ?? (region || 'Country')} · ${languageName ?? (lang || 'Language')}`
}

function localeDisplayName(type: 'region' | 'language', code: string): string | undefined {
  try {
    return new Intl.DisplayNames(['en'], { type }).of(code)
  } catch {
    return undefined
  }
}

/** A scheduled instant in its configured timezone, with an explicit zone label. */
export function formatZonedTimestamp(iso: string, timeZone = 'UTC'): string | null {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return null
  const options: Intl.DateTimeFormatOptions = {
    weekday: 'short', year: 'numeric', month: 'short', day: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  }
  try {
    return date.toLocaleString('en-US', { ...options, timeZone })
  } catch {
    return date.toLocaleString('en-US', { ...options, timeZone: 'UTC' })
  }
}

/**
 * An instant in a named time zone, in the dashboard's date style with the zone
 * named: "Oct 20, 8:15 AM UTC", and the year only outside the current one in
 * that zone ("Dec 31, 2025, 11:30 PM UTC"). No weekday, unlike
 * {@link formatZonedTimestamp}. An unknown zone falls back to UTC.
 */
export function formatZonedInstant(iso: string, timeZone = 'UTC', now: Date = new Date()): string | null {
  const date = new Date(iso)
  if (!Number.isFinite(date.getTime())) return null
  const zone = knownTimeZone(timeZone)
  const yearIn = (instant: Date) => new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric' }).format(instant)
  return date.toLocaleString('en-US', {
    timeZone: zone, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    ...(yearIn(date) === yearIn(now) ? {} : { year: 'numeric' }),
  })
}

function knownTimeZone(timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-US', { timeZone }).resolvedOptions().timeZone
  } catch {
    return 'UTC'
  }
}
