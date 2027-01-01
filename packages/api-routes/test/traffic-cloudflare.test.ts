import { describe, it, beforeEach, afterEach, expect, onTestFinished } from 'vitest'
import { createHmac } from 'node:crypto'
import Fastify from 'fastify'
import { eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  agentJourneyEvents,
  trafficSources,
  crawlerEventsHourly,
  crawlerVerificationManifestsHourly,
  trafficVerificationManifests,
  aiUserFetchEventsHourly,
  aiReferralEventsHourly,
  rawEventSamples,
  auditLog,
  trafficEventReceipts,
  journeyEvents,
  journeyVisitors,
} from '@canonry/canonry-db'
import { agentJourneyDetailResponseSchema, cloudflareWorkerIngestResponseSchema, TrafficSourceStatuses, TrafficSourceTypes, trafficSamplesResponseSchema } from '@canonry/canonry-contracts'
import { canonicalizeCloudflareJson } from '@canonry/canonry-integration-cloudflare-worker'
import { apiRoutes } from '../src/index.js'
import { CURRENT_CLOUDFLARE_WORKER_VERSION } from '../src/cloudflare-worker-version.js'
import type {
  CloudflareTrafficCredentialRecord,
  CloudflareTrafficCredentialStore,
  TrafficIngestedEvent,
} from '../src/traffic.js'
import type { OutcomeTelemetryEvent } from '../src/outcome-telemetry.js'
import { connectionOutcomes } from './outcome-capture.js'
import gptbotRanges from '../../integration-traffic/src/ip-ranges/gptbot.json' with { type: 'json' }
import { firstPublishedIp } from '../../integration-traffic/test/fixtures/vendored-ranges.js'

const INGEST_URL = 'https://canonry.test/api/v1/projects/{name}/traffic/cloudflare/ingest'

async function buildHarness(opts: {
  ingestUrl?: string
  ingestRateLimitMax?: number
  ingestIpRateLimitMax?: number
  sampleLimit?: number
  canonicalDomain?: string
  journeyKeySecret?: string
} = {}) {
  const db = createTestDatabase()

  const cloudflareCredentials = new Map<string, CloudflareTrafficCredentialRecord>()
  const cloudflareTrafficCredentialStore: CloudflareTrafficCredentialStore = {
    getConnection: (projectName) => cloudflareCredentials.get(projectName),
    getConnectionBySourceId: (sourceId) => {
      for (const record of cloudflareCredentials.values()) {
        if (record.sourceId === sourceId) return record
      }
      return undefined
    },
    upsertConnection: (record) => {
      cloudflareCredentials.set(record.projectName, record)
      return record
    },
    deleteConnection: (projectName) => cloudflareCredentials.delete(projectName),
  }

  const ingested: TrafficIngestedEvent[] = []
  const outcomes: OutcomeTelemetryEvent[] = []
  const app = Fastify()
  app.register(apiRoutes, {
    db,
    skipAuth: true,
    onTrafficIngested: event => { ingested.push(event) },
    onOutcome: event => { outcomes.push(event) },
    cloudflareTrafficCredentialStore,
    cloudflareTrafficIngestUrl: opts.ingestUrl ?? INGEST_URL,
    cloudflareIngestRateLimitMax: opts.ingestRateLimitMax,
    cloudflareIngestIpRateLimitMax: opts.ingestIpRateLimitMax,
    defaultTrafficSampleLimit: opts.sampleLimit,
    journeyKeySecret: opts.journeyKeySecret,
  })
  await app.ready()

  // Seed a project.
  await app.inject({
    method: 'PUT',
    url: '/api/v1/projects/test-project',
    payload: {
      displayName: 'Test Project',
      canonicalDomain: opts.canonicalDomain ?? 'example.com',
      country: 'US',
      language: 'en',
    },
  })

  return {
    app,
    db,
    cloudflareCredentials,
    ingested,
    connections: () => connectionOutcomes(outcomes),
    close: async () => {
      await app.close()
      db.$client.close()
    },
  }
}

function sign(timestamp: number, body: string, secret: string): string {
  return createHmac('sha256', secret).update(`${timestamp}.${body}`).digest('hex')
}

function signPayload(timestamp: number, payload: unknown, secret: string): string {
  return sign(timestamp, canonicalizeCloudflareJson(payload), secret)
}

// A real GPTBot address from the vendored snapshot, so the weekly range refresh cannot invalidate it.
const GPTBOT_IP = firstPublishedIp(gptbotRanges, 4)
// A hosted browser agent and a link fetcher, by their operators' published user agents.
const GOOGLE_AGENT_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko; compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent) Chrome/W.X.Y.Z Safari/537.36'
const CLAUDE_USER_UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +claude-user@anthropic.com)'
const GROK_SIGNER = { agent: 'https://cursorusercontent.com', keyId: 'Vuxu4khgzIe0b30Nd6hq2envAuVBFMTDqorSNIUb_Oo' }

function buildIngestEvent(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    eventId: `ray-${Math.random().toString(36).slice(2)}`,
    observedAt: new Date(Date.now() - 60_000).toISOString(),
    method: 'GET',
    host: 'example.com',
    path: '/blog/foo',
    queryString: null,
    status: 200,
    userAgent: 'GPTBot/1.2',
    remoteIp: GPTBOT_IP,
    referer: null,
    cf: { verifiedBot: true, botScore: 30, country: 'US', asn: 8075, asOrganization: 'Microsoft Corporation' },
    ...overrides,
  }
}

