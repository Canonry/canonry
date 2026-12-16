import { createHmac } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Fastify, { type FastifyInstance } from 'fastify'
import { eq } from 'drizzle-orm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  agentJourneyEvents,
  aiReferralEventsHourly,
  aiUserFetchEventsHourly,
  aiUserFetchLikelyFakeHourly,
  auditLog,
  crawlerEventsHourly,
  createClient,
  journeyEvents,
  migrate,
  projects,
  rawEventSamples,
  runs,
  socialReferralEventsHourly,
  trafficLogImportHours,
  trafficSources,
  unrecognizedAgentEventsHourly,
  type DatabaseClient,
} from '@canonry/canonry-db'
import {
  RunStatuses,
  TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH,
  TrafficSourceStatuses,
  TrafficSourceTypes,
  trafficLogImportResponseSchema,
  type NormalizedTrafficRequest,
  type TrafficLogImportResponse,
} from '@canonry/canonry-contracts'
import { canonicalizeCloudflareJson } from '@canonry/canonry-integration-cloudflare-worker'
import { AccessLogChunker, hasAiTrafficEvidence, isSelfTraffic, readAccessLogText } from '@canonry/canonry-integration-traffic'
import type { ListWordpressTrafficEventsOptions, WordpressTrafficEventsPage } from '@canonry/canonry-integration-wordpress-traffic'
import { CURRENT_CLOUDFLARE_WORKER_VERSION } from '../src/cloudflare-worker-version.js'
import { apiRoutes } from '../src/index.js'
import type { OutcomeTelemetryEvent } from '../src/outcome-telemetry.js'
import type {
  CloudflareTrafficCredentialRecord,
  CloudRunCredentialRecord,
  TrafficIngestedEvent,
  WordpressTrafficCredentialRecord,
} from '../src/traffic.js'
import { writeTrafficEventBatch } from '../src/traffic-event-ingest.js'
import { withoutRequestsLogImportsCovered } from '../src/traffic-log-import.js'
import {
  ACCESS_LOG_FIXTURE_EXPECTED,
  ACCESS_LOG_SITE_HOST,
  buildAccessLogFixture,
  CHROME_UA,
  combinedLine,
  GPTBOT_IP,
  GPTBOT_UA,
} from '../../integration-traffic/test/fixtures/access-log-fixture.js'

// The fixture's day is ten days back: older than the two days a scanner
// probe window is kept relative to the wall clock, so the import must keep
// visitor state relative to the log's own times; inside the 30-day sample
// retention, so every stored line keeps its sample.
const DAY_MS = 86_400_000
const BASE = (() => {
  const midnight = new Date()
  midnight.setUTCHours(0, 0, 0, 0)
  return midnight.getTime() - 10 * DAY_MS
})()
const fixture = buildAccessLogFixture(BASE)
const iso = (ms: number) => new Date(ms).toISOString()
const hour = (h: number) => iso(BASE + h * 3_600_000)
const PROJECT_URL = '/api/v1/projects/test-project'
const SECRET = 'access-log-import-test-secret'
const SA_KEY = JSON.stringify({
  client_email: 'sa@example-project.iam.gserviceaccount.com',
  private_key: '-----BEGIN PRIVATE KEY-----\nfake-key\n-----END PRIVATE KEY-----',
})

const closers: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(closers.splice(0).map(close => close())) })

type WordpressPage = Omit<WordpressTrafficEventsPage, 'endpoint'>
const EMPTY_WORDPRESS_PAGE: WordpressPage = { events: [], rawEntryCount: 0, skippedEntryCount: 0, nextCursor: undefined, hasMore: false }

async function harness(options: { journeyKeySecret?: string, failingPulls?: number, wordpressMaxPages?: number, sampleLimit?: number } = { journeyKeySecret: SECRET }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'traffic-log-import-'))
  const db = createClient(path.join(tmpDir, 'test.db'))
  migrate(db)
  const credentials = new Map<string, CloudRunCredentialRecord>()
  const ingested: TrafficIngestedEvent[] = []
  const outcomes: OutcomeTelemetryEvent[] = []
  // The Cloud Run service's request log: a pull returns the requests inside
  // its window, as Cloud Logging does, or fails while `failNext` lasts.
  const cloudRun = { events: [] as NormalizedTrafficRequest[], failNext: options.failingPulls ?? 0 }
  // A Cloudflare Queue holds the Worker's messages until a drain pulls them.
  const cloudflare = new Map<string, CloudflareTrafficCredentialRecord>()
  const queue = { messages: [] as unknown[] }
  // The WordPress plugin's event feed; the connect probe (one event a page) reads nothing.
  const wordpressCredentials = new Map<string, WordpressTrafficCredentialRecord>()
  const wordpress = { page: (_pull: ListWordpressTrafficEventsOptions): WordpressPage => EMPTY_WORDPRESS_PAGE }
  const app: FastifyInstance = Fastify()
  app.register(apiRoutes, {
    db,
    skipAuth: true,
    journeyKeySecret: options.journeyKeySecret,
    defaultTrafficSampleLimit: options.sampleLimit ?? 50,
    onTrafficIngested: event => { ingested.push(event) },
    onOutcome: event => { outcomes.push(event) },
    cloudRunCredentialStore: {
      getConnection: name => credentials.get(name),
      upsertConnection: record => { credentials.set(record.projectName, record); return record },
      deleteConnection: name => credentials.delete(name),
    },
    pullCloudRunEvents: async (_token, pull) => {
      if (cloudRun.failNext > 0) {
        cloudRun.failNext -= 1
        throw new Error('Cloud Logging returned 503 Service Unavailable')
      }
      const from = pull.startTime === undefined ? Number.NEGATIVE_INFINITY : new Date(pull.startTime).getTime()
      const to = pull.endTime === undefined ? Number.POSITIVE_INFINITY : new Date(pull.endTime).getTime()
      const events = cloudRun.events.filter((event) => {
        const at = Date.parse(event.observedAt)
        return at >= from && at < to
      })
      return { events, rawEntryCount: events.length, skippedEntryCount: 0, nextPageToken: undefined, filter: 'mock' }
    },
    resolveCloudRunAccessToken: async () => 'mock-access-token',
    cloudflareTrafficCredentialStore: {
      getConnection: name => [...cloudflare.values()].find(record => record.projectName === name),
      getConnectionBySourceId: sourceId => cloudflare.get(sourceId),
      upsertConnection: (record) => { cloudflare.set(record.sourceId, record); return record },
      deleteConnection: (name) => {
        const record = [...cloudflare.values()].find(value => value.projectName === name)
        return record ? cloudflare.delete(record.sourceId) : false
      },
      deleteConnectionBySourceId: sourceId => cloudflare.delete(sourceId),
    },
    cloudflareTrafficIngestUrl: 'https://canonry.test/api/v1/projects/{name}/traffic/cloudflare/ingest',
    pullCloudflareQueueMessages: async () => {
      const messages = queue.messages
      queue.messages = []
      return { messageBacklogCount: 0, messages: messages as never, skippedUnleasedMessageCount: 0 }
    },
    ackCloudflareQueueMessages: async (_credential, ack) => ({ acknowledgedLeaseIds: ack.acks, retriedLeaseIds: [], warningCount: 0 }),
    getCloudflareQueueRetentionSeconds: async () => 4 * 86_400,
    cloudflareQueueEmptyPullBackoffMs: [0],
    wordpressTrafficCredentialStore: {
      getConnection: name => wordpressCredentials.get(name),
      upsertConnection: (record) => { wordpressCredentials.set(record.projectName, record); return record },
      deleteConnection: name => wordpressCredentials.delete(name),
    },
    defaultWordpressMaxPages: options.wordpressMaxPages,
    pullWordpressTrafficEvents: async pull => ({
      ...(pull.pageSize === 1 ? EMPTY_WORDPRESS_PAGE : wordpress.page(pull)),
      endpoint: `${pull.baseUrl}/wp-json/canonry/v1/events`,
    }),
  })
  await app.ready()
  closers.push(async () => { await app.close(); fs.rmSync(tmpDir, { recursive: true, force: true }) })
  // Stored as the operator typed it: a full URL with www.
  const created = await app.inject({
    method: 'PUT', url: PROJECT_URL,
    payload: { displayName: 'Test Project', canonicalDomain: 'https://www.example.com/', country: 'US', language: 'en' },
  })
  expect(created.statusCode).toBe(201)
  const importLog = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: `${PROJECT_URL}/traffic/import`, payload })
  const imported = async (payload: Record<string, unknown>): Promise<TrafficLogImportResponse> => {
    const res = await importLog(payload)
    expect(res.statusCode, res.body).toBe(200)
    return trafficLogImportResponseSchema.parse(res.json())
  }
  const connectCloudRun = async (gcpProjectId = 'gcp-logs'): Promise<string> => {
    const res = await app.inject({ method: 'POST', url: `${PROJECT_URL}/traffic/connect/cloud-run`, payload: { gcpProjectId, keyJson: SA_KEY } })
    expect(res.statusCode, res.body).toBe(200)
    return (res.json() as { id: string }).id
  }
  const activate = async (sourceId: string) => {
    const res = await app.inject({ method: 'POST', url: `${PROJECT_URL}/traffic/sources/${sourceId}/activate`, payload: {} })
    expect(res.statusCode, res.body).toBe(200)
  }
  const sync = (sourceId: string) => app.inject({ method: 'POST', url: `${PROJECT_URL}/traffic/sources/${sourceId}/sync`, payload: {} })
  const connectCloudflare = async (payload: Record<string, unknown>): Promise<string> => {
    const res = await app.inject({ method: 'POST', url: `${PROJECT_URL}/traffic/connect/cloudflare`, payload })
    expect(res.statusCode, res.body).toBe(200)
    return (res.json() as { sourceId: string }).sourceId
  }
  const connectWordpress = async (): Promise<string> => {
    const res = await app.inject({
      method: 'POST', url: `${PROJECT_URL}/traffic/connect/wordpress`,
      payload: { baseUrl: 'https://8.8.8.8', username: 'canonry-bot', applicationPassword: 'xxxx xxxx xxxx xxxx xxxx xxxx' },
    })
    expect(res.statusCode, res.body).toBe(200)
    return (res.json() as { id: string }).id
  }
  /** A signed push from the generated Worker, as the direct-push ingest route takes it. */
  const push = (sourceId: string, events: readonly Record<string, unknown>[]) => {
    const { bearerToken, hmacSecret } = cloudflare.get(sourceId)!
    const body = { schemaVersion: 1, workerVersion: CURRENT_CLOUDFLARE_WORKER_VERSION, events }
    const timestamp = Math.floor(Date.now() / 1000)
    const signature = createHmac('sha256', hmacSecret).update(`${timestamp}.${canonicalizeCloudflareJson(body)}`).digest('hex')
    return app.inject({
      method: 'POST', url: `${PROJECT_URL}/traffic/cloudflare/ingest`, payload: JSON.stringify(body),
      headers: {
        'content-type': 'application/json', 'Authorization': `Bearer ${bearerToken}`, 'X-Canonry-Timestamp': String(timestamp),
        'X-Canonry-Signature': signature, 'X-Canonry-Source-Id': sourceId, 'X-Canonry-Worker-Version': CURRENT_CLOUDFLARE_WORKER_VERSION,
      },
    })
  }
  const source = (sourceId: string) => db.select().from(trafficSources).where(eq(trafficSources.id, sourceId)).get()!
  const logSource = () => db.select().from(trafficSources).where(eq(trafficSources.sourceType, TrafficSourceTypes['generic-log'])).get()
  const activity = async () => (await app.inject({ method: 'GET', url: `${PROJECT_URL}/traffic/analytics?period=30d` })).json().activity as Record<string, { current: number }> & { referralRedirects: number }
  const importOutcomes = () => outcomes.flatMap(event => event.event === 'feature.completed'
    && event.properties.feature === 'server_traffic' && event.properties.operation === 'import' ? [event.properties] : [])
  return {
    app, db, ingested, cloudRun, queue, wordpress, importLog, imported, connectCloudRun, connectCloudflare, connectWordpress, push,
    activate, sync, source, logSource, activity, importOutcomes,
  }
}

