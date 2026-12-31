import fc from 'fast-check'
import { describe, it, expect, beforeEach, afterEach, onTestFinished, vi } from 'vitest'
import { enablePage, googleApiOff, GOOGLE_SIGN_IN_ENDED, INDEXING_API, SEARCH_CONSOLE_API } from '../../contracts/test/fixtures/google-refusals.js'
import { describeGoogleFailure } from '../src/failures.js'
import { listSites, publishUrlNotification } from '../src/gsc-client.js'
import { getAuthUrl, exchangeCode, refreshAccessToken } from '../src/oauth.js'
import { GOOGLE_TOKEN_URL, GSC_SCOPE } from '../src/constants.js'

it('preserves the redirect, optional state and ordered scopes as separate Google OAuth parameters', () => {
  const scopes = fc.subarray([GSC_SCOPE, 'https://www.googleapis.com/auth/indexing', 'openid'], { minLength: 1 })
  const state = fc.option(fc.string({ maxLength: 40 }).map(value => `return:${value}`), { nil: undefined })
  const redirect = 'http://localhost:4100/callback?next=/a&view=b'
  fc.assert(fc.property(scopes, state, (requested, nonce) => {
    const url = new URL(getAuthUrl('client-id-123', redirect, [...requested], nonce))
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth')
    expect(url.hash).toBe('')
    expect(url.searchParams.size).toBe(nonce === undefined ? 6 : 7)
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'client-id-123', redirect_uri: redirect, response_type: 'code',
      access_type: 'offline', prompt: 'consent', scope: requested.join(' '),
      ...(nonce === undefined ? {} : { state: nonce }),
    })
  }), {
    seed: 4373, numRuns: 24,
    examples: [[[GSC_SCOPE], undefined], [['scope1', 'scope2'], 'my-state'], [[GSC_SCOPE], 'a+b&scope=bad#fragment']],
  })
})

describe('exchangeCode', () => {
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('sends correct parameters and returns token response', async () => {
    const mockTokenResponse = {
      access_token: 'test-access-token',
      refresh_token: 'test-refresh-token',
      expires_in: 3600,
      token_type: 'Bearer',
      scope: GSC_SCOPE,
    }

    let capturedUrl = ''
    let capturedBody = ''
    globalThis.fetch = async (url: string | URL | Request, init?: RequestInit) => {
      capturedUrl = String(url)
      capturedBody = String(init?.body ?? '')
      return new Response(JSON.stringify(mockTokenResponse), { status: 200 })
    }

    const result = await exchangeCode({ clientId: 'cid', clientSecret: 'csecret' }, 'auth-code', 'http://localhost/cb')

    expect(capturedUrl).toBe(GOOGLE_TOKEN_URL)
    expect(capturedBody.includes('grant_type=authorization_code')).toBeTruthy()
    expect(capturedBody.includes('code=auth-code')).toBeTruthy()
    expect(capturedBody.includes('client_id=cid')).toBeTruthy()
    expect(capturedBody.includes('client_secret=csecret')).toBeTruthy()
    expect(result.access_token).toBe('test-access-token')
    expect(result.refresh_token).toBe('test-refresh-token')
    expect(result.expires_in).toBe(3600)
  })

  it('throws GoogleAuthError on non-OK response', async () => {
    globalThis.fetch = async () => new Response('{"error": "invalid_grant"}', { status: 400 })

    await expect(exchangeCode({ clientId: 'cid', clientSecret: 'csecret' }, 'bad-code', 'http://localhost/cb'))
      .rejects.toThrow('Token exchange failed (400): invalid_grant')
  })

  it('sanitizes secrets when error response JSON parsing fails', async () => {
    globalThis.fetch = async () => new Response('Plain text error featuring client_secret csecret and code bad-code and client_id cid', { status: 400 })

    await expect(
      () => exchangeCode({ clientId: 'cid', clientSecret: 'csecret' }, 'bad-code', 'http://localhost/cb'),
    ).rejects.toThrow(/Token exchange failed \(400\): Plain text error featuring client_secret \*\*\* and code \*\*\* and client_id \*\*\*/)
  })
})

