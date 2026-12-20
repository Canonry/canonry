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

  it('renders the measured miss rate through the shared percent formatter', () => {
    // 23 of 40 misses gives 57.49999999999999 once multiplied.
    const result = scoreContentTarget({ ...combined, recentMissRate: 1 - 17 / 40 })
    expect(result.drivers).toContain('missed in 57.5% of measured answers')
  })
})
