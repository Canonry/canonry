import fs from 'node:fs'
import { afterEach, test, expect, vi } from 'vitest'

afterEach(() => vi.useRealTimers())
import { createTask } from 'node-cron'
import { resolvePreset, validateCron, isValidTimezone, nextRunFromCron, nextRunFromRecurrence, nextRunFromSchedule } from '../src/schedule-utils.js'

// --- resolvePreset ---

test('resolvePreset maps daily to 6am UTC cron', () => {
  expect(resolvePreset('daily')).toBe('0 6 * * *')
})

test('resolvePreset maps weekly to Monday 6am UTC', () => {
  expect(resolvePreset('weekly')).toBe('0 6 * * 1')
})

test('resolvePreset maps twice-daily to 6am and 6pm', () => {
  expect(resolvePreset('twice-daily')).toBe('0 6,18 * * *')
})

test('resolvePreset maps daily@14 to 2pm UTC', () => {
  expect(resolvePreset('daily@14')).toBe('0 14 * * *')
})

test('resolvePreset maps weekly@fri to Friday 6am', () => {
  expect(resolvePreset('weekly@fri')).toBe('0 6 * * 5')
})

test('resolvePreset maps weekly@fri@14 to Friday 2pm', () => {
  expect(resolvePreset('weekly@fri@14')).toBe('0 14 * * 5')
})

test('resolvePreset throws for unknown preset', () => {
  expect(() => resolvePreset('hourly')).toThrow(/Unknown schedule preset/)
})

test('resolvePreset throws for invalid hour', () => {
  expect(() => resolvePreset('daily@25')).toThrow(/Invalid hour/)
})

test('resolvePreset throws for invalid day', () => {
  expect(() => resolvePreset('weekly@xyz')).toThrow(/Invalid day/)
})

// --- validateCron ---

test('validateCron accepts standard 5-field cron', () => {
  expect(validateCron('0 6 * * *')).toBe(true)
  expect(validateCron('*/5 * * * *')).toBe(true)
  expect(validateCron('0 0 1 1 0')).toBe(true)
  expect(validateCron('0 6,18 * * *')).toBe(true)
  expect(validateCron('0 6 * * 1-5')).toBe(true)
})

test('validateCron rejects invalid cron expressions', () => {
  expect(validateCron('invalid')).toBe(false)
  expect(validateCron('* * *')).toBe(false)
  expect(validateCron('60 * * * *')).toBe(false)
  expect(validateCron('* 25 * * *')).toBe(false)
})

// --- isValidTimezone ---

test('isValidTimezone accepts known IANA timezone', () => {
  expect(isValidTimezone('UTC')).toBe(true)
  expect(isValidTimezone('America/New_York')).toBe(true)
  expect(isValidTimezone('Europe/London')).toBe(true)
})

test('isValidTimezone rejects invalid timezone strings', () => {
  expect(isValidTimezone('not/a-zone')).toBe(false)
  expect(isValidTimezone('')).toBe(false)
  expect(isValidTimezone('GMT+25')).toBe(false)
})

// --- nextRunFromCron ---
// Anchor: 2026-06-01T15:33:00Z is a Monday afternoon.

test('nextRunFromCron resolves a weekday cron to the NEXT matching weekday (node-cron getNextRun regression)', () => {
  // node-cron 4.2's getNextRun() gave 2029-01-01 for `0 6 * * 1` here (the
  // next Jan-1-on-a-Monday). The correct answer is the upcoming Monday 06:00.
  expect(nextRunFromCron('0 6 * * 1', 'UTC', new Date('2026-06-01T15:33:00Z')))
    .toBe('2026-06-08T06:00:00.000Z')
})

test('nextRunFromCron resolves a Sunday cron correctly', () => {
  // node-cron 4.2 gave 2034-01-01 for `0 6 * * 0`; the correct answer is the
  // upcoming Sunday 06:00.
  expect(nextRunFromCron('0 6 * * 0', 'UTC', new Date('2026-06-01T15:33:00Z')))
    .toBe('2026-06-07T06:00:00.000Z')
})

