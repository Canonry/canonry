import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import { afterEach, expect, test, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { projects } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'

const fetchWebflow = vi.hoisted(() => vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>())
vi.mock('../src/guarded-fetch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/guarded-fetch.js')>()
  return {
    ...actual,
    createGuardedFetch: (options?: Parameters<typeof actual.createGuardedFetch>[0]) =>
      options?.honorErrorRedirect ? fetchWebflow : actual.createGuardedFetch(options),
  }
})

const siteId = 'abcdef0123456789abcdef01'
const sitePath = `/v2/sites/${siteId}`
const route = '/api/v1/projects/test/webflow'
const token = 'canary-webflow-inventory-1628'
const at = '2026-01-01T00:00:00.000Z'
const editedAt = '2026-01-02T00:00:00.000Z'
const localeId = 'site-english'
const cmsLocaleId = 'cms-english'
const site = {
  id: siteId, shortName: 'test-site', lastPublished: at,
  customDomains: [{ id: 'domain', url: 'www.example.test' }],
  locales: { primary: { id: localeId, cmsLocaleId, tag: 'en-US', subdirectory: '', enabled: false }, secondary: [] },
}
const blog = {
  id: 'blog', displayName: 'Blog', singularName: 'Post', slug: 'unused-collection-slug',
  fields: [{ id: 'reference-field', slug: 'canonry-reference', type: 'PlainText', displayName: 'Canonry Reference', isRequired: false }],
}
const products = { id: 'products', displayName: 'Products', singularName: 'Product', slug: 'products', fields: [] }
const page = {
  id: 'local-page', title: 'Research', slug: 'research', publishedPath: '/folder/research',
  lastUpdated: at, draft: false, archived: false, shouldPublish: true, localeId,
}
const home = { id: 'home', title: 'Homepage', slug: null, publishedPath: '/', draft: false, shouldPublish: true, localeId }
const template = {
  id: 'template', title: 'Posts Template', slug: 'posts', publishedPath: '/folder/news',
  collectionId: blog.id, draft: false, shouldPublish: true, localeId,
}
const draft = {
  id: 'post', cmsLocaleId, createdOn: at, lastUpdated: editedAt, lastPublished: at, isDraft: true, isArchived: false,
  fieldData: { name: 'Draft title', slug: 'new-slug', 'canonry-reference': 'r-1', body: '<p>Draft body</p>' },
}
const live = {
  ...draft, lastUpdated: at, isDraft: false,
  fieldData: { ...draft.fieldData, name: 'Live title', slug: 'old-slug', body: '<p>Live body</p>' },
}

let cleanup: (() => Promise<void>) | undefined
afterEach(async () => {
  await cleanup?.()
  cleanup = undefined
  fetchWebflow.mockReset()
})

async function start() {
  const dir = mkdtempSync(join(tmpdir(), 'webflow-read-'))
  const db = createTestDatabase(join(dir, 'test.db'))
  db.insert(projects).values({
    id: 'project-id', name: 'test', displayName: 'Test', canonicalDomain: 'example.test',
    country: 'US', language: 'en', createdAt: at, updatedAt: at,
  }).run()
  const connection = {
    projectId: 'project-id', siteId, token, createdAt: at, updatedAt: at, lastReadAt: null,
    lastWriteAt: null, mappedCollection: null, writeScopeLastUsedAt: {},
  }
  const app = Fastify()
  await app.register(apiRoutes, {
    db, skipAuth: true, webflowConnectionStore: {
      get: () => connection, set: () => {}, remove: () => false, markRead: () => {},
    },
  })
  cleanup = async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
  return app
}

function providerPage(url: URL, key: string, records: unknown[]) {
  const offset = Number(url.searchParams.get('offset'))
  const limit = Number(url.searchParams.get('limit'))
  return { [key]: records.slice(offset, offset + limit), pagination: { offset, limit, total: records.length } }
}