describe('refreshAccessToken', () => {
  let originalFetch: typeof globalThis.fetch

  beforeEach(() => {
    originalFetch = globalThis.fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  it('sends refresh_token grant type and returns new token', async () => {
    const mockResponse = {
      access_token: 'new-access-token',
      expires_in: 3600,
      token_type: 'Bearer',
    }

    let capturedBody = ''
    globalThis.fetch = async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBody = String(init?.body ?? '')
      return new Response(JSON.stringify(mockResponse), { status: 200 })
    }

    const result = await refreshAccessToken({ clientId: 'cid', clientSecret: 'csecret' }, 'my-refresh-token')

    expect(capturedBody.includes('grant_type=refresh_token')).toBeTruthy()
    expect(capturedBody.includes('refresh_token=my-refresh-token')).toBeTruthy()
    expect(result.access_token).toBe('new-access-token')
  })

  it('retries once when the request could not reach Google, then succeeds', async () => {
    vi.useFakeTimers()
    let calls = 0
    globalThis.fetch = async () => {
      calls += 1
      if (calls === 1) throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo EAI_AGAIN oauth2.googleapis.com'), { code: 'EAI_AGAIN' }) })
      return new Response(JSON.stringify({ access_token: 'after-retry', expires_in: 3600, token_type: 'Bearer' }), { status: 200 })
    }

    const pending = refreshAccessToken({ clientId: 'cid', clientSecret: 'csecret' }, 'my-refresh-token')
    await vi.advanceTimersByTimeAsync(1_500)
    expect((await pending).access_token).toBe('after-retry')
    expect(calls).toBe(2)
    vi.useRealTimers()
  })

  it('runs beforeRequest before each attempt, and sends no retry once it throws', async () => {
    vi.useFakeTimers()
    try {
      let calls = 0
      globalThis.fetch = async () => {
        calls += 1
        if (calls === 1) throw new TypeError('fetch failed', { cause: Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }) })
        return new Response(JSON.stringify({ access_token: 'after-retry', expires_in: 3600, token_type: 'Bearer' }), { status: 200 })
      }

      // While the hook allows it, it runs before both attempts, and the retry answers.
      let checks = 0
      const allowed = refreshAccessToken({ clientId: 'cid', clientSecret: 'csecret' }, 'my-refresh-token', { beforeRequest: () => { checks += 1 } })
      await vi.advanceTimersByTimeAsync(1_500)
      expect((await allowed).access_token).toBe('after-retry')
      expect({ calls, checks }).toEqual({ calls: 2, checks: 2 })

      // A refusal before the retry ends the refresh with that error: the reset
      // request is the only one sent.
      calls = 0
      const refusal = new Error('the run was cancelled')
      let attempts = 0
      const refused = refreshAccessToken({ clientId: 'cid', clientSecret: 'csecret' }, 'my-refresh-token', {
        beforeRequest: () => {
          if (++attempts === 2) throw refusal
        },
      }).catch((err: unknown) => err)
      await vi.advanceTimersByTimeAsync(1_500)
      expect(await refused).toBe(refusal)
      expect(calls).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('gives up after one retry, and never retries an HTTP error', async () => {
    vi.useFakeTimers()
    let calls = 0
    globalThis.fetch = async () => {
      calls += 1
      throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo EAI_AGAIN oauth2.googleapis.com'), { code: 'EAI_AGAIN' }) })
    }
    const unreachable = refreshAccessToken({ clientId: 'cid', clientSecret: 'csecret' }, 'my-refresh-token').catch((err: unknown) => err)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(await unreachable).toBeInstanceOf(TypeError)
    expect(calls).toBe(2)
    vi.useRealTimers()

    calls = 0
    globalThis.fetch = async () => {
      calls += 1
      return new Response('{"error": "invalid_grant"}', { status: 400 })
    }
    await expect(refreshAccessToken({ clientId: 'cid', clientSecret: 'csecret' }, 'expired-token')).rejects.toThrow(/Token refresh failed/)
    expect(calls).toBe(1)
  })

  it('throws on error response', async () => {
    globalThis.fetch = async () => new Response('{"error": "invalid_grant"}', { status: 401 })

    await expect(
      () => refreshAccessToken({ clientId: 'cid', clientSecret: 'csecret' }, 'expired-token'),
    ).rejects.toThrow(/Token refresh failed/)
  })

  it('sanitizes secrets when error response JSON parsing fails', async () => {
    globalThis.fetch = async () => new Response('Plain text error featuring client_secret csecret and refresh_token expired-token and client_id cid', { status: 401 })

    await expect(
      () => refreshAccessToken({ clientId: 'cid', clientSecret: 'csecret' }, 'expired-token'),
    ).rejects.toThrow(/Token refresh failed \(401\): Plain text error featuring client_secret \*\*\* and refresh_token \*\*\* and client_id \*\*\*/)
  })
})

it('names an ended sign-in, a refused Google app and an API that is off, and leaves every other Google failure as it is', async () => {
  const google = vi.spyOn(globalThis, 'fetch')
  onTestFinished(() => google.mockRestore())
  const describeRefusal = async (body: object, status: number, call: () => Promise<unknown>) => {
    google.mockImplementation(async () => Response.json(body, { status }))
    return describeGoogleFailure(await call().catch((err: unknown) => err), 'gsc', 'acme site')
  }
  const refresh = () => refreshAccessToken({ clientId: 'cid', clientSecret: 'csecret' }, 'refresh-token')
  const list = () => listSites('access-token')

  expect(await describeRefusal(GOOGLE_SIGN_IN_ENDED, 400, refresh)).toBe(
    "The Google sign-in ended. Reconnect Google Search Console from the project. From the CLI: `canonry google connect 'acme site'`. The saved data and property stay.",
  )
  expect(await describeRefusal({ error: 'invalid_client' }, 401, refresh)).toBe(
    'The stored Google credentials are no longer valid (token refresh failed: invalid_client). If you use your own Google app, make sure that its client ID and secret are correct. '
    + "Reconnect Google Search Console from the project. From the CLI: `canonry google connect 'acme site'`. The saved data and property stay.",
  )
  // The same codes from a code exchange are about the link that was opened.
  const exchange = () => exchangeCode({ clientId: 'cid', clientSecret: 'csecret' }, 'used-code', 'http://localhost/cb')
  expect(await describeRefusal(GOOGLE_SIGN_IN_ENDED, 400, exchange)).toBe('Token exchange failed (400): invalid_grant: Token has been expired or revoked.')
  expect(await describeRefusal({ error: 'invalid_client' }, 401, exchange)).toBe('Token exchange failed (401): invalid_client')

  expect(await describeRefusal(googleApiOff(SEARCH_CONSOLE_API), 403, list)).toBe(
    'The Google Search Console API is not enabled for your Google Cloud project (project 123456789). '
    + `Enable it on this page, wait a few minutes, then try again: ${enablePage('searchconsole.googleapis.com')}`,
  )
  // An answer that names no API is about the one that was called.
  const unnamed = { error: { code: 403, message: 'The API is not enabled for your project.', errors: [{ reason: 'accessNotConfigured' }] } }
  expect(await describeRefusal(unnamed, 403, () => publishUrlNotification('access-token', 'https://example.com/')))
    .toMatch(new RegExp(`^The ${INDEXING_API.apiName} is not enabled for your Google Cloud project\\. .*/${INDEXING_API.service}/overview$`))
  expect(await describeRefusal(unnamed, 400, list)).toMatch(/^GSC API error \(400\): /)
  expect(await describeRefusal({ error: { code: 403, message: 'User does not have sufficient permission.' } }, 403, list))
    .toMatch(/^GSC API error \(403\): .*User does not have sufficient permission/)
})
