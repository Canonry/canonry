import fs from 'node:fs'
import { describe, expect, it, type MockInstance, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { fetchAiReferrals, fetchTrafficByLandingPage, getAccessToken, verifyConnectionWithToken, listProperties, fetchKeyEventNames, fetchAggregateSummary, fetchWindowSummary, _resetGa4ConcurrencyStateForTests } from '../src/ga4-client.js'
import { enablePage, GA4_ADMIN_API, GA4_DATA_API, GA4_NO_ACCESS, googleApiOff } from '../../contracts/test/fixtures/google-refusals.js'
import { GA4_MAX_CONCURRENT_REQUESTS, GA4_MAX_RETRIES, GA4_MAX_TIMEOUT_RETRIES, GA4_REPORT_TIMEOUT_MS, GA4_REQUEST_TIMEOUT_MS } from '../src/constants.js'
import crypto from 'node:crypto'

describe('fetchTrafficByLandingPage', () => {
  let fetchSpy: MockInstance<typeof fetch>

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, 'fetch')
  })

  afterEach(() => {
    fetchSpy.mockRestore()
  })

  function mockFetchResponse(body: object, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  it('paginates through all rows when rowCount exceeds page size', async () => {
    // Simulate a full page of 10,000 rows followed by a partial second page.
    // The GA4 API returns up to `limit` rows per call; if rows.length === limit
    // and offset < rowCount, the client must fetch the next page.
    const PAGE_SIZE = 10000
    const totalRows = PAGE_SIZE + 2

    function makeRow(i: number) {
      return {
        dimensionValues: [{ value: '20260320' }, { value: `/page-${i}` }],
        metricValues: [{ value: String(i) }, { value: String(i) }, { value: String(i) }],
      }
    }

    const page1Rows = Array.from({ length: PAGE_SIZE }, (_, i) => makeRow(i))
    const page2Rows = [makeRow(PAGE_SIZE), makeRow(PAGE_SIZE + 1)]

    const mainRequestBodies: Array<{ offset?: number }> = []

    fetchSpy.mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
      if (url.includes('runReport')) {
        const body = JSON.parse(init?.body as string ?? '{}')
        // Organic-pass requests have a dimensionFilter — return empty rows
        if (body.dimensionFilter) return mockFetchResponse({ rows: [], rowCount: 0 })
        mainRequestBodies.push({ offset: body.offset })
        const isPage1 = (body.offset ?? 0) === 0
        return mockFetchResponse({
          rows: isPage1 ? page1Rows : page2Rows,
          rowCount: totalRows,
        })
      }
      return mockFetchResponse({ error: 'unexpected' }, 500)
    })

    const rows = await fetchTrafficByLandingPage('fake-token', '123456', 1)

    // All rows from both pages should be collected
    expect(rows).toHaveLength(totalRows)
    // Two main API calls: offset=0, then offset=10000 (organic pass is separate)
    expect(mainRequestBodies).toHaveLength(2)
    expect(mainRequestBodies[0]!.offset).toBe(0)
    expect(mainRequestBodies[1]!.offset).toBe(PAGE_SIZE)
    // Dates should be converted from YYYYMMDD to YYYY-MM-DD
    expect(rows[0]!.date).toBe('2026-03-20')
  })

  it('reads one short page and keeps zero sessions for both empty channels', async () => {
    const response = {
      rows: [
        { dimensionValues: [{ value: '20260320' }, { value: '/only-page' }], metricValues: [{ value: '100' }, { value: '50' }] },
      ],
      rowCount: 1,
    }

    const passes: string[] = []
    fetchSpy.mockImplementation(async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { dimensionFilter?: { filter: { stringFilter: { value: string } } } }
      const channel = body.dimensionFilter?.filter.stringFilter.value
      passes.push(channel ?? 'all')
      return mockFetchResponse(channel ? { rows: [], rowCount: 0 } : response)
    })

    const rows = await fetchTrafficByLandingPage('fake-token', '123456', 1)
    expect(rows).toEqual([{
      landingPage: '/only-page', date: '2026-03-20', sessions: 100, users: 50, organicSessions: 0, directSessions: 0,
    }])
    expect(passes.sort()).toEqual(['Direct', 'Organic Search', 'all'])
  })

  it('populates directSessions per page from a Direct-channel pass', async () => {
    // Main pass: two pages with sessions; organic pass returns one page;
    // direct pass returns a different page with a session count.
    const mainResponse = {
      rows: [
        { dimensionValues: [{ value: '20260320' }, { value: '/' }], metricValues: [{ value: '100' }, { value: '60' }] },
        { dimensionValues: [{ value: '20260320' }, { value: '/about' }], metricValues: [{ value: '20' }, { value: '15' }] },
      ],
      rowCount: 2,
    }
    const organicResponse = {
      rows: [
        { dimensionValues: [{ value: '20260320' }, { value: '/' }], metricValues: [{ value: '12' }] },
      ],
      rowCount: 1,
    }
    const directResponse = {
      rows: [
        { dimensionValues: [{ value: '20260320' }, { value: '/' }], metricValues: [{ value: '70' }] },
        { dimensionValues: [{ value: '20260320' }, { value: '/about' }], metricValues: [{ value: '5' }] },
      ],
      rowCount: 2,
    }

    fetchSpy.mockImplementation(async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(init?.body as string ?? '{}')
      const filterValue = body?.dimensionFilter?.filter?.stringFilter?.value
      if (filterValue === 'Organic Search') return mockFetchResponse(organicResponse)
      if (filterValue === 'Direct') return mockFetchResponse(directResponse)
      return mockFetchResponse(mainResponse)
    })

    const rows = await fetchTrafficByLandingPage('fake-token', '123456', 1)
    const byPage = new Map(rows.map((r) => [r.landingPage, r]))

    expect(byPage.get('/')?.sessions).toBe(100)
    expect(byPage.get('/')?.organicSessions).toBe(12)
    expect(byPage.get('/')?.directSessions).toBe(70)
    expect(byPage.get('/about')?.sessions).toBe(20)
    expect(byPage.get('/about')?.organicSessions).toBe(0)
    expect(byPage.get('/about')?.directSessions).toBe(5)
  })
})

