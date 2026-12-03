import crypto from 'node:crypto'
import { and, asc, eq, inArray } from 'drizzle-orm'
import type { DatabaseClient } from '@canonry/canonry-db'
import { queries, runs } from '@canonry/canonry-db'
import { RunKinds, RunStatuses, normalizeQueryText } from '@canonry/canonry-contracts'
import { writeAuditLog } from './helpers.js'
import { foldSpellings, keptSpelling, measurementHeldQueryIds } from './query-replace.js'

/**
 * ONE TRACKED QUERY PER TEXT, IGNORING CASE AND SURROUNDING SPACES.
 *
 * `queries` is unique on the exact text, so `Root canal` and `root canal`
 * could both be stored, and every reader that matches answers by
 * `normalizeQueryText` then mixed their history. A tracked query's identity
 * is its `normalizeQueryText` key: an add that matches a tracked query under
 * another spelling is that query, and pairs stored before this rule are
 * merged by `mergeCaseVariantQueries` into the row `keptSpelling` names,
 * the same row a replace keeps.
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
 * earliest (`keptSpelling`). The other rows fold into it (`foldSpellings`):
 * their snapshots, query-set items and batch requests move to the kept row
 * and the rows are deleted, with one audit entry per group. Each snapshot
 * keeps the text it was asked with, so a sweep's frozen definition still
 * reads it in its own slot. A group with two or more held spellings is left alone, since merging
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
    const kept = keptSpelling(group.rows, held)
    const later = group.rows.filter(row => row.id !== kept.id)
    // A merged spelling stays on its own answers as their recorded wording.
    const snapshotsMoved = foldSpellings(tx, projectId, kept.id, later.map(row => row.id))
    writeAuditLog(tx, {
      projectId,
      actor: 'system',
      action: 'queries.merged',
      entityType: 'query',
      entityId: kept.id,
      diff: { kept: kept.query, merged: later.map(row => row.query), snapshotsMoved, reason: 'case-variant' },
    })
    result.merged.push({ kept: { id: kept.id, query: kept.query }, merged: later.map(row => ({ id: row.id, query: row.query })), snapshotsMoved })
  }
  return result
}

/**
 * The projects that store at least one pair of case variants, found with one
 * read of every basket. The key is `normalizeQueryText`, the merge's own,
 * which folds case beyond ASCII as SQLite's `LOWER` does not.
 */
function projectsStoringCaseVariants(db: Reader): string[] {
  const seen = new Set<string>()
  const found = new Set<string>()
  for (const row of db.select({ projectId: queries.projectId, query: queries.query }).from(queries).all()) {
    const key = JSON.stringify([row.projectId, normalizeQueryText(row.query)])
    if (seen.has(key)) found.add(row.projectId)
    else seen.add(key)
  }
  return [...found].sort()
}

/**
 * Run `mergeCaseVariantQueries` for every project that stores a pair, one
 * write transaction each; a project with no pair never takes the write lock.
 * A project that fails is skipped and reported.
 */
export function mergeCaseVariantQueriesEverywhere(
  db: DatabaseClient,
  onError: (projectId: string, error: unknown) => void,
): { projects: number; merged: number } {
  let projectsMerged = 0
  let merged = 0
  for (const projectId of projectsStoringCaseVariants(db)) {
    try {
      const result = db.transaction(tx => mergeCaseVariantQueries(tx, projectId), { behavior: 'immediate' })
      if (result.merged.length > 0) projectsMerged += 1
      merged += result.merged.reduce((sum, group) => sum + group.merged.length, 0)
    } catch (error) {
      onError(projectId, error)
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
