/**
 * `allUnindexed` must gather only URLs the Indexing API can accept.
 *
 * Inspection history accumulates hosts that are no longer submittable: URLs
 * from a domain the project has migrated off (which now 301 to the canonical
 * host), and subdomains that a `sc-domain:` property legitimately reports. The
 * gather step used to collect every inspected URL and the canonical-domain
 * check then rejected the whole batch, so a single stale row made the endpoint
 * permanently unusable on a migrated project — it gathered URLs it would then
 * refuse. These tests pin the filter, and pin that an explicitly-supplied
 * off-domain URL is still a loud error rather than being silently dropped.
 */
import { describe, it, beforeEach, afterEach, expect } from 'vitest'
import Fastify from 'fastify'
import type { FastifyInstance } from 'fastify'
import { createTestDatabase } from '../../db/test/fixture.js'
import { createClient, projects, gscUrlInspections } from '@canonry/canonry-db'
import { AppError } from '@canonry/canonry-contracts'
import { googleRoutes } from '../src/google.js'

const PROJECT_ID = 'p-indexing-domain'
const PROJECT_NAME = 'migrated-site'

function buildApp() {
  const db = createTestDatabase()

  const now = new Date().toISOString()
  db.insert(projects).values({
    id: PROJECT_ID,
    name: PROJECT_NAME,
    displayName: 'Migrated Site',
    // The project moved here from a previous domain.
    canonicalDomain: 'canonical.example',
    country: 'US',
    language: 'en',
    createdAt: now,
    updatedAt: now,
  }).run()

  const app = Fastify()
  app.decorate('db', db)
  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof AppError) return reply.status(error.statusCode).send(error.toJSON())
    throw error
  })
  app.register(googleRoutes, {
    getGoogleAuthConfig: () => ({ clientId: 'id', clientSecret: 'secret' }),
    googleConnectionStore: {
      listConnections: () => [],
      // A live GSC connection, so the route reaches the URL-gathering step.
      getConnection: () => ({
        domain: 'canonical.example',
        connectionType: 'gsc' as const,
        propertyId: 'sc-domain:canonical.example',
        accessToken: 'token',
        refreshToken: 'refresh',
        tokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        scopes: [],
        createdAt: now,
        updatedAt: now,
      }),
      upsertConnection: (c) => c,
      updateConnection: () => undefined,
      deleteConnection: () => false,
    },
    googleStateSecret: 'test-secret-32-bytes-long-enough!',
  })

  return { app, db }
}

function seedInspection(db: ReturnType<typeof createClient>, url: string, state: string): void {
  const now = new Date().toISOString()
  db.insert(gscUrlInspections).values({
    id: `insp-${Buffer.from(url).toString('base64url')}`,
    projectId: PROJECT_ID,
    url,
    indexingState: state,
    inspectedAt: now,
    createdAt: now,
  }).run()
}

async function requestIndexing(app: FastifyInstance, body: Record<string, unknown>) {
  return app.inject({
    method: 'POST',
    url: `/projects/${PROJECT_NAME}/google/indexing/request`,
    payload: body,
  })
}