describe('fetchAiReferrals', () => {
  let fetchSpy: MockInstance<typeof fetch>

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, 'fetch')
  })

  afterEach(() => {
    fetchSpy.mockRestore()
  })

  function mockFetchResponse(body: object, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  it('uses explicit AI source filters and excludes generic bing traffic', async () => {
    const requestBodies: Array<Record<string, unknown>> = []

    fetchSpy.mockImplementation(async (_input: string | URL | Request, init?: RequestInit) => {
      requestBodies.push(JSON.parse(init?.body as string ?? '{}') as Record<string, unknown>)
      return mockFetchResponse({
        rows: [
          {
            dimensionValues: [{ value: '20260320' }, { value: 'chatgpt.com' }, { value: 'referral' }, { value: 'Referral' }, { value: '/pricing?utm_source=chatgpt.com' }],
            metricValues: [{ value: '12' }, { value: '10' }],
          },
        ],
        rowCount: 1,
      })
    })

    const rows = await fetchAiReferrals('fake-token', '123456', 7)

    // Returns one row per dimension (session, first_user, manual_utm) since
    // the mock returns the same data for all three queries
    expect(rows).toEqual([
      { date: '2026-03-20', source: 'chatgpt.com', medium: 'referral', trafficClass: 'organic', channelGroup: 'Referral', landingPage: '/pricing?utm_source=chatgpt.com', sessions: 12, users: 10, sourceDimension: 'session' },
      { date: '2026-03-20', source: 'chatgpt.com', medium: 'referral', trafficClass: 'organic', channelGroup: 'Referral', landingPage: '/pricing?utm_source=chatgpt.com', sessions: 12, users: 10, sourceDimension: 'first_user' },
      { date: '2026-03-20', source: 'chatgpt.com', medium: 'referral', trafficClass: 'organic', channelGroup: 'Referral', landingPage: '/pricing?utm_source=chatgpt.com', sessions: 12, users: 10, sourceDimension: 'manual_utm' },
    ])

    // Verify all three dimension pairs were queried
    expect(requestBodies.length).toBe(3)

    // Check filter patterns in the first request (sessionSource)
    const expressions = ((requestBodies[0]!.dimensionFilter as { orGroup?: { expressions?: Array<{ filter: { stringFilter: { value: string } } }> } })
      .orGroup?.expressions ?? [])
      .map((expression) => expression.filter.stringFilter.value)

    expect(expressions).toContain('copilot')
    expect(expressions).toContain('phind')
    expect(expressions).toContain('meta.ai')
    expect(expressions).not.toContain('bing')

    // Verify each query targets the correct source dimension
    const dims = requestBodies.map((b) => {
      const filter = b.dimensionFilter as { orGroup?: { expressions?: Array<{ filter: { fieldName: string } }> } }
      return filter.orGroup?.expressions?.[0]?.filter.fieldName
    })
    expect(dims).toEqual(['sessionSource', 'firstUserSource', 'sessionManualSource'])

    const mediumDims = requestBodies.map((b) => {
      const dimensions = b.dimensions as Array<{ name: string }>
      return dimensions[2]?.name
    })
    expect(mediumDims).toEqual(['sessionMedium', 'firstUserMedium', 'sessionManualMedium'])

    const channelGroupDims = requestBodies.map((b) => {
      const dimensions = b.dimensions as Array<{ name: string }>
      return dimensions[3]?.name
    })
    expect(channelGroupDims).toEqual(['sessionDefaultChannelGrouping', 'sessionDefaultChannelGrouping', 'sessionDefaultChannelGrouping'])

    const landingDims = requestBodies.map((b) => {
      const dimensions = b.dimensions as Array<{ name: string }>
      return dimensions[4]?.name
    })
    expect(landingDims).toEqual(['landingPagePlusQueryString', 'landingPagePlusQueryString', 'landingPagePlusQueryString'])
  })

  it('marks UTM-tagged ChatGPT ad traffic as paid', async () => {
    fetchSpy.mockImplementation(async () => mockFetchResponse({
      rows: [
        {
          dimensionValues: [{ value: '20260320' }, { value: 'chatgpt.com' }, { value: 'cpc' }, { value: 'Paid Other' }, { value: '/pricing?utm_source=chatgpt&utm_medium=cpc&utm_campaign=openai_ads' }],
          metricValues: [{ value: '42' }, { value: '30' }],
        },
      ],
      rowCount: 1,
    }))

    const rows = await fetchAiReferrals('fake-token', '123456', 7)

    expect(rows.every((row) => row.trafficClass === 'paid')).toBe(true)
    expect(rows[0]).toMatchObject({
      source: 'chatgpt.com',
      medium: 'cpc',
      channelGroup: 'Paid Other',
      trafficClass: 'paid',
      sessions: 42,
    })
  })
})

