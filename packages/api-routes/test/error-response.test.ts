import { describe, expect, it } from 'vitest'
import { AppError, quotaExceeded } from '@canonry/canonry-contracts'
import { BingApiError, BingErrorCodes } from '@canonry/canonry-integration-bing'
import { GoogleApiError, GoogleAuthError } from '@canonry/canonry-integration-google'
import { WordpressApiError } from '@canonry/canonry-integration-wordpress'
import { errorResponseFor } from '../src/error-response.js'

/**
 * What the API answers for an error a route did not turn into an `AppError`
 * itself. The case this file exists for: a provider's rate limit reaching the
 * global handler raw. It is the provider's limit and it passes, so it must be
 * PROVIDER_ERROR (502, CLI exit 2) with reason `provider-rate-limited`, while
 * Canonry's own limits on the caller stay QUOTA_EXCEEDED (429, exit 1).
 */

/** What `@fastify/rate-limit` throws: a plain Error with Fastify's `statusCode`. */
function ownRequestBudgetError(): Error {
  return Object.assign(new Error('Rate limit exceeded, retry in 1 minute'), { statusCode: 429 })
}

describe('errorResponseFor: a provider rate limit that reaches the handler raw', () => {
  it('answers a provider 429 with 502 PROVIDER_ERROR and the reason', () => {
    const response = errorResponseFor(new GoogleApiError('Google API error (429): Quota exceeded for quota metric', 429))
    expect(response).toEqual({
      statusCode: 502,
      body: {
        error: {
          code: 'PROVIDER_ERROR',
          message: 'Google API error (429): Quota exceeded for quota metric',
          details: { reason: 'provider-rate-limited', upstreamStatus: 429 },
        },
      },
      unexpected: false,
    })
  })

  it('answers Bing\'s 400 ThrottleHost as a rate limit, not VALIDATION_ERROR', () => {
    const response = errorResponseFor(new BingApiError('ERROR!!! ThrottleHost', 400, BingErrorCodes.ThrottleHost))
    expect(response.statusCode).toBe(502)
    expect(response.body.error.code).toBe('PROVIDER_ERROR')
    expect(response.body.error.details).toEqual({ reason: 'provider-rate-limited', upstreamStatus: 400 })
  })

  it('answers Google\'s 403 rateLimitExceeded as a rate limit, not FORBIDDEN', () => {
    const response = errorResponseFor(new GoogleApiError('Google API error (403): User Rate Limit Exceeded', 403))
    expect(response.statusCode).toBe(502)
    expect(response.body.error.details).toEqual({ reason: 'provider-rate-limited', upstreamStatus: 403 })
  })

  // These two integration errors keep the provider's status on `.statusCode`,
  // the property Canonry's own limits use, so the handler names them.
  it('answers Google\'s token-refresh 429 and WordPress\'s 429 as provider rate limits', () => {
    expect(errorResponseFor(new GoogleAuthError('Google OAuth rate limit exceeded', 429)).body.error).toEqual({
      code: 'PROVIDER_ERROR',
      message: 'Google OAuth rate limit exceeded',
      details: { reason: 'provider-rate-limited', upstreamStatus: 429 },
    })
    const wordpress = errorResponseFor(new WordpressApiError('UPSTREAM_ERROR', 'WordPress API rate limit exceeded', 429))
    expect(wordpress.statusCode).toBe(502)
    expect(wordpress.body.error.details).toEqual({ reason: 'provider-rate-limited', upstreamStatus: 429 })
  })

  it('answers a provider 4xx that carries a Retry-After as a rate limit', () => {
    const throttled = Object.assign(new Error('slow down please'), { status: 403, retryAfter: 30 })
    expect(errorResponseFor(throttled).body.error).toMatchObject({
      code: 'PROVIDER_ERROR',
      details: { reason: 'provider-rate-limited', upstreamStatus: 403 },
    })
  })
})

describe('errorResponseFor: everything else keeps its old answer', () => {
  it('keeps Canonry\'s own request budget QUOTA_EXCEEDED 429, though its message names a rate limit', () => {
    expect(errorResponseFor(ownRequestBudgetError())).toEqual({
      statusCode: 429,
      body: { error: { code: 'QUOTA_EXCEEDED', message: 'Rate limit exceeded, retry in 1 minute' } },
      unexpected: false,
    })
  })

  it('passes an AppError through unchanged, Canonry\'s own quota included', () => {
    const own = quotaExceeded('preview requests', { reason: 'budget' })
    expect(errorResponseFor(own)).toEqual({ statusCode: 429, body: own.toJSON(), unexpected: false })
    const refused = new AppError('NOT_FOUND', 'Project not found', 404)
    expect(errorResponseFor(refused)).toEqual({ statusCode: 404, body: refused.toJSON(), unexpected: false })
  })

  it('keeps a provider 4xx with no rate-limit sign the caller\'s error', () => {
    expect(errorResponseFor(new GoogleApiError('Google API error (400): Invalid dimension', 400)).body.error)
      .toEqual({ code: 'VALIDATION_ERROR', message: 'Google API error (400): Invalid dimension' })
    expect(errorResponseFor(new GoogleApiError('Google API error (403): The caller does not have permission', 403)).body.error.code)
      .toBe('FORBIDDEN')
    expect(errorResponseFor(new GoogleApiError('Google API error (404): Not found', 404)).statusCode).toBe(404)
  })

  it('keeps the other answers from those two integration errors as they were', () => {
    expect(errorResponseFor(new WordpressApiError('AUTH_INVALID', 'WordPress rejected the application password', 401)).body.error)
      .toEqual({ code: 'AUTH_INVALID', message: 'WordPress rejected the application password' })
    // A failed refresh carries no status property, so it stays the safe 500 it always was.
    expect(errorResponseFor(new GoogleAuthError('Token refresh failed (400): invalid_grant'))).toMatchObject({
      statusCode: 500,
      unexpected: true,
    })
  })

  it('keeps a Fastify validation error VALIDATION_ERROR, even when it names a rate-limit field', () => {
    const invalid = Object.assign(new Error("body must have required property 'rateLimit'"), { statusCode: 400, code: 'FST_ERR_VALIDATION' })
    expect(errorResponseFor(invalid)).toEqual({
      statusCode: 400,
      body: { error: { code: 'VALIDATION_ERROR', message: "body must have required property 'rateLimit'" } },
      unexpected: false,
    })
  })

  it('answers a provider 5xx and an unclassified error with a safe INTERNAL_ERROR', () => {
    const safe = { statusCode: 500, body: { error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } }, unexpected: true }
    expect(errorResponseFor(new GoogleApiError('Google API error (503): rate limit backend down', 503))).toEqual(safe)
    expect(errorResponseFor(new Error('boom'))).toEqual(safe)
  })
})
