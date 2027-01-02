import fc from 'fast-check'
import { describe, it, expect } from 'vitest'
import crypto from 'node:crypto'
import {
  FAILURE_STREAK_SAMPLE_AFTER,
  FAILURE_STREAK_SAMPLE_RATE,
  buildProviderOutcomeProps,
  buildRunCompletedProps,
  buildRunRefusedProps,
  buildSiteAuditCompletedProps,
  describeRunFailure,
  failureStreakSampling,
  hashDomain,
} from '../src/run-telemetry.js'

describe('hashDomain', () => {
  it('keeps distinct subdomains in the telemetry identity', () => {
    const host = 'shop.example.co.uk'
    const expected = crypto.createHash('sha256').update(host).digest('hex')
    expect(hashDomain(host)).toBe(expected)
    expect(hashDomain('example.co.uk')).not.toBe(expected)
  })
})

describe('buildRunCompletedProps', () => {
  const baseInput = {
    status: 'completed' as const,
    providerCount: 2,
    providers: ['openai', 'gemini'],
    queryCount: 5,
    startTime: Date.now() - 1000,
  }

  it('omits optional fields and falls back to elapsed time without phase timings', () => {
    const props = buildRunCompletedProps(baseInput)
    expect(props).toEqual({
      status: 'completed', providers: ['openai', 'gemini'], providerCount: 2, queryCount: 5,
      durationMs: expect.any(Number),
    })
    expect(props.durationMs).toBeGreaterThanOrEqual(1000)
  })

  it('reports the same anonymous identity for equivalent stored domain spellings', () => {
    for (const canonicalDomain of ['example.com', 'www.example.com', ' HTTPS://WWW.EXAMPLE.COM:8080/path?query=1 ']) {
      const props = buildRunCompletedProps({ ...baseInput, canonicalDomain, trigger: 'scheduled', location: 'New York, NY' })
      expect(props.domainHash).toBe('a379a6f6eeafb9a55e378c118034e2751e682fab9f2d30ab13d2125586ce1947')
      expect(props.trigger).toBe('scheduled')
      expect(props.location).toBe('New York, NY')
    }
  })

  it('omits the identity for missing or unparseable domains', () => {
    for (const canonicalDomain of [null, '', '   ', 'localhost', 'http://bad host.example']) {
      expect(buildRunCompletedProps({ ...baseInput, canonicalDomain })).not.toHaveProperty('domainHash')
    }
  })

  it('uses phases.total_ms when phases are provided rather than recomputing', () => {
    const phases = { setup_ms: 12, provider_call_ms: 28000, total_ms: 28100 }
    const props = buildRunCompletedProps({ ...baseInput, phases })
    expect(props.phases).toEqual(phases)
    expect(props.durationMs).toBe(28100)
  })

  const priced = (tier: 'standard' | 'batch', cost: number | null) => ({
    inputTokens: 1000, cachedInputTokens: 50, cacheWriteTokens: 0, outputTokens: 200, searchCount: 1,
    pricingTier: tier, estimatedCostMicros: cost, priceSource: cost === null ? null : 'default' as const,
  })

  it('counts calls from stored answers, and sends tokens only for answers that recorded usage', () => {
    const props = buildRunCompletedProps({
      ...baseInput,
      answers: [
        // A browser answer records no usage: a call, but unmeasured, not free.
        { provider: 'cdp:chatgpt', usage: null, dispatchMode: 'sync' },
        { provider: 'cdp:chatgpt', usage: null, dispatchMode: 'sync' },
        // A name outside the provider list never reaches the wire.
        { provider: 'mystery', usage: priced('standard', 10), dispatchMode: 'sync' },
      ],
    })
    expect(props.providerCalls).toEqual({ 'cdp:chatgpt': 2 })
    expect(props.usage).toEqual({ batchCalls: 0 })
    expect(props.providerModels).toEqual({ 'cdp:chatgpt/custom': 2 })
  })

  it('reports catalog model ids per provider, preferring servedModel and collapsing other values to custom', () => {
    const props = buildRunCompletedProps({
      ...baseInput,
      allowedModels: new Map([
        ['openai', { defaultModel: 'gpt-5.6', knownModels: [] }],
        ['gemini', { defaultModel: 'gemini-3.8-flash', knownModels: [] }],
      ]),
      answers: [
        { provider: 'openai', usage: null, dispatchMode: 'sync', model: 'gpt-5.6', servedModel: 'gpt-5.6-2026-03-05' },
        { provider: 'openai', usage: null, dispatchMode: 'sync', model: 'gpt-5.6', servedModel: null },
        { provider: 'openai', usage: null, dispatchMode: 'sync', model: 'acme-merger-2026-internal' },
        { provider: 'gemini', usage: null, dispatchMode: 'sync', model: 'https://models.example/gemini' },
        { provider: 'gemini', usage: null, dispatchMode: 'sync', model: '' },
        { provider: 'gemini', usage: null, dispatchMode: 'sync', model: null, servedModel: null },
        { provider: 'mystery', usage: null, dispatchMode: 'sync', model: 'mystery-model' },
      ],
    })
    expect(props.providerModels).toEqual({
      'gemini/custom': 3,
      'openai/custom': 1,
      'openai/gpt-5.6': 1,
      'openai/gpt-5.6-2026-03-05': 1,
    })
    expect(Object.keys(props.providerModels ?? {}).some(key => key.startsWith('mystery/'))).toBe(false)
  })

  it('never sends a model id from outside the catalog allowlist', () => {
    const props = buildRunCompletedProps({
      ...baseInput,
      allowedModels: new Map([['openai', { defaultModel: 'gpt-5.4', knownModels: [] }]]),
      answers: [{ provider: 'openai', usage: null, dispatchMode: 'sync', model: 'acme-merger-2026-internal' }],
    })
    expect(props.providerModels).toEqual({ 'openai/custom': 1 })
  })

  it('rejects private suffixes and fine-tune ids even when the base catalog id matches', () => {
    const props = buildRunCompletedProps({
      ...baseInput,
      allowedModels: new Map([['openai', { defaultModel: 'gpt-5', knownModels: [] }], ['openrouter', { defaultModel: '', knownModels: [] }]]),
      answers: [
        { provider: 'openai', usage: null, dispatchMode: 'sync', model: 'gpt-5-acme-merger-internal' },
        { provider: 'openai', usage: null, dispatchMode: 'sync', model: 'ft:gpt-5:acme-corp:merger:abc' },
        { provider: 'openai', usage: null, dispatchMode: 'sync', model: 'gpt-5-mini-2025-08-07' },
        { provider: 'openai', usage: null, dispatchMode: 'sync', model: 'gpt-5-2026-03-05' },
        { provider: 'openai', usage: null, dispatchMode: 'sync', model: 'gpt-5-preview' },
        { provider: 'openrouter', usage: null, dispatchMode: 'sync', model: 'openai/gpt-6-luna' },
      ],
    })
    expect(props.providerModels).toEqual({
      'openai/custom': 2,
      'openai/gpt-5-2026-03-05': 1,
      'openai/gpt-5-mini-2025-08-07': 1,
      'openai/gpt-5-preview': 1,
      'openrouter/custom': 1,
    })
  })

  it('caps the flat providerModels map at twelve keys with deterministic tie ordering', () => {
    const models = ['model-08', 'model-10', 'model-01', 'model-09', 'model-03', 'model-02', 'model-07', 'model-05', 'model-04', 'model-06', 'model-11', 'model-12', 'model-13']
    const answers = [
      ...Array.from({ length: 3 }, () => ({ provider: 'gemini', usage: null, dispatchMode: 'sync' as const, model: 'model-10' })),
      ...Array.from({ length: 2 }, () => ({ provider: 'gemini', usage: null, dispatchMode: 'sync' as const, model: 'model-09' })),
      ...models.filter(model => model !== 'model-10' && model !== 'model-09').map(model => ({ provider: 'gemini', usage: null, dispatchMode: 'sync' as const, model })),
    ]
    const props = buildRunCompletedProps({
      ...baseInput,
      allowedModels: new Map([['gemini', { defaultModel: '', knownModels: models.map(id => ({ id })) }]]),
      answers,
    })
    expect(Object.keys(props.providerModels ?? {})).toEqual([
      'gemini/model-10', 'gemini/model-09', 'gemini/model-01', 'gemini/model-02', 'gemini/model-03', 'gemini/model-04',
      'gemini/model-05', 'gemini/model-06', 'gemini/model-07', 'gemini/model-08', 'gemini/model-11', 'gemini/model-12',
    ])
    expect(props.providerModels?.['gemini/model-10']).toBe(3)
    expect(props.providerModels?.['gemini/model-09']).toBe(2)
    expect(Object.keys(props.providerModels ?? {}).length).toBeLessThanOrEqual(12)
  })

  it('keeps overlong model keys as custom so the collector accepts every key', () => {
    const longModel = `m${'x'.repeat(99)}`
    const props = buildRunCompletedProps({
      ...baseInput,
      allowedModels: new Map([['gemini', { defaultModel: longModel, knownModels: [] }]]),
      answers: [{ provider: 'gemini', usage: null, dispatchMode: 'sync', model: longModel }],
    })
    expect(props.providerModels).toEqual({ 'gemini/custom': 1 })
  })

  it('rounds the median of all routed samples, independent of model identity or arrival order', () => {
    const delays = fc.array(fc.integer({ min: 1, max: 500 }), { minLength: 1, maxLength: 8 })
    fc.assert(fc.property(delays, fc.boolean(), (distances, odd) => {
      // Matched pairs straddle a known center. The routes deliberately have different medians.
      const center = 2400.5
      const faster = distances.map(d => center - d)
      const slower = distances.map(d => center + d)
      if (odd) faster.push(center)
      const props = buildRunCompletedProps({
        ...baseInput, callLatencies: new Map([
          ['openrouter:google/gemini-3.1-flash-lite', faster], ['openrouter:anthropic/claude-sonnet-4.6', slower],
          ['openai', [5100.6]], ['claude', []], ['mystery', [100]],
        ]),
      })
      expect(props.providerLatencyMs).toEqual({ openrouter: 2401, openai: 5101 })
    }), { seed: 241, numRuns: 16, examples: [[[100, 300, 20], false], [[2, 200], true]] })
    expect(buildRunCompletedProps({ ...baseInput, callLatencies: new Map([['claude', []]]) })).not.toHaveProperty('providerLatencyMs')
  })

  it('aggregates routed calls and latency samples by connection without leaking route ids', () => {
    const google = 'openrouter:google/gemini-3.1-flash-lite'
    const anthropic = 'openrouter:anthropic/claude-sonnet-4.6'
    const props = buildRunCompletedProps({
      ...baseInput, providerCount: 3, providers: ['gemini', google, anthropic],
      answers: [
        { provider: 'gemini', usage: priced('standard', 1), dispatchMode: 'sync' },
        { provider: google, usage: priced('standard', 3), dispatchMode: 'sync' },
        { provider: google, usage: priced('standard', 3), dispatchMode: 'sync' },
        { provider: anthropic, usage: priced('batch', 5), dispatchMode: 'batch' },
      ],
      callLatencies: new Map([['gemini', [2]], [google, [10, 100, 1000]], [anthropic, [2000]]]),
    })
    expect(props.providers).toEqual(['gemini', 'openrouter'])
    expect(props.providerCount).toBe(3)
    expect(props.providerCalls).toEqual({ gemini: 1, openrouter: 3 })
    expect(props.usage).toEqual({ inputTokens: 4000, outputTokens: 800, costMicros: 12, batchCalls: 1 })
    // The median of all four calls is 550; averaging route medians would be 1050.
    expect(props.providerLatencyMs).toEqual({ gemini: 2, openrouter: 550 })
    expect(JSON.stringify(props)).not.toMatch(/google\/|anthropic\//)
  })

  it('reports an answer-service profile as its connection, never the profile', () => {
    const props = buildRunCompletedProps({ ...baseInput, providerCount: 3, providers: ['gemini', 'acme-answers:deep', 'acme-answers:fast', 'cdp:chatgpt'] })
    expect(props.providers).toEqual(['gemini', 'acme-answers', 'cdp:chatgpt'])
    expect(JSON.stringify(props)).not.toMatch(/:deep|:fast/)
  })

  it('stays within the collector limits with every property present', () => {
    const providers = ['gemini', 'openai', 'claude', 'perplexity', 'muse', 'local', 'cdp:chatgpt']
    const props = {
      ...buildRunCompletedProps({
        ...baseInput,
        status: 'failed',
        providerCount: providers.length,
        providers,
        queryCount: 500,
        trigger: 'scheduled',
        canonicalDomain: 'example.com',
        phases: { setup_ms: 1234, provider_call_ms: 1234567, total_ms: 1235801 },
        location: 'North City, NC',
        allowedModels: new Map(providers.map(provider => [provider, {
          defaultModel: '',
          knownModels: Array.from({ length: 4 }, (_, index) => ({ id: `${provider}-long-public-model-${index}-xxxxxxxxxxxxxxxxxxxx` })),
        }])),
        answers: providers.flatMap(provider => Array.from({ length: 4 }, (_, index) => ({
          provider,
          model: `${provider}-long-public-model-${index}-xxxxxxxxxxxxxxxxxxxx`,
          servedModel: `${provider}-long-public-model-${index}-xxxxxxxxxxxxxxxxxxxx`,
          usage: priced(index === 0 ? 'batch' : 'standard', 123_456),
          dispatchMode: index === 0 ? 'batch' as const : 'sync' as const,
        }))),
        callLatencies: new Map(providers.map(provider => [provider, [123_456, 234_567]])),
      }),
      ...buildProviderOutcomeProps(providers, new Map(providers.map(provider => [provider, '503 Service Unavailable']))),
      ...describeRunFailure(Object.assign(new TypeError('boom'), { code: 'SQLITE_BUSY' }), 'provider_call'),
      failureStreak: 50,
      sampleRate: FAILURE_STREAK_SAMPLE_RATE,
    }
    expect(Object.keys(props).sort()).toEqual([
      'domainHash', 'durationMs', 'errorName', 'errorSite', 'errorSysCode', 'failureStreak', 'location', 'phases',
      'providerCalls', 'providerCount', 'providerHttpStatus', 'providerLatencyMs', 'providerModels', 'providerOutcomes', 'providers',
      'queryCount', 'sampleRate', 'status', 'trigger', 'usage',
    ])
    expect(Object.keys(props).length).toBeLessThanOrEqual(20)
    expect(Object.keys(props.providerModels ?? {}).some(key => key.length >= 50)).toBe(true)
    expect(props.usage).toEqual({ inputTokens: 28_000, outputTokens: 5_600, costMicros: 28 * 123_456, batchCalls: 7 })
    for (const [key, value] of Object.entries(props)) {
      expect(value).not.toBeNull()
      expect(key.length).toBeLessThanOrEqual(64)
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        expect(Object.keys(value).length).toBeLessThanOrEqual(12)
        for (const [nestedKey, nested] of Object.entries(value)) {
          expect(nestedKey.length).toBeLessThanOrEqual(64)
          expect(['number', 'string', 'boolean']).toContain(typeof nested)
        }
      }
    }
    // The collector's whole-event limit, with the envelope it arrives in.
    const envelope = {
      eventId: crypto.randomUUID(), anonymousId: crypto.randomUUID(), machineId: crypto.randomUUID(),
      sessionId: crypto.randomUUID(), source: 'cli-server', event: 'run.completed',
      timestamp: '2026-10-09T12:00:00.000Z', version: '7.123.456', nodeVersion: 'v24.123.456',
      os: 'darwin', arch: 'arm64', errorCode: 'PROVIDER_UNAVAILABLE',
      environment: ['container', 'temp_config', 'dev_build', 'wp_subprocess', 'ci', 'ephemeral'],
    }
    expect(Buffer.byteLength(JSON.stringify({ ...envelope, properties: props }))).toBeLessThanOrEqual(2048)
  })
})

