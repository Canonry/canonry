import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { apiKeys, createClient, migrate, projects, queries, querySnapshots, runs } from '@canonry/canonry-db'
import { createServer } from '../src/server.js'
import { ApiClient } from '../src/client.js'
import { invokeCli, parseJsonOutput } from './cli-test-utils.js'

describe('canonry citations social and source-owners', () => {
  let tmpDir: string
  let origConfigDir: string | undefined
  let origStoredOnly: string | undefined
  let db: ReturnType<typeof createClient>
  let close: () => Promise<void>

  beforeEach(async () => {
    origStoredOnly = process.env.CANONRY_STORED_ONLY
    delete process.env.CANONRY_STORED_ONLY
    tmpDir = path.join(os.tmpdir(), `canonry-cli-citation-social-${crypto.randomUUID()}`)
    fs.mkdirSync(tmpDir, { recursive: true })
    origConfigDir = process.env.CANONRY_CONFIG_DIR
    process.env.CANONRY_CONFIG_DIR = tmpDir

    const dbPath = path.join(tmpDir, 'data.db')
    const configPath = path.join(tmpDir, 'config.yaml')
    db = createClient(dbPath)
    migrate(db)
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
    const client = new ApiClient(config.apiUrl, apiKeyPlain)
    await client.putProject('test-proj', { displayName: 'Northwind Outfitters', canonicalDomain: 'northwind-outfitters.example', country: 'US', language: 'en' })
    await client.appendCompetitors('test-proj', ['summitgear.example'])

    const project = db.select().from(projects).all()[0]!
    const queryId = crypto.randomUUID()
    db.insert(queries).values({ id: queryId, projectId: project.id, query: 'best four season tent', createdAt: '2026-10-01T00:00:00.000Z' }).run()
    const seedRun = (createdAt: string, citedUrls: string[]) => {
      const runId = crypto.randomUUID()
      db.insert(runs).values({ id: runId, projectId: project.id, kind: 'answer-visibility', status: 'completed', trigger: 'manual', createdAt, finishedAt: createdAt }).run()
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

    const removed = await invokeCli(['source-owners', 'remove', 'test-proj', 'reddit.com/r/northwind', '--format', 'json'])
    expect(parseJsonOutput(removed.stdout)).toEqual({ pattern: 'reddit.com/r/northwind', removed: true })
    const after = await invokeCli(['citations', 'social', 'test-proj', '--owner', 'own', '--format', 'json'])
    expect((parseJsonOutput(after.stdout) as { total: number }).total).toBe(0)
  })

  it('has nothing to look up when no YouTube video is cited', async () => {
    const result = await invokeCli(['citations', 'social-lookup', 'test-proj', '--format', 'json'])
    expect(result.exitCode).toBeUndefined()
    expect(parseJsonOutput(result.stdout)).toEqual({ pending: 0, attempted: 0, found: 0, unavailable: 0, failed: 0, remaining: 0 })
    expect((await invokeCli(['citations', 'social-lookup', 'test-proj'])).stdout).toMatch(/Nothing to look up/)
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
