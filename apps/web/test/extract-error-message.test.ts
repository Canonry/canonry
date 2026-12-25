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

  // Chrome, Firefox and Safari each word a request without an answer in their own way.
  test.each(['Failed to fetch', 'Failed to fetch (canonry.example)', 'NetworkError when attempting to fetch resource.', 'Load failed'])(
    'says that no answer came, not "%s"', words => {
      expect(extractErrorMessage(new TypeError(words))).toBe('Canonry did not answer.')
      expect(extractApiErrorInfo(new TypeError(words), 'Could not save')).toEqual({ message: 'Canonry did not answer.' })
    },
  )

  test.each([
    new TypeError('Failed to fetch dynamically imported module: https://canonry.example/assets/page.js'),
    new TypeError('names is not iterable'),
    new Error('Load failed'),
  ])('keeps the words of an error that says something else: %s', error => {
    expect(extractErrorMessage(error)).toBe(error.message)
  })

  test('ignores malformed details in a generated query rejection', () => {
    expect(extractApiErrorInfo({ error: { code: 'FORBIDDEN', details: ['invalid'] } }).details).toBeUndefined()
  })
})
