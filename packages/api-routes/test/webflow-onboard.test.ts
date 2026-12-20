import Fastify from 'fastify'
import { afterEach, expect, test, vi } from 'vitest'
import type { WebflowConnectionRecord } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, projects } from '@canonry/canonry-db'
import recording from '../../integration-webflow/test/fixtures/disposable-site.json' with { type: 'json' }
import { apiRoutes, hashApiKey } from '../src/index.js'

const providerFetch = vi.hoisted(() => vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>())
vi.mock('../src/guarded-fetch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/guarded-fetch.js')>()
  return {
    ...actual,
    createGuardedFetch: (options?: Parameters<typeof actual.createGuardedFetch>[0]) =>
      options?.honorErrorRedirect ? providerFetch : actual.createGuardedFetch(options),
  }
})

const project = 'webflow-blog'
const projectId = 'webflow-blog-project'
const now = '2026-12-07T12:00:00.000Z'
const token = 'safe-webflow+onboard/test-canary='
const url = `/prefix/api/v1/projects/${project}/webflow/onboard`
const providerCollection = `/v2/collections/${recording.collection.id}`
const providerFields = providerCollection + '/fields'
const reference = recording.createField
// Simulate a second response using the captured create-field shape.
const structuredData = { ...reference, id: '000000000000000000000052', slug: 'canonry-structured-data', displayName: 'Canonry Structured Data' }
const startingFields = recording.collection.fields.filter(field => field.slug !== 'canonry-reference')
const image = { id: '000000000000000000000051', slug: 'main-image', type: 'Image', displayName: 'Main Image', isRequired: false, isEditable: true }
let closeApp: (() => Promise<void>) | undefined

afterEach(async () => {
  await closeApp?.()
  closeApp = undefined
  providerFetch.mockReset()
})

async function client() {
  const db = createTestDatabase()
  db.insert(projects).values({
    id: projectId, name: project, canonicalDomain: 'blog.example', displayName: 'Blog', country: 'US', language: 'en',
    createdAt: now, updatedAt: now,
  }).run()
  function addKey(name: string, scopes: string[]) {
    const key = `cnry_${name}`
    db.insert(apiKeys).values({
      id: name, name, keyHash: hashApiKey(key), keyPrefix: key.slice(0, 9), scopes,
      createdAt: now,
    }).run()
    return { authorization: `Bearer ${key}` }
  }
  const headers = addKey('onboard-owner', ['*'])
  const readHeaders = addKey('onboard-read', ['read', 'webflow.read-live'])
  let connection: WebflowConnectionRecord | undefined = {
    projectId, siteId: recording.site.id, token, createdAt: now, updatedAt: now,
    lastReadAt: null, lastWriteAt: null, writeScopeLastUsedAt: {}, mappedCollection: null,
  }
  const app = Fastify()
  await app.register(apiRoutes, {
    db, routePrefix: '/prefix/api/v1', webflowConnectionStore: {
      get: name => name === project ? connection : undefined,
      set: (name, value) => { if (name === project) connection = value },
      remove: () => false,
      markRead: () => {},
    },
  })
  closeApp = async () => { await app.close(); db.$client.close() }
  return { app, headers, readHeaders, readConnection: () => connection }
}

function installProvider(options: {
  fields?: Array<{ id: string; slug: string; type: string; displayName: string; isRequired: boolean; isEditable: boolean }>;
  site?: object
  empty?: boolean
  onCreate?: () => never
} = {}) {
  let fields = [...(options.fields ?? startingFields)]
  const requests: Array<{ method: string; path: string; body?: unknown }> = []
  providerFetch.mockImplementation(async (target, init) => {
    const method = init?.method ?? 'GET'
    const path = target.pathname
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined
    requests.push({ method, path, body })
    expect(init?.redirect).toBe('error')
    expect(new Headers(init?.headers).get('authorization')).toBe(`Bearer ${token}`)
    if (path === '/v2/sites/' + recording.site.id) return Response.json(options.site ?? recording.site)
    if (path === '/v2/sites/' + recording.site.id + '/collections') {
      return Response.json(options.empty ? { collections: [] } : recording.collections)
    }
    if (path === providerCollection) return Response.json({ ...recording.collection, fields })
    if (method === 'POST' && path === providerFields) {
      options.onCreate?.()
      const next = (body as { displayName: string }).displayName === structuredData.displayName ? structuredData : reference
      if (fields.some(field => field.slug === next.slug)) return new Response(null, { status: 409 })
      fields = [...fields, next]
      return Response.json(next)
    }
    throw new Error('Unexpected Webflow operation')
  })
  return requests
}