describe('POST /traffic/connect/cloudflare', () => {
  async function connectionHarness(options?: Parameters<typeof buildHarness>[0]) {
    const harness = await buildHarness(options)
    onTestFinished(harness.close)
    return harness
  }

  it('creates a source row and persists per-source secrets in the credential store', async () => {
    const h = await connectionHarness()
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/connect/cloudflare',
      payload: { displayName: 'Cloudflare · example.com' },
    })
    expect(res.statusCode).toBe(200)

    const body = JSON.parse(res.payload) as Record<string, unknown>
    expect(body.sourceId).toMatch(/.+/)
    expect(body.deliveryMode).toBe('direct-push')
    expect(typeof body.workerScript).toBe('string')
    expect((body.workerScript as string)).toContain('export default')
    expect(body.wranglerToml).toContain('workers_dev = false')
    expect(body.wranglerToml).toContain('example.com/*')
    expect(body.workerVersion).toBe(CURRENT_CLOUDFLARE_WORKER_VERSION)
    expect(typeof body.instructions).toBe('string')
    expect(body.instructions).toMatch(/inspect existing Cloudflare Worker routes/i)
    expect(body.instructions).toContain('Request limit failure mode to Fail open')
    expect(body.instructions).toContain('Wrangler cannot set this toggle')
    expect(body.wranglerToml).not.toContain('[[routes]]')

    const rows = h.db.select().from(trafficSources).all()
    expect(rows).toHaveLength(1)
    expect(rows[0]!.sourceType).toBe(TrafficSourceTypes.cloudflare)
    expect(rows[0]!.status).toBe('connected')
    expect(rows[0]!.ingestTokenHash).toMatch(/^[0-9a-f]{64}$/)
    expect(rows[0]!.lastSyncedAt).not.toBeNull()

    const credential = h.cloudflareCredentials.get('test-project')!
    expect(credential).toBeDefined()
    expect(credential.sourceId).toBe(body.sourceId)
    expect(credential.deliveryMode).toBe('direct-push')
    expect(credential.bearerToken).toMatch(/.+/)
    expect(credential.hmacSecret).toMatch(/.+/)
    for (const artifact of [body.workerScript, body.wranglerToml]) {
      expect(artifact).not.toContain(credential.bearerToken)
      expect(artifact).not.toContain(credential.hmacSecret)
    }
    expect(body.wranglerToml).toContain(body.sourceId)
  })

  it('generates a page-view Worker on request and keeps the setting across reconnects', async () => {
    const h = await connectionHarness()
    const connect = (payload: Record<string, unknown>) => h.app.inject({ method: 'POST', url: '/api/v1/projects/test-project/traffic/connect/cloudflare', payload })
    const sourceConfig = () => h.db.select().from(trafficSources).get()!.configJson as Record<string, unknown>

    const plain = JSON.parse((await connect({})).payload) as Record<string, unknown>
    expect(plain).toMatchObject({ forwardPageViews: false, workerVersion: CURRENT_CLOUDFLARE_WORKER_VERSION })
    expect(plain.workerScript).not.toContain('isPageView')
    expect(sourceConfig()).toMatchObject({ forwardPageViews: false, workerVersion: CURRENT_CLOUDFLARE_WORKER_VERSION })

    const on = JSON.parse((await connect({ forwardPageViews: true })).payload) as Record<string, unknown>
    const pageViewVersion = `${CURRENT_CLOUDFLARE_WORKER_VERSION}+page-views`
    expect(on).toMatchObject({ sourceId: plain.sourceId, forwardPageViews: true, workerVersion: pageViewVersion })
    expect(on.workerScript).toContain('function isPageView')
    expect(on.wranglerToml).toContain(`CANONRY_WORKER_VERSION = "${pageViewVersion}"`)
    expect(on.instructions).toContain('also forwards page views')
    expect(sourceConfig()).toMatchObject({ forwardPageViews: true, workerVersion: pageViewVersion })
    expect(h.cloudflareCredentials.get('test-project')?.workerVersion).toBe(pageViewVersion)

    // Omitted keeps the current setting; an explicit false turns it off.
    expect(JSON.parse((await connect({})).payload)).toMatchObject({ forwardPageViews: true, workerVersion: pageViewVersion })
    expect(JSON.parse((await connect({ forwardPageViews: false })).payload)).toMatchObject({ forwardPageViews: false, workerVersion: CURRENT_CLOUDFLARE_WORKER_VERSION })
    expect(sourceConfig()).toMatchObject({ forwardPageViews: false })
    expect(h.db.select().from(trafficSources).all()).toHaveLength(1)
  })


  it('preserves the Worker identity and metadata when a legacy source reconnects', async () => {
    const h = await connectionHarness()
    const first = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/connect/cloudflare',
      payload: { displayName: 'CF production', zoneId: 'zone_1', accountId: 'account_1' },
    })
    expect(first.statusCode).toBe(200)
    const firstBody = JSON.parse(first.payload) as { sourceId: string; wranglerToml: string }
    expect(firstBody.wranglerToml).toContain('#   example.com/*')
    expect(firstBody.wranglerToml).toContain('# Target zone id: "zone_1"')
    expect(firstBody.wranglerToml).toContain('account_id = "account_1"')
    const firstCred = { ...h.cloudflareCredentials.get('test-project')! }
    const firstSource = h.db
      .select()
      .from(trafficSources)
      .where(eq(trafficSources.id, firstBody.sourceId))
      .get()!
    expect(firstSource.configJson).toMatchObject({
      schemaVersion: 1,
      deliveryMode: 'direct-push',
      workerVersion: expect.any(String),
      expectedBotListVersion: expect.any(String),
      zoneId: 'zone_1',
      accountId: 'account_1',
    })
    const { deliveryMode: _legacyMissingDeliveryMode, ...legacyConfig } = firstSource.configJson
    h.db
      .update(trafficSources)
      .set({ configJson: legacyConfig })
      .where(eq(trafficSources.id, firstBody.sourceId))
      .run()

    const second = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/connect/cloudflare',
      payload: {},
    })
    expect(second.statusCode).toBe(200)
    const secondBody = JSON.parse(second.payload) as { sourceId: string }
    expect(secondBody.sourceId).toBe(firstBody.sourceId)

    const secondCred = h.cloudflareCredentials.get('test-project')!
    expect(secondCred.bearerToken).toBe(firstCred.bearerToken)
    expect(secondCred.hmacSecret).toBe(firstCred.hmacSecret)
    expect(secondCred.zoneId).toBe('zone_1')
    expect(secondCred.accountId).toBe('account_1')

    const rows = h.db.select().from(trafficSources).all()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ displayName: 'CF production' })
    expect(rows[0]!.configJson).toMatchObject({
      deliveryMode: 'direct-push',
      zoneId: 'zone_1',
      accountId: 'account_1',
    })
    expect(h.connections()).toEqual([
      { integration: 'traffic_cloudflare', action: 'connect', status: 'succeeded', durationBucket: 'under_1s' },
      { integration: 'traffic_cloudflare', action: 'reauth', status: 'succeeded', durationBucket: 'under_1s' },
    ])
  })

  it('refuses to reconnect credentials from another delivery mode', async () => {
    const h = await connectionHarness()
    const first = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/connect/cloudflare',
      payload: {},
    })
    expect(first.statusCode).toBe(200)
    const audits = h.db.select().from(auditLog).all()
    const connect = audits.find((a) => a.action === 'traffic.cloudflare.connected')
    expect(connect).toMatchObject({ entityType: 'traffic_source', entityId: first.json().sourceId })
    const credential = h.cloudflareCredentials.get('test-project')!
    h.cloudflareCredentials.set('test-project', {
      ...credential,
      deliveryMode: 'queue-pull',
    } as unknown as CloudflareTrafficCredentialRecord)

    const reconnect = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/connect/cloudflare',
      payload: {},
    })

    expect(reconnect.statusCode).toBe(400)
    expect(reconnect.payload).toMatch(/delivery mode/i)
  })

  it('rejects a loopback HTTP ingest URL that Cloudflare edge cannot reach', async () => {
    const h = await connectionHarness({
      ingestUrl: 'http://localhost:4100/api/v1/projects/{name}/traffic/cloudflare/ingest',
    })

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/connect/cloudflare',
      payload: {},
    })

    expect(res.statusCode).toBe(400)
    expect(res.payload).toMatch(/public Cloudflare edge/i)
    expect(h.db.select().from(trafficSources).all()).toHaveLength(0)
  })

  it('rejects an ingest URL on the exact Worker route hostname before mutation', async () => {
    const h = await connectionHarness({
      ingestUrl: 'https://EXAMPLE.com./api/v1/projects/{name}/traffic/cloudflare/ingest',
    })

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/connect/cloudflare',
      payload: {},
    })

    expect(res.statusCode).toBe(400)
    expect(res.payload).toMatch(/recursive ingestion/i)
    expect(h.db.select().from(trafficSources).all()).toHaveLength(0)
    expect(h.cloudflareCredentials.size).toBe(0)
  })

  it.each([
    ['userinfo', 'https://user@canonry.test/api/v1/projects/{name}/traffic/cloudflare/ingest'],
    ['a query', 'https://canonry.test/api/v1/projects/{name}/traffic/cloudflare/ingest?token=bad'],
    ['a fragment', 'https://canonry.test/api/v1/projects/{name}/traffic/cloudflare/ingest#secret'],
  ])('rejects ingest URLs with %s before mutation', async (_label, ingestUrl) => {
    const h = await connectionHarness({ ingestUrl })

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/connect/cloudflare',
      payload: {},
    })

    expect(res.statusCode).toBe(400)
    expect(res.payload).toMatch(/credential-free public HTTPS URL/i)
    expect(h.db.select().from(trafficSources).all()).toHaveLength(0)
    expect(h.cloudflareCredentials.size).toBe(0)
  })

  it('normalizes a root URL into one exact route hostname and preserves www', async () => {
    const h = await connectionHarness({ canonicalDomain: 'https://WWW.Example.com./' })

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/connect/cloudflare',
      payload: { zoneId: 'zone_www' },
    })

    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.payload)).toMatchObject({
      wranglerToml: expect.stringContaining('www.example.com/*'),
    })
  })

  it('rejects a canonical domain with a non-root path before mutation', async () => {
    const h = await connectionHarness({ canonicalDomain: 'https://example.com/site' })

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/connect/cloudflare',
      payload: {},
    })

    expect(res.statusCode).toBe(400)
    expect(res.payload).toMatch(/bare hostname or root HTTP/i)
    expect(h.db.select().from(trafficSources).all()).toHaveLength(0)
    expect(h.cloudflareCredentials.size).toBe(0)
  })

  it('rejects a canonical domain with a non-default port before mutation', async () => {
    const h = await connectionHarness({ canonicalDomain: 'https://example.com:8443/' })

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/connect/cloudflare',
      payload: {},
    })

    expect(res.statusCode).toBe(400)
    expect(res.payload).toMatch(/non-default port/i)
    expect(h.db.select().from(trafficSources).all()).toHaveLength(0)
    expect(h.cloudflareCredentials.size).toBe(0)
  })

  it('rejects an IP address because Cloudflare routes require a zone hostname', async () => {
    const h = await connectionHarness({ canonicalDomain: '203.0.113.10' })

    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/connect/cloudflare',
      payload: {},
    })

    expect(res.statusCode).toBe(400)
    expect(res.payload).toMatch(/public hostname/i)
    expect(h.db.select().from(trafficSources).all()).toHaveLength(0)
    expect(h.cloudflareCredentials.size).toBe(0)
  })

  it('returns 404 for an unknown project', async () => {
    const h = await connectionHarness()
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/unknown/traffic/connect/cloudflare',
      payload: {},
    })
    expect(res.statusCode).toBe(404)
  })
})

