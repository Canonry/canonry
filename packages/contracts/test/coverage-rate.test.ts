import { expect, it } from 'vitest'
import { rateOverChecked, rateOverCheckedAnswers } from '../src/coverage-rate.js'

it('keeps the wire order and native precision of a rare hit', () => {
  expect(JSON.stringify(rateOverChecked(1, 10_002, 1, 'unattributed')))
    .toBe('{"numerator":1,"denominator":10001,"rate":0.00009999000099990002,"unattributed":1}')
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
