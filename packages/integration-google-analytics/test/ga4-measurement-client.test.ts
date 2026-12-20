import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fetchAcquisitionByChannel,
  fetchLeadEvents,
} from '../src/ga4-client.js'
import { GA4_DIMENSIONS, GA4_METRICS } from '../src/constants.js'

function jsonResponse(body: object, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('GA4 measurement reports', () => {
  let fetchSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-07-23T23:59:59.999Z'))
    fetchSpy = vi.spyOn(globalThis, 'fetch')
  })

  afterEach(() => {
    fetchSpy.mockRestore()
    vi.useRealTimers()
  })

  it('fetches the complete native acquisition grain and paginates without collapsing channels into Other', async () => {
    const requests: Array<Record<string, unknown>> = []
    fetchSpy.mockImplementation(async (_input, init) => {
      const request = JSON.parse(String(init?.body)) as Record<string, unknown>
      requests.push(request)
      const offset = Number(request.offset ?? 0)
      if (offset === 0) {
        return jsonResponse({
          rows: [{
            dimensionValues: [
              { value: '20260721' },
              { value: 'Paid Search' },
              { value: 'google' },
              { value: 'cpc' },
              { value: 'offers.example.com' },
              { value: '/quote?utm_campaign=summer' },
            ],
            metricValues: [{ value: '11' }],
          }],
          rowCount: 2,
        })
      }
      return jsonResponse({
        rows: [{
          dimensionValues: [
            { value: '20260722' },
            { value: 'Organic Search' },
            { value: 'bing' },
            { value: 'organic' },
            { value: 'www.example.com' },
            { value: '/blog/answer-engine-optimization' },
          ],
          metricValues: [{ value: '7' }],
        }],
        rowCount: 2,
      })
    })

    // The first short page reports another row. Offset follows the rows returned.
    const report = await fetchAcquisitionByChannel('fake-token', '123456', 90, { pageSize: 2 })

    expect(requests).toHaveLength(2)
    expect(requests.map(request => request.offset)).toEqual([0, 1])
    expect(requests[0]).toMatchObject({
      dimensions: [
        { name: GA4_DIMENSIONS.date },
        { name: GA4_DIMENSIONS.sessionDefaultChannelGroup },
        { name: GA4_DIMENSIONS.sessionSource },
        { name: GA4_DIMENSIONS.sessionMedium },
        { name: GA4_DIMENSIONS.hostName },
        { name: GA4_DIMENSIONS.landingPagePlusQueryString },
      ],
      metrics: [{ name: GA4_METRICS.sessions }],
    })
    expect(report).toEqual({
      startDate: '2026-04-24',
      endDate: '2026-07-23',
      rows: [
      {
        date: '2026-07-21',
        channelGroup: 'Paid Search',
        source: 'google',
        medium: 'cpc',
        hostName: 'offers.example.com',
        landingPage: '/quote?utm_campaign=summer',
        sessions: 11,
      },
      {
        date: '2026-07-22',
        channelGroup: 'Organic Search',
        source: 'bing',
        medium: 'organic',
        hostName: 'www.example.com',
        landingPage: '/blog/answer-engine-optimization',
        sessions: 7,
      },
      ],
    })
  })

  it('requests only configured lead events and preserves landing-page attribution when GA4 accepts it', async () => {
    let request: Record<string, unknown> | undefined
    fetchSpy.mockImplementation(async (_input, init) => {
      request = JSON.parse(String(init?.body)) as Record<string, unknown>
      return jsonResponse({
        rows: [{
          dimensionValues: [
            { value: '20260722' },
            { value: 'book_demo' },
            { value: 'Paid Search' },
            { value: 'google' },
            { value: 'cpc' },
            { value: 'offers.example.com' },
            { value: '/demo?utm_source=google' },
          ],
          metricValues: [{ value: '3' }],
        }],
        rowCount: 1,
      })
    })

    const report = await fetchLeadEvents(
      'fake-token',
      '123456',
      ['generate_lead', 'book_demo'],
      60,
    )

    expect(request).toMatchObject({
      dimensions: [
        { name: GA4_DIMENSIONS.date },
        { name: GA4_DIMENSIONS.eventName },
        { name: GA4_DIMENSIONS.sessionDefaultChannelGroup },
        { name: GA4_DIMENSIONS.sessionSource },
        { name: GA4_DIMENSIONS.sessionMedium },
        { name: GA4_DIMENSIONS.hostName },
        { name: GA4_DIMENSIONS.landingPagePlusQueryString },
      ],
      metrics: [{ name: GA4_METRICS.eventCount }],
      dimensionFilter: {
        orGroup: {
          expressions: [
            {
              filter: {
                fieldName: GA4_DIMENSIONS.eventName,
                stringFilter: { matchType: 'EXACT', value: 'generate_lead' },
              },
            },
            {
              filter: {
                fieldName: GA4_DIMENSIONS.eventName,
                stringFilter: { matchType: 'EXACT', value: 'book_demo' },
              },
            },
          ],
        },
      },
    })
    expect(report).toEqual({
      startDate: '2026-05-24',
      endDate: '2026-07-23',
      attributionScope: 'landing-page',
      rows: [{
        date: '2026-07-22',
        eventName: 'book_demo',
        channelGroup: 'Paid Search',
        source: 'google',
        medium: 'cpc',
        hostName: 'offers.example.com',
        landingPage: '/demo?utm_source=google',
        eventCount: 3,
      }],
    })
  })

  it('falls back to channel attribution only for GA4 dimension incompatibility and labels unavailable page dimensions honestly', async () => {
    const requests: Array<Record<string, unknown>> = []
    fetchSpy.mockImplementation(async (_input, init) => {
      const request = JSON.parse(String(init?.body)) as Record<string, unknown>
      requests.push(request)
      if (requests.length === 1) {
        return jsonResponse({
          error: {
            code: 400,
            status: 'INVALID_ARGUMENT',
            message: 'Please remove landingPagePlusQueryString because the requested dimensions and metrics are incompatible.',
          },
        }, 400)
      }
      return jsonResponse({
        rows: [{
          dimensionValues: [
            { value: '20260722' },
            { value: 'generate_lead' },
            { value: 'Organic Search' },
            { value: 'google' },
            { value: 'organic' },
          ],
          metricValues: [{ value: '2' }],
        }],
        rowCount: 1,
      })
    })

    const report = await fetchLeadEvents('fake-token', '123456', ['generate_lead'], 30)

    expect(requests).toHaveLength(2)
    expect(requests[0]?.dimensions).toContainEqual({
      name: GA4_DIMENSIONS.landingPagePlusQueryString,
    })
    expect(requests[1]?.dimensions).toEqual([
      { name: GA4_DIMENSIONS.date },
      { name: GA4_DIMENSIONS.eventName },
      { name: GA4_DIMENSIONS.sessionDefaultChannelGroup },
      { name: GA4_DIMENSIONS.sessionSource },
      { name: GA4_DIMENSIONS.sessionMedium },
    ])
    expect(report).toEqual({
      startDate: '2026-06-23',
      endDate: '2026-07-23',
      attributionScope: 'channel',
      rows: [{
        date: '2026-07-22',
        eventName: 'generate_lead',
        channelGroup: 'Organic Search',
        source: 'google',
        medium: 'organic',
        hostName: '(not available)',
        landingPage: '(not available)',
        eventCount: 2,
      }],
    })
  })

  it('does not hide unrelated GA4 400 errors behind the channel fallback', async () => {
    fetchSpy.mockResolvedValue(jsonResponse({
      error: {
        code: 400,
        status: 'INVALID_ARGUMENT',
        message: 'Unknown metric eventCountt.',
      },
    }, 400))

    await expect(fetchLeadEvents('fake-token', '123456', ['generate_lead'], 30))
      .rejects.toMatchObject({ name: 'GA4ApiError', status: 400 })
    expect(fetchSpy).toHaveBeenCalledTimes(1)
  })

  it('fails instead of silently returning a truncated report at the pagination cap', async () => {
    fetchSpy.mockImplementation(async (_input, init) => {
      const request = JSON.parse(String(init?.body)) as { offset?: number }
      const offset = Number(request.offset ?? 0)
      return jsonResponse({
        rows: [{
          dimensionValues: [
            { value: '20260722' },
            { value: 'Organic Search' },
            { value: 'google' },
            { value: 'organic' },
            { value: 'example.com' },
            { value: `/page-${offset}` },
          ],
          metricValues: [{ value: '1' }],
        }],
        rowCount: 51,
      })
    })

    await expect(fetchAcquisitionByChannel(
      'fake-token', '123456', 30, { pageSize: 1 },
    )).rejects.toThrow(/truncat|page limit/i)
    expect(fetchSpy).toHaveBeenCalledTimes(50)
  })

  describe('when GA4 rows move between page requests', () => {
    // GA4 keeps counting the days it is still collecting while a sync pages
    // through them, so the row one page returned can come back on the next.
    // Stored grains are unique: returning it twice failed the whole sync.
    //
    // The fake serves one acquisition row per landing page per day, in the
    // date-first order the read asks for. A read of more than one page that
    // includes `movingDay` has a row inserted ahead of each later page, so
    // that page starts with the last row of the page before it. A read that
    // fits on one page comes back whole, as one GA4 response does.
    function fakeGa4(pagesByDay: Record<string, string[]>, options: { movingDay?: string; shrinks?: boolean; settlesAfter?: number } = {}) {
      const requests: Array<{ startDate: string; endDate: string; offset: number }> = []
      let movingReads = 0
      fetchSpy.mockImplementation(async (_input, init) => {
        const body = JSON.parse(String(init?.body)) as {
          dateRanges: Array<{ startDate: string; endDate: string }>
          limit: number
          offset?: number
        }
        const { startDate, endDate } = body.dateRanges[0]!
        const offset = Number(body.offset ?? 0)
        requests.push({ startDate, endDate, offset })
        const days = Object.keys(pagesByDay).filter(day => day >= startDate && day <= endDate).sort()
        const rows = days.flatMap(day => pagesByDay[day]!.map(page => acquisitionRow(day, page)))
        const moving = options.movingDay !== undefined && days.includes(options.movingDay) && rows.length > body.limit
        if (moving && offset > 0 && movingReads++ < (options.settlesAfter ?? Infinity)) {
          if (options.shrinks) return jsonResponse({ rows: [], rowCount: offset })
          return jsonResponse({ rows: rows.slice(offset - 1, offset - 1 + body.limit), rowCount: rows.length + 1 })
        }
        return jsonResponse({ rows: rows.slice(offset, offset + body.limit), rowCount: rows.length })
      })
      return requests
    }
    const acquisitionRow = (day: string, landingPage: string) => ({
      dimensionValues: [
        { value: day.replaceAll('-', '') },
        { value: 'Paid Social' },
        { value: 'social-network' },
        { value: 'paid' },
        { value: 'www.example.com' },
        { value: landingPage },
      ],
      metricValues: [{ value: '5' }],
    })
    const acquisition = (startDate: string, endDate: string, pageSize: number) =>
      fetchAcquisitionByChannel('fake-token', '123456', undefined, { pageSize, dateRange: { startDate, endDate } })

    it('reads the range again in halves, so the settled days read once and the moving day reads whole', async () => {
      const requests = fakeGa4({
        '2026-11-24': ['/a', '/b'],
        '2026-11-25': ['/a', '/b'],
        '2026-11-26': ['/a', '/b'],
        '2026-11-27': ['/a', '/b'],
      }, { movingDay: '2026-11-27' })

      const report = await acquisition('2026-11-24', '2026-11-27', 2)

      expect(report.rows.map(row => `${row.date} ${row.landingPage}`)).toEqual([
        '2026-11-24 /a', '2026-11-24 /b',
        '2026-11-25 /a', '2026-11-25 /b',
        '2026-11-26 /a', '2026-11-26 /b',
        '2026-11-27 /a', '2026-11-27 /b',
      ])
      expect(requests.map(({ startDate, endDate, offset }) => `${startDate}..${endDate}@${offset}`)).toEqual([
        // The whole range moves on its second page.
        '2026-11-24..2026-11-27@0', '2026-11-24..2026-11-27@2',
        // The earlier half has settled.
        '2026-11-24..2026-11-25@0', '2026-11-24..2026-11-25@2',
        // The later half still moves, so it splits again.
        '2026-11-26..2026-11-27@0', '2026-11-26..2026-11-27@2',
        '2026-11-26..2026-11-26@0',
        // The moving day alone fits on one page.
        '2026-11-27..2026-11-27@0',
      ])
    })

    it('reads a moving day again when it spans pages, and keeps the rows of the read that held still', async () => {
      const requests = fakeGa4({ '2026-11-27': ['/a', '/b', '/c'] }, { movingDay: '2026-11-27', shrinks: true, settlesAfter: 1 })

      const report = await acquisition('2026-11-27', '2026-11-27', 2)

      expect(report.rows.map(row => row.landingPage)).toEqual(['/a', '/b', '/c'])
      expect(requests.map(({ offset }) => offset)).toEqual([0, 2, 0, 2])
    })

    it('fails with a GA4 error naming the day rather than return a row twice when the day keeps moving', async () => {
      const requests = fakeGa4({
        '2026-11-26': ['/a'],
        '2026-11-27': ['/a', '/b', '/c'],
      }, { movingDay: '2026-11-27' })

      await expect(acquisition('2026-11-26', '2026-11-27', 2)).rejects.toMatchObject({
        name: 'GA4ApiError',
        status: 502,
        message: expect.stringMatching(/^GA4 report rows for 2026-11-27 moved between pages on 3 reads in a row/),
      })
      // One moving read of the range, the settled day, then three moving reads of the day.
      expect(requests.map(({ startDate, endDate }) => startDate === endDate ? startDate : `${startDate}..${endDate}`)).toEqual([
        '2026-11-26..2026-11-27', '2026-11-26..2026-11-27',
        '2026-11-26',
        '2026-11-27', '2026-11-27',
        '2026-11-27', '2026-11-27',
        '2026-11-27', '2026-11-27',
      ])
    })
  })
})
