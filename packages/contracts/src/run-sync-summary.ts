import { z } from 'zod'

/**
 * Why a Cloudflare Queue sync stopped pulling.
 *
 * - `backlog-empty`: Cloudflare reported no messages waiting.
 * - `empty-pulls`: pulls kept returning nothing while Cloudflare still
 *   reported a backlog, so the rest was leased or not yet visible. With a
 *   full batch or more waiting, the drain waited longer after each empty pull
 *   and every wait came back empty; with less, two pulls in a row came back
 *   empty.
 * - `unleased-only`: a pull returned only entries without a lease, fewer than
 *   a full batch, so nothing else was waiting to be leased.
 * - `deadline`: the sync's time limit (`CANONRY_CLOUDFLARE_QUEUE_SYNC_DEADLINE_MS`).
 * - `batch-cap`: the pull safety cap behind the time limit.
 * - `error`: a pull, write or acknowledgement failed.
 */
export const cloudflareQueueDrainStopReasonSchema = z.enum([
  'backlog-empty',
  'empty-pulls',
  'unleased-only',
  'deadline',
  'batch-cap',
  'error',
])
export type CloudflareQueueDrainStopReason = z.infer<typeof cloudflareQueueDrainStopReasonSchema>
export const CloudflareQueueDrainStopReasons = cloudflareQueueDrainStopReasonSchema.enum

const count = z.number().int().nonnegative()

/** What one Cloudflare Queue sync did, and why it stopped. */
export const cloudflareQueueDrainSummarySchema = z.object({
  type: z.literal('cloudflare-queue'),
  /** Queue that supplied these observations. Older summaries did not record it. */
  queueId: z.string().min(1).optional(),
  stopReason: cloudflareQueueDrainStopReasonSchema,
  /** Pulls that returned a response. A failed pull is not counted. */
  pulls: count,
  /** Pulls that returned no leased message. */
  emptyPulls: count,
  /** Leased messages received across all pulls. */
  messagesPulled: count,
  /** Leases acknowledged after their batch was saved (valid and malformed). */
  messagesAcknowledged: count,
  /** Malformed or foreign messages acknowledged and dropped. */
  poisonMessages: count,
  /** Entries Cloudflare returned without a lease; they stay eligible for redelivery. */
  skippedUnleasedMessages: count,
  /** Events stored for the first time. */
  acceptedEvents: count,
  /** Events already received earlier: redeliveries of messages that were saved before. */
  duplicateEvents: count,
  /**
   * Events inside a span an access-log import of the project already read,
   * left to the import. With `acceptedEvents` and `duplicateEvents`, every
   * event the drain delivered. Absent on runs stored before it was kept.
   */
  logImportCoveredEvents: count.optional(),
  /** Backlog Cloudflare reported on the first pull. Null when no pull returned. */
  backlogAtFirstPull: count.nullable(),
  /** Backlog Cloudflare reported on the last pull. Null when no pull returned. */
  backlogAtLastPull: count.nullable(),
  elapsedMs: count,
})
export type CloudflareQueueDrainSummary = z.infer<typeof cloudflareQueueDrainSummarySchema>

/**
 * What one Search Console sync stored, recorded when it completes. Dates are
 * days on Google's reporting calendar (Pacific time).
 */
export const gscSyncSummarySchema = z.object({
  type: z.literal('gsc'),
  /** Days of history the sync asked for: the request's `days` (30 by default), or 480 for a full sync. */
  days: count,
  /** First day asked of Google: `days` plus Google's 3-day reporting lag before `endDate`. */
  startDate: z.string(),
  /** Last day asked of Google: today. Google returns only the days it has published. */
  endDate: z.string(),
  /** Search rows stored (one per day, query, page, country and device), replacing the window's earlier rows. */
  searchRows: count,
  /** Days of property totals stored. Google leaves out days with no data. */
  dailyTotals: count,
  /** Per-query daily totals stored. */
  queryTotals: count,
  /** Sitemaps stored, top level and the files inside indexes. Null when the list could not be read; the previous list stays. */
  sitemaps: count.nullable(),
  /** Last day the project's stored Search Console data covers after the sync. Null when none is stored. */
  dataThroughDate: z.string().nullable(),
})
export type GscSyncSummary = z.infer<typeof gscSyncSummarySchema>

/**
 * What a sync run did, by source kind. Recorded only by syncs that report
 * one; other runs omit it.
 */
export const runSyncSummarySchema = z.discriminatedUnion('type', [cloudflareQueueDrainSummarySchema, gscSyncSummarySchema])
export type RunSyncSummary = z.infer<typeof runSyncSummarySchema>
