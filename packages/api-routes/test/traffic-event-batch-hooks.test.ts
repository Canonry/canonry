import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  agentScannerClients,
  aiReferralEventsHourly,
  aiReferralVisitors,
  aiUserFetchEventsHourly,
  aiUserFetchLikelyFakeHourly,
  crawlerEventsHourly,
  createClient,
  projects,
  trafficEventReceipts,
  trafficSources,
  unrecognizedAgentEventsHourly,
} from '@canonry/canonry-db'
import { TrafficEventConfidences, TrafficEvidenceKinds, TrafficSourceStatuses, TrafficSourceTypes, type NormalizedTrafficRequest } from '@canonry/canonry-contracts'
import gptbotRanges from '../../integration-traffic/src/ip-ranges/gptbot.json' with { type: 'json' }
import { firstPublishedIp } from '../../integration-traffic/test/fixtures/vendored-ranges.js'
import { writeTrafficEventBatch, type WriteTrafficEventBatchOptions } from '../src/traffic-event-ingest.js'

const NOW = '2026-10-28T14:00:00.000Z'
const DAY_MS = 86_400_000
const SECRET = 'traffic-batch-hooks-secret-used-only-in-tests'
const GPTBOT_UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)'
const CLAUDE_USER_UA = 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; Claude-User/1.0; +claude-user@anthropic.com)'
const SAFARI_UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.6.1 Mobile/15E148 Safari/604.1'
const ACME_BOT_UA = 'AcmeBot/2.1 (+https://acme.example/bot)'
const GPTBOT_IP = firstPublishedIp(gptbotRanges, 4)
// RFC 5737 documentation space: no publisher can list it.
const SCANNER_IP = '203.0.113.9'
const VISITOR_IP = '198.51.100.23'
const BOT_IP = '192.0.2.44'
const LANDING = 'https://www.example.com/products/linen-shirt?utm_source=chatgpt.com'

const at = (base: string, seconds: number) => new Date(Date.parse(base) + seconds * 1000).toISOString()

function event(id: string, observedAt: string, overrides: Partial<NormalizedTrafficRequest> = {}): NormalizedTrafficRequest {
  return {
    sourceType: TrafficSourceTypes.cloudflare, evidenceKind: TrafficEvidenceKinds['raw-request'], confidence: TrafficEventConfidences.observed,
    eventId: id, observedAt, method: 'GET', requestUrl: null, host: 'www.example.com', path: '/',
    queryString: null, status: 200, userAgent: SAFARI_UA, remoteIp: VISITOR_IP, referer: null,
    latencyMs: null, requestSizeBytes: null, responseSizeBytes: null, providerResource: { type: 'cloudflare_worker', labels: {} }, providerLabels: {}, ...overrides,
  }
}

/**
 * The hour before `base`: a verified crawl, a scanner's probe and the agent
 * request it sends a minute later, an AI visit and its next page, and a bot
 * no rule names.
 */
function hourOfTraffic(base: string) {
  return {
    crawl: event('crawl', at(base, -3000), { userAgent: GPTBOT_UA, remoteIp: GPTBOT_IP, path: '/pricing' }),
    probe: event('probe', at(base, -2400), { userAgent: CLAUDE_USER_UA, remoteIp: SCANNER_IP, path: '/firebase-credentials.json', status: 302 }),
    probeFollow: event('probe-follow', at(base, -2340), { userAgent: CLAUDE_USER_UA, remoteIp: SCANNER_IP, path: '/pricing' }),
    landing: event('landing', at(base, -600), { path: '/products/linen-shirt', queryString: 'utm_source=chatgpt.com' }),
    nextPage: event('next-page', at(base, -300), { path: '/collections/sale', referer: LANDING }),
    acme: event('acme', at(base, -60), { userAgent: ACME_BOT_UA, remoteIp: BOT_IP, path: '/blog/launch' }),
  }
}

