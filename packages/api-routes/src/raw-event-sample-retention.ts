import { and, eq, lt, sql } from 'drizzle-orm'
import type { DatabaseClient } from '@canonry/canonry-db'
import { rawEventSamples } from '@canonry/canonry-db'

export const RAW_EVENT_SAMPLE_RETENTION_MS = 30 * 24 * 60 * 60_000
export const RAW_EVENT_SAMPLE_RETENTION_SWEEP_INTERVAL_MS = 24 * 60 * 60_000

type RawEventSampleRetentionDb = Pick<DatabaseClient, 'delete'>

const CANONICAL_UTC_TIMESTAMP_GLOB = '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z'
const INGEST_PRUNE_THROTTLE_MS = 60_000

const lastThrottledPruneByDb = new WeakMap<object, Map<string, number>>()
const legacyScanCompletedByDb = new WeakMap<object, Set<string>>()

function retentionCacheKey(db: RawEventSampleRetentionDb): object {
  const candidate = db as { $client?: object; session?: { client?: object } }
  return candidate.$client ?? candidate.session?.client ?? db
}

export function rawEventSampleRetentionCutoff(referenceAt: string): string {
  const referenceMs = Date.parse(referenceAt)
  if (!Number.isFinite(referenceMs)) throw new RangeError('referenceAt must be a valid timestamp')
  return new Date(referenceMs - RAW_EVENT_SAMPLE_RETENTION_MS).toISOString()
}

function deleteExpiredRawEventSamples(
  db: RawEventSampleRetentionDb,
  cutoff: string,
  sourceId?: string,
  includeLegacyScan = true,
): void {
  const sourceScope = sourceId === undefined
    ? undefined
    : eq(rawEventSamples.sourceId, sourceId)

  // Fast path: indexed range delete on canonical UTC timestamps.
  db
    .delete(rawEventSamples)
    .where(and(
      sourceScope,
      sql`${rawEventSamples.ts} GLOB ${CANONICAL_UTC_TIMESTAMP_GLOB}`,
      lt(rawEventSamples.ts, cutoff),
    ))
    .run()

  if (!includeLegacyScan) return

  // Legacy offsets and malformed timestamps require expression scans; run
  // eagerly on global sweeps and once per source on hot ingest paths.
  db
    .delete(rawEventSamples)
    .where(and(sourceScope, sql`julianday(${rawEventSamples.ts}) IS NULL`))
    .run()
  db
    .delete(rawEventSamples)
    .where(and(
      sourceScope,
      sql`${rawEventSamples.ts} NOT GLOB ${CANONICAL_UTC_TIMESTAMP_GLOB}`,
      sql`julianday(${rawEventSamples.ts}) < julianday(${cutoff})`,
    ))
    .run()
}

export interface EnforceRawEventSampleRetentionOptions {
  /**
   * When true (hot per-push ingest paths), run the legacy full-table scan at
   * most once per (db, sourceId) and throttle the indexed expiry delete to at
   * most once per minute per source. Global startup/daily sweeps omit this.
   */
  throttle?: boolean
}

/** Delete expired evidence for one source and return the inclusive retention boundary. */
export function enforceRawEventSampleRetention(
  db: RawEventSampleRetentionDb,
  sourceId: string,
  referenceAt: string,
  opts: EnforceRawEventSampleRetentionOptions = {},
): string {
  const cutoff = rawEventSampleRetentionCutoff(referenceAt)
  if (opts.throttle) {
    const cacheKey = retentionCacheKey(db)
    const nowMs = Date.parse(referenceAt)
    let perDb = lastThrottledPruneByDb.get(cacheKey)
    if (!perDb) {
      perDb = new Map<string, number>()
      lastThrottledPruneByDb.set(cacheKey, perDb)
    }
    const lastPruned = perDb.get(sourceId)
    if (lastPruned !== undefined && Math.abs(nowMs - lastPruned) < INGEST_PRUNE_THROTTLE_MS) {
      return cutoff
    }

    let scanned = legacyScanCompletedByDb.get(cacheKey)
    if (!scanned) {
      scanned = new Set<string>()
      legacyScanCompletedByDb.set(cacheKey, scanned)
    }
    const includeLegacyScan = !scanned.has(sourceId)
    deleteExpiredRawEventSamples(db, cutoff, sourceId, includeLegacyScan)
    perDb.set(sourceId, nowMs)
    scanned.add(sourceId)
    return cutoff
  }
  deleteExpiredRawEventSamples(db, cutoff, sourceId, true)
  return cutoff
}

/** Delete expired evidence across every source for startup/daily maintenance. */
export function enforceGlobalRawEventSampleRetention(
  db: RawEventSampleRetentionDb,
  referenceAt: string,
): string {
  const cutoff = rawEventSampleRetentionCutoff(referenceAt)
  deleteExpiredRawEventSamples(db, cutoff)
  return cutoff
}

/** Return one canonical UTC timestamp when the sample is inside the retention window. */
export function retainedRawEventSampleTimestamp(
  observedAt: string,
  cutoff: string,
): string | null {
  const observedMs = Date.parse(observedAt)
  const cutoffMs = Date.parse(cutoff)
  if (!Number.isFinite(observedMs) || !Number.isFinite(cutoffMs) || observedMs < cutoffMs) {
    return null
  }
  return new Date(observedMs).toISOString()
}
