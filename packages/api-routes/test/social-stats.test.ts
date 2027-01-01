import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { expect, it, onTestFinished, test } from 'vitest'
import { AppError, RunStatuses, type SocialStatsPostsResponse, type SocialStatsStatusResponse, type SocialStatsSyncResponse } from '@canonry/canonry-contracts'
import { auditLog, projects, runs, socialPostReadings, socialPosts } from '@canonry/canonry-db'
import { createTestDatabase } from '../../db/test/fixture.js'
import { socialStatsRoutes, socialStatsSince, type SocialStatsCredentialStore, type SocialStatsRoutesOptions, type SocialStatsStoredConnection } from '../src/social-stats.js'
import { measurementPlanV2Fixture, publishPlanV2 } from './measurement-plan-v2-fixture.js'

const DAY_1 = '2026-12-10T09:00:00.000Z'
const PAGE = '111'
const KEY = 'synthetic-page-key'

interface FakePost { id: string; day: string; views?: number }

/** Meta's Page API for two Pages, by access token. `during` runs while a post list is on its way. */
function fakeGraph() {
  const pages: Record<string, { id: string; name: string; posts: FakePost[]; refuse?: number }> = {
    [KEY]: { id: PAGE, name: 'Harbor Page', posts: [] },
    'second-key': { id: '222', name: 'Bay Page', posts: [] },
  }
  const state: { since: string[]; during: () => void; hold?: () => Promise<void> } = { since: [], during: () => {} }
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input)
    const page = pages[new Headers(init?.headers).get('authorization')!.replace('Bearer ', '')]!
    if (page.refuse) return Response.json({ error: { message: 'refused', code: page.refuse } }, { status: 400 })
    if (url.pathname.endsWith('/me')) return Response.json({ id: page.id, name: page.name })
    state.since.push(new Date(Number(url.searchParams.get('since')) * 1000).toISOString())
    state.during()
    const { posts } = page
    await state.hold?.()
    return Response.json({ data: posts.map(post => ({
      id: post.id,
      message: `Text of ${post.id}`,
      created_time: `${post.day}T15:00:00+0000`,
      permalink_url: `https://www.facebook.com/${post.id}`,
      is_published: true,
      insights: { data: post.views === undefined ? [] : [{ name: 'post_media_view', values: [{ value: post.views }] }] },
    })) })
  }
  return { pages, state, fetchImpl }
}

async function setup(options: Pick<SocialStatsRoutesOptions, 'claimScheduledSync' | 'canContinueScheduledSync'> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'social-stats-routes-'))
  onTestFinished(() => fs.rmSync(dir, { recursive: true, force: true }))
  const db = createTestDatabase(path.join(dir, 'test.db'))
  db.insert(projects).values({
    id: 'project-1', name: 'site', displayName: 'Site', canonicalDomain: 'example.com', country: 'US', language: 'en', createdAt: DAY_1, updatedAt: DAY_1,
  }).run()
  let entries: SocialStatsStoredConnection[] = []
  const without = (projectId: string, platform: string, accountId: string) =>
    entries.filter(entry => entry.projectId !== projectId || entry.platform !== platform || entry.accountId !== accountId)
  const store: SocialStatsCredentialStore = {
    list: projectId => structuredClone(entries.filter(entry => entry.projectId === projectId)),
    hasConnection: projectId => entries.some(entry => entry.projectId === projectId),
    upsert: (entry) => { entries = [...without(entry.projectId, entry.platform, entry.accountId), structuredClone(entry)] },
    delete: (...account) => {
      const before = entries.length
      entries = without(...account)
      return entries.length < before
    },
  }
  const graph = fakeGraph()
  const clock = { now: DAY_1 }
  const app = Fastify()
  app.decorate('db', db)
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) return reply.status(error.statusCode).send(error.toJSON())
    throw error
  })
  await app.register(socialStatsRoutes, {
    socialStatsCredentialStore: store,
    socialStatsTransport: { fetchImpl: graph.fetchImpl, sleep: async () => undefined },
    now: () => new Date(clock.now),
    ...options,
  })
  onTestFinished(() => app.close())
  const base = '/projects/site/social-stats'
  return {
    db, store, graph, clock,
    connect: (credentials: Record<string, string> = { accessToken: KEY }, accountId = PAGE, extra: object = {}) =>
      app.inject({ method: 'POST', url: `${base}/connect`, payload: { platform: 'facebook', accountId, credentials, ...extra } }),
    disconnect: () => app.inject({ method: 'DELETE', url: `${base}/connections/facebook/${PAGE}` }),
    sync: (body: object = {}) => app.inject({ method: 'POST', url: `${base}/sync`, payload: body }),
    status: async () => (await app.inject({ method: 'GET', url: `${base}/status` })).json<SocialStatsStatusResponse>(),
    posts: (query = '') => app.inject({ method: 'GET', url: `${base}/posts${query}` }),
  }
}

