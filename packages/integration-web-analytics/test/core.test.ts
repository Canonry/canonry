import { describe, expect, it } from 'vitest'
import { AI_REFERRAL_ENGINE_DEFINITIONS, AppError } from '@canonry/canonry-contracts'
import {
  AI_SOURCE_FRAGMENTS,
  getJson,
  normalizeWebAnalyticsReport,
  resolveWebAnalyticsConnection,
  resolveWebAnalyticsSyncWindow,
  verifyWebAnalyticsConnection,
  WebAnalyticsAdapterError,
  WebAnalyticsHttpError,
  WebAnalyticsProtocolError,
  webAnalyticsSourceChanged,
  WEB_ANALYTICS_MAX_RETRIES,
  type WebAnalyticsProviderDefinition,
} from '../src/index.js'
import { amplitudeDescriptor } from '../src/providers/amplitude/descriptor.js'
import { WEB_ANALYTICS_MAX_RESPONSE_BYTES } from '../src/core/http.js'
import { createFakeWebAnalyticsProvider, fakeWebAnalyticsDescriptor } from './fake-provider.js'

const range = { startDate: '2026-11-28', endDate: '2026-11-30' }
const noWait = async () => undefined

describe('resolveWebAnalyticsConnection', () => {
  it('fills every default setting and keeps only declared credentials, trimmed', () => {
    expect(resolveWebAnalyticsConnection(amplitudeDescriptor, { credentials: { apiKey: ' key ', secretKey: 'secret' } })).toEqual({
      credentials: { apiKey: 'key', secretKey: 'secret' },
      settings: {
        region: 'us',
        eventType: '[Amplitude] Page Viewed',
        pageProperty: '[Amplitude] Page URL',
        referrerProperty: 'referring_domain',
        utmSourceProperty: 'utm_source',
      },
    })
  })

  it('accepts a choice in any case and stores the declared spelling', () => {
    const connection = resolveWebAnalyticsConnection(amplitudeDescriptor, { credentials: { apiKey: 'k', secretKey: 's' }, settings: { region: 'EU' } })
    expect(connection.settings.region).toBe('eu')
  })

  it('refuses a missing credential, an unknown key and a choice outside its options', () => {
    const refusal = (input: Parameters<typeof resolveWebAnalyticsConnection>[1]) => {
      try {
        resolveWebAnalyticsConnection(amplitudeDescriptor, input)
      } catch (error) {
        expect(error).toBeInstanceOf(AppError)
        return (error as AppError).message
      }
      throw new Error('expected a refusal')
    }
    expect(refusal({ credentials: { apiKey: 'k', secretKey: '  ' } })).toBe('Amplitude secretKey is required.')
    expect(refusal({ credentials: { apiKey: 'k', secretKey: 's', token: 't' } })).toBe('Unknown credential for Amplitude: token. Expected: apiKey, secretKey.')
    expect(refusal({ credentials: { apiKey: 'k', secretKey: 's' }, settings: { region: 'apac' } })).toBe('Amplitude region must be one of: us, eu.')
  })
})

describe('webAnalyticsSourceChanged', () => {
  const base = resolveWebAnalyticsConnection(amplitudeDescriptor, { credentials: { apiKey: 'k1', secretKey: 's1' } })
  const changed = (input: { credentials: Record<string, string>; settings?: Record<string, string> }) =>
    webAnalyticsSourceChanged(amplitudeDescriptor, base, resolveWebAnalyticsConnection(amplitudeDescriptor, input))

  it('keeps the stored counts for a rotated secret only', () => {
    expect(changed({ credentials: { apiKey: 'k1', secretKey: 's2' } })).toBe(false)
    expect(changed({ credentials: { apiKey: 'k2', secretKey: 's1' } })).toBe(true)
    expect(changed({ credentials: { apiKey: 'k1', secretKey: 's1' }, settings: { region: 'eu' } })).toBe(true)
    expect(changed({ credentials: { apiKey: 'k1', secretKey: 's1' }, settings: { eventType: 'Viewed Page' } })).toBe(true)
  })
})