function stubProvider(extra: (url: URL) => Response | undefined = () => undefined) {
  fetchWebflow.mockImplementation(async (url) => {
    // Webflow defaults to the primary locale and rejects it as an explicit page or asset selector.
    if (url.searchParams.get('localeId') === localeId) return Response.json({ code: 'bad_request' }, { status: 400 })
    const custom = extra(url)
    if (custom) return custom
    switch (url.pathname) {
      case sitePath: return Response.json(site)
      case `${sitePath}/pages`: return Response.json(providerPage(url, 'pages', [home, page, template]))
      case `${sitePath}/collections`: return Response.json({ collections: [blog, products] })
      case '/v2/collections/blog': return Response.json(blog)
      case '/v2/collections/products': return Response.json(products)
      case '/v2/collections/blog/items': return Response.json(providerPage(url, 'items', [draft]))
      case '/v2/collections/blog/items/live': return Response.json(providerPage(url, 'items', [live]))
      case '/v2/collections/products/items/live': return Response.json(providerPage(url, 'items', []))
      case '/v2/collections/blog/items/post': return Response.json(draft)
      case '/v2/collections/blog/items/post/live': return Response.json(live)
      default: return new Response(null, { status: 404 })
    }
  })
}

test('published URL inventory uses the actual page and collection template path and only the live CMS version', async () => {
  const app = await start()
  stubProvider()

  const response = await app.inject({ url: `${route}/inventory?host=www.example.test` })
  expect(response.statusCode).toBe(200)
  expect(response.headers['x-canonry-access']).toBe('live')
  expect(response.json()).toMatchObject({
    section: 'urls', coverage: 'complete', total: 3, truncated: false,
    rows: expect.arrayContaining([
      expect.objectContaining({ kind: 'page', url: 'https://www.example.test/', title: 'Homepage' }),
      expect.objectContaining({ kind: 'page', url: 'https://www.example.test/folder/research', title: 'Research' }),
      expect.objectContaining({ kind: 'cms', url: 'https://www.example.test/folder/news/old-slug', title: 'Live title', publication: 'live_api' }),
    ]),
  })
  expect(response.body).not.toContain('Draft title')
  expect(response.body).not.toContain('Live body')
  expect(response.body).not.toContain(token)
  const paths = fetchWebflow.mock.calls.map(([url]) => url.pathname)
  expect(paths).toContain('/v2/collections/blog/items/live')
  expect(paths).not.toContain('/v2/collections/blog/items')
  expect(paths.every((path) => !path.endsWith('/dom'))).toBe(true)
})

test('marks public inventory incomplete when a live item has no resolvable template path', async () => {
  const app = await start()
  stubProvider(url => url.pathname === sitePath + '/pages'
    ? Response.json(providerPage(url, 'pages', [home, page, { ...template, publishedPath: null }]))
    : undefined)

  const response = await app.inject({ url: route + '/inventory' })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject({
    coverage: 'partial', total: 2, truncated: true,
    warnings: [expect.objectContaining({ code: 'incompleteSource' })],
  })
})

test('item detail keeps staged and live revisions separate and classifies an unpublished collection', async () => {
  const app = await start()
  stubProvider()

  const response = await app.inject({ url: `${route}/items/post?collection=blog&host=www.example.test` })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject({
    liveState: 'available', stagedState: 'available',
    live: { name: 'Live title', fieldData: { body: '<p>Live body</p>' }, url: 'https://www.example.test/folder/news/old-slug' },
    staged: { name: 'Draft title', changedSincePublish: true, fieldData: { body: '<p>Draft body</p>' } },
  })

  stubProvider((url) => url.pathname.endsWith('/post/live') ? new Response(null, { status: 409 }) : undefined)
  const unpublished = await app.inject({ url: `${route}/items/post?collection=blog` })
  expect(unpublished.statusCode).toBe(200)
  expect(unpublished.json()).toMatchObject({ live: null, liveState: 'unpublished', stagedState: 'available' })
})

test('does not infer a public URL from the slug of a queued CMS revision', async () => {
  const app = await start()
  stubProvider(url => url.pathname === '/v2/collections/blog/items/post'
    ? Response.json({ ...draft, isDraft: false })
    : undefined)

  const response = await app.inject({ url: route + '/items/post?collection=blog' })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject({
    staged: { slug: 'new-slug', url: null, urlState: 'unpublished', changedSincePublish: true },
    live: { url: 'https://www.example.test/folder/news/old-slug' },
  })
})

