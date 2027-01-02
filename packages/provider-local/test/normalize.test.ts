import fc from 'fast-check'
import { describe, it, expect } from 'vitest'
import { normalizeResult, validateConfig } from '../src/normalize.js'
import type { LocalRawResult } from '../src/types.js'

it('requires a local base URL and accepts a runtime without an API key', () => {
  const quotaPolicy = { maxConcurrency: 2, maxRequestsPerMinute: 10, maxRequestsPerDay: 1000 }
  expect(validateConfig({ quotaPolicy, baseUrl: '' })).toEqual({
    ok: false, provider: 'local', message: 'missing base URL',
  })
  expect(validateConfig({ quotaPolicy, baseUrl: 'http://localhost:11434/v1' })).toEqual({
    ok: true, provider: 'local', message: 'config valid', model: 'llama3',
  })
})

describe('normalizeResult', () => {
  it('never treats domains, URLs or Markdown in the answer as grounding sources', () => {
    const mentions = fc.array(fc.constantFrom('canonry.io', 'example.com', 'https://test.org', '[Guide](https://guide.com)'), { minLength: 1, maxLength: 6 })
    fc.assert(fc.property(mentions, links => {
      const answerText = `Read ${links.join(' and ')}`
      expect(normalizeResult({
        provider: 'local', model: 'llama3', rawResponse: { choices: [{ message: { content: answerText } }] },
        groundingSources: [], searchQueries: [],
      })).toEqual({ provider: 'local', answerText, groundingSources: [], citedDomains: [], searchQueries: [] })
    }), { seed: 11434, numRuns: 10, examples: [[['canonry.io']], [['example.com', 'https://test.org']]] })
  })

  it('derives cited domains only from structured grounding sources', () => {
    const raw: LocalRawResult = {
      provider: 'local',
      model: 'llama3',
      rawResponse: { choices: [{ message: { content: 'See the sources.' } }] },
      groundingSources: [
        { uri: 'https://www.example.com/article', title: 'Example' },
        { uri: 'https://docs.example.com/guide', title: 'Guide' },
      ],
      searchQueries: [],
    }
    const normalized = normalizeResult(raw)
    expect(normalized.citedDomains).toEqual(['example.com', 'docs.example.com'])
    expect(normalized.groundingSources).toEqual(raw.groundingSources)
  })
})
