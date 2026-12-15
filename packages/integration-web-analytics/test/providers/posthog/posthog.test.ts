import { WEB_ANALYTICS_UNKNOWN_LANDING_PAGE } from '@canonry/canonry-contracts'
import { describe, expect, it } from 'vitest'
import { fetchWebAnalyticsAiReferrals, verifyWebAnalyticsConnection, type WebAnalyticsDateRange } from '../../../src/index.js'
import { posthogProvider } from '../../../src/providers/posthog/index.js'
import { CONNECTION, DATES, fakePosthog, PROJECT_SECRET, RANGE, READ_KEY, REPORT, ROTATED_KEY, SETUP_CONNECTION, WRITE_KEY } from './fixtures.js'

const verify = (fake: ReturnType<typeof fakePosthog>, connection = CONNECTION) =>
  verifyWebAnalyticsConnection(posthogProvider, connection, fake)

const sync = (fake: ReturnType<typeof fakePosthog>, connection = CONNECTION, range: WebAnalyticsDateRange = RANGE) =>
  fetchWebAnalyticsAiReferrals(posthogProvider, connection, range, fake)

describe('PostHog Endpoint setup', () => {
  it.each([undefined, 'network', 'conflict'] as const)('creates or reconciles once (%s), then reads with rotated credentials', async ambiguousCreate => {
    const fake = fakePosthog(ambiguousCreate ? { ambiguousCreate } : {})
    expect(await verify(fake, SETUP_CONNECTION)).toMatchObject({ trackedEventSeen: true })
    expect(fake.requests.map(({ method, authorization }) => [method, authorization])).toEqual([
      ['GET', `Bearer ${READ_KEY}`],
      ['POST', `Bearer ${WRITE_KEY}`],
      ['GET', `Bearer ${READ_KEY}`],
      ['GET', `Bearer ${READ_KEY}`],
    ])
    expect(fake.savedEndpoint()?.query.query).toContain('FROM sessions')

    fake.requests.length = 0
    const rotated = { ...CONNECTION, credentials: { apiKey: ROTATED_KEY } }
    expect(await verify(fake, rotated)).toMatchObject({ trackedEventSeen: true })
    expect(await sync(fake, rotated)).toMatchObject({ requests: 2 })
    expect(fake.requests).toHaveLength(4)
    for (const { method, authorization, redirect, url } of fake.requests) {
      expect({ method, authorization, redirect }).toEqual({ method: 'GET', authorization: `Bearer ${ROTATED_KEY}`, redirect: 'manual' })
      expect(url).not.toContain(ROTATED_KEY)
    }
  })

  it('requires separate setup authorization and cannot create during sync even if passed a write key', async () => {
    const fake = fakePosthog()
    const missing = { code: 'VALIDATION_ERROR', details: { reason: 'posthog-endpoint-missing' } }
    await expect(verify(fake)).rejects.toMatchObject(missing)
    await expect(sync(fake, SETUP_CONNECTION)).rejects.toMatchObject(missing)
    expect(fake.requests.map(request => request.method)).toEqual(['GET', 'GET'])
    expect(await verify(fake, SETUP_CONNECTION)).toMatchObject({ trackedEventSeen: true })
  })

  it('counts disjoint host scopes separately and rejects overlapping traffic in either order', () => {
    const scoped = (host: string) => ({ ...CONNECTION, settings: { ...CONNECTION.settings, host } })
    const hotel = scoped('hotel.example.com')
    const spa = scoped('spa.example.com')
    expect(posthogProvider.sameTraffic!(hotel, spa)).toBe(false)
    expect(posthogProvider.sameTraffic!(hotel, scoped('hotel.example.com'))).toBe(true)
    expect(posthogProvider.sameTraffic!(hotel, CONNECTION)).toBe(true)
    expect(posthogProvider.sameTraffic!(CONNECTION, spa)).toBe(true)
  })

  it('rejects the same credential for both keys before any request', async () => {
    const fake = fakePosthog()
    await expect(verify(fake, { ...CONNECTION, credentials: { apiKey: READ_KEY, createEndpointKey: READ_KEY } }))
      .rejects.toMatchObject({ code: 'VALIDATION_ERROR', details: { reason: 'posthog-invalid-keys' } })
    expect(fake.requests).toEqual([])
    expect(await verify(fake, SETUP_CONNECTION)).toMatchObject({ trackedEventSeen: true })
  })

  it('preserves scope refusals without leaking upstream error text or treating denial as absence', async () => {
    const fake = fakePosthog()
    await expect(verify(fake, { ...SETUP_CONNECTION, credentials: { apiKey: 'phc_public_token', createEndpointKey: WRITE_KEY } })).rejects
      .toMatchObject({ name: 'WebAnalyticsHttpError', status: 403, isAuthFailure: true, upstreamMessage: null })
    expect(fake.requests.map(request => request.method)).toEqual(['GET'])

    fake.requests.length = 0
    await expect(verify(fake, { ...CONNECTION, credentials: { apiKey: READ_KEY, createEndpointKey: ROTATED_KEY } })).rejects
      .toMatchObject({ name: 'WebAnalyticsHttpError', status: 403, isAuthFailure: true, upstreamMessage: null })
    expect(fake.requests.map(request => request.method)).toEqual(['GET', 'POST'])
    expect(await verify(fake, SETUP_CONNECTION)).toMatchObject({ trackedEventSeen: true })
  })

  it('requires a key that can inspect the Endpoint before reading or creating it', async () => {
    const fake = fakePosthog({ existing: true })
    await expect(verify(fake, { ...SETUP_CONNECTION, credentials: { apiKey: PROJECT_SECRET, createEndpointKey: WRITE_KEY } })).rejects
      .toMatchObject({ name: 'WebAnalyticsHttpError', status: 403, isAuthFailure: true, upstreamMessage: null })
    expect(fake.requests.map(({ method, url }) => [method, new URL(url).pathname])).toEqual([
      ['GET', expect.stringMatching(/^\/api\/projects\/54321\/endpoints\/canonry_ai_sessions_v1_[0-9a-f]{12}\/$/)],
    ])
    expect(await verify(fake, SETUP_CONNECTION)).toMatchObject({ trackedEventSeen: true })
    expect(fake.requests.every(request => request.method === 'GET')).toBe(true)
  })

  it.each([
    ['version', { version: 2 }],
    ['missing version timestamp', { version_created_at: null }],
    ['query', { query: { kind: 'HogQLQuery', query: 'SELECT count() FROM events' } }],
    ['materialization', { is_materialized: true }],
    ['seven-day cache', { data_freshness_seconds: 604800 }],
    ['query timezone override', { modifiers: { convertToProjectTimezone: false } }],
    ['disabled parent', { endpoint_is_active: false }],
  ] as const)('rejects a changed Endpoint %s before executing or replacing it', async (_label, metadataOverride) => {
    const fake = fakePosthog({ existing: true, metadataOverride })
    await expect(verify(fake, SETUP_CONNECTION)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { reason: 'posthog-endpoint-mismatch' },
    })
    expect(fake.requests.map(request => request.method)).toEqual(['GET'])
    expect(await verify(fakePosthog({ existing: true }), SETUP_CONNECTION)).toMatchObject({ trackedEventSeen: true })
  })
})