/** The same requests as Cloud Run's request log records them: its own entry ids. */
function asCloudRun(events: readonly NormalizedTrafficRequest[], prefix: string): NormalizedTrafficRequest[] {
  return events.map((event, index) => ({ ...event, sourceType: TrafficSourceTypes['cloud-run'], eventId: `${prefix}-${index}` }))
}

const fixtureRequests = readAccessLogText(fixture.text, { format: 'combined', host: ACCESS_LOG_SITE_HOST }).events

/** Crawler hits by path, and which source stored them, summed over hours. */
function crawlerHitsByPath(db: DatabaseClient): Array<[string, number, string]> {
  const hits = new Map<string, number>()
  for (const row of db.select({ path: crawlerEventsHourly.pathNormalized, sourceId: crawlerEventsHourly.sourceId, hits: crawlerEventsHourly.hits }).from(crawlerEventsHourly).all()) {
    const key = JSON.stringify([row.path, row.sourceId])
    hits.set(key, (hits.get(key) ?? 0) + row.hits)
  }
  return [...hits].map(([key, count]) => {
    const [path, sourceId] = JSON.parse(key) as [string, string]
    return [path, count, sourceId] as [string, number, string]
  }).sort((a, b) => a[0].localeCompare(b[0]) || a[2].localeCompare(b[2]))
}

function journeyRows(db: DatabaseClient) {
  return db.select({ sourceId: journeyEvents.sourceId, ts: journeyEvents.ts }).from(journeyEvents).all()
    .sort((a, b) => a.ts.localeCompare(b.ts) || a.sourceId.localeCompare(b.sourceId))
}

/** Wait for a backfill run to finish, and return its status. */
async function finishedRun(db: DatabaseClient, runId: string): Promise<string | undefined> {
  let status: string | undefined
  await vi.waitFor(() => {
    status = db.select({ status: runs.status }).from(runs).where(eq(runs.id, runId)).get()?.status
    expect([RunStatuses.completed, RunStatuses.partial, RunStatuses.failed]).toContain(status)
  })
  return status
}

function stored(db: DatabaseClient) {
  const byKey = <T extends Record<string, unknown>>(rows: T[]) =>
    rows.sort((a, b) => JSON.stringify(Object.values(a)).localeCompare(JSON.stringify(Object.values(b))))
  return {
    crawler: byKey(db.select({
      tsHour: crawlerEventsHourly.tsHour, botId: crawlerEventsHourly.botId, verificationStatus: crawlerEventsHourly.verificationStatus,
      pathNormalized: crawlerEventsHourly.pathNormalized, status: crawlerEventsHourly.status, hits: crawlerEventsHourly.hits,
    }).from(crawlerEventsHourly).all()),
    userFetch: byKey(db.select({
      tsHour: aiUserFetchEventsHourly.tsHour, botId: aiUserFetchEventsHourly.botId, verificationStatus: aiUserFetchEventsHourly.verificationStatus,
      pathNormalized: aiUserFetchEventsHourly.pathNormalized, status: aiUserFetchEventsHourly.status, hits: aiUserFetchEventsHourly.hits,
    }).from(aiUserFetchEventsHourly).all()),
    likelyFake: byKey(db.select({
      tsHour: aiUserFetchLikelyFakeHourly.tsHour, botId: aiUserFetchLikelyFakeHourly.botId,
      reason: aiUserFetchLikelyFakeHourly.reason, hits: aiUserFetchLikelyFakeHourly.hits,
    }).from(aiUserFetchLikelyFakeHourly).all()),
    referral: byKey(db.select({
      tsHour: aiReferralEventsHourly.tsHour, product: aiReferralEventsHourly.product, sourceDomain: aiReferralEventsHourly.sourceDomain,
      evidenceType: aiReferralEventsHourly.evidenceType, landingPathNormalized: aiReferralEventsHourly.landingPathNormalized,
      status: aiReferralEventsHourly.status, sessionsOrHits: aiReferralEventsHourly.sessionsOrHits,
    }).from(aiReferralEventsHourly).all()),
    unrecognized: byKey(db.select({
      tsHour: unrecognizedAgentEventsHourly.tsHour, agentName: unrecognizedAgentEventsHourly.agentName, hits: unrecognizedAgentEventsHourly.hits,
    }).from(unrecognizedAgentEventsHourly).all()),
    ledger: db.select({ tsHour: trafficLogImportHours.tsHour, lineCount: trafficLogImportHours.lineCount })
      .from(trafficLogImportHours).all().sort((a, b) => a.tsHour.localeCompare(b.tsHour)),
    samples: db.select().from(rawEventSamples).all().length,
  }
}

// What the fixture's 24 lines with AI evidence store, row by row.
const EXPECTED_ROWS = {
  crawler: [
    { tsHour: hour(1), botId: 'openai-gptbot', verificationStatus: 'claimed_unverified', pathNormalized: '/pricing', status: 200, hits: 1 },
    { tsHour: hour(1), botId: 'openai-gptbot', verificationStatus: 'verified', pathNormalized: '/blog/ai-visibility', status: 200, hits: 2 },
    { tsHour: hour(1), botId: 'openai-gptbot', verificationStatus: 'verified', pathNormalized: '/old-page', status: 404, hits: 1 },
    { tsHour: hour(1), botId: 'openai-gptbot', verificationStatus: 'verified', pathNormalized: '/pricing', status: 200, hits: 1 },
    { tsHour: hour(1), botId: 'openai-gptbot', verificationStatus: 'verified', pathNormalized: '/robots.txt', status: 200, hits: 1 },
    { tsHour: hour(2), botId: 'openai-searchbot', verificationStatus: 'verified', pathNormalized: '/pricing', status: 200, hits: 1 },
    { tsHour: hour(3), botId: 'perplexity-bot', verificationStatus: 'verified', pathNormalized: '/pricing', status: 200, hits: 1 },
    { tsHour: hour(4), botId: 'anthropic-claudebot', verificationStatus: 'verified', pathNormalized: '/blog/ai-visibility', status: 200, hits: 1 },
    { tsHour: hour(4), botId: 'googlebot', verificationStatus: 'verified', pathNormalized: '/', status: 200, hits: 1 },
  ],
  userFetch: [
    { tsHour: hour(2), botId: 'openai-chatgpt-user', verificationStatus: 'verified', pathNormalized: '/docs/api', status: 200, hits: 1 },
    { tsHour: hour(2), botId: 'openai-chatgpt-user', verificationStatus: 'verified', pathNormalized: '/docs/setup', status: 200, hits: 1 },
    { tsHour: hour(2), botId: 'openai-chatgpt-user', verificationStatus: 'verified', pathNormalized: '/docs/setup', status: 304, hits: 1 },
    { tsHour: hour(3), botId: 'claude-user', verificationStatus: 'verified', pathNormalized: '/pricing', status: 200, hits: 1 },
  ],
  // The scanner's probe, and its page request two minutes later.
  likelyFake: [
    { tsHour: hour(9), botId: 'openai-chatgpt-user', reason: 'scanner-burst', hits: 1 },
    { tsHour: hour(9), botId: 'openai-chatgpt-user', reason: 'scanner-path', hits: 1 },
  ],
  // Arrivals only: the two later requests of the utm visit are hits, not
  // sessions, and the redirect hop keeps its own 301 row, which reads leave out.
  referral: [
    { tsHour: hour(5), product: 'ChatGPT', sourceDomain: 'chatgpt.com', evidenceType: 'utm', landingPathNormalized: '/pricing', status: 200, sessionsOrHits: 1 },
    { tsHour: hour(6), product: 'Perplexity', sourceDomain: 'perplexity.ai', evidenceType: 'referer', landingPathNormalized: '/blog/ai-visibility', status: 200, sessionsOrHits: 1 },
    { tsHour: hour(7), product: 'ChatGPT', sourceDomain: 'chatgpt.com', evidenceType: 'referer', landingPathNormalized: '/old-pricing', status: 301, sessionsOrHits: 1 },
    { tsHour: hour(7), product: 'ChatGPT', sourceDomain: 'chatgpt.com', evidenceType: 'referer', landingPathNormalized: '/pricing', status: 200, sessionsOrHits: 1 },
    { tsHour: hour(8), product: 'Claude', sourceDomain: 'claude.ai', evidenceType: 'referer', landingPathNormalized: '/search', status: 200, sessionsOrHits: 1 },
  ],
  unrecognized: [{ tsHour: hour(11), agentName: 'novaindexbot', hits: 1 }],
  // A row for every hour the log read, holding the fingerprints of the hour's
  // AI lines (none in hours of browsers and Canonry's own checks only).
  ledger: [
    { tsHour: hour(0), lineCount: 0 },
    { tsHour: hour(1), lineCount: 6 },
    { tsHour: hour(2), lineCount: 4 },
    { tsHour: hour(3), lineCount: 2 },
    { tsHour: hour(4), lineCount: 2 },
    { tsHour: hour(5), lineCount: 3 },
    { tsHour: hour(6), lineCount: 1 },
    { tsHour: hour(7), lineCount: 2 },
    { tsHour: hour(8), lineCount: 1 },
    { tsHour: hour(9), lineCount: 2 },
    { tsHour: hour(10), lineCount: 0 },
    { tsHour: hour(11), lineCount: 1 },
    { tsHour: hour(12), lineCount: 0 },
    { tsHour: hour(13), lineCount: 0 },
  ],
  samples: 24,
}
const sortRows = <T extends Record<string, unknown>>(rows: T[]) =>
  [...rows].sort((a, b) => JSON.stringify(Object.values(a)).localeCompare(JSON.stringify(Object.values(b))))
const EXPECTED = { ...EXPECTED_ROWS, crawler: sortRows(EXPECTED_ROWS.crawler), userFetch: sortRows(EXPECTED_ROWS.userFetch), likelyFake: sortRows(EXPECTED_ROWS.likelyFake), referral: sortRows(EXPECTED_ROWS.referral) }

