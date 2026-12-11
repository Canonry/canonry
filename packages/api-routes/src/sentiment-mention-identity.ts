import { and, asc, count, eq, inArray } from 'drizzle-orm'
import {
  countsAsMention,
  determineAnswerMentioned,
  effectiveBrandNames,
  effectiveDomains,
  mentionIdentityFromSentiment,
  sentimentOutcomeSchema,
  type MentionIdentity,
  type SentimentIdentityResult,
} from '@canonry/canonry-contracts'
import {
  projects,
  querySnapshots,
  runs,
  sentimentResults,
  sentimentWorkItems,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { sentimentHash } from './sentiment-input.js'

/**
 * SENTIMENT'S IDENTITY VERDICTS, AS THEY BEAR ON MENTIONS.
 *
 * Mention detection matches names; it cannot tell a brand from a namesake or a
 * common word that shares its name. The sentiment evaluator's first question
 * is exactly that, so when sentiment judged an answer `wrong-subject`, the
 * answer's name match stops counting as a mention:
 *
 * - Simple run: the verdict about the project is stored on the snapshot
 *   (`mention_identity`) and `answer_mentioned` becomes
 *   `countsAsMention(name match, verdict)`. Every recompute of the stored
 *   field (`backfillProjectAnswerMentions`, `canonry backfill`) and every
 *   read-time recomputation (`resolveSnapshotMentionState`, mention share,
 *   visibility compare) applies the same rule, so none of them can resurrect
 *   the mention. A recompute decides it with the verdict stored when it writes
 *   (`writeRescoredSnapshots`), not the one it read with the page.
 * - Advanced run: verdicts are per Property, so the snapshot keeps the stable
 *   keys of the Properties judged wrong-subject (`wrong_subject_target_keys`)
 *   and the report kernel drops those Properties' mentions of that answer.
 *   The project-level `answer_mentioned` (the portfolio brand) is untouched:
 *   no Advanced verdict judges the brand itself.
 *
 * The latest completed result that judged identity decides
 * (`mentionIdentityFromSentiment`), counting only results that judged the
 * answer's CURRENT text: a verdict is keyed to the text it read
 * (`source_text_hash`), so once a backfill rewrites the answer an older
 * verdict no longer applies. Runs when a result is stored (inside the same
 * transaction), when a backfill rewrites answer text, and over stored history
 * on startup, once per repair version (`startup-sentiment-mention-identity.ts`).
 */

type Db = Pick<DatabaseClient, 'select' | 'update'>

/** Bounds every `IN (...)` list. */
const SNAPSHOT_CHUNK_SIZE = 500

export interface SnapshotMentionIdentityRefresh {
  examined: number
  updated: number
}

/** The subject a stored work item judged: the project for Simple, a Property's stable key for Advanced. */
function judgedSubjectKey(edges: unknown): string | null {
  if (!Array.isArray(edges)) return null
  const first: unknown = edges[0]
  if (typeof first !== 'object' || first === null) return null
  const key = (first as { propertyKey?: unknown }).propertyKey
  return typeof key === 'string' && key.length > 0 ? key : null
}

function sameKeys(left: readonly string[] | null, right: readonly string[] | null): boolean {
  if (left === null || right === null) return left === right
  return left.length === right.length && left.every((key, index) => key === right[index])
}

/**
 * Re-derives the stored mention identity of these snapshots from their
 * completed sentiment results, and a Simple snapshot's `answer_mentioned` from
 * its stored answer and the project's current names. Idempotent.
 */
export function refreshSnapshotMentionIdentity(db: Db, snapshotIds: readonly string[]): SnapshotMentionIdentityRefresh {
  let examined = 0
  let updated = 0
  const ids = [...new Set(snapshotIds)]
  const projectNames = new Map<string, { brandNames: string[]; domains: string[] } | null>()
  const namesFor = (projectId: string) => {
    if (!projectNames.has(projectId)) {
      const project = db.select({
        displayName: projects.displayName,
        aliases: projects.aliases,
        canonicalDomain: projects.canonicalDomain,
        ownedDomains: projects.ownedDomains,
      }).from(projects).where(eq(projects.id, projectId)).get()
      projectNames.set(projectId, project
        ? {
            brandNames: effectiveBrandNames({ displayName: project.displayName, aliases: project.aliases }),
            domains: effectiveDomains({ canonicalDomain: project.canonicalDomain, ownedDomains: project.ownedDomains }),
          }
        : null)
    }
    return projectNames.get(projectId) ?? null
  }

  for (let offset = 0; offset < ids.length; offset += SNAPSHOT_CHUNK_SIZE) {
    const chunk = ids.slice(offset, offset + SNAPSHOT_CHUNK_SIZE)
    const snapshots = db.select({
      id: querySnapshots.id,
      runId: querySnapshots.runId,
      answerText: querySnapshots.answerText,
      answerMentioned: querySnapshots.answerMentioned,
      mentionIdentity: querySnapshots.mentionIdentity,
      wrongSubjectTargetKeys: querySnapshots.wrongSubjectTargetKeys,
      projectId: runs.projectId,
      planVersionId: runs.measurementPlanVersionId,
    }).from(querySnapshots)
      .innerJoin(runs, eq(runs.id, querySnapshots.runId))
      .where(inArray(querySnapshots.id, chunk))
      .all()
    if (snapshots.length === 0) continue
    // The run ids let SQLite read work items through `idx_sentiment_work_source`.
    const results = db.select({
      snapshotId: sentimentWorkItems.snapshotId,
      workItemId: sentimentWorkItems.id,
      sourceTextHash: sentimentWorkItems.sourceTextHash,
      edges: sentimentWorkItems.edges,
      outcome: sentimentResults.outcome,
      completedAt: sentimentResults.completedAt,
    }).from(sentimentWorkItems)
      .innerJoin(sentimentResults, eq(sentimentResults.workItemId, sentimentWorkItems.id))
      .where(and(
        inArray(sentimentWorkItems.runId, [...new Set(snapshots.map(snapshot => snapshot.runId))]),
        inArray(sentimentWorkItems.snapshotId, chunk),
        eq(sentimentWorkItems.status, 'completed'),
      ))
      .all()

    // The hash sentiment keys its work to (`sentimentSourceHashes`): the stored answer text.
    const currentTextHash = new Map(snapshots.map(snapshot => [snapshot.id, sentimentHash(snapshot.answerText ?? '')]))
    const resultsBySubject = new Map<string, Map<string, SentimentIdentityResult[]>>()
    for (const row of results) {
      if (row.sourceTextHash !== currentTextHash.get(row.snapshotId)) continue
      const subjectKey = judgedSubjectKey(row.edges)
      const outcome = sentimentOutcomeSchema.safeParse(row.outcome)
      if (subjectKey === null || !outcome.success) continue
      const bySubject = resultsBySubject.get(row.snapshotId) ?? new Map<string, SentimentIdentityResult[]>()
      const list = bySubject.get(subjectKey) ?? []
      list.push({ outcome: outcome.data, completedAt: row.completedAt, workItemId: row.workItemId })
      bySubject.set(subjectKey, list)
      resultsBySubject.set(row.snapshotId, bySubject)
    }

    for (const snapshot of snapshots) {
      examined++
      const bySubject = resultsBySubject.get(snapshot.id) ?? new Map<string, SentimentIdentityResult[]>()
      const simple = snapshot.planVersionId === null
      let nextIdentity: MentionIdentity | null = null
      const wrongTargets: string[] = []
      for (const [subjectKey, subjectResults] of bySubject) {
        const identity = mentionIdentityFromSentiment(subjectResults)
        if (subjectKey === snapshot.projectId) {
          if (simple) nextIdentity = identity
        } else if (!simple && identity !== null) {
          wrongTargets.push(subjectKey)
        }
      }
      wrongTargets.sort()
      const nextTargets = wrongTargets.length > 0 ? wrongTargets : null

      const patch: Partial<typeof querySnapshots.$inferInsert> = {}
      if (snapshot.mentionIdentity !== nextIdentity) patch.mentionIdentity = nextIdentity
      if (!sameKeys(snapshot.wrongSubjectTargetKeys ?? null, nextTargets)) patch.wrongSubjectTargetKeys = nextTargets
      if (simple && snapshot.answerText !== null) {
        const names = namesFor(snapshot.projectId)
        if (names) {
          const nameMatched = determineAnswerMentioned(snapshot.answerText, names.brandNames, names.domains)
          const nextMentioned = countsAsMention(nameMatched, nextIdentity)
          if (snapshot.answerMentioned !== nextMentioned) patch.answerMentioned = nextMentioned
        }
      }
      if (Object.keys(patch).length === 0) continue
      db.update(querySnapshots).set(patch).where(eq(querySnapshots.id, snapshot.id)).run()
      updated++
    }
  }
  return { examined, updated }
}

/** One snapshot of a page a rescore pass read and scored. */
export interface RescoredSnapshot {
  id: string
  /** The fields the pass changes; may be empty. */
  patch: Record<string, unknown>
  /**
   * Whether the stored answer names the project (`determineAnswerMentioned`),
   * given only when the pass changes `answer_mentioned` from what it read.
   * The write then decides the mention with the verdict stored at that
   * moment, never from `patch`.
   */
  nameMatched?: boolean
}

export interface RescoredSnapshotsWritten {
  /** Snapshots changed. */
  updated: number
  /** The page's answers stored as mentioned once the page is written. */
  mentioned: number
}

/**
 * Writes one page of a rescore pass, deciding each mention the pass changed
 * with the verdict stored now: `countsAsMention(nameMatched,
 * mention_identity)`, written only when it differs from the stored value. A
 * pass scores a page after reading it, and the sentiment worker can store a
 * verdict in between (from the server, while `canonry backfill` runs in
 * another process); the verdict read with the page would put back the mention
 * the worker's completion just took away. A mention the pass left as it read
 * it is not decided again: the worker's completion keeps it in step with the
 * verdict, and a decision here could only revert a newer rescore.
 *
 * Give every snapshot of the page: one with neither a patch nor `nameMatched`
 * is not written but counts toward `mentioned`, and one deleted since the
 * page was read is skipped. A page with something to write is one immediate
 * transaction: `BEGIN IMMEDIATE` takes the write lock before the re-read
 * (waiting out `busy_timeout`, like any writer), so no other connection can
 * commit between the re-read and the last update. `afterWrite` runs inside
 * it, after the updates, even when the page has nothing to write: a caller's
 * reconciliation still needs the same lock. Without a callback, an unchanged
 * page only counts in a read transaction.
 *
 * `db` is the client, never a transaction (it has no `$client`): inside
 * another transaction this one would be a savepoint, holding only the lock
 * the outer one took. The narrow type also keeps every read inside the lock.
 */
export function writeRescoredSnapshots(
  db: Pick<DatabaseClient, 'transaction'> & { $client: Pick<DatabaseClient['$client'], 'inTransaction'> },
  page: readonly RescoredSnapshot[],
  afterWrite?: (tx: Db) => void,
): RescoredSnapshotsWritten {
  if (db.$client.inTransaction) throw new Error('writeRescoredSnapshots takes its own write lock; call it outside any transaction')
  const writes = page.some(snapshot => snapshot.nameMatched !== undefined || Object.keys(snapshot.patch).length > 0)
  if (!writes && !afterWrite) return db.transaction(tx => ({ updated: 0, mentioned: countMentioned(tx, page) }))

  return db.transaction((tx) => {
    const decidedIds = page.filter(snapshot => snapshot.nameMatched !== undefined).map(snapshot => snapshot.id)
    const stored = new Map<string, { answerMentioned: boolean | null; mentionIdentity: MentionIdentity | null }>()
    for (let offset = 0; offset < decidedIds.length; offset += SNAPSHOT_CHUNK_SIZE) {
      const rows = tx.select({
        id: querySnapshots.id,
        answerMentioned: querySnapshots.answerMentioned,
        mentionIdentity: querySnapshots.mentionIdentity,
      }).from(querySnapshots)
        .where(inArray(querySnapshots.id, decidedIds.slice(offset, offset + SNAPSHOT_CHUNK_SIZE)))
        .all()
      for (const row of rows) stored.set(row.id, row)
    }

    let updated = 0
    for (const snapshot of page) {
      const patch = { ...snapshot.patch }
      if (snapshot.nameMatched !== undefined) {
        const current = stored.get(snapshot.id)
        if (!current) continue
        // A value the pass put in the patch was decided with the verdict it read.
        delete patch.answerMentioned
        const answerMentioned = countsAsMention(snapshot.nameMatched, current.mentionIdentity)
        if (current.answerMentioned !== answerMentioned) patch.answerMentioned = answerMentioned
      }
      if (Object.keys(patch).length === 0) continue
      updated += tx.update(querySnapshots).set(patch).where(eq(querySnapshots.id, snapshot.id)).run().changes
    }
    afterWrite?.(tx)
    return { updated, mentioned: countMentioned(tx, page) }
  }, { behavior: 'immediate' })
}

/** The page's answers stored as mentioned. */
function countMentioned(db: Db, page: readonly RescoredSnapshot[]): number {
  let mentioned = 0
  for (let offset = 0; offset < page.length; offset += SNAPSHOT_CHUNK_SIZE) {
    const ids = page.slice(offset, offset + SNAPSHOT_CHUNK_SIZE).map(snapshot => snapshot.id)
    mentioned += db.select({ count: count() }).from(querySnapshots)
      .where(and(inArray(querySnapshots.id, ids), eq(querySnapshots.answerMentioned, true)))
      .get()?.count ?? 0
  }
  return mentioned
}

/**
 * Every snapshot with a completed sentiment result, in a stable order: the
 * population the one-time startup pass refreshes.
 */
export function snapshotsWithSentimentResults(db: Pick<DatabaseClient, 'selectDistinct'>): string[] {
  return db.selectDistinct({ snapshotId: sentimentWorkItems.snapshotId })
    .from(sentimentWorkItems)
    .innerJoin(sentimentResults, eq(sentimentResults.workItemId, sentimentWorkItems.id))
    .where(eq(sentimentWorkItems.status, 'completed'))
    .orderBy(asc(sentimentWorkItems.snapshotId))
    .all()
    .map(row => row.snapshotId)
}
