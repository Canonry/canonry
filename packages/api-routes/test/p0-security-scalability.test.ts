import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import Fastify from 'fastify'
import { afterEach, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  apiKeys,
  createClient,
  projects,
  rawEventSamples,
  runs,
  siteCrawlAttempts,
  siteCrawlGraphLayouts,
  siteCrawlGraphNodes,
  siteCrawlPages,
  siteCrawlSnapshots,
  trafficSources,
} from '@canonry/canonry-db'
import { RunKinds, RunStatuses, SiteHealthTemplateDetections, TrafficSourceStatuses, TrafficSourceTypes } from '@canonry/canonry-contracts'
import {
  apiRoutes,
  hashApiKey,
  registerResponseCompression,
  requireAdminSession,
  requireBroadInstanceKey,
  requireInstanceAdministrator,
  requirePaidReadScope,
  requireResearchGrant,
} from '../src/index.js'
import { assertNotProjectScoped, assertProjectScope, isInstanceAdministrator, requireScope } from '../src/auth.js'
import { enforceRawEventSampleRetention } from '../src/raw-event-sample-retention.js'

const tempDirs: string[] = []

function createFixture(opts: { skipAuth?: boolean } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-p0-api-'))
  tempDirs.push(dir)
  const db = createTestDatabase(path.join(dir, 'test.db'))

  const app = Fastify()
  registerResponseCompression(app)
  app.register(apiRoutes, {
    db,
    skipAuth: opts.skipAuth ?? false,
    googleStateSecret: 'test-only-google-state-secret-32b',
  })

  return { app, db, dir }
}

