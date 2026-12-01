import { withRetry as sharedWithRetry, isRetryableHttpError, describeError } from '@canonry/canonry-contracts'

/**
 * Longest wait honored from a Gemini `RetryInfo.retryDelay`. A per-minute
 * limit asks for under a minute; anything longer is not worth holding a sweep
 * slot for, so the error surfaces instead.
 */
export const GEMINI_MAX_RATE_LIMIT_WAIT_MS = 65_000

/**
 * The wait Gemini asked for on a 429, in ms, or `null` when it gave none.
 *
 * The Google Gen AI SDK puts the whole JSON error body in `ApiError.message`,
 * and a rate-limited body carries a `google.rpc.RetryInfo` detail such as
 * `"retryDelay": "37s"`. The free tier's per-minute limits ask for 30-60s,
 * far past the 1/2/4s exponential backoff, so ignoring it burned every retry.
 */
export function geminiRetryDelayMs(err: unknown): number | null {
  const match = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(describeError(err))
  return match ? Math.round(Number(match[1]) * 1000) : null
}

/**
 * A 429 for a daily quota (`quotaId` like `GenerateRequestsPerDay…`). Waiting
 * cannot help until the quota resets, so it is not retried.
 */
export function isGeminiDailyQuotaError(err: unknown): boolean {
  return /"quotaId"\s*:\s*"[^"]*PerDay/i.test(describeError(err))
}

/**
 * Longest wait a connection test honors. The host gives a test 30 seconds, and
 * a free-tier per-minute limit asks for 30-60, so waiting it out turned every
 * rate-limited key test into a timeout. The test reports the limit instead.
 */
export const GEMINI_HEALTHCHECK_MAX_RATE_LIMIT_WAIT_MS = 5_000

export function isGeminiRetryable(err: unknown, maxRateLimitWaitMs = GEMINI_MAX_RATE_LIMIT_WAIT_MS): boolean {
  if (!isRetryableHttpError(err) || isGeminiDailyQuotaError(err)) return false
  const asked = geminiRetryDelayMs(err)
  return asked === null || asked <= maxRateLimitWaitMs
}

/**
 * Provider-flavored `withRetry` — pre-binds the shared retry helper (in
 * `@canonry/canonry-contracts`) with the predicate every API provider uses:
 * retry 429s and 5xxs, plus network-level errors (`fetch failed`,
 * `ECONNRESET`, etc.). Logs each retry to stderr for debugging.
 *
 * On a 429 it waits the `retryDelay` Gemini asked for (plus a small margin)
 * instead of the exponential default, and does not retry a daily quota.
 *
 * The Google AI SDK throws error objects with a `status` property;
 * `isRetryableHttpError` keys on that.
 * Docs: https://github.com/google-gemini/generative-ai-js/blob/main/src/errors.ts
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  options: {
    maxRetries?: number
    initialDelay?: number
    sleep?: (ms: number) => Promise<void>
    signal?: AbortSignal
    /** Longest `retryDelay` to wait for; a longer one surfaces the 429. */
    maxRateLimitWaitMs?: number
  } = {},
): Promise<T> {
  const maxRateLimitWaitMs = options.maxRateLimitWaitMs ?? GEMINI_MAX_RATE_LIMIT_WAIT_MS
  return sharedWithRetry(fn, {
    maxRetries: options.maxRetries ?? 3,
    signal: options.signal,
    baseDelayMs: options.initialDelay ?? 1000,
    // Jitter off preserves the historical deterministic backoff that every
    // provider has shipped to date (1000, 2000, 4000ms). Enable per-caller
    // if you need it.
    jitter: false,
    isRetryable: (err) => isGeminiRetryable(err, maxRateLimitWaitMs),
    computeDelayMs: (_attempt, err, defaultMs) => {
      const asked = geminiRetryDelayMs(err)
      return asked === null ? defaultMs : asked + 500
    },
    ...(options.sleep ? { sleep: options.sleep } : {}),
    onRetry: ({ attempt, err, delayMs }) => {
      console.warn(
        `[provider] Attempt ${attempt + 1} failed, retrying in ${delayMs}ms...`,
        describeError(err),
      )
    },
  })
}
