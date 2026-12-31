import { randomUUID } from 'node:crypto'
import { asRecord, SocialPlatforms } from '@canonry/canonry-contracts'
import { connectedAccountRef, SocialError } from '@opencoredev/social-sdk'
import { facebook } from '@opencoredev/social-sdk/facebook'
import { SocialStatsError } from '../../core/errors.js'
import type { SocialStatsConnection, SocialStatsProvider, SocialStatsRequestContext } from '../../core/types.js'
import { facebookFailureKind } from './failure.js'
import { parseFacebookPosts } from './parse.js'

/** Largest page Meta serves for a Page's posts. */
const POSTS_PER_PAGE = 100
const REQUEST_TIMEOUT_MS = 60_000
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
/** Meta's error answers are far smaller; anything longer is not one. */
const MAX_ERROR_BYTES = 16 * 1024
const BACKEND = 'canonry'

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

interface GraphRefusal {
  status: number
  code: number
  appSecretRefused: boolean
  retryAfter?: string
}

/** Meta's `error` object from a refused answer, or undefined when the body is not one. */
async function graphError(response: Response): Promise<Record<string, unknown> | undefined> {
  const reader = response.body?.getReader()
  if (!reader) return undefined
  const decoder = new TextDecoder()
  let bytes = 0
  let text = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      bytes += value.byteLength
      if (bytes > MAX_ERROR_BYTES) {
        // The SDK holds the other copy of this body, so do not wait for it here.
        void reader.cancel().catch(() => undefined)
        return undefined
      }
      text += decoder.decode(value, { stream: true })
    }
    return asRecord(asRecord(JSON.parse(text) as unknown)?.error) ?? undefined
  } catch {
    return undefined
  }
}

/** Notes Meta's error code on the way through: apart from code 190, the SDK keeps only the HTTP status. */
function noteRefusals(fetchImpl: typeof fetch, note: (refusal: GraphRefusal) => void): typeof fetch {
  return async (input, init) => {
    const response = await fetchImpl(input, init)
    if (!response.ok) {
      const error = await graphError(response.clone())
      const retryAfter = response.headers.get('retry-after')
      note({
        status: response.status,
        code: typeof error?.code === 'number' ? error.code : 0,
        // Read, never repeated: Meta's prose can quote what was sent.
        appSecretRefused: error?.code === 100 && typeof error.message === 'string' && error.message.includes('appsecret_proof'),
        ...(retryAfter === null ? {} : { retryAfter }),
      })
    }
    return response
  }
}

/** Every message here is fixed text: a raw error can quote the credentials. */
function readFailure(error: unknown, refusal: GraphRefusal | null): SocialStatsError {
  if (refusal) {
    const code = refusal.code ? `, code ${refusal.code}` : ''
    return new SocialStatsError(
      refusal.appSecretRefused
        ? 'facebook refused the app secret.'
        : `facebook refused the read (HTTP ${refusal.status}${code}).`,
      facebookFailureKind(refusal.status, refusal.code, refusal.appSecretRefused),
      { status: refusal.status, ...(refusal.retryAfter === undefined ? {} : { retryAfter: refusal.retryAfter }) },
    )
  }
  if (error instanceof SocialError) {
    if (error.code === 'timeout') return new SocialStatsError('facebook did not answer in time.', 'unavailable')
    if (error.code === 'upstream_failure' && error.upstreamStatus === undefined) {
      return new SocialStatsError('facebook could not be reached.', 'unavailable')
    }
    return new SocialStatsError(`facebook gave an answer that cannot be read (${error.code}).`, 'rejected')
  }
  return new SocialStatsError('facebook read failed before it was sent.', 'rejected')
}

/** A credential as one unbroken word, which is all a request header can carry. */
function credential(connection: SocialStatsConnection, key: string, label: string): string | undefined {
  const value = connection.credentials[key]?.trim()
  if (value && !/^[\x21-\x7E]+$/.test(value)) {
    throw new SocialStatsError(`The facebook ${label} has a space, a line break or another character it cannot have.`, 'reconnect')
  }
  return value || undefined
}

async function graphGet(
  connection: SocialStatsConnection,
  path: string,
  query: Record<string, string>,
  context: SocialStatsRequestContext,
): Promise<unknown> {
  const accessToken = credential(connection, 'accessToken', 'Page access token')
  if (!accessToken) throw new SocialStatsError('facebook needs a Page access token.', 'reconnect')
  if (!connection.accountId.trim()) throw new SocialStatsError('facebook needs a Page id.', 'reconnect')
  let refusal: GraphRefusal | null = null
  const appSecret = credential(connection, 'appSecret', 'app secret')
  const adapter = facebook({
    auth: { pageId: connection.accountId, accessToken },
    ...(appSecret ? { appSecret } : {}),
    fetch: noteRefusals(context.fetchImpl, (noted) => { refusal = noted }),
  })
  if (!adapter.native) throw new SocialStatsError('the social SDK has no direct facebook access.', 'rejected')
  try {
    const response = await adapter.native.request(
      {
        account: connectedAccountRef({ backend: BACKEND, platform: 'facebook', accountId: connection.accountId }),
        method: 'GET',
        path,
        query,
        maxResponseBytes: MAX_RESPONSE_BYTES,
      },
      {
        backendInstance: BACKEND,
        correlationId: randomUUID(),
        retryBudget: { maxAttempts: 1, maxElapsedMs: REQUEST_TIMEOUT_MS },
        ...(context.signal ? { signal: context.signal } : {}),
      },
    )
    return response.body
  } catch (error) {
    // A cancelled read ends the way the caller cancelled it.
    context.signal?.throwIfAborted()
    throw readFailure(error, refusal)
  }
}

/** A Facebook Page's own posts, read with a Page access token (`accessToken`, and `appSecret` when the app requires it). */
export const facebookProvider: SocialStatsProvider = {
  platform: SocialPlatforms.facebook,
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
