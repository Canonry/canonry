import { afterEach, describe, expect, it, vi } from 'vitest'
import { LLM_CAPABILITIES, LlmCapabilities, RETIRED_AGENT_PROVIDER_IDS, type AgentProviderId } from '@canonry/canonry-contracts'
import { builtinModels } from '@earendil-works/pi-ai/providers/all'
import {
  agentProviderApiKeyEnvVar,
  agentProvidersByPriority,
  buildAgentProvidersResponse,
  coerceAgentProvider,
  resolveApiKeyFor,
  resolveApiKeySource,
  resolveModelForCapability,
  resolveModelForProvider,
} from '../src/agent/providers.js'
import { aeroModels } from '../src/agent/pi-models.js'

// Public defaults in auto-detection order. The vendor is the identifier
// pi-ai hands back when it requests a key for a resolved model.
const defaults = {
  claude: ['anthropic', 'claude-haiku-5-5', 'ANTHROPIC_API_KEY'],
  openai: ['openai', 'gpt-6-luna', 'OPENAI_API_KEY'],
  gemini: ['google', 'gemini-3.5-flash-lite', 'GEMINI_API_KEY'],
  zai: ['zai', 'glm-5.3-flash', 'ZAI_API_KEY'],
  openrouter: ['openrouter', 'openai/gpt-6-luna', 'OPENROUTER_API_KEY'],
} as const satisfies Record<AgentProviderId, readonly [string, string, string]>

afterEach(() => { vi.unstubAllEnvs() })

describe('Aero provider selection', () => {
  it('offers the resolved low-cost model first for each provider and works offline', () => {
    const bundled = builtinModels()
    const { providers } = buildAgentProvidersResponse({}, { models: true })
    expect(providers.map(p => p.id).sort()).toEqual(Object.keys(defaults).sort())
    expect(agentProvidersByPriority()).toEqual(Object.keys(defaults))
    for (const option of providers) {
      const [vendor, id] = defaults[option.id]
      expect(option.label.trim()).not.toBe('')
      expect(option.defaultModel).toBe(id)
      const choices = option.models!.map(model => model.id)
      expect(choices[0]).toBe(id)
      expect(choices.length).toBeLessThanOrEqual(4)
      expect(new Set(choices).size).toBe(choices.length)
      for (const choice of choices) expect(bundled.getModel(vendor, choice), choice).toBeDefined()
      for (const capability of LLM_CAPABILITIES) {
        expect(resolveModelForCapability(option.id, capability), capability).toMatchObject({ id, provider: vendor })
      }
    }
  })

  it('honors a non-default model and refuses unknown IDs', () => {
    expect(resolveModelForProvider('claude', 'claude-sonnet-5-5').id).toBe('claude-sonnet-5-5')
    expect(resolveModelForCapability('claude', LlmCapabilities.analyze, 'claude-opus-5-5').id).toBe('claude-opus-5-5')
    expect(() => resolveModelForProvider('claude', 'not-a-model')).toThrow(/not-a-model.*anthropic/)
  })

  it('uses each provider’s documented environment variable until a configured key overrides it', () => {
    vi.stubEnv('ANTHROPIC_OAUTH_TOKEN', undefined)
    for (const [,, name] of Object.values(defaults)) vi.stubEnv(name, 'env-' + name)
    for (const provider of agentProvidersByPriority()) {
      const [vendor,, name] = defaults[provider]
      expect(coerceAgentProvider(provider)).toBe(provider)
      expect(agentProviderApiKeyEnvVar(provider)).toBe(name)
      expect(resolveApiKeySource(provider, {})).toEqual({ key: 'env-' + name, source: 'env' })
      const config = { providers: { [provider]: { apiKey: 'from-config' } } }
      expect(resolveApiKeySource(provider, config)).toEqual({ key: 'from-config', source: 'config' })
      expect(resolveApiKeyFor(vendor, config)).toBe('from-config')
    }
    expect(coerceAgentProvider(undefined)).toBeUndefined()
    expect(coerceAgentProvider('unknown')).toBeUndefined()
    expect(resolveApiKeyFor('unknown', {})).toBeUndefined()
  })

  it('reports missing keys and selects the highest priority configured provider', () => {
    vi.stubEnv('ANTHROPIC_OAUTH_TOKEN', undefined)
    for (const [,, name] of Object.values(defaults)) vi.stubEnv(name, undefined)
    const empty = buildAgentProvidersResponse({})
    expect(empty.defaultProvider).toBeNull()
    for (const option of empty.providers) expect(option).toMatchObject({ configured: false, keySource: null })

    const providers = { zai: { apiKey: 'zai-key' }, openai: { apiKey: 'openai-key' } }
    const configured = buildAgentProvidersResponse({ providers })
    expect(configured.defaultProvider).toBe('openai')
    expect(configured.providers.find(p => p.id === 'openai')).toMatchObject({ configured: true, keySource: 'config' })
  })

  it('ignores both the key and the pinned model of a retired provider', () => {
    vi.stubEnv('ANTHROPIC_OAUTH_TOKEN', undefined)
    for (const [,, name] of Object.values(defaults)) vi.stubEnv(name, undefined)
    for (const retired of RETIRED_AGENT_PROVIDER_IDS) {
      const providers = { [retired]: { apiKey: 'stale' }, zai: { apiKey: 'cfg' } }
      expect(coerceAgentProvider(retired)).toBeUndefined()
      expect(resolveApiKeySource(retired, { providers })).toBeUndefined()
      const res = buildAgentProvidersResponse({ providers, agent: { provider: retired, model: 'stale-model' } })
      expect(res.providers.map(p => p.id)).not.toContain(retired)
      expect(res.defaultProvider).toBe('zai')
      expect(res.providers.find(p => p.id === 'zai')).toMatchObject({ defaultModel: 'glm-5.3-flash', keySource: 'config' })
    }
  })

  it.each([
    ['gemini', 'GEMINI_BASE_URL', 'openai', '/v1beta'],
    ['zai', 'ZAI_BASE_URL', 'gemini', ''],
  ] as const)('applies only the %s proxy without mutating the shared model', (provider, variable, sibling, suffix) => {
    const [vendor, model] = defaults[provider]
    const original = aeroModels.getModel(vendor, model)!.baseUrl
    const other = resolveModelForProvider(sibling).baseUrl
    const proxy = 'http://172.17.0.1:4610/' + provider
    vi.stubEnv(variable, proxy)
    expect(resolveModelForProvider(provider).baseUrl).toBe(proxy + suffix)
    expect(resolveModelForProvider(sibling).baseUrl).toBe(other)
    vi.stubEnv(variable, proxy + suffix + '/')
    expect(resolveModelForProvider(provider).baseUrl).toBe(proxy + suffix)
    vi.stubEnv(variable, undefined)
    expect(aeroModels.getModel(vendor, model)!.baseUrl).toBe(original)
    expect(resolveModelForProvider(provider).baseUrl).toBe(original)
  })
})
