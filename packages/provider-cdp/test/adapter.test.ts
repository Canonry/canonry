import { describe, it, expect } from 'vitest'
import { cdpChatgptAdapter } from '../src/adapter.js'
import type { ProviderConfig } from '@canonry/canonry-contracts'

const baseConfig = (overrides: Partial<ProviderConfig> = {}): ProviderConfig => ({
  provider: 'cdp:chatgpt',
  quotaPolicy: { maxConcurrency: 1, maxRequestsPerMinute: 4, maxRequestsPerDay: 200 },
  ...overrides,
})

describe('cdpChatgptAdapter.name', () => {
  it('is cdp:chatgpt', () => {
    expect(cdpChatgptAdapter.name).toBe('cdp:chatgpt')
  })
})

describe('cdpChatgptAdapter.validateConfig', () => {
  it('returns ok: false when cdpEndpoint is not set', () => {
    const result = cdpChatgptAdapter.validateConfig(baseConfig())
    expect(result.ok).toBe(false)
    expect(result.provider).toBe('cdp:chatgpt')
    expect(result.message).toMatch(/not configured/i)
  })

  it('returns ok: false when cdpEndpoint is empty string', () => {
    const result = cdpChatgptAdapter.validateConfig(baseConfig({ cdpEndpoint: '' }))
    expect(result.ok).toBe(false)
  })

  it('returns ok: true with a full ws:// endpoint', () => {
    const result = cdpChatgptAdapter.validateConfig(baseConfig({ cdpEndpoint: 'ws://localhost:9222' }))
    expect(result.ok).toBe(true)
    expect(result.provider).toBe('cdp:chatgpt')
    expect(result.message).toContain('ws://localhost:9222')
  })

  it('returns ok: true with a plain host:port endpoint', () => {
    const result = cdpChatgptAdapter.validateConfig(baseConfig({ cdpEndpoint: 'localhost:9222' }))
    expect(result.ok).toBe(true)
  })

  it('returns ok: true with a remote host', () => {
    const result = cdpChatgptAdapter.validateConfig(baseConfig({ cdpEndpoint: 'ws://my-host.tailnet:9333' }))
    expect(result.ok).toBe(true)
    expect(result.message).toContain('my-host.tailnet')
  })
})

describe('cdpChatgptAdapter.generateText', () => {
  it('throws — browser providers do not support generateText', async () => {
    await expect(
      cdpChatgptAdapter.generateText('test prompt', baseConfig({ cdpEndpoint: 'ws://localhost:9222' })),
    ).rejects.toThrow()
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
      groundingSources: [{ uri: 'not-a-url', title: 'other.org - Coffee in Brooklyn' }],
      searchQueries: ['best coffee NYC'],
    })
    expect(result.citedDomains).toEqual(['other.org'])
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
