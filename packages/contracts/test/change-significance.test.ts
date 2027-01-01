import { describe, expect, it } from 'vitest'
import { isRealChange, isRealDailyChange } from '../src/change-significance.js'

describe('isRealChange', () => {
  it('requires strictly more than 2 answers and at least 5 percentage points on the same models', () => {
    // 2 answers moved on a small denominator exceeds 5 pts, yet stays below >2 answers.
    expect(isRealChange({ numerator: 1, denominator: 10 }, { numerator: 3, denominator: 10 }, true)).toBe(false)
    // 3 answers moved on a large denominator stays below 5 pts (3/100 = 3%).
    expect(isRealChange({ numerator: 10, denominator: 100 }, { numerator: 13, denominator: 100 }, true)).toBe(false)
    // 3 answers moved and exactly 5.0 pts on 60 answers (IEEE-754 sensitive: 9/60 - 6/60 = 0.04999999999999999).
    expect(isRealChange({ numerator: 6, denominator: 60 }, { numerator: 9, denominator: 60 }, true)).toBe(true)
    expect(isRealChange({ numerator: 12, denominator: 60 }, { numerator: 9, denominator: 60 }, true)).toBe(true)
    // Just under 5 pts on 61 answers (3/61 ≈ 4.918%).
    expect(isRealChange({ numerator: 6, denominator: 61 }, { numerator: 9, denominator: 61 }, true)).toBe(false)
    // 4 answers moved and 10 pts down on the same models.
    expect(isRealChange({ numerator: 14, denominator: 40 }, { numerator: 10, denominator: 40 }, true)).toBe(true)
    // Changing AI models always suppresses significance.
    expect(isRealChange({ numerator: 14, denominator: 40 }, { numerator: 10, denominator: 40 }, false)).toBe(false)
  })

  it('handles unequal denominators cleanly with exact rational comparison', () => {
    // 6/60 (10%) vs 9/60 (15%) is +5 pts, while 6/60 (10%) vs 9/61 (<14.76%) is <5 pts.
    expect(isRealChange({ numerator: 6, denominator: 60 }, { numerator: 9, denominator: 61 }, true)).toBe(false)
    // 3/100 (3%) vs 8/100 (8%) is exact +5 pts; 6/80 (7.5%) vs 10/80 (12.5%) is exact +5 pts.
    expect(isRealChange({ numerator: 6, denominator: 80 }, { numerator: 10, denominator: 80 }, true)).toBe(true)
  })

  it('returns false for empty, negative, or non-finite counts', () => {
    expect(isRealChange({ numerator: 0, denominator: 0 }, { numerator: 5, denominator: 10 }, true)).toBe(false)
    expect(isRealChange({ numerator: 5, denominator: 10 }, { numerator: 0, denominator: 0 }, true)).toBe(false)
    expect(isRealChange({ numerator: -1, denominator: 10 }, { numerator: 5, denominator: 10 }, true)).toBe(false)
    expect(isRealChange({ numerator: 5, denominator: 10 }, { numerator: Number.NaN, denominator: 10 }, true)).toBe(false)
    expect(isRealChange({ numerator: 5, denominator: Number.POSITIVE_INFINITY }, { numerator: 10, denominator: 10 }, true)).toBe(false)
  })
})

describe('isRealDailyChange', () => {
  it('requires at least 100 in the earlier period and at least a 10% move', () => {
    expect(isRealDailyChange(99, 500)).toBe(false)
    expect(isRealDailyChange(0, 100)).toBe(false)
    expect(isRealDailyChange(100, 109)).toBe(false)
    expect(isRealDailyChange(100, 110)).toBe(true)
    expect(isRealDailyChange(100, 91)).toBe(false)
    expect(isRealDailyChange(100, 90)).toBe(true)
    // Above 999% stays a real change (numbers.md only changes how it is phrased).
    expect(isRealDailyChange(100, 1_200)).toBe(true)
    expect(isRealDailyChange(140, 126)).toBe(true)
    expect(isRealDailyChange(300, 330)).toBe(true)
    expect(isRealDailyChange(300, 329)).toBe(false)
  })

  it('returns false for negative or non-finite values', () => {
    expect(isRealDailyChange(-100, 200)).toBe(false)
    expect(isRealDailyChange(100, -10)).toBe(false)
    expect(isRealDailyChange(Number.NaN, 150)).toBe(false)
    expect(isRealDailyChange(100, Number.POSITIVE_INFINITY)).toBe(false)
  })
})