describe('PostHog session reports', () => {
  it('includes other traffic and lookalikes in totals, preserving each AI group and omitting unmeasured dates', async () => {
    const fake = fakePosthog({ existing: true })
    const report = await sync(fake, CONNECTION, { ...RANGE, startDate: '2026-11-26' })

    expect(report.dailyTotals).toEqual([
      { date: DATES[0], count: 81, aiComplete: true },
      { date: DATES[1], count: 52, aiComplete: true },
      { date: DATES[2], count: 70, aiComplete: true },
    ])
    expect(report.rows).toEqual([
      { date: DATES[0], signal: 'referrer', source: 'chatgpt.com', host: 'docs.example.com', landingPage: '/pricing', count: 4, engine: 'chatgpt' },
      { date: DATES[0], signal: 'referrer', source: 'chatgpt.com', host: 'www.example.com', landingPage: '/pricing', count: 9, engine: 'chatgpt' },
      { date: DATES[0], signal: 'utm', source: 'perplexity_ai', host: '', landingPage: WEB_ANALYTICS_UNKNOWN_LANDING_PAGE, count: 3, engine: 'perplexity' },
      { date: DATES[2], signal: 'referrer', source: 'www.perplexity.ai', host: 'www.example.com', landingPage: '/guides', count: 8, engine: 'perplexity' },
    ])
    expect(report).toMatchObject({ droppedRows: 1, droppedDays: [], breakdownCapped: false })
  })

  it.each([undefined, '2026-11-27T10:10:00.000001Z'])('refuses an unverifiable or replaced Endpoint at execution (%s)', async endpoint_version_created_at => {
    const fake = fakePosthog({ existing: true, reportOverride: { endpoint_version_created_at } })
    await expect(sync(fake)).rejects.toMatchObject({ code: 'VALIDATION_ERROR', details: { reason: 'posthog-endpoint-replaced' } })
    expect((await sync(fakePosthog({ existing: true }))).dailyTotals[0]?.count).toBe(81)
  })

  it('uses a distinct page-free Endpoint and rejects leaked page detail when pages are disabled', async () => {
    const settings = { ...CONNECTION.settings, landingPages: 'omit' }
    const fake = fakePosthog({ omitPages: true, reportOverride: { results: [
      [DATES[0], 'referrer', 'chatgpt.com', '', '', 13],
      [DATES[0], 'other', '', '', '', 68],
    ] } })
    await verify(fake, { ...SETUP_CONNECTION, settings })
    const regular = fakePosthog({ existing: true })
    await verify(regular)
    expect(fake.savedEndpoint()?.name).not.toBe(regular.savedEndpoint()?.name)
    expect(fake.savedEndpoint()?.query.query).toContain("'' AS host,\n  '' AS pathname")
    const connection = { ...CONNECTION, settings }
    const report = await sync(fake, connection)
    expect(report.dailyTotals).toEqual([{ date: DATES[0], count: 81, aiComplete: true }])
    expect(report.rows).toEqual([
      { date: DATES[0], signal: 'referrer', source: 'chatgpt.com', host: '', landingPage: WEB_ANALYTICS_UNKNOWN_LANDING_PAGE, count: 13, engine: 'chatgpt' },
    ])
    await expect(sync(fakePosthog({ existing: true, omitPages: true }), connection)).rejects
      .toThrow('PostHog adapter: unexpected page detail in a report with landing pages disabled')
  })

  it('keeps browser host ports and IP landing hosts from invalidating a complete day', async () => {
    const fake = fakePosthog({ existing: true, reportOverride: { results: [
      [DATES[0], 'referrer', 'chatgpt.com:8443', '192.0.2.7', '/pricing', 4],
      [DATES[0], 'referrer', 'notchatgpt.com:443', 'docs.example.org', '/pricing', 8],
    ] } })
    const report = await sync(fake)
    expect(report.dailyTotals).toEqual([{ date: DATES[0], count: 12, aiComplete: true }])
    expect(report.rows).toEqual([
      { date: DATES[0], signal: 'referrer', source: 'chatgpt.com', host: '', landingPage: '/pricing', count: 4, engine: 'chatgpt' },
    ])
  })

  it('distinguishes a valid empty run from an invalid result', async () => {
    const empty = fakePosthog({ existing: true, reportOverride: { results: [] } })
    expect(await verify(empty)).toMatchObject({ trackedEventSeen: false })
    expect(await sync(empty)).toMatchObject({ dailyTotals: [], rows: [] })
    await expect(sync(fakePosthog({ existing: true, reportOverride: { results: null } }))).rejects
      .toThrow('PostHog adapter: unexpected Endpoint version or report columns')
  })

  it.each([
    ['returns a query error with no rows', { results: [], error: 'Provider query failed' }, 'the Endpoint reported a query error'],
    ['reports another version', { endpoint_version: 2 }, 'unexpected Endpoint version or report columns'],
    ['omits a column', { columns: REPORT.columns.slice(1) }, 'unexpected Endpoint version or report columns'],
    ['reports truncation', { hasMore: true }, 'incomplete session breakdown'],
    ['omits the completeness flag', { hasMore: undefined }, 'incomplete session breakdown'],
    ['repeats a group', { results: [...REPORT.results, REPORT.results[2]] }, 'duplicate session group'],
    ['returns an unsafe count', { results: [[DATES[0], 'other', '', '', '', Number.MAX_SAFE_INTEGER + 1]] }, 'invalid session group'],
    ['hits the row limit', { results: Array.from({ length: 10_000 }, (_, index) => [DATES[0], 'referrer', 'chatgpt.com', 'www.example.com', `/guides/${index}`, 1]) }, 'incomplete session breakdown'],
  ] as const)('fails the full report if it %s', async (_label, reportOverride, message) => {
    await expect(sync(fakePosthog({ existing: true, reportOverride }))).rejects.toThrow(`PostHog adapter: ${message}`)
  })
})