test('nextRunFromCron resolves a daily cron to tomorrow when today has passed', () => {
  expect(nextRunFromCron('0 6 * * *', 'UTC', new Date('2026-06-01T15:33:00Z')))
    .toBe('2026-06-02T06:00:00.000Z')
})

test('nextRunFromCron returns the same-day slot when it is still ahead', () => {
  // Monday 05:00, cron fires Monday 06:00 — the next run is later today.
  expect(nextRunFromCron('0 6 * * 1', 'UTC', new Date('2026-06-01T05:00:00Z')))
    .toBe('2026-06-01T06:00:00.000Z')
})

test('nextRunFromCron interprets the cron in the supplied timezone', () => {
  // 06:00 America/New_York (EDT, UTC-4) on 2026-06-02 == 10:00 UTC. From
  // 11:33 EDT, today's 06:00 ET has passed, so the next run is tomorrow.
  expect(nextRunFromCron('0 6 * * *', 'America/New_York', new Date('2026-06-01T15:33:00Z')))
    .toBe('2026-06-02T10:00:00.000Z')
})

test('nextRunFromCron returns null for an unparseable expression', () => {
  expect(nextRunFromCron('not a cron', 'UTC', new Date('2026-06-01T15:33:00Z'))).toBeNull()
})

test('nextRunFromCron returns null for an invalid timezone', () => {
  expect(nextRunFromCron('0 6 * * *', 'not/a-zone', new Date('2026-06-01T15:33:00Z'))).toBeNull()
})

test('nextRunFromCron gives the run strictly after the given instant', () => {
  expect(nextRunFromCron('0 6 * * *', 'UTC', new Date('2026-12-17T05:59:59.999Z'))).toBe('2026-12-17T06:00:00.000Z')
  expect(nextRunFromCron('0 6 * * *', 'UTC', new Date('2026-12-17T06:00:00.000Z'))).toBe('2026-12-18T06:00:00.000Z')
  expect(nextRunFromCron('0 6 * * *', 'UTC', new Date('2026-12-17T06:00:00.500Z'))).toBe('2026-12-18T06:00:00.000Z')
})

// The time the scheduler fires each cron next. node-cron 4.6's runner arms a
// timer for its matcher's next match. Each time here was also found by testing
// every minute with node-cron's `match`, except in the hour New York repeats on
// 2027-11-07: the matcher skips that hour, so the scheduler does. The comments
// give what the previous parser, cron-parser, stored.
test.each([
  // Both day fields must match (cron-parser: either, 2026-12-21).
  ['0 7 1-7 * 1', 'UTC', '2026-12-16T12:00:00Z', '2027-01-04T07:00:00.000Z'],
  ['0 22-6 1 * 1', 'UTC', '2026-12-16T12:00:00Z', '2027-02-01T00:00:00.000Z'],
  // The weekday nearest the 2nd, a value listed twice, and a range that
  // overlaps another (cron-parser: none).
  ['0 7 2W * *', 'UTC', '2026-12-16T12:00:00Z', '2027-01-01T07:00:00.000Z'],
  ['0 7,7 2 * *', 'UTC', '2026-12-16T12:00:00Z', '2027-01-02T07:00:00.000Z'],
  ['0 22-6,0 * * *', 'UTC', '2026-12-16T12:00:00Z', '2026-12-16T22:00:00.000Z'],
  // The last day, the second Monday, and February 29.
  ['0 7 L * *', 'UTC', '2026-12-16T12:00:00Z', '2026-12-31T07:00:00.000Z'],
  ['0 7 * * 1#2', 'UTC', '2026-12-16T12:00:00Z', '2027-01-11T07:00:00.000Z'],
  ['0 0 29 2 *', 'UTC', '2026-12-16T12:00:00Z', '2028-02-29T00:00:00.000Z'],
  // 02:00 does not exist in Berlin that night, so the next listed hour, 04:00 (cron-parser: 03:00).
  ['0 22-6/2 * * *', 'Europe/Berlin', '2027-03-28T00:30:00Z', '2027-03-28T02:00:00.000Z'],
  // 02:30 does not exist in New York that night, so no run that day (cron-parser: 03:30 that day).
  ['30 2 * * *', 'America/New_York', '2027-03-14T06:30:00Z', '2027-03-15T06:30:00.000Z'],
  // New York repeats 01:00 to 02:00 that night, and the repeat is skipped (cron-parser: 01:00 EST).
  ['*/30 * * * *', 'America/New_York', '2027-11-07T05:30:00Z', '2027-11-07T07:00:00.000Z'],
])('nextRunFromCron gives %s in %s, from %s, the time the scheduler fires it next', (cron, timezone, from, expected) => {
  expect(nextRunFromCron(cron, timezone, new Date(from))).toBe(expected)
})

