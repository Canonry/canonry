import Fastify, { type InjectOptions } from 'fastify'
import { afterEach, expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, auditLog, projects, users } from '@canonry/canonry-db'
import type { WebflowConnectionRecord } from '@canonry/canonry-contracts'
import { hashApiKey } from '../src/auth.js'
import { apiRoutes } from '../src/index.js'
import { createUserSession, USER_SESSION_COOKIE_NAME } from '../src/user-session.js'

const provider = vi.hoisted(() => vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>())
vi.mock('../src/guarded-fetch.js', async (load) => {
  const original = await load<typeof import('../src/guarded-fetch.js')>()
  return { ...original, createGuardedFetch: (options?: Parameters<typeof original.createGuardedFetch>[0]) =>
    options?.honorErrorRedirect ? provider : original.createGuardedFetch(options) }
})

const at = '2026-12-01T00:00:00.000Z'
const siteId = '6258612d1ee792848f805dcf'
const sitePath = '/v2/sites/' + siteId
const assetId = '660d907ab9e91e3e9f56385e'
const key = siteId + '/' + assetId + '_image.png'
const hostedUrl = 'https://cdn.prod.website-files.com/' + key
const signedUrl = 'https://s3.amazonaws.com/webflow-prod-assets/' + key
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==', 'base64')
const upload = { fileName: 'image.png', dataBase64: image.toString('base64') }
const collection = { id: 'blog', displayName: 'Blog', singularName: 'Post', slug: 'blog', fields: [] }
const staged = { id: 'entry', isDraft: true, isArchived: false, cmsLocaleId: 'primary', lastUpdated: at,
  createdOn: at, lastPublished: at, fieldData: { name: 'Article', slug: 'article' } }
const itemPath = '/v2/collections/blog/items/entry'
const api = '/api/v1/projects/site'
const authCases = {
  root: ['*'], read: ['read'], live: ['webflow.read-live'], write: ['webflow.write'],
  sync: ['webflow.sync'], publish: ['webflow.publish'],
} as const
type Key = keyof typeof authCases
type Credential = Key | 'viewer' | 'admin'
const doctorPath = api + '/doctor?check=webflow.publish.connection'
const cleanups: Array<() => void | Promise<void>> = []
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  provider.mockReset()
})

