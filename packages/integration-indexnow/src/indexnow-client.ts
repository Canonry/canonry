import {
  describeFetchError,
  isRetryableHttpError,
  redactIndexNowKey,
  retryAfterDelayMs,
  withRetry,
  INDEXNOW_MAX_URLS_PER_REQUEST,
} from '@canonry/canonry-contracts'
import {
  INDEXNOW_ENDPOINT,
  INDEXNOW_KEY_FILE_MAX_BYTES,
  INDEXNOW_KEY_FILE_TIMEOUT_MS,
  INDEXNOW_MAX_RETRIES,
  INDEXNOW_REQUEST_TIMEOUT_MS,
  INDEXNOW_RETRY_BASE_DELAY_MS,
  INDEXNOW_RETRY_MAX_DELAY_MS,
} from './constants.js'
import { IndexNowApiError, type IndexNowFetch, type IndexNowKeyFileResult, type IndexNowSubmission, type IndexNowSubmitResult } from './types.js'

/** Logs carry the host and counts. Never the key, never the URLs. */
function indexNowLog(level: 'info' | 'warn' | 'error', action: string, ctx?: Record<string, unknown>): void {
  const entry = { ts: new Date().toISOString(), level, module: 'IndexNowClient', action, ...ctx }
  const stream = level === 'error' ? process.stderr : process.stdout
  stream.write(JSON.stringify(entry) + '\n')
}

/** IndexNow's `{errorCode, message}` error body, or nulls for an empty or non-JSON body. */
function parseErrorBody(text: string): { errorCode: string | null; message: string | null } {
  try {
    const parsed: unknown = JSON.parse(text)
    if (parsed && typeof parsed === 'object') {
      const record = parsed as Record<string, unknown>
      return {
        errorCode: typeof record.errorCode === 'string' ? record.errorCode : null,
        message: typeof record.message === 'string' ? record.message : null,
      }
    }
  } catch {
    // An HTML error page from a proxy, say: nothing of IndexNow's to read.
  }
  return { errorCode: null, message: null }
}

async function submitOnce(submission: IndexNowSubmission): Promise<number> {
  const body: Record<string, unknown> = {
    host: submission.host,
    key: submission.key,
    urlList: submission.urlList,
  }
  if (submission.keyLocation) body.keyLocation = submission.keyLocation

  let res: Response
  try {
    res = await fetch(INDEXNOW_ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(INDEXNOW_REQUEST_TIMEOUT_MS),
    })
  } catch (error) {
    throw new Error(redactIndexNowKey(describeFetchError(error, INDEXNOW_ENDPOINT), submission.key), { cause: error })
  }

  if (res.ok) {
    // 200 and 202 come back with an empty body; there is nothing to read.
    await res.body?.cancel().catch(() => {})
    return res.status
  }
  // Once headers arrive, a broken body cannot turn a refusal into a retry.
  const text = await res.text().catch(() => '')
  const parsed = parseErrorBody(text)
  const message = parsed.message === null ? null : redactIndexNowKey(parsed.message, submission.key)
  throw new IndexNowApiError(res.status, parsed.errorCode, message, res.headers.get('retry-after'))
}

/**
 * Send one IndexNow request: up to 10,000 URLs, all on `submission.host`.
 *
 * Resolves with IndexNow's status for 200 (accepted) and 202 (received, key
 * file not checked yet). Throws `IndexNowApiError` for any other answer, and
 * a plain `Error` when no answer arrived. Retries a 429, a 5xx and a lost
 * answer (`INDEXNOW_MAX_RETRIES`): telling the engines about a page twice is
 * harmless. A 400, 403 or 422 fails at once, since sending it again changes
 * nothing.
 */
export async function submitIndexNow(submission: IndexNowSubmission, canRetry?: () => boolean): Promise<IndexNowSubmitResult> {
  if (submission.urlList.length === 0) throw new Error('An IndexNow request needs at least one URL.')
  if (submission.urlList.length > INDEXNOW_MAX_URLS_PER_REQUEST) {
    throw new Error(`An IndexNow request carries at most ${INDEXNOW_MAX_URLS_PER_REQUEST} URLs (got ${submission.urlList.length}).`)
  }
  let retryCount = 0
  let previous: unknown
  let cancelled = false
  try {
    const status = await withRetry(() => {
      if (previous !== undefined) {
        // Recheck after backoff, immediately before fetching. If authorization
        // changed, report the last real attempt and never send a new one.
        if (canRetry && !canRetry()) {
          cancelled = true
          throw previous
        }
        retryCount += 1
      }
      return submitOnce(submission)
    }, {
      maxRetries: INDEXNOW_MAX_RETRIES,
      baseDelayMs: INDEXNOW_RETRY_BASE_DELAY_MS,
      maxDelayMs: INDEXNOW_RETRY_MAX_DELAY_MS,
      isRetryable: err => !cancelled && isRetryableHttpError(err instanceof IndexNowApiError ? { status: err.status } : err),
      computeDelayMs: (_attempt, err, defaultMs) => retryAfterDelayMs(err) ?? defaultMs,
      onRetry: ({ attempt, err, delayMs }) => {
        previous = err
        indexNowLog('warn', 'submit.retry', {
          host: submission.host,
          attempt,
          delayMs: Math.round(delayMs),
          status: err instanceof IndexNowApiError ? err.status : null,
        })
      },
    })
    indexNowLog('info', 'submit.ok', { host: submission.host, urlCount: submission.urlList.length, status, retryCount })
    return { status, retryCount }
  } catch (err) {
    if (err instanceof IndexNowApiError) err.retryCount = retryCount
    indexNowLog('error', 'submit.failed', {
      host: submission.host,
      urlCount: submission.urlList.length,
      status: err instanceof IndexNowApiError ? err.status : null,
      errorCode: err instanceof IndexNowApiError ? err.errorCode : null,
      retryCount,
    })
    throw err
  }
}

