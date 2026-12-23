/**
 * Schedule preset resolution and cron validation utilities.
 * Lives in api-routes (not contracts) because these are runtime logic functions,
 * not shared data shapes.
 */

import { CronDate, CronExpressionParser } from 'cron-parser'
import { createTask, parse as parseCron, validate as nodeCronReads, validateDetailed } from 'node-cron'
import { calendarRecurrenceSchema, describeError, validationError, type CalendarRecurrence, type SchedulePreviewRequest, type SchedulePreviewDto } from '@canonry/canonry-contracts'
import { cronFields } from './cron-fields.js'

/**
 * Cadence for the traffic-sync schedule auto-created on connect, and the one
 * the doctor offers when none syncs the source. Every 30
 * minutes keeps each sync's window tight (well inside upstream log retention)
 * so the watermark never drifts far enough to wedge a pull. Operators can
 * retune via `canonry schedule set <project> --kind traffic-sync --cron ...`.
 */
export const TRAFFIC_SYNC_CRON = '*/30 * * * *'

const DAY_MAP: Record<string, string> = {
  sun: '0', mon: '1', tue: '2', wed: '3', thu: '4', fri: '5', sat: '6',
}

/**
 * Resolve a schedule preset string to a cron expression.
 *
 * Supported presets:
 *   daily        → 0 6 * * *
 *   weekly       → 0 6 * * 1
 *   twice-daily  → 0 6,18 * * *
 *   daily@HH     → 0 HH * * *
 *   weekly@DAY   → 0 6 * * DAY
 *   weekly@DAY@HH → 0 HH * * DAY
 */
export function resolvePreset(preset: string): string {
  if (preset === 'daily') return '0 6 * * *'
  if (preset === 'weekly') return '0 6 * * 1'
  if (preset === 'twice-daily') return '0 6,18 * * *'

  const dailyMatch = preset.match(/^daily@(\d{1,2})$/)
  if (dailyMatch) {
    const hour = parseInt(dailyMatch[1]!, 10)
    if (hour < 0 || hour > 23) throw new Error(`Invalid hour in preset: ${preset}`)
    return `0 ${hour} * * *`
  }

  const weeklyDayMatch = preset.match(/^weekly@([a-z]{3})$/)
  if (weeklyDayMatch) {
    const day = DAY_MAP[weeklyDayMatch[1]!]
    if (day === undefined) throw new Error(`Invalid day in preset: ${preset}`)
    return `0 6 * * ${day}`
  }

  const weeklyDayHourMatch = preset.match(/^weekly@([a-z]{3})@(\d{1,2})$/)
  if (weeklyDayHourMatch) {
    const day = DAY_MAP[weeklyDayHourMatch[1]!]
    const hour = parseInt(weeklyDayHourMatch[2]!, 10)
    if (day === undefined) throw new Error(`Invalid day in preset: ${preset}`)
    if (hour < 0 || hour > 23) throw new Error(`Invalid hour in preset: ${preset}`)
    return `0 ${hour} * * ${day}`
  }

  throw new Error(`Unknown schedule preset: ${preset}`)
}

/** Check the full five-field syntax and report the first unreadable field. */
export function validateCron(expr: string, onInvalid?: (field: string, value: string) => void): boolean {
  const parts = expr.trim().split(/\s+/)
  if (parts.length !== cronFields.length) {
    onInvalid?.('expression', expr)
    return false
  }
  for (const [i, { field, pattern }] of cronFields.entries()) {
    const value = parts[i]!
    if (!value.split(',').every(item => pattern.test(item))) {
      onInvalid?.(field, value)
      return false
    }
  }
  return true
}

