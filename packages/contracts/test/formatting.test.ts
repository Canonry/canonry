import fc from 'fast-check'
import { describe, expect, onTestFinished, test, vi } from 'vitest'
import {
  calendarDateRange,
  compactDateToIso,
  deltaPercent,
  deltaTone,
  formatCalendarDay,
  formatDate,
  formatDayDuration,
  formatZonedInstant,
  formatZonedTimestamp,
  formatIsoDate,
  formatIsoDateInTimeZone,
  inclusiveDayCount,
  formatAxisNumber,
  formatNumber,
  formatPerThousand,
  formatPointDelta,
  formatTenthsMagnitude,
  formatPercent,
  formatSignedPercent,
  formatSignedPointDelta,
  isoDateDaysBeforeInTimeZone,
  isIsoInstant,
  parseInclusiveEndMs,
  relativeChangeRatio,
  shiftIsoCalendarDate,
  startOfDayHourInTimeZone,
  startOfNextDayHourInTimeZone,
} from '../src/formatting.js'

test('percent and point labels retain units, sign and endpoint precision after rounding', () => {
  // Work in millionths of a fraction. Exactly 500 of these make a half
  // tenth of a point even where scaling a binary float would round down.
  fc.assert(fc.property(fc.integer({ min: -2_000_000, max: 2_000_000 }), ticks => {
    const size = Math.abs(ticks)
    const tenths = Math.floor((size + 500) / 1000)
    const decimal = `${Math.floor(tenths / 10)}.${tenths % 10}`
    const magnitude = !size ? '0' : tenths ? decimal : '<0.1'
    const percent = size === 1_000_000 ? '100' : size < 1_000_000 && tenths === 1000 ? '>99.9' : magnitude
    const label = `${ticks < 0 ? '-' : ''}${percent}%`
    const direction = ticks < 0 ? 'down' : ticks > 0 ? 'up' : 'none'
    const points = `${ticks < 0 ? '-' : ticks > 0 ? '+' : ''}${magnitude} pts`
    const fraction = ticks / 1_000_000
    const scaled = ticks / 10_000
    expect(formatPercent(fraction)).toBe(label)
    expect(formatPercent(scaled, 'percent')).toBe(label)
    expect(formatPointDelta(fraction)).toEqual({ direction, magnitude })
    expect(formatPointDelta(scaled, 'percent')).toEqual({ direction, magnitude })
    expect(formatSignedPointDelta(fraction)).toBe(points)
    expect(formatSignedPointDelta(scaled, 'percent')).toBe(points)
  }), {
    seed: 207, numRuns: 40,
    examples: [
      [0], [-0], [1], [100], [400], [-400], [500], [1500], [-1500], [4500], [12_490], [20_700],
      [-25_000], [-35_000], [150_000], [500_000], [999_490], [999_600], [1_000_000], [-1_000_000], [1_200_000],
    ],
  })
  expect(formatPercent(1 - 17 / 40)).toBe('57.5%')
  expect(formatPointDelta(24 / 36 - 0.5)).toEqual({ direction: 'up', magnitude: '16.7' })
  expect(formatSignedPointDelta(0.35 - 0.2)).toBe('+15.0 pts')
})

test('a missing or non-finite value renders as a dash', () => {
  expect([null, undefined, NaN, Infinity].map(value => formatPercent(value))).toEqual(['—', '—', '—', '—'])
})

test('formatNumber changes units at thousands and millions, including negative counts', () => {
  expect(formatNumber(Number.NaN)).toBe('—')
  expect(formatNumber(Number.POSITIVE_INFINITY)).toBe('—')
  expect(formatNumber(0)).toBe('0')
  expect(formatNumber(999)).toBe('999')
  expect(formatNumber(1_000)).toBe('1.0K')
  expect(formatNumber(-12_500)).toBe('-12.5K')
  expect(formatNumber(1_000_000)).toBe('1.0M')
  expect(formatNumber(2_400_000)).toBe('2.4M')
})

describe('formatPerThousand', () => {
  test('shows one decimal, a true zero as 0, and never rounds a real count to none', () => {
    expect(formatPerThousand(3.7)).toBe('3.7')
    expect(formatPerThousand(40.04)).toBe('40.0')
    expect(formatPerThousand(25.55)).toBe('25.6')
    expect(formatPerThousand(1204)).toBe('1,204.0')
    expect(formatPerThousand(0)).toBe('0')
    expect(formatPerThousand(0.04)).toBe('<0.1')
    expect(formatPerThousand(null)).toBe('—')
    expect(formatPerThousand(undefined)).toBe('—')
    expect(formatPerThousand(Number.NaN)).toBe('—')
  })
})

