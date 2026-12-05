import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Fastify from 'fastify'
import {
  aiReferralEventsHourly,
  aiUserFetchEventsHourly,
  crawlerEventsHourly,
  createClient,
  migrate,
  projects,
  socialReferralEventsHourly,
  trafficSources,
} from '@canonry/canonry-db'
import { and, eq, gte, lte } from 'drizzle-orm'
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

  beforeEach(async () => {
    db = createClient(':memory:')
    migrate(db)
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
      configJson: '{}',
      createdAt: now,
      updatedAt: now,
    }).run()
    app = Fastify()
    await app.register(apiRoutes, { db, skipAuth: true, journeyKeySecret: JOURNEY_SECRET })
    await app.ready()
  })

  afterEach(async () => {
    if (app) await app.close()
    db.$client.close()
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
          path: '/services/coatings',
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
    expect(batch1.socialReferralHits).toBe(4)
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
    expect(batch2.socialReferralBucketRows).toBe(0)

    // Also seed one unclassified historical/legacy row (paid=0, organic=0) + one static subresource row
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
        sessionsOrHits: 2,
        paidSessionsOrHits: 0,
        organicSessionsOrHits: 0,
        createdAt: '2026-12-01T13:05:00.000Z',
        updatedAt: '2026-12-01T13:05:00.000Z',
      },
      {
        projectId,
        sourceId,
        tsHour: '2026-12-01T14:00:00.000Z',
        platform: SocialPlatforms.facebook,
        sourceDomain: 'm.facebook.com',
        evidenceType: 'referer',
        landingPathNormalized: '/assets/app.js',
        status: 200,
        sessionsOrHits: 5,
        paidSessionsOrHits: 0,
        organicSessionsOrHits: 5,
        createdAt: '2026-12-01T14:05:00.000Z',
        updatedAt: '2026-12-01T14:05:00.000Z',
      },
    ]).run()

    const res = await app.inject({
      method: 'GET',
      url: '/api/v1/projects/acme/traffic/events?kind=social-referral&since=2026-12-01T12:00:00.000Z&until=2026-12-01T15:00:00.000Z',
    })
    expect(res.statusCode).toBe(200)
    const parsed = trafficEventsResponseSchema.parse(res.json())

    // Total raw hits = 1 (fb) + 1 (li) + 1 (fb 301 hop) + 1 (ig 304) + 2 (x unknown) + 5 (asset) = 11
    // Countable landed hits = 1 (fb) + 1 (li) + 1 (ig 304) + 2 (x unknown) = 5 (excludes 301 hop and /assets/app.js)
    expect(parsed.totals.socialReferralHits).toBe(11)
    expect(parsed.totals.socialReferralLandedHits).toBe(5)
    expect(parsed.totals.socialReferralRedirectedHits).toBe(1)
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
        hits: 1,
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
    expect(seen.size).toBe(6)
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
        sessionsOrHits: 2,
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

  it('accumulates incremental bucket writes and replaces window rows cleanly during backfill', () => {
    const t1 = '2026-12-01T14:00:00.000Z'
    const tOutside = '2026-12-01T10:00:00.000Z'
    const now = '2026-12-01T14:10:00.000Z'

    // Incremental writes merge on composite key
    writeSocialReferralBuckets(db, {
      projectId,
      sourceId,
      now,
      buckets: [
        { tsHour: t1, platform: SocialPlatforms.facebook, sourceDomain: 'm.facebook.com', evidenceType: 'referer', landingPathNormalized: '/guide', status: 200, hits: 2, paidHits: 1, organicHits: 1 },
        { tsHour: tOutside, platform: SocialPlatforms.instagram, sourceDomain: 'l.instagram.com', evidenceType: 'referer', landingPathNormalized: '/guide', status: 200, hits: 3, paidHits: 0, organicHits: 3 },
      ],
    })
    writeSocialReferralBuckets(db, {
      projectId,
      sourceId,
      now,
      buckets: [
        { tsHour: t1, platform: SocialPlatforms.facebook, sourceDomain: 'm.facebook.com', evidenceType: 'referer', landingPathNormalized: '/guide', status: 200, hits: 3, paidHits: 2, organicHits: 1 },
      ],
    })

    const beforeReplace = db.select().from(socialReferralEventsHourly).all()
    expect(beforeReplace).toHaveLength(2)
    expect(beforeReplace.find(r => r.tsHour === t1)).toMatchObject({
      sessionsOrHits: 5,
      paidSessionsOrHits: 3,
      organicSessionsOrHits: 2,
    })

    // Backfill window delete leaves outside-window rows intact and replaces inside-window rows
    db.delete(socialReferralEventsHourly).where(and(
      eq(socialReferralEventsHourly.sourceId, sourceId),
      gte(socialReferralEventsHourly.tsHour, '2026-12-01T13:00:00.000Z'),
      lte(socialReferralEventsHourly.tsHour, '2026-12-01T15:00:00.000Z'),
    )).run()
    writeSocialReferralBuckets(db, {
      projectId,
      sourceId,
      now,
      buckets: [
        { tsHour: t1, platform: SocialPlatforms.linkedin, sourceDomain: 'linkedin.com', evidenceType: 'referer', landingPathNormalized: '/guide', status: 200, hits: 1, paidHits: 1, organicHits: 0 },
      ],
    })

    const afterReplace = db.select().from(socialReferralEventsHourly).all()
    expect(afterReplace).toHaveLength(2)
    expect(afterReplace.find(r => r.tsHour === tOutside)).toMatchObject({ platform: SocialPlatforms.instagram, sessionsOrHits: 3 })
    expect(afterReplace.find(r => r.tsHour === t1)).toMatchObject({ platform: SocialPlatforms.linkedin, sessionsOrHits: 1, paidSessionsOrHits: 1 })
  })
})