/** Check whether a timezone identifier is valid using the Intl API. */
export function isValidTimezone(tz: string): boolean {
  try {
    Intl.DateTimeFormat(undefined, { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** Older predictions may use either day field or the wrong DST offset.
 * Start at the stored occurrence so a genuine missed run stays eligible. */
export function reconciledRunAt(schedule: ScheduleTiming & {
  nextRunAt: string | null
  createdAt?: string
  updatedAt?: string
  enabledAt?: string | null
  lastRunAt?: string | null
  calendarDispatch?: string | null
}): string | null {
  const { cronExpr, timezone, nextRunAt } = schedule
  if (!nextRunAt || schedule.recurrence) return nextRunAt
  // Ordinary UTC timers cannot have either legacy error. Keep their
  // persisted claim token, including timestamps written by older hosts.
  const fields = cronExpr.trim().split(/\s+/)
  if (timezone === 'UTC' && (fields[2] === '*' || fields[4] === '*')) return nextRunAt
  const last = schedule.lastRunAt ? Date.parse(schedule.lastRunAt) : 0
  const legacyLast = schedule.calendarDispatch === schedule.lastRunAt ? 0 : last
  let corrected = schedulerNextRun(cronExpr, timezone, new Date(nextRunAt), true, legacyLast)
  if (!corrected || timezone === 'UTC') return corrected
  const active = schedule.enabledAt ?? schedule.createdAt
  const floor = Math.max(last, active ? Date.parse(active) : 0, schedule.updatedAt ? Date.parse(schedule.updatedAt) : 0)
  const offset = (time: number) => new CronDate(time, timezone).getUTCOffset()
  // A legacy save in the first copy can predict tomorrow even though
  // an earlier wall minute is still ahead in the second copy.
  if (floor && floor < Date.parse(corrected)) {
    const fold = (offset(floor) - offset(floor + MS_PER_CALENDAR_DAY)) * 60_000
    if (fold > 0 && offset(floor + fold) < offset(floor)) {
      const pending = nextRunFromCron(cronExpr, timezone, new Date(floor))
      if (pending && pending < corrected && Date.parse(pending) <= floor + fold) corrected = pending
    }
  }
  const due = Date.parse(corrected)
  // A rollback may rewrite only the forecast to the second copy of a
  // minute. A timing edit keeps enabledAt, so the first copy must also
  // postdate the saved revision and any previous firing.
  if (due < Date.parse(nextRunAt) && due <= floor) return nextRunFromCron(cronExpr, timezone, new Date(floor))
  if (!legacyLast || due - last > MS_PER_CALENDAR_DAY) return corrected
  if (last >= due) return nextRunFromCron(cronExpr, timezone, new Date(last))
  // An older server could catch up the first copy of a repeated minute
  // and then save its second copy. Only unmarked firings are ambiguous.
  const before = offset(due - MS_PER_CALENDAR_DAY)
  const fold = (before - offset(due)) * 60_000
  const earlier = due - fold
  if (earlier <= last && offset(earlier) === before) {
    // The row keeps only the latest firing. A live one served its own
    // minute, and a catch-up served the saved forecast, which after one
    // outage is the first repeated minute. Close only that minute: closing
    // more would drop a minute that no server ran. After two old restarts
    // in the hour a minute can run twice, never more than the old server
    // alone would run it.
    let firstCopy = earlier
    let clocksBack = due
    while (clocksBack - firstCopy > 60_000) {
      const middle = firstCopy + Math.floor((clocksBack - firstCopy) / 120_000) * 60_000
      if (offset(middle) === before) firstCopy = middle
      else clocksBack = middle
    }
    const firstRepeated = nextRunFromCron(cronExpr, timezone, new Date(clocksBack - 1))
    return firstRepeated === corrected ? nextRunFromCron(cronExpr, timezone, new Date(due)) : corrected
  }
  return corrected
}

/** The same matcher governs live execution, preview and historical dates. */
export function nextRunFromCron(cronExpr: string, timezone: string, from?: Date): string | null {
  return schedulerNextRun(cronExpr, timezone, from)
}

/**
 * Whether the scheduler can run this cron in this timezone. It registers a
 * cron with node-cron's `schedule`, which needs node-cron to read the
 * expression, a timezone Intl knows, and a time the cron matches within the
 * next hundred years; it throws for a cron it reads but never matches
 * (`0 0 1-7 * 1#5`: no fifth Monday falls on days 1 to 7). The task created to
 * ask is never started, so it sets no timer, and it is destroyed at once.
 */
export function schedulerRunsCron(cronExpr: string, timezone: string): boolean {
  return schedulerNextRun(cronExpr, timezone) !== null
}

function schedulerNextRun(cronExpr: string, timezone: string, from?: Date, inclusive = false, legacyLast = 0): string | null {
  if (!nodeCronReads(cronExpr) || !isValidTimezone(timezone)) return null
  let task: ReturnType<typeof createTask>
  try {
    task = createTask(cronExpr, () => undefined, { timezone })
  } catch {
    return null
  }
  try {
    const next = task.getNextRuns(1)[0]
    if (!next) return null
    if (!from && timezone === 'UTC') return next.toISOString()
    const reference = from ?? new Date()
    const local = new CronDate(reference, timezone)
    const wallTime = (date: CronDate) => date.getTime() + date.getUTCOffset() * 60_000
    const start = wallTime(local)
    // Before a backward transition an earlier wall minute can still be
    // ahead in UTC. Include the repeated interval, then compare instants.
    const tomorrow = new CronDate(reference.getTime() + MS_PER_CALENDAR_DAY, timezone)
    const fold = Math.max(0, local.getUTCOffset() - tomorrow.getUTCOffset()) * 60_000
    if (!from && !fold) return next.toISOString()
    // Enumerate local minutes in UTC, even when the zone has a gap or fold.
    const fields = parseCron(cronExpr)
    const list = (values: (string | number)[]) => [...new Set(values)].join(',')
    const days = fields.dayOfMonth.every(day => typeof day === 'number') ? list(fields.dayOfMonth) : '*'
    const times = [list(fields.minute), list(fields.hour), days, list(fields.month), '*'].join(' ')
    // An old writer may already have served minutes before its saved
    // prediction in the first copy. Do not reopen them on upgrade.
    const lookBack = legacyLast >= reference.getTime() - fold ? 0 : fold
    const currentDate = new Date(start - lookBack - (inclusive ? 1 : 0))
    const candidates = CronExpressionParser.parse(times, { currentDate, tz: 'UTC' })
    for (let i = 0; i < 366 * 100; i++) {
      const minute = candidates.next()
      const wall = minute.getTime()
      // Like node-cron, try the offset at the wall minute read as UTC
      // first. This picks one instant in a fold and skips nonexistent times.
      const offset = new CronDate(wall, timezone).getUTCOffset()
      let fire = new CronDate(wall - offset * 60_000, timezone)
      if (wallTime(fire) !== wall) fire = new CronDate(wall - fire.getUTCOffset() * 60_000, timezone)
      if (wallTime(fire) !== wall) continue
      if (task.match(fire.toDate())) {
        if (fire.getTime() > reference.getTime() || (inclusive && wall === start)) return fire.toISOString()
        continue
      }
      // Skip rejected local dates as a unit even for an every-minute timer.
      minute.setEndOfDay()
      candidates.reset(minute)
    }
    return null
  } catch {
    return null
  } finally {
    // Teardown of a task that never started; a throw here must not replace the answer.
    try { void task.destroy() } catch { /* nothing was scheduled to undo */ }
  }
}

const CRON_FORMAT_STEP = 'Separate its five fields with single spaces, and write each as `*`, a number, a range (`1-5`) or a list (`1,15`), with a step only after `*` or a range (`*/15`), on dates that exist.'
const CRON_TIMEZONE_STEP = 'Use an IANA timezone name, such as `UTC` or `America/New_York`.'
const CRON_MATCH_STEP = 'Change a field so some time matches: the scheduler runs a cron only on days that match both its day of month and its day of week, and only at times that exist in its timezone.'
const CRON_FIELD_LABELS: Readonly<Record<string, string>> = {
  minute: 'minute field',
  hour: 'hour field',
  dayOfMonth: 'day-of-month field',
  month: 'month field',
  dayOfWeek: 'day-of-week field',
}

/** Why the scheduler would not run a cron: an error message, and the details a refusal carries. */
export interface SchedulerCronRefusal {
  message: string
  details: {
    reason: 'cron-unreadable' | 'cron-never-runs' | 'timezone-unknown'
    cron: string
    remediation: string
    [fact: string]: unknown
  }
}

/** Grade stored rows with the scheduler itself, including legacy syntax. */
export function schedulerCronRefusal(cronExpr: string, timezone: string): SchedulerCronRefusal | null {
  if (!isValidTimezone(timezone)) {
    return {
      message: `The scheduler does not know the timezone \`${timezone}\` of cron \`${cronExpr}\`. ${CRON_TIMEZONE_STEP}`,
      details: { reason: 'timezone-unknown', cron: cronExpr, timezone, remediation: CRON_TIMEZONE_STEP },
    }
  }
  if (schedulerRunsCron(cronExpr, timezone)) return null
  const read = validateDetailed(cronExpr)
  if (read.valid) {
    return {
      message: `Cron \`${cronExpr}\` never runs in ${timezone}: no time matches all of its fields. ${CRON_MATCH_STEP}`,
      details: { reason: 'cron-never-runs', cron: cronExpr, timezone, remediation: CRON_MATCH_STEP },
    }
  }
  return unreadableCron(cronExpr, read.errors[0])
}

function unreadableCron(cronExpr: string, refused?: { field: string; value?: string }): SchedulerCronRefusal {
  const label = refused && refused.value !== undefined ? CRON_FIELD_LABELS[refused.field] : undefined
  return {
    message: label
      ? `The scheduler cannot read the ${label} \`${refused!.value}\` in cron \`${cronExpr}\`. ${CRON_FORMAT_STEP}`
      : `The scheduler cannot read cron \`${cronExpr}\`. ${CRON_FORMAT_STEP}`,
    details: {
      reason: 'cron-unreadable',
      cron: cronExpr,
      ...(label ? { field: refused!.field, value: refused!.value } : {}),
      remediation: CRON_FORMAT_STEP,
    },
  }
}

/** A stored calendar as this version reads it, or null when it cannot: another version may have saved fields this one refuses. */
export function calendarRecurrence(stored: unknown): CalendarRecurrence | null {
  return calendarRecurrenceSchema.safeParse(stored).data ?? null
}

const CALENDAR_FORMAT_STEP = 'It takes only a whole number of days from 1 to 3650, a start date (`2026-01-31`) and a time (`06:00`).'

/** Why the scheduler never fires a stored calendar, or null when it does. The zone comes first, as for a cron: no other fix helps until it is known. */
function calendarRefusalReason(zoneKnown: boolean, readable: boolean, hasNextDate: boolean): 'timezone-unknown' | 'calendar-unreadable' | 'calendar-never-runs' | null {
  if (!zoneKnown) return 'timezone-unknown'
  if (!readable) return 'calendar-unreadable'
  return hasNextDate ? null : 'calendar-never-runs'
}

/** Why the scheduler never fires a stored schedule, whichever timing it holds. */
export interface SchedulerRefusal {
  reason: SchedulerCronRefusal['details']['reason'] | NonNullable<ReturnType<typeof calendarRefusalReason>>
  message: string
}

/**
 * Null when the scheduler fires this stored schedule (packages/canonry/src/scheduler.ts).
 * It logs `calendar.invalid` for a calendar the strict schema refuses, and
 * registers one in a timezone it does not know, which then never fires.
 * `schedule-cron-scheduler-parity.test.ts` holds this and the scheduler together.
 */
export function schedulerRefusal({ cronExpr, timezone, recurrence }: { cronExpr: string; timezone: string; recurrence?: unknown }): SchedulerRefusal | null {
  if (!recurrence) {
    const refusal = schedulerCronRefusal(cronExpr, timezone)
    return refusal && { reason: refusal.details.reason, message: refusal.message }
  }
  const calendar = calendarRecurrence(recurrence)
  const reason = calendarRefusalReason(isValidTimezone(timezone), calendar !== null, calendar !== null && nextRunFromRecurrence(calendar, timezone) !== null)
  switch (reason) {
    case null: return null
    case 'timezone-unknown': return { reason, message: `The scheduler does not know the timezone \`${timezone}\`. ${CRON_TIMEZONE_STEP}` }
    case 'calendar-unreadable': return { reason, message: `The scheduler cannot read the stored calendar. ${CALENDAR_FORMAT_STEP}` }
    case 'calendar-never-runs': return { reason, message: `None of the calendar's coming dates has that time in ${timezone}. Choose another time.` }
  }
}

/** A pause can retain the stored expression even if today's syntax rules reject it. */
export function assertScheduleCron(cronExpr: string, timezone: string, enabled: boolean, storedCron?: string): void {
  if (!enabled && cronExpr === storedCron) return
  validateCron(cronExpr, (field, value) => {
    const refusal = unreadableCron(cronExpr, { field, value })
    throw validationError(refusal.message, refusal.details)
  })
  if (!enabled) return
  const refusal = schedulerCronRefusal(cronExpr, timezone)
  if (refusal) throw validationError(refusal.message, refusal.details)
}


export interface ScheduleTiming {
  cronExpr: string
  timezone: string
  recurrence?: CalendarRecurrence | null
}

const MS_PER_CALENDAR_DAY = 24 * 60 * 60 * 1000

function calendarOrdinal(date: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return null
  const parsed = new Date(`${date}T00:00:00.000Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== date) return null
  return Math.floor(parsed.getTime() / MS_PER_CALENDAR_DAY)
}

function dateFromOrdinal(ordinal: number): string | null {
  const date = new Date(ordinal * MS_PER_CALENDAR_DAY)
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10)
}

/** Date.UTC treats years 0..99 as 1900..1999; calendar anchors do not. */
function utcMillis(year: number, month: number, day: number, hour = 0, minute = 0): number {
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  date.setUTCHours(hour, minute, 0, 0)
  return date.getTime()
}

interface ZonedParts {
  year: number
  month: number
  day: number
  hour: number
  minute: number
}

function zonedParts(instant: Date, timezone: string): ZonedParts | null {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).formatToParts(instant)
    const values = Object.fromEntries(parts
      .filter(part => part.type !== 'literal')
      .map(part => [part.type, Number(part.value)]))
    const { year, month, day, hour, minute } = values
    return Number.isInteger(year) && Number.isInteger(month) && Number.isInteger(day)
      && Number.isInteger(hour) && Number.isInteger(minute)
      ? { year: year!, month: month!, day: day!, hour: hour!, minute: minute! }
      : null
  } catch {
    return null
  }
}

function recurrenceDate(recurrence: CalendarRecurrence, timezone: string, ordinal: number): Date | null {
  const date = dateFromOrdinal(ordinal)
  if (!date || !/^\d{2}:\d{2}$/.test(recurrence.time)) return null
  const [year, month, day] = date.split('-').map(Number)
  const [hour, minute] = recurrence.time.split(':').map(Number)
  if ([year, month, day, hour, minute].some(value => value === undefined || Number.isNaN(value))) return null
  const localAsUtc = utcMillis(year!, month!, day!, hour!, minute!)
  const offsets = new Set<number>()
  for (const hours of [-36, -24, -12, 0, 12, 24, 36]) {
    const probe = new Date(localAsUtc + hours * 60 * 60 * 1000)
    const local = zonedParts(probe, timezone)
    if (!local) continue
    offsets.add(utcMillis(local.year, local.month, local.day, local.hour, local.minute) - probe.getTime())
  }
  const matches = [...offsets]
    .map(offset => new Date(localAsUtc - offset))
    .filter(candidate => {
      const local = zonedParts(candidate, timezone)
      return local?.year === year && local.month === month && local.day === day && local.hour === hour && local.minute === minute
    })
  return matches.length ? new Date(Math.min(...matches.map(candidate => candidate.getTime()))) : null
}

/** Return the next anchored calendar occurrence strictly after `from`. */
export function nextRunFromRecurrence(
  recurrence: CalendarRecurrence,
  timezone: string,
  from: Date = new Date(),
): string | null {
  if (!Number.isInteger(recurrence.everyDays) || recurrence.everyDays < 1 || recurrence.everyDays > 3650 || !isValidTimezone(timezone)) return null
  const anchor = calendarOrdinal(recurrence.startDate)
  if (anchor === null || !/^\d{2}:\d{2}$/.test(recurrence.time)) return null
  const [hour, minute] = recurrence.time.split(':').map(Number)
  if (hour === undefined || minute === undefined || hour > 23 || minute > 59) return null
  const local = zonedParts(from, timezone)
  const localOrdinal = local
    ? calendarOrdinal(`${String(local.year).padStart(4, '0')}-${String(local.month).padStart(2, '0')}-${String(local.day).padStart(2, '0')}`)
    : null
  if (localOrdinal === null) return null
  let occurrenceIndex = Math.max(0, Math.floor((localOrdinal - anchor) / recurrence.everyDays))
  // A spring-forward gap has no matching instant. Skip that slot while retaining
  // the recurrence's original N-day phase; bound retries for corrupt input.
  for (let attempts = 0; attempts < 8; attempts += 1, occurrenceIndex += 1) {
    const occurrence = recurrenceDate(recurrence, timezone, anchor + occurrenceIndex * recurrence.everyDays)
    if (occurrence && occurrence > from) return occurrence.toISOString()
  }
  return null
}

/** Resolve the next run for either a legacy cron row or a calendar recurrence. */
export function nextRunFromSchedule(schedule: ScheduleTiming, from?: Date): string | null {
  return schedule.recurrence
    ? nextRunFromRecurrence(schedule.recurrence, schedule.timezone, from)
    : nextRunFromCron(schedule.cronExpr, schedule.timezone, from)
}

/**
 * The saved next run, when it is the first one planned since `lastAt`: nothing fired since then. Moving
 * the time saves a new one, while the new timing alone would name days before the move.
 */
export function savedRunSince(schedule: { lastRunAt: string | null; nextRunAt: string | null }, lastAt: string | null): string | null {
  const last = Date.parse(lastAt ?? '')
  const fired = Date.parse(schedule.lastRunAt ?? '') > last
  return !fired && schedule.nextRunAt && Date.parse(schedule.nextRunAt) > last ? schedule.nextRunAt : null
}

/**
 * When the first run planned since `lastAt` was or is due, or since the schedule was switched on when
 * that came later. Null for a schedule the scheduler cannot run.
 */
export function firstDueSince(
  schedule: ScheduleTiming & { createdAt: string; enabledAt: string | null; lastRunAt: string | null; nextRunAt: string | null },
  lastAt: string | null,
): string | null {
  if (schedulerRefusal(schedule)) return null
  const saved = savedRunSince(schedule, lastAt)
  if (saved) return saved
  const since = [lastAt, schedule.enabledAt, schedule.createdAt].map(at => Date.parse(at ?? '')).filter(Number.isFinite)
  return nextRunFromSchedule(schedule, since.length > 0 ? new Date(Math.max(...since)) : undefined)
}

/** One timing resolver for both review and persistence; no scheduling or provider side effects. */
export function previewScheduleTiming(input: SchedulePreviewRequest, { requireFuture = true, storedCron }: { requireFuture?: boolean; storedCron?: string } = {}): SchedulePreviewDto {
  if (!isValidTimezone(input.timezone)) throw validationError(`Invalid timezone: ${input.timezone}`)
  let cronExpr = ''
  if (!input.recurrence) {
    if (input.preset) {
      try { cronExpr = resolvePreset(input.preset) }
      catch (error) { throw validationError(describeError(error)) }
    } else {
      cronExpr = input.cron ?? ''
    }
    assertScheduleCron(cronExpr, input.timezone, requireFuture, storedCron)
  }
  const nextRunAt = requireFuture ? nextRunFromSchedule({ cronExpr, timezone: input.timezone, recurrence: input.recurrence }) : null
  if (requireFuture && input.recurrence && !nextRunAt) throw validationError('Calendar recurrence has no valid future occurrence')
  return { cronExpr, recurrence: input.recurrence ?? null, timezone: input.timezone, nextRunAt }
}
