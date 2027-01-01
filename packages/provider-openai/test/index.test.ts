import fc from 'fast-check'
import { test, expect } from 'vitest'

import { validateConfig, normalizeResult, reparseStoredResult, OPENAI_RETRIEVAL_CONTRACT } from '../src/index.js'
import type { OpenAIRawResult } from '../src/index.js'

/** What executeTrackedQuery recorded live; normalizeResult re-derives the status from output. */
const RECORDED_RETRIEVAL = { retrievalStatus: 'unknown', retrievalContract: OPENAI_RETRIEVAL_CONTRACT } as const

const validConfig = {
  apiKey: 'openai-key',
  quotaPolicy: {
    maxConcurrency: 2,
    maxRequestsPerMinute: 10,
    maxRequestsPerDay: 1000,
  },
}

test('API key validation reports the effective model only with a key', () => {
  const valid = { ok: true, provider: 'openai', message: 'config valid' }
  expect(validateConfig({ ...validConfig, apiKey: '' })).toEqual({
    ok: false, provider: 'openai', message: 'missing api key',
  })
  expect(validateConfig(validConfig)).toEqual({ ...valid, model: 'gpt-5.4' })
  expect(validateConfig({ ...validConfig, model: 'gpt-4o-mini' })).toEqual({ ...valid, model: 'gpt-4o-mini' })
})

test('normalization keeps distinct cited pages in order and counts each valid host once', () => {
  const sites = fc.uniqueArray(fc.nat(999), { minLength: 1, maxLength: 5 })
  fc.assert(fc.property(sites, ids => {
    const domains = ['example.com', ...ids.map(id => `blog.site${id}.com`)]
    const first = { uri: 'https://www.example.com/page', title: 'Example Page' }
    const pages = domains.slice(1).map(domain => ({ uri: `https://${domain}/guide`, title: 'Guide' }))
    const sources = [first, { uri: 'not-a-url', title: 'Bad' }, ...pages, { uri: 'https://example.com/other', title: 'Other' }]
    const annotation = ({ uri, title }: typeof first) => ({ type: 'url_citation', url: uri, title })
    const result = normalizeResult({
      provider: 'openai', model: 'gpt-4o', ...RECORDED_RETRIEVAL,
      rawResponse: { output: [
        { type: 'message', content: [
          { type: 'output_text', text: 'Read ', annotations: [annotation(first)] },
          { type: 'output_text', text: 'these guides.', annotations: [...sources.slice(1).map(annotation), annotation({ ...first, title: 'Duplicate' })] },
        ] },
        { type: 'web_search_call', action: { type: 'search', query: 'guides' } },
      ] },
      groundingSources: [{ uri: 'https://stale.com', title: 'Old' }], searchQueries: ['stale'],
    })
    expect(result).toEqual({
      provider: 'openai', answerText: 'Read these guides.', groundingSources: sources,
      citedDomains: domains, searchQueries: ['guides'], retrievedSources: null, retrievalStatus: 'used',
    })
  }), { seed: 4317, numRuns: 10, examples: [[[9, 2]]] })
})

test('normalizeResult handles empty response gracefully', () => {
  const raw: OpenAIRawResult = {
    provider: 'openai',
    ...RECORDED_RETRIEVAL,
    model: 'gpt-4o',
    rawResponse: {},
    groundingSources: [],
    searchQueries: [],
  }

  const result = normalizeResult(raw)
  expect(result.answerText).toBe('')
  expect(result.citedDomains).toEqual([])
  expect(result.groundingSources).toEqual([])
  // No output to read, so the recorded observation stands; it is never upgraded to not-used.
  expect(result.retrievalStatus).toBe('unknown')
})

test('reparseStoredResult extracts search queries from web_search_call actions', () => {
  const result = reparseStoredResult({
    output: [
      {
        type: 'web_search_call',
        action: {
          type: 'search',
          query: 'best crm software',
          queries: ['best crm software', 'crm comparison'],
        },
      },
    ],
  })

  expect(result.searchQueries).toEqual(['best crm software', 'crm comparison'])
})

test('reparseStoredResult uses final url citations instead of web_search_call sources', () => {
  const result = reparseStoredResult({
    output: [
      {
        type: 'web_search_call',
        action: {
          type: 'search',
          queries: ['canonry pricing'],
          sources: [
            { type: 'url', url: 'https://retrieved-only.example.com/post' },
            { type: 'url', url: 'https://canonry.ai/pricing' },
          ],
        },
      },
      {
        type: 'message',
        content: [
          {
            type: 'output_text',
            text: 'Canonry publishes pricing guidance.',
            annotations: [
              {
                type: 'url_citation',
                url: 'https://canonry.ai/pricing',
                title: 'Canonry pricing',
              },
            ],
          },
        ],
      },
    ],
  })

  expect(result.groundingSources).toEqual([
    { uri: 'https://canonry.ai/pricing', title: 'Canonry pricing' },
  ])
  expect(result.citedDomains).toEqual(['canonry.ai'])
  expect(result.searchQueries).toEqual(['canonry pricing'])
})

test('normalizeResult prefers reparsed citations over stale extracted fields when response content is present', () => {
  const raw: OpenAIRawResult = {
    provider: 'openai',
    ...RECORDED_RETRIEVAL,
    model: 'gpt-5.4',
    rawResponse: {
      output: [
        {
          type: 'message',
          content: [
            {
              type: 'output_text',
              text: 'Canonry publishes pricing guidance.',
              annotations: [
                {
                  type: 'url_citation',
                  url: 'https://canonry.ai/pricing',
                  title: 'Canonry pricing',
                },
              ],
            },
          ],
        },
      ],
    },
    groundingSources: [
      { uri: 'https://retrieved-only.example.com/post', title: 'Retrieved only' },
    ],
    searchQueries: ['stale query'],
  }

  const result = normalizeResult(raw)
  expect(result.groundingSources).toEqual([
    { uri: 'https://canonry.ai/pricing', title: 'Canonry pricing' },
  ])
  expect(result.citedDomains).toEqual(['canonry.ai'])
  expect(result.searchQueries).toEqual([])
})