describe('normalizeWebAnalyticsReport', () => {
  const totals = [{ date: '2026-11-28', count: 50 }, { date: '2026-11-29', count: 60 }, { date: '2026-11-30', count: 0 }]

  it('classifies with the shared rule, drops non-AI sources, and adds up rows that land on one key', () => {
    const result = normalizeWebAnalyticsReport(amplitudeDescriptor, range, {
      dailyTotals: totals,
      rows: [
        { date: '2026-11-28', signal: 'referrer', source: 'chatgpt.com', landingPage: '/a', count: 2 },
        { date: '2026-11-28', signal: 'referrer', source: 'chatgpt.com', landingPage: '/a?utm_source=chatgpt.com', count: 1 },
        { date: '2026-11-28', signal: 'referrer', source: 'notchatgpt.com', landingPage: '/a', count: 9 },
        { date: '2026-11-29', signal: 'utm', source: 'perplexity_ai', landingPage: 'https://www.example.com/b#top', count: 4 },
        { date: '2026-11-29', signal: 'referrer', source: 'https://chatgpt.com/c/private-conversation', landingPage: '/c', count: 1 },
        { date: '2026-11-29', signal: 'referrer', source: 'chatgpt.com', landingPage: '', count: 0 },
      ],
      breakdownCapped: false,
    })
    expect(result.droppedRows).toBe(1)
    expect(result.rows).toEqual([
      { date: '2026-11-28', signal: 'referrer', source: 'chatgpt.com', host: '', landingPage: '/a', count: 3, engine: 'chatgpt' },
      { date: '2026-11-29', signal: 'referrer', source: 'chatgpt.com', host: '', landingPage: '/c', count: 1, engine: 'chatgpt' },
      { date: '2026-11-29', signal: 'utm', source: 'perplexity_ai', host: 'www.example.com', landingPage: '/b', count: 4, engine: 'perplexity' },
    ])
    expect(result.dailyTotals).toEqual(totals.map(day => ({ ...day, aiComplete: true })))
  })

  it('keeps the same path on two sites as two pages, each under its bare host', () => {
    const result = normalizeWebAnalyticsReport(amplitudeDescriptor, range, {
      dailyTotals: [{ date: '2026-11-28', count: 50 }],
      rows: [
        { date: '2026-11-28', signal: 'referrer', source: 'chatgpt.com', landingPage: 'https://www.example.com/pricing', count: 2 },
        { date: '2026-11-28', signal: 'referrer', source: 'chatgpt.com', landingPage: 'HTTPS://WWW.EXAMPLE.COM:8443/pricing?plan=pro', count: 1 },
        { date: '2026-11-28', signal: 'referrer', source: 'chatgpt.com', landingPage: 'https://shop.example.com/pricing', count: 3 },
        { date: '2026-11-28', signal: 'referrer', source: 'chatgpt.com', landingPage: '/pricing', count: 4 },
      ],
      breakdownCapped: false,
    })
    expect(result.rows.map(row => [row.host, row.landingPage, row.count])).toEqual([
      ['', '/pricing', 4],
      ['shop.example.com', '/pricing', 3],
      ['www.example.com', '/pricing', 3],
    ])
  })

  it.each([
    ['a scheme-less URL with a private path and query', 'chatgpt.com/c/abc123?model=x&q=private', 'chatgpt.com'],
    ['a full URL with a fragment', 'https://chatgpt.com/c/abc123#top', 'chatgpt.com'],
    ['a protocol-relative URL', '//chat.openai.com/share/xyz', 'chat.openai.com'],
    ['a port', 'www.perplexity.ai:8443/search?q=private', 'www.perplexity.ai'],
    ['userinfo', 'https://user:secret@chatgpt.com/c/abc', 'chatgpt.com'],
    ['upper case', 'HTTPS://WWW.Perplexity.AI/Search?q=x', 'www.perplexity.ai'],
    ['a trailing dot', 'gemini.google.com.', 'gemini.google.com'],
    ['an app link', 'android-app://com.openai.chatgpt/', 'com.openai.chatgpt'],
    ['a bare host', 'claude.ai', 'claude.ai'],
    ['a campaign tag', 'perplexity_ai', 'perplexity_ai'],
  ])('stores only the bare host of %s', (_case, source, stored) => {
    const result = normalizeWebAnalyticsReport(amplitudeDescriptor, range, {
      dailyTotals: [{ date: '2026-11-28', count: 50 }],
      rows: [{ date: '2026-11-28', signal: 'referrer', source, landingPage: '/a', count: 1 }],
      breakdownCapped: false,
    })
    expect(result.rows.map(row => row.source)).toEqual([stored])
  })

  it('leaves a day unmeasured when it reports more AI referrals than total traffic', () => {
    const result = normalizeWebAnalyticsReport(amplitudeDescriptor, range, {
      dailyTotals: [{ date: '2026-11-28', count: 10 }, { date: '2026-11-29', count: 10, aiComplete: false }],
      rows: [
        { date: '2026-11-28', signal: 'referrer', source: 'chatgpt.com', landingPage: '/a', count: 6 },
        { date: '2026-11-28', signal: 'utm', source: 'chatgpt.com', landingPage: '/b', count: 5 },
        { date: '2026-11-29', signal: 'referrer', source: 'chatgpt.com', landingPage: '/a', count: 10 },
      ],
      breakdownCapped: false,
    })
    // 11 AI referrals from 10 page views: neither number is stored for that day.
    expect(result.droppedDays).toEqual(['2026-11-28'])
    expect(result.dailyTotals).toEqual([{ date: '2026-11-29', count: 10, aiComplete: false }])
    expect(result.rows.map(row => [row.date, row.count])).toEqual([['2026-11-29', 10]])
  })

  it('rejects an impossible date even inside a multi-month reporting window', () => {
    const read = (date: string) => normalizeWebAnalyticsReport(amplitudeDescriptor, { startDate: '2026-02-25', endDate: '2026-03-02' }, {
      dailyTotals: [{ date, count: 200 }], rows: [], breakdownCapped: false,
    })
    expect(() => read('2026-02-30')).toThrow('invalid calendar date 2026-02-30')
    expect(read('2026-02-28').dailyTotals).toEqual([{ date: '2026-02-28', count: 200, aiComplete: true }])
  })

  it('refuses a report outside the shared contract', () => {
    const report = (overrides: Partial<Parameters<typeof normalizeWebAnalyticsReport>[2]>) => () => normalizeWebAnalyticsReport(amplitudeDescriptor, range, {
      dailyTotals: totals, rows: [], breakdownCapped: false, ...overrides,
    })
    expect(report({ dailyTotals: [{ date: '2026-12-01', count: 1 }] })).toThrow(WebAnalyticsAdapterError)
    expect(report({ dailyTotals: [{ date: '2026-11-28', count: 1 }, { date: '2026-11-28', count: 2 }] })).toThrow(/two daily totals/)
    expect(report({ dailyTotals: [{ date: '2026-11-28', count: -1 }] })).toThrow(/non-negative integer/)
    expect(report({ dailyTotals: [{ date: '2026-11-28', count: 1 }], rows: [{ date: '2026-11-29', signal: 'referrer', source: 'chatgpt.com', landingPage: '/', count: 1 }] })).toThrow(/no daily total/)
    expect(report({ rows: [{ date: '2026-11-28', signal: 'referrer', source: 'chatgpt.com', landingPage: '/', count: 1.5 }] })).toThrow(/non-negative integer/)
  })
})

