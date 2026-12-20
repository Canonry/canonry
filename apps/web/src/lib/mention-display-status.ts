import { MentionStates, MentionTransitions, VisibilityStates } from '@canonry/canonry-contracts'
import type { MentionState } from '../view-models.js'

export type MentionDisplayStatus = MentionState | 'unmeasured'

/** The recorded assessment wins over any older state carried with the answer. */
export function mentionDisplayStatus(input: {
  answerMentioned?: boolean | null
  mentionState?: string | null
  visibilityState?: string | null
}): MentionDisplayStatus {
  if (input.answerMentioned === true) return MentionStates.mentioned
  if (input.answerMentioned === false) return MentionStates['not-mentioned']
  if (input.mentionState === MentionStates.mentioned) return MentionStates.mentioned
  if (input.mentionState === MentionStates['not-mentioned']) return MentionStates['not-mentioned']
  if (input.mentionState === 'pending') return 'pending'
  if (input.visibilityState === VisibilityStates.visible) return MentionStates.mentioned
  if (input.visibilityState === VisibilityStates['not-visible']) return MentionStates['not-mentioned']
  return input.visibilityState === 'pending' ? 'pending' : 'unmeasured'
}

/** Rescoring can invalidate a change even when it leaves the recorded check in place. */
export function mentionDisplayTransition(status: MentionDisplayStatus, transition: string | undefined): string {
  if (status === MentionStates.mentioned) {
    if (transition === MentionTransitions.new) return MentionTransitions.new
    if (transition === MentionTransitions.emerging) return MentionTransitions.emerging
    return MentionStates.mentioned
  }
  if (status === MentionStates['not-mentioned']) {
    if (transition === MentionTransitions.new) return MentionTransitions.new
    if (transition === MentionTransitions.lost) return MentionTransitions.lost
    return MentionStates['not-mentioned']
  }
  return status === 'pending' ? 'pending' : 'unmeasured'
}
