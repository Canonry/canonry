import { afterEach, test, expect, vi } from 'vitest'

afterEach(() => vi.useRealTimers())
import { createTask } from 'node-cron'
import { previewScheduleTiming, reconciledRunAt, resolvePreset, validateCron, isValidTimezone, nextRunFromCron, nextRunFromRecurrence, nextRunFromSchedule } from '../src/schedule-utils.js'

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
  expect(validateCron('05,15-45/10 22-6/2 15W 01,12 1#5,5L')).toBe(true)
})

test('validateCron rejects invalid cron expressions', () => {
  expect(validateCron('invalid')).toBe(false)
  expect(validateCron('* * *')).toBe(false)
  expect(validateCron('60 * * * *')).toBe(false)
  expect(validateCron('* 25 * * *')).toBe(false)
  expect(['1e2', '1-2.5', '*/2junk', '0,+2', '*/0', '5/15', '1#2'].filter(field => validateCron(`${field} * * * *`))).toEqual([])
  const cron = '*/2junk * * * *'
  const timing = { cron, timezone: 'UTC' }
  expect(() => previewScheduleTiming(timing, { requireFuture: false, storedCron: '*/2 * * * *' }))
    .toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR', details: expect.objectContaining({ reason: 'cron-unreadable', field: 'minute' }) }))
  expect(previewScheduleTiming(timing, { requireFuture: false, storedCron: cron }).nextRunAt).toBeNull()
  expect(() => previewScheduleTiming(timing, { storedCron: cron })).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }))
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
  // node-cron@4's getNextRun() returns 2029-01-01 for `0 6 * * 1` here (the
  // next Jan-1-on-a-Monday). The correct answer is the upcoming Monday 06:00.
  expect(nextRunFromCron('0 6 * * 1', 'UTC', new Date('2026-06-01T15:33:00Z')))
    .toBe('2026-06-08T06:00:00.000Z')
})

test('a first-Monday forecast requires both day fields in the scheduled timezone', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-08-31T21:00:00Z'))
  const cron = '0 4 1-7 * 1'
  expect(previewScheduleTiming({ cron, timezone: 'UTC' }).nextRunAt).toBe('2026-09-07T04:00:00.000Z')
  // Midnight Monday in Tokyo still falls on Sunday in UTC.
  expect(nextRunFromCron('0 0 1-7 * 1', 'Asia/Tokyo', new Date('2026-09-01T00:00:00Z')))
    .toBe('2026-09-06T15:00:00.000Z')
  expect(nextRunFromCron(cron, 'UTC', new Date('2026-09-07T04:00:00Z'))).toBe('2026-10-05T04:00:00.000Z')
  // 02:30 falls in the spring gap. The same Sunday still has a 04:30.
  expect(nextRunFromCron('30 2,4 8 * 0', 'America/New_York', new Date('2026-03-08T05:01:00Z')))
    .toBe('2026-03-08T08:30:00.000Z')
  expect(nextRunFromCron('* * 1-7 * 1', 'UTC', new Date('2026-09-01T00:00:00Z')))
    .toBe('2026-09-07T00:00:00.000Z')
})

