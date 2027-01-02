import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Fastify from 'fastify'
import { eq, sql } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, createClient, journeyEvents, journeyVisitorAliases, journeyVisitors, journeyVisits, projects, trafficSources } from '@canonry/canonry-db'
import { JOURNEY_MAX_REQUESTS_PER_VISITOR_DAY, JOURNEY_PAGE_VIEWS_PENDING_REASON, JOURNEY_PARTIAL_SOURCE_TYPES, type NormalizedTrafficRequest } from '@canonry/canonry-contracts'
import { CURRENT_CLOUDFLARE_WORKER_VERSION } from '../src/cloudflare-worker-version.js'
import { apiRoutes } from '../src/index.js'
import { hashApiKey } from '../src/auth.js'
import { enforceJourneyRetention, journeyVisitorKey, persistJourneyBatch, recordJourneyBatch } from '../src/journeys.js'

const SECRET = 'journey-test-secret-at-least-32-characters'
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36'
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1'
const NOW = '2026-10-24T12:00:00.000Z'
const created = '2026-10-01T00:00:00.000Z'

function event(id: string, at: string, overrides: Partial<NormalizedTrafficRequest> = {}): NormalizedTrafficRequest {
  return {
    sourceType: 'vercel',
    evidenceKind: 'raw-request',
    confidence: 'observed',
    eventId: id,
    observedAt: at,
    method: 'GET',
    requestUrl: `https://example.com${overrides.path ?? '/'}`,
    host: 'example.com',
    path: '/',
    queryString: null,
    status: 200,
    userAgent: MAC,
    remoteIp: null,
    referer: null,
    latencyMs: null,
    requestSizeBytes: null,
    responseSizeBytes: null,
    providerResource: null,
    providerLabels: {},
    ...overrides,
  }
}

const chatgpt = { referer: 'https://chatgpt.com/', queryString: 'utm_source=chatgpt.com' }
const perplexity = { referer: 'https://www.perplexity.ai/' }

