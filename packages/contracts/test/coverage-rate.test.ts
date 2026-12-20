import { expect, it } from 'vitest'
import { rateOverChecked, rateOverCheckedAnswers } from '../src/coverage-rate.js'

it('adding excluded answers preserves the measured fraction and reports only nonempty exclusion buckets', () => {
  // Construct the population from disjoint buckets. Even a single positive
  // among thousands of misses is an exact fraction on the wire.
  for (const hits of [0, 1, 3, 10]) {
    for (const misses of [0, 1, 2, 4, 6, 10_000]) {
      const denominator = hits + misses
      const measured = denominator ? { numerator: hits, denominator, rate: hits / denominator } : null
      for (const unchecked of [0, 1, 3]) {
        for (const citationNotMeasured of [0, 1, 3]) {
          const total = denominator + unchecked + citationNotMeasured
          const result = rateOverCheckedAnswers(hits, total, { unchecked, citationNotMeasured })
          expect(result, JSON.stringify({ hits, misses, unchecked, citationNotMeasured })).toStrictEqual(measured && {
            ...measured,
            ...(unchecked && { unchecked }),
            ...(citationNotMeasured && { citationNotMeasured }),
          })
        }
        for (const field of ['unchecked', 'unattributed'] as const) {
          const single = rateOverChecked(hits, denominator + unchecked, unchecked, field)
          expect(single).toStrictEqual(measured && { ...measured, ...(unchecked && { [field]: unchecked }) })
        }
      }
    }
  }
})

it('keeps the wire order numerator, denominator, rate, then the count', () => {
  expect(JSON.stringify(rateOverChecked(1, 3, 1, 'unattributed')))
    .toBe('{"numerator":1,"denominator":2,"rate":0.5,"unattributed":1}')
})

it('refuses invalid counts, over-exclusion and positives outside the measured population', () => {
  expect(() => rateOverChecked(-1, 3, 0, 'unchecked')).toThrow(RangeError)
  expect(() => rateOverChecked(1.5, 3, 0, 'unchecked')).toThrow(RangeError)
  expect(() => rateOverChecked(0, 1.5, 0, 'unchecked')).toThrow(RangeError)
  expect(() => rateOverChecked(0, 3, -1, 'unchecked')).toThrow(RangeError)
  expect(() => rateOverChecked(0, 3, 4, 'unchecked')).toThrow(RangeError)
  expect(() => rateOverChecked(3, 3, 1, 'unchecked')).toThrow(RangeError)
  expect(() => rateOverCheckedAnswers(0, 2, { unchecked: 2, citationNotMeasured: 1 })).toThrow(RangeError)
  expect(() => rateOverCheckedAnswers(2, 3, { citationNotMeasured: 2 })).toThrow(RangeError)
})
