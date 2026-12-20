import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import Fastify from 'fastify'
import { afterEach, expect, test, vi } from 'vitest'
import { WEBFLOW_LIVE_READ_SCOPE, WEBFLOW_PUBLISH_SCOPE, WEBFLOW_WRITE_SCOPE, type WebflowConnectionRecord } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, auditLog, projects } from '@canonry/canonry-db'
import { apiRoutes, hashApiKey } from '../src/index.js'

const fetchWebflow = vi.hoisted(() => vi.fn<(url: URL, init?: RequestInit) => Promise<Response>>())
vi.mock('../src/guarded-fetch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/guarded-fetch.js')>()
  return {
    ...actual,
    createGuardedFetch: (options?: Parameters<typeof actual.createGuardedFetch>[0]) =>
      options?.honorErrorRedirect ? fetchWebflow : actual.createGuardedFetch(options),
  }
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

let cleanup: (() => Promise<void>) | undefined

afterEach(async () => {
  vi.useRealTimers()
  await cleanup?.()
  cleanup = undefined
  fetchWebflow.mockReset()
})

async function buildApp() {
  const dir = mkdtempSync(join(tmpdir(), 'webflow-route-'))
  const db = createTestDatabase(join(dir, 'test.db'))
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
  cleanup = async () => {
    await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
  return { app, admin, credentials, seedKey, logs, db }
}

function providerSite(overrides: Record<string, unknown> = {}) {
  return { id: SITE_ID, displayName: 'Test site', shortName: 'test-site', customDomains: [], ...overrides }
}

function connectProbe(site = providerSite(), collectionResponse = Response.json({ collections: [] })) {
  fetchWebflow.mockImplementation(async (url) => {
    if (url.pathname === `/v2/sites/${SITE_ID}`) return Response.json(site)
    if (url.pathname === `/v2/sites/${SITE_ID}/collections`) return collectionResponse.clone()
    return new Response(null, { status: 404 })
  })
}

test('connects with read scopes and returns domain and locale evidence without the credential', async () => {
  const { app, admin, credentials, logs } = await buildApp()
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
  expect(fetchWebflow.mock.calls.map(([url, init]) =>
    [url.pathname, new Headers(init?.headers).get('Authorization'), init?.redirect],
  )).toEqual([
    [`/v2/sites/${SITE_ID}`, `Bearer ${TOKEN}`, 'error'],
    [`/v2/sites/${SITE_ID}/collections`, `Bearer ${TOKEN}`, 'error'],
  ])
})

test('rotates the snapshot connection identity on each site switch, including back to a previous site', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime('2026-01-02T00:00:00.000Z')
  const { app, admin, credentials } = await buildApp()
  credentials.set('test', record())
  const otherSiteId = '111111111111111111111111'
  fetchWebflow.mockImplementation(async url => {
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

test('audits created asset metadata when storage upload cannot be confirmed', async () => {
  const { app, admin, credentials, db } = await buildApp()
  credentials.set('test', record())
  const id = '660d907ab9e91e3e9f56385e'
  const publicId = `${SITE_ID}/${id}_sample.png`
  const form = { key: publicId, bucket: 'webflow-prod-assets', Policy: 'private-storage-policy' }
  fetchWebflow.mockImplementation(async (url, init) => {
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

test('a site without custom domains or CMS collections still reports usable authenticated reads', async () => {
  const { app, admin, credentials } = await buildApp()
  credentials.set('test', record())
  connectProbe(providerSite({ lastPublished: null, locales: null }))
  const response = await app.inject({ method: 'GET', url: `${BASE}/status`, headers: admin })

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

test('a collection scope denial leaves storage untouched and redacts the provider diagnostic', async () => {
  const { app, admin, credentials, logs } = await buildApp()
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

test('refuses a returned site identity that does not match the requested site', async () => {
  const { app, admin, credentials } = await buildApp()
  connectProbe(providerSite({ id: 'fedcba0123456789fedcba01' }))
  const response = await app.inject({
    method: 'POST', url: `${BASE}/connect`, headers: admin, payload: { siteId: SITE_ID, token: TOKEN },
  })

  expect(response.statusCode).toBe(502)
  expect(credentials.size).toBe(0)
  expect(fetchWebflow).toHaveBeenCalledTimes(1)
})

test('enforces live-read, write, and project boundaries before dialing Webflow', async () => {
  const { app, admin, credentials, seedKey } = await buildApp()
  const readOnly = seedKey('test-webflow-read', ['read'])
  const projectRead = seedKey('test-webflow-live', ['webflow.read-live'], PROJECT_ID)
  credentials.set('test', record())
  connectProbe()
  const refused = await Promise.all([
    app.inject({ method: 'GET', url: `${BASE}/status`, headers: readOnly }),
    app.inject({ method: 'GET', url: `${BASE}/status`, headers: { ...admin, 'x-canonry-stored-only': 'true' } }),
    app.inject({ method: 'GET', url: `${BASE.replace('/test/', '/other/')}/status`, headers: projectRead }),
    app.inject({ method: 'DELETE', url: `${BASE}/disconnect`, headers: projectRead }),
  ])
  expect(refused.map((response) => response.statusCode)).toEqual([403, 403, 403, 403])
  expect(fetchWebflow).not.toHaveBeenCalled()
  expect((await app.inject({ method: 'GET', url: `${BASE}/status`, headers: projectRead })).statusCode).toBe(200)
})

test('disconnects idempotently without dialing providers or clearing another project', async () => {
  const { app, admin, credentials } = await buildApp()
  credentials.set('test', record())
  credentials.set('other', record(OTHER_PROJECT_ID, OTHER_TOKEN))

  for (let attempt = 0; attempt < 2; attempt++) {
    expect((await app.inject({ method: 'DELETE', url: `${BASE}/disconnect`, headers: admin })).statusCode).toBe(204)
  }
  const response = await app.inject({ method: 'GET', url: `${BASE}/status`, headers: admin })
  expect(response.json()).toEqual({ status: 'not_connected', connected: false, projectName: 'test' })
  expect(credentials.get('test')).toBeUndefined()
  expect(credentials.get('other')?.token).toBe(OTHER_TOKEN)
  expect(fetchWebflow).not.toHaveBeenCalled()
})

test('refuses path-shaped site IDs and malformed JSON without echoing credential text', async () => {
  const { app, admin, logs } = await buildApp()
  const badId = await app.inject({
    method: 'POST', url: `${BASE}/connect`, headers: admin, payload: { siteId: 'https://invalid.example/v2', token: TOKEN },
  })
  const badJson = await app.inject({
    method: 'POST', url: `${BASE}/connect`, headers: { ...admin, 'Content-Type': 'application/json' },
    payload: `{"token":"${TOKEN}", broken}`,
  })
  expect([badId.statusCode, badJson.statusCode]).toEqual([400, 400])
  expect(badId.body + badJson.body + logs.join('')).not.toContain(TOKEN)
  expect(fetchWebflow).not.toHaveBeenCalled()
})

test('item release requires the isolated publish grant and the correct project', async () => {
  const { app, seedKey } = await buildApp()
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
  expect(fetchWebflow).not.toHaveBeenCalled()
})

test('blocks overlapping metadata writes from two projects connected to the same Webflow site', async () => {
  const { app, admin, credentials } = await buildApp()
  credentials.set('test', record())
  credentials.set('other', record(OTHER_PROJECT_ID, OTHER_TOKEN))
  let page = { id: 'page-id', siteId: SITE_ID, title: 'Page', slug: 'page', seo: { title: 'Original', description: 'Original description' } }
  const firstPut = Promise.withResolvers<void>()
  const releaseFirst = Promise.withResolvers<void>()
  const puts: string[] = []
  fetchWebflow.mockImplementation(async (url, init) => {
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