describe('formatAxisNumber', () => {
  test('every tick a chart can pick reads back as its own value', () => {
    // A chart's nice ticks are multiples of 50 below 10,000, of 500 below 1M,
    // and of 50,000 from there.
    const steps = (from: number, to: number, step: number) =>
      Array.from({ length: (to - from) / step + 1 }, (_, i) => from + i * step)
    const ticks = [...steps(1_000, 10_000, 50), ...steps(10_000, 1_000_000, 500), ...steps(1_000_000, 10_000_000, 50_000)]
    for (const tick of ticks) {
      const label = formatAxisNumber(tick)
      const scale = label.endsWith('M') ? 1_000_000 : 1_000
      expect(Math.round(Number(label.slice(0, -1)) * scale), label).toBe(tick)
    }
    expect(formatAxisNumber(1_050)).toBe('1.05K')
    expect(formatAxisNumber(-2_250)).toBe('-2.25K')
    expect(formatAxisNumber(1_050_000)).toBe('1.05M')
  })

  test('round values read as formatNumber does, and small ones in full', () => {
    expect(formatAxisNumber(950)).toBe('950')
    expect(formatAxisNumber(4_000)).toBe('4.0K')
    expect(formatAxisNumber(1_500)).toBe('1.5K')
    expect(formatAxisNumber(10_500)).toBe('10.5K')
    expect(formatAxisNumber(2_000_000)).toBe('2.0M')
    expect(formatAxisNumber(Number.NaN)).toBe('—')
  })
})

test('a calendar day stays fixed when a timestamp falls on the previous local day', () => {
  vi.stubEnv('TZ', 'America/Denver')
  onTestFinished(() => { vi.unstubAllEnvs() })
  const day = '2026-05-08'
  const instant = '2026-05-08T01:00:00.000Z'
  expect(formatDate(day)).toBe('May 8, 2026')
  expect(formatDate(instant)).toBe('May 7, 2026')
  expect(formatIsoDate(instant)).toBe(day)
  expect(formatIsoDate(day)).toBe(day)
  expect(formatIsoDateInTimeZone(instant, 'America/Denver')).toBe('2026-05-07')
})

test('an eastern zone rolls forward while UTC and an unknown zone keep the UTC date', () => {
  const instant = '2026-01-03T22:00:00.000Z'
  expect(formatIsoDateInTimeZone(instant, 'Asia/Tokyo')).toBe('2026-01-04')
  expect(formatIsoDateInTimeZone(instant, 'UTC')).toBe('2026-01-03')
  expect(formatIsoDateInTimeZone(instant, 'Not/AZone')).toBe('2026-01-03')
})

test('date formatters distinguish absent dates from unparseable input', () => {
  expect(formatDate('')).toBe('—')
  expect(formatIsoDate('')).toBe('—')
  expect(formatDate('not-a-date')).toBe('not-a-date')
  expect(formatIsoDate('not-a-date')).toBe('not-a-date')
  expect(formatIsoDateInTimeZone('not-a-date', 'Asia/Tokyo')).toBe('not-a-date')
})

test('calendar labels omit only the current year and leave non-calendar inputs alone', () => {
  const now = new Date('2026-09-29T12:00:00.000Z')
  expect(formatCalendarDay('2026-03-01', now)).toBe('Mar 1')
  expect(formatCalendarDay('2025-12-04', now)).toBe('Dec 4, 2025')
  expect(formatCalendarDay('2026-07-20T12:00:00.000Z', now)).toBe('2026-07-20T12:00:00.000Z')
  expect(formatCalendarDay('2026-13-01', now)).toBe('2026-13-01')
  expect(formatCalendarDay('', now)).toBe('')
})

