import { beforeAll, describe, expect, it } from 'vitest'
import { useSharedRouteFixture } from './route-fixture.js'
import Fastify from 'fastify'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  aiReferralEventsHourly,
  aiUserFetchEventsHourly,
  crawlerEventsHourly,
  createClient,
  projects,
  socialReferralEventsHourly,
  trafficSources,
} from '@canonry/canonry-db'
import {
  SocialPlatforms,
  TrafficEventConfidences,
  TrafficEventKinds,
  TrafficEvidenceKinds,
  TrafficSourceStatuses,
  TrafficSourceTypes,
  trafficEventsResponseSchema,
  type NormalizedTrafficRequest,
} from '@canonry/canonry-contracts'
import { apiRoutes } from '../src/index.js'
import { DIRECT_PUSH_RECEIPT_TTL_MS, writeSocialReferralBuckets, writeTrafficEventBatch } from '../src/traffic-event-ingest.js'

const JOURNEY_SECRET = 'test-social-referral-secret-0123456789'

function makeEvent(overrides: Partial<NormalizedTrafficRequest> = {}): NormalizedTrafficRequest {
  return {
    sourceType: TrafficSourceTypes.cloudflare,
    evidenceKind: TrafficEvidenceKinds['raw-request'],
    confidence: TrafficEventConfidences.observed,
    eventId: `evt-${Math.random().toString(36).slice(2, 10)}`,
    observedAt: '2026-12-01T14:10:00.000Z',
    method: 'GET',
    requestUrl: 'https://example.com/blog/roof-guide',
    host: 'example.com',
    path: '/blog/roof-guide',
    queryString: null,
    status: 200,
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/128.0.0.0 Safari/537.36',
    remoteIp: '198.51.100.10',
    referer: null,
    latencyMs: 30,
    requestSizeBytes: null,
    responseSizeBytes: 1200,
    providerResource: { type: 'cloudflare', labels: {} },
    providerLabels: {},
    ...overrides,
  }
}

