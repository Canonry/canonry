import { AiReferralEngines, type AiReferralEngine } from './ai-referral-engine.js'
import { SweepProviderIds } from './providers.js'

/**
 * One answer engine in each place Canonry meets it. Sweeps ask providers
 * (`query_snapshots.provider`). Traffic rows name the company whose bot or
 * referrer they matched (`operator` on the crawler, user-fetch and referral
 * hourly rows, spelled as the integration-traffic rules spell it). Referral
 * attribution names the engine itself (`aiReferralEngineSchema`). A read
 * narrowed to one engine takes an id from that schema and reaches the other
 * two through `ANSWER_ENGINE_IDENTITIES`.
 */
export interface AnswerEngineIdentity {
  engine: AiReferralEngine
  /**
   * The company whose bots and referrers are the engine's traffic, as the
   * traffic rules spell `operator`. Stored rows match it in any ASCII case
   * (the demo seed writes `openai`).
   */
  operator: string
  /**
   * The providers whose answers stand for the engine, as sweeps store them
   * (`query_snapshots.provider`): its API, a browser session of its own app
   * (`cdp:chatgpt`), and a hosted answer service's route that returns the
   * answer the engine's app shows a visitor (`cloro:chatgpt`). Empty when no
   * provider answers as the engine, so its cited pages are not measured.
   */
  sweepProviders: readonly string[]
}

/**
 * Every engine id, with its operator and sweep providers. A provider answers
 * as at most one engine. `local` and `openrouter` (whose models answer as
 * their publisher's API through a router, never as a product) answer as none.
 * So do the hosted answer services' other routes: Exa and Parallel answer as
 * their own products, and the Google and Bing AI Mode routes are search
 * engines' answers, whose visitors arrive as search referrals. A read narrowed
 * to an engine leaves those out. The answer-services package checks every
 * registered route against this map.
 */
export const ANSWER_ENGINE_IDENTITIES: Readonly<Record<AiReferralEngine, AnswerEngineIdentity>> = {
  [AiReferralEngines.chatgpt]: {
    engine: AiReferralEngines.chatgpt,
    operator: 'OpenAI',
    sweepProviders: [SweepProviderIds.openai, SweepProviderIds.cdpChatgpt, 'cloro:chatgpt', 'dataforseo:chatgpt'],
  },
  [AiReferralEngines.perplexity]: {
    engine: AiReferralEngines.perplexity,
    operator: 'Perplexity',
    sweepProviders: [SweepProviderIds.perplexity],
  },
  [AiReferralEngines.gemini]: {
    engine: AiReferralEngines.gemini,
    operator: 'Google',
    sweepProviders: [SweepProviderIds.gemini, 'cloro:gemini', 'dataforseo:gemini'],
  },
  [AiReferralEngines.claude]: {
    engine: AiReferralEngines.claude,
    operator: 'Anthropic',
    sweepProviders: [SweepProviderIds.claude],
  },
  [AiReferralEngines.copilot]: {
    engine: AiReferralEngines.copilot,
    operator: 'Microsoft',
    sweepProviders: [],
  },
  [AiReferralEngines.grok]: {
    engine: AiReferralEngines.grok,
    operator: 'xAI',
    sweepProviders: [],
  },
  [AiReferralEngines.deepseek]: {
    engine: AiReferralEngines.deepseek,
    operator: 'DeepSeek',
    sweepProviders: [],
  },
  // Muse Spark, the model behind Meta AI, answers through the Meta Model API.
  // cloro's Meta AI route returns the answer meta.ai shows a logged-out visitor.
  [AiReferralEngines['meta-ai']]: {
    engine: AiReferralEngines['meta-ai'],
    operator: 'Meta',
    sweepProviders: [SweepProviderIds.muse, 'cloro:meta-ai'],
  },
  [AiReferralEngines.phind]: {
    engine: AiReferralEngines.phind,
    operator: 'Phind',
    sweepProviders: [],
  },
  [AiReferralEngines['you-com']]: {
    engine: AiReferralEngines['you-com'],
    operator: 'You.com',
    sweepProviders: [],
  },
}
