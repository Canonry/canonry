import { test, expect, onTestFinished, describe, vi, afterEach } from 'vitest'

import { fetchProjects, loginWithPassword, setupDashboardPassword, setOnAuthExpired } from '../src/api.js'
import { fetchAeroTranscript, fetchAgentProviders, resetAeroTranscript, promptAero } from '../src/api-aero.js'

function mockFetch(status: number, body?: unknown) {
  const realFetch = globalThis.fetch
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
    new Response(body != null ? JSON.stringify(body) : null, {
      status,
      headers: body != null ? { 'content-type': 'application/json' } : {},
    }),
  )
  globalThis.fetch = fetchMock as unknown as typeof fetch
  onTestFinished(() => {
    globalThis.fetch = realFetch
  })
  return fetchMock
}

afterEach(() => { setOnAuthExpired(null) })

describe('apiFetch auth expiry', () => {
  test.each([new TypeError('Failed to fetch'), new DOMException('Canceled', 'AbortError')])(
    'preserves transport failures without expiring the session: %s', async (failure) => {
      const realFetch = globalThis.fetch
      globalThis.fetch = vi.fn().mockRejectedValue(failure)
      onTestFinished(() => { globalThis.fetch = realFetch })
      const handler = vi.fn()
      setOnAuthExpired(handler)

      await expect(fetchProjects()).rejects.toBe(failure)
      expect(handler).not.toHaveBeenCalled()
    },
  )

  test('a 401 rejects with the API error and only notifies a registered expiry handler', async () => {
    mockFetch(401, { error: 'Unauthorized' })
    const error = { name: 'ApiError', statusCode: 401, message: 'Unauthorized' }
    const handler = vi.fn()
    setOnAuthExpired(handler)
    await expect(fetchProjects()).rejects.toMatchObject(error)
    expect(handler).toHaveBeenCalledOnce()

    setOnAuthExpired(null)
    await expect(fetchProjects()).rejects.toMatchObject(error)
    expect(handler).toHaveBeenCalledOnce()
  })

  test('preserves malformed JSON as a parsing failure without expiring the session', async () => {
    const realFetch = globalThis.fetch
    globalThis.fetch = vi.fn(async () => new Response('not valid JSON', {
      status: 200, headers: { 'content-type': 'application/json' },
    }))
    onTestFinished(() => { globalThis.fetch = realFetch })
    const handler = vi.fn()
    setOnAuthExpired(handler)

    await expect(fetchProjects()).rejects.toBeInstanceOf(SyntaxError)
    expect(handler).not.toHaveBeenCalled()
  })

  // A network sign-in, a proxy's error page, or this app itself under a wrong base path.
  test.each([
    ['a generated read', () => fetchProjects()],
    ['a sign-in', () => loginWithPassword('a-long-password')],
  ])('a web page is no answer to %s, and its source is no message', async (_request, request) => {
    const realFetch = globalThis.fetch
    onTestFinished(() => { globalThis.fetch = realFetch })
    const answer = (status: number, statusText: string) => {
      globalThis.fetch = vi.fn(async () => new Response('<!doctype html><title>Sign in to the network</title>', {
        status, statusText, headers: { 'content-type': 'text/html; charset=utf-8', 'retry-after': '7' },
      }))
    }
    for (const [status, statusText] of [[200, 'OK'], [403, 'Forbidden'], [404, 'Not Found']] as const) {
      answer(status, statusText)
      await expect(request()).rejects.toMatchObject({ name: 'SyntaxError', message: 'Another page answered in place of Canonry.' })
    }
    // A proxy says this while the server restarts.
    answer(502, 'Bad Gateway')
    await expect(request()).rejects.toMatchObject({ name: 'ApiError', statusCode: 502, message: 'API 502: Bad Gateway', retryAfter: '7' })
  })

  // A proxied provider 403 cannot be fixed by logging back in.
  test.each([
    [403, { error: { code: 'FORBIDDEN', message: 'Forbidden', details: ['invalid'] } }],
    [404, { error: 'Not found' }],
    [500, { error: 'Internal error' }],
  ] as const)('preserves HTTP %i without expiring the session', async (status, body) => {
    mockFetch(status, body)
    const handler = vi.fn()
    setOnAuthExpired(handler)
    await expect(fetchProjects()).rejects.toMatchObject({
      name: 'ApiError', statusCode: status, details: undefined,
      code: status === 403 ? 'FORBIDDEN' : 'UNKNOWN',
    })
    expect(handler).not.toHaveBeenCalled()
  })

  test('does NOT call auth expired handler on 401 from /session (wrong password)', async () => {
    mockFetch(401, { error: { code: 'AUTH_INVALID', message: '' } })
    const handler = vi.fn()
    setOnAuthExpired(handler)

    await expect(loginWithPassword('wrong')).rejects.toMatchObject({
      statusCode: 401, code: 'AUTH_INVALID', message: expect.stringContaining('API 401'),
    })
    expect(handler).not.toHaveBeenCalled()
  })

  test('does NOT call auth expired handler on 401 from /session/setup', async () => {
    mockFetch(401, { error: { code: 'AUTH_INVALID', message: 'Server API key not found' } })
    const handler = vi.fn()
    setOnAuthExpired(handler)

    await expect(setupDashboardPassword('password123')).rejects.toMatchObject({ statusCode: 401, code: 'AUTH_INVALID' })
    expect(handler).not.toHaveBeenCalled()
  })

  test('setupDashboardPassword sends a root API key as the bearer of that request only', async () => {
    const fetchMock = mockFetch(200, { authenticated: true })

    await setupDashboardPassword('password123', 'cnry_root_key')
    await setupDashboardPassword('password123')

    const authorizations = fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get('authorization'))
    expect(authorizations).toEqual(['Bearer cnry_root_key', null])
  })
})

