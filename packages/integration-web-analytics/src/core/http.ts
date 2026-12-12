import { asRecord, describeFetchError, isRetryableHttpError, retryAfterDelayMs, withRetry } from '@canonry/canonry-contracts'
import type { WebAnalyticsHttpRequest, WebAnalyticsTransportOptions } from './types.js'

/** Per-request deadline unless the caller sets one. Aggregate reports answer well inside it. */
export const WEB_ANALYTICS_REQUEST_TIMEOUT_MS = 60_000

/** Largest response body read before giving up. An aggregate report is far smaller. */
export const WEB_ANALYTICS_MAX_RESPONSE_BYTES = 16 * 1024 * 1024

/** Retries after the first attempt, for a throttle, a 5xx or a dropped connection. */
export const WEB_ANALYTICS_MAX_RETRIES = 3
const RETRY_BASE_DELAY_MS = 2_000
const RETRY_MAX_DELAY_MS = 60_000

/** Bounded length of an upstream error message kept in a failure. */
const MAX_UPSTREAM_MESSAGE_CHARS = 300

/**
 * A non-success response. The message names the provider, the read and the
 * status, plus the provider's own message, bounded. URLs, headers and
 * credentials are never included.
 */
export class WebAnalyticsHttpError extends Error {
  constructor(
    readonly provider: string,
    readonly operation: string,
    readonly status: number,
    readonly upstreamMessage: string | null,
    readonly retryAfter?: string,
  ) {
    super(`${provider} ${operation} failed (HTTP ${status})${upstreamMessage ? `: ${upstreamMessage}` : ''}`)
    this.name = 'WebAnalyticsHttpError'
  }

  /** The provider refused the credentials (or the project they name). */
  get isAuthFailure(): boolean {
    return this.status === 401 || this.status === 403
  }
}

/**
 * A response the provider will send again on a retry: a body that is not
 * JSON, or a request this layer refuses to send. Never retried.
 */
export class WebAnalyticsProtocolError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'WebAnalyticsProtocolError'
  }
}

function boundedMessage(value: string | null | undefined): string | null {
  const trimmed = value?.replace(/\s+/g, ' ').trim()
  if (!trimmed) return null
  return trimmed.length > MAX_UPSTREAM_MESSAGE_CHARS ? `${trimmed.slice(0, MAX_UPSTREAM_MESSAGE_CHARS)}…` : trimmed
}

/**
 * The provider's own error text. Providers vary (`error`, `message`, an
 * `errors` list, or plain text), so every documented shape is read and the
 * first non-empty one wins.
 */
export function upstreamErrorMessage(text: string): string | null {
  let parsed: unknown = null
  try {
    parsed = JSON.parse(text) as unknown
  } catch {
    return boundedMessage(text)
  }
  const record = asRecord(parsed)
  if (!record) return boundedMessage(typeof parsed === 'string' ? parsed : null)
  for (const key of ['error', 'message', 'detail'] as const) {
    const value = record[key]
    if (typeof value === 'string' && value.trim()) return boundedMessage(value)
    const nested = asRecord(value)?.message
    if (typeof nested === 'string' && nested.trim()) return boundedMessage(nested)
  }
  const errors = record.errors
  if (Array.isArray(errors)) {
    const first = asRecord(errors[0])?.message
    if (typeof first === 'string') return boundedMessage(first)
  }
  return null
}

async function readBounded(response: Response): Promise<string> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > WEB_ANALYTICS_MAX_RESPONSE_BYTES) {
    throw new WebAnalyticsProtocolError(`response exceeds ${WEB_ANALYTICS_MAX_RESPONSE_BYTES} bytes`)
  }
  if (!response.body) return ''
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    bytes += value.byteLength
    if (bytes > WEB_ANALYTICS_MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => undefined)
      throw new WebAnalyticsProtocolError(`response exceeds ${WEB_ANALYTICS_MAX_RESPONSE_BYTES} bytes`)
    }
    text += decoder.decode(value, { stream: true })
  }
  return text + decoder.decode()
}

async function getJsonOnce(provider: string, request: WebAnalyticsHttpRequest, options: WebAnalyticsTransportOptions): Promise<unknown> {
  if (!request.url.startsWith('https://')) throw new WebAnalyticsProtocolError(`${provider} ${request.operation} must use https`)
  const deadline = AbortSignal.timeout(options.timeoutMs ?? WEB_ANALYTICS_REQUEST_TIMEOUT_MS)
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline
  const fetchImpl = options.fetchImpl ?? fetch
  let response: Response
  try {
    response = await fetchImpl(request.url, {
      method: 'GET',
      headers: { Accept: 'application/json', ...request.headers },
      signal,
    })
  } catch (error) {
    // Keep the transport cause (DNS, reset, deadline) but never the URL.
    throw new Error(`${provider} ${request.operation} failed: ${describeFetchError(error)}`, { cause: error })
  }
  if (!response.ok) {
    let message: string | null = null
    try {
      message = upstreamErrorMessage(await readBounded(response))
    } catch {
      message = null
    }
    throw new WebAnalyticsHttpError(provider, request.operation, response.status, message, response.headers.get('retry-after') ?? undefined)
  }
  const text = await readBounded(response)
  try {
    return JSON.parse(text) as unknown
  } catch {
    throw new WebAnalyticsProtocolError(`${provider} ${request.operation} returned a body that is not JSON`)
  }
}

/**
 * Whether a failed read is worth another attempt. A `Retry-After` longer than
 * the backoff cap is a quota the account has used up (Amplitude's hourly cost
 * limit, for example), so the read fails at once instead of holding a sync
 * open for that long.
 */
function isRetryableRead(error: unknown, signal: AbortSignal | undefined): boolean {
  if (error instanceof WebAnalyticsProtocolError || signal?.aborted) return false
  const wait = retryAfterDelayMs(error)
  if (wait !== null && wait > RETRY_MAX_DELAY_MS) return false
  return isRetryableHttpError(error)
}

/**
 * The one HTTP entry point for every provider: a GET for JSON. Reads are
 * idempotent, so a throttle (429 or a `Retry-After`), a 5xx and a dropped
 * connection are retried with backoff, honouring `Retry-After`; an auth or
 * validation refusal fails at once.
 */
export function getJson(provider: string, request: WebAnalyticsHttpRequest, options: WebAnalyticsTransportOptions = {}): Promise<unknown> {
  return withRetry(() => getJsonOnce(provider, request, options), {
    maxRetries: WEB_ANALYTICS_MAX_RETRIES,
    baseDelayMs: RETRY_BASE_DELAY_MS,
    maxDelayMs: RETRY_MAX_DELAY_MS,
    isRetryable: error => isRetryableRead(error, options.signal),
    computeDelayMs: (_attempt, error, defaultMs) => retryAfterDelayMs(error) ?? defaultMs,
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  })
}