const FIXTURE_LINES_READ = {
  linesRead: ACCESS_LOG_FIXTURE_EXPECTED.linesRead,
  linesParsed: ACCESS_LOG_FIXTURE_EXPECTED.linesParsed,
  linesSkipped: ACCESS_LOG_FIXTURE_EXPECTED.linesSkipped,
  selfTrafficExcluded: ACCESS_LOG_FIXTURE_EXPECTED.selfTrafficExcluded,
  linesWithoutAiEvidence: ACCESS_LOG_FIXTURE_EXPECTED.linesWithoutAiEvidence,
  firstRequestAt: iso(fixture.at(0, 15, 0)),
  lastRequestAt: iso(fixture.at(13, 0, 0)),
  recordedThrough: iso(fixture.at(13, 0, 0)),
  issueCounts: ACCESS_LOG_FIXTURE_EXPECTED.issueCounts,
}

describe('POST /projects/:name/traffic/import', () => {
  it('claims social-only log lines once across split historical imports, replay and a source change', async () => {
    const h = await harness({ journeyKeySecret: SECRET, sampleLimit: 0 })
    const line = (at: number, request: string, referer: string) => combinedLine({
      client: '198.51.100.44', at, request, status: 200, bytes: 14523, referer, userAgent: CHROME_UA,
    })
    const visit = line(BASE - 60 * DAY_MS, 'GET /guide?fbclid=click HTTP/1.1', 'https://l.instagram.com/')
    const js = line(BASE - 60 * DAY_MS + 1000, 'GET /ui.js HTTP/1.1', 'https://www.example.com/guide?fbclid=click')
    expect(await h.imported({ text: visit })).toMatchObject({ linesImported: 1, socialReferralHits: 1, aiReferralHits: 0 })
    expect(await h.imported({ text: [visit, js].join('\n') })).toMatchObject({ linesImported: 1, linesDuplicate: 1, socialReferralHits: 1 })
    const cloudRun = await h.connectCloudRun()
    const current = line(BASE + 60_000, 'GET /service HTTP/1.1', 'https://linkedin.com/')
    h.cloudRun.events = asCloudRun(readAccessLogText(current, { format: 'combined', host: ACCESS_LOG_SITE_HOST }).events, 'live')
    await h.activate(cloudRun)
    expect((await h.sync(cloudRun)).statusCode).toBe(200)
    await h.activate(h.logSource()!.id)
    expect(await h.imported({ text: current })).toMatchObject({ linesImported: 0, linesCoveredByOtherSource: 1 })
    const rows = h.db.select().from(socialReferralEventsHourly).all()
    expect(rows.map(row => row.platform).sort()).toEqual(['instagram', 'instagram', 'linkedin'])
    expect(rows.reduce((sum, row) => sum + row.sessionsOrHits, 0)).toBe(2)
  })

  it('stores a mixed access log by kind, bot and path, and counts every other line by what became of it', async () => {
    const h = await harness()
    const response = await h.imported({ text: fixture.text })

    expect(response).toEqual({
      sourceId: expect.any(String),
      sourceCreated: true,
      format: 'combined',
      ...FIXTURE_LINES_READ,
      linesImported: 24,
      linesDuplicate: 0,
      linesCoveredByOtherSource: 0,
      crawlerHits: 10,
      aiUserFetchHits: 4,
      aiUserFetchLikelyFakeHits: 2,
      aiUserFetchBrowserNonPageHits: 0,
      aiReferralHits: 7,
      unrecognizedAgentHits: 1,
      crawlerBucketRows: 9,
      aiUserFetchBucketRows: 4,
      aiReferralBucketRows: 5,
      sampleRows: 24,
      issues: [
        { lineNumber: 48, reason: 'invalid-request-line' },
        { lineNumber: 49, reason: 'format-mismatch' },
        { lineNumber: 50, reason: 'format-mismatch' },
        { lineNumber: 51, reason: 'format-mismatch' },
        { lineNumber: 52, reason: 'invalid-timestamp' },
        { lineNumber: 53, reason: 'invalid-status' },
        { lineNumber: 54, reason: 'line-too-long' },
        { lineNumber: 55, reason: 'invalid-request-line' },
      ],
    })
    // Every parsed line lands in exactly one count.
    expect(response.selfTrafficExcluded + response.linesWithoutAiEvidence + response.linesImported + response.linesDuplicate + response.linesCoveredByOtherSource).toBe(response.linesParsed)
    expect(response.linesImported).toBe(ACCESS_LOG_FIXTURE_EXPECTED.linesImported)
    expect(stored(h.db)).toEqual(EXPECTED)

    // The source records the newest request read, and reads see the hits.
    const source = h.source(response.sourceId!)
    expect(source).toMatchObject({
      sourceType: TrafficSourceTypes['generic-log'], status: TrafficSourceStatuses.connected,
      lastSyncedAt: iso(fixture.at(13, 0, 0)), lastError: null, displayName: 'Access log import',
    })
    const activity = (await h.app.inject({ method: 'GET', url: `${PROJECT_URL}/traffic/analytics?period=30d` })).json().activity
    expect(activity.verifiedCrawlerHits.current).toBe(9)
    expect(activity.unverifiedCrawlerHits.current).toBe(1)
    expect(activity.aiUserFetchHits.current).toBe(4)
    expect(activity.referralArrivals.current).toBe(4)
    expect(activity.referralRedirects).toBe(1)
    // Reported as an import, never as a Worker push.
    expect(h.importOutcomes()).toMatchObject([{ status: 'succeeded', counts: { events: 24, crawlerHits: 10, aiUserFetchHits: 4, aiReferralHits: 7 } }])
    expect(h.ingested).toEqual([])
    expect(h.db.select().from(auditLog).where(eq(auditLog.action, 'traffic.generic-log.connected')).all())
      .toMatchObject([{ entityId: response.sourceId, diff: JSON.stringify({ status: TrafficSourceStatuses.connected }) }])
  })

  it('counts nothing twice when the same file is imported again', async () => {
    const h = await harness()
    const first = await h.imported({ text: fixture.text })
    const again = await h.imported({ text: fixture.text })

    expect(again).toEqual({
      ...first,
      sourceCreated: false,
      linesImported: 0,
      linesDuplicate: 24,
      crawlerHits: 0,
      aiUserFetchHits: 0,
      aiUserFetchLikelyFakeHits: 0,
      aiReferralHits: 0,
      unrecognizedAgentHits: 0,
      crawlerBucketRows: 0,
      aiUserFetchBucketRows: 0,
      aiReferralBucketRows: 0,
      sampleRows: 0,
    })
    expect(again.sourceId).toBe(first.sourceId)
    expect(stored(h.db)).toEqual(EXPECTED)
    expect(h.db.select().from(trafficSources).all()).toHaveLength(1)
  })

  it('counts the overlap of a rotated file once, and stores what the whole log would', async () => {
    const h = await harness()
    // access.log.1 holds file lines 1-36; access.log starts again at line 30.
    const rotated = `${fixture.lines.slice(0, 36).join('\n')}\n`
    const current = `${fixture.lines.slice(29).join('\n')}\n`

    const older = await h.imported({ text: rotated })
    expect(older).toMatchObject({ linesRead: 35, linesImported: 21, linesDuplicate: 0, crawlerHits: 10, aiUserFetchHits: 4, aiReferralHits: 7 })
    const newer = await h.imported({ text: current, firstLineNumber: 30 })
    expect(newer).toMatchObject({
      sourceCreated: false, linesRead: 25, linesImported: 3, linesDuplicate: 7,
      crawlerHits: 0, aiUserFetchHits: 0, aiUserFetchLikelyFakeHits: 2, aiReferralHits: 0, unrecognizedAgentHits: 1,
      recordedThrough: iso(fixture.at(13, 0, 0)),
    })
    expect(newer.issues[0]).toEqual({ lineNumber: 48, reason: 'invalid-request-line' })
    expect(stored(h.db)).toEqual(EXPECTED)

    // Importing the older file after the newer one never moves the watermark back.
    const late = await h.imported({ text: rotated })
    expect(late).toMatchObject({ linesImported: 0, linesDuplicate: 21, recordedThrough: iso(fixture.at(13, 0, 0)) })
  })

  it('stores the same rows when a file arrives in many requests', async () => {
    const h = await harness()
    const chunker = new AccessLogChunker({ maxLines: 10, lookahead: 4 })
    const chunks = [...fixture.lines.flatMap(line => chunker.push(line)), ...chunker.finish()]
    expect(chunks.length).toBeGreaterThan(5)

    const responses: TrafficLogImportResponse[] = []
    for (const chunk of chunks) responses.push(await h.imported({ text: chunk.text, firstLineNumber: chunk.firstLineNumber }))
    const total = (field: keyof TrafficLogImportResponse) => responses.reduce((sum, response) => sum + (response[field] as number), 0)
    expect({
      linesRead: total('linesRead'), linesSkipped: total('linesSkipped'), selfTrafficExcluded: total('selfTrafficExcluded'),
      linesWithoutAiEvidence: total('linesWithoutAiEvidence'), linesImported: total('linesImported'), linesDuplicate: total('linesDuplicate'),
      crawlerHits: total('crawlerHits'), aiUserFetchHits: total('aiUserFetchHits'), aiUserFetchLikelyFakeHits: total('aiUserFetchLikelyFakeHits'),
      aiReferralHits: total('aiReferralHits'), unrecognizedAgentHits: total('unrecognizedAgentHits'),
    }).toEqual({
      linesRead: 53, linesSkipped: 8, selfTrafficExcluded: 2, linesWithoutAiEvidence: 19, linesImported: 24, linesDuplicate: 0,
      crawlerHits: 10, aiUserFetchHits: 4, aiUserFetchLikelyFakeHits: 2, aiReferralHits: 7, unrecognizedAgentHits: 1,
    })
    expect(responses.flatMap(response => response.issues).map(issue => issue.lineNumber)).toEqual([48, 49, 50, 51, 52, 53, 54, 55])
    expect(new Set(responses.map(response => response.sourceId)).size).toBe(1)
    expect(stored(h.db)).toEqual(EXPECTED)
  })

  it('reads a scanner probe and the visit before it across requests of an old log', async () => {
    const [probe, page] = [fixture.lines[36]!, fixture.lines[37]!]
    const [arrival, ...visit] = [fixture.lines[29]!, fixture.lines[30]!, fixture.lines[31]!]

    const h = await harness()
    expect(await h.imported({ text: probe })).toMatchObject({ aiUserFetchLikelyFakeHits: 1, aiUserFetchHits: 0 })
    // Two minutes later, in the next request: the client already probed, so the page is not an agent visit.
    expect(await h.imported({ text: page })).toMatchObject({ linesImported: 1, aiUserFetchLikelyFakeHits: 1, aiUserFetchHits: 0 })
    expect(await h.imported({ text: arrival })).toMatchObject({ aiReferralHits: 1, aiReferralBucketRows: 1 })
    // The visit's later requests are hits of the arrival already counted.
    expect(await h.imported({ text: visit.join('\n') })).toMatchObject({ aiReferralHits: 2, aiReferralBucketRows: 0 })
    expect(stored(h.db).likelyFake).toEqual(EXPECTED.likelyFake)

    // Control: alone, the page reads as an agent visit and the later requests as the visit's arrival.
    const fresh = await harness()
    expect(await fresh.imported({ text: page })).toMatchObject({ aiUserFetchLikelyFakeHits: 0, aiUserFetchHits: 1 })
    expect(await fresh.imported({ text: visit.join('\n') })).toMatchObject({ aiReferralHits: 2, aiReferralBucketRows: 1 })
  })

  it('stores nothing from a vhost_combined log, whose crawlers it could not verify, and says why', async () => {
    const h = await harness()
    // Apache's other_vhosts_access.log: the same day as `%v:%p %h %l %u %t ...`.
    const vhostLog = fixture.lines.map(line => (line ? `${ACCESS_LOG_SITE_HOST}:443 ${line}` : line)).join('\n')
    const response = await h.imported({ text: vhostLog })
    expect(response).toMatchObject({
      linesRead: ACCESS_LOG_FIXTURE_EXPECTED.linesRead,
      linesParsed: 0,
      linesSkipped: ACCESS_LOG_FIXTURE_EXPECTED.linesRead,
      linesImported: 0,
      issueCounts: [
        { reason: 'format-mismatch', lines: 3 },
        { reason: 'client-address-not-first', lines: ACCESS_LOG_FIXTURE_EXPECTED.linesRead - 4 },
        { reason: 'line-too-long', lines: 1 },
      ],
    })
    expect(stored(h.db)).toMatchObject({ crawler: [], userFetch: [], referral: [], unrecognized: [], ledger: [], samples: 0 })
    // A request that read nothing creates no source.
    expect(response).toMatchObject({ sourceId: null, sourceCreated: false })
    expect(h.db.select().from(trafficSources).all()).toEqual([])
  })

  it('skips requests timed more than a day ahead, and never records the source past the import', async () => {
    const h = await harness()
    // Log times have whole seconds.
    const before = Math.floor(Date.now() / 1000) * 1000
    const line = (at: number, path: string) => combinedLine({ client: GPTBOT_IP, at, request: `GET ${path} HTTP/1.1`, status: 200, bytes: 18234, userAgent: GPTBOT_UA })
    const response = await h.imported({ text: [line(before - 3_600_000, '/a'), line(before + 10 * 60_000, '/b'), line(before + 3 * DAY_MS, '/c')].join('\n') })
    expect(response).toMatchObject({
      linesParsed: 2, linesImported: 2, crawlerHits: 2,
      issueCounts: [{ reason: 'future-timestamp', lines: 1 }], issues: [{ lineNumber: 3, reason: 'future-timestamp' }],
      lastRequestAt: iso(before + 10 * 60_000),
    })
    expect(stored(h.db).crawler.map(row => row.pathNormalized).sort()).toEqual(['/a', '/b'])
    // A server clock minutes fast still counts, but the source is recorded only through now.
    const recordedThrough = Date.parse(response.recordedThrough ?? '')
    expect(recordedThrough).toBeGreaterThanOrEqual(before)
    expect(recordedThrough).toBeLessThanOrEqual(Date.now())
    expect(h.source(response.sourceId!).lastSyncedAt).toBe(response.recordedThrough)
  })

  it('keeps an old log\'s AI arrival for the requests after it, however long ago the log was written', async () => {
    const h = await harness()
    // Older than the 44 days arrivals are kept relative to the clock; log times have whole seconds.
    const arrivedAt = Math.floor((Date.now() - 50 * DAY_MS) / 1000) * 1000
    const arrival = combinedLine({ client: '198.51.100.23', at: arrivedAt, request: 'GET /pricing?utm_source=chatgpt.com HTTP/1.1', status: 200, bytes: 18234, userAgent: CHROME_UA })
    // Five minutes later the next page, whose same-site referer still carries the utm.
    const nextPage = combinedLine({
      client: '198.51.100.23', at: arrivedAt + 5 * 60_000, request: 'GET /signup HTTP/1.1', status: 200, bytes: 7120,
      referer: `https://${ACCESS_LOG_SITE_HOST}/pricing?utm_source=chatgpt.com`, userAgent: CHROME_UA,
    })
    expect(await h.imported({ text: arrival })).toMatchObject({ aiReferralHits: 1, aiReferralBucketRows: 1 })
    // The import's next request carries the next page: a hit of the same visit, not a second arrival.
    expect(await h.imported({ text: nextPage, firstLineNumber: 2 })).toMatchObject({ linesImported: 1, aiReferralHits: 1, aiReferralBucketRows: 0 })
    expect(stored(h.db).referral).toHaveLength(1)
  })

  it('creates no source for an empty file, and names the project\'s source once it has one', async () => {
    const h = await harness()
    const empty = {
      sourceCreated: false, format: 'combined',
      linesRead: 0, linesParsed: 0, linesSkipped: 0, selfTrafficExcluded: 0, linesWithoutAiEvidence: 0,
      linesImported: 0, linesDuplicate: 0, linesCoveredByOtherSource: 0, crawlerHits: 0, aiUserFetchHits: 0, aiUserFetchLikelyFakeHits: 0,
      aiUserFetchBrowserNonPageHits: 0, aiReferralHits: 0, unrecognizedAgentHits: 0,
      crawlerBucketRows: 0, aiUserFetchBucketRows: 0, aiReferralBucketRows: 0, sampleRows: 0,
      firstRequestAt: null, lastRequestAt: null, issueCounts: [], issues: [],
    }
    expect(await h.imported({ text: '' })).toEqual({ ...empty, sourceId: null, recordedThrough: null })
    // Nothing exists to stage a later connect, fail a doctor check or show in /status.
    expect(h.db.select().from(trafficSources).all()).toEqual([])
    expect(h.db.select().from(auditLog).where(eq(auditLog.action, 'traffic.generic-log.connected')).all()).toEqual([])
    expect(h.importOutcomes()).toMatchObject([{ status: 'skipped', reasonCode: 'NO_DATA' }])

    // Control: once a line is read, the source exists, and an empty request names it.
    const first = await h.imported({ text: fixture.text })
    expect(first).toMatchObject({ sourceId: expect.any(String), sourceCreated: true })
    expect(await h.imported({ text: '\n\n' })).toEqual({ ...empty, sourceId: first.sourceId, recordedThrough: first.recordedThrough })
    expect(h.db.select().from(trafficSources).all()).toHaveLength(1)
  })

  it('refuses more lines than one request carries, and takes the limit itself', async () => {
    const h = await harness()
    const line = (index: number) => combinedLine({ client: '198.51.100.9', at: BASE + index * 1000, request: 'GET /p HTTP/1.1', status: 200, bytes: 1, userAgent: 'curl/8.7.1' })
    const lines = Array.from({ length: 5_001 }, (_, index) => line(index))

    const refused = await h.importLog({ text: lines.join('\n') })
    expect(refused.statusCode).toBe(400)
    expect(refused.json().error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: { reason: 'traffic-log-import-too-large', maxLines: 5_000, maxTextLength: TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH },
    })
    expect(refused.json().error.message).toContain('at most 5000 lines')
    const badFormat = await h.importLog({ text: lines[0], format: 'json' })
    expect(badFormat.statusCode).toBe(400)
    expect(badFormat.json().error.code).toBe('VALIDATION_ERROR')
    const badLineNumber = await h.importLog({ text: lines[0], firstLineNumber: 2_147_483_648 })
    expect(badLineNumber.statusCode).toBe(400)
    expect(badLineNumber.json().error.code).toBe('VALIDATION_ERROR')
    // No refusal created a source.
    expect(h.db.select().from(trafficSources).all()).toHaveLength(0)

    expect(await h.imported({ text: lines.slice(0, 5_000).join('\n'), format: 'combined' })).toMatchObject({
      linesRead: 5_000, linesParsed: 5_000, linesWithoutAiEvidence: 5_000, linesImported: 0,
    })
  })

  it('stores nothing, its source included, when the write fails, so the import can run again in full', async () => {
    const h = await harness()
    h.db.$client.exec(`CREATE TRIGGER fail_referral_rollup BEFORE INSERT ON ai_referral_events_hourly BEGIN SELECT RAISE(ABORT, 'forced failure'); END;`)

    const failed = await h.importLog({ text: fixture.text })
    expect(failed.statusCode).toBe(500)
    const empty = stored(h.db)
    expect({ crawler: empty.crawler, ledger: empty.ledger, samples: empty.samples }).toEqual({ crawler: [], ledger: [], samples: 0 })
    expect(h.db.select().from(trafficSources).all()).toEqual([])
    expect(h.db.select().from(auditLog).where(eq(auditLog.action, 'traffic.generic-log.connected')).all()).toEqual([])
    expect(journeyRows(h.db)).toEqual([])
    expect(h.importOutcomes()).toMatchObject([{ status: 'failed' }])

    h.db.$client.exec('DROP TRIGGER fail_referral_rollup')
    expect(await h.imported({ text: fixture.text })).toMatchObject({ sourceCreated: true, linesImported: 24, linesDuplicate: 0 })
    expect(stored(h.db)).toEqual(EXPECTED)
  })

  it('takes a whole import part in one request, which the default body limit would refuse', async () => {
    const h = await harness()
    // As many characters as a part may hold: 5,000 lines with long query strings.
    const line = (index: number, query: string) => combinedLine({ client: '198.51.100.9', at: BASE + index * 1000, request: `GET /p?q=${query} HTTP/1.1`, status: 200, bytes: 1, userAgent: 'curl/8.7.1' })
    const room = TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH - Array.from({ length: 5_000 }, (_, index) => line(index, '')).join('\n').length
    const each = Math.floor(room / 5_000)
    const text = Array.from({ length: 5_000 }, (_, index) => line(index, 'y'.repeat(each + (index === 0 ? room - each * 5_000 : 0)))).join('\n')
    expect(text.length).toBe(TRAFFIC_LOG_IMPORT_MAX_TEXT_LENGTH)
    expect(Buffer.byteLength(JSON.stringify({ text }))).toBeGreaterThan(1_048_576)
    expect(await h.imported({ text })).toMatchObject({ linesRead: 5_000, linesSkipped: 0, linesWithoutAiEvidence: 5_000 })

    // Over the route's own limit, the body is refused before it is read.
    const tooLarge = await h.importLog({ text: '\u0001'.repeat(1_300_000) })
    expect(tooLarge.statusCode).toBe(413)
  })

  it('refuses a project whose domain has no host to read paths against', async () => {
    const h = await harness()
    h.db.update(projects).set({ canonicalDomain: '' }).run()
    const refused = await h.importLog({ text: fixture.text })
    expect(refused.statusCode).toBe(400)
    expect(refused.json().error).toMatchObject({ code: 'VALIDATION_ERROR', details: { reason: 'project-domain-has-no-host', canonicalDomain: '' } })
    expect(h.db.select().from(trafficSources).all()).toEqual([])
    // Control: with its domain back, the same request is read.
    h.db.update(projects).set({ canonicalDomain: 'https://www.example.com/' }).run()
    expect(await h.imported({ text: fixture.text })).toMatchObject({ linesImported: 24 })
  })
})

