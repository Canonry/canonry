/**
 * cloro-specific request and response mapping that the shared conformance
 * matrix cannot express: the endpoint per surface, the required country and
 * its default, how pills and sources become citations, answer support and page reads,
 * the error explanations, and cloro's retry statuses. Every response body follows the documentation-derived fixtures
 * beside this file; no request reaches cloro.
 */
import { describe, expect, it } from 'vitest'
import { deriveCitedDomains, PromptRefusedError, resolveProviderRoute, routeFamiliesOf, type ProviderAdapter } from '@canonry/canonry-contracts'
import { AnswerServiceHttpError, createAnswerServiceAdapter } from '../../../src/index.js'
import { cloroMonitorService } from '../../../src/services/cloro/index.js'
import type { ConformanceResponse } from '../../conformance.js'
import { fakeFetch } from '../../fake-service.js'
import {
  ACME_URL,
  aimodeBody,
  bingAimodeBody,
  chatgptBody,
  CLORO_ANSWER_TEXT,
  CLORO_REQUEST_ID,
  cloroError,
  cloroSuccessHeaders,
  geminiBody,
  metaAiBody,
  REVIEWS_URL,
  SUMMIT_URL,
} from './fixtures.js'

const QUERY = 'best roofing contractor in springfield'
const INPUT = { query: QUERY, canonicalDomains: ['acme-roofing.example'], competitorDomains: [] }
const LOCATION = { label: 'London', city: 'London', region: 'England', country: 'gb' }

function setup(responses: ConformanceResponse[]) {
  const stub = fakeFetch(responses)
  const adapter = createAnswerServiceAdapter(cloroMonitorService, { fetchImpl: stub.impl, sleep: async () => undefined })
  const run = (profile: string, input: Parameters<ProviderAdapter['executeTrackedQuery']>[0] = INPUT) => {
    const route = resolveProviderRoute(`cloro:${profile}`, routeFamiliesOf([adapter]))!
    return adapter.forRoute!(route).executeTrackedQuery(input, {
      provider: `cloro:${profile}`,
      apiKey: 'cloro-test-key',
      model: profile,
      quotaPolicy: cloroMonitorService.descriptor.defaultQuota,
    })
  }
  return { stub, adapter, run }
}

