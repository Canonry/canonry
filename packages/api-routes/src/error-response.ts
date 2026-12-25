import { AppError, type ErrorCode, isRateLimitError, providerRateLimited } from '@canonry/canonry-contracts'
import { GoogleAuthError } from '@canonry/canonry-integration-google'
import { WordpressApiError } from '@canonry/canonry-integration-wordpress'

/** The status and JSON envelope the API answers a thrown error with. */
export interface ErrorResponse {
  statusCode: number
  body: { error: { code: string; message: string; details?: Record<string, unknown> } }
  /** True when nothing classified the error. The handler logs it in full and answers a safe message. */
  unexpected: boolean
}

/**
 * The HTTP status a third party answered one of Canonry's own calls with, or
 * null when the error is not a provider's answer. Integration clients put it
 * on `.status`, except the two named here, which use `.statusCode`. Fastify
 * and its plugins, Canonry's own request budget included, also use
 * `.statusCode`, so those two are matched by class: a Fastify error is never
 * mistaken for a provider's answer.
 */
function upstreamStatusOf(error: Error): number | null {
  if (error instanceof GoogleAuthError || error instanceof WordpressApiError) {
    return typeof error.statusCode === 'number' ? error.statusCode : null
  }
  const status = (error as { status?: unknown }).status
  return typeof status === 'number' ? status : null
}

/** Only unclassified client errors may forward a message. */
function clientErrorCode(status: number): ErrorCode | null {
  if (!(status >= 400 && status < 500)) return null
  if (status === 401) return 'AUTH_INVALID'
  if (status === 403) return 'FORBIDDEN'
  if (status === 404) return 'NOT_FOUND'
  if (status === 429) return 'QUOTA_EXCEEDED'
  return 'VALIDATION_ERROR'
}

/**
 * Turn anything a route threw into the API's error envelope. An `AppError`
 * already carries its code and status. Anything else is classified from the
 * HTTP status it carries, and an error nothing classifies becomes a safe
 * `INTERNAL_ERROR` so no stack trace leaks.
 */
export function errorResponseFor(error: Error): ErrorResponse {
  if (error instanceof AppError) {
    return { statusCode: error.statusCode, body: error.toJSON(), unexpected: false }
  }

  // A rate limit in a provider's answer (a 429, a Retry-After, or a throttle
  // marker on another 4xx, such as Bing's 400 ThrottleHost or Google's 403
  // rateLimitExceeded) is the provider's and passes, so it is PROVIDER_ERROR
  // (502, exit 2), not the caller's QUOTA_EXCEEDED (429, exit 1).
  const upstreamStatus = upstreamStatusOf(error)
  if (upstreamStatus !== null && upstreamStatus >= 400 && upstreamStatus < 500
    && (upstreamStatus === 429 || isRateLimitError(error))) {
    const limited = providerRateLimited(error.message, { upstreamStatus })
    return { statusCode: limited.statusCode, body: limited.toJSON(), unexpected: false }
  }

  // Fastify's statusCode, or the generic .status a client error carries.
  const statusCode = (error as { statusCode?: unknown }).statusCode
  const status = (error as { status?: unknown }).status
  const httpStatus = typeof statusCode === 'number' ? statusCode
    : typeof status === 'number' ? status
      : 500

  // Client errors (4xx) forward the message. A 429 that gets here is one of
  // Canonry's own limits on the caller.
  const code = clientErrorCode(httpStatus)
  if (code !== null) {
    return { statusCode: httpStatus, body: { error: { code, message: error.message } }, unexpected: false }
  }

  return {
    statusCode: 500,
    body: { error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred' } },
    unexpected: true,
  }
}