describe('buildSiteAuditCompletedProps', () => {
  const crawl = {
    complete: true,
    termination: null,
    pagesDiscovered: 40,
    pagesFetched: 38,
    pagesAudited: 35,
    pagesErrored: 3,
    aggregateScore: 72,
    pageBudget: 1000,
    checkDeadLinks: false,
    deadLinksFound: 0,
  }

  it('reports status, duration, and identity only when no crawl summary exists', () => {
    const props = buildSiteAuditCompletedProps({
      status: 'failed',
      startTime: Date.now() - 5_000,
      trigger: 'scheduled',
      canonicalDomain: 'https://www.example.com/',
    })
    expect(Object.keys(props).sort()).toEqual(['domainHash', 'durationMs', 'status', 'trigger'])
    expect(props.domainHash).toBe('a379a6f6eeafb9a55e378c118034e2751e682fab9f2d30ab13d2125586ce1947')
    expect(props.durationMs).toBeGreaterThanOrEqual(5_000)
  })

  it('carries the crawl counts and score of a published crawl', () => {
    const props = buildSiteAuditCompletedProps({ status: 'completed', startTime: Date.now(), crawl })
    expect(props).toMatchObject({
      complete: true,
      pagesDiscovered: 40,
      pagesFetched: 38,
      pagesAudited: 35,
      pagesErrored: 3,
      aggregateScore: 72,
      pageBudget: 1000,
      checkDeadLinks: false,
    })
  })

  // The collector's property schema has no null: one null value rejects the
  // whole event, so every unknown is an omitted key.
  it('never emits a null, and omits values that were not measured', () => {
    const props = buildSiteAuditCompletedProps({
      status: 'partial',
      startTime: Date.now(),
      trigger: null,
      canonicalDomain: null,
      crawl: { ...crawl, complete: false, termination: null, aggregateScore: null },
    })
    expect(Object.values(props)).not.toContain(null)
    expect(Object.values(props)).not.toContain(undefined)
    for (const key of ['trigger', 'domainHash', 'termination', 'aggregateScore', 'deadLinksFound']) {
      expect(props).not.toHaveProperty(key)
    }
  })

  it('does not report a score for a crawl that audited no page', () => {
    const props = buildSiteAuditCompletedProps({
      status: 'partial',
      startTime: Date.now(),
      crawl: { ...crawl, pagesAudited: 0, aggregateScore: 0 },
    })
    expect(props.pagesAudited).toBe(0)
    expect(props).not.toHaveProperty('aggregateScore')
  })

  it('reports dead links found only when the crawl checked them', () => {
    const checked = buildSiteAuditCompletedProps({
      status: 'completed',
      startTime: Date.now(),
      crawl: { ...crawl, termination: 'max-pages', checkDeadLinks: true, deadLinksFound: 4 },
    })
    expect(checked).toMatchObject({ termination: 'max-pages', checkDeadLinks: true, deadLinksFound: 4 })
  })
})

