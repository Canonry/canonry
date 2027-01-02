import { asRecord } from '@canonry/canonry-contracts'
import { SocialStatsError } from '../../core/errors.js'
import type { SocialPost, SocialPostMetrics, SocialPostPage } from '../../core/types.js'

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null
}

/** Counts by kind. Meta leaves a kind out while its count is zero, so `{}` is a real zero. */
function countsByKind(value: unknown): Map<string, number> | null {
  const record = asRecord(value)
  if (!record) return null
  const counts = new Map<string, number>()
  for (const [kind, raw] of Object.entries(record)) {
    const kindCount = count(raw)
    if (kindCount === null) return null
    counts.set(kind, kindCount)
  }
  return counts
}

function insightValues(raw: unknown): Map<string, unknown> {
  const values = new Map<string, unknown>()
  const data = asRecord(raw)?.data
  if (!Array.isArray(data)) return values
  for (const entry of data) {
    const metric = asRecord(entry)
    if (typeof metric?.name === 'string' && Array.isArray(metric.values)) {
      values.set(metric.name, asRecord(metric.values[0])?.value)
    }
  }
  return values
}

function postMetrics(post: Record<string, unknown>): SocialPostMetrics {
  const insights = insightValues(post.insights)
  const reactions = countsByKind(insights.get('post_reactions_by_type_total'))
  const activity = countsByKind(insights.get('post_activity_by_action_type'))
  return {
    views: count(insights.get('post_media_view')),
    viewers: count(insights.get('post_total_media_view_unique')),
    clicks: count(insights.get('post_clicks')),
    reactions: reactions && [...reactions.values()].reduce((sum, value) => sum + value, 0),
    comments: activity && (activity.get('comment') ?? 0),
    // Meta leaves `shares` out of a post nobody shared.
    shares: post.shares === undefined ? 0 : count(asRecord(post.shares)?.count),
  }
}

function parsePost(raw: unknown): SocialPost | null {
  const post = asRecord(raw)
  const publishedAt = typeof post?.created_time === 'string' ? Date.parse(post.created_time) : Number.NaN
  if (!post || typeof post.id !== 'string' || !post.id || Number.isNaN(publishedAt)) {
    throw new SocialStatsError('facebook returned a post without an id or a date.', 'rejected')
  }
  if (post.is_published === false) return null
  return {
    postId: post.id,
    publishedAt: new Date(publishedAt).toISOString(),
    url: typeof post.permalink_url === 'string' ? post.permalink_url : null,
    text: typeof post.message === 'string' ? post.message : null,
    metrics: postMetrics(post),
  }
}

export function parseFacebookPosts(body: unknown): SocialPostPage {
  const result = asRecord(body)
  if (!Array.isArray(result?.data)) throw new SocialStatsError('facebook returned no list of posts.', 'rejected')
  const paging = asRecord(result.paging)
  const after = asRecord(paging?.cursors)?.after
  if (paging?.next !== undefined && typeof after !== 'string') {
    throw new SocialStatsError('facebook named a next page without a cursor.', 'rejected')
  }
  return {
    posts: result.data.map(parsePost).filter(post => post !== null),
    // Meta sends a cursor with the last page too; only `next` says there is more.
    nextCursor: paging?.next !== undefined && typeof after === 'string' ? after : null,
  }
}
