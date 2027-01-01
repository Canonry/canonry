import { z } from 'zod'
import { gscAiReportTypeSchema, gscReportScopeSchema } from './google.js'
import { socialPlatformSchema } from './social-platform.js'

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
  /** Days of history the sync asked for: the request's `days` (30 by default), more when the last stored day is older, or 480 for a full sync. */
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
  /**
   * The reports behind `/google/gsc/ai-performance`, each with the days it covers
   * since Google began to count AI, days without an impression included. `days` is
   * null when Google did not give the report: its earlier days stay, and the next
   * sync asks again. Absent on syncs from before they were read.
   */
  aiPerformance: z.array(z.object({ scope: gscReportScopeSchema, type: gscAiReportTypeSchema, days: count.nullable() })).optional(),
  /** Sitemaps stored, top level and the files inside indexes. Null when the list could not be read; the previous list stays. */
  sitemaps: count.nullable(),
  /** Days of Google AI, Discover, News, image and video impressions stored, over every report read. Null when none could be read; the stored days stay. Absent from a server too old to save them. */
  surfaceDays: count.nullable().optional(),
  /** Last day the project's stored Search Console data covers after the sync. Null when none is stored. */
  dataThroughDate: z.string().nullable(),
})
export type GscSyncSummary = z.infer<typeof gscSyncSummarySchema>

/**
 * What one web analytics sync stored for one connection, recorded when it
 * completes. Dates are the provider's reporting days.
 */
export const webAnalyticsSyncSummarySchema = z.object({
  type: z.literal('web-analytics'),
  /** Provider id (`amplitude`). */
  provider: z.string(),
  /** The connection's Property stable key; null for the project-wide connection. */
  targetKey: z.string().nullable(),
  /** Days refreshed, after clamping to the provider's limit. */
  days: count,
  /** First day asked of the provider. */
  startDate: z.string(),
  /** Last day asked of the provider: today. */
  endDate: z.string(),
  /** Days stored with a site total, replacing the window's earlier rows. */
  totalDays: count,
  /** Stored days with missing or truncated source coverage. */
  incompleteDays: count,
  /** Days left unmeasured because the provider reported more AI referrals than total traffic. */
  droppedDays: count,
  /** AI-referral rows stored (one per day, signal, source and landing page). */
  aiReferralRows: count,
  /** Sum of the stored AI-referral counts, in the provider's unit. */
  aiReferralCount: count,
  /** Requests made to the provider. */
  requests: count,
  /** A provider limit cut a source or page breakdown short (see `breakdownCapped` on the sync result). */
  breakdownCapped: z.boolean(),
})
export type WebAnalyticsSyncSummary = z.infer<typeof webAnalyticsSyncSummarySchema>

/** What one account's social stats sync stored, recorded when it completes. */
export const socialStatsSyncSummarySchema = z.object({
  type: z.literal('social-stats'),
  platform: socialPlatformSchema,
  /** The platform's id for the account. */
  accountId: z.string(),
  /** Posts published from this time on were read (UTC ISO). */
  since: z.string(),
  /** Posts read, each with a reading stored. */
  posts: count,
  /** Of those, posts not stored before. */
  newPosts: count,
})
export type SocialStatsSyncSummary = z.infer<typeof socialStatsSyncSummarySchema>

/**
 * What a sync run did, by source kind. Recorded only by syncs that report
 * one; other runs omit it.
 */
export const runSyncSummarySchema = z.discriminatedUnion('type', [cloudflareQueueDrainSummarySchema, gscSyncSummarySchema, webAnalyticsSyncSummarySchema, socialStatsSyncSummarySchema])
export type RunSyncSummary = z.infer<typeof runSyncSummarySchema>
