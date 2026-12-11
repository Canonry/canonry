import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import { sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { apiKeys, createClient, migrate, projects } from '@canonry/canonry-db'
import { indexNowKeyPreview } from '@canonry/canonry-contracts'
import { INDEXNOW_ENDPOINT, IndexNowApiError } from '@canonry/canonry-integration-indexnow'
import { createServer } from '../src/server.js'
import { ApiClient } from '../src/client.js'
import { invokeCli, parseJsonOutput } from './cli-test-utils.js'

// `canonry indexnow` against a real local server: the key is saved in the
// config file the server was started with, key files and sitemaps come from a
// site served on loopback, and IndexNow answers with its captured responses.

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'integration-indexnow', 'test', 'fixtures')
const KEY = '7c1f0e9b2d4a4c6e8f1a3b5d7e9f0a2c'
const PREVIEW = indexNowKeyPreview(KEY)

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
const providerMessage = (name: string) => (JSON.parse(captured(name).body) as { message: string }).message

interface CliErrorEnvelope { code: string; message: string; details?: Record<string, unknown> }
/** The JSON error line `--format json` writes to stderr. */
function errorOf(stderr: string): CliErrorEnvelope {
  const line = stderr.split('\n').find((candidate) => candidate.startsWith('{"error"'))
  expect(line, stderr).toBeDefined()
  return (JSON.parse(line!) as { error: CliErrorEnvelope }).error
}

// The operator's site, on loopback: key files and sitemaps by path.
const files = new Map<string, { status: number; body: string; type?: string }>()
let site: http.Server
let siteOrigin: string
const page = (slug: string) => `${siteOrigin}/${slug}`
const keyLocation = () => `${siteOrigin}/indexnow-key.txt`
const serveKey = (content = KEY) => files.set('/indexnow-key.txt', { status: 200, body: content })

const realFetch = globalThis.fetch
let indexNowRequests: Array<{ host: string; key: string; keyLocation?: string; urlList: string[] }>
let indexNowAnswers: Array<() => Response>

let tmpDir: string
let configPath: string
let client: ApiClient
let db: ReturnType<typeof createClient>
let projectId: string
let close: () => Promise<void>