describe('journeys from an imported log', () => {
  const arrivedAt = fixture.at(5, 0, 0)
  const visit = [
    combinedLine({ client: '198.51.100.23', at: arrivedAt, request: 'GET /pricing?utm_source=chatgpt.com HTTP/1.1', status: 200, bytes: 18234, userAgent: CHROME_UA }),
    // The same person comes back two days later through a bookmark: no AI evidence.
    combinedLine({ client: '198.51.100.23', at: arrivedAt + 2 * DAY_MS, request: 'GET /signup HTTP/1.1', status: 200, bytes: 7120, userAgent: CHROME_UA }),
  ].join('\n')
  const summary = async (h: Awaited<ReturnType<typeof harness>>) => (await h.app.inject({ method: 'GET', url: `${PROJECT_URL}/journeys/summary` })).json()

  it('keeps a visitor\'s later visit, as a live source does, and stores each request once', async () => {
    const h = await harness()
    const response = await h.imported({ text: visit })
    expect(response).toMatchObject({ linesImported: 1, linesWithoutAiEvidence: 1, aiReferralHits: 1 })
    // The return had no AI evidence, yet the visitor's journey holds it.
    expect(await summary(h)).toMatchObject({ aiVisitors: 1, returningVisitors: 1, partialSources: [] })
    const journeys = journeyRows(h.db)
    expect(journeys).toEqual([{ sourceId: response.sourceId, ts: iso(arrivedAt) }, { sourceId: response.sourceId, ts: iso(arrivedAt + 2 * DAY_MS) }])

    // Imported again, as a rotated file would be: no request is stored twice.
    expect(await h.imported({ text: visit })).toMatchObject({ linesImported: 0, linesDuplicate: 1, linesWithoutAiEvidence: 1 })
    expect(journeyRows(h.db)).toEqual(journeys)
    expect(await summary(h)).toMatchObject({ aiVisitors: 1, returningVisitors: 1 })

    // Cloud Run, connected later, reads back both days: the return's hour had
    // no AI line, yet the log read it, so the return stays the log's too.
    const cloudRunId = await h.connectCloudRun()
    await h.activate(cloudRunId)
    h.cloudRun.events = asCloudRun(readAccessLogText(visit, { format: 'combined', host: ACCESS_LOG_SITE_HOST }).events, 'cloud-run')
    expect((await h.sync(cloudRunId)).statusCode).toBe(200)
    expect(journeyRows(h.db)).toEqual(journeys)
    expect(await summary(h)).toMatchObject({ aiVisitors: 1, returningVisitors: 1 })
  })

  it('leaves a returning visitor\'s page view to the source that already holds it, though its hour has no AI rollup', async () => {
    // No samples, as in an hour whose sample quota is full: the journey is all Cloud Run keeps of the return.
    const h = await harness({ journeyKeySecret: SECRET, sampleLimit: 0 })
    // Cloud Run recorded the visit and the return, and is current.
    const cloudRunId = await h.connectCloudRun()
    h.cloudRun.events = asCloudRun(readAccessLogText(visit, { format: 'combined', host: ACCESS_LOG_SITE_HOST }).events, 'cloud-run')
    expect((await h.sync(cloudRunId)).statusCode).toBe(200)
    const held = journeyRows(h.db)
    expect(held).toEqual([{ sourceId: cloudRunId, ts: iso(arrivedAt) }, { sourceId: cloudRunId, ts: iso(arrivedAt + 2 * DAY_MS) }])
    expect(h.db.select().from(rawEventSamples).all()).toHaveLength(0)

    // The operator imports the origin's log of the same requests.
    expect((await h.importLog({ text: visit })).statusCode).toBe(400)
    await h.activate(h.logSource()!.id)
    expect(await h.imported({ text: visit })).toMatchObject({ linesImported: 0, linesCoveredByOtherSource: 1, linesWithoutAiEvidence: 1 })
    expect(journeyRows(h.db)).toEqual(held)
    expect(await summary(h)).toMatchObject({ aiVisitors: 1, returningVisitors: 1 })
  })
})

