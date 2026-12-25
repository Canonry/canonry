import fc from 'fast-check'
import { describe, it, expect } from 'vitest'
import { cdpChatgptAdapter } from '../src/adapter.js'
import type { ProviderConfig } from '@canonry/canonry-contracts'

const baseConfig = (overrides: Partial<ProviderConfig> = {}): ProviderConfig => ({
  provider: 'cdp:chatgpt',
  quotaPolicy: { maxConcurrency: 1, maxRequestsPerMinute: 4, maxRequestsPerDay: 200 },
  ...overrides,
})

it('requires a CDP endpoint and reports the exact configured host and port', () => {
  expect(cdpChatgptAdapter.name).toBe('cdp:chatgpt')
  for (const config of [baseConfig(), baseConfig({ cdpEndpoint: '' })]) {
    expect(cdpChatgptAdapter.validateConfig(config)).toMatchObject({
      ok: false, provider: 'cdp:chatgpt', message: expect.stringMatching(/not configured/i),
    })
  }
  const endpoint = fc.tuple(fc.constantFrom('', 'ws://', 'wss://'), fc.constantFrom('localhost', 'my-host.tailnet'), fc.integer({ min: 1, max: 65535 }))
  fc.assert(fc.property(endpoint, ([scheme, host, port]) => {
    const cdpEndpoint = `${scheme}${host}:${port}`
    expect(cdpChatgptAdapter.validateConfig(baseConfig({ cdpEndpoint }))).toEqual({
      ok: true, provider: 'cdp:chatgpt', message: `CDP endpoint: ${cdpEndpoint}`,
    })
  }), {
    seed: 9333, numRuns: 10,
    examples: [[['ws://', 'localhost', 9222]], [['', 'localhost', 9222]], [['ws://', 'my-host.tailnet', 9333]]],
  })
})

describe('cdpChatgptAdapter.generateText', () => {
  it('throws — browser providers do not support generateText', async () => {
    await expect(
      cdpChatgptAdapter.generateText!('test prompt', baseConfig({ cdpEndpoint: 'ws://localhost:9222' })),
    ).rejects.toThrow('generateText is not supported for browser-based CDP providers')
  })
})

describe('cdpChatgptAdapter.normalizeResult', () => {
  const browser = {
    provider: 'cdp:chatgpt',
    model: 'chatgpt-web',
    retrievalStatus: 'unknown',
    retrievalContract: 'native-auto-v1',
  } as const

  it('keeps the browser evidence while deduplicating cited hosts and excluding engine links', () => {
    const groundingSources = [
      { uri: 'https://www.example.com/coffee', title: 'NYC Coffee Guide' },
      { uri: 'https://example.com/reviews', title: 'Coffee reviews' },
      { uri: 'https://chatgpt.com/share/1', title: 'ChatGPT' },
      { uri: 'https://openai.com/blog', title: 'OpenAI' },
      { uri: 'https://blog.test.org/article', title: 'Test Blog' },
    ]
    const result = cdpChatgptAdapter.normalizeResult({
      ...browser,
      rawResponse: { answerText: 'Try these coffee guides.', groundingSources },
      groundingSources,
      searchQueries: ['best coffee NYC'],
    })

    expect(result.groundingSources).toHaveLength(5)
    expect(result).toMatchObject({
      provider: 'cdp:chatgpt',
      answerText: 'Try these coffee guides.',
      citedDomains: ['example.com', 'blog.test.org'],
      groundingSources: expect.arrayContaining(groundingSources),
      searchQueries: ['best coffee NYC'],
      retrievalStatus: 'unknown',
    })
  })

  it('recovers a cited host from the source title when the URI is invalid', () => {
    const result = cdpChatgptAdapter.normalizeResult({
      ...browser,
      rawResponse: { answerText: 'Try this guide.' },
      groundingSources: [
        { uri: 'not-a-url', title: 'brooklyn-coffee.org - Coffee in Brooklyn' },
        { uri: 'not-a-url', title: 'openai.com - ChatGPT' },
      ],
      searchQueries: ['best coffee NYC'],
    })
    expect(result.citedDomains).toEqual(['brooklyn-coffee.org'])
  })

  it('preserves answer text without sources and defaults missing text to empty', () => {
    const raw = { ...browser, groundingSources: [], searchQueries: ['capital of France'] }
    expect(cdpChatgptAdapter.normalizeResult({
      ...raw, rawResponse: { answerText: 'Paris is the capital.', groundingSources: [] },
    })).toMatchObject({ answerText: 'Paris is the capital.', citedDomains: [] })
    expect(cdpChatgptAdapter.normalizeResult({ ...raw, rawResponse: {} })).toMatchObject({
      answerText: '', citedDomains: [],
    })
  })
})
