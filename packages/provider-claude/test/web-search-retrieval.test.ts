import { test, expect, vi, afterEach } from 'vitest'

import { claudeAdapter } from '../src/adapter.js'

const quotaPolicy = { maxConcurrency: 2, maxRequestsPerMinute: 10, maxRequestsPerDay: 1000 }
const CONFIG = { provider: 'claude' as const, apiKey: 'k', model: 'claude-sonnet-5', quotaPolicy }
const QUERY = { query: 'commercial roof restoration', canonicalDomains: ['example.com'], competitorDomains: [] }

afterEach(() => { vi.unstubAllGlobals() })

/** A minimal Messages payload whose content blocks are supplied by the caller. */
function message(content: unknown[], model: string): Record<string, unknown> {
  return {
    id: 'msg_stub',
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: 'end_turn',
    usage: { input_tokens: 1, output_tokens: 1 },
  }
}

const searchCall = {
  type: 'server_tool_use',
  id: 'srvtoolu_1',
  name: 'web_search',
  input: { query: 'commercial roof restoration' },
}

const searchResult = {
  type: 'web_search_tool_result',
  tool_use_id: 'srvtoolu_1',
  content: [{ type: 'web_search_result', url: 'https://roofingcontractor.example/guide', title: 'Guide' }],
}

const answer = { type: 'text', text: 'Restoration coats an existing roof.' }

// A completed unsearched answer and a searched but uncited answer have
// identical prose and sources. Retrieval must distinguish them in both policies.
test.each([
  { model: 'claude-sonnet-5', contract: 'search-required-v1', content: [searchCall, searchResult, answer], status: 'used', queries: ['commercial roof restoration'] },
  { model: 'claude-sonnet-5', contract: 'search-required-v1', content: [answer], status: 'not-used', queries: [] },
  { model: 'claude-opus-5-5', contract: 'native-auto-v1', content: [answer], status: 'not-used', queries: [] },
  { model: 'claude-sonnet-5', contract: 'search-required-v1', content: [], status: 'unknown', queries: [] },
  { model: 'claude-sonnet-5', contract: 'search-required-v1', content: [{ ...searchCall, input: {} }, searchResult], status: 'used', queries: [] },
])('$model records $status with searches $queries', async ({ model, contract, content, status, queries }) => {
  const response = message(content, model)
  vi.stubGlobal('fetch', async () => Response.json(response))
  const raw = await claudeAdapter.executeTrackedQuery(QUERY, { ...CONFIG, model })
  expect(raw).toMatchObject({ model, retrievalStatus: status, retrievalContract: contract })
  expect(claudeAdapter.normalizeResult(raw)).toEqual({
    provider: 'claude', retrievalStatus: status, citedDomains: [], groundingSources: [], searchQueries: queries,
    answerText: content.some(block => block.type === 'text') ? 'Restoration coats an existing roof.' : '',
  })
})
