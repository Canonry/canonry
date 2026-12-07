/**
 * IndexNow answered with a status other than 2xx. IndexNow's error bodies are
 * JSON: `{"errorCode":"InvalidRequestParameters","message":"…","details":null}`
 * (`test/fixtures/`), and the class keeps both fields so a caller can show
 * IndexNow's own words.
 */
export class IndexNowApiError extends Error {
  readonly status: number
  /** IndexNow's `errorCode` (`InvalidRequestParameters`, `TooManyRequests`), when the body had one. */
  readonly errorCode: string | null
  /** IndexNow's `message`, when the body had one. */
  readonly providerMessage: string | null
  /** The `Retry-After` header. IndexNow has not been seen to send one; `withRetry` honours it if it does. */
  readonly retryAfter: string | null
  /** Attempts made after the first before this error was final. */
  retryCount = 0

  constructor(status: number, errorCode: string | null, providerMessage: string | null, retryAfter: string | null = null) {
    super(`IndexNow answered HTTP ${status}${providerMessage ? `: ${providerMessage}` : ''}`)
    this.name = 'IndexNowApiError'
    this.status = status
    this.errorCode = errorCode
    this.providerMessage = providerMessage
    this.retryAfter = retryAfter
  }
}

/** A fetch the caller supplies: global `fetch`, or a host's SSRF-guarded one for a key file. */
export type IndexNowFetch = (input: string, init?: RequestInit) => Promise<Response>

export interface IndexNowSubmission {
  /** The host every URL in `urlList` is on. */
  host: string
  key: string
  /** The key file's URL when it is not `https://<host>/<key>.txt`. It must be on `host`. */
  keyLocation?: string | null
  urlList: readonly string[]
}

export interface IndexNowSubmitResult {
  /** 200 (accepted) or 202 (received, key file not checked yet). */
  status: number
  retryCount: number
}

export interface IndexNowKeyFileResult {
  ok: boolean
  /** The key file's status; null when no answer arrived. */
  httpStatus: number | null
  problem: 'not-found' | 'http-error' | 'empty' | 'different-content' | 'unreachable' | null
  /** What was wrong, with the key replaced by its preview; null when the file is right. */
  detail: string | null
}
