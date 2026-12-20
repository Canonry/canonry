import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { auditLog, createClient, indexNowSubmissions, projects } from '@canonry/canonry-db'
import {
  indexNowKeyPreview,
  indexNowStatusDtoSchema,
  indexNowSubmitResponseDtoSchema,
  type DoctorReportDto,
  type IndexNowSubmitResponseDto,
} from '@canonry/canonry-contracts'
import { checkIndexNowKeyFile, IndexNowApiError, INDEXNOW_ENDPOINT, submitIndexNow } from '@canonry/canonry-integration-indexnow'
import { apiRoutes } from '../src/index.js'
import type { IndexNowKeyRecord, IndexNowKeyStore } from '../src/indexnow.js'

// The site and IndexNow are real HTTP boundaries here: key files and sitemaps
// come from a local server, and IndexNow answers with its captured responses.
// The client functions are wrapped only so one test can place a second host,
// which a loopback server cannot be, and one can end a request without waiting
// out the client's retries.
vi.mock('@canonry/canonry-integration-indexnow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@canonry/canonry-integration-indexnow')>()
  return { ...actual, checkIndexNowKeyFile: vi.fn(actual.checkIndexNowKeyFile), submitIndexNow: vi.fn(actual.submitIndexNow) }
})
const actualClient = await vi.importActual<typeof import('@canonry/canonry-integration-indexnow')>('@canonry/canonry-integration-indexnow')

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'integration-indexnow', 'test', 'fixtures')
const KEY = '7c1f0e9b2d4a4c6e8f1a3b5d7e9f0a2c'
const PREVIEW = indexNowKeyPreview(KEY)

/** IndexNow's captured answer (`integration-indexnow/test/fixtures`), as fetch hands it over. */
function captured(name: string): { status: number; contentType: string | null; body: string } {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, `${name}.json`), 'utf8')) as { status: number; contentType: string | null; body: string }
}
function answer(name: string): Response {
  const capture = captured(name)
  return new Response(capture.body === '' ? null : capture.body, {
    status: capture.status,
    headers: capture.contentType ? { 'content-type': capture.contentType } : {},
  })
}
function providerMessage(name: string): string {
  return (JSON.parse(captured(name).body) as { message: string }).message
}

// The operator's site: key files and sitemaps, by path.
const files = new Map<string, { status: number; body: string; type?: string }>()
let site: http.Server
let siteOrigin: string
const page = (slug: string) => `${siteOrigin}/${slug}`
const keyLocation = () => `${siteOrigin}/indexnow-key.txt`
const serveKey = (content = KEY) => files.set('/indexnow-key.txt', { status: 200, body: content })

// IndexNow: every request it receives, and the answers it gives in order (200 once they run out).
let indexNowRequests: Array<{ host: string; key: string; keyLocation?: string; urlList: string[] }>
let indexNowAnswers: Array<() => Response>
// Anything else sent through the global fetch. The key file and sitemap reads use the guarded fetch.
let strayFetches: string[]

let app: ReturnType<typeof Fastify>
let db: ReturnType<typeof createClient>
let tmp: string
let keys: Map<string, IndexNowKeyRecord>
const projectIds: Record<string, string> = {}

function keyStore(records: Map<string, IndexNowKeyRecord>): IndexNowKeyStore {
  return {
    get: (projectId) => records.get(projectId),
    set: (record) => { records.set(record.projectId, record) },
    delete: (projectId) => records.delete(projectId),
  }
}

async function buildApp(options: { store?: IndexNowKeyStore } = {}) {
  const instance = Fastify()
  instance.register(apiRoutes, { db, skipAuth: true, allowLoopbackWebhooks: true, ...(options.store ? { indexNowKeyStore: options.store } : {}) })
  await instance.ready()
  return instance
}

const setKey = (project: string, body: Record<string, unknown>) =>
  app.inject({ method: 'PUT', url: `/api/v1/projects/${project}/indexnow`, payload: body })
const submit = (project: string, body: Record<string, unknown>) =>
  app.inject({ method: 'POST', url: `/api/v1/projects/${project}/indexnow/submit`, payload: body })