describe('AI_SOURCE_FRAGMENTS', () => {
  it('holds no fragment inside another and still reaches every engine domain, name and app id', () => {
    for (const fragment of AI_SOURCE_FRAGMENTS) {
      expect(AI_SOURCE_FRAGMENTS.filter(other => other !== fragment && fragment.includes(other))).toEqual([])
    }
    for (const definition of AI_REFERRAL_ENGINE_DEFINITIONS) {
      for (const value of [...definition.domains, ...definition.tokens, ...definition.appIds]) {
        expect(AI_SOURCE_FRAGMENTS.some(fragment => value.toLowerCase().includes(fragment)), value).toBe(true)
      }
    }
  })
})

describe('resolveWebAnalyticsSyncWindow', () => {
  const now = new Date('2026-12-01T15:00:00Z')

  it('refreshes 30 days ending today by default', () => {
    expect(resolveWebAnalyticsSyncWindow(amplitudeDescriptor, undefined, now)).toEqual({
      startDate: '2026-11-02', endDate: '2026-12-01', days: 30, requestedDays: null, clamped: false,
    })
  })

  it('clamps to one day and to the provider limit, and says so', () => {
    expect(resolveWebAnalyticsSyncWindow(fakeWebAnalyticsDescriptor, 400, now)).toMatchObject({ days: 90, requestedDays: 400, clamped: true, startDate: '2026-09-03' })
    expect(resolveWebAnalyticsSyncWindow(amplitudeDescriptor, 0, now)).toMatchObject({ days: 1, startDate: '2026-12-01', clamped: true })
    expect(resolveWebAnalyticsSyncWindow(amplitudeDescriptor, 7, now)).toMatchObject({ days: 7, clamped: false })
  })
})

