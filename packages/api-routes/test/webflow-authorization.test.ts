import { Writable } from 'node:stream'
import Fastify, { type InjectOptions } from 'fastify'
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, auditLog, projects, users } from '@canonry/canonry-db'
import { WEBFLOW_LIVE_READ_SCOPE, WEBFLOW_PUBLISH_SCOPE, WEBFLOW_WRITE_SCOPE, type WebflowConnectionRecord } from '@canonry/canonry-contracts'
import { hashApiKey } from '../src/auth.js'
import { useSharedRouteFixture } from './route-fixture.js'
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

afterEach(() => {
  vi.useRealTimers()
  provider.mockReset()
})

async function setup(embedProjectTabs?: readonly string[]) {
  const db = createTestDatabase()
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
  const initial: WebflowConnectionRecord = {
    projectId: 'site-id', siteId, token: 'webflow-site-secret-test-value',
    createdAt: new Date().toISOString(), updatedAt: at, lastReadAt: null, lastWriteAt: null,
    mappedCollection: collection.id, collectionMapping: { collectionId: collection.id, fields: {} }, writeScopeLastUsedAt: {},
  }
  let connection = initial
  const markRead = vi.fn()
  const app = Fastify()
  await app.register(apiRoutes, {
    db, skipAuth: false, embedProjectTabs,
    webflowConnectionStore: {
      get: name => name === 'site' ? connection : undefined,
      set: (_name, next) => { connection = next }, markRead, remove: () => false,
    },
  })
  function reset() {
    connection = structuredClone(initial)
    markRead.mockClear()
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
  }
  function send(credential: Credential, method: InjectOptions['method'], url: string, payload?: InjectOptions['payload'],
    extraHeaders?: Record<string, string>) {
    const headers = sessionHeaders.get(credential) ?? { authorization: 'Bearer cnry_webflow_' + credential }
    return app.inject({ method, url, payload, headers: { ...headers, ...extraHeaders } })
  }
  return { app, db, reset, send, markRead, get connection() { return connection }, audit: () => db.select().from(auditLog).all() }
}