/** A key file answered 5xx: worth asking again. Thrown inside the retry only. */
class KeyFileServerError extends Error {
  readonly status: number
  constructor(status: number) {
    super(`Key file answered HTTP ${status}`)
    this.status = status
  }
}

function keyFileProblem(truncated: boolean, body: string, key: string): 'empty' | 'different-content' | null {
  if (!truncated && body === key) return null
  if (!truncated && body === '') return 'empty'
  return 'different-content'
}

/** Reads at most `maxBytes` of the body: a key file holds one short key. */
async function readCapped(res: Response, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  if (!res.body) return { text: '', truncated: false }
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let truncated = false
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      total += value.byteLength
      if (total > maxBytes) {
        truncated = true
        await reader.cancel()
        break
      }
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { text: new TextDecoder().decode(bytes.subarray(0, Math.min(total, maxBytes))), truncated }
}

/**
 * Fetch a key file and check it the way IndexNow does: HTTP 200, and a body
 * that is the key (surrounding whitespace and a byte-order mark aside).
 *
 * `fetchImpl` is required because the URL is the operator's site: the host
 * passes its SSRF-guarded fetch. A 5xx and a lost answer are retried; a 404 is
 * not. Never throws for the site's failures, which come back as `problem`;
 * every detail has the key replaced by its preview.
 */
export async function checkIndexNowKeyFile(
  url: string,
  key: string,
  opts: { fetchImpl: IndexNowFetch },
): Promise<IndexNowKeyFileResult> {
  let res: Response
  try {
    res = await withRetry(async () => {
      const answer = await opts.fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'text/plain, */*' },
        signal: AbortSignal.timeout(INDEXNOW_KEY_FILE_TIMEOUT_MS),
      })
      if (answer.status >= 500) {
        await answer.body?.cancel().catch(() => {})
        throw new KeyFileServerError(answer.status)
      }
      return answer
    }, {
      maxRetries: INDEXNOW_MAX_RETRIES,
      baseDelayMs: 1_000,
      maxDelayMs: INDEXNOW_RETRY_MAX_DELAY_MS,
      isRetryable: isRetryableHttpError,
    })
  } catch (err) {
    if (err instanceof KeyFileServerError) {
      return { ok: false, httpStatus: err.status, problem: 'http-error', detail: `The key file answered HTTP ${err.status}.` }
    }
    return { ok: false, httpStatus: null, problem: 'unreachable', detail: redactIndexNowKey(describeFetchError(err, url), key) }
  }

  if (res.status === 404 || res.status === 410) {
    await res.body?.cancel().catch(() => {})
    return { ok: false, httpStatus: res.status, problem: 'not-found', detail: `The key file answered HTTP ${res.status}.` }
  }
  if (res.status !== 200) {
    await res.body?.cancel().catch(() => {})
    return { ok: false, httpStatus: res.status, problem: 'http-error', detail: `The key file answered HTTP ${res.status}, not 200.` }
  }
  let read: { text: string; truncated: boolean }
  try {
    read = await readCapped(res, INDEXNOW_KEY_FILE_MAX_BYTES)
  } catch (err) {
    // The status arrived but the body broke off or timed out: no answer to check.
    return { ok: false, httpStatus: 200, problem: 'unreachable', detail: redactIndexNowKey(`The key file's answer broke off: ${describeFetchError(err, url)}`, key) }
  }
  const { text, truncated } = read
  const body = text.replace(/^\ufeff/, '').trim()
  const problem = keyFileProblem(truncated, body, key)
  if (problem === null) return { ok: true, httpStatus: 200, problem, detail: null }
  if (problem === 'empty') return { ok: false, httpStatus: 200, problem, detail: 'The key file is empty.' }
  return {
    ok: false,
    httpStatus: 200,
    problem,
    detail: 'The key file does not hold exactly the key: it must contain the key and nothing else.',
  }
}
