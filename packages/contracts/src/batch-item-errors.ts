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
 * The `sent` field on every item of the two batches that spend a provider
 * allowance per URL (Google and Bing indexing requests). One description, so
 * the two published schemas cannot drift apart.
 */
export const BATCH_ITEM_SENT_DESCRIPTION =
  'false when the provider never took this URL\'s request: Canonry held it back (a spent daily allowance, or a throttle cooldown on the account) or the provider turned it away as a rate limit, which it does before acting. Asking for that URL again cannot submit it twice. true on success, on a refusal, and on any failure the provider may have acted on (an upstream 5xx, no answer, or an unusable answer).'

/**
 * Whether a failed item's request may have been taken by the provider, for
 * the batches that spend a provider allowance per URL (Google and Bing
 * indexing requests). A caller that must never submit a URL twice asks again
 * only for an item with `sent: false`.
 *
 * - `false`: the provider answered below 500, and the answer marks a rate
 *   limit: a 429 wherever the client put the status, a `Retry-After`, or a
 *   throttle marker on any status (Bing answers a throttle with a 400). A
 *   provider enforces its rate limits before it acts, so the URL was not
 *   taken. Canonry's own throttle cooldown refuses unattempted with a 429.
 * - `true`: everything else. A refusal was read and answered. An upstream
 *   5xx (even one that also asks the caller to slow down), no answer at all
 *   (DNS, a reset, a timeout) and an unusable answer may all come after the
 *   provider acted, so each counts as sent.
 *
 * An item Canonry holds back before calling the provider (past Bing's
 * remaining allowance) is `false` at its route, and a successful item is
 * `true`; neither passes through here.
 */
export function batchItemSent(err: unknown): boolean {
  const status = httpStatusOf(err)
  if (status === undefined || status >= 500) return true
  return status !== 429 && !isRateLimitError(err)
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
