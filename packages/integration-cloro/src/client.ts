import { isRetryableHttpError, retryAfterDelayMs, withRetry } from '@canonry/canonry-contracts'

export interface CloroCredentials {
  apiKey: string
  /** What one cloro credit costs this host, in microUSD. The host sets it from its cloro plan. */
  creditMicros: number
}

export interface CloroResponse {
  status: number
  /** `X-Credits-Charged` as cloro sent it, such as `5` or `0.1`, or null when the header is missing or is not a number. */
  creditsCharged: string | null
  requestId: string | null
  /** The decoded JSON body, or null when it could not be read. The status, ID and charge are kept either way. */
  body: unknown
}

/** Never includes upstream bodies or credentials. */
export class CloroTransportError extends Error {
  constructor(
    readonly status: number,
    readonly throttle: boolean,
    readonly retryAfter: string | null = null,
  ) {
    super(throttle ? 'SEO provider rate limit exceeded.' : 'SEO provider request could not be completed.')
  }
}

/**
 * cloro asks for a client timeout of at least 5 minutes: it starts no new attempt after 5
 * minutes, but an attempt that is running can still finish and be charged.
 */
const TIMEOUT_MS = 360_000

/** The longest wait before a retry when cloro sends no `Retry-After`. */
const MAX_RETRY_DELAY_MS = 30_000
const MAX_RETRIES = 2

/**
 * How long one search can take from start to end: the search request, the waits before its
 * retries, and one round of redirect lookups, which run together. The runner must not abort it sooner, because cloro can
 * still finish the search and charge it. After a `Retry-After` too long to leave a full
 * search time, there is no retry: the free refusal is the answer.
 */
export const REQUEST_DEADLINE_MS = 2 * TIMEOUT_MS + MAX_RETRIES * MAX_RETRY_DELAY_MS

/** cloro charges whole credits for a search and 0.1 credits for a redirect lookup, so the header can be a decimal. */
function credits(value: string | null): string | null {
  const text = value?.trim() ?? ''
  return /^\d+(?:\.\d+)?$/.test(text) ? text : null
}

/**
 * The money value of a charge in whole microUSD, rounded up. The charge stays decimal text until
 * here, because a binary float makes 0.1 credits at 800 microUSD 80.00000000000001, not 80.
 * Null when the charge is unknown or too large to count.
 */
export function costMicros(charged: string | null, creditMicros: number): number | null {
  if (charged === null) return null
  const [whole = '', fraction = ''] = charged.split('.')
  const scale = 10n ** BigInt(fraction.length)
  const micros = (BigInt(whole + fraction) * BigInt(creditMicros) + scale - 1n) / scale
  return micros <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(micros) : null
}

/** `path` is the API path under `/v1/`, such as `monitor/google`. */
async function fetchOnce(credentials: CloroCredentials, path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<CloroResponse> {
  const response = await fetch(`https://api.cloro.dev/v1/${path}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${credentials.apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
  })
  // cloro charges only for a 200, so every other status is a refusal that cost nothing.
  if (response.status !== 200) {
    // 429 and 503 ask for a wait. A 500 comes after cloro has already retried, so it is not sent again.
    const throttle = response.status === 429 || response.status === 503
    throw new CloroTransportError(response.status, throttle, response.headers.get('Retry-After'))
  }
  return {
    status: response.status,
    creditsCharged: credits(response.headers.get('X-Credits-Charged')),
    requestId: response.headers.get('X-Request-ID'),
    // cloro already charged this 200, so a body that does not decode must not lose the headers.
    body: await response.json().catch(() => null),
  }
}

/** The only retry owner. A refusal is retried after a wait; a lost or unread response never is. */
export async function cloroFetch(credentials: CloroCredentials, path: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<CloroResponse> {
  let refusal: CloroTransportError | null = null
  const startedAt = Date.now()
  /** Whether a retry after this wait can still run to its own timeout before the runner's deadline. */
  const fits = (waitMs: number) => Date.now() - startedAt + waitMs + TIMEOUT_MS <= REQUEST_DEADLINE_MS
  return withRetry(() => {
    if (signal?.aborted) throw refusal ?? new Error('SEO request was cancelled.')
    return fetchOnce(credentials, path, body, signal)
  }, {
    maxRetries: MAX_RETRIES, baseDelayMs: 2000, maxDelayMs: MAX_RETRY_DELAY_MS,
    isRetryable: error => !signal?.aborted && error instanceof CloroTransportError && error.throttle && isRetryableHttpError(error) && fits(retryAfterDelayMs(error) ?? MAX_RETRY_DELAY_MS),
    computeDelayMs: (_attempt, error, defaultMs) => retryAfterDelayMs(error) ?? defaultMs,
    onRetry: ({ err }) => { if (err instanceof CloroTransportError) refusal = err },
    sleep: ms => new Promise<void>((resolve, reject) => {
      if (signal?.aborted) { reject(refusal ?? new Error('SEO request was cancelled.')); return }
      const cancelled = () => { clearTimeout(timer); reject(refusal ?? new Error('SEO request was cancelled.')) }
      const timer = setTimeout(() => { signal?.removeEventListener('abort', cancelled); resolve() }, ms)
      signal?.addEventListener('abort', cancelled, { once: true })
    }),
  })
}