describe('startOfDayHourInTimeZone', () => {
  /**
   * Independent oracle for which local hours a zone really shows on a date, so
   * these tests cannot quietly go vacuous if a zone's rules or the platform's
   * tzdata change. Deliberately brute force (sweep real instants and record
   * what the clock reads) rather than the offset round trip the implementation
   * uses, so the two cannot share a mistake.
   */
  const localHoursShownOn = (isoDate: string, timeZone: string): Set<number> => {
    const format = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      hourCycle: 'h23',
    })
    const shown = new Set<number>()
    // The whole local day sits inside this UTC span for every real zone offset.
    const fromMs = Date.parse(`${isoDate}T00:00:00.000Z`) - 24 * 60 * 60 * 1_000
    for (let ms = fromMs; ms <= fromMs + 72 * 60 * 60 * 1_000; ms += 5 * 60_000) {
      const parts = format.formatToParts(new Date(ms))
      const value = (type: Intl.DateTimeFormatPartTypes): string =>
        parts.find((part) => part.type === type)?.value ?? ''
      if (`${value('year')}-${value('month')}-${value('day')}` !== isoDate) continue
      shown.add(Number(value('hour')))
    }
    return shown
  }

  test('a zone with no transition starts its day at hour 00', () => {
    expect(startOfDayHourInTimeZone('2026-06-10', 'America/New_York')).toBe('2026-06-10T00')
    expect(startOfDayHourInTimeZone('2026-06-10', 'Asia/Tokyo')).toBe('2026-06-10T00')
    expect(startOfDayHourInTimeZone('2026-06-10', 'UTC')).toBe('2026-06-10T00')
    expect(startOfDayHourInTimeZone('2026-01-03', 'Europe/Berlin')).toBe('2026-01-03T00')
  })

  test('a spring-forward day whose gap is NOT at midnight still starts at hour 00', () => {
    // America/New_York springs forward at 02:00 local, so midnight is intact
    // and only hour 02 is missing.
    const shown = localHoursShownOn('2026-03-08', 'America/New_York')
    expect(shown.has(0)).toBe(true)
    expect(shown.has(2)).toBe(false)
    expect(startOfDayHourInTimeZone('2026-03-08', 'America/New_York')).toBe('2026-03-08T00')
    // And the fall-back day, where 01:00 happens twice, is equally unaffected.
    expect(startOfDayHourInTimeZone('2026-11-01', 'America/New_York')).toBe('2026-11-01T00')
  })

  test('America/Santiago skips local hour 00 when it springs forward at midnight', () => {
    // Chile moves the clock at 24:00 on the first Saturday of September, so
    // 2026-09-06 runs 01:00, 02:00, ... and never has an hour 00.
    const shown = localHoursShownOn('2026-09-06', 'America/Santiago')
    expect(shown.has(0)).toBe(false)
    expect(shown.has(1)).toBe(true)
    expect(startOfDayHourInTimeZone('2026-09-06', 'America/Santiago')).toBe('2026-09-06T01')
  })

  test('America/Havana skips local hour 00 when it springs forward at midnight', () => {
    const shown = localHoursShownOn('2026-03-08', 'America/Havana')
    expect(shown.has(0)).toBe(false)
    expect(shown.has(1)).toBe(true)
    expect(startOfDayHourInTimeZone('2026-03-08', 'America/Havana')).toBe('2026-03-08T01')
  })

  test('the day before and the day after a midnight gap are untouched', () => {
    expect(startOfDayHourInTimeZone('2026-09-05', 'America/Santiago')).toBe('2026-09-05T00')
    expect(startOfDayHourInTimeZone('2026-09-07', 'America/Santiago')).toBe('2026-09-07T00')
    expect(startOfDayHourInTimeZone('2026-03-07', 'America/Havana')).toBe('2026-03-07T00')
    expect(startOfDayHourInTimeZone('2026-03-09', 'America/Havana')).toBe('2026-03-09T00')
  })

  test('an unknown zone degrades to hour 00 instead of throwing', () => {
    expect(startOfDayHourInTimeZone('2026-09-06', 'Not/AZone')).toBe('2026-09-06T00')
  })

  test('a date that is not YYYY-MM-DD degrades to hour 00', () => {
    expect(startOfDayHourInTimeZone('not-a-date', 'America/Santiago')).toBe('not-a-dateT00')
    expect(startOfDayHourInTimeZone('', 'America/Santiago')).toBe('T00')
  })
})

