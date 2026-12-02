import crypto from 'node:crypto'
import { and, asc, eq, inArray } from 'drizzle-orm'
import type { DatabaseClient } from '@canonry/canonry-db'
import {
  measurementPlanDrafts,
  measurementPlans,
  measurementPlanVersions,
  measurementQuerySetItems,
  projects,
  providerBatchRequests,
  queries,
  querySnapshots,
  runs,
} from '@canonry/canonry-db'
import { RunKinds, RunStatuses, normalizeQueryText, parseStoredMeasurementPlanAnyVersion } from '@canonry/canonry-contracts'
import { writeAuditLog } from './helpers.js'
import { parseStoredAuthoring } from './measurement-draft-repo.js'
import { preserveSnapshotQueryText } from './query-replace.js'

/**
 * ONE TRACKED QUERY PER TEXT, IGNORING CASE AND SURROUNDING SPACES.
 *
 * `queries` is unique on the exact text, so `Root canal` and `root canal`
 * could both be stored, and every reader that matches answers by
 * `normalizeQueryText` then mixed their history. A tracked query's identity
 * is its `normalizeQueryText` key: an add that matches a tracked query under
 * another spelling is that query, and pairs stored before this rule are
 * merged into their earliest row by `mergeCaseVariantQueries`.
 */

type Reader = Pick<DatabaseClient, 'select'>
type Writer = Pick<DatabaseClient, 'select' | 'insert' | 'update' | 'delete'>

export interface AlreadyTrackedQuery {
  /** The text as the caller sent it. */
  query: string
  /** The tracked spelling it matched. */
  trackedAs: string
}

/**
 * Add queries to a project's basket, skipping any whose `normalizeQueryText`
 * key is already tracked or already listed earlier in `texts`. Each text is
 * stored trimmed; a blank one is ignored. Returns the texts added and the
 * ones that matched a tracked query under a different spelling.
 */
export function appendProjectQueries(
  tx: Writer,
  projectId: string,
  texts: readonly string[],
  now: string,
  provenance: string,
): { added: string[]; alreadyTracked: AlreadyTrackedQuery[] } {
  const tracked = new Map<string, string>()
  for (const row of tx.select({ query: queries.query }).from(queries).where(eq(queries.projectId, projectId)).all()) {
    const key = normalizeQueryText(row.query)
    if (!tracked.has(key)) tracked.set(key, row.query)
  }
  const added: string[] = []
  const alreadyTracked: AlreadyTrackedQuery[] = []
  for (const raw of texts) {
    const text = raw.trim()
    if (!text) continue
    const key = normalizeQueryText(text)
    const existing = tracked.get(key)
    if (existing !== undefined) {
      if (existing !== text && !alreadyTracked.some(entry => entry.query === text)) alreadyTracked.push({ query: text, trackedAs: existing })
      continue
    }
    tx.insert(queries).values({ id: crypto.randomUUID(), projectId, query: text, provenance, createdAt: now }).run()
    tracked.set(key, text)
    added.push(text)
  }
  return { added, alreadyTracked }
}

/**
 * The query ids the active measurement plan or the open draft holds, or null
 * when either document cannot be read. A held row is part of a published or
 * authored measurement, so nothing here may merge it away.
 */
