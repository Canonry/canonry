import Fastify from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type WebflowConnectionRecord } from '@canonry/canonry-contracts'
import { auditLog, createClient, migrate, projects } from '@canonry/canonry-db'
import { apiRoutes } from '../src/index.js'

const provider = vi.hoisted(() => vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>())
vi.mock('../src/guarded-fetch.js', async (load) => {
  const original = await load<typeof import('../src/guarded-fetch.js')>()
  return { ...original, createGuardedFetch: (options?: Parameters<typeof original.createGuardedFetch>[0]) =>
    options?.honorErrorRedirect ? provider : original.createGuardedFetch(options) }
})

const originalTime = '2026-03-01T01:00:00.000Z'
const editTime = '2026-03-01T02:00:00.000Z'
const siteId = 'abcdef0123456789abcdef01'
const collectionPath = '/v2/collections/blog'
const imageId = '660d907ab9e91e3e9f56385e'
const imageUrl = `https://cdn.prod.website-files.com/${siteId}/${imageId}_slide.webp`
const placementId = 'eeeeeeeeeeeeeeeeeeeeeeee'
const placementUrl = `https://cdn.prod.website-files.com/${'a'.repeat(24)}/${placementId}_${imageId}_slide.webp`
const token = 'webflow-secret+test/token='
const route = '/api/v1/projects/test/webflow/items'
const fields = [
  ['title', 'name', 'PlainText'], ['slug', 'slug', 'PlainText'], ['reference', 'canonry-reference', 'PlainText'],
  ['body', 'post-body', 'RichText'], ['summary', 'dek', 'PlainText'], ['seoDescription', 'seo-description', 'PlainText'],
  ['structuredData', 'schema', 'PlainText'], ['coverImage', 'main-image', 'Image'],
] as const
const collection = {
  id: 'blog', displayName: 'Blog', singularName: 'Post', slug: 'blog',
  fields: [...fields.map(([, slug, type]) => ({ id: slug + '-id', slug, type, displayName: slug, isRequired: false })),
    { id: 'tile-image-id', slug: 'tile-image', type: 'Image', displayName: 'Tile', isRequired: false }],
}
const request = {
  reference: 'r-1', title: 'A draft', slug: 'a-draft',
  body: { format: 'markdown', content: '## Details\n\nAn [example](https://example.test/story) with **emphasis**.' },
}
type Item = {
  id: string; lastUpdated: string; lastPublished: string | null; createdOn: string; cmsLocaleId: string
  isDraft: boolean; isArchived: boolean; fieldData: Record<string, unknown>
}

function item(fieldData: Record<string, unknown>): Item {
  return { id: 'draft', createdOn: originalTime, lastPublished: null, lastUpdated: originalTime, cmsLocaleId: 'primary',
    isArchived: false, isDraft: true, fieldData }
}

const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  provider.mockReset()
})

