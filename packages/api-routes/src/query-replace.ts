import crypto from 'node:crypto'
import { and, asc, eq, inArray, isNull } from 'drizzle-orm'
import type { DatabaseClient } from '@canonry/canonry-db'
import {
  measurementPlanDrafts,
  measurementPlans,
  measurementPlanVersions,
  measurementQuerySetItems,
  providerBatchRequests,
  queries,
  querySnapshots,
  runs,
} from '@canonry/canonry-db'
import { RunKinds, RunStatuses, normalizeQueryText, parseStoredMeasurementPlanAnyVersion, shellQuote, trackedQueriesLockedByRun, validationError } from '@canonry/canonry-contracts'
import { parseStoredAuthoring } from './measurement-draft-repo.js'

/**
 * Pre-delete safety net: copy each query's `query` text into the
 * `query_text` column on every snapshot that references it. Snapshots
 * inserted since ~2026-04-08 already carry their `query_text` (the
 * job-runner populates it at insert time), so this is a no-op for new
 * data; it fills snapshots with NULL `query_text`. Existing wording is
 * frozen evidence and must never be overwritten. After this, deleting the query row sets
 * `query_id` to NULL via the FK but leaves `query_text` intact — so
 * the timeline endpoint's text-fallback can still attribute the
 * snapshot if a query with the same text exists later.
 *
 * Without this safeguard, removing a catalog row can detach historical
 * answers from their original question.
 *
 * Pass `queryIds` to scope to a specific subset; omit to cover every
 * query in the project (used by single-row delete paths).
 */
export function preserveSnapshotQueryText(
  tx: Pick<DatabaseClient, 'select' | 'update'>,
  projectId: string,
  queryIds?: string[],
): void {
  const candidates = queryIds && queryIds.length > 0
    ? tx.select({ id: queries.id, text: queries.query })
        .from(queries)
        .where(and(eq(queries.projectId, projectId), inArray(queries.id, queryIds)))
        .all()
    : tx.select({ id: queries.id, text: queries.query })
        .from(queries)
        .where(eq(queries.projectId, projectId))
        .all()
  for (const q of candidates) {
    tx.update(querySnapshots)
      .set({ queryText: q.text })
      .where(and(eq(querySnapshots.queryId, q.id), isNull(querySnapshots.queryText)))
      .run()
  }
}

/**
 * The query ids the active measurement plan or the open draft holds, or null
 * when either document cannot be read. A held row is part of a published or
 * authored measurement, so a merge keeps it rather than folding it away.
 */
export function measurementHeldQueryIds(db: Pick<DatabaseClient, 'select'>, projectId: string): Set<string> | null {
  const held = new Set<string>()
  const pointer = db.select({ activeVersionId: measurementPlans.activeVersionId })
    .from(measurementPlans).where(eq(measurementPlans.projectId, projectId)).get()
  if (pointer) {
    const version = db.select({ canonicalJson: measurementPlanVersions.canonicalJson })
      .from(measurementPlanVersions)
      .where(and(eq(measurementPlanVersions.projectId, projectId), eq(measurementPlanVersions.id, pointer.activeVersionId)))
      .get()
    if (!version) return null
    try {
      const plan = parseStoredMeasurementPlanAnyVersion(version.canonicalJson)
      for (const snapshot of plan.querySnapshots) held.add(snapshot.queryId)
      if (plan.schemaVersion === 1) {
        for (const selection of plan.targetQuerySelections) for (const queryId of selection.queryIds) held.add(queryId)
      } else {
        for (const assignment of plan.assignments) held.add(assignment.queryId)
      }
    } catch {
      return null
    }
  }
  const draft = db.select({ authoringJson: measurementPlanDrafts.authoringJson })
    .from(measurementPlanDrafts).where(eq(measurementPlanDrafts.projectId, projectId)).get()
  if (draft) {
    try {
      for (const assignment of parseStoredAuthoring(draft.authoringJson).assignments) held.add(assignment.queryId)
    } catch {
      return null
    }
  }
  return held
}

