import { describe, expect, it } from 'vitest'
import { fetchWebAnalyticsAiReferrals, verifyWebAnalyticsConnection, WebAnalyticsAdapterError } from '../../../src/index.js'
import { amplitudeProvider, AMPLITUDE_DEFAULT_SETTINGS } from '../../../src/providers/amplitude/index.js'
import { parseAmplitudeEventTypes, parseAmplitudeSegmentation } from '../../../src/providers/amplitude/parse.js'
import { AMPLITUDE_GROUP_LIMIT, AMPLITUDE_REQUEST_COST_BUDGET, amplitudeEventsListRequest, amplitudeRequestRanges, amplitudeSegmentationRequest, referrerSourcesEvent, utmSourcesEvent } from '../../../src/providers/amplitude/request.js'
import { AI_SOURCE_FRAGMENTS } from '../../../src/core/ai-sources.js'
import { DATES, PAIR_LABELS_SEGMENTATION, RANGE, REFERRER_SEGMENTATION, TOTALS_SEGMENTATION, dailyAmplitude, eventOf, fakeAmplitude, requestDates } from './fixtures.js'

const API_KEY = 'amp-test-api-key'
const SECRET_KEY = 'amp-test-secret-key'
const connection = (settings: Partial<Record<keyof typeof AMPLITUDE_DEFAULT_SETTINGS, string>> = {}) => ({
  credentials: { apiKey: API_KEY, secretKey: SECRET_KEY },
  settings: { ...AMPLITUDE_DEFAULT_SETTINGS, ...settings },
})

describe('Amplitude request builders', () => {
  it('asks the US host for daily event totals with a group limit, and carries the keys only in Basic auth', () => {
    const event = referrerSourcesEvent(connection(), ['chatgpt', 'perplexity'])
    const request = amplitudeSegmentationRequest(connection(), event, RANGE)
    const url = new URL(request.url)
    expect(`${url.origin}${url.pathname}`).toBe('https://amplitude.com/api/2/events/segmentation')
    expect(Object.fromEntries(url.searchParams)).toEqual({
      e: JSON.stringify({
        event_type: '[Amplitude] Page Viewed',
        filters: [{ subprop_type: 'event', subprop_key: 'referring_domain', subprop_op: 'contains', subprop_value: ['chatgpt', 'perplexity'] }],
        group_by: [{ type: 'event', value: 'referring_domain' }],
      }),
      m: 'totals',
      start: '20261128',
      end: '20261130',
      i: '1',
      limit: String(AMPLITUDE_GROUP_LIMIT),
    })
    expect(request.headers).toEqual({ Authorization: `Basic ${Buffer.from(`${API_KEY}:${SECRET_KEY}`).toString('base64')}` })
    expect(request.url).not.toContain(API_KEY)
    expect(request.url).not.toContain(SECRET_KEY)
  })

  it('uses the EU host for an EU project, for the segmentation and the events list', () => {
    const eu = connection({ region: 'eu' })
    expect(amplitudeSegmentationRequest(eu, { event_type: 'x' }, RANGE).url.startsWith('https://analytics.eu.amplitude.com/api/2/events/segmentation?')).toBe(true)
    expect(amplitudeEventsListRequest(eu).url).toBe('https://analytics.eu.amplitude.com/api/2/events/list')
  })

  it('counts a utm_source only on page views with no referrer, so no page view is counted by both signals', () => {
    expect(utmSourcesEvent(connection(), ['chatgpt']).filters).toEqual([
      { subprop_type: 'event', subprop_key: 'utm_source', subprop_op: 'contains', subprop_value: ['chatgpt'] },
      { subprop_type: 'event', subprop_key: 'referring_domain', subprop_op: 'is', subprop_value: ['(none)'] },
    ])
  })

  it('sends no group limit on the ungrouped site total', () => {
    const url = new URL(amplitudeSegmentationRequest(connection(), { event_type: '[Amplitude] Page Viewed' }, RANGE).url)
    expect(url.searchParams.has('limit')).toBe(false)
  })
})