it('refuses Webflow calls through the embed tab policy, even with a full key', async () => {
  const { send, app, db, reset } = await setup(['overview'])
  onTestFinished(async () => {
    try { await app.close() } finally { db.$client.close() }
  })
  reset()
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

describe('Webflow grants and stored evidence', () => {
  let fixture: Awaited<ReturnType<typeof setup>>
  beforeAll(async () => { fixture = await setup() })
  useSharedRouteFixture(() => fixture)
  beforeEach(() => { fixture.reset() })

  it.each([
    ['viewer', false, false, false, false],
    ['read', false, false, false, false],
    ['live', true, false, false, false],
    ['write', true, true, false, false],
    ['sync', false, false, true, false],
    ['publish', false, false, false, true],
  ] as const)('enforces independent Webflow grants for %s at HTTP ingress', async (credential, read, write, sync, publish) => {
    const { send } = fixture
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

  it('checks a Webflow credential from doctor only for instance administrators', async () => {
    const { send, markRead } = fixture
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
    const { send } = fixture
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
    const response = await fixture.send('write', 'POST', api + '/webflow/assets/upload', upload)
    expect(response.statusCode, response.body).toBe(200)
    expect(response.json()).toMatchObject({ id: assetId, hostedUrl, width: 1, height: 1, size: image.length })
    expect(response.body).not.toMatch(/test-private-policy|webflow-site-secret-test-value/)
    expect(fixture.connection.writeScopeLastUsedAt['assets:write']).toEqual(expect.any(String))
    expect(fixture.audit()).toContainEqual(expect.objectContaining({ action: 'webflow.asset-uploaded', entityId: assetId }))
  })

  it('withdraws the live item with a publish-only key, retains its draft, and audits the change once', async () => {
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
})

const SITE_ID = 'abcdef0123456789abcdef01'
const TOKEN = 'webflow-canary-token-1626'
const OTHER_TOKEN = 'other-project-webflow-token'
const PROJECT_ID = 'project-id'
const OTHER_PROJECT_ID = 'other-project-id'
const BASE = '/prefix/api/v1/projects/test/webflow'
const NOW = '2026-01-01T00:00:00.000Z'
const expiry = '2025-12-15T14:00:00.000Z'
const primary = {
  id: 'site-locale-en', cmsLocaleId: 'cms-locale-en', displayName: 'English',
  tag: 'en-US', subdirectory: '', enabled: true,
}
const secondary = {
  id: 'site-locale-es', cmsLocaleId: 'cms-locale-es', displayName: 'Spanish',
  tag: 'es-MX', subdirectory: 'es', enabled: true,
}

function record(projectId = PROJECT_ID, token = TOKEN): WebflowConnectionRecord {
  return {
    projectId, siteId: SITE_ID, token, createdAt: NOW, updatedAt: NOW,
    lastReadAt: null, lastWriteAt: null, mappedCollection: null, writeScopeLastUsedAt: {},
  }
}

async function buildApp() {
  const db = createTestDatabase()
  for (const { id, name } of [{ id: PROJECT_ID, name: 'test' }, { id: OTHER_PROJECT_ID, name: 'other' }]) {
    db.insert(projects).values({
      id, name, displayName: name, canonicalDomain: `${name}.example`,
      country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW,
    }).run()
  }

  const credentials = new Map<string, WebflowConnectionRecord>()
  const logs: string[] = []
  const app = Fastify({
    logger: { stream: new Writable({ write(chunk: Buffer, _encoding, callback) { logs.push(chunk.toString()); callback() } }) },
  })
  const seedKey = (name: string, scopes: string[], projectId?: string) => {
    const token = `cnry_${name}`
    db.insert(apiKeys).values({
      id: name, name, keyHash: hashApiKey(token), keyPrefix: token.slice(0, 9), scopes, projectId, createdAt: NOW,
    }).run()
    return { authorization: `Bearer ${token}` }
  }
  const admin = seedKey('test-webflow-root', ['*'])
  await app.register(apiRoutes, {
    db, routePrefix: '/prefix/api/v1',
    webflowConnectionStore: {
      get: (name) => credentials.get(name),
      set: (name, value) => { credentials.set(name, value) },
      remove: (name) => credentials.delete(name),
      markRead: (name, expected, lastReadAt) => {
        const current = credentials.get(name)
        if (current?.projectId !== expected.projectId || current.token !== expected.token || current.createdAt !== expected.createdAt) return
        credentials.set(name, { ...current, lastReadAt })
      },
    },
  })
  return { app, admin, credentials, seedKey, logs, db }
}

function providerSite(overrides: Record<string, unknown> = {}) {
  return { id: SITE_ID, displayName: 'Test site', shortName: 'test-site', customDomains: [], ...overrides }
}

function connectProbe(site = providerSite(), collectionResponse = Response.json({ collections: [] })) {
  provider.mockImplementation(async (url) => {
    if (url.pathname === `/v2/sites/${SITE_ID}`) return Response.json(site)
    if (url.pathname === `/v2/sites/${SITE_ID}/collections`) return collectionResponse.clone()
    return new Response(null, { status: 404 })
  })
}

describe('Webflow connections and project isolation under a base path', () => {
  let fixture: Awaited<ReturnType<typeof buildApp>>
  beforeAll(async () => { fixture = await buildApp() })
  useSharedRouteFixture(() => fixture)
  beforeEach(() => {
    fixture.credentials.clear()
    fixture.logs.length = 0
  })

  it('connects with read scopes and returns domain and locale evidence without the credential', async () => {
    const { app, admin, credentials, logs } = fixture
    connectProbe(providerSite({
      displayName: `Test site ${TOKEN}`,
      lastPublished: expiry,
      customDomains: [
        { id: 'domain-a', url: 'www.example.test', lastPublished: expiry },
        { id: 'domain-b', url: 'alt.example.test', lastPublished: null },
      ],
      locales: { primary, secondary: [secondary] },
    }))
    const response = await app.inject({
      method: 'POST', url: `${BASE}/connect`, headers: admin, payload: { siteId: SITE_ID.toUpperCase(), token: TOKEN },
    })

    expect(response.statusCode).toBe(200)
    expect(response.headers['x-canonry-access']).toBe('write')
    expect(response.body).not.toContain(TOKEN)
    expect(logs.join('')).not.toContain(TOKEN)
    expect(response.json()).toMatchObject({
      status: 'connected',
      connected: true,
      projectName: 'test',
      siteId: SITE_ID,
      webflowDomain: 'test-site.webflow.io',
      customDomains: [
        { id: 'domain-a', host: 'www.example.test', lastPublished: expiry },
        { id: 'domain-b', host: 'alt.example.test', lastPublished: null },
      ],
      publication: { status: 'reported_published', lastPublished: expiry, delivery: 'unverified' },
      domainSelection: { status: 'ambiguous', selectedHost: null },
      locales: { primary, secondary: [secondary] },
      mappedCollection: null,
      reads: expect.arrayContaining([
        { resource: 'site', requiredScope: 'sites:read', status: 'verified' },
        { resource: 'collections', requiredScope: 'cms:read', status: 'verified' },
        { resource: 'pages', requiredScope: 'pages:read', status: 'unverified' },
        { resource: 'assets', requiredScope: 'assets:read', status: 'unverified' },
      ]),
      nextRead: { resource: 'collections', requiredScope: 'cms:read' },
      writeScopes: expect.arrayContaining([{ scope: 'cms:write', status: 'unverified', lastUsedAt: null }]),
    })
    expect(credentials.get('test')).toMatchObject({ projectId: PROJECT_ID, siteId: SITE_ID, token: TOKEN, mappedCollection: null })
    expect(provider.mock.calls.map(([url, init]) =>
      [url.pathname, new Headers(init?.headers).get('Authorization'), init?.redirect],
    )).toEqual([
      [`/v2/sites/${SITE_ID}`, `Bearer ${TOKEN}`, 'error'],
      [`/v2/sites/${SITE_ID}/collections`, `Bearer ${TOKEN}`, 'error'],
    ])
  })

  it('rotates the snapshot connection identity on each site switch, including back to a previous site', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime('2026-01-02T00:00:00.000Z')
    const { app, admin, credentials } = fixture
    credentials.set('test', record())
    const otherSiteId = '111111111111111111111111'
    provider.mockImplementation(async url => {
      if (url.pathname.endsWith('/collections')) return Response.json({ collections: [] })
      return Response.json(providerSite({ id: url.pathname.split('/').at(-1) }))
    })
    const connect = async (siteId: string, token: string) => {
      const response = await app.inject({ method: 'POST', url: BASE + '/connect', headers: admin, payload: { siteId, token } })
      expect(response.statusCode).toBe(200)
      return credentials.get('test')?.createdAt
    }
    const secondSite = await connect(otherSiteId, OTHER_TOKEN)
    const reconnected = await connect(SITE_ID, TOKEN)
    expect(new Set([NOW, secondSite, reconnected]).size).toBe(3)
    expect(await connect(SITE_ID, OTHER_TOKEN)).toBe(reconnected)
  })

  it('audits created asset metadata when storage upload cannot be confirmed', async () => {
    const { app, admin, credentials, db } = fixture
    credentials.set('test', record())
    const id = '660d907ab9e91e3e9f56385e'
    const publicId = `${SITE_ID}/${id}_sample.png`
    const form = { key: publicId, bucket: 'webflow-prod-assets', Policy: 'private-storage-policy' }
    provider.mockImplementation(async (url, init) => {
      if (url.hostname === 'api.webflow.com' && url.pathname === `/v2/sites/${SITE_ID}/assets` && init?.method === 'POST') {
        return Response.json({ id, uploadUrl: 'https://s3.amazonaws.com/webflow-prod-assets', uploadDetails: form })
      }
      if (url.hostname === 's3.amazonaws.com' && init?.method === 'POST') return new Response(null, { status: 503 })
      return new Response(null, { status: 404 })
    })
    const response = await app.inject({ method: 'POST', url: BASE + '/assets/upload', headers: admin, payload: {
      fileName: 'sample.png', dataBase64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
    } })
    expect(response.statusCode).toBe(502)
    expect(response.json()).toMatchObject({ error: { code: 'UNKNOWN_OUTCOME', details: { assetId: id } } })
    expect(response.body).not.toContain(form.Policy)
    expect(db.select({ action: auditLog.action, id: auditLog.entityId }).from(auditLog).all()).toEqual([
      { action: 'webflow.asset-metadata-created', id },
    ])
    expect(credentials.get('test')?.lastWriteAt).toBeNull()
  })

  it('a collection scope denial leaves storage untouched and redacts the provider diagnostic', async () => {
    const { app, admin, credentials, logs } = fixture
    connectProbe(providerSite(), Response.json({ code: 'missing_scopes', message: TOKEN }, { status: 403 }))
    const response = await app.inject({
      method: 'POST', url: `${BASE}/connect`, headers: admin, payload: { siteId: SITE_ID, token: TOKEN },
    })

    expect(response.statusCode).toBe(403)
    expect(response.json()).toMatchObject({ error: { code: 'FORBIDDEN', details: { kind: 'scope' } } })
    expect(response.body).not.toContain(TOKEN)
    expect(logs.join('')).not.toContain(TOKEN)
    expect(credentials.size).toBe(0)
  })

  it('refuses a returned site identity that does not match the requested site', async () => {
    const { app, admin, credentials } = fixture
    connectProbe(providerSite({ id: 'fedcba0123456789fedcba01' }))
    const response = await app.inject({
      method: 'POST', url: `${BASE}/connect`, headers: admin, payload: { siteId: SITE_ID, token: TOKEN },
    })

    expect(response.statusCode).toBe(502)
    expect(credentials.size).toBe(0)
    expect(provider).toHaveBeenCalledTimes(1)
  })

  it('only an authorized live read reaches Webflow and reports a site without custom domains or collections', async () => {
    const { app, admin, credentials, seedKey } = fixture
    const readOnly = seedKey('test-webflow-read', ['read'])
    const projectRead = seedKey('test-webflow-live', ['webflow.read-live'], PROJECT_ID)
    credentials.set('test', record())
    connectProbe(providerSite({ lastPublished: null, locales: null }))
    const refused = await Promise.all([
      app.inject({ method: 'GET', url: `${BASE}/status`, headers: readOnly }),
      app.inject({ method: 'GET', url: `${BASE}/status`, headers: { ...admin, 'x-canonry-stored-only': 'true' } }),
      app.inject({ method: 'GET', url: `${BASE.replace('/test/', '/other/')}/status`, headers: projectRead }),
      app.inject({ method: 'DELETE', url: `${BASE}/disconnect`, headers: projectRead }),
    ])
    expect(refused.map(response => [response.statusCode, response.json().error.code])).toEqual([
      [403, 'FORBIDDEN'], [403, 'STORED_ONLY_REFUSED'], [403, 'FORBIDDEN'], [403, 'FORBIDDEN'],
    ])
    expect(provider).not.toHaveBeenCalled()
    const response = await app.inject({ method: 'GET', url: `${BASE}/status`, headers: projectRead })

    expect(response.statusCode).toBe(200)
    expect(response.headers['x-canonry-access']).toBe('live')
    expect(response.json()).toMatchObject({
      status: 'connected', customDomains: [], collectionCount: 0, webflowDomain: 'test-site.webflow.io',
      publication: { status: 'reported_unpublished', lastPublished: null, delivery: 'unverified' },
      domainSelection: { status: 'unavailable', selectedHost: null },
      locales: { primary: null, secondary: [] },
      lastReadAt: expect.any(String),
    })
    expect(credentials.get('test')?.lastReadAt).toEqual(response.json().lastReadAt)
  })

  it('disconnects idempotently without dialing providers or clearing another project', async () => {
    const { app, admin, credentials } = fixture
    // A project recreated under an old name must not read Webflow with the deleted project's token.
    credentials.set('test', record('deleted-project-id'))
    expect((await app.inject({ method: 'GET', url: `${BASE}/status`, headers: admin })).json().connected).toBe(false)
    expect(provider).not.toHaveBeenCalled()
    credentials.set('test', record())
    credentials.set('other', record(OTHER_PROJECT_ID, OTHER_TOKEN))

    for (let attempt = 0; attempt < 2; attempt++) {
      expect((await app.inject({ method: 'DELETE', url: `${BASE}/disconnect`, headers: admin })).statusCode).toBe(204)
    }
    const response = await app.inject({ method: 'GET', url: `${BASE}/status`, headers: admin })
    expect(response.json()).toEqual({ status: 'not_connected', connected: false, projectName: 'test' })
    expect(credentials.get('test')).toBeUndefined()
    expect(credentials.get('other')?.token).toBe(OTHER_TOKEN)
    expect(provider).not.toHaveBeenCalled()
  })

  it('refuses path-shaped site IDs and malformed JSON without echoing credential text', async () => {
    const { app, admin, logs } = fixture
    const badId = await app.inject({
      method: 'POST', url: `${BASE}/connect`, headers: admin, payload: { siteId: 'https://invalid.example/v2', token: TOKEN },
    })
    const badJson = await app.inject({
      method: 'POST', url: `${BASE}/connect`, headers: { ...admin, 'Content-Type': 'application/json' },
      payload: `{"token":"${TOKEN}", broken}`,
    })
    expect([badId.statusCode, badJson.statusCode]).toEqual([400, 400])
    expect(badId.body + badJson.body + logs.join('')).not.toContain(TOKEN)
    expect(provider).not.toHaveBeenCalled()
  })

  it('item release requires the isolated publish grant and the correct project', async () => {
    const { app, seedKey } = fixture
    const releasePath = BASE + '/items/reviewed-item/publish'
    const release = seedKey('webflow-release-project', [WEBFLOW_PUBLISH_SCOPE], PROJECT_ID)
    const connectionOnly = seedKey('webflow-connection-only', [WEBFLOW_WRITE_SCOPE], PROJECT_ID)
    const liveOnly = seedKey('webflow-live-only', [WEBFLOW_LIVE_READ_SCOPE], PROJECT_ID)
    const payload = { expectedUpdated: NOW }

    for (const headers of [connectionOnly, liveOnly]) {
      const denied = await app.inject({ method: 'POST', url: releasePath, headers, payload })
      expect(denied.statusCode).toBe(403)
    }
    const wrongProject = await app.inject({ method: 'POST', url: releasePath.replace('/test/', '/other/'), headers: release, payload })
    expect(wrongProject.statusCode).toBe(403)
    const otherMutation = await app.inject({ method: 'DELETE', url: BASE + '/disconnect', headers: release })
    expect(otherMutation.statusCode).toBe(403)
    const stored = await app.inject({ method: 'POST', url: releasePath, headers: { ...release, 'x-canonry-stored-only': 'true' }, payload })
    expect(stored.statusCode).toBe(403)
    const allowed = await app.inject({ method: 'POST', url: releasePath, headers: release, payload })
    expect(allowed.json()).toMatchObject({ error: { code: 'INTEGRATION_NOT_CONNECTED' } })
    expect(provider).not.toHaveBeenCalled()
  })

  it('blocks overlapping metadata writes from two projects connected to the same Webflow site', async () => {
    const { app, admin, credentials } = fixture
    credentials.set('test', record())
    credentials.set('other', record(OTHER_PROJECT_ID, OTHER_TOKEN))
    let page = { id: 'page-id', siteId: SITE_ID, title: 'Page', slug: 'page', seo: { title: 'Original', description: 'Original description' } }
    const firstPut = Promise.withResolvers<void>()
    const releaseFirst = Promise.withResolvers<void>()
    const puts: string[] = []
    provider.mockImplementation(async (url, init) => {
      if (url.pathname === `/v2/sites/${SITE_ID}`) return Response.json(providerSite({ locales: { primary } }))
      if (url.pathname === `/v2/sites/${SITE_ID}/pages`) {
        return Response.json({ pages: [page], pagination: { total: 1, offset: 0, limit: 100 } })
      }
      if (url.pathname !== '/v2/pages/page-id') return new Response(null, { status: 404 })
      if (init?.method === 'PUT') {
        const bearer = new Headers(init.headers).get('authorization')
        puts.push(url.pathname)
        if (bearer === `Bearer ${TOKEN}`) {
          firstPut.resolve()
          await releaseFirst.promise
        }
        const edited = JSON.parse(String(init.body)) as { seo: typeof page.seo }
        page = { ...page, seo: edited.seo }
      }
      return Response.json(page)
    })

    const first = app.inject({ method: 'POST', url: `${BASE}/page-meta`, headers: admin,
      payload: { pages: [{ page: page.id, description: 'First reviewed description' }] } })
    const reachedWrite = await Promise.race([firstPut.promise.then(() => true), first.then(() => false)])
    expect(reachedWrite).toBe(true)
    try {
      const concurrent = await app.inject({ method: 'POST', url: BASE.replace('/test/', '/other/') + '/page-meta', headers: admin,
        payload: { pages: [{ page: page.id, seoTitle: 'Second reviewed title' }] } })
      expect(concurrent.statusCode).toBe(409)
      expect(concurrent.json()).toMatchObject({ error: { code: 'OPERATION_IN_PROGRESS' } })
    } finally {
      releaseFirst.resolve()
      await first
    }
    expect((await first).json()).toMatchObject({
      rows: [{ status: 'updated', after: { seoTitle: 'Original', description: 'First reviewed description' } }],
    })
    expect(puts).toEqual(['/v2/pages/page-id'])
  })
})
