import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { breakdownShares, linearTrend, median, shareOf, wilsonInterval } from '../src/statistics.js'

describe('wilsonInterval', () => {
  // Fixtures verified against the closed-form Wilson score interval (z=1.96).
  // Representative May/June proportions of the kind the metric reports.
  it('matches the exact 95% interval for the mention-rate proportions', () => {
    expect(wilsonInterval(12, 480)).toEqual({ low: 0.0144, high: 0.0432 })
    expect(wilsonInterval(1, 150)).toEqual({ low: 0.0012, high: 0.0368 })
  })

  it('returns a real upper bound at zero successes (not the degenerate [0,0] Wald gives)', () => {
    // June cited = 0 of 150. A Wald interval would collapse to [0,0] and imply
    // certainty; Wilson keeps the honest "could be as high as 2.5%".
    expect(wilsonInterval(0, 150)).toEqual({ low: 0, high: 0.025 })
  })

  it('returns null over an empty sample (a rate over no data is undefined)', () => {
    expect(wilsonInterval(0, 0)).toBeNull()
    expect(wilsonInterval(5, 0)).toBeNull()
    expect(wilsonInterval(3, -1)).toBeNull()
  })

  it('never leaves [0,1] and never emits negative zero', () => {
    const lo = wilsonInterval(0, 3)!
    expect(lo.low).toBe(0)
    expect(Object.is(lo.low, -0)).toBe(false)
    const hi = wilsonInterval(3, 3)!
    expect(hi.high).toBe(1)
    expect(hi.low).toBeGreaterThan(0)
  })

  it('clamps successes into [0, n] rather than producing a bogus interval', () => {
    // Defensive: a corrupt count above n must not push p above 1.
    expect(wilsonInterval(10, 5)).toEqual(wilsonInterval(5, 5))
  })

  it('brackets the point estimate', () => {
    for (const [s, n] of [[14, 504], [1, 164], [7, 504], [50, 100]] as const) {
      const ci = wilsonInterval(s, n)!
      const p = s / n
      expect(ci.low).toBeLessThanOrEqual(p)
      expect(ci.high).toBeGreaterThanOrEqual(p)
    }
  })
})

describe('linearTrend', () => {
  it('recovers the original line and its measured extent through gaps, given at least two observations', () => {
    // Build the line first. Masking any set of dates must preserve its slope per calendar day.
    const day = fc.oneof(fc.constant(true), fc.constantFrom(null, undefined, Number.NaN, Number.POSITIVE_INFINITY))
    const mask = fc.array(day, { maxLength: 31 })
    fc.assert(fc.property(fc.integer({ min: 1000, max: 90_000 }), fc.integer({ min: -30, max: 30 }), mask,
      (intercept, slope, days) => {
        const line = (i: number) => intercept + slope * i
        const series = days.map((d, i) => d === true ? line(i) : d)
        const n = days.filter(d => d === true).length
        const startIndex = days.indexOf(true)
        const endIndex = days.lastIndexOf(true)
        expect(linearTrend(series)).toEqual(n < 2 ? null : {
          slope, intercept, r2: 1, n, startIndex, endIndex, start: line(startIndex), end: line(endIndex),
        })
      }), {
      seed: 995, numRuns: 64,
      examples: [
        [1, 2, [true, true, true, true, true]], [20, -3, [true, true, true, true]], [5, 0, [true, true, true]],
        [0, 2, [true, null, true]], [0, 4, [true, true]], [1, 1, [true, null, true, undefined, true]],
        [1, 2, [true, Number.NaN, true, Number.POSITIVE_INFINITY, true]],
        [-10, 10, [null, null, true, true, true, null]],
        [7, 0, []], [7, 0, [true]], [7, 0, [null, true, null]], [7, 0, [null, undefined]],
      ],
    })
  })

  it('computes the exact least-squares fit for a noisy series', () => {
    // [1, 2, 4]: slope 3/2, intercept 5/6, ssRes 1/6, ssTot 14/3.
    const trend = linearTrend([1, 2, 4])
    expect(trend).toEqual({ slope: 1.5, intercept: 0.833333, r2: 0.9643, start: 0.833333, end: 3.83333, n: 3, startIndex: 0, endIndex: 2 })
  })

  it('reports zero explanatory power on a symmetric series with no linear signal', () => {
    // A V: the fit is the flat mean, so every point is a full residual.
    const trend = linearTrend([10, 0, 0, 10])!
    expect(trend.slope).toBe(0)
    expect(trend.intercept).toBe(5)
    expect(trend.r2).toBe(0)
  })

  it('still trends up when an alternating series ends higher than it started', () => {
    // Guards the tempting-but-wrong reading that "zig-zag" means "flat":
    // this one runs 0 -> 10, and the fit says so.
    expect(linearTrend([0, 10, 0, 10, 0, 10])).toEqual({
      slope: 0.857143, intercept: 2.85714, r2: 0.0857, start: 2.85714, end: 7.14286,
      n: 6, startIndex: 0, endIndex: 5,
    })
  })
})

