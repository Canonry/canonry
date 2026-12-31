import { retryAfterDelayMs, withRetry } from '@canonry/canonry-contracts'
import { SocialStatsError } from './errors.js'
import type {
  SocialPost,
  SocialPostPage,
  SocialStatsAccount,
  SocialStatsConnection,
  SocialStatsOptions,
  SocialStatsProvider,
  SocialStatsRequestContext,
} from './types.js'

const MAX_RETRIES = 3
const RETRY_BASE_DELAY_MS = 2_000
const RETRY_MAX_DELAY_MS = 30_000

/**
 * Whether another attempt can help. An outage or a dropped connection passes. A
 * throttle does only when the platform names a short wait: a used-up quota is
 * counted over an hour or a day, and more calls only extend it.
 */
function isRetryableRead(error: unknown): boolean {
  if (!(error instanceof SocialStatsError)) return false
  const wait = retryAfterDelayMs(error)
  if (wait !== null) return (error.kind === 'unavailable' || error.kind === 'rate-limited') && wait <= RETRY_MAX_DELAY_MS
  return error.kind === 'unavailable'
}

/** Runs one read with backoff. Reads are safe to repeat. */
function read<T>(options: SocialStatsOptions, request: (context: SocialStatsRequestContext) => Promise<T>): Promise<T> {
  const context: SocialStatsRequestContext = {
    fetchImpl: options.fetchImpl ?? fetch,
    ...(options.signal ? { signal: options.signal } : {}),
  }
  return withRetry(() => request(context), {
    maxRetries: MAX_RETRIES,
    baseDelayMs: RETRY_BASE_DELAY_MS,
    maxDelayMs: RETRY_MAX_DELAY_MS,
    isRetryable: isRetryableRead,
    computeDelayMs: (_attempt, error, defaultMs) => retryAfterDelayMs(error) ?? defaultMs,
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  })
}

/** Proves the credentials work and belong to the connected account. */
export async function verifySocialStatsConnection(
  provider: SocialStatsProvider,
  connection: SocialStatsConnection,
  options: SocialStatsOptions = {},
): Promise<SocialStatsAccount> {
  const account = await read(options, context => provider.readAccount(connection, context))
  if (account.accountId !== connection.accountId) {
    throw new SocialStatsError(
      `These ${provider.platform} credentials belong to ${account.name} (${account.accountId}), not to account ${connection.accountId}.`,
      'reconnect',
    )
  }
  return account
}

/** Every post the account published since `since` (UTC ISO), newest first, with its numbers now. */
export async function fetchSocialPosts(
  provider: SocialStatsProvider,
  connection: SocialStatsConnection,
  since: string,
  options: SocialStatsOptions = {},
): Promise<SocialPost[]> {
  const sinceMs = Date.parse(since)
  if (Number.isNaN(sinceMs)) throw new SocialStatsError('The start date of a social stats read is not a date.', 'rejected')
  // A post can move to a later page when another one goes out between two reads.
  const posts = new Map<string, SocialPost>()
  const seenCursors = new Set<string>()
  let cursor: string | null = null
  do {
    const position: string | null = cursor
    const page: SocialPostPage = await read(options, context => provider.readPosts(connection, { since, cursor: position }, context))
    for (const post of page.posts) {
      if (Date.parse(post.publishedAt) >= sinceMs) posts.set(post.postId, post)
    }
    // A platform that cannot filter by date would page through the whole account.
    const pastStart = page.posts.length > 0 && page.posts.every(post => Date.parse(post.publishedAt) < sinceMs)
    cursor = pastStart ? null : page.nextCursor
    if (cursor !== null) {
      if (seenCursors.has(cursor)) throw new SocialStatsError(`${provider.platform} returned the same page of posts twice.`, 'rejected')
      seenCursors.add(cursor)
    }
  } while (cursor !== null)
  return [...posts.values()].sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt))
}