async function submitted(project: string, body: Record<string, unknown>): Promise<IndexNowSubmitResponseDto> {
  const res = await submit(project, body)
  expect(res.statusCode, res.body).toBe(200)
  const result = indexNowSubmitResponseDtoSchema.parse(res.json())
  // Every URL found is accounted for exactly once, and every selected URL was sent or not.
  const { summary } = result
  expect(summary.found).toBe(summary.unchanged + summary.withoutLastmod + summary.rejected + summary.selected)
  expect(summary.selected).toBe(summary.sent + summary.notSent)
  expect(summary.selected).toBe(result.hosts.reduce((total, host) => total + host.urls.length, 0))
  expect(summary.rejected).toBe(result.rejected.length)
  expect(summary.accepted).toBeLessThanOrEqual(summary.sent)
  return result
}

const storedSubmissions = () => db.select().from(indexNowSubmissions).all()

beforeAll(async () => {
  site = http.createServer((request, response) => {
    const file = files.get(request.url ?? '')
    response.writeHead(file?.status ?? 404, { 'content-type': file?.type ?? 'text/plain' })
    response.end(file?.body ?? 'Not found')
  })
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve))
  siteOrigin = `http://127.0.0.1:${(site.address() as AddressInfo).port}`
})

afterAll(async () => {
  site.closeAllConnections()
  await new Promise<void>((resolve) => site.close(() => resolve()))
})

beforeEach(async () => {
  files.clear()
  indexNowRequests = []
  indexNowAnswers = []
  strayFetches = []
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url !== INDEXNOW_ENDPOINT) {
      strayFetches.push(url)
      throw new TypeError(`fetch failed: no network in this test (${url})`)
    }
    indexNowRequests.push(JSON.parse(String(init?.body)) as (typeof indexNowRequests)[number])
    return (indexNowAnswers.shift() ?? (() => new Response(null, { status: 200 })))()
  }))

  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-indexnow-'))
  db = createTestDatabase(path.join(tmp, 'test.db'))
  const now = '2026-12-01T00:00:00.000Z'
  // `site` is a real site's shape (www and apex); `local` is the loopback server.
  for (const [name, canonicalDomain] of [['site', 'www.site.test'], ['local', '127.0.0.1']] as const) {
    projectIds[name] = crypto.randomUUID()
    db.insert(projects).values({ id: projectIds[name]!, name, displayName: name, canonicalDomain, country: 'US', language: 'en', providers: [], locations: [], createdAt: now, updatedAt: now }).run()
  }
  keys = new Map()
  app = await buildApp({ store: keyStore(keys) })
})

afterEach(async () => {
  await app.close()
  vi.unstubAllGlobals()
  vi.mocked(checkIndexNowKeyFile).mockReset().mockImplementation(actualClient.checkIndexNowKeyFile)
  vi.mocked(submitIndexNow).mockReset().mockImplementation(actualClient.submitIndexNow)
  fs.rmSync(tmp, { recursive: true, force: true })
  expect(strayFetches).toEqual([])
  // Every answer a test queued was asked for.
  expect(indexNowAnswers).toHaveLength(0)
})

