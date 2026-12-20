import { expect, it } from 'vitest'
import { calculateActionConfidence } from '../src/content-confidence.js'
import { classifyRegressionSeverity } from '../src/insight-severity.js'

it('bases action confidence on GSC and history, with inventory as the only fallback when GSC is absent', () => {
  // Each row is a band of impressions. Columns are runs of citation history.
  const history = [0, 2, 3, 4]
  const bands = [
    { impressions: [0, 99], withGsc: ['medium', 'medium', 'medium', 'medium'] },
    { impressions: [100, 101], withGsc: ['medium', 'medium', 'high', 'high'] },
  ]
  for (const { impressions, withGsc } of bands) {
    for (const gscImpressions of impressions) {
      for (const hasInventoryMatch of [false, true]) {
        for (const hasCompetitorEvidence of [false, true]) {
          const evidence = { gscImpressions, hasInventoryMatch, hasCompetitorEvidence }
          const tiers = (hasGsc: boolean) => history.map(runsOfHistory =>
            calculateActionConfidence({ ...evidence, hasGsc, runsOfHistory }))
          expect(tiers(true), JSON.stringify(evidence)).toEqual(withGsc)
          expect(tiers(false), JSON.stringify(evidence)).toEqual(history.map(() => hasInventoryMatch ? 'medium' : 'low'))
        }
      }
    }
  }
})

it('promotes a regression for traffic or recurrence, reserving critical for both and high for absent evidence', () => {
  const recurrence = [undefined, 0, 1, 2, 3]
  const bands = [
    { impressions: [undefined], tiers: ['high', 'low', 'low', 'high', 'high'] },
    { impressions: [0, 5, 9], tiers: ['low', 'low', 'low', 'high', 'high'] },
    { impressions: [10, 25, 50, 99], tiers: ['medium', 'medium', 'medium', 'high', 'high'] },
    { impressions: [100, 500], tiers: ['high', 'high', 'high', 'critical', 'critical'] },
  ]
  expect(classifyRegressionSeverity({})).toBe('high')
  expect(classifyRegressionSeverity({ recurrenceCount: 3 })).toBe('high')
  expect(classifyRegressionSeverity({ gscImpressions: 500 })).toBe('high')
  for (const { impressions, tiers } of bands) {
    for (const gscImpressions of impressions) {
      const actual = recurrence.map(recurrenceCount => classifyRegressionSeverity({ gscImpressions, recurrenceCount }))
      expect(actual, `impressions=${gscImpressions}`).toEqual(tiers)
    }
  }
})