describe('startOfNextDayHourInTimeZone', () => {
  const DAY_MS = 24 * 60 * 60 * 1_000

  /**
   * What the helper replaces: add a fixed 24 hours to the day's start and read
   * back the local wall clock. Kept as an oracle so each case can state whether
   * the naive step is wrong, and so the ordinary rows prove the fix does not
   * over-correct a day that was always fine.
   */
  const fixedDurationStep = (isoDate: string, timeZone: string): string => {
    const startedAt = Date.parse(`${isoDate}T12:00:00.000Z`)
    return formatIsoDateInTimeZone(new Date(startedAt + DAY_MS).toISOString(), timeZone)
  }

  test('an ordinary day ends at hour 00 of the next calendar date', () => {
    expect(startOfNextDayHourInTimeZone('2026-07-21', 'America/New_York')).toBe('2026-07-22T00')
    expect(startOfNextDayHourInTimeZone('2026-06-10', 'America/Denver')).toBe('2026-06-11T00')
    expect(startOfNextDayHourInTimeZone('2026-06-10', 'Asia/Tokyo')).toBe('2026-06-11T00')
    expect(startOfNextDayHourInTimeZone('2026-06-10', 'UTC')).toBe('2026-06-11T00')
  })

  test('it rolls month and year boundaries as a calendar does', () => {
    expect(startOfNextDayHourInTimeZone('2026-01-31', 'UTC')).toBe('2026-02-01T00')
    expect(startOfNextDayHourInTimeZone('2026-12-31', 'UTC')).toBe('2027-01-01T00')
    // 2028 is a leap year, so February really does have a 29th.
    expect(startOfNextDayHourInTimeZone('2028-02-28', 'UTC')).toBe('2028-02-29T00')
  })

  test('the day a zone springs forward AT midnight ends at the next day hour 01', () => {
    // America/Santiago moves the clock at 24:00 on 2026-09-05, so 2026-09-06
    // has no hour 00 and the edge that closes 09-05 is 09-06 at 01:00. The
    // naive +24h step reads 09-06 as the DATE and would hand back an hour the
    // zone's own calendar never had.
    expect(startOfNextDayHourInTimeZone('2026-09-05', 'America/Santiago')).toBe('2026-09-06T01')
    expect(fixedDurationStep('2026-09-05', 'America/Santiago')).toBe('2026-09-06')
    expect(startOfNextDayHourInTimeZone('2026-03-07', 'America/Havana')).toBe('2026-03-08T01')
  })

  test('a fall-back day is 25 hours long and still ends at the next day hour 00', () => {
    // America/New_York repeats 01:00 on 2026-11-01, so a +24h step from that
    // day's start lands back INSIDE 11-01 and would close the day on itself.
    expect(startOfNextDayHourInTimeZone('2026-11-01', 'America/New_York')).toBe('2026-11-02T00')
    // A spring-forward day (23 hours) at the other end of the same zone.
    expect(startOfNextDayHourInTimeZone('2026-03-08', 'America/New_York')).toBe('2026-03-09T00')
  })

  test('an unknown zone degrades to the next date at hour 00 instead of throwing', () => {
    expect(startOfNextDayHourInTimeZone('2026-09-05', 'Not/AZone')).toBe('2026-09-06T00')
  })

  test('a date that is not YYYY-MM-DD degrades without inventing a date', () => {
    expect(startOfNextDayHourInTimeZone('not-a-date', 'America/Santiago')).toBe('not-a-dateT00')
    expect(startOfNextDayHourInTimeZone('', 'America/Santiago')).toBe('T00')
  })
})