/**
 * The row kept when stored spellings of one query fold into one: the one
 * spelling the active plan or open draft holds, so the measurement keeps its
 * ids, otherwise the earliest stored. `rows` come earliest first, by
 * `(createdAt, id)`. The startup merge and a replace both keep this row.
 */
export function keptSpelling<Row extends { id: string }>(rows: readonly Row[], held: ReadonlySet<string> | null): Row {
  const heldRows = held === null ? [] : rows.filter(row => held.has(row.id))
  return heldRows.length === 1 ? heldRows[0]! : rows[0]!
}

/**
 * Fold stored spellings of one query into the row kept for it: each dropped
 * row's answers, provider batch requests and query-set items move to the kept
 * row (a set that already holds the kept row drops the item), then the
 * dropped rows are deleted. An answer keeps the text it was asked with, so a
 * sweep's frozen definition still finds it in its own slot. Returns how many
 * answers moved. Must run inside the caller's transaction.
 */
export function foldSpellings(
  tx: Pick<DatabaseClient, 'select' | 'update' | 'delete'>,
  projectId: string,
  keptId: string,
  droppedIds: readonly string[],
): number {
  if (droppedIds.length === 0) return 0
  preserveSnapshotQueryText(tx, projectId, [...droppedIds])
  let answersMoved = 0
  for (const droppedId of droppedIds) {
    answersMoved += tx.update(querySnapshots).set({ queryId: keptId }).where(eq(querySnapshots.queryId, droppedId)).run().changes
    tx.update(providerBatchRequests).set({ queryId: keptId }).where(eq(providerBatchRequests.queryId, droppedId)).run()
    for (const item of tx.select().from(measurementQuerySetItems).where(eq(measurementQuerySetItems.queryId, droppedId)).all()) {
      const keptInSet = tx.select({ id: measurementQuerySetItems.id }).from(measurementQuerySetItems).where(and(
        eq(measurementQuerySetItems.querySetId, item.querySetId),
        eq(measurementQuerySetItems.queryId, keptId),
      )).get()
      if (keptInSet) tx.delete(measurementQuerySetItems).where(eq(measurementQuerySetItems.id, item.id)).run()
      else tx.update(measurementQuerySetItems).set({ queryId: keptId }).where(eq(measurementQuerySetItems.id, item.id)).run()
    }
  }
  tx.delete(queries).where(inArray(queries.id, [...droppedIds])).run()
  return answersMoved
}

export interface QueryCatalogMutationScope {
  projectId: string
  projectName: string
}

/**
 * Return every existing catalog row a declarative replacement would change.
 * Insertions have no prior identity to freeze, while removals, duplicate
 * collapse, and raw-text relabels can each mutate a plan or draft reference.
 */
export function changedQueryIdsForReplace(diff: QueryReplaceDiff): string[] {
  const changed = new Set<string>()
  for (const duplicate of diff.duplicates) changed.add(duplicate.id)
  for (const removed of diff.removed) changed.add(removed.id)
  for (const kept of diff.kept) {
    if (kept.currentText !== kept.incomingText) changed.add(kept.id)
  }
  return [...changed]
}

/**
 * Guard the legacy mutable catalog surface without treating every Advanced
 * project as immutable. Published-plan snapshots and draft assignments are
 * the authoritative references: changing one of those rows must use the
 * measurement workspace; an actually unassigned catalog row remains safe to
 * clean up. This must be called from the same transaction as the write.
 */