describe('Amplitude parsers', () => {
  it('reads the documented Event Segmentation shape', () => {
    expect(parseAmplitudeSegmentation(REFERRER_SEGMENTATION)).toEqual({
      dates: [...DATES],
      series: [
        { label: 'chatgpt.com', values: [14, 9, 11] },
        { label: 'www.perplexity.ai', values: [3, 0, 2] },
        { label: 'notchatgpt.com', values: [5, 5, 5] },
        { label: 'gemini.google.com', values: [0, 0, 0] },
      ],
    })
  })

  it('reads [index, value] label pairs and a bare index on an ungrouped request', () => {
    expect(parseAmplitudeSegmentation(PAIR_LABELS_SEGMENTATION).series.map(series => series.label)).toEqual(['chatgpt.com', 'claude.ai'])
    expect(parseAmplitudeSegmentation(TOTALS_SEGMENTATION).series).toEqual([{ label: '', values: [1200, 1350, 980] }])
  })

  it('refuses a series whose length does not match its dates, or a value that is not a whole count', () => {
    const short = { data: { series: [[1, 2]], seriesLabels: ['a'], xValues: [...DATES] } }
    expect(() => parseAmplitudeSegmentation(short)).toThrow(WebAnalyticsAdapterError)
    const fractional = { data: { series: [[1, 2.5, 3]], seriesLabels: ['a'], xValues: [...DATES] } }
    expect(() => parseAmplitudeSegmentation(fractional)).toThrow(/whole count/)
    expect(() => parseAmplitudeSegmentation({ error: 'nope' })).toThrow(/no data object/)
  })

  it('reads event type names from the events list', () => {
    expect(parseAmplitudeEventTypes({ data: [{ value: '[Amplitude] Page Viewed' }, { display: 'no value' }, { value: 'Sign Up' }] })).toEqual(['[Amplitude] Page Viewed', 'Sign Up'])
  })
})

describe('Amplitude verify', () => {
  it('passes when the counted event is listed', async () => {
    const fake = fakeAmplitude()
    await expect(verifyWebAnalyticsConnection(amplitudeProvider, connection(), { fetchImpl: fake.fetchImpl })).resolves.toEqual({ trackedEventSeen: true, notes: [] })
    expect(fake.urls).toEqual(['https://amplitude.com/api/2/events/list'])
  })

  it('says so when the project never received the counted event', async () => {
    const fake = fakeAmplitude()
    const result = await verifyWebAnalyticsConnection(amplitudeProvider, connection({ eventType: 'Page Loaded' }), { fetchImpl: fake.fetchImpl })
    expect(result.trackedEventSeen).toBe(false)
    expect(result.notes).toEqual([expect.stringContaining('Amplitude lists no "Page Loaded" event')])
  })
})