describe('isoDateDaysBeforeInTimeZone', () => {
  const DAY_MS = 24 * 60 * 60 * 1_000

  /**
   * What the helper replaces: subtract a fixed number of 24-hour periods from
   * the instant, then read the calendar date in the zone. Kept here so the
   * table can state, per row, whether the naive step is wrong and by how much.
   * A row where the two agree is a control: it proves the fix does not
   * over-correct an ordinary day into a different answer.
   */
  const fixedDurationStep = (iso: string, days: number, timeZone: string): string =>
    formatIsoDateInTimeZone(new Date(Date.parse(iso) - days * DAY_MS).toISOString(), timeZone)

  /**
   * Zones chosen for DIFFERENT transition times, because the defect depends on
   * where the missing / repeated hour sits relative to local midnight:
   * America/New_York moves at 02:00 local, Europe/Berlin at 01:00 UTC (so 02:00
   * / 03:00 local), and America/Santiago moves AT midnight. Asia/Tokyo never
   * transitions at all and is the ordinary-zone control.
   */
  const CASES: Array<{
    what: string
    iso: string
    days: number
    zone: string
    expected: string
    /** What the old fixed-duration arithmetic returns. Equal to `expected` on the controls. */
    naive: string
  }> = [
    {
      what: 'New York, spring forward: stepping back ONTO the 23-hour day',
      iso: '2026-03-09T04:30:00.000Z', // 00:30 on the 9th, local
      days: 1,
      zone: 'America/New_York',
      expected: '2026-03-08',
      naive: '2026-03-07',
    },
    {
      what: 'New York, spring forward: a 7-day window whose span contains the gap',
      iso: '2026-03-12T04:30:00.000Z', // 00:30 on the 12th, local
      days: 7,
      zone: 'America/New_York',
      expected: '2026-03-05',
      naive: '2026-03-04',
    },
    {
      what: 'New York, fall back: stepping back OFF the 25-hour day',
      iso: '2026-11-02T04:30:00.000Z', // 23:30 on the 1st, local
      days: 1,
      zone: 'America/New_York',
      expected: '2026-10-31',
      naive: '2026-11-01',
    },
    {
      what: 'New York, fall back: a 7-day window whose span contains the repeated hour',
      iso: '2026-11-04T04:30:00.000Z', // 23:30 on the 3rd, local
      days: 7,
      zone: 'America/New_York',
      expected: '2026-10-27',
      naive: '2026-10-28',
    },
    {
      what: 'Berlin, spring forward: a zone that transitions on a UTC instant',
      iso: '2026-03-29T22:30:00.000Z', // 00:30 on the 30th, local
      days: 1,
      zone: 'Europe/Berlin',
      expected: '2026-03-29',
      naive: '2026-03-28',
    },
    {
      what: 'Berlin, fall back',
      iso: '2026-10-25T22:30:00.000Z', // 23:30 on the 25th, local
      days: 1,
      zone: 'Europe/Berlin',
      expected: '2026-10-24',
      naive: '2026-10-25',
    },
    {
      what: 'Santiago, spring forward AT midnight: the target day has no hour 00',
      iso: '2026-09-07T03:30:00.000Z', // 00:30 on the 7th, local
      days: 1,
      zone: 'America/Santiago',
      expected: '2026-09-06',
      naive: '2026-09-05',
    },
    {
      what: 'Santiago, fall back AT midnight: the source day is 25 hours long',
      iso: '2026-04-05T03:30:00.000Z', // 23:30 on the 4th, local
      days: 1,
      zone: 'America/Santiago',
      expected: '2026-04-03',
      naive: '2026-04-04',
    },
    // Controls. The fix must leave every one of these exactly where it was.
    {
      what: 'control: the transition day itself, read at midday, is an ordinary step',
      iso: '2026-03-08T16:00:00.000Z',
      days: 1,
      zone: 'America/New_York',
      expected: '2026-03-07',
      naive: '2026-03-07',
    },
    {
      what: 'control: an ordinary date in a transitioning zone',
      iso: '2026-06-10T12:00:00.000Z',
      days: 7,
      zone: 'America/New_York',
      expected: '2026-06-03',
      naive: '2026-06-03',
    },
    {
      what: 'control: an ordinary zone that never transitions',
      iso: '2026-03-09T04:30:00.000Z',
      days: 1,
      zone: 'Asia/Tokyo',
      expected: '2026-03-08',
      naive: '2026-03-08',
    },
    {
      what: 'control: an ordinary zone, multi-day step across the date line difference',
      iso: '2026-06-10T22:00:00.000Z', // already the 11th in Tokyo
      days: 7,
      zone: 'Asia/Tokyo',
      expected: '2026-06-04',
      naive: '2026-06-04',
    },
    {
      what: 'control: UTC itself',
      iso: '2026-06-10T22:00:00.000Z',
      days: 7,
      zone: 'UTC',
      expected: '2026-06-03',
      naive: '2026-06-03',
    },
  ]

  for (const testCase of CASES) {
    test(testCase.what, () => {
      expect(isoDateDaysBeforeInTimeZone(testCase.iso, testCase.days, testCase.zone))
        .toBe(testCase.expected)
      // Pins what the row is FOR: a DST row must disagree with the fixed
      // 24-hour step, and a control must agree with it.
      expect(fixedDurationStep(testCase.iso, testCase.days, testCase.zone)).toBe(testCase.naive)
    })
  }

  test('a zero-day step is the observed local date itself', () => {
    expect(isoDateDaysBeforeInTimeZone('2026-06-10T22:00:00.000Z', 0, 'Asia/Tokyo')).toBe('2026-06-11')
    expect(isoDateDaysBeforeInTimeZone('2026-06-10T22:00:00.000Z', 0, 'America/Denver')).toBe('2026-06-10')
  })

  test('stepping back over a month and a year boundary rolls over correctly', () => {
    expect(isoDateDaysBeforeInTimeZone('2026-01-01T05:30:00.000Z', 1, 'America/New_York')).toBe('2025-12-31')
    expect(isoDateDaysBeforeInTimeZone('2026-03-01T12:00:00.000Z', 1, 'UTC')).toBe('2026-02-28')
    expect(isoDateDaysBeforeInTimeZone('2024-03-01T12:00:00.000Z', 1, 'UTC')).toBe('2024-02-29')
  })

  test('an unknown zone degrades to stepping the UTC date instead of throwing', () => {
    expect(isoDateDaysBeforeInTimeZone('2026-03-09T04:30:00.000Z', 1, 'Not/AZone')).toBe('2026-03-08')
  })

  test('an unusable input or day count comes back unchanged rather than becoming a wrong date', () => {
    expect(isoDateDaysBeforeInTimeZone('not-a-date', 1, 'America/New_York')).toBe('not-a-date')
    expect(isoDateDaysBeforeInTimeZone('2026-03-09T04:30:00.000Z', Number.NaN, 'America/New_York'))
      .toBe('2026-03-09')
  })
})

