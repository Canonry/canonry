import { withRetry as sharedWithRetry, isRetryableHttpError, retryAfterDelayMs, describeError } from '@canonry/canonry-contracts'

/** Longest `Retry-After` wait worth holding a sweep slot for. */
const MAX_RETRY_AFTER_WAIT_MS = 65_000

function isRetryableProviderError(err: unknown): boolean {
  if (!isRetryableHttpError(err)) return false
  const asked = retryAfterDelayMs(err)
  return asked === null || asked <= MAX_RETRY_AFTER_WAIT_MS
}

/**
 * Provider-flavored `withRetry` — pre-binds the shared retry helper (in
 * `@canonry/canonry-contracts`) with the predicate every API provider uses:
 * retry 429s and 5xxs, plus network-level errors (`fetch failed`,
 * `ECONNRESET`, etc.), honoring `Retry-After` headers when present.
 * Logs each retry to stderr for debugging.
 *
 * The Anthropic SDK throws error objects with a `status` property;
 * `isRetryableHttpError` keys on that.
 * Docs: https://github.com/anthropics/anthropic-sdk-typescript/blob/main/src/error.ts
 *
 * `isRetryable` narrows what is retried (a batch submit may only retry a
 * definite rejection), and `computeDelayMs` overrides the backoff (to honour
 * `Retry-After`). Both default to the behaviour every sync call has today.
 */
export async function withRetry<T>(
  fn: () => Promise<T>,
  options: {
    maxRetries?: number
    initialDelay?: number
    isRetryable?: (err: unknown) => boolean
    computeDelayMs?: (attempt: number, err: unknown, defaultMs: number) => number
    sleep?: (ms: number) => Promise<void>
    signal?: AbortSignal
  } = {},
): Promise<T> {
  return sharedWithRetry(fn, {
    maxRetries: options.maxRetries ?? 3,
    signal: options.signal,
    baseDelayMs: options.initialDelay ?? 1000,
    // Jitter off preserves the historical deterministic backoff that every
    // provider has shipped to date (1000, 2000, 4000ms). Enable per-caller
    // if you need it.
    jitter: false,
    isRetryable: options.isRetryable ?? isRetryableProviderError,
    computeDelayMs: options.computeDelayMs ?? ((_attempt, err, defaultMs) => retryAfterDelayMs(err) ?? defaultMs),
    ...(options.sleep ? { sleep: options.sleep } : {}),
    onRetry: ({ attempt, err, delayMs }) => {
      console.warn(
        `[provider] Attempt ${attempt + 1} failed, retrying in ${delayMs}ms...`,
        describeError(err),
      )
    },
  })
}