test('nextRunFromCron gives no next run for a cron no time matches', () => {
  // No fifth Monday falls on days 1 to 7 (cron-parser: 2027-01-01, a day in the range).
  expect(nextRunFromCron('0 0 1-7 * 1#5', 'UTC', new Date('2026-12-16T12:00:00Z'))).toBeNull()
  // node-cron refuses February 31 outright.
  expect(nextRunFromCron('0 0 31 2 *', 'UTC', new Date('2026-12-16T12:00:00Z'))).toBeNull()
})

// node-cron gives its matcher's next match only from the current time
// (`getNextRuns`); nextRunFromCron asks the same matcher from any instant.
// With the clock set to that instant the two must agree, so an upgrade that
// moves the matcher fails here rather than leaving every next run empty.
test('nextRunFromCron agrees with node-cron across crons, zones and instants', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  const crons = ['0 6 * * *', '0 6 * * 1', '0 6,18 * * *', '*/30 * * * *', '30 2 * * *', '30 12 * * *', '0 7 1-7 * 1', '0 7 2W * *', '0 7 L * *', '0 7 * * 5#3', '*/30 22-6 * * *', '0 12 * * 5-1', '0 0 28-3 * *', '0 9 1 11-2 *', '0 22-6,0 * * *']
  const zones = ['UTC', 'America/New_York', 'Europe/Berlin', 'Australia/Sydney']
  // Mid-year and a year boundary, then the half hour before each change of
  // the clocks in 2027: New York forward and back, Europe forward and back,
  // and Sydney back (inside the hour it repeats) and forward.
  const instants = [
    '2026-06-01T15:33:00Z', '2026-12-31T23:45:00Z',
    '2027-03-14T06:30:00Z', '2027-11-07T05:30:00Z',
    '2027-03-28T00:30:00Z', '2027-10-31T00:30:00Z',
    '2027-04-03T15:30:00Z', '2027-10-02T15:30:00Z',
  ]
  const mismatches: string[] = []
  for (const cron of crons) {
    for (const timezone of zones) {
      for (const at of instants) {
        vi.setSystemTime(new Date(at))
        const task = createTask(cron, () => undefined, { timezone })
        try {
          const fires = task.getNextRuns(1)[0]!.toISOString()
          const stored = nextRunFromCron(cron, timezone, new Date(at))
          if (stored !== fires) mismatches.push(`${cron} in ${timezone} from ${at}: ${stored} against ${fires}`)
        } finally {
          void task.destroy()
        }
      }
    }
  }
  expect(mismatches).toEqual([])
})

// The published CLI bundles this code but loads node-cron from its own
// dependency, while these tests load it from this package. Both must pin the
// one version the parity test runs against.
test('pins node-cron exactly, to the same version in both packages that declare it', () => {
  const pin = (manifest: string) => (JSON.parse(fs.readFileSync(new URL(manifest, import.meta.url), 'utf-8')) as { dependencies: Record<string, string> }).dependencies['node-cron']
  const routes = pin('../package.json')
  expect(routes).toMatch(/^\d+\.\d+\.\d+$/)
  expect(pin('../../canonry/package.json')).toBe(routes)
})


// --- calendar recurrence ---

const fortnightlyNewYork = { everyDays: 14, startDate: '2026-09-23', time: '00:00' }