export function assertQueryCatalogMutationAllowed(
  tx: Pick<DatabaseClient, 'select'>,
  scope: QueryCatalogMutationScope,
  affectedQueryIds: readonly string[],
  addsQueries = false,
): void {
  if (affectedQueryIds.length === 0 && !addsQueries) return

  const heldBy = new Map<string, Set<'plan' | 'draft'>>()
  const protect = (queryId: string, holder: 'plan' | 'draft') => {
    const holders = heldBy.get(queryId) ?? new Set<'plan' | 'draft'>()
    holders.add(holder)
    heldBy.set(queryId, holders)
  }
  let planSchemaVersion: number | null = null
  const activePlan = tx.select({ activeVersionId: measurementPlans.activeVersionId })
    .from(measurementPlans)
    .where(eq(measurementPlans.projectId, scope.projectId))
    .get()

  if (activePlan) {
    const version = tx.select({ canonicalJson: measurementPlanVersions.canonicalJson })
      .from(measurementPlanVersions)
      .where(and(
        eq(measurementPlanVersions.projectId, scope.projectId),
        eq(measurementPlanVersions.id, activePlan.activeVersionId),
      ))
      .get()
    if (!version) {
      throw validationError('Tracked queries cannot be changed because the active measurement plan is unavailable. Reload and try again.')
    }

    let plan: ReturnType<typeof parseStoredMeasurementPlanAnyVersion>
    try {
      plan = parseStoredMeasurementPlanAnyVersion(version.canonicalJson)
    } catch {
      throw validationError('Tracked queries cannot be changed because the active measurement plan is unavailable. Reload and try again.')
    }
    planSchemaVersion = plan.schemaVersion
    for (const snapshot of plan.querySnapshots) protect(snapshot.queryId, 'plan')
    if (plan.schemaVersion === 1) {
      for (const selection of plan.targetQuerySelections) {
        for (const queryId of selection.queryIds) protect(queryId, 'plan')
      }
    } else {
      for (const assignment of plan.assignments) protect(assignment.queryId, 'plan')
    }
  }

  const draft = tx.select({ authoringJson: measurementPlanDrafts.authoringJson })
    .from(measurementPlanDrafts)
    .where(eq(measurementPlanDrafts.projectId, scope.projectId))
    .get()
  if (draft) {
    let authoring: ReturnType<typeof parseStoredAuthoring>
    try {
      authoring = parseStoredAuthoring(draft.authoringJson)
    } catch {
      throw validationError('Tracked queries cannot be changed because the measurement draft is unavailable. Reload and try again.')
    }
    for (const assignment of authoring.assignments) protect(assignment.queryId, 'draft')
  }

  const held = [...new Set(affectedQueryIds)].filter(queryId => heldBy.has(queryId))
  if (held.length > 0) throw queriesHeldByMeasurement(tx, scope, held, heldBy, planSchemaVersion)

  assertNoActivePlanlessSweep(tx, scope)
}

/** Catalog changes must not delete or replace inputs held by a planless sweep. */
export function assertNoActivePlanlessSweep(
  tx: Pick<DatabaseClient, 'select'>,
  scope: QueryCatalogMutationScope,
): void {
  // A run keeps its queue-time execution mode even if a plan was published
  // later. Check the run itself, inside the catalog mutation transaction.
  const activeRun = tx.select({ id: runs.id }).from(runs).where(and(
    eq(runs.projectId, scope.projectId),
    eq(runs.kind, RunKinds['answer-visibility']),
    inArray(runs.status, [RunStatuses.queued, RunStatuses.running]),
    isNull(runs.measurementPlanVersionId),
  )).get()
  if (activeRun) throw trackedQueriesLockedByRun(scope.projectName, activeRun.id)
}

/** How many held queries a refusal names in its message; `details.queries` lists up to `HELD_QUERY_DETAIL_LIMIT`. */
const HELD_QUERY_MESSAGE_LIMIT = 3
const HELD_QUERY_DETAIL_LIMIT = 50

