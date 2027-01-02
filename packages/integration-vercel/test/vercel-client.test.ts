import fc from 'fast-check'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { VercelLogsApiError, listVercelTrafficEvents, normalizeVercelLogRow } from '../src/index.js'
import type { VercelRequestLogRow } from '../src/index.js'

// A serverless row where the top-level `statusCode` is 0 (Vercel populates it
// lazily) — `status` must fall back to the last `events[].httpStatus`.
const statusZeroRow: VercelRequestLogRow = {
  requestId: 'xkhwp-1778784321070-22c8d2d3a690',
  timestamp: '2026-05-14T18:45:21.070Z',
  deploymentId: 'dpl_GN4o8XFnt6ZnfziroiCyCVpRir1E',
  environment: 'production',
  domain: 'project-5umza.vercel.app',
  requestMethod: 'GET',
  requestPath: '/api/no-log',
  statusCode: 0,
  branch: '',
  cache: '',
  clientUserAgent: 'ChatGPT-User/1.0',
  requestSearchParams: { probe: 'nomw-chatgpt-1778784320' },
  requestDurationMs: 0,
  clientRegion: 'iad1',
  requestReferer: 'https://chatgpt.com/',
  proxyEvents: [],
  functionEvents: [{ source: 'serverless', httpStatus: 200, region: 'iad1' }],
  events: [{ source: 'serverless', httpStatus: 200, region: 'iad1' }],
}

// A static 404 with a valid top-level `statusCode`, an empty referer, and no
// query params — empties must coerce to null.
const favicon404Row: VercelRequestLogRow = {
  requestId: '4ctc5-1778784026388-10219bcf8bec',
  timestamp: '2026-05-14T18:40:26.388Z',
  deploymentId: 'dpl_2Qik6u3MzrzHePJAWPDMk5pZCwic',
  environment: 'production',
  domain: 'project-5umza.vercel.app',
  requestMethod: 'GET',
  requestPath: '/favicon.png',
  statusCode: 404,
  clientUserAgent: 'vercel-favicon/1.0',
  requestSearchParams: {},
  requestDurationMs: 148,
  clientRegion: 'sfo1',
  requestReferer: '',
  events: [
    { source: 'edge-middleware', httpStatus: 200 },
    { source: 'static', httpStatus: 404 },
  ],
}

describe('normalizeVercelLogRow', () => {
  it('maps a Vercel request-logs row into Canonry request evidence', () => {
    expect(normalizeVercelLogRow({
      ...statusZeroRow,
      events: [{ httpStatus: 200 }, { httpStatus: 404 }, { httpStatus: 0 }],
    })).toEqual({
      sourceType: 'vercel',
      evidenceKind: 'raw-request',
      confidence: 'observed',
      eventId: 'vercel:2026-05-14T18:45:21.070Z:xkhwp-1778784321070-22c8d2d3a690',
      observedAt: '2026-05-14T18:45:21.070Z',
      method: 'GET',
      requestUrl: 'https://project-5umza.vercel.app/api/no-log?probe=nomw-chatgpt-1778784320',
      host: 'project-5umza.vercel.app',
      path: '/api/no-log',
      queryString: 'probe=nomw-chatgpt-1778784320',
      status: 404,
      userAgent: 'ChatGPT-User/1.0',
      remoteIp: null,
      referer: 'https://chatgpt.com/',
      latencyMs: 0,
      requestSizeBytes: null,
      responseSizeBytes: null,
      providerResource: {
        type: 'vercel_deployment',
        labels: {
          deploymentId: 'dpl_GN4o8XFnt6ZnfziroiCyCVpRir1E',
          environment: 'production',
          region: 'iad1',
        },
      },
      providerLabels: {},
    })
  })

  it('prefers the top-level status, then the final populated timeline event, then null', () => {
    const status = fc.integer({ min: 100, max: 599 })
    const missing = fc.integer({ min: 0, max: 99 })
    fc.assert(fc.property(fc.array(status, { maxLength: 5 }), fc.array(missing, { maxLength: 4 }), fc.option(status), (timeline, noise, top) => {
      const events = [...timeline, ...noise].map(httpStatus => ({ httpStatus }))
      const row = normalizeVercelLogRow({ ...favicon404Row, statusCode: top ?? 0, events })
      expect(row).toMatchObject({
        status: top ?? timeline.at(-1) ?? null,
        referer: null, queryString: null, requestUrl: 'https://project-5umza.vercel.app/favicon.png',
      })
    }), {
      seed: 1601, numRuns: 16,
      examples: [[[200, 404], [], 201], [[200, 404], [0], null], [[], [0], null], [[100], [99], null]],
    })
  })

  it('drops rows missing the request path, timestamp, or request id', () => {
    expect(normalizeVercelLogRow({ ...statusZeroRow, requestPath: '' })).toBeNull()
    expect(normalizeVercelLogRow({ ...statusZeroRow, timestamp: undefined })).toBeNull()
    expect(normalizeVercelLogRow({ ...statusZeroRow, requestId: undefined })).toBeNull()
  })
})

