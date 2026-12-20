import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest'
import { fetchTrafficByLandingPage, fetchDailyTotals, fetchAiReferrals, fetchSocialReferrals, fetchAcquisitionByChannel, fetchLeadEvents } from '../src/ga4-client.js'
import { resolveGa4SyncDays, GA4_MAX_SYNC_DAYS } from '../src/constants.js'
import { GA_OVERVIEW_HISTORY_DAYS } from '@canonry/canonry-contracts'

describe('resolveGa4SyncDays', () => {
  it('preserves every supported whole-day window, including both endpoints', () => {
    for (let days = 1; days <= 180; days++) {
      expect(resolveGa4SyncDays(days)).toEqual({ requestedDays: days, effectiveDays: days, clamped: false })
    }
    expect(resolveGa4SyncDays(30.9)).toEqual({ requestedDays: 30, effectiveDays: 30, clamped: false })
  })

  it('reports both the original request and the bound when truncating an unsupported window', () => {
    // A 500-day sync once claimed all 500 days despite writing only 90.
    for (const [requestedDays, effectiveDays] of [[-7, 1], [0, 1], [181, 180], [500, 180]] as const) {
      expect(resolveGa4SyncDays(requestedDays)).toEqual({ requestedDays, effectiveDays, clamped: true })
    }
  })

  it('defaults missing and non-finite input to a valid 30-day response without a clamp warning', () => {
    for (const input of [undefined, null, NaN, Infinity, -Infinity]) {
      expect(resolveGa4SyncDays(input)).toEqual({ requestedDays: 30, effectiveDays: 30, clamped: false })
    }
  })
})

