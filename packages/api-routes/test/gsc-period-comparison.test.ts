import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  computeGscPeriodComparison,
  type GscDailyRow,
} from '../src/gsc-period-comparison.js'

/**
 * A day, with position defaulting to null (the shape the route produces for a
 * date that has no property-level row).
 */
function day(
  date: string, clicks: number, impressions: number,
  position: number | null = null, fromPropertyTotals = true,
): GscDailyRow {
  return { date, clicks, impressions, position, fromPropertyTotals }
}

describe('computeGscPeriodComparison', () => {
  it('returns null for no data', () => {
    expect(computeGscPeriodComparison([])).toBeNull()
  })

  it('returns null for a single day, which cannot make two periods', () => {
    expect(computeGscPeriodComparison([day('2026-03-01', 5, 100)])).toBeNull()
  })

  it('splits an even span down the middle', () => {
    const result = computeGscPeriodComparison([
      day('2026-03-01', 1, 10), day('2026-03-02', 1, 10),
      day('2026-03-03', 4, 20), day('2026-03-04', 4, 20),
    ])!
    expect(result.days).toBe(2)
    expect(result.prior.startDate).toBe('2026-03-01')
    expect(result.prior.endDate).toBe('2026-03-02')
    expect(result.trailing.startDate).toBe('2026-03-03')
    expect(result.trailing.endDate).toBe('2026-03-04')
    expect(result.prior.clicks).toBe(2)
    expect(result.trailing.clicks).toBe(8)
    // 8 vs 2 = +300%
    expect(result.change.clicks).toBe(3)
  })

  /**
   * Equal-length periods are the point of the comparison, so an odd span drops
   * its OLDEST day rather than handing one side an extra day of accumulation.
   */
  it('drops the oldest day on an odd span so both periods are equal', () => {
    const result = computeGscPeriodComparison([
      day('2026-03-01', 99, 990), // dropped
      day('2026-03-02', 1, 10), day('2026-03-03', 1, 10),
      day('2026-03-04', 2, 20), day('2026-03-05', 2, 20),
    ])!
    expect(result.days).toBe(2)
    expect(result.prior.startDate).toBe('2026-03-02')
    expect(result.prior.clicks).toBe(2)
    expect(result.trailing.clicks).toBe(4)
    expect(result.change.clicks).toBe(1)
  })

  /**
   * The regression this module exists to prevent on the split itself: Search
   * Analytics omits zero-data days, so `daily` is SPARSE. Splitting the ROW
   * ARRAY in half puts a different number of calendar days on each side
   * whenever the property had a quiet stretch.
   */
  it('splits over the CALENDAR, not the row array', () => {
    // 10 calendar days, only 6 rows. A row-array split would cut after the 3rd
    // ROW (2026-03-03), giving a 3-day prior and a 7-day trailing period.
    const rows = [
      day('2026-03-01', 1, 10), day('2026-03-02', 1, 10), day('2026-03-03', 1, 10),
      // 2026-03-04 .. 2026-03-07 produced nothing at all
      day('2026-03-08', 5, 50), day('2026-03-09', 5, 50), day('2026-03-10', 5, 50),
    ]
    const result = computeGscPeriodComparison(rows)!
    expect(result.days).toBe(5)
    expect(result.prior.startDate).toBe('2026-03-01')
    expect(result.prior.endDate).toBe('2026-03-05')
    expect(result.trailing.startDate).toBe('2026-03-06')
    expect(result.trailing.endDate).toBe('2026-03-10')
    // The quiet days count as the zeros they are.
    expect(result.prior.clicks).toBe(3)
    expect(result.trailing.clicks).toBe(15)
    expect(result.change.clicks).toBe(4)
  })

  it('uses authoritative bounds when the requested prior half has no rows', () => {
    const result = computeGscPeriodComparison(
      [day('2026-03-09', 5, 50), day('2026-03-10', 5, 50)],
      { startDate: '2026-03-01', endDate: '2026-03-10' },
    )!

    expect(result.days).toBe(5)
    expect(result.prior).toMatchObject({
      startDate: '2026-03-01', endDate: '2026-03-05', clicks: 0, source: 'empty',
    })
    expect(result.trailing).toMatchObject({
      startDate: '2026-03-06', endDate: '2026-03-10', clicks: 10, source: 'property-daily',
    })
    expect(result.comparable).toBe(true)
    expect(result.change.clicks).toBeNull()
  })

  it('compares a property-daily prior half with a quiet trailing half', () => {
    const result = computeGscPeriodComparison(
      [day('2026-03-01', 5, 50), day('2026-03-02', 5, 50)],
      { startDate: '2026-03-01', endDate: '2026-03-10' },
    )!

    expect(result.prior.source).toBe('property-daily')
    expect(result.trailing.source).toBe('empty')
    expect(result.comparable).toBe(true)
    expect(result.change.clicks).toBe(-1)
    expect(result.change.impressions).toBe(-1)
  })

  it('returns null when an explicit range has no evidence in either half', () => {
    expect(computeGscPeriodComparison([], {
      startDate: '2026-03-01',
      endDate: '2026-03-10',
    })).toBeNull()
  })

  it('splits a multi-millennial range without materializing every day', () => {
    const result = computeGscPeriodComparison(
      [day('9999-12-31', 5, 50)],
      { startDate: '0001-01-01', endDate: '9999-12-31' },
    )!

    expect(result).toEqual({
      days: 1_826_029,
      basis: 'split-window',
      prior: {
        startDate: '0001-01-02', endDate: '5000-07-02',
        clicks: 0, impressions: 0, ctr: null, position: null, source: 'empty',
      },
      trailing: {
        startDate: '5000-07-03', endDate: '9999-12-31',
        clicks: 5, impressions: 50, ctr: 0.1, position: null, source: 'property-daily',
      },
      comparable: true,
      change: { clicks: null, impressions: null, ctr: null, position: null },
      // A zero prior has no ratio but a real difference; an unmeasured CTR has neither.
      difference: { clicks: 5, impressions: 50, ctr: null, position: null },
    })
  })

  it('rejects impossible authoritative bounds instead of normalizing them', () => {
    expect(computeGscPeriodComparison(
      [day('2026-03-02', 5, 50)],
      { startDate: '2026-02-30', endDate: '2026-03-05' },
    )).toBeNull()
  })

  it('weights each exposed rank once and measures CTR over all impressions in that period', () => {
    // Work from impressions and clicks on four days, with no weight for
    // zero-traffic days or days that supplied no position.
    const observation = fc.tuple(fc.nat(20), fc.nat(4), fc.option(fc.integer({ min: 1, max: 99 })))
    const period = fc.tuple(observation, observation)
    fc.assert(fc.property(period, period, (prior, trailing) => {
      function stats(samples: typeof prior) {
        const ranks = samples.flatMap(([views, , rank]) => rank === null ? [] : Array<number>(views).fill(rank))
        const impressions = samples[0][0] + samples[1][0]
        const clicks = samples.reduce((n, [views, hits]) => n + Math.min(views, hits), 0)
        return {
          clicks, impressions, ctr: impressions ? clicks / impressions : null,
          position: ranks.length ? ranks.reduce((sum, n) => sum + n, 0) / ranks.length : null,
        }
      }
      const result = computeGscPeriodComparison([...prior, ...trailing].map(([views, hits, rank], i) =>
        day('2026-03-0' + (i + 1), Math.min(hits, views), views, rank)))!
      const before = stats(prior)
      const after = stats(trailing)
      expect(result.prior).toMatchObject(before)
      expect(result.trailing).toMatchObject(after)
      for (const key of ['clicks', 'impressions', 'ctr', 'position'] as const) {
        const base = before[key]
        const current = after[key]
        if (!base || current === null) expect(result.change[key]).toBeNull()
        else expect(result.change[key]).toBeCloseTo(current / base - 1, 10)
      }
    }), {
      seed: 369, numRuns: 24,
      examples: [
        [[[1, 1, 1], [999, 0, 51]], [[100, 5, 10], [100, 5, 10]]],
        [[[100, 0, 20], [0, 0, 5]], [[100, 0, null], [100, 0, 30]]],
        [[[0, 0, null], [0, 0, null]], [[70, 7, 12], [70, 7, 12]]],
        [[[30, 3, null], [30, 3, null]], [[30, 3, 12], [30, 3, 12]]],
        [[[100, 10, 2], [100, 10, 2]], [[100, 5, 3], [100, 5, 3]]],
      ],
    })
  })

  /**
   * Reproduces the property shape that motivated the change (a small site,
   * 139 days to 2026-08-14). The fitted trend line predicted -13.98 impressions
   * on day one, so the old tile printed nothing for impressions and nothing for
   * CTR, and reported average position as a 45.8% IMPROVEMENT across a window
   * in which the real position got worse.
   */
  it('produces a real figure where the fitted-line baseline produced none', () => {
    // Independent raw UTC date seed: 138 days, two 69-day halves.
    const rows: GscDailyRow[] = Array.from({ length: 138 }, (_, index) => {
      const date = new Date('2026-03-30T00:00:00Z')
      date.setUTCDate(date.getUTCDate() + index)
      const prior = index < 69
      return day(date.toISOString().slice(0, 10),
        index % 69 < (prior ? 14 : 35) ? 1 : 0,
        prior ? 7 : 41, prior ? 22.6 : 24.2)
    })
    const result = computeGscPeriodComparison(rows)!
    expect(result).toEqual({
      days: 69,
      basis: 'split-window',
      prior: {
        startDate: '2026-03-30', endDate: '2026-06-06',
        clicks: 14, impressions: 483, ctr: expect.closeTo(14 / 483, 10),
        position: expect.closeTo(22.6, 10), source: 'property-daily',
      },
      trailing: {
        startDate: '2026-06-07', endDate: '2026-08-14',
        clicks: 35, impressions: 2829, ctr: expect.closeTo(35 / 2829, 10),
        position: expect.closeTo(24.2, 10), source: 'property-daily',
      },
      comparable: true,
      change: {
        clicks: 1.5, impressions: expect.closeTo(34 / 7, 10),
        // CTR fell by 47/82; position rose by 1.6/22.6, a worse rank.
        ctr: expect.closeTo(-47 / 82, 10), position: expect.closeTo(1.6 / 22.6, 10),
      },
      // The same movement in each metric's own unit: CTR in points, position in places.
      difference: {
        clicks: 21, impressions: 2346,
        // 35/2829 - 14/483 = -0.0166136443…, sent at fraction wire precision (eight decimals).
        ctr: -0.01661364, position: expect.closeTo(1.6, 10),
      },
    })
  })
})