describe('POST /traffic/cloudflare/ingest', () => {
  let h: Awaited<ReturnType<typeof buildHarness>>
  let sourceId: string
  let bearer: string
  let secret: string
  let projectId: string
  beforeEach(async () => {
    h = await buildHarness({ journeyKeySecret: 'journey-test-secret-at-least-32-characters' })
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/connect/cloudflare',
      payload: {},
    })
    const body = JSON.parse(res.payload) as { sourceId: string }
    sourceId = body.sourceId
    const cred = h.cloudflareCredentials.get('test-project')!
    bearer = cred.bearerToken
    secret = cred.hmacSecret
    projectId = storedSource().projectId
  })
  afterEach(async () => { await h.close() })

  function storedSource() {
    return h.db.select().from(trafficSources).where(eq(trafficSources.id, sourceId)).get()!
  }

  function ingest(opts: {
    body: Record<string, unknown>
    bearer?: string
    timestamp?: number
    signatureOverride?: string
    sourceIdHeader?: string
    rawBody?: string
    url?: string
    remoteAddress?: string
  }) {
    const bodyStr = opts.rawBody ?? JSON.stringify(opts.body)
    const timestamp = opts.timestamp ?? Math.floor(Date.now() / 1000)
    const signature = opts.signatureOverride ?? signPayload(timestamp, opts.body, secret)
    return h.app.inject({
      method: 'POST',
      url: opts.url ?? '/api/v1/projects/test-project/traffic/cloudflare/ingest',
      payload: bodyStr,
      remoteAddress: opts.remoteAddress,
      headers: {
        'content-type': 'application/json',
        'Authorization': `Bearer ${opts.bearer ?? bearer}`,
        'X-Canonry-Timestamp': String(timestamp),
        'X-Canonry-Signature': signature,
        'X-Canonry-Source-Id': opts.sourceIdHeader ?? sourceId,
        'X-Canonry-Worker-Version': '1.0.0',
      },
    })
  }

  it('accepts a well-signed event and writes a crawler bucket', async () => {
    // Connecting sets lastSyncedAt too, so only the first batch may end "never synced".
    const statusRow = async () => (await h.app.inject({ url: '/api/v1/status?project=test-project' })).json().projects[0].integrations
      .find((row: { sourceId: string | null }) => row.sourceId === sourceId)
    const readTraffic = async (path: string) => (await h.app.inject({ url: `/api/v1/projects/test-project/traffic/${path}` })).json()
    expect(storedSource().lastSyncedAt).not.toBeNull()
    expect(await statusRow()).toMatchObject({ state: 'never-synced', dataThrough: null })
    expect((await readTraffic('status')).sources).toMatchObject([{ id: sourceId, status: 'connected', lastSyncedAt: null }])
    expect((await readTraffic('agent-journeys')).coverage.sources[0].limitations).toContain('No completed sync has been recorded for this source.')
    const res = await ingest({
      body: {
        schemaVersion: 1,
        workerVersion: CURRENT_CLOUDFLARE_WORKER_VERSION,
        events: [buildIngestEvent()],
      },
    })
    expect(res.statusCode).toBe(200)
    const body = JSON.parse(res.payload) as Record<string, unknown>
    expect(body.acceptedEvents).toBe(1)
    expect(body.droppedEvents).toBe(0)
    expect(body.workerVersionAck).toBe(CURRENT_CLOUDFLARE_WORKER_VERSION)

    const crawlerRows = h.db.select().from(crawlerEventsHourly).all()
    expect(crawlerRows).toHaveLength(1)
    expect(crawlerRows[0]!.hits).toBe(1)
    expect(crawlerRows[0]!.botId).toMatch(/.+/)
    expect(crawlerRows[0]!.sourceId).toBe(sourceId)
    expect(crawlerRows[0]!.projectId).toBe(projectId)
    const source = storedSource()
    expect(source.lastWorkerVersion).toBe(CURRENT_CLOUDFLARE_WORKER_VERSION)
    // The Worker reported a request without a Web Bot Auth signature.
    expect(source.webBotAuthFirstReportedAt).toBe(source.lastSyncedAt)
    expect(source.webBotAuthCoverageStartedAt).toBe(source.lastSyncedAt)
    expect(await statusRow()).toMatchObject({
      state: 'ok', dataThrough: source.lastSyncedAt!.slice(0, 10), dataAgeDays: 0,
      doctorChecks: ['traffic.source.recent-data', 'traffic.source.worker-version'],
    })
    expect((await readTraffic('status')).sources).toMatchObject([{ id: sourceId, lastSyncedAt: source.lastSyncedAt }])
    expect((await readTraffic('agent-journeys')).coverage.sources[0].limitations).toContain(`Last recorded sync: ${source.lastSyncedAt}.`)
    const manifests = h.db.select().from(crawlerVerificationManifestsHourly).all()
    expect(manifests).toHaveLength(1)
    expect(h.db.select().from(trafficVerificationManifests).get()!.manifestJson).toEqual(expect.objectContaining({
      id: manifests[0]!.manifestId,
      source: expect.any(String),
      version: expect.any(String),
    }))
    expect(manifests[0]!.hits).toBe(1)
    expect(h.db.select().from(rawEventSamples).all()).toMatchObject([{
      sourceId, projectId, pathNormalized: '/blog/foo', userAgent: 'GPTBot/1.2',
    }])

    const downgrade = await ingest({
      body: { schemaVersion: 1, workerVersion: '1.1.0', events: [buildIngestEvent()] },
    })
    expect(downgrade.json()).toMatchObject({ acceptedEvents: 1 })
    expect(storedSource()).toMatchObject({ webBotAuthFirstReportedAt: source.lastSyncedAt, webBotAuthCoverageStartedAt: null })
    const upgrade = await ingest({
      body: { schemaVersion: 1, workerVersion: '1.4.2', events: [buildIngestEvent()] },
    })
    expect(upgrade.statusCode).toBe(200)
    expect(storedSource()).toMatchObject({
      lastWorkerVersion: '1.4.2', webBotAuthFirstReportedAt: source.lastSyncedAt,
      webBotAuthCoverageStartedAt: storedSource().lastSyncedAt,
    })
  })

  it('records an AI visitor journey once, even when the Worker retries the batch', async () => {
    const browser = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1'
    const at = (minutes: number) => new Date(Date.now() - (10 - minutes) * 60_000).toISOString()
    const events = [
      buildIngestEvent({ eventId: 'ray-ai', userAgent: browser, remoteIp: '198.51.100.7', path: '/', referer: 'https://chatgpt.com/', observedAt: at(0), cf: { verifiedBot: false, botScore: 90, country: 'US', asn: 64500, asOrganization: 'Example ISP' } }),
      buildIngestEvent({ eventId: 'ray-next', userAgent: browser, remoteIp: '198.51.100.7', path: '/rooms', referer: 'https://example.com/', observedAt: at(1), cf: { verifiedBot: false, botScore: 90, country: 'US', asn: 64500, asOrganization: 'Example ISP' } }),
    ]
    const body = { schemaVersion: 1, workerVersion: CURRENT_CLOUDFLARE_WORKER_VERSION, events }
    for (let i = 0; i < 2; i += 1) { const res = await ingest({ body }); expect(res.statusCode, `${i} ${res.payload}`).toBe(200) }
    expect(h.db.select().from(journeyVisitors).all()).toMatchObject([{ projectId, keyBasis: 'ip-ua', firstAiEngine: 'ChatGPT' }])
    expect(h.db.select().from(journeyEvents).all().map(e => e.sourceEventId).sort()).toEqual(['cloudflare-worker:ray-ai', 'cloudflare-worker:ray-next'])
  })

  it('writes NO sidecar for a classifier with no published manifest, so the hit reads as unattributed', async () => {
    // 16 of the 26 crawler rules have no bundled ranges. A sentinel row here
    // would count toward `attributedHits`, driving verificationUnattributedHits
    // to 0 for the majority of traffic — the exact opposite of what the field
    // means. The hit must still land in the rollup.
    const res = await ingest({
      body: {
        schemaVersion: 1,
        workerVersion: '1.0.0',
        events: [buildIngestEvent({ userAgent: 'Bytespider/1.0', remoteIp: '192.0.2.1' })],
      },
    })
    expect(res.statusCode).toBe(200)

    expect(h.db.select().from(crawlerVerificationManifestsHourly).all()).toHaveLength(0)
    const crawlerRows = h.db.select().from(crawlerEventsHourly).all()
    expect(crawlerRows).toHaveLength(1)
    expect(crawlerRows[0]!.botId).toBe('bytespider')
    expect(crawlerRows[0]!.hits).toBe(1)
  })

  it('writes NO sidecar when the source carried no IP, even for a bot that HAS a manifest', async () => {
    // The Vercel case: request logs expose no client IP, so nothing is compared
    // against Anthropic's manifest. Recording provenance would report
    // "Anthropic's manifest checked this and rejected it" for traffic that was
    // never checked at all.
    const res = await ingest({
      body: {
        schemaVersion: 1,
        workerVersion: '1.0.0',
        events: [buildIngestEvent({ userAgent: 'ClaudeBot/1.0', remoteIp: null })],
      },
    })
    expect(res.statusCode).toBe(200)

    expect(h.db.select().from(crawlerVerificationManifestsHourly).all()).toHaveLength(0)
    const crawlerRows = h.db.select().from(crawlerEventsHourly).all()
    expect(crawlerRows).toHaveLength(1)
    expect(crawlerRows[0]!.verificationStatus).toBe('claimed_unverified')
    expect(crawlerRows[0]!.hits).toBe(1)
  })

  it('accepts an exact event hostname after case and trailing-dot normalization', async () => {
    const res = await ingest({
      body: {
        schemaVersion: 1,
        workerVersion: '1.0.0',
        events: [buildIngestEvent({ host: 'EXAMPLE.COM.' })],
      },
    })
    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.payload)).toMatchObject({ acceptedEvents: 1 })
  })

  it('rejects a signed wrong-host batch before receipts or rollups are written', async () => {
    const res = await ingest({
      body: {
        schemaVersion: 1,
        workerVersion: CURRENT_CLOUDFLARE_WORKER_VERSION,
        events: [
          buildIngestEvent({ eventId: 'right-host' }),
          buildIngestEvent({ eventId: 'wrong-host', host: 'www.example.com' }),
        ],
      },
    })

    expect(res.statusCode).toBe(400)
    expect(res.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', message: expect.stringMatching(/does not belong to project domain/i) } })
    expect(storedSource().webBotAuthFirstReportedAt).toBeNull()
    expect(h.db.select().from(trafficEventReceipts).all()).toHaveLength(0)
    expect(h.db.select().from(crawlerEventsHourly).all()).toHaveLength(0)
    expect(h.db.select().from(rawEventSamples).all()).toHaveLength(0)
  })

  it('verifies the canonical payload independent of JSON key order and whitespace', async () => {
    const body = {
      schemaVersion: 1,
      workerVersion: '1.0.0',
      events: [buildIngestEvent({ eventId: 'ray-canonical' })],
    }
    const rawBody = JSON.stringify({
      events: body.events,
      workerVersion: body.workerVersion,
      schemaVersion: body.schemaVersion,
    }, null, 2)

    const res = await ingest({ body, rawBody })

    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.payload)).toMatchObject({ acceptedEvents: 1, droppedEvents: 0 })
  })

  it('rejects a missing Authorization header with 401', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/cloudflare/ingest',
      payload: JSON.stringify({ schemaVersion: 1, workerVersion: '1.0.0', events: [buildIngestEvent()] }),
      headers: {
        'content-type': 'application/json',
        'X-Canonry-Timestamp': String(Math.floor(Date.now() / 1000)),
        'X-Canonry-Signature': 'a'.repeat(64),
        'X-Canonry-Source-Id': sourceId,
      },
    })
    expect(res.statusCode).toBe(401)
  })

  it('authenticates before project resolution so unknown paths return the generic 401', async () => {
    const res = await ingest({
      body: { schemaVersion: 1, workerVersion: '1.0.0', events: [buildIngestEvent()] },
      bearer: 'wrong-token',
      url: '/api/v1/projects/unknown/traffic/cloudflare/ingest',
    })

    expect(res.statusCode).toBe(401)
    expect(JSON.parse(res.payload)).toMatchObject({
      error: { code: 'AUTH_REQUIRED', message: 'Authentication required' },
    })
  })

  it('rejects a wrong bearer token with 401', async () => {
    const res = await ingest({
      body: { schemaVersion: 1, workerVersion: '1.0.0', events: [buildIngestEvent()] },
      bearer: 'wrong-token',
    })
    expect(res.statusCode).toBe(401)
  })

  it('rejects when the DB ingest token hash no longer matches the presented bearer', async () => {
    h.db
      .update(trafficSources)
      .set({ ingestTokenHash: '0'.repeat(64) })
      .where(eq(trafficSources.id, sourceId))
      .run()

    const res = await ingest({
      body: { schemaVersion: 1, workerVersion: '1.0.0', events: [buildIngestEvent()] },
    })
    expect(res.statusCode).toBe(401)
    expect(h.db.select().from(crawlerEventsHourly).all()).toHaveLength(0)
  })

  it('rejects ingest for archived source rows', async () => {
    h.db
      .update(trafficSources)
      .set({ status: TrafficSourceStatuses.archived, archivedAt: new Date().toISOString() })
      .where(eq(trafficSources.id, sourceId))
      .run()

    const res = await ingest({
      body: { schemaVersion: 1, workerVersion: '1.0.0', events: [buildIngestEvent()] },
    })
    expect(res.statusCode).toBe(401)
    expect(h.db.select().from(crawlerEventsHourly).all()).toHaveLength(0)
  })

  it('rejects a source whose persisted delivery mode is not direct-push', async () => {
    const source = h.db.select().from(trafficSources).where(eq(trafficSources.id, sourceId)).get()!
    h.db
      .update(trafficSources)
      .set({ configJson: { ...source.configJson, deliveryMode: 'queue-pull' } })
      .where(eq(trafficSources.id, sourceId))
      .run()

    const res = await ingest({
      body: { schemaVersion: 1, workerVersion: '1.0.0', events: [buildIngestEvent()] },
    })

    expect(res.statusCode).toBe(401)
    expect(h.db.select().from(crawlerEventsHourly).all()).toHaveLength(0)
  })

  it('defaults a legacy source with no delivery mode to direct-push', async () => {
    const source = h.db.select().from(trafficSources).where(eq(trafficSources.id, sourceId)).get()!
    const { deliveryMode: _legacyMissingDeliveryMode, ...legacyConfig } = source.configJson
    h.db
      .update(trafficSources)
      .set({ configJson: legacyConfig })
      .where(eq(trafficSources.id, sourceId))
      .run()

    const res = await ingest({
      body: { schemaVersion: 1, workerVersion: '1.0.0', events: [buildIngestEvent()] },
    })

    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.payload)).toMatchObject({ acceptedEvents: 1, droppedEvents: 0 })
  })

  it('rejects a Web Bot Auth claim added after the Worker signed the batch', async () => {
    const original = { schemaVersion: 1, workerVersion: '1.4.2', events: [buildIngestEvent()] }
    const ts = Math.floor(Date.now() / 1000)
    const body = { ...original, events: [{ ...original.events[0], webBotAuth: GROK_SIGNER }] }
    const res = await ingest({ body, timestamp: ts, signatureOverride: signPayload(ts, original, secret) })
    expect(res.statusCode).toBe(401)
    expect(res.json()).toMatchObject({ error: { code: 'AUTH_REQUIRED' } })
    expect(storedSource().webBotAuthFirstReportedAt).toBeNull()
    expect((await ingest({ body, timestamp: ts })).json()).toMatchObject({ acceptedEvents: 1 })
    expect(storedSource().webBotAuthFirstReportedAt).toEqual(expect.any(String))
  })

  it('rejects an expired timestamp (older than the 5-minute window) with 401', async () => {
    const old = Math.floor(Date.now() / 1000) - 400
    const res = await ingest({
      body: { schemaVersion: 1, workerVersion: '1.0.0', events: [buildIngestEvent()] },
      timestamp: old,
    })
    expect(res.statusCode).toBe(401)
  })

  it('rejects an unknown source id with 401', async () => {
    const res = await ingest({
      body: { schemaVersion: 1, workerVersion: '1.0.0', events: [buildIngestEvent()] },
      sourceIdHeader: 'src_unknown',
    })
    expect(res.statusCode).toBe(401)
  })

  it('rejects an empty events array with 400 validation error', async () => {
    const res = await ingest({
      body: { schemaVersion: 1, workerVersion: '1.0.0', events: [] },
    })
    expect(res.statusCode).toBe(400)
  })

  it('rejects a non-1 schemaVersion with 400 validation error', async () => {
    const res = await ingest({
      body: { schemaVersion: 2, workerVersion: '1.0.0', events: [buildIngestEvent()] },
    })
    expect(res.statusCode).toBe(400)
  })

  it('rejects ingest payloads larger than 256 KiB', async () => {
    const body = {
      schemaVersion: 1,
      workerVersion: 'x'.repeat(270 * 1024),
      events: [buildIngestEvent()],
    }
    const res = await ingest({ body })

    expect(res.statusCode).toBe(413)
  })

  it('reports each authenticated push with its counts, a refused batch with its reason, and nothing for an unauthenticated one', async () => {
    const pushed = await ingest({
      body: {
        schemaVersion: 1,
        workerVersion: '1.0.0',
        events: [
          buildIngestEvent(),
          buildIngestEvent({ userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot' }),
          buildIngestEvent({ userAgent: 'Mozilla/5.0', referer: 'https://chatgpt.com/' }),
        ],
      },
    })
    expect(pushed.statusCode).toBe(200)
    const wrongHost = await ingest({ body: { schemaVersion: 1, workerVersion: '1.0.0', events: [buildIngestEvent({ host: 'other.example' })] } })
    expect(wrongHost.statusCode).toBe(400)
    const forged = await ingest({ body: { schemaVersion: 1, workerVersion: '1.0.0', events: [buildIngestEvent()] }, signatureOverride: 'f'.repeat(64) })
    expect(forged.statusCode).toBe(401)

    expect(h.ingested).toEqual([
      { sourceType: 'cloudflare', status: 'succeeded', events: 3, crawlerHits: 1, aiUserFetchHits: 1, aiReferralHits: 1, durationMs: expect.any(Number) },
      { sourceType: 'cloudflare', status: 'failed', events: 0, crawlerHits: 0, aiUserFetchHits: 0, aiReferralHits: 0, durationMs: expect.any(Number), reasonCode: 'VALIDATION' },
    ])
  })

  it('reports a browser agent\'s requests other than page loads on the push, and says on each sample what the request was', async () => {
    const at = (second: number) => new Date(Date.now() - 60_000 + second * 1_000).toISOString()
    const agent = { userAgent: GOOGLE_AGENT_UA, remoteIp: null, cf: null }
    const chrome = { userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/151.0.0.0 Safari/537.36', remoteIp: '192.0.2.3' }
    const grok = { ...chrome, webBotAuth: GROK_SIGNER }
    const events = [
      buildIngestEvent({ ...agent, eventId: 'page', observedAt: at(0), path: '/pricing' }),
      buildIngestEvent({ ...agent, eventId: 'script', observedAt: at(1), path: '/_next/static/chunks/main.js' }),
      buildIngestEvent({ ...agent, eventId: 'form-post', observedAt: at(2), method: 'POST', path: '/contact' }),
      buildIngestEvent({ ...agent, eventId: 'preflight', observedAt: at(3), method: 'OPTIONS', path: '/contact' }),
      buildIngestEvent({ ...agent, eventId: 'next-page', observedAt: at(4), path: '/contact' }),
      // A link fetcher's every request counts.
      buildIngestEvent({ eventId: 'link-fetch', observedAt: at(5), userAgent: CLAUDE_USER_UA, remoteIp: null, cf: null, path: '/pricing' }),
      // The same Chrome user agent and Cloudflare verifiedBot flag alone grant no identity.
      buildIngestEvent({ ...chrome, eventId: 'unsigned', observedAt: at(6), path: '/shop' }),
      buildIngestEvent({ ...grok, eventId: 'shop', observedAt: at(7), path: '/shop' }),
      buildIngestEvent({ ...grok, eventId: 'cart', observedAt: at(8), method: 'POST', path: '/cart' }),
      buildIngestEvent({ ...grok, eventId: 'stock', observedAt: at(9), path: '/api/stock', status: 403 }),
      buildIngestEvent({ ...grok, eventId: 'anonymous', observedAt: at(10), userAgent: null, method: 'POST', path: '/checkout' }),
    ]
    const res = await ingest({ body: { schemaVersion: 1, workerVersion: CURRENT_CLOUDFLARE_WORKER_VERSION, events } })

    expect(res.statusCode, res.payload).toBe(200)
    // Three browser page loads and one link fetch count. The remaining
    // agent requests appear only as non-page hits on the push response.
    expect(cloudflareWorkerIngestResponseSchema.parse(JSON.parse(res.payload))).toMatchObject({ acceptedEvents: 11, aiUserFetchBucketRows: 4, aiUserFetchBrowserNonPageHits: 6 })
    expect(h.db.select().from(aiUserFetchEventsHourly).all().reduce((sum, row) => sum + row.hits, 0)).toBe(4)
    expect(h.ingested).toEqual([
      { sourceType: 'cloudflare', status: 'succeeded', events: 11, crawlerHits: 0, aiUserFetchHits: 4, aiReferralHits: 0, durationMs: expect.any(Number) },
    ])

    const stored = h.db.select().from(agentJourneyEvents).where(eq(agentJourneyEvents.agentId, 'xai-grok-browser')).orderBy(agentJourneyEvents.ts).all()
    expect(stored.map(row => [row.path, row.correlationBasis])).toEqual([['/shop', 'ip-ua'], ['/cart', 'ip-ua'], ['/api/stock', 'ip-ua'], ['/checkout', 'unlinked']])
    const detail = await h.app.inject(`/api/v1/projects/test-project/traffic/agent-journeys/${stored[0]!.id}?trust=verified`)
    expect(detail.statusCode, detail.body).toBe(200)
    const timeline = agentJourneyDetailResponseSchema.parse(detail.json())
    expect(timeline).toMatchObject({ scope: { mode: 'simple' }, journey: { product: 'Grok Bot', requestCount: 3, errorCount: 1 } })
    expect(timeline.events.map(event => [event.method, event.path, event.status])).toEqual([['GET', '/shop', 200], ['POST', '/cart', 200], ['GET', '/api/stock', 403]])
    expect(timeline.events[0]).toMatchObject({
      verificationStatus: 'verified', trust: 'verified', trustReasons: ['web-bot-auth'],
      verificationManifest: { source: GROK_SIGNER.agent, version: GROK_SIGNER.keyId },
    })

    // Samples keep no method or query, so each browser-agent sample says what its request was.
    const samples = await h.app.inject({ method: 'GET', url: '/api/v1/projects/test-project/traffic/samples?kind=ai-user-fetch' })
    expect(samples.statusCode, samples.payload).toBe(200)
    expect(trafficSamplesResponseSchema.parse(JSON.parse(samples.payload)).samples.map(sample => [
      sample.pathNormalized, sample.classifier.aiUserFetch?.product, sample.classifier.aiUserFetch?.browser, sample.classifier.aiUserFetch?.requestKind,
    ])).toEqual([
      ['/checkout', 'Grok Bot', true, 'action'],
      ['/api/stock', 'Grok Bot', true, 'resource'],
      ['/cart', 'Grok Bot', true, 'action'],
      ['/shop', 'Grok Bot', true, 'page'],
      ['/pricing', 'Claude-User', false, undefined],
      ['/contact', 'Google-Agent', true, 'page'],
      ['/contact', 'Google-Agent', true, 'resource'],
      ['/contact', 'Google-Agent', true, 'action'],
      ['/_next/static/chunks/main.js', 'Google-Agent', true, 'resource'],
      ['/pricing', 'Google-Agent', true, 'page'],
    ])
  })

  it('partitions organic, paid and user-fetch arrivals without inflating crawler totals', async () => {
    const res = await ingest({
      body: {
        schemaVersion: 1,
        workerVersion: '1.0.0',
        events: [
          buildIngestEvent({ path: '/organic', userAgent: 'Mozilla/5.0', referer: 'https://chatgpt.com/' }),
          buildIngestEvent({
            path: '/paid', userAgent: 'Mozilla/5.0', referer: null,
            queryString: 'utm_source=chatgpt&utm_medium=cpc&utm_campaign=openai_ads',
          }),
          buildIngestEvent({
            path: '/fetch',
            userAgent: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; ChatGPT-User/1.0; +https://openai.com/bot',
          }),
        ],
      },
    })
    expect(res.statusCode, res.body).toBe(200)
    expect(res.json()).toMatchObject({ acceptedEvents: 3, droppedEvents: 0 })
    const referrals = h.db.select().from(aiReferralEventsHourly).orderBy(aiReferralEventsHourly.landingPathNormalized).all()
    expect(referrals).toMatchObject([
      { landingPathNormalized: '/organic', sessionsOrHits: 1, paidSessionsOrHits: 0, organicSessionsOrHits: 1 },
      { landingPathNormalized: '/paid', sessionsOrHits: 1, paidSessionsOrHits: 1, organicSessionsOrHits: 0 },
    ])
    expect(h.db.select().from(aiUserFetchEventsHourly).all()).toMatchObject([{ pathNormalized: '/fetch', hits: 1 }])
    expect(h.db.select().from(crawlerEventsHourly).all()).toEqual([])
  })

  it('caps raw samples source-wide per observed UTC hour across one-event pushes', async () => {
    await h.close()
    h = await buildHarness({ sampleLimit: 1 })
    const connect = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/connect/cloudflare',
      payload: {},
    })
    sourceId = (JSON.parse(connect.payload) as { sourceId: string }).sourceId
    const credential = h.cloudflareCredentials.get('test-project')!
    bearer = credential.bearerToken
    secret = credential.hmacSecret

    const firstHour = new Date(Date.now() - 2 * 60 * 60_000)
    firstHour.setUTCMinutes(0, 0, 0)
    const firstSampleAt = new Date(firstHour.getTime() + 60_000).toISOString()
    const secondSampleAt = new Date(firstHour.getTime() + 59 * 60_000 + 59_000).toISOString()
    const nextHourSampleAt = new Date(firstHour.getTime() + 60 * 60_000).toISOString()
    for (const [eventId, observedAt] of [
      ['sample-hour-a', firstSampleAt],
      ['sample-hour-b', secondSampleAt],
      ['sample-next-hour', nextHourSampleAt],
    ] as const) {
      const res = await ingest({
        body: {
          schemaVersion: 1,
          workerVersion: '1.0.0',
          events: [buildIngestEvent({ eventId, observedAt })],
        },
      })
      expect(res.statusCode).toBe(200)
      expect(JSON.parse(res.payload)).toMatchObject({ acceptedEvents: 1 })
    }

    expect(h.db.select().from(trafficEventReceipts).all()).toHaveLength(3)
    expect(h.db.select().from(crawlerEventsHourly).all().reduce((sum, row) => sum + row.hits, 0))
      .toBe(3)
    expect(h.db.select().from(rawEventSamples).all().map(row => row.ts).sort()).toEqual([
      firstSampleAt,
      nextHourSampleAt,
    ])
  })

  it('dedupes the 1,001st event after the legacy replay ring is cleared', async () => {
    const event = buildIngestEvent({ eventId: 'ray-replay' })
    const legacyReplayRing = Array.from({ length: 1_000 }, (_, index) => `pull-event-${index}`)
    h.db
      .update(trafficSources)
      .set({ lastEventIds: legacyReplayRing })
      .where(eq(trafficSources.id, sourceId))
      .run()
    const first = await ingest({
      body: { schemaVersion: 1, workerVersion: '1.1.9+page-views', events: [event] },
    })
    expect(first.statusCode).toBe(200)
    expect(JSON.parse(first.payload)).toMatchObject({ acceptedEvents: 1, droppedEvents: 0 })
    expect(storedSource()).toMatchObject({ lastEventIds: legacyReplayRing, webBotAuthFirstReportedAt: null })

    h.db
      .update(trafficSources)
      .set({ lastEventIds: [], lastSyncedAt: '2026-08-01T10:00:00.000Z' })
      .where(eq(trafficSources.id, sourceId))
      .run()

    // A newer Worker replaying an old Ray ID has no fresh event to report.
    const second = await ingest({
      body: { schemaVersion: 1, workerVersion: '1.2.0+page-views', events: [event] },
    })
    expect(second.statusCode).toBe(200)
    expect(JSON.parse(second.payload)).toMatchObject({ acceptedEvents: 0, droppedEvents: 1 })

    const [crawlerRow] = h.db.select().from(crawlerEventsHourly).all()
    expect(crawlerRow?.hits).toBe(1)
    expect(storedSource()).toMatchObject({
      lastEventIds: [], lastWorkerVersion: '1.1.9+page-views', lastSyncedAt: '2026-08-01T10:00:00.000Z',
      webBotAuthFirstReportedAt: null, webBotAuthCoverageStartedAt: null,
    })

    const receipts = h.db.select().from(trafficEventReceipts).all()
    expect(receipts).toHaveLength(1)
    expect(receipts[0]).toMatchObject({ sourceId, eventId: 'cloudflare-worker:ray-replay' })
    expect(Date.parse(receipts[0]!.expiresAt) - Date.parse(receipts[0]!.receivedAt))
      .toBe(10 * 60_000)
  })

  it('prunes expired durable receipts while claiming the next event', async () => {
    h.db.insert(trafficEventReceipts).values({
      sourceId,
      eventId: 'ray-expired',
      receivedAt: '2000-01-01T00:00:00.000Z',
      expiresAt: '2000-01-02T00:00:00.000Z',
    }).run()

    const res = await ingest({
      body: {
        schemaVersion: 1,
        workerVersion: '1.0.0',
        events: [buildIngestEvent({ eventId: 'ray-current' })],
      },
    })

    expect(res.statusCode).toBe(200)
    expect(h.db.select().from(trafficEventReceipts).all().map(row => row.eventId))
      .toEqual(['cloudflare-worker:ray-current'])
  })

  it('dedupes duplicate Cloudflare event ids inside one batch', async () => {
    const event = buildIngestEvent({ eventId: 'ray-batch-dup' })
    const res = await ingest({
      body: {
        schemaVersion: 1,
        workerVersion: '1.0.0',
        events: [event, { ...event }],
      },
    })
    expect(res.statusCode).toBe(200)
    expect(JSON.parse(res.payload)).toMatchObject({ acceptedEvents: 1, droppedEvents: 1 })

    const [crawlerRow] = h.db.select().from(crawlerEventsHourly).all()
    expect(crawlerRow?.hits).toBe(1)
  })

  it('claims concurrent identical ingests once', async () => {
    const event = buildIngestEvent({ eventId: 'ray-concurrent' })
    const responses = await Promise.all([
      ingest({ body: { schemaVersion: 1, workerVersion: '1.0.0', events: [event] } }),
      ingest({ body: { schemaVersion: 1, workerVersion: '1.0.0', events: [event] } }),
    ])

    expect(responses.map(response => response.statusCode)).toEqual([200, 200])
    const acknowledgements = responses.map(response => JSON.parse(response.payload) as {
      acceptedEvents: number
      droppedEvents: number
    })
    expect(acknowledgements.reduce((sum, ack) => sum + ack.acceptedEvents, 0)).toBe(1)
    expect(acknowledgements.reduce((sum, ack) => sum + ack.droppedEvents, 0)).toBe(1)
    expect(h.db.select().from(trafficEventReceipts).all()).toHaveLength(1)
    expect(h.db.select().from(crawlerEventsHourly).all()[0]?.hits).toBe(1)
  })

  it('rate-limits valid traffic per source without charging invalid paths to that bucket', async () => {
    await h.close()
    h = await buildHarness({ ingestRateLimitMax: 1 })
    const connect = await h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/connect/cloudflare',
      payload: {},
    })
    sourceId = (JSON.parse(connect.payload) as { sourceId: string }).sourceId
    const credential = h.cloudflareCredentials.get('test-project')!
    bearer = credential.bearerToken
    secret = credential.hmacSecret

    const invalid = await ingest({
      body: { schemaVersion: 1, workerVersion: '1.0.0', events: [buildIngestEvent()] },
      url: '/api/v1/projects/unknown/traffic/cloudflare/ingest',
    })
    expect(invalid.statusCode).toBe(401)

    const first = await ingest({
      body: { schemaVersion: 1, workerVersion: '1.0.0', events: [buildIngestEvent()] },
      remoteAddress: '203.0.113.10',
    })
    expect(first.statusCode).toBe(200)

    const second = await ingest({
      body: { schemaVersion: 1, workerVersion: '1.0.0', events: [buildIngestEvent()] },
      remoteAddress: '198.51.100.20',
    })
    expect(second.statusCode).toBe(429)
  })

  it('meters malformed JSON by caller IP before body parsing', async () => {
    await h.close()
    h = await buildHarness({ ingestIpRateLimitMax: 1 })

    const sendMalformed = () => h.app.inject({
      method: 'POST',
      url: '/api/v1/projects/test-project/traffic/cloudflare/ingest',
      payload: '{"schemaVersion":',
      headers: { 'content-type': 'application/json' },
    })
    const first = await sendMalformed()
    const second = await sendMalformed()

    expect(first.statusCode).toBe(400)
    expect(second.statusCode).toBe(429)
  })
})
