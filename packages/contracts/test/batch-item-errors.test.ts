import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  AppError,
  BatchItemErrorCodes,
  batchItemErrorCode,
  batchItemErrorCodeSchema,
  batchItemRefusal,
  batchItemSent,
  httpStatusOf,
  providerError,
  quotaExceeded,
  validationError,
} from '../src/index.js'

/** An upstream client error as integrations throw them: the status on `status`. */
function upstream(message: string, status: number, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), { status }, extra)
}

describe('batchItemErrorCodeSchema', () => {
  it('is exactly the four existing error codes a failed batch item can carry', () => {
    expect(batchItemErrorCodeSchema.options).toEqual(['VALIDATION_ERROR', 'NOT_FOUND', 'FORBIDDEN', 'PROVIDER_ERROR'])
    expect(batchItemErrorCodeSchema.safeParse('QUOTA_EXCEEDED').success).toBe(false)
  })
})

// A retryable error alone says nothing about whether a provider acted.
// Check both fields on the same failure, as indexing responses return them.
describe('failed batch item', () => {
  it('retains the same refusal and sent status across client-specific HTTP error envelopes', () => {
    const shape = fc.constantFrom('status', 'statusCode', 'response', 'details')
    fc.assert(fc.property(fc.integer({ min: 200, max: 599 }), shape, (status, field) => {
      const fields = { status, statusCode: status, response: { status }, details: { httpStatus: status } }
      const error = Object.assign(new Error('Upstream failure'), { [field]: fields[field] })
      expect(httpStatusOf(error)).toBe(status)
      const clientError = status >= 400 && status < 500 && status !== 429
      const code = !clientError ? 'PROVIDER_ERROR'
        : [401, 403].includes(status) ? 'FORBIDDEN' : status === 404 ? 'NOT_FOUND' : 'VALIDATION_ERROR'
      expect(batchItemErrorCode(error)).toBe(code)
      expect(batchItemSent(error)).toBe(status !== 429)
    }), {
      seed: 422, numRuns: 30,
      examples: [
        [429, 'status'], [429, 'statusCode'], [429, 'details'], [503, 'status'], [503, 'response'],
        [502, 'statusCode'], [200, 'status'], [401, 'status'], [403, 'status'], [403, 'statusCode'],
        [404, 'status'], [404, 'statusCode'], [400, 'status'], [400, 'statusCode'], [422, 'details'],
      ],
    })
  })

  it.each([
    ['Google 403 rateLimitExceeded body', upstream('GSC API error (403): {"error":{"errors":[{"reason":"rateLimitExceeded"}]}}', 403), 'PROVIDER_ERROR', false],
    ['Google 403 daily quota body', upstream('GSC API error (403): Quota exceeded for quota metric \'Publish requests\'', 403), 'PROVIDER_ERROR', false],
    ['Bing 400 ThrottleHost body', upstream('Bing API error (400): {"ErrorCode":5,"Message":"ERROR!!! ThrottleHost"}', 400), 'PROVIDER_ERROR', false],
    ['a 400 carrying Retry-After', upstream('slow', 400, { retryAfter: '30' }), 'PROVIDER_ERROR', false],
    ['a 503 that also asks to slow down', upstream('Service unavailable: too many requests, slow down', 503, { retryAfter: '30' }), 'PROVIDER_ERROR', true],
    ['a timeout', Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }), 'PROVIDER_ERROR', true],
    ['fetch failed (no status)', new TypeError('fetch failed'), 'PROVIDER_ERROR', true],
    ['Bing 400 that is not a throttle', upstream('Bing API error (400): {"ErrorCode":7,"Message":"ERROR!!! InvalidUrl"}', 400), 'VALIDATION_ERROR', true],
    ['Bing 400 InternalError', upstream('Bing API error (400): {"ErrorCode":1,"Message":"ERROR!!! InternalError"}', 400), 'VALIDATION_ERROR', true],
  ] as const)('%s → %s, with provider acceptance tracked separately', (_label, error, code, sent) => {
    expect(batchItemErrorCode(error)).toBe(code)
    expect(batchItemSent(error)).toBe(sent)
  })

  it('uses the status of an AppError and treats a missing answer as possibly sent', () => {
    for (const [error, code, sent] of [
      [validationError('bad'), BatchItemErrorCodes.VALIDATION_ERROR, true],
      [new AppError('NOT_FOUND', 'gone', 404), BatchItemErrorCodes.NOT_FOUND, true],
      [providerError('upstream'), BatchItemErrorCodes.PROVIDER_ERROR, true],
      [quotaExceeded('Google Indexing API'), BatchItemErrorCodes.PROVIDER_ERROR, false],
      [undefined, BatchItemErrorCodes.PROVIDER_ERROR, true],
      ['socket hang up', BatchItemErrorCodes.PROVIDER_ERROR, true],
    ] as const) {
      expect({ code: batchItemErrorCode(error), sent: batchItemSent(error) }, String(error)).toEqual({ code, sent })
    }
  })
})

describe('batchItemRefusal', () => {
  it.each([
    ['VALIDATION_ERROR', 400],
    ['NOT_FOUND', 404],
    ['FORBIDDEN', 403],
    ['PROVIDER_ERROR', 502],
  ] as const)('%s stands for an AppError with status %i and the item\'s own message', (code, statusCode) => {
    const refusal = batchItemRefusal(code, 'what the provider said')
    expect(refusal).toBeInstanceOf(AppError)
    expect(refusal).toMatchObject({ code, statusCode, message: 'what the provider said' })
  })
})

describe('httpStatusOf', () => {
  it('is undefined for no status, an out-of-range one, or a value that is not an object', () => {
    expect(httpStatusOf(new Error('fetch failed'))).toBeUndefined()
    expect(httpStatusOf({ status: 0 })).toBeUndefined()
    expect(httpStatusOf({ status: '500' })).toBeUndefined()
    expect(httpStatusOf(undefined)).toBeUndefined()
    expect(httpStatusOf('503')).toBeUndefined()
  })
})
