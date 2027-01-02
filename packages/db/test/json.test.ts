import fc from 'fast-check'
import { expect, test } from 'vitest'
import { parseJsonColumn } from '../src/json.js'

test('preserves JSON column values and returns the supplied fallback only for missing or corrupt storage', () => {
  const fallback = { url: '', events: [] as string[] }
  expect(parseJsonColumn(null, fallback)).toBe(fallback)
  expect(parseJsonColumn(undefined, fallback)).toBe(fallback)
  expect(parseJsonColumn('', fallback)).toBe(fallback)

  fc.assert(fc.property(fc.jsonValue({ maxDepth: 3 }), value => {
    const stored = JSON.stringify(value)
    // Round-tripping through storage canonicalizes negative zero.
    expect(JSON.stringify(parseJsonColumn(stored, fallback))).toBe(stored)
    expect(parseJsonColumn(stored + '!', fallback)).toBe(fallback)
  }), { seed: 480, numRuns: 24, examples: [[null], [false], [0], [['a', 'b']], [{ key: 'value' }]] })
})