test('item pagination retains matching duplicate references and rejects a cursor with different filters', async () => {
  const app = await start()
  // Simulate a collection bigger than Webflow's 100-record provider page.
  const rows = Array.from({ length: 230 }, (_, index) => ({
    ...draft, id: `item-${String(index).padStart(3, '0')}`,
    fieldData: { ...draft.fieldData, 'canonry-reference': index < 2 ? 'duplicate' : `ref-${index}` },
  }))
  stubProvider((url) => url.pathname.endsWith('/blog/items') ? Response.json(providerPage(url, 'items', rows)) : undefined)
  const query = `${route}/items?collection=blog&source=staged&limit=100`
  const received: string[] = []
  let cursor: string | null = null
  let firstCursor: string | null = null
  for (const expectation of [100, 100, 30]) {
    const response = await app.inject({ url: cursor ? `${query}&cursor=${encodeURIComponent(cursor)}` : query })
    expect(response.statusCode).toBe(200)
    const page = response.json<{ total: number; rows: Array<{ id: string }>; nextCursor: string | null }>()
    expect(page.total).toBe(230)
    expect(page.rows).toHaveLength(expectation)
    received.push(...page.rows.map(({ id }) => id))
    firstCursor ??= page.nextCursor
    cursor = page.nextCursor
  }
  expect(new Set(received).size).toBe(230)
  expect(cursor).toBeNull()

  const duplicate = await app.inject({ url: `${query}&reference=duplicate` })
  expect(duplicate.json()).toMatchObject({ total: 2, warnings: [expect.objectContaining({ code: 'duplicateReference' })] })
  const mismatch = await app.inject({ url: `${query}&reference=duplicate&cursor=${encodeURIComponent(firstCursor!)}` })
  expect(mismatch.statusCode).toBe(400)
})

test('page DOM detail preserves source IDs, headings, links and revisions', async () => {
  const app = await start()
  const nodes = [
    { id: 'heading', type: 'text', text: { html: '<h2>Read this</h2>', text: 'Read this' } },
    { id: 'image', type: 'image', image: { alt: 'A test image', assetId: 'asset' } },
    { id: 'link', type: 'text', text: { html: '<a href="/links">Link</a>', text: 'Link' } },
  ]
  stubProvider((url) => {
    if (url.pathname.endsWith('/pages/local-page/dom')) {
      return Response.json({ ...providerPage(url, 'nodes', nodes), pageId: page.id, lastUpdated: at })
    }
  })
  const response = await app.inject({ url: `${route}/pages/local-page?localeId=${localeId}` })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject({
    domState: 'available', lastUpdated: at,
    nodes: [
      { id: 'heading', headingLevels: [2] },
      { id: 'image', image: { assetId: 'asset', alt: 'A test image' } },
      { id: 'link', text: { html: '<a href="/links">Link</a>' } },
    ],
  })
  const templateResult = await app.inject({ url: `${route}/pages/template` })
  expect(templateResult.json()).toMatchObject({ domState: 'template', coverage: 'unavailable' })
})

test('withholds DOM returned for a different branch than the selected page', async () => {
  const app = await start()
  const branched = { ...page, isBranch: true, branchId: 'selected-branch' }
  stubProvider(url => {
    if (url.pathname === sitePath + '/pages') return Response.json(providerPage(url, 'pages', [branched]))
    if (url.pathname.endsWith('/pages/local-page/dom')) return Response.json({
      ...providerPage(url, 'nodes', [{ id: 'other-heading', type: 'text', text: { text: 'Other branch' } }]),
      pageId: page.id, branchId: 'other-branch', lastUpdated: at,
    })
  })

  const response = await app.inject({ url: route + '/pages/local-page' })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject({ domState: 'unavailable', branchId: branched.branchId, nodes: [] })
})

test('stored-only mode refuses inventory reads without calling Webflow', async () => {
  const app = await start()
  const response = await app.inject({ url: `${route}/inventory`, headers: { 'x-canonry-stored-only': 'true' } })
  expect(response.statusCode).toBe(403)
  expect(fetchWebflow).not.toHaveBeenCalled()
})

test('rejects malformed URL selectors without calling Webflow', async () => {
  const app = await start()
  const response = await app.inject({ url: `${route}/pages?url=invalid` })
  expect(response.statusCode).toBe(400)
  expect(fetchWebflow).not.toHaveBeenCalled()
})

