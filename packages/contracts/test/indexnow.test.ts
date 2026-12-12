import { describe, expect, it } from 'vitest'
import {
  defaultIndexNowKeyFileUrl,
  indexNowKeyPreview,
  indexNowKeySchema,
  indexNowOutcomeTookUrls,
  indexNowSubmissionOutcome,
  indexNowSubmitRequestSchema,
  IndexNowSubmissionOutcomes,
  redactIndexNowKey,
  type IndexNowSubmissionOutcome,
} from '../src/indexnow.js'

describe('indexNowKeyPreview', () => {
  it.each([
    ['a 32-character key', '7c1f0e9b2d4a4c6e8f1a3b5d7e9f0a2c', '7c1f…0a2c'],
    ['the shortest valid key', 'abcd1234', 'ab…34'],
    ['a 12-character key', 'abcdef123456', 'abc…456'],
    ['a key too short to show any of', 'abc', '…'],
  ])('shows the ends of %s, never more than half of it', (_label, key, preview) => {
    expect(indexNowKeyPreview(key)).toBe(preview)
    const shown = preview.replace('…', '').length
    expect(shown).toBeLessThanOrEqual(key.length / 2)
  })
})

describe('redactIndexNowKey', () => {
  const key = '7c1f0e9b2d4a4c6e8f1a3b5d7e9f0a2c'

  it('replaces every occurrence of the key with its preview', () => {
    const text = `https://www.site.test/${key}.txt answered 404; expected ${key}`
    expect(redactIndexNowKey(text, key)).toBe('https://www.site.test/7c1f…0a2c.txt answered 404; expected 7c1f…0a2c')
  })

  it('leaves text without the key, or with no key given, unchanged', () => {
    expect(redactIndexNowKey('The key file is empty.', key)).toBe('The key file is empty.')
    expect(redactIndexNowKey('anything', '')).toBe('anything')
  })
})

describe('defaultIndexNowKeyFileUrl', () => {
  it('puts the key file at the root of the host, whatever the origin\'s form', () => {
    expect(defaultIndexNowKeyFileUrl('https://www.site.test', 'abcd1234')).toBe('https://www.site.test/abcd1234.txt')
    expect(defaultIndexNowKeyFileUrl('https://www.site.test/', 'abcd1234')).toBe('https://www.site.test/abcd1234.txt')
  })
})

describe('indexNowSubmissionOutcome', () => {
  it.each<[number | null, IndexNowSubmissionOutcome, boolean]>([
    [200, IndexNowSubmissionOutcomes.accepted, true],
    [204, IndexNowSubmissionOutcomes.accepted, true],
    [202, IndexNowSubmissionOutcomes['pending-key-validation'], true],
    [400, IndexNowSubmissionOutcomes.rejected, false],
    [403, IndexNowSubmissionOutcomes.rejected, false],
    [422, IndexNowSubmissionOutcomes.rejected, false],
    [429, IndexNowSubmissionOutcomes['rate-limited'], false],
    [500, IndexNowSubmissionOutcomes.failed, false],
    [503, IndexNowSubmissionOutcomes.failed, false],
    [301, IndexNowSubmissionOutcomes.failed, false],
    [null, IndexNowSubmissionOutcomes.failed, false],
  ])('reads HTTP %s as %s', (status, outcome, tookUrls) => {
    expect(indexNowSubmissionOutcome(status)).toBe(outcome)
    expect(indexNowOutcomeTookUrls(outcome)).toBe(tookUrls)
  })
})

describe('indexNowKeySchema', () => {
  it.each([
    ['8 characters', 'abcd1234'],
    ['128 characters', 'a'.repeat(128)],
    ['dashes', 'abcd-1234-EFGH'],
  ])('accepts a key of %s', (_label, key) => {
    expect(indexNowKeySchema.parse(key)).toBe(key)
  })

  it('trims surrounding whitespace before checking', () => {
    expect(indexNowKeySchema.parse('  abcd1234\n')).toBe('abcd1234')
  })

  it.each([
    ['7 characters', 'abc1234'],
    ['129 characters', 'a'.repeat(129)],
    ['an underscore', 'abcd_1234'],
    ['an inner space', 'abcd 1234'],
  ])('refuses a key with %s, in IndexNow\'s own terms', (_label, key) => {
    const result = indexNowKeySchema.safeParse(key)
    expect(result.success).toBe(false)
    expect(result.error?.issues[0]?.message).toBe('An IndexNow key is 8 to 128 characters: letters, digits and dashes.')
  })
})

describe('indexNowSubmitRequestSchema since', () => {
  it.each(['2026-12-01', '2026-12-01T10:00:00Z', '2026-12-01T10:00:00+02:00'])('accepts %s', (since) => {
    expect(indexNowSubmitRequestSchema.parse({ since }).since).toBe(since)
  })

  it.each(['12/01/2026', '2026-12-01T10:00:00', 'yesterday', '2026-13-01'])('refuses %s', (since) => {
    expect(indexNowSubmitRequestSchema.safeParse({ since }).success).toBe(false)
  })
})
