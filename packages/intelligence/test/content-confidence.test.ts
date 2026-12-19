import { expect, it } from 'vitest'
import { calculateActionConfidence } from '../src/content-confidence.js'

it('requires both 100 GSC impressions and three runs for high confidence', () => {
  const dense = { hasGsc: true, gscImpressions: 100, runsOfHistory: 3, hasCompetitorEvidence: true, hasInventoryMatch: false }
  expect(calculateActionConfidence(dense)).toBe('high')
  expect(calculateActionConfidence({ ...dense, gscImpressions: 99 })).toBe('medium')
  expect(calculateActionConfidence({ ...dense, runsOfHistory: 2 })).toBe('medium')
})

it('without GSC, only a matching page lifts confidence above low', () => {
  const gap = { hasGsc: false, gscImpressions: 0, runsOfHistory: 3, hasCompetitorEvidence: true, hasInventoryMatch: false }
  expect(calculateActionConfidence(gap)).toBe('low')
  expect(calculateActionConfidence({ ...gap, hasCompetitorEvidence: false, runsOfHistory: 0 })).toBe('low')
  expect(calculateActionConfidence({ ...gap, hasInventoryMatch: true })).toBe('medium')
})
