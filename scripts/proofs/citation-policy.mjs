import { parseSignature } from './translate.mjs'

export const citationPolicyRules = [
  {
    file: 'packages/canonry/src/citation-utils.ts',
    ...parseSignature('citationEngine(provider)'),
    output: 'string | null',
    ensures: [
      '(outcome === "chatgpt") === (provider === "openai" || provider === "cdp:chatgpt")',
      '(outcome === null) === (!(provider in ["openai", "cdp:chatgpt", "gemini", "claude", "perplexity", "muse"]))',
      'provider in ["gemini", "claude", "perplexity", "muse"] ==> outcome === provider',
    ],
  },
]
