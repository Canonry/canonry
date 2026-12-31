import { describe, expect, it } from 'vitest'
import { fetchSocialPosts, findSocialStatsProvider, SocialStatsError, verifySocialStatsConnection } from '../src/index.js'

// Response shapes follow Meta's Page posts and post insights references
// (https://developers.facebook.com/docs/graph-api/reference/page/posts,
// https://developers.facebook.com/docs/graph-api/reference/insights) and
// a live v27.0 read; every id, text and number here is made up.
const PAGE_ID = '111222333'
const TOKEN = 'page-token-secret'
const APP_SECRET = 'app-secret-value'
const SINCE = '2026-12-01T00:00:00.000Z'
const connection = { accountId: PAGE_ID, credentials: { accessToken: TOKEN, appSecret: APP_SECRET } }
const provider = findSocialStatsProvider('facebook')!

const insight = (name: string, value: unknown) => ({ name, values: [{ value }], id: `x/insights/${name}/lifetime` })
const post = (n: number, day: string, extra: Record<string, unknown> = {}) => ({
  id: `${PAGE_ID}_${n}`,
  created_time: `${day}T15:00:00+0000`,
  is_published: true,
  ...extra,
})
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const refusal = (code: number, status = 400) => json({ error: { message: `about ${TOKEN}`, type: 'OAuthException', code } }, status)

/** Answers each request with the next response and records what was asked. */
function graph(...answers: Array<() => Response>) {
  const requests: Array<{ url: URL; authorization: string | null }> = []
  const fetchImpl: typeof fetch = async (input, init) => {
    requests.push({ url: new URL(input instanceof Request ? input.url : input), authorization: new Headers(init?.headers).get('authorization') })
    const answer = answers[requests.length - 1]
    if (!answer) throw new Error('unexpected request')
    return answer()
  }
  return { requests, options: { fetchImpl, sleep: async () => undefined } }
}