describe('a pulled source that reads back over imported hours', () => {
  // GPTBot crawls Cloud Run saw after the log was copied at 13:00.
  const laterCrawls = asCloudRun(readAccessLogText([
    combinedLine({ client: GPTBOT_IP, at: fixture.at(13, 30, 0), request: 'GET /pricing HTTP/1.1', status: 200, bytes: 18234, userAgent: GPTBOT_UA }),
    combinedLine({ client: GPTBOT_IP, at: fixture.at(14, 10, 0), request: 'GET /docs/setup HTTP/1.1', status: 200, bytes: 9120, userAgent: GPTBOT_UA }),
  ].join('\n'), { format: 'combined', host: ACCESS_LOG_SITE_HOST }).events, 'cloud-run-later')
  // What the whole log counts on its own (the first import test).
  const wholeLog = { verifiedCrawlerHits: 9, unverifiedCrawlerHits: 1, aiUserFetchHits: 4, referralArrivals: 4 }
  const withLaterCrawls = { ...wholeLog, verifiedCrawlerHits: 11 }
  const counts = (activity: Record<string, { current: number }>) => ({
    verifiedCrawlerHits: activity.verifiedCrawlerHits!.current,
    unverifiedCrawlerHits: activity.unverifiedCrawlerHits!.current,
    aiUserFetchHits: activity.aiUserFetchHits!.current,
    referralArrivals: activity.referralArrivals!.current,
  })

  it('counts each request once when a source that stopped at 04:00 resumes over the hours a log import filled', async () => {
    const h = await harness()
    const cloudRunId = await h.connectCloudRun()
    const served = asCloudRun(fixtureRequests, 'cloud-run')
    const stoppedAt = fixture.at(4, 0, 0)
    // At 04:00 Cloud Run has synced the day so far; its watermark is 04:00.
    h.cloudRun.events = served.filter(event => Date.parse(event.observedAt) < stoppedAt)
    expect((await h.sync(cloudRunId)).statusCode).toBe(200)
    h.db.update(trafficSources).set({ lastSyncedAt: iso(stoppedAt) }).where(eq(trafficSources.id, cloudRunId)).run()
    // Then its syncs fail.
    h.cloudRun.failNext = 1
    expect((await h.sync(cloudRunId)).statusCode).toBe(502)

    // The operator fills the gap from the origin's access log.
    expect((await h.importLog({ text: fixture.text })).statusCode).toBe(400)
    await h.activate(h.logSource()!.id)
    expect(await h.imported({ text: fixture.text })).toMatchObject({ linesImported: 12, linesCoveredByOtherSource: 12, linesDuplicate: 0 })
    expect(counts(await h.activity())).toEqual(wholeLog)
    const journeys = journeyRows(h.db)
    expect(journeys.length).toBeGreaterThan(0)

    // Cloud Run is fixed and resumes from 04:00, reading back every hour the log filled.
    h.cloudRun.events = [...served, ...laterCrawls]
    await h.activate(cloudRunId)
    expect((await h.sync(cloudRunId)).statusCode).toBe(200)
    // The log's requests stay the log's; Cloud Run adds the two crawls after the log ends.
    expect(counts(await h.activity())).toEqual(withLaterCrawls)
    expect(journeyRows(h.db)).toEqual(journeys)
    expect((await h.sync(cloudRunId)).statusCode).toBe(200)
    expect(counts(await h.activity())).toEqual(withLaterCrawls)

    // Back on log imports, the same file: the log's lines are duplicates and Cloud Run's hours stay Cloud Run's.
    const ledger = stored(h.db).ledger
    await h.activate(h.logSource()!.id)
    expect(await h.imported({ text: fixture.text })).toMatchObject({ linesImported: 0, linesDuplicate: 12, linesCoveredByOtherSource: 12 })
    expect(stored(h.db).ledger).toEqual(ledger)
    expect(counts(await h.activity())).toEqual(withLaterCrawls)
  })

  it('counts each request once when a new source\'s first sync, and then a backfill, read the imported day', async () => {
    const h = await harness()
    await h.imported({ text: fixture.text })
    const journeys = journeyRows(h.db)
    // Connected with no start date, Cloud Run's first sync reads the last 30 days.
    const cloudRunId = await h.connectCloudRun()
    await h.activate(cloudRunId)
    h.cloudRun.events = [...asCloudRun(fixtureRequests, 'cloud-run'), ...laterCrawls]
    expect((await h.sync(cloudRunId)).statusCode).toBe(200)
    expect(counts(await h.activity())).toEqual(withLaterCrawls)
    expect(journeyRows(h.db)).toEqual(journeys)

    // A backfill rebuilds Cloud Run's rows from a fresh pull and leaves the log's requests to it too.
    const backfill = await h.app.inject({ method: 'POST', url: `${PROJECT_URL}/traffic/sources/${cloudRunId}/backfill`, payload: { days: 15 } })
    expect(backfill.statusCode, backfill.body).toBe(200)
    expect(await finishedRun(h.db, (backfill.json() as { runId: string }).runId)).toBe(RunStatuses.completed)
    expect(counts(await h.activity())).toEqual(withLaterCrawls)
    expect(journeyRows(h.db)).toEqual(journeys)
  })

  it('counts every request a sync and a backfill read when no log was imported', async () => {
    const h = await harness()
    const cloudRunId = await h.connectCloudRun()
    h.cloudRun.events = [...asCloudRun(fixtureRequests, 'cloud-run'), ...laterCrawls]
    expect((await h.sync(cloudRunId)).statusCode).toBe(200)
    expect(counts(await h.activity())).toEqual(withLaterCrawls)
    const backfill = await h.app.inject({ method: 'POST', url: `${PROJECT_URL}/traffic/sources/${cloudRunId}/backfill`, payload: { days: 15 } })
    expect(backfill.statusCode, backfill.body).toBe(200)
    expect(await finishedRun(h.db, (backfill.json() as { runId: string }).runId)).toBe(RunStatuses.completed)
    expect(counts(await h.activity())).toEqual(withLaterCrawls)
  })

  it('splits an hour at the other source\'s watermark, in both directions', async () => {
    const h = await harness()
    const crawl = (minute: number, page: string) => combinedLine({ client: GPTBOT_IP, at: fixture.at(9, minute, 0), request: `GET ${page} HTTP/1.1`, status: 200, bytes: 18234, userAgent: GPTBOT_UA })
    const log = [crawl(5, '/a'), crawl(15, '/b'), crawl(20, '/w'), crawl(25, '/c'), crawl(40, '/d')].join('\n')
    const served = asCloudRun(readAccessLogText(`${log}\n${crawl(50, '/e')}`, { format: 'combined', host: ACCESS_LOG_SITE_HOST }).events, 'cloud-run')
    const cloudRunId = await h.connectCloudRun()
    const stoppedAt = fixture.at(9, 20, 0)
    // At 09:20 Cloud Run has synced the hour so far, then stops.
    h.cloudRun.events = served.filter(event => Date.parse(event.observedAt) < stoppedAt)
    expect((await h.sync(cloudRunId)).statusCode).toBe(200)
    h.db.update(trafficSources).set({ lastSyncedAt: iso(stoppedAt) }).where(eq(trafficSources.id, cloudRunId)).run()

    expect((await h.importLog({ text: log })).statusCode).toBe(400)
    await h.activate(h.logSource()!.id)
    // The hour's requests up to 09:20, the one logged at 09:20 itself included, are Cloud Run's; the rest of the hour is the log's.
    expect(await h.imported({ text: log })).toMatchObject({ linesImported: 2, linesCoveredByOtherSource: 3 })
    expect(h.db.select({ tsHour: trafficLogImportHours.tsHour, coveredFrom: trafficLogImportHours.coveredFrom, coveredThrough: trafficLogImportHours.coveredThrough })
      .from(trafficLogImportHours).all()).toEqual([{ tsHour: hour(9), coveredFrom: iso(fixture.at(9, 25, 0)), coveredThrough: iso(fixture.at(9, 40, 0)) }])

    // Cloud Run resumes from 09:20: it reads 09:20 itself, the log's part of the hour stays the log's, and 09:50 is new.
    h.cloudRun.events = served
    await h.activate(cloudRunId)
    const resumed = await h.sync(cloudRunId)
    expect(resumed.json()).toMatchObject({ pulledEvents: 2, logImportCoveredEvents: 2 })
    expect(stored(h.db).crawler.map(row => [row.pathNormalized, row.hits])).toEqual([['/a', 1], ['/b', 1], ['/c', 1], ['/d', 1], ['/e', 1], ['/w', 1]])
  })
})

