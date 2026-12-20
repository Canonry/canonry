import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import crypto from 'node:crypto'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { useSharedRouteFixture } from './route-fixture.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import { auditLog, citedSourceDetails, competitors, createClient, projects, queries, querySnapshots, runs, sourceOwners } from '@canonry/canonry-db'
import {
  citedSocialLookupResponseSchema,
  citedSocialResponseSchema,
  sourceOwnerDtoSchema,
  sourceOwnersResponseSchema,
} from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'

const DAY = 86_400_000
const now = Date.now()
const at = (daysAgo: number) => new Date(now - daysAgo * DAY).toISOString()
const NAMED = 'Northwind Outfitters makes a four-season tent that holds up in wind.'
const NOT_NAMED = 'Most four-season tents weigh over two kilograms.'

const OWN_VIDEO = 'https://youtube.com/watch?v=AAAAAAAAAAA'
const OTHER_VIDEO = 'https://youtube.com/watch?v=BBBBBBBBBBB'
const THREAD = 'https://reddit.com/r/campinggear/comments/1abc2d'
const RIVAL_TIKTOK = 'https://tiktok.com/@summitgear/video/7301234567890123456'

// Google's error envelope, as YouTube's oEmbed endpoint served it with a 403
// for a request it refused outright (captured 2026-12-08, for a request sent
// over plain http). It says nothing about the video.
const REQUEST_REFUSED = `{
  "error": {
    "code": 403,
    "message": "SSL is required to perform this operation.",
    "status": "PERMISSION_DENIED"
  }
}
`

// The record YouTube's oEmbed endpoint returns for a public video (fields as
// served; `author_url` is the channel).
function oembedRecord(id: string, title: string, channelName: string, handle: string) {
  return {
    title,
    author_name: channelName,
    author_url: `https://www.youtube.com/@${handle}`,
    type: 'video',
    height: 150,
    width: 200,
    version: '1.0',
    provider_name: 'YouTube',
    provider_url: 'https://www.youtube.com/',
    thumbnail_height: 360,
    thumbnail_width: 480,
    thumbnail_url: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
    html: `<iframe width="200" height="150" src="https://www.youtube.com/embed/${id}?feature=oembed" frameborder="0" allowfullscreen title="${title}"></iframe>`,
  }
}

