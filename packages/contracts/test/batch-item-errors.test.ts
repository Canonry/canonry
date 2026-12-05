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

describe('batchItemErrorCode', () => {
  it.each([
    // Rate limiting in every form, whatever status it wore.
    ['Google 429', upstream('Google API rate limit exceeded', 429), 'PROVIDER_ERROR'],
    ['Google 403 rateLimitExceeded body', upstream('GSC API error (403): {"error":{"errors":[{"reason":"rateLimitExceeded"}]}}', 403), 'PROVIDER_ERROR'],
    ['Google 403 daily quota body', upstream('GSC API error (403): Quota exceeded for quota metric \'Publish requests\'', 403), 'PROVIDER_ERROR'],
    ['Bing 400 ThrottleHost body', upstream('Bing API error (400): {"ErrorCode":5,"Message":"ERROR!!! ThrottleHost"}', 400), 'PROVIDER_ERROR'],
    ['a 400 carrying Retry-After', upstream('slow', 400, { retryAfter: '30' }), 'PROVIDER_ERROR'],
    ['WordPress 429 on statusCode', wordpress('WordPress API rate limit exceeded', 429), 'PROVIDER_ERROR'],
    // Upstream failures and no answer at all.
    ['Google 503', upstream('GSC API error (503): unavailable', 503), 'PROVIDER_ERROR'],
    ['WordPress 502 on statusCode', wordpress('WordPress API error (502): Bad Gateway', 502), 'PROVIDER_ERROR'],
    ['fetch failed (no status)', new TypeError('fetch failed'), 'PROVIDER_ERROR'],
    ['a 200 whose body was unusable', upstream('GSC API returned invalid JSON', 200), 'PROVIDER_ERROR'],
    // The caller's to fix.
    ['Google 401', upstream('Access token expired or revoked', 401), 'FORBIDDEN'],
    ['Google 403 permission', upstream('GSC API error (403): Permission denied. Failed to verify the URL ownership.', 403), 'FORBIDDEN'],
    ['Bing 401', upstream('Bing API key is invalid or unauthorized', 401), 'FORBIDDEN'],
    ['WordPress 403 on statusCode', wordpress('Authenticated but lacking permission', 403), 'FORBIDDEN'],
    ['Google 404', upstream('GSC API error (404): Requested entity was not found.', 404), 'NOT_FOUND'],
    // Without reading `statusCode` this would have no status and read as a network failure.
    ['WordPress 404 on statusCode', wordpress('WordPress endpoint not found', 404), 'NOT_FOUND'],
    ['Google 400', upstream('URL must be an HTTP or HTTPS URL', 400), 'VALIDATION_ERROR'],
    ['WordPress 400 on statusCode', wordpress('Ambiguous slug', 400), 'VALIDATION_ERROR'],
    ['Bing 400 that is not a throttle', upstream('Bing API error (400): {"ErrorCode":7,"Message":"ERROR!!! InvalidUrl"}', 400), 'VALIDATION_ERROR'],
    ['a CliError-style details.httpStatus 422', Object.assign(new Error('unprocessable'), { details: { httpStatus: 422 } }), 'VALIDATION_ERROR'],
  ] as const)('%s → %s', (_label, error, expected) => {
    expect(batchItemErrorCode(error)).toBe(expected)
  })

  it('classifies contracts AppErrors by their own status', () => {
    expect(batchItemErrorCode(validationError('bad'))).toBe(BatchItemErrorCodes.VALIDATION_ERROR)
    expect(batchItemErrorCode(new AppError('NOT_FOUND', 'gone', 404))).toBe(BatchItemErrorCodes.NOT_FOUND)
    expect(batchItemErrorCode(providerError('upstream'))).toBe(BatchItemErrorCodes.PROVIDER_ERROR)
    // QUOTA_EXCEEDED is a 429: a rate limit, worth retrying, never the caller's mistake.
    expect(batchItemErrorCode(quotaExceeded('Google Search Console API'))).toBe(BatchItemErrorCodes.PROVIDER_ERROR)
  })

  it('treats a thrown non-error as no answer', () => {
    expect(batchItemErrorCode(undefined)).toBe(BatchItemErrorCodes.PROVIDER_ERROR)
    expect(batchItemErrorCode('socket hang up')).toBe(BatchItemErrorCodes.PROVIDER_ERROR)
  })
})