describe('getAccessToken', () => {
  let fetchSpy: MockInstance<typeof fetch>

  let privateKey: string
  let publicKey: string

  beforeAll(() => {
    const keys = crypto.generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    })
    privateKey = keys.privateKey
    publicKey = keys.publicKey
  })

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, 'fetch')
  })

  afterEach(() => {
    fetchSpy.mockRestore()
  })

  it('exchanges a signed one-hour JWT restricted to Analytics read access', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ access_token: 'sa-access-token', expires_in: 3600 }), { status: 200 }),
    )

    const token = await getAccessToken('sa@project.iam.gserviceaccount.com', privateKey)
    expect(token).toBe('sa-access-token')

    const [url, init] = fetchSpy.mock.calls[0]!
    expect(String(url)).toBe('https://oauth2.googleapis.com/token')
    const form = new URLSearchParams(String(init?.body))
    expect(form.get('grant_type')).toBe('urn:ietf:params:oauth:grant-type:jwt-bearer')
    const parts = form.get('assertion')!.split('.')
    expect(parts).toHaveLength(3)
    expect(JSON.parse(Buffer.from(parts[0]!, 'base64url').toString())).toEqual({ alg: 'RS256', typ: 'JWT' })
    const payload = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString())
    expect(payload).toMatchObject({
      iss: 'sa@project.iam.gserviceaccount.com',
      scope: 'https://www.googleapis.com/auth/analytics.readonly',
      aud: 'https://oauth2.googleapis.com/token',
      exp: payload.iat + 3600,
    })
    const verify = crypto.createVerify('RSA-SHA256')
    verify.update(`${parts[0]}.${parts[1]}`)
    expect(verify.verify(publicKey, Buffer.from(parts[2]!, 'base64url'))).toBe(true)
  })

  it('throws GA4ApiError when token exchange fails', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response('{"error":"invalid_grant"}', { status: 400 }),
    )

    await expect(() => getAccessToken('sa@project.iam.gserviceaccount.com', privateKey))
      .rejects.toMatchObject({ name: 'GA4ApiError', status: 400 })
  })
})

