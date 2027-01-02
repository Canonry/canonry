import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import * as publicHtml from '../src/webflow-seo-html.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import { webflowSeoPageDtoSchema, webflowSeoPageQuerySchema, type WebflowPublicHtmlDto } from '@canonry/canonry-contracts'
import { createWebflowClient } from '@canonry/canonry-integration-webflow'
import { createWebflowReadService } from '../src/webflow-read-service.js'
import { readWebflowSeoPage } from '../src/webflow-seo-page.js'

const publicRead = vi.fn<() => Promise<WebflowPublicHtmlDto>>()
beforeEach(() => { vi.spyOn(publicHtml, 'readWebflowPublicHtml').mockImplementation(publicRead) })
afterEach(() => { vi.restoreAllMocks() })

const url = 'https://www.example.test/news/live'
const at = '2026-01-01T00:00:00.000Z'
const project = { id: 'project-one', name: 'test' }
const live = { id: 'post', lastUpdated: at, lastPublished: at, createdOn: at, isDraft: false, isArchived: false,
  fieldData: { name: 'Live title', slug: 'live', summary: null } }
const staged = { ...live, lastUpdated: '2026-01-02T00:00:00.000Z', isDraft: true,
  fieldData: { name: 'Editorial revision', slug: 'next', summary: 'Added', privateNote: 'draft only' } }
const site = { id: 'site', customDomains: [{ id: 'd', url: 'www.example.test' }], lastPublished: at }
const collection = { id: 'blog', displayName: 'Posts', singularName: 'Post', slug: 'news', fields: [] }

async function fixture(unpublished = false) {
  const db = createTestDatabase()
  onTestFinished(() => { db.$client.close() })
  const page = (key: string, rows: unknown[]) => Response.json({ [key]: rows, pagination: { total: rows.length, offset: 0, limit: 100 } })
  const client = createWebflowClient({ siteId: 'site', token: 'test-token', fetchImpl: async (input, init) => {
    expect(init.method).toBe('GET')
    const path = new URL(input).pathname
    if (unpublished && path.endsWith('/live')) return new Response(null, { status: 409 })
    switch (path) {
      case '/v2/sites/site': return Response.json(site)
      case '/v2/sites/site/pages': return page('pages', [
        { id: 'template', collectionId: 'blog', publishedPath: '/news', draft: false },
        { id: 'home', title: 'Editor home', slug: null, publishedPath: '/', draft: false },
      ])
      case '/v2/sites/site/collections': return Response.json({ collections: [collection] })
      case '/v2/collections/blog': return Response.json(collection)
      case '/v2/collections/blog/items': return page('items', [staged])
      case '/v2/collections/blog/items/live': return page('items', [live])
      case '/v2/collections/blog/items/post': return Response.json(staged)
      case '/v2/collections/blog/items/post/live': return Response.json(live)
      default: throw new Error('Unexpected Webflow operation')
    }
  } })
  const service = await createWebflowReadService(project, site.id, client)
  publicRead.mockReset().mockResolvedValue({
    transport: { state: 'available', source: 'server-html', coverage: 'complete', status: 200, requestedUrl: url,
      observedAt: at, finalUrl: url, contentType: 'text/html', contentHash: 'revision', redirects: [] },
    metadata: [{ id: 't', location: null, kind: 'title', name: null, value: 'Stale public title', resolvedUrl: null }],
    headings: [], content: [], schema: [], findings: [], images: [],
    links: ['a', 'b', 'c'].map(id => ({ id, location: null, authoredUrl: '/same', resolvedUrl: url, rel: [], kind: 'internal', text: id })),
  })
  return { service, read: (options: unknown) => readWebflowSeoPage(db, project.id, service, webflowSeoPageQuerySchema.parse(options)) }
}

describe('Webflow SEO page evidence', () => {
  it('separates editor, live and served titles and resumes repeated public occurrences', async () => {
    const { read } = await fixture()
    const compact = await read({ url })
    expect(publicRead).not.toHaveBeenCalled()
    expect(compact).toMatchObject({ editorTitle: 'Editorial revision', liveTitle: 'Live title', publicHtml: null })
    const opts = { url, include: 'source,metadata,links', limit: 2 }
    const first = webflowSeoPageDtoSchema.parse(await read(opts))
    expect(first.publicHtml?.metadata[0]?.value).toBe('Stale public title')
    expect(first.source?.differences.map(diff => diff.field)).toEqual(['name', 'slug', 'summary'])
    expect(first.source?.staged?.fieldData.summary).toBe('Added')
    expect(first.source?.live?.fieldData.summary).toBeNull()
    const second = await read({ ...opts, cursor: first.nextCursor })
    expect([...first.publicHtml!.links, ...second.publicHtml!.links].map(link => link.text)).toEqual(['a', 'b', 'c'])
    expect(second.nextCursor).toBeNull()
    await expect(read({ ...opts, include: 'metadata', cursor: first.nextCursor })).rejects.toThrow()
    expect(publicRead).toHaveBeenCalledWith(expect.objectContaining({ url, allowedHosts: ['www.example.test'] }))
  })

  it('refuses continuation when a redirect changes the relative link base of otherwise identical HTML', async () => {
    const { read } = await fixture()
    const selection = { url, include: 'links', limit: 1 }
    await read(selection)
    const original = await publicRead.mock.results[0]!.value
    publicRead.mockResolvedValue({ ...original, metadata: [] })
    const first = await read(selection)
    expect(first.nextCursor).not.toBeNull()

    const finalUrl = 'https://www.example.test/new-base/page'
    publicRead.mockResolvedValue({
      ...original, metadata: [],
      transport: { ...original.transport, finalUrl, redirects: [{ from: url, to: finalUrl, status: 301 }] },
      links: original.links.map(link => ({ ...link, resolvedUrl: 'https://www.example.test/new-base/same' })),
    })
    await expect(read({ ...selection, cursor: first.nextCursor })).rejects.toThrow(/cursor/i)
  })

  it('keeps an unpublished draft inspectable by identity and never sends its staged URL to a public host', async () => {
    const { read, service } = await fixture(true)
    const [item] = (await service.readItems({ source: 'staged' })).rows
    expect(await read({ id: item!.identity, include: 'source,public' })).toMatchObject({
      editorTitle: 'Editorial revision', liveTitle: null, publicHtml: null, source: { liveState: 'unpublished', differences: [] },
    })
    expect(publicRead).not.toHaveBeenCalled()
  })

  it('refuses ambiguous selectors, foreign hosts, credentials and non-inventory targets before public egress', async () => {
    const { read } = await fixture()
    for (const selector of [{ id: 'post', url }, {}, { url: 'https://other.test/' }, { url: 'https://user@www.example.test/' },
      { url: 'https://www.example.test/unowned' }, { url: 'https://www.example.test:8081/news/live' }]) {
      await expect(async () => read({ ...selector, include: 'public' })).rejects.toThrow()
    }
    expect(publicRead).not.toHaveBeenCalled()
  })
})
