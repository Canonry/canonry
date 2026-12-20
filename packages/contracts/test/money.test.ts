import fc from 'fast-check'
import { describe, test, expect } from 'vitest'
import { dollarsToMicros, microsToDollars, formatMicros } from '../src/money.js'

test('decimal currency and integer micros agree exactly down to a single micro', () => {
  // Construct the decimal independently of either conversion.
  fc.assert(fc.property(fc.nat(1_000_000_000), micros => {
    const digits = String(micros).padStart(7, '0')
    const decimal = Number(`${digits.slice(0, -6)}.${digits.slice(-6)}`)
    expect(dollarsToMicros(decimal)).toBe(micros)
    expect(microsToDollars(micros)).toBe(decimal)
  }), {
    seed: 3928, numRuns: 24,
    examples: [[0], [1], [570_000], [1_710_000], [2_600_000], [39_280_000], [104_050_000], [150_000_000]],
  })
  expect(dollarsToMicros(0.1 + 0.2)).toBe(300_000)
})

describe('formatMicros', () => {
  test('formats micros as a currency string', () => {
    expect(formatMicros(39_280_000)).toBe('$39.28')
    expect(formatMicros(150_000_000)).toBe('$150.00')
    expect(formatMicros(0)).toBe('$0.00')
  })

  test('respects the currency code', () => {
    expect(formatMicros(2_000_000, 'EUR')).toBe('€2.00')
  })

  test('keeps cents for sub-dollar values', () => {
    expect(formatMicros(570_000)).toBe('$0.57')
  })

  test('shows sub-cent amounts at a fixed precision when asked', () => {
    expect(formatMicros(14_200, 'USD', { fractionDigits: 4 })).toBe('$0.0142')
    expect(formatMicros(53_125, 'USD', { fractionDigits: 4 })).toBe('$0.0531')
    expect(formatMicros(0, 'USD', { fractionDigits: 4 })).toBe('$0.0000')
    expect(formatMicros(12_345_678, 'USD', { fractionDigits: 4 })).toBe('$12.3457')
  })

  test('without the option, a positive amount below the shown precision rounds to zero', () => {
    expect(formatMicros(49, 'USD', { fractionDigits: 4 })).toBe('$0.0000')
    expect(formatMicros(4_999)).toBe('$0.00')
  })

  test('marks a positive amount below the shown precision instead of printing zero', () => {
    const tiny = { fractionDigits: 4, showTinyAsLessThan: true }
    expect(formatMicros(0, 'USD', tiny)).toBe('$0.0000')
    expect(formatMicros(1, 'USD', tiny)).toBe('<$0.0001')
    expect(formatMicros(49, 'USD', tiny)).toBe('<$0.0001')
    // 0.00005 rounds half up to the smallest shown step, so it is shown as is.
    expect(formatMicros(50, 'USD', tiny)).toBe('$0.0001')
    expect(formatMicros(149, 'USD', tiny)).toBe('$0.0001')
    expect(formatMicros(1_635_400, 'USD', tiny)).toBe('$1.6354')
  })

  test('takes the smallest step from the precision in use', () => {
    expect(formatMicros(4_999, 'USD', { showTinyAsLessThan: true })).toBe('<$0.01')
    expect(formatMicros(5_000, 'USD', { showTinyAsLessThan: true })).toBe('$0.01')
    expect(formatMicros(400_000, 'JPY', { showTinyAsLessThan: true })).toBe('<¥1')
  })
})