describe('batchItemSent', () => {
  it.each([
    // The provider turned the request away as a rate limit, before acting:
    // asking again cannot submit the URL twice.
    ['Google 429', upstream('Google API rate limit exceeded', 429), false],
    ['Google 403 rateLimitExceeded body', upstream('GSC API error (403): {"error":{"errors":[{"reason":"rateLimitExceeded"}]}}', 403), false],
    ['Google 403 daily quota body', upstream('GSC API error (403): Quota exceeded for quota metric \'Publish requests\'', 403), false],
    ['Bing 400 ThrottleHost body', upstream('Bing API error (400): {"ErrorCode":5,"Message":"ERROR!!! ThrottleHost"}', 400), false],
    ['a 400 carrying Retry-After', upstream('slow', 400, { retryAfter: '30' }), false],
    ['Canonry\'s own cooldown refusal (429)', upstream('Bing API key is in a throttle cooldown for another 600s', 429), false],
    ['a 429 on statusCode', wordpress('rate limit exceeded', 429), false],
    ['a 429 on details.httpStatus', Object.assign(new Error('too fast'), { details: { httpStatus: 429 } }), false],
    // A refusal: read and answered, so it was taken (and asking again would not help).
    ['Google 401', upstream('Access token expired or revoked', 401), true],
    ['Google 403 permission', upstream('GSC API error (403): Permission denied. Failed to verify the URL ownership.', 403), true],
    ['Google 404', upstream('GSC API error (404): Requested entity was not found.', 404), true],
    ['Google 400', upstream('URL must be an HTTP or HTTPS URL', 400), true],
    ['Bing 400 InvalidUrl', upstream('Bing API error (400): {"ErrorCode":7,"Message":"ERROR!!! InvalidUrl"}', 400), true],
    ['Bing 400 InternalError', upstream('Bing API error (400): {"ErrorCode":1,"Message":"ERROR!!! InternalError"}', 400), true],
    // The provider may have acted before failing.
    ['Google 503', upstream('GSC API error (503): unavailable', 503), true],
    ['a 503 that also asks to slow down', upstream('Service unavailable: too many requests, slow down', 503, { retryAfter: '30' }), true],
    ['a 502 on statusCode', wordpress('Bad Gateway', 502), true],
    ['fetch failed (no status)', new TypeError('fetch failed'), true],
    ['a timeout (no status)', Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }), true],
    ['a 200 whose body was unusable', upstream('GSC API returned invalid JSON', 200), true],
  ] as const)('%s → %s', (_label, error, expected) => {
    expect(batchItemSent(error)).toBe(expected)
  })

  it('reads contracts AppErrors by their own status', () => {
    expect(batchItemSent(quotaExceeded('Google Indexing API'))).toBe(false)
    expect(batchItemSent(validationError('bad'))).toBe(true)
    expect(batchItemSent(providerError('upstream'))).toBe(true)
  })

  it('counts a thrown non-error as sent: no answer says nothing about the provider', () => {
    expect(batchItemSent(undefined)).toBe(true)
    expect(batchItemSent('socket hang up')).toBe(true)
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

  it('round-trips: an item coded from an error stands for a refusal of the same code', () => {
    for (const error of [upstream('x', 401), upstream('x', 404), upstream('x', 400), upstream('x', 503)]) {
      const code = batchItemErrorCode(error)
      expect(batchItemRefusal(code, 'x').code).toBe(code)
    }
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