function insertKey(
  db: ReturnType<typeof createClient>,
  opts: { name: string; raw: string; scopes: string[]; projectId?: string | null },
): string {
  const id = crypto.randomUUID()
  db.insert(apiKeys).values({
    id,
    name: opts.name,
    keyHash: hashApiKey(opts.raw),
    keyPrefix: opts.raw.slice(0, 9),
    scopes: opts.scopes,
    projectId: opts.projectId ?? null,
    createdAt: new Date().toISOString(),
  }).run()
  return id
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('P0 security and scalability regressions (api-routes)', () => {
  it('S5: narrow keys.write delegate cannot mint broader scopes or revoke root keys', async () => {
    const { app, db } = createFixture()
    const rootRaw = `cnry_${crypto.randomBytes(16).toString('hex')}`
    const delegateRaw = `cnry_${crypto.randomBytes(16).toString('hex')}`
    const rootId = insertKey(db, { name: 'root', raw: rootRaw, scopes: ['*'] })
    insertKey(db, { name: 'keys-delegate', raw: delegateRaw, scopes: ['keys.write'] })
    await app.ready()

    try {
      // Cannot default to ['*'] when scopes omitted
      const defaultRes = await app.inject({
        method: 'POST',
        url: '/api/v1/keys',
        headers: { authorization: `Bearer ${delegateRaw}` },
        payload: { name: 'escalated-default' },
      })
      expect(defaultRes.statusCode).toBe(403)

      // Cannot request explicit ['*'] or unheld scopes
      const wildcardRes = await app.inject({
        method: 'POST',
        url: '/api/v1/keys',
        headers: { authorization: `Bearer ${delegateRaw}` },
        payload: { name: 'escalated-star', scopes: ['*'] },
      })
      expect(wildcardRes.statusCode).toBe(403)

      const unheldRes = await app.inject({
        method: 'POST',
        url: '/api/v1/keys',
        headers: { authorization: `Bearer ${delegateRaw}` },
        payload: { name: 'escalated-ads', scopes: ['keys.write', 'ads.write'] },
      })
      expect(unheldRes.statusCode).toBe(403)

      // Can mint a subset key within its own scopes
      const subsetRes = await app.inject({
        method: 'POST',
        url: '/api/v1/keys',
        headers: { authorization: `Bearer ${delegateRaw}` },
        payload: { name: 'subset-key', scopes: ['keys.write'] },
      })
      expect(subsetRes.statusCode).toBe(200)
      const created = subsetRes.json() as { id: string; scopes: string[] }
      expect(created.scopes).toEqual(['keys.write'])

      // Cannot revoke a root ['*'] key
      const revokeRoot = await app.inject({
        method: 'POST',
        url: `/api/v1/keys/${rootId}/revoke`,
        headers: { authorization: `Bearer ${delegateRaw}` },
      })
      expect(revokeRoot.statusCode).toBe(403)

      // Can revoke the narrower/equal key it holds dominance over
      const revokeSubset = await app.inject({
        method: 'POST',
        url: `/api/v1/keys/${created.id}/revoke`,
        headers: { authorization: `Bearer ${delegateRaw}` },
      })
      expect(revokeSubset.statusCode).toBe(200)
    } finally {
      await app.close()
    }
  })

  it('Auth defense-in-depth: auth guards fail closed (401) when authEnforced is true without a principal', () => {
    const fakeReq = { authEnforced: true } as Parameters<typeof requireScope>[0]
    expect(() => requireScope(fakeReq, 'keys.write')).toThrow(/Authentication required|API key/i)
    expect(() => requireAdminSession(fakeReq)).toThrow(/Authentication required|API key/i)
    expect(() => requireInstanceAdministrator(fakeReq)).toThrow(/Authentication required|API key/i)
    expect(() => requirePaidReadScope(fakeReq)).toThrow(/Authentication required|API key/i)
    expect(() => requireResearchGrant(fakeReq, true)).toThrow(/Authentication required|API key/i)
    expect(() => requireBroadInstanceKey(fakeReq)).toThrow(/Authentication required|API key/i)
    expect(() => assertProjectScope(fakeReq, 'proj-1')).toThrow(/Authentication required|API key/i)
    expect(() => assertNotProjectScoped(fakeReq, 'accounts')).toThrow(/Authentication required|API key/i)
    expect(isInstanceAdministrator(fakeReq)).toBe(false)
  })

  it('P2: throttles api_keys.last_used_at writes across rapid authenticated GET requests', async () => {
    const { app, db } = createFixture()
    const rawKey = `cnry_${crypto.randomBytes(16).toString('hex')}`
    const keyId = insertKey(db, { name: 'reader', raw: rawKey, scopes: ['*'] })
    await app.ready()

    try {
      const first = await app.inject({
        method: 'GET',
        url: '/api/v1/projects',
        headers: { authorization: `Bearer ${rawKey}` },
      })
      expect(first.statusCode).toBe(200)
      const afterFirst = db.select().from(apiKeys).where(eq(apiKeys.id, keyId)).get()?.lastUsedAt
      expect(afterFirst).toBeTruthy()

      await new Promise(resolve => setTimeout(resolve, 15))

      const second = await app.inject({
        method: 'GET',
        url: '/api/v1/projects',
        headers: { authorization: `Bearer ${rawKey}` },
      })
      expect(second.statusCode).toBe(200)
      const afterSecond = db.select().from(apiKeys).where(eq(apiKeys.id, keyId)).get()?.lastUsedAt
      expect(afterSecond).toBe(afterFirst)
    } finally {
      await app.close()
    }
  })

  it('P3: throttled raw-event-sample retention skips redundant per-push deletes within 60 seconds', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-p0-retention-'))
    tempDirs.push(dir)
    const db = createTestDatabase(path.join(dir, 'test.db'))
    const now = '2026-12-01T12:00:00.000Z'
    const projectId = crypto.randomUUID()
    const sourceId = crypto.randomUUID()

    try {
      db.insert(projects).values({
        id: projectId,
        name: 'ret-proj',
        displayName: 'Ret',
        canonicalDomain: 'example.com',
        country: 'US',
        language: 'en',
        createdAt: now,
        updatedAt: now,
      }).run()
      db.insert(trafficSources).values({
        id: sourceId,
        projectId,
        sourceType: TrafficSourceTypes.cloudflare,
        displayName: 'cf',
        status: TrafficSourceStatuses.connected,
        createdAt: now,
        updatedAt: now,
      }).run()

      // First throttled call prunes expired rows
      db.insert(rawEventSamples).values({
        id: 'old-1',
        projectId,
        sourceId,
        ts: '2026-01-01T00:00:00.000Z',
        eventType: 'crawler',
        ipHash: null,
        userAgent: 'test-agent',
        pathNormalized: '/',
        status: 200,
        refererHost: null,
        classifierDetailsJson: {},
        createdAt: now,
      }).run()
      enforceRawEventSampleRetention(db, sourceId, now, { throttle: true })
      expect(db.select().from(rawEventSamples).all()).toHaveLength(0)

      // Immediate second throttled call within 60s is skipped (no write scan)
      db.insert(rawEventSamples).values({
        id: 'old-2',
        projectId,
        sourceId,
        ts: '2026-01-01T00:00:00.000Z',
        eventType: 'crawler',
        ipHash: null,
        userAgent: 'test-agent',
        pathNormalized: '/',
        status: 200,
        refererHost: null,
        classifierDetailsJson: {},
        createdAt: now,
      }).run()
      enforceRawEventSampleRetention(db, sourceId, '2026-12-01T12:00:10.000Z', { throttle: true })
      expect(db.select().from(rawEventSamples).all()).toHaveLength(1)

      // Once 60s elapse, the indexed expiry runs again
      enforceRawEventSampleRetention(db, sourceId, '2026-12-01T12:01:05.000Z', { throttle: true })
      expect(db.select().from(rawEventSamples).all()).toHaveLength(0)
    } finally {
      db.$client.close()
    }
  })

  it('P11: compresses large JSON payloads and serves 304 Not Modified via ETag on /agent-readiness/graph', async () => {
    const { app, db } = createFixture({ skipAuth: true })
    const now = new Date().toISOString()
    const projectId = crypto.randomUUID()
    const runId = crypto.randomUUID()
    const attemptId = crypto.randomUUID()

    db.insert(projects).values({
      id: projectId,
      name: 'graph-cache',
      displayName: 'Graph Cache',
      canonicalDomain: 'example.com',
      country: 'US',
      language: 'en',
      createdAt: now,
      updatedAt: now,
    }).run()
    db.insert(runs).values({
      id: runId,
      projectId,
      kind: RunKinds['site-audit'],
      status: RunStatuses.completed,
      trigger: 'manual',
      startedAt: now,
      finishedAt: now,
      createdAt: now,
    }).run()
    db.insert(siteCrawlAttempts).values({
      id: attemptId,
      projectId,
      runId,
      attemptNumber: 1,
      state: 'completed',
      startedAt: now,
      finishedAt: now,
      lastEventSequence: 1,
      createdAt: now,
      updatedAt: now,
    }).run()
    db.insert(siteCrawlSnapshots).values({
      id: crypto.randomUUID(),
      projectId,
      runId,
      attemptId,
      rootUrl: 'https://example.com/',
      complete: true,
      detailsAvailable: true,
      templateDetection: SiteHealthTemplateDetections['unavailable-too-few-pages'],
      pagesDiscovered: 12,
      pagesFetched: 12,
      pagesAudited: 12,
      edgesCount: 0,
      publishedAt: now,
      createdAt: now,
      updatedAt: now,
    }).run()
    db.insert(siteCrawlGraphLayouts).values({
      projectId,
      runId,
      attemptId,
      state: 'ready',
      layoutVersion: 'v1',
      totalNodes: 12,
      totalEdges: 0,
      totalTemplateEdges: 0,
      sampledNodes: 12,
      sampledEdges: 0,
      templateLinksExcluded: true,
      createdAt: now,
      updatedAt: now,
    }).run()
    for (let i = 0; i < 12; i++) {
      const nodeKey = `node-${i}`
      db.insert(siteCrawlPages).values({
        projectId,
        runId,
        attemptId,
        nodeKey,
        url: `https://example.com/page-${i}`,
        path: `/page-${i}`,
        parentPath: '/',
        depth: i === 0 ? 0 : 1,
        fetchState: 'fetched',
        indexabilityState: 'indexable',
        auditState: 'audited',
        auditScore: 90,
        inventoryEligible: true,
        inboundUniqueEdges: 0,
        outboundUniqueEdges: 0,
        linkScoreNormalized: 0.5,
        createdAt: now,
        updatedAt: now,
      }).run()
      db.insert(siteCrawlGraphNodes).values({
        projectId,
        runId,
        attemptId,
        nodeKey,
        sampleRank: i,
        x: i * 10,
        y: i * 5,
        createdAt: now,
        updatedAt: now,
      }).run()
    }
    await app.ready()

    try {
      const first = await app.inject({
        method: 'GET',
        url: '/api/v1/projects/graph-cache/agent-readiness/graph',
        headers: { 'accept-encoding': 'gzip' },
      })
      expect(first.statusCode).toBe(200)
      expect(first.headers['content-encoding']).toBe('gzip')
      expect(String(first.headers.vary)).toContain('Accept-Encoding')
      const etag = String(first.headers.etag)
      expect(etag).toMatch(/^W\/"site-graph:/)

      const decoded = JSON.parse(zlib.gunzipSync(first.rawPayload).toString('utf8')) as { nodes: unknown[] }
      expect(decoded.nodes).toHaveLength(12)

      const second = await app.inject({
        method: 'GET',
        url: '/api/v1/projects/graph-cache/agent-readiness/graph',
        headers: { 'if-none-match': etag },
      })
      expect(second.statusCode).toBe(304)
      expect(second.body).toBe('')
    } finally {
      await app.close()
    }
  })
})
