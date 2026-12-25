/** What one answer adds to a mention rate. */
export type MentionOutcome = 'mentioned' | 'not-mentioned' | 'ambiguous' | 'name-unconfirmed' | 'unmeasured'

/**
 * One verified Property makes the answer a mention. With none verified, an
 * uncertain one leaves the answer out of the rate, because it is no measured
 * absence, and so does an answer asked only for Properties whose names nobody
 * confirmed yet. A Property without any name, or an answer that was not read
 * whole, leaves nothing to say.
 */
export function mentionOutcome(answer: {
  /** The answer was asked for a Property. */
  asked: boolean
  /** One of its Properties has a name that counts. */
  measurable: boolean
  /** One of its Properties has no name, and none that waits for a confirmation. */
  nameless: boolean
  /** The answer's text was read whole. */
  complete: boolean
  mentioned: boolean
  ambiguous: boolean
}): MentionOutcome {
  if (answer.asked && !answer.measurable && !answer.nameless) return 'name-unconfirmed'
  if (!answer.measurable || !answer.complete) return 'unmeasured'
  if (answer.mentioned) return 'mentioned'
  return answer.ambiguous ? 'ambiguous' : 'not-mentioned'
}