test('checks and stores a key outside the database, and refuses a wrong one without repeating it', async () => {
  const { db, store, connect } = await setup()
  for (const [credentials, accountId, details] of [
    [{ acessToken: KEY }, PAGE, { missing: ['accessToken'], unknown: ['acessToken'] }],
    [{ accessToken: KEY }, '222', { reason: 'social-stats-reconnect' }],
  ] as const) {
    const refused = await connect({ ...credentials }, accountId)
    expect(refused.statusCode).toBe(400)
    expect(refused.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', details } })
    expect(refused.body).not.toContain(KEY)
  }
  expect(store.list('project-1')).toEqual([])

  const unknown = await connect({ accessToken: KEY }, PAGE, { platform: 'fb' })
  expect(unknown.json().error.message).toContain('platform: Invalid option')
  expect(unknown.body).not.toContain(KEY)

  const connected = await connect()
  expect(connected.json()).toEqual({ connection: {
    platform: 'facebook', accountId: PAGE, accountName: 'Harbor Page', targetKey: null, connectedAt: DAY_1, updatedAt: DAY_1, lastSync: null, lastReadAt: null, posts: 0,
  } })
  expect(store.list('project-1')).toMatchObject([{ credentials: { accessToken: KEY } }])
  const audit = db.select().from(auditLog).all()
  expect(audit.map(entry => [entry.action, entry.entityId])).toEqual([['social-stats.connected', `facebook:${PAGE}`]])
  expect(JSON.stringify(audit)).not.toContain(KEY)
})

test('keeps one reading per post and day across syncs, a disconnect and a new key', async () => {
  const { graph, clock, connect, disconnect, sync, status, posts } = await setup()
  expect((await posts()).json()).toMatchObject({ error: { code: 'INTEGRATION_NOT_CONNECTED' } })
  await connect()
  const page = graph.pages[KEY]!
  page.posts = [{ id: 'a', day: '2026-12-09', views: 10 }]
  expect((await sync()).json<SocialStatsSyncResponse>().syncs).toMatchObject([{ posts: 1, newPosts: 1, readAt: DAY_1 }])
  // Later the same day: the day's reading is replaced.
  clock.now = '2026-12-10T21:00:00.000Z'
  page.posts = [{ id: 'a', day: '2026-12-09', views: 14 }]
  expect((await sync()).json<SocialStatsSyncResponse>().syncs).toMatchObject([{ posts: 1, newPosts: 0 }])
  // Later still, Meta leaves the number out: the day keeps the one it gave.
  page.posts = [{ id: 'a', day: '2026-12-09' }]
  await sync()
  // The next day Meta gives no number for the old post, which is not a zero.
  clock.now = '2026-12-11T09:00:00.000Z'
  page.posts = [{ id: 'b', day: '2026-12-11', views: 0 }, { id: 'a', day: '2026-12-09' }]
  expect((await sync({ days: 30 })).json<SocialStatsSyncResponse>().syncs).toMatchObject([{ posts: 2, newPosts: 1 }])
  expect(graph.state.since).toEqual(['2025-12-10T09:00:00.000Z', '2026-09-11T21:00:00.000Z', '2026-09-11T21:00:00.000Z', '2026-11-11T09:00:00.000Z'])

  const body = (await posts('?history=true')).json<SocialStatsPostsResponse>()
  expect(body.total).toBe(2)
  expect(body.posts.map(post => [post.postId, post.text, post.latest.metrics.views, post.readings?.map(reading => [reading.date, reading.metrics.views])])).toEqual([
    ['b', 'Text of b', 0, [['2026-12-11', 0]]],
    ['a', 'Text of a', null, [['2026-12-10', 14], ['2026-12-11', null]]],
  ])
  const oneDay = (await posts('?startDate=2026-12-09&endDate=2026-12-09')).json<SocialStatsPostsResponse>()
  expect(oneDay.posts.map(post => post.postId)).toEqual(['a'])
  expect(oneDay.posts[0]).not.toHaveProperty('readings')
  expect((await posts('?limit=1')).json<SocialStatsPostsResponse>()).toMatchObject({ total: 2, posts: [{ postId: 'b' }] })
  expect((await status()).connections).toMatchObject([{ posts: 2, lastReadAt: clock.now, lastSync: { status: 'completed' } }])

  expect((await disconnect()).json()).toMatchObject({ disconnected: true })
  expect((await disconnect()).json()).toMatchObject({ disconnected: false })
  expect((await sync()).json()).toMatchObject({ error: { code: 'INTEGRATION_NOT_CONNECTED' } })
  expect((await posts()).json()).toMatchObject({ total: 2 })
  expect((await connect()).json()).toMatchObject({ connection: { posts: 2 } })
})

test.each([
  ['cancelled', RunStatuses.cancelled],
  ['disconnected', RunStatuses.cancelled],
  ['reconnected', RunStatuses.cancelled],
] as const)('stores nothing when the sync is %s while the platform answers', async (change, stored) => {
  const { db, store, graph, connect, sync } = await setup()
  await connect()
  graph.pages[KEY]!.posts = [{ id: 'a', day: '2026-12-09', views: 10 }]
  graph.state.during = () => {
    if (change === 'cancelled') {
      db.update(runs).set({ status: RunStatuses.cancelled }).run()
      return
    }
    const [account] = store.list('project-1')
    store.delete('project-1', 'facebook', PAGE)
    if (change === 'reconnected') store.upsert({ ...account!, connectedAt: '2026-12-10T09:00:01.000Z' })
  }
  const reason = change === 'cancelled' ? 'cancelled' : 'disconnected'
  expect((await sync()).json()).toMatchObject({ error: { code: 'RUN_CANCELLED', details: { reason } } })
  expect(db.select().from(socialPosts).all()).toEqual([])
  expect(db.select().from(socialPostReadings).all()).toEqual([])
  expect(db.select({ status: runs.status }).from(runs).all()).toEqual([{ status: stored }])
})

it('syncs the other accounts when one key is refused, and reads posts by Property', async () => {
  const { db, graph, connect, sync, posts } = await setup()
  const plan = measurementPlanV2Fixture()
  publishPlanV2(db, 'project-1', plan, DAY_1)
  const targetKey = plan.targets[0]!.stableKey
  expect((await connect(undefined, PAGE, { targetKey: 'missing' })).json()).toMatchObject({ error: { details: { reason: 'unknown-target' } } })
  await connect()
  await connect({ accessToken: 'second-key' }, '222', { targetKey })
  graph.pages[KEY]!.refuse = 190
  graph.pages['second-key']!.posts = [{ id: 'z', day: '2026-12-09', views: 3 }]
  const failed = (await sync()).json<{ error: { details: { runId: string } } }>()
  expect(failed).toMatchObject({ error: { code: 'VALIDATION_ERROR', details: { reason: 'social-stats-reconnect', completed: ['facebook:222'] } } })
  const [run] = db.select().from(runs).where(eq(runs.id, failed.error.details.runId)).all()
  expect(run).toMatchObject({ status: 'failed', sourceId: `facebook:${PAGE}`, error: expect.stringContaining('Connect the account again') })

  delete graph.pages[KEY]!.refuse
  graph.pages[KEY]!.posts = [{ id: 'a', day: '2026-12-09', views: 10 }]
  await sync({ accountId: PAGE })
  expect((await posts()).json()).toMatchObject({ total: 2 })
  expect((await posts(`?targetKey=${targetKey}`)).json()).toMatchObject({ total: 1, posts: [{ postId: 'z', accountId: '222' }] })
})

test('a sync reads back to the newest stored post when nothing synced for a while', () => {
  const now = new Date('2026-12-31T00:00:00.000Z')
  expect(socialStatsSince(now, undefined, '2026-06-01T00:00:00.000Z')).toBe('2026-06-01T00:00:00.000Z')
  expect(socialStatsSince(now, undefined, '2020-01-01T00:00:00.000Z')).toBe('2024-12-31T00:00:00.000Z')
})

test('a slow sync does not put its older numbers over a later one', async () => {
  const { graph, clock, connect, sync, posts } = await setup()
  await connect()
  const page = graph.pages[KEY]!
  page.posts = [{ id: 'a', day: '2026-12-09', views: 10 }]
  const answered = Promise.withResolvers<void>()
  const asked = Promise.withResolvers<void>()
  graph.state.hold = () => { asked.resolve(); return answered.promise }
  const slow = sync()
  await asked.promise
  graph.state.hold = undefined
  clock.now = '2026-12-10T09:05:00.000Z'
  page.posts = [{ id: 'a', day: '2026-12-09', views: 12 }]
  expect((await sync()).statusCode).toBe(200)
  clock.now = '2026-12-10T09:06:00.000Z'
  answered.resolve()
  expect((await slow).statusCode).toBe(200)
  expect((await posts()).json()).toMatchObject({ posts: [{ latest: { readAt: '2026-12-10T09:05:00.000Z', metrics: { views: 12 } } }] })
})

test('a scheduled sync stops before the next account once its schedule is no longer current', async () => {
  const { db, connect, sync } = await setup({ claimScheduledSync: () => true, canContinueScheduledSync: () => false })
  await connect()
  await connect({ accessToken: 'second-key' }, '222')
  expect((await sync()).json()).toMatchObject({ error: { code: 'CONFLICT', details: { completed: [`facebook:${PAGE}`] } } })
  expect(db.select({ sourceId: runs.sourceId, trigger: runs.trigger }).from(runs).all()).toEqual([{ sourceId: `facebook:${PAGE}`, trigger: 'scheduled' }])
})