describe('verifyConnectionWithToken', () => {
  let fetchSpy: MockInstance<typeof fetch>

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, 'fetch')
  })

  afterEach(() => {
    fetchSpy.mockRestore()
  })

  it('includes the provider host and dialed address for transport failures', async () => {
    const cause = Object.assign(new Error('connect failed'), {
      code: 'ECONNREFUSED', syscall: 'connect', address: '203.0.113.8', port: 443,
    })
    fetchSpy.mockRejectedValueOnce(Object.assign(new TypeError('fetch failed'), { cause }))
    await expect(() => verifyConnectionWithToken('token', '123456789'))
      .rejects.toThrow(/ECONNREFUSED.*analyticsdata\.googleapis\.com.*203\.0\.113\.8:443/)
  })

  it('returns true when a minimal runReport succeeds', async () => {
    fetchSpy.mockResolvedValueOnce(
      new Response(JSON.stringify({ rows: [], rowCount: 0 }), { status: 200 }),
    )

    const result = await verifyConnectionWithToken('valid-token', '123456789')
    expect(result).toBe(true)

    const [url, init] = fetchSpy.mock.calls[0]!
    expect(String(url)).toContain('properties/123456789:runReport')
    const body = JSON.parse(String(init?.body ?? '{}')) as { limit: number }
    expect(body.limit).toBe(1)
  })

  it.each([
    { call: 'a report', api: GA4_DATA_API, lead: '', run: () => verifyConnectionWithToken('token', '123456789') },
    { call: 'a batch of reports', api: GA4_DATA_API, lead: '', run: () => fetchAggregateSummary('token', '123456789', 30) },
    { call: 'the property list', api: GA4_ADMIN_API, lead: 'Failed to list GA4 properties. ', run: () => listProperties('token') },
  ])('names the API that is off when Google refuses $call, and only then', async ({ api, lead, run }) => {
    fetchSpy.mockImplementation(async () => Response.json(googleApiOff(api), { status: 403 }))
    await expect(run()).rejects.toMatchObject({
      name: 'GA4ApiError',
      status: 403,
      message: `${lead}The ${api.apiName} is not enabled for your Google Cloud project (project 123456789). `
        + `Enable it on this page, wait a few minutes, then try again: ${enablePage(api.service)}`,
      disabledApi: { ...api, projectNumber: '123456789', enableUrl: enablePage(api.service) },
    })

    // An answer that names no API is about the one that was called.
    const unnamed = { error: { code: 403, message: 'The API is not enabled for your project.', errors: [{ reason: 'accessNotConfigured' }] } }
    fetchSpy.mockImplementation(async () => Response.json(unnamed, { status: 403 }))
    await expect(run()).rejects.toMatchObject({ disabledApi: { ...api, projectNumber: null } })

    // The account lacks access: Google sends the same status, and there is no API to enable.
    fetchSpy.mockImplementation(async () => Response.json(GA4_NO_ACCESS, { status: 403 }))
    await expect(run()).rejects.toMatchObject({
      name: 'GA4ApiError',
      status: 403,
      message: expect.stringContaining(GA4_NO_ACCESS.error.message),
      disabledApi: undefined,
    })
  })
})