describe('listVercelTrafficEvents', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, 'fetch')
  })
  afterEach(() => {
    fetchSpy.mockRestore()
  })

  it('calls the request-logs endpoint with bearer auth + query params and paginates', async () => {
    fetchSpy.mockImplementation(async (input: string | URL | Request) => {
      const url = new URL(String(input))
      const page = url.searchParams.get('page')
      return new Response(
        JSON.stringify({
          rows: page === '0' ? [statusZeroRow] : [favicon404Row],
          hasMoreRows: page === '0',
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    })

    const result = await listVercelTrafficEvents({
      token: 'vcp_test',
      projectId: 'prj_abc',
      teamId: 'team_xyz',
      startDate: '2026-05-14T18:00:00.000Z',
      endDate: '2026-05-14T19:00:00.000Z',
      maxPages: 3,
    })

    expect(fetchSpy).toHaveBeenCalledTimes(2)
    const firstUrl = new URL(String(fetchSpy.mock.calls[0]![0]))
    expect(firstUrl.origin + firstUrl.pathname).toBe('https://vercel.com/api/logs/request-logs')
    expect(firstUrl.searchParams.get('projectId')).toBe('prj_abc')
    expect(firstUrl.searchParams.get('teamId')).toBe('team_xyz')
    expect(firstUrl.searchParams.get('ownerId')).toBe('team_xyz')
    expect(firstUrl.searchParams.get('environment')).toBe('production')
    expect(firstUrl.searchParams.get('page')).toBe('0')
    expect(firstUrl.searchParams.get('startDate')).toBe(String(Date.parse('2026-05-14T18:00:00.000Z')))
    expect(firstUrl.searchParams.get('endDate')).toBe(String(Date.parse('2026-05-14T19:00:00.000Z')))
    expect(fetchSpy.mock.calls[0]![1]).toMatchObject({
      method: 'GET',
      headers: { Authorization: 'Bearer vcp_test' },
    })
    expect(new URL(String(fetchSpy.mock.calls[1]![0])).searchParams.get('page')).toBe('1')
    expect(result.events.map((event) => event.path)).toEqual(['/api/no-log', '/favicon.png'])
    expect(result.rawEntryCount).toBe(2)
    expect(result.skippedEntryCount).toBe(0)
    expect(result.hasMore).toBe(false)
  })

  it('stops paginating at maxPages even when more rows remain', async () => {
    fetchSpy.mockImplementation(async () => new Response(
      JSON.stringify({ rows: [statusZeroRow], hasMoreRows: true }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ))

    const result = await listVercelTrafficEvents({
      token: 'vcp_test',
      projectId: 'prj_abc',
      teamId: 'team_xyz',
      startDate: 0,
      endDate: 1,
      maxPages: 2,
    })

    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(result.hasMore).toBe(true)
  })

  it('counts rows that fail to normalize as skipped', async () => {
    fetchSpy.mockImplementation(async () => new Response(
      JSON.stringify({
        rows: [statusZeroRow, { requestId: 'x', timestamp: '2026-01-01T00:00:00.000Z' }],
        hasMoreRows: false,
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    ))

    const result = await listVercelTrafficEvents({
      token: 'vcp_test',
      projectId: 'prj_abc',
      teamId: 'team_xyz',
      startDate: 0,
      endDate: 1,
    })

    expect(result.rawEntryCount).toBe(2)
    expect(result.skippedEntryCount).toBe(1)
    expect(result.events).toHaveLength(1)
  })

  /**
   * Retry-on-transient is the difference between a 73-minute backfill that
   * recovers from one Vercel 502 mid-flight and one that throws all its work
   * away at the replace-mode rollback. The cases below pin the contract so a
   * future refactor can't silently remove that resilience.
   */
  describe('transient-failure retry', () => {
    const successPayload = () => new Response(
      JSON.stringify({ rows: [statusZeroRow], hasMoreRows: false }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    )

    function makeFetch(responses: Array<Response | Error>): () => Promise<Response> {
      let i = 0
      return async () => {
        const next = responses[i++]
        if (!next) throw new Error('test fetch ran out of scripted responses')
        if (next instanceof Error) throw next
        return next
      }
    }

    it('retries on HTTP 502 and returns the eventual success', async () => {
      fetchSpy.mockImplementation(makeFetch([
        new Response('upstream broken', { status: 502 }),
        new Response('upstream broken', { status: 502 }),
        successPayload(),
      ]))

      const result = await listVercelTrafficEvents({
        token: 'vcp_test',
        projectId: 'prj_abc',
        teamId: 'team_xyz',
        startDate: 0,
        endDate: 1,
        initialRetryDelayMs: 0,
      })
      expect(fetchSpy).toHaveBeenCalledTimes(3)
      expect(result.events).toHaveLength(1)
    })

    it('retries on HTTP 503 and 429 too', async () => {
      fetchSpy.mockImplementation(makeFetch([
        new Response('service unavailable', { status: 503 }),
        new Response('too many requests', { status: 429 }),
        successPayload(),
      ]))

      const result = await listVercelTrafficEvents({
        token: 'vcp_test',
        projectId: 'prj_abc',
        teamId: 'team_xyz',
        startDate: 0,
        endDate: 1,
        initialRetryDelayMs: 0,
      })
      expect(fetchSpy).toHaveBeenCalledTimes(3)
      expect(result.events).toHaveLength(1)
    })

    it('honors Retry-After when shorter than the computed backoff', async () => {
      fetchSpy.mockImplementation(makeFetch([
        new Response('rate limited', {
          status: 429,
          headers: { 'Retry-After': '0' },
        }),
        successPayload(),
      ]))

      // No need to mock timing; Retry-After=0 short-circuits any sleep.
      await listVercelTrafficEvents({
        token: 'vcp_test',
        projectId: 'prj_abc',
        teamId: 'team_xyz',
        startDate: 0,
        endDate: 1,
        // Set a huge initialRetryDelayMs to prove Retry-After overrides it —
        // if the override were broken this test would hang for ~60s.
        initialRetryDelayMs: 60_000,
      })
      expect(fetchSpy).toHaveBeenCalledTimes(2)
    })

    it('retries on a network error from fetch itself', async () => {
      fetchSpy.mockImplementation(makeFetch([
        new TypeError('fetch failed'),
        successPayload(),
      ]))

      const result = await listVercelTrafficEvents({
        token: 'vcp_test',
        projectId: 'prj_abc',
        teamId: 'team_xyz',
        startDate: 0,
        endDate: 1,
        initialRetryDelayMs: 0,
      })
      expect(fetchSpy).toHaveBeenCalledTimes(2)
      expect(result.events).toHaveLength(1)
    })

    it('does NOT retry on 4xx auth/permission errors', async () => {
      fetchSpy.mockImplementation(async () => new Response('forbidden', { status: 403 }))

      const error = await listVercelTrafficEvents({
        token: 'vcp_bad',
        projectId: 'prj_abc',
        teamId: 'team_xyz',
        startDate: 0,
        endDate: 1,
        initialRetryDelayMs: 0,
      }).catch((err: unknown) => err)
      expect(error).toBeInstanceOf(VercelLogsApiError)
      expect((error as VercelLogsApiError).status).toBe(403)
      expect((error as VercelLogsApiError).body).toBe('forbidden')
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    })

    it('does NOT retry on a retention 400 (ExceedsBillingLimitError)', async () => {
      // The drain.ts retention probe relies on this — a retried retention 400
      // would multiply probe cost by 4x and slow the backfill noticeably.
      fetchSpy.mockImplementation(async () => new Response(
        '{"error":{"name":"ExceedsBillingLimitError","message":"out of retention"}}',
        { status: 400 },
      ))

      const error = await listVercelTrafficEvents({
        token: 'vcp_test',
        projectId: 'prj_abc',
        teamId: 'team_xyz',
        startDate: 0,
        endDate: 1,
        initialRetryDelayMs: 0,
      }).catch((err: unknown) => err)
      expect(error).toBeInstanceOf(VercelLogsApiError)
      expect((error as VercelLogsApiError).status).toBe(400)
      expect((error as VercelLogsApiError).body).toBe('{"error":{"name":"ExceedsBillingLimitError","message":"out of retention"}}')
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    })

    it('gives up after maxRetries+1 attempts and rethrows the last error', async () => {
      fetchSpy.mockImplementation(async () => new Response('upstream broken', { status: 502 }))

      const error = await listVercelTrafficEvents({
        token: 'vcp_test',
        projectId: 'prj_abc',
        teamId: 'team_xyz',
        startDate: 0,
        endDate: 1,
        maxRetries: 2,
        initialRetryDelayMs: 0,
      }).catch((err: unknown) => err)
      expect(error).toBeInstanceOf(VercelLogsApiError)
      expect((error as VercelLogsApiError).status).toBe(502)
      // maxRetries=2 means 1 initial + 2 retries = 3 attempts total.
      expect(fetchSpy).toHaveBeenCalledTimes(3)
    })

    /**
     * fetch rejects a header value holding a line break, and its error quotes
     * the whole header. A two-line token (a file appended to with `>>`) took
     * both tokens into the CLI output that way.
     */
    it('refuses a token holding a line break or space before any request, without repeating it', async () => {
      for (const token of ['vcp_one_secret_line\nvcp_two_secret_line', 'vcp_one_secret_line vcp_two_secret_line']) {
        const error = await listVercelTrafficEvents({
          token, projectId: 'prj_abc', teamId: 'team_xyz', startDate: 0, endDate: 1, initialRetryDelayMs: 0,
        }).catch((err: unknown) => err)
        expect(error).toBeInstanceOf(VercelLogsApiError)
        expect((error as VercelLogsApiError).status).toBe(400)
        expect((error as VercelLogsApiError).message).toBe('The Vercel token must be a single line with no spaces. Reconnect the source with the token alone.')
        expect(JSON.stringify(error)).not.toContain('secret_line')
      }
      expect(fetchSpy).not.toHaveBeenCalled()
    })

    it('never lets a transport error quote the request, and keeps it retryable', async () => {
      const leaky = new TypeError('Headers.append: "Bearer vcp_test" is an invalid header value.')
      fetchSpy.mockImplementation(async () => { throw leaky })
      const error = await listVercelTrafficEvents({
        token: 'vcp_test', projectId: 'prj_abc', teamId: 'team_xyz', startDate: 0, endDate: 1, maxRetries: 1, initialRetryDelayMs: 0,
      }).catch((err: unknown) => err)
      expect(error).toBeInstanceOf(VercelLogsApiError)
      expect((error as VercelLogsApiError).status).toBe(503)
      expect((error as VercelLogsApiError).message).toBe('Vercel request-logs request failed')
      expect(JSON.stringify(error)).not.toContain('vcp_test')
      expect(fetchSpy).toHaveBeenCalledTimes(2)
    })

    it('keeps the network error code, and names a timeout', async () => {
      fetchSpy.mockImplementation(async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('getaddrinfo ENOTFOUND vercel.com'), { code: 'ENOTFOUND' }) }) })
      const network = await listVercelTrafficEvents({
        token: 'vcp_test', projectId: 'prj_abc', teamId: 'team_xyz', startDate: 0, endDate: 1, maxRetries: 0,
      }).catch((err: unknown) => err)
      expect((network as VercelLogsApiError).message).toBe('Vercel request-logs request failed (ENOTFOUND)')

      fetchSpy.mockImplementation(async () => { throw new DOMException('The operation was aborted due to timeout', 'TimeoutError') })
      const timeout = await listVercelTrafficEvents({
        token: 'vcp_test', projectId: 'prj_abc', teamId: 'team_xyz', startDate: 0, endDate: 1, maxRetries: 0,
      }).catch((err: unknown) => err)
      expect(timeout).toMatchObject({ status: 504, message: 'Vercel request-logs request timed out' })
    })

    it('disables retry entirely when maxRetries=0', async () => {
      fetchSpy.mockImplementation(async () => new Response('upstream broken', { status: 502 }))

      const error = await listVercelTrafficEvents({
        token: 'vcp_test',
        projectId: 'prj_abc',
        teamId: 'team_xyz',
        startDate: 0,
        endDate: 1,
        maxRetries: 0,
        initialRetryDelayMs: 0,
      }).catch((err: unknown) => err)
      expect(error).toBeInstanceOf(VercelLogsApiError)
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    })
  })
})
