import { describe, it, expect } from 'vitest'
import { chatgptTarget } from '../src/targets/chatgpt.js'
import type CDP from 'chrome-remote-interface'

// Build a simple mock CDP.Client
function makeMockClient(evalResult: unknown): CDP.Client {
  return {
    Runtime: {
      evaluate: async () => ({ result: { value: evalResult } }),
    },
  } as unknown as CDP.Client
}

it('targets the ChatGPT site and supplies a screenshot selector', () => {
  expect(chatgptTarget.name).toBe('chatgpt')
  expect(chatgptTarget.baseUrl).toBe('https://chatgpt.com')
  expect(chatgptTarget.responseSelector.trim()).not.toBe('')
})

// ─── extractAnswer ────────────────────────────────────────────────────────────

describe('chatgptTarget.extractAnswer', () => {
  it('returns the answer text when Runtime.evaluate resolves a non-empty string', async () => {
    const client = makeMockClient('Paris is the capital of France.')
    const text = await chatgptTarget.extractAnswer(client)
    expect(text).toBe('Paris is the capital of France.')
  })

  it.each(['', null, undefined])('rejects missing answer %s', async value => {
    await expect(chatgptTarget.extractAnswer(makeMockClient(value))).rejects.toMatchObject({
      code: 'CDP_TARGET_SELECTOR_FAILED',
    })
  })
})

// ─── extractCitations ─────────────────────────────────────────────────────────

describe('chatgptTarget.extractCitations', () => {
  it('returns an empty array when no citations are found', async () => {
    const client = makeMockClient([])
    const citations = await chatgptTarget.extractCitations(client)
    expect(citations).toEqual([])
  })

  it('returns grounding sources returned by Runtime.evaluate', async () => {
    const sources = [
      { uri: 'https://example.com/article', title: 'Example Article' },
      { uri: 'https://other.org/page', title: 'Other Page' },
    ]
    const client = makeMockClient(sources)
    const citations = await chatgptTarget.extractCitations(client)
    expect(citations).toEqual(sources)
  })

  it('returns empty array when Runtime.evaluate returns null', async () => {
    const client = makeMockClient(null)
    const citations = await chatgptTarget.extractCitations(client)
    expect(citations).toEqual([])
  })
})