/**
 * Where a held query can change, and how, by what holds it.
 *
 * A schema v2 plan changes in the query workspace (the Queries tab, or
 * query-preview then query-commit), which rewrites the query and the plan
 * together: the catalog edit that was refused would only be refused again,
 * so the step is to make the change there. A draft holds its own
 * assignments until they are removed or the draft is discarded, after which
 * the edit can be retried. A schema v1 plan holds every query it measures,
 * and the query workspace refuses a v1 plan, so its setup is republished as
 * schema v2 first; republishing v1 again would hold the same queries.
 *
 * Every CLI step names its input: the workspace operations read a change
 * file, and the draft operations an action file, so an agent can run them
 * as written.
 */
function heldQueryRemediation(
  projectName: string,
  heldCount: number,
  holders: ReadonlySet<'plan' | 'draft'>,
  planSchemaVersion: number | null,
): string {
  const project = shellQuote(projectName)
  const advanced = (operation: string, input?: string) => `\`canonry measurement-plan advanced ${project} ${operation}${input ? ` ${input}` : ''}\``
  const workspaceChange = `preview and commit the change with ${advanced('query-preview', '<change.json>')} and ${advanced('query-commit', '<change.json>')}. `
    + `The change file holds the removals or edits and expectedWorkspaceVersion (the workspaceVersion from ${advanced('query-workspace')}); `
    + 'for the commit, add the previewToken and reviewedAt the preview returns.'
  if (holders.has('plan') && planSchemaVersion === 1) {
    return 'The published plan uses schema v1, which holds every query it measures, so republish the setup first: '
      + "choose Republish setup under Advanced measurement in the project's Settings, publish it, then make this change in Queries. "
      + `From the CLI: republish with ${advanced('draft-action', '<action.json>')} (the create, compile-preview and publish actions, in turn), then ${workspaceChange}`
  }
  if (holders.has('plan')) {
    return `Make this change in Queries, which updates the query and the plan together. From the CLI: ${workspaceChange}`
  }
  // The dashboard labels the way into an open draft by the active plan: Republish setup over a v1 plan, Continue setup otherwise.
  const openDraft = planSchemaVersion === 1 ? 'Republish setup' : 'Continue setup'
  return `Remove ${heldCount === 1 ? 'its' : 'their'} assignments from the measurement draft, or discard the draft, then retry: `
    + `choose ${openDraft} under Advanced measurement in the project's Settings. `
    + `From the CLI: ${advanced('draft-action', '<action.json>')} with the remove-assignment or discard action and the etag that ${advanced('draft')} returns.`
}

/**
 * The refusal for a catalog edit that would change queries the published
 * plan or its draft still references: it names the queries, which reference
 * holds them, and where the change can be made instead.
 */
function queriesHeldByMeasurement(
  tx: Pick<DatabaseClient, 'select'>,
  scope: QueryCatalogMutationScope,
  held: readonly string[],
  heldBy: ReadonlyMap<string, ReadonlySet<'plan' | 'draft'>>,
  planSchemaVersion: number | null,
) {
  const textById = new Map(tx.select({ id: queries.id, text: queries.query }).from(queries)
    .where(and(eq(queries.projectId, scope.projectId), inArray(queries.id, held.slice(0, HELD_QUERY_DETAIL_LIMIT)))).all()
    .map(row => [row.id, row.text]))
  const named = held.slice(0, HELD_QUERY_MESSAGE_LIMIT).map(queryId => `"${textById.get(queryId) ?? queryId}"`)
  const more = held.length - named.length
  const holders = new Set(held.flatMap(queryId => [...heldBy.get(queryId)!]))
  const where = holders.size === 2 ? 'the published measurement plan and its draft' : holders.has('plan') ? 'the published measurement plan' : 'the measurement draft'
  const remediation = heldQueryRemediation(scope.projectName, held.length, holders, planSchemaVersion)
  return validationError(
    `${held.length === 1 ? 'This query is' : `${held.length} of these queries are`} assigned to ${where}: ${named.join(', ')}${more > 0 ? ` and ${more} more` : ''}. ${remediation}`,
    {
      displayToOperator: true,
      reason: 'query-assigned-to-measurement',
      queries: held.slice(0, HELD_QUERY_DETAIL_LIMIT).map(queryId => ({ queryId, query: textById.get(queryId) ?? null, heldBy: [...heldBy.get(queryId)!].sort() })),
      heldCount: held.length,
      planSchemaVersion,
      remediation,
    },
  )
}

