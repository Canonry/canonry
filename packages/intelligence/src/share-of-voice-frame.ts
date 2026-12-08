import { percentOf, type ShareOfVoiceContext } from '@canonry/canonry-contracts'

// Three rivals seen in three distinct answers each rules out a lone alternative
// or a one-answer list. This is a publication floor, not a confidence interval.
// Apply it AFTER every class/window/market/provider/model filter, before row caps.
export const MIN_OBSERVED_COMPETITORS = 3
export const MIN_OBSERVED_ANSWERS = 3

/**
 * The observed competitors a whole read selected, for counting a slice of that
 * read (one topic's answers) against the same set. The floor above belongs to
 * the whole read: applied per slice, a competitor named in 2 answers of each of
 * two slices clears it in the whole and in neither slice, so the slices would
 * neither sum to the whole nor compare against one set of competitors. Pins
 * are the same in every slice already, so a tracked read needs none.
 */
export interface ObservedShareFrame {
  /** The whole read's basis: `observed`, or null when it observed no competitor. */
  basis: 'observed' | null
  /** The competitors the whole read selected, possibly fewer than the floor asks for. */
  domains: readonly string[]
}

export function buildShareOfVoiceFrame(input: {
  tracked: boolean
  classSelected: boolean
  /** A population selected by the measured outcome cannot publish competitive ratios. */
  unavailableReason?: ShareOfVoiceContext['reason']
  projectMentions: number
  answeredResults: number
  competitors: readonly { domain: string; mentions: number }[]
  /** Count against the whole read's observed set instead of selecting one here. Ignored when tracked. */
  observedFrame?: ObservedShareFrame
}): ShareOfVoiceContext & {
  score: number | null
  denominator: number
  competitorMentions: number
  domains: string[]
  /** Each competitor in the frame with its mentions here, zero included. */
  comparison: Array<{ domain: string; mentions: number }>
} {
  const inherited = input.tracked ? undefined : input.observedFrame
  const mentionsOf = new Map(input.competitors.map(row => [row.domain, row.mentions]))
  const selected = input.tracked ? input.competitors.map(row => ({ domain: row.domain, mentions: row.mentions }))
    : inherited ? inherited.domains.map(domain => ({ domain, mentions: mentionsOf.get(domain) ?? 0 }))
      : input.competitors.filter(row => row.mentions >= MIN_OBSERVED_ANSWERS).map(row => ({ domain: row.domain, mentions: row.mentions }))
  const domains = selected.map(row => row.domain)
  const competitorMentions = selected.reduce((sum, row) => sum + row.mentions, 0)
  const denominator = input.projectMentions + competitorMentions
  const basis = input.tracked ? 'tracked' : inherited ? inherited.basis : input.competitors.length > 0 ? 'observed' : null
  const reason: ShareOfVoiceContext['reason'] = input.unavailableReason ?? (!input.classSelected ? 'select-query-class'
    : basis === null ? 'no-competitors'
      : !input.tracked && domains.length < MIN_OBSERVED_COMPETITORS ? 'insufficient-observed'
        : input.answeredResults === 0 ? 'no-answers'
          : denominator === 0 ? 'no-mentions' : null)
  return {
    basis, reason, availability: reason === null ? 'measured' : 'not-measured',
    score: reason === null ? percentOf(input.projectMentions, denominator) : null,
    denominator, competitorMentions, domains, comparison: selected,
  }
}