async function setup(initial: Item[] = [], outcome: 'normal' | 'timeout' | 'omit-summary' | 'wrong-image-name' | 'wrong-image-host' | 'wrong-image-alt' | 'hide-readback' = 'normal', published?: Item, availableFields = collection.fields, nonLocalized = false) {
  const folder = mkdtempSync(join(tmpdir(), 'canonry-webflow-drafts-'))
  cleanups.push(() => rmSync(folder, { recursive: true, force: true }))
  const databasePath = join(folder, 'test.db')
  const db = createClient(databasePath)
  cleanups.push(() => { db.$client.close() })
  migrate(db)
  db.insert(projects).values({ id: 'test', name: 'test', displayName: 'Test', canonicalDomain: 'example.test',
    country: 'US', language: 'en', createdAt: originalTime, updatedAt: originalTime }).run()
  let connection: WebflowConnectionRecord = {
    projectId: 'test', siteId, token, createdAt: originalTime, updatedAt: originalTime,
    lastReadAt: null, lastWriteAt: null, mappedCollection: 'blog', writeScopeLastUsedAt: {},
    collectionMapping: { collectionId: 'blog', fields: Object.fromEntries(fields.map(([id, slug, type]) => [id, { id: slug + '-id', slug, type }])) },
  }
  const app = Fastify()
  await app.register(apiRoutes, { db, skipAuth: true, webflowConnectionStore: {
    get: () => connection, set: (_, next) => { connection = next }, remove: () => false, markRead: () => {},
  } })
  cleanups.push(() => app.close())
  const items = [...initial]
  const writes: Array<{ method: string; payload: { isDraft: boolean; cmsLocaleId?: string; fieldData: Record<string, unknown> } }> = []
  provider.mockImplementation(async (url, init) => {
    const method = init?.method ?? 'GET'
    const path = url.pathname
    if (method === 'GET') {
      if (path === '/v2/sites/' + siteId) return Response.json({ id: siteId, locales: nonLocalized ? null : { primary: { id: 'locale', cmsLocaleId: 'primary' } } })
      if (path === '/v2/sites/' + siteId + '/collections') return Response.json({ collections: [collection] })
      if (path === collectionPath) return Response.json({ ...collection, fields: availableFields })
      if (path === '/v2/assets/' + imageId) return Response.json({
        id: imageId, siteId, contentType: 'image/webp', hostedUrl: imageUrl, originalFileName: 'slide.webp', altText: 'Library default',
      })
      if (path === collectionPath + '/items') {
        const offset = Number(url.searchParams.get('offset'))
        const limit = Number(url.searchParams.get('limit'))
        return Response.json({ items: items.slice(offset, offset + limit), pagination: { offset, limit, total: items.length } })
      }
      if (path === collectionPath + '/items/draft') return items[0] && !(outcome === 'hide-readback' && writes.length) ? Response.json(items[0]) : new Response(null, { status: 404 })
      if (path === collectionPath + '/items/draft/live') return published ? Response.json(published) : new Response(null, { status: 404 })
      return new Response(null, { status: 404 })
    }
    if (method === 'POST' && path === collectionPath + '/items' || method === 'PATCH' && path === collectionPath + '/items/draft') {
      const payload = JSON.parse(String(init?.body)) as (typeof writes)[number]['payload']
      writes.push({ method, payload })
      const savedFields = { ...payload.fieldData }
      for (const slug of ['main-image', 'tile-image']) {
        const image = savedFields[slug]
        if (image && typeof image === 'object') {
          let url = placementUrl
          if (outcome === 'wrong-image-name') url = url.replace('_slide.webp', '_different.webp')
          if (outcome === 'wrong-image-host') url = url.replace('cdn.prod.website-files.com', 'example.test')
          savedFields[slug] = { ...image, fileId: placementId, url, ...(outcome === 'wrong-image-alt' ? { alt: null } : {}) }
        }
      }
      if (outcome === 'omit-summary') delete savedFields.dek
      const saved = method === 'POST' ? item(savedFields) : {
        ...items[0]!, lastUpdated: editTime, isDraft: payload.isDraft, fieldData: { ...items[0]!.fieldData, ...savedFields },
      }
      if (method === 'POST') items.push(saved)
      else items[0] = saved
      if (outcome === 'timeout') throw new Error('response lost after commit')
      return Response.json(saved, { status: 202 })
    }
    return new Response(null, { status: 404 })
  })
  return { app, items, writes, db }
}