describe('cited social posts and source owners', () => {
  let db: ReturnType<typeof createClient>
  let app: ReturnType<typeof Fastify>
  let projectId: string
  let queryIds: Record<string, string>
  /** What the stand-in for YouTube answers per video id, in order; the last answer repeats. */
  let youtube: Record<string, Array<() => Response>>
  let youtubeCalls: string[]
  /** The lookup's clock, and how far each answer from the stand-in moves it. */
  let clock: number
  let youtubeLatencyMs: number

  function run(daysAgo: number, overrides: Partial<typeof runs.$inferInsert> = {}): string {
    const id = crypto.randomUUID()
    db.insert(runs).values({ id, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt: at(daysAgo), finishedAt: at(daysAgo), ...overrides }).run()
    return id
  }
  /** One stored answer. `sources` is the engine's source list as stored in `raw_response.groundingSources`. */
  function answer(runId: string, query: string, provider: string, citedUrls: string[], opts: { named?: boolean | null; sources?: Array<{ uri: string; title: string }> } = {}) {
    const named = opts.named === undefined ? true : opts.named
    db.insert(querySnapshots).values({
      // An answer keeps its query's text, and loses the id once the query is removed from tracking.
      id: crypto.randomUUID(), runId, queryId: queryIds[query] ?? null, queryText: query, provider,
      citationState: 'not-cited', retrievalStatus: 'retrieved',
      citedDomains: [], citedUrls, captureStatus: 'complete',
      answerMentioned: named,
      answerText: named === null ? null : named ? NAMED : NOT_NAMED,
      rawResponse: JSON.stringify({ model: 'test-model', groundingSources: opts.sources ?? [], searchQueries: [], apiResponse: {} }),
      createdAt: at(0),
    }).run()
  }
  function owner(pattern: string, kind: 'own' | 'competitor', competitorDomain: string | null = null) {
    db.insert(sourceOwners).values({ id: crypto.randomUUID(), projectId, pattern, owner: kind, competitorDomain, createdAt: at(5), updatedAt: at(5) }).run()
  }
  function videoRecord(url: string, title: string, accountKey: string, accountName: string) {
    db.insert(citedSourceDetails).values({ id: crypto.randomUUID(), projectId, url, platform: 'youtube', status: 'found', title, accountKey, accountName, fetchedAt: at(2) }).run()
  }
  /** A lookup that found no public record, as stored: the status YouTube answered, no title, no channel. */
  function unavailableRecord(url: string, httpStatus: number, daysAgo: number) {
    db.insert(citedSourceDetails).values({ id: crypto.randomUUID(), projectId, url, platform: 'youtube', status: 'unavailable', httpStatus, fetchedAt: at(daysAgo) }).run()
  }
  async function read(query = '') {
    return app.inject({ method: 'GET', url: `/api/v1/projects/northwind/citations/social${query ? `?${query}` : ''}` })
  }
  async function readBody(query = '') {
    const response = await read(query)
    expect(response.statusCode).toBe(200)
    return citedSocialResponseSchema.parse(response.json())
  }
  async function lookup(body: Record<string, unknown> = {}) {
    const response = await app.inject({ method: 'POST', url: '/api/v1/projects/northwind/citations/social/lookup', payload: body })
    expect(response.statusCode).toBe(200)
    return citedSocialLookupResponseSchema.parse(response.json())
  }

  /** Two sweeps citing one own video three ways, a thread twice, a second video and a competitor's TikTok. */
  function seedSweeps() {
    const older = run(10)
    const latest = run(1)
    answer(older, 'best four season tent', 'openai', [
      'https://www.youtube.com/watch?v=AAAAAAAAAAA',
      'https://www.reddit.com/r/CampingGear/comments/1abc2d/best_four_season_tent/?utm_source=openai',
    ], {
      sources: [
        { uri: 'https://www.youtube.com/watch?v=AAAAAAAAAAA', title: 'Winter tent setup in 4 minutes - YouTube' },
        { uri: 'https://www.reddit.com/r/CampingGear/comments/1abc2d/best_four_season_tent/?utm_source=openai', title: 'Best four season tent? : r/CampingGear' },
      ],
    })
    // Gemini stores a redirect link titled with the bare host next to each source.
    answer(latest, 'best four season tent', 'gemini', ['https://youtu.be/AAAAAAAAAAA?t=30', 'https://www.youtube.com/watch?v=BBBBBBBBBBB&vl=en'], {
      named: false,
      sources: [{ uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/AbCd', title: 'youtube.com' }],
    })
    answer(latest, 'northwind tent review', 'openai', [
      'https://www.youtube.com/shorts/AAAAAAAAAAA',
      'https://www.tiktok.com/@summitgear/video/7301234567890123456',
      'https://www.reddit.com/r/CampingGear/comments/1abc2d/',
    ], { named: null })
    answer(latest, 'northwind tent review', 'gemini', ['https://northwind-outfitters.example/tents'])
    return { older, latest }
  }

  beforeAll(async () => {
    db = createTestDatabase()
    projectId = crypto.randomUUID()
    db.insert(projects).values({ id: projectId, name: 'northwind', displayName: 'Northwind Outfitters', canonicalDomain: 'northwind-outfitters.example', country: 'US', language: 'en', providers: ['gemini', 'openai'], createdAt: at(30), updatedAt: at(30) }).run()
    db.insert(competitors).values({ id: crypto.randomUUID(), projectId, domain: 'summitgear.example', createdAt: at(30) }).run()
    queryIds = {}
    for (const query of ['best four season tent', 'northwind tent review']) {
      const id = crypto.randomUUID()
      db.insert(queries).values({ id, projectId, query, createdAt: at(30) }).run()
      queryIds[query] = id
    }
    const fetchImpl = (async (input: string | URL | Request) => {
      const requested = new URL(String(input))
      expect(`${requested.origin}${requested.pathname}`).toBe('https://www.youtube.com/oembed')
      expect(requested.searchParams.get('format')).toBe('json')
      const id = new URL(requested.searchParams.get('url')!).searchParams.get('v')!
      youtubeCalls.push(id)
      clock += youtubeLatencyMs
      const answers = youtube[id] ?? [() => new Response('Not Found', { status: 404 })]
      const next = answers.length > 1 ? answers.shift()! : answers[0]!
      return next()
    }) as typeof fetch
    app = Fastify()
    await app.register(apiRoutes, { db, skipAuth: true, citedSourceLookup: { fetchImpl, sleep: async () => {}, now: () => clock } })
    await app.ready()
  })
  useSharedRouteFixture(() => ({ app, db }))
  beforeEach(() => {
    youtube = {}
    youtubeCalls = []
    clock = now
    youtubeLatencyMs = 0
  })

  it('reads one row per video, thread or post however it was linked, with its title, channel and owner', async () => {
    const { older, latest } = seedSweeps()
    owner('youtube.com/@northwindoutfitters', 'own')
    owner('tiktok.com/@summitgear', 'competitor', 'summitgear.example')
    // Stored before names were cleaned on write: YouTube returned this one with a space after it.
    videoRecord(OWN_VIDEO, 'Winter tent setup in 4 minutes', 'youtube.com/@northwindoutfitters', 'Northwind Outfitters ')

    const body = await readBody()
    expect(body.latestRun?.id).toBe(latest)
    expect(body).toMatchObject({ runCount: 2, answerTotal: 4, answersCitingSocial: 3, ownerUnknown: 1, lookupPending: 1, total: 4, returned: 4, truncated: false })

    expect(body.posts.map((post) => post.url)).toEqual([OWN_VIDEO, THREAD, RIVAL_TIKTOK, OTHER_VIDEO])
    expect(body.posts[0]).toEqual({
      url: OWN_VIDEO,
      platform: 'youtube',
      platformLabel: 'YouTube',
      kind: 'video',
      title: 'Winter tent setup in 4 minutes',
      titleSource: 'lookup',
      community: null,
      account: { key: 'youtube.com/@northwindoutfitters', name: 'Northwind Outfitters' },
      owner: 'own',
      ownerCompetitor: null,
      ownerPattern: 'youtube.com/@northwindoutfitters',
      // Three answers cite it: as a watch page, a youtu.be link and a Short.
      answers: 3,
      answersMentioned: 1,
      answersMentionUnchecked: 1,
      providers: { gemini: 1, openai: 2 },
      queries: [{ query: 'best four season tent', answers: 2 }, { query: 'northwind tent review', answers: 1 }],
      sweeps: 2,
      firstSeenAt: at(10),
      firstRunId: older,
      lastSeenAt: at(1),
      lastRunId: latest,
      newInLatest: false,
      citedInLatest: true,
    })
    expect(body.posts[1]).toMatchObject({
      url: THREAD, platform: 'reddit', kind: 'thread', title: 'Best four season tent?', titleSource: 'answer-source',
      community: { key: 'reddit.com/r/campinggear', name: 'r/campinggear' }, account: null,
      owner: 'other', ownerCompetitor: null, ownerPattern: null, answers: 2, sweeps: 2,
    })
    expect(body.posts[2]).toMatchObject({
      url: RIVAL_TIKTOK, platform: 'tiktok', kind: 'video', title: null, titleSource: null,
      account: { key: 'tiktok.com/@summitgear', name: '@summitgear' },
      owner: 'competitor', ownerCompetitor: 'summitgear.example', ownerPattern: 'tiktok.com/@summitgear', answers: 1,
    })
    // No lookup stored its channel, and the link names none.
    expect(body.posts[3]).toMatchObject({ url: OTHER_VIDEO, kind: 'video', title: null, account: null, owner: 'unknown', answers: 1, newInLatest: true })

    // An answer counts once per entry, against answerTotal.
    expect(body.byPlatform).toEqual([
      { platform: 'youtube', label: 'YouTube', posts: 2, answers: 3 },
      { platform: 'reddit', label: 'Reddit', posts: 1, answers: 2 },
      { platform: 'tiktok', label: 'TikTok', posts: 1, answers: 1 },
    ])
    expect(body.byOwner).toEqual([
      { owner: 'own', competitor: null, posts: 1, answers: 3 },
      { owner: 'competitor', competitor: 'summitgear.example', posts: 1, answers: 1 },
      { owner: 'other', competitor: null, posts: 1, answers: 2 },
      { owner: 'unknown', competitor: null, posts: 1, answers: 1 },
    ])
    expect(body.groupTotal).toBe(3)
    expect(body.groups).toEqual([
      { type: 'account', key: 'youtube.com/@northwindoutfitters', name: 'Northwind Outfitters', platform: 'youtube', owner: 'own', ownerCompetitor: null, posts: 1, answers: 3 },
      { type: 'community', key: 'reddit.com/r/campinggear', name: 'r/campinggear', platform: 'reddit', owner: 'other', ownerCompetitor: null, posts: 1, answers: 2 },
      { type: 'account', key: 'tiktok.com/@summitgear', name: '@summitgear', platform: 'tiktok', owner: 'competitor', ownerCompetitor: 'summitgear.example', posts: 1, answers: 1 },
    ])
    // The one tracked competitor has a source owner in force, and no video is stored as unavailable.
    expect(body).toMatchObject({ lookupUnavailable: 0, competitorsWithoutSourceOwner: [], staleSourceOwners: 0 })
  })

  it('filters by owner, competitor and platform, and still says how many rows could not be placed', async () => {
    seedSweeps()
    owner('youtube.com/@northwindoutfitters', 'own')
    owner('tiktok.com/@summitgear', 'competitor', 'summitgear.example')
    videoRecord(OWN_VIDEO, 'Winter tent setup in 4 minutes', 'youtube.com/@northwindoutfitters', 'Northwind Outfitters')

    const own = await readBody('owner=own')
    expect(own.posts.map((post) => post.url)).toEqual([OWN_VIDEO])
    // The unplaced video is outside owner=own, yet it may be the project's own.
    expect(own).toMatchObject({ total: 1, answersCitingSocial: 3, ownerUnknown: 1, lookupPending: 1 })
    expect(own.byOwner).toEqual([{ owner: 'own', competitor: null, posts: 1, answers: 3 }])

    const rival = await readBody('competitor=SummitGear.example')
    expect(rival.filters).toMatchObject({ owners: ['competitor'], competitor: 'summitgear.example' })
    expect(rival.posts.map((post) => post.url)).toEqual([RIVAL_TIKTOK])
    expect(rival.posts[0]!.queries).toEqual([{ query: 'northwind tent review', answers: 1 }])

    const mixed = await readBody('owner=other,unknown&platform=youtube,reddit')
    expect(mixed.posts.map((post) => post.url)).toEqual([THREAD, OTHER_VIDEO])

    const reddit = await readBody('platform=reddit')
    expect(reddit).toMatchObject({ total: 1, ownerUnknown: 0, lookupPending: 0, answersCitingSocial: 2 })

    const gemini = await readBody('provider=gemini')
    expect(gemini.answerTotal).toBe(2)
    expect(gemini.posts.map((post) => [post.url, post.answers])).toEqual([[OWN_VIDEO, 1], [OTHER_VIDEO, 1]])
  })

  it('takes the most common answer-source title, and falls back to the words in a thread link', async () => {
    const sweep = run(1)
    const thread = 'https://www.reddit.com/r/CampingGear/comments/1abc2d/best_four_season_tent/'
    const linkOnly = 'https://www.reddit.com/r/CampingGear/comments/9zz9zz/tent_stakes_for_frozen_ground/'
    answer(sweep, 'best four season tent', 'openai', [thread], { sources: [{ uri: thread, title: 'Best four season tent? : r/CampingGear' }] })
    answer(sweep, 'northwind tent review', 'openai', [thread], { sources: [{ uri: thread, title: 'Best four season tent? - Reddit' }] })
    answer(sweep, 'best four season tent', 'perplexity', [thread], { sources: [{ uri: thread, title: 'Best 4 season tent' }] })
    // Gemini's source title is the bare host, so only the link says what the thread is.
    answer(sweep, 'northwind tent review', 'gemini', [linkOnly], { sources: [{ uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/EfGh', title: 'reddit.com' }] })

    const body = await readBody()
    expect(body.posts.map((post) => [post.url, post.title, post.titleSource])).toEqual([
      ['https://reddit.com/r/campinggear/comments/1abc2d', 'Best four season tent?', 'answer-source'],
      ['https://reddit.com/r/campinggear/comments/9zz9zz', 'tent stakes for frozen ground', 'link'],
    ])
  })

  it('pages with a cursor bound to the filters', async () => {
    seedSweeps()
    const first = await readBody('limit=1')
    expect(first).toMatchObject({ total: 4, returned: 1, truncated: true })
    expect(first.posts.map((post) => post.url)).toEqual([OWN_VIDEO])
    const second = await readBody(`limit=2&cursor=${first.nextCursor}`)
    expect(second.posts.map((post) => post.url)).toEqual([THREAD, RIVAL_TIKTOK])
    const last = await readBody(`limit=2&cursor=${second.nextCursor}`)
    expect(last).toMatchObject({ returned: 1, truncated: false, nextCursor: null })

    const otherFilters = await read(`platform=reddit&cursor=${first.nextCursor}`)
    expect(otherFilters.statusCode).toBe(400)
  })

  it('reads one query by its text, and counts only that query\'s answers', async () => {
    const { latest } = seedSweeps()
    // A query removed from tracking: its stored answers still carry its text.
    answer(latest, 'four season tent under 500', 'openai', ['https://www.reddit.com/r/CampingGear/comments/9zz9zz/tent_under_500/'])
    db.insert(queries).values({ id: crypto.randomUUID(), projectId, query: 'winter tent footprint', createdAt: at(30) }).run()

    // Case and outer spaces do not matter, and the tracked spelling comes back.
    const one = await readBody(`query=${encodeURIComponent('  Northwind Tent Review ')}`)
    expect(one.filters.query).toBe('northwind tent review')
    // Its two answers: one cites three social posts, the other only a brand page.
    expect(one).toMatchObject({ runCount: 2, answerTotal: 2, answersCitingSocial: 1, total: 3 })
    expect(one.posts.map((post) => [post.url, post.answers, post.queries])).toEqual([
      [THREAD, 1, [{ query: 'northwind tent review', answers: 1 }]],
      [RIVAL_TIKTOK, 1, [{ query: 'northwind tent review', answers: 1 }]],
      [OWN_VIDEO, 1, [{ query: 'northwind tent review', answers: 1 }]],
    ])
    // The other filters still apply.
    expect(await readBody('query=northwind%20tent%20review&provider=gemini')).toMatchObject({ answerTotal: 1, answersCitingSocial: 0, total: 0 })

    const removed = await readBody(`query=${encodeURIComponent('Four Season Tent Under 500')}`)
    expect(removed).toMatchObject({ filters: { query: 'four season tent under 500' }, answerTotal: 1, answersCitingSocial: 1, total: 1 })

    // Tracked, with no answer yet: zeros that name the query, never a refusal.
    expect(await readBody('query=winter%20tent%20footprint')).toMatchObject({
      filters: { query: 'winter tent footprint' }, runCount: 2, answerTotal: 0, answersCitingSocial: 0, total: 0, posts: [],
    })

    // A text that is no query here is refused, so a misspelling never reads as "its answers cite nothing".
    const unknown = await read('query=best%204%20season%20tent')
    expect(unknown.statusCode).toBe(400)
    expect((unknown.json() as { error: { message: string } }).error.message).toContain('matches no query this project tracks')
  })

  it('binds a cursor to the query, and still pages with a cursor issued before the query filter existed', async () => {
    seedSweeps()
    const first = await readBody('query=northwind%20tent%20review&limit=1')
    expect(first).toMatchObject({ total: 3, returned: 1, truncated: true })
    // Another spelling of the same query is the same read.
    const second = await readBody(`query=${encodeURIComponent('Northwind Tent Review')}&limit=1&cursor=${first.nextCursor}`)
    expect(second.posts.map((post) => post.url)).toEqual([RIVAL_TIKTOK])
    // Another query, or none, is another read.
    expect((await read(`query=best%20four%20season%20tent&cursor=${first.nextCursor}`)).statusCode).toBe(400)
    expect((await read(`cursor=${first.nextCursor}`)).statusCode).toBe(400)

    // The cursor version 7.141.0 issued for the second row of the unfiltered read.
    const released = 'eyJ2IjoxLCJvZmZzZXQiOjEsImNoZWNrIjoiZmVmMzg1NDZlZjlhYzczYiJ9'
    expect((await readBody(`limit=1&cursor=${released}`)).posts.map((post) => post.url)).toEqual([THREAD])
  })

  it('returns an empty read for a project with no sweep', async () => {
    const body = await readBody()
    expect(body).toMatchObject({ latestRun: null, runCount: 0, answerTotal: 0, answersCitingSocial: 0, total: 0, posts: [], byPlatform: [], byOwner: [], groups: [] })
  })

  it.each([
    'platform=myspace',
    'owner=ours',
    'owner=own&competitor=summitgear.example',
    'window=1y',
    'limit=0',
    'channel=x',
  ])('refuses %s', async (query) => {
    expect((await read(query)).statusCode).toBe(400)
  })

  describe('lookup', () => {
    const ok = (id: string, title: string, channel: string, handle: string) => () => Response.json(oembedRecord(id, title, channel, handle))

    it('stores each video\'s title and channel, backs off on a rate limit, and never retries a video YouTube has no record of', async () => {
      const sweep = run(1)
      answer(sweep, 'best four season tent', 'openai', ['https://www.youtube.com/watch?v=AAAAAAAAAAA', 'https://www.youtube.com/watch?v=BBBBBBBBBBB'])
      answer(sweep, 'northwind tent review', 'openai', ['https://youtu.be/AAAAAAAAAAA', 'https://www.youtube.com/watch?v=CCCCCCCCCCC', 'https://www.youtube.com/watch?v=DDDDDDDDDDD'])
      // A channel page and a thread are never looked up.
      answer(sweep, 'northwind tent review', 'gemini', ['https://www.youtube.com/@NorthwindOutfitters', 'https://www.reddit.com/r/CampingGear/comments/1abc2d/x/'])
      owner('youtube.com/@northwindoutfitters', 'own')
      youtube = {
        AAAAAAAAAAA: [ok('AAAAAAAAAAA', 'Winter tent setup in 4 minutes', 'Northwind Outfitters', 'NorthwindOutfitters')],
        // Removed or private: YouTube answers 404 with a plain body.
        BBBBBBBBBBB: [() => new Response('Not Found', { status: 404 })],
        CCCCCCCCCCC: [() => new Response('Internal Server Error', { status: 500 })],
        // YouTube returns this channel's name with a space after it.
        DDDDDDDDDDD: [() => new Response('Too Many Requests', { status: 429, headers: { 'retry-after': '1' } }), ok('DDDDDDDDDDD', 'Tent stakes compared', 'Trail Jane ', 'trailjane')],
      }

      expect(await lookup()).toEqual({ pending: 4, storedUnavailable: 0, attempted: 4, retried: 0, found: 2, unavailable: 1, failed: 1, remaining: 1 })
      const callsFor = (id: string) => youtubeCalls.filter((call) => call === id).length
      // Most cited first; one call each for a hit and a 404, two retries for the server error, one for the rate limit.
      expect(youtubeCalls[0]).toBe('AAAAAAAAAAA')
      expect({ a: callsFor('AAAAAAAAAAA'), b: callsFor('BBBBBBBBBBB'), c: callsFor('CCCCCCCCCCC'), d: callsFor('DDDDDDDDDDD') }).toEqual({ a: 1, b: 1, c: 3, d: 2 })

      const stored = db.select().from(citedSourceDetails).where(eq(citedSourceDetails.projectId, projectId)).all()
      expect(stored.map((row) => [row.url, row.status, row.title, row.accountKey, row.accountName, row.httpStatus]).sort()).toEqual([
        [OWN_VIDEO, 'found', 'Winter tent setup in 4 minutes', 'youtube.com/@northwindoutfitters', 'Northwind Outfitters', null],
        [OTHER_VIDEO, 'unavailable', null, null, null, 404],
        ['https://youtube.com/watch?v=DDDDDDDDDDD', 'found', 'Tent stakes compared', 'youtube.com/@trailjane', 'Trail Jane', null],
      ])

      const body = await readBody('platform=youtube')
      expect(body.posts.map((post) => [post.url, post.owner, post.title])).toEqual([
        [OWN_VIDEO, 'own', 'Winter tent setup in 4 minutes'],
        // The channel page itself, cited once: the link names the account, so no lookup is needed.
        ['https://youtube.com/@NorthwindOutfitters', 'own', null],
        [OTHER_VIDEO, 'unknown', null],
        ['https://youtube.com/watch?v=CCCCCCCCCCC', 'unknown', null],
        ['https://youtube.com/watch?v=DDDDDDDDDDD', 'other', 'Tent stakes compared'],
      ])
      // Two rows are unplaced: one whose request failed, still worth a lookup, and one YouTube has no record of.
      expect(body).toMatchObject({ ownerUnknown: 2, lookupPending: 1, lookupUnavailable: 1 })

      youtubeCalls = []
      youtube.CCCCCCCCCCC = [ok('CCCCCCCCCCC', 'Four-season tent teardown', 'Summit Gear', 'summitgear')]
      expect(await lookup()).toEqual({ pending: 1, storedUnavailable: 1, attempted: 1, retried: 0, found: 1, unavailable: 0, failed: 0, remaining: 0 })
      expect(youtubeCalls).toEqual(['CCCCCCCCCCC'])
      expect(await lookup()).toEqual({ pending: 0, storedUnavailable: 1, attempted: 0, retried: 0, found: 0, unavailable: 0, failed: 0, remaining: 0 })
    })

    it('stores a refusal that is about the video, and stores nothing when YouTube refuses the request itself', async () => {
      answer(run(1), 'best four season tent', 'openai', ['AAAAAAAAAAA', 'BBBBBBBBBBB', 'CCCCCCCCCCC'].map((id) => `https://www.youtube.com/watch?v=${id}`))
      youtube = {
        // Embedding turned off: 403 with the status text as the whole body.
        AAAAAAAAAAA: [() => new Response('Forbidden', { status: 403, headers: { 'content-type': 'application/json; charset=UTF-8' } })],
        // The request itself refused, then the video's record on the next call.
        BBBBBBBBBBB: [() => new Response(REQUEST_REFUSED, { status: 403 }), ok('BBBBBBBBBBB', 'Tent stakes compared', 'Trail Jane', 'trailjane')],
        // An id YouTube does not read as a video: 400 with a plain body.
        CCCCCCCCCCC: [() => new Response('Bad Request', { status: 400 })],
      }

      expect(await lookup()).toEqual({ pending: 3, storedUnavailable: 0, attempted: 3, retried: 0, found: 0, unavailable: 2, failed: 1, remaining: 1 })
      // A refused request is not sent again within the call.
      expect(youtubeCalls.filter((call) => call === 'BBBBBBBBBBB')).toHaveLength(1)
      expect(db.select().from(citedSourceDetails).all().map((row) => [row.url, row.status, row.httpStatus]).sort()).toEqual([
        [OWN_VIDEO, 'unavailable', 403],
        ['https://youtube.com/watch?v=CCCCCCCCCCC', 'unavailable', 400],
      ])

      // The video YouTube said nothing about is asked again; the two stored ones are not.
      youtubeCalls = []
      expect(await lookup()).toEqual({ pending: 1, storedUnavailable: 2, attempted: 1, retried: 0, found: 1, unavailable: 0, failed: 0, remaining: 0 })
      expect(youtubeCalls).toEqual(['BBBBBBBBBBB'])
    })

    it('asks again about a video stored as unavailable only with retryUnavailable: after the never-asked ones, least recently asked first', async () => {
      const sweep = run(1)
      answer(sweep, 'best four season tent', 'openai', ['AAAAAAAAAAA', 'BBBBBBBBBBB', 'CCCCCCCCCCC'].map((id) => `https://www.youtube.com/watch?v=${id}`))
      answer(sweep, 'northwind tent review', 'openai', ['https://youtu.be/AAAAAAAAAAA'])
      // The most cited video was asked two days ago, the other one four days ago.
      unavailableRecord(OWN_VIDEO, 403, 2)
      unavailableRecord(OTHER_VIDEO, 404, 4)
      youtube = {
        AAAAAAAAAAA: [ok('AAAAAAAAAAA', 'Winter tent setup in 4 minutes', 'Northwind Outfitters', 'NorthwindOutfitters')],
        CCCCCCCCCCC: [ok('CCCCCCCCCCC', 'Four-season tent teardown', 'Summit Gear', 'summitgear')],
      }

      // Room for two: the video with no record, then the one asked longest ago, which is still unavailable.
      expect(await lookup({ retryUnavailable: true, limit: 2 })).toEqual({ pending: 1, storedUnavailable: 2, attempted: 2, retried: 1, found: 1, unavailable: 1, failed: 0, remaining: 0 })
      expect([...youtubeCalls].sort()).toEqual(['BBBBBBBBBBB', 'CCCCCCCCCCC'])

      // Asked a moment ago, that one now waits behind the video asked two days ago.
      youtubeCalls = []
      expect(await lookup({ retryUnavailable: true, limit: 1 })).toEqual({ pending: 0, storedUnavailable: 2, attempted: 1, retried: 1, found: 1, unavailable: 0, failed: 0, remaining: 0 })
      expect(youtubeCalls).toEqual(['AAAAAAAAAAA'])

      expect(db.select().from(citedSourceDetails).all().map((row) => [row.url, row.status, row.title, row.httpStatus]).sort()).toEqual([
        [OWN_VIDEO, 'found', 'Winter tent setup in 4 minutes', null],
        [OTHER_VIDEO, 'unavailable', null, 404],
        ['https://youtube.com/watch?v=CCCCCCCCCCC', 'found', 'Four-season tent teardown', null],
      ])
      expect(await readBody()).toMatchObject({ lookupPending: 0, lookupUnavailable: 1 })
    })

    it('asks about at most `limit` videos, most cited first, and leaves probes out', async () => {
      const sweep = run(2)
      const probe = run(1, { trigger: 'probe' })
      answer(sweep, 'best four season tent', 'openai', ['https://www.youtube.com/watch?v=BBBBBBBBBBB'])
      answer(sweep, 'best four season tent', 'gemini', ['https://www.youtube.com/watch?v=AAAAAAAAAAA', 'https://www.youtube.com/watch?v=BBBBBBBBBBB'])
      answer(probe, 'best four season tent', 'openai', ['https://www.youtube.com/watch?v=PPPPPPPPPPP'])
      youtube = { BBBBBBBBBBB: [ok('BBBBBBBBBBB', 'Tent stakes compared', 'Trail Jane', 'trailjane')] }

      expect(await lookup({ limit: 1 })).toEqual({ pending: 2, storedUnavailable: 0, attempted: 1, retried: 0, found: 1, unavailable: 0, failed: 0, remaining: 1 })
      expect(youtubeCalls).toEqual(['BBBBBBBBBBB'])
    })

    it('stops asking once every request in a group fails, and never waits out a long Retry-After', async () => {
      const ids = ['AAAAAAAAAAA', 'BBBBBBBBBBB', 'CCCCCCCCCCC', 'DDDDDDDDDDD', 'EEEEEEEEEEE', 'FFFFFFFFFFF']
      answer(run(1), 'best four season tent', 'openai', ids.map((id) => `https://www.youtube.com/watch?v=${id}`))
      for (const id of ids) youtube[id] = [() => new Response('Too Many Requests', { status: 429, headers: { 'retry-after': '3600' } })]

      expect(await lookup()).toEqual({ pending: 6, storedUnavailable: 0, attempted: 4, retried: 0, found: 0, unavailable: 0, failed: 4, remaining: 6 })
      // One request each for the first group, no retry, and none for the rest.
      expect([...youtubeCalls].sort()).toEqual(ids.slice(0, 4))
      expect(db.select().from(citedSourceDetails).all()).toEqual([])
    })

    it('starts no new lookup once the call has run for a minute, and picks up the rest next time', async () => {
      const ids = ['AAAAAAAAAAA', 'BBBBBBBBBBB', 'CCCCCCCCCCC', 'DDDDDDDDDDD', 'EEEEEEEEEEE']
      answer(run(1), 'best four season tent', 'openai', ids.map((id) => `https://www.youtube.com/watch?v=${id}`))
      for (const id of ids) youtube[id] = [ok(id, 'Tent stakes compared', 'Trail Jane', 'trailjane')]
      youtubeLatencyMs = 61_000

      expect(await lookup()).toEqual({ pending: 5, storedUnavailable: 0, attempted: 4, retried: 0, found: 4, unavailable: 0, failed: 0, remaining: 1 })
      expect(await lookup()).toEqual({ pending: 1, storedUnavailable: 0, attempted: 1, retried: 0, found: 1, unavailable: 0, failed: 0, remaining: 0 })
    })

    it('refuses an invalid body', async () => {
      for (const payload of [{ limit: 0 }, { limit: 201 }, { window: '7d' }, { retryUnavailable: 'yes' }]) {
        const response = await app.inject({ method: 'POST', url: '/api/v1/projects/northwind/citations/social/lookup', payload })
        expect(response.statusCode).toBe(400)
      }
      expect(youtubeCalls).toEqual([])
    })
  })

  describe('source owners', () => {
    const set = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/v1/projects/northwind/source-owners', payload })
    const list = async () => sourceOwnersResponseSchema.parse((await app.inject({ method: 'GET', url: '/api/v1/projects/northwind/source-owners' })).json())
    const remove = (pattern: string) => app.inject({ method: 'DELETE', url: `/api/v1/projects/northwind/source-owners?pattern=${encodeURIComponent(pattern)}` })

    it('sets, replaces, lists and removes owners, writing each pattern one way', async () => {
      const own = await set({ pattern: 'https://www.youtube.com/@NorthwindOutfitters/?si=abc', owner: 'own' })
      expect(own.statusCode).toBe(200)
      expect(sourceOwnerDtoSchema.parse(own.json())).toMatchObject({ pattern: 'youtube.com/@northwindoutfitters', owner: 'own', competitorDomain: null })

      const rival = await set({ pattern: 'twitter.com/SummitGear', owner: 'competitor', competitor: 'www.SummitGear.example' })
      expect(sourceOwnerDtoSchema.parse(rival.json())).toMatchObject({ pattern: 'x.com/summitgear', owner: 'competitor', competitorDomain: 'summitgear.example' })

      // The same pattern again replaces its owner and keeps its id.
      const replaced = await set({ pattern: 'x.com/summitgear', owner: 'own' })
      expect(sourceOwnerDtoSchema.parse(replaced.json())).toMatchObject({ id: rival.json().id, owner: 'own', competitorDomain: null })

      expect((await list()).owners.map((entry) => [entry.pattern, entry.owner])).toEqual([
        ['x.com/summitgear', 'own'],
        ['youtube.com/@northwindoutfitters', 'own'],
      ])
      expect(db.select().from(auditLog).all().map((row) => row.action)).toEqual(['source-owners.set', 'source-owners.set', 'source-owners.set'])

      // A repeat that changes nothing writes no audit entry.
      await set({ pattern: 'x.com/summitgear', owner: 'own' })
      expect(db.select().from(auditLog).all()).toHaveLength(3)

      expect((await remove('https://x.com/SummitGear')).statusCode).toBe(204)
      expect((await remove('x.com/summitgear')).statusCode).toBe(404)
      expect((await list())).toMatchObject({ total: 1, owners: [{ pattern: 'youtube.com/@northwindoutfitters' }] })
      expect(db.select().from(auditLog).all().at(-1)).toMatchObject({ action: 'source-owners.removed', projectId })
    })

    it('changes who owns a cited row on the next read', async () => {
      seedSweeps()
      expect((await readBody('platform=reddit')).posts[0]).toMatchObject({ owner: 'other', ownerPattern: null })
      await set({ pattern: 'reddit.com/r/CampingGear', owner: 'own' })
      expect((await readBody('platform=reddit')).posts[0]).toMatchObject({ owner: 'own', ownerPattern: 'reddit.com/r/campinggear' })
      // One thread link beats the subreddit that holds it.
      await set({ pattern: 'https://old.reddit.com/r/CampingGear/comments/1ABC2D/best_four_season_tent/', owner: 'competitor', competitor: 'summitgear.example' })
      expect((await readBody('platform=reddit')).posts[0]).toMatchObject({ owner: 'competitor', ownerCompetitor: 'summitgear.example', ownerPattern: 'reddit.com/r/campinggear/comments/1abc2d' })
    })

    it('keeps a competitor\'s source owner on record once the competitor is removed, says it is stale, and lets it decide nothing', async () => {
      seedSweeps()
      db.insert(competitors).values({ id: crypto.randomUUID(), projectId, domain: 'ridgeline.example', createdAt: at(30) }).run()
      await set({ pattern: 'tiktok.com/@summitgear', owner: 'competitor', competitor: 'summitgear.example' })

      const tracked = await readBody('platform=tiktok')
      expect(tracked.posts[0]).toMatchObject({ owner: 'competitor', ownerCompetitor: 'summitgear.example', ownerPattern: 'tiktok.com/@summitgear' })
      // Ridgeline is tracked with no channel, community or profile on record.
      expect(tracked).toMatchObject({ competitorsWithoutSourceOwner: ['ridgeline.example'], staleSourceOwners: 0 })

      const summit = db.select().from(competitors).all().find((row) => row.domain === 'summitgear.example')!
      expect((await app.inject({ method: 'DELETE', url: `/api/v1/projects/northwind/competitors/${summit.id}` })).statusCode).toBe(204)

      const removed = await readBody('platform=tiktok')
      // The link still names its account, so the row reads other.
      expect(removed.posts[0]).toMatchObject({ owner: 'other', ownerCompetitor: null, ownerPattern: null })
      expect(removed.byOwner).toEqual([{ owner: 'other', competitor: null, posts: 1, answers: 1 }])
      expect(removed.groups).toEqual([
        { type: 'account', key: 'tiktok.com/@summitgear', name: '@summitgear', platform: 'tiktok', owner: 'other', ownerCompetitor: null, posts: 1, answers: 1 },
      ])
      expect(removed).toMatchObject({ competitorsWithoutSourceOwner: ['ridgeline.example'], staleSourceOwners: 1 })
      expect((await readBody('owner=competitor')).total).toBe(0)
      expect((await list()).owners).toMatchObject([{ pattern: 'tiktok.com/@summitgear', owner: 'competitor', competitorDomain: 'summitgear.example', stale: true }])

      // Tracked again, the same source owner decides again.
      db.insert(competitors).values({ id: crypto.randomUUID(), projectId, domain: 'summitgear.example', createdAt: at(0) }).run()
      const back = await readBody('platform=tiktok')
      expect(back.posts[0]).toMatchObject({ owner: 'competitor', ownerCompetitor: 'summitgear.example' })
      expect(back).toMatchObject({ competitorsWithoutSourceOwner: ['ridgeline.example'], staleSourceOwners: 0 })
      expect((await list()).owners).toMatchObject([{ pattern: 'tiktok.com/@summitgear', stale: false }])
    })

    it('keeps a one-video owner that version 7.141.0 stored in lowercase working, and reaches it by the video\'s real spelling', async () => {
      answer(run(1), 'best four season tent', 'openai', ['https://www.youtube.com/watch?v=mxqBK5TdsmA', 'https://www.youtube.com/watch?v=AbCdEfGhIjK'])
      owner('youtube.com/watch?v=mxqbk5tdsma', 'own')
      owner('youtube.com/watch?v=abcdefghijk', 'own')
      expect((await readBody()).posts.map((post) => [post.url, post.owner])).toEqual([
        ['https://youtube.com/watch?v=AbCdEfGhIjK', 'own'],
        ['https://youtube.com/watch?v=mxqBK5TdsmA', 'own'],
      ])

      // Setting the video again reaches its row and writes the id the way YouTube does.
      const reset = await set({ pattern: 'https://youtu.be/mxqBK5TdsmA', owner: 'competitor', competitor: 'summitgear.example' })
      expect(sourceOwnerDtoSchema.parse(reset.json())).toMatchObject({ pattern: 'youtube.com/watch?v=mxqBK5TdsmA', owner: 'competitor', competitorDomain: 'summitgear.example' })
      // Removing by the real spelling reaches a row still stored in lowercase.
      expect((await remove('https://www.youtube.com/watch?v=AbCdEfGhIjK')).statusCode).toBe(204)
      expect((await list()).owners.map((entry) => [entry.pattern, entry.owner])).toEqual([['youtube.com/watch?v=mxqBK5TdsmA', 'competitor']])
      expect((await readBody()).posts.map((post) => [post.url, post.owner, post.ownerPattern])).toEqual([
        ['https://youtube.com/watch?v=AbCdEfGhIjK', 'unknown', null],
        ['https://youtube.com/watch?v=mxqBK5TdsmA', 'competitor', 'youtube.com/watch?v=mxqBK5TdsmA'],
      ])
    })

    it.each([
      [{ pattern: 'youtube.com', owner: 'own' }, 'whole platform'],
      [{ pattern: 'not a host', owner: 'own' }, 'on a social platform'],
      // A site's own domain already belongs to the project or a competitor.
      [{ pattern: 'summitgear.example/blog', owner: 'competitor', competitor: 'summitgear.example' }, 'on a social platform'],
      [{ pattern: 'youtube.com/@ridgeline', owner: 'competitor' }, '"competitor" is required'],
      [{ pattern: 'youtube.com/@ridgeline', owner: 'competitor', competitor: 'ridgeline.example' }, 'not a competitor this project tracks'],
      [{ pattern: 'youtube.com/@northwindoutfitters', owner: 'own', competitor: 'summitgear.example' }, 'only applies with owner competitor'],
      [{ pattern: 'youtube.com/@northwindoutfitters', owner: 'partner' }, ''],
      [{ pattern: 'youtube.com/@northwindoutfitters', owner: 'own', note: 'x' }, ''],
    ])('refuses %j', async (payload, message) => {
      const response = await set(payload)
      expect(response.statusCode).toBe(400)
      expect((response.json() as { error: { message: string } }).error.message).toContain(message)
      expect((await list()).total).toBe(0)
    })

    it('refuses a removal with no pattern', async () => {
      expect((await app.inject({ method: 'DELETE', url: '/api/v1/projects/northwind/source-owners' })).statusCode).toBe(400)
    })
  })
})
