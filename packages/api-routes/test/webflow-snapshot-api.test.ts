import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import { expect, test, vi } from 'vitest'
import type { WebflowChangesDto, WebflowPublicHtmlDto, WebflowSeoContextDto, WebflowSyncDto } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { gscDailyTotals, projects } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'

const fetchWebflow = vi.hoisted(() => vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>())
const readPublic = vi.hoisted(() => vi.fn<(input: { url: string }) => Promise<WebflowPublicHtmlDto>>())
vi.mock('../src/guarded-fetch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/guarded-fetch.js')>()
  return { ...actual, createGuardedFetch: (options?: Parameters<typeof actual.createGuardedFetch>[0]) =>
    options?.honorErrorRedirect ? fetchWebflow : actual.createGuardedFetch(options) }
})
vi.mock('../src/webflow-seo-html.js', () => ({ readWebflowPublicHtml: readPublic }))

const host = 'www.example.test'
const siteId = 'abcdef0123456789abcdef01'
const at = '2026-01-01T00:00:00.000Z'
const token = 'canary-webflow-stored-1651'
const signed = 'https://www.example.test/image?X-Amz-Signature=private-signature'
const root = '/api/v1/projects/fixture/webflow'

function evidence(url: string, status: number): WebflowPublicHtmlDto {
  return {
    transport: {
      source: 'server-html', requestedUrl: url,
      finalUrl: `${url}?edition=${encodeURIComponent(token)}`,
      redirects: [{ from: url, to: `${url}/${token}`, status: 301 }], observedAt: at,
      state: 'available', coverage: 'complete', status, contentType: 'text/html', contentHash: 'fixture-hash', retryAfterMs: 0,
    },
    metadata: [], headings: [], findings: [], images: [], schema: [],
    links: [{ id: 'link-observation', location: null, authoredUrl: signed, resolvedUrl: signed, text: 'Picture', rel: [], kind: 'internal' }],
    content: [{ id: 'section-observation', location: null, text: `Public sample text. ${token}` }],
  }
}