/**
 * The route merges two Search Console sources per date: the un-dimensioned
 * `gsc_daily_totals` table and, for dates it lacks, `SUM(gsc_search_data)`.
 * They are NOT interchangeable — on one real property-month the same period
 * reads 1,142 clicks / 34,916 impressions from the first and 792 / 45,266 from
 * the second, because Google withholds rare queries and fans one impression out
 * across every query x page x country x device row.
 *
 * An install that synced dimensioned data before the property table existed has
 * exactly this shape: an older half from one source, a newer half from the
 * other. Dividing one by the other reports the gap between two counting methods
 * as if the site had changed.
 */
describe('mixed measurement sources', () => {
  const prop = (date: string, c: number, i: number) => day(date, c, i, 10, true)
  const dim = (date: string, c: number, i: number) => day(date, c, i, null, false)

  it('refuses to compare a dimensioned prior against a property-daily trailing', () => {
    const result = computeGscPeriodComparison([
      dim('2026-03-01', 792, 45266), dim('2026-03-02', 792, 45266),
      prop('2026-03-03', 1142, 34916), prop('2026-03-04', 1142, 34916),
    ])!
    expect(result.prior.source).toBe('dimensioned')
    expect(result.trailing.source).toBe('property-daily')
    expect(result.comparable).toBe(false)
    // A flat property would otherwise report clicks +44%, impressions -23%.
    expect(result.change.clicks).toBeNull()
    expect(result.change.impressions).toBeNull()
    expect(result.change.ctr).toBeNull()
    expect(result.change.position).toBeNull()
    // The figures themselves are still reported, so a caller can show levels.
    expect(result.prior.clicks).toBe(1584)
    expect(result.trailing.clicks).toBe(2284)
  })

  it('withholds every change for any placement of dimensioned days, including identical mixed periods', () => {
    for (let mask = 0; mask < 16; mask++) {
      const dimensioned = [1, 2, 4, 8].map(bit => (mask & bit) !== 0)
      const evidence = dimensioned.map((fallback, i) => (fallback ? dim : prop)('2026-03-0' + (i + 1), i < 2 ? 10 : 20, 100))
      const result = computeGscPeriodComparison(evidence)!
      const sources = ['property-daily', 'mixed', 'dimensioned']
      expect(result.prior.source).toBe(sources[dimensioned.slice(0, 2).filter(Boolean).length])
      expect(result.trailing.source).toBe(sources[dimensioned.slice(2).filter(Boolean).length])
      if (dimensioned.includes(true)) {
        expect(result.comparable).toBe(false)
        const unavailable = { clicks: null, impressions: null, ctr: null, position: null }
        expect(result.change).toEqual(unavailable)
        expect(result.difference).toEqual(unavailable)
      } else {
        expect(result.comparable).toBe(true)
        expect(result.change.clicks).toBe(1)
      }
    }
  })

  it('refuses dimensioned evidence even when the other half is empty', () => {
    const result = computeGscPeriodComparison(
      [dim('2026-03-01', 10, 100), dim('2026-03-02', 10, 100)],
      { startDate: '2026-03-01', endDate: '2026-03-10' },
    )!
    expect(result.prior.source).toBe('dimensioned')
    expect(result.trailing.source).toBe('empty')
    expect(result.comparable).toBe(false)
    expect(result.change.clicks).toBeNull()
  })
})