test('keeps returned page, template and CMS identities within the selected locale', async () => {
  const app = await start()
  const french = 'site-french'
  const frenchCms = 'cms-french'
  stubProvider(url => {
    if (url.pathname === sitePath) return Response.json({ ...site, locales: {
      ...site.locales, secondary: [{ id: french, cmsLocaleId: frenchCms, tag: 'fr', subdirectory: 'fr', enabled: true }],
    } })
    if (url.pathname === sitePath + '/pages' && url.searchParams.get('localeId') === french) {
      return Response.json(providerPage(url, 'pages', [
        page, template,
        { ...page, id: 'french-page', localeId: french, publishedPath: '/recherche' },
        { ...template, id: 'french-template', localeId: french, publishedPath: '/articles' },
      ]))
    }
    if (url.pathname === '/v2/collections/blog/items/live' && url.searchParams.get('cmsLocaleId') === frenchCms) {
      return Response.json(providerPage(url, 'items', [
        live, { ...live, id: 'missing-locale', cmsLocaleId: undefined },
        { ...live, id: 'french-item', cmsLocaleId: frenchCms, fieldData: { name: 'French', slug: 'article' } },
      ]))
    }
  })
  const pages = await app.inject({ url: route + '/pages?localeId=' + french })
  expect(pages.statusCode).toBe(200)
  expect(pages.json()).toMatchObject({ coverage: 'partial', total: 2 })
  expect(pages.json().rows.map(({ id }: { id: string }) => id).sort()).toEqual(['french-page', 'french-template'])

  const detail = await app.inject({ url: route + '/pages/local-page?localeId=' + french })
  expect(detail.statusCode).toBe(404)
  expect(fetchWebflow.mock.calls.some(([url]) => url.pathname.endsWith('/local-page/dom'))).toBe(false)

  const inventory = await app.inject({ url: route + '/inventory?localeId=' + french })
  expect(inventory.statusCode).toBe(200)
  expect(inventory.json()).toMatchObject({ coverage: 'partial', total: 2 })
  expect(inventory.json().rows.map(({ url }: { url: string }) => url).sort()).toEqual([
    'https://www.example.test/fr/articles/article', 'https://www.example.test/fr/recherche',
  ])
})

test('reports missing CMS scope when item discovery has no readable candidate', async () => {
  const app = await start()
  stubProvider(url => url.pathname.includes('/items/post') ? new Response(null, { status: 403 }) : undefined)
  const response = await app.inject({ url: route + '/items/post' })
  expect(response.statusCode).toBe(403)
  expect(response.json()).toMatchObject({ error: { code: 'FORBIDDEN', details: { kind: 'scope' } } })
})

test('asset inventory preserves public image dimensions without exposing private download URLs', async () => {
  const app = await start()
  const base = 'https://cdn.prod.website-files.com/' + siteId + '/picture.jpg'
  const hostedUrl = base + '?width=800&height=600'
  const variant = base + '?w=400'
  stubProvider(url => url.pathname === sitePath + '/assets' ? Response.json(providerPage(url, 'assets', [{
    id: 'image', siteId, originalFileName: 'picture.jpg', hostedUrl,
    variants: [
      { hostedUrl: variant, width: 400 },
      { hostedUrl: variant + '&X-Amz-Signature=private-canary' },
      { hostedUrl: base + '?width=private-canary' },
      { hostedUrl: base + '?download=private-canary' },
    ],
  }])) : undefined)

  const response = await app.inject({ url: route + '/assets' })
  expect(response.statusCode).toBe(200)
  expect(response.json().rows).toMatchObject([{ hostedUrl, variants: [{ hostedUrl: variant, width: 400 }] }])
  expect(response.body).not.toContain('private-canary')
})

test('excludes assets attributed to another site from the project inventory', async () => {
  const app = await start()
  const asset = { id: 'image', siteId, originalFileName: 'cover.jpg', hostedUrl: 'https://cdn.example.test/cover.jpg' }
  stubProvider(url => url.pathname === sitePath + '/assets'
    ? Response.json(providerPage(url, 'assets', [asset, { ...asset, id: 'foreign-image', siteId: 'foreign-site' }]))
    : undefined)

  const response = await app.inject({ url: route + '/assets' })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject({ coverage: 'partial', total: 1, rows: [{ id: 'image' }] })
})

