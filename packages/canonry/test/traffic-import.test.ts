import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { constants as zlibConstants, gunzipSync, gzipSync } from 'node:zlib'
import Fastify from 'fastify'
import { sql } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { apiRoutes, hashApiKey } from '@canonry/canonry-api-routes'
import { aiReferralEventsHourly, apiKeys, crawlerEventsHourly, createClient, migrate, projects, trafficLogImportHours, trafficSources } from '@canonry/canonry-db'
import { TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH, TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH, TrafficLogFormats, TrafficLogLineIssues, TrafficSourceStatuses, TrafficSourceTypes, VerificationStatuses, shellQuote, type TrafficLogImportResponse } from '@canonry/canonry-contracts'
import { AccessLogChunker, readAccessLogText } from '@canonry/canonry-integration-traffic'
import { ApiClient } from '../src/client.js'
import { CliError } from '../src/cli-error.js'
import { dispatchRegisteredCommand } from '../src/cli-dispatch.js'
import { TRAFFIC_CLI_COMMANDS } from '../src/cli-commands/traffic.js'
import { registerMcpHttpRoutes, type McpHttpOptions } from '../src/mcp-http.js'
import {
  ACCESS_LOG_FIXTURE_EXPECTED,
  ACCESS_LOG_SITE_HOST,
  CHROME_UA,
  GPTBOT_IP,
  GPTBOT_UA,
  buildAccessLogFixture,
  combinedLine,
} from '../../integration-traffic/test/fixtures/access-log-fixture.js'

const state = vi.hoisted(() => ({ client: undefined as unknown }))
vi.mock('../src/client.js', async importOriginal => ({
  ...await importOriginal(),
  createApiClient: () => state.client,
}))
const { addTrafficImportResponse, emptyTrafficImportSummary, readAccessLogLines, trafficImport } = await import('../src/commands/traffic-import.js')

const DAY_MS = 86_400_000
const BASE = (() => {
  const midnight = new Date()
  midnight.setUTCHours(0, 0, 0, 0)
  return midnight.getTime() - 10 * DAY_MS
})()
const TOKEN = 'cnry_traffic_import_root'

/**
 * Two days of the mixed fixture with a day of people's browsing between
 * them: more lines and bytes than one request carries, so the file is sent
 * in parts, with AI lines in the first part and the last. `sentWhileReading`
 * counts the parts sent before the file's end; the rest are sent after it.
 */
function largeLog(browsing = 7_000): { lines: string[], parts: number, sentWhileReading: number } {
  const between = Math.floor(70_000_000 / browsing)
  const day = Array.from({ length: browsing }, (_, index) => combinedLine({
    client: `198.51.100.${index % 250}`, at: BASE + DAY_MS + index * between, request: `GET /guides/page-${index % 400} HTTP/1.1`,
    status: 200, bytes: 4_000 + index, referer: 'https://www.google.com/', userAgent: CHROME_UA,
  }))
  const lines = [...buildAccessLogFixture(BASE).lines, ...day, ...buildAccessLogFixture(BASE + 2 * DAY_MS).lines]
  const chunker = new AccessLogChunker()
  const sentWhileReading = lines.flatMap(line => chunker.push(line)).length
  return { lines, parts: sentWhileReading + chunker.finish().length, sentWhileReading }
}

/** A CliError as `ApiClient` throws it for an API refusal. */
function apiRefusal(): CliError {
  return new CliError({
    code: 'VALIDATION_ERROR',
    message: 'Traffic source "log-1" is staged: another source records the project\'s traffic.',
    details: { reason: 'traffic-log-source-staged', recordingSourceId: 'cloud-run-1', httpStatus: 400, requestId: 'req-1' },
  })
}

const cleanup: Array<() => Promise<void> | void> = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const close of cleanup.splice(0).reverse()) await close()
})

