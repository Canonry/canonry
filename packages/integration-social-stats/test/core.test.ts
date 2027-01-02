import { SocialPlatforms } from '@canonry/canonry-contracts'
import { linkedin } from '@opencoredev/social-sdk/linkedin'
import { describe, expect, it } from 'vitest'
import { fetchSocialPosts, type SocialPost, type SocialStatsProvider } from '../src/index.js'
import { requiredCredential, sdkRead } from '../src/sdk/read.js'

const SINCE = '2026-12-01T00:00:00.000Z'
const AUTHOR = 'urn:li:organization:42'
const connection = { accountId: AUTHOR, credentials: { accessToken: 'member-token' } }
const post = (postId: string, publishedAt: string): SocialPost => ({
  postId, publishedAt, url: null, text: null,
  metrics: { views: null, viewers: null, clicks: null, reactions: null, comments: null, shares: null },
})

// Another platform's SDK adapter, with its own host, paging and error bodies,
// so nothing shared can depend on Facebook. It is not a LinkedIn integration.
const pages: Record<string, { posts: SocialPost[]; nextCursor: string | null }> = {
  '0': { posts: [post('c', '2026-12-03T00:00:00.000Z'), post('b', '2026-11-20T00:00:00.000Z')], nextCursor: '1' },
  '1': { posts: [post('pinned', '2026-01-01T00:00:00.000Z'), post('a', '2026-12-02T00:00:00.000Z')], nextCursor: '2' },
  '2': { posts: [post('old', '2026-10-01T00:00:00.000Z')], nextCursor: '3' },
}
const provider: SocialStatsProvider = {
  platform: SocialPlatforms.linkedin,
  readAccount: async () => ({ accountId: AUTHOR, name: 'Example' }),
  readPosts: async (read, { cursor }, context) => {
    const accessToken = requiredCredential('linkedin', read, 'accessToken')
    const response = await sdkRead({
      platform: SocialPlatforms.linkedin,
      accountId: read.accountId,
      adapter: fetchImpl => linkedin({ auth: { accessToken, author: read.accountId as typeof AUTHOR }, apiVersion: '202609', fetch: fetchImpl }),
    }, (native, account, operation) => native.request({ account, method: 'GET', path: '/rest/posts', query: { start: cursor ?? '0' } }, operation), context)
    return response.body as unknown as { posts: SocialPost[]; nextCursor: string | null }
  },
}

describe('a platform other than facebook', () => {
  it('pages until the posts are older than the start date, when the platform cannot filter by date', async () => {
    const asked: string[] = []
    const fetchImpl: typeof fetch = async (input) => {
      const url = new URL(input instanceof Request ? input.url : input)
      asked.push(`${url.hostname} ${url.searchParams.get('start')}`)
      return Response.json(pages[url.searchParams.get('start')!])
    }
    const posts = await fetchSocialPosts(provider, connection, SINCE, { fetchImpl })
    expect(posts.map(({ postId }) => postId)).toEqual(['c', 'a'])
    expect(asked).toEqual(['api.linkedin.com 0', 'api.linkedin.com 1', 'api.linkedin.com 2'])
  })

  it('refuses settings the SDK does not accept without a request', async () => {
    const fetchImpl: typeof fetch = async () => { throw new Error('unexpected request') }
    await expect(fetchSocialPosts(provider, { ...connection, accountId: '42' }, SINCE, { fetchImpl }))
      .rejects.toMatchObject({ kind: 'reconnect', message: 'The linkedin connection settings are not valid.' })
  })

  it.each([
    [401, 'reconnect', 1],
    [403, 'permission', 1],
    [429, 'rate-limited', 1],
    [503, 'unavailable', 4],
    [400, 'rejected', 1],
  ])('explains HTTP %i from the status when the platform adds nothing', async (status, kind, attempts) => {
    let requests = 0
    const fetchImpl: typeof fetch = async () => {
      requests += 1
      return Response.json({ message: 'about member-token', status }, { status })
    }
    const error = await fetchSocialPosts(provider, connection, SINCE, { fetchImpl, sleep: async () => undefined }).catch((caught: unknown) => caught)
    expect(error).toMatchObject({ kind, status, message: `linkedin refused the read (HTTP ${status}).` })
    expect(requests).toBe(attempts)
  })
})
