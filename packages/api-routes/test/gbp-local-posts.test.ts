import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { describe, it, expect, vi, onTestFinished } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  projects,
  gbpLocations,
  apiKeys,
  auditLog,
} from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'
import { hotelEditorialDestination } from '../src/gbp-hotel-policy.js'
vi.mock('../src/gbp-hotel-policy.js', () => ({
  hotelEditorialDestination: vi.fn(async () => true),
}))
import { hashApiKey } from '../src/auth.js'
import { gbpLocalPostListSchema } from '@canonry/canonry-contracts'

const NOW = new Date().toISOString()
const content = {
  languageCode: 'en',
  summary: 'A useful editorial article.',
  topicType: 'STANDARD',
  callToAction: {
    actionType: 'LEARN_MORE',
    url: 'https://one.example/article/',
  },
  media: [{ mediaFormat: 'PHOTO', sourceUrl: 'https://one.example/photo.jpg' }],
}
const body = {
  accountName: 'accounts/111',
  locationName: 'locations/222',
  attemptId: '00000000-0000-4000-8000-000000000001',
  packageId: 'a'.repeat(64),
  content,
}
const post = {
  ...content,
  name: 'accounts/111/locations/222/localPosts/333',
  state: 'PROCESSING',
  createTime: NOW,
  updateTime: NOW,
  searchUrl: 'https://local.google.com/place?id=123&use=posts&lpsid=abc',
}
async function fixture(options: { tokenExpiresAt?: string; connectionMissing?: boolean } = {}) {
  vi.mocked(hotelEditorialDestination).mockResolvedValue(true)
  const root = mkdtempSync(join(tmpdir(), 'cnry-gbp-posts-'))
  const db = createTestDatabase(join(root, 'test.db'))
  const app = Fastify()
  onTestFinished(async () => {
    vi.unstubAllGlobals()
    await app.close()
    rmSync(root, { recursive: true, force: true })
  })
  for (const [id, name, domain] of [
    ['p1', 'one', 'one.example'],
    ['p2', 'two', 'two.example'],
  ])
    db.insert(projects)
      .values({
        id: id!,
        name: name!,
        displayName: name!,
        canonicalDomain: domain!,
        country: 'US',
        language: 'en',
        createdAt: NOW,
        updatedAt: NOW,
      })
      .run()
  db.insert(gbpLocations)
    .values({
      id: 'loc',
      projectId: 'p1',
      accountName: 'accounts/111',
      locationName: 'locations/222',
      displayName: 'Client One',
      primaryCategoryDisplayName: 'Roofing contractor',
      selected: true,
      createdAt: NOW,
      updatedAt: NOW,
    })
    .run()
  for (const [raw, scopes, projectId] of [
    ['cnry_root', ['*'], null],
    ['cnry_reader', ['read'], null],
    ['cnry_gbpread', ['gbp.read'], null],
    ['cnry_gbpwrite', ['gbp.posts.write'], null],
    ['cnry_gbpreply', ['gbp.reviews.write'], 'p1'],
    ['cnry_other', ['*'], 'p2'],
  ] as const)
    db.insert(apiKeys)
      .values({
        id: raw,
        name: raw,
        keyHash: hashApiKey(raw),
        keyPrefix: raw.slice(0, 9),
        scopes: [...scopes],
        projectId,
        createdAt: NOW,
      })
      .run()
  const connection = {
    domain: 'one.example',
    connectionType: 'gbp' as const,
    accessToken: 'fixture-token',
    refreshToken: 'fixture-refresh',
    tokenExpiresAt: options.tokenExpiresAt ?? new Date(Date.now() + 3600000).toISOString(),
    createdAt: NOW,
    updatedAt: NOW,
  }
  app.register(apiRoutes, {
    db,
    googleStateSecret: 'fixture-signing-key-not-a-real-secret',
    getGoogleAuthConfig: () => ({
      clientId: 'fixture-client',
      clientSecret: 'fixture-secret',
    }),
    googleConnectionStore: {
      listConnections: () => [],
      getConnection: () => options.connectionMissing ? undefined : connection,
      upsertConnection: (value) => value,
      updateConnection: (_domain, _type, patch) => options.connectionMissing ? undefined : Object.assign(connection, patch),
      deleteConnection: () => false,
    },
  })
  await app.ready()
  const request = (
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    payload?: unknown,
    key = 'cnry_root',
  ) =>
    app.inject({
      method,
      url: '/api/v1/projects/one/gbp/' + path,
      headers: { authorization: 'Bearer ' + key },
      ...(payload === undefined ? {} : { payload }),
    })
  return { app, db, request, connection }
}
describe('GBP API transport authorization and send-once claim', () => {
  const privateValue = 'CANARY_PRIVATE_TOKEN_AND_CUSTOMER_CONTENT'
  const reads = [
    'local-posts?accountName=accounts/111&locationName=locations/222',
    'local-post?postName=' + post.name,
  ]
  const failures = [
    { name: 'known Google rejection', status: 403,
      error: { message: privateValue, details: [{ reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', metadata: { token: privateValue } }] },
      expected: { category: 'google_api', reason: 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', upstreamStatus: 403 } },
    { name: 'unknown Google reason', status: 401,
      error: { message: privateValue, details: [{ reason: privateValue }] },
      expected: { category: 'google_api', reason: 'UNCLASSIFIED', upstreamStatus: 401 } },
    { name: 'known Google status without details', status: 400,
      error: { message: privateValue, status: 'INVALID_ARGUMENT' },
      expected: { category: 'google_api', reason: 'INVALID_ARGUMENT', upstreamStatus: 400 } },
    { name: 'unsupported media', payload: { ...post, media: [{ mediaFormat: 'VIDEO', googleUrl: privateValue }] },
      expected: { category: 'response', reason: 'UNSUPPORTED_MEDIA' } },
    { name: 'invalid provider fields', payload: { ...post, updateTime: privateValue },
      expected: { category: 'response', reason: 'INVALID_RESPONSE' } },
    { name: 'wrong provider identity', payload: { ...post, name: 'accounts/999/locations/222/localPosts/333', summary: privateValue },
      expected: { category: 'response', reason: 'WRONG_IDENTITY' } },
  ]
  it.each(reads.flatMap(path => failures
    .filter(failure => failure.name !== 'unsupported media' || !path.startsWith('local-posts?'))
    .map(failure => ({ path, ...failure }))))(
    'returns only safe diagnostics for $name on $path',
    async (test) => {
      const f = await fixture()
      const fetch = vi.fn(async () => new Response(JSON.stringify(
        'error' in test ? { error: test.error } : test.path.startsWith('local-posts?') ? { localPosts: [test.payload] } : test.payload,
      ), { status: 'status' in test ? test.status : 200 }))
      vi.stubGlobal('fetch', fetch)
      const response = await f.request('GET', test.path)
      expect(response.statusCode).toBe(502)
      expect(response.json().error).toMatchObject({ code: 'PROVIDER_ERROR', details: test.expected })
      expect(response.json().error.details).toEqual(test.expected)
      expect(response.body).not.toContain(privateValue)
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(f.db.select().from(auditLog).all()).toEqual([])
    },
  )
  it.each([
    { label: 'Google-hosted photo without original source', media: [{ mediaFormat: 'PHOTO', googleUrl: 'https://lh3.googleusercontent.com/historical-photo' }] },
    { label: 'video with original source', media: [{ mediaFormat: 'VIDEO', sourceUrl: 'https://one.example/old-video.mp4' }] },
    { label: 'Google-hosted video', media: [{ mediaFormat: 'VIDEO', googleUrl: 'https://lh3.googleusercontent.com/historical-video' }] },
    { label: 'mixed known and unsupported media', media: [...content.media, { mediaFormat: 'VIDEO', googleUrl: 'https://lh3.googleusercontent.com/historical-video' }] },
    { label: 'unknown media format', media: [{ mediaFormat: 'FUTURE_FORMAT' }] },
  ])('retains historical $label and pagination while exact-post verification stays strict', async (test) => {
    const f = await fixture()
    const providerPhoto = test.label === 'Google-hosted photo without original source'
    const historical = { ...post, media: test.media }
    const fetch = vi.fn(async (url: string | URL | Request) => new Response(JSON.stringify(
      String(url).includes('/localPosts?') ? { localPosts: [historical], nextPageToken: 'next-history-page' } : historical,
    )))
    vi.stubGlobal('fetch', fetch)
    const listed = await f.request('GET', reads[0]!)
    expect(listed.statusCode).toBe(200)
    expect(gbpLocalPostListSchema.parse(listed.json())).toEqual({ posts: [{
      name: post.name, languageCode: post.languageCode, summary: post.summary,
      topicType: post.topicType, state: post.state, actionType: post.callToAction.actionType,
      articleUrl: post.callToAction.url, imageUrls: [], mediaSourceUrlsComplete: false,
      ...(providerPhoto ? { providerImageUrls: ['https://lh3.googleusercontent.com/historical-photo'] } : {}),
      createTime: post.createTime, updateTime: post.updateTime, searchUrl: post.searchUrl,
    }], nextPageToken: 'next-history-page' })
    const exact = await f.request('GET', reads[1]!)
    expect(exact.statusCode).toBe(providerPhoto ? 200 : 502)
    if (providerPhoto) expect(exact.json()).toMatchObject({ imageUrls: [], mediaSourceUrlsComplete: false, providerImageUrls: ['https://lh3.googleusercontent.com/historical-photo'] })
    else expect(exact.json().error.details).toEqual({ category: 'response', reason: 'UNSUPPORTED_MEDIA' })
    expect(f.db.select().from(auditLog).all()).toEqual([])
    expect(fetch).toHaveBeenCalledTimes(2)
  })
  it.each([{ media: null }, { media: {} }, { media: [null] }, { media: [7] }, { media: [[]] }])('keeps malformed media $media unavailable instead of claiming complete coverage', async ({ media }) => {
    const f = await fixture()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ localPosts: [{ ...post, media }] }))))
    const response = await f.request('GET', reads[0]!)
    expect(response.statusCode).toBe(502)
    expect(response.json().error.details).toEqual({ category: 'response', reason: 'INVALID_RESPONSE' })
    expect(response.json()).not.toHaveProperty('posts')
  })
  it('does not retain historical media from another account as complete coverage', async () => {
    const f = await fixture()
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ localPosts: [{
      ...post, name: 'accounts/999/locations/222/localPosts/333',
      media: [{ mediaFormat: 'PHOTO', googleUrl: 'https://lh3.googleusercontent.com/historical' }],
    }] }))))
    const response = await f.request('GET', reads[0]!)
    expect(response.statusCode).toBe(502)
    expect(response.json().error.details).toEqual({ category: 'response', reason: 'WRONG_IDENTITY' })
  })
  it('keeps an unsupported newly-created image result uncertain and never submits it again', async () => {
    const f = await fixture()
    const fetch = vi.fn(async () => new Response(JSON.stringify({
      ...post, media: [...content.media, { mediaFormat: 'VIDEO', googleUrl: 'https://lh3.googleusercontent.com/extra' }],
    })))
    vi.stubGlobal('fetch', fetch)
    const first = await f.request('POST', 'local-posts', body)
    expect(first.statusCode).toBe(200)
    expect(first.json()).toMatchObject({ status: 'uncertain', post: null })
    const replay = await f.request('POST', 'local-posts', body)
    expect(replay.json()).toEqual(first.json())
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it.each([
    { name: 'missing connection', connectionMissing: true, expected: { category: 'token', reason: 'NOT_CONNECTED' } },
    { name: 'failed refresh', tokenExpiresAt: new Date(0).toISOString(), expected: { category: 'token', reason: 'REFRESH_FAILED', upstreamStatus: 400 } },
  ])('keeps $name separate from Google post failures without exposing token data', async (test) => {
    const f = await fixture(test)
    const fetch = vi.fn(async () => new Response(JSON.stringify({ error: 'invalid_grant', error_description: privateValue }), { status: 400 }))
    vi.stubGlobal('fetch', fetch)
    const response = await f.request('GET', reads[0]!)
    expect(response.statusCode).toBe(502)
    expect(response.json().error.details).toEqual(test.expected)
    expect(response.body).not.toContain(privateValue)
    expect(fetch).toHaveBeenCalledTimes('connectionMissing' in test ? 0 : 1)
    expect(f.db.select().from(auditLog).all()).toEqual([])
  })
  it('does not expose an unexpected transport exception or claim complete duplicate coverage', async () => {
    const f = await fixture()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error(privateValue) }))
    const response = await f.request('GET', reads[0]!)
    expect(response.statusCode).toBe(502)
    expect(response.json().error.details).toEqual({ category: 'unclassified', reason: 'UNCLASSIFIED' })
    expect(response.body).not.toContain(privateValue)
    expect(response.json()).not.toHaveProperty('posts')
    expect(f.db.select().from(auditLog).all()).toEqual([])
  })
  it('does not interpret a malformed top-level array as complete empty duplicate coverage', async () => {
    const f = await fixture()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('[]')))
    const response = await f.request('GET', reads[0]!)
    expect(response.statusCode).toBe(502)
    expect(response.json().error.details).toEqual({ category: 'response', reason: 'INVALID_RESPONSE' })
    expect(response.json()).not.toHaveProperty('posts')
  })
  it('requires explicit live-read authority and refuses another project before provider access', async () => {
    const f = await fixture()
    const fetch = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetch)
    expect(
      (
        await f.request(
          'GET',
          'local-posts?accountName=accounts/111&locationName=locations/222',
          undefined,
          'cnry_reader',
        )
      ).statusCode,
    ).toBe(403)
    expect(
      (
        await f.request(
          'GET',
          'local-posts?accountName=accounts/111&locationName=locations/222',
          undefined,
          'cnry_other',
        )
      ).statusCode,
    ).toBe(403)
    expect(fetch).not.toHaveBeenCalled()
    expect(
      (
        await f.request(
          'GET',
          'local-posts?accountName=accounts/111&locationName=locations/222',
          undefined,
          'cnry_gbpread',
        )
      ).statusCode,
    ).toBe(200)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('rejects wrong account/location and narrowed write credentials on other routes', async () => {
    const f = await fixture()
    const fetch = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetch)
    expect(
      (
        await f.request('POST', 'local-posts', {
          ...body,
          accountName: 'accounts/999',
        })
      ).statusCode,
    ).toBe(403)
    expect(
      (await f.request('POST', 'local-posts', body, 'cnry_reader')).statusCode,
    ).toBe(403)
    const response = await f.app.inject({
      method: 'PUT',
      url: '/api/v1/projects/one',
      headers: { authorization: 'Bearer cnry_gbpwrite' },
      payload: { displayName: 'Changed' },
    })
    expect(response.statusCode).toBe(403)
    expect(fetch).not.toHaveBeenCalled()
  })
  it.each(
    (['editorial preflight', 'OAuth refresh'] as const).flatMap((stage) =>
      (['deselection', 'account', 'location', 'project domain', 'project identity'] as const)
        .map((change) => [stage, change] as const),
    ),
  )('refuses a %s request after %s changes', async (stage, change) => {
    const f = await fixture(
      stage === 'OAuth refresh' ? { tokenExpiresAt: new Date(0).toISOString() } : {},
    )
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<boolean>()
    if (stage === 'editorial preflight') {
      vi.mocked(hotelEditorialDestination).mockImplementationOnce(() => {
        entered.resolve()
        return resume.promise
      })
    }
    const fetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url) === 'https://oauth2.googleapis.com/token') {
        entered.resolve()
        await resume.promise
        return new Response(JSON.stringify({
          access_token: 'fresh-fixture-token', expires_in: 3600, token_type: 'Bearer',
        }))
      }
      return new Response(JSON.stringify(post))
    })
    vi.stubGlobal('fetch', fetch)
    const pending = f.request('POST', 'local-posts', body)
    await entered.promise
    switch (change) {
      case 'deselection':
        f.db.update(gbpLocations).set({ selected: false }).where(eq(gbpLocations.id, 'loc')).run()
        break
      case 'account':
        f.db.update(gbpLocations).set({ accountName: 'accounts/999' }).where(eq(gbpLocations.id, 'loc')).run()
        break
      case 'location':
        f.db.update(gbpLocations).set({ locationName: 'locations/999' }).where(eq(gbpLocations.id, 'loc')).run()
        break
      case 'project domain':
        f.db.update(projects).set({ canonicalDomain: 'changed.example' }).where(eq(projects.id, 'p1')).run()
        break
      case 'project identity':
        f.db.update(projects).set({ name: 'retired-one' }).where(eq(projects.id, 'p1')).run()
        f.db.update(projects).set({ name: 'one', canonicalDomain: 'one.example' }).where(eq(projects.id, 'p2')).run()
        f.db.insert(gbpLocations).values({
          id: 'new-loc', projectId: 'p2', accountName: body.accountName,
          locationName: body.locationName, displayName: 'Replacement project',
          selected: true, createdAt: NOW, updatedAt: NOW,
        }).run()
        break
    }
    resume.resolve(true)
    const response = await pending
    expect(response.statusCode).toBe(403)
    expect(response.json().error.message).toContain(
      change.startsWith('project') ? 'GBP project changed' : 'account/location is not selected',
    )
    expect(fetch).toHaveBeenCalledTimes(stage === 'OAuth refresh' ? 1 : 0)
    expect(f.db.select().from(auditLog)
      .where(eq(auditLog.action, 'gbp.local-post-claimed')).all()).toHaveLength(0)
  })
  it('allows unchanged eligibility after token refresh without an extra provider POST', async () => {
    const f = await fixture({ tokenExpiresAt: new Date(0).toISOString() })
    const fetch = vi.fn(async (url: string | URL | Request) =>
      new Response(JSON.stringify(String(url) === 'https://oauth2.googleapis.com/token'
        ? { access_token: 'fresh-fixture-token', expires_in: 3600, token_type: 'Bearer' }
        : post)),
    )
    vi.stubGlobal('fetch', fetch)
    const response = await f.request('POST', 'local-posts', body)
    expect(response.statusCode).toBe(200)
    expect(response.json().status).toBe('accepted')
    expect(fetch.mock.calls.map(([url]) => String(url))).toEqual([
      'https://oauth2.googleapis.com/token',
      'https://mybusiness.googleapis.com/v4/accounts/111/locations/222/localPosts',
    ])
    expect(f.db.select().from(auditLog)
      .where(eq(auditLog.action, 'gbp.local-post-claimed')).all()).toHaveLength(1)
  })
  it('replays the saved result without another provider POST and rejects changed content', async () => {
    const f = await fixture()
    const fetch = vi.fn(async () => new Response(JSON.stringify(post)))
    vi.stubGlobal('fetch', fetch)
    const first = await f.request('POST', 'local-posts', body)
    expect(first.statusCode).toBe(200)
    expect(first.json().status).toBe('accepted')
    expect((await f.request('POST', 'local-posts', body)).json()).toEqual(
      first.json(),
    )
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(
      (
        await f.request('POST', 'local-posts', {
          ...body,
          content: { ...content, summary: 'Changed' },
        })
      ).statusCode,
    ).toBe(400)
    const saved = await f.request(
      'GET',
      `local-post-attempt?attemptId=${body.attemptId}&packageId=${body.packageId}`,
    )
    expect(saved.statusCode).toBe(200)
    expect(saved.json().post.name).toBe(post.name)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('refuses a concurrent request that reuses the attempt with different content', async () => {
    // An expired token makes each request wait on a refresh between the
    // claimed-attempt check and the claim, so both pass the check before
    // either claims. The loser must not be answered with the winner's attempt.
    const f = await fixture({ tokenExpiresAt: new Date(0).toISOString() })
    let refreshes = 0
    let releaseRefreshes: () => void = () => {}
    const bothRefreshing = new Promise<void>((resolve) => { releaseRefreshes = resolve })
    const fetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url) !== 'https://oauth2.googleapis.com/token') return new Response(JSON.stringify(post))
      refreshes += 1
      if (refreshes === 2) releaseRefreshes()
      await bothRefreshing
      return new Response(JSON.stringify({ access_token: 'fresh-fixture-token', expires_in: 3600, token_type: 'Bearer' }))
    })
    vi.stubGlobal('fetch', fetch)
    const changed = { ...body, content: { ...content, summary: 'A different editorial article.' } }
    const [first, second] = await Promise.all([
      f.request('POST', 'local-posts', body),
      f.request('POST', 'local-posts', changed),
    ])
    expect(refreshes).toBe(2)
    expect([first.statusCode, second.statusCode].sort()).toEqual([200, 400])
    const refused = first.statusCode === 400 ? first : second
    expect(refused.body).toContain('different content')
    expect(fetch.mock.calls.filter(([url]) => String(url).includes('/localPosts'))).toHaveLength(1)
  })
  it('retains ambiguous sends across repeated calls and never repeats the POST', async () => {
    const f = await fixture()
    const fetch = vi.fn(async () => {
      throw new Error('response lost')
    })
    vi.stubGlobal('fetch', fetch)
    expect((await f.request('POST', 'local-posts', body)).json().status).toBe(
      'uncertain',
    )
    expect((await f.request('POST', 'local-posts', body)).json().status).toBe(
      'uncertain',
    )
    expect(fetch).toHaveBeenCalledTimes(1)
  })
  it('refuses OFFER, scheduling and additional media fields', async () => {
    const f = await fixture()
    const fetch = vi.fn()
    vi.stubGlobal('fetch', fetch)
    for (const extra of [
      { topicType: 'OFFER' },
      { scheduledTime: '2026-10-24T12:00:00Z' },
      { media: [...content.media, ...content.media] },
    ])
      expect(
        (
          await f.request('POST', 'local-posts', {
            ...body,
            content: { ...content, ...extra },
          })
        ).statusCode,
      ).toBe(400)
    expect(fetch).not.toHaveBeenCalled()
  })
  it.each([null, 'Hôtel', 'Hotel'])(
    'cannot bypass editorial guard with category %s',
    async (category) => {
      const f = await fixture()
      f.db
        .update(gbpLocations)
        .set({ primaryCategoryDisplayName: category })
        .run()
      vi.mocked(hotelEditorialDestination).mockResolvedValue(false)
      const fetch = vi.fn()
      vi.stubGlobal('fetch', fetch)
      expect((await f.request('POST', 'local-posts', body)).statusCode).toBe(
        403,
      )
      expect(fetch).not.toHaveBeenCalled()
    },
  )
  it.each([
    [{ name: 'accounts/111/locations/222/reviews/one' }],
    [{ name: 'accounts/999/locations/222/reviews/one', updateTime: NOW }],
    [
      { name: 'accounts/111/locations/222/reviews/one', updateTime: NOW },
      { name: 'accounts/111/locations/222/reviews/one', updateTime: NOW },
    ],
  ])(
    'does not claim complete coverage for incomplete or wrong-location reviews',
    async (reviews) => {
      const f = await fixture()
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({ reviews, totalReviewCount: reviews.length }),
            ),
        ),
      )
      expect(
        (
          await f.request(
            'GET',
            'reviews/live?accountName=accounts/111&locationName=locations/222',
          )
        ).statusCode,
      ).toBe(502)
    },
  )

  it('rejects declared review coverage larger than the actual complete listing', async () => {
    const f = await fixture()
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              reviews: [
                {
                  name: 'accounts/111/locations/222/reviews/one',
                  updateTime: NOW,
                },
              ],
              totalReviewCount: 2,
            }),
          ),
      ),
    )
    expect(
      (
        await f.request(
          'GET',
          'reviews/live?accountName=accounts/111&locationName=locations/222',
        )
      ).statusCode,
    ).toBe(502)
  })
})

