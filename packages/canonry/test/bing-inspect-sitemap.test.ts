import { captureTelemetryEvents } from './helpers/capture-telemetry.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { bingConnectionChanged, bingSignInEnded, RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import type { BingProject } from '@canonry/canonry-api-routes'
import { createTestDatabase } from '../../db/test/fixture.js'
import { bingCoverageSnapshots, bingUrlInspections, createClient, projects, runs, storedSearchSites } from '@canonry/canonry-db'
import { BingApiError } from '@canonry/canonry-integration-bing'
import { bingCredentialFor } from '../src/bing-config.js'
import { BING_INSPECT_RUN_MAX_URLS, executeBingInspectSitemap } from '../src/bing-inspect-sitemap.js'
import { runBingJob } from '../src/bing-job-lane.js'
import type { CanonryConfig } from '../src/config.js'
import { INSPECT_FAILFAST_THRESHOLD } from '../src/gsc-inspect-paced.js'
import { addLogListener, type LogEntry } from '../src/logger.js'
import * as sitemapFetch from '../src/sitemap-fetch.js'

const trackEvent = captureTelemetryEvents()

// The fixture serves the sitemap; its pages are on a host that does not resolve, so they answer here.
const missingPage = async (_url: string) => new Response('', { status: 404 })
const readPage = vi.fn(missingPage)
const fetchSiteUrl = sitemapFetch.fetchSiteUrl

