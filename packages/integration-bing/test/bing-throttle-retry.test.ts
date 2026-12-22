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

it('distinguishes throttles, server faults and refusals across Bing HTTP 400 error codes', () => {
  // Numeric identities come from Microsoft's ApiErrorCode, independently of our sets.
  expect(BingErrorCodes).toMatchObject({ InternalError: 1, UnknownError: 2, ThrottleUser: 4, ThrottleHost: 5 })
  expect(BING_THROTTLE_ERROR_CODES).toEqual(new Set([4, 5]))
  expect(BING_SERVER_FAULT_ERROR_CODES).toEqual(new Set([1, 2]))

  const bodies = new Map([
    [1, '{"ErrorCode":1,"Message":"ERROR!!! InternalError"}'],
    [4, THROTTLE_USER_BODY], [5, THROTTLE_HOST_BODY],
    [7, '{"ErrorCode":7,"Message":"ERROR!!! InvalidUrl"}'],
  ])
  // The proof covers numeric classification. Keep the message-based retry
  // check for real bodies, absent codes and numeric-only errors.
  for (const code of [null, 0, 1, 2, 4, 5, 7, 999]) {
    const error = new BingApiError(`Bing API error (400): ${code == null ? '' : bodies.get(code) ?? code}`, 400, code)
    const throttle = code === 4 || code === 5
    expect(error, String(code)).toMatchObject({ isThrottle: throttle, isServerFault: code === 1 || code === 2 })
    // Body-level server faults stay non-retryable. A throttle carries a retry marker.
    expect(isRetryableHttpError(error), String(code)).toBe(throttle)
  }
  expect(new BingApiError('x', 429)).toMatchObject({ isThrottle: true, isServerFault: false })
  expect(new BingApiError('x', 503)).toMatchObject({ isThrottle: false, isServerFault: true })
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

  it('retries a page check once, right after the minute that refused it ends', async () => {
    const minuteTurns = Date.parse('2026-12-22T13:03:00Z')
    const check = async (sentAt: string, body: string, answersInMs = 0) => {
      vi.setSystemTime(new Date(sentAt))
      const calls: number[] = []
      globalThis.fetch = vi.fn(async () => {
        const at = calls[calls.length] = Date.now()
        await new Promise(resolve => setTimeout(resolve, answersInMs))
        return at < minuteTurns ? errorResponse(400, body) : jsonResponse({ d: { HttpStatus: 200, DocumentSize: 1234 } })
      })
      const info = await withTimersRun(getUrlInfo('key', 'https://example.com', 'https://example.com/page'))
      expect(info.DocumentSize).toBe(1234)
      return calls
    }
    // A real refusal: 34 seconds were left, more than four backoffs can cover.
    for (const body of [THROTTLE_HOST_BODY, THROTTLE_USER_BODY]) {
      expect(await check('2026-12-22T13:02:26Z', body)).toEqual([Date.parse('2026-12-22T13:02:26Z'), minuteTurns + 2_000])
    }
    // A refusal that arrives after the turn must not cost another minute.
    expect(await check('2026-12-22T13:02:59.800Z', THROTTLE_HOST_BODY, 500)).toEqual([minuteTurns - 200, minuteTurns + 2_000])
  })

  it('keeps the backoff for a plain 429 and for every call that is not a page check', async () => {
    const page = () => getUrlInfo('key', 'https://example.com', 'https://example.com/page')
    for (const [call, status, body] of [[page, 429, 'rate limited'], [() => getSites('key'), 400, THROTTLE_USER_BODY], [() => getSites('key'), 400, THROTTLE_HOST_BODY]] as const) {
      vi.setSystemTime(new Date('2026-12-22T13:02:26Z'))
      const calls: number[] = []
      globalThis.fetch = vi.fn(async () => {
        calls.push(Date.now())
        return calls.length === 1 ? errorResponse(status, body) : jsonResponse({ d: [] })
      })
      await withTimersRun<unknown>(call())
      expect(calls).toHaveLength(2)
      expect(calls[1]! - calls[0]!).toBeLessThan(2_000)
    }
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

  it('pauses all sites on the throttled key until expiry while another key keeps working', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => errorResponse(400, THROTTLE_USER_BODY))
    globalThis.fetch = fetch
    await expect(withTimersRun(getUrlInfo('key-a', 'https://a.test/', 'https://a.test/p'))).rejects.toMatchObject({
      retryCount: 4, status: 400, bingErrorCode: 4, isThrottle: true,
    })
    expect(fetch).toHaveBeenCalledTimes(5)

    fetch.mockImplementation(async () => jsonResponse({ d: { HttpStatus: 200 } }))
    for (const site of ['https://a.test/', 'https://other.test/']) {
      await expect(getUrlInfo('key-a', site, site + 'q')).rejects.toMatchObject({
        retryCount: 0, status: 429, message: expect.stringMatching(/cooldown/i), headers: { 'retry-after': '600' },
      })
    }
    expect(fetch).toHaveBeenCalledTimes(5)
    await expect(getUrlInfo('key-b', 'https://b.test/', 'https://b.test/p')).resolves.toEqual({ HttpStatus: 200 })
    expect(fetch).toHaveBeenCalledTimes(6)

    clock += 11 * 60 * 1000
    await expect(getUrlInfo('key-a', 'https://a.test/', 'https://a.test/r')).resolves.toEqual({ HttpStatus: 200 })
    expect(fetch.mock.calls.map(([url]) => new URL(String(url)).searchParams.get('apikey')))
      .toEqual(['key-a', 'key-a', 'key-a', 'key-a', 'key-a', 'key-b', 'key-a'])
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
