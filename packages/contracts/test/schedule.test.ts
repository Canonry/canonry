import { describe, it, expect } from 'vitest'
import { calendarRecurrenceSchema, isLegacyRefreshSchedule, nextScheduleUpdatedAt, schedulableRunKindSchema, scheduleUpsertRequestSchema } from '../src/schedule.js'

describe('schedulableRunKindSchema', () => {
  it('accepts all public schedulable run kinds', () => {
    const kinds = ['answer-visibility', 'traffic-sync', 'gbp-sync', 'data-refresh', 'backlinks-sync', 'site-audit', 'ads-sync', 'doctor', 'seo-sync', 'gsc-sync', 'bing-inspect-sitemap', 'bing-sync', 'ga-sync', 'google-ads-sync', 'gtm-sync', 'web-analytics-sync']
    expect(schedulableRunKindSchema.options).toEqual(kinds)
    for (const kind of kinds) expect(schedulableRunKindSchema.safeParse(kind).success).toBe(true)
  })

  it('rejects non-schedulable run kinds', () => {
    expect(schedulableRunKindSchema.safeParse('inspect-sitemap').success).toBe(false)
    expect(schedulableRunKindSchema.safeParse('backlink-extract').success).toBe(false)
    expect(schedulableRunKindSchema.safeParse('nonsense').success).toBe(false)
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
    { startDate: '09/23/2026' }, { time: '24:00' }, { time: '0:00' }, { unknown: true },
  ])('rejects invalid calendar input %j', (invalid) => {
    expect(calendarRecurrenceSchema.safeParse({ ...recurrence, ...invalid }).success).toBe(false)
  })

  it('accepts a leap day in a leap year', () => {
    expect(calendarRecurrenceSchema.safeParse({ ...recurrence, startDate: '2028-02-29' }).success).toBe(true)
  })
})