test('resumes a paused Webflow collection and reads pinned public snapshots without provider calls', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'webflow-sync-route-'))
  const db = createTestDatabase(join(dir, 'test.db'))
  for (const id of ['fixture', 'other']) db.insert(projects).values({
    id, name: id, displayName: id, canonicalDomain: 'example.test', country: 'US',
    language: 'en', createdAt: at, updatedAt: at,
  }).run()

  const app = Fastify()
  await app.register(apiRoutes, {
    db, skipAuth: true, webflowConnectionStore: {
      get: projectId => ({
        projectId, siteId, token, createdAt: at, updatedAt: at, lastReadAt: null, lastWriteAt: null,
        mappedCollection: null, writeScopeLastUsedAt: {},
      }),
      set: () => {}, remove: () => false, markRead: () => {},
    },
  })
  let firstThrottle = true
  let changed = false
  fetchWebflow.mockImplementation(async url => {
    if (url.pathname === `/v2/sites/${siteId}`) {
      return Response.json({ id: siteId, lastPublished: at, customDomains: [{ id: 'domain', url: host }] })
    }
    if (url.pathname.endsWith('/collections')) return Response.json({ collections: [] })
    if (url.pathname.endsWith('/pages')) {
      const pages = Array.from({ length: 230 }, (_, index) => ({
        id: `page-${index}`,
        title: `Page ${index}`,
        slug: changed && index === 0 ? 'new-slug' : `page-${index}`,
        publishedPath: changed && index === 0 ? '/new-slug' : `/page-${index}`,
        lastUpdated: at, archived: false, draft: false, shouldPublish: true,
      }))
      const offset = Number(url.searchParams.get('offset'))
      const limit = Number(url.searchParams.get('limit'))
      return Response.json({ pages: pages.slice(offset, offset + limit), pagination: { offset, limit, total: pages.length } })
    }
    return new Response(null, { status: 404 })
  })
  readPublic.mockImplementation(async ({ url }) => {
    if (firstThrottle && readPublic.mock.calls.length >= 25) {
      firstThrottle = false
      const createdAt = new Date().toISOString()
      db.insert(gscDailyTotals).values({
        id: 'overwritten-source', projectId: 'fixture', date: createdAt.slice(0, 10), createdAt,
        clicks: 10, impressions: 30, position: '4',
      }).run()
      return evidence(url, 429)
    }
    return evidence(url, 200)
  })

  async function finish() {
    let payload: { full: boolean; resume?: string } = { full: true }
    let reply: WebflowSyncDto | undefined
    const checkpoints: WebflowSyncDto[] = []
    for (let attempts = 0; attempts < 26; attempts++) {
      const response = await app.inject({ method: 'POST', url: `${root}/sync`, payload })
      expect(response.statusCode).toBe(200)
      reply = response.json<WebflowSyncDto>()
      checkpoints.push(reply)
      if (!reply.resume) return { reply, checkpoints }
      payload = { full: true, resume: reply.resume }
    }
    throw new Error('Expected the Webflow snapshot to complete within 26 requests')
  }

  try {
    const first = await finish()
    expect(first.checkpoints[2]).toMatchObject({ snapshot: { status: 'running', seen: 35 }, retryAt: expect.any(String) })
    expect(first.reply.snapshot).toMatchObject({ status: 'completed', host, seen: 230, total: 230, analysisCoverage: 'partial', analysisWarning: 'storedSourcesChanged' })
    expect(readPublic).toHaveBeenCalledTimes(231)

    const headers = { 'x-canonry-stored-only': 'true' }
    const readsBefore = fetchWebflow.mock.calls.length + readPublic.mock.calls.length
    const context = await app.inject({
      url: `${root}/seo-context?limit=1&include=content,links`,
      headers,
    })
    expect(context.headers['x-canonry-access']).toBe('stored')
    const data = context.json<WebflowSeoContextDto>()
    expect(data).toMatchObject({ returned: 1, total: 230, nextCursor: expect.any(String) })
    expect(data.rows[0]!.publicEvidence?.content[0]?.text).toContain('Public sample text.')
    expect(context.body).not.toContain(token)
    expect(data.rows[0]!.resolvedUrl).toBeNull()
    expect(data.rows[0]!.publicEvidence?.transport.redirects).toEqual([])
    expect(context.body).not.toContain('private-signature')
    const other = await app.inject({ url: `/api/v1/projects/other/webflow/seo-context?snapshot=${first.reply.snapshot.id}`, headers })
    expect(other.statusCode).toBe(404)
    expect(fetchWebflow.mock.calls.length + readPublic.mock.calls.length).toBe(readsBefore)

    changed = true
    const second = await finish()
    expect(second.reply.snapshot).toMatchObject({ analysisCoverage: 'pinned', analysisWarning: null })
    const hits = fetchWebflow.mock.calls.length + readPublic.mock.calls.length
    const continuation = await app.inject({
      url: `${root}/seo-context?limit=1&include=content,links&cursor=${encodeURIComponent(data.nextCursor!)}`, headers,
    })
    expect(continuation.statusCode).toBe(200)
    expect(continuation.json<WebflowSeoContextDto>().snapshot?.id).toBe(first.reply.snapshot.id)
    const changes = await app.inject({
      url: `${root}/changes?since=${first.reply.snapshot.id}&snapshot=${second.reply.snapshot.id}`, headers,
    })
    expect(changes.json<WebflowChangesDto>()).toMatchObject({
      removalsMeasured: true, returned: 1,
      rows: [{ urlChanged: true, oldUrl: `https://${host}/page-0`, newUrl: `https://${host}/new-slug` }],
    })
    expect(fetchWebflow.mock.calls.length + readPublic.mock.calls.length).toBe(hits)
  } finally {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
