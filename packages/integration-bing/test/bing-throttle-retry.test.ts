import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { getUrlInfo, getSites, submitUrlBatch, __resetBingThrottleCooldownForTest } from '../src/bing-client.js'
import { BingApiError, BingErrorCodes, BING_SERVER_FAULT_ERROR_CODES, BING_THROTTLE_ERROR_CODES } from '../src/types.js'
import { isRetryableHttpError } from '@canonry/canonry-contracts'

/**
 * Bing does not use HTTP 429 to report throttling. It answers `400` and puts
 * the condition in the body, so the status alone cannot distinguish a throttle
 * from a bad request. These bodies are verbatim from a production instance,
 * where the missing retry turned a routine refresh into 229 hard failures over
 * three days.
 */
const THROTTLE_HOST_BODY = '{"ErrorCode":5,"Message":"ERROR!!! ThrottleHost"}'
const THROTTLE_USER_BODY = '{"ErrorCode":4,"Message":"ERROR!!! ThrottleUser"}'

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } })
}

function errorResponse(status: number, body: string): Response {
  return new Response(body, { status, headers: { 'Content-Type': 'application/json' } })
}

describe('Bing throttle classification', () => {
  it('marks Bing\'s throttle codes as throttles', () => {
    expect(new BingApiError('x', 400, 5).isThrottle).toBe(true)
    expect(new BingApiError('x', 400, 4).isThrottle).toBe(true)
    expect([...BING_THROTTLE_ERROR_CODES].sort()).toEqual([4, 5])
  })

  it('does not mark other Bing error codes as throttles', () => {
    // 14 is NotAuthorized — a real failure that must not be retried.
    expect(new BingApiError('x', 400, 14).isThrottle).toBe(false)
    expect(new BingApiError('x', 400, null).isThrottle).toBe(false)
  })

  it('is retryable through the shared predicate despite the 400', () => {
    const err = new BingApiError(`Bing API error (400): ${THROTTLE_HOST_BODY}`, 400, 5)
    expect(isRetryableHttpError(err)).toBe(true)
  })

  it('leaves a genuine 400 non-retryable', () => {
    const err = new BingApiError('Bing API error (400): {"ErrorCode":7,"Message":"ERROR!!! InvalidUrl"}', 400, 7)
    expect(isRetryableHttpError(err)).toBe(false)
  })

  it('keys the throttle codes to the names Microsoft publishes for them', () => {
    expect(BingErrorCodes.ThrottleUser).toBe(4)
    expect(BingErrorCodes.ThrottleHost).toBe(5)
    expect(BING_THROTTLE_ERROR_CODES).toEqual(new Set([BingErrorCodes.ThrottleUser, BingErrorCodes.ThrottleHost]))
  })
})

describe('Bing server-fault classification', () => {
  it('marks InternalError and UnknownError as a failure on Bing\'s side, though Bing answers them with 400', () => {
    expect(BingErrorCodes.InternalError).toBe(1)
    expect(BingErrorCodes.UnknownError).toBe(2)
    expect([...BING_SERVER_FAULT_ERROR_CODES].sort()).toEqual([1, 2])
    expect(new BingApiError('x', 400, BingErrorCodes.InternalError).isServerFault).toBe(true)
    expect(new BingApiError('x', 400, BingErrorCodes.UnknownError).isServerFault).toBe(true)
    expect(new BingApiError('x', 503).isServerFault).toBe(true)
  })

  it('does not mark a refused request or a throttle as a failure on Bing\'s side', () => {
    const refused = [
      BingErrorCodes.InvalidApiKey,
      BingErrorCodes.ThrottleUser,
      BingErrorCodes.ThrottleHost,
      BingErrorCodes.InvalidUrl,
      BingErrorCodes.InvalidParameter,
      BingErrorCodes.NotFound,
      BingErrorCodes.NotAuthorized,
    ]
    expect(refused.filter((code) => new BingApiError('x', 400, code).isServerFault)).toEqual([])
    expect(new BingApiError('x', 400, null).isServerFault).toBe(false)
    expect(new BingApiError('x', 429).isServerFault).toBe(false)
  })

  it('does not make the client retry a server fault: retries are unchanged', () => {
    const err = new BingApiError('Bing API error (400): {"ErrorCode":1,"Message":"ERROR!!! InternalError"}', 400, 1)
    expect(err.isThrottle).toBe(false)
    expect(isRetryableHttpError(err)).toBe(false)
  })
})

