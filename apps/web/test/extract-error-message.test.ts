import { describe, expect, test } from 'vitest'

import { extractErrorMessage, extractApiErrorInfo } from '../src/lib/extract-error-message.js'

describe('dashboard error normalization', () => {
  test('preserves flat refusal fields without coercing a server object to text', () => {
    const fields = { code: 'FORBIDDEN', details: { reason: 'gsc-api-disabled' } }
    expect(extractApiErrorInfo({ ...fields, toString: 'unavailable' })).toEqual({ ...fields, message: 'Request failed' })
  })

  test('stringifies null and undefined', () => {
    expect(extractErrorMessage(null)).toBe('null')
    expect(extractErrorMessage(undefined)).toBe('undefined')
  })

  test('ignores malformed details in a generated query rejection', () => {
    expect(extractApiErrorInfo({ error: { code: 'FORBIDDEN', details: ['invalid'] } }).details).toBeUndefined()
  })
})
