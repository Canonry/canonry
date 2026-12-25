import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  AI_REFERRAL_ENGINE_DEFINITIONS,
  aiEngineForReferralSource,
  aiReferralEngineLabel,
  aiReferralEngineSchema,
  isGa4AiAssistantChannel,
} from '../src/index.js'

describe('aiEngineForReferralSource', () => {
  it('credits engine hosts and subdomains but excludes lookalikes and links in unrelated paths', () => {
    // Independently named source contracts, including historical hosts.
    const hosts = [
      ['chatgpt.com', 'chatgpt'], ['chat.openai.com', 'chatgpt'], ['perplexity.ai', 'perplexity'],
      ['gemini.google.com', 'gemini'], ['bard.google.com', 'gemini'], ['claude.ai', 'claude'],
      ['copilot.microsoft.com', 'copilot'], ['copilot.com', 'copilot'], ['grok.com', 'grok'],
      ['deepseek.com', 'deepseek'], ['meta.ai', 'meta-ai'], ['phind.com', 'phind'], ['you.com', 'you-com'],
    ] as const
    const prefix = fc.constantFrom('', 'www.', 'chat.', 'search.us.')
    fc.assert(fc.property(fc.constantFrom(...hosts), prefix, fc.boolean(), ([host, engine], subdomain, absolute) => {
      const source = (subdomain + host).toUpperCase()
      expect(aiEngineForReferralSource(absolute ? `https://${source}/c/abc123` : `  ${source}  `)).toBe(engine)
      expect(aiEngineForReferralSource(`${host}.example.org`)).toBeNull()
      expect(aiEngineForReferralSource(`https://example.org/${host}_ref`)).toBeNull()
    }), {
      seed: 404, numRuns: 20,
      examples: [
        ...hosts.map(pair => [pair, '', false] as [typeof pair, '', boolean]),
        [hosts[0], '', true], [hosts[2], 'www.', false], [hosts[9], 'chat.', false],
      ],
    })
  })

  it.each([
    ['chatgpt', 'chatgpt'], ['OpenAI', 'chatgpt'], ['perplexity', 'perplexity'],
    ['gemini', 'gemini'], ['claude', 'claude'], ['anthropic', 'claude'], ['copilot', 'copilot'], ['deepseek', 'deepseek'],
    // Mobile app ids GA4 stores as the source of an in-app link.
    ['android-app://com.openai.chatgpt', 'chatgpt'],
    ['ai.perplexity.app.android', 'perplexity'],
    ['com.anthropic.claude', 'claude'],
    ['com.deepseek.chat', 'deepseek'],
    // Official app ids whose names are not labels.
    ['com.microsoft.copilot', 'copilot'],
    ['android-app://com.microsoft.copilot/', 'copilot'],
    ['com.google.android.apps.bard', 'gemini'],
    ['ai.x.grok', 'grok'],
    ['com.facebook.stella', 'meta-ai'],
    // Underscore campaign tags.
    ['perplexity_ai', 'perplexity'],
    ['chatgpt.com_ads', 'chatgpt'],
  ] as const)('maps %j to %s', (source, engine) => {
    expect(aiEngineForReferralSource(source)).toBe(engine)
  })

  it.each([
    '(direct)',
    'google',
    'google.com',
    'bing.com',
    'microsoft.com',
    'facebook.com',
    // Ambiguous short tags: Meta ads and generic campaign tags, not Meta AI or You.com.
    'meta',
    'you',
    // Domain boundary: a lookalike host is not the engine.
    'notchatgpt.com',
    'claude.example.com',
    // App ids and tags only match unambiguous names: other apps, and names
    // that also belong to non-AI products, stay out.
    'com.google.android.gm',
    'com.example.gemini',
    'android-app://com.microsoft.copilotx',
    'gemini_exchange',
    'jean-claude',
    // A URL is matched on its host, never on a path segment.
    'https://example.com/chatgpt_ref',
    '   ',
  ])('does not treat %j as an AI engine', (source) => {
    expect(aiEngineForReferralSource(source)).toBeNull()
  })

  it('returns null for missing sources', () => {
    expect(aiEngineForReferralSource(null)).toBeNull()
    expect(aiEngineForReferralSource(undefined)).toBeNull()
  })

  it('defines every engine exactly once with a display label', () => {
    const defined = AI_REFERRAL_ENGINE_DEFINITIONS.map(definition => definition.engine)
    expect([...defined].sort()).toEqual([...aiReferralEngineSchema.options].sort())
    expect(aiReferralEngineLabel('chatgpt')).toBe('ChatGPT')
    expect(aiReferralEngineLabel('meta-ai')).toBe('Meta AI')
    expect(aiReferralEngineLabel('you-com')).toBe('You.com')
  })
})

describe('isGa4AiAssistantChannel', () => {
  it('matches GA4\'s AI Assistant channel group only', () => {
    expect(isGa4AiAssistantChannel(' ai assistant ')).toBe(true)
    expect(isGa4AiAssistantChannel('Referral')).toBe(false)
    expect(isGa4AiAssistantChannel(null)).toBe(false)
  })
})