describe('GA4 fetches honour the resolved window', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>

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

  /**
   * A GA4 date as a day number: an ISO date, or a relative one (`today`,
   * `yesterday`, `NdaysAgo`) that GA4 resolves itself. Only differences mean
   * anything.
   */
  function dayNumber(value: string): number {
    if (value === 'today') return 0
    if (value === 'yesterday') return -1
    const relative = /^(\d+)daysAgo$/.exec(value)
    if (relative) return -Number(relative[1])
    return Date.parse(`${value}T00:00:00Z`) / 86_400_000
  }

  /** Span of the dateRange each `runReport` asked GA4 for, in whole days. */
  function capturedRangeSpans(): number[] {
    const spans: number[] = []
    for (const call of fetchSpy.mock.calls) {
      const init = call[1] as RequestInit | undefined
      if (!init?.body) continue
      type Ranged = { dateRanges?: Array<{ startDate: string; endDate: string }> }
      // A batch call carries its reports under `requests`; read every one.
      const body = JSON.parse(init.body as string) as Ranged & { requests?: Ranged[] }
      for (const request of body.requests ?? [body]) {
        const range = request.dateRanges?.[0]
        if (!range) continue
        spans.push(Math.round(dayNumber(range.endDate) - dayNumber(range.startDate)))
      }
    }
    return spans
  }

  // Each fetch clamps independently, so each is asserted independently — a
  // regression in one call site would otherwise hide behind the others.
  const fetches = [
    { name: 'fetchTrafficByLandingPage', run: () => fetchTrafficByLandingPage('fake-token', '123456', 500) },
    { name: 'fetchAiReferrals', run: () => fetchAiReferrals('fake-token', '123456', 500) },
    { name: 'fetchSocialReferrals', run: () => fetchSocialReferrals('fake-token', '123456', 500) },
  ]

  for (const { name, run } of fetches) {
    it(`${name} requests ${GA4_MAX_SYNC_DAYS} days when asked for 500`, async () => {
      fetchSpy.mockImplementation(async () => mockFetchResponse({ rows: [], rowCount: 0 }))

      await run()

      const spans = capturedRangeSpans()
      expect(spans.length).toBeGreaterThan(0)
      // Not 500 — the request GA4 actually receives is bounded.
      for (const span of spans) {
        expect(span).toBe(GA4_MAX_SYNC_DAYS)
      }
    })
  }

  it('requests the exact window asked for when it is inside the range', async () => {
    fetchSpy.mockImplementation(async () => mockFetchResponse({ reports: [{ rows: [] }, { rows: [] }] }))

    await fetchDailyTotals('fake-token', '123456', 14)

    // Both reports of the batch, the totals and the Organic Search one.
    expect(capturedRangeSpans()).toEqual([14, 14])
  })

  // Daily totals are the overview's history, not a breakdown the sync window
  // scopes: they keep the longest window and the period before it.
  it(`fetchDailyTotals keeps ${GA_OVERVIEW_HISTORY_DAYS} days by default and never more`, async () => {
    fetchSpy.mockImplementation(async () => mockFetchResponse({ reports: [{ rows: [] }, { rows: [] }] }))

    const byDefault = await fetchDailyTotals('fake-token', '123456')
    await fetchDailyTotals('fake-token', '123456', 500)

    expect(capturedRangeSpans()).toEqual(Array(4).fill(GA_OVERVIEW_HISTORY_DAYS))
    const ms = Date.parse(`${byDefault.endDate}T00:00:00Z`) - Date.parse(`${byDefault.startDate}T00:00:00Z`)
    expect(Math.round(ms / 86_400_000)).toBe(GA_OVERVIEW_HISTORY_DAYS)
  })

  it('sends explicit backfill bounds unchanged through every daily-report transport', async () => {
    fetchSpy.mockImplementation(async (_url, init) => {
      const body = JSON.parse(init!.body as string)
      return mockFetchResponse(body.requests ? { reports: [{ rows: [] }, { rows: [] }] } : { rows: [], rowCount: 0 })
    })
    const range = { startDate: '2026-05-10', endDate: '2026-08-07' }
    await fetchTrafficByLandingPage('fake-token', '123456', 180, range)
    await fetchAiReferrals('fake-token', '123456', 180, range)
    await fetchSocialReferrals('fake-token', '123456', 180, range)
    await fetchAcquisitionByChannel('fake-token', '123456', 180, { dateRange: range })
    await fetchLeadEvents('fake-token', '123456', ['generate_lead'], 180, range)
    const daily = await fetchDailyTotals('fake-token', '123456', 14, { dateRange: range })
    expect(daily).toEqual({ ...range, rows: [] })
    const requests = fetchSpy.mock.calls.flatMap(([, init]) => {
      const body = JSON.parse(init!.body as string)
      return body.requests ?? [body]
    })
    expect(requests).toHaveLength(11)
    expect(requests.slice(-2).map(request => request.limit)).toEqual([90, 90])
    for (const request of requests) expect(request.dateRanges).toEqual([range])
    // Every offset-paged report sorts by all of its dimensions, so a row keeps
    // its place while GA4 is still counting the day and pages cannot overlap.
    for (const request of requests.slice(0, -2)) {
      expect(request.orderBys).toEqual(request.dimensions.map(({ name }: { name: string }) => ({
        dimension: { dimensionName: name, orderType: 'ALPHANUMERIC' },
      })))
    }
    await expect(fetchTrafficByLandingPage('fake-token', '123456', 180, { startDate: '2026-01-01', endDate: '2026-11-01' })).rejects.toThrow('Invalid GA4 sync date range')
  })

  it.each([
    { name: 'traffic', fetch: fetchTrafficByLandingPage, pageSize: 10000 },
    { name: 'AI referrals', fetch: fetchAiReferrals, pageSize: 1000 },
    { name: 'social referrals', fetch: fetchSocialReferrals, pageSize: 1000 },
  ])('refuses incomplete $name data rather than caching it as complete', async ({ fetch: fetchReport, pageSize }) => {
    // The shared 50-page limit is exercised with pageSize 1 in ga4-measurement-client.
    // Here every public fetch must reject a missing second page, even after a full first one.
    const offsets: number[] = []
    fetchSpy.mockImplementation(async (_url, init) => {
      const { offset, dimensions } = JSON.parse(init!.body as string) as { offset: number; dimensions: unknown[] }
      offsets.push(offset)
      if (offset > 0) return Response.json(null)
      return mockFetchResponse({
        // GA4 may omit rowCount. A full first page still requires a second read.
        rows: Array.from({ length: pageSize }, (_, index) => ({
          dimensionValues: [
            { value: '20261001' },
            { value: dimensions.length === 2 ? `/page-${index}` : `source-${index}.com` },
            { value: 'referral' },
            { value: 'Referral' },
            { value: '/' },
          ].slice(0, dimensions.length),
          metricValues: [{ value: '1' }, { value: '1' }],
        })),
      })
    })
    await expect(fetchReport('fake-token', '123456', 30)).rejects.toMatchObject({
      name: 'GA4ApiError', status: 502, message: 'GA4 returned an empty report response',
    })
    expect(offsets).toEqual([0, pageSize])
  })
})
