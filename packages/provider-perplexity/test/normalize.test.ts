import { describe, it, expect } from 'vitest'
import { validateConfig, normalizeResult, reparseStoredResult } from '../src/normalize.js'
import type { PerplexityRawResult } from '../src/types.js'

it('requires a key and reports the resolved preset or model slug', () => {
  const quotaPolicy = { maxConcurrency: 2, maxRequestsPerMinute: 10, maxRequestsPerDay: 1000 }
  expect(validateConfig({ quotaPolicy, apiKey: '' })).toEqual({
    ok: false, provider: 'perplexity', message: 'missing api key',
  })
  const config = { quotaPolicy, apiKey: 'pplx-test-key' }
  const valid = { ok: true, provider: 'perplexity', message: 'config valid' }
  expect(validateConfig(config)).toEqual({ ...valid, model: 'fast' })
  expect(validateConfig({ ...config, model: '  ' })).toEqual({ ...valid, model: 'fast' })
  expect(validateConfig({ ...config, model: 'sonar-pro' })).toEqual({ ...valid, model: 'low' })
  expect(validateConfig({ ...config, model: 'perplexity/sonar' })).toEqual({ ...valid, model: 'perplexity/sonar' })
})

describe('normalizeResult (Sonar history)', () => {
  it('prefers direct Sonar citations, then nested citations, then stored evidence', () => {
    const raw: PerplexityRawResult = {
      provider: 'perplexity',
      rawResponse: {
        choices: [{
          message: { content: 'Perplexity is an AI search engine.' },
        }],
        citations: [
          'https://perplexity.ai',
          'https://www.example.com/article',
        ],
      },
      model: 'sonar',
      groundingSources: [
        { uri: 'https://perplexity.ai', title: '' },
        { uri: 'https://www.example.com/article', title: '' },
      ],
      searchQueries: ['what is perplexity'],
    }

    const empty = { provider: 'perplexity', answerText: '', citedDomains: [], groundingSources: [], searchQueries: [], retrievalStatus: 'unknown' } satisfies import('../src/types.js').PerplexityNormalizedResult
    const base: PerplexityRawResult = { provider: 'perplexity', model: 'sonar', rawResponse: {}, groundingSources: [], searchQueries: [] }
    const rows: Array<{ name: string; raw: PerplexityRawResult; expected: import('../src/types.js').PerplexityNormalizedResult }> = [
      { name: 'complete Sonar normalization', raw, expected: { provider: 'perplexity', answerText: 'Perplexity is an AI search engine.', citedDomains: ['example.com'], groundingSources: [{ uri: 'https://perplexity.ai', title: '' }, { uri: 'https://www.example.com/article', title: '' }], searchQueries: [], retrievalStatus: 'unknown' } },
      { name: 'direct string citations', raw: { ...base, rawResponse: { citations: ['https://example.com/page1', 'https://foo.bar.com/article', 'https://www.test.org'] } }, expected: { ...empty, groundingSources: [{ uri: 'https://example.com/page1', title: '' }, { uri: 'https://foo.bar.com/article', title: '' }, { uri: 'https://www.test.org', title: '' }], citedDomains: ['example.com', 'foo.bar.com', 'test.org'] } },
      { name: 'absent citations', raw: base, expected: empty },
      { name: 'empty choices', raw: { ...base, rawResponse: { choices: [] } }, expected: empty },
      { name: 'null citations', raw: { ...base, rawResponse: { citations: null } }, expected: empty },
      { name: 'mixed non-string citations', raw: { ...base, rawResponse: { citations: ['https://example.com', 123, null, 'https://other.com'] } }, expected: { ...empty, groundingSources: [{ uri: 'https://example.com', title: '' }, { uri: 'https://other.com', title: '' }], citedDomains: ['example.com', 'other.com'] } },
      { name: 'nested stored Sonar citations', raw: { ...base, rawResponse: { model: 'sonar', groundingSources: [{ uri: 'https://example.com', title: '' }], searchQueries: ['AEO agency NYC'], apiResponse: { id: 'abc123', model: 'sonar', choices: [{ message: { content: 'answer text' } }], citations: ['https://example.com/page1', 'https://ainyc.ai/services'] } } }, expected: { ...empty, answerText: 'answer text', groundingSources: [{ uri: 'https://example.com/page1', title: '' }, { uri: 'https://ainyc.ai/services', title: '' }], citedDomains: ['example.com', 'ainyc.ai'] } },
      { name: 'direct citations take precedence', raw: { ...base, rawResponse: { citations: ['https://direct.com'], apiResponse: { citations: ['https://nested.com'] } } }, expected: { ...empty, groundingSources: [{ uri: 'https://direct.com', title: '' }], citedDomains: ['direct.com'] } },
      { name: 'nested response without citations', raw: { ...base, rawResponse: { model: 'sonar', groundingSources: [], apiResponse: { id: 'abc', choices: [] } } }, expected: empty },
      {
        name: 'fallback keeps distinct pages while dropping invalid and repeated hosts from cited domains',
        raw: { ...base, groundingSources: [
          { uri: 'https://example.com/page1', title: '' }, { uri: 'https://www.example.com/page2', title: '' },
          { uri: 'not-a-url', title: '' }, { uri: 'https://www.other.com/path', title: '' },
        ] },
        expected: { ...empty, citedDomains: ['example.com', 'other.com'], groundingSources: [
          { uri: 'https://example.com/page1', title: '' }, { uri: 'https://www.example.com/page2', title: '' },
          { uri: 'not-a-url', title: '' }, { uri: 'https://www.other.com/path', title: '' },
        ] },
      },
    ]
    for (const row of rows) expect(normalizeResult(row.raw), row.name).toEqual(row.expected)
  })

  it('prefers reparsed provider fields over stale extracted fields when response content is present', () => {
    const raw: PerplexityRawResult = {
      provider: 'perplexity',
      rawResponse: {
        choices: [{
          message: { content: 'Perplexity can return web-grounded answers.' },
        }],
        search_results: [
          { url: 'https://www.perplexity.ai/docs', title: 'Perplexity Docs' },
        ],
        citations: ['https://www.perplexity.ai/docs'],
      },
      model: 'sonar',
      groundingSources: [
        { uri: 'https://retrieved-only.example.com/post', title: 'Retrieved only' },
      ],
      searchQueries: ['fabricated query'],
    }

    const result = normalizeResult(raw)
    expect(result.groundingSources).toEqual([
      { uri: 'https://www.perplexity.ai/docs', title: 'Perplexity Docs' },
    ])
    expect(result.citedDomains).toEqual([])
    expect(result.searchQueries).toEqual([])
  })
})