describe('getJson', () => {
  const request = { url: 'https://analytics.example/api?q=1', headers: { Authorization: 'Basic c2VjcmV0' }, operation: 'report' }

  it('retries a throttle with its Retry-After, then returns the body', async () => {
    const delays: number[] = []
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      return calls === 1
        ? new Response(JSON.stringify({ error: 'Too many requests' }), { status: 429, headers: { 'retry-after': '7' } })
        : new Response(JSON.stringify({ ok: true }), { status: 200 })
    }) as typeof fetch
    await expect(getJson('Example', request, { fetchImpl, sleep: async ms => { delays.push(ms) } })).resolves.toEqual({ ok: true })
    expect(calls).toBe(2)
    expect(delays).toEqual([7_000])
  })

  it('fails at once when the provider asks for a wait longer than the backoff cap', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      return new Response(JSON.stringify({ error: 'Exceeded rate limit with query of cost 600' }), { status: 429, headers: { 'retry-after': '3600' } })
    }) as typeof fetch
    const error = await getJson('Example', request, { fetchImpl, sleep: noWait }).catch((caught: unknown) => caught)
    expect(calls).toBe(1)
    expect(error).toMatchObject({ status: 429, retryAfter: '3600' })
  })

  it('retries a 5xx up to the limit and then fails with the provider message', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      return new Response(JSON.stringify({ error: 'upstream timeout' }), { status: 503 })
    }) as typeof fetch
    const error = await getJson('Example', request, { fetchImpl, sleep: noWait }).catch((caught: unknown) => caught)
    expect(calls).toBe(WEB_ANALYTICS_MAX_RETRIES + 1)
    expect(error).toBeInstanceOf(WebAnalyticsHttpError)
    expect((error as Error).message).toBe('Example report failed (HTTP 503): upstream timeout')
  })

  it('fails at once on a refused key, without the URL or the credentials in the message', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      return new Response('Invalid API key', { status: 403 })
    }) as typeof fetch
    const error = await getJson('Example', request, { fetchImpl, sleep: noWait }).catch((caught: unknown) => caught)
    expect(calls).toBe(1)
    expect(error).toBeInstanceOf(WebAnalyticsHttpError)
    expect((error as WebAnalyticsHttpError).isAuthFailure).toBe(true)
    expect((error as Error).message).toBe('Example report failed (HTTP 403): Invalid API key')
    expect((error as Error).message).not.toContain('analytics.example')
    expect((error as Error).message).not.toContain('c2VjcmV0')
  })

  it('never retries a body that is not JSON or a request that is not https', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      return new Response('<html>maintenance</html>', { status: 200 })
    }) as typeof fetch
    await expect(getJson('Example', request, { fetchImpl, sleep: noWait })).rejects.toBeInstanceOf(WebAnalyticsProtocolError)
    expect(calls).toBe(1)
    await expect(getJson('Example', { ...request, url: 'http://analytics.example/api' }, { fetchImpl, sleep: noWait })).rejects.toThrow(/must use https/)
    expect(calls).toBe(1)
  })

  it('retries a dropped connection', async () => {
    let calls = 0
    const fetchImpl = (async () => {
      calls += 1
      if (calls < 3) throw new TypeError('fetch failed')
      return new Response('{"ok":1}', { status: 200 })
    }) as typeof fetch
    await expect(getJson('Example', request, { fetchImpl, sleep: noWait })).resolves.toEqual({ ok: 1 })
    expect(calls).toBe(3)
  })

  it('keeps retrying marked reads with redacted upstream errors and rate-limit backoff', async () => {
    const sensitiveText = 'Token c2VjcmV0 is missing a required project scope'
    const delays: number[] = []
    let calls = 0
    const fetchImpl: typeof fetch = async () => {
      calls += 1
      if (calls === 1) return Response.json({ error: sensitiveText }, { status: 429, headers: { 'retry-after': '2' } })
      if (calls === 2) throw new TypeError(sensitiveText)
      return Response.json({ error: sensitiveText }, { status: 403, headers: { 'retry-after': sensitiveText } })
    }
    await expect(getJson('Example', { ...request, redactErrors: true }, {
      fetchImpl, sleep: async ms => { delays.push(ms) },
    })).rejects.toMatchObject({
      name: 'WebAnalyticsHttpError',
      status: 403,
      upstreamMessage: null,
      retryAfter: undefined,
      message: 'Example report failed (HTTP 403)',
    })
    expect(calls).toBe(3)
    expect(delays).toHaveLength(2)
    expect(delays[0]).toBe(2_000)
  })

  it('rejects credentialed redirects without forwarding credentials or retrying', async () => {
    let calls = 0
    const fetchImpl: typeof fetch = async (_input, init) => {
      calls += 1
      expect(init?.redirect).toBe('manual')
      return new Response('Internal URL and sensitive headers', {
        status: 307,
        headers: { location: 'https://another.example/private', 'retry-after': '1' },
      })
    }
    await expect(getJson('Example', request, { fetchImpl, sleep: noWait })).rejects.toThrow('Example report returned an unexpected redirect (HTTP 307)')
    expect(calls).toBe(1)
    await expect(getJson('Example', request, {
      fetchImpl: async () => Response.json({ result: 'normal response' }),
    })).resolves.toEqual({ result: 'normal response' })
  })
})