describe('bingFetch retry behaviour', () => {
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
    vi.useFakeTimers()
    // The throttle cooldown is module state keyed by API key. A test that
    // exhausts its retries opens it, so without this reset the NEXT test would
    // fail fast on a cooldown it never asked for.
    __resetBingThrottleCooldownForTest()
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.useRealTimers()
  })

  /** Run `p` while auto-advancing timers, so backoff sleeps do not stall the test. */
  async function withTimersRun<T>(p: Promise<T>): Promise<T> {
    const settled = p.then(
      (value) => ({ ok: true as const, value }),
      (err: unknown) => ({ ok: false as const, err }),
    )
    await vi.runAllTimersAsync()
    const outcome = await settled
    if (!outcome.ok) throw outcome.err
    return outcome.value
  }

  it('retries a throttled call and succeeds', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async () => {
      calls++
      if (calls <= 2) return errorResponse(400, THROTTLE_HOST_BODY)
      return jsonResponse({ d: { HttpStatus: 200, DocumentSize: 1234 } })
    }) as unknown as typeof globalThis.fetch

    const info = await withTimersRun(getUrlInfo('key', 'https://example.com', 'https://example.com/page'))

    expect(calls).toBe(3)
    expect(info.DocumentSize).toBe(1234)
  })

  it('retries the per-key throttle too', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async () => {
      calls++
      if (calls === 1) return errorResponse(400, THROTTLE_USER_BODY)
      return jsonResponse({ d: [] })
    }) as unknown as typeof globalThis.fetch

    await withTimersRun(getSites('key'))
    expect(calls).toBe(2)
  })

  it.each([
    [429, 'rate limited', '60'],
    [400, THROTTLE_HOST_BODY, '60'],
    [503, 'unavailable', 'Thu, 05 Nov 2026 12:01:00 GMT'],
  ])('honours Retry-After on HTTP %s before sending the next request', async (status, body, retryAfter) => {
    vi.setSystemTime(new Date('2026-11-05T12:00:00Z'))
    const calls: number[] = []
    globalThis.fetch = vi.fn(async () => {
      calls.push(Date.now())
      return calls.length === 1
        ? new Response(body, { status, headers: { 'Retry-After': retryAfter } })
        : jsonResponse({ d: [] })
    })

    await withTimersRun(getSites('key'))

    expect(calls).toHaveLength(2)
    expect(calls[1]! - calls[0]!).toBe(60_000)
  })

  it('gives up after the retry budget and surfaces the throttle', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async () => {
      calls++
      return errorResponse(400, THROTTLE_HOST_BODY)
    }) as unknown as typeof globalThis.fetch

    await expect(
      withTimersRun(getUrlInfo('key', 'https://example.com', 'https://example.com/page')),
    ).rejects.toThrow(/ThrottleHost/)

    // 1 initial attempt + BING_MAX_RETRIES.
    expect(calls).toBe(5)
  })

  it('does NOT retry an auth failure', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async () => {
      calls++
      return new Response('nope', { status: 401, headers: { 'Retry-After': '60' } })
    }) as unknown as typeof globalThis.fetch

    await expect(withTimersRun(getSites('key'))).rejects.toThrow(/invalid or unauthorized/)
    expect(calls).toBe(1)
  })

  it('does NOT retry a non-throttle 400', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async () => {
      calls++
      return new Response('{"ErrorCode":14,"Message":"ERROR!!! NotAuthorized"}', { status: 400, headers: { 'Retry-After': '60' } })
    }) as unknown as typeof globalThis.fetch

    await expect(withTimersRun(getSites('key'))).rejects.toThrow(/NotAuthorized/)
    // The failure mode this must never regress into: 550 NotAuthorized errors
    // were logged on this instance, and retrying each five times would have
    // quintupled the load for nothing.
    expect(calls).toBe(1)
  })

  it('retries a THROTTLED write, which Bing rejects before acting on it', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async () => {
      calls++
      if (calls === 1) return errorResponse(400, THROTTLE_HOST_BODY)
      return jsonResponse({ d: null })
    }) as unknown as typeof globalThis.fetch

    await withTimersRun(submitUrlBatch('key', 'https://example.com/', ['https://example.com/a']))
    expect(calls).toBe(2)
  })

  it('does NOT retry a write that failed ambiguously', async () => {
    // A 5xx on SubmitUrlBatch may mean Bing accepted the URLs and lost the
    // response. Replaying it would spend the daily submission quota twice on
    // work that may already be done, and the quota cannot be reclaimed.
    let calls = 0
    globalThis.fetch = vi.fn(async () => {
      calls++
      return new Response('upstream boom', { status: 503 })
    }) as unknown as typeof globalThis.fetch

    await expect(
      withTimersRun(submitUrlBatch('key', 'https://example.com/', ['https://example.com/a'])),
    ).rejects.toThrow(/Bing API error \(503\)/)
    expect(calls).toBe(1)
  })

  it('DOES retry the same ambiguous failure on a read', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async () => {
      calls++
      if (calls === 1) return new Response('upstream boom', { status: 503 })
      return jsonResponse({ d: [] })
    }) as unknown as typeof globalThis.fetch

    await withTimersRun(getSites('key'))
    expect(calls).toBe(2)
  })

  it('tolerates a non-JSON error body without claiming a throttle', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async () => {
      calls++
      return new Response('<html>Gateway Error</html>', { status: 400 })
    }) as unknown as typeof globalThis.fetch

    await expect(withTimersRun(getSites('key'))).rejects.toThrow(/Bing API error \(400\)/)
    expect(calls).toBe(1)
  })
})

