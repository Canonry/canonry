import fc from 'fast-check'
import { it, expect } from 'vitest'
import { escapeLikePattern } from '../src/sql-like.js'

it('searches for literal text even when the term already contains escape sequences', () => {
  const tokens = fc.constantFrom('100', '%', '_', '\\', 'off', ' ', 'café.com', 'hello world')
  fc.assert(fc.property(fc.array(tokens, { maxLength: 20 }), parts => {
    const text = parts.join('')
    const escaped = escapeLikePattern(text)
    // Decoding only legal backslash escapes must recover the original,
    // with no wildcard or unpaired escape left for LIKE to interpret.
    expect(escaped).toMatch(/^(?:[^\\%_]|\\[\\%_])*$/)
    expect(escaped.replace(/\\(.)/g, '$1')).toBe(text)
  }), {
    seed: 100, numRuns: 16,
    examples: [[['100', '%', '_', 'off', '%']], [['\\', '%']], [['hello world']], [[]], [['café.com']]],
  })
})