async function harness() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-traffic-import-'))
  const db = createClient(path.join(dir, 'test.db'))
  migrate(db)
  const now = new Date().toISOString()
  db.insert(projects).values({
    id: 'project-site', name: 'site', displayName: 'Site', canonicalDomain: 'https://www.example.com', country: 'US', language: 'en', createdAt: now, updatedAt: now,
  }).run()
  db.insert(apiKeys).values({ id: 'root', name: 'root', keyHash: hashApiKey(TOKEN), keyPrefix: TOKEN.slice(0, 9), scopes: ['*'], createdAt: now }).run()
  const app = Fastify()
  // What the import route received, for checking what a client forwards.
  const importBodies: unknown[] = []
  app.addHook('preHandler', async (request) => {
    if (request.method === 'POST' && request.url.split('?')[0]!.endsWith('/traffic/import')) importBodies.push(request.body)
  })
  const options: McpHttpOptions = { db, selfApiUrl: '' }
  app.register(apiRoutes, { db, registerAuthenticatedRoutes: scope => registerMcpHttpRoutes(scope, options) })
  cleanup.push(async () => { await app.close(); db.$client.close(); fs.rmSync(dir, { recursive: true, force: true }) })
  await app.listen({ host: '127.0.0.1', port: 0 })
  const address = app.server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test address')
  const origin = `http://127.0.0.1:${address.port}`
  options.selfApiUrl = origin
  const api = new ApiClient(origin, TOKEN, { skipProbe: true })
  state.client = api
  const writeLog = (name: string, lines: string[], gzip = false) => {
    const file = path.join(dir, name)
    const text = `${lines.join('\n')}\n`
    fs.writeFileSync(file, gzip ? gzipSync(text) : text)
    return file
  }
  const crawlerHits = () => Number(db.select({ total: sql<number>`COALESCE(SUM(${crawlerEventsHourly.hits}), 0)` }).from(crawlerEventsHourly).get()!.total)
  const ledgerLines = () => Number(db.select({ total: sql<number>`COALESCE(SUM(${trafficLogImportHours.lineCount}), 0)` }).from(trafficLogImportHours).get()!.total)
  const referralSessions = () => Number(db.select({ total: sql<number>`COALESCE(SUM(${aiReferralEventsHourly.sessionsOrHits}), 0)` }).from(aiReferralEventsHourly).get()!.total)
  return { api, db, origin, importBodies, writeLog, crawlerHits, ledgerLines, referralSessions }
}

async function importJson(file: string): Promise<Record<string, unknown>> {
  const output = vi.spyOn(console, 'log').mockImplementation(() => {})
  await trafficImport('site', { file, logFormat: 'combined', format: 'json' })
  expect(output).toHaveBeenCalledOnce()
  const summary = JSON.parse(output.mock.calls[0]![0] as string) as Record<string, unknown>
  output.mockRestore()
  return summary
}

