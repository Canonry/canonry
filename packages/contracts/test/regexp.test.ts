import { describe, expect, it } from 'vitest'
import { escapeRegExp } from '../src/regexp.js'

describe('escapeRegExp', () => {
  it('treats arbitrary punctuation in names and query text as literal text', () => {
    const query = 'C++ (guide) [2026] | $5.00? ^*{2} \\'
    const escaped = escapeRegExp(query)
    expect(escaped).toBe(String.raw`C\+\+ \(guide\) \[2026\] \| \$5\.00\? \^\*\{2\} \\`)
    const pattern = new RegExp(`^${escaped}$`)
    expect(pattern.test(query)).toBe(true)
    expect(pattern.test(query.replace('5.00', '5x00'))).toBe(false)
  })

  it('returns an empty string for empty input', () => {
    expect(escapeRegExp('')).toBe('')
  })

  it('leaves ordinary characters untouched', () => {
    expect(escapeRegExp('abc-123_é /=')).toBe('abc-123_é /=')
  })

  it('blanks every occurrence of a secret that contains metacharacters, and nothing else', () => {
    const secret = 'a+b.c?(d)'
    const body = `token ${secret} rejected; retry with ${secret} or aab-c`
    expect(body.replace(new RegExp(escapeRegExp(secret), 'g'), '***')).toBe('token *** rejected; retry with *** or aab-c')
  })
})
