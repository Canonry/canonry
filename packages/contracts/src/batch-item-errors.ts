import { z } from 'zod'
import { AppError, forbidden, providerError, validationError, type ErrorCode } from './errors.js'
import { httpStatusOf } from './outcome-telemetry.js'
import { isRateLimitError, isRetryableHttpError } from './retry.js'

/**
 * Batch endpoints (Google indexing requests, Bing indexing requests, Search
 * Console sitemap submission, WordPress schema deploy) answer 200 with one
 * result per item, and some of those items can fail. Each failed item carries
 * one of these codes so a caller can tell "fix the input" from "try again
 * later" per item without reading the error text.
 *
 * Every value is an existing `ErrorCode`, and `batchItemRefusal` gives each
 * the HTTP status that code has everywhere else, so the CLI turns an item's
 * code into an exit code exactly as it does a refused request: a status below
 * 500 is the caller's to fix (exit 1), 500 and up is the provider's or the
 * network's (exit 2).
 */
const BATCH_ITEM_ERROR_CODES = [
  'VALIDATION_ERROR',
  'NOT_FOUND',
  'FORBIDDEN',
  'PROVIDER_ERROR',
] as const satisfies readonly ErrorCode[]

export const batchItemErrorCodeSchema = z.enum(BATCH_ITEM_ERROR_CODES)
export type BatchItemErrorCode = z.infer<typeof batchItemErrorCodeSchema>
export const BatchItemErrorCodes = batchItemErrorCodeSchema.enum

/**
 * The code for one failed item, from the error its upstream call threw.
 *
 * - `PROVIDER_ERROR`: rate limiting in every form the shared predicate knows
 *   (429, a `Retry-After`, or a throttle marker on any status: Bing answers a
 *   throttle with 400), any 5xx, no HTTP answer at all (DNS, reset, timeout),
 *   and a 2xx/3xx whose body was unusable. Worth retrying later.
 * - `FORBIDDEN`: 401 or 403 that is not a rate limit. Reconnect or fix access.
 * - `NOT_FOUND`: 404.
 * - `VALIDATION_ERROR`: any other 4xx.
 *
 * Rate limiting is tested first because it can arrive wearing a status that
 * would otherwise read as the caller's mistake. The status is read wherever
 * the client put it (`status`, `statusCode`, `response.status`,
 * `details.httpStatus`) and handed to `isRetryableHttpError` in the one shape
 * it reads, so a WordPress or `AppError` 404 is not mistaken for a network
 * failure for want of a `status` field.
 */
export function batchItemErrorCode(err: unknown): BatchItemErrorCode {
  if (isRateLimitError(err)) return BatchItemErrorCodes.PROVIDER_ERROR
  const status = httpStatusOf(err)
  if (status === undefined) return BatchItemErrorCodes.PROVIDER_ERROR
  if (isRetryableHttpError({ status })) return BatchItemErrorCodes.PROVIDER_ERROR
  if (status === 401 || status === 403) return BatchItemErrorCodes.FORBIDDEN
  if (status === 404) return BatchItemErrorCodes.NOT_FOUND
  if (status >= 400) return BatchItemErrorCodes.VALIDATION_ERROR
  return BatchItemErrorCodes.PROVIDER_ERROR
}

/**
 * The refusal a failed item stands for: an `AppError` with its code's usual
 * status (400, 404, 403, 502), so anything that already classifies a refused
 * request (the CLI's exit code, its error code) classifies the item the same
 * way.
 */
export function batchItemRefusal(code: BatchItemErrorCode, message: string): AppError {
  switch (code) {
    case BatchItemErrorCodes.VALIDATION_ERROR:
      return validationError(message)
    case BatchItemErrorCodes.NOT_FOUND:
      return new AppError('NOT_FOUND', message, 404)
    case BatchItemErrorCodes.FORBIDDEN:
      return forbidden(message)
    case BatchItemErrorCodes.PROVIDER_ERROR:
      return providerError(message)
  }
}
