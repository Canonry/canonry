import { describe, expect, it } from 'vitest'
import { defaultProviderDisplayName, providerConnectionName } from '../src/provider.js'

describe('defaultProviderDisplayName', () => {
  it('uses catalog names for built-ins and capitalizes custom names', () => {
    expect(defaultProviderDisplayName('openai')).toBe('OpenAI')
    expect(defaultProviderDisplayName(' Gemini ')).toBe('Gemini')
    expect(defaultProviderDisplayName('acme')).toBe('Acme')
    expect(defaultProviderDisplayName('constructor')).toBe('Constructor')
    expect(defaultProviderDisplayName('__proto__')).toBe('__proto__')
  })

  it('names the account behind a routed model by its connection', () => {
    expect(defaultProviderDisplayName(providerConnectionName('openrouter:vendor/model-a'))).toBe('OpenRouter')
  })
})