export function measurementHeldQueryIds(db: Reader, projectId: string): Set<string> | null {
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
 * Why a pair of case variants is still stored as two queries: a plan or draft
 * holds it, a sweep was running, a plan or draft could not be read, or the
 * next merge pass has not run yet.
 */
export type CaseVariantHoldReason = 'measurement' | 'sweep' | 'unreadable-plan' | 'pending'

export interface CaseVariantGroup {
  /** Every stored spelling, earliest first. */
  rows: Array<{ id: string; query: string; createdAt: string; held: boolean }>
}

/** The project's queries that share a `normalizeQueryText` key with another, earliest first in each group. */
export function caseVariantGroups(db: Reader, projectId: string, held: ReadonlySet<string> = new Set()): CaseVariantGroup[] {
  const rows = db.select({ id: queries.id, query: queries.query, createdAt: queries.createdAt })
    .from(queries)
    .where(eq(queries.projectId, projectId))
    .orderBy(asc(queries.createdAt), asc(queries.id))
    .all()
  const byKey = new Map<string, CaseVariantGroup['rows']>()
  for (const row of rows) {
    const key = normalizeQueryText(row.query)
    const group = byKey.get(key) ?? []
    group.push({ ...row, held: held.has(row.id) })
    byKey.set(key, group)
  }
  return [...byKey.values()].filter(group => group.length > 1).map(group => ({ rows: group }))
}

/** True while an answer-visibility sweep is queued or running: it holds query ids it will write snapshots for. */
function sweepActive(db: Reader, projectId: string): boolean {
  return db.select({ id: runs.id }).from(runs).where(and(
    eq(runs.projectId, projectId),
    eq(runs.kind, RunKinds['answer-visibility']),
    inArray(runs.status, [RunStatuses.queued, RunStatuses.running]),
  )).get() !== undefined
}

export interface CaseVariantMerge {
  kept: { id: string; query: string }
  merged: Array<{ id: string; query: string }>
  snapshotsMoved: number
}

export interface CaseVariantMergeResult {
  merged: CaseVariantMerge[]
  /** Groups left as they are, and why. */
  unmerged: Array<{ spellings: string[]; reason: CaseVariantHoldReason }>
}

/**
 * Merge every group of case variants a project stores into one row: the row
 * the active plan or open draft holds when exactly one spelling is held (so
 * the measurement keeps its ids and no plan document changes), otherwise the
 * earliest. The other rows' snapshots, query-set items and batch requests
 * move to the kept row, then those rows are deleted, with one audit entry per
 * group. A group with two or more held spellings is left alone, since merging
 * it would rewrite a published or authored measurement, and so is every
 * group while a sweep is queued or running, since it writes snapshots against
 * the ids it started with. Idempotent: a second run finds nothing to merge.
 * Must run inside the caller's transaction.
 */
export function mergeCaseVariantQueries(tx: Writer, projectId: string): CaseVariantMergeResult {
  const groups = caseVariantGroups(tx, projectId)
  if (groups.length === 0) return { merged: [], unmerged: [] }
  const spellings = (group: CaseVariantGroup) => group.rows.map(row => row.query)
  if (sweepActive(tx, projectId)) {
    return { merged: [], unmerged: groups.map(group => ({ spellings: spellings(group), reason: 'sweep' as const })) }
  }
  const held = measurementHeldQueryIds(tx, projectId)
  if (!held) {
    return { merged: [], unmerged: groups.map(group => ({ spellings: spellings(group), reason: 'unreadable-plan' as const })) }
  }

  const result: CaseVariantMergeResult = { merged: [], unmerged: [] }
  for (const group of groups) {
    const heldRows = group.rows.filter(row => held.has(row.id))
    if (heldRows.length > 1) {
      result.unmerged.push({ spellings: spellings(group), reason: 'measurement' })
      continue
    }
    const kept = heldRows[0] ?? group.rows[0]
    const later = group.rows.filter(row => row.id !== kept!.id)
    const laterIds = later.map(row => row.id)
    // A merged spelling stays on its own answers as their recorded wording.
    preserveSnapshotQueryText(tx, projectId, laterIds)
    let snapshotsMoved = 0
    for (const row of later) {
      snapshotsMoved += tx.update(querySnapshots).set({ queryId: kept!.id }).where(eq(querySnapshots.queryId, row.id)).run().changes
      tx.update(providerBatchRequests).set({ queryId: kept!.id }).where(eq(providerBatchRequests.queryId, row.id)).run()
      // A set holds a query once: move the item unless the set already holds the kept row.
      for (const item of tx.select().from(measurementQuerySetItems).where(eq(measurementQuerySetItems.queryId, row.id)).all()) {
        const keptInSet = tx.select({ id: measurementQuerySetItems.id }).from(measurementQuerySetItems).where(and(
          eq(measurementQuerySetItems.querySetId, item.querySetId),
          eq(measurementQuerySetItems.queryId, kept!.id),
        )).get()
        if (keptInSet) tx.delete(measurementQuerySetItems).where(eq(measurementQuerySetItems.id, item.id)).run()
        else tx.update(measurementQuerySetItems).set({ queryId: kept!.id }).where(eq(measurementQuerySetItems.id, item.id)).run()
      }
    }
    tx.delete(queries).where(inArray(queries.id, laterIds)).run()
    writeAuditLog(tx, {
      projectId,
      actor: 'system',
      action: 'queries.merged',
      entityType: 'query',
      entityId: kept!.id,
      diff: { kept: kept!.query, merged: later.map(row => row.query), snapshotsMoved, reason: 'case-variant' },
    })
    result.merged.push({ kept: { id: kept!.id, query: kept!.query }, merged: later.map(row => ({ id: row.id, query: row.query })), snapshotsMoved })
  }
  return result
}

/** Run `mergeCaseVariantQueries` for every project, one transaction each; a project that fails is skipped and reported. */
export function mergeCaseVariantQueriesEverywhere(
  db: DatabaseClient,
  onError: (projectId: string, error: unknown) => void,
): { projects: number; merged: number } {
  let projectsMerged = 0
  let merged = 0
  for (const project of db.select({ id: projects.id }).from(projects).all()) {
    try {
      const result = db.transaction(tx => mergeCaseVariantQueries(tx, project.id), { behavior: 'immediate' })
      if (result.merged.length > 0) projectsMerged += 1
      merged += result.merged.reduce((sum, group) => sum + group.merged.length, 0)
    } catch (error) {
      onError(project.id, error)
    }
  }
  return { projects: projectsMerged, merged }
}

/** The case-variant groups a project still stores and why each is not merged yet, for the doctor check. */
export function readUnmergedCaseVariants(db: Reader, projectId: string): Array<{ spellings: string[]; reason: CaseVariantHoldReason }> {
  const groups = caseVariantGroups(db, projectId)
  if (groups.length === 0) return []
  const spellings = (group: CaseVariantGroup) => group.rows.map(row => row.query)
  const held = measurementHeldQueryIds(db, projectId)
  if (!held) return groups.map(group => ({ spellings: spellings(group), reason: 'unreadable-plan' as const }))
  const active = sweepActive(db, projectId)
  return groups.map(group => ({
    spellings: spellings(group),
    reason: group.rows.filter(row => held.has(row.id)).length > 1 ? 'measurement' as const : active ? 'sweep' as const : 'pending' as const,
  }))
}
