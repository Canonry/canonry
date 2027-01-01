import { z } from 'zod'
import { measurementStableKeySchema } from './measurement-plan.js'
import { socialPlatformSchema } from './social-platform.js'

/**
 * A project's own social posts and their numbers, read from the platform the
 * account is on (`packages/integration-social-stats`). Other people's posts are
 * `social-monitoring.ts`.
 *
 * A connection is one account: a project, a platform and the platform's account
 * id. In an Advanced portfolio it may name the Property (`targetKey`) the
 * account belongs to. Credentials live in config.yaml and never appear here.
 *
 * Platforms report totals since a post went out and keep no history, so a sync
 * stores one reading per post and UTC day. A day nobody synced is lost.
 */

/** Days of posts the first sync of an account reads. */
export const SOCIAL_STATS_FIRST_SYNC_DAYS = 365
/** Days of posts every later sync reads again. */
export const SOCIAL_STATS_SYNC_DAYS = 90
/** Oldest post a sync can ask for. */
export const SOCIAL_STATS_MAX_SYNC_DAYS = 730

export const SOCIAL_STATS_DEFAULT_POST_LIMIT = 100
export const SOCIAL_STATS_MAX_POST_LIMIT = 1_000

const count = z.number().int().nonnegative()
const accountId = z.string().trim().min(1).max(200)

/** Totals since the post went out. Null means the platform gave no number, never zero. */
export const socialPostMetricsSchema = z.object({
  /** Times the post was seen. */
  views: count.nullable(),
  /** Different people who saw it. */
  viewers: count.nullable(),
  clicks: count.nullable(),
  reactions: count.nullable(),
  comments: count.nullable(),
  shares: count.nullable(),
})
export type SocialPostMetricsDto = z.infer<typeof socialPostMetricsSchema>

export const socialStatsConnectRequestSchema = z.object({
  platform: socialPlatformSchema,
  /** The platform's id for the account (a Facebook Page id). */
  accountId,
  /** The Property of the current measurement plan the account belongs to. */
  targetKey: measurementStableKeySchema.optional(),
  /** Secret fields, by the platform's credential names (Facebook: `accessToken`, optional `appSecret`). */
  credentials: z.record(z.string(), z.string()),
}).strict()
export type SocialStatsConnectRequest = z.infer<typeof socialStatsConnectRequestSchema>

export const socialStatsSyncRequestSchema = z.object({
  /** Sync one platform's accounts. Omit it for every connected account. */
  platform: socialPlatformSchema.optional(),
  /** Sync one account. */
  accountId: accountId.optional(),
  /** Read posts published in the last N days. */
  days: z.number().int().min(1).max(SOCIAL_STATS_MAX_SYNC_DAYS).optional(),
}).strict()
export type SocialStatsSyncRequest = z.infer<typeof socialStatsSyncRequestSchema>

export const socialStatsLastSyncSchema = z.object({
  runId: z.string(),
  status: z.string(),
  startedAt: z.string().nullable(),
  finishedAt: z.string().nullable(),
  error: z.string().nullable(),
})

/** One connected account. Secrets never appear. */
export const socialStatsConnectionDtoSchema = z.object({
  platform: socialPlatformSchema,
  accountId: z.string(),
  /** The account's name when it was last connected. */
  accountName: z.string(),
  /** The Property the account belongs to; null for the whole project. */
  targetKey: z.string().nullable(),
  connectedAt: z.string(),
  updatedAt: z.string(),
  /** The account's latest sync run, or null before the first one. */
  lastSync: socialStatsLastSyncSchema.nullable(),
  /** When a post of the account was last read, or null when none is stored. */
  lastReadAt: z.string().nullable(),
  /** Posts stored for the account. */
  posts: count,
})
export type SocialStatsConnectionDto = z.infer<typeof socialStatsConnectionDtoSchema>

export const socialStatsStatusResponseSchema = z.object({
  connections: z.array(socialStatsConnectionDtoSchema),
})
export type SocialStatsStatusResponse = z.infer<typeof socialStatsStatusResponseSchema>

export const socialStatsConnectResponseSchema = z.object({
  connection: socialStatsConnectionDtoSchema,
})
export type SocialStatsConnectResponse = z.infer<typeof socialStatsConnectResponseSchema>

export const socialStatsDisconnectResponseSchema = z.object({
  platform: socialPlatformSchema,
  accountId: z.string(),
  /** False when the account was not connected (the call is idempotent). */
  disconnected: z.boolean(),
})
export type SocialStatsDisconnectResponse = z.infer<typeof socialStatsDisconnectResponseSchema>

/** What one account's sync stored. */
export const socialStatsSyncResultSchema = z.object({
  platform: socialPlatformSchema,
  accountId: z.string(),
  targetKey: z.string().nullable(),
  runId: z.string(),
  /** Posts published from this time on were read (UTC ISO). */
  since: z.string(),
  /** Posts read, each with a reading stored. */
  posts: count,
  /** Of those, posts not stored before. */
  newPosts: count,
  readAt: z.string(),
})
export type SocialStatsSyncResult = z.infer<typeof socialStatsSyncResultSchema>

export const socialStatsSyncResponseSchema = z.object({
  syncs: z.array(socialStatsSyncResultSchema),
})
export type SocialStatsSyncResponse = z.infer<typeof socialStatsSyncResponseSchema>

/** A post's numbers on one UTC day: the last read of that day. */
export const socialPostReadingSchema = z.object({
  date: z.string(),
  readAt: z.string(),
  metrics: socialPostMetricsSchema,
})
export type SocialPostReading = z.infer<typeof socialPostReadingSchema>

export const socialPostDtoSchema = z.object({
  platform: socialPlatformSchema,
  accountId: z.string(),
  postId: z.string(),
  publishedAt: z.string(),
  url: z.string().nullable(),
  text: z.string().nullable(),
  /** The newest reading. An old `readAt` means later syncs no longer read this post. */
  latest: socialPostReadingSchema,
  /** Every stored reading, oldest first. Only with `history=true`. */
  readings: z.array(socialPostReadingSchema).optional(),
})
export type SocialPostDto = z.infer<typeof socialPostDtoSchema>

export const socialStatsPostsResponseSchema = z.object({
  /** Newest post first, up to `limit`. */
  posts: z.array(socialPostDtoSchema),
  /** Posts that match, before `limit`. */
  total: count,
})
export type SocialStatsPostsResponse = z.infer<typeof socialStatsPostsResponseSchema>

const calendarDate = z.iso.date()

export const socialStatsPostsQuerySchema = z.object({
  platform: socialPlatformSchema.optional(),
  accountId: accountId.optional(),
  /** Only the accounts connected for this Property. */
  targetKey: measurementStableKeySchema.optional(),
  /** Inclusive UTC publish dates. */
  startDate: calendarDate.optional(),
  endDate: calendarDate.optional(),
  limit: z.coerce.number().int().min(1).max(SOCIAL_STATS_MAX_POST_LIMIT).default(SOCIAL_STATS_DEFAULT_POST_LIMIT),
  history: z.enum(['true', 'false']).default('false').transform(value => value === 'true'),
}).strict()
export type SocialStatsPostsQuery = z.input<typeof socialStatsPostsQuerySchema>
