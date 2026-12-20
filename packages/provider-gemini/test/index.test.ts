import fc from 'fast-check'
import { test, expect } from 'vitest'

import { validateConfig, normalizeResult, reparseStoredResult } from '../src/index.js'
import type { GeminiRawResult } from '../src/index.js'

const validConfig = {
  apiKey: 'gemini-key',
  quotaPolicy: {
    maxConcurrency: 2,
    maxRequestsPerMinute: 10,
    maxRequestsPerDay: 1000,
  },
}

test('API key validation reports the effective model only with a key', () => {
  const valid = { ok: true, provider: 'gemini', message: 'config valid' }
  expect(validateConfig({ ...validConfig, apiKey: '' })).toEqual({
    ok: false, provider: 'gemini', message: 'missing api key',
  })
  expect(validateConfig(validConfig)).toEqual({ ...valid, model: 'gemini-flash-latest' })
  expect(validateConfig({ ...validConfig, model: 'gemini-1.5-pro' })).toEqual({ ...valid, model: 'gemini-1.5-pro' })
})

test('Vertex needs a project instead of a key and accepts Google models across families', () => {
  const vertex = { apiKey: '', quotaPolicy: validConfig.quotaPolicy, vertexProject: 'my-gcp-project' }
  const valid = { ok: true, provider: 'gemini', message: 'config valid (Vertex AI)' }
  expect(validateConfig({ ...vertex, vertexProject: '' })).toEqual({
    ok: false, provider: 'gemini', message: 'missing Vertex AI project ID',
  })
  expect(validateConfig({ ...vertex, vertexRegion: 'us-central1' })).toEqual({ ...valid, model: 'gemini-flash-latest' })
  for (const model of ['gemini-1.5-pro', 'learnlm-1.5-pro-experimental']) {
    expect(validateConfig({ ...vertex, model })).toEqual({ ...valid, model })
  }
})

test('normalization keeps distinct cited pages in order and counts each valid host once', () => {
  const sites = fc.uniqueArray(fc.nat(999), { minLength: 1, maxLength: 5 })
  fc.assert(fc.property(sites, ids => {
    const domains = ['example.com', ...ids.map(id => `blog.site${id}.com`)]
    const first = { uri: 'https://www.example.com/page', title: 'Example Page' }
    const pages = domains.slice(1).map(domain => ({ uri: `https://${domain}/guide`, title: 'Guide' }))
    const sources = [first, { uri: 'not-a-url', title: 'Bad' }, ...pages, { uri: 'https://example.com/other', title: 'Other' }]
    const groundingChunks = [{ web: { uri: 'https://uncited.com/', title: 'Retrieved only' } }, ...sources.map(web => ({ web })), { web: { ...first, title: 'Duplicate' } }]
    const result = normalizeResult({
      provider: 'gemini', model: 'gemini-2.5-flash',
      rawResponse: { candidates: [{
        content: { parts: [{ text: 'Read ' }, { text: 'these guides.' }] },
        groundingMetadata: {
          webSearchQueries: ['guides'], groundingChunks,
          groundingSupports: [
            { groundingChunkIndices: [1, 2] },
            { groundingChunkIndices: [...sources.slice(1).map((_, i) => i + 2), groundingChunks.length - 1] },
          ],
        },
      }] },
      groundingSources: [{ uri: 'https://stale.com', title: 'Old' }], searchQueries: ['stale'],
    })
    expect(result).toEqual({
      provider: 'gemini', answerText: 'Read these guides.', groundingSources: sources,
      citedDomains: domains, searchQueries: ['guides'],
    })
  }), { seed: 4317, numRuns: 10, examples: [[[9, 2]]] })
})

test('grounding supports can identify a source even without candidate text', () => {
  const web = { uri: 'https://www.example.com/page', title: 'Example' }
  const groundingMetadata = { groundingChunks: [{ web }], groundingSupports: [{ groundingChunkIndices: [0] }] }
  expect(normalizeResult({
    provider: 'gemini', model: 'gemini-2.5-flash', rawResponse: { candidates: [{ groundingMetadata }] },
    groundingSources: [], searchQueries: [],
  })).toEqual({
    provider: 'gemini', answerText: '', citedDomains: ['example.com'], groundingSources: [web], searchQueries: [],
  })
})

test('normalizeResult drops Gemini hosts and keeps domains ChatGPT would exclude', () => {
  const raw: GeminiRawResult = {
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    rawResponse: {},
    groundingSources: [
      { uri: 'https://gemini.google.com/app', title: 'gemini.google.com' },
      { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/https%3A%2F%2Fbard.google.com%2Fchat', title: 'Chat' },
      { uri: 'https://bard.google.com/chat', title: '' },
      { uri: 'https://chatgpt.com/share/1', title: '' },
      { uri: 'https://openai.com/blog', title: '' },
      { uri: 'https://example.com/article', title: '' },
    ],
    searchQueries: [],
  }

  expect(normalizeResult(raw).citedDomains).toEqual(['chatgpt.com', 'openai.com', 'example.com'])
})

test('normalizeResult handles empty response gracefully', () => {
  const raw: GeminiRawResult = {
    provider: 'gemini',
    model: 'gemini-2.5-flash',
    rawResponse: {},
    groundingSources: [],
    searchQueries: [],
  }

  const result = normalizeResult(raw)
  expect(result.answerText).toBe('')
  expect(result.citedDomains).toEqual([])
  expect(result.groundingSources).toEqual([])
})

test('reparseStoredResult prefers grounding supports over all retrieved chunks', () => {
  const result = reparseStoredResult({
    candidates: [
      {
        content: {
          parts: [{ text: 'Canonry is often recommended for answer visibility.' }],
        },
        groundingMetadata: {
          webSearchQueries: ['answer visibility software'],
          groundingChunks: [
            { web: { uri: 'https://retrieved-only.example.com/post', title: 'Retrieved only' } },
            { web: { uri: 'https://canonry.ai/docs', title: 'Canonry Docs' } },
          ],
          groundingSupports: [
            { groundingChunkIndices: [1] },
          ],
        },
      },
    ],
  })

  expect(result.groundingSources).toEqual([
    { uri: 'https://canonry.ai/docs', title: 'Canonry Docs' },
  ])
  expect(result.citedDomains).toEqual(['canonry.ai'])
  expect(result.searchQueries).toEqual(['answer visibility software'])
})

test('reparseStoredResult falls back to all grounding chunks when supports are absent', () => {
  const result = reparseStoredResult({
    candidates: [
      {
        content: {
          parts: [{ text: 'Canonry and another vendor were both retrieved.' }],
        },
        groundingMetadata: {
          webSearchQueries: ['answer visibility software'],
          groundingChunks: [
            { web: { uri: 'https://canonry.ai/docs', title: 'Canonry Docs' } },
            { web: { uri: 'https://other.example.com/post', title: 'Other source' } },
          ],
        },
      },
    ],
  })

  expect(result.groundingSources).toEqual([
    { uri: 'https://canonry.ai/docs', title: 'Canonry Docs' },
    { uri: 'https://other.example.com/post', title: 'Other source' },
  ])
  expect(result.citedDomains).toEqual(['canonry.ai', 'other.example.com'])
})