describe('canonry traffic import', () => {
  it('imports a gzip log larger than one request, and a second run counts nothing twice', async () => {
    const h = await harness()
    const log = largeLog()
    expect(log.parts).toBeGreaterThanOrEqual(2)
    const file = h.writeLog('access.log.2.gz', log.lines, true)

    const first = await importJson(file)
    expect(first).toEqual({
      file,
      parts: log.parts,
      sourceId: expect.any(String),
      sourceCreated: true,
      format: 'combined',
      linesRead: 2 * ACCESS_LOG_FIXTURE_EXPECTED.linesRead + 7_000,
      linesParsed: 2 * ACCESS_LOG_FIXTURE_EXPECTED.linesParsed + 7_000,
      linesSkipped: 16,
      selfTrafficExcluded: 4,
      linesWithoutAiEvidence: 2 * ACCESS_LOG_FIXTURE_EXPECTED.linesWithoutAiEvidence + 7_000,
      linesImported: 48,
      linesDuplicate: 0,
      linesCoveredByOtherSource: 0,
      crawlerHits: 20,
      aiUserFetchHits: 8,
      aiUserFetchLikelyFakeHits: 4,
      aiUserFetchBrowserNonPageHits: 0,
      aiReferralHits: 14,
      unrecognizedAgentHits: 2,
      crawlerBucketRows: 18,
      aiUserFetchBucketRows: 8,
      aiReferralBucketRows: 10,
      sampleRows: 48,
      firstRequestAt: new Date(BASE + 15 * 60_000).toISOString(),
      lastRequestAt: new Date(BASE + 2 * DAY_MS + 13 * 3_600_000).toISOString(),
      recordedThrough: new Date(BASE + 2 * DAY_MS + 13 * 3_600_000).toISOString(),
      issueCounts: ACCESS_LOG_FIXTURE_EXPECTED.issueCounts.map(entry => ({ ...entry, lines: entry.lines * 2 })),
      issues: [48, 49, 50, 51, 52, 53, 54, 55].flatMap(line => [line, line + 7_055])
        .sort((a, b) => a - b)
        .map(lineNumber => ({ lineNumber, reason: expect.any(String) })),
    })
    expect(h.crawlerHits()).toBe(20)
    expect(h.ledgerLines()).toBe(48)

    const again = await importJson(file)
    expect(again).toMatchObject({
      parts: log.parts, sourceId: first.sourceId, sourceCreated: false,
      linesImported: 0, linesDuplicate: 48, crawlerHits: 0, aiReferralHits: 0, sampleRows: 0,
      recordedThrough: first.recordedThrough,
    })
    expect(h.crawlerHits()).toBe(20)
    expect(h.ledgerLines()).toBe(48)
  })

  it('stops at a failed request, says how to finish, and the same command then finishes', async () => {
    const h = await harness()
    // The second part fails while the file is still being read.
    const log = largeLog(14_000)
    expect(log.sentWhileReading).toBeGreaterThanOrEqual(2)
    const file = h.writeLog('access.log', log.lines)
    const send = vi.spyOn(h.api, 'trafficImport')
    send.mockImplementationOnce((project, body) => ApiClient.prototype.trafficImport.call(h.api, project, body))
    send.mockRejectedValueOnce(new Error('socket hang up'))

    const failed = await trafficImport('site', { file, logFormat: 'combined', format: 'json' }).catch((error: unknown) => error)
    const firstRequest = send.mock.calls[0]![1]
    const throughLine = firstRequest.firstLineNumber! + firstRequest.text.split('\n').length - 1
    expect(failed).toMatchObject({
      code: 'TRAFFIC_IMPORT_INTERRUPTED',
      exitCode: 2,
      message: `socket hang up. Lines 1-${throughLine} were imported before this. Run \`canonry traffic import site --file ${shellQuote(file)}\` again to finish; lines already imported are skipped.`,
      details: { importedThroughLine: throughLine, progress: { parts: 1, linesImported: 24, crawlerHits: 10 } },
    })
    expect(h.crawlerHits()).toBe(10)
    send.mockRestore()

    expect(await importJson(file)).toMatchObject({ parts: log.parts, linesImported: 24, linesDuplicate: 24, crawlerHits: 10 })
    expect(h.crawlerHits()).toBe(20)
    expect(h.ledgerLines()).toBe(48)
  })

  it('keeps an API refusal\'s code, exit code and details, with how far the import got', async () => {
    const h = await harness()
    const log = largeLog(14_000)
    expect(log.sentWhileReading).toBeGreaterThanOrEqual(2)
    const file = h.writeLog('access.log', log.lines)
    const send = vi.spyOn(h.api, 'trafficImport')
    send.mockImplementationOnce((project, body) => ApiClient.prototype.trafficImport.call(h.api, project, body))
    send.mockRejectedValueOnce(apiRefusal())

    const failed = await trafficImport('site', { file, logFormat: 'combined', format: 'json' }).catch((error: unknown) => error)
    expect(send).toHaveBeenCalledTimes(2)
    const firstRequest = send.mock.calls[0]![1]
    const throughLine = firstRequest.firstLineNumber! + firstRequest.text.split('\n').length - 1
    expect(failed).toBeInstanceOf(CliError)
    expect(failed).toMatchObject({
      code: 'VALIDATION_ERROR',
      exitCode: 1,
      message: `Traffic source "log-1" is staged: another source records the project's traffic. Lines 1-${throughLine} were imported before this. Run \`canonry traffic import site --file ${shellQuote(file)}\` again to finish; lines already imported are skipped.`,
      details: {
        reason: 'traffic-log-source-staged', recordingSourceId: 'cloud-run-1', httpStatus: 400, requestId: 'req-1',
        importedThroughLine: throughLine, progress: { parts: 1, linesImported: 24 },
      },
    })
  })

  it('sends what it read from a gzip cut short, then says the file must be replaced', async () => {
    const h = await harness()
    const log = largeLog(14_000)
    const whole = gzipSync(`${log.lines.join('\n')}\n`)
    const cut = whole.subarray(0, Math.floor(whole.length * 0.6))
    // The lines a reader gets before the cut: complete lines only.
    const readable = gunzipSync(cut, { finishFlush: zlibConstants.Z_SYNC_FLUSH }).toString('utf8').split('\n').slice(0, -1)
    const linesRead = readable.length
    // The server's `linesRead` leaves out blank lines.
    const nonBlank = readable.filter(line => line.trim() !== '').length
    expect(linesRead).toBeGreaterThan(53)
    expect(linesRead).toBeLessThan(log.lines.length)
    const file = path.join(path.dirname(h.writeLog('unused.log', [])), 'access.log.3.gz')
    fs.writeFileSync(file, cut)
    const send = vi.spyOn(h.api, 'trafficImport')

    const failed = await trafficImport('site', { file, logFormat: 'combined', format: 'json' }).catch((error: unknown) => error)
    // Every line read was sent, the last ones after the read failed.
    const last = send.mock.calls.at(-1)![1]
    expect(last.firstLineNumber! + last.text.split('\n').length - 1).toBe(linesRead)
    expect(failed).toBeInstanceOf(CliError)
    const error = failed as CliError
    expect(error).toMatchObject({
      code: 'TRAFFIC_IMPORT_FILE_UNREADABLE',
      exitCode: 1,
      details: { project: 'site', file, importedThroughLine: linesRead, progress: { linesRead: nonBlank, linesImported: 24 } },
    })
    expect(error.message).toBe(`cannot read access log ${file} after line ${linesRead}: unexpected end of file. Lines 1-${linesRead} were imported; the rest of the file was not read. Replace the file with a complete copy, then run \`canonry traffic import site --file ${shellQuote(file)}\`; lines already imported are skipped.`)
    expect(h.crawlerHits()).toBe(10)
  })

  it('sends one request for an empty file', async () => {
    const h = await harness()
    const file = path.join(path.dirname(h.writeLog('unused.log', [])), 'empty.log')
    fs.writeFileSync(file, '')
    const send = vi.spyOn(h.api, 'trafficImport')
    const summary = await importJson(file)
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0]![1]).toEqual({ format: 'combined', text: '', firstLineNumber: 1 })
    expect(summary).toMatchObject({ parts: 1, linesRead: 0, linesImported: 0 })
  })

  // `--file <(zcat access.log.2.gz)` and other pipes cannot be read at an
  // offset. The first byte arrives alone, so gzip is told apart only once a
  // second read brings the next.
  it.skipIf(process.platform === 'win32')('reads a gzip log from a pipe', async () => {
    const h = await harness()
    const fifo = path.join(path.dirname(h.writeLog('unused.log', [])), 'access.fifo')
    execFileSync('mkfifo', [fifo])
    const gzip = gzipSync(`${buildAccessLogFixture(BASE).lines.join('\n')}\n`)
    const writer = new Promise<void>((resolve, reject) => {
      const out = fs.createWriteStream(fifo)
      out.on('error', reject)
      out.write(gzip.subarray(0, 1), () => setTimeout(() => out.end(gzip.subarray(1), () => resolve()), 100))
    })
    const [imported, written] = await Promise.allSettled([importJson(fifo), writer])
    expect(written.status).toBe('fulfilled')
    expect(imported).toMatchObject({ status: 'fulfilled', value: { file: fifo, parts: 1, linesRead: 53, linesImported: 24, crawlerHits: 10 } })
  })

  it('names a file it cannot read, and sends nothing', async () => {
    const h = await harness()
    const send = vi.spyOn(h.api, 'trafficImport')
    await expect(trafficImport('site', { file: path.join(os.tmpdir(), 'no-such-access.log'), logFormat: 'combined', format: 'json' }))
      .rejects.toMatchObject({ code: 'TRAFFIC_IMPORT_FILE_UNREADABLE', exitCode: 1 })
    expect(send).not.toHaveBeenCalled()
  })

  it('refuses an unknown --log-format as a usage error before reading the file', async () => {
    const h = await harness()
    const send = vi.spyOn(h.api, 'trafficImport')
    const file = h.writeLog('access.log', buildAccessLogFixture(BASE).lines)
    await expect(dispatchRegisteredCommand(['traffic', 'import', 'site', '--file', file, '--log-format', 'json', '--format', 'json'], 'text', TRAFFIC_CLI_COMMANDS))
      .rejects.toMatchObject({ code: 'CLI_USAGE_ERROR', exitCode: 1, message: '--log-format must be one of: combined' })
    expect(send).not.toHaveBeenCalled()

    // Control: the same command with the supported format imports the file.
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    expect(await dispatchRegisteredCommand(['traffic', 'import', 'site', '--file', file, '--log-format', 'combined', '--format', 'json'], 'text', TRAFFIC_CLI_COMMANDS)).toBe(true)
    expect(JSON.parse(output.mock.calls[0]![0] as string)).toMatchObject({ linesImported: 24, crawlerHits: 10 })
  })

  it('prints a readable summary', async () => {
    const h = await harness()
    const file = h.writeLog('access.log', buildAccessLogFixture(BASE).lines)
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    await trafficImport('site', { file, logFormat: 'combined' })
    const printed = output.mock.calls.map(call => call[0] as string)
    expect(printed[0]).toMatch(/^Imported access log ".*access\.log" into "site" \(source [0-9a-f-]+, created by this import\)\.$/)
    expect(printed).toContain('  Parts sent:       1')
    expect(printed).toContain('  Lines read:       53  (45 parsed, 8 skipped)')
    expect(printed).toContain('  Skipped lines:    format-mismatch 3, invalid-timestamp 1, invalid-request-line 2, invalid-status 1, line-too-long 1')
    expect(printed).toContain('  Imported:         24')
    expect(printed).toContain('  Crawler hits:     10')
    expect(printed).toContain('  Likely fake agents: 2  (claimed an AI agent; not counted as AI user fetches)')
    expect(printed.some(line => line.includes('client address'))).toBe(false)
    expect(printed.some(line => line.startsWith('  Counted elsewhere'))).toBe(false)
  })

  it('says how many lines were left to the source that already counted their hours', async () => {
    const h = await harness()
    // Cloud Run counted the first four hours of the day before it was archived.
    const now = new Date().toISOString()
    h.db.insert(trafficSources).values({
      id: 'cloud-run-old', projectId: 'project-site', sourceType: TrafficSourceTypes['cloud-run'], displayName: 'Cloud Run',
      status: TrafficSourceStatuses.archived, archivedAt: now, lastSyncedAt: new Date(BASE + 4 * 3_600_000).toISOString(),
      configJson: {}, createdAt: now, updatedAt: now,
    }).run()
    for (let hour = 0; hour < 4; hour += 1) {
      h.db.insert(crawlerEventsHourly).values({
        projectId: 'project-site', sourceId: 'cloud-run-old', tsHour: new Date(BASE + hour * 3_600_000).toISOString(), botId: 'gptbot', operator: 'OpenAI',
        verificationStatus: VerificationStatuses.verified, pathNormalized: '/', status: 200, hits: 1, createdAt: now, updatedAt: now,
      }).run()
    }
    const file = h.writeLog('access.log', buildAccessLogFixture(BASE).lines)
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    await trafficImport('site', { file, logFormat: 'combined' })
    const printed = output.mock.calls.map(call => call[0] as string)
    expect(printed).toContain('  Imported:         12')
    expect(printed).toContain('  Counted elsewhere: 12  (another traffic source already counted these requests; not stored)')
    expect(h.ledgerLines()).toBe(12)
  })

  it('says why a vhost_combined log imports nothing', async () => {
    const h = await harness()
    // Apache's other_vhosts_access.log: the same day as `%v:%p %h %l %u %t ...`.
    const file = h.writeLog('other_vhosts_access.log', buildAccessLogFixture(BASE).lines.map(line => (line ? `www.example.com:443 ${line}` : line)))
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    await trafficImport('site', { file, logFormat: 'combined' })
    const printed = output.mock.calls.map(call => call[0] as string)
    expect(printed).toContain('  Lines read:       53  (0 parsed, 53 skipped)')
    expect(printed).toContain('  Skipped lines:    format-mismatch 3, client-address-not-first 49, line-too-long 1')
    expect(printed).toContain('  Not read:         49 lines put another field before the client address (Apache vhost_combined, or a forwarded-for list). Only lines that start with the client address are read; log in `combined`.')
    expect(printed).toContain('  Imported:         0')
    expect(h.crawlerHits()).toBe(0)
    // Nothing was read, so the project has no log source to name.
    expect(printed[0]).toMatch(/^Read access log ".*other_vhosts_access\.log" for "site": no line could be read, so no traffic source was created\.$/)
    expect(h.db.select().from(trafficSources).all()).toEqual([])
  })
})

