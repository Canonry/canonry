import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { getUrlInfo, getSites, submitUrl, submitUrlBatch, __resetBingThrottleCooldownForTest } from '../src/bing-client.js'
import { BING_OAUTH_TOKEN_URL } from '../src/constants.js'
import type { BingClient } from '../src/oauth.js'
import { bingSignIn, type BingCredential, type BingGrant } from '../src/sign-in.js'
import { BingApiError, BingErrorCodes, BING_SERVER_FAULT_ERROR_CODES, BING_THROTTLE_ERROR_CODES } from '../src/types.js'
import { BING_RECONNECT_ELSEWHERE, bingSignInEnded, isRetryableHttpError } from '@canonry/canonry-contracts'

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
    const check = async (sentAt: string, body: string, answersInMs = 0, credential: BingCredential = 'key') => {
      vi.setSystemTime(new Date(sentAt))
      const calls: number[] = []
      globalThis.fetch = vi.fn(async () => {
        const at = calls[calls.length] = Date.now()
        await new Promise(resolve => setTimeout(resolve, answersInMs))
        return at < minuteTurns ? errorResponse(400, body) : jsonResponse({ d: { HttpStatus: 200, DocumentSize: 1234 } })
      })
      const info = await withTimersRun(getUrlInfo(credential, 'https://example.com', 'https://example.com/page'))
      expect(info.DocumentSize).toBe(1234)
      return calls
    }
    // A real refusal: 34 seconds were left, more than four backoffs can cover.
    for (const body of [THROTTLE_HOST_BODY, THROTTLE_USER_BODY]) {
      expect(await check('2026-12-22T13:02:26Z', body)).toEqual([Date.parse('2026-12-22T13:02:26Z'), minuteTurns + 2_000])
    }
    // A refusal that arrives after the turn must not cost another minute.
    expect(await check('2026-12-22T13:02:59.800Z', THROTTLE_HOST_BODY, 500)).toEqual([minuteTurns - 200, minuteTurns + 2_000])
    // Bing counts the check in the minute it went out, not in the one where the sign-in began to renew.
    let renewsInMs = 20_000
    const renewing = {
      accountKey: 'account', ended: () => new Error('ended'),
      accessToken: async () => { await new Promise(resolve => setTimeout(resolve, renewsInMs)); renewsInMs = 0; return 'token' },
    }
    expect(await check('2026-12-22T13:01:50Z', THROTTLE_HOST_BODY, 0, renewing)).toEqual([Date.parse('2026-12-22T13:02:10Z'), minuteTurns + 2_000])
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

  const signedIn = (accountKey: string, token: string): BingCredential =>
    ({ accountKey, accessToken: async () => token, ended: () => new Error('ended') })

  it.each([
    { account: 'key', first: 'key-a', second: 'key-a', other: 'key-b', sent: ['key-a', 'key-b', 'key-a'] },
    {
      account: 'account that signed in twice',
      first: signedIn('account-a', 'token-1'), second: signedIn('account-a', 'token-2'), other: signedIn('account-b', 'token-3'),
      sent: ['Bearer token-1', 'Bearer token-3', 'Bearer token-2'],
    },
  ])('pauses all sites on the throttled $account until expiry while another keeps working', async ({ first, second, other, sent }) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => errorResponse(400, THROTTLE_USER_BODY))
    globalThis.fetch = fetch
    await expect(withTimersRun(getUrlInfo(first, 'https://a.test/', 'https://a.test/p'))).rejects.toMatchObject({
      retryCount: 4, status: 400, bingErrorCode: 4, isThrottle: true,
    })
    expect(fetch).toHaveBeenCalledTimes(5)

    fetch.mockImplementation(async () => jsonResponse({ d: { HttpStatus: 200 } }))
    for (const [credential, site] of [[first, 'https://a.test/'], [second, 'https://other.test/']] as const) {
      await expect(getUrlInfo(credential, site, site + 'q')).rejects.toMatchObject({
        retryCount: 0, status: 429, message: expect.stringMatching(/cooldown/i), headers: { 'retry-after': '600' },
      })
    }
    expect(fetch).toHaveBeenCalledTimes(5)
    await expect(getUrlInfo(other, 'https://b.test/', 'https://b.test/p')).resolves.toEqual({ HttpStatus: 200 })
    expect(fetch).toHaveBeenCalledTimes(6)

    clock += 11 * 60 * 1000
    await expect(getUrlInfo(second, 'https://a.test/', 'https://a.test/r')).resolves.toEqual({ HttpStatus: 200 })
    expect(fetch.mock.calls.map(([url, init]) =>
      new URL(String(url)).searchParams.get('apikey') ?? new Headers(init?.headers).get('authorization')))
      .toEqual([...Array.from({ length: 5 }, () => sent[0]), sent[1], sent[2]])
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