describe('Amplitude AI-referral plan', () => {
  it('stores each AI source by page, keeps the unbroken remainder as (other), and leaves lookalikes and non-AI tags out', async () => {
    const fake = fakeAmplitude()
    const report = await fetchWebAnalyticsAiReferrals(amplitudeProvider, connection(), RANGE, { fetchImpl: fake.fetchImpl })

    expect(report.dailyTotals).toEqual([
      { date: '2026-11-28', count: 1200, aiComplete: true },
      { date: '2026-11-29', count: 1350, aiComplete: true },
      { date: '2026-11-30', count: 980, aiComplete: true },
    ])
    const rows = report.rows.map(({ date, signal, source, host, landingPage, count, engine }) => [date, signal, source, host, landingPage, count, engine])
    // Each page URL is stored as its host and path; a page bucket has no host.
    const site = 'www.example.com'
    expect(rows).toEqual([
      ['2026-11-28', 'referrer', 'chatgpt.com', '', '(other)', 1, 'chatgpt'],
      ['2026-11-28', 'referrer', 'chatgpt.com', site, '/', 5, 'chatgpt'],
      ['2026-11-28', 'referrer', 'chatgpt.com', site, '/pricing', 8, 'chatgpt'],
      ['2026-11-28', 'referrer', 'www.perplexity.ai', site, '/blog/guide', 3, 'perplexity'],
      ['2026-11-28', 'utm', 'chatgpt.com', '', '(not set)', 1, 'chatgpt'],
      ['2026-11-28', 'utm', 'chatgpt.com', site, '/pricing', 3, 'chatgpt'],
      ['2026-11-29', 'referrer', 'chatgpt.com', site, '/', 4, 'chatgpt'],
      ['2026-11-29', 'referrer', 'chatgpt.com', site, '/pricing', 5, 'chatgpt'],
      ['2026-11-29', 'utm', 'chatgpt.com', site, '/pricing', 2, 'chatgpt'],
      ['2026-11-30', 'referrer', 'chatgpt.com', site, '/', 4, 'chatgpt'],
      ['2026-11-30', 'referrer', 'chatgpt.com', site, '/pricing', 7, 'chatgpt'],
      ['2026-11-30', 'referrer', 'www.perplexity.ai', site, '/blog/guide', 2, 'perplexity'],
    ])
    // Each day's rows add up to that day's AI source counts: referrer + no-referrer utm.
    const perDay = (date: string) => report.rows.filter(row => row.date === date).reduce((sum, row) => sum + row.count, 0)
    expect([perDay('2026-11-28'), perDay('2026-11-29'), perDay('2026-11-30')]).toEqual([14 + 3 + 4, 9 + 0 + 2, 11 + 2 + 0])
    expect(report.breakdownCapped).toBe(false)
    expect(report.droppedRows).toBe(0)
    // Two source lists, one page list per AI source with a count (Gemini had none), then totals.
    expect(report.requests).toBe(6)
    expect(fake.urls).toHaveLength(6)
    const pageFilters = fake.urls.map(url => eventOf(url)).filter(event => event.group_by?.[0]?.value === '[Amplitude] Page URL')
      .map(event => event.filters?.map(filter => `${filter.subprop_key} ${filter.subprop_op} ${filter.subprop_value.join('|')}`))
    expect(pageFilters).toEqual([
      ['referring_domain is chatgpt.com'],
      ['referring_domain is www.perplexity.ai'],
      ['utm_source is chatgpt.com', 'referring_domain is (none)'],
    ])
  })

  it('rejects a positive source without a group label instead of measuring zero', async () => {
    const read = (label: number | string) => fetchWebAnalyticsAiReferrals(amplitudeProvider, connection(), RANGE, {
      fetchImpl: async (input) => {
        const key = eventOf(String(input)).group_by?.[0]?.value
        if (key === 'utm_source') return Response.json({ data: { series: [], seriesLabels: [], seriesCollapsed: [], xValues: DATES } })
        const values = key ? [0, 5, 0] : [180, 200, 230]
        return Response.json({ data: {
          series: [values], seriesLabels: [key === 'referring_domain' ? label : key ? '/pricing' : 0],
          seriesCollapsed: [[{ value: key ? 5 : 610 }]], xValues: DATES,
        } })
      },
    })
    await expect(read(0)).rejects.toMatchObject({ name: 'WebAnalyticsAdapterError', message: 'Amplitude adapter: positive source count has no group label' })
    expect((await read('chatgpt.com')).rows).toMatchObject([{ date: DATES[1], count: 5, engine: 'chatgpt' }])
  })

  it('reads the site totals after every AI count, so a total includes the events those counts saw', async () => {
    const fake = fakeAmplitude()
    await fetchWebAnalyticsAiReferrals(amplitudeProvider, connection(), RANGE, { fetchImpl: fake.fetchImpl })
    expect(fake.urls.map(url => eventOf(url).group_by ?? null).at(-1)).toBeNull()
    expect(fake.urls.slice(0, -1).every(url => (eventOf(url).group_by?.length ?? 0) === 1)).toBe(true)
  })

  it('reports the days of a source list Amplitude cut short as incomplete, never as a measured zero', async () => {
    const fetchImpl = (async (input: string | URL | Request) => {
      const url = String(input)
      const dates = requestDates(url)
      const groupBy = eventOf(url).group_by?.[0]?.value
      // The referrer list fills Amplitude's group limit with non-AI hosts, so any AI host beyond it is missing.
      const groups: Array<[string | number, number]> = !groupBy ? [[0, 500]]
        : groupBy === 'referring_domain' ? Array.from({ length: AMPLITUDE_GROUP_LIMIT }, (_, index) => [`site-${index}.example`, 1] as [string, number])
          : []
      return new Response(JSON.stringify({ data: { series: groups.map(([, perDay]) => dates.map(() => perDay)), seriesLabels: groups.map(([label]) => label), seriesCollapsed: [], xValues: dates } }), { status: 200 })
    }) as typeof fetch
    const report = await fetchWebAnalyticsAiReferrals(amplitudeProvider, connection(), RANGE, { fetchImpl })
    expect(report.rows).toEqual([])
    expect(report.dailyTotals).toEqual(DATES.map(date => ({ date, count: 500, aiComplete: false })))
  })

  it('asks for aggregate totals only, over the shared AI fragments, with Basic auth on every request', async () => {
    const fake = fakeAmplitude()
    await fetchWebAnalyticsAiReferrals(amplitudeProvider, connection(), RANGE, { fetchImpl: fake.fetchImpl })
    for (const url of fake.urls) {
      const parsed = new URL(url)
      expect(parsed.pathname).toBe('/api/2/events/segmentation')
      expect(parsed.searchParams.get('m')).toBe('totals')
      expect(url).not.toContain(API_KEY)
      expect(url).not.toContain(SECRET_KEY)
    }
    expect(eventOf(fake.urls[1]!).filters?.[0]?.subprop_value).toEqual([...AI_SOURCE_FRAGMENTS])
    expect(new Set(fake.authorizations)).toEqual(new Set([`Basic ${Buffer.from(`${API_KEY}:${SECRET_KEY}`).toString('base64')}`]))
  })

  it('uses the configured event and properties', async () => {
    const urls: string[] = []
    const fetchImpl = (async (input: string | URL | Request) => {
      urls.push(String(input))
      // No AI source in either list, so no page request follows.
      const body = eventOf(String(input)).group_by ? { data: { series: [], seriesLabels: [], seriesCollapsed: [], xValues: [...DATES] } } : TOTALS_SEGMENTATION
      return new Response(JSON.stringify(body), { status: 200 })
    }) as typeof fetch
    const custom = connection({ eventType: 'Viewed Page', pageProperty: 'path', referrerProperty: 'ref_host', utmSourceProperty: 'campaign_source' })
    const report = await fetchWebAnalyticsAiReferrals(amplitudeProvider, custom, RANGE, { fetchImpl })
    expect(report.rows).toEqual([])
    expect(report.dailyTotals.map(day => day.count)).toEqual([1200, 1350, 980])
    expect(urls.map(url => eventOf(url))).toEqual([
      {
        event_type: 'Viewed Page',
        filters: [{ subprop_type: 'event', subprop_key: 'ref_host', subprop_op: 'contains', subprop_value: [...AI_SOURCE_FRAGMENTS] }],
        group_by: [{ type: 'event', value: 'ref_host' }],
      },
      {
        event_type: 'Viewed Page',
        filters: [
          { subprop_type: 'event', subprop_key: 'campaign_source', subprop_op: 'contains', subprop_value: [...AI_SOURCE_FRAGMENTS] },
          { subprop_type: 'event', subprop_key: 'ref_host', subprop_op: 'is', subprop_value: ['(none)'] },
        ],
        group_by: [{ type: 'event', value: 'campaign_source' }],
      },
      { event_type: 'Viewed Page' },
    ])
  })

  it('keeps every request of a 180-day sync within the cost budget and covers each day exactly once', async () => {
    const fake = dailyAmplitude()
    const range = { startDate: '2026-06-04', endDate: '2026-11-30' }
    expect.soft(() => amplitudeRequestRanges(range, 1.5)).toThrow(RangeError)
    expect.soft(() => amplitudeRequestRanges({ ...range, startDate: '2026-11-31' }, 20)).toThrow(RangeError)
    const report = await fetchWebAnalyticsAiReferrals(amplitudeProvider, connection(), range, { fetchImpl: fake.fetchImpl })

    // Amplitude's documented formula, written out apart from the adapter: days
    // (at least 7) × (1 segment + 4 per group-by) × (1 event + 4 per group-by), at least 10.
    const documentedCost = (url: string) => {
      const groupBys = eventOf(url).group_by?.length ?? 0
      return Math.max(10, Math.max(7, requestDates(url).length) * (1 + 4 * groupBys) * (1 + 4 * groupBys))
    }
    expect(AMPLITUDE_REQUEST_COST_BUDGET).toBeLessThanOrEqual(1_000)
    expect(fake.urls.map(documentedCost).filter(cost => cost > AMPLITUDE_REQUEST_COST_BUDGET)).toEqual([])

    // Each query's requests tile the range: every day once, none twice.
    const daysByQuery = new Map<string, string[]>()
    for (const url of fake.urls) {
      const key = new URL(url).searchParams.get('e')!
      daysByQuery.set(key, [...(daysByQuery.get(key) ?? []), ...requestDates(url)])
    }
    expect(daysByQuery.size).toBe(6)
    for (const days of daysByQuery.values()) {
      expect(days).toHaveLength(180)
      expect(new Set(days).size).toBe(180)
      expect([days[0], days.at(-1)]).toEqual([range.startDate, range.endDate])
    }

    // The merged answer is every day's counts, not one request's.
    expect(report.dailyTotals).toHaveLength(180)
    expect(report.dailyTotals.every(day => day.count === 1_000)).toBe(true)
    const perDay = new Map<string, number>()
    for (const row of report.rows) perDay.set(row.date, (perDay.get(row.date) ?? 0) + row.count)
    expect(perDay.size).toBe(180)
    expect([...perDay.values()].every(count => count === 5)).toBe(true)
    expect(report.rows.filter(row => row.landingPage === '(other)')).toEqual([])
  })

  it('requires each source date exactly once within its request window', async () => {
    const read = (dates: string[]) => fetchWebAnalyticsAiReferrals(amplitudeProvider, connection(), RANGE, {
      fetchImpl: async (input) => {
        const key = eventOf(String(input)).group_by?.[0]?.value
        if (!key) return Response.json(TOTALS_SEGMENTATION)
        return Response.json({ data: { series: [], seriesLabels: [], seriesCollapsed: [], xValues: key === 'utm_source' ? DATES : dates } })
      },
    })
    await expect(read([DATES[0], DATES[0], DATES[2]])).rejects.toThrow('duplicate date 2026-11-28')
    await expect(read(['2026-11-27', DATES[1], DATES[2]])).rejects.toThrow('date 2026-11-27 outside request range')
    expect((await read([...DATES])).dailyTotals.map(day => day.aiComplete)).toEqual([true, true, true])
  })

  it('flags a page list Amplitude cut at its group limit and keeps the remainder as (other)', async () => {
    const pages = Array.from({ length: 1_000 }, (_, index) => [`/p${index}`, [1, 0, 0]] as const)
    const fetchImpl = (async (input: string | URL | Request) => {
      const event = eventOf(String(input))
      const groupBy = event.group_by?.[0]?.value
      const groups: ReadonlyArray<readonly [string, readonly number[]]> = !groupBy ? [['', [5000, 0, 0]]]
        : groupBy === 'referring_domain' ? [['chatgpt.com', [1_250, 0, 0]]]
          : groupBy === 'utm_source' ? []
            : pages
      const body = { data: { series: groups.map(([, values]) => values), seriesLabels: groups.map(([label]) => label), seriesCollapsed: [], xValues: [...DATES] } }
      return new Response(JSON.stringify(body), { status: 200 })
    }) as typeof fetch
    const report = await fetchWebAnalyticsAiReferrals(amplitudeProvider, connection(), RANGE, { fetchImpl })
    expect(report.breakdownCapped).toBe(true)
    expect(report.rows.filter(row => row.landingPage === '(other)')).toEqual([
      expect.objectContaining({ date: '2026-11-28', source: 'chatgpt.com', count: 250 }),
    ])
    expect(report.rows.reduce((sum, row) => sum + row.count, 0)).toBe(1_250)
  })
})
