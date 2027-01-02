import { combineCitationStates, MentionStates } from '@canonry/canonry-contracts'
import type { ApiSnapshot } from '../api.js'
import type { MergedAnswerSources } from '../view-models.js'
import { mentionDisplayStatus, type MentionDisplayStatus } from './mention-display-status.js'

export interface EvidenceSlot {
  answer: ApiSnapshot
  historyModel: string | null
  mergedSources?: MergedAnswerSources[]
  citationState: ApiSnapshot['citationState']
}

// Undefined is an empty slot. A missing model or a disagreement leaves
// the combined provider point unattributed, regardless of execution order.
export function consensusModel(prior: string | null | undefined, next: string | null): string | null {
  return prior === undefined || prior === next ? next : null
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
  if (!slot || slot.answer.runId !== answer.runId) return { answer, historyModel: answer.model ?? null, citationState: answer.citationState }
  const incoming = preferIncomingAnswer(mentionDisplayStatus(slot.answer), mentionDisplayStatus(answer))
  const other = incoming ? slot.answer : answer
  const domains = Array.isArray(other.citedDomains) ? other.citedDomains : []
  const sources = Array.isArray(other.groundingSources) ? other.groundingSources : []
  const links = new Map<string, string | null | undefined>(sources.map(source => [source.uri, source.title]))
  for (const uri of other.citedUrls ?? []) {
    if (!links.has(uri)) links.set(uri, null)
  }
  const mergedSources = [...(slot.mergedSources ?? [])]
  if (domains.length || links.size) {
    mergedSources.push({ snapshotId: other.id, domains, links: [...links].map(([uri, title]) => ({ uri, title })) })
  }
  return {
    answer: incoming ? answer : slot.answer,
    historyModel: consensusModel(slot.historyModel, answer.model ?? null),
    mergedSources,
    citationState: combineCitationStates([slot.citationState, answer.citationState])!,
  }
}