/** Check the legacy replacement inside the same transaction as its writes. */
export function assertQueryReplacementAllowed(
  tx: Pick<DatabaseClient, 'select'>,
  scope: QueryCatalogMutationScope,
  incomingTexts: string[],
): void {
  const diff = diffStoredProjectQueries(tx, scope.projectId, incomingTexts)
  assertQueryCatalogMutationAllowed(tx, scope, changedQueryIdsForReplace(diff), diff.insertedTexts.length > 0)
}

/**
 * `diffProjectQueries` against the project's stored queries, earliest first,
 * and the ids its measurement holds, so a replace, its preview and the
 * startup merge keep the same row of a group of spellings.
 */
export function diffStoredProjectQueries(
  tx: Pick<DatabaseClient, 'select'>,
  projectId: string,
  incomingTexts: readonly string[],
): QueryReplaceDiff {
  const existing = tx.select({ id: queries.id, text: queries.query })
    .from(queries)
    .where(eq(queries.projectId, projectId))
    .orderBy(asc(queries.createdAt), asc(queries.id))
    .all()
  return diffProjectQueries(existing, incomingTexts, measurementHeldQueryIds(tx, projectId))
}

export interface QueryReplaceDiff {
  /** Rows kept because their normalized text is in the incoming list. `incomingText` is the raw incoming form (may differ from `currentText` in case/whitespace only). */
  kept: Array<{ id: string; currentText: string; incomingText: string }>
  /** Pre-existing rows whose normalized text equals a kept row's — their snapshots reparent onto `keptId`, then the row is deleted. */
  duplicates: Array<{ id: string; text: string; keptId: string }>
  /** Rows whose normalized text left the basket entirely — deleted after the text safety net. */
  removed: Array<{ id: string; text: string }>
  /** Incoming texts (first occurrence per normalized key, trimmed) with no existing row. */
  insertedTexts: string[]
}

/**
 * Pure diff between a project's existing tracked-query rows and an incoming
 * declarative list. Matching is by `normalizeQueryText` (trim + lowercase).
 * Incoming texts are stored trimmed and a blank one is ignored, as an add
 * does. Incoming duplicates collapse to their first occurrence — a
 * declarative list is a set; duplicate rows would double-probe the same
 * query on every sweep. Pre-existing rows that share a normalized text
 * (possible because the DB uniqueness is on the RAW text) resolve to one
 * kept row, chosen by `keptSpelling` (so `existing` must come earliest
 * first); the extras are classified `duplicates` so the caller can fold
 * them into it instead of detaching their snapshots.
 *
 * Read through `diffStoredProjectQueries`, which the replace-preview endpoint
 * shares with `replaceProjectQueries` — one diff, two consumers, no drift.
 */
export function diffProjectQueries(
  existing: ReadonlyArray<{ id: string; text: string }>,
  incomingTexts: readonly string[],
  held: ReadonlySet<string> | null = null,
): QueryReplaceDiff {
  const groups = new Map<string, Array<{ id: string; text: string }>>()
  for (const row of existing) {
    const key = normalizeQueryText(row.text)
    const group = groups.get(key)
    if (group) group.push(row)
    else groups.set(key, [row])
  }

  const kept: QueryReplaceDiff['kept'] = []
  const duplicates: QueryReplaceDiff['duplicates'] = []
  const removed: QueryReplaceDiff['removed'] = []
  const insertedTexts: string[] = []
  const seenIncoming = new Set<string>()

  for (const raw of incomingTexts) {
    const text = raw.trim()
    if (!text) continue
    const key = normalizeQueryText(text)
    if (seenIncoming.has(key)) continue
    seenIncoming.add(key)

    const group = groups.get(key)
    if (group) {
      groups.delete(key)
      const canonical = keptSpelling(group, held)
      kept.push({ id: canonical.id, currentText: canonical.text, incomingText: text })
      for (const extra of group) {
        if (extra.id !== canonical.id) duplicates.push({ id: extra.id, text: extra.text, keptId: canonical.id })
      }
    } else {
      insertedTexts.push(text)
    }
  }

  for (const group of groups.values()) {
    for (const row of group) removed.push({ id: row.id, text: row.text })
  }

  return { kept, duplicates, removed, insertedTexts }
}