describe('requests a pulled source times to the millisecond', () => {
  const crawl = (at: number, page: string) => combinedLine({ client: GPTBOT_IP, at, request: `GET ${page} HTTP/1.1`, status: 200, bytes: 18234, userAgent: GPTBOT_UA })
  const asServed = (at: number, page: string, id: string) => asCloudRun(readAccessLogText(crawl(at, page), { format: 'combined', host: ACCESS_LOG_SITE_HOST }).events, id)
    .map(event => ({ ...event, observedAt: iso(at) }))

  it('counts each request once though the log times it to the second, and nginx when it ends', async () => {
    const h = await harness()
    // The last request ends just across the hour, with fractional seconds.
    const log = [
      crawl(fixture.at(9, 5, 0), '/a'),
      crawl(fixture.at(9, 40, 0), '/b'),
      crawl(fixture.at(10, 0, 0), '/c').replace('10:00:00 +0000]', '10:00:00.123 +0000]'),
    ].join('\n')
    expect(await h.imported({ text: log })).toMatchObject({ linesImported: 3 })
    // Cloud Run times the same requests when they start, to the millisecond:
    // /a started in the second before it ended, /b half a second into the
    // second it ended in, and /c in the hour before, a moment before 10:00.
    // /x, /y and /z are requests the log does not have, just outside its spans.
    h.cloudRun.events = [
      ...asServed(fixture.at(9, 5, 0) - 300, '/a', 'cloud-run-a'),
      ...asServed(fixture.at(9, 40, 0) + 500, '/b', 'cloud-run-b'),
      ...asServed(fixture.at(10, 0, 0) - 200, '/c', 'cloud-run-c'),
      ...asServed(fixture.at(9, 5, 0) - 2_000, '/x', 'cloud-run-x'),
      ...asServed(fixture.at(9, 40, 1), '/y', 'cloud-run-y'),
      ...asServed(fixture.at(10, 0, 0) - 1_100, '/z', 'cloud-run-z'),
    ]
    const cloudRunId = await h.connectCloudRun()
    await h.activate(cloudRunId)
    const synced = await h.sync(cloudRunId)
    expect(synced.statusCode, synced.body).toBe(200)
    expect(synced.json()).toMatchObject({ pulledEvents: 3, logImportCoveredEvents: 3 })
    const logId = h.logSource()!.id
    expect(crawlerHitsByPath(h.db)).toEqual([
      ['/a', 1, logId], ['/b', 1, logId], ['/c', 1, logId], ['/x', 1, cloudRunId], ['/y', 1, cloudRunId], ['/z', 1, cloudRunId],
    ])
  })

  it('leaves a line in an hour\'s first second to a source that counted the request in the hour before', async () => {
    const h = await harness()
    // Cloud Run timed /slow when it started, just before 10:00; nginx logged it at 10:00:00, when it ended.
    h.cloudRun.events = asServed(fixture.at(10, 0, 0) - 300, '/slow', 'cloud-run-slow')
    const cloudRunId = await h.connectCloudRun()
    const synced = await h.sync(cloudRunId)
    expect(synced.statusCode, synced.body).toBe(200)
    expect(synced.json()).toMatchObject({ pulledEvents: 1 })
    // /next was logged a second later: past the hour's first second, it is the log's.
    const log = [crawl(fixture.at(10, 0, 0), '/slow'), crawl(fixture.at(10, 0, 1), '/next')].join('\n')
    expect((await h.importLog({ text: log })).statusCode).toBe(400)
    await h.activate(h.logSource()!.id)
    expect(await h.imported({ text: log })).toMatchObject({ linesImported: 1, linesCoveredByOtherSource: 1 })
    expect(crawlerHitsByPath(h.db)).toEqual([['/next', 1, h.logSource()!.id], ['/slow', 1, cloudRunId]])
  })

  it('keeps a request whose time cannot be read, and leaves the rest of the batch to the spans', async () => {
    const h = await harness()
    await h.imported({ text: crawl(fixture.at(9, 5, 0), '/a') })
    const { projectId } = h.logSource()!
    const covered = { observedAt: iso(fixture.at(9, 5, 0) + 400) }
    const unreadable = { observedAt: 'not a time' }
    const later = { observedAt: iso(fixture.at(9, 5, 2)) }
    expect(withoutRequestsLogImportsCovered(h.db, projectId, [covered, unreadable, later])).toEqual({ kept: [unreadable, later], left: 1 })
  })
})

describe('requests another source stored outside the hourly rollups', () => {
  const GOOGLE_AGENT_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko; compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent) Chrome/W.X.Y.Z Safari/537.36'
  // Google-Agent adds an item to a cart for its user: an action, which no hourly rollup counts.
  const action = (at: number) => combinedLine({
    client: '198.51.100.40', at, request: 'POST /cart/add HTTP/1.1', status: 200, bytes: 512,
    referer: `https://${ACCESS_LOG_SITE_HOST}/products/espresso-grinder`, userAgent: GOOGLE_AGENT_UA,
  })
  const asServed = (at: number, id: string) => asCloudRun(readAccessLogText(action(at), { format: 'combined', host: ACCESS_LOG_SITE_HOST }).events, id)
  const rolledUp = (db: DatabaseClient) => [crawlerEventsHourly, aiUserFetchEventsHourly, aiUserFetchLikelyFakeHourly, aiReferralEventsHourly, unrecognizedAgentEventsHourly]
    .reduce((total, rollup) => total + db.select().from(rollup).all().length, 0)

  /** Cloud Run serves the 11:20 action and syncs; the log source then imports the 11:20 and 13:20 actions. */
  async function importAfterCloudRun(h: Awaited<ReturnType<typeof harness>>) {
    h.cloudRun.events = asServed(fixture.at(11, 20, 0), 'cloud-run-action')
    const cloudRunId = await h.connectCloudRun()
    const synced = await h.sync(cloudRunId)
    expect(synced.statusCode, synced.body).toBe(200)
    expect(synced.json()).toMatchObject({ pulledEvents: 1, aiUserFetchHits: 0, aiUserFetchBrowserNonPageHits: 1 })
    expect(rolledUp(h.db)).toBe(0)
    const log = [action(fixture.at(11, 20, 0)), action(fixture.at(13, 20, 0))].join('\n')
    expect((await h.importLog({ text: log })).statusCode).toBe(400)
    await h.activate(h.logSource()!.id)
    // 13:20 is in an hour Cloud Run stored nothing for, so that action is the log's.
    expect(await h.imported({ text: log })).toMatchObject({ linesImported: 1, linesCoveredByOtherSource: 1 })
    return { cloudRunId, logId: h.logSource()!.id }
  }

  it('leaves an action to the source whose agent journey holds it', async () => {
    // No samples, so the agent journey is all Cloud Run stored of the action.
    const h = await harness({ journeyKeySecret: SECRET, sampleLimit: 0 })
    const { cloudRunId, logId } = await importAfterCloudRun(h)
    expect(h.db.select({ ts: agentJourneyEvents.ts, sourceId: agentJourneyEvents.sourceId }).from(agentJourneyEvents).orderBy(agentJourneyEvents.ts).all())
      .toEqual([{ ts: iso(fixture.at(11, 20, 0)), sourceId: cloudRunId }, { ts: iso(fixture.at(13, 20, 0)), sourceId: logId }])
    expect(h.db.select().from(rawEventSamples).all()).toHaveLength(0)
  })

  it('leaves an action to the source whose sample holds it, with no journey key', async () => {
    // With no journey key nothing is kept in journeys, so the sample is all Cloud Run stored of the action.
    const h = await harness({})
    const { cloudRunId, logId } = await importAfterCloudRun(h)
    expect(h.db.select().from(agentJourneyEvents).all()).toHaveLength(0)
    expect(h.db.select({ ts: rawEventSamples.ts, sourceId: rawEventSamples.sourceId }).from(rawEventSamples).orderBy(rawEventSamples.ts).all())
      .toEqual([{ ts: iso(fixture.at(11, 20, 0)), sourceId: cloudRunId }, { ts: iso(fixture.at(13, 20, 0)), sourceId: logId }])
  })
})

