import fc from 'fast-check'
import { test, expect } from 'vitest'

import { validateConfig, normalizeResult, reparseStoredResult, extractServedModel } from '../src/index.js'
import type { ClaudeRawResult } from '../src/index.js'

const validConfig = {
  apiKey: 'claude-key',
  quotaPolicy: {
    maxConcurrency: 2,
    maxRequestsPerMinute: 10,
    maxRequestsPerDay: 1000,
  },
}

test('API key validation reports the effective model only with a key', () => {
  const valid = { ok: true, provider: 'claude', message: 'config valid' }
  expect(validateConfig({ ...validConfig, apiKey: '' })).toEqual({
    ok: false, provider: 'claude', message: 'missing api key',
  })
  expect(validateConfig(validConfig)).toEqual({ ...valid, model: 'claude-sonnet-4-6' })
  expect(validateConfig({ ...validConfig, model: 'claude-haiku-4-5-20251001' })).toEqual({ ...valid, model: 'claude-haiku-4-5-20251001' })
})

test('validateConfig falls back to default model for non-claude model name', () => {
  const result = validateConfig({ ...validConfig, model: 'gpt-5.4' })
  expect(result.ok).toBe(true)
  expect(result.model).toBe('claude-sonnet-4-6')
  expect(result.message).toMatch(/invalid model/)
})

test('normalization keeps distinct cited pages in order and counts each valid host once', () => {
  const sites = fc.uniqueArray(fc.nat(999), { minLength: 1, maxLength: 5 })
  fc.assert(fc.property(sites, fc.boolean(), (ids, searched) => {
    const domains = ['example.com', ...ids.map(id => `blog.site${id}.com`)]
    const first = { uri: 'https://www.example.com/page', title: 'Example Page' }
    const pages = domains.slice(1).map(domain => ({ uri: `https://${domain}/guide`, title: 'Guide' }))
    const sources = [first, { uri: 'not-a-url', title: 'Bad' }, ...pages, { uri: 'https://example.com/other', title: 'Other' }]
    const citation = ({ uri, title }: typeof first) => ({ type: 'web_search_result_location', url: uri, title })
    const result = normalizeResult({
      provider: 'claude', model: 'claude-sonnet-4-6', retrievalStatus: 'unknown', retrievalContract: 'search-required-v1',
      rawResponse: { content: [
        ...(searched ? [{ type: 'server_tool_use', name: 'web_search', input: { query: 'guides' } }] : []),
        { type: 'text', text: 'Read ', citations: [citation(first)] },
        { type: 'text', text: 'these guides.', citations: [...sources.slice(1).map(citation), citation({ ...first, title: 'Duplicate' })] },
      ] },
      groundingSources: [{ uri: 'https://stale.com', title: 'Old' }], searchQueries: ['stale'],
    })
    expect(result).toEqual({
      provider: 'claude', answerText: 'Read these guides.', groundingSources: sources,
      citedDomains: domains, searchQueries: searched ? ['guides'] : [], retrievalStatus: searched ? 'used' : 'not-used',
    })
  }), { seed: 4317, numRuns: 10, examples: [[[9, 2], true], [[9, 2], false]] })
})

test('normalizeResult drops Claude hosts and keeps domains ChatGPT would exclude', () => {
  const raw: ClaudeRawResult = {
    provider: 'claude',
    model: 'claude-sonnet-4-6',
    rawResponse: {},
    groundingSources: [
      { uri: 'https://claude.ai/new', title: '' },
      { uri: 'https://docs.claude.ai/guide', title: '' },
      { uri: 'https://chatgpt.com/share/1', title: '' },
      { uri: 'https://openai.com/blog', title: '' },
      { uri: 'https://example.com/article', title: '' },
    ],
    searchQueries: [],
    retrievalStatus: 'unknown',
    retrievalContract: 'search-required-v1',
  }

  expect(normalizeResult(raw).citedDomains).toEqual(['chatgpt.com', 'openai.com', 'example.com'])
})

test('normalizeResult handles empty response gracefully', () => {
  const raw: ClaudeRawResult = {
    provider: 'claude',
    model: 'claude-sonnet-4-6',
    rawResponse: {},
    retrievalStatus: 'unknown',
    retrievalContract: 'search-required-v1',
    groundingSources: [],
    searchQueries: [],
  }

  const result = normalizeResult(raw)
  expect(result.answerText).toBe('')
  expect(result.citedDomains).toEqual([])
  expect(result.groundingSources).toEqual([])
})

test('reparseStoredResult uses final text citations instead of raw search results', () => {
  const result = reparseStoredResult({
    content: [
      {
        type: 'server_tool_use',
        name: 'web_search',
        input: { query: 'canonry reviews' },
      },
      {
        type: 'web_search_tool_result',
        content: [
          { type: 'web_search_result', url: 'https://competitor.com/review', title: 'Competitor review' },
        ],
      },
      {
        type: 'text',
        text: 'Canonry recommends using its own audit workflow.',
        citations: [
          {
            type: 'web_search_result_location',
            url: 'https://canonry.ai/blog/audit',
            title: 'Canonry audit guide',
          },
        ],
      },
    ],
  })

  expect(result.groundingSources).toEqual([
    { uri: 'https://canonry.ai/blog/audit', title: 'Canonry audit guide' },
  ])
  expect(result.citedDomains).toEqual(['canonry.ai'])
  expect(result.searchQueries).toEqual(['canonry reviews'])
})

test('reparseStoredResult surfaces Claude web search tool errors', () => {
  const result = reparseStoredResult({
    content: [
      {
        type: 'web_search_tool_result',
        content: {
          type: 'web_search_tool_result_error',
          error_code: 'too_many_requests',
        },
      },
      {
        type: 'text',
        text: '',
        citations: null,
      },
    ],
  })

  expect(result.providerError).toContain('too_many_requests')
})

test('reparseStoredResult ignores raw search results when final text has no citations', () => {
  const result = reparseStoredResult({
    content: [
      {
        type: 'server_tool_use',
        name: 'web_search',
        input: { query: 'canonry reviews' },
      },
      {
        type: 'web_search_tool_result',
        content: [
          { type: 'web_search_result', url: 'https://competitor.com/review', title: 'Competitor review' },
        ],
      },
      {
        type: 'text',
        text: 'I found reviews but no cited source in the final answer.',
        citations: [],
      },
    ],
  })

  expect(result.groundingSources).toEqual([])
  expect(result.citedDomains).toEqual([])
  expect(result.searchQueries).toEqual(['canonry reviews'])
})

// --- servedModel capture ---
//
// Trimmed from a real Anthropic Messages API capture taken 2026-07-20
// (scratchpad claude-raw-claude-sonnet-5.json).
const claudeSonnet5Response: Record<string, unknown> = {
  model: 'claude-sonnet-5',
  id: 'msg_011CdCTuzJohRLz3CQVgc6BY',
  type: 'message',
  role: 'assistant',
  stop_reason: 'end_turn',
  content: [
    {
      type: 'server_tool_use',
      id: 'srvtoolu_011USZRBBfog9hQyQC8iDSrY',
      name: 'web_search',
      input: { query: 'best boutique hotels in Example City' },
    },
  ],
}

test('extractServedModel captures the model Claude reported serving', () => {
  expect(extractServedModel(claudeSonnet5Response)).toBe('claude-sonnet-5')
})

test('extractServedModel returns undefined for a whitespace-only model field', () => {
  expect(extractServedModel({ ...claudeSonnet5Response, model: '  ' })).toBeUndefined()
})
