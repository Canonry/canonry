import { eq } from 'drizzle-orm'
import type { DatabaseClient } from '@canonry/canonry-db'
import { queries, querySnapshots } from '@canonry/canonry-db'
import {
  readCitationState,
  summarizeObservedQueryCounts,
  summarizeObservedQueryCountsByClass,
  type CitationState,
  type ObservedQueryCounts,
  type RunQueryCountsByClass,
} from '@canonry/canonry-contracts'
import { compileSnapshotMentionResolver, type SnapshotVisibilityProject } from './helpers.js'
import { readQueryClasses } from './query-class-read.js'
import { buildQueryAttribution, resolveCurrentQuery, type CurrentQuery, type QueryAttribution } from './visibility-attribution.js'

/** One stored answer of a run, read the way the run detail reads it. */
export interface RunAnswerSignal {
  queryId: string | null
  /** The tracked query's text, from its row, or from the query a removed one's answer resolves to; null when none does. */
  query: string | null
  provider: string
  /** Through `readCitationState`, never the stored column. */
  citationState: CitationState
  /** Through `resolveSnapshotAnswerMentioned`, with sentiment's identity verdict applied. */
  answerMentioned: boolean
}

export interface RunQueryCounts {
  queryCounts: ObservedQueryCounts | null
  queryCountsByClass: RunQueryCountsByClass | null
}

/** The current query of an answer whose query row is gone; see `createRemovedQueryResolver`. */
export type RemovedQueryResolver = (answer: { queryId: string | null; queryText: string | null }) => CurrentQuery | undefined

/**
 * Names the current query of a run's answer whose query was removed.
 * Removing a query clears its answers' link (`query_id` is ON DELETE SET
 * NULL) but keeps their stored text, so the answer is attributed the way
 * every history read attributes it (`resolveCurrentQuery`): a query added
 * back gets its answers again. Answers that kept their link are left alone.
 * The project's queries are read once, and only when an answer needs them.
 */
export function createRemovedQueryResolver(db: Pick<DatabaseClient, 'select'>, projectId: string): RemovedQueryResolver {
  let attribution: QueryAttribution | undefined
  return answer => {
    if (answer.queryId !== null || !answer.queryText) return undefined
    attribution ??= buildQueryAttribution(db.select({ id: queries.id, query: queries.query })
      .from(queries).where(eq(queries.projectId, projectId)).all())
    return resolveCurrentQuery(attribution, answer)
  }
}

/**
 * A run's stored answers as signals only, for a reader that needs the run
 * detail's counts without the answers themselves. An answer whose query was
 * removed is attributed as the run detail attributes it.
 */
export function readRunAnswerSignals(
  db: Pick<DatabaseClient, 'select'>,
  runId: string,
  project: (SnapshotVisibilityProject & { id: string }) | null,
): RunAnswerSignal[] {
  const mentionResolver = project ? compileSnapshotMentionResolver(project) : null
  const currentQueryFor = project ? createRemovedQueryResolver(db, project.id) : null
  return db.select({
    queryId: querySnapshots.queryId,
    query: queries.query,
    queryText: querySnapshots.queryText,
    provider: querySnapshots.provider,
    citationState: querySnapshots.citationState,
    retrievalStatus: querySnapshots.retrievalStatus,
    answerMentioned: querySnapshots.answerMentioned,
    answerText: querySnapshots.answerText,
    mentionIdentity: querySnapshots.mentionIdentity,
  })
    .from(querySnapshots)
    .leftJoin(queries, eq(querySnapshots.queryId, queries.id))
    .where(eq(querySnapshots.runId, runId))
    .all()
    .map(row => {
      const current = currentQueryFor?.(row)
      return {
        queryId: row.queryId ?? current?.id ?? null,
        query: row.query ?? current?.query ?? null,
        provider: row.provider,
        citationState: readCitationState(row),
        answerMentioned: mentionResolver ? mentionResolver.mentioned(row) : (row.answerMentioned ?? false),
      }
    })
}

/**
 * The observed query counts of one run, pooled and split by the class each
 * query is listed with (text-classified, or stored by an active Advanced
 * plan). Both are null when an answer lacks query identity, and the split is
 * null without a project or when no observed query has a class. The run detail
 * and the setup read both report these.
 */
export function summarizeRunQueryCounts(
  db: Pick<DatabaseClient, 'select'>,
  project: Parameters<typeof readQueryClasses>[1] | null,
  answers: readonly Pick<RunAnswerSignal, 'queryId' | 'query' | 'citationState' | 'answerMentioned'>[],
): RunQueryCounts {
  const identified = answers.flatMap(answer =>
    typeof answer.queryId === 'string' && answer.queryId.length > 0
      ? [{ queryId: answer.queryId, citationState: answer.citationState, answerMentioned: answer.answerMentioned }]
      : [],
  )
  if (identified.length !== answers.length) return { queryCounts: null, queryCountsByClass: null }
  const queryTexts = new Map<string, string>()
  for (const answer of answers) {
    if (answer.queryId && answer.query) queryTexts.set(answer.queryId, answer.query)
  }
  const classes = project
    ? readQueryClasses(db, project, [...queryTexts].map(([id, query]) => ({ id, query })))
    : null
  return {
    queryCounts: summarizeObservedQueryCounts(identified),
    queryCountsByClass: classes
      ? summarizeObservedQueryCountsByClass(identified, queryId => classes.get(queryId) ?? null)
      : null,
  }
}