describe('api-aero auth expiry', () => {
  // Aero endpoints bypass apiFetch (the prompt endpoint streams its SSE body),
  // so they wire handleAuthExpired() in independently. These tests guard the
  // long-lived-dashboard case: if the agent stream is the only active request
  // when the session expires, the user should still be kicked to login.
  test('fetchAeroTranscript triggers auth expiry on 401', async () => {
    mockFetch(401, { error: { code: 'AUTH_REQUIRED', message: 'Unauthorized' } })
    const handler = vi.fn()
    setOnAuthExpired(handler)

    await expect(fetchAeroTranscript('demo')).rejects.toThrow()
    expect(handler).toHaveBeenCalledOnce()
  })

  test('fetchAeroTranscript does NOT trigger auth expiry on 403', async () => {
    mockFetch(403, { error: { code: 'FORBIDDEN', message: 'Forbidden' } })
    const handler = vi.fn()
    setOnAuthExpired(handler)

    await expect(fetchAeroTranscript('demo')).rejects.toThrow()
    expect(handler).not.toHaveBeenCalled()
  })

  test('fetchAeroTranscript does NOT trigger auth expiry on 404', async () => {
    mockFetch(404, { error: 'Not found' })
    const handler = vi.fn()
    setOnAuthExpired(handler)

    await expect(fetchAeroTranscript('demo')).rejects.toThrow()
    expect(handler).not.toHaveBeenCalled()
  })

  test('fetchAgentProviders triggers auth expiry on 401', async () => {
    mockFetch(401, { error: 'Unauthorized' })
    const handler = vi.fn()
    setOnAuthExpired(handler)

    await expect(fetchAgentProviders('demo')).rejects.toThrow()
    expect(handler).toHaveBeenCalledOnce()
  })

  test('resetAeroTranscript triggers auth expiry on 401', async () => {
    mockFetch(401, { error: 'Unauthorized' })
    const handler = vi.fn()
    setOnAuthExpired(handler)

    await expect(resetAeroTranscript('demo')).rejects.toThrow()
    expect(handler).toHaveBeenCalledOnce()
  })

  test('promptAero triggers auth expiry on 401 before the stream opens', async () => {
    mockFetch(401, { error: 'Unauthorized' })
    const handler = vi.fn()
    setOnAuthExpired(handler)

    await expect(
      promptAero({ project: 'demo', prompt: 'hi', onEvent: () => {} }),
    ).rejects.toThrow()
    expect(handler).toHaveBeenCalledOnce()
  })
})