describe('citation domains', () => {
  it('drops Perplexity hosts and keeps domains ChatGPT would exclude', () => {
    const result = normalizeResult({
      provider: 'perplexity',
      model: 'sonar',
      rawResponse: {},
      groundingSources: [
        { uri: 'https://www.perplexity.ai/docs', title: '' },
        { uri: 'https://docs.perplexity.ai/guides', title: '' },
        { uri: 'https://chatgpt.com/share/1', title: '' },
        { uri: 'https://openai.com/blog', title: '' },
        { uri: 'https://example.com/article', title: '' },
      ],
      searchQueries: [],
    })

    expect(result.citedDomains).toEqual(['chatgpt.com', 'openai.com', 'example.com'])
  })
})

describe('reparseStoredResult (Sonar history)', () => {
  it('reparseStoredResult does not invent search queries and prefers search result titles', () => {
    const result = reparseStoredResult({
      choices: [{
        message: { content: 'Perplexity can return web-grounded answers.' },
      }],
      search_results: [
        { url: 'https://www.perplexity.ai/docs', title: 'Perplexity Docs' },
      ],
      citations: ['https://www.perplexity.ai/docs'],
    })

    expect(result.searchQueries).toEqual([])
    expect(result.groundingSources).toEqual([
      { uri: 'https://www.perplexity.ai/docs', title: 'Perplexity Docs' },
    ])
    // Sonar's retrieval marker never discriminated, so stored rows stay unknown.
    expect(result.retrievalStatus).toBe('unknown')
  })

  it('reparseStoredResult falls back to citations when search_results are absent', () => {
    const result = reparseStoredResult({
      choices: [{
        message: { content: 'Perplexity can still return citation URLs.' },
      }],
      citations: ['https://www.perplexity.ai/docs'],
    })

    expect(result.searchQueries).toEqual([])
    expect(result.groundingSources).toEqual([
      { uri: 'https://www.perplexity.ai/docs', title: '' },
    ])
    expect(result.citedDomains).toEqual([])
  })

  it('reparseStoredResult reads nested apiResponse.search_results from stored snapshot envelopes', () => {
    const result = reparseStoredResult({
      model: 'sonar',
      groundingSources: [],
      searchQueries: [],
      apiResponse: {
        choices: [{
          message: { content: 'Stored snapshot response.' },
        }],
        search_results: [
          { url: 'https://docs.perplexity.ai/guides', title: 'Perplexity Guides' },
        ],
      },
    })

    expect(result.answerText).toBe('Stored snapshot response.')
    expect(result.groundingSources).toEqual([
      { uri: 'https://docs.perplexity.ai/guides', title: 'Perplexity Guides' },
    ])
  })
})