test('nextRunFromCron resolves a Sunday cron correctly', () => {
  // node-cron@4 returns 2034-01-01 for `0 6 * * 0`; the correct answer is the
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

// The scheduler (node-cron) runs a range that wraps past the end of its field,
// such as 22-6 for 22:00 through 06:00. cron-parser refuses one, which left the
// stored next run empty, so the dashboard showed no next run and could not save it.
test.each([
  ['*/30 22-6 * * *', 'UTC'],
  ['0 22-6/2 * * *', 'America/New_York'],
  ['0 12 * * 5-1', 'UTC'],
  ['0 0 28-3 * *', 'Europe/Berlin'],
  ['0 9 1 11-2 *', 'UTC'],
])('nextRunFromCron gives the wrap-around range in %s (%s) the time the scheduler next runs it', (cron, timezone) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  // Mid-year, a year boundary, and the night Europe moves its clocks forward.
  for (const now of ['2026-06-01T15:33:00Z', '2026-12-31T23:45:00Z', '2027-03-28T00:30:00Z']) {
    vi.setSystemTime(new Date(now))
    const task = createTask(cron, () => undefined, { timezone })
    try {
      expect(nextRunFromCron(cron, timezone, new Date(now)), now).toBe(task.getNextRuns(1)[0]!.toISOString())
    } finally {
      void task.destroy()
    }
  }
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

test('overlapping cron ranges retain the first matching day on replay', () => {
  expect(nextRunFromCron('0 1 1-7,5-9 * 1', 'UTC', new Date('2026-01-15T00:00:00Z')))
    .toBe('2026-02-02T01:00:00.000Z')
})

test('recovery keeps a real occurrence at the very start of the repeated hour', () => {
  const nextRunAt = '2026-10-25T01:00:00.000Z'
  expect(reconciledRunAt({ cronExpr: '0 1 25-31 * 0', timezone: 'Europe/London', nextRunAt })).toBe(nextRunAt)
})

test('a half-hour DST jump keeps the first matching local minute', () => {
  expect(nextRunFromCron('30 * 4 * 0', 'Australia/Lord_Howe', new Date('2026-10-03T15:00:00Z')))
    .toBe('2026-10-03T15:30:00.000Z')
})

test.each([
  ['30 1 * * *', 'Europe/London', '2026-10-24T20:00Z', '2026-10-25T01:30:00.000Z'],
  ['30 1 * * 0', 'Europe/London', '2026-10-25T00:45Z', '2026-10-25T01:30:00.000Z'],
  ['30 1 25-31 * 0', 'Europe/London', '2026-10-25T00:45Z', '2026-10-25T01:30:00.000Z'],
  ['30 1 * * *', 'America/New_York', '2026-11-01T04:59Z', '2026-11-01T05:30:00.000Z'],
  ['30 1 * * *', 'America/New_York', '2026-11-01T06:10Z', '2026-11-02T06:30:00.000Z'],
  ['30 2 * * *', 'America/New_York', '2026-03-07T20:00Z', '2026-03-09T06:30:00.000Z'],
  ['45 1 * * *', 'Australia/Lord_Howe', '2026-04-04T14:55Z', '2026-04-04T15:15:00.000Z'],
])('preview and explicit reference agree for %s in %s at %s', (cron, timezone, start, expected) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(start))
  expect(previewScheduleTiming({ cron, timezone }).nextRunAt).toBe(expected)
  expect(nextRunFromCron(cron, timezone, new Date(start))).toBe(expected)
})

test.each([
  { createdAt: '2026-11-01T06:10:00Z' },
  { createdAt: '2026-10-30T05:00:00Z', enabledAt: '2026-11-01T06:10:00Z' },
  { createdAt: '2026-10-30T05:00:00Z', enabledAt: '2026-10-30T05:00:00Z', updatedAt: '2026-11-01T06:10:00Z' },
])('a corrected occurrence cannot predate creation, re-enabling or a timing edit at %o', timing => {
  expect(reconciledRunAt({
    cronExpr: '30 1 * * *', timezone: 'America/New_York', nextRunAt: '2026-11-01T06:30:00.000Z', ...timing,
  })).toBe('2026-11-02T06:30:00.000Z')
})

test('a legacy London forecast in the first hour keeps earlier wall minutes still ahead in UTC', () => {
  expect(reconciledRunAt({
    cronExpr: '15,30 1 * * *', timezone: 'Europe/London', nextRunAt: '2026-10-25T00:30:00.000Z',
    createdAt: '2026-10-25T00:20:00.000Z',
  })).toBe('2026-10-25T01:15:00.000Z')
})

// 7.172 saves no mark on its firings. One that ran on time served its own
// minute; a catch-up after a single outage served the first repeated minute.
test.each([
  // On time at 01:15 GMT plus its spread offset; 7.172 then saved 01:30 GMT.
  ['15,30 1 * * *', 'Europe/London', '2026-10-25T01:15:30.012Z', '2026-10-25T01:30:00.000Z', '2026-10-25T01:30:00.000Z'],
  ['15,30 2 * * *', 'Europe/Berlin', '2026-10-25T01:15:30.012Z', '2026-10-25T01:30:00.000Z', '2026-10-25T01:30:00.000Z'],
  // Catch-ups at 01:20 GMT and 01:35 BST served 01:15 BST only. After the
  // 01:35 BST one, 7.172 saved cron-parser's next run: 01:15 GMT tomorrow.
  ['15,30 1 * * *', 'Europe/London', '2026-10-25T01:20:00.000Z', '2026-10-25T01:30:00.000Z', '2026-10-25T01:30:00.000Z'],
  ['15,30 1 * * *', 'Europe/London', '2026-10-25T00:35:00.000Z', '2026-10-26T01:15:00.000Z', '2026-10-25T01:30:00.000Z'],
  // A 7.172 restart after 01:00 GMT then saved today's 01:15 GMT instead.
  ['15,30 1 * * *', 'Europe/London', '2026-10-25T00:35:00.000Z', '2026-10-25T01:15:00.000Z', '2026-10-25T01:30:00.000Z'],
  // A catch-up at 01:05 GMT served 01:15 BST, so 01:15 GMT stays closed.
  ['15,30 1 * * *', 'Europe/London', '2026-10-25T01:05:00.000Z', '2026-10-25T01:15:00.000Z', '2026-10-25T01:30:00.000Z'],
])('an unmarked legacy firing closes at most the first repeated minute (%s %s, last %s, saved %s)', (cronExpr, timezone, lastRunAt, nextRunAt, expected) => {
  expect(reconciledRunAt({
    cronExpr, timezone, nextRunAt, lastRunAt,
    createdAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z',
  })).toBe(expected)
})