async function setup(embedProjectTabs?: readonly string[]) {
  const db = createTestDatabase()
  cleanups.push(() => { db.$client.close() })
  db.insert(projects).values({ id: 'site-id', name: 'site', displayName: 'Site', canonicalDomain: 'site.example.com',
    country: 'US', language: 'en', createdAt: at, updatedAt: at }).run()
  for (const [name, scopes] of Object.entries(authCases)) {
    const bearer = 'cnry_webflow_' + name
    db.insert(apiKeys).values({
      id: name, name, keyHash: hashApiKey(bearer), keyPrefix: bearer.slice(0, 9), scopes: [...scopes], createdAt: at,
    }).run()
  }
  const origin = 'http://localhost'
  const sessionHeaders = new Map<string, Record<string, string>>()
  for (const role of ['viewer', 'admin'] as const) {
    db.insert(users).values({ id: role, name: role, nameKey: role, role, passwordHash: 'unused', createdAt: at }).run()
    sessionHeaders.set(role, { host: 'localhost', origin, cookie: USER_SESSION_COOKIE_NAME + '=' + createUserSession(db, role) })
  }
  let connection: WebflowConnectionRecord = {
    projectId: 'site-id', siteId, token: 'webflow-site-secret-test-value',
    createdAt: new Date().toISOString(), updatedAt: at, lastReadAt: null, lastWriteAt: null,
    mappedCollection: collection.id, collectionMapping: { collectionId: collection.id, fields: {} }, writeScopeLastUsedAt: {},
  }
  const markRead = vi.fn()
  const app = Fastify()
  await app.register(apiRoutes, {
    db, skipAuth: false, embedProjectTabs,
    webflowConnectionStore: {
      get: name => name === 'site' ? connection : undefined,
      set: (_name, next) => { connection = next }, markRead, remove: () => false,
    },
  })
  cleanups.push(() => app.close())
  let live = true
  provider.mockImplementation(async (url, init) => {
    const { pathname, searchParams } = url
    const pagination = { offset: Number(searchParams.get('offset')), limit: Number(searchParams.get('limit')), total: 0 }
    if (url.href === hostedUrl) return new Response(new Uint8Array(image))
    if (url.href === signedUrl) return new Response(null, { status: 201 })
    if (pathname === sitePath) return Response.json({
      id: siteId, customDomains: [{ id: 'custom', url: 'site.example.com' }],
      locales: { primary: { id: 'primary', cmsLocaleId: 'primary' } },
    })
    if (pathname === sitePath + '/collections') return Response.json({ collections: [collection] })
    if (pathname === sitePath + '/pages') return Response.json({ pages: [], pagination })
    if (pathname === sitePath + '/assets' && init?.method === 'POST') return Response.json({
      id: assetId, uploadUrl: signedUrl, uploadDetails: { key, bucket: 'webflow-prod-assets', Policy: 'test-private-policy' },
    })
    if (pathname === '/v2/assets/' + assetId) return Response.json({
      id: assetId, siteId, hostedUrl, contentType: 'image/png', originalFileName: upload.fileName, size: image.length,
    })
    if (pathname === '/v2/collections/blog') return Response.json(collection)
    if (pathname === '/v2/collections/blog/items/live') return Response.json({ items: [], pagination })
    if (pathname === itemPath) return Response.json(staged)
    if (pathname === itemPath + '/live' && init?.method === 'DELETE') {
      live = false
      return new Response(null, { status: 204 })
    }
    if (pathname === itemPath + '/live' && live) return Response.json({ ...staged, isDraft: false })
    return new Response(null, { status: 404 })
  })
  function send(credential: Credential, method: InjectOptions['method'], url: string, payload?: InjectOptions['payload'],
    extraHeaders?: Record<string, string>) {
    const headers = sessionHeaders.get(credential) ?? { authorization: 'Bearer cnry_webflow_' + credential }
    return app.inject({ method, url, payload, headers: { ...headers, ...extraHeaders } })
  }
  return { send, markRead, get connection() { return connection }, audit: () => db.select().from(auditLog).all() }
}

it.each([
  ['viewer', false, false, false, false],
  ['read', false, false, false, false],
  ['live', true, false, false, false],
  ['write', true, true, false, false],
  ['sync', false, false, true, false],
  ['publish', false, false, false, true],
] as const)('enforces independent Webflow grants for %s at HTTP ingress', async (credential, read, write, sync, publish) => {
  const { send } = await setup()
  const path = api + '/webflow'
  expect((await send(credential, 'GET', path + '/seo-context')).statusCode).toBe(200)

  const cases = [
    { method: 'GET', suffix: '/status', admitted: read },
    { method: 'POST', suffix: '/page-meta/preview', payload: { pages: [] }, admitted: write },
    { method: 'POST', suffix: '/assets/upload', payload: { fileName: '../image.png', dataBase64: upload.dataBase64 }, admitted: write },
    { method: 'POST', suffix: '/sync', payload: { full: 'invalid' }, admitted: sync },
    { method: 'POST', suffix: '/items/entry/unpublish', payload: { unexpected: true }, admitted: publish },
  ] as const
  for (const request of cases) {
    const { method, suffix, admitted } = request
    const before = provider.mock.calls.length
    const response = await send(credential, method, path + suffix, 'payload' in request ? request.payload : undefined)
    expect(response.statusCode, response.body).toBe(admitted ? (method === 'GET' ? 200 : 400) : 403)
    if (!admitted) {
      expect(response.json()).toMatchObject({ error: { code: 'FORBIDDEN' } })
      expect(provider.mock.calls.length).toBe(before)
    }
  }
})