test('previews matching fields without a write and then creates and verifies the caller reference once', async () => {
  const requests = installProvider({ fields: [...startingFields, image] })
  const { app, headers, readConnection } = await client()
  const preview = await app.inject({ method: 'GET', url, headers })
  expect(preview.statusCode).toBe(200)
  expect(preview.json()).toMatchObject({
    status: 'ready', collection: { id: recording.collection.id }, missingRequired: [],
    templateBinding: 'unverified',
    fieldsToCreate: [{ field: 'reference', slug: 'canonry-reference', type: 'PlainText' }],
    createdFields: [],
    mappings: expect.arrayContaining([
      { field: 'title', status: 'inferred', target: expect.objectContaining({ slug: 'name' }), candidates: [] },
      { field: 'slug', status: 'inferred', target: expect.objectContaining({ slug: 'slug' }), candidates: [] },
      { field: 'body', status: 'inferred', target: expect.objectContaining({ slug: 'post-body' }), candidates: [] },
      { field: 'summary', status: 'inferred', target: expect.objectContaining({ slug: 'summary' }), candidates: [] },
      { field: 'coverImage', status: 'inferred', target: expect.objectContaining({ slug: 'main-image' }), candidates: [] },
    ]),
  })
  expect(requests.every(request => request.method === 'GET')).toBe(true)
  expect(readConnection()?.mappedCollection).toBeNull()

  const apply = () => app.inject({ method: 'POST', url, headers, payload: { apply: true } })
  const first = await apply()
  const second = await apply()
  expect([first.statusCode, second.statusCode]).toEqual([200, 200])
  expect(first.json()).toMatchObject({
    status: 'applied', createdFields: [{ field: 'reference', id: reference.id, slug: reference.slug, type: 'PlainText' }],
  })
  expect(second.json()).toMatchObject({ status: 'applied', createdFields: [] })
  expect(requests.filter(request => request.method === 'POST')).toEqual([{
    method: 'POST', path: providerFields,
    body: { displayName: 'Canonry Reference', type: 'PlainText', isRequired: false },
  }])
  const createdAt = requests.findIndex(request => request.method === 'POST')
  expect(requests[createdAt + 1]).toMatchObject({ method: 'GET', path: providerCollection })
  expect(readConnection()).toMatchObject({
    mappedCollection: recording.collection.id,
    writeScopeLastUsedAt: { 'cms:write': expect.any(String) },
    collectionMapping: { collectionId: recording.collection.id, fields: {
      reference: { id: reference.id, slug: reference.slug, type: 'PlainText' },
    } },
  })
  expect(preview.body + first.body + second.body).not.toContain(token)
})

test('serializes competing applies and adds structured data only when requested', async () => {
  const requests = installProvider()
  const { app, headers } = await client()
  const apply = () => app.inject({ method: 'POST', url, headers, payload: { apply: true, structuredData: true } })
  const results = await Promise.all([apply(), apply()])
  expect(results.map(result => result.statusCode)).toEqual([200, 200])
  expect(results.flatMap(result => result.json().createdFields as Array<{ slug: string }>).map(created => created.slug))
    .toEqual(['canonry-structured-data', 'canonry-reference'])
  expect(requests.filter(request => request.method === 'POST').map(request => request.body)).toEqual([
    { displayName: 'Canonry Structured Data', type: 'PlainText', isRequired: false },
    { displayName: 'Canonry Reference', type: 'PlainText', isRequired: false },
  ])
})

test('reports a missing required body and performs no field writes on apply', async () => {
  const requests = installProvider({ fields: startingFields.filter(field => field.slug !== 'post-body') })
  const { app, headers } = await client()
  const blocked = await app.inject({ method: 'POST', url, headers, payload: { apply: true } })
  expect(blocked.statusCode).toBe(200)
  expect(blocked.json()).toMatchObject({ status: 'blocked', missingRequired: ['body'], createdFields: [] })
  expect(requests.every(request => request.method === 'GET')).toBe(true)
})

test('keeps localized field identity, unknown types, and unresolved SEO candidates in a read-only plan', async () => {
  const variants = [
    { id: 'field-a', slug: 'seo-title', type: 'PlainText', displayName: 'SEO Title' },
    { id: 'field-b', slug: 'meta-title', type: 'PlainText', displayName: 'Meta Title' },
    { id: 'field-c', slug: 'post-author', type: 'Reference', displayName: 'Author', metadata: { collectionId: 'authors-collection' } },
    { id: 'field-d', slug: 'tags', type: 'MultiReference', displayName: 'Tags', metadata: { collectionId: 'tags-collection' } },
    { id: 'field-e', slug: 'future-field', type: 'FutureType', displayName: 'Future Field' },
  ].map(field => ({ ...field, isRequired: false, isEditable: true }))
  const localized = { ...recording.site, locales: { ...recording.site.locales, secondary: [
    { id: 'site-es', cmsLocaleId: 'cms-es', tag: 'es-MX', subdirectory: 'es', enabled: true },
  ] } }
  const requests = installProvider({ fields: [...startingFields, ...variants], site: localized })
  const { app, headers } = await client()
  const preview = await app.inject({ method: 'GET', url, headers })
  expect(preview.statusCode).toBe(200)
  expect(preview.json()).toMatchObject({
    status: 'ready', templateBinding: 'unverified',
    locales: { secondary: [expect.objectContaining({ id: 'site-es', cmsLocaleId: 'cms-es', tag: 'es-MX', subdirectory: 'es' })] },
    fields: expect.arrayContaining([
      expect.objectContaining({ id: 'field-c', slug: 'post-author', type: 'Reference', editable: true, required: false, referenceCollectionId: 'authors-collection' }),
      expect.objectContaining({ id: 'field-d', slug: 'tags', type: 'MultiReference', referenceCollectionId: 'tags-collection' }),
      expect.objectContaining({ id: 'field-e', type: 'FutureType' }),
    ]),
    mappings: expect.arrayContaining([
      { field: 'seoTitle', status: 'ambiguous', target: null, candidates: [expect.objectContaining({ id: 'field-a' }), expect.objectContaining({ id: 'field-b' })] },
      { field: 'imageAlt', status: 'absent', target: null, candidates: [] },
    ]),
  })
  const explicit = await app.inject({ method: 'GET', url: url + '?map=seoTitle%3Dmeta-title', headers })
  expect(explicit.json().mappings).toContainEqual({
    field: 'seoTitle', status: 'explicit', target: expect.objectContaining({ id: 'field-b', slug: 'meta-title' }), candidates: [],
  })
  expect(requests.every(request => request.method === 'GET')).toBe(true)
})

