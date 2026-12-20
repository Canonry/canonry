import { ProviderNames } from '../../packages/contracts/src/provider.ts'

export const citationPolicyRules = [
  {
    file: 'packages/canonry/src/citation-utils.ts',
    name: 'citationEngine',
    bindings: { ProviderNames },
    output: 'string | null',
    ensures: [
      '(outcome === "chatgpt") === (provider === "openai" || provider === "cdp:chatgpt")',
      '(outcome === null) === (!(provider in ["openai", "cdp:chatgpt", "gemini", "claude", "perplexity", "muse"]))',
      'provider in ["gemini", "claude", "perplexity", "muse"] ==> outcome === provider',
    ],
  },
]