/**
 * The `basis` label is the module's whole statement about WHICH two periods it
 * measured. `days` alone cannot say: 45 means "half of a 90-day window" under
 * one basis and "a 45-day window and the 45 days before it" under the other,
 * and a tile printing "vs prior 45d" for the first is what sent a reader here
 * asking why pressing 90d produced 45.
 */
describe('computeGscPeriodComparison basis', () => {
  const march = [
    day('2026-03-01', 10, 100), day('2026-03-02', 10, 100),
    day('2026-03-03', 10, 100), day('2026-03-04', 10, 100),
    day('2026-03-05', 30, 100), day('2026-03-06', 30, 100),
    day('2026-03-07', 30, 100), day('2026-03-08', 30, 100),
  ]

  it('defaults to split-window, so a caller that never opted in is unchanged', () => {
    const result = computeGscPeriodComparison(march)
    expect(result?.basis).toBe('split-window')
    expect(result?.days).toBe(4)
  })

  it('reports the basis the caller passed without inferring it from the span', () => {
    // The caller selects the label; both bases retain the same measured span.
    for (const basis of ['prior-window', 'split-window'] as const) {
      expect(computeGscPeriodComparison(march, {
        startDate: '2026-03-01', endDate: '2026-03-08', basis,
      })).toEqual({
        days: 4,
        basis,
        prior: {
          startDate: '2026-03-01', endDate: '2026-03-04',
          clicks: 40, impressions: 400, ctr: 0.1, position: null, source: 'property-daily',
        },
        trailing: {
          startDate: '2026-03-05', endDate: '2026-03-08',
          clicks: 120, impressions: 400, ctr: 0.3, position: null, source: 'property-daily',
        },
        comparable: true,
        change: { clicks: 2, impressions: 0, ctr: expect.closeTo(2, 10), position: null },
        difference: { clicks: 80, impressions: 0, ctr: 0.2, position: null },
      })
    }
  })
})