describe('request-indexing: allUnindexed gathers only submittable URLs', () => {
  let ctx: ReturnType<typeof buildApp>
  let originalFetch: typeof globalThis.fetch
  let notifiedUrls: string[]

  beforeEach(() => {
    ctx = buildApp()
    originalFetch = globalThis.fetch
    notifiedUrls = []
    globalThis.fetch = async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { url: string }
      notifiedUrls.push(body.url)
      return new Response(JSON.stringify({
        urlNotificationMetadata: {
          url: body.url,
          latestUpdate: {
            url: body.url,
            type: 'URL_UPDATED',
            notifyTime: '2026-07-22T00:00:00.000Z',
          },
        },
      }), { status: 200 })
    }
  })
  afterEach(async () => {
    globalThis.fetch = originalFetch
    await ctx.app.close()
    ctx.db.$client.close()
  })

  it('submits exactly the project URLs previewed by coverage, preferring HTTPS over duplicate HTTP inspections', async () => {
    seedInspection(ctx.db, 'http://canonical.example/guide', 'NOT_INDEXED')
    seedInspection(ctx.db, 'https://canonical.example/guide', 'NOT_INDEXED')
    seedInspection(ctx.db, 'https://app.canonical.example/guide', 'NOT_INDEXED')
    seedInspection(ctx.db, 'https://canonical.example/guide?id=2', 'NOT_INDEXED')

    const preview = await ctx.app.inject({ method: 'GET', url: `/projects/${PROJECT_NAME}/google/gsc/coverage` })
    expect(preview.statusCode).toBe(200)
    // Coverage counts one page. Google is still asked about each query of it.
    expect(preview.json().summary.notIndexed).toBe(1)
    const res = await requestIndexing(ctx.app, { allUnindexed: true })
    expect(res.statusCode).toBe(200)
    expect([...notifiedUrls].sort()).toEqual(['https://canonical.example/guide', 'https://canonical.example/guide?id=2'])
    expect(preview.json().indexingUrls).toEqual(notifiedUrls)
  })

  it('skips a previous domain the project migrated away from', async () => {
    seedInspection(ctx.db, 'https://previous.example/blog/one', 'NOT_INDEXED')
    seedInspection(ctx.db, 'https://canonical.example/blog/one', 'NOT_INDEXED')

    const res = await requestIndexing(ctx.app, { allUnindexed: true })

    expect(res.statusCode).toBe(200)
    const body = res.json() as { summary: { total: number; succeeded: number } }
    expect(body.summary).toMatchObject({ total: 1, succeeded: 1 })
    expect(notifiedUrls).toEqual(['https://canonical.example/blog/one'])
  })

  it('skips a subdomain that a sc-domain property reports', async () => {
    seedInspection(ctx.db, 'https://app.canonical.example/', 'NOT_INDEXED')
    seedInspection(ctx.db, 'https://canonical.example/blog/one', 'NOT_INDEXED')

    const res = await requestIndexing(ctx.app, { allUnindexed: true })

    expect(res.statusCode).toBe(200)
    const body = res.json() as { summary: { total: number; succeeded: number } }
    expect(body.summary).toMatchObject({ total: 1, succeeded: 1 })
    expect(notifiedUrls).toEqual(['https://canonical.example/blog/one'])
  })

  it('says so plainly when every unindexed URL is on another host', async () => {
    seedInspection(ctx.db, 'https://previous.example/blog/one', 'NOT_INDEXED')
    seedInspection(ctx.db, 'https://app.canonical.example/', 'NOT_INDEXED')

    const res = await requestIndexing(ctx.app, { allUnindexed: true })

    expect(res.statusCode).toBe(400)
    const body = JSON.parse(res.body) as { error: { message: string } }
    // The operator needs to know the rows existed but were not submittable,
    // not just "none found".
    expect(body.error.message).toContain('canonical.example')
    expect(body.error.message).toContain('skipped 2')
    expect(notifiedUrls).toEqual([])
  })

  it('still ignores URLs that are already indexed', async () => {
    seedInspection(ctx.db, 'https://canonical.example/indexed', 'INDEXING_ALLOWED')

    const res = await requestIndexing(ctx.app, { allUnindexed: true })

    expect(res.statusCode).toBe(400)
    const body = JSON.parse(res.body) as { error: { message: string } }
    expect(body.error.message).toContain('No unindexed URLs found')
    // Nothing was skipped for host reasons, so the message must not claim it.
    expect(body.error.message).not.toContain('skipped')
    expect(notifiedUrls).toEqual([])
  })

  it('rejects an off-domain URL the caller supplied explicitly', async () => {
    // Filtering is for the gathered set only. A URL the caller typed is a
    // real mistake and must still be reported rather than silently dropped.
    const res = await requestIndexing(ctx.app, {
      urls: ['https://canonical.example/ok', 'https://elsewhere.example/nope'],
    })

    expect(res.statusCode).toBe(400)
    const body = JSON.parse(res.body) as { error: { message: string } }
    expect(body.error.message).toContain('elsewhere.example')
    expect(notifiedUrls).toEqual([])
  })
})
