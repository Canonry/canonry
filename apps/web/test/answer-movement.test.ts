import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatSweepHour, formatSweepInstant, viewerIsoDay } from '../src/lib/format-helpers.js'

process.env.TZ = 'America/New_York'
afterEach(() => { vi.unstubAllEnvs() })

describe('formatSweepInstant', () => {
  const at = (year: number, month: number, day: number, hour: number, minute: number) => new Date(year, month - 1, day, hour, minute).toISOString()
  const now = new Date(2026, 8, 29, 12, 0)
  // Some ICU builds put a narrow no-break space before AM/PM.
  const format = (...args: Parameters<typeof formatSweepInstant>) => formatSweepInstant(...args).replace(/\u202f/g, ' ')

  it('shows only the time when the sentence already names the day', () => {
    expect(format(at(2026, 9, 29, 5, 41), at(2026, 9, 29, 5, 59), now)).toBe('5:41 AM EDT')
  })

  it('names the day otherwise, and the year only outside the current one', () => {
    expect(format(at(2026, 7, 14, 2, 0), at(2026, 9, 29, 5, 59), now)).toBe('Jul 14, 2:00 AM EDT')
    expect(format(at(2025, 9, 29, 5, 59), null, now)).toBe('Sep 29, 2025, 5:59 AM EDT')
    expect(formatSweepHour(at(2025, 12, 29, 17, 0)).replace(/\u202f/g, ' ')).toBe('Dec 29, 2025, 5 PM EST')
  })

  it.each([
    // Hour buckets are whole hours in UTC, which in some zones start on the half hour.
    ['Asia/Kolkata', '2025-12-29T05:00:00Z', 'Dec 29, 2025, 10:30 AM GMT+5:30', '2025-12-29'],
    ['Asia/Tokyo', '2025-12-29T20:00:00Z', 'Dec 30, 2025, 5 AM GMT+9', '2025-12-30'],
    ['America/New_York', '2025-12-29T04:00:00Z', 'Dec 28, 2025, 11 PM EST', '2025-12-28'],
  ])('reads an hour and its day in the zone of the viewer: %s', (zone, iso, label, day) => {
    vi.stubEnv('TZ', zone)
    expect(formatSweepHour(iso).replace(/\u202f/g, ' ')).toBe(label)
    expect(viewerIsoDay(iso)).toBe(day)
  })
})
