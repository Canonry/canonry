import { describe, expect, it } from 'vitest'
import { AiReferralEngines, ANSWER_ENGINE_IDENTITIES, type AiReferralEngine } from '@canonry/canonry-contracts'
import { answerServiceDescriptors } from '../src/index.js'

/**
 * What each registered route answers as, decided route by route. One that
 * returns the answer an engine's own app shows a visitor stands for that
 * engine, as a browser session of the app does (`cdp:chatgpt`). A new
 * service or profile fails here until someone decides.
 */
const ROUTE_ENGINES: Record<string, AiReferralEngine | null> = {
  'cloro:chatgpt': AiReferralEngines.chatgpt,
  'cloro:gemini': AiReferralEngines.gemini,
  'cloro:meta-ai': AiReferralEngines['meta-ai'],
  // Google's and Bing's AI Mode are search engines' answers: their visitors arrive as search referrals.
  'cloro:aimode': null,
  'cloro:bing-aimode': null,
  'dataforseo:chatgpt': AiReferralEngines.chatgpt,
  'dataforseo:gemini': AiReferralEngines.gemini,
  'dataforseo:aimode': null,
  // Exa and Parallel answer as their own products.
  'exa:fast': null,
  'exa:standard': null,
  'exa:pro': null,
  'exa:research': null,
  'parallel:low': null,
  'parallel:medium': null,
  'parallel:high': null,
}

describe('answer-service routes and answer engines', () => {
  it('gives every registered route the engine ANSWER_ENGINE_IDENTITIES maps it to, or none, as decided', () => {
    // Answers are stored under `<service>:<profile>`.
    const routes = answerServiceDescriptors.flatMap((descriptor) => descriptor.profiles.map((profile) => `${descriptor.id}:${profile.id}`))
    expect([...routes].sort()).toEqual(Object.keys(ROUTE_ENGINES).sort())
    const identities = Object.values(ANSWER_ENGINE_IDENTITIES)
    const mapped = Object.fromEntries(routes.map((route) => [
      route,
      identities.find((identity) => identity.sweepProviders.includes(route))?.engine ?? null,
    ]))
    expect(mapped).toEqual(ROUTE_ENGINES)
  })
})