/**
 * Retrying is the right answer to a momentary throttle and the wrong answer to
 * a sustained one.
 *
 * Measured on 2026-08-06: once the account was throttled, every call kept
 * returning `ThrottleUser` for over an hour — including calls for a site that
 * had not been touched in six days, with nothing else in flight. The limit is
 * on the ACCOUNT, and continued requests are what hold it open. So a call that
 * burns its whole retry budget and is STILL throttled is treated as evidence
 * about the key rather than about that URL.
 */
describe('throttle cooldown', () => {
  let originalFetch: typeof globalThis.fetch
  let clock: number

  beforeEach(() => {
    originalFetch = globalThis.fetch
    clock = 1_000_000
    vi.useFakeTimers()
    __resetBingThrottleCooldownForTest(() => clock)
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.useRealTimers()
    __resetBingThrottleCooldownForTest()
  })

  async function withTimersRun<T>(p: Promise<T>): Promise<T> {
    const settled = p.then(
      (value) => ({ ok: true as const, value }),
      (err: unknown) => ({ ok: false as const, err }),
    )
    await vi.runAllTimersAsync()
    const outcome = await settled
    if (!outcome.ok) throw outcome.err
    return outcome.value
  }

  it('stops calling the API once a full retry budget ends in a throttle', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async () => {
      calls++
      return errorResponse(400, THROTTLE_USER_BODY)
    }) as unknown as typeof globalThis.fetch

    await expect(withTimersRun(getUrlInfo('key-a', 'https://a.test/', 'https://a.test/p'))).rejects.toMatchObject({ retryCount: 4, status: 400, bingErrorCode: 4 })
    const afterFirst = calls
    expect(afterFirst).toBeGreaterThan(1) // it did retry

    // Second call: refused locally, no HTTP issued at all.
    await expect(withTimersRun(getUrlInfo('key-a', 'https://a.test/', 'https://a.test/q'))).rejects.toMatchObject({ retryCount: 0, status: 429, headers: { 'retry-after': '600' } })
    expect(calls).toBe(afterFirst)
  })

  it('cools down the CREDENTIAL, so every site on that key stops too', async () => {
    // The failure that made this necessary: a per-site cooldown would have let
    // the other projects on the same key keep hammering the account.
    globalThis.fetch = vi.fn(async () => errorResponse(400, THROTTLE_USER_BODY)) as unknown as typeof globalThis.fetch
    await expect(withTimersRun(getUrlInfo('key-a', 'https://a.test/', 'https://a.test/p'))).rejects.toThrow()

    const before = (globalThis.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length
    await expect(withTimersRun(getUrlInfo('key-a', 'https://other.test/', 'https://other.test/p'))).rejects.toThrow(
      /cooldown/i,
    )
    expect((globalThis.fetch as unknown as { mock: { calls: unknown[] } }).mock.calls.length).toBe(before)
  })

  it('leaves a DIFFERENT credential untouched', async () => {
    globalThis.fetch = vi.fn(async (input: unknown) => {
      return String(input).includes('key-a') ? errorResponse(400, THROTTLE_USER_BODY) : jsonResponse({ Url: 'ok' })
    }) as unknown as typeof globalThis.fetch

    await expect(withTimersRun(getUrlInfo('key-a', 'https://a.test/', 'https://a.test/p'))).rejects.toThrow()
    // Two Bing accounts on one instance must not take each other down.
    await expect(withTimersRun(getUrlInfo('key-b', 'https://b.test/', 'https://b.test/p'))).resolves.toBeTruthy()
  })

  it('expires, so a throttle does not disable the integration forever', async () => {
    globalThis.fetch = vi.fn(async () => errorResponse(400, THROTTLE_USER_BODY)) as unknown as typeof globalThis.fetch
    await expect(withTimersRun(getUrlInfo('key-a', 'https://a.test/', 'https://a.test/p'))).rejects.toThrow()
    await expect(withTimersRun(getUrlInfo('key-a', 'https://a.test/', 'https://a.test/q'))).rejects.toThrow(/cooldown/i)

    clock += 11 * 60 * 1000 // past BING_THROTTLE_COOLDOWN_MS
    globalThis.fetch = vi.fn(async () => jsonResponse({ Url: 'ok' })) as unknown as typeof globalThis.fetch
    await expect(withTimersRun(getUrlInfo('key-a', 'https://a.test/', 'https://a.test/r'))).resolves.toBeTruthy()
  })

  it('keeps the account quiet for a final Retry-After longer than the default cooldown', async () => {
    globalThis.fetch = vi.fn(async () => new Response(THROTTLE_USER_BODY, {
      status: 400, headers: { 'Retry-After': '1800' },
    }))
    await expect(withTimersRun(getSites('key-a'))).rejects.toThrow(/ThrottleUser/)

    globalThis.fetch = vi.fn(async () => jsonResponse({ d: [] }))
    clock += 11 * 60 * 1000
    await expect(getSites('key-a')).rejects.toThrow(/cooldown/i)
    expect(globalThis.fetch).not.toHaveBeenCalled()

    clock += 20 * 60 * 1000
    await expect(getSites('key-a')).resolves.toEqual([])
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })

  it('is not opened by a non-throttle failure', async () => {
    // A 404 says something about the URL, not about the account.
    globalThis.fetch = vi.fn(async () =>
      errorResponse(404, '{"ErrorCode":11,"Message":"ERROR!!! NotFound"}'),
    ) as unknown as typeof globalThis.fetch
    await expect(withTimersRun(getUrlInfo('key-a', 'https://a.test/', 'https://a.test/p'))).rejects.toThrow()

    globalThis.fetch = vi.fn(async () => jsonResponse({ Url: 'ok' })) as unknown as typeof globalThis.fetch
    await expect(withTimersRun(getUrlInfo('key-a', 'https://a.test/', 'https://a.test/q'))).resolves.toBeTruthy()
  })

  it('is not opened when a throttle eventually succeeds on retry', async () => {
    let calls = 0
    globalThis.fetch = vi.fn(async () => {
      calls++
      return calls === 1 ? errorResponse(400, THROTTLE_HOST_BODY) : jsonResponse({ Url: 'ok' })
    }) as unknown as typeof globalThis.fetch

    await expect(withTimersRun(getUrlInfo('key-a', 'https://a.test/', 'https://a.test/p'))).resolves.toBeTruthy()
    // A momentary throttle is exactly what retry is for — it must not trigger
    // the heavier account-level backoff.
    await expect(withTimersRun(getUrlInfo('key-a', 'https://a.test/', 'https://a.test/q'))).resolves.toBeTruthy()
  })

  it('preserves the longer Retry-After hold when an overlapping shorter throttle finishes later', async () => {
    const attempts = new Map<string, number>()
    let releaseShort!: () => void
    let shortStarted!: () => void
    const shortStartedPromise = new Promise<void>(resolve => { shortStarted = resolve })
    const shortGate = new Promise<void>(resolve => { releaseShort = resolve })
    globalThis.fetch = vi.fn(async input => {
      const endpoint = String(input).includes('GetUserSites') ? 'long' : 'short'
      const attempt = (attempts.get(endpoint) ?? 0) + 1
      attempts.set(endpoint, attempt)
      if (endpoint === 'short' && attempt === 1) { shortStarted(); await shortGate }
      return new Response(THROTTLE_USER_BODY, {
        status: 400,
        headers: endpoint === 'long' && attempt === 5 ? { 'Retry-After': '1800' } : {},
      })
    })
    const long = getSites('key-a').catch(error => error)
    const short = getUrlInfo('key-a', 'https://a.test/', 'https://a.test/short').catch(error => error)
    await shortStartedPromise
    await vi.runAllTimersAsync()
    expect(await long).toBeInstanceOf(BingApiError)
    releaseShort()
    await vi.runAllTimersAsync()
    expect(await short).toBeInstanceOf(BingApiError)
    clock += 11 * 60 * 1000
    globalThis.fetch = vi.fn(async () => jsonResponse({ d: [] }))
    await expect(getSites('key-a')).rejects.toThrow(/cooldown/i)
    expect(globalThis.fetch).not.toHaveBeenCalled()
    clock += 20 * 60 * 1000
    await expect(getSites('key-a')).resolves.toEqual([])
    expect(globalThis.fetch).toHaveBeenCalledTimes(1)
  })
})