const savedKeys = () => (parse(fs.readFileSync(configPath, 'utf8')) as { indexnow?: { keys?: unknown[] } }).indexnow?.keys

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
  vi.stubEnv('CANONRY_TELEMETRY_DISABLED', '1')
  vi.stubEnv('CANONRY_DISABLE_UPDATE_CHECK', '1')
  vi.stubEnv('CANONRY_NO_AUTO_SKILLS_SYNC', '1')
  // The CLI reaches the local server through fetch too: only IndexNow's endpoint is answered here.
  vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    if (url !== INDEXNOW_ENDPOINT) return realFetch(input, init)
    indexNowRequests.push(JSON.parse(String(init?.body)) as (typeof indexNowRequests)[number])
    return (indexNowAnswers.shift() ?? (() => new Response(null, { status: 200 })))()
  })

  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-indexnow-cli-'))
  vi.stubEnv('CANONRY_CONFIG_DIR', tmpDir)
  const dbPath = path.join(tmpDir, 'data.db')
  configPath = path.join(tmpDir, 'config.yaml')
  db = createClient(dbPath)
  migrate(db)
  const apiKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
  db.insert(apiKeys).values({
    id: crypto.randomUUID(),
    name: 'test',
    keyHash: crypto.createHash('sha256').update(apiKey).digest('hex'),
    keyPrefix: apiKey.slice(0, 8),
    createdAt: new Date().toISOString(),
  }).run()
  // The site's own domain is its loopback address, so its key file is a real fetch.
  projectId = crypto.randomUUID()
  const now = new Date().toISOString()
  db.insert(projects).values({ id: projectId, name: 'local', displayName: 'Local', canonicalDomain: '127.0.0.1', country: 'US', language: 'en', providers: [], locations: [], createdAt: now, updatedAt: now }).run()

  const config = { apiUrl: 'http://127.0.0.1:0', database: dbPath, apiKey, providers: {} }
  fs.writeFileSync(configPath, JSON.stringify(config), 'utf8')
  const app = await createServer({ config: config as Parameters<typeof createServer>[0]['config'], db, logger: false, configPath })
  await app.listen({ host: '127.0.0.1', port: 0 })
  const serverUrl = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`
  fs.writeFileSync(configPath, JSON.stringify({ ...config, apiUrl: serverUrl }), 'utf8')
  config.apiUrl = serverUrl
  close = () => app.close()
  client = new ApiClient(serverUrl, apiKey)
})

afterEach(async () => {
  await close()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  fs.rmSync(tmpDir, { recursive: true, force: true })
  expect(indexNowAnswers).toHaveLength(0)
})

describe('canonry indexnow set-key and status', () => {
  it('saves the key in config.yaml, never in the database, and shows it only masked', async () => {
    const saved = await invokeCli(['indexnow', 'set-key', 'local', KEY, '--key-location', keyLocation()])

    expect(saved.exitCode).toBeUndefined()
    expect(saved.stdout).toBe([
      `Saved IndexNow key ${PREVIEW} for local.`,
      `The site must serve the key, and nothing else, at ${keyLocation()}`,
      'Check it with "canonry doctor --project local --check indexnow.key-file".',
    ].join('\n'))
    expect(savedKeys()).toEqual([{ projectId, key: KEY, keyLocation: keyLocation(), createdAt: expect.any(String), updatedAt: expect.any(String) }])
    for (const file of fs.readdirSync(tmpDir).filter((name) => name !== 'config.yaml')) {
      expect(fs.readFileSync(path.join(tmpDir, file)).includes(KEY), file).toBe(false)
    }

    const status = await invokeCli(['indexnow', 'status', 'local'])
    const updatedAt = (savedKeys()![0] as { updatedAt: string }).updatedAt
    expect(status.stdout).toBe([
      `IndexNow key: ${PREVIEW}`,
      `Key file: ${keyLocation()}`,
      `Custom key location: ${keyLocation()}`,
      `Saved: ${updatedAt}`,
      'Last submission: none',
      'Check the key file with "canonry doctor --project local --check indexnow.key-file".',
    ].join('\n'))
    const json = await invokeCli(['indexnow', 'status', 'local', '--format', 'json'])
    expect(parseJsonOutput(json.stdout)).toEqual(await client.indexNowStatus('local'))
    expect(json.stdout).not.toContain(KEY)
  })

  it('refuses a key IndexNow would refuse, and saves nothing', async () => {
    const result = await invokeCli(['indexnow', 'set-key', 'local', 'short', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(errorOf(result.stderr)).toMatchObject({
      code: 'VALIDATION_ERROR',
      message: 'An IndexNow key is 8 to 128 characters: letters, digits and dashes.',
      details: expect.objectContaining({ reason: 'invalid-indexnow-key' }),
    })
    expect(savedKeys()).toBeUndefined()
  })

  it('removes the key once, and forgets it when the project is deleted', async () => {
    await invokeCli(['indexnow', 'set-key', 'local', KEY])

    expect((await invokeCli(['indexnow', 'remove-key', 'local'])).stdout).toBe('Removed the IndexNow key for local.')
    expect((await invokeCli(['indexnow', 'remove-key', 'local'])).stdout).toBe('local had no IndexNow key.')
    expect(savedKeys()).toEqual([])

    await invokeCli(['indexnow', 'set-key', 'local', KEY])
    expect(savedKeys()).toHaveLength(1)
    const failed = () => expect(client.deleteProject('local')).rejects.toMatchObject({ code: 'INTERNAL_ERROR' })
    const stillConfigured = async () => {
      expect((await client.indexNowStatus('local')).configured).toBe(true)
      expect(savedKeys()).toMatchObject([{ projectId, key: KEY }])
    }
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('config write failed') })
    await failed()
    await stillConfigured()
    db.run(sql.raw("CREATE TRIGGER refuse_delete BEFORE DELETE ON projects BEGIN SELECT RAISE(ABORT, 'db failure'); END"))
    await failed()
    await stillConfigured()
    db.run(sql.raw('DROP TRIGGER refuse_delete'))
    await client.deleteProject('local')
    expect(savedKeys()).toEqual([])
  })
})

describe('canonry indexnow submit', () => {
  beforeEach(async () => {
    serveKey()
    await client.indexNowSetKey('local', { key: KEY, keyLocation: keyLocation() })
  })

  it('previews the sitemap pages changed since a date, then sends and records them', async () => {
    files.set('/sitemap.xml', {
      status: 200,
      type: 'application/xml',
      body: `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
        <url><loc>${page('new')}</loc><lastmod>2026-12-05</lastmod></url>
        <url><loc>${page('edited')}</loc><lastmod>2026-12-01T09:30:00+00:00</lastmod></url>
        <url><loc>${page('old')}</loc><lastmod>2026-11-02</lastmod></url>
      </urlset>`,
    })
    const args = ['indexnow', 'submit', 'local', '--sitemap-url', `${siteOrigin}/sitemap.xml`, '--since', '2026-12-01']

    const preview = await invokeCli([...args, '--dry-run'])

    expect(preview.exitCode).toBeUndefined()
    expect(preview.stdout).toBe([
      'IndexNow submission for local (dry run: nothing sent)',
      `Source: ${siteOrigin}/sitemap.xml, changed since 2026-12-01`,
      'Found 3 URLs: 1 unchanged, 2 selected',
      '',
      `127.0.0.1: key file OK (${keyLocation()})`,
      '  Would send: 2 URLs',
      `    ${page('edited')}`,
      `    ${page('new')}`,
      '',
      'Would send 2 URLs. Run again without --dry-run to send.',
    ].join('\n'))
    expect(indexNowRequests).toEqual([])
    expect(await client.indexNowSubmissions('local')).toEqual({ submissions: [] })

    indexNowAnswers.push(() => answer('received-202'))
    const sent = await invokeCli(args)

    expect(sent.exitCode).toBeUndefined()
    expect(sent.stdout).toBe([
      'IndexNow submission for local',
      `Source: ${siteOrigin}/sitemap.xml, changed since 2026-12-01`,
      'Found 3 URLs: 1 unchanged, 2 selected',
      '',
      `127.0.0.1: key file OK (${keyLocation()})`,
      '  Sent 2 URLs: received, key file not checked yet (HTTP 202)',
      '',
      'Sent 2, accepted 2, not sent 0.',
    ].join('\n'))
    expect(indexNowRequests).toEqual([{ host: '127.0.0.1', key: KEY, keyLocation: keyLocation(), urlList: [page('edited'), page('new')] }])

    const [record] = (await client.indexNowSubmissions('local')).submissions
    expect(record).toMatchObject({ urlCount: 2, httpStatus: 202, outcome: 'pending-key-validation', sitemapUrl: `${siteOrigin}/sitemap.xml`, since: '2026-12-01' })
    expect((await invokeCli(['indexnow', 'submissions', 'local'])).stdout).toBe([
      `${record!.submittedAt}  127.0.0.1  2 URLs  received, key file not checked yet (HTTP 202)`,
      `  From sitemap ${siteOrigin}/sitemap.xml since 2026-12-01`,
    ].join('\n'))
    expect((await invokeCli(['indexnow', 'status', 'local'])).stdout)
      .toContain(`Last submission: ${record!.submittedAt}, 127.0.0.1, 2 URLs, received, key file not checked yet (HTTP 202)`)
  })

  it('exits 1 and sends nothing when the site serves another key', async () => {
    serveKey('0000aaaa1111bbbb')

    const result = await invokeCli(['indexnow', 'submit', 'local', page('a'), page('b'), '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(parseJsonOutput(result.stdout)).toMatchObject({ summary: { selected: 2, sent: 0, notSent: 2 }, hosts: [{ keyFile: { ok: false, problem: 'different-content' } }] })
    const problem = { code: 'INDEXNOW_KEY_FILE_FAILED', exitCode: 1, host: '127.0.0.1', url: null, urlCount: 2, error: 'The key file does not hold exactly the key: it must contain the key and nothing else.' }
    expect(errorOf(result.stderr)).toEqual({
      code: 'INDEXNOW_SUBMIT_INCOMPLETE',
      message: `2 of 2 URLs were not accepted: 127.0.0.1: INDEXNOW_KEY_FILE_FAILED: ${problem.error}`,
      details: { project: 'local', dryRun: false, summary: { found: 2, unchanged: 0, withoutLastmod: 0, rejected: 0, selected: 2, sent: 0, accepted: 0, notSent: 2 }, problems: [problem] },
    })
    expect(indexNowRequests).toEqual([])
  })

  it('exits 1 with IndexNow\'s own words when it refuses the request', async () => {
    indexNowAnswers.push(() => answer('url-not-on-host-422'))

    const result = await invokeCli(['indexnow', 'submit', 'local', page('a')])

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toContain(`  Sent 1 URL: rejected (HTTP 422): ${providerMessage('url-not-on-host-422')}`)
    expect(result.stdout.split('\n').at(-1)).toBe('Sent 1, accepted 0, not sent 0.')
    // The server runs in this process, so its log lines share stderr here.
    expect(result.stderr.split('\n')).toContain('Error: 1 of 1 URL was not accepted (1 INDEXNOW_REJECTED).')
  })

  it('exits 2, to try again later, when IndexNow stays busy', async () => {
    const indexNow = await import('@canonry/canonry-integration-indexnow')
    // What the client throws once its retries of a 429 run out.
    vi.spyOn(indexNow, 'submitIndexNow').mockRejectedValueOnce(new IndexNowApiError(429, 'TooManyRequests', providerMessage('too-many-requests-429')))

    const result = await invokeCli(['indexnow', 'submit', 'local', page('a'), '--format', 'json'])

    expect(result.exitCode).toBe(2)
    expect(errorOf(result.stderr).details).toMatchObject({
      problems: [{ code: 'INDEXNOW_SUBMIT_FAILED', exitCode: 2, host: '127.0.0.1', urlCount: 1, error: `HTTP 429: ${providerMessage('too-many-requests-429')}` }],
    })
    expect((await client.indexNowSubmissions('local')).submissions).toMatchObject([{ httpStatus: 429, outcome: 'rate-limited' }])
  })

  it('sends the project\'s pages and exits 1 for the URL it refused', async () => {
    const result = await invokeCli(['indexnow', 'submit', 'local', page('a'), 'https://elsewhere.test/page', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(indexNowRequests.map((request) => request.urlList)).toEqual([[page('a')]])
    expect(errorOf(result.stderr)).toMatchObject({
      code: 'INDEXNOW_SUBMIT_INCOMPLETE',
      message: '1 of 2 URLs was not accepted: https://elsewhere.test/page: INDEXNOW_URL_REJECTED: Not on one of the project\'s domains (127.0.0.1).',
      details: { problems: [{ code: 'INDEXNOW_URL_REJECTED', exitCode: 1, host: null, url: 'https://elsewhere.test/page', urlCount: 1 }] },
    })
  })

  it('asks for URLs or the sitemap when given neither', async () => {
    const result = await invokeCli(['indexnow', 'submit', 'local', '--format', 'json'])

    expect(result.exitCode).toBe(1)
    expect(errorOf(result.stderr)).toMatchObject({ code: 'VALIDATION_ERROR', details: expect.objectContaining({ reason: 'indexnow-no-urls' }) })
    expect(indexNowRequests).toEqual([])
  })
})
