import fc from 'fast-check'
import { it, expect } from 'vitest'
import { parseBoundedRate } from '../src/formatting.js'

it('passes through a measured fraction and reports invalid GA readings as unavailable', () => {
  const reading = fc.double({ min: 0, max: 1, noNaN: true })
  fc.assert(fc.property(reading, value => {
    expect(parseBoundedRate(value)).toBe(value)
    expect(parseBoundedRate(value - 2)).toBeNull()
    expect(parseBoundedRate(value + 2)).toBeNull()
  }), { seed: 62, numRuns: 12, examples: [[0], [0.62], [1]] })
  expect([null, NaN, Infinity, -0.2, 1.4].map(parseBoundedRate)).toEqual([null, null, null, null, null])
})
