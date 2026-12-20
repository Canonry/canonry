import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, citedSourceDetails, createClient, projects, queries, querySnapshots, runs } from '@canonry/canonry-db'
import { createServer } from '../src/server.js'
import { ApiClient } from '../src/client.js'
import { invokeCli, parseJsonOutput } from './cli-test-utils.js'

describe('canonry citations social and source-owners', () => {
  let tmpDir: string
  let origConfigDir: string | undefined
  let origStoredOnly: string | undefined
  let db: ReturnType<typeof createClient>
  let close: () => Promise<void>
  let client: ApiClient
  let projectId: string
  /** One sweep with one answer to the tracked query that cites these links. */
  let seedRun: (createdAt: string, citedUrls: string[]) => void

  beforeEach(async () => {
    origStoredOnly = process.env.CANONRY_STORED_ONLY
    delete process.env.CANONRY_STORED_ONLY
    tmpDir = path.join(os.tmpdir(), `canonry-cli-citation-social-${crypto.randomUUID()}`)
    fs.mkdirSync(tmpDir, { recursive: true })
    origConfigDir = process.env.CANONRY_CONFIG_DIR
    process.env.CANONRY_CONFIG_DIR = tmpDir

    const dbPath = path.join(tmpDir, 'data.db')
    const configPath = path.join(tmpDir, 'config.yaml')
    db = createTestDatabase(dbPath)
    const apiKeyPlain = `cnry_${crypto.randomBytes(16).toString('hex')}`
    db.insert(apiKeys).values({
      id: crypto.randomUUID(), name: 'test', keyHash: crypto.createHash('sha256').update(apiKeyPlain).digest('hex'),
      keyPrefix: apiKeyPlain.slice(0, 8), createdAt: new Date().toISOString(),
    }).run()
    const config = { apiUrl: 'http://localhost:0', publicUrl: 'https://canonry.test', database: dbPath, apiKey: apiKeyPlain, providers: {} }
    fs.writeFileSync(configPath, JSON.stringify(config), 'utf-8')
    const app = await createServer({ config: config as Parameters<typeof createServer>[0]['config'], configPath, db, logger: false })
    await app.listen({ host: '127.0.0.1', port: 0 })
    const addr = app.server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    config.apiUrl = `http://127.0.0.1:${port}`
    fs.writeFileSync(configPath, JSON.stringify(config), 'utf-8')
    close = () => app.close()
    client = new ApiClient(config.apiUrl, apiKeyPlain)
    await client.putProject('test-proj', { displayName: 'Northwind Outfitters', canonicalDomain: 'northwind-outfitters.example', country: 'US', language: 'en' })
    await client.appendCompetitors('test-proj', ['summitgear.example'])

    projectId = db.select().from(projects).all()[0]!.id
    const queryId = crypto.randomUUID()
    db.insert(queries).values({ id: queryId, projectId, query: 'best four season tent', createdAt: '2026-10-01T00:00:00.000Z' }).run()
    seedRun = (createdAt: string, citedUrls: string[]) => {
      const runId = crypto.randomUUID()
      db.insert(runs).values({ id: runId, projectId, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt, finishedAt: createdAt }).run()
      db.insert(querySnapshots).values({
        id: crypto.randomUUID(), runId, queryId, provider: 'openai', citationState: 'not-cited', retrievalStatus: 'retrieved',
        citedDomains: [], citedUrls, captureStatus: 'complete', answerMentioned: true, answerText: 'Northwind Outfitters makes a sturdy tent.',
        rawResponse: JSON.stringify({ model: 'test-model', groundingSources: citedUrls.map((uri) => ({ uri, title: uri.includes('reddit') ? 'Is the Northwind tent worth it? : r/northwind' : '' })), searchQueries: [], apiResponse: {} }),
        createdAt,
      }).run()
    }
    seedRun('2026-10-01T00:00:00.000Z', ['https://www.reddit.com/r/northwind/comments/abc12/is_the_northwind_tent_worth_it/'])
    seedRun('2026-11-01T00:00:00.000Z', [
      'https://www.reddit.com/r/northwind/comments/abc12/?utm_source=openai',
      'https://www.tiktok.com/@summitgear/video/7301234567890123456',
      'https://news.example/review',
    ])
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    await close()
    if (origStoredOnly === undefined) delete process.env.CANONRY_STORED_ONLY
    else process.env.CANONRY_STORED_ONLY = origStoredOnly
    if (origConfigDir === undefined) delete process.env.CANONRY_CONFIG_DIR
    else process.env.CANONRY_CONFIG_DIR = origConfigDir
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('records who owns a community and a channel, then reads the cited posts by owner', async () => {
    const own = await invokeCli(['source-owners', 'set', 'test-proj', 'https://www.reddit.com/r/Northwind/', '--owner', 'own', '--format', 'json'])
    expect(own.exitCode).toBeUndefined()
    expect(parseJsonOutput(own.stdout)).toMatchObject({ pattern: 'reddit.com/r/northwind', owner: 'own', competitorDomain: null })
    const rival = await invokeCli(['source-owners', 'set', 'test-proj', 'tiktok.com/@summitgear', '--owner', 'competitor', '--competitor', 'summitgear.example'])
    expect(rival.stdout).toMatch(/tiktok\.com\/@summitgear is now competitor summitgear\.example/)

    const listed = await invokeCli(['source-owners', 'list', 'test-proj'])
    expect(listed.stdout).toMatch(/reddit\.com\/r\/northwind\s+own/)
    expect(listed.stdout).toMatch(/tiktok\.com\/@summitgear\s+competitor summitgear\.example/)

    const ownPosts = await invokeCli(['citations', 'social', 'test-proj', '--owner', 'own', '--format', 'json'])
    const body = parseJsonOutput(ownPosts.stdout) as { answerTotal: number; posts: Array<{ url: string; title: string | null; answers: number; owner: string }> }
    expect(body.answerTotal).toBe(2)
    expect(body.posts.map((post) => [post.url, post.title, post.answers, post.owner])).toEqual([
      ['https://reddit.com/r/northwind/comments/abc12', 'Is the Northwind tent worth it?', 2, 'own'],
    ])

    const text = await invokeCli(['citations', 'social', 'test-proj', '--competitor', 'summitgear.example'])
    expect(text.stdout).toMatch(/Cited social posts for "test-proj" \(owned by summitgear\.example\)/)
    expect(text.stdout).toMatch(/1 of 2 answers with captured pages cite one of these/)
    expect(text.stdout).toMatch(/TikTok video · @summitgear · owner: competitor summitgear\.example/)
    expect(text.stdout).toMatch(/"best four season tent" \(1\)/)

    // The latest answer cites a post on each platform and of each owner, so it counts under both, and the lines say so.
    const all = await invokeCli(['citations', 'social', 'test-proj'])
    expect(all.stdout).toContain('2 of 2 answers with captured pages cite one of these')
    expect(all.stdout).toContain('By platform (an answer counts once under each): Reddit 1 post in 2 answers · TikTok 1 post in 1 answer')
    expect(all.stdout).toContain('By owner (an answer counts once under each): own 1 post in 2 answers · summitgear.example 1 post in 1 answer')

    const removed = await invokeCli(['source-owners', 'remove', 'test-proj', 'reddit.com/r/northwind', '--format', 'json'])
    expect(parseJsonOutput(removed.stdout)).toEqual({ pattern: 'reddit.com/r/northwind', removed: true })
    const after = await invokeCli(['citations', 'social', 'test-proj', '--owner', 'own', '--format', 'json'])
    expect((parseJsonOutput(after.stdout) as { total: number }).total).toBe(0)
  })

  it('has nothing to look up when no YouTube video is cited', async () => {
    const result = await invokeCli(['citations', 'social-lookup', 'test-proj', '--format', 'json'])
    expect(result.exitCode).toBeUndefined()
    expect(parseJsonOutput(result.stdout)).toEqual({ pending: 0, storedUnavailable: 0, attempted: 0, retried: 0, found: 0, unavailable: 0, failed: 0, remaining: 0 })
    expect((await invokeCli(['citations', 'social-lookup', 'test-proj'])).stdout).toMatch(/Nothing to look up/)
  })

  it('asks again about a video stored as unavailable only with --retry-unavailable', async () => {
    seedRun('2026-11-08T00:00:00.000Z', ['https://www.youtube.com/watch?v=AAAAAAAAAAA'])
    db.insert(citedSourceDetails).values({
      id: crypto.randomUUID(), projectId, url: 'https://youtube.com/watch?v=AAAAAAAAAAA', platform: 'youtube', status: 'unavailable', httpStatus: 403, fetchedAt: '2026-11-09T00:00:00.000Z',
    }).run()
    // Stands in for YouTube only; every other request reaches the local server.
    const realFetch = globalThis.fetch
    const asked: string[] = []
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const requested = input instanceof Request ? input.url : String(input)
      if (!requested.startsWith('https://www.youtube.com/oembed')) return realFetch(input, init)
      asked.push(new URL(new URL(requested).searchParams.get('url')!).searchParams.get('v')!)
      return Response.json({ title: 'Winter tent setup in 4 minutes', author_name: 'Northwind Outfitters', author_url: 'https://www.youtube.com/@NorthwindOutfitters', type: 'video', version: '1.0', provider_name: 'YouTube' })
    })

    const plain = await invokeCli(['citations', 'social-lookup', 'test-proj'])
    expect(asked).toEqual([])
    expect(plain.stdout).toMatch(/Nothing to look up/)
    expect(plain.stdout).toContain('1 of them has no public record on YouTube. Ask again with: canonry citations social-lookup test-proj --retry-unavailable')

    const retried = await invokeCli(['citations', 'social-lookup', 'test-proj', '--retry-unavailable'])
    expect(retried.exitCode).toBeUndefined()
    expect(asked).toEqual(['AAAAAAAAAAA'])
    expect(retried.stdout).toContain('Asked again about 1 of 1 video stored as having no public record.')
    expect(retried.stdout).toContain('1 stored with title and channel')
    expect(db.select().from(citedSourceDetails).all().map((row) => [row.status, row.title, row.httpStatus])).toEqual([['found', 'Winter tent setup in 4 minutes', null]])
  })

  it('reads one query with --query, names a competitor with no source owner, and refuses a text that is no query', async () => {
    const json = await invokeCli(['citations', 'social', 'test-proj', '--query', 'Best Four Season Tent', '--format', 'json'])
    expect(parseJsonOutput(json.stdout)).toMatchObject({ filters: { query: 'best four season tent' }, answerTotal: 2, total: 2, competitorsWithoutSourceOwner: ['summitgear.example'] })

    const text = await invokeCli(['citations', 'social', 'test-proj', '--query', 'best four season tent'])
    expect(text.stdout).toContain('Cited social posts for "test-proj" (query "best four season tent")')
    expect(text.stdout).toContain('No source owner on record for 1 tracked competitor: summitgear.example.')
    expect(text.stdout).toContain('canonry source-owners set test-proj youtube.com/@handle --owner competitor --competitor summitgear.example')

    const unknown = await invokeCli(['citations', 'social', 'test-proj', '--query', 'best 4 season tent'])
    expect(unknown.exitCode).toBe(1)
    expect(unknown.stderr).toMatch(/matches no query this project tracks/)
  })

  it('marks a source owner stale once its competitor is no longer tracked', async () => {
    await invokeCli(['source-owners', 'set', 'test-proj', 'tiktok.com/@summitgear', '--owner', 'competitor', '--competitor', 'summitgear.example'])
    await client.deleteCompetitors('test-proj', ['summitgear.example'])

    const listed = await invokeCli(['source-owners', 'list', 'test-proj'])
    expect(listed.stdout).toMatch(/tiktok\.com\/@summitgear\s+competitor summitgear\.example\s+\(stale\)/)
    expect(listed.stdout).toContain('canonry source-owners remove test-proj tiktok.com/@summitgear')
    const text = await invokeCli(['citations', 'social', 'test-proj'])
    expect(text.stdout).toContain('1 source owner names a competitor that is no longer tracked and decided nothing here.')
    expect(text.stdout).toMatch(/TikTok video · @summitgear · owner: other/)
  })

  it('prints the same lines against a 7.141.0 server, which sends none of the fields added since', async () => {
    // Stands in for a 7.141.0 server: the reads without the fields added
    // since, and the six counts its lookup returned.
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const { pathname } = new URL(input instanceof Request ? input.url : String(input))
      if (pathname.endsWith('/citations/social/lookup')) {
        return Response.json({ pending: 3, attempted: 3, found: 2, unavailable: 1, failed: 0, remaining: 0 })
      }
      const response = await realFetch(input, init)
      if (!pathname.endsWith('/citations/social') && !pathname.endsWith('/citations/urls')) return response
      const body = await response.json() as Record<string, unknown> & { filters: Record<string, unknown> }
      for (const added of ['lookupUnavailable', 'competitorsWithoutSourceOwner', 'staleSourceOwners']) delete body[added]
      delete body.filters.query
      return Response.json(body)
    })

    const posts = await invokeCli(['citations', 'social', 'test-proj'])
    expect(posts.exitCode).toBeUndefined()
    expect(posts.stdout).toContain('Cited social posts for "test-proj"\n')
    expect(posts.stdout).toContain('2 of 2 answers with captured pages cite one of these')
    expect(posts.stdout).not.toMatch(/undefined|No source owner on record/)
    const pages = await invokeCli(['citations', 'urls', 'test-proj'])
    expect(pages.stdout).toContain('Cited pages for "test-proj"\n')
    expect(pages.stdout).not.toContain('undefined')

    // It cannot ask again either, so the output never points to --retry-unavailable.
    const lookup = await invokeCli(['citations', 'social-lookup', 'test-proj'])
    expect(lookup.exitCode).toBeUndefined()
    expect(lookup.stdout).toContain('Looked up 3 of 3 cited YouTube videos with no record.')
    expect(lookup.stdout).toContain('1 has no public record on YouTube')
    expect(lookup.stdout).not.toMatch(/NaN|--retry-unavailable/)
  })

  it('refuses a bad owner, an unknown platform and an untracked competitor', async () => {
    const badOwner = await invokeCli(['source-owners', 'set', 'test-proj', 'reddit.com/r/northwind', '--owner', 'ours'])
    expect(badOwner.exitCode).not.toBe(0)
    expect(badOwner.stderr).toMatch(/--owner must be own or competitor/)

    const badPlatform = await invokeCli(['citations', 'social', 'test-proj', '--platform', 'myspace'])
    expect(badPlatform.exitCode).not.toBe(0)
    expect(badPlatform.stderr).toMatch(/platform/)

    const untracked = await invokeCli(['source-owners', 'set', 'test-proj', 'youtube.com/@ridgeline', '--owner', 'competitor', '--competitor', 'ridgeline.example'])
    expect(untracked.exitCode).not.toBe(0)
    expect(untracked.stderr).toMatch(/not a competitor this project tracks/)
    expect((await invokeCli(['source-owners', 'list', 'test-proj'])).stdout).toMatch(/No source owners/)
  })
})