test('refuses an incompatible mapping and cannot read or mutate a collection outside the connected site', async () => {
  const requests = installProvider()
  const { app, headers, readHeaders } = await client()
  const denied = await app.inject({ method: 'POST', url, headers: readHeaders, payload: { apply: true } })
  expect(denied.statusCode).toBe(403)
  expect(requests).toEqual([])
  const foreign = '000000000000000000000099'
  const invalidCollection = await app.inject({ method: 'POST', url, headers, payload: { apply: true, collection: foreign } })
  expect(invalidCollection.statusCode).toBe(404)
  expect(requests.every(request => !request.path.includes(foreign))).toBe(true)
  const mismatch = await app.inject({ method: 'GET', url: url + '?map=body%3Dsummary', headers })
  expect(mismatch.statusCode).toBe(400)
  expect(mismatch.json().error).toMatchObject({ details: { field: 'body', expectedTypes: ['RichText'] } })
  expect(requests.every(request => request.method === 'GET')).toBe(true)
})

test('keeps a field that Webflow marks read-only in evidence but excludes it from draft mappings', async () => {
  const fields = startingFields.map(field => field.slug === 'post-body' ? { ...field, isEditable: false } : field)
  const requests = installProvider({ fields })
  const { app, headers, readConnection } = await client()
  const apply = await app.inject({ method: 'POST', url, headers, payload: { apply: true } })
  expect(apply.statusCode).toBe(200)
  expect(apply.json()).toMatchObject({
    status: 'blocked', missingRequired: ['body'],
    fields: expect.arrayContaining([expect.objectContaining({ slug: 'post-body', editable: false })]),
  })
  expect(readConnection()?.mappedCollection).toBeNull()
  const override = await app.inject({ method: 'GET', url: url + '?map=body%3Dpost-body', headers })
  expect(override.statusCode).toBe(400)
  expect(requests.every(request => request.method === 'GET')).toBe(true)
})

test('redacts the percent-encoded site credential from onboarding evidence', async () => {
  const encoded = encodeURIComponent(token)
  const fields = startingFields.map(field => ({ ...field, helpText: encoded }))
  installProvider({ fields })
  const { app, headers } = await client()
  const preview = await app.inject({ method: 'GET', url, headers })
  expect(preview.statusCode).toBe(200)
  expect(preview.body).not.toContain(encoded)
  expect(preview.json().fields[0]).toMatchObject({ helpText: '[REDACTED]' })
})

test('guides the operator to Designer on a connected site without collections', async () => {
  const requests = installProvider({ empty: true })
  const { app, headers } = await client()
  const result = await app.inject({ method: 'GET', url, headers })
  expect(result.statusCode).toBe(200)
  expect(result.json()).toMatchObject({
    status: 'designer_required', collection: null, fields: [],
    missingRequired: ['title', 'slug', 'body', 'reference'],
    guidance: expect.stringContaining('Designer'),
  })
  expect(requests.map(request => request.path)).not.toContain(providerCollection)
})

test('reloads the collection after an uncertain write, preserves the unknown result, and saves no mapping', async () => {
  const requests = installProvider({ onCreate() { throw new Error(`Transport disconnected after send: ${token}`) } })
  const { app, headers, readConnection } = await client()
  const result = await app.inject({ method: 'POST', url, headers, payload: { apply: true } })
  expect(result.statusCode).toBe(502)
  expect(result.json().error.code).toBe('UNKNOWN_OUTCOME')
  expect(result.body).not.toContain(token)
  expect(requests.filter(request => request.method === 'POST')).toHaveLength(1)
  expect(requests.at(-1)).toMatchObject({ method: 'GET', path: providerCollection })
  expect(readConnection()?.mappedCollection).toBeNull()
})