describe('linearTrend precision and extent', () => {
  it('keeps a tiny slope instead of rounding real movement to flat', () => {
    // A CTR climbing 2.00% -> 2.10% over 31 days. Fixed 4-decimal rounding
    // made this slope exactly 0, so every surface reported "flat" for movement
    // that is really there.
    const ctr = Array.from({ length: 31 }, (_, i) => 0.02 + (0.001 * i) / 30)
    const trend = linearTrend(ctr)!
    expect(trend.slope).not.toBe(0)
    expect(trend.slope).toBeCloseTo(0.001 / 30, 9)
  })
})

describe('calendar index space', () => {
  it('fits sparse observations in their calendar positions without compressing missing days', async () => {
    const { calendarDateRange } = await import('../src/formatting.js')
    // 4 dates carry data across a 10-day span.
    const measured = ['2026-04-01', '2026-04-02', '2026-04-03', '2026-04-10']
    const dense = calendarDateRange(measured[0]!, measured[measured.length - 1]!)
    expect(dense).toEqual([
      '2026-04-01', '2026-04-02', '2026-04-03', '2026-04-04', '2026-04-05',
      '2026-04-06', '2026-04-07', '2026-04-08', '2026-04-09', '2026-04-10',
    ])

    // The fit runs over the dense series...
    const byDate = new Map([['2026-04-01', 100], ['2026-04-02', 90], ['2026-04-03', 80], ['2026-04-10', 70]])
    const trend = linearTrend(dense.map((d) => byDate.get(d) ?? null))!
    // Independent OLS values for observations at indices 0, 1, 2 and 9.
    expect(trend).toEqual({
      slope: -2.8, intercept: 93.4, r2: 0.784, start: 93.4, end: 68.2,
      n: 4, startIndex: 0, endIndex: 9,
    })
    expect(linearTrend([100, 90, 80, 70])!.slope).toBe(-10)
  })

  it('returns nothing for a reversed range', async () => {
    const { calendarDateRange } = await import('../src/formatting.js')
    expect(calendarDateRange('2026-04-10', '2026-04-01')).toEqual([])
  })
})

describe('shareOf', () => {
  it('divides a part by its total as a 0..1 fraction', () => {
    expect(shareOf(50, 80)).toBe(0.625)
    expect(shareOf(1, 3)).toBe(1 / 3)
    expect(shareOf(80, 80)).toBe(1)
  })

  it('reads no part as 0, with or without a total', () => {
    expect(shareOf(0, 80)).toBe(0)
    expect(shareOf(0, 0)).toBe(0)
  })

  it('refuses a share it cannot know rather than calling it 0 or Infinity', () => {
    // Referral rows synced before the totals behind them: sessions exist, the total does not.
    expect(shareOf(12, 0)).toBeNull()
    expect(shareOf(Number.NaN, 10)).toBeNull()
    expect(shareOf(5, Number.POSITIVE_INFINITY)).toBeNull()
  })
})

it('breakdownShares assigns each row its exact fraction in order, conserving the full total whenever any row has data', () => {
  const counts = fc.array(fc.nat(1_000_000), { maxLength: 32 })
  fc.assert(fc.property(counts, parts => {
    const total = parts.reduce((sum, count) => sum + count, 0)
    const expected = parts.map(count => total ? count / total : 0)
    const shares = breakdownShares(parts)
    expect(shares).toEqual(expected)
    expect(shares.reduce((sum, share) => sum + share, 0)).toBeCloseTo(total ? 1 : 0, 12)
  }), {
    seed: 1213, numRuns: 48,
    examples: [[[]], [[0, 0]], [[6, 3, 1]], [[1, 1, 1]], [[7, 5, 3, 2, 1, 1]], [[0, 1, 0, 1_000_000]]],
  })
})

describe('median', () => {
  it('returns the middle value or midpoint despite unsorted tails and missing observations', () => {
    const tail = fc.array(fc.tuple(fc.nat(10_000), fc.nat(10_000)), { maxLength: 20 })
    fc.assert(fc.property(fc.integer({ min: -5000, max: 5000 }), fc.option(fc.nat(5000)), tail,
      (left, gap, offsets) => {
        // Equal numbers of smaller and larger values pin the center by construction.
        const right = left + (gap ?? 0)
        const sample = [left, Number.NaN, ...offsets.flatMap(([lo, hi]) => [right + hi, left - lo]), Infinity]
        if (gap !== null) sample.push(right)
        expect(median(Object.freeze(sample))).toBe((left + right) / 2)
      }), {
      seed: 1000, numRuns: 24,
      examples: [[7, null, []], [3000, null, [[600, 2100]]], [10, 20, []], [2, 1, [[1, 1]]]],
    })
  })

  it('has no median without a finite reading', () => {
    expect(median([])).toBeNull()
    expect(median([Number.NaN])).toBeNull()
  })
})