describe('relativeChangeRatio', () => {
  test('returns the signed unrounded change relative to a positive baseline', () => {
    expect(relativeChangeRatio(150, 100)).toBe(0.5)
    expect(relativeChangeRatio(50, 100)).toBe(-0.5)
    expect(relativeChangeRatio(100.05, 100)).toBeCloseTo(0.0005, 10)
  })

  test('returns null for invalid values or a non-positive baseline', () => {
    expect(relativeChangeRatio(100, 0)).toBeNull()
    expect(relativeChangeRatio(50, -1)).toBeNull()
    expect(relativeChangeRatio(Number.NaN, 100)).toBeNull()
    expect(relativeChangeRatio(100, Number.POSITIVE_INFINITY)).toBeNull()
  })
})

describe('relative change on the wire and in the dashboard', () => {
  test('an undefined change and a true zero have neutral tone but distinct values', () => {
    const missing = deltaPercent(100, 0)
    expect(missing).toBeNull()
    expect(deltaTone(missing)).toBe('neutral')
    expect(deltaPercent(0, 0)).toBeNull()
    expect(deltaPercent(50, -1)).toBeNull()
    const unchanged = deltaPercent(100, 100)
    expect(unchanged).toBe(0)
    expect(deltaTone(unchanged)).toBe('neutral')
    expect(formatSignedPercent(unchanged!, 'percent')).toBe('0%')
    expect(deltaPercent(999_999_999, 1_000_000_000)).toBe(0)
  })

  test('keeps six decimal places on the wire and rounds only for display', () => {
    const rise = deltaPercent(4, 3)
    const fall = deltaPercent(1, 3)
    expect(rise).toBe(33.333333)
    expect(fall).toBe(-66.666667)
    expect(formatSignedPercent(rise!, 'percent')).toBe('+33.3%')
    expect(formatSignedPercent(fall!, 'percent')).toBe('-66.7%')
    expect(deltaPercent(250, 100)).toBe(150)
    expect(formatSignedPercent(100, 'percent')).toBe('+100%')
    expect(formatSignedPercent(0.125)).toBe('+12.5%')
    expect(formatSignedPercent(-0.5)).toBe('-50.0%')
  })

  test('sub-percent changes keep their direction through rounding', () => {
    const rise = deltaPercent(1004, 1000)
    const fall = deltaPercent(996, 1000)
    expect(rise).toBe(0.4)
    expect(fall).toBe(-0.4)
    expect(deltaTone(rise)).toBe('positive')
    expect(deltaTone(fall)).toBe('negative')
    expect(formatSignedPercent(0.04, 'percent')).toBe('+<0.1%')
  })
})

describe('formatTenthsMagnitude', () => {
  test('shows a movement in tenths, unsigned, and never a real one as 0.0', () => {
    // Average position moving from 12.34 to 12.31 places.
    expect(formatTenthsMagnitude(12.31 - 12.34)).toBe('<0.1')
    expect(formatTenthsMagnitude(-1.6)).toBe('1.6')
    expect(formatTenthsMagnitude(2)).toBe('2.0')
    expect(formatTenthsMagnitude(0.05)).toBe('0.1')
  })
})

