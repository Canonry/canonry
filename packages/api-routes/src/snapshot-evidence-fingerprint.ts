import { createHash } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { querySnapshots, type DatabaseClient } from '@canonry/canonry-db'

type SnapshotRow = typeof querySnapshots.$inferSelect

const RUN_FINGERPRINT_CACHE_MAX_ENTRIES = 64

interface SqliteStatementLike {
  get: () => unknown
}

interface SqliteClientLike {
  pragma?: (sql: string, opts?: { simple?: boolean }) => unknown
  prepare?: (sql: string) => SqliteStatementLike
}

interface ConnectionFingerprintCache {
  totalChangesStmt: SqliteStatementLike
  entries: Map<string, { stamp: string; fingerprint: string }>
}

const connectionFingerprintCaches = new WeakMap<object, ConnectionFingerprintCache>()

/**
 * A cheap, connection-scoped SQLite mutation stamp combining cross-connection
 * commits (`PRAGMA data_version`) and same-connection DML (`total_changes()`).
 * Any insert, update, delete, or cascade on this connection or any other WAL
 * connection advances the stamp, so a matching stamp proves the stored rows
 * for `runId` are byte-for-byte unchanged.
 */
function readSqliteChangeStamp(db: DatabaseClient): { cache: ConnectionFingerprintCache; stamp: string } | null {
  const client = (db as { $client?: SqliteClientLike }).$client
  if (!client || typeof client.pragma !== 'function' || typeof client.prepare !== 'function') return null
  try {
    let cache = connectionFingerprintCaches.get(client)
    if (!cache) {
      cache = {
        totalChangesStmt: client.prepare('SELECT total_changes() AS changes'),
        entries: new Map(),
      }
      connectionFingerprintCaches.set(client, cache)
    }
    const dataVersion = client.pragma('data_version', { simple: true })
    const row = cache.totalChangesStmt.get() as { changes?: unknown } | undefined
    if (typeof dataVersion !== 'number' || typeof row?.changes !== 'number') return null
    return { cache, stamp: `${dataVersion}:${row.changes}` }
  } catch {
    return null
  }
}

/**
 * Read a run's `snapshotEvidenceFingerprint`, reusing a connection-scoped LRU
 * entry while SQLite's change stamp is unchanged so paginated/filtered overview
 * hits avoid re-reading and SHA-256 hashing every snapshot blob on every click.
 *
 * When a fresh read is required, the loaded `snapshots` are returned alongside
 * the fingerprint so a cache-miss builder reuses them without a second query.
 */
export function readRunSnapshotEvidenceFingerprint(
  db: DatabaseClient,
  runId: string,
): { evidenceFingerprint: string; snapshots: SnapshotRow[] | null } {
  const state = readSqliteChangeStamp(db)
  if (state) {
    const hit = state.cache.entries.get(runId)
    if (hit && hit.stamp === state.stamp) {
      state.cache.entries.delete(runId)
      state.cache.entries.set(runId, hit)
      return { evidenceFingerprint: hit.fingerprint, snapshots: null }
    }
  }

  const snapshots = db.select().from(querySnapshots).where(eq(querySnapshots.runId, runId)).all()
  const evidenceFingerprint = snapshotEvidenceFingerprint(snapshots)

  if (state) {
    state.cache.entries.delete(runId)
    state.cache.entries.set(runId, { stamp: state.stamp, fingerprint: evidenceFingerprint })
    if (state.cache.entries.size > RUN_FINGERPRINT_CACHE_MAX_ENTRIES) {
      const oldest = state.cache.entries.keys().next().value
      if (oldest !== undefined) state.cache.entries.delete(oldest)
    }
  }

  return { evidenceFingerprint, snapshots }
}

/**
 * The fingerprint a measurement paging cursor pins: a hash over the displayed
 * run's stored answers, so a cursor minted before those answers changed is
 * refused rather than walked over different evidence.
 *
 * It covers what an answer SAID and where it points, not how it was obtained.
 * The dispatch provenance columns (`dispatchMode`, `providerBatchId`,
 * `stopReason`, `usage`) are left out, so the upgrade that added them, and any
 * later repricing, never invalidates a cursor an agent is mid-way through.
 * `answerEvidence` is left out for the same reason: the migration that added
 * it must not invalidate cursors, and the evidence restates the answer and
 * sources the other columns already pin.
 * A backfill's rescoredOwnership is attribution metadata. The citationState
 * it changed is already included, and old cursors must survive the migration.
 * Sentiment's identity verdicts (`mentionIdentity`, `wrongSubjectTargetKeys`)
 * count only once set: a verdict changes which mentions the answer counts, so
 * it moves the fingerprint, while its absence (every answer stored before
 * verdicts existed) leaves the hash, and every cursor minted before, unchanged.
 */
export function snapshotEvidenceFingerprint(snapshots: readonly SnapshotRow[]): string {
  const canonical = [...snapshots]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map(({ dispatchMode: _dispatchMode, providerBatchId: _providerBatchId, stopReason: _stopReason, usage: _usage, answerEvidence: _answerEvidence, rescoredOwnership: _rescoredOwnership, mentionIdentity, wrongSubjectTargetKeys, ...evidence }) => JSON.stringify({
      ...evidence,
      ...(mentionIdentity === null ? {} : { mentionIdentity }),
      ...(wrongSubjectTargetKeys === null ? {} : { wrongSubjectTargetKeys }),
    }))
    .join('\n')
  return createHash('sha256').update(canonical).digest('base64url')
}