describe('IndexNow key', () => {
  it('saves a key, answers with it masked, and audits each change', async () => {
    const first = await setKey('site', { key: KEY })
    expect(first.statusCode).toBe(200)
    expect(indexNowStatusDtoSchema.parse(first.json())).toEqual({
      configured: true,
      keyPreview: PREVIEW,
      keyLocation: null,
      host: 'www.site.test',
      keyFileUrl: `https://www.site.test/${PREVIEW}.txt`,
      updatedAt: expect.any(String),
      lastSubmission: null,
    })
    const saved = keys.get(projectIds.site!)!
    expect(saved).toMatchObject({ key: KEY, keyLocation: null })

    const location = 'https://www.site.test/keys/indexnow.txt'
    const second = await setKey('site', { key: KEY, keyLocation: `${location}#fragment` })
    expect(second.json()).toMatchObject({ keyLocation: location, keyFileUrl: location })
    expect(keys.get(projectIds.site!)).toMatchObject({ keyLocation: location, createdAt: saved.createdAt })

    const audits = db.select().from(auditLog).all().filter((row) => row.entityType === 'indexnow')
    expect(audits.map((row) => row.action)).toEqual(['indexnow.key-set', 'indexnow.key-updated'])
    expect(audits.map((row) => JSON.parse(row.diff ?? '{}'))).toEqual([
      { keyPreview: PREVIEW, keyLocation: null },
      { keyPreview: PREVIEW, keyLocation: location },
    ])
  })

  it.each([
    ['a key IndexNow would refuse', { key: 'short' }, 'invalid-indexnow-key', 'An IndexNow key is 8 to 128 characters: letters, digits and dashes.'],
    ['a key file on another domain', { key: KEY, keyLocation: 'https://elsewhere.test/indexnow.txt' }, 'key-location-off-domain', expect.stringContaining('www.site.test')],
    ['a key file that is not a web address', { key: KEY, keyLocation: 'ftp://www.site.test/indexnow.txt' }, 'invalid-key-location', expect.any(String)],
  ])('refuses %s and keeps what was saved', async (_label, body, reason, message) => {
    const res = await setKey('site', body)

    expect(res.statusCode).toBe(400)
    expect(res.json()).toEqual({ error: { code: 'VALIDATION_ERROR', message, details: { reason } } })
    expect(keys.size).toBe(0)
  })

  it('removes the key once, and audits only the removal that happened', async () => {
    await setKey('site', { key: KEY })
    const remove = () => app.inject({ method: 'DELETE', url: '/api/v1/projects/site/indexnow' })

    expect((await remove()).json()).toEqual({ removed: true })
    expect((await remove()).json()).toEqual({ removed: false })
    expect((await app.inject({ method: 'GET', url: '/api/v1/projects/site/indexnow' })).json()).toMatchObject({ configured: false, keyPreview: null, keyFileUrl: null })
    expect(db.select().from(auditLog).all().filter((row) => row.action === 'indexnow.key-removed')).toHaveLength(1)
  })

  it('reports no key, and refuses to save or send, where the deployment keeps no keys', async () => {
    await app.close()
    app = await buildApp()

    expect((await app.inject({ method: 'GET', url: '/api/v1/projects/site/indexnow' })).json()).toMatchObject({ configured: false })
    for (const res of [await setKey('site', { key: KEY }), await submit('site', { urls: ['https://www.site.test/'] })]) {
      expect(res.statusCode).toBe(400)
      expect(res.json().error.details).toEqual({ reason: 'indexnow-store-unavailable' })
    }
  })
})

