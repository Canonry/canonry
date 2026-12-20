import { describe, it, expect } from 'vitest'

import { scoreContentTarget } from '../src/content-scorer.js'

const baseInput = {
  gscImpressions: 0,
  aiReferralFactor: 0,
  competitorCount: 0,
  citedCompetitorCount: 0,
  recentMissRate: 0,
  citationCount: 0,
  ourCitedRate: 0,
  action: 'create' as const,
  hasPage: false,
  position: null,
}

describe('scoreContentTarget', () => {
  const competitor = { competitorCount: 3, citedCompetitorCount: 3, recentMissRate: 0.8, citationCount: 5 }
  const combined = { ...baseInput, ...competitor, gscImpressions: 1200, aiReferralFactor: 0.1 }

  it('ranks queries with either source of demand alone', () => {
    const organic = scoreContentTarget({ ...baseInput, gscImpressions: 1200 })
    expect(organic.demandSource).toBe('gsc')
    expect(organic.score).toBeCloseTo(7.09090982, 7)
    expect(organic.drivers).toContain('1.2k GSC impressions')

    const gap = scoreContentTarget({ ...baseInput, ...competitor })
    expect(gap.demandSource).toBe('competitor-evidence')
    expect(gap.score).toBeCloseTo(5.54517744, 7)
    expect(gap.drivers).toEqual(expect.arrayContaining(['3 competitors cited', 'no existing page']))
    expect(scoreContentTarget(baseInput).score).toBe(0)
  })

  it('boosts only GSC demand, adds competitor evidence, then discounts queries already won', () => {
    const result = scoreContentTarget(combined)
    expect(result.demandSource).toBe('both')
    expect(result.scoreBreakdown.demand).toBeCloseTo(7.80000080, 7)
    expect(result.scoreBreakdown.competitor).toBeCloseTo(5.54517744, 7)
    expect(result.scoreBreakdown.absence).toBe(1)
    expect(result.scoreBreakdown.gapSeverity).toBe(1)
    expect(result.score).toBeCloseTo(13.34517825, 7)
    expect(result.drivers).toEqual(expect.arrayContaining(['3 competitors cited', '1.2k GSC impressions']))

    const winning = scoreContentTarget({ ...combined, ourCitedRate: 0.9 })
    expect(winning.scoreBreakdown.absence).toBeCloseTo(0.1)
    expect(winning.score).toBeCloseTo(1.33451782, 7)
    expect(scoreContentTarget({ ...combined, ourCitedRate: 1 }).score).toBe(0)
  })

  it('weights the same opportunity by the recommended action', () => {
    for (const [action, severity, score] of [
      ['add-schema', 0.7, 9.34162477],
      ['expand', 0.6, 8.00710695],
      ['refresh', 0.4, 5.33807130],
      [null, 0, 0],
    ] as const) {
      const result = scoreContentTarget({ ...combined, action })
      expect(result.scoreBreakdown.gapSeverity, String(action)).toBe(severity)
      expect(result.score, String(action)).toBeCloseTo(score, 7)
    }
  })

  it('scales demand and competition logarithmically at different volumes', () => {
    const low = scoreContentTarget({ ...baseInput, gscImpressions: 10, competitorCount: 1, recentMissRate: 1, citationCount: 1 })
    const high = scoreContentTarget({ ...baseInput, gscImpressions: 10000, competitorCount: 5, recentMissRate: 1, citationCount: 10 })
    expect(low.scoreBreakdown.demand).toBeCloseTo(2.39789527, 7)
    expect(high.scoreBreakdown.demand).toBeCloseTo(9.21044037, 7)
    expect(low.scoreBreakdown.competitor).toBeCloseTo(0.69314718, 7)
    expect(high.scoreBreakdown.competitor).toBeCloseTo(17.91759469, 7)
  })

  it('states the recent miss rate through the shared percent rule', () => {
    const drivers = (recentMissRate: number) => scoreContentTarget({
      ...baseInput,
      competitorCount: 3,
      recentMissRate,
      citationCount: 5,
    }).drivers
    expect(drivers(0.8)).toContain('missed in 80.0% of measured answers')
    expect(drivers(2 / 3)).toContain('missed in 66.7% of measured answers')
    // 23 of 40 missed is 57.49999999999999 once multiplied; it still reads its exact tenth.
    expect(drivers(1 - 17 / 40)).toContain('missed in 57.5% of measured answers')
    expect(drivers(1)).toContain('missed in 100% of measured answers')
    // An out-of-range rate is clamped before it is shown.
    expect(drivers(1.4)).toContain('missed in 100% of measured answers')
    // Below the 50% floor the driver is not stated at all.
    expect(drivers(0.49).some((d) => d.startsWith('missed in'))).toBe(false)
  })
})