function stubReference(related: () => Response) {
  const reference = {
    id: 'related-field', type: 'Reference', slug: 'related', displayName: 'Related', isRequired: false,
    validations: { collectionId: blog.id },
  }
  stubProvider(url => {
    if (url.pathname === '/v2/collections/blog') return Response.json({ ...blog, fields: [...blog.fields, reference] })
    if (url.pathname === '/v2/collections/blog/items/post') return Response.json({
      ...draft, cmsLocaleId: undefined, fieldData: { ...draft.fieldData, related: 'other-post' },
    })
    if (url.pathname === '/v2/collections/blog/items/other-post') return related()
  })
}

const referenceUrl = route + '/items/post?collection=blog&source=staged&include=references'

test('keeps CMS references in the selected locale when the root item omits its locale ID', async () => {
  const app = await start()
  stubReference(() => Response.json({ ...draft, id: 'other-post', cmsLocaleId: 'cms-french' }))
  const response = await app.inject({ url: referenceUrl })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject({
    coverage: 'partial',
    staged: { references: [{ itemId: 'other-post', coverage: 'unavailable', name: null, slug: null }] },
  })
  expect(fetchWebflow.mock.calls.some(([request]) => request.pathname.endsWith('/other-post')
    && request.searchParams.get('cmsLocaleId') === cmsLocaleId)).toBe(true)
})

test('reports Webflow Retry-After during optional CMS reference expansion', async () => {
  const app = await start()
  stubReference(() => new Response(null, { status: 429, headers: { 'Retry-After': '60' } }))
  const throttled = await app.inject({ url: referenceUrl })
  expect(throttled.statusCode).toBe(502)
  expect(throttled.json().error).toMatchObject({
    code: 'PROVIDER_ERROR',
    details: { upstreamStatus: 429, retryAfterMs: 60000, reason: 'provider-rate-limited' },
  })
})

test('omits private URLs from raw CMS media fields as well as image placements', async () => {
  const app = await start()
  const file = { fileId: 'f', url: 'https://cdn.example.test/f?opaque=private-canary', alt: 'Cover' }
  const safe = { fileId: 'g', url: 'https://cdn.example.test/g?w=300' }
  const fields = ['Image', 'MultiImage', 'File'].map(type => ({
    id: type, slug: type.toLowerCase(), type, displayName: type, isRequired: false,
  }))
  stubProvider(url => {
    if (url.pathname === '/v2/collections/blog') return Response.json({ ...blog, fields })
    if (url.pathname.includes('/items/post')) return Response.json({
      ...draft, fieldData: { ...draft.fieldData, image: file, multiimage: [file, safe], file: { ...file, url: file.url + '&sig=private-canary' } },
    })
  })
  const reply = await app.inject({ url: route + '/items/post?collection=blog' })
  expect(reply.statusCode).toBe(200)
  expect(reply.body).not.toContain('private-canary')
  const item = { fieldData: { image: { fileId: 'f', alt: 'Cover' }, multiimage: [{ fileId: 'f' }, safe], file: { fileId: 'f' } } }
  expect(reply.json()).toMatchObject({ staged: item, live: item })
})

test('an explicit collection cannot turn a missing staged item and unpublished live item into a successful lookup', async () => {
  const app = await start()
  stubProvider(url => url.pathname.includes('/items/post') ? new Response(null, { status: url.pathname.endsWith('/live') ? 409 : 404 }) : undefined)
  expect((await app.inject({ url: route + '/items/post?collection=blog' })).statusCode).toBe(404)
})

test('reports the provider cooldown instead of a missing SEO target when Webflow throttles inventory', async () => {
  const app = await start()
  stubProvider(url => url.pathname === sitePath + '/pages'
    ? Response.json({ code: 'too_many_requests' }, { status: 429, headers: { 'Retry-After': '60' } })
    : undefined)
  const response = await app.inject({ url: route + '/seo-page?url=https%3A%2F%2Fwww.example.test%2F' })
  expect(response.statusCode).toBe(502)
  expect(response.json().error).toMatchObject({
    code: 'PROVIDER_ERROR',
    details: { upstreamStatus: 429, retryAfterMs: 60000, reason: 'provider-rate-limited' },
  })
})