describe('mapped Webflow draft workflow', () => {
  it('creates, edits and previews a non-localized site item with a provider locale ID', async () => {
    const { app, writes } = await setup([], 'normal', undefined, collection.fields, true)
    const create = await app.inject({ method: 'POST', url: route, payload: request })
    expect(create.statusCode).toBe(200)
    expect(create.json()).toMatchObject({ itemId: 'draft', cmsLocaleId: 'primary', lastUpdated: originalTime })
    expect(writes[0]?.payload.cmsLocaleId).toBeUndefined()

    const patch = await app.inject({ method: 'PATCH', url: route + '/draft', payload: {
      expectedUpdated: originalTime, summary: 'A short introduction',
    } })
    expect(patch.statusCode).toBe(200)
    expect(patch.json()).toMatchObject({ lastUpdated: editTime, applied: ['summary'] })
    const preview = await app.inject({ url: route + '/draft/preview' })
    expect(preview.statusCode).toBe(200)
    expect(preview.json()).toMatchObject({ description: { field: 'dek', value: 'A short introduction' } })
  })

  it.each([
    { method: 'POST', action: 'webflow.draft-create-acknowledged' },
    { method: 'PATCH', action: 'webflow.draft-update-acknowledged' },
  ] as const)('audits acknowledged $method writes when staged read-back fails', async ({ method, action }) => {
    const patch = method === 'PATCH'
    const { app, db, writes } = await setup(patch ? [item({ name: 'A draft', slug: 'a-draft' })] : [], 'hide-readback')
    const response = await app.inject({ method, url: patch ? route + '/draft' : route, payload: patch
      ? { expectedUpdated: originalTime, summary: 'A short introduction' } : request })
    expect(response.statusCode).toBe(502)
    expect(response.json()).toMatchObject({ error: { code: 'UNKNOWN_OUTCOME' } })
    expect(writes).toHaveLength(1)
    expect(db.select({ action: auditLog.action, id: auditLog.entityId }).from(auditLog).all()).toEqual([
      { action, id: 'draft' },
    ])
  })

  it('refuses percent-encoded site credentials before draft provider I/O', async () => {
    const { app } = await setup()
    const encoded = encodeURIComponent(token)
    const response = await app.inject({ method: 'POST', url: route, payload: { ...request, title: encoded } })
    expect(response.statusCode).toBe(400)
    expect(response.body).not.toContain(encoded)
    expect(provider).not.toHaveBeenCalled()
  })

  it('prevents unvalidated custom fields from reaching a mapped JSON-LD embed', async () => {
    const { app, writes } = await setup()
    const fields = [{ slug: 'schema', value: JSON.stringify({ headline: '</script><script>alert(1)</script>' }) }]
    const response = await app.inject({ method: 'POST', url: route, payload: { ...request, fields } })
    expect(response.statusCode).toBe(400)
    expect(writes).toEqual([])
  })

  it('protects the mapped JSON-LD field when Webflow changes its slug', async () => {
    const availableFields = collection.fields.map(field => field.id === 'schema-id' ? { ...field, slug: 'renamed-schema' } : field)
    const { app, writes } = await setup([], 'normal', undefined, availableFields)
    const response = await app.inject({ method: 'POST', url: route,
      payload: { ...request, fields: [{ slug: 'renamed-schema', value: 'invalid JSON-LD' }] },
    })
    expect(response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } })
    expect(writes).toEqual([])
  })

  it('refuses dangling entities before Webflow I/O and embeds safe JSON in the mapped field', async () => {
    const { app, writes } = await setup()
    const graph = { '@context': 'https://schema.org', '@type': 'BlogPosting', headline: '</script><img src=x>' }
    const invalid = JSON.stringify({ ...graph, author: { '@id': '#missing' } })
    const create = (structuredData: string) => app.inject({ method: 'POST', url: route, payload: { ...request, structuredData } })
    expect((await create(invalid)).statusCode).toBe(400)
    expect(provider).not.toHaveBeenCalled()
    const saved = await create(JSON.stringify(graph))
    expect(saved.statusCode).toBe(200)
    expect(writes).toHaveLength(1)
    const value = String(writes[0]!.payload.fieldData.schema)
    expect(value).not.toContain('<')
    expect(JSON.parse(value)).toEqual(graph)
    const revision = saved.json<{ lastUpdated: string }>().lastUpdated
    const update = await app.inject({ method: 'PATCH', url: route + '/draft', payload: {
      expectedUpdated: revision, structuredData: JSON.stringify({ ...graph, headline: 'New headline' }),
    } })
    expect(update.json()).toMatchObject({ applied: ['structuredData'], mismatched: [], live: false })
    expect(Object.keys(writes[1]!.payload.fieldData)).toEqual(['schema'])
  })

  it('creates one staged item on concurrent reuse, verifies the body, and adopts the same reference', async () => {
    const { app, writes } = await setup()
    const create = () => app.inject({ method: 'POST', url: route, payload: request })
    const responses = await Promise.all([create(), create()])
    expect(responses.map(response => response.statusCode)).toEqual([200, 200])
    expect(responses.map(response => response.json())).toMatchObject([
      { itemId: 'draft', adopted: false, live: false, mismatched: [] },
      { itemId: 'draft', adopted: true, live: false, mismatched: [] },
    ])
    expect(writes).toEqual([{ method: 'POST', payload: { isDraft: true, fieldData: {
      name: 'A draft', slug: 'a-draft', 'canonry-reference': 'r-1',
      'post-body': '<h2>Details</h2>\n<p>An <a href="https://example.test/story">example</a> with <strong>emphasis</strong>.</p>',
    } } }])
  })

  it('keeps an adopted reference fenced when Webflow temporarily omits its item from inventory', async () => {
    const adoptedItem = item({ name: 'A draft', slug: 'a-draft', 'canonry-reference': request.reference })
    const { app, items, writes } = await setup([adoptedItem])
    const create = () => app.inject({ method: 'POST', url: route, payload: request })

    expect((await create()).json()).toMatchObject({ itemId: adoptedItem.id, adopted: true })
    items.splice(0)
    const response = await create()
    expect(response.statusCode).toBe(502)
    expect(response.json()).toMatchObject({ error: { code: 'UNKNOWN_OUTCOME' } })
    expect(writes).toEqual([])
  })

  it('refuses conflicting slugs and unsupported body elements before sending writes', async () => {
    const { app, writes } = await setup([item({ name: 'Other', slug: 'taken' })])
    const conflict = await app.inject({ method: 'POST', url: route, payload: { ...request, slug: 'taken' } })
    expect(conflict.statusCode).toBe(409)
    const unsupported = await app.inject({ method: 'POST', url: route, payload: { ...request, body: { format: 'html', content: '<p>Hi</p><script>alert(1)</script>' } } })
    expect(unsupported.statusCode).toBe(400)
    expect(unsupported.json()).toMatchObject({ error: { details: { unsupported: ['script'] } } })
    expect(writes).toEqual([])
  })

  it('confirms each field by readback even after a 202 and adopts after an unknown outcome', async () => {
    const omitted = await setup([], 'omit-summary')
    const mismatch = await omitted.app.inject({ method: 'POST', url: route, payload: { ...request, summary: 'A short introduction' } })
    expect(mismatch.statusCode).toBe(502)
    expect(mismatch.json()).toMatchObject({ error: { details: { itemId: 'draft', mismatched: ['summary'] } } })

    const timedOut = await setup([], 'timeout')
    const create = () => timedOut.app.inject({ method: 'POST', url: route, payload: request })
    expect((await create()).json()).toMatchObject({ error: { code: 'UNKNOWN_OUTCOME' } })
    expect((await create()).json()).toMatchObject({ itemId: 'draft', adopted: true })
    expect(timedOut.writes).toHaveLength(1)
  })

  it('uses the exact staged revision for a partial update and keeps the preview private and inert', async () => {
    const oldBody = '<h2>First &amp; only</h2><p>Original <a href="https://example.test/path">link</a>.</p><figure><img src="https://example.test/image.jpg" alt="A &lt;b&gt;"></figure>'
    const live = { ...item({ name: '</style><script>alert(1)</script>', slug: 'a-draft', 'post-body': oldBody,
      'seo-description': 'Private SEO text', schema: '{"@id":"https://example.test/topic"}',
    }), isDraft: false, lastPublished: originalTime }
    const { app, writes } = await setup([live], 'normal', live)
    const patch = (expectedUpdated: string) => app.inject({ method: 'PATCH', url: route + '/draft', payload: {
      expectedUpdated, body: { format: 'html', content: oldBody.replace('Original', 'Revised') },
    } })
    expect((await patch(editTime)).statusCode).toBe(409)
    expect(writes).toEqual([])
    const edit = await patch(originalTime)
    expect(edit.statusCode).toBe(200)
    expect(edit.json()).toMatchObject({ lastUpdated: editTime, live: false, applied: ['body'] })
    expect(writes).toEqual([{ method: 'PATCH', payload: {
      cmsLocaleId: 'primary', isDraft: true, fieldData: { 'post-body': oldBody.replace('Original', 'Revised') },
    } }])

    const review = await app.inject({ url: route + '/draft/preview' })
    expect(review.statusCode).toBe(200)
    expect(review.headers['cache-control']).toBe('no-store')
    const preview = review.json()
    expect(preview).toMatchObject({
      lastUpdated: editTime, liveLastUpdated: originalTime, changedFields: ['post-body'],
      headings: [{ level: 2, text: 'First & only' }], links: [{ url: 'https://example.test/path', text: 'link' }],
      images: [{ url: 'https://example.test/image.jpg', alt: 'A <b>' }],
      schemaReferences: ['https://example.test/topic'],
      description: { field: 'seo-description', value: 'Private SEO text' },
    })
    expect(preview.html).toContain('&lt;script&gt;')
    expect(preview.html).not.toMatch(/<script|\s(?:href|src)=/)
  })
})