/**
 * Declarative replace of a project's tracked queries that PRESERVES row
 * identity for unchanged texts. Tracked-query rows are the FK anchor for
 * every historical `query_snapshots` row (`query_id` is ON DELETE SET
 * NULL), so a delete-all + reinsert of a textually identical list mints
 * new UUIDs and silently orphans all history — the FK-based dashboard
 * attribution collapses while text-fallback readers keep working. This
 * is the idempotency rule at the row level: applying the same input
 * twice must leave the same rows.
 *
 * Semantics (see `diffProjectQueries` for the matching rules):
 * - Kept rows keep id, createdAt, and provenance. A casing/whitespace-only
 *   change updates the stored text in place.
 * - Pre-existing same-normalized-text duplicates fold into the kept row
 *   (`foldSpellings`): their snapshots, batch requests and query-set items
 *   move to it (same tracked query semantically), then the extra rows are
 *   deleted. Each snapshot keeps its own `queryText`, so a frozen sweep
 *   still reads it in the slot it was asked in.
 * - Rows whose text left the list are deleted, AFTER the
 *   `preserveSnapshotQueryText` safety net stamps their text onto any
 *   referencing snapshot missing it.
 *
 * Write ordering matters: duplicate/removed rows are deleted BEFORE kept
 * rows are renamed, so a rename onto a duplicate's exact raw text (e.g.
 * keeping `Best AEO Agency` while `best aeo agency` also exists, incoming
 * `best aeo agency`) cannot trip the UNIQUE(project_id, query) index.
 * After the dedup pass every kept row has a distinct normalized key, and a
 * rename target normalizes to its own row's key, so renames cannot collide
 * with each other or with the fresh inserts.
 *
 * Must run inside the caller's transaction.
 */
export function replaceProjectQueries(
  tx: Pick<DatabaseClient, 'select' | 'update' | 'insert' | 'delete'>,
  projectId: string,
  incomingTexts: string[],
  now: string,
): QueryReplaceDiff {
  const diff = diffStoredProjectQueries(tx, projectId, incomingTexts)

  const changedIds = changedQueryIdsForReplace(diff)
  if (changedIds.length > 0) preserveSnapshotQueryText(tx, projectId, changedIds)

  // 1. Duplicates fold into their kept row, as the startup merge folds them.
  //    Missing historical text was filled before changing their attribution.
  for (const dup of diff.duplicates) foldSpellings(tx, projectId, dup.keptId, [dup.id])

  // 2. Genuinely removed rows: stamp their text onto referencing snapshots,
  //    then delete (FK sets those snapshots' query_id to NULL).
  if (diff.removed.length > 0) {
    const removedIds = diff.removed.map((r) => r.id)
    tx.delete(queries).where(inArray(queries.id, removedIds)).run()
  }

  // 3. Renames — safe only now that every conflicting raw text is gone.
  for (const keptRow of diff.kept) {
    if (keptRow.currentText !== keptRow.incomingText) {
      tx.update(queries).set({ query: keptRow.incomingText }).where(eq(queries.id, keptRow.id)).run()
    }
  }

  // 4. Brand-new texts.
  for (const text of diff.insertedTexts) {
    tx.insert(queries).values({
      id: crypto.randomUUID(),
      projectId,
      query: text,
      provenance: 'cli',
      createdAt: now,
    }).run()
  }

  return diff
}