describe('buildProviderOutcomeProps', () => {
  it('sends nothing when every provider succeeded', () => {
    expect(buildProviderOutcomeProps(['gemini', 'openai'], new Map())).toEqual({})
  })

  it('reports which provider failed and why, alongside the ones that did not', () => {
    const props = buildProviderOutcomeProps(['gemini', 'openai', 'claude'], new Map([
      ['openai', '[provider-openai] 401 Incorrect API key provided'],
      ['claude', '[provider-claude] 529 {"type":"error","error":{"type":"overloaded_error"}}'],
    ]))
    expect(props).toEqual({
      providerOutcomes: { gemini: 'ok', openai: 'PROVIDER_AUTH', claude: 'PROVIDER_UNAVAILABLE' },
      providerHttpStatus: { openai: 401, claude: 529 },
    })
  })

  it('omits providerHttpStatus when no failure carried a status', () => {
    expect(buildProviderOutcomeProps(['gemini'], new Map([['gemini', 'fetch failed']]))).toEqual({
      providerOutcomes: { gemini: 'NETWORK' },
    })
  })

  it('keeps the strongest routed connection failure and refusal without sending model identities', () => {
    const google = 'openrouter:google/gemini-3.1-flash-lite'
    const anthropic = 'openrouter:anthropic/claude-sonnet-4.6'
    const outcomes = buildProviderOutcomeProps(['gemini', google, anthropic], new Map([
      [google, '503 Service Unavailable'], [anthropic, '401 Incorrect API key provided'],
    ]))
    expect(outcomes).toEqual({ providerOutcomes: { gemini: 'ok', openrouter: 'PROVIDER_AUTH' }, providerHttpStatus: { openrouter: 401 } })
    const refusal = buildRunRefusedProps({ providers: { [google]: 'PROVIDER_BILLING', [anthropic]: 'PROVIDER_AUTH' }, trigger: 'scheduled' })
    expect(refusal).toEqual({ reason: 'providers_failing', providerCount: 2, providers: ['openrouter'], providerOutcomes: { openrouter: 'PROVIDER_AUTH' }, trigger: 'scheduled' })
    expect(JSON.stringify({ outcomes, refusal })).not.toMatch(/google\/|anthropic\//)
  })

  it('stays within the collector limit of 12 nested keys', () => {
    const providers = Array.from({ length: 15 }, (_, i) => `p${i}`)
    const props = buildProviderOutcomeProps(providers, new Map([['p0', 'boom']]))
    expect(Object.keys(props.providerOutcomes!)).toHaveLength(12)
  })
})

describe('describeRunFailure', () => {
  it('sends the class name and system code, never the message', () => {
    const err = Object.assign(new TypeError('secret path /Users/me/x'), { code: 'SQLITE_BUSY' })
    const props = describeRunFailure(err, 'provider_call')
    expect(props).toEqual({ errorName: 'TypeError', errorSysCode: 'SQLITE_BUSY', errorSite: 'provider_call' })
    expect(JSON.stringify(props)).not.toContain('secret')
  })

  it('drops values that do not look like identifiers', () => {
    const err = Object.assign(new Error('x'), { code: 'not a code' })
    err.name = 'has spaces in it'
    expect(describeRunFailure(err)).toEqual({})
  })

  it('describes a non-Error throw by its type', () => {
    expect(describeRunFailure('boom', 'setup')).toEqual({ errorName: 'string', errorSite: 'setup' })
  })
})

describe('failureStreakSampling', () => {
  it('always reports a success, without streak fields', () => {
    expect(failureStreakSampling('completed', 40, 'run-1')).toEqual({ report: true, props: {} })
  })

  it('reports every failure early in a streak, stamped with the streak', () => {
    for (let streak = 0; streak < FAILURE_STREAK_SAMPLE_AFTER; streak++) {
      expect(failureStreakSampling('failed', streak, `run-${streak}`)).toEqual({ report: true, props: { failureStreak: streak } })
    }
  })

  it('samples a long streak at a stable 1-in-N, stamped so it can be weighted back up', () => {
    const decisions = Array.from({ length: 2000 }, (_, i) => failureStreakSampling('partial', 30, `run-${i}`))
    expect(decisions.every(({ props }) => props.failureStreak === 30 && props.sampleRate === FAILURE_STREAK_SAMPLE_RATE)).toBe(true)
    expect(decisions.find(d => d.report)?.props).toEqual({ failureStreak: 30, sampleRate: FAILURE_STREAK_SAMPLE_RATE })
    const reported = decisions.filter(d => d.report).length
    expect(reported).toBeGreaterThan(2000 / FAILURE_STREAK_SAMPLE_RATE / 2)
    expect(reported).toBeLessThan(2000 / FAILURE_STREAK_SAMPLE_RATE * 2)
    // Same run id, same answer: a retried emission cannot double-count.
    expect(failureStreakSampling('failed', 30, 'run-7').report).toBe(decisions[7]!.report)
  })
})
