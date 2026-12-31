import { describe, expect, it } from 'vitest'
import {
  ANSWER_ENGINE_IDENTITIES,
  aiReferralEngineSchema,
  engineReaders,
  openRouterReader,
  PROVIDER_NAMES,
  SWEEP_PROVIDER_IDS,
} from '../src/index.js'

describe('ANSWER_ENGINE_IDENTITIES', () => {
  it('maps every engine id to its operator and the sweep providers that answer as it', () => {
    const mapping = Object.fromEntries(aiReferralEngineSchema.options.map((engine) => {
      const identity = ANSWER_ENGINE_IDENTITIES[engine]
      return [engine, { engine: identity.engine, operator: identity.operator, sweepProviders: [...identity.sweepProviders] }]
    }))
    expect(mapping).toEqual({
      chatgpt: { engine: 'chatgpt', operator: 'OpenAI', sweepProviders: ['openai', 'cdp:chatgpt', 'cloro:chatgpt', 'dataforseo:chatgpt'] },
      perplexity: { engine: 'perplexity', operator: 'Perplexity', sweepProviders: ['perplexity'] },
      gemini: { engine: 'gemini', operator: 'Google', sweepProviders: ['gemini', 'cloro:gemini', 'dataforseo:gemini'] },
      claude: { engine: 'claude', operator: 'Anthropic', sweepProviders: ['claude'] },
      copilot: { engine: 'copilot', operator: 'Microsoft', sweepProviders: [] },
      grok: { engine: 'grok', operator: 'xAI', sweepProviders: [] },
      deepseek: { engine: 'deepseek', operator: 'DeepSeek', sweepProviders: [] },
      'meta-ai': { engine: 'meta-ai', operator: 'Meta', sweepProviders: ['muse'] },
      phind: { engine: 'phind', operator: 'Phind', sweepProviders: [] },
      'you-com': { engine: 'you-com', operator: 'You.com', sweepProviders: [] },
    })
    expect(Object.keys(ANSWER_ENGINE_IDENTITIES).sort()).toEqual([...aiReferralEngineSchema.options].sort())
  })

  it('gives each provider and each operator to one engine at most, so two engines never share an answer or a hit', () => {
    const identities = Object.values(ANSWER_ENGINE_IDENTITIES)
    const providers = identities.flatMap((identity) => identity.sweepProviders)
    expect(new Set(providers).size).toBe(providers.length)
    const operators = identities.map((identity) => identity.operator.toLowerCase())
    expect(new Set(operators).size).toBe(operators.length)
  })

  it('maps sweep providers and four answer-service routes, and leaves exactly local and openrouter to no engine', () => {
    const mapped = new Set<string>(Object.values(ANSWER_ENGINE_IDENTITIES).flatMap((identity) => identity.sweepProviders))
    // The answer-services package checks these routes against the registered ones.
    expect([...mapped].filter((provider) => !(SWEEP_PROVIDER_IDS as readonly string[]).includes(provider))).toEqual(['cloro:chatgpt', 'dataforseo:chatgpt', 'cloro:gemini', 'dataforseo:gemini'])
    // A new provider fails here until someone decides which engine it answers as.
    expect(PROVIDER_NAMES.filter((provider) => !mapped.has(provider))).toEqual(['local', 'openrouter'])
  })

  it('finds the providers that can stand in for an engine, also for a surface that is no engine', () => {
    const connected = ['openai', 'gemini', 'cdp:chatgpt', 'cloro:aimode', 'cloro:bing-aimode', 'dataforseo:aimode', 'dataforseo:chatgpt', 'openrouter:openai/gpt', 'openrouter:google/gemini', 'exa:standard', 'parallel:standard', 'local']
    expect(engineReaders('openai', connected)).toEqual(['cdp:chatgpt', 'dataforseo:chatgpt', 'openrouter:openai/gpt'])
    expect(engineReaders('openrouter:google/gemini', connected)).toEqual(['gemini'])
    expect(engineReaders('dataforseo:aimode', connected)).toEqual(['cloro:aimode'])
    for (const provider of ['cloro:bing-aimode', 'openrouter:mistralai/large', 'exa:standard', 'local']) expect(engineReaders(provider, connected)).toEqual([])
  })

  it('keeps the current model on OpenRouter where it is listed, else takes the recommended one', () => {
    const listed = ['openai/gpt-5.4', 'openai/gpt-6-luna', 'anthropic/claude-sonnet-4.5', 'mistralai/large']
    expect(openRouterReader('openai', 'gpt-5.4', listed)).toBe('openrouter:openai/gpt-5.4')
    expect(openRouterReader('claude', 'claude-sonnet-4-5-20250929', listed)).toBe('openrouter:anthropic/claude-sonnet-4.5')
    expect(openRouterReader('openai', 'gpt-4.1', listed)).toBe('openrouter:openai/gpt-6-luna')
    expect(openRouterReader('cloro:chatgpt', null, listed)).toBe('openrouter:openai/gpt-6-luna')
    // Nothing listed for the engine, a surface no model answers, and a route that is there already.
    for (const [provider, model] of [['gemini', 'gemini-3'], ['cloro:aimode', null], ['muse', 'muse-spark'], ['openrouter:openai/gpt-5.4', null]] as const) expect(openRouterReader(provider, model, listed)).toBeNull()
  })
})