it('verifies a reused asset with two placement alts and updates one without altering the other', async () => {
  const { app, writes, items } = await setup()
  const created = await app.inject({ method: 'POST', url: route, payload: { ...request, images: [
    { slug: 'main-image', assetId: imageId, alt: 'Cover alt' },
    { slug: 'tile-image', assetId: imageId, alt: '' },
  ] } })
  expect(created.statusCode).toBe(200)
  expect(writes[0]?.payload.fieldData).toMatchObject({
    'main-image': { fileId: imageId, url: imageUrl, alt: 'Cover alt' },
    'tile-image': { fileId: imageId, url: imageUrl, alt: '' },
  })
  expect(created.json()).toMatchObject({
    warnings: [{ code: 'webp-cover-image', locator: 'fieldData/main-image' }],
    imagePlacements: [
      { locator: 'fieldData/main-image', assetId: imageId, fileId: placementId, url: placementUrl, alt: 'Cover alt', altState: 'text', libraryAlt: 'Library default' },
      { locator: 'fieldData/tile-image', assetId: imageId, fileId: placementId, url: placementUrl, alt: '', altState: 'empty', libraryAlt: 'Library default' },
    ],
  })
  const updated = await app.inject({ method: 'PATCH', url: route + '/draft', payload: {
    expectedUpdated: originalTime, images: [{ slug: 'main-image', assetId: imageId, alt: 'Revised cover' }],
  } })
  expect(updated.statusCode).toBe(200)
  expect(items[0]?.fieldData).toMatchObject({
    'main-image': { alt: 'Revised cover' }, 'tile-image': { alt: '' },
  })
  expect(provider.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1)
  const preview = await app.inject({ method: 'GET', url: route + '/draft/preview' })
  expect(preview.statusCode).toBe(200)
  expect(preview.json().imagePlacements[0]).toMatchObject({
    locator: 'fieldData/main-image', fileId: placementId, assetId: null, url: placementUrl, alt: 'Revised cover',
  })
})

it.each(['wrong-image-name', 'wrong-image-host', 'wrong-image-alt'] as const)(
  'reports a staged image mismatch for %s', async outcome => {
    const { app } = await setup([], outcome)
    const response = await app.inject({ method: 'POST', url: route, payload: { ...request, images: [
      { slug: 'main-image', assetId: imageId, alt: '' },
    ] } })
    expect(response.statusCode).toBe(502)
    expect(response.json().error.details.mismatched).toContain('main-image')
  },
)