describe('writeTrafficEventBatch', () => {
  let db: ReturnType<typeof createClient>
  const write = (events: NormalizedTrafficRequest[], options: Partial<WriteTrafficEventBatchOptions> = {}) => writeTrafficEventBatch({
    db, projectId: 'project', sourceId: 'source', events, receivedAt: NOW,
    receiptTtlMs: 600_000, sampleLimit: 100, sourceUpdate: { lastSyncedAt: NOW },
    journeyKeySecret: SECRET, validateSource: () => {}, ...options,
  })
  const source = () => db.select().from(trafficSources).where(eq(trafficSources.id, 'source')).get()!
  const rollups = () => ({
    crawler: db.select({ tsHour: crawlerEventsHourly.tsHour, botId: crawlerEventsHourly.botId, verificationStatus: crawlerEventsHourly.verificationStatus, pathNormalized: crawlerEventsHourly.pathNormalized, hits: crawlerEventsHourly.hits })
      .from(crawlerEventsHourly).all(),
    userFetch: db.select({ botId: aiUserFetchEventsHourly.botId, hits: aiUserFetchEventsHourly.hits }).from(aiUserFetchEventsHourly).all(),
    likelyFake: db.select({ botId: aiUserFetchLikelyFakeHourly.botId, reason: aiUserFetchLikelyFakeHourly.reason, hits: aiUserFetchLikelyFakeHourly.hits })
      .from(aiUserFetchLikelyFakeHourly).orderBy(aiUserFetchLikelyFakeHourly.reason).all(),
    referral: db.select({ evidenceType: aiReferralEventsHourly.evidenceType, landingPathNormalized: aiReferralEventsHourly.landingPathNormalized, sessionsOrHits: aiReferralEventsHourly.sessionsOrHits })
      .from(aiReferralEventsHourly).orderBy(aiReferralEventsHourly.evidenceType).all(),
    unrecognized: db.select({ agentName: unrecognizedAgentEventsHourly.agentName, hits: unrecognizedAgentEventsHourly.hits }).from(unrecognizedAgentEventsHourly).all(),
  })
  const visitorState = () => ({
    scannerWindows: db.select({ firstProbeAt: agentScannerClients.firstProbeAt, lastProbeAt: agentScannerClients.lastProbeAt, updatedAt: agentScannerClients.updatedAt }).from(agentScannerClients).all(),
    referralVisitors: db.select({ lastArrivalAt: aiReferralVisitors.lastArrivalAt, updatedAt: aiReferralVisitors.updatedAt }).from(aiReferralVisitors).all(),
  })

  beforeEach(() => {
    db = createTestDatabase()
    db.insert(projects).values({ id: 'project', name: 'example', displayName: 'Example', canonicalDomain: 'https://www.example.com', country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW }).run()
    db.insert(trafficSources).values({ id: 'source', projectId: 'project', sourceType: TrafficSourceTypes.cloudflare, displayName: 'source', status: TrafficSourceStatuses.connected, createdAt: NOW, updatedAt: NOW }).run()
  })
  afterEach(() => db.$client.close())

  it('writes a live source\'s batch as it always has: receipts, rollups, visitor state and progress', () => {
    const batch = Object.values(hourOfTraffic(NOW))
    expect(write(batch)).toMatchObject({
      acceptedEvents: 6, duplicateEvents: 0, crawlerHits: 1, aiUserFetchHits: 0, aiUserFetchLikelyFakeHits: 2,
      aiReferralHits: 2, aiReferralBucketRows: 1, unknownHits: 1,
    })
    // One receipt per event, kept for the receipt horizon after receipt.
    expect(db.select({ eventId: trafficEventReceipts.eventId, receivedAt: trafficEventReceipts.receivedAt, expiresAt: trafficEventReceipts.expiresAt })
      .from(trafficEventReceipts).orderBy(trafficEventReceipts.eventId).all())
      .toEqual(['acme', 'crawl', 'landing', 'next-page', 'probe', 'probe-follow'].map(eventId => ({ eventId, receivedAt: NOW, expiresAt: '2026-10-28T14:10:00.000Z' })))
    expect(rollups()).toEqual({
      crawler: [{ tsHour: '2026-10-28T13:00:00.000Z', botId: 'openai-gptbot', verificationStatus: 'verified', pathNormalized: '/pricing', hits: 1 }],
      userFetch: [],
      likelyFake: [{ botId: 'claude-user', reason: 'scanner-burst', hits: 1 }, { botId: 'claude-user', reason: 'scanner-path', hits: 1 }],
      // The next page is a step of the visit, not a second arrival.
      referral: [{ evidenceType: 'utm', landingPathNormalized: '/products/linen-shirt', sessionsOrHits: 1 }],
      unrecognized: [{ agentName: 'acmebot', hits: 1 }],
    })
    // Visitor state is stamped with the receipt time.
    expect(visitorState()).toEqual({
      scannerWindows: [{ firstProbeAt: '2026-10-28T13:20:00.000Z', lastProbeAt: '2026-10-28T13:20:00.000Z', updatedAt: NOW }],
      referralVisitors: [{ lastArrivalAt: '2026-10-28T13:50:00.000Z', updatedAt: NOW }],
    })
    expect(source().lastSyncedAt).toBe(NOW)

    // A redelivery is all duplicates and changes nothing.
    const before = { rollups: rollups(), visitorState: visitorState() }
    expect(write(batch)).toMatchObject({ acceptedEvents: 0, duplicateEvents: 6, crawlerHits: 0, aiReferralHits: 0 })
    expect({ rollups: rollups(), visitorState: visitorState() }).toEqual(before)
  })

  it('lets the caller claim the events in its own ledger, inside the transaction, instead of receipts', () => {
    const batch = Object.values(hourOfTraffic(NOW))
    const result = write(batch, {
      claimEvents: (tx, events) => {
        tx.update(trafficSources).set({ displayName: 'claimed' }).where(eq(trafficSources.id, 'source')).run()
        return events.filter(candidate => candidate.eventId !== 'crawl' && candidate.eventId !== 'acme')
      },
    })
    expect(result).toMatchObject({ acceptedEvents: 4, duplicateEvents: 2, crawlerHits: 0, aiUserFetchLikelyFakeHits: 2, aiReferralHits: 2, unknownHits: 0 })
    expect(db.select().from(trafficEventReceipts).all()).toEqual([])
    expect(rollups()).toMatchObject({ crawler: [], unrecognized: [], referral: [{ evidenceType: 'utm', landingPathNormalized: '/products/linen-shirt', sessionsOrHits: 1 }] })
    expect(source().displayName).toBe('claimed')
  })

  it('counts only input events the claim returns, each event id once, in input order', () => {
    const traffic = hourOfTraffic(NOW)
    const stranger = event('stranger', at(NOW, -120), { userAgent: GPTBOT_UA, remoteIp: GPTBOT_IP, path: '/careers' })
    const repeated = { ...traffic.crawl, path: '/different-page' }
    const result = write([traffic.crawl, traffic.landing, repeated], {
      claimEvents: () => [traffic.landing, traffic.crawl, repeated, traffic.crawl, stranger],
    })
    expect(result).toMatchObject({ acceptedEvents: 2, duplicateEvents: 1, crawlerHits: 1, aiReferralHits: 1 })
    expect(rollups().crawler).toEqual([{ tsHour: '2026-10-28T13:00:00.000Z', botId: 'openai-gptbot', verificationStatus: 'verified', pathNormalized: '/pricing', hits: 1 }])
  })

  it('keeps visitor state no later than the receipt time, whatever time the caller gives', () => {
    // A time ahead of the receipt would prune this batch's own scanner window.
    write(Object.values(hourOfTraffic(NOW)), { visitorStateAt: at(NOW, 30 * 86_400) })
    expect(visitorState()).toEqual({
      scannerWindows: [{ firstProbeAt: '2026-10-28T13:20:00.000Z', lastProbeAt: '2026-10-28T13:20:00.000Z', updatedAt: NOW }],
      referralVisitors: [{ lastArrivalAt: '2026-10-28T13:50:00.000Z', updatedAt: NOW }],
    })
  })

  it('passes a sourceUpdate function the source row, and rolls back the claim and rollups when it throws', () => {
    const batch = Object.values(hourOfTraffic(NOW))
    db.update(trafficSources).set({ lastSyncedAt: at(NOW, -3600) }).where(eq(trafficSources.id, 'source')).run()
    const seen: Array<string | null | undefined> = []
    write(batch, {
      // Progress that depends on the stored value: a minute past it.
      sourceUpdate: (row) => {
        seen.push(row?.lastSyncedAt)
        return { lastSyncedAt: at(row!.lastSyncedAt!, 60), updatedAt: NOW }
      },
    })
    expect(seen).toEqual([at(NOW, -3600)])
    expect(source().lastSyncedAt).toBe(at(NOW, -3540))

    // A second source's batch whose progress cannot be written leaves nothing behind.
    db.insert(trafficSources).values({ id: 'other', projectId: 'project', sourceType: TrafficSourceTypes.cloudflare, displayName: 'other', status: TrafficSourceStatuses.connected, createdAt: NOW, updatedAt: NOW }).run()
    const stored = rollups()
    expect(() => writeTrafficEventBatch({
      db, projectId: 'project', sourceId: 'other', events: Object.values(hourOfTraffic(at(NOW, 7200))), receivedAt: NOW,
      receiptTtlMs: 600_000, sampleLimit: 100, journeyKeySecret: SECRET, validateSource: () => {},
      claimEvents: (tx, events) => {
        tx.update(trafficSources).set({ displayName: 'claimed' }).where(eq(trafficSources.id, 'other')).run()
        return [...events]
      },
      sourceUpdate: () => { throw new Error('progress write failed') },
    })).toThrow('progress write failed')
    expect(db.select().from(trafficSources).where(eq(trafficSources.id, 'other')).get()!.displayName).toBe('other')
    expect(rollups()).toEqual(stored)
  })

  describe('visitor state of an old batch', () => {
    // Traffic from 50 days ago, written now in two batches: the probe and the
    // landing in the first, the agent request and the next page in the second.
    const old = hourOfTraffic(new Date(Date.parse(NOW) - 50 * DAY_MS).toISOString())
    const first = [old.crawl, old.probe, old.landing]
    const second = [old.probeFollow, old.nextPage, old.acme]
    const newest = (events: NormalizedTrafficRequest[]) => events.map(candidate => candidate.observedAt).sort().at(-1)!

    it('keeps it relative to the time the caller gives, so the second batch sees the first', () => {
      write(first, { visitorStateAt: newest(first) })
      expect(visitorState()).toEqual({
        scannerWindows: [{ firstProbeAt: old.probe.observedAt, lastProbeAt: old.probe.observedAt, updatedAt: newest(first) }],
        referralVisitors: [{ lastArrivalAt: old.landing.observedAt, updatedAt: newest(first) }],
      })
      // The agent request belongs to the scan; the next page to the visit.
      expect(write(second, { visitorStateAt: newest(second) })).toMatchObject({ aiUserFetchHits: 0, aiUserFetchLikelyFakeHits: 1, aiReferralHits: 1, aiReferralBucketRows: 0 })
      expect(rollups().referral).toEqual([{ evidenceType: 'utm', landingPathNormalized: '/products/linen-shirt', sessionsOrHits: 1 }])
    })

    it('drops it at the receipt time by default, as live sources need', () => {
      write(first)
      expect(visitorState()).toEqual({ scannerWindows: [], referralVisitors: [] })
      expect(write(second)).toMatchObject({ aiUserFetchHits: 1, aiUserFetchLikelyFakeHits: 0, aiReferralHits: 1, aiReferralBucketRows: 1 })
      expect(rollups().referral).toEqual([
        { evidenceType: 'referer-utm', landingPathNormalized: '/products/linen-shirt', sessionsOrHits: 1 },
        { evidenceType: 'utm', landingPathNormalized: '/products/linen-shirt', sessionsOrHits: 1 },
      ])
    })
  })
})