describe('fetchAggregateSummary', () => {
  let fetchSpy: MockInstance<typeof fetch>

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, 'fetch')
  })

  afterEach(() => {
    fetchSpy.mockRestore()
  })

  function mockFetchResponse(body: object, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  it('returns aggregate totals from a batchRunReports call', async () => {
    fetchSpy.mockImplementation(async (_input: string | URL | Request, init?: RequestInit) => {
      const url = typeof _input === 'string' ? _input : _input instanceof URL ? _input.href : (_input as Request).url
      expect(url).toContain(':batchRunReports')
      const body = JSON.parse(String(init?.body ?? '{}')) as { requests: unknown[] }
      expect(body.requests).toHaveLength(2)
      return mockFetchResponse({
        reports: [
          {
            rows: [{ dimensionValues: [], metricValues: [{ value: '5000' }, { value: '3200' }] }],
            rowCount: 1,
          },
          {
            rows: [{ dimensionValues: [], metricValues: [{ value: '1800' }] }],
            rowCount: 1,
          },
        ],
      })
    })

    const summary = await fetchAggregateSummary('fake-token', '123456', 30)
    expect(summary.totalSessions).toBe(5000)
    expect(summary.totalUsers).toBe(3200)
    expect(summary.totalOrganicSessions).toBe(1800)
    expect(summary.periodStart).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(summary.periodEnd).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('returns zeros when no rows are returned', async () => {
    fetchSpy.mockResolvedValueOnce(
      mockFetchResponse({ reports: [{}, {}] }),
    )

    const summary = await fetchAggregateSummary('fake-token', '123456', 7)
    expect(summary.totalSessions).toBe(0)
    expect(summary.totalUsers).toBe(0)
    expect(summary.totalOrganicSessions).toBe(0)
  })
})

describe('fetchWindowSummary', () => {
  let fetchSpy: MockInstance<typeof fetch>

  beforeEach(() => {
    fetchSpy = vi.spyOn(globalThis, 'fetch')
  })

  afterEach(() => {
    fetchSpy.mockRestore()
  })

  function mockFetchResponse(body: object, status = 200) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  it('returns deduplicated totals across all four channels for a window', async () => {
    // Three reports per window: total/users, organic-only, direct-only — all
    // with no landing-page dimension so totalUsers reflects unique visitors.
    fetchSpy.mockImplementation(async (_input: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { requests: unknown[] }
      expect(body.requests).toHaveLength(3)
      return mockFetchResponse({
        reports: [
          { rows: [{ dimensionValues: [], metricValues: [{ value: '5625' }, { value: '4905' }] }] },
          { rows: [{ dimensionValues: [], metricValues: [{ value: '2200' }] }] },
          { rows: [{ dimensionValues: [], metricValues: [{ value: '1100' }] }] },
        ],
      })
    })

    const summary = await fetchWindowSummary('fake-token', '123456', '30d')
    expect(summary.windowKey).toBe('30d')
    expect(summary.totalSessions).toBe(5625)
    expect(summary.totalUsers).toBe(4905)
    expect(summary.totalOrganicSessions).toBe(2200)
    expect(summary.totalDirectSessions).toBe(1100)
  })

  it('rejects unsupported windowKey values', async () => {
    await expect(
      fetchWindowSummary('fake-token', '123456', 'all' as unknown as '7d'),
    ).rejects.toThrow(/Unsupported windowKey/)
  })
})

describe('GA4 retry on transient errors', () => {
  // Uses fake timers so exponential-backoff sleeps (1s, 2s, 4s) don't slow tests.
  let fetchSpy: MockInstance<typeof fetch>

  beforeEach(() => {
    _resetGa4ConcurrencyStateForTests()
    vi.useFakeTimers()
    fetchSpy = vi.spyOn(globalThis, 'fetch')
  })

  afterEach(() => {
    vi.useRealTimers()
    fetchSpy.mockRestore()
    _resetGa4ConcurrencyStateForTests()
  })

  function okResponse() {
    return new Response(JSON.stringify({ rows: [], rowCount: 0 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  it('retries a 429 and succeeds on the next attempt', async () => {
    let callCount = 0
    fetchSpy.mockImplementation(async () => {
      callCount++
      if (callCount === 1) return new Response('rate limited', { status: 429 })
      return okResponse()
    })

    const promise = verifyConnectionWithToken('fake-token', '123456')
    await vi.runAllTimersAsync()
    await expect(promise).resolves.toBe(true)
    expect(callCount).toBe(2)
  })

  it('honors the Retry-After header (numeric seconds) instead of computed backoff', async () => {
    let callCount = 0
    fetchSpy.mockImplementation(async () => {
      callCount++
      if (callCount === 1) {
        return new Response('rate limited', {
          status: 429,
          headers: { 'Retry-After': '5' },
        })
      }
      return okResponse()
    })

    const promise = verifyConnectionWithToken('fake-token', '123456')
    // Advance just under 5s — retry should NOT have fired yet (computed backoff is 1s,
    // so without Retry-After honoring this assertion would fail at the 1s mark).
    await vi.advanceTimersByTimeAsync(4000)
    expect(callCount).toBe(1)
    // Cross the 5s threshold; retry fires.
    await vi.advanceTimersByTimeAsync(1500)
    await expect(promise).resolves.toBe(true)
    expect(callCount).toBe(2)
  })

  it('throws GA4ApiError(429) after exhausting retries', async () => {
    fetchSpy.mockImplementation(async () => new Response('rate limited', { status: 429 }))

    const promise = verifyConnectionWithToken('fake-token', '123456')
    // Detach from the rejection to avoid unhandled-rejection noise while we advance timers.
    const settled = promise.catch((e: unknown) => e)
    await vi.runAllTimersAsync()
    const err = (await settled) as Error
    expect(err.message).toMatch(/GA4 API rate limit exceeded/)
    // GA4_MAX_RETRIES = 3 → 4 total attempts (1 initial + 3 retries).
    expect(fetchSpy).toHaveBeenCalledTimes(GA4_MAX_RETRIES + 1)
  })

  it('redacts the access token and makes no retry on a rejected report', async () => {
    fetchSpy.mockImplementation(async () => new Response('Bad request containing fake-token', { status: 400 }))
    const settled = verifyConnectionWithToken('fake-token', '123456').catch((error: unknown) => error)
    await vi.runAllTimersAsync()
    expect(await settled).toMatchObject({
      name: 'GA4ApiError', status: 400, message: 'GA4 API error (400): Bad request containing ***',
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)

    // A permission denial builds its message separately.
    fetchSpy.mockImplementation(async () => Response.json({ error: { message: 'denied for fake-token' } }, { status: 403 }))
    const denied = verifyConnectionWithToken('fake-token', '123456').catch((error: unknown) => error)
    await vi.runAllTimersAsync()
    expect(await denied).toMatchObject({
      status: 403, message: 'GA4 API authentication failed — check service account permissions. denied for ***',
    })
  })

  it('sanitizes the access token from the error details on batch report failure', async () => {
    fetchSpy.mockImplementation(async () => new Response('Batch request failing with fake-token', { status: 400 }))

    const promise = fetchAggregateSummary('fake-token', '123456', 30)
    const settled = promise.catch((e: unknown) => e)
    await vi.runAllTimersAsync()
    const err = (await settled) as Error
    expect(err.message).toMatch(/GA4 API error \(400\): Batch request failing with \*\*\*/)
  })

  it('retries 5xx server errors', async () => {
    let callCount = 0
    fetchSpy.mockImplementation(async () => {
      callCount++
      if (callCount === 1) return new Response('upstream', { status: 503 })
      return okResponse()
    })

    const promise = verifyConnectionWithToken('fake-token', '123456')
    await vi.runAllTimersAsync()
    await expect(promise).resolves.toBe(true)
    expect(callCount).toBe(2)
  })

  it('retries timeout-shaped fetch failures after adding endpoint context', async () => {
    fetchSpy
      .mockRejectedValueOnce(Object.assign(new Error('request timed out'), { name: 'AbortError' }))
      .mockResolvedValueOnce(okResponse())

    const promise = verifyConnectionWithToken('fake-token', '123456')
    await vi.runAllTimersAsync()
    await expect(promise).resolves.toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('tries a timed-out request once more, then gives up', async () => {
    // Four 30-second attempts at the same slow report all ran out in
    // production; a request that waited out its timeout gets one more wait.
    fetchSpy.mockImplementation(async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    })

    const settled = verifyConnectionWithToken('fake-token', '123456').catch((e: unknown) => e)
    await vi.runAllTimersAsync()
    expect(await settled).toMatchObject({ name: 'TimeoutError' })
    // Two waits, not the four a 5xx gets.
    expect(GA4_MAX_TIMEOUT_RETRIES).toBe(1)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('keeps the full retry budget for server errors after a timeout', async () => {
    fetchSpy
      .mockRejectedValueOnce(new DOMException('The operation was aborted due to timeout', 'TimeoutError'))
      .mockResolvedValueOnce(new Response('upstream', { status: 503 }))
      .mockResolvedValueOnce(new Response('upstream', { status: 503 }))
      .mockResolvedValueOnce(okResponse())

    const promise = verifyConnectionWithToken('fake-token', '123456')
    await vi.runAllTimersAsync()
    await expect(promise).resolves.toBe(true)
    expect(fetchSpy).toHaveBeenCalledTimes(GA4_MAX_RETRIES + 1)
  })

  it('honors Retry-After on a 5xx response', async () => {
    let callCount = 0
    fetchSpy.mockImplementation(async () => {
      callCount++
      if (callCount === 1) {
        return new Response('upstream', {
          status: 503,
          headers: { 'Retry-After': '5' },
        })
      }
      return okResponse()
    })

    const promise = verifyConnectionWithToken('fake-token', '123456')
    // Computed backoff for attempt 0 is 1s — if 5xx Retry-After were ignored,
    // the retry would have fired by the 1s mark and callCount would be 2 here.
    await vi.advanceTimersByTimeAsync(4000)
    expect(callCount).toBe(1)
    await vi.advanceTimersByTimeAsync(1500)
    await expect(promise).resolves.toBe(true)
    expect(callCount).toBe(2)
  })
})

describe('GA4 request timeouts', () => {
  let fetchSpy: MockInstance<typeof fetch>
  let timeoutSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    _resetGa4ConcurrencyStateForTests()
    fetchSpy = vi.spyOn(globalThis, 'fetch')
    timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
  })

  afterEach(() => {
    fetchSpy.mockRestore()
    timeoutSpy.mockRestore()
    _resetGa4ConcurrencyStateForTests()
  })

  it('gives Data API reports the report timeout, single and batched', async () => {
    fetchSpy.mockImplementation(async () => new Response(JSON.stringify({ rows: [], reports: [{}, {}] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await fetchWindowSummary('fake-token', '123456', '180d')
    await fetchAggregateSummary('fake-token', '123456', 30)

    expect(fetchSpy).toHaveBeenCalledTimes(2)
    expect(timeoutSpy.mock.calls).toEqual([[GA4_REPORT_TIMEOUT_MS], [GA4_REPORT_TIMEOUT_MS]])
    expect(GA4_REPORT_TIMEOUT_MS).toBeGreaterThan(GA4_REQUEST_TIMEOUT_MS)
  })

  it('keeps the shorter request timeout for Admin API reads', async () => {
    fetchSpy.mockImplementation(async () => new Response(JSON.stringify({ accountSummaries: [] }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }))

    await listProperties('fake-token')

    expect(timeoutSpy.mock.calls).toEqual([[GA4_REQUEST_TIMEOUT_MS]])
  })
})

describe('GA4 concurrency limiter', () => {
  let fetchSpy: MockInstance<typeof fetch>

  beforeEach(() => {
    _resetGa4ConcurrencyStateForTests()
    fetchSpy = vi.spyOn(globalThis, 'fetch')
  })

  afterEach(() => {
    fetchSpy.mockRestore()
    _resetGa4ConcurrencyStateForTests()
  })

  it('caps in-flight requests at GA4_MAX_CONCURRENT_REQUESTS even when callers fan out', async () => {
    // Hold every slot, then allow just one response through. A single queued
    // request should start while the rest of the first batch is still pending.
    const first = Promise.withResolvers<void>()
    const rest = Promise.withResolvers<void>()
    let dispatched = 0
    fetchSpy.mockImplementation(async () => {
      await (++dispatched === 1 ? first.promise : rest.promise)
      return Response.json({ rows: [], rowCount: 0 })
    })

    const count = GA4_MAX_CONCURRENT_REQUESTS * 2
    const requests = Promise.all(Array.from({ length: count }, () =>
      verifyConnectionWithToken('fake-token', '123456'),
    ))
    try {
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(dispatched).toBe(GA4_MAX_CONCURRENT_REQUESTS)
      first.resolve()
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(dispatched).toBe(GA4_MAX_CONCURRENT_REQUESTS + 1)
    } finally {
      first.resolve()
      rest.resolve()
      await requests
    }
    expect(dispatched).toBe(count)
  })
})

describe('listProperties', () => {
  let fetchSpy: MockInstance<typeof fetch>

  beforeEach(() => {
    _resetGa4ConcurrencyStateForTests()
    fetchSpy = vi.spyOn(globalThis, 'fetch')
  })

  afterEach(() => {
    fetchSpy.mockRestore()
  })

  it('lists exactly the resolvable property IDs across pages with their original accounts', async () => {
    fetchSpy
      .mockResolvedValueOnce(Response.json({
        accountSummaries: [{
          displayName: 'Acme Widgets',
          propertySummaries: [
            { property: 'properties/123456789', displayName: 'Acme Widgets - GA4' },
            { displayName: 'No property field' },
            { property: 'properties/234567890', displayName: 'Dummy Account' },
          ],
        }, {
          displayName: 'Harbor',
          propertySummaries: [{ property: 'properties/678901234', displayName: 'Harbor - GA4' }],
        }],
        nextPageToken: 'page-2',
      }))
      .mockResolvedValueOnce(Response.json({
        accountSummaries: [{
          displayName: 'Blue Kettle',
          propertySummaries: [{ property: 'properties/345678901', displayName: 'Blue Kettle - GA4' }],
        }],
      }))

    expect(await listProperties('valid-token')).toEqual([
      { propertyId: '123456789', displayName: 'Acme Widgets - GA4', accountName: 'Acme Widgets' },
      { propertyId: '234567890', displayName: 'Dummy Account', accountName: 'Acme Widgets' },
      { propertyId: '678901234', displayName: 'Harbor - GA4', accountName: 'Harbor' },
      { propertyId: '345678901', displayName: 'Blue Kettle - GA4', accountName: 'Blue Kettle' },
    ])
    expect(fetchSpy.mock.calls.map(([input, init]) => {
      const url = new URL(String(input))
      expect(url.hostname).toBe('analyticsadmin.googleapis.com')
      expect(url.pathname).toMatch(/\/accountSummaries$/)
      expect((init as RequestInit).headers).toMatchObject({ Authorization: 'Bearer valid-token' })
      return url.searchParams.get('pageToken')
    })).toEqual([null, 'page-2'])
  })

  it('treats a quota 403 as retryable rate limiting and honors Retry-After', async () => {
    const quotaBody = JSON.stringify({
      error: { message: 'Quota exceeded', errors: [{ reason: 'rateLimitExceeded' }] },
    })
    fetchSpy
      .mockResolvedValueOnce(new Response(quotaBody, { status: 403, headers: { 'retry-after': '3' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        accountSummaries: [{ displayName: 'A', propertySummaries: [{ property: 'properties/9', displayName: 'Nine' }] }],
      }), { status: 200 }))

    vi.useFakeTimers()
    try {
      // Three seconds differs from the one-second default backoff.
      const pending = listProperties('valid-token')
      await vi.advanceTimersByTimeAsync(2999)
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(fetchSpy).toHaveBeenCalledTimes(2)
      expect((await pending).map(p => p.propertyId)).toEqual(['9'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('redacts an echoed access token and never retries a permission denial', async () => {
    fetchSpy.mockResolvedValue(Response.json({
      error: { message: 'caller lacks permission for super-secret-token' },
    }, { status: 403 }))
    await expect(listProperties('super-secret-token')).rejects.toMatchObject({
      name: 'GA4ApiError', status: 403, message: 'Failed to list GA4 properties. caller lacks permission for ***',
    })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('rejects an empty access token before making a request', async () => {
    await expect(listProperties('')).rejects.toThrow(/Access token is required/)
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('fetchKeyEventNames', () => {
  let fetchSpy: MockInstance<typeof fetch>
  const keyEventsFixture = JSON.parse(
    fs.readFileSync(new URL('./fixtures/ga4-admin-key-events.json', import.meta.url), 'utf8'),
  ) as { response: unknown }

  beforeEach(() => {
    _resetGa4ConcurrencyStateForTests()
    fetchSpy = vi.spyOn(globalThis, 'fetch')
  })

  afterEach(() => {
    fetchSpy.mockRestore()
  })

  it('reads the property key events from the Admin API as sorted names', async () => {
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify(keyEventsFixture.response), { status: 200 }))

    await expect(fetchKeyEventNames('valid-token', '123456789')).resolves.toEqual(['close_convert_lead', 'purchase', 'qualify_lead'])

    const [url, init] = fetchSpy.mock.calls[0]!
    expect(String(url)).toBe('https://analyticsadmin.googleapis.com/v1beta/properties/123456789/keyEvents?pageSize=200')
    expect((init as RequestInit).headers).toMatchObject({ Authorization: 'Bearer valid-token' })
  })

  it('follows nextPageToken and drops duplicate and blank names', async () => {
    fetchSpy
      .mockResolvedValueOnce(new Response(JSON.stringify({
        keyEvents: [{ eventName: 'purchase' }, { eventName: '  ' }], nextPageToken: 'page-2',
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        keyEvents: [{ eventName: 'purchase' }, { eventName: 'book_appointment' }],
      }), { status: 200 }))

    await expect(fetchKeyEventNames('valid-token', '123456789')).resolves.toEqual(['book_appointment', 'purchase'])
    expect(String(fetchSpy.mock.calls[1]![0])).toContain('pageToken=page-2')
  })

  it('returns no names for a property without key events', async () => {
    fetchSpy.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }))
    await expect(fetchKeyEventNames('valid-token', '123456789')).resolves.toEqual([])
  })

  it('does not retry a permission 403 and keeps the token out of the error', async () => {
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ error: { message: 'no access for super-secret-token' } }), { status: 403 }),
    )
    await expect(fetchKeyEventNames('super-secret-token', '123456789')).rejects.toThrow(/Failed to list GA4 key events\. no access for \*\*\*/)
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('validates the token and property id before any request', async () => {
    await expect(fetchKeyEventNames('', '123456789')).rejects.toThrow(/Access token is required/)
    await expect(fetchKeyEventNames('valid-token', 'not-a-property')).rejects.toThrow()
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})