describe('calls made with a sign-in', () => {
  const START = Date.parse('2026-12-01T12:00:00.000Z')
  const SITE = 'https://a.test/'
  const REFUSED_TOKEN = () => errorResponse(400, '{"ErrorCode":18,"Message":"ERROR!!! InvalidToken"}')
  const tokens = (body: object) => jsonResponse({ token_type: 'bearer', expires_in: 3599, ...body })
  const refusal = (error: string) => errorResponse(400, JSON.stringify({ error, error_description: 'no refresh-1 for client-secret' }))

  let originalFetch: typeof globalThis.fetch
  let grant: BingGrant | undefined
  let app: BingClient | undefined
  let saved: unknown[]
  /** The app that each renewal asked for. */
  let asked: string[]
  /** What Bing's token address and its API answer, in order. A missing answer fails the call that needed it. */
  let bing: { token: Array<() => Response | Promise<Response>>; api: Array<() => Response> }
  /** Every request, as `token:<refresh token>` or `<authorization> <operation>`. */
  let sent: string[]

  /** The sign-in as `project` uses it, or as a project that may not sign in again. */
  const credential = (project: string | null = 'acme') => bingSignIn('account-1', {
    read: () => grant,
    save: (next) => { saved.push(next); grant = { ...grant!, ...next } },
    client: (usedApp) => { asked.push(usedApp); return app },
    ended: () => bingSignInEnded(project),
  })
  const ended = (remediation: string) => ({
    code: 'VALIDATION_ERROR', statusCode: 400, message: expect.stringMatching(/^The Bing sign-in ended\. /),
    details: { reason: 'bing-sign-in-ended', remediation: expect.stringContaining(remediation) },
  })
  const AGAIN = '`canonry bing connect acme --sign-in`'
  const signedIn = (overrides: Partial<BingGrant> = {}): BingGrant => ({
    grantId: 'grant-1', accountKey: 'account-1', accessToken: 'access-1', refreshToken: 'refresh-1',
    tokenExpiresAt: new Date(START + 3_600_000).toISOString(), ...overrides,
  })

  beforeEach(() => {
    originalFetch = globalThis.fetch
    vi.useFakeTimers({ now: START })
    __resetBingThrottleCooldownForTest()
    grant = signedIn()
    app = { clientId: 'client-id', clientSecret: 'client-secret' }
    saved = []
    asked = []
    sent = []
    bing = { token: [], api: [] }
    globalThis.fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = new URL(String(input))
      if (String(url) === BING_OAUTH_TOKEN_URL) {
        const form = new URLSearchParams(String(init?.body))
        expect(Object.fromEntries(form)).toEqual({
          grant_type: 'refresh_token', refresh_token: form.get('refresh_token'), client_id: 'client-id', client_secret: 'client-secret',
        })
        sent.push(`token:${form.get('refresh_token')}`)
        return bing.token.shift()!()
      }
      expect(url.searchParams.has('apikey')).toBe(false)
      sent.push(`${new Headers(init?.headers).get('authorization')} ${url.pathname.split('/').at(-1)}`)
      return bing.api.shift()!()
    })
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.useRealTimers()
  })

  it('renews once for calls made together and for a token Bing refuses, until Bing ends the sign-in', async () => {
    // Still valid for 30 seconds: it could end on its way to Bing.
    grant = signedIn({ tokenExpiresAt: new Date(START + 30_000).toISOString() })
    bing.token = [() => tokens({ access_token: 'access-2' })]
    bing.api = [() => jsonResponse({ d: [] }), () => jsonResponse({ d: { HttpStatus: 200 } })]
    await Promise.all([getSites(credential()), getUrlInfo(credential(), SITE, SITE)])
    expect(sent).toEqual(['token:refresh-1', 'Bearer access-2 GetUserSites', 'Bearer access-2 GetUrlInfo'])
    expect(saved).toEqual([{ accessToken: 'access-2', tokenExpiresAt: '2026-12-01T12:59:59.000Z' }])

    // Bing refuses a token before it acts, so even a submission goes out again. A plain 401 says the same.
    sent = []
    bing.token = [() => tokens({ access_token: 'access-3', refresh_token: 'refresh-2' })]
    bing.api = [() => errorResponse(401, ''), () => jsonResponse({ d: null })]
    await submitUrl(credential(), SITE, SITE)
    expect(sent).toEqual(['Bearer access-2 SubmitUrl', 'token:refresh-1', 'Bearer access-3 SubmitUrl'])
    // Bing refuses the refresh token it sends with a renewal and keeps taking the first one.
    expect(grant).toMatchObject({ accessToken: 'access-3', refreshToken: 'refresh-1' })

    // A new token that Bing refuses too, then a renewal that Bing refuses. Two
    // projects wait for that one renewal, and only one of them may sign in again.
    sent = []
    bing.token = [() => tokens({ access_token: 'access-4' }), () => refusal('invalid_grant')]
    bing.api = Array.from({ length: 4 }, () => REFUSED_TOKEN)
    await expect(getSites(credential())).rejects.toMatchObject(ended(AGAIN))
    await Promise.all([
      expect(getSites(credential())).rejects.toMatchObject(ended(AGAIN)),
      expect(getSites(credential(null))).rejects.toMatchObject(ended(BING_RECONNECT_ELSEWHERE)),
    ])
    expect(sent).toEqual([
      'Bearer access-3 GetUserSites', 'token:refresh-1', 'Bearer access-4 GetUserSites',
      'Bearer access-4 GetUserSites', 'Bearer access-4 GetUserSites', 'token:refresh-1',
    ])
  })

  it("renews Canonry's own sign-in through its service, without an ID or a secret", async () => {
    app = { signInService: 'https://connect.canonry.ai' }
    grant = signedIn({ app: 'canonry', tokenExpiresAt: new Date(START).toISOString() })
    const requests: Array<[string, unknown]> = []
    globalThis.fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
      const url = String(input)
      if (!url.startsWith('https://connect.canonry.ai/')) return jsonResponse({ d: [] })
      requests.push([url, Object.fromEntries(new URLSearchParams(String(init?.body)))])
      return requests.length === 1 ? tokens({ access_token: 'access-2' }) : refusal('invalid_grant')
    })
    await expect(getSites(credential())).resolves.toEqual([])
    expect(requests).toEqual([['https://connect.canonry.ai/bing/token', { grant_type: 'refresh_token', refresh_token: 'refresh-1' }]])
    expect(asked).toEqual(['canonry'])

    grant = { ...grant, tokenExpiresAt: new Date(START).toISOString() }
    await expect(getSites(credential())).rejects.toMatchObject(ended(AGAIN))
  })

  it('never saves a renewal over a newer sign-in, an API key or a disconnect', async () => {
    const expired = { tokenExpiresAt: new Date(START).toISOString() }
    const newer = signedIn({ grantId: 'grant-2', accessToken: 'access-new' })
    for (const answer of [() => tokens({ access_token: 'late' }), () => refusal('invalid_grant')]) {
      for (const replacement of [newer, undefined]) {
        grant = signedIn(expired)
        sent = []
        bing.token = [async () => { grant = replacement; return answer() }]
        bing.api = [() => jsonResponse({ d: [] })]
        const read = getSites(credential())
        await (replacement
          ? expect(read).resolves.toEqual([])
          : expect(read).rejects.toMatchObject({ statusCode: 409, code: 'OPERATION_IN_PROGRESS', details: { reason: 'bing-connection-changed' } }))
        expect(sent).toEqual(['token:refresh-1', ...(replacement ? ['Bearer access-new GetUserSites'] : [])])
        expect(grant).toBe(replacement)
      }
    }
    expect(saved).toEqual([])
  })

  it('repeats a renewal that Bing could not answer, and sends the submission once or not at all', async () => {
    const down = () => { throw new TypeError('fetch failed') }
    grant = signedIn({ tokenExpiresAt: new Date(START).toISOString() })
    bing.token = [
      down, () => errorResponse(503, ''),
      // Two refusals that only mean "later", the second as the rest of Bing's API says it.
      () => new Response('', { status: 400, headers: { 'retry-after': '0' } }),
      () => errorResponse(400, THROTTLE_USER_BODY),
      () => tokens({ access_token: 'access-2' }),
    ]
    bing.api = [() => jsonResponse({ d: null })]
    await withTimersRun(submitUrl(credential(), SITE, SITE))
    expect(sent).toEqual([...Array.from({ length: 5 }, () => 'token:refresh-1'), 'Bearer access-2 SubmitUrl'])

    for (const [busy, status] of [[() => errorResponse(400, THROTTLE_USER_BODY), 502], [() => errorResponse(429, ''), 429]] as const) {
      grant = signedIn({ tokenExpiresAt: new Date(START).toISOString() })
      sent = []
      bing.token = [down, down, down, () => refusal('temporarily_unavailable'), busy]
      await expect(withTimersRun(submitUrl(credential(), SITE, SITE))).rejects.toMatchObject({
        name: 'BingApiError', status, retryCount: 4, wasSent: false,
      })
      expect(sent).toEqual(Array.from({ length: 5 }, () => 'token:refresh-1'))

      // Busy is Bing's sign-in, not this account, so the next call goes out.
      bing.token = [() => tokens({ access_token: 'access-3' })]
      bing.api = [() => jsonResponse({ d: [] })]
      await expect(getSites(credential())).resolves.toEqual([])
    }
  })

  it('does not renew for a refusal that a new token cannot change, and shows no secret', async () => {
    // Bing knows the account and does not let it read this site.
    bing.api = [() => errorResponse(403, ''), () => errorResponse(400, '{"ErrorCode":7,"Message":"access-1 is not a url"}')]
    await expect(getSites(credential())).rejects.toMatchObject({ name: 'BingApiError', status: 403 })
    await expect(getSites(credential())).rejects.toThrow('*** is not a url')
    expect(sent).toEqual(['Bearer access-1 GetUserSites', 'Bearer access-1 GetUserSites'])

    // Bing refuses the instance's own client, or the sign-in. No repeat repairs either, so none is an outage.
    const log = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    grant = signedIn({ tokenExpiresAt: new Date(START).toISOString() })
    sent = []
    const client = { code: 'VALIDATION_ERROR', statusCode: 400, details: { reason: 'bing-oauth-client-refused' } }
    for (const [answer, refused] of [
      [() => refusal('invalid_client'), client],
      [() => errorResponse(401, ''), client],
      [() => refusal('invalid_request'), ended(AGAIN)],
      [() => errorResponse(400, 'not json'), ended(AGAIN)],
    ] as const) {
      bing.token = [answer]
      await expect(getSites(credential())).rejects.toMatchObject(refused)
    }
    expect(sent).toEqual(Array.from({ length: 4 }, () => 'token:refresh-1'))
    expect(saved).toEqual([])
    // The answer names no cause, so the log keeps Bing's own words.
    const logged = log.mock.calls.map(([line]) => String(line)).join('')
    log.mockRestore()
    expect(logged).toContain('invalid_request: no *** for ***')
    expect(logged).not.toMatch(/refresh-1|client-secret/)

    // Somebody removed the client, so there is nothing to ask Bing with.
    app = undefined
    sent = []
    await expect(getSites(credential())).rejects.toMatchObject({ code: 'VALIDATION_ERROR', statusCode: 400, details: { reason: 'bing-oauth-not-configured' } })
    expect(sent).toEqual([])
  })
})