describe('cloro monitor request', () => {
  it.each([
    ['chatgpt', 'monitor/chatgpt', chatgptBody()],
    ['gemini', 'monitor/gemini', geminiBody()],
    ['aimode', 'monitor/aimode', aimodeBody()],
    ['bing-aimode', 'monitor/bing/aimode', bingAimodeBody()],
    ['meta-ai', 'monitor/meta-ai', metaAiBody()],
  ])('sends the unmodified query for %s to /v1/%s with the default country and nothing else', async (profile, product, body) => {
    const { stub, run } = setup([{ headers: cloroSuccessHeaders(), json: body }])
    const raw = await run(profile)
    expect(stub.calls).toHaveLength(1)
    expect(stub.calls[0]!.url).toBe(`https://api.cloro.dev/v1/${product}`)
    expect(stub.calls[0]!.init.method).toBe('POST')
    expect((stub.calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer cloro-test-key')
    expect(JSON.parse(String(stub.calls[0]!.init.body))).toEqual({ prompt: QUERY, country: 'US' })
    expect(raw.answerText).toBe(CLORO_ANSWER_TEXT)
    expect(raw.evidence?.identity).toMatchObject({ route: `cloro:${profile}`, product, requestedServiceModel: null, settings: {} })
    expect(raw.evidence?.location).toEqual({ requested: null, sent: null, strength: null, serviceDefault: { country: 'US' }, status: 'not-requested' })
  })

  it('refuses a Bing AI Mode query longer than 3,500 characters before any request', async () => {
    const { stub, run } = setup([{ headers: cloroSuccessHeaders(), json: bingAimodeBody() }])
    const error = await run('bing-aimode', { ...INPUT, query: 'a'.repeat(3_501) }).catch((caught: unknown) => caught)
    expect((error as Error).message).toContain('up to 3500 characters')
    expect(stub.calls).toHaveLength(0)
  })

  it('sends the country of a city context in upper case and records the location as partial', async () => {
    const { stub, run } = setup([{ headers: cloroSuccessHeaders(), json: chatgptBody() }])
    const raw = await run('chatgpt', { ...INPUT, location: LOCATION })
    expect(JSON.parse(String(stub.calls[0]!.init.body))).toEqual({ prompt: QUERY, country: 'GB' })
    expect(raw.evidence?.location).toMatchObject({ requested: LOCATION, sent: { country: 'GB' }, strength: 'hint', status: 'partial' })
  })
})

describe('cloro monitor response', () => {
  it('keeps one explicit citation per pill URL, the sources rail as answer support, and the ChatGPT model', async () => {
    const body = chatgptBody()
    const { run } = setup([{ headers: cloroSuccessHeaders(), json: body }])
    const raw = await run('chatgpt')
    expect(raw.rawResponse).toEqual(body)
    expect(raw.evidence?.sources).toEqual([
      { url: ACME_URL, title: 'Roof repair and replacement services', relationship: 'explicit-citation', rank: null, publishedAt: '2026-08-21', upstreamId: null },
      { url: REVIEWS_URL, title: null, relationship: 'explicit-citation', rank: null, publishedAt: null, upstreamId: null },
      { url: ACME_URL, title: 'Roof repair and replacement services', relationship: 'answer-support', rank: null, publishedAt: 'August 21, 2026', upstreamId: null },
      { url: REVIEWS_URL, title: 'Best roofers in Springfield', relationship: 'answer-support', rank: null, publishedAt: null, upstreamId: null },
      { url: SUMMIT_URL, title: 'Summit Roof Co. projects', relationship: 'answer-support', rank: null, publishedAt: null, upstreamId: null },
    ])
    expect(raw.groundingSources.map(source => source.uri)).toEqual([ACME_URL, REVIEWS_URL, SUMMIT_URL])
    expect(raw.evidence?.completion).toEqual({ status: 'complete', finishReason: null, upstreamStatus: null, upstreamRequestId: CLORO_REQUEST_ID, upstreamJobId: null, error: null })
    expect(raw.evidence?.identity).toMatchObject({ disclosedModel: 'gpt-5-3', disclosedModelKind: 'foundation-model' })
    expect(raw.servedModel).toBe('gpt-5-3')
    expect(raw.evidence?.usage).toEqual({
      tokens: { input: null, output: null, reasoning: null, basis: 'unknown' },
      searches: { count: null, basis: 'unknown' },
      pageReads: { count: null, basis: 'unknown' },
      billedUnits: [],
      cost: { micros: null, currency: 'USD', basis: 'unknown', estimatedBy: null },
    })
  })

  it('keeps Bing AI Mode pills as explicit citations and its sources as page reads, so a page read but not cited is not a cited domain', async () => {
    const { run } = setup([{ headers: cloroSuccessHeaders(), json: bingAimodeBody() }])
    const raw = await run('bing-aimode')
    expect(raw.evidence?.sources).toEqual([
      { url: ACME_URL, title: 'Roof repair and replacement services', relationship: 'explicit-citation', rank: null, publishedAt: null, upstreamId: null },
      { url: REVIEWS_URL, title: 'Best roofers in Springfield', relationship: 'explicit-citation', rank: null, publishedAt: null, upstreamId: null },
      { url: ACME_URL, title: 'Roof repair and replacement services', relationship: 'page-read', rank: null, publishedAt: null, upstreamId: null },
      { url: REVIEWS_URL, title: 'Best roofers in Springfield', relationship: 'page-read', rank: null, publishedAt: null, upstreamId: null },
      { url: SUMMIT_URL, title: 'Summit Roof Co. projects', relationship: 'page-read', rank: null, publishedAt: null, upstreamId: null },
    ])
    expect(deriveCitedDomains(raw.evidence!.sources)).toEqual(['acme-roofing.example', 'roofing-reviews.example'])
    expect(raw.evidence?.identity.disclosedModel).toBeNull()
  })

  it('keeps Meta AI pills as explicit citations and its sources as answer support, with no model', async () => {
    const { run } = setup([{ headers: cloroSuccessHeaders(), json: metaAiBody() }])
    const raw = await run('meta-ai')
    expect(raw.evidence?.sources).toEqual([
      { url: REVIEWS_URL, title: 'Best roofers in Springfield', relationship: 'explicit-citation', rank: null, publishedAt: null, upstreamId: null },
      { url: ACME_URL, title: 'Roof repair and replacement services', relationship: 'explicit-citation', rank: null, publishedAt: null, upstreamId: null },
      { url: ACME_URL, title: 'Roof repair and replacement services', relationship: 'answer-support', rank: null, publishedAt: null, upstreamId: null },
      { url: REVIEWS_URL, title: 'Best roofers in Springfield', relationship: 'answer-support', rank: null, publishedAt: null, upstreamId: null },
      { url: SUMMIT_URL, title: 'Summit Roof Co. projects', relationship: 'answer-support', rank: null, publishedAt: null, upstreamId: null },
    ])
    expect(raw.evidence?.identity.disclosedModel).toBeNull()
  })

  it('keeps Meta AI searched pages as search results and its search steps as retrieval, not as search queries', async () => {
    const { run } = setup([{ headers: cloroSuccessHeaders(), json: metaAiBody({
      sources: [],
      citationPills: [],
      searchSteps: ['Searching CRM usage and tips'],
      searchedPages: [
        { position: 1, label: 'Summit Roof Co. projects', url: SUMMIT_URL },
        { position: 2, label: '', url: REVIEWS_URL },
      ],
    }) }])
    const raw = await run('meta-ai')
    expect(raw.evidence?.sources).toEqual([
      { url: SUMMIT_URL, title: 'Summit Roof Co. projects', relationship: 'search-result', rank: null, publishedAt: null, upstreamId: null },
      { url: REVIEWS_URL, title: null, relationship: 'search-result', rank: null, publishedAt: null, upstreamId: null },
    ])
    // Search ran, and nothing was cited.
    expect(raw.retrievalStatus).toBe('used')
    expect(raw.searchQueries).toEqual([])
    expect(raw.groundingSources).toEqual([])
    expect(deriveCitedDomains(raw.evidence!.sources)).toEqual([])
  })

  it('records retrieval as used from Meta AI search steps alone, and as unknown with no steps or sources', async () => {
    const { run } = setup([
      { headers: cloroSuccessHeaders(), json: metaAiBody({ sources: [], citationPills: [], searchSteps: ['Searching CRM usage and tips'] }) },
      { headers: cloroSuccessHeaders(), json: metaAiBody({ sources: [], citationPills: [] }) },
    ])
    const stepsOnly = await run('meta-ai')
    expect([stepsOnly.retrievalStatus, stepsOnly.searchQueries, stepsOnly.evidence?.sources]).toEqual(['used', [], []])
    expect((await run('meta-ai')).retrievalStatus).toBe('unknown')
  })

  // The docs say empty on the mobile-web format; a live response sent `null`.
  it.each([[''], [null]])('records no model when ChatGPT sends %j', async (model) => {
    const { run } = setup([{ headers: cloroSuccessHeaders(), json: chatgptBody({ model }) }])
    const raw = await run('chatgpt')
    expect(raw.evidence?.identity.disclosedModel).toBeNull()
    expect(raw.servedModel).toBeUndefined()
  })
})

describe('cloro monitor errors and retries', () => {
  it('explains INSUFFICIENT_CREDITS as an empty balance and never retries it', async () => {
    const { stub, run } = setup([cloroError(403, 'INSUFFICIENT_CREDITS', 'Insufficient credits'), { json: chatgptBody() }])
    const error = await run('chatgpt').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(AnswerServiceHttpError)
    expect((error as Error).message).toBe('cloro request failed (HTTP 403): The cloro account is out of credits. cloro said: Insufficient credits (INSUFFICIENT_CREDITS)')
    expect((error as AnswerServiceHttpError).requestId).toBe(CLORO_REQUEST_ID)
    expect(stub.calls).toHaveLength(1)
  })

  it('names each failing field of a validation error', async () => {
    const { run } = setup([cloroError(400, 'VALIDATION_ERROR', 'Request validation failed', {
      details: [{ field: 'country', message: 'This model is not available in this country.' }],
    })])
    const error = await run('gemini', { ...INPUT, location: LOCATION }).catch((caught: unknown) => caught)
    expect((error as Error).message).toBe('cloro request failed (HTTP 400): Request validation failed: country: This model is not available in this country. (VALIDATION_ERROR)')
  })

  it('does not retry a 500, which comes after cloro has already retried', async () => {
    const { stub, run } = setup([cloroError(500, 'INTERNAL_ERROR', 'Maximum retries exceeded'), { json: geminiBody() }])
    const error = await run('gemini').catch((caught: unknown) => caught)
    expect((error as AnswerServiceHttpError).status).toBe(500)
    expect(stub.calls).toHaveLength(1)
  })

  // The documented refusal body: https://cloro.com/docs/guides/error-handling#refused-prompt-422
  const REFUSED = 'Meta AI blocks this prompt for logged-out users. Retrying will not help. No credits were charged.'

  it.each(['meta-ai', 'bing-aimode'])('reports a 422 PROMPT_REFUSED on %s as a refused prompt and never retries it', async (profile) => {
    const { stub, run } = setup([cloroError(422, 'PROMPT_REFUSED', REFUSED, { details: { errorType: 'metaAiPromptBlocked' } }), { json: metaAiBody() }])
    const error = await run(profile).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(PromptRefusedError)
    expect((error as Error).message).toBe(`cloro request failed (HTTP 422): ${REFUSED} (PROMPT_REFUSED)`)
    expect((error as Error).cause).toBeInstanceOf(AnswerServiceHttpError)
    expect(stub.calls).toHaveLength(1)
  })

  it('keeps a Meta AI 500, 503 or 403 a service failure, not a refusal', async () => {
    const busy = setup(Array.from({ length: 4 }, () => cloroError(503, 'SERVICE_UNAVAILABLE', 'Busy')))
    const failures = [
      await setup([cloroError(500, 'INTERNAL_SERVER_ERROR', 'Maximum retries exceeded')]).run('meta-ai').catch((caught: unknown) => caught),
      await busy.run('meta-ai').catch((caught: unknown) => caught),
      await setup([cloroError(403, 'INSUFFICIENT_CREDITS', 'Insufficient credits')]).run('meta-ai').catch((caught: unknown) => caught),
    ]
    expect(failures.map(failure => [failure instanceof AnswerServiceHttpError, failure instanceof PromptRefusedError])).toEqual([[true, false], [true, false], [true, false]])
    expect(busy.stub.calls.length).toBeGreaterThan(1)
  })
})

describe('cloro key check', () => {
  const config = { provider: 'cloro', apiKey: 'cloro-test-key', quotaPolicy: cloroMonitorService.descriptor.defaultQuota }

  it('checks a key with GET /v1/credits, which cloro does not charge for', async () => {
    const { stub, adapter } = setup([{ json: { remaining: 493, perCycle: null, cycleResetsAt: null } }])
    expect(await adapter.healthcheck(config)).toEqual({ ok: true, provider: 'cloro', message: 'cloro connected' })
    expect(stub.calls).toHaveLength(1)
    expect(stub.calls[0]!.url).toBe('https://api.cloro.dev/v1/credits')
    expect(stub.calls[0]!.init.method).toBe('GET')
    expect((stub.calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer cloro-test-key')
  })

  it('reports a rejected key as a failed check', async () => {
    const { stub, adapter } = setup([cloroError(401, 'INVALID_OR_EXPIRED_API_KEY', 'Invalid or expired API key')])
    expect(await adapter.healthcheck(config)).toEqual({ ok: false, provider: 'cloro', message: 'cloro request failed (HTTP 401): The cloro API key is missing or invalid. cloro said: Invalid or expired API key (INVALID_OR_EXPIRED_API_KEY)' })
    expect(stub.calls).toHaveLength(1)
  })
})