describe('IndexNow submit', () => {
  beforeEach(async () => {
    serveKey()
    await setKey('local', { key: KEY, keyLocation: keyLocation() })
  })

  it.each([
    ['no key is saved', 'site', { urls: ['https://www.site.test/'] }, 'INTEGRATION_NOT_CONNECTED', 'indexnow-key-not-set'],
    ['URLs and a sitemap are both given', 'local', { urls: ['https://x.test/'], sitemap: true }, 'VALIDATION_ERROR', 'indexnow-two-sources'],
    ['nothing is given to send', 'local', { urls: [] }, 'VALIDATION_ERROR', 'indexnow-no-urls'],
  ])('refuses when %s', async (_label, project, body, code, reason) => {
    const res = await submit(project, body)

    expect(res.statusCode).toBe(400)
    expect(res.json().error).toMatchObject({ code, details: expect.objectContaining({ reason }) })
    expect(indexNowRequests).toEqual([])
  })

  it('rejects misspelled dry-run and key location fields before any effect', async () => {
    const urls = [page('new')]
    const bad = await submit('local', { urls, dry_run: true })
    expect(bad.json().error).toMatchObject({ code: 'VALIDATION_ERROR' })
    const badKey = await setKey('local', { key: KEY, key_location: page('other.txt') })
    expect(badKey.json().error).toMatchObject({ code: 'VALIDATION_ERROR', details: { reason: 'invalid-indexnow-key' } })
    const preview = await submitted('local', { urls, dryRun: true })
    expect(preview.hosts[0]!.keyFile.ok).toBe(true)
    expect(indexNowRequests).toEqual([])
    expect(storedSubmissions()).toEqual([])
  })

  it('keeps a custom key inside its directory in both preview and recorded batches', async () => {
    const keyLocation = page('catalog/key.txt')
    files.set('/catalog/key.txt', { status: 200, body: KEY })
    await setKey('local', { key: KEY, keyLocation })
    const allowed = page('catalog/sale/shoes?size=9')
    const outside = [page('help/faq'), page('catalogue/shoes'), page('catalog/../help'), page('catalog/%2e%2e%2fhelp')]
    const urls = [...outside, allowed]
    for (const dryRun of [true, false]) {
      const result = await submitted('local', { urls, dryRun })
      expect(result.rejected.map(item => item.reason)).toEqual(outside.map(() => 'outside-key-directory'))
      expect(result.hosts[0]!.urls).toEqual([allowed])
    }
    expect(indexNowRequests).toEqual([{ host: '127.0.0.1', key: KEY, keyLocation, urlList: [allowed] }])
    expect(storedSubmissions()).toMatchObject([{ urls: [allowed] }])
  })

  it('stops if the key is removed during verification and permits a fresh submission', async () => {
    const urls = [page('new')]
    vi.mocked(checkIndexNowKeyFile).mockImplementationOnce(async (...args) => {
      const check = await actualClient.checkIndexNowKeyFile(...args)
      keys.delete(projectIds.local!)
      return check
    })
    const refused = await submit('local', { urls })
    expect(refused.json().error).toMatchObject({ code: 'VALIDATION_ERROR', details: { reason: 'indexnow-context-changed', sent: 0 } })
    expect(indexNowRequests).toEqual([])
    expect(storedSubmissions()).toEqual([])
    await setKey('local', { key: KEY, keyLocation: keyLocation() })
    expect((await submitted('local', { urls })).summary.accepted).toBe(1)
  })

  it('stops after an accepted batch if the project drops its domain', async () => {
    const urls = Array.from({ length: 10_001 }, (_, index) => page(`p${index}`))
    indexNowAnswers.push(() => {
      db.update(projects).set({ canonicalDomain: 'elsewhere.test' }).where(eq(projects.id, projectIds.local!)).run()
      return answer('received-202')
    })
    const refused = await submit('local', { urls })
    expect(refused.json().error).toMatchObject({ code: 'VALIDATION_ERROR', details: { reason: 'indexnow-context-changed', sent: 10_000 } })
    expect(indexNowRequests).toHaveLength(1)
    expect(storedSubmissions()).toMatchObject([{ urlCount: 10_000, httpStatus: 202 }])
  })

  it('preserves a throttle but cancels the retry when the key changes', async () => {
    indexNowAnswers.push(() => {
      const saved = keys.get(projectIds.local!)!
      keys.set(saved.projectId, { ...saved, key: 'replacement-key' })
      return new Response(null, { status: 429, headers: { 'retry-after': '0' } })
    })
    const result = await submitted('local', { urls: [page('new')] })
    expect(indexNowRequests).toHaveLength(1)
    expect(result.summary).toMatchObject({ sent: 1, accepted: 0 })
    expect(storedSubmissions()).toMatchObject([{ httpStatus: 429, outcome: 'rate-limited' }])
  })

  it('previews: checks the key file and refuses what it cannot send, then sends and records nothing', async () => {
    const result = await submitted('local', {
      dryRun: true,
      urls: [page('rooms'), page('rooms#gallery'), page('about'), 'ftp://127.0.0.1/x', 'ftp://127.0.0.1/x', 'https://elsewhere.test/page'],
    })

    expect(result).toMatchObject({ dryRun: true, source: 'urls', sitemapUrl: null, since: null })
    expect(result.summary).toEqual({ found: 4, unchanged: 0, withoutLastmod: 0, rejected: 2, selected: 2, sent: 0, accepted: 0, notSent: 2 })
    expect(result.rejected).toEqual([
      { url: 'ftp://127.0.0.1/x', reason: 'invalid-url', message: expect.any(String) },
      { url: 'https://elsewhere.test/page', reason: 'not-project-domain', message: expect.stringContaining('127.0.0.1') },
    ])
    expect(result.hosts).toEqual([{
      host: '127.0.0.1',
      keyFile: { host: '127.0.0.1', url: keyLocation(), ok: true, httpStatus: 200, problem: null, message: `${keyLocation()} serves the key.` },
      urls: [page('rooms'), page('about')],
      submissions: [],
    }])
    expect(indexNowRequests).toEqual([])
    expect(storedSubmissions()).toEqual([])
  })

  it('sends a host\'s URLs with the saved key and records IndexNow\'s answer', async () => {
    indexNowAnswers.push(() => answer('received-202'))

    const result = await submitted('local', { urls: [page('rooms'), page('about')] })

    expect(indexNowRequests).toEqual([{ host: '127.0.0.1', key: KEY, keyLocation: keyLocation(), urlList: [page('rooms'), page('about')] }])
    expect(result.summary).toEqual({ found: 2, unchanged: 0, withoutLastmod: 0, rejected: 0, selected: 2, sent: 2, accepted: 2, notSent: 0 })
    const record = { id: expect.any(String), submittedAt: expect.any(String), host: '127.0.0.1', source: 'urls', sitemapUrl: null, since: null, urlCount: 2, httpStatus: 202, outcome: 'pending-key-validation', message: null }
    expect(result.hosts[0]!.submissions).toEqual([record])

    const listed = (await app.inject({ method: 'GET', url: '/api/v1/projects/local/indexnow/submissions' })).json()
    expect(listed).toEqual({ submissions: [{ ...result.hosts[0]!.submissions[0], urls: [page('rooms'), page('about')] }] })
    const status = (await app.inject({ method: 'GET', url: '/api/v1/projects/local/indexnow' })).json()
    expect(status.lastSubmission).toEqual(result.hosts[0]!.submissions[0])
    // The saved keyLocation is the key file status names, as the doctor check fetches it.
    expect(status).toMatchObject({ host: '127.0.0.1', keyFileUrl: keyLocation() })
  })

  it.each([
    ['missing', () => files.delete('/indexnow-key.txt'), 404, 'not-found'],
    ['serving another key', () => serveKey('0000aaaa1111bbbb'), 200, 'different-content'],
  ])('sends nothing for a host whose key file is %s', async (_label, breakKeyFile, httpStatus, problem) => {
    breakKeyFile()

    const result = await submitted('local', { urls: [page('rooms'), page('about')] })

    expect(result.hosts[0]!.keyFile).toMatchObject({ ok: false, httpStatus, problem })
    expect(result.summary).toMatchObject({ selected: 2, sent: 0, accepted: 0, notSent: 2 })
    expect(indexNowRequests).toEqual([])
    expect(storedSubmissions()).toEqual([])
  })

  it('records IndexNow\'s refusal with its own message', async () => {
    indexNowAnswers.push(() => answer('url-not-on-host-422'))

    const result = await submitted('local', { urls: [page('rooms')] })

    expect(result.hosts[0]!.submissions).toMatchObject([{ httpStatus: 422, outcome: 'rejected', message: providerMessage('url-not-on-host-422') }])
    expect(result.summary).toMatchObject({ sent: 1, accepted: 0, notSent: 0 })
    expect(storedSubmissions()).toMatchObject([{ httpStatus: 422, outcome: 'rejected', urls: [page('rooms')] }])
  })

  it.each([
    ['rate-limited', new IndexNowApiError(429, 'TooManyRequests', providerMessage('too-many-requests-429')), 429, providerMessage('too-many-requests-429')],
    ['failed', new Error('fetch failed (ECONNRESET calling api.indexnow.org)'), null, 'fetch failed (ECONNRESET calling api.indexnow.org)'],
  ])('records a request that ends %s after the client\'s retries', async (outcome, error, httpStatus, message) => {
    vi.mocked(submitIndexNow).mockRejectedValueOnce(error)

    const result = await submitted('local', { urls: [page('rooms')] })

    expect(result.hosts[0]!.submissions).toMatchObject([{ httpStatus, outcome, message }])
    expect(result.summary).toMatchObject({ sent: 1, accepted: 0 })
  })

  it('accepts 50,000 named pages in five batches within an 8 MiB JSON body', async () => {
    const urls = Array.from({ length: 50_000 }, (_, index) => page(`p${index}`))
    const tooLarge = await submit('local', { urls: [...urls.slice(1), page('x'.repeat(8 * 1024 * 1024))] })
    expect(tooLarge.statusCode).toBe(413)
    expect(tooLarge.json().error.code).toBe('VALIDATION_ERROR')

    const result = await submitted('local', { urls })

    expect(indexNowRequests.map((request) => request.urlList.length)).toEqual(Array(5).fill(10_000))
    expect(indexNowRequests.flatMap((request) => request.urlList)).toEqual(urls)
    expect(result.hosts[0]!.submissions.map((submission) => [submission.urlCount, submission.outcome])).toEqual(Array(5).fill([10_000, 'accepted']))
    expect(result.summary).toMatchObject({ selected: 50_000, sent: 50_000, accepted: 50_000, notSent: 0 })
  })

  it('stops sending a host once IndexNow refuses a request', async () => {
    indexNowAnswers.push(() => answer('url-not-on-host-422'))
    const urls = Array.from({ length: 10_001 }, (_, index) => page(`p${index}`))

    const result = await submitted('local', { urls })

    expect(indexNowRequests).toHaveLength(1)
    expect(result.hosts[0]!.submissions.map((submission) => submission.outcome)).toEqual(['rejected'])
    expect(result.summary).toMatchObject({ selected: 10_001, sent: 10_000, accepted: 0, notSent: 1 })
    expect(storedSubmissions()).toHaveLength(1)
  })

  it('checks and sends each host on its own, with the key file at that host\'s root', async () => {
    await setKey('site', { key: KEY })
    vi.mocked(checkIndexNowKeyFile).mockImplementation(async (url) => url === `https://www.site.test/${KEY}.txt`
      ? { ok: true, httpStatus: 200, problem: null, detail: null }
      : { ok: false, httpStatus: 404, problem: 'not-found', detail: `${url} answered HTTP 404.` })

    const result = await submitted('site', { urls: ['https://www.site.test/a', 'http://site.test/b', 'https://www.site.test/c'] })

    expect(vi.mocked(checkIndexNowKeyFile).mock.calls.map(([url]) => url)).toEqual([`http://site.test/${KEY}.txt`, `https://www.site.test/${KEY}.txt`])
    expect(result.hosts.map((host) => [host.host, host.keyFile.ok, host.keyFile.url, host.urls])).toEqual([
      ['site.test', false, `http://site.test/${PREVIEW}.txt`, ['http://site.test/b']],
      ['www.site.test', true, `https://www.site.test/${PREVIEW}.txt`, ['https://www.site.test/a', 'https://www.site.test/c']],
    ])
    expect(result.hosts[0]!.keyFile.message).toBe(`http://site.test/${PREVIEW}.txt answered HTTP 404.`)
    expect(indexNowRequests).toEqual([{ host: 'www.site.test', key: KEY, urlList: ['https://www.site.test/a', 'https://www.site.test/c'] }])
    expect(result.summary).toMatchObject({ selected: 3, sent: 2, accepted: 2, notSent: 1 })
  })

  describe('from the sitemap', () => {
    const sitemap = (urls: string) => files.set('/sitemap.xml', {
      status: 200,
      type: 'application/xml',
      body: `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`,
    })

    it('selects the pages changed on or after since, and counts the rest', async () => {
      sitemap(`
        <url><loc><![CDATA[${page('new#photos')}]]></loc><lastmod><![CDATA[2026-12-05]]></lastmod></url>
        <url><loc>${page('new')}</loc><lastmod>2026-01-01</lastmod></url>
        <url><loc>${page('invalid')}</loc><lastmod>2026-02-30</lastmod></url>
        <url><loc>${page('old#section')}</loc><lastmod>2026-02-30</lastmod></url>
        <url><loc>${page('edited')}</loc><lastmod>2026-12-01T09:30:00+00:00</lastmod></url>
        <url><loc>${page('midnight')}</loc><lastmod>2026-12-01</lastmod></url>
        <url><loc>${page('old')}</loc><lastmod>2026-02-27</lastmod></url>
        <url><loc>${page('undated')}</loc></url>
        <url><loc>https://elsewhere.test/new</loc><lastmod>2026-12-06</lastmod></url>`)

      const result = await submitted('local', { sitemapUrl: `${siteOrigin}/sitemap.xml`, since: '2026-03-01', dryRun: true })

      expect(result).toMatchObject({ source: 'sitemap', sitemapUrl: `${siteOrigin}/sitemap.xml`, since: '2026-03-01' })
      expect(result.summary).toEqual({ found: 7, unchanged: 1, withoutLastmod: 2, rejected: 1, selected: 3, sent: 0, accepted: 0, notSent: 3 })
      expect(result.hosts[0]!.urls).toEqual([page('edited'), page('midnight'), page('new')])
      expect(result.rejected).toEqual([{ url: 'https://elsewhere.test/new', reason: 'not-project-domain', message: expect.any(String) }])
    })

    it('requires the exact approved sitemap selection and records its source', async () => {
      const input = { sitemapUrl: `${siteOrigin}/sitemap.xml`, since: '2026-12-01' }
      const entry = (slug: string) => `<url><loc>${page(slug)}</loc><lastmod>2026-12-05</lastmod></url>`
      sitemap(entry('new'))
      const preview = await submitted('local', { ...input, dryRun: true })
      const missing = await submit('local', input)
      expect(missing.json().error).toMatchObject({ code: 'VALIDATION_ERROR', details: { reason: 'indexnow-approval-required' } })
      const approved = { ...input, approvalDigest: preview.approvalDigest }
      sitemap(entry('other'))
      const changed = await submit('local', approved)
      expect(changed.json().error).toMatchObject({ code: 'VALIDATION_ERROR', details: { reason: 'indexnow-selection-changed' } })
      expect(indexNowRequests).toEqual([])
      expect(storedSubmissions()).toEqual([])
      sitemap(entry('new'))
      // A config edit can replace the key without changing its timestamp or location.
      const saved = keys.get(projectIds.local!)!
      const replacement = 'replacement-key'
      keys.set(saved.projectId, { ...saved, key: replacement })
      serveKey(replacement)
      const rotated = await submit('local', approved)
      expect(rotated.json().error).toMatchObject({ code: 'VALIDATION_ERROR', details: { reason: 'indexnow-selection-changed' } })
      expect(indexNowRequests).toEqual([])
      expect(storedSubmissions()).toEqual([])
      const fresh = await submitted('local', { ...input, dryRun: true })
      const result = await submitted('local', { ...input, approvalDigest: fresh.approvalDigest })
      expect(JSON.stringify([fresh, result, storedSubmissions()])).not.toContain(replacement)

      expect(indexNowRequests.map((request) => request.urlList)).toEqual([[page('new')]])
      expect(storedSubmissions()).toMatchObject([{ source: 'sitemap', sitemapUrl: `${siteOrigin}/sitemap.xml`, since: '2026-12-01', urlCount: 1 }])
      expect(result.summary).toMatchObject({ found: 1, selected: 1, sent: 1, accepted: 1 })
    })

    it('refuses since when the sitemap dates no page', async () => {
      sitemap(`<url><loc>${page('a')}</loc></url><url><loc>${page('b')}</loc></url>`)

      const res = await submit('local', { sitemapUrl: `${siteOrigin}/sitemap.xml`, since: '2026-12-01', dryRun: true })

      expect(res.statusCode).toBe(400)
      expect(res.json().error.details).toEqual({ reason: 'sitemap-without-lastmod', sitemapUrl: `${siteOrigin}/sitemap.xml` })
    })

    it('refuses a sitemap it cannot read', async () => {
      const res = await submit('local', { sitemapUrl: `${siteOrigin}/missing.xml`, dryRun: true })

      expect(res.statusCode).toBe(400)
      expect(res.json().error.details).toEqual({ reason: 'sitemap-unreadable', sitemapUrl: `${siteOrigin}/missing.xml` })
      expect(indexNowRequests).toEqual([])
    })
  })

  it('never answers, records or logs the key itself; only the request to IndexNow carries it', async () => {
    await setKey('site', { key: KEY })
    // www.site.test cannot be reached from here, and its failure quotes the key file URL, key and all.
    vi.mocked(checkIndexNowKeyFile).mockImplementation(async (url, key, opts) => url.startsWith('https://www.site.test/')
      ? { ok: false, httpStatus: null, problem: 'unreachable', detail: `Failed to fetch ${url}` }
      : actualClient.checkIndexNowKeyFile(url, key, opts))
    indexNowAnswers.push(() => answer('url-not-on-host-422'))
    const logged: string[] = []
    const capture = (chunk: string | Uint8Array) => {
      logged.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
      return true
    }
    const out = vi.spyOn(process.stdout, 'write').mockImplementation(capture)
    const err = vi.spyOn(process.stderr, 'write').mockImplementation(capture)
    const answers: string[] = []
    try {
      answers.push((await setKey('site', { key: KEY, keyLocation: `https://www.site.test/${KEY}.txt` })).body)
      answers.push((await app.inject({ method: 'GET', url: '/api/v1/projects/site/indexnow' })).body)
      answers.push((await submit('site', { urls: ['https://www.site.test/a'] })).body)
      answers.push((await submit('local', { urls: [page('rooms')] })).body)
      answers.push((await app.inject({ method: 'GET', url: '/api/v1/projects/local/indexnow/submissions' })).body)
      answers.push((await app.inject({ method: 'GET', url: '/api/v1/projects/site/doctor?check=indexnow.key-file' })).body)
    } finally {
      out.mockRestore()
      err.mockRestore()
    }

    expect(answers.join('\n')).toContain(PREVIEW)
    expect(answers.join('\n')).not.toContain(KEY)
    expect(logged.join('')).not.toContain(KEY)
    expect(JSON.stringify(storedSubmissions())).not.toContain(KEY)
    expect(JSON.stringify(db.select().from(auditLog).all())).not.toContain(KEY)
    expect(indexNowRequests.map((request) => request.key)).toEqual([KEY])
  })
})