describe('a live source that delivers over imported hours', () => {
  const crawl = (at: number, page: string) => combinedLine({ client: GPTBOT_IP, at, request: `GET ${page} HTTP/1.1`, status: 200, bytes: 18234, userAgent: GPTBOT_UA })
  /** A request as the Cloudflare Worker records it: when it starts, to the millisecond. */
  const workerEvent = (at: number, page: string, id: string) => ({
    eventId: id, observedAt: iso(at), method: 'GET', host: ACCESS_LOG_SITE_HOST, path: page, queryString: null, status: 200,
    userAgent: GPTBOT_UA, remoteIp: GPTBOT_IP, referer: null,
    cf: { verifiedBot: true, botScore: null, country: null, asn: null, asOrganization: null },
  })

  it('leaves the requests a Queue drain delivers days late to the import that counted them', async () => {
    const h = await harness()
    const log = [crawl(fixture.at(9, 10, 0), '/pricing'), crawl(fixture.at(9, 50, 0), '/docs')].join('\n')
    expect(await h.imported({ text: log })).toMatchObject({ linesImported: 2 })
    const cloudflareId = await h.connectCloudflare({
      deliveryMode: 'queue-pull', accountId: 'account-1', queueId: 'queue-1', queueName: 'canonry-events',
      retentionSeconds: 4 * 86_400, apiToken: 'cf-secret-queue-token',
    })
    expect(h.source(cloudflareId).status).toBe(TrafficSourceStatuses.paused)
    await h.activate(cloudflareId)
    // The Worker queued the 09:10 request while the log source recorded, and one at 11:00 the log does not have.
    h.queue.messages = [{
      id: 'message-1', timestampMs: fixture.at(11, 0, 0), attempts: 1, leaseId: 'lease-1', metadata: {}, contentType: 'json',
      body: { schemaVersion: 1, workerVersion: CURRENT_CLOUDFLARE_WORKER_VERSION, events: [
        workerEvent(fixture.at(9, 10, 0) + 250, '/pricing', 'ray-pricing'),
        workerEvent(fixture.at(11, 0, 0), '/later', 'ray-later'),
      ] },
    }]
    const synced = await h.sync(cloudflareId)
    expect(synced.statusCode, synced.body).toBe(200)
    // Accepted, duplicate and covered events add up to the two the drain delivered.
    const queueDrain = { acceptedEvents: 1, duplicateEvents: 0, logImportCoveredEvents: 1 }
    expect(synced.json()).toMatchObject({ pulledEvents: 1, logImportCoveredEvents: 1, queueDrain })
    // A scheduled drain's run keeps the count too.
    expect(h.db.select({ syncSummary: runs.syncSummary }).from(runs).where(eq(runs.id, synced.json().runId)).get()?.syncSummary).toMatchObject(queueDrain)
    const logId = h.logSource()!.id
    expect(crawlerHitsByPath(h.db)).toEqual([['/docs', 1, logId], ['/later', 1, cloudflareId], ['/pricing', 1, logId]])
  })

  it('leaves a pushed request the import counted to it, and counts the rest of the push', async () => {
    const h = await harness()
    // Within the direct push's receipt horizon: the Worker pushes as requests arrive.
    const recent = Math.floor((Date.now() - 30 * 60_000) / 1_000) * 1_000
    expect(await h.imported({ text: crawl(recent, '/pricing') })).toMatchObject({ linesImported: 1 })
    const cloudflareId = await h.connectCloudflare({})
    await h.activate(cloudflareId)
    const pushed = await h.push(cloudflareId, [workerEvent(recent + 400, '/pricing', 'ray-pricing'), workerEvent(Date.now() - 60_000, '/later', 'ray-later')])
    expect(pushed.statusCode, pushed.body).toBe(200)
    expect(pushed.json()).toMatchObject({ acceptedEvents: 1, droppedEvents: 1 })
    expect(crawlerHitsByPath(h.db)).toEqual([['/later', 1, cloudflareId], ['/pricing', 1, h.logSource()!.id]])
  })
})

describe('access-log source authority', () => {
  it('stages the log source behind a connected source until it is activated', async () => {
    const h = await harness()
    const connected = await h.app.inject({
      method: 'POST', url: `${PROJECT_URL}/traffic/connect/cloud-run`, payload: { gcpProjectId: 'gcp-logs', keyJson: SA_KEY },
    })
    expect(connected.statusCode).toBe(200)
    const cloudRunId = (connected.json() as { id: string }).id

    const staged = await h.importLog({ text: fixture.text })
    expect(staged.statusCode).toBe(400)
    const logSource = h.db.select().from(trafficSources).where(eq(trafficSources.sourceType, TrafficSourceTypes['generic-log'])).get()!
    expect(logSource.status).toBe(TrafficSourceStatuses.paused)
    expect(staged.json().error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: {
        reason: 'traffic-log-source-staged', sourceId: logSource.id, recordingSourceId: cloudRunId,
        remediation: `canonry traffic activate test-project --source ${logSource.id}`,
      },
    })
    expect(stored(h.db).ledger).toEqual([])
    // Kept staged for activation, audited as such, and reported as refused.
    expect(h.db.select().from(auditLog).where(eq(auditLog.action, 'traffic.generic-log.connected')).all())
      .toMatchObject([{ entityId: logSource.id, diff: JSON.stringify({ status: TrafficSourceStatuses.paused }) }])
    expect(h.importOutcomes()).toMatchObject([{ status: 'failed', reasonCode: 'NOT_CONNECTED' }])

    const activated = await h.app.inject({ method: 'POST', url: `${PROJECT_URL}/traffic/sources/${logSource.id}/activate`, payload: {} })
    expect(activated.statusCode).toBe(200)
    expect(await h.imported({ text: fixture.text })).toMatchObject({ sourceId: logSource.id, sourceCreated: false, linesImported: 24 })
    expect(h.db.select().from(trafficSources).where(eq(trafficSources.id, cloudRunId)).get()!.status).toBe(TrafficSourceStatuses.paused)
    expect(stored(h.db)).toEqual(EXPECTED)
  })

  it('creates the log source connected when the project\'s other sources are paused or archived', async () => {
    const h = await harness()
    const connect = async (gcpProjectId: string) => ((await h.app.inject({
      method: 'POST', url: `${PROJECT_URL}/traffic/connect/cloud-run`, payload: { gcpProjectId, keyJson: SA_KEY },
    })).json() as { id: string }).id
    // A new log target archives the old Cloud Run source.
    const archivedId = await connect('gcp-old')
    const pausedId = await connect('gcp-logs')
    // Paused, as when another source was activated over it.
    h.db.update(trafficSources).set({ status: TrafficSourceStatuses.paused }).where(eq(trafficSources.id, pausedId)).run()
    const status = (id: string) => h.db.select().from(trafficSources).where(eq(trafficSources.id, id)).get()!.status
    expect([status(archivedId), status(pausedId)]).toEqual([TrafficSourceStatuses.archived, TrafficSourceStatuses.paused])

    // Neither records the project's traffic, so the import is not staged.
    const response = await h.imported({ text: fixture.text })
    expect(response).toMatchObject({ sourceCreated: true, linesImported: 24 })
    expect(status(response.sourceId!)).toBe(TrafficSourceStatuses.connected)
    expect([status(archivedId), status(pausedId)]).toEqual([TrafficSourceStatuses.archived, TrafficSourceStatuses.paused])
    expect(stored(h.db)).toEqual(EXPECTED)
  })

  it('refuses an import while the log source is paused and no source records, until it is activated', async () => {
    const h = await harness()
    const logSourceId = (await h.imported({ text: fixture.text })).sourceId!
    const ledger = stored(h.db).ledger
    // Cloud Run is activated over the log source, then archived for a new
    // log target whose source starts paused: nothing records the traffic.
    const connect = async (gcpProjectId: string) => ((await h.app.inject({
      method: 'POST', url: `${PROJECT_URL}/traffic/connect/cloud-run`, payload: { gcpProjectId, keyJson: SA_KEY },
    })).json() as { id: string }).id
    const cloudRunId = await connect('gcp-old')
    expect((await h.app.inject({ method: 'POST', url: `${PROJECT_URL}/traffic/sources/${cloudRunId}/activate`, payload: {} })).statusCode).toBe(200)
    h.db.update(trafficSources).set({ status: TrafficSourceStatuses.archived }).where(eq(trafficSources.id, cloudRunId)).run()
    expect(h.db.select().from(trafficSources).where(eq(trafficSources.id, logSourceId)).get()!.status).toBe(TrafficSourceStatuses.paused)

    const refused = await h.importLog({ text: fixture.text })
    expect(refused.statusCode).toBe(400)
    const error = refused.json().error as { code: string, message: string, details: Record<string, unknown> }
    expect(error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: {
        reason: 'traffic-log-source-staged', sourceId: logSourceId, recordingSourceId: null,
        remediation: `canonry traffic activate test-project --source ${logSourceId}`,
      },
    })
    expect(error.message).toContain(`Access-log source "${logSourceId}" is staged: it is paused.`)
    expect(stored(h.db).ledger).toEqual(ledger)

    // Control: activated, the same request is read, and its lines are the ones already imported.
    expect((await h.app.inject({ method: 'POST', url: `${PROJECT_URL}/traffic/sources/${logSourceId}/activate`, payload: {} })).statusCode).toBe(200)
    expect(await h.imported({ text: fixture.text })).toMatchObject({ sourceId: logSourceId, sourceCreated: false, linesImported: 0, linesDuplicate: 24 })
  })

  it('stages the log source behind a source whose last sync failed, which keeps recording', async () => {
    const h = await harness({ journeyKeySecret: SECRET, failingPulls: 1 })
    const connected = await h.app.inject({
      method: 'POST', url: `${PROJECT_URL}/traffic/connect/cloud-run`, payload: { gcpProjectId: 'gcp-logs', keyJson: SA_KEY },
    })
    const cloudRunId = (connected.json() as { id: string }).id
    const sync = () => h.app.inject({ method: 'POST', url: `${PROJECT_URL}/traffic/sources/${cloudRunId}/sync`, payload: {} })
    const cloudRun = () => h.db.select().from(trafficSources).where(eq(trafficSources.id, cloudRunId)).get()!
    expect((await sync()).statusCode).toBe(502)
    expect(cloudRun()).toMatchObject({ status: TrafficSourceStatuses.error, lastError: expect.stringContaining('503') })

    const staged = await h.importLog({ text: fixture.text })
    expect(staged.statusCode).toBe(400)
    const logSource = h.db.select().from(trafficSources).where(eq(trafficSources.sourceType, TrafficSourceTypes['generic-log'])).get()!
    expect(logSource.status).toBe(TrafficSourceStatuses.paused)
    const error = staged.json().error as { code: string, message: string, details: Record<string, unknown> }
    expect(error).toMatchObject({
      code: 'VALIDATION_ERROR',
      details: {
        reason: 'traffic-log-source-staged', sourceId: logSource.id, recordingSourceId: cloudRunId,
        remediation: `canonry traffic activate test-project --source ${logSource.id}`,
      },
    })
    expect(error.message).toContain(`"${cloudRunId}" (cloud-run) records the project's traffic, though its last sync failed`)
    expect(stored(h.db).ledger).toEqual([])

    // The pulled source keeps its authority: its next sync runs and recovers.
    expect((await sync()).statusCode).toBe(200)
    expect(cloudRun()).toMatchObject({ status: TrafficSourceStatuses.connected, lastError: null })
  })

  it('leaves the hours another source counted to that source, so analytics count each request once', async () => {
    const h = await harness()
    const connected = await h.app.inject({
      method: 'POST', url: `${PROJECT_URL}/traffic/connect/cloud-run`, payload: { gcpProjectId: 'gcp-logs', keyJson: SA_KEY },
    })
    const cloudRunId = (connected.json() as { id: string }).id
    const { projectId } = h.db.select().from(trafficSources).where(eq(trafficSources.id, cloudRunId)).get()!
    // Cloud Run served the site until 04:00 and counted those hours' requests,
    // the same requests the origin's access log holds: 12 of its 24 AI lines.
    const pulledThrough = fixture.at(4, 0, 0)
    const cloudRunEvents = readAccessLogText(fixture.text, { format: 'combined', host: ACCESS_LOG_SITE_HOST }).events
      .filter(event => Date.parse(event.observedAt) < pulledThrough && !isSelfTraffic(event) && hasAiTrafficEvidence(event))
      .map((event, index) => ({ ...event, sourceType: TrafficSourceTypes['cloud-run'], eventId: `cloud-run-entry-${index}` }))
    expect(cloudRunEvents).toHaveLength(12)
    writeTrafficEventBatch({
      db: h.db, projectId, sourceId: cloudRunId, events: cloudRunEvents, receivedAt: iso(pulledThrough), receiptTtlMs: DAY_MS,
      sampleLimit: 50, journeyKeySecret: SECRET, validateSource: () => {}, sourceUpdate: { lastSyncedAt: iso(pulledThrough) },
    })

    // The operator moves to log imports and imports the whole day.
    const logSourceId = ((await h.importLog({ text: fixture.text })).json() as { error: { details: { sourceId: string } } }).error.details.sourceId
    expect((await h.app.inject({ method: 'POST', url: `${PROJECT_URL}/traffic/sources/${logSourceId}/activate`, payload: {} })).statusCode).toBe(200)
    const first = await h.imported({ text: fixture.text })
    expect(first).toMatchObject({
      linesImported: 12, linesCoveredByOtherSource: 12, linesDuplicate: 0,
      crawlerHits: 2, aiUserFetchHits: 0, aiUserFetchLikelyFakeHits: 2, aiReferralHits: 7, unrecognizedAgentHits: 1,
    })
    expect(first.selfTrafficExcluded + first.linesWithoutAiEvidence + first.linesImported + first.linesDuplicate + first.linesCoveredByOtherSource).toBe(first.linesParsed)
    // Only the log's own hours are in its ledger: 04:00 onward, and 00:00, where Cloud Run stored nothing.
    expect(stored(h.db).ledger.map(row => row.tsHour)).toEqual([hour(0), hour(4), hour(5), hour(6), hour(7), hour(8), hour(9), hour(10), hour(11), hour(12), hour(13)])

    // Cloud Run's hours plus the log's equal the whole log on its own.
    const activity = (await h.app.inject({ method: 'GET', url: `${PROJECT_URL}/traffic/analytics?period=30d` })).json().activity
    expect(activity.verifiedCrawlerHits.current).toBe(9)
    expect(activity.unverifiedCrawlerHits.current).toBe(1)
    expect(activity.aiUserFetchHits.current).toBe(4)
    expect(activity.referralArrivals.current).toBe(4)

    // Again: the log's lines are duplicates, and Cloud Run's hours still are not the log's.
    expect(await h.imported({ text: fixture.text })).toMatchObject({ linesImported: 0, linesDuplicate: 12, linesCoveredByOtherSource: 12 })
  })

  it('leaves a capped WordPress drain\'s pages past its watermark to WordPress, and imports them once none is pending', async () => {
    const h = await harness({ journeyKeySecret: SECRET, wordpressMaxPages: 1 })
    const crawl = (at: number, page: string) => combinedLine({ client: GPTBOT_IP, at, request: `GET ${page} HTTP/1.1`, status: 200, bytes: 18234, userAgent: GPTBOT_UA })
    const start = Math.floor((Date.now() - 50 * 60_000) / 60_000) * 60_000
    const log = [crawl(start + 10 * 60_000, '/x'), crawl(start + 20 * 60_000, '/y')].join('\n')
    const served = readAccessLogText(log, { format: 'combined', host: ACCESS_LOG_SITE_HOST }).events
      .map((event, index) => ({ ...event, sourceType: TrafficSourceTypes.wordpress, eventId: `wordpress:${index}` }))
    const wordpressId = await h.connectWordpress()
    h.db.update(trafficSources).set({ lastSyncedAt: iso(start) }).where(eq(trafficSources.id, wordpressId)).run()
    // The drain's first page holds both requests and stops at its one-page cap, so its watermark stays at the window's start.
    h.wordpress.page = () => ({ ...EMPTY_WORDPRESS_PAGE, events: served, rawEntryCount: served.length, nextCursor: 'RESUME_HERE', hasMore: true })
    expect((await h.sync(wordpressId)).statusCode).toBe(200)
    expect(h.source(wordpressId)).toMatchObject({ lastSyncedAt: iso(start), lastCursor: 'RESUME_HERE' })
    expect(crawlerHitsByPath(h.db)).toEqual([['/x', 1, wordpressId], ['/y', 1, wordpressId]])

    expect((await h.importLog({ text: log })).statusCode).toBe(400)
    await h.activate(h.logSource()!.id)
    expect(h.source(wordpressId).wordpressPendingUntil).not.toBeNull()
    expect(await h.imported({ text: log })).toMatchObject({ linesImported: 0, linesCoveredByOtherSource: 2 })
    expect(crawlerHitsByPath(h.db)).toEqual([['/x', 1, wordpressId], ['/y', 1, wordpressId]])

    // Control: a window reserved with no page committed past the watermark yet (a pull that failed before its
    // first page) counted only up to the watermark, so the log's later lines are the log's.
    h.db.update(trafficSources).set({ lastCursor: null }).where(eq(trafficSources.id, wordpressId)).run()
    expect(await h.imported({ text: log })).toMatchObject({ linesImported: 2, linesCoveredByOtherSource: 0 })
  })

  it('leaves the hours an archived source counted to it, as analytics still count its rows', async () => {
    const h = await harness()
    const archivedId = await h.connectCloudRun('gcp-old')
    const { projectId } = h.source(archivedId)
    const pulledThrough = fixture.at(4, 0, 0)
    // The same 12 AI requests of the day's first hours the access log holds.
    const counted = asCloudRun(fixtureRequests.filter(event => Date.parse(event.observedAt) < pulledThrough && !isSelfTraffic(event) && hasAiTrafficEvidence(event)), 'cloud-run-old')
    writeTrafficEventBatch({
      db: h.db, projectId, sourceId: archivedId, events: counted, receivedAt: iso(pulledThrough), receiptTtlMs: DAY_MS,
      sampleLimit: 50, journeyKeySecret: SECRET, validateSource: () => {}, sourceUpdate: { lastSyncedAt: iso(pulledThrough) },
    })
    // A new log target archives the old Cloud Run source; the new one is paused, so the log records.
    const currentId = await h.connectCloudRun('gcp-new')
    h.db.update(trafficSources).set({ status: TrafficSourceStatuses.paused }).where(eq(trafficSources.id, currentId)).run()
    expect(h.source(archivedId).status).toBe(TrafficSourceStatuses.archived)
    expect(await h.imported({ text: fixture.text })).toMatchObject({ linesImported: 12, linesCoveredByOtherSource: 12 })
  })

  it('refuses to sync, backfill or reset a log source, which a pulled source allows', async () => {
    const h = await harness()
    const connected = await h.app.inject({
      method: 'POST', url: `${PROJECT_URL}/traffic/connect/cloud-run`, payload: { gcpProjectId: 'gcp-logs', keyJson: SA_KEY },
    })
    const cloudRunId = (connected.json() as { id: string }).id
    const call = (id: string, action: 'sync' | 'backfill' | 'reset') => h.app.inject({
      method: 'POST', url: `${PROJECT_URL}/traffic/sources/${id}/${action}`,
      payload: action === 'backfill' ? { days: 1 } : action === 'reset' ? { advanceToNow: true } : {},
    })

    // Control: the same calls on the pulled source.
    expect((await call(cloudRunId, 'sync')).statusCode).toBe(200)
    expect((await call(cloudRunId, 'reset')).statusCode).toBe(200)
    const backfill = await call(cloudRunId, 'backfill')
    expect(backfill.statusCode).toBe(200)
    const runId = (backfill.json() as { runId: string }).runId
    await vi.waitFor(() => {
      const status = h.db.select({ status: runs.status }).from(runs).where(eq(runs.id, runId)).get()?.status
      expect([RunStatuses.completed, RunStatuses.partial, RunStatuses.failed]).toContain(status)
    })

    // A refused import leaves the log source staged, for the operator to activate.
    expect((await h.importLog({ text: fixture.text })).statusCode).toBe(400)
    const logSource = h.logSource()!
    for (const action of ['sync', 'backfill', 'reset'] as const) {
      const refused = await call(logSource.id, action)
      expect(refused.statusCode, action).toBe(400)
      expect(refused.json().error, action).toMatchObject({
        code: 'VALIDATION_ERROR',
        details: {
          reason: 'traffic-log-source-not-pulled', sourceType: 'generic-log',
          remediation: 'Import the access log with `canonry traffic import test-project --file <path>`; lines already imported are skipped.',
        },
      })
    }
  })
})