describe('Google review replies', () => {
  const path = 'reviews/reply'
  const live = 'reviews/live?accountName=accounts/111&locationName=locations/222'
  const review = {
    name: 'accounts/111/locations/222/reviews/ChZDSUhNMG9nS0VJQ0FnSWp2d3Q0bGJREAE',
    starRating: 'FIVE', comment: 'The team fixed our leaking roof quickly and left the yard spotless.',
    createTime: '2025-06-20T13:45:17.000Z', updateTime: NOW,
  }
  const input = {
    accountName: body.accountName, locationName: body.locationName, reviewName: review.name,
    expectedUpdateTime: NOW, expectedStarRating: 5, expectedComment: review.comment,
    comment: 'Thanks for noticing the cleanup. We’re glad the roof repair went smoothly!',
    attemptId: body.attemptId,
  }
  const other = { ...input, attemptId: '00000000-0000-4000-8000-000000000002' }
  const ack = { comment: input.comment, updateTime: NOW }
  const lookup = {
    reviewName: review.name, attemptId: input.attemptId,
    commentDigest: createHash('sha256').update(input.comment).digest('hex'),
  }
  const attemptPath = (query = lookup) => 'reviews/attempt?' + new URLSearchParams(query).toString()
  it('limits a reply key to its selected review and replays only an identical accepted request', async () => {
    const f = await fixture()
    const fetch = vi.fn(async (_url: string, init: RequestInit) => Response.json(init.method === 'PUT' ? ack : review))
    vi.stubGlobal('fetch', fetch)
    for (const key of ['cnry_reader', 'cnry_gbpwrite', 'cnry_other']) {
      expect((await f.request('POST', path, input, key)).json().error.code).toBe('FORBIDDEN')
    }
    const forbidden = await f.app.inject({
      method: 'PUT', url: '/api/v1/projects/one', headers: { authorization: 'Bearer cnry_gbpreply' },
      payload: { displayName: 'Unrelated change' },
    })
    expect(forbidden.json().error.code).toBe('FORBIDDEN')
    const foreign = { ...input, reviewName: review.name.replace('111', '999') }
    expect((await f.request('POST', path, foreign)).json().error.code).toBe('VALIDATION_ERROR')
    expect((await f.request('POST', path, { ...foreign, accountName: 'accounts/999' })).json().error.code).toBe('FORBIDDEN')
    expect(fetch).not.toHaveBeenCalled()
    const sent = await f.request('POST', path, input, 'cnry_gbpreply')
    expect(sent.json()).toEqual({ ...ack, attemptId: input.attemptId, reviewName: review.name, status: 'accepted' })
    expect((await f.request('POST', path, input, 'cnry_gbpreply')).json()).toEqual(sent.json())
    expect((await f.request('GET', attemptPath(), undefined, 'cnry_gbpread')).json()).toEqual({
      ...lookup, status: 'accepted', updateTime: NOW,
    })
    for (const key of ['cnry_reader', 'cnry_other'])
      expect((await f.request('GET', attemptPath(), undefined, key)).json().error.code).toBe('FORBIDDEN')
    for (const changed of [{ attemptId: other.attemptId }, { reviewName: review.name + 'z' }, { commentDigest: 'e'.repeat(64) }]) {
      const miss = await f.request('GET', attemptPath({ ...lookup, ...changed }))
      expect(miss.json().error.details.reason).toBe('gbp-reply-attempt-missing')
    }
    const replaced = await f.request('POST', path, { ...input, comment: 'Changed reply' })
    expect(replaced.json().error.details.reason).toBe('gbp-reply-attempt-conflict')
    const url = 'https://mybusiness.googleapis.com/v4/' + review.name
    expect(fetch.mock.calls).toEqual([
      [url, expect.objectContaining({ method: 'GET' })],
      [url + '/reply', expect.objectContaining({
        method: 'PUT', redirect: 'error', body: JSON.stringify({ comment: input.comment }),
      })],
    ])
    expect(JSON.stringify(f.db.select().from(auditLog).all())).not.toContain(review.comment)
  })

  it.each([false, true])('binds the public reviewer name through preflight and replay (anonymous %s)', async isAnonymous => {
    const f = await fixture()
    const displayName = 'Ana María López'
    const expectedReviewerName = isAnonymous ? null : displayName
    const request = { ...input, expectedReviewerName }
    const different = { ...input, expectedReviewerName: isAnonymous ? displayName : null }
    let current = { ...review, reviewer: { displayName, isAnonymous } }
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      if (url.includes('/reviews?')) return Response.json({ reviews: [current], totalReviewCount: 1 })
      return Response.json(init.method === 'PUT' ? ack : current)
    })
    vi.stubGlobal('fetch', fetch)
    expect((await f.request('GET', live)).json()).not.toHaveProperty('supportsReviewerMatch')
    const result = await f.app.inject({
      method: 'GET', url: '/api/v1/projects/one/gbp/' + live,
      headers: { authorization: 'Bearer cnry_root', 'x-canonry-reviewer-match': 'true' },
    })
    expect(result.headers.vary).toContain('x-canonry-reviewer-match')
    expect(result.json()).toMatchObject({
      supportsReviewerMatch: true, reviews: [{ reviewerName: expectedReviewerName }],
    })
    const stale = { code: 'CONFLICT', details: { reason: 'gbp-review-stale' } }
    expect((await f.request('POST', path, different)).json().error).toMatchObject(stale)
    // A profile rename can leave the review revision and the first name unchanged.
    const original = current
    current = { ...review, reviewer: { displayName: 'Ana María Santos', isAnonymous: false } }
    expect((await f.request('POST', path, request)).json().error).toMatchObject(stale)
    current = original
    const accepted = await f.request('POST', path, request)
    expect(accepted.json().status).toBe('accepted')
    expect((await f.request('POST', path, request)).json()).toEqual(accepted.json())
    for (const mismatch of [different, input]) {
      expect((await f.request('POST', path, mismatch)).json().error).toMatchObject({
        code: 'CONFLICT', details: { reason: 'gbp-reply-attempt-conflict' },
      })
    }
    expect(fetch.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(1)
    expect(JSON.stringify(f.db.select().from(auditLog).all())).not.toContain(displayName)
  })

  it('exposes live reply evidence and refuses stale, answered, malformed and newly deselected reviews', async () => {
    const f = await fixture()
    let current: object = { ...review, reviewReply: ack }
    let deselect = false
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      if (deselect) f.db.update(gbpLocations).set({ selected: false }).run()
      if (url.includes('/reviews?')) return Response.json({ reviews: [current], totalReviewCount: 1 })
      return Response.json(init.method === 'PUT' ? ack : current)
    })
    vi.stubGlobal('fetch', fetch)
    expect((await f.request('GET', live)).json().reviews[0]).toMatchObject({ replyComment: ack.comment, replyUpdateTime: NOW })
    for (const changes of [
      { reviewReply: ack }, { starRating: 'ONE' }, { comment: 'Actually, it still leaks.' },
      { updateTime: review.createTime }, { updateTime: NOW.replace('Z', '456Z') }, { comment: ' ' + review.comment },
    ]) {
      current = { ...review, ...changes }
      expect((await f.request('POST', path, input)).json().error.details.reason).toBe('gbp-review-stale')
    }
    current = { ...review, reviewReply: {} }
    expect((await f.request('GET', live)).json().error.code).toBe('PROVIDER_ERROR')
    expect((await f.request('POST', path, input)).json().error.details.reason).toBe('gbp-reply-preflight')
    current = review
    deselect = true
    expect((await f.request('POST', path, input)).json().error.code).toBe('FORBIDDEN')
    deselect = false
    f.db.update(gbpLocations).set({ selected: true }).run()
    expect((await f.request('POST', path, input)).json().status).toBe('accepted')
    expect(fetch.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(1)
  })

  it.each([
    { reply: { ...ack, reviewReplyState: 'REJECTED' }, reason: 'gbp-reply-rejected' },
    { reply: { ...ack, reviewReplyState: 'REJECTED', comment: 'A different reply' }, reason: 'gbp-reply-uncertain' },
  ])('refuses a misleading success response and preserves $reason', async ({ reply, reason }) => {
    const f = await fixture()
    const fetch = vi.fn(async (_url: string, init: RequestInit) => Response.json(init.method === 'PUT' ? reply : review))
    vi.stubGlobal('fetch', fetch)
    expect((await f.request('POST', path, input)).json().error.details.reason).toBe(reason)
    expect((await f.request('POST', path, input)).json().error.details.reason).toBe(reason)
    expect((await f.request('GET', attemptPath())).json()).toEqual({
      ...lookup, status: reason === 'gbp-reply-rejected' ? 'rejected' : 'uncertain', updateTime: null,
    })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('refuses a replaced Google grant, then reports an uncertain send if the receipt cannot be saved', async () => {
    const f = await fixture()
    let replace = true
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      if (replace) f.connection.refreshToken = 'replacement-grant'
      return Response.json(init.method === 'PUT' ? ack : review)
    })
    vi.stubGlobal('fetch', fetch)
    expect((await f.request('POST', path, input)).json().error?.code).toBe('FORBIDDEN')
    expect(fetch).toHaveBeenCalledTimes(1)
    replace = false
    f.db.$client.exec(`CREATE TRIGGER fail_reply_receipt BEFORE INSERT ON audit_log
      WHEN NEW.action = 'gbp.review-reply-accepted' BEGIN SELECT RAISE(ABORT, 'disk full'); END`)
    const sent = await f.request('POST', path, input)
    expect(sent.json().error.code).toBe('UNKNOWN_OUTCOME')
    expect((await f.request('GET', attemptPath())).json()).toEqual({ ...lookup, status: 'uncertain', updateTime: null })
    expect((await f.request('POST', path, input)).json().error.code).toBe('UNKNOWN_OUTCOME')
    expect(fetch.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(1)
  })

  it('replays the winning receipt when identical callers finish preflight late', async () => {
    const f = await fixture()
    const pending = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    let reads = 0
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.method === 'PUT') return Response.json(ack)
      const order = ++reads
      if (order === 3) return Response.json(review)
      if (order === 2) pending.resolve()
      await finish.promise
      if (order === 1) throw new Error('Google read timed out')
      return Response.json({ ...review, reviewReply: ack })
    })
    vi.stubGlobal('fetch', fetch)
    const delayed = Promise.all([f.request('POST', path, input), f.request('POST', path, input)])
    await pending.promise
    const winner = await f.request('POST', path, input)
    finish.resolve()
    const outcomes = await delayed
    expect(winner.json().status).toBe('accepted')
    expect(outcomes.map(r => r.json())).toEqual([winner.json(), winner.json()])
    expect(fetch.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(1)
  })

  it('fences competing UUIDs and never retries an ambiguous PUT even when the next live GET is stale', async () => {
    const f = await fixture()
    const both = Promise.withResolvers<void>()
    let reads = 0
    const fetch = vi.fn(async (_url: string, init: RequestInit) => {
      if (init.method === 'PUT') return Response.json({ error: 'PRIVATE_PROVIDER_BODY' }, { status: 503 })
      if (++reads === 2) both.resolve()
      await both.promise
      return Response.json(review)
    })
    vi.stubGlobal('fetch', fetch)
    const results = await Promise.all([input, other].map(payload => f.request('POST', path, payload)))
    expect(results.map(r => r.json().error.code).sort()).toEqual(['CONFLICT', 'UNKNOWN_OUTCOME'])
    expect(results.map(r => r.json().error.details.reason).sort()).toEqual(['gbp-reply-uncertain', 'gbp-review-claimed'])
    for (const [i, payload] of [input, other].entries()) {
      const replay = await f.request('POST', path, payload)
      expect(replay.json().error.code).toBe(results[i]!.json().error.code)
      expect(replay.body).not.toContain('PRIVATE_PROVIDER_BODY')
    }
    expect(fetch.mock.calls.filter(([, init]) => init.method === 'PUT')).toHaveLength(1)
  })
})