describe('canonry_traffic_import over MCP', () => {
  it('imports the same lines as the API and skips them the second time', async () => {
    const h = await harness()
    const mcp = new Client({ name: 'traffic-import-test', version: '1' })
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`${h.origin}/api/v1/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
    }))
    cleanup.push(() => mcp.close())
    const text = buildAccessLogFixture(BASE).text

    const first = await mcp.callTool({ name: 'canonry_traffic_import', arguments: { project: 'site', text } })
    expect(first.isError).toBeFalsy()
    expect(first.structuredContent).toMatchObject({
      sourceCreated: true, linesRead: 53, linesImported: 24, linesDuplicate: 0, crawlerHits: 10, aiUserFetchHits: 4,
      aiUserFetchLikelyFakeHits: 2, aiReferralHits: 7, unrecognizedAgentHits: 1,
    } satisfies Partial<TrafficLogImportResponse>)
    // As the second part of a file: skipped lines are named by file line.
    const again = await mcp.callTool({ name: 'canonry_traffic_import', arguments: { project: 'site', text, format: 'combined', firstLineNumber: 101 } })
    expect(again.structuredContent).toMatchObject({ sourceCreated: false, linesImported: 0, linesDuplicate: 24 })
    expect((again.structuredContent as TrafficLogImportResponse).issues.map(issue => issue.lineNumber)).toEqual([148, 149, 150, 151, 152, 153, 154, 155])
    expect(h.importBodies).toEqual([{ text }, { format: 'combined', text, firstLineNumber: 101 }])
    expect(h.crawlerHits()).toBe(10)
    expect(h.referralSessions()).toBe(5)
  })

  it('takes a full part through the traffic toolkit endpoint, though its JSON is over 1 MiB', async () => {
    const h = await harness()
    const mcp = new Client({ name: 'traffic-import-test', version: '1' })
    await mcp.connect(new StreamableHTTPClientTransport(new URL(`${h.origin}/api/v1/mcp/x/traffic`), {
      requestInit: { headers: { authorization: `Bearer ${TOKEN}` } },
    }))
    cleanup.push(() => mcp.close())
    // Within the line and text limits, but JSON escapes each line's six quotes
    // and its newline, so the request body is over Fastify's 1 MiB default.
    const lines = Array.from({ length: 4_500 }, (_, index) => combinedLine({
      client: `198.51.100.${index % 250}`, at: BASE + index * 1_000, request: `GET /guides/page-${index % 400} HTTP/1.1`,
      status: 200, bytes: 4_000 + index, referer: 'https://www.google.com/', userAgent: CHROME_UA,
    }))
    const text = lines.join('\n')
    expect(text.length).toBeLessThanOrEqual(TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH)
    expect(Buffer.byteLength(JSON.stringify(text))).toBeGreaterThan(1024 * 1024)

    const result = await mcp.callTool({ name: 'canonry_traffic_import', arguments: { project: 'site', text } })
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent).toMatchObject({ linesRead: 4_500, linesParsed: 4_500, linesWithoutAiEvidence: 4_500, linesImported: 0 })
  })
})

describe('readAccessLogLines', () => {
  it('splits lines across reads and cuts an over-long line just past the limit', async () => {
    const long = 'A'.repeat(40_000)
    const reads = ['first line\nsec', 'ond line\r\n', long.slice(0, 25_000), `${long.slice(25_000)}\nlast line without newline`]
    const lines: string[] = []
    for await (const line of readAccessLogLines(Readable.from(reads))) lines.push(line)
    expect(lines).toEqual(['first line', 'second line\r', 'A'.repeat(TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH + 1), 'last line without newline'])

    const trailing: string[] = []
    for await (const line of readAccessLogLines(Readable.from(['one\n\ntwo\n']))) trailing.push(line)
    expect(trailing).toEqual(['one', '', 'two'])

    const read = (text: string) => readAccessLogText(text, { format: TrafficLogFormats.combined, host: ACCESS_LOG_SITE_HOST })
    const line = (path: string) => combinedLine({ client: GPTBOT_IP, at: BASE, request: `GET /${path} HTTP/1.1`, status: 200, bytes: 1, userAgent: GPTBOT_UA })
    const full = line('a'.repeat(TRAFFIC_LOG_IMPORT_MAX_LINE_LENGTH - line('').length))
    const padding = ' \t'.repeat(20_000)
    async function streamed(reads: string[], maxTextLength?: number) {
      const bounded: string[] = []
      for await (const text of readAccessLogLines(Readable.from(reads))) bounded.push(text)
      const chunker = new AccessLogChunker({ maxTextLength })
      return [...bounded.flatMap(text => chunker.push(text)), ...chunker.finish()]
    }
    const [chunk] = await streamed(['   ', full.slice(0, -1), full.slice(-1), padding, '\r\n', full, padding, 'x'])
    expect.soft(read(chunk!.text)).toMatchObject({
      linesParsed: 1,
      issues: [{ lineNumber: 2, reason: TrafficLogLineIssues['line-too-long'] }],
    })

    // Reintroducing padding after a read boundary would split the pair
    // and reset the identical request's occurrence number in the next chunk.
    const same = line('pricing')
    const pair = await streamed([padding, '   ', same, '\n', same], 2 * same.length + 1)
    const events = pair.flatMap(part => read(part.text).events)
    expect(new Set(events.map(event => event.eventId)).size).toBe(2)
  })
})

describe('addTrafficImportResponse', () => {
  const response = (overrides: Partial<TrafficLogImportResponse>): TrafficLogImportResponse => ({
    ...emptyTrafficImportSummary('unused', 'combined'), sourceId: 'source-1', ...overrides,
  })

  it('sums counts, keeps the widest request times, and merges skipped lines in reason order', () => {
    let summary = emptyTrafficImportSummary('access.log', 'combined')
    summary = addTrafficImportResponse(summary, response({
      sourceCreated: true, linesRead: 10, linesImported: 4, linesCoveredByOtherSource: 3, crawlerHits: 3,
      firstRequestAt: '2026-12-01T05:00:00.000Z', lastRequestAt: '2026-12-01T09:00:00.000Z', recordedThrough: '2026-12-01T09:00:00.000Z',
      issueCounts: [{ reason: 'invalid-status', lines: 2 }],
      issues: Array.from({ length: 15 }, (_, index) => ({ lineNumber: index + 1, reason: 'invalid-status' as const })),
    }))
    summary = addTrafficImportResponse(summary, response({
      linesRead: 7, linesImported: 1, linesDuplicate: 2, linesCoveredByOtherSource: 2, crawlerHits: 1,
      firstRequestAt: '2026-12-01T03:00:00.000Z', lastRequestAt: '2026-12-01T08:00:00.000Z', recordedThrough: '2026-12-01T08:00:00.000Z',
      issueCounts: [{ reason: 'format-mismatch', lines: 1 }, { reason: 'invalid-status', lines: 3 }],
      issues: Array.from({ length: 10 }, (_, index) => ({ lineNumber: index + 100, reason: 'format-mismatch' as const })),
    }))
    expect(summary).toMatchObject({
      parts: 2, sourceId: 'source-1', sourceCreated: true, linesRead: 17, linesImported: 5, linesDuplicate: 2, linesCoveredByOtherSource: 5, crawlerHits: 4,
      firstRequestAt: '2026-12-01T03:00:00.000Z', lastRequestAt: '2026-12-01T09:00:00.000Z', recordedThrough: '2026-12-01T09:00:00.000Z',
      issueCounts: [{ reason: 'format-mismatch', lines: 1 }, { reason: 'invalid-status', lines: 5 }],
    })
    expect(summary.issues).toHaveLength(20)
    expect(summary.issues.at(-1)).toEqual({ lineNumber: 104, reason: 'format-mismatch' })
  })

  it('names the source from the first part that has one, whatever order the parts come in', () => {
    const empty = emptyTrafficImportSummary('access.log', 'combined')
    expect(empty.sourceId).toBeNull()
    // A first part that read nothing, before the project had a log source.
    const unread = response({ sourceId: null, linesRead: 3, linesSkipped: 3 })
    expect(addTrafficImportResponse(empty, unread).sourceId).toBeNull()
    expect(addTrafficImportResponse(addTrafficImportResponse(empty, unread), response({ sourceCreated: true, linesRead: 5 }))).toMatchObject({ sourceId: 'source-1', sourceCreated: true })
    expect(addTrafficImportResponse(addTrafficImportResponse(empty, response({ sourceCreated: true })), unread)).toMatchObject({ sourceId: 'source-1', sourceCreated: true })
  })
})