function startSitemapServer(routes: Record<string, string | undefined>): Promise<{ server: http.Server; baseUrl: string }> {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const body = routes[req.url ?? '/']
      if (body == null) {
        res.writeHead(404)
        res.end('Not found')
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/xml' })
      res.end(body)
    })
    server.listen(0, () => {
      const addr = server.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` })
    })
  })
}

function buildConfig(domain: string, siteUrl: string): CanonryConfig {
  return {
    apiUrl: 'http://localhost:4100',
    database: '/tmp/test.db',
    apiKey: 'cnry_test',
    bing: {
      connections: [
        {
          domain,
          apiKey: 'bing-test-key',
          siteUrl,
          createdAt: '2026-01-01T00:00:00Z',
          updatedAt: '2026-01-01T00:00:00Z',
        },
      ],
    },
  }
}

describe('executeBingInspectSitemap', () => {
  let tmpDir: string
  let db: ReturnType<typeof createClient>
  let projectId: string
  let server: http.Server | null = null

  beforeAll(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bing-inspect-sitemap-test-'))
    db = createTestDatabase(path.join(tmpDir, 'test.db'))

    projectId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(projects).values({
      id: projectId,
      name: 'harborline-coatings',
      displayName: 'Harborline Coatings',
      canonicalDomain: 'harborline-coatings.example.com',
      ownedDomains: '[]',
      country: 'US',
      language: 'en',
      tags: '[]',
      labels: '{}',
      providers: '[]',
      locations: '[]',
      defaultLocation: null,
      configSource: 'cli',
      configRevision: 1,
      createdAt: now,
      updatedAt: now,
    }).run()
  })

  afterAll(async () => {
    vi.restoreAllMocks()
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  beforeEach(async () => {
    db.delete(bingUrlInspections).run()
    db.delete(bingCoverageSnapshots).run()
    db.delete(runs).run()
    // Every test serves its own site, which the rows it stores up front belong to.
    db.delete(storedSearchSites).run()

    const bingModule = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bingModule, 'getCrawlIssues').mockResolvedValue([])
    readPage.mockReset().mockImplementation(missingPage)
    vi.spyOn(sitemapFetch, 'fetchSiteUrl').mockImplementation((url, ...rest) =>
      url.includes('.example.com') ? readPage(url) : fetchSiteUrl(url, ...rest))
  })

  afterEach(() => {
    if (server) {
      server.close()
      server = null
    }
    vi.restoreAllMocks()
  })

  async function queueRun(): Promise<string> {
    const runId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(runs).values({
      id: runId,
      projectId,
      kind: RunKinds['bing-inspect-sitemap'],
      status: RunStatuses.queued,
      trigger: RunTriggers.manual,
      createdAt: now,
    }).run()
    return runId
  }

  it('claims receipts after the Bing lane wait and skips cancelled or repeated dispatches', async () => {
    const url = 'https://harborline-coatings.example.com/'
    const sitemap = await startSitemapServer({ '/sitemap.xml': `<urlset><url><loc>${url}</loc></url></urlset>` })
    server = sitemap.server
    const bing = await import('@canonry/canonry-integration-bing')
    const getUrlInfo = vi.spyOn(bing, 'getUrlInfo').mockResolvedValue({ Url: url, HttpStatus: 200 })
    const config = buildConfig('harborline-coatings.example.com', sitemap.baseUrl)
    const cancelledRun = await queueRun()
    const liveRun = await queueRun()
    trackEvent.mockClear()
    const gate = Promise.withResolvers<void>()
    const lane = runBingJob(db, config, projectId, 'sync', () => gate.promise)
    const dispatch = (runId: string) => runBingJob(db, config, projectId, 'inspect', () =>
      executeBingInspectSitemap(db, runId, projectId, {
        config,
        sitemapUrl: `${sitemap.baseUrl}/sitemap.xml`,
        pacedDeps: { sleep: async () => {}, jitter: () => 0 },
      }),
    )
    const work = Promise.all([dispatch(cancelledRun), dispatch(liveRun), dispatch(liveRun)])
    const finishedAt = new Date().toISOString()
    db.update(runs).set({ status: RunStatuses.cancelled, finishedAt }).where(eq(runs.id, cancelledRun)).run()
    gate.resolve()
    await lane
    await expect(work).resolves.toEqual([false, true, false])
    expect(getUrlInfo).toHaveBeenCalledExactlyOnceWith('bing-test-key', sitemap.baseUrl, url)
    expect(db.select().from(runs).where(eq(runs.id, cancelledRun)).get()).toMatchObject({
      status: RunStatuses.cancelled, startedAt: null, finishedAt,
    })
    expect(db.select().from(bingCoverageSnapshots).all()).toMatchObject([{ syncRunId: liveRun }])
    // A run cancelled before its claim never started, so only the live run reports.
    expect(trackEvent.mock.calls.filter(([event]) => event === 'feature.completed').map(([, props]) => props)).toEqual([
      expect.objectContaining({ status: 'succeeded' }),
    ])
  })

  it('stops a cancelled inspection before saving a late response or requesting another URL', async () => {
    const sitemap = await startSitemapServer({
      '/sitemap.xml': '<urlset><url><loc>https://harborline-coatings.example.com/</loc></url><url><loc>https://harborline-coatings.example.com/about</loc></url></urlset>',
    })
    server = sitemap.server
    const runId = await queueRun()
    trackEvent.mockClear()
    const bing = await import('@canonry/canonry-integration-bing')
    const getUrlInfo = vi.spyOn(bing, 'getUrlInfo').mockImplementation(async (_key, _site, url) => {
      db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: new Date().toISOString() }).where(eq(runs.id, runId)).run()
      return { Url: url, HttpStatus: 200 }
    })
    await expect(executeBingInspectSitemap(db, runId, projectId, {
      config: buildConfig('harborline-coatings.example.com', sitemap.baseUrl),
      sitemapUrl: sitemap.baseUrl + '/sitemap.xml', pacedDeps: { sleep: async () => {}, jitter: () => 0 },
    })).resolves.toBe(false)
    expect(getUrlInfo).toHaveBeenCalledOnce()
    expect(db.select().from(bingUrlInspections).all()).toEqual([])
    expect(db.select().from(bingCoverageSnapshots).all()).toEqual([])
    expect(trackEvent.mock.calls.filter(([event]) => event === 'feature.completed').map(([, props]) => props)).toEqual([expect.objectContaining({ status: 'cancelled', reasonCode: 'CANCELLED_BY_USER' })])
  })

  it('reports an inspection cancelled while it waits for the Bing rate gate as cancelled, before any Bing request', async () => {
    const sitemap = await startSitemapServer({
      '/sitemap.xml': '<urlset><url><loc>https://harborline-coatings.example.com/</loc></url></urlset>',
    })
    server = sitemap.server
    const runId = await queueRun()
    trackEvent.mockClear()
    const bing = await import('@canonry/canonry-integration-bing')
    const crawlIssues = vi.spyOn(bing, 'getCrawlIssues').mockResolvedValue([])
    const getUrlInfo = vi.spyOn(bing, 'getUrlInfo').mockResolvedValue({ Url: 'https://harborline-coatings.example.com/', HttpStatus: 200 })
    let waits = 0
    // The gate waits before every request; the first wait is the one before the crawl-issues request.
    const sleep = async () => {
      if (waits++ === 0) db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: new Date().toISOString() }).where(eq(runs.id, runId)).run()
    }
    await expect(executeBingInspectSitemap(db, runId, projectId, {
      config: buildConfig('harborline-coatings.example.com', sitemap.baseUrl),
      sitemapUrl: sitemap.baseUrl + '/sitemap.xml', pacedDeps: { sleep, jitter: () => 0 },
    })).resolves.toBe(false)
    expect(waits).toBe(1)
    expect(crawlIssues).not.toHaveBeenCalled()
    expect(getUrlInfo).not.toHaveBeenCalled()
    expect(trackEvent.mock.calls.filter(([event]) => event === 'feature.completed').map(([, props]) => props)).toEqual([expect.objectContaining({ status: 'cancelled', reasonCode: 'CANCELLED_BY_USER' })])
  })

  it('reports an inspection whose last URL fails after a cancel as cancelled, and writes no coverage snapshot', async () => {
    const sitemap = await startSitemapServer({
      '/sitemap.xml': '<urlset><url><loc>https://harborline-coatings.example.com/ok</loc></url><url><loc>https://harborline-coatings.example.com/fail</loc></url></urlset>',
    })
    server = sitemap.server
    const runId = await queueRun()
    trackEvent.mockClear()
    const bing = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bing, 'getUrlInfo').mockImplementation(async (_key, _site, url) => {
      if (!url.endsWith('/fail')) return { Url: url, HttpStatus: 200, DocumentSize: 1000 }
      db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: new Date().toISOString() }).where(eq(runs.id, runId)).run()
      throw new Error('Bing API error')
    })
    await expect(executeBingInspectSitemap(db, runId, projectId, {
      config: buildConfig('harborline-coatings.example.com', sitemap.baseUrl),
      sitemapUrl: sitemap.baseUrl + '/sitemap.xml', pacedDeps: { sleep: async () => {}, jitter: () => 0 },
    })).resolves.toBe(false)
    expect(db.select().from(runs).where(eq(runs.id, runId)).get()).toMatchObject({ status: RunStatuses.cancelled, error: null })
    // The URL inspected before the cancel stays saved; the run's snapshot is never written.
    expect(db.select().from(bingUrlInspections).all().map((row) => row.url)).toEqual(['https://harborline-coatings.example.com/ok'])
    expect(db.select().from(bingCoverageSnapshots).all()).toEqual([])
    expect(trackEvent.mock.calls.filter(([event]) => event === 'feature.completed').map(([, props]) => props)).toEqual([expect.objectContaining({ status: 'cancelled', reasonCode: 'CANCELLED_BY_USER' })])
  })

  it('discovers sitemap URLs missing from the tracked set, inspects each, and writes a coverage snapshot', async () => {
    // Seed: only 2 of the 4 sitemap URLs are tracked (issue #352 scenario —
    // newer sitemap URLs were silently absent from Bing tracking).
    const seededAt = '2026-04-20T10:00:00Z'
    db.insert(bingUrlInspections).values([
      {
        id: crypto.randomUUID(), projectId,
        url: 'https://harborline-coatings.example.com/',
        httpCode: 200, inIndex: true,
        lastCrawledDate: '2026-04-19T10:00:00Z', inIndexDate: null,
        inspectedAt: seededAt, syncRunId: null, createdAt: seededAt,
        documentSize: 5000, anchorCount: null, discoveryDate: null,
      },
      {
        id: crypto.randomUUID(), projectId,
        url: 'https://harborline-coatings.example.com/about/',
        httpCode: 200, inIndex: true,
        lastCrawledDate: '2026-04-19T10:00:00Z', inIndexDate: null,
        inspectedAt: seededAt, syncRunId: null, createdAt: seededAt,
        documentSize: 3000, anchorCount: null, discoveryDate: null,
      },
    ]).run()

    const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://harborline-coatings.example.com/</loc></url>
  <url><loc>https://harborline-coatings.example.com/about/</loc></url>
  <url><loc>https://harborline-coatings.example.com/michigan/</loc></url>
  <url><loc>https://harborline-coatings.example.com/southeast-florida/</loc></url>
</urlset>`
    const s = await startSitemapServer({ '/sitemap.xml': sitemapXml })
    server = s.server

    const bingModule = await import('@canonry/canonry-integration-bing')
    const lastCrawledMs = new Date('2026-04-25T10:00:00Z').getTime()
    vi.spyOn(bingModule, 'getUrlInfo').mockImplementation(async (_apiKey, _site, url) => ({
      Url: url,
      HttpStatus: 200,
      DocumentSize: 4096,
      LastCrawledDate: `/Date(${lastCrawledMs})/`,
    }))

    const runId = await queueRun()
    await executeBingInspectSitemap(db, runId, projectId, {
      sitemapUrl: `${s.baseUrl}/sitemap.xml`,
      config: buildConfig('harborline-coatings.example.com', s.baseUrl),
      // Instant pacing — the sweep now runs through inspectUrlsPaced, whose
      // real ~1s spacing plus retry backoff outruns the default timeout.
      pacedDeps: { sleep: async () => {}, jitter: () => 0 },
    })

    const run = db.select().from(runs).where(eq(runs.id, runId)).get()
    expect(run?.status).toBe(RunStatuses.completed)
    expect(run?.startedAt).toBeTruthy()
    expect(run?.finishedAt).toBeTruthy()

    // 4 fresh inspections from this run on top of the 2 seed rows
    const newInspections = db.select().from(bingUrlInspections)
      .where(eq(bingUrlInspections.syncRunId, runId)).all()
    expect(newInspections).toHaveLength(4)
    const newUrls = newInspections.map((r) => r.url).sort()
    expect(newUrls).toEqual([
      'https://harborline-coatings.example.com/',
      'https://harborline-coatings.example.com/about/',
      'https://harborline-coatings.example.com/michigan/',
      'https://harborline-coatings.example.com/southeast-florida/',
    ])
    // Newly discovered URLs are now tracked + indexed
    for (const row of newInspections) {
      expect(row.inIndex).toBe(true)
    }

    // Coverage snapshot covers the full discovered set, not just the originally
    // tracked subset — this is the bug fix.
    const snapshots = db.select().from(bingCoverageSnapshots)
      .where(eq(bingCoverageSnapshots.projectId, projectId)).all()
    expect(snapshots).toHaveLength(1)
    expect(snapshots[0]!.indexed).toBe(4)
    expect(snapshots[0]!.notIndexed).toBe(0)
    expect(snapshots[0]!.unknown).toBe(0)
    expect(snapshots[0]!.syncRunId).toBe(runId)
  })

  it('stores whether the site blocks each page for Bingbot', async () => {
    const page = (name: string) => `https://harborline-coatings.example.com/${name}`
    const s = await startSitemapServer({ '/sitemap.xml': `<urlset>${['hidden', 'open', 'gone'].map((name) => `<url><loc>${page(name)}</loc></url>`).join('')}</urlset>` })
    server = s.server
    const bing = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bing, 'getUrlInfo').mockImplementation(async (_key, _site, url) => ({ Url: url, HttpStatus: 200, DocumentSize: 1000 }))
    readPage.mockImplementation(async (url) => {
      if (url.endsWith('/robots.txt')) return new Response('User-agent: bingbot\nDisallow: /hidden\nUser-agent: *\nDisallow: /')
      return new Response('', { status: url.endsWith('/open') ? 200 : 404 })
    })
    await executeBingInspectSitemap(db, await queueRun(), projectId, {
      sitemapUrl: `${s.baseUrl}/sitemap.xml`,
      config: buildConfig('harborline-coatings.example.com', s.baseUrl),
      pacedDeps: { sleep: async () => {}, jitter: () => 0 },
    })
    expect(db.select({ url: bingUrlInspections.url, blocked: bingUrlInspections.localBlocked, reason: bingUrlInspections.localBlockReason })
      .from(bingUrlInspections).orderBy(bingUrlInspections.url).all()).toEqual([
      { url: page('gone'), blocked: null, reason: null },
      { url: page('hidden'), blocked: true, reason: 'robots-disallow' },
      { url: page('open'), blocked: false, reason: null },
    ])
  })

  it('stops a cancel that lands while it reads the site, and writes no coverage', async () => {
    const url = 'https://harborline-coatings.example.com/'
    const s = await startSitemapServer({ '/sitemap.xml': `<urlset><url><loc>${url}</loc></url></urlset>` })
    server = s.server
    const bing = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bing, 'getUrlInfo').mockResolvedValue({ Url: url, HttpStatus: 200, DocumentSize: 1000 })
    const runId = await queueRun()
    readPage.mockImplementationOnce(async () => {
      db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: new Date().toISOString() }).where(eq(runs.id, runId)).run()
      return new Response('')
    })
    await expect(executeBingInspectSitemap(db, runId, projectId, {
      sitemapUrl: `${s.baseUrl}/sitemap.xml`,
      config: buildConfig('harborline-coatings.example.com', s.baseUrl),
      pacedDeps: { sleep: async () => {}, jitter: () => 0 },
    })).resolves.toBe(false)
    expect(readPage).toHaveBeenCalledTimes(1)
    expect(db.select().from(bingUrlInspections).get()).toMatchObject({ localBlocked: null })
    expect(db.select().from(bingCoverageSnapshots).all()).toEqual([])
  })

  it('marks the run partial when some URLs fail to inspect', async () => {
    const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset>
  <url><loc>https://harborline-coatings.example.com/ok</loc></url>
  <url><loc>https://harborline-coatings.example.com/fail</loc></url>
</urlset>`
    const s = await startSitemapServer({ '/sitemap.xml': sitemapXml })
    server = s.server

    const bingModule = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bingModule, 'getUrlInfo').mockImplementation(async (_apiKey, _site, url) => {
      if (url.endsWith('/fail')) throw new Error('Bing API error')
      return { Url: url, HttpStatus: 200, DocumentSize: 1000 }
    })

    const runId = await queueRun()
    await executeBingInspectSitemap(db, runId, projectId, {
      sitemapUrl: `${s.baseUrl}/sitemap.xml`,
      config: buildConfig('harborline-coatings.example.com', s.baseUrl),
      // Instant pacing — the sweep now runs through inspectUrlsPaced, whose
      // real ~1s spacing plus retry backoff outruns the default timeout.
      pacedDeps: { sleep: async () => {}, jitter: () => 0 },
    })

    const run = db.select().from(runs).where(eq(runs.id, runId)).get()
    expect(run?.status).toBe(RunStatuses.partial)

    const inspections = db.select().from(bingUrlInspections)
      .where(eq(bingUrlInspections.syncRunId, runId)).all()
    expect(inspections).toHaveLength(1)
    expect(inspections[0]!.url).toBe('https://harborline-coatings.example.com/ok')
  })

  /**
   * A sweep that measured NOTHING must not look like a successful one.
   *
   * On 2026-08-06 a throttled sweep inspected 0 of 45 URLs, tripped the
   * circuit breaker after 5 consecutive failures, and was recorded `partial`
   * with a NULL error — because the status test compared `errors` (capped at 5
   * by the breaker) against the whole 45-URL sitemap. It then rewrote the
   * coverage snapshot from months-old stored inspections with a fresh
   * `created_at`, so the dashboard showed freshly-dated coverage that no
   * request had contributed to. Nothing in the product could tell that apart
   * from a healthy refresh.
   */
  it('fails the run and leaves coverage untouched when every URL is throttled', async () => {
    const urls = Array.from({ length: 12 }, (_, i) => `  <url><loc>https://harborline-coatings.example.com/p${i}</loc></url>`).join('\n')
    const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset>\n${urls}\n</urlset>`
    const s = await startSitemapServer({ '/sitemap.xml': sitemapXml })
    server = s.server

    // A pre-existing snapshot standing in for "what the dashboard shows now".
    const earlierRunId = await queueRun()
    const staleDate = new Date().toISOString().split('T')[0]!
    db.insert(bingCoverageSnapshots).values({
      id: crypto.randomUUID(),
      projectId,
      syncRunId: earlierRunId,
      date: staleDate,
      indexed: 65,
      notIndexed: 0,
      unknown: 12,
      createdAt: '2026-08-01T00:00:00.000Z',
    }).run()

    const bingModule = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bingModule, 'getUrlInfo').mockImplementation(async () => {
      throw Object.assign(new Error('Bing API error (400): {"ErrorCode":4,"Message":"ERROR!!! ThrottleUser"}'), {
        status: 429,
      })
    })

    const runId = await queueRun()
    await expect(
      executeBingInspectSitemap(db, runId, projectId, {
        sitemapUrl: `${s.baseUrl}/sitemap.xml`,
        config: buildConfig('harborline-coatings.example.com', s.baseUrl),
        pacedDeps: { sleep: async () => {}, jitter: () => 0 },
      }),
    ).rejects.toThrow(/failed for every URL/i)

    const run = db.select().from(runs).where(eq(runs.id, runId)).get()
    expect(run?.status).toBe(RunStatuses.failed)
    // The reason has to be legible; a NULL error is what hid this for a day.
    expect(run?.error).toBeTruthy()

    // The stale snapshot must be exactly as it was — not re-dated.
    const snap = db.select().from(bingCoverageSnapshots)
      .where(eq(bingCoverageSnapshots.projectId, projectId)).all()
    expect(snap).toHaveLength(1)
    expect(snap[0]!.createdAt).toBe('2026-08-01T00:00:00.000Z')
    expect(snap[0]!.syncRunId).toBe(earlierRunId)
  })

  it.each([
    {
      cause: 'Bing throttles the account',
      stop: 'inspect.account-paused',
      failure: () => new BingApiError('Bing API error (400): {"ErrorCode":5,"Message":"ERROR!!! ThrottleHost"}', 400, 5),
      failures: 1,
      fields: {},
    },
    {
      cause: 'the breaker trips on server faults',
      stop: 'inspect.circuit-break',
      failure: () => new BingApiError('Bing API error (503): Service Unavailable', 503),
      failures: INSPECT_FAILFAST_THRESHOLD,
      fields: { consecutiveFailures: INSPECT_FAILFAST_THRESHOLD },
    },
  ].flatMap((row) => [
    { ...row, inspected: 0, when: 'before any page is inspected' },
    { ...row, inspected: 1, when: 'after a page is inspected' },
  ]))('logs the stop once, named for its cause and with the run, when $cause $when', async ({ stop, failure, failures, fields, inspected }) => {
    const pageCount = 8
    const urls = Array.from({ length: pageCount }, (_, i) => `  <url><loc>https://harborline-coatings.example.com/p${i}</loc></url>`).join('\n')
    const s = await startSitemapServer({ '/sitemap.xml': `<?xml version="1.0" encoding="UTF-8"?>\n<urlset>\n${urls}\n</urlset>` })
    server = s.server
    const bingModule = await import('@canonry/canonry-integration-bing')
    let requests = 0
    const read = vi.spyOn(bingModule, 'getUrlInfo').mockImplementation(async (_apiKey, _site, url) => {
      requests++
      if (requests <= inspected) return { Url: url, HttpStatus: 200, DocumentSize: 1000 }
      throw failure()
    })
    const logged: LogEntry[] = []
    const removeListener = addLogListener((entry) => {
      if (entry.module === 'BingInspectSitemap') logged.push(entry)
    })

    const runId = await queueRun()
    const sweep = executeBingInspectSitemap(db, runId, projectId, {
      sitemapUrl: `${s.baseUrl}/sitemap.xml`,
      config: buildConfig('harborline-coatings.example.com', s.baseUrl),
      pacedDeps: { sleep: async () => {}, jitter: () => 0 },
    })
    try {
      // A stop before any page is inspected fails the run; a later one leaves it partial.
      if (inspected === 0) await expect(sweep).rejects.toThrow(/failed for every URL/i)
      else await sweep
    } finally {
      removeListener()
    }
    const run = db.select().from(runs).where(eq(runs.id, runId)).get()
    expect(run?.status).toBe(inspected === 0 ? RunStatuses.failed : RunStatuses.partial)

    // The driver logs the stop, named for its cause. The run's ids ride on that
    // entry, so no second, run-level entry is needed to tie it to the run.
    expect(read).toHaveBeenCalledTimes(inspected + failures)
    const stops = logged.filter((entry) => entry.action === 'inspect.account-paused' || entry.action === 'inspect.circuit-break')
    expect(stops).toEqual([
      expect.objectContaining({
        level: 'error',
        action: stop,
        runId,
        projectId,
        inspected,
        errors: failures,
        remaining: pageCount - inspected - failures,
        ...fields,
      }),
    ])
  })

  it('records WHY a degraded run was degraded', async () => {
    const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset>
  <url><loc>https://harborline-coatings.example.com/ok</loc></url>
  <url><loc>https://harborline-coatings.example.com/fail</loc></url>
</urlset>`
    const s = await startSitemapServer({ '/sitemap.xml': sitemapXml })
    server = s.server

    const bingModule = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bingModule, 'getUrlInfo').mockImplementation(async (_apiKey, _site, url) => {
      if (url.endsWith('/fail')) throw new Error('Bing API error')
      return { Url: url, HttpStatus: 200, DocumentSize: 1000 }
    })

    const runId = await queueRun()
    await executeBingInspectSitemap(db, runId, projectId, {
      sitemapUrl: `${s.baseUrl}/sitemap.xml`,
      config: buildConfig('harborline-coatings.example.com', s.baseUrl),
      pacedDeps: { sleep: async () => {}, jitter: () => 0 },
    })

    const run = db.select().from(runs).where(eq(runs.id, runId)).get()
    expect(run?.status).toBe(RunStatuses.partial)
    expect(run?.error).toMatch(/1 of 2/)
  })

  it('marks the run failed when sitemap is empty', async () => {
    const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>`
    const s = await startSitemapServer({ '/sitemap.xml': sitemapXml })
    server = s.server

    const runId = await queueRun()
    await expect(() => executeBingInspectSitemap(db, runId, projectId, {
      sitemapUrl: `${s.baseUrl}/sitemap.xml`,
      config: buildConfig('harborline-coatings.example.com', s.baseUrl),
      // Instant pacing — the sweep now runs through inspectUrlsPaced, whose
      // real ~1s spacing plus retry backoff outruns the default timeout.
      pacedDeps: { sleep: async () => {}, jitter: () => 0 },
    })).rejects.toThrow('No URLs found in sitemap')

    const run = db.select().from(runs).where(eq(runs.id, runId)).get()
    expect(run?.status).toBe(RunStatuses.failed)
    expect(run?.error).toContain('No URLs found in sitemap')
  })

  it('marks the run failed when no Bing connection exists for the project', async () => {
    const runId = await queueRun()
    await expect(() => executeBingInspectSitemap(db, runId, projectId, {
      sitemapUrl: 'https://harborline-coatings.example.com/sitemap.xml',
      config: { apiUrl: 'http://localhost:4100', database: '/tmp/x', apiKey: 'cnry_test' },
      // Instant pacing: the sweep now goes through inspectUrlsPaced, whose
      // real ~1s spacing plus retry backoff would otherwise outrun the
      // default test timeout on a fixture with a failing URL.
      pacedDeps: { sleep: async () => {}, jitter: () => 0 },
    })).rejects.toThrow('No Bing connection')

    const run = db.select().from(runs).where(eq(runs.id, runId)).get()
    expect(run?.status).toBe(RunStatuses.failed)
  })

  it('marks the run failed when the Bing connection has no siteUrl', async () => {
    const runId = await queueRun()
    const noSite: CanonryConfig = {
      apiUrl: 'http://localhost:4100', database: '/tmp/x', apiKey: 'cnry_test',
      bing: { connections: [{
        domain: 'harborline-coatings.example.com', apiKey: 'k', siteUrl: null,
        createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
      }] },
    }
    await expect(() => executeBingInspectSitemap(db, runId, projectId, {
      sitemapUrl: 'https://harborline-coatings.example.com/sitemap.xml',
      config: noSite,
    })).rejects.toThrow('No Bing site configured')

    const run = db.select().from(runs).where(eq(runs.id, runId)).get()
    expect(run?.status).toBe(RunStatuses.failed)
  })

  it('downgrades indexed URLs that GetCrawlIssues flags with a blocking issue', async () => {
    const sitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset>
  <url><loc>https://harborline-coatings.example.com/blocked</loc></url>
  <url><loc>https://harborline-coatings.example.com/ok</loc></url>
</urlset>`
    const s = await startSitemapServer({ '/sitemap.xml': sitemapXml })
    server = s.server

    const bingModule = await import('@canonry/canonry-integration-bing')
    vi.spyOn(bingModule, 'getUrlInfo').mockImplementation(async (_apiKey, _site, url) => ({
      Url: url, HttpStatus: 200, DocumentSize: 1234,
    }))
    vi.spyOn(bingModule, 'getCrawlIssues').mockResolvedValue([
      { Url: 'https://harborline-coatings.example.com/blocked', HttpCode: 403, Date: '2026-04-25', IssueType: 'BlockedByRobotsTxt' },
    ])

    const runId = await queueRun()
    await executeBingInspectSitemap(db, runId, projectId, {
      sitemapUrl: `${s.baseUrl}/sitemap.xml`,
      config: buildConfig('harborline-coatings.example.com', s.baseUrl),
      // Instant pacing — the sweep now runs through inspectUrlsPaced, whose
      // real ~1s spacing plus retry backoff outruns the default timeout.
      pacedDeps: { sleep: async () => {}, jitter: () => 0 },
    })

    const inspections = db.select().from(bingUrlInspections)
      .where(eq(bingUrlInspections.syncRunId, runId)).all()
    const blocked = inspections.find((r) => r.url.endsWith('/blocked'))
    const ok = inspections.find((r) => r.url.endsWith('/ok'))
    expect(blocked?.inIndex).toBe(false)
    expect(ok?.inIndex).toBe(true)
  })

  describe('outcome telemetry', () => {
    const instant = { sleep: async () => {}, jitter: () => 0 }
    const sitemapOf = (count: number) => `<?xml version="1.0" encoding="UTF-8"?>\n<urlset>\n${
      Array.from({ length: count }, (_, i) => `  <url><loc>https://harborline-coatings.example.com/p${i}</loc></url>`).join('\n')
    }\n</urlset>`
    const throttled = () => new BingApiError('Bing API error (400): {"ErrorCode":5,"Message":"ERROR!!! ThrottleHost"}', 400, 5)

    function featureCompleted() {
      const calls = trackEvent.mock.calls.filter((call) => call[0] === 'feature.completed')
      expect(calls).toHaveLength(1)
      return calls[0]!.slice(1)
    }

    it('reports the coverage sweep as bing inspection, with URL counts, after it is saved', async () => {
      const s = await startSitemapServer({ '/sitemap.xml': sitemapOf(2) })
      server = s.server
      const bingModule = await import('@canonry/canonry-integration-bing')
      vi.spyOn(bingModule, 'getUrlInfo').mockImplementation(async (_apiKey, _site, url) => ({ Url: url, HttpStatus: 200, DocumentSize: 1000 }))

      const runId = await queueRun()
      await executeBingInspectSitemap(db, runId, projectId, {
        sitemapUrl: `${s.baseUrl}/sitemap.xml`, config: buildConfig('harborline-coatings.example.com', s.baseUrl), pacedDeps: instant,
      })

      expect(featureCompleted()).toEqual([
        expect.objectContaining({
          feature: 'bing', operation: 'inspect', trigger: 'manual', status: 'succeeded',
          operationKind: 'url-coverage', diagnostics: { phase: 'persistence', remainingWork: 0 },
          durationBucket: 'under_1s', counts: { urls: 2, attempts: 2, failures: 0, skipped: 0 },
        }),
        undefined,
      ])
    })

    it('reports a URL Bing throttled as partial on rate limit, not as a client error', async () => {
      const s = await startSitemapServer({ '/sitemap.xml': sitemapOf(2) })
      server = s.server
      const bingModule = await import('@canonry/canonry-integration-bing')
      vi.spyOn(bingModule, 'getUrlInfo').mockImplementation(async (_apiKey, _site, url) => {
        if (url.endsWith('/p1')) throw throttled()
        return { Url: url, HttpStatus: 200, DocumentSize: 1000 }
      })

      const runId = await queueRun()
      await executeBingInspectSitemap(db, runId, projectId, {
        sitemapUrl: `${s.baseUrl}/sitemap.xml`, config: buildConfig('harborline-coatings.example.com', s.baseUrl), pacedDeps: instant,
      })

      expect(featureCompleted()).toEqual([
        expect.objectContaining({
          feature: 'bing', operation: 'inspect', trigger: 'manual', status: 'partial', reasonCode: 'RATE_LIMITED',
          operationKind: 'url-coverage', diagnostics: { phase: 'provider-request', httpStatus: 400, retryCount: 0, remainingWork: 1 },
          errorName: 'BingApiError', durationBucket: 'under_1s', counts: { urls: 1, attempts: 2, failures: 1, skipped: 0 },
        }),
        { errorCode: 'RATE_LIMITED' },
      ])
    })

    it('reports a sweep that inspected nothing by the throttle behind it', async () => {
      const s = await startSitemapServer({ '/sitemap.xml': sitemapOf(6) })
      server = s.server
      const bingModule = await import('@canonry/canonry-integration-bing')
      vi.spyOn(bingModule, 'getUrlInfo').mockImplementation(async () => { throw throttled() })

      const runId = await queueRun()
      await expect(executeBingInspectSitemap(db, runId, projectId, {
        sitemapUrl: `${s.baseUrl}/sitemap.xml`, config: buildConfig('harborline-coatings.example.com', s.baseUrl), pacedDeps: instant,
      })).rejects.toThrow(/failed for every URL/i)

      expect(featureCompleted()).toEqual([
        expect.objectContaining({
          feature: 'bing', operation: 'inspect', trigger: 'manual', status: 'failed', reasonCode: 'RATE_LIMITED',
          errorName: 'BingApiError', durationBucket: 'under_1s',
          operationKind: 'url-coverage', diagnostics: { phase: 'provider-request', httpStatus: 400, retryCount: 0, remainingWork: 6 },
          counts: { urls: 0, attempts: 1, failures: 1, skipped: 5 },
        }),
        { errorCode: 'RATE_LIMITED' },
      ])
    })

    it('reports a missing connection and a missing site by reason', async () => {
      const noConnection = await queueRun()
      await expect(executeBingInspectSitemap(db, noConnection, projectId, {
        config: { apiUrl: 'http://localhost:4100', database: '/tmp/x', apiKey: 'cnry_test' }, pacedDeps: instant,
      })).rejects.toThrow('No Bing connection')
      const noSite = await queueRun()
      await expect(executeBingInspectSitemap(db, noSite, projectId, {
        config: {
          apiUrl: 'http://localhost:4100', database: '/tmp/x', apiKey: 'cnry_test',
          bing: { connections: [{
            domain: 'harborline-coatings.example.com', apiKey: 'k', siteUrl: null,
            createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
          }] },
        },
        pacedDeps: instant,
      })).rejects.toThrow('No Bing site configured')

      expect(trackEvent.mock.calls.map((call) => call.slice(1))).toEqual([
        [
          expect.objectContaining({ feature: 'bing', operation: 'inspect', trigger: 'manual', status: 'failed', reasonCode: 'NOT_CONNECTED', errorName: 'Error', durationBucket: 'under_1s', operationKind: 'url-coverage', diagnostics: { phase: 'setup' } }),
          { errorCode: 'NOT_CONNECTED' },
        ],
        [
          expect.objectContaining({ feature: 'bing', operation: 'inspect', trigger: 'manual', status: 'failed', reasonCode: 'PROPERTY_NOT_FOUND', errorName: 'Error', durationBucket: 'under_1s', operationKind: 'url-coverage', diagnostics: { phase: 'setup' } }),
          { errorCode: 'PROPERTY_NOT_FOUND' },
        ],
      ])
    })

    it('stops on an exhausted account throttle and resumes with unfinished URLs before refreshing successes', async () => {
      const s = await startSitemapServer({ '/sitemap.xml': sitemapOf(5) })
      server = s.server
      const bingModule = await import('@canonry/canonry-integration-bing')
      const throttle = new BingApiError('ThrottleHost', 400, 5, '120')
      throttle.retryCount = 4
      const read = vi.spyOn(bingModule, 'getUrlInfo').mockImplementation(async (_apiKey, _site, url) => {
        if (url.endsWith('/p2')) throw throttle
        return { Url: url, HttpStatus: 200, DocumentSize: 1000 }
      })
      const opts = { sitemapUrl: `${s.baseUrl}/sitemap.xml`, config: buildConfig('harborline-coatings.example.com', s.baseUrl), pacedDeps: instant }

      const first = await queueRun()
      await executeBingInspectSitemap(db, first, projectId, opts)

      expect(read.mock.calls.map((call) => call[2])).toEqual([
        'https://harborline-coatings.example.com/p0', 'https://harborline-coatings.example.com/p1', 'https://harborline-coatings.example.com/p2',
      ])
      expect(db.select().from(runs).where(eq(runs.id, first)).get()).toMatchObject({ status: RunStatuses.partial, error: expect.stringContaining('3 of 5') })
      expect(db.select().from(bingUrlInspections).where(eq(bingUrlInspections.syncRunId, first)).all()).toHaveLength(2)
      expect(featureCompleted()).toEqual([
        expect.objectContaining({
          operationKind: 'url-coverage', status: 'partial', reasonCode: 'RATE_LIMITED',
          counts: { urls: 2, attempts: 3, failures: 1, skipped: 2 },
          diagnostics: { phase: 'provider-request', httpStatus: 400, retryCount: 4, retryAfterBucket: '1m_to_5m', remainingWork: 3 },
        }),
        { errorCode: 'RATE_LIMITED' },
      ])

      read.mockClear().mockImplementation(async (_apiKey, _site, url) => ({ Url: url, HttpStatus: 200, DocumentSize: 1000 }))
      const resumed = await queueRun()
      await executeBingInspectSitemap(db, resumed, projectId, opts)

      expect(read.mock.calls.slice(0, 3).map((call) => call[2])).toEqual([
        'https://harborline-coatings.example.com/p2', 'https://harborline-coatings.example.com/p3', 'https://harborline-coatings.example.com/p4',
      ])
      expect(db.select().from(runs).where(eq(runs.id, resumed)).get()).toMatchObject({ status: RunStatuses.completed, error: null })
      expect(db.select().from(bingUrlInspections).all()).toHaveLength(7)
    })

    it.each([
      { what: 'the sign-in ends', cause: bingSignInEnded('harborline-coatings'), reasonCode: 'INVALID_CREDENTIALS' },
      { what: 'somebody connects an API key meanwhile', cause: bingConnectionChanged(), reasonCode: 'OPERATION_IN_PROGRESS' },
    ])('stops when $what, and gives that as the first reason', async ({ cause, reasonCode }) => {
      const s = await startSitemapServer({ '/sitemap.xml': sitemapOf(4) })
      server = s.server
      const bingModule = await import('@canonry/canonry-integration-bing')
      const read = vi.spyOn(bingModule, 'getUrlInfo').mockImplementation(async (_credential, _site, url) => {
        if (url.endsWith('/p1')) throw cause
        return { Url: url, HttpStatus: 200, DocumentSize: 1000 }
      })
      const config = buildConfig('harborline-coatings.example.com', s.baseUrl)
      const connection = config.bing!.connections![0]!
      delete connection.apiKey
      connection.oauth = { grantId: 'grant', accountKey: 'account', accessToken: 'access', refreshToken: 'refresh', tokenExpiresAt: '2999-01-01T00:00:00Z' }
      const getCredential = (project: BingProject) => bingCredentialFor(db, config, project, vi.fn())
      const opts = { sitemapUrl: `${s.baseUrl}/sitemap.xml`, config, getCredential, pacedDeps: instant }

      const cutShort = await queueRun()
      await executeBingInspectSitemap(db, cutShort, projectId, opts)
      expect(read).toHaveBeenCalledTimes(2)
      expect(read.mock.lastCall![0]).toMatchObject({ accountKey: 'account' })
      expect(db.select().from(runs).where(eq(runs.id, cutShort)).get()).toMatchObject({
        status: RunStatuses.partial, error: expect.stringContaining(`${cause.message} Stopped after provider failures; 3 of 4 pages`),
      })

      // The next run reads the crawl issues first. That read may fail for any other reason, but not for this one.
      vi.spyOn(bingModule, 'getCrawlIssues').mockRejectedValue(cause)
      const refused = await queueRun()
      await expect(executeBingInspectSitemap(db, refused, projectId, opts)).rejects.toThrow(cause)
      expect(read).toHaveBeenCalledTimes(2)
      expect(trackEvent.mock.calls.filter(([event]) => event === 'feature.completed').map(([, props]) => props)).toEqual([
        expect.objectContaining({ status: 'partial', reasonCode }),
        expect.objectContaining({ status: 'failed', reasonCode }),
      ])
    })

    it('checks one batch per run, completes it, and rotates the rest in on later runs', async () => {
      // This Bing answers ten page checks per clock minute and refuses the rest,
      // as the real one does. A run that outpaces it ends partial every day.
      const s = await startSitemapServer({ '/sitemap.xml': sitemapOf(45) })
      server = s.server
      const bingModule = await import('@canonry/canonry-integration-bing')
      let now = Date.parse('2026-12-22T13:01:34Z')
      const perMinute = new Map<number, number>()
      const read = vi.spyOn(bingModule, 'getUrlInfo').mockImplementation(async (_apiKey, _site, url) => {
        const minute = Math.floor(now / 60_000)
        const used = (perMinute.get(minute) ?? 0) + 1
        perMinute.set(minute, used)
        if (used > 10) throw throttled()
        return { Url: url, HttpStatus: 200, DocumentSize: 1000 }
      })
      const pacedDeps = { sleep: async (ms: number) => { now += ms }, jitter: () => 0 }
      const opts = { sitemapUrl: `${s.baseUrl}/sitemap.xml`, config: buildConfig('harborline-coatings.example.com', s.baseUrl), pacedDeps }
      const page = (i: number) => `https://harborline-coatings.example.com/p${i}`
      const pages = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => page(from + i))

      const first = await queueRun()
      await executeBingInspectSitemap(db, first, projectId, opts)

      expect(BING_INSPECT_RUN_MAX_URLS).toBe(20)
      expect(read.mock.calls.map((call) => call[2])).toEqual(pages(0, 19))
      expect(db.select().from(runs).where(eq(runs.id, first)).get()).toMatchObject({ status: RunStatuses.completed, error: null })
      expect(featureCompleted()).toEqual([
        expect.objectContaining({
          status: 'succeeded', operationKind: 'url-coverage',
          counts: { urls: 20, attempts: 20, failures: 0, skipped: 25 },
        }),
        undefined,
      ])

      read.mockClear()
      await executeBingInspectSitemap(db, await queueRun(), projectId, opts)
      expect(read.mock.calls.map((call) => call[2])).toEqual(pages(20, 39))

      // Never-checked pages first, then the stalest.
      read.mockClear()
      const third = await queueRun()
      await executeBingInspectSitemap(db, third, projectId, opts)
      expect(read.mock.calls.map((call) => call[2])).toEqual([...pages(40, 44), ...pages(0, 14)])
      expect(db.select().from(runs).where(eq(runs.id, third)).get()).toMatchObject({ status: RunStatuses.completed, error: null })
      // One of the ten stays free for a page someone checks by hand.
      expect(Math.max(...perMinute.values())).toBe(9)
    })

    it('does not start URL requests when crawl enrichment has already exhausted the account throttle', async () => {
      const s = await startSitemapServer({ '/sitemap.xml': sitemapOf(3) })
      server = s.server
      const bingModule = await import('@canonry/canonry-integration-bing')
      vi.spyOn(bingModule, 'getCrawlIssues').mockRejectedValue(throttled())
      const read = vi.spyOn(bingModule, 'getUrlInfo').mockImplementation(async (_apiKey, _site, url) => ({ Url: url, HttpStatus: 200, DocumentSize: 1000 }))
      const runId = await queueRun()

      await expect(executeBingInspectSitemap(db, runId, projectId, {
        sitemapUrl: `${s.baseUrl}/sitemap.xml`, config: buildConfig('harborline-coatings.example.com', s.baseUrl), pacedDeps: instant,
      })).rejects.toThrow('ThrottleHost')

      expect(read).not.toHaveBeenCalled()
      expect(db.select().from(bingCoverageSnapshots).all()).toEqual([])
      expect(featureCompleted()).toEqual([
        expect.objectContaining({ status: 'failed', reasonCode: 'RATE_LIMITED', counts: { urls: 0, attempts: 0, failures: 0, skipped: 3 } }),
        { errorCode: 'RATE_LIMITED' },
      ])
    })
  })
})