describe('indexnow.key-file doctor check', () => {
  const check = async (project: string) => {
    const res = await app.inject({ method: 'GET', url: `/api/v1/projects/${project}/doctor?check=indexnow.key-file` })
    expect(res.statusCode).toBe(200)
    const report = res.json() as DoctorReportDto
    expect(report.checks.map((entry) => entry.id)).toEqual(['indexnow.key-file'])
    return report.checks[0]!
  }

  it('is skipped, with the command to save a key, while no key is saved', async () => {
    expect(await check('local')).toMatchObject({ status: 'skipped', code: 'indexnow.key-file.not-configured', summary: expect.stringContaining('canonry indexnow set-key local <key>') })
  })

  it('passes while the site serves the saved key', async () => {
    serveKey()
    await setKey('local', { key: KEY, keyLocation: keyLocation() })

    expect(await check('local')).toMatchObject({
      status: 'ok',
      code: 'indexnow.key-file.ok',
      details: { host: '127.0.0.1', url: keyLocation(), httpStatus: 200, problem: null },
    })
  })

  it('fails, naming the file to fix, when the site serves another key', async () => {
    serveKey('0000aaaa1111bbbb')
    await setKey('local', { key: KEY, keyLocation: keyLocation() })

    expect(await check('local')).toMatchObject({
      status: 'fail',
      code: 'indexnow.key-file.different-content',
      remediation: `Serve a plain text file at ${keyLocation()} that holds only the saved key, then run \`canonry doctor --project local --check indexnow.key-file\` again.`,
      details: { host: '127.0.0.1', url: keyLocation(), httpStatus: 200, problem: 'different-content' },
    })
  })
})
