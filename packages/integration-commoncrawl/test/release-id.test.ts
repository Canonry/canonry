import fc from 'fast-check'
import { describe, expect, test } from 'vitest'
import { compareReleaseIds, formatReleaseId, formatReleaseWindow, isValidReleaseId, releaseWindowEndMonth } from '../src/release-id.js'

test('accepts every rolling three-month window under its first calendar year', () => {
  const month = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' })
  // One full set of month slugs, including both windows crossing into a leap year.
  for (let offset = -2; offset < 10; offset++) {
    const dates = [0, 1, 2].map(step => new Date(Date.UTC(2024, offset + step, 1)))
    const year = dates[0]!.getUTCFullYear()
    const window = dates.map(date => month.format(date).toLowerCase()).join('-')
    const id = `cc-main-${year}-${window}`
    expect(formatReleaseId(year, window)).toBe(id)
    expect(isValidReleaseId(id), id).toBe(true)
    expect(releaseWindowEndMonth(id), id).toBe(dates[2]!.toISOString().slice(0, 10))
  }
})

test('rejects malformed release names without trimming or repairing them', () => {
  const slug = 'cc-main-2024-jan-feb-mar'
  const malformed = fc.oneof(
    fc.integer({ min: 0, max: 999 }).map(year => `cc-main-${year}-jan-feb-mar`),
    fc.array(fc.constantFrom('jan', 'feb', 'mar', 'apr'), { maxLength: 6 })
      .filter(parts => parts.length !== 3).map(parts => `cc-main-2024-${parts.join('-')}`),
    fc.constantFrom(' ', '\t', '\n', '\r', '/', '.gz').map(extra => slug + extra),
  )
  fc.assert(fc.property(malformed, id => {
    expect(isValidReleaseId(id)).toBe(false)
    expect(releaseWindowEndMonth(id)).toBeNull()
    expect(formatReleaseWindow(id)).toBeNull()
  }), {
    seed: 4372, numRuns: 32,
    examples: [
      [''], ['cc-main-24-jan-feb-mar'], ['cc-main-2024-foo-bar-baz'], ['CC-MAIN-2024-jan-feb-mar'],
      [slug + ' '], ['cc-main-2024-jul-aug-sep\n'], [' ' + slug], ['cc-main-2024-jan-feb'], [slug + '-apr'],
    ],
  })
})

describe('release windows', () => {
  test('orders releases by crawl window, not by id text or sync order', () => {
    const synced = ['cc-main-2026-aug-sep-oct', 'cc-main-2026-jun-jul-aug', 'cc-main-2025-nov-dec-jan', 'cc-main-2026-may-jun-jul', 'not-a-release']
    expect([...synced].sort(compareReleaseIds)).toEqual([
      'not-a-release',
      // Named by its first month's year: Nov 2025 to Jan 2026 comes before May 2026.
      'cc-main-2025-nov-dec-jan',
      'cc-main-2026-may-jun-jul',
      'cc-main-2026-jun-jul-aug',
      'cc-main-2026-aug-sep-oct',
    ])
  })

  test('dates a release by its last month and names its window', () => {
    expect(formatReleaseWindow('cc-main-2026-may-jun-jul')).toBe('May-Jul 2026')
    expect(formatReleaseWindow('cc-main-2025-dec-jan-feb')).toBe('Dec 2025-Feb 2026')
    expect(releaseWindowEndMonth('bing-2026-10')).toBeNull()
    expect(formatReleaseWindow('bing-2026-10')).toBeNull()
  })
})