describe('verification setup writes', () => {
  const { provider: fake } = createFakeWebAnalyticsProvider()
  const provider: WebAnalyticsProviderDefinition = {
    ...fake,
    verify: async (_connection, context) => {
      if (!context.createJson) throw new Error('Expected setup transport')
      await context.createJson({
        url: 'https://analytics.example/api/session-reports',
        operation: 'create session report',
        headers: { Authorization: 'Bearer provision-fixture-token' },
      }, { name: 'session-report', dimensions: ['day', 'entry_page', 'referrer'] })
      return { trackedEventSeen: true, notes: [] }
    },
  }
  const connection = { credentials: { token: 'read-fixture-token' }, settings: { site: 'site-1' } }

  it('does not replay an ambiguous setup write after a connection drops', async () => {
    let calls = 0
    const fetchImpl: typeof fetch = async () => {
      calls += 1
      throw new TypeError('Disconnected after using provision-fixture-token')
    }
    const error = await verifyWebAnalyticsConnection(provider, connection, { fetchImpl, sleep: noWait }).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ message: 'Fake Analytics create session report failed during transport' })
    expect(error).not.toHaveProperty('cause')
    expect(calls).toBe(1)
  })

  it('bounds the create response with the same cap as a read', async () => {
    await expect(verifyWebAnalyticsConnection(provider, connection, {
      fetchImpl: async () => new Response('{}', { headers: { 'content-length': String(WEB_ANALYTICS_MAX_RESPONSE_BYTES + 1) } }),
    })).rejects.toThrow(`response exceeds ${WEB_ANALYTICS_MAX_RESPONSE_BYTES} bytes`)
    await expect(verifyWebAnalyticsConnection(provider, connection, {
      fetchImpl: async () => Response.json({ name: 'session-report' }, { status: 201 }),
    })).resolves.toEqual({ trackedEventSeen: true, notes: [] })
  })
})
