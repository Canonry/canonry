import { and, eq, notInArray } from 'drizzle-orm'
import { trafficSources, type DatabaseClient } from '@canonry/canonry-db'
import {
  CloudflareTrafficDeliveryModes,
  isDirectPushSource,
  TrafficSourceStatuses,
  TrafficSourceTypes,
} from '@canonry/canonry-contracts'

/** `isDirectPushSource` for a stored source. */
export function isCloudflareDirectPush(source: { sourceType: string; configJson: Record<string, unknown> }): boolean {
  return isDirectPushSource(source.sourceType, source.configJson.deliveryMode as string | undefined)
}

/**
 * When a source last got requests, or null when it never did. Connecting a
 * Worker that pushes sets `lastSyncedAt` before anything arrives: only a batch
 * records the Worker's version.
 */
export function trafficSourceReceivedAt(source: {
  sourceType: string
  configJson: Record<string, unknown>
  lastWorkerVersion: string | null
  lastSyncedAt: string | null
}): string | null {
  return isCloudflareDirectPush(source) && source.lastWorkerVersion === null ? null : source.lastSyncedAt
}

/** A queue reset moves its recovery cursor, but only a pull observes its backlog. */
export function trafficSourcePullWatermark(source: {
  sourceType: string
  configJson: Record<string, unknown>
  lastSyncedAt: string | null
  queueBacklogObservedAt: string | null
}): string | null {
  return source.sourceType === TrafficSourceTypes.cloudflare && source.configJson.deliveryMode === CloudflareTrafficDeliveryModes['queue-pull']
    ? source.queueBacklogObservedAt
    : source.lastSyncedAt
}

/**
 * Coverage bounds from the selected sources' sync watermarks (`last_synced_at`).
 *
 * - `anyThroughMs`: the newest watermark. Empty buckets starting at or after
 *   it are unmeasured. Stored hits can still exist there.
 * - `allThroughMs`: the oldest watermark. Measured buckets ending after it
 *   have incomplete coverage.
 *
 * Each is null when unbounded: a direct-push Cloudflare source can report at
 * any moment, and a source that never synced has no watermark to read, so
 * neither limits the other sources. Both are null when no selected source has
 * a watermark, which leaves every bucket as it was.
 *
 * Project-wide, only sources that should be reporting count: an archived or
 * paused source stopping is not the project's recording stopping. One
 * selected source counts in any status.
 */
export interface TrafficRecordedThrough {
  anyThroughMs: number | null
  allThroughMs: number | null
}

export function trafficRecordedThrough(
  db: DatabaseClient,
  projectId: string,
  sourceId: string | null | undefined,
): TrafficRecordedThrough {
  const rows = db.select({
    sourceType: trafficSources.sourceType,
    configJson: trafficSources.configJson,
    lastSyncedAt: trafficSources.lastSyncedAt,
    queueBacklogObservedAt: trafficSources.queueBacklogObservedAt,
  }).from(trafficSources).where(sourceId
    ? and(eq(trafficSources.projectId, projectId), eq(trafficSources.id, sourceId))
    : and(
        eq(trafficSources.projectId, projectId),
        notInArray(trafficSources.status, [TrafficSourceStatuses.archived, TrafficSourceStatuses.paused]),
      )).all()

  const watermarks: number[] = []
  for (const row of rows) {
    if (isCloudflareDirectPush(row)) {
      watermarks.push(Number.POSITIVE_INFINITY)
      continue
    }
    const pulledAt = trafficSourcePullWatermark(row)
    const syncedMs = pulledAt ? Date.parse(pulledAt) : Number.NaN
    if (Number.isFinite(syncedMs)) watermarks.push(syncedMs)
  }
  if (watermarks.length === 0) return { anyThroughMs: null, allThroughMs: null }
  const bounded = (ms: number) => (Number.isFinite(ms) ? ms : null)
  return {
    anyThroughMs: bounded(Math.max(...watermarks)),
    allThroughMs: bounded(Math.min(...watermarks)),
  }
}