describe('isIsoInstant', () => {
  test.each([
    '2026-06-30',
    '2024-02-29',
    '2026-06-30T14:00:00Z',
    '2026-06-30T14:00:00.123Z',
    '2026-06-30T14:00:00.123456Z',
    '2026-06-30T14:00:00+02:00',
    '0000-01-01T00:00:00Z',
  ])('takes %s as an instant', (value) => {
    expect(isIsoInstant(value)).toBe(true)
  })

  test.each([
    // Date.parse reads these as 2001-01-01 and 2001-12-01 in local time.
    '1',
    '12',
    'yesterday',
    '',
    // Date.parse rolls these over into March.
    '2026-02-30',
    '2025-02-29',
    // No zone: Date.parse reads them in the server's local time.
    '2026-06-30T14:00:00',
    '2026-06-30T14:00',
    // ISO-8601, but not a form this helper reads.
    '2026-06-30T14:00Z',
    '2026-06-30T14:00:00+0200',
    '2026-06-30t14:00:00z',
    '+275760-09-13T00:00:00.000Z',
  ])('refuses %j', (value) => {
    expect(isIsoInstant(value)).toBe(false)
  })
})

describe('parseInclusiveEndMs', () => {
  test('widens a date-only value to the end of that UTC day', () => {
    // Not midnight — the whole day is inclusive, so the bound is 23:59:59.999Z.
    expect(parseInclusiveEndMs('2026-06-30')).toBe(Date.parse('2026-06-30T23:59:59.999Z'))
  })

  test('keeps the exact instant for a full date-time', () => {
    expect(parseInclusiveEndMs('2026-06-30T14:00:00.000Z')).toBe(Date.parse('2026-06-30T14:00:00.000Z'))
  })

  test('returns null for an unparseable value', () => {
    expect(parseInclusiveEndMs('not-a-date')).toBeNull()
  })
})

test('GA4 dates keep the calendar day and survive reprocessing in a western timezone', () => {
  vi.stubEnv('TZ', 'America/Los_Angeles')
  onTestFinished(() => { vi.unstubAllEnvs() })
  const day = compactDateToIso('20261231')
  expect(day).toBe('2026-12-31')
  expect(compactDateToIso(day)).toBe(day)
  expect(compactDateToIso('')).toBe('')
  expect(compactDateToIso('(other)')).toBe('(other)')
  expect(compactDateToIso('2026072')).toBe('2026072')
  expect(compactDateToIso('2026abcd')).toBe('2026abcd')
})

describe('inclusiveDayCount', () => {
  test('counts both ends', () => {
    // A window that names 30 dates contains 30 days. Off by one here and a
    // response labelled "30 days" describes a span it did not measure.
    expect(inclusiveDayCount('2026-03-01', '2026-03-30')).toBe(30)
    expect(inclusiveDayCount('2026-03-01', '2026-03-01')).toBe(1)
    expect(inclusiveDayCount('2026-01-01', '2026-03-30')).toBe(89)
  })

  test('keeps calendar shifts, labels and inclusive counts aligned across the four-digit calendar', () => {
    fc.assert(fc.property(fc.integer({ min: 0, max: 3_652_424 }), fc.integer({ min: 0, max: 45 }), (index, distance) => {
      const start = shiftIsoCalendarDate('0000-01-01', index)
      const end = shiftIsoCalendarDate(start, distance)
      const dates = calendarDateRange(start, end)
      const width = Math.min(distance, 3_652_424 - index) + 1
      expect(inclusiveDayCount(start, end)).toBe(width)
      expect(dates).toHaveLength(width)
      expect(dates[0]).toBe(start)
      expect(dates.at(-1)).toBe(end)
      expect(shiftIsoCalendarDate(end, 1 - width)).toBe(start)
    }), { seed: 202603, numRuns: 16, examples: [[0, 1], [3_652_423, 5]] })
    expect(shiftIsoCalendarDate('0099-12-31', 1)).toBe('0100-01-01')
    expect(calendarDateRange('0000-02-28', '0000-03-01')).toEqual(['0000-02-28', '0000-02-29', '0000-03-01'])
    expect(shiftIsoCalendarDate('2026-02-29', 1)).toBe('2026-02-29')
    expect(shiftIsoCalendarDate('2026-03-01', -Number.MAX_SAFE_INTEGER)).toBe('0000-01-01')
  })

  test('spans a daylight-saving transition without drifting', () => {
    onTestFinished(() => { vi.unstubAllEnvs() })
    // UTC midnights, so a 23- or 25-hour local day cannot move the count. US
    // DST began 2026-03-08; EU DST began 2026-03-29.
    vi.stubEnv('TZ', 'America/New_York')
    expect(inclusiveDayCount('2026-03-07', '2026-03-09')).toBe(3)
    vi.stubEnv('TZ', 'Europe/Berlin')
    expect(inclusiveDayCount('2026-03-28', '2026-03-30')).toBe(3)
  })

  test('returns null for a range that names no window', () => {
    // Inverted and malformed both mean "no window", and a 0 would read as a
    // real, empty one.
    expect(inclusiveDayCount('2026-03-30', '2026-03-01')).toBeNull()
    expect(inclusiveDayCount('2026-3-1', '2026-03-30')).toBeNull()
    expect(inclusiveDayCount('', '2026-03-30')).toBeNull()
    expect(inclusiveDayCount('2026-03-01', 'not-a-date')).toBeNull()
    expect(inclusiveDayCount('2026-02-30', '2026-03-30')).toBeNull()
    expect(inclusiveDayCount('2025-02-01', '2025-02-29')).toBeNull()
  })
})


