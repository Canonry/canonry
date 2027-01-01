import { AiReferralEngines, type AiReferralEngine } from './ai-referral-engine.js'
import { isSharedAnswerSurface } from './answer-service.js'
import { OPENROUTER_RECOMMENDED_SWEEP_MODELS, isOpenRouterRoute, openRouterRouteModel, openRouterRouteName } from './provider.js'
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
  [AiReferralEngines['meta-ai']]: {
    engine: AiReferralEngines['meta-ai'],
    operator: 'Meta',
    sweepProviders: [SweepProviderIds.muse],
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

/** The OpenRouter publisher whose models answer behind each engine. Perplexity has none: Canonry asks it for a search preset, which OpenRouter does not list. */
const ENGINE_PUBLISHERS: Partial<Record<AiReferralEngine, string>> = {
  [AiReferralEngines.chatgpt]: 'openai',
  [AiReferralEngines.gemini]: 'google',
  [AiReferralEngines.claude]: 'anthropic',
}

/**
 * What a sweep provider can be swapped within: its engine, else the public
 * surface an answer-service route reads (`aimode` of `cloro:aimode`). An
 * OpenRouter route belongs to the engine of its model's publisher here and
 * only here: reports still count it as no engine's product. Null for a
 * provider that nothing else can stand in for.
 */
function swapGroup(provider: string): string | null {
  const publisher = openRouterRouteModel(provider)?.split('/')[0]
  const identity = Object.values(ANSWER_ENGINE_IDENTITIES)
    .find(entry => entry.sweepProviders.includes(provider) || (publisher !== undefined && ENGINE_PUBLISHERS[entry.engine] === publisher))
  if (identity) return identity.engine
  const [, profile = '', ...rest] = provider.split(':')
  return rest.length === 0 && isSharedAnswerSurface(profile) ? `:${profile}` : null
}

/** The other providers in a list that can take this one's place for the same engine, in list order. */
export function engineReaders(provider: string, candidates: readonly string[]): string[] {
  const group = swapGroup(provider)
  return group === null ? [] : candidates.filter(candidate => candidate !== provider && swapGroup(candidate) === group)
}

/**
 * The OpenRouter route that can take a provider's place: the model it answers
 * with now where OpenRouter lists it, else the model recommended for that
 * engine. Null when OpenRouter lists neither.
 */
export function openRouterReader(provider: string, model: string | null, listedModels: readonly string[]): string | null {
  if (isOpenRouterRoute(provider)) return null
  const group = swapGroup(provider)
  const publisher = Object.entries(ENGINE_PUBLISHERS).find(([engine]) => engine === group)?.[1]
  if (!publisher) return null
  // One maker writes 4-5 where OpenRouter writes 4.5, and dates its ids.
  const plain = (id: string) => id.replaceAll('.', '-').replace(/-\d{8}$/, '')
  const listed = listedModels.find(id => model !== null && plain(id) === plain(`${publisher}/${model}`))
    ?? OPENROUTER_RECOMMENDED_SWEEP_MODELS.find(({ id }) => id.startsWith(`${publisher}/`) && listedModels.includes(id))?.id
  return listed ? openRouterRouteName(listed) : null
}