describe('AI visitor journeys', () => {
  let db: ReturnType<typeof createClient>
  let app: ReturnType<typeof Fastify>
  const persist = (events: NormalizedTrafficRequest[], opts: { projectId?: string; sourceId?: string; secret?: string; now?: string } = {}) =>
    persistJourneyBatch(db, {
      projectId: opts.projectId ?? 'project',
      sourceId: opts.sourceId ?? 'source',
      events,
      secret: 'secret' in opts ? opts.secret : SECRET,
      now: opts.now ?? NOW,
    })

  beforeEach(async () => {
    db = createTestDatabase()
    for (const [id, name, sourceId] of [['project', 'example', 'source'], ['other', 'other', 'foreign']] as const) {
      db.insert(projects).values({ id, name, displayName: name, canonicalDomain: `${name}.com`, country: 'US', language: 'en', createdAt: created, updatedAt: created }).run()
      db.insert(trafficSources).values({ id: sourceId, projectId: id, sourceType: 'vercel', displayName: 'Logs', status: 'connected', createdAt: created, updatedAt: created }).run()
    }
    app = Fastify()
    await app.register(apiRoutes, { db, skipAuth: true })
    await app.ready()
  })
  afterEach(async () => { await app.close(); db.$client.close() })

  describe('visitor keys', () => {
    it('are keyed per project and say what they are based on', () => {
      const a = journeyVisitorKey(SECRET, 'project', '198.51.100.7', MAC)
      expect(a).toMatchObject({ keyBasis: 'ip-ua' })
      expect(a.visitorKey).toMatch(/^[0-9a-f]{32}$/)
      expect(journeyVisitorKey(SECRET, 'project', '198.51.100.7', MAC)).toEqual(a)
      expect(journeyVisitorKey(SECRET, 'other', '198.51.100.7', MAC).visitorKey).not.toBe(a.visitorKey)
      expect(journeyVisitorKey('another-secret-that-is-32-characters!', 'project', '198.51.100.7', MAC).visitorKey).not.toBe(a.visitorKey)
      expect(journeyVisitorKey(SECRET, 'project', null, MAC)).toMatchObject({ keyBasis: 'ua' })
    })
  })

  describe('persistJourneyBatch', () => {
    it('writes nothing without a secret', () => {
      expect(persist([event('a', '2026-10-20T10:00:00Z', chatgpt)], { secret: undefined })).toEqual({ visitsWritten: 0, eventsStored: 0 })
      expect(db.select().from(journeyVisitors).all()).toEqual([])
    })

    it('is idempotent across repeated and overlapping batches', () => {
      const batch = [
        event('a', '2026-10-20T10:00:00Z', chatgpt),
        event('b', '2026-10-20T10:01:00Z', { path: '/rooms', referer: 'https://example.com/' }),
      ]
      expect(persist(batch)).toEqual({ visitsWritten: 1, eventsStored: 2 })
      expect(persist(batch)).toEqual({ visitsWritten: 0, eventsStored: 0 })
      expect(persist([...batch, event('c', '2026-10-20T10:03:00Z', { path: '/book', referer: 'https://example.com/rooms' })])).toEqual({ visitsWritten: 1, eventsStored: 1 })
      expect(db.select().from(journeyEvents).all()).toHaveLength(3)
      expect(db.select().from(journeyVisits).all()).toMatchObject([{ entryClass: 'ai', entryName: 'ChatGPT', requestCount: 3, pageCount: 3, landingPath: '/?utm_source=chatgpt.com', endedAt: '2026-10-20T10:03:00.000Z' }])
      expect(db.select().from(journeyVisitors).all()).toMatchObject([{ keyBasis: 'ua', firstAiAt: '2026-10-20T10:00:00.000Z', lastSeenAt: '2026-10-20T10:03:00.000Z' }])
    })

    it('widens visitor bounds when a backfill finds an earlier AI visit', () => {
      persist([event('late', '2026-10-20T10:00:00Z', chatgpt)])
      persist([event('early', '2026-10-05T10:00:00Z', perplexity)])
      expect(db.select().from(journeyVisitors).get()).toMatchObject({ firstAiAt: '2026-10-05T10:00:00.000Z', firstAiEngine: 'Perplexity', lastAiAt: '2026-10-20T10:00:00.000Z', lastSeenAt: '2026-10-20T10:00:00.000Z' })
    })

    it('measures each request against the stored AI visit before it', () => {
      persist([event('ai-aug', '2026-08-01T12:00:00Z', chatgpt)])
      persist([event('ai-oct', '2026-10-20T12:00:00Z', perplexity)])
      const google = { referer: 'https://www.google.com/' }
      expect(persist([event('sep', '2026-09-15T12:00:00Z', google), event('aug', '2026-08-15T12:00:00Z', google)])).toEqual({ visitsWritten: 1, eventsStored: 1 })
      expect(db.select().from(journeyEvents).all().map(e => e.sourceEventId).sort()).toEqual(['ai-aug', 'ai-oct', 'aug'])
    })

    it('skips requests past retention and retention deletes old rows', () => {
      expect(persist([event('old', '2026-03-01T10:00:00Z', chatgpt)])).toEqual({ visitsWritten: 0, eventsStored: 0 })
      persist([event('a', '2026-04-01T10:00:00Z', chatgpt)], { now: '2026-04-02T00:00:00Z' })
      persist([event('b', '2026-10-20T10:00:00Z', { ...chatgpt, userAgent: IPHONE })])
      enforceJourneyRetention(db, NOW)
      expect(db.select().from(journeyEvents).all().map(e => e.sourceEventId)).toEqual(['b'])
      expect(db.select().from(journeyVisits).all()).toHaveLength(1)
      expect(db.select().from(journeyVisitors).all().map(v => v.userAgent)).toEqual([IPHONE])
    })

    it('handles a batch larger than the spread-argument limit', () => {
      const start = Date.parse('2026-10-20T00:00:00Z')
      const events = Array.from({ length: 140_000 }, (_, i) => event(`bulk-${i}`, new Date(start + i * 1000).toISOString(), { remoteIp: `10.0.${(i >> 8) & 255}.${i & 255}` }))
      events.push(event('bulk-ai', new Date(start).toISOString(), chatgpt))
      expect(persist(events)).toEqual({ visitsWritten: 1, eventsStored: 1 })
    }, 30_000)

    it('a failed journey write rolls back alone and the traffic write still commits', () => {
      db.run(sql`DROP TABLE journey_events`)
      const errors: unknown[] = []
      db.transaction(tx => {
        tx.update(trafficSources).set({ displayName: 'Committed' }).where(eq(trafficSources.id, 'source')).run()
        expect(recordJourneyBatch(tx, { projectId: 'project', sourceId: 'source', events: [event('a', '2026-10-20T10:00:00Z', chatgpt)], secret: SECRET, now: NOW }, {
          onError: error => errors.push(error),
          outerActive: () => db.$client.inTransaction,
        })).toEqual({ visitsWritten: 0, eventsStored: 0 })
      })
      expect(errors).toHaveLength(1)
      expect(db.select().from(trafficSources).where(eq(trafficSources.id, 'source')).get()?.displayName).toBe('Committed')
      expect(db.select().from(journeyVisitors).all()).toEqual([])
      expect(db.select().from(journeyVisits).all()).toEqual([])
    })

    it('rethrows when the failure already ended the outer transaction', () => {
      db.run(sql`DROP TABLE journey_events`)
      expect(() => db.transaction(tx => {
        recordJourneyBatch(tx, { projectId: 'project', sourceId: 'source', events: [event('a', '2026-10-20T10:00:00Z', chatgpt)], secret: SECRET, now: NOW }, {
          onError: () => undefined,
          outerActive: () => false,
        })
      })).toThrow()
    })

    it('rewrites a stored visit when a late request becomes its first', () => {
      persist([event('ai', '2026-10-20T09:00:00Z', chatgpt)])
      persist([event('pricing', '2026-10-20T10:05:00Z', { path: '/pricing', referer: 'https://example.com/' })])
      persist([event('root', '2026-10-20T10:00:00Z', { path: '/' })])
      persist([event('google', '2026-10-20T09:58:00Z', { path: '/g', referer: 'https://www.google.com/' })])
      const later = db.select().from(journeyVisits).all().filter(v => v.entryClass !== 'ai')
      expect(later).toMatchObject([{ entryClass: 'search', entryName: 'Google', landingPath: '/g', startedAt: '2026-10-20T09:58:00.000Z', endedAt: '2026-10-20T10:05:00.000Z', requestCount: 3 }])
    })

    it('treats a referer on the project domain as a step even with no event host', () => {
      persist([
        event('a', '2026-10-20T10:00:00Z', { ...chatgpt, host: null, requestUrl: '/' }),
        event('b', '2026-10-20T10:01:00Z', { path: '/pricing', host: null, requestUrl: '/pricing', referer: 'https://www.example.com/' }),
      ])
      expect(db.select().from(journeyVisits).all()).toMatchObject([{ entryClass: 'ai', requestCount: 2 }])
    })

    it('caps stored requests per visitor per day and counts the rest', () => {
      const start = Date.parse('2026-10-20T00:00:00Z')
      const events = [event('ai', new Date(start).toISOString(), chatgpt)]
      for (let i = 1; i <= JOURNEY_MAX_REQUESTS_PER_VISITOR_DAY + 4; i += 1) {
        events.push(event(`p${i}`, new Date(start + i * 60_000).toISOString(), { path: `/p${i}`, referer: 'https://example.com/' }))
      }
      persist(events.slice(0, 200))
      persist(events.slice(200))
      expect(db.select().from(journeyEvents).all()).toHaveLength(JOURNEY_MAX_REQUESTS_PER_VISITOR_DAY)
      expect(db.select().from(journeyVisitors).get()).toMatchObject({ cappedDays: ['2026-10-20'] })
      // Replaying every request changes nothing.
      persist(events)
      expect(db.select().from(journeyEvents).all()).toHaveLength(JOURNEY_MAX_REQUESTS_PER_VISITOR_DAY)
      expect(db.select().from(journeyVisitors).get()).toMatchObject({ cappedDays: ['2026-10-20'] })
      expect(db.select().from(journeyVisits).get()).toMatchObject({ requestCount: JOURNEY_MAX_REQUESTS_PER_VISITOR_DAY })
    })

    it('stores a batch whose utm_source names an object property', () => {
      expect(persist([
        event('a', '2026-10-20T10:00:00Z', chatgpt),
        event('b', '2026-10-20T11:00:00Z', { path: '/x', queryString: 'utm_source=constructor' }),
        event('c', '2026-10-20T12:00:00Z', { path: '/y', queryString: 'utm_source=__proto__' }),
      ])).toEqual({ visitsWritten: 3, eventsStored: 3 })
      expect(db.select().from(journeyVisits).all().map(v => [v.entryClass, v.entryName]).sort()).toEqual([['ai', 'ChatGPT'], ['referral', '__proto__'], ['referral', 'constructor']])
    })

    it('moves a stored visit\'s later requests to a late arrival inside it', () => {
      persist([
        event('ai', '2026-10-20T09:00:00Z', chatgpt),
        event('checkout', '2026-10-20T09:10:00Z', { path: '/checkout', referer: 'https://example.com/' }),
      ])
      persist([event('google', '2026-10-20T09:05:00Z', { path: '/g', referer: 'https://www.google.com/' })])
      const visits = db.select().from(journeyVisits).orderBy(journeyVisits.startedAt).all()
      expect(visits.map(v => [v.entryClass, v.startedAt, v.endedAt, v.requestCount])).toEqual([
        ['ai', '2026-10-20T09:00:00.000Z', '2026-10-20T09:00:00.000Z', 1],
        ['search', '2026-10-20T09:05:00.000Z', '2026-10-20T09:10:00.000Z', 2],
      ])
      const checkout = db.select().from(journeyEvents).where(eq(journeyEvents.sourceEventId, 'checkout')).get()
      expect(checkout?.visitId).toBe(visits[1]!.id)
    })

    it('a backfill keeps a return within 30 days of an AI touch inside an earlier visit', () => {
      // Sep 1: ChatGPT landing at 09:00 and a second ChatGPT click at 09:25 in the same visit.
      persist([event('ai1', '2026-09-01T09:00:00Z', chatgpt), event('ai2', '2026-09-01T09:25:00Z', chatgpt)])
      persist([event('ai3', '2026-10-20T09:00:00Z', chatgpt)])
      // Backfilled later: a Google return 30 days and 10 minutes after the first click.
      expect(persist([event('back', '2026-10-01T09:10:00Z', { path: '/back', referer: 'https://www.google.com/' })])).toEqual({ visitsWritten: 1, eventsStored: 1 })
      expect(db.select().from(journeyEvents).all().filter(e => e.aiTouch).map(e => e.sourceEventId).sort()).toEqual(['ai1', 'ai2', 'ai3'])
    })

    it('retention also removes visitors whose visits went with a deleted source', async () => {
      persist([event('a', '2026-10-20T10:00:00Z', chatgpt)])
      db.delete(trafficSources).where(eq(trafficSources.id, 'source')).run()
      expect(db.select().from(journeyVisits).all()).toEqual([])
      expect((await app.inject({ method: 'GET', url: '/api/v1/projects/example/journeys/summary' })).json()).toMatchObject({ aiVisitors: 0 })
      expect((await app.inject({ method: 'GET', url: '/api/v1/projects/example/journeys' })).json()).toMatchObject({ totalVisitors: 0 })
      enforceJourneyRetention(db, NOW)
      expect(db.select().from(journeyVisitors).all()).toEqual([])
    })
  })

  describe('a visitor seen from a new IP', () => {
    const IP_A = '203.0.113.10'
    const IP_B = '203.0.113.20'
    const keyOf = (ip: string) => journeyVisitorKey(SECRET, 'project', ip, IPHONE).visitorKey
    // Opened from the ChatGPT app: no referer, the tag is on the URL.
    const landing = { path: '/collections/best-deals', queryString: 'utm_source=chatgpt.com', userAgent: IPHONE }
    const visitorKeys = () => db.select({ visitorKey: journeyVisitors.visitorKey }).from(journeyVisitors).all().map(row => row.visitorKey).sort()

    it('joins a new IP that loads the same AI-tagged page with the same browser within seconds, and keeps its later requests there', () => {
      persist([event('a1', '2026-10-29T09:55:20.467Z', { ...landing, remoteIp: IP_A })])
      // iCloud Private Relay gave the same phone a new address for the next load.
      persist([event('b1', '2026-10-29T09:55:23.476Z', { ...landing, remoteIp: IP_B })])
      persist([event('b2', '2026-10-29T09:56:54.000Z', { path: '/products/tee', referer: 'https://example.com/collections/best-deals', userAgent: IPHONE, remoteIp: IP_B })])
      expect(visitorKeys()).toEqual([keyOf(IP_A)])
      expect(db.select({ requestCount: journeyVisits.requestCount, pageCount: journeyVisits.pageCount }).from(journeyVisits).all()).toEqual([{ requestCount: 3, pageCount: 3 }])
      expect(db.select().from(journeyVisitorAliases).all()).toEqual([expect.objectContaining({ aliasKey: keyOf(IP_B), visitorKey: keyOf(IP_A) })])
      // A return from the new address the next day is the same visitor's.
      persist([event('b3', '2026-10-30T08:00:00.000Z', { path: '/', userAgent: IPHONE, remoteIp: IP_B })])
      expect(visitorKeys()).toEqual([keyOf(IP_A)])
      expect(db.select().from(journeyVisits).all()).toHaveLength(2)
      // The link goes when its visitor does.
      enforceJourneyRetention(db, '2027-06-01T00:00:00.000Z')
      expect(db.select().from(journeyVisitorAliases).all()).toEqual([])
    })

    it('keeps visitors apart when the browser, the time or the page differ, or the new address has its own history', () => {
      persist([event('a1', '2026-10-29T09:55:20.000Z', { ...landing, remoteIp: IP_A })])
      persist([event('c1', '2026-10-29T09:55:22.000Z', { ...landing, userAgent: MAC, remoteIp: '203.0.113.30' })])
      // The same browser 8 seconds later is not the same load.
      persist([event('d1', '2026-10-29T09:55:28.000Z', { ...landing, remoteIp: '203.0.113.40' })])
      persist([event('e1', '2026-10-29T09:55:22.000Z', { ...landing, path: '/', remoteIp: '203.0.113.50' })])
      persist([event('f0', '2026-10-28T09:00:00.000Z', { ...landing, remoteIp: '203.0.113.60' })])
      persist([event('f1', '2026-10-29T09:55:21.000Z', { ...landing, remoteIp: '203.0.113.60' })])
      expect(visitorKeys()).toHaveLength(5)
      expect(db.select().from(journeyVisitorAliases).all()).toEqual([])
    })

    it('joins within one batch, and when a backfill brings the earlier load after the later one', () => {
      persist([
        event('a1', '2026-10-31T21:54:36.000Z', { ...landing, path: '/', remoteIp: IP_A }),
        event('b1', '2026-10-31T21:54:38.000Z', { ...landing, path: '/', remoteIp: IP_B }),
      ])
      expect(visitorKeys()).toEqual([keyOf(IP_A)])
      persist([event('y1', '2026-10-31T22:30:02.000Z', { ...landing, remoteIp: '203.0.113.71' })])
      persist([event('x1', '2026-10-31T22:30:00.000Z', { ...landing, remoteIp: '203.0.113.70' })])
      expect(visitorKeys()).toEqual([keyOf(IP_A), keyOf('203.0.113.71')].sort())
      expect(db.select().from(journeyVisitors).where(eq(journeyVisitors.visitorKey, keyOf('203.0.113.71'))).get()).toMatchObject({ firstAiAt: '2026-10-31T22:30:00.000Z' })
    })

    it('opens the visitor from a link to the joined address', async () => {
      persist([event('a1', '2026-10-29T09:55:20.000Z', { ...landing, remoteIp: IP_A }), event('b1', '2026-10-29T09:55:23.000Z', { ...landing, remoteIp: IP_B })])
      const res = await app.inject({ method: 'GET', url: `/api/v1/projects/example/journeys/${keyOf(IP_B)}` })
      expect(res.statusCode).toBe(200)
      expect(res.json().visitor).toMatchObject({ visitorKey: keyOf(IP_A) })
    })
  })

  describe('routes', () => {
    /** With `ips`, the source reports addresses, so visitors are matched by IP and browser. */
    function seed(ips?: { mac: string; iphone: string }) {
      // Mac: ChatGPT, came back from Google two days later.
      const mac = ips ? { remoteIp: ips.mac } : {}
      persist([
        event('m1', '2026-10-18T10:00:00Z', { ...chatgpt, ...mac }),
        event('m2', '2026-10-18T10:02:00Z', { path: '/rooms', referer: 'https://example.com/', ...mac }),
        event('m3', '2026-10-18T10:03:00Z', { path: '/api/availability', method: 'POST', referer: 'https://example.com/rooms', ...mac }),
        event('m4', '2026-10-20T09:00:00Z', { path: '/book', referer: 'https://www.google.com/', ...mac }),
      ])
      // iPhone: Perplexity, never came back.
      persist([event('i1', '2026-10-21T08:00:00Z', { ...perplexity, userAgent: IPHONE, ...(ips ? { remoteIp: ips.iphone } : {}) })])
      // Another project's visitor stays out.
      persist([event('o1', '2026-10-21T08:00:00Z', chatgpt)], { projectId: 'other', sourceId: 'foreign' })
    }

    it('summarizes AI visitors and how they came back', async () => {
      seed({ mac: '198.51.100.7', iphone: '198.51.100.8' })
      const res = await app.inject({ method: 'GET', url: `/api/v1/projects/example/journeys/summary?until=${NOW}` })
      expect(res.statusCode).toBe(200)
      expect(res.json()).toEqual({
        project: 'example',
        windowStart: '2026-09-24T12:00:00.000Z',
        windowEnd: NOW,
        lookbackDays: 30,
        aiVisitors: 2,
        aiVisits: 2,
        returningVisitors: 1,
        returnRate: 0.5,
        returnedVia: { ai: 0, search: 1, social: 0, paid: 0, referral: 0, direct: 0 },
        // 47 hours, to 0.0001 day.
        medianDaysToReturn: 1.9583,
        byEngine: [{ engine: 'ChatGPT', visitors: 1, returningVisitors: 1 }, { engine: 'Perplexity', visitors: 1, returningVisitors: 0 }],
        keyBasis: { ipUa: 2, ua: 0 },
        partialSources: [],
      })
    })

    it('leaves browser-only visitors out of visitor figures, and reads not measurable when there are only those', async () => {
      // No address: each key is a browser version, which can be many people.
      seed()
      const summary = async () => (await app.inject({ method: 'GET', url: `/api/v1/projects/example/journeys/summary?until=${NOW}` })).json()
      expect(await summary()).toMatchObject({
        aiVisitors: null, aiVisits: 2, returningVisitors: null, returnRate: null, returnedVia: null, medianDaysToReturn: null, byEngine: [], keyBasis: { ipUa: 0, ua: 2 },
      })
      persist([event('x1', '2026-10-22T08:00:00Z', { ...chatgpt, userAgent: IPHONE, remoteIp: '198.51.100.9' })])
      expect(await summary()).toMatchObject({
        aiVisitors: 1, aiVisits: 3, returningVisitors: 0, returnRate: 0, medianDaysToReturn: null,
        byEngine: [{ engine: 'ChatGPT', visitors: 1, returningVisitors: 0 }], keyBasis: { ipUa: 1, ua: 2 },
      })
      const list = async (keyBasis: string) => (await app.inject({ method: 'GET', url: `/api/v1/projects/example/journeys?until=${NOW}&keyBasis=${keyBasis}` })).json()
      expect(await list('ip-ua')).toMatchObject({ totalVisitors: 1, visitors: [{ keyBasis: 'ip-ua' }] })
      expect(await list('ua')).toMatchObject({ totalVisitors: 2, visitors: [{ keyBasis: 'ua' }, { keyBasis: 'ua' }] })
      expect((await app.inject({ method: 'GET', url: `/api/v1/projects/example/journeys?until=${NOW}&keyBasis=ip` })).statusCode).toBe(400)
    })

    it('names Cloudflare sources whose logs miss later visits', async () => {
      db.insert(trafficSources).values({ id: 'edge', projectId: 'project', sourceType: 'cloudflare', displayName: 'Edge', status: 'connected', createdAt: created, updatedAt: created }).run()
      db.insert(trafficSources).values({ id: 'old-edge', projectId: 'project', sourceType: 'cloudflare', displayName: 'Old', status: 'archived', createdAt: created, updatedAt: created }).run()
      const expected = [{ sourceId: 'edge', sourceType: 'cloudflare', reason: JOURNEY_PARTIAL_SOURCE_TYPES.cloudflare }]
      expect((await app.inject({ method: 'GET', url: '/api/v1/projects/example/journeys/summary' })).json().partialSources).toEqual(expected)
      expect((await app.inject({ method: 'GET', url: '/api/v1/projects/example/journeys' })).json().partialSources).toEqual(expected)
    })

    it('stops naming a Cloudflare source once its Worker reports page-view forwarding', async () => {
      const pageViewVersion = `${CURRENT_CLOUDFLARE_WORKER_VERSION}+page-views`
      db.insert(trafficSources).values({
        id: 'edge', projectId: 'project', sourceType: 'cloudflare', displayName: 'Edge', status: 'connected',
        configJson: { schemaVersion: 1, deliveryMode: 'direct-push', workerVersion: pageViewVersion, expectedBotListVersion: 'v', zoneId: null, accountId: null, forwardPageViews: true },
        lastWorkerVersion: CURRENT_CLOUDFLARE_WORKER_VERSION,
        createdAt: created, updatedAt: created,
      }).run()
      const read = async () => (await app.inject({ method: 'GET', url: '/api/v1/projects/example/journeys/summary' })).json().partialSources
      expect(await read()).toEqual([{ sourceId: 'edge', sourceType: 'cloudflare', reason: JOURNEY_PAGE_VIEWS_PENDING_REASON }])
      db.update(trafficSources).set({ lastWorkerVersion: pageViewVersion }).where(eq(trafficSources.id, 'edge')).run()
      expect(await read()).toEqual([])
      // An older page-view Worker still forwards page views; a version bump for
      // an unrelated change (a new bot keyword) must not mark it incomplete.
      db.update(trafficSources).set({ lastWorkerVersion: '1.0.0+page-views' }).where(eq(trafficSources.id, 'edge')).run()
      expect(await read()).toEqual([])
    })

    it('lists visitors newest first with filters and paging', async () => {
      seed()
      const list = (query: string) => app.inject({ method: 'GET', url: `/api/v1/projects/example/journeys?until=${NOW}&${query}` }).then(r => r.json())
      const all = await list('')
      expect(all).toMatchObject({ totalVisitors: 2, limit: 50, offset: 0, retentionDays: 180 })
      expect(all.visitors.map((v: { device: string }) => v.device)).toEqual(['iPhone · iOS 18.7 · Safari', 'Mac · Chrome 155'])
      const mac = all.visitors[1]
      expect(mac).toMatchObject({ firstAiEngine: 'ChatGPT', visitCount: 2, aiVisitCount: 1, returned: true, returnChannels: ['search'], userAgent: MAC })
      expect(mac.visits.map((v: { entryClass: string; requestCount: number; pageCount: number }) => [v.entryClass, v.requestCount, v.pageCount])).toEqual([['ai', 3, 2], ['search', 1, 1]])
      expect((await list('engine=chatgpt')).visitors).toHaveLength(1)
      expect((await list('returned=false')).visitors.map((v: { firstAiEngine: string }) => v.firstAiEngine)).toEqual(['Perplexity'])
      const page = await list('limit=1&offset=1')
      expect(page).toMatchObject({ totalVisitors: 2, limit: 1, offset: 1 })
      expect(page.visitors.map((v: { firstAiEngine: string }) => v.firstAiEngine)).toEqual(['ChatGPT'])
      expect((await app.inject({ method: 'GET', url: '/api/v1/projects/example/journeys?limit=500' })).statusCode).toBe(400)
      expect((await app.inject({ method: 'GET', url: '/api/v1/projects/example/journeys?since=2026-10-24&until=2026-10-01' })).statusCode).toBe(400)
    })

    it('starts each listed visitor\'s visits at the first AI visit even when older visits are stored', async () => {
      seed()
      // Recording keeps requests only after an AI visit, so older rows come
      // from data stored before that rule or kept across a retention change.
      const stored = db.select().from(journeyVisits).orderBy(journeyVisits.startedAt).all()
      const macKey = stored.find(v => v.entryClass === 'search')!.visitorKey
      const mac = stored.find(v => v.visitorKey === macKey && v.entryClass === 'ai')!
      for (let i = 0; i < 25; i++) {
        db.insert(journeyVisits).values({ ...mac, id: `older-${i}`, startedAt: `2026-10-0${1 + (i % 9)}T0${i % 10}:00:00.000Z`, endedAt: `2026-10-0${1 + (i % 9)}T0${i % 10}:05:00.000Z`, entryClass: 'direct', entryName: null, entryHost: null, landingPath: `/older-${i}` }).run()
      }
      const body = (await app.inject({ method: 'GET', url: `/api/v1/projects/example/journeys?until=${NOW}&engine=chatgpt` })).json()
      const visitor = body.visitors[0]
      expect(visitor).toMatchObject({ visitCount: 27, returned: true, returnChannels: ['search'] })
      expect(visitor.visits.map((v: { entryClass: string; landingPath: string }) => [v.entryClass, v.landingPath])).toEqual([['ai', mac.landingPath], ['search', '/book']])
    })

    it('returns every visit and request for one visitor, and 404 for another project\'s key', async () => {
      seed()
      const key = journeyVisitorKey(SECRET, 'project', null, MAC).visitorKey
      const res = await app.inject({ method: 'GET', url: `/api/v1/projects/example/journeys/${key}` })
      expect(res.statusCode).toBe(200)
      const body = res.json()
      expect(body).toMatchObject({ totalVisits: 2, limit: 100, offset: 0 })
      expect(body.visitor).toMatchObject({ visitorKey: key, keyBasis: 'ua', device: 'Mac · Chrome 155', cappedDays: 0 })
      const second = (await app.inject({ method: 'GET', url: `/api/v1/projects/example/journeys/${key}?limit=1&offset=1` })).json()
      expect(second).toMatchObject({ totalVisits: 2, limit: 1, offset: 1 })
      expect(second.visits.map((v: { entryClass: string }) => v.entryClass)).toEqual(['search'])
      expect((await app.inject({ method: 'GET', url: `/api/v1/projects/example/journeys/${key}?limit=501` })).statusCode).toBe(400)
      expect(body.visits[0].events).toEqual([
        { ts: '2026-10-18T10:00:00.000Z', method: 'GET', path: '/?utm_source=chatgpt.com', status: 200, kind: 'page', aiTouch: true },
        { ts: '2026-10-18T10:02:00.000Z', method: 'GET', path: '/rooms', status: 200, kind: 'page', aiTouch: false },
        { ts: '2026-10-18T10:03:00.000Z', method: 'POST', path: '/api/availability', status: 200, kind: 'data', aiTouch: false },
      ])
      const otherKey = journeyVisitorKey(SECRET, 'other', null, MAC).visitorKey
      expect((await app.inject({ method: 'GET', url: `/api/v1/projects/example/journeys/${otherKey}` })).statusCode).toBe(404)
    })

    // A visit can carry dozens of background data requests; `events=pages` keeps
    // pages plus every write, so the form post is never filtered out with them.
    it('filters a visit to pages and non-GET requests on request, keeping the stored request count', async () => {
      seed()
      persist([event('m2b', '2026-10-18T10:02:30Z', { path: '/_payload.json', referer: 'https://example.com/rooms' })])
      const key = journeyVisitorKey(SECRET, 'project', null, MAC).visitorKey
      const all = (await app.inject({ method: 'GET', url: `/api/v1/projects/example/journeys/${key}` })).json()
      expect(all.events).toBe('all')
      expect(all.visits[0].requestCount).toBe(4)
      expect(all.visits[0].events.map((e: { path: string }) => e.path)).toEqual(['/?utm_source=chatgpt.com', '/rooms', '/_payload.json', '/api/availability'])
      const pages = (await app.inject({ method: 'GET', url: `/api/v1/projects/example/journeys/${key}?events=pages` })).json()
      expect(pages.events).toBe('pages')
      expect(pages.visits[0].requestCount).toBe(4)
      expect(pages.visits[0].events.map((e: { method: string; path: string; kind: string }) => [e.method, e.path, e.kind])).toEqual([
        ['GET', '/?utm_source=chatgpt.com', 'page'],
        ['GET', '/rooms', 'page'],
        ['POST', '/api/availability', 'data'],
      ])
      expect((await app.inject({ method: 'GET', url: `/api/v1/projects/example/journeys/${key}?events=everything` })).statusCode).toBe(400)
    })

    it('denies viewers and keys scoped to another project', async () => {
      seed()
      for (const [name, projectId] of [['read', null], ['scoped', 'other']] as const) {
        db.insert(apiKeys).values({ id: name, name, keyHash: hashApiKey(`cnry_journeys_${name}`), keyPrefix: 'cnry_', scopes: ['read'], projectId, createdAt: created }).run()
      }
      const secured = Fastify()
      await secured.register(apiRoutes, { db })
      await secured.ready()
      try {
        const url = '/api/v1/projects/example/journeys'
        expect((await secured.inject({ method: 'GET', url, headers: { authorization: 'Bearer cnry_journeys_read' } })).statusCode).toBe(200)
        expect((await secured.inject({ method: 'GET', url, headers: { authorization: 'Bearer cnry_journeys_scoped' } })).statusCode).toBe(403)
        expect((await secured.inject({ method: 'GET', url })).statusCode).toBe(401)
      } finally {
        await secured.close()
      }
    })
  })
})
