import { combineCitationStates, MentionStates } from '@canonry/canonry-contracts'
import type { ApiSnapshot } from '../api.js'
import { mentionDisplayStatus, type MentionDisplayStatus } from './mention-display-status.js'

export interface EvidenceSlot {
  answer: ApiSnapshot
  citationState: ApiSnapshot['citationState']
}

function preferIncomingAnswer(previous: MentionDisplayStatus, incoming: MentionDisplayStatus): boolean {
  if (previous === MentionStates.mentioned) return false
  if (incoming === MentionStates.mentioned) return true
  return previous !== MentionStates['not-mentioned'] && incoming === MentionStates['not-mentioned']
}

// A query merge can leave multiple answers for one run, engine and location.
// Match the timeline's mention representative. The citation belongs to the
// whole slot and must never be written onto the selected answer.
export function addEvidenceAnswer(slot: EvidenceSlot | undefined, answer: ApiSnapshot): EvidenceSlot {
  if (!slot || slot.answer.runId !== answer.runId) return { answer, citationState: answer.citationState }
  return {
    answer: preferIncomingAnswer(mentionDisplayStatus(slot.answer), mentionDisplayStatus(answer)) ? answer : slot.answer,
    citationState: combineCitationStates([slot.citationState, answer.citationState])!,
  }
}
