import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { indexNowKeyPreview } from '@canonry/canonry-contracts'
import { checkIndexNowKeyFile, submitIndexNow } from '../src/indexnow-client.js'
import { INDEXNOW_ENDPOINT, INDEXNOW_KEY_FILE_MAX_BYTES } from '../src/constants.js'
import { IndexNowApiError, type IndexNowFetch } from '../src/types.js'

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')
const KEY = '7c1f0e9b2d4a4c6e8f1a3b5d7e9f0a2c'
const HOST = 'www.site.test'
const URLS = [`https://${HOST}/`, `https://${HOST}/rooms`]

interface Capture { status: number; contentType: string | null; retryAfter: string | null; body: string }

function captured(name: string): Capture {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.json`), 'utf8')) as Capture
}

/** IndexNow's captured answer, as fetch would hand it over. */
function answer(name: string): Response {
  const capture = captured(name)
  const headers = new Headers()
  if (capture.contentType) headers.set('content-type', capture.contentType)
  if (capture.retryAfter) headers.set('retry-after', capture.retryAfter)
  return new Response(capture.body === '' ? null : capture.body, { status: capture.status, headers })
}

function providerMessage(name: string): string {
  return (JSON.parse(captured(name).body) as { message: string }).message
}

/** Settles `promise` while running every backoff timer, so retries do not wait in real time. */
async function settleWithTimers<T>(promise: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: unknown }> {
  const settled = promise.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  await vi.runAllTimersAsync()
  return settled
}

/** Everything the client writes to its logs while `run` runs. */
async function logsDuring(run: () => Promise<unknown>): Promise<string> {
  const lines: string[] = []
  const capture = (chunk: string | Uint8Array) => {
    lines.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
    return true
  }
  const out = vi.spyOn(process.stdout, 'write').mockImplementation(capture)
  const err = vi.spyOn(process.stderr, 'write').mockImplementation(capture)
  try {
    await run()
  } finally {
    out.mockRestore()
    err.mockRestore()
  }
  return lines.join('')
}

describe('submitIndexNow', () => {
  const originalFetch = globalThis.fetch
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers()
    fetchMock = vi.fn()
    globalThis.fetch = fetchMock as unknown as typeof fetch
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
    vi.useRealTimers()
  })

  it('posts one JSON request for the host and resolves with IndexNow\'s 202', async () => {
    fetchMock.mockResolvedValueOnce(answer('received-202'))
    const keyLocation = `https://${HOST}/keys/indexnow.txt`

    const result = await submitIndexNow({ host: HOST, key: KEY, keyLocation, urlList: URLS })

    expect(result).toEqual({ status: 202, retryCount: 0 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe(INDEXNOW_ENDPOINT)
    expect(init.method).toBe('POST')
    expect(new Headers(init.headers).get('content-type')).toBe('application/json; charset=utf-8')
    expect(JSON.parse(init.body as string)).toEqual({ host: HOST, key: KEY, keyLocation, urlList: URLS })
  })

  it('keeps a refusal and Retry-After when the response stream fails', async () => {
    fetchMock.mockImplementation(() => new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(captured('url-not-on-host-422').body.slice(0, 36)))
        controller.error(new Error('stream reset'))
      },
    }), { status: 422, headers: { 'retry-after': '30' } }))
    const outcome = await settleWithTimers(submitIndexNow({ host: HOST, key: KEY, urlList: URLS }))
    expect(outcome).toMatchObject({ ok: false, error: { status: 422, providerMessage: null, retryAfter: '30', retryCount: 0 } })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('leaves keyLocation out when the key file sits at the root', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 200 }))

    await expect(submitIndexNow({ host: HOST, key: KEY, keyLocation: null, urlList: URLS })).resolves.toEqual({ status: 200, retryCount: 0 })

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(JSON.parse(init.body as string)).toEqual({ host: HOST, key: KEY, urlList: URLS })
  })

  it.each([
    ['malformed-body-400', 400],
    ['missing-url-list-400', 400],
    ['url-not-on-host-422', 422],
    ['invalid-key-422', 422],
    ['key-location-off-host-422', 422],
  ])('fails at once on %s with IndexNow\'s own message', async (fixture, status) => {
    fetchMock.mockResolvedValue(answer(fixture))

    const outcome = await settleWithTimers(submitIndexNow({ host: HOST, key: KEY, urlList: URLS }))

    expect(outcome.ok).toBe(false)
    const error = (outcome as { error: unknown }).error
    expect(error).toBeInstanceOf(IndexNowApiError)
    expect(error).toMatchObject({ status, errorCode: 'InvalidRequestParameters', providerMessage: providerMessage(fixture), retryCount: 0 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('retries a 429 twice, then fails with the retry count', async () => {
    fetchMock.mockImplementation(async () => answer('too-many-requests-429'))

    const outcome = await settleWithTimers(submitIndexNow({ host: HOST, key: KEY, urlList: URLS }))

    expect(outcome.ok).toBe(false)
    expect((outcome as { error: unknown }).error).toMatchObject({
      status: 429,
      errorCode: 'TooManyRequests',
      providerMessage: providerMessage('too-many-requests-429'),
      retryCount: 2,
    })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('recovers when IndexNow answers after a server error', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('<html>Service Unavailable</html>', { status: 503, headers: { 'content-type': 'text/html' } }))
      .mockResolvedValueOnce(new Response(null, { status: 200 }))

    const outcome = await settleWithTimers(submitIndexNow({ host: HOST, key: KEY, urlList: URLS }))

    expect(outcome).toEqual({ ok: true, value: { status: 200, retryCount: 1 } })
  })

  it('retries a lost answer, then fails with a plain error naming the endpoint', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'))

    const outcome = await settleWithTimers(submitIndexNow({ host: HOST, key: KEY, urlList: URLS }))

    expect(outcome.ok).toBe(false)
    const error = (outcome as { error: unknown }).error
    expect(error).not.toBeInstanceOf(IndexNowApiError)
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('fetch failed')
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('logs the host and counts, never the key or a URL', async () => {
    fetchMock
      .mockResolvedValueOnce(answer('too-many-requests-429'))
      .mockResolvedValueOnce(answer('url-not-on-host-422'))
      .mockResolvedValueOnce(answer('received-202'))

    const logs = await logsDuring(async () => {
      await settleWithTimers(submitIndexNow({ host: HOST, key: KEY, urlList: URLS }))
      await submitIndexNow({ host: HOST, key: KEY, urlList: URLS })
    })

    expect(logs).toContain(HOST)
    expect(logs).toContain('"action":"submit.retry"')
    expect(logs).toContain('"action":"submit.failed"')
    expect(logs).toContain('"action":"submit.ok"')
    expect(logs).not.toContain(KEY)
    for (const url of URLS) expect(logs).not.toContain(url)
  })

  it.each([
    ['no URL', []],
    ['more than 10,000 URLs', Array.from({ length: 10_001 }, (_, i) => `https://${HOST}/p${i}`)],
  ])('refuses %s without calling IndexNow', async (_label, urlList) => {
    await expect(submitIndexNow({ host: HOST, key: KEY, urlList })).rejects.toThrow(/IndexNow request/)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('checkIndexNowKeyFile', () => {
  const KEY_FILE = `https://${HOST}/${KEY}.txt`

  afterEach(() => {
    vi.useRealTimers()
  })

  function serving(...responses: Array<() => Response>): ReturnType<typeof vi.fn> & IndexNowFetch {
    const fetchImpl = vi.fn<IndexNowFetch>()
    for (const response of responses) fetchImpl.mockImplementationOnce(async () => response())
    return fetchImpl as ReturnType<typeof vi.fn> & IndexNowFetch
  }

  it.each([
    ['the key alone', KEY],
    ['a byte-order mark and a trailing newline', `﻿${KEY}\n`],
    ['surrounding spaces and CRLF', `  ${KEY} \r\n`],
  ])('accepts HTTP 200 with %s', async (_label, body) => {
    const fetchImpl = serving(() => new Response(body, { status: 200, headers: { 'content-type': 'text/plain' } }))

    await expect(checkIndexNowKeyFile(KEY_FILE, KEY, { fetchImpl })).resolves.toEqual({ ok: true, httpStatus: 200, problem: null, detail: null })
    expect(fetchImpl).toHaveBeenCalledWith(KEY_FILE, expect.objectContaining({ method: 'GET' }))
  })

  it.each([
    ['404', () => new Response('Not found', { status: 404 }), 404, 'not-found'],
    ['410', () => new Response(null, { status: 410 }), 410, 'not-found'],
    ['403', () => new Response('Forbidden', { status: 403 }), 403, 'http-error'],
    ['an empty 200', () => new Response('', { status: 200 }), 200, 'empty'],
    ['another key', () => new Response('0000aaaa1111bbbb', { status: 200 }), 200, 'different-content'],
    ['the key with more text', () => new Response(`${KEY}\nanother line`, { status: 200 }), 200, 'different-content'],
    ['an HTML page that starts with the key', () => new Response(`${KEY}${'x'.repeat(INDEXNOW_KEY_FILE_MAX_BYTES)}`, { status: 200 }), 200, 'different-content'],
  ] as const)('reports %s as %s', async (_label, response, httpStatus, problem) => {
    const result = await checkIndexNowKeyFile(KEY_FILE, KEY, { fetchImpl: serving(response) })

    expect(result).toMatchObject({ ok: false, httpStatus, problem })
    expect(result.detail).toEqual(expect.any(String))
  })

  it('asks again after a server error, then reports the status', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn<IndexNowFetch>(async () => new Response('busy', { status: 503 }))

    const outcome = await settleWithTimers(checkIndexNowKeyFile(KEY_FILE, KEY, { fetchImpl }))

    expect(outcome).toEqual({ ok: true, value: { ok: false, httpStatus: 503, problem: 'http-error', detail: 'The key file answered HTTP 503.' } })
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('reports an unreachable site with the key masked in the reason', async () => {
    vi.useFakeTimers()
    const fetchImpl = vi.fn<IndexNowFetch>(async (url) => {
      throw new TypeError(`Failed to fetch ${url}`)
    })

    const outcome = await settleWithTimers(checkIndexNowKeyFile(KEY_FILE, KEY, { fetchImpl }))

    expect(outcome.ok).toBe(true)
    const result = (outcome as { value: Awaited<ReturnType<typeof checkIndexNowKeyFile>> }).value
    expect(result).toMatchObject({ ok: false, httpStatus: null, problem: 'unreachable' })
    expect(result.detail).toContain(`https://${HOST}/${indexNowKeyPreview(KEY)}.txt`)
    expect(result.detail).not.toContain(KEY)
  })

  it('reports an answer that breaks off mid-body as unreachable instead of throwing', async () => {
    const brokenBody = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(KEY.slice(0, 8)))
        controller.error(new TypeError(`terminated while reading ${KEY_FILE}`))
      },
    })
    const fetchImpl = serving(() => new Response(brokenBody, { status: 200, headers: { 'content-type': 'text/plain' } }))

    const result = await checkIndexNowKeyFile(KEY_FILE, KEY, { fetchImpl })

    expect(result).toMatchObject({ ok: false, httpStatus: 200, problem: 'unreachable' })
    expect(result.detail).toContain('broke off')
    expect(result.detail).not.toContain(KEY)
  })
})
