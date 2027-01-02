import { describe, test, expect, vi, afterEach } from 'vitest'

import { claudeAdapter } from '../src/adapter.js'
import {
  CLAUDE_MODELS_REJECTING_FORCED_TOOL_CHOICE,
  CLAUDE_RETRIEVAL_CONTRACT,
  claudeModelRejectsForcedToolChoice,
  executeTrackedQuery,
} from '../src/normalize.js'

// Anthropic documents that Claude Fable 5.2, Claude Mythos 5.2, Claude Opus
// 5.5, Claude Sonnet 5.5, Claude Fable 5.1 and Claude Mythos 5.1 reject forced
// tool use: `tool_choice` `any` / `tool` returns HTTP 400
// ("tool_choice: type "tool" and "any" are not supported for this model.").
// https://platform.claude.com/docs/en/agents-and-tools/tool-use/define-tools#forcing-tool-use
// https://platform.claude.com/docs/en/api/errors#forced-tool-use-not-supported
//
// search-required-v1 guarantees retrieval by forcing `web_search`, so on those
// models it would fail every tracked query. They run under native-auto-v1
// instead (tool offered, Claude decides), and each snapshot records that
// contract so nothing reads the weaker guarantee as the stronger one.

const REJECTS_FORCING = [
  'claude-fable-5-2',
  'claude-mythos-5-2',
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'claude-fable-5-1',
  'claude-mythos-5-1',
] as const

// The nearest neighbours matter most: each rejecting id extends one of these
// as a string prefix (`claude-opus-5` / `claude-opus-5-5`, `claude-sonnet-5` /
// `claude-sonnet-5-5`), and Anthropic documents that Claude Fable 5, Claude
// Opus 5 and Claude Haiku 5.5 still accept forcing.
const ACCEPTS_FORCING = [
  'claude-opus-5',
  'claude-fable-5',
  'claude-mythos-5',
  'claude-sonnet-5',
  'claude-haiku-5-5',
  'claude-sonnet-4-6',
  'claude-opus-4-6',
  'claude-haiku-4-5-20251001',
] as const

const quotaPolicy = { maxConcurrency: 2, maxRequestsPerMinute: 10, maxRequestsPerDay: 1000 }
const QUERY = { query: 'commercial roof restoration', canonicalDomains: ['example.com'], competitorDomains: [] }

const FORCED = { type: 'tool', name: 'web_search' }
const AUTO = { type: 'auto' }

/** Stub the Messages API and capture the request body the SDK sent. */
function captureRequest(content: unknown[]): () => Record<string, unknown> {
  let sent: Record<string, unknown> = {}
  vi.stubGlobal('fetch', async (_url: unknown, init?: { body?: string }) => {
    sent = JSON.parse(init?.body ?? '{}') as Record<string, unknown>
    return new Response(
      JSON.stringify({
        id: 'msg_stub',
        type: 'message',
        role: 'assistant',
        model: typeof sent.model === 'string' ? sent.model : 'unknown',
        content,
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )
  })
  return () => sent
}

const SEARCHED = [
  { type: 'server_tool_use', name: 'web_search', input: { query: 'commercial roof restoration' } },
  {
    type: 'text', text: 'Restoration coats an existing roof.',
    citations: [{ type: 'web_search_result_location', url: 'https://roofingcontractor.example/guide', title: 'Guide' }],
  },
]
const UNSEARCHED = [{ type: 'text', text: 'Restoration coats an existing roof.' }]

function inputFor(model: string | undefined) {
  return { ...QUERY, config: { apiKey: 'k', quotaPolicy, ...(model === undefined ? {} : { model }) } }
}

function adapterConfigFor(model: string) {
  return { provider: 'claude' as const, apiKey: 'k', model, quotaPolicy }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('which models reject forced tool_choice', () => {
  test('the table names exactly the models Anthropic documents, and nothing guessed', () => {
    expect([...CLAUDE_MODELS_REJECTING_FORCED_TOOL_CHOICE].sort()).toEqual([...REJECTS_FORCING].sort())
  })

  test('matching tolerates the case and whitespace a hand-edited config can carry', () => {
    expect(claudeModelRejectsForcedToolChoice('  Claude-Opus-5-5\n')).toBe(true)
    expect(claudeModelRejectsForcedToolChoice('')).toBe(false)
  })
})

describe('model validation, Messages request and recorded retrieval contract', () => {
  // Both request policies go through the SDK in tracked-query-request.test.ts.
  // Check every model against the public request and parser without repeating HTTP.
  test('each model advertises, requests and records its documented search policy', () => {
    for (const { models, contract, choice, warning } of [
      { models: REJECTS_FORCING, contract: 'native-auto-v1', choice: AUTO, warning: true },
      { models: ACCEPTS_FORCING, contract: 'search-required-v1', choice: FORCED, warning: false },
    ]) {
      for (const model of models) {
        const config = adapterConfigFor(model)
        const message = warning
          ? `config valid (${model} rejects forced tool_choice, so tracked queries run under ` +
            'native-auto-v1: web_search is offered but retrieval is not guaranteed)'
          : 'config valid'
        expect(claudeAdapter.validateConfig(config), model).toEqual({ ok: true, provider: 'claude', message, model })
        expect(claudeAdapter.modelRegistry?.validationPattern.test(model), model).toBe(true)
        const request = claudeAdapter.buildTrackedQueryRequest!(QUERY, config)
        expect(request.body, model).toEqual({
          model, tool_choice: choice, max_tokens: 4096,
          tools: [{ type: 'web_search_20250305', name: 'web_search', max_uses: 5 }],
          messages: [{ role: 'user', content: 'commercial roof restoration' }],
        })
        for (const observation of [
          { content: SEARCHED, retrievalStatus: 'used', citedDomains: ['roofingcontractor.example'], searchQueries: ['commercial roof restoration'] },
          { content: UNSEARCHED, retrievalStatus: 'not-used', citedDomains: [], searchQueries: [] },
        ]) {
          const { content, retrievalStatus, citedDomains, searchQueries } = observation
          const raw = claudeAdapter.parseTrackedQueryResponse!({ content }, model)
          expect(raw, model).toMatchObject({ model, retrievalContract: contract, retrievalStatus })
          expect(claudeAdapter.normalizeResult(raw), model).toMatchObject({ retrievalStatus, citedDomains, searchQueries })
        }
      }
    }
  })

  test('the unconfigured default model is still forced to search', async () => {
    const sent = captureRequest(SEARCHED)
    const raw = await executeTrackedQuery(inputFor(undefined))
    expect(CLAUDE_RETRIEVAL_CONTRACT).toBe('search-required-v1')
    expect(sent().model).toBe('claude-sonnet-4-6')
    expect(sent().tool_choice).toEqual(FORCED)
    expect(raw.retrievalContract).toBe('search-required-v1')
  })

  test('the contract follows the model actually sent, not a rejected config string', async () => {
    // A non-claude name falls back to the default model, which accepts forcing.
    const sent = captureRequest(SEARCHED)
    const raw = await executeTrackedQuery(inputFor('gpt-5.4'))
    expect(sent().model).toBe('claude-sonnet-4-6')
    expect(sent().tool_choice).toEqual(FORCED)
    expect(raw.retrievalContract).toBe('search-required-v1')
  })
})
