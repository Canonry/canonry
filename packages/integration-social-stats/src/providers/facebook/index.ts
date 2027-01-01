import { asRecord, SocialPlatforms } from '@canonry/canonry-contracts'
import { facebook } from '@opencoredev/social-sdk/facebook'
import { SocialStatsError } from '../../core/errors.js'
import type { SocialStatsConnection, SocialStatsProvider, SocialStatsRequestContext } from '../../core/types.js'
import { metaRefusal } from '../../sdk/meta.js'
import { credential, MAX_RESPONSE_BYTES, requiredCredential, sdkRead } from '../../sdk/read.js'
import { parseFacebookPosts } from './parse.js'

const platform = SocialPlatforms.facebook

/** Largest page Meta serves for a Page's posts. */
const POSTS_PER_PAGE = 100

/**
 * Asked for with the post list, so a whole page of posts costs one request.
 * These need `read_insights` and `pages_read_engagement`. The post's own
 * `reactions` and `comments` fields are left out: they need
 * `pages_read_user_content`, and asking without it fails the whole read.
 */
const POST_FIELDS = [
  'id',
  'message',
  'created_time',
  'permalink_url',
  'is_published',
  'shares',
  'insights.metric(post_media_view,post_total_media_view_unique,post_clicks,post_reactions_by_type_total,post_activity_by_action_type).period(lifetime){name,values}',
].join(',')

async function graphGet(connection: SocialStatsConnection, path: string, query: Record<string, string>, context: SocialStatsRequestContext): Promise<unknown> {
  const accessToken = requiredCredential(platform, connection, 'accessToken')
  const appSecret = credential(platform, connection, 'appSecret')
  const response = await sdkRead({
    platform,
    accountId: connection.accountId,
    adapter: fetchImpl => facebook({
      auth: { pageId: connection.accountId, accessToken },
      ...(appSecret ? { appSecret } : {}),
      fetch: fetchImpl,
    }),
    refusal: metaRefusal,
  }, (native, account, operation) => native.request({ account, method: 'GET', path, query, maxResponseBytes: MAX_RESPONSE_BYTES }, operation), context)
  return response.body
}

/** A Facebook Page's own posts, read with a Page access token (`accessToken`, and `appSecret` when the app requires it). */
export const facebookProvider: SocialStatsProvider = {
  platform,
  credentials: [{ key: 'accessToken', required: true }, { key: 'appSecret', required: false }],
  readAccount: async (connection, context) => {
    const account = asRecord(await graphGet(connection, '/me', { fields: 'id,name' }, context))
    if (typeof account?.id !== 'string' || typeof account.name !== 'string') {
      throw new SocialStatsError('facebook did not say which Page the token belongs to.', 'rejected')
    }
    return { accountId: account.id, name: account.name }
  },
  readPosts: async (connection, { since, cursor }, context) => parseFacebookPosts(await graphGet(
    connection,
    `/${encodeURIComponent(connection.accountId)}/posts`,
    {
      fields: POST_FIELDS,
      limit: String(POSTS_PER_PAGE),
      since: String(Math.floor(Date.parse(since) / 1000)),
      ...(cursor === null ? {} : { after: cursor }),
    },
    context,
  )),
}
