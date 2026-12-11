import { refreshSnapshotMentionIdentity, sentimentHash } from '@canonry/canonry-api-routes'
import type { SentimentOutcome } from '@canonry/canonry-contracts'
import { SentimentRepository, type DatabaseClient } from '@canonry/canonry-db'

export interface ClaimedAssessment {
  projectId: string
  runId: string
  snapshotId: string
  /** The answer text the assessment judges (its `source_text_hash`). */
  answerText: string
  /** The judged subject: the project's id for Simple, a Property's stable key for Advanced. */
  subjectKey: string
  now: string
}

/**
 * Claims the sentiment assessment of one stored answer, as the worker does
 * before it calls the evaluator. The returned function completes it with an
 * outcome the way the worker does: the result and the snapshot's mention
 * fields in one transaction (`refreshSnapshotMentionIdentity`).
 */
export function claimSentimentAssessment(db: DatabaseClient, assessment: ClaimedAssessment): (outcome: SentimentOutcome) => void {
  const { projectId, runId, snapshotId, answerText, subjectKey, now } = assessment
  const repository = new SentimentRepository(db)
  repository.putDefinition({ id: 'definition', contentHash: 'definition-hash', requestedModel: 'jev-1.13.0', definition: {}, createdAt: now })
  repository.configure({ projectId, enabled: true, evaluationDefinitionId: 'definition', configuration: {}, now })
  repository.admitJob({
    projectId, action: 'backfill', origin: 'backfill', enablementEpoch: 1, evaluationDefinitionId: 'definition',
    idempotencyKey: `${snapshotId}:${subjectKey}`, payloadHash: `${snapshotId}:${subjectKey}`, actor: 'test', selection: { runIds: [runId] }, now,
    work: [{ runId, snapshotId, sourceTextHash: sentimentHash(answerText), subjectHash: 'subject', input: {}, edges: [{ propertyKey: subjectKey }] }],
  })
  const work = repository.claim({ owner: 'worker', now, leaseMs: 30_000 })
  if (!work) throw new Error(`No sentiment work to claim for ${snapshotId}`)
  return (outcome) => {
    repository.completeWork({ workItemId: work.id, owner: 'worker', outcome, result: {}, returnedModel: 'jev-1.13.0', now },
      (tx, completed) => { refreshSnapshotMentionIdentity(tx, [completed.snapshotId]) })
  }
}