describe('server-side social referrals ingest and /traffic/events read', () => {
  let db: ReturnType<typeof createClient>
  let app: ReturnType<typeof Fastify>
  const projectId = 'proj-social-1'
  const sourceId = 'src-social-1'

  beforeAll(async () => {
    db = createTestDatabase()
    const now = '2026-12-01T00:00:00.000Z'
    db.insert(projects).values({
      id: projectId,
      name: 'acme',
      displayName: 'Acme',
      canonicalDomain: 'example.com',
      ownedDomains: [],
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()
    db.insert(trafficSources).values({
      id: sourceId,
      projectId,
      sourceType: TrafficSourceTypes.cloudflare,
      displayName: 'cf-main',
      status: TrafficSourceStatuses.connected,
      configJson: {},
      createdAt: now,
      updatedAt: now,
    }).run()
    app = Fastify()
    await app.register(apiRoutes, { db, skipAuth: true, journeyKeySecret: JOURNEY_SECRET })
    await app.ready()
  })

  useSharedRouteFixture(() => ({ app, db }))

  it('matches a shared Meta click to the original platform before attributing same-site requests', async () => {
    const push = (...events: NormalizedTrafficRequest[]) => writeTrafficEventBatch({
      db, projectId, sourceId, events, receivedAt: '2026-12-01T14:30:00.000Z',
      receiptTtlMs: DIRECT_PUSH_RECEIPT_TTL_MS, sampleLimit: 0, journeyKeySecret: JOURNEY_SECRET,
      validateSource: () => undefined, sourceUpdate: { updatedAt: '2026-12-01T14:30:00.000Z' },
    })
    const script = makeEvent({
      eventId: 'script', observedAt: '2026-12-01T14:10:01.000Z', path: '/assets/bundle.js',
      referer: 'https://example.com/blog/roof-guide?fbclid=insta-click',
    })
    push(makeEvent({ referer: 'https://l.instagram.com/', queryString: 'fbclid=insta-click' }), script)
    push({ ...script, eventId: 'script-next', observedAt: '2026-12-01T14:10:02.000Z' })
    // Two distinct clicks by the same browser within a minute, delivered
    // newest first. Redelivery in separate batches must leave both intact.
    const organic = makeEvent({ eventId: 'fb-one', referer: 'https://m.facebook.com/', queryString: 'fbclid=one' })
    const paid = { ...organic, eventId: 'fb-two', observedAt: '2026-12-01T14:10:13.000Z', queryString: 'fbclid=two&utm_medium=paid_social' }
    push(paid, organic)
    push(organic)
    push(paid)
    const response = await app.inject('/api/v1/projects/acme/traffic/events?kind=social-referral&since=2026-12-01T14:00:00Z&until=2026-12-01T15:00:00Z')
    const body = trafficEventsResponseSchema.parse(response.json())
    expect(body.totals.socialReferralLandedHits).toBe(3)
    expect(body.events).toContainEqual(expect.objectContaining({
      platform: 'facebook', hits: 2, landedHits: 2, paidHits: 1, organicHits: 1,
    }))
    expect(body.events).toContainEqual(expect.objectContaining({ platform: 'instagram', hits: 1, landedHits: 1 }))
    expect(body.events).toContainEqual(expect.objectContaining({ platform: 'instagram', hits: 2, landedHits: 0 }))
  })

  it('persists social referrals with paid/organic split, deduplicates cross-batch follow-ons, and excludes hops/subresources on read', async () => {
    // Batch 1: organic Facebook landing (200), paid LinkedIn landing (200), redirect hop (301),
    // cached 304 Instagram landing, and an AI referral that must remain separate.
    const batch1 = writeTrafficEventBatch({
      db,
      projectId,
      sourceId,
      receivedAt: '2026-12-01T14:30:00.000Z',
      receiptTtlMs: DIRECT_PUSH_RECEIPT_TTL_MS,
      sampleLimit: 50,
      validateSource: () => undefined,
      sourceUpdate: { lastSyncedAt: '2026-12-01T14:30:00.000Z', updatedAt: '2026-12-01T14:30:00.000Z' },
      journeyKeySecret: JOURNEY_SECRET,
      events: [
        makeEvent({
          eventId: 'fb-org-1',
          observedAt: '2026-12-01T14:05:00.000Z',
          remoteIp: '198.51.100.11',
          referer: 'https://m.facebook.com/',
          queryString: 'fbclid=IwARorganic',
          path: '/blog/roof-guide',
          status: 200,
        }),
        makeEvent({
          eventId: 'li-paid-1',
          observedAt: '2026-12-01T14:10:00.000Z',
          remoteIp: '198.51.100.12',
          referer: 'https://www.linkedin.com/',
          queryString: 'li_fat_id=ad123',
          path: '/blog/roof-guide',
          status: 200,
        }),
        makeEvent({
          eventId: 'li-redirect', observedAt: '2026-12-01T14:10:00.000Z', remoteIp: '198.51.100.12',
          referer: 'https://www.linkedin.com/', status: 302,
        }),
        makeEvent({
          eventId: 'fb-asset', path: '/assets/app.js', referer: 'https://m.facebook.com/',
        }),
        makeEvent({
          eventId: 'fb-hop-1',
          observedAt: '2026-12-01T14:11:00.000Z',
          remoteIp: '198.51.100.13',
          referer: 'https://www.facebook.com/',
          path: '/blog/roof-guide',
          status: 301,
        }),
        makeEvent({
          eventId: 'ig-304-1',
          observedAt: '2026-12-01T14:12:00.000Z',
          remoteIp: '198.51.100.14',
          referer: 'https://l.instagram.com/',
          path: '/anext/static/guide',
          status: 304,
        }),
        makeEvent({
          eventId: 'ai-chatgpt-1',
          observedAt: '2026-12-01T14:15:00.000Z',
          remoteIp: '198.51.100.15',
          referer: 'https://chatgpt.com/',
          path: '/blog/roof-guide',
          status: 200,
        }),
      ],
    })
    expect(batch1.socialReferralHits).toBe(6)
    expect(batch1.aiReferralHits).toBe(1)

    // Batch 2: same Facebook visitor clicks an internal link carrying fbclid -> must be deduplicated across batches!
    const batch2 = writeTrafficEventBatch({
      db,
      projectId,
      sourceId,
      receivedAt: '2026-12-01T14:40:00.000Z',
      receiptTtlMs: DIRECT_PUSH_RECEIPT_TTL_MS,
      sampleLimit: 50,
      validateSource: () => undefined,
      sourceUpdate: { lastSyncedAt: '2026-12-01T14:40:00.000Z', updatedAt: '2026-12-01T14:40:00.000Z' },
      journeyKeySecret: JOURNEY_SECRET,
      events: [
        makeEvent({
          eventId: 'fb-org-followup',
          observedAt: '2026-12-01T14:35:00.000Z',
          remoteIp: '198.51.100.11',
          referer: 'https://example.com/blog/roof-guide?fbclid=IwARorganic',
          queryString: 'fbclid=IwARorganic',
          path: '/contact',
          status: 200,
        }),
      ],
    })
    expect(batch2.socialReferralHits).toBe(1)
    expect(batch2.socialReferralBucketRows).toBe(1)

    // Also seed one unclassified historical/legacy row (paid=0, organic=0)
    db.insert(socialReferralEventsHourly).values([
      {
        projectId,
        sourceId,
        tsHour: '2026-12-01T13:00:00.000Z',
        platform: SocialPlatforms.x,
        sourceDomain: 't.co',
        evidenceType: 'referer',
        landingPathNormalized: '/blog/roof-guide',
        status: 200,
        rawHits: 2, sessionsOrHits: 2,
        paidSessionsOrHits: 0,
        organicSessionsOrHits: 0,
        createdAt: '2026-12-01T13:05:00.000Z',
        updatedAt: '2026-12-01T13:05:00.000Z',
      },
    ]).run()

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/acme/traffic/events?kind=social-referral&since=2026-12-01T12:00:00.000Z&until=2026-12-01T15:00:00.000Z',
    })
    expect(res.statusCode).toBe(200)
    const parsed = trafficEventsResponseSchema.parse(res.json())

    // Six requests, one later page and two legacy arrivals. Two redirects,
    // the static file and the later page must never create more arrivals.
    expect(parsed.totals.socialReferralHits).toBe(9)
    expect(parsed.totals.socialReferralLandedHits).toBe(5)
    expect(parsed.totals.socialReferralRedirectedHits).toBe(2)
    expect(parsed.series.points.reduce((sum, row) => sum + (row.socialReferralHits ?? 0), 0)).toBe(9)
    expect(parsed.totals.socialReferralPaidHits).toBe(1)
    expect(parsed.totals.socialReferralOrganicHits).toBe(2)
    expect(parsed.totals.socialReferralUnknownHits).toBe(2)
    expect(
      (parsed.totals.socialReferralPaidHits ?? 0)
      + (parsed.totals.socialReferralOrganicHits ?? 0)
      + (parsed.totals.socialReferralUnknownHits ?? 0),
    ).toBe(parsed.totals.socialReferralLandedHits)
    // AI referrals were NOT queried when kind=social-referral
    expect(parsed.totals.aiReferralHits).toBe(0)
    expect(parsed.events.every(e => e.kind === TrafficEventKinds['social-referral'])).toBe(true)

    // Filter by agent (platform) + path + groupBy
    const groupedRes = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/acme/traffic/events?kind=social-referral&path=/blog&agent=linkedin&groupBy=agent&since=2026-12-01T12:00:00.000Z&until=2026-12-01T15:00:00.000Z',
    })
    expect(groupedRes.statusCode).toBe(200)
    const grouped = trafficEventsResponseSchema.parse(groupedRes.json())
    expect(grouped.totals.socialReferralLandedHits).toBe(1)
    expect(grouped.totals.socialReferralPaidHits).toBe(1)
    expect(grouped.totals.socialReferralOrganicHits).toBe(0)
    expect(grouped.groups?.entries).toEqual([
      expect.objectContaining({
        kind: TrafficEventKinds['social-referral'],
        agent: SocialPlatforms.linkedin,
        hits: 2,
      }),
    ])

    // Cursor pagination across social-referral rows (limit=2) returns every row exactly once
    const seen = new Set<string>()
    let cursor: string | null = null
    for (let page = 0; page < 5; page += 1) {
      const url = cursor
        ? `/api/v1/projects/acme/traffic/events?kind=social-referral&limit=2&cursor=${encodeURIComponent(cursor)}`
        : '/api/v1/projects/acme/traffic/events?kind=social-referral&limit=2&since=2026-12-01T12:00:00.000Z&until=2026-12-01T15:00:00.000Z'
      const pageRes = await app.inject({ method: 'GET', url })
      expect(pageRes.statusCode).toBe(200)
      const body = trafficEventsResponseSchema.parse(pageRes.json())
      for (const ev of body.events) {
        if (ev.kind !== TrafficEventKinds['social-referral']) continue
        const key = `${ev.tsHour}|${ev.platform}|${ev.sourceDomain}|${ev.landingPathNormalized}|${ev.status}`
        expect(seen.has(key)).toBe(false)
        seen.add(key)
      }
      cursor = body.eventRows.nextCursor ?? null
      if (!cursor) break
    }
    expect(seen.size).toBe(8)
  })

  it('distinguishes unclassified crawler history from an observed quiet hour before the first social hit', async () => {
    const old = '2026-12-01T12:00:00.000Z'
    db.insert(crawlerEventsHourly).values({
      projectId, sourceId, tsHour: old, botId: 'gptbot', operator: 'OpenAI', verificationStatus: 'claimed_unverified',
      pathNormalized: '/blog', status: 200, hits: 1, sampledUserAgent: 'GPTBot/1.0', createdAt: old, updatedAt: old,
    }).run()
    const read = async (kind: string, until = '16:00') => trafficEventsResponseSchema.parse((await app.inject(
      `/api/v1/projects/acme/traffic/events?sourceId=${sourceId}&kind=${kind}&granularity=hour&since=${old}&until=2026-12-01T${until}:00.000Z`,
    )).json())
    writeTrafficEventBatch({
      db, projectId, sourceId, events: [
        makeEvent({ observedAt: '2026-12-01T13:10:00.000Z', referer: 'https://www.google.com/' }),
        makeEvent({ referer: 'https://www.linkedin.com/' }),
      ], receivedAt: '2026-12-01T14:30:00.000Z', receiptTtlMs: DIRECT_PUSH_RECEIPT_TTL_MS,
      sampleLimit: 0, validateSource: () => undefined, sourceUpdate: { lastWorkerVersion: '1.1.2+page-views' },
    })
    const social = await read('social-referral')
    expect(social.series.coverageStart).toBe('2026-12-01T13:00:00.000Z')
    expect(social.series.points.slice(0, 3).map(p => [p.measured, p.socialReferralHits])).toEqual([
      [false, undefined], [true, 0], [true, 1],
    ])
    const mixed = await read('all')
    expect(mixed.series.points[0]?.measured).toBe(true)
    expect(mixed.series.points[0]?.socialReferralHits).toBeUndefined()
    expect((await read('social-referral', '12:59')).totals.socialReferralHits).toBeUndefined()
  })

  it('paginates across all four event kinds sharing the same tsHour without drops or duplicates and tolerates unknown stored platforms', async () => {
    const tsHour = '2026-12-01T14:00:00.000Z'
    const now = '2026-12-01T14:05:00.000Z'
    db.insert(crawlerEventsHourly).values({
      projectId,
      sourceId,
      tsHour,
      botId: 'gptbot',
      operator: 'OpenAI',
      verificationStatus: 'claimed_unverified',
      pathNormalized: '/blog/a',
      status: 200,
      hits: 3,
      sampledUserAgent: 'GPTBot/1.0',
      createdAt: now,
      updatedAt: now,
    }).run()
    db.insert(aiUserFetchEventsHourly).values({
      projectId,
      sourceId,
      tsHour,
      botId: 'openai-chatgpt-user',
      operator: 'OpenAI',
      verificationStatus: 'claimed_unverified',
      pathNormalized: '/blog/a',
      status: 200,
      hits: 2,
      sampledUserAgent: 'ChatGPT-User/1.0',
      createdAt: now,
      updatedAt: now,
    }).run()
    db.insert(aiReferralEventsHourly).values({
      projectId,
      sourceId,
      tsHour,
      product: 'ChatGPT',
      operator: 'OpenAI',
      sourceDomain: 'chatgpt.com',
      evidenceType: 'referer',
      landingPathNormalized: '/blog/a',
      status: 200,
      sessionsOrHits: 1,
      paidSessionsOrHits: 0,
      organicSessionsOrHits: 1,
      usersEstimated: null,
      createdAt: now,
      updatedAt: now,
    }).run()
    // Include a future/unknown platform string ('bluesky') to assert downgrade safety (M5)
    db.insert(socialReferralEventsHourly).values([
      {
        projectId,
        sourceId,
        tsHour,
        platform: SocialPlatforms.linkedin,
        sourceDomain: 'linkedin.com',
        evidenceType: 'referer',
        landingPathNormalized: '/blog/a',
        status: 200,
        sessionsOrHits: 4,
        paidSessionsOrHits: 1,
        organicSessionsOrHits: 3,
        createdAt: now,
        updatedAt: now,
      },
      {
        projectId,
        sourceId,
        tsHour,
        platform: 'bluesky',
        sourceDomain: 'bsky.app',
        evidenceType: 'referer',
        landingPathNormalized: '/blog/a',
        status: 200,
        rawHits: 2, sessionsOrHits: 2,
        paidSessionsOrHits: 0,
        organicSessionsOrHits: 2,
        createdAt: now,
        updatedAt: now,
      },
    ]).run()

    const seenKinds: string[] = []
    const seenKeys = new Set<string>()
    let cursor: string | null = null
    for (let page = 0; page < 10; page += 1) {
      const url = cursor
        ? `/api/v1/projects/acme/traffic/events?kind=all&limit=2&cursor=${encodeURIComponent(cursor)}`
        : '/api/v1/projects/acme/traffic/events?kind=all&limit=2&since=2026-12-01T13:00:00.000Z&until=2026-12-01T15:00:00.000Z'
      const res = await app.inject({ method: 'GET', url })
      expect(res.statusCode).toBe(200)
      const body = trafficEventsResponseSchema.parse(res.json())
      for (const ev of body.events) {
        const key = ev.kind === TrafficEventKinds['social-referral']
          ? `${ev.kind}|${ev.platform}|${ev.landingPathNormalized}`
          : ev.kind === TrafficEventKinds['ai-referral']
            ? `${ev.kind}|${ev.product}|${ev.landingPathNormalized}`
            : `${ev.kind}|${ev.botId}|${ev.pathNormalized}`
        expect(seenKeys.has(key)).toBe(false)
        seenKeys.add(key)
        seenKinds.push(ev.kind)
      }
      cursor = body.eventRows.nextCursor ?? null
      if (!cursor) break
    }
    expect(seenKeys.size).toBe(5)
    expect(new Set(seenKinds)).toEqual(new Set([
      TrafficEventKinds.crawler,
      TrafficEventKinds['ai-user-fetch'],
      TrafficEventKinds['ai-referral'],
      TrafficEventKinds['social-referral'],
    ]))
    expect(seenKeys.has('social-referral|bluesky|/blog/a')).toBe(true)
  })

  it('accumulates incremental bucket writes by hour', () => {
    const t1 = '2026-12-01T14:00:00.000Z'
    const tOutside = '2026-12-01T10:00:00.000Z'
    const now = '2026-12-01T14:10:00.000Z'

    // Incremental writes merge on composite key
    writeSocialReferralBuckets(db, {
      projectId,
      sourceId,
      now,
      buckets: [
        { tsHour: t1, platform: SocialPlatforms.facebook, sourceDomain: 'm.facebook.com', evidenceType: 'referer', landingPathNormalized: '/guide', status: 200, rawHits: 3, hits: 2, paidHits: 1, organicHits: 1 },
        { tsHour: tOutside, platform: SocialPlatforms.instagram, sourceDomain: 'l.instagram.com', evidenceType: 'referer', landingPathNormalized: '/guide', status: 200, rawHits: 4, hits: 3, paidHits: 0, organicHits: 3 },
      ],
    })
    writeSocialReferralBuckets(db, {
      projectId,
      sourceId,
      now,
      buckets: [
        { tsHour: t1, platform: SocialPlatforms.facebook, sourceDomain: 'm.facebook.com', evidenceType: 'referer', landingPathNormalized: '/guide', status: 200, rawHits: 4, hits: 3, paidHits: 2, organicHits: 1 },
      ],
    })

    const beforeReplace = db.select().from(socialReferralEventsHourly).all()
    expect(beforeReplace).toHaveLength(2)
    expect(beforeReplace.find(r => r.tsHour === t1)).toMatchObject({
      rawHits: 7, sessionsOrHits: 5,
      paidSessionsOrHits: 3,
      organicSessionsOrHits: 2,
    })
  })
})
