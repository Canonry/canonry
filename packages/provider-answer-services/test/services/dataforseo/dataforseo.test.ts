/** DataForSEO request and response mapping the shared matrix cannot express. No request reaches DataForSEO. */
import { describe, expect, it } from 'vitest'
import { IncompleteAnswerError, resolveProviderRoute, routeFamiliesOf, type ProviderAdapter } from '@canonry/canonry-contracts'
import { createAnswerServiceAdapter } from '../../../src/index.js'
import { dataForSeoAnswerService } from '../../../src/services/dataforseo/index.js'
import type { ConformanceResponse } from '../../conformance.js'
import { fakeFetch } from '../../fake-service.js'
import { ACME_URL, aiModeResult, ANSWER, chatgptResult, envelope, geminiResult, REVIEWS_URL, TASK_ID } from './fixtures.js'

const INPUT = { query: '50% off c++ course', canonicalDomains: ['acme-roofing.example'], competitorDomains: [] }
const quotaPolicy = dataForSeoAnswerService.descriptor.defaultQuota
// A password can hold a colon; only the first one separates it from the login.
const API_KEY = 'ops@example.test:pass:word'
const AUTHORIZATION = `Basic ${Buffer.from(API_KEY).toString('base64')}`

function setup(response: ConformanceResponse) {
  const stub = fakeFetch([response])
  const adapter = createAnswerServiceAdapter(dataForSeoAnswerService, { fetchImpl: stub.impl, sleep: async () => undefined })
  const run = (profile: string, input: Parameters<ProviderAdapter['executeTrackedQuery']>[0] = INPUT, apiKey = API_KEY) => {
    const route = resolveProviderRoute(`dataforseo:${profile}`, routeFamiliesOf([adapter]))!
    return adapter.forRoute!(route).executeTrackedQuery(input, { provider: `dataforseo:${profile}`, apiKey, model: profile, quotaPolicy })
  }
  return { stub, adapter, run }
}

describe('DataForSEO live answers', () => {
  it.each([
    ['chatgpt', 'ai_optimization/chat_gpt/llm_scraper/live/advanced', chatgptResult(), { force_web_search: true }],
    ['gemini', 'ai_optimization/gemini/llm_scraper/live/advanced', geminiResult(), {}],
    ['aimode', 'serp/google/ai_mode/live/advanced', aiModeResult(), {}],
  ])('asks %s for one task in the country of the location, and keeps the charge', async (profile, product, result, extra) => {
    const { stub, run } = setup({ json: envelope(result) })
    const raw = await run(profile, { ...INPUT, location: { label: 'London', city: 'London', region: 'England', country: 'gb' } })
    expect(stub.calls).toHaveLength(1)
    expect(stub.calls[0]!.url).toBe(`https://api.dataforseo.com/v3/${product}`)
    expect((stub.calls[0]!.init.headers as Record<string, string>).Authorization).toBe(AUTHORIZATION)
    // DataForSEO decodes % and +, so both are escaped on the way out.
    expect(JSON.parse(String(stub.calls[0]!.init.body))).toEqual([{ keyword: '50%25 off c%2B%2B course', location_code: 2826, language_code: 'en', ...extra }])
    expect(raw.answerText).toBe(ANSWER)
    expect(raw.groundingSources[0]!.uri).toBe(ACME_URL)
    expect(raw.evidence?.completion.upstreamRequestId).toBe(TASK_ID)
    expect(raw.evidence?.usage.cost).toEqual({ micros: 4000, currency: 'USD', basis: 'reported', estimatedBy: null })
  })

  it('leaves the highlight markers Google AI Mode puts in its text out of the answer', async () => {
    const result = aiModeResult()
    const { run } = setup({ json: envelope({ ...result, items: result.items.map(item => ({ ...item, markdown: 'Start with  [Highlight start] [Acme](https://acme-roofing.example) [Highlight end] for most roofs.' })) }) })
    expect((await run('aimode')).answerText).toBe('Start with [Acme](https://acme-roofing.example) for most roofs.')
  })

  it('sends the United States for a country DataForSEO has no code for, and says the location was ignored', async () => {
    const { stub, run } = setup({ json: envelope(chatgptResult()) })
    const raw = await run('chatgpt', { ...INPUT, location: { label: 'Kosovo', city: 'Pristina', region: 'Pristina', country: 'XK' } })
    expect(JSON.parse(String(stub.calls[0]!.init.body))).toMatchObject([{ location_code: 2840 }])
    expect(raw.evidence?.location).toMatchObject({ sent: null, status: 'ignored' })
    expect(raw.searchQueries).toEqual(['roofing contractors springfield reviews'])
    expect(raw.evidence?.sources.find(source => source.url === REVIEWS_URL)?.publishedAt).toBe('2026-08-21 00:00:00 +00:00')
  })

  it('explains a failed task that arrives with HTTP 200, and keeps what it cost', async () => {
    const { run } = setup({ json: envelope(null, { status_code: 40210, status_message: 'Insufficient Funds.', cost: 0.004 }) })
    const error = await run('chatgpt').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(IncompleteAnswerError)
    expect((error as Error).message).toBe('DataForSEO reported a failure: The DataForSEO account is out of funds. DataForSEO said: Insufficient Funds. (40210).')
    expect((error as IncompleteAnswerError).evidence.usage.cost.micros).toBe(4000)
  })

  it('refuses a credential without a login and a password before any request, and checks a full one for free', async () => {
    const { stub, adapter, run } = setup({ json: envelope({ login: 'ops@example.test' }, { cost: 0 }) })
    for (const apiKey of ['only-a-password', ':password', 'login:']) {
      await expect(run('chatgpt', INPUT, apiKey)).rejects.toThrow('DataForSEO needs its API login and password as login:password')
    }
    expect(stub.calls).toHaveLength(0)
    expect(await adapter.healthcheck({ provider: 'dataforseo', apiKey: API_KEY, quotaPolicy })).toEqual({ ok: true, provider: 'dataforseo', message: 'DataForSEO connected' })
    expect(stub.calls[0]!.url).toBe('https://api.dataforseo.com/v3/appendix/user_data')
    expect(stub.calls[0]!.init.method).toBe('GET')
    const refused = setup({ json: envelope(null, { status_code: 40100, status_message: 'You are not Authorized.' }) })
    expect(await refused.adapter.healthcheck({ provider: 'dataforseo', apiKey: API_KEY, quotaPolicy })).toEqual({ ok: false, provider: 'dataforseo', message: 'The DataForSEO login or password is wrong. DataForSEO said: You are not Authorized. (40100)' })
  })
})