describe('readers of a log source', () => {
  it('grades a log source in /status by its newest request, not by sync runs it never has', async () => {
    const h = await harness()
    const status = async () => (await h.app.inject({ method: 'GET', url: '/api/v1/status?project=test-project' })).json().projects[0] as {
      state: string, integrations: Array<Record<string, unknown>>
    }
    const { sourceId } = await h.imported({ text: fixture.text })
    // The newest request is ten days old: past the seven days recent data allows.
    const ageDays = Math.floor((Date.now() - fixture.at(13, 0, 0)) / DAY_MS)
    expect((await status()).integrations).toEqual([{
      integration: 'traffic', label: 'Access log import', runKind: 'traffic-sync', sourceId, state: 'stale',
      lastSuccessAt: null, latestRunAt: null, latestRunId: null, latestStatus: null, latestTrigger: null,
      consecutiveFailures: 0, latestError: null,
      dataThrough: iso(fixture.at(13, 0, 0)).slice(0, 10), dataAgeDays: ageDays, doctorChecks: ['traffic.source.recent-data'],
    }])
    expect((await status()).state).toBe('stale')

    // A log with a request from an hour ago makes it current.
    const recent = Math.floor((Date.now() - 3_600_000) / 1000) * 1000
    await h.imported({ text: combinedLine({ client: GPTBOT_IP, at: recent, request: 'GET /pricing HTTP/1.1', status: 200, bytes: 18234, userAgent: GPTBOT_UA }) })
    expect((await status()).integrations).toMatchObject([{ sourceId, state: 'ok', dataThrough: iso(recent).slice(0, 10), dataAgeDays: 0 }])
    expect((await status()).state).toBe('ok')

    // Control: a pulled source with no sync run still reads as never synced, graded by its runs.
    const cloudRunId = await h.connectCloudRun()
    expect((await status()).integrations.find(row => row.sourceId === cloudRunId))
      .toMatchObject({ state: 'never-synced', doctorChecks: ['traffic.source.sync-lag', 'traffic.source.recent-data', 'traffic.source.sync-schedule'] })
  })

  it('tells an agent to import a newer log when the project\'s only source is a log import', async () => {
    const h = await harness()
    await h.imported({ text: fixture.text })
    const serverTraffic = async () => ((await h.app.inject({ method: 'GET', url: `${PROJECT_URL}/answerability?signals=server-traffic` })).json() as {
      signals: Array<{ signal: string, state: string, nextStep: string }>
    }).signals.find(signal => signal.signal === 'server-traffic')!
    expect(await serverTraffic()).toMatchObject({
      state: 'stale',
      nextStep: 'Import a newer access log (`canonry traffic import test-project --file <path>`, or canonry_traffic_import, needs approval).',
    })
    // Control: with a pulled source beside it, the next step is a sync.
    await h.connectCloudRun()
    expect(await serverTraffic()).toMatchObject({ state: 'stale', nextStep: expect.stringContaining('canonry_traffic_sync') })
  })
})