describe('facebook posts', () => {
  it('reads every page of posts, telling a measured zero from a number Meta did not give', async () => {
    const { requests, options } = graph(
      () => json({
        data: [
          post(3, '2026-12-20', {
            message: 'Hello',
            permalink_url: 'https://www.facebook.com/1/posts/3',
            shares: { count: 6 },
            insights: { data: [
              insight('post_media_view', 93),
              insight('post_total_media_view_unique', 60),
              insight('post_clicks', 4),
              insight('post_reactions_by_type_total', { like: 3, love: 1 }),
              insight('post_activity_by_action_type', { like: 4, comment: 2, share: 9 }),
            ] },
          }),
          post(9, '2026-12-19', { is_published: false }),
        ],
        paging: { cursors: { before: 'a', after: 'page-2' }, next: 'https://graph.facebook.com/next' },
      }),
      () => json({
        data: [
          post(2, '2026-12-10', { insights: { data: [
            insight('post_media_view', 0),
            insight('post_reactions_by_type_total', {}),
            insight('post_activity_by_action_type', {}),
          ] } }),
          // A post published between the two reads pushes this one onto the next page.
          post(3, '2026-12-20', { message: 'Hello', permalink_url: 'https://www.facebook.com/1/posts/3', shares: { count: 6 }, insights: { data: [
            insight('post_media_view', 93),
            insight('post_total_media_view_unique', 60),
            insight('post_clicks', 4),
            insight('post_reactions_by_type_total', { like: 3, love: 1 }),
            insight('post_activity_by_action_type', { like: 4, comment: 2, share: 9 }),
          ] } }),
          post(0, '2026-11-30'),
          post(1, '2026-12-05', { shares: { count: 'many' }, insights: { data: [insight('post_reactions_by_type_total', { like: -1 })] } }),
        ],
        paging: { cursors: { before: 'b', after: 'last' } },
      }),
    )

    const posts = await fetchSocialPosts(provider, connection, SINCE, options)

    expect(posts).toEqual([
      {
        postId: `${PAGE_ID}_3`,
        publishedAt: '2026-12-20T15:00:00.000Z',
        url: 'https://www.facebook.com/1/posts/3',
        text: 'Hello',
        metrics: { views: 93, viewers: 60, clicks: 4, reactions: 4, comments: 2, shares: 6 },
      },
      {
        postId: `${PAGE_ID}_2`,
        publishedAt: '2026-12-10T15:00:00.000Z',
        url: null,
        text: null,
        metrics: { views: 0, viewers: null, clicks: null, reactions: 0, comments: 0, shares: 0 },
      },
      {
        postId: `${PAGE_ID}_1`,
        publishedAt: '2026-12-05T15:00:00.000Z',
        url: null,
        text: null,
        metrics: { views: null, viewers: null, clicks: null, reactions: null, comments: null, shares: null },
      },
    ])
    expect(requests.map(({ url }) => [url.pathname, url.searchParams.get('after')])).toEqual([
      [`/v27.0/${PAGE_ID}/posts`, null],
      [`/v27.0/${PAGE_ID}/posts`, 'page-2'],
    ])
    expect(requests[0]!.url.searchParams.get('since')).toBe(String(Date.parse(SINCE) / 1000))
    // The two fields that need a permission Page tokens often lack.
    expect(requests[0]!.url.searchParams.get('fields')).not.toMatch(/(^|,)(reactions|comments)\b/)
    expect(requests[0]!.authorization).toBe(`Bearer ${TOKEN}`)
    expect(requests[0]!.url.searchParams.get('appsecret_proof')).toMatch(/^[0-9a-f]{64}$/)
    expect(requests.map(({ url }) => url.href).join()).not.toMatch(new RegExp(`${TOKEN}|${APP_SECRET}`))
  })

  it('stops when Meta repeats a page', async () => {
    const page = () => json({ data: [], paging: { cursors: { after: 'same' }, next: 'https://graph.facebook.com/next' } })
    const { requests, options } = graph(page, page, page)
    await expect(fetchSocialPosts(provider, connection, SINCE, options)).rejects.toMatchObject({ kind: 'rejected' })
    expect(requests).toHaveLength(2)
  })

  it.each([
    ['an expired token', () => refusal(190, 401), 'reconnect', 1],
    ['a wrong app secret', () => json({ error: { message: 'Invalid appsecret_proof provided in the API argument', code: 100 } }, 400), 'reconnect', 1],
    ['another bad parameter', () => refusal(100), 'rejected', 1],
    ['a missing permission sent as HTTP 400', () => refusal(10), 'permission', 1],
    ['a used-up quota sent as HTTP 400', () => refusal(80001), 'rate-limited', 1],
    ['a throttle with an hour to wait', () => new Response('{}', { status: 429, headers: { 'retry-after': '3600' } }), 'rate-limited', 1],
    ['an expired token that names a wait', () => new Response(JSON.stringify({ error: { code: 190 } }), { status: 400, headers: { 'retry-after': '5' } }), 'reconnect', 1],
    ['an outage page that is not JSON', () => new Response('<html>', { status: 503, headers: { 'retry-after': '5' } }), 'unavailable', 4],
    ['an endless refusal', () => new Response(new ReadableStream({ pull: (stream) => { stream.enqueue(new Uint8Array(64 * 1024)) } }), { status: 400 }), 'rejected', 1],
    ['an outage', () => refusal(2, 500), 'unavailable', 4],
    ['a dropped connection', () => { throw new TypeError('fetch failed') }, 'unavailable', 4],
    ['a next page without a cursor', () => json({ data: [], paging: { next: 'https://graph.facebook.com/next' } }), 'rejected', 1],
    ['an answer that is not JSON', () => new Response('<html>'), 'rejected', 1],
    ['a post without an id', () => json({ data: [{ created_time: '2026-12-20T15:00:00+0000' }] }), 'rejected', 1],
    ['a post without a date', () => json({ data: [{ id: '1' }] }), 'rejected', 1],
    ['a body that is not a post list', () => json({ data: 'none' }), 'rejected', 1],
  ])('reports %s by what helps, and retries only an outage', async (_name, answer, kind, attempts) => {
    const { requests, options } = graph(answer, answer, answer, answer, answer)
    const error = await fetchSocialPosts(provider, connection, SINCE, options).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(SocialStatsError)
    expect(error).toMatchObject({ kind })
    expect(requests).toHaveLength(attempts)
    expect(`${String(error)} ${String((error as Error).cause)}`).not.toMatch(new RegExp(`${TOKEN}|${APP_SECRET}|https?:`))
  })

  it('recovers when the outage ends, waiting as long as Meta asks', async () => {
    const waits: number[] = []
    const { options } = graph(
      () => refusal(2, 500),
      () => new Response('{}', { status: 429, headers: { 'retry-after': '5' } }),
      () => json({ data: [] }),
    )
    await expect(fetchSocialPosts(provider, connection, SINCE, { ...options, sleep: async (ms) => { waits.push(ms) } })).resolves.toEqual([])
    expect(waits).toHaveLength(2)
    expect(waits[1]).toBe(5_000)
  })

  it('ends a read in progress the way the caller cancelled it', async () => {
    const controller = new AbortController()
    const reason = new Error('run cancelled')
    const fetchImpl: typeof fetch = () => {
      controller.abort(reason)
      return new Promise(() => undefined)
    }
    await expect(fetchSocialPosts(provider, connection, SINCE, { fetchImpl, signal: controller.signal })).rejects.toBe(reason)

    // Cancelled while it waits to try again: no second request.
    const waiting = new AbortController()
    const { requests, options } = graph(() => refusal(2, 500), () => json({ data: [] }))
    const sleep = async () => { waiting.abort(reason) }
    await expect(fetchSocialPosts(provider, connection, SINCE, { ...options, sleep, signal: waiting.signal })).rejects.toBe(reason)
    expect(requests).toHaveLength(1)
  })

  it('refuses unusable input without a request, and never quotes a credential', async () => {
    const { requests, options } = graph()
    const failure = (credentials: Record<string, string>, since = SINCE) =>
      fetchSocialPosts(provider, { accountId: PAGE_ID, credentials }, since, options).catch((caught: unknown) => caught)
    for (const credentials of [{ accessToken: `${TOKEN}\nrest` }, { accessToken: ' ' }, { accessToken: TOKEN, appSecret: `${APP_SECRET} rest` }]) {
      const error = await failure(credentials)
      expect(error).toMatchObject({ name: 'SocialStatsError', kind: 'reconnect' })
      expect(`${String(error)} ${String((error as Error).cause)}`).not.toMatch(new RegExp(`${TOKEN}|${APP_SECRET}`))
    }
    expect(await failure({ accessToken: TOKEN }, 'yesterday')).toMatchObject({ kind: 'rejected' })
    expect(requests).toEqual([])
  })
})

describe('facebook connection check', () => {
  it('names the Page, and refuses a token that belongs to another one', async () => {
    const answers = (id: string) => graph(() => json({ id, name: 'Example Page' })).options
    await expect(verifySocialStatsConnection(provider, connection, answers(PAGE_ID))).resolves.toEqual({ accountId: PAGE_ID, name: 'Example Page' })
    await expect(verifySocialStatsConnection(provider, connection, answers('999'))).rejects.toMatchObject({ kind: 'reconnect' })
  })
})