it('refuses Webflow calls through the embed tab policy, even with a full key', async () => {
  const { send } = await setup(['overview'])
  const embed = { 'x-canonry-embed-tabs': 'overview,webflow' }
  expect((await send('root', 'GET', api, undefined, embed)).statusCode).toBe(200)
  for (const suffix of ['/status', '/seo-context']) {
    const read = await send('root', 'GET', api + '/webflow' + suffix, undefined, embed)
    expect(read.statusCode).toBe(403)
    expect(read.json().error.message).toMatch(/configured embed tabs/)
  }
  const uploadResponse = await send('root', 'POST', api + '/webflow/assets/upload', upload, embed)
  expect(uploadResponse.statusCode).toBe(403)
  expect(uploadResponse.json().error.message).toMatch(/embed mode/)
  expect(provider).not.toHaveBeenCalled()
})

it('checks a Webflow credential from doctor only for instance administrators', async () => {
  const { send, markRead } = await setup()
  for (const credential of ['viewer', 'read', 'live', 'write', 'sync', 'publish'] as const) {
    const response = await send(credential, 'GET', doctorPath)
    expect(response.statusCode).toBe(200)
    expect(response.json().checks).toMatchObject([{ status: 'skipped', code: 'webflow.publish.restricted' }])
  }
  expect(provider).not.toHaveBeenCalled()
  expect(markRead).not.toHaveBeenCalled()
  const response = await send('admin', 'GET', doctorPath)
  expect(response.statusCode).toBe(200)
  expect(response.json().checks).toMatchObject([{ status: 'ok', code: 'webflow.publish.connection-ok' }])
  expect(provider).toHaveBeenCalledTimes(2)
  expect(markRead).toHaveBeenCalledTimes(1)
})

it('collects a snapshot with a sync-only key and reads it through a viewer session', async () => {
  const { send } = await setup()
  const synced = await send('sync', 'POST', api + '/webflow/sync', { full: false })
  expect(synced.statusCode, synced.body).toBe(200)
  const { snapshot } = synced.json<{ snapshot: { id: string; status: string } }>()
  expect(snapshot.status, synced.body).toBe('completed')
  provider.mockClear()
  const evidence = await send('viewer', 'GET', api + '/webflow/seo-context?snapshot=' + snapshot.id)
  expect(evidence.statusCode, evidence.body).toBe(200)
  expect(evidence.json()).toMatchObject({ snapshot: { id: snapshot.id } })
  expect(provider).not.toHaveBeenCalled()
})

it('returns verified upload evidence and records Webflow asset activity and audit', async () => {
  const fixture = await setup()
  const response = await fixture.send('write', 'POST', api + '/webflow/assets/upload', upload)
  expect(response.statusCode, response.body).toBe(200)
  expect(response.json()).toMatchObject({ id: assetId, hostedUrl, width: 1, height: 1, size: image.length })
  expect(response.body).not.toMatch(/test-private-policy|webflow-site-secret-test-value/)
  expect(fixture.connection.writeScopeLastUsedAt['assets:write']).toEqual(expect.any(String))
  expect(fixture.audit()).toContainEqual(expect.objectContaining({ action: 'webflow.asset-uploaded', entityId: assetId }))
})

it('withdraws the live item with a publish-only key, retains its draft, and audits the change once', async () => {
  const fixture = await setup()
  const url = api + '/webflow/items/entry/unpublish'
  const response = await fixture.send('publish', 'POST', url, {})
  expect(response.statusCode, response.body).toBe(200)
  expect(response.json()).toMatchObject({
    itemId: 'entry', previous: { itemId: 'entry' }, current: null, staged: { itemId: 'entry' },
    submission: 'accepted', unpublished: true,
  })
  expect((await fixture.send('publish', 'POST', url, {})).json()).toMatchObject({ submission: 'already-absent', unpublished: true })
  expect(provider.mock.calls.filter(([, init]) => init?.method === 'DELETE').map(([target]) => target.pathname)).toEqual([itemPath + '/live'])
  expect(fixture.audit().filter(row => row.entityId === 'entry').map(row => row.action)).toEqual([
    'webflow.item_unpublish_requested', 'webflow.draft-unpublished',
  ])
})
