import { describe, it, beforeEach, afterEach, expect, onTestFinished, vi } from 'vitest'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { enablePage, googleApiOff, SEARCH_CONSOLE_API } from '../../contracts/test/fixtures/google-refusals.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys } from '@canonry/canonry-db'
import { createServer } from '../src/server.js'
import { ApiClient } from '../src/client.js'
import { RunKinds, RunStatuses } from '@canonry/canonry-contracts'

/** Drive the polling sleep while the loopback HTTP requests and the real sync worker continue on the event loop. */
function skipPollingWaits(): void {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const clock = setInterval(() => { vi.advanceTimersByTime(2_000) }, 25)
  onTestFinished(() => {
    clearInterval(clock)
    vi.useRealTimers()
  })
}

describe('google CLI commands', () => {
  let tmpDir: string
  let origConfigDir: string | undefined
  let client: ApiClient
  let close: () => Promise<void>

  beforeEach(async () => {
    tmpDir = path.join(os.tmpdir(), `canonry-google-cmd-test-${crypto.randomUUID()}`)
    fs.mkdirSync(tmpDir, { recursive: true })
    origConfigDir = process.env.CANONRY_CONFIG_DIR
    process.env.CANONRY_CONFIG_DIR = tmpDir

    const dbPath = path.join(tmpDir, 'data.db')
    const configPath = path.join(tmpDir, 'config.yaml')

    const db = createTestDatabase(dbPath)

    const apiKeyPlain = `cnry_${crypto.randomBytes(16).toString('hex')}`
    const hashed = crypto.createHash('sha256').update(apiKeyPlain).digest('hex')
    db.insert(apiKeys).values({
      id: crypto.randomUUID(),
      name: 'test',
      keyHash: hashed,
      keyPrefix: apiKeyPlain.slice(0, 8),
      createdAt: new Date().toISOString(),
    }).run()

    const now = new Date().toISOString()
    const gscConn = {
      domain: 'example.com',
      connectionType: 'gsc' as const,
      propertyId: 'sc-domain:example.com',
      accessToken: 'fake-access-token',
      refreshToken: 'fake-refresh-token',
      tokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      scopes: [],
      createdAt: now,
      updatedAt: now,
    }

    const config = {
      apiUrl: 'http://localhost:0',
      database: dbPath,
      apiKey: apiKeyPlain,
      providers: {},
      google: {
        clientId: 'fake-client-id',
        clientSecret: 'fake-client-secret',
        connections: [gscConn],
      },
    }

    fs.writeFileSync(configPath, JSON.stringify(config), 'utf-8')

    const app = await createServer({
      config: config as Parameters<typeof createServer>[0]['config'],
      db,
      logger: false,
    })
    await app.listen({ host: '127.0.0.1', port: 0 })

    const addr = app.server.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    const serverUrl = `http://127.0.0.1:${port}`

    config.apiUrl = serverUrl
    fs.writeFileSync(configPath, JSON.stringify(config), 'utf-8')

    close = async () => {
      await app.close()
      db.$client.close()
    }
    client = new ApiClient(serverUrl, apiKeyPlain)
  })

  afterEach(async () => {
    await close()
    if (origConfigDir === undefined) {
      delete process.env.CANONRY_CONFIG_DIR
    } else {
      process.env.CANONRY_CONFIG_DIR = origConfigDir
    }
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true })
  })

  it('googleInspectSitemap prints run ID after queuing', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const { googleInspectSitemap } = await import('../src/commands/google.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await googleInspectSitemap('test-proj', { wait: false })
    } finally {
      console.log = origLog
    }

    const output = logs.join('\n')
    expect(output).toMatch(/Sitemap inspection started/)
  })

  it('googleSetSitemap prints confirmation after saving sitemap URL', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const { googleSetSitemap } = await import('../src/commands/google.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await googleSetSitemap('test-proj', 'https://example.com/sitemap.xml')
    } finally {
      console.log = origLog
    }

    expect(logs.join('\n')).toMatch(/GSC sitemap URL set to/)
    expect(logs.join('\n')).toMatch(/https:\/\/example\.com\/sitemap\.xml/)
  })

  it('googleListSitemaps rejects when the GSC access token is rejected by Google', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const originalFetch = globalThis.fetch
    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('googleapis.com/webmasters')) {
        return new Response('Unauthorized', { status: 401 })
      }
      return originalFetch(input, init)
    }

    const { googleListSitemaps } = await import('../src/commands/google.js')
    try {
      // A Google 401 is mapped to a non-retryable FORBIDDEN with a reconnect
      // hint (never a canonry 401, which would falsely read as session expiry).
      await expect(() => googleListSitemaps('test-proj', {})).rejects.toThrow(/expired or was revoked\. Reconnect Google Search Console/)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('googleDiscoverSitemaps rejects when the GSC access token is rejected by Google', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const originalFetch = globalThis.fetch
    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('googleapis.com/webmasters')) {
        return new Response('Unauthorized', { status: 401 })
      }
      return originalFetch(input, init)
    }

    const { googleDiscoverSitemaps } = await import('../src/commands/google.js')
    try {
      await expect(() => googleDiscoverSitemaps('test-proj', { wait: false })).rejects.toThrow(/expired or was revoked\. Reconnect Google Search Console/)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  it('googleRequestIndexing prints the scope notice and success output for one request', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const originalFetch = globalThis.fetch
    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      // Only intercept Google Indexing API calls
      if (url.includes('indexing.googleapis.com')) {
        return new Response(JSON.stringify({
          urlNotificationMetadata: {
            url: 'https://example.com/page',
            latestUpdate: {
              url: 'https://example.com/page',
              type: 'URL_UPDATED',
              notifyTime: '2026-03-17T12:00:00Z',
            },
          },
        }), { status: 200 })
      }
      return originalFetch(input, init)
    }

    const { googleRequestIndexing } = await import('../src/commands/google.js')
    const logs: string[] = []
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await googleRequestIndexing('test-proj', { url: 'https://example.com/page' })
      expect(errors.mock.calls.flat().join(' ')).toMatch(/JobPosting or BroadcastEvent/)
    } finally {
      errors.mockRestore()
      console.log = origLog
      globalThis.fetch = originalFetch
    }

    const output = logs.join('\n')
    expect(output).toMatch(/Indexing requested: https:\/\/example\.com\/page/)
    expect(output).toMatch(/Notified at:/)
    expect(output).toMatch(/Type: URL_UPDATED/)
  })

  it('googleRequestIndexing outputs JSON when format is json', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const originalFetch = globalThis.fetch
    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('indexing.googleapis.com')) {
        return new Response(JSON.stringify({
          urlNotificationMetadata: {
            url: 'https://example.com/page',
            latestUpdate: {
              url: 'https://example.com/page',
              type: 'URL_UPDATED',
              notifyTime: '2026-03-17T12:00:00Z',
            },
          },
        }), { status: 200 })
      }
      return originalFetch(input, init)
    }

    const { googleRequestIndexing } = await import('../src/commands/google.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await googleRequestIndexing('test-proj', { url: 'https://example.com/page', format: 'json' })
    } finally {
      console.log = origLog
      globalThis.fetch = originalFetch
    }

    const parsed = JSON.parse(logs.join('\n')) as { summary: { total: number; succeeded: number }; results: Array<{ status: string }> }
    expect(parsed.summary.total).toBe(1)
    expect(parsed.summary.succeeded).toBe(1)
    expect(parsed.results[0]!.status).toBe('success')
  })

  it.each(['text', 'json'])('googleRefresh completes one GSC sync and reports empty coverage in %s', async format => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const { googleRefresh } = await import('../src/commands/google.js')
    const originalFetch = globalThis.fetch
    const provider = Promise.withResolvers<void>()
    const statuses: string[] = []
    let statusAtCoverage: string | undefined
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('googleapis.com')) {
        await provider.promise
        return Response.json({ rows: [] })
      }
      const pathname = new URL(url).pathname
      if (pathname.endsWith('/google/gsc/coverage')) statusAtCoverage = statuses.at(-1)
      const response = await originalFetch(input, init)
      if (/\/api\/v1\/runs\/[^/]+$/.test(pathname)) {
        const run = await response.clone().json() as { status: string }
        statuses.push(run.status)
        provider.resolve()
      }
      return response
    })
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    onTestFinished(() => {
      provider.resolve()
      output.mockRestore()
      transport.mockRestore()
    })
    skipPollingWaits()
    await googleRefresh('test-proj', format === 'json' ? format : undefined)
    expect([RunStatuses.queued, RunStatuses.running]).toContain(statuses[0])
    expect([RunStatuses.completed, RunStatuses.partial]).toContain(statusAtCoverage)
    const printed = output.mock.calls.flat().join('\n')
    if (format === 'json') expect(JSON.parse(printed)).toMatchObject({ summary: { total: 0 } })
    else expect(printed).toMatch(/No URL inspections found/)
    expect(await client.listRuns('test-proj', 2, RunKinds['gsc-sync'])).toHaveLength(1)
  }, 30_000)

  it.each(['google', 'bing'])('%s inspections shows which signal blocks a page, and a question mark for one it could not read', async (engine) => {
    const row = { id: 'i', url: 'https://example.com/a', inspectedAt: '2026-12-01T00:00:00.000Z' }
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => (input instanceof Request ? input.url : String(input)).includes('/inspections')
      ? Response.json([
        { ...row, localBlocked: true, localBlockReason: 'robots-disallow' }, { ...row, localBlocked: false, localBlockReason: null },
        { ...row, localBlocked: null, localBlockReason: null }, row,
      ])
      : Response.json({}))
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    onTestFinished(() => {
      output.mockRestore()
      transport.mockRestore()
    })
    if (engine === 'google') await (await import('../src/commands/google.js')).googleInspections('test-proj', {})
    else await (await import('../src/commands/bing.js')).bingInspections('test-proj', {})
    const lines = output.mock.calls.flat().join('\n').split('\n')
    expect(lines.filter((line) => line.includes(row.url)).map((line) => line.trim().split(/\s+/).at(-2))).toEqual(['robots', 'No', '?', '?'])
  })

  it('rich-result-issues names the severity, type and pages, and never calls an unread page clean', async () => {
    const page = { url: 'https://example.com/a', itemCount: 1, itemNames: [], crawlTime: '2026-12-01T00:00:00Z', inspectedAt: '2026-12-02T00:00:00.000Z' }
    const issue = { key: 'k', richResultType: '', message: 'Bad date', severity: 'WARNING', affectedPages: 7, pages: Array.from({ length: 6 }, () => page) }
    const answers = [
      { pagesChecked: 9, pagesUnknown: 2, lastInspectedAt: page.inspectedAt, issues: [issue] },
      { pagesChecked: 0, pagesUnknown: 4, lastInspectedAt: page.inspectedAt, issues: [] },
      { pagesChecked: 0, pagesUnknown: 4, lastInspectedAt: page.inspectedAt, issues: [] },
    ]
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => (input instanceof Request ? input.url : String(input)).includes('/rich-result-issues')
      ? Response.json(answers.shift())
      : Response.json({}))
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    onTestFinished(() => {
      output.mockRestore()
      transport.mockRestore()
    })
    const { googleRichResultIssues } = await import('../src/commands/google.js')
    await googleRichResultIssues('test-proj')
    const printed = output.mock.calls.flat().join('\n')
    expect(printed).toMatch(/9 pages checked, not known for 2[\s\S]*Warning: Bad date\n {4}Type not named by Google · 7 pages/)
    expect(printed).toContain('and 2 more')
    expect(printed.match(/crawled: 2026-12-01/g)).toHaveLength(5)
    output.mockClear()
    await googleRichResultIssues('test-proj')
    expect(output.mock.calls.flat().join('\n')).toMatch(/^Not known yet for 4 inspected pages/)
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation(() => true)
    onTestFinished(() => stdout.mockRestore())
    await googleRichResultIssues('test-proj', 'jsonl')
    expect(JSON.parse(stdout.mock.calls.flat().join(''))).toMatchObject({ kind: 'gsc-rich-result-issues', project: 'test-proj', pagesChecked: 0, pagesUnknown: 4 })
  })

  it('googleSync --wait ends with the reason the run recorded, or with what the finished run saved', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const { googleSync } = await import('../src/commands/google.js')
    const originalFetch = globalThis.fetch
    let google = () => Response.json(googleApiOff(SEARCH_CONSOLE_API), { status: 403 })
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      return url.includes('googleapis.com') ? google() : originalFetch(input, init)
    })
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    onTestFinished(() => {
      output.mockRestore()
      transport.mockRestore()
    })
    skipPollingWaits()

    await expect(googleSync('test-proj', { wait: true, format: 'json' })).rejects.toMatchObject({
      code: 'GOOGLE_SYNC_FAILED',
      exitCode: 1,
      message: 'GSC sync failed: The Google Search Console API is not enabled for your Google Cloud project (project 123456789). '
        + `Enable it on this page, wait a few minutes, then try again: ${enablePage(SEARCH_CONSOLE_API.service)}`,
      details: { project: 'test-proj', runId: expect.any(String), status: 'failed' },
    })
    expect(output).not.toHaveBeenCalled()

    google = () => Response.json({ rows: [] })
    await googleSync('test-proj', { wait: true, format: 'json' })
    expect(JSON.parse(output.mock.calls.flat().join('\n'))).toMatchObject({
      kind: 'gsc-sync',
      status: 'completed',
      startedAt: expect.any(String),
      finishedAt: expect.any(String),
      syncSummary: { type: 'gsc', searchRows: 0 },
    })
  }, 30_000)

  it.each([
    { command: 'googleSync', post: { id: 'run_1', kind: 'gsc-sync', status: 'queued' }, subject: 'GSC sync', code: 'GOOGLE_SYNC_FAILED' },
    { command: 'googleInspectSitemap', post: { id: 'run_1', kind: 'inspect-sitemap', status: 'queued' }, subject: 'Sitemap inspection', code: 'GOOGLE_INSPECT_SITEMAP_FAILED' },
    {
      command: 'googleDiscoverSitemaps', subject: 'Sitemap inspection', code: 'GOOGLE_DISCOVER_SITEMAPS_FAILED',
      post: { sitemaps: [], primarySitemapUrl: 'https://example.com/sitemap.xml', run: { id: 'run_1', kind: 'inspect-sitemap', status: 'queued' } },
    },
  ] as const)('$command --wait says how the run ended, and why', async ({ command, post, subject, code }) => {
    const google = await import('../src/commands/google.js')
    const run = { id: 'run_1', startedAt: '2026-10-01T00:00:00.000Z', finishedAt: '2026-10-01T00:01:00.000Z' }
    let ended: Record<string, unknown> = {}
    const transport = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const method = input instanceof Request ? input.method : init?.method
      return Response.json(method === 'POST' ? post : { ...run, ...ended })
    })
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    onTestFinished(() => {
      output.mockRestore()
      transport.mockRestore()
    })
    skipPollingWaits()

    // A cancel ends the wait too: a run stays cancelled.
    for (const [status, error, message] of [
      ['cancelled', { message: 'Cancelled by user' }, `${subject} cancelled: Cancelled by user`],
      ['failed', null, `${subject} failed.`],
    ] as const) {
      ended = { status, error }
      await expect(google[command]('test-proj', { wait: true, format: 'json' })).rejects.toMatchObject({
        code, exitCode: 1, message, details: { project: 'test-proj', runId: 'run_1', status },
      })
    }
    expect(output).not.toHaveBeenCalled()

    // The finished run replaces what was still empty in the answer that queued it.
    const syncSummary = { type: 'gsc', searchRows: 3 }
    ended = { status: 'completed', error: null, syncSummary }
    await google[command]('test-proj', { wait: true, format: 'json' })
    const printed = JSON.parse(output.mock.calls.flat().join('\n'))
    expect('run' in post ? printed.run : printed).toEqual({ ...('run' in post ? post.run : post), ...run, ...ended })

    if (command === 'googleSync') return
    output.mockClear()
    ended = { status: 'partial', error: { message: 'GSC API error (400): invalid url' } }
    await google[command]('test-proj', { wait: true })
    expect(output.mock.calls.flat().at(-1)).toBe('Sitemap inspection completed with some errors: GSC API error (400): invalid url')
  })

  it('googleRequestIndexing throws a usage error when neither URL nor --all-unindexed is provided', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const { googleRequestIndexing } = await import('../src/commands/google.js')
    await expect(() => googleRequestIndexing('test-proj', {})).rejects.toThrow('provide a URL or use --all-unindexed')
  })

  it('googleRequestIndexing --wait confirms indexing when URL Inspection returns verdict=PASS', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const originalFetch = globalThis.fetch
    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('indexing.googleapis.com')) {
        return new Response(JSON.stringify({
          urlNotificationMetadata: {
            url: 'https://example.com/page',
            latestUpdate: {
              url: 'https://example.com/page',
              type: 'URL_UPDATED',
              notifyTime: '2026-03-17T12:00:00Z',
            },
          },
        }), { status: 200 })
      }
      if (url.includes('searchconsole.googleapis.com') && url.includes('urlInspection')) {
        return new Response(JSON.stringify({
          inspectionResult: {
            indexStatusResult: {
              verdict: 'PASS',
              coverageState: 'Submitted and indexed',
              indexingState: 'INDEXING_ALLOWED',
              googleCanonical: 'https://example.com/page',
            },
          },
        }), { status: 200 })
      }
      return originalFetch(input, init)
    }

    const { googleRequestIndexing } = await import('../src/commands/google.js')
    const logs: string[] = []
    const origLog = console.log
    console.log = (...args: unknown[]) => logs.push(args.join(' '))
    try {
      await googleRequestIndexing('test-proj', {
        url: 'https://example.com/page',
        wait: true,
        waitTimeoutMs: 3_000,
        waitPollIntervalMs: 50,
      })
    } finally {
      console.log = origLog
      globalThis.fetch = originalFetch
    }

    const output = logs.join('\n')
    expect(output).toMatch(/verdict=PASS/)
    expect(output).toMatch(/indexed in Google Search/)
  })

  it('googleRequestIndexing --wait does NOT confirm when only indexingState=INDEXING_ALLOWED (verdict missing)', async () => {
    await client.putProject('test-proj', {
      displayName: 'Test',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
    })

    const originalFetch = globalThis.fetch
    globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('indexing.googleapis.com')) {
        return new Response(JSON.stringify({
          urlNotificationMetadata: {
            url: 'https://example.com/page',
            latestUpdate: {
              url: 'https://example.com/page',
              type: 'URL_UPDATED',
              notifyTime: '2026-03-17T12:00:00Z',
            },
          },
        }), { status: 200 })
      }
      if (url.includes('searchconsole.googleapis.com') && url.includes('urlInspection')) {
        // Regression guard: returning INDEXING_ALLOWED alone (no PASS verdict)
        // previously made canonry declare "indexed" — it must now keep waiting
        // and eventually time out.
        return new Response(JSON.stringify({
          inspectionResult: {
            indexStatusResult: {
              indexingState: 'INDEXING_ALLOWED',
              verdict: 'NEUTRAL',
              coverageState: 'Crawled - currently not indexed',
            },
          },
        }), { status: 200 })
      }
      return originalFetch(input, init)
    }

    const { googleRequestIndexing } = await import('../src/commands/google.js')
    try {
      await expect(() =>
        googleRequestIndexing('test-proj', {
          url: 'https://example.com/page',
          wait: true,
          waitTimeoutMs: 500,
          waitPollIntervalMs: 50,
        }),
      ).rejects.toThrow(/Timed out waiting for Google to report verdict=PASS/)
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})
