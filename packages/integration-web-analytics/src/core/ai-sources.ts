import { AI_REFERRAL_ENGINE_DEFINITIONS, aiEngineForReferralSource, type AiReferralEngine } from '@canonry/canonry-contracts'

/**
 * Every AI engine host, name, campaign label and app id from the shared engine
 * definitions, lowercased, keeping only fragments that contain no other
 * fragment: a provider-side "contains" filter on `openai` already selects
 * `chat.openai.com` and `com.openai.chatgpt`.
 *
 * This list only narrows what a provider returns. It over-selects on purpose
 * (`gemini` also matches an exchange's host) and the shared classification
 * (`aiEngineForReferralSource`) decides each returned value, so the list never
 * defines what counts as AI.
 */
function minimalFragments(values: readonly string[]): string[] {
  const unique = [...new Set(values.map(value => value.trim().toLowerCase()).filter(Boolean))]
  return unique
    .filter(value => !unique.some(other => other !== value && value.includes(other)))
    .sort()
}

export const AI_SOURCE_FRAGMENTS: readonly string[] = minimalFragments(
  AI_REFERRAL_ENGINE_DEFINITIONS.flatMap(definition => [
    ...definition.domains,
    ...definition.tokens,
    ...definition.labels,
    ...definition.appIds,
  ]),
)

/** The AI engine a reported source names, by the same rule as the GA4 sync, or null. */
export function aiEngineForWebAnalyticsSource(value: string): AiReferralEngine | null {
  return aiEngineForReferralSource(value)
}

export function isAiSource(value: string): boolean {
  return aiEngineForWebAnalyticsSource(value) !== null
}
