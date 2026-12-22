import { describe, it, expect } from 'vitest'
import { calendarRecurrenceSchema, isLegacyRefreshSchedule, nextScheduleUpdatedAt, schedulableRunKindSchema, scheduleUpsertRequestSchema, weeklyRecurrenceFrom } from '../src/schedule.js'

describe('schedulableRunKindSchema', () => {
  it('lists schedulable run kinds in CLI help order', () => {
    const kinds = ['answer-visibility', 'traffic-sync', 'gbp-sync', 'data-refresh', 'backlinks-sync', 'site-audit', 'ads-sync', 'doctor', 'seo-sync', 'gsc-sync', 'bing-inspect-sitemap', 'bing-sync', 'ga-sync', 'google-ads-sync', 'gtm-sync', 'web-analytics-sync']
    expect(schedulableRunKindSchema.options).toEqual(kinds)
  })
})

describe('scheduleUpsertRequestSchema', () => {
  it('distinguishes timing-only refresh edits from explicit resume', () => {
    const timing = { kind: 'gbp-sync', preset: 'weekly' }
    const edit = scheduleUpsertRequestSchema.parse(timing)
    expect(edit.enabled).toBeUndefined()
    expect(isLegacyRefreshSchedule(edit.kind)).toBe(true)
    expect(scheduleUpsertRequestSchema.parse({ ...timing, enabled: true }).enabled).toBe(true)
  })

  it('accepts exact and create-only guards and rejects malformed timestamps', () => {
    expect(scheduleUpsertRequestSchema.safeParse({ preset: 'daily', expectedUpdatedAt: '2026-09-02T12:00:00.000Z' }).success).toBe(true)
    expect(scheduleUpsertRequestSchema.safeParse({ preset: 'daily', expectedUpdatedAt: null }).success).toBe(true)
    expect(scheduleUpsertRequestSchema.safeParse({ preset: 'daily', expectedUpdatedAt: 'yesterday' }).success).toBe(false)
  })
})

describe('nextScheduleUpdatedAt', () => {
  const current = '2026-09-05T12:00:00.000Z'
  const currentMs = Date.parse(current)

  it('uses wall time when creating a schedule or advancing past the current version', () => {
    expect(nextScheduleUpdatedAt(undefined, currentMs)).toBe(current)
    expect(nextScheduleUpdatedAt(current, currentMs + 10)).toBe('2026-09-05T12:00:00.010Z')
  })

  it('advances the version on equal ticks and clock rollback', () => {
    expect(nextScheduleUpdatedAt(current, currentMs)).toBe('2026-09-05T12:00:00.001Z')
    expect(nextScheduleUpdatedAt(current, currentMs - 60_000)).toBe('2026-09-05T12:00:00.001Z')
  })
})


describe('calendar recurrence', () => {
  const recurrence = { everyDays: 14, startDate: '2026-09-23', time: '00:00' }

  it('accepts an anchored calendar schedule and rejects mixed timing modes', () => {
    expect(scheduleUpsertRequestSchema.parse({ recurrence, timezone: 'America/New_York' }).recurrence).toEqual(recurrence)
    for (const payload of [{}, { preset: '' }, { cron: '' }, { recurrence, cron: '0 0 * * *' }, { recurrence, preset: 'daily' }]) {
      expect(scheduleUpsertRequestSchema.safeParse(payload).success).toBe(false)
    }
  })

  it.each([
    { everyDays: 0 }, { everyDays: 1.5 }, { everyDays: 3651 },
    { startDate: '2026-02-29' }, { startDate: '2026-04-31' },
    { startDate: '09/23/2026' }, { unknown: true },
  ])('rejects invalid calendar input %j', (invalid) => {
    expect(calendarRecurrenceSchema.safeParse({ ...recurrence, ...invalid }).success).toBe(false)
  })

  it('accepts a leap day in a leap year', () => {
    expect(calendarRecurrenceSchema.safeParse({ ...recurrence, startDate: '2028-02-29' }).success).toBe(true)
  })

  it('repeats weekly from now: first due a week out, at the same local time', () => {
    for (const [now, zone, startDate, time] of [
      ['2026-12-21T20:40:59.000Z', 'America/New_York', '2026-12-28', '15:40'],
      // Already the next day there, and the week crosses the year.
      ['2026-12-29T15:05:00.000Z', 'Asia/Tokyo', '2027-01-06', '00:05'],
      // The clocks go back in between: the same time on the wall, not 168 hours later.
      ['2026-10-28T13:30:00.000Z', 'America/New_York', '2026-11-04', '09:30'],
      // A zone this runtime cannot read falls back to UTC; the server then refuses the zone itself.
      ['2026-12-21T20:40:00.000Z', 'Not/AZone', '2026-12-28', '20:40'],
    ] as const) {
      const weekly = weeklyRecurrenceFrom(new Date(now), zone)
      expect(weekly, `${now} in ${zone}`).toEqual({ everyDays: 7, startDate, time })
      expect(calendarRecurrenceSchema.safeParse(weekly).success).toBe(true)
    }
  })
})
