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

/** The WordPress client's error shape: the status on `statusCode`, no `status`. */
function wordpress(message: string, statusCode: number): Error {
  return Object.assign(new Error(message), { statusCode })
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
  it.each([
    // Rate limiting in every form, whatever status it wore.
    ['Google 429', upstream('Google API rate limit exceeded', 429), 'PROVIDER_ERROR', false],
    ['Google 403 rateLimitExceeded body', upstream('GSC API error (403): {"error":{"errors":[{"reason":"rateLimitExceeded"}]}}', 403), 'PROVIDER_ERROR', false],
    ['Google 403 daily quota body', upstream('GSC API error (403): Quota exceeded for quota metric \'Publish requests\'', 403), 'PROVIDER_ERROR', false],
    ['Bing 400 ThrottleHost body', upstream('Bing API error (400): {"ErrorCode":5,"Message":"ERROR!!! ThrottleHost"}', 400), 'PROVIDER_ERROR', false],
    ['a 400 carrying Retry-After', upstream('slow', 400, { retryAfter: '30' }), 'PROVIDER_ERROR', false],
    ['WordPress 429 on statusCode', wordpress('WordPress API rate limit exceeded', 429), 'PROVIDER_ERROR', false],
    ['a 429 on details.httpStatus', Object.assign(new Error('too fast'), { details: { httpStatus: 429 } }), 'PROVIDER_ERROR', false],
    // Upstream failures and no answer at all.
    ['Google 503', upstream('GSC API error (503): unavailable', 503), 'PROVIDER_ERROR', true],
    ['a 503 that also asks to slow down', upstream('Service unavailable: too many requests, slow down', 503, { retryAfter: '30' }), 'PROVIDER_ERROR', true],
    ['a timeout', Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }), 'PROVIDER_ERROR', true],
    ['WordPress 502 on statusCode', wordpress('WordPress API error (502): Bad Gateway', 502), 'PROVIDER_ERROR', true],
    ['fetch failed (no status)', new TypeError('fetch failed'), 'PROVIDER_ERROR', true],
    ['a 200 whose body was unusable', upstream('GSC API returned invalid JSON', 200), 'PROVIDER_ERROR', true],
    // The caller's to fix.
    ['Google 401', upstream('Access token expired or revoked', 401), 'FORBIDDEN', true],
    ['Google 403 permission', upstream('GSC API error (403): Permission denied. Failed to verify the URL ownership.', 403), 'FORBIDDEN', true],
    ['WordPress 403 on statusCode', wordpress('Authenticated but lacking permission', 403), 'FORBIDDEN', true],
    ['Google 404', upstream('GSC API error (404): Requested entity was not found.', 404), 'NOT_FOUND', true],
    // Without reading `statusCode` this would have no status and read as a network failure.
    ['WordPress 404 on statusCode', wordpress('WordPress endpoint not found', 404), 'NOT_FOUND', true],
    ['Google 400', upstream('URL must be an HTTP or HTTPS URL', 400), 'VALIDATION_ERROR', true],
    ['WordPress 400 on statusCode', wordpress('Ambiguous slug', 400), 'VALIDATION_ERROR', true],
    ['Bing 400 that is not a throttle', upstream('Bing API error (400): {"ErrorCode":7,"Message":"ERROR!!! InvalidUrl"}', 400), 'VALIDATION_ERROR', true],
    ['a CliError-style details.httpStatus 422', Object.assign(new Error('unprocessable'), { details: { httpStatus: 422 } }), 'VALIDATION_ERROR', true],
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
  it('reads the status wherever a client put it', () => {
    expect(httpStatusOf({ status: 429 })).toBe(429)
    expect(httpStatusOf({ statusCode: 404 })).toBe(404)
    expect(httpStatusOf({ response: { status: 503 } })).toBe(503)
    expect(httpStatusOf({ details: { httpStatus: 400 } })).toBe(400)
  })

  it('is undefined for no status, an out-of-range one, or a value that is not an object', () => {
    expect(httpStatusOf(new Error('fetch failed'))).toBeUndefined()
    expect(httpStatusOf({ status: 0 })).toBeUndefined()
    expect(httpStatusOf({ status: '500' })).toBeUndefined()
    expect(httpStatusOf(undefined)).toBeUndefined()
    expect(httpStatusOf('503')).toBeUndefined()
  })
})
