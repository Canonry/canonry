import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import { parseWindowToken } from '../src/time-window.js'

describe('window token grammar', () => {
  it('accepts safe positive counts in numeric, plain text and day forms', () => {
    expect(parseWindowToken('all')).toBe('all')
    fc.assert(fc.property(fc.integer({ min: 1, max: Number.MAX_SAFE_INTEGER }), days => {
      expect(parseWindowToken(days)).toEqual({ days })
      expect(parseWindowToken(String(days))).toEqual({ days })
      expect(parseWindowToken(`${days}d`)).toEqual({ days })
    }), { seed: 28, numRuns: 12, examples: [[1], [7], [28], [30], [90], [Number.MAX_SAFE_INTEGER]] })
  })
  it.each(['', '0d', '-7d', '7D', '1w', ' 7d', '7d ', '1.5', '9007199254740992'])('refuses malformed or unsafe token %s', value => {
    expect(parseWindowToken(value)).toBeNull()
  })
})
