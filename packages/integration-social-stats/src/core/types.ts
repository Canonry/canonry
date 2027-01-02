import type { SocialPlatform } from '@canonry/canonry-contracts'

/** The account a provider reads and the secrets it reads with, by the provider's own field names. */
export interface SocialStatsConnection {
  /** The platform's id for the account (a Facebook Page id). */
  accountId: string
  credentials: Readonly<Record<string, string>>
}

/** The account the credentials belong to, as the platform names it. */
export interface SocialStatsAccount {
  accountId: string
  name: string
}

/**
 * One post's numbers. Every count is the total since the post went out.
 * `null` means the platform gave no readable number. It never stands for zero.
 */
export interface SocialPostMetrics {
  /** Times the post was seen. */
  views: number | null
  /** Different people who saw it. */
  viewers: number | null
  clicks: number | null
  reactions: number | null
  comments: number | null
  shares: number | null
}

export interface SocialPost {
  postId: string
  /** UTC ISO timestamp. */
  publishedAt: string
  url: string | null
  text: string | null
  metrics: SocialPostMetrics
}

/** One page of a provider's post list. */
export interface SocialPostPage {
  posts: SocialPost[]
  /** Opaque cursor of the next page; null on the last one. */
  nextCursor: string | null
}

/** Transport options for one verify or fetch. */
export interface SocialStatsOptions {
  fetchImpl?: typeof fetch
  signal?: AbortSignal
  /** Injected for tests so retries do not wait. */
  sleep?: (ms: number) => Promise<void>
}

/** What the shared layer hands a provider for one attempt at one request. */
export interface SocialStatsRequestContext {
  fetchImpl: typeof fetch
  signal?: AbortSignal
}

/**
 * A social platform whose own posts Canonry reads. Members are function-typed
 * properties, never methods, because the shared layer passes them on detached.
 * The shared layer retries, pages and checks each call, so a provider does none
 * of it.
 */
export interface SocialStatsProvider {
  platform: SocialPlatform
  /** The secrets a connection takes, by field name. */
  credentials: readonly { key: string; required: boolean }[]
  /** Reads which account the credentials belong to. */
  readAccount: (connection: SocialStatsConnection, context: SocialStatsRequestContext) => Promise<SocialStatsAccount>
  /**
   * Reads one page of the account's published posts, newest first. `since` (UTC
   * ISO) lets a platform that can filter by date send less; the shared layer
   * drops older posts and stops at the first page that holds only those.
   */
  readPosts: (
    connection: SocialStatsConnection,
    input: { since: string; cursor: string | null },
    context: SocialStatsRequestContext,
  ) => Promise<SocialPostPage>
}