test('formatZonedTimestamp keeps the configured timezone, including daylight saving', () => {
  expect(formatZonedTimestamp('2026-09-23T04:00:00Z', 'America/New_York')).toBe('Wed, Sep 23, 2026, 12:00 AM EDT')
  expect(formatZonedTimestamp('2026-11-04T05:00:00Z', 'America/New_York')).toBe('Wed, Nov 4, 2026, 12:00 AM EST')
  expect(formatZonedTimestamp('2026-09-23T04:00:00Z', 'invalid')).toBe('Wed, Sep 23, 2026, 4:00 AM UTC')
  expect(formatZonedTimestamp('invalid')).toBeNull()
})

describe('formatZonedInstant', () => {
  const now = new Date('2026-12-20T12:00:00.000Z')

  test('names the day and time in the zone, with the year only outside the current one', () => {
    expect(formatZonedInstant('2026-03-29T01:00:00Z', 'UTC', now)).toBe('Mar 29, 1:00 AM UTC')
    expect(formatZonedInstant('2026-10-20T12:00:00Z', 'America/Los_Angeles', now)).toBe('Oct 20, 5:00 AM PDT')
    expect(formatZonedInstant('2025-12-31T23:30:00Z', 'UTC', now)).toBe('Dec 31, 2025, 11:30 PM UTC')
  })

  test('takes both years in the zone it names, not in UTC', () => {
    // 3 AM UTC on Jan 1, 2026 is still Dec 31, 2025 in New York.
    expect(formatZonedInstant('2026-01-01T03:00:00Z', 'America/New_York', now)).toBe('Dec 31, 2025, 10:00 PM EST')
    expect(formatZonedInstant('2026-01-01T03:00:00Z', 'UTC', now)).toBe('Jan 1, 3:00 AM UTC')
    // At that moment it is still 2025 in New York, so a New York day in 2025 needs no year.
    expect(formatZonedInstant('2025-12-31T12:00:00Z', 'America/New_York', new Date('2026-01-01T03:00:00Z'))).toBe('Dec 31, 7:00 AM EST')
  })

  test('falls back to UTC for an unknown zone and gives nothing for a bad instant', () => {
    expect(formatZonedInstant('2026-10-20T12:00:00Z', 'Not/A_Zone', now)).toBe('Oct 20, 12:00 PM UTC')
    expect(formatZonedInstant('not a date', 'UTC', now)).toBeNull()
  })
})

describe('formatDayDuration', () => {
  test('says a span in the unit a person would use', () => {
    expect(formatDayDuration(0)).toBe('under a minute')
    expect(formatDayDuration(0.0003)).toBe('under a minute')
    expect(formatDayDuration(1 / 1_440)).toBe('1 minute')
    expect(formatDayDuration(40 / 1_440)).toBe('40 minutes')
    expect(formatDayDuration(1 / 24)).toBe('1 hour')
    expect(formatDayDuration(0.1)).toBe('2 hours')
    expect(formatDayDuration(23.4 / 24)).toBe('23 hours')
    expect(formatDayDuration(1)).toBe('1 day')
    expect(formatDayDuration(2.5)).toBe('2.5 days')
    expect(formatDayDuration(9.96)).toBe('10 days')
    expect(formatDayDuration(12.4)).toBe('12 days')
  })

  test('reads a value that is not a span as missing', () => {
    expect(formatDayDuration(-1)).toBe('—')
    expect(formatDayDuration(Number.NaN)).toBe('—')
    expect(formatDayDuration(Number.POSITIVE_INFINITY)).toBe('—')
  })
})
