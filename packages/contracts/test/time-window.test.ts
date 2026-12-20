import { describe, expect, it } from 'vitest'
import { parseWindowToken } from '../src/time-window.js'

describe('window token grammar', () => {
  it.each([['7d', { days: 7 }], ['28d', { days: 28 }], ['all', 'all'], ['30', { days: 30 }], [90, { days: 90 }]])('parses %s independently of a command allowed set', (value, expected) => {
    expect(parseWindowToken(value as string | number)).toEqual(expected)
  })
  it.each(['', '0d', '-7d', '7D', '1w', ' 7d', '7d ', '1.5', '9007199254740992'])('refuses malformed or unsafe token %s', value => {
    expect(parseWindowToken(value)).toBeNull()
  })
})