test('nextRunFromRecurrence never fires before its local calendar anchor', () => {
  expect(nextRunFromRecurrence(fortnightlyNewYork, 'America/New_York', new Date('2026-09-20T12:00:00.000Z')))
    .toBe('2026-09-23T04:00:00.000Z')
})

test('nextRunFromRecurrence keeps a fortnightly midnight wall time across DST', () => {
  expect(nextRunFromRecurrence(fortnightlyNewYork, 'America/New_York', new Date('2026-09-23T04:00:00.000Z')))
    .toBe('2026-10-07T04:00:00.000Z')
  expect(nextRunFromRecurrence(fortnightlyNewYork, 'America/New_York', new Date('2026-10-07T04:00:00.000Z')))
    .toBe('2026-10-21T04:00:00.000Z')
  expect(nextRunFromRecurrence(fortnightlyNewYork, 'America/New_York', new Date('2026-10-21T04:00:00.000Z')))
    .toBe('2026-11-04T05:00:00.000Z')
})

test('nextRunFromRecurrence follows calendar ordinals across a year boundary', () => {
  expect(nextRunFromRecurrence({ everyDays: 14, startDate: '2026-12-25', time: '00:00' }, 'America/New_York', new Date('2026-12-25T05:00:00.000Z')))
    .toBe('2027-01-08T05:00:00.000Z')
})

test('nextRunFromSchedule dispatches recurrence rows and retains legacy cron rows', () => {
  expect(nextRunFromSchedule({ cronExpr: '', timezone: 'America/New_York', recurrence: fortnightlyNewYork }, new Date('2026-10-21T04:00:00.000Z')))
    .toBe('2026-11-04T05:00:00.000Z')
  expect(nextRunFromSchedule({ cronExpr: '0 6 * * *', timezone: 'UTC' }, new Date('2026-06-01T15:33:00.000Z')))
    .toBe('2026-06-02T06:00:00.000Z')
})


test('nextRunFromRecurrence chooses the earlier offset for a fall-back wall-clock ambiguity', () => {
  expect(nextRunFromRecurrence({ everyDays: 14, startDate: '2026-11-01', time: '01:30' }, 'America/New_York', new Date('2026-10-30T00:00:00.000Z')))
    .toBe('2026-11-01T05:30:00.000Z')
})


test('nextRunFromRecurrence skips a nonexistent spring-forward wall time without changing its phase', () => {
  expect(nextRunFromRecurrence({ everyDays: 1, startDate: '2026-03-08', time: '02:30' }, 'America/New_York', new Date('2026-03-07T12:00:00.000Z')))
    .toBe('2026-03-09T06:30:00.000Z')
  expect(nextRunFromRecurrence({ everyDays: 14, startDate: '2026-02-22', time: '02:30' }, 'America/New_York', new Date('2026-03-01T00:00:00.000Z')))
    .toBe('2026-03-22T06:30:00.000Z')
})

test('nextRunFromRecurrence preserves years below 100 and rejects invalid bounds', () => {
  expect(nextRunFromRecurrence({ everyDays: 1, startDate: '0099-01-01', time: '00:00' }, 'UTC', new Date('0098-12-31T12:00:00.000Z')))
    .toBe('0099-01-01T00:00:00.000Z')
  expect(nextRunFromRecurrence({ everyDays: 3651, startDate: '2026-09-23', time: '00:00' }, 'UTC', new Date())).toBeNull()
  expect(nextRunFromRecurrence(fortnightlyNewYork, 'America/New_York', new Date('invalid'))).toBeNull()
})


test('nextRunFromRecurrence picks the same fall-back instant regardless of the host clock season', () => {
  const fold = { everyDays: 14, startDate: '2026-11-01', time: '01:30' }
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-01-15T00:00:00.000Z'))
  expect(nextRunFromRecurrence(fold, 'America/New_York')).toBe('2026-11-01T05:30:00.000Z')
  vi.setSystemTime(new Date('2026-07-15T00:00:00.000Z'))
  expect(nextRunFromRecurrence(fold, 'America/New_York')).toBe('2026-11-01T05:30:00.000Z')
})
