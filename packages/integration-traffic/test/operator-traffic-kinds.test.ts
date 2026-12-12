import {
  ANSWER_ENGINE_IDENTITIES,
  TrafficEventConfidences,
  TrafficEvidenceKinds,
  TrafficSourceTypes,
  type NormalizedTrafficRequest,
} from '@canonry/canonry-contracts'
import { describe, expect, it } from 'vitest'
import { classifyAiReferral, classifyAiUserFetch, classifyCrawler, operatorTrafficKinds } from '../src/index.js'

function event(overrides: Partial<NormalizedTrafficRequest>): NormalizedTrafficRequest {
  return {
    sourceType: TrafficSourceTypes['cloud-run'],
    evidenceKind: TrafficEvidenceKinds['raw-request'],
    confidence: TrafficEventConfidences.observed,
    eventId: crypto.randomUUID(),
    observedAt: '2026-11-02T09:15:00.000Z',
    method: 'GET',
    requestUrl: 'https://acme.example/pricing',
    host: 'acme.example',
    path: '/pricing',
    queryString: null,
    status: 200,
    userAgent: overrides.userAgent ?? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36',
    remoteIp: '203.0.113.10',
    referer: overrides.referer ?? null,
    latencyMs: null,
    requestSizeBytes: null,
    responseSizeBytes: null,
    providerResource: { type: 'cloud_run_revision', labels: {} },
    providerLabels: {},
  }
}

const NONE = { aiCrawler: false, searchEngineCrawler: false, aiUserFetch: false, aiReferral: false, browserAgent: false }

describe('operatorTrafficKinds', () => {
  // The answer engines' traffic, as a read narrowed to one engine fills it. A
  // renamed operator, or a bot moved to another kind, changes this table.
  it('fills, for each answer engine, exactly the figures its operator\'s rules route rows to', () => {
    const kinds = Object.fromEntries(Object.values(ANSWER_ENGINE_IDENTITIES)
      .map((identity) => [identity.engine, operatorTrafficKinds(identity.operator)]))
    expect(kinds).toEqual({
      chatgpt: { aiCrawler: true, searchEngineCrawler: false, aiUserFetch: true, aiReferral: true, browserAgent: false },
      perplexity: { aiCrawler: true, searchEngineCrawler: false, aiUserFetch: true, aiReferral: true, browserAgent: false },
      gemini: { aiCrawler: true, searchEngineCrawler: true, aiUserFetch: true, aiReferral: true, browserAgent: true },
      claude: { aiCrawler: true, searchEngineCrawler: false, aiUserFetch: true, aiReferral: true, browserAgent: true },
      copilot: { aiCrawler: false, searchEngineCrawler: true, aiUserFetch: false, aiReferral: true, browserAgent: false },
      grok: { aiCrawler: true, searchEngineCrawler: false, aiUserFetch: false, aiReferral: true, browserAgent: false },
      deepseek: { aiCrawler: true, searchEngineCrawler: false, aiUserFetch: false, aiReferral: false, browserAgent: false },
      'meta-ai': { aiCrawler: true, searchEngineCrawler: false, aiUserFetch: true, aiReferral: true, browserAgent: false },
      phind: { aiCrawler: false, searchEngineCrawler: false, aiUserFetch: false, aiReferral: true, browserAgent: false },
      'you-com': { aiCrawler: true, searchEngineCrawler: false, aiUserFetch: false, aiReferral: true, browserAgent: false },
    })
  })

  it('matches an operator in any case, as the demo seed stores it, and fills nothing for an operator no rule names', () => {
    expect(operatorTrafficKinds('openai')).toEqual(operatorTrafficKinds('OpenAI'))
    expect(operatorTrafficKinds('openai').aiCrawler).toBe(true)
    expect(operatorTrafficKinds('Acme AI')).toEqual(NONE)
  })

  it('names the operator the classifier stores on each kind of row', () => {
    const { chatgpt, copilot, gemini } = ANSWER_ENGINE_IDENTITIES
    expect(classifyCrawler(event({ userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)' }))?.operator)
      .toBe(chatgpt.operator)
    expect(classifyAiUserFetch(event({ userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot' }))?.operator)
      .toBe(chatgpt.operator)
    expect(classifyAiReferral(event({ referer: 'https://chatgpt.com/' }))?.operator).toBe(chatgpt.operator)
    expect(classifyCrawler(event({ userAgent: 'Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)' }))?.operator)
      .toBe(copilot.operator)
    expect(classifyAiReferral(event({ referer: 'https://copilot.microsoft.com/' }))?.operator).toBe(copilot.operator)
    expect(classifyCrawler(event({ userAgent: 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' }))?.operator)
      .toBe(gemini.operator)
  })
})
