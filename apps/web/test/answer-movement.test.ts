import { describe, expect, it } from 'vitest'
import { formatSweepHour, formatSweepInstant } from '../src/lib/format-helpers.js'

process.env.TZ = 'America/New_York'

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
})
