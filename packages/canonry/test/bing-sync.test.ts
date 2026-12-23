import { captureTelemetryEvents } from './helpers/capture-telemetry.js'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { BING_RECONNECT_ELSEWHERE, RunKinds, RunStatuses, RunTriggers } from '@canonry/canonry-contracts'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  bingCrawlStats,
  bingKeywordDemand,
  bingPageStats,
  bingQueryStats,
  bingSiteSnapshots,
  bingSitemaps,
  sitemapListSyncs,
  bingTrafficDaily,
  createClient,
  projects,
  queries,
  runs,
} from '@canonry/canonry-db'
import { BingApiError, __resetBingThrottleCooldownForTest } from '@canonry/canonry-integration-bing'
import { bingCredentialFor } from '../src/bing-config.js'
import { BING_KEYWORD_DEMAND_MAX_PER_SYNC, executeBingSync } from '../src/bing-sync.js'
import type { CanonryConfig } from '../src/config.js'

const trackEvent = captureTelemetryEvents()

// The integration package's fixtures are captured live Bing responses
// (anonymised), so the sync is exercised against Bing's real field names.
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../integration-bing/test/fixtures')
const fixture = (name: string): string => fs.readFileSync(path.join(FIXTURES, name), 'utf8')

const DOMAIN = 'harborline-coatings.example.com'
const instantSleep = async (): Promise<void> => {}

function buildConfig(siteUrl: string | null = `https://${DOMAIN}/`): CanonryConfig {
  return {
    apiUrl: 'http://localhost:4100',
    database: '/tmp/test.db',
    apiKey: 'cnry_test',
    bing: {
      connections: [{ domain: DOMAIN, apiKey: 'bing-sync-test-key', siteUrl, createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z' }],
    },
  }
}

type Responder = (method: string, url: URL, init: RequestInit) => { status: number; body: string } | undefined

/** Serves each Bing method from its fixture; `override` replaces individual methods. */
function mockBing(override: Responder = () => undefined): string[] {
  const calls: string[] = []
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input))
    const method = url.pathname.split('/').pop()!
    calls.push(method)
    const custom = override(method, url, init)
    if (custom) return new Response(custom.body, { status: custom.status })
    if (method === 'GetConnectedPages' || method === 'GetSiteRoles') {
      return new Response(fixture(`${method}.error.json`), { status: 400 })
    }
    return new Response(fixture(`${method}.json`), { status: 200 })
  }) as typeof globalThis.fetch
  return calls
}

describe('executeBingSync', () => {
  let db: ReturnType<typeof createClient>
  let projectId: string
  let originalFetch: typeof globalThis.fetch

  beforeAll(() => {
    db = createTestDatabase()
    projectId = crypto.randomUUID()
    const now = new Date().toISOString()
    db.insert(projects).values({
      id: projectId,
      name: 'harborline-coatings',
      displayName: 'Harborline Coatings',
      canonicalDomain: DOMAIN,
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
    db.insert(queries).values([
      { id: crypto.randomUUID(), projectId, query: 'garage floor coating', createdAt: now },
      { id: crypto.randomUUID(), projectId, query: 'epoxy contractor near me', createdAt: now },
    ]).run()
  })

  afterAll(() => {
    db.$client.close()
  })

  beforeEach(() => {
    originalFetch = globalThis.fetch
    __resetBingThrottleCooldownForTest()
    for (const table of [bingTrafficDaily, bingQueryStats, bingPageStats, bingCrawlStats, bingSitemaps, sitemapListSyncs, bingSiteSnapshots, bingKeywordDemand, runs]) {
      db.delete(table).run()
    }
  })

  afterEach(() => {
    globalThis.fetch = originalFetch
  })

  function queueRun(): string {
    const runId = crypto.randomUUID()
    db.insert(runs).values({ id: runId, projectId, kind: RunKinds['bing-sync'], status: RunStatuses.queued, trigger: RunTriggers.manual, createdAt: new Date().toISOString() }).run()
    return runId
  }

  function run(runId: string) {
    return db.select().from(runs).where(eq(runs.id, runId)).get()!
  }

  it('stores every section from the real response shapes and completes', async () => {
    mockBing()
    const runId = queueRun()
    await executeBingSync(db, runId, projectId, { config: buildConfig(), sleep: instantSleep })

    expect(run(runId)).toMatchObject({ status: RunStatuses.completed, error: null })
    expect(trackEvent.mock.calls.filter(([event]) => event === 'feature.completed')).toEqual([
      ['feature.completed', expect.objectContaining({ feature: 'bing', operation: 'sync', operationKind: 'data-refresh', status: 'succeeded', counts: { rows: 36, items: 7, attempts: 7, failures: 0, skipped: 0 }, diagnostics: { phase: 'persistence', remainingWork: 0 } }), undefined],
    ])

    const traffic = db.select().from(bingTrafficDaily).where(eq(bingTrafficDaily.projectId, projectId)).all()
    expect(traffic).toHaveLength(4)
    expect(traffic.find((row) => row.date === '2026-05-13')).toMatchObject({ clicks: 0, impressions: 1, syncRunId: runId })

    const queryRows = db.select().from(bingQueryStats).where(eq(bingQueryStats.projectId, projectId)).all()
    expect(queryRows).toHaveLength(3)
    // Bing sends AvgClickPosition -1 even on rows with clicks; it is stored as "no value".
    expect(queryRows.find((row) => row.query === 'example query 1')).toMatchObject({
      date: '2026-08-14', clicks: 71, impressions: 358, avgClickPosition: null, avgImpressionPosition: 5,
    })

    const pageRows = db.select().from(bingPageStats).where(eq(bingPageStats.projectId, projectId)).all()
    expect(pageRows.map((row) => row.page).sort()).toEqual(['https://example.com/', 'https://example.com/page-2/', 'https://example.com/page-3/'])

    const crawl = db.select().from(bingCrawlStats).where(eq(bingCrawlStats.projectId, projectId)).all()
    expect(crawl).toHaveLength(3)
    expect(crawl[0]).toMatchObject({ crawledPages: expect.any(Number), code2xx: expect.any(Number), inLinks: expect.any(Number) })

    const sitemaps = db.select().from(bingSitemaps).where(eq(bingSitemaps.projectId, projectId)).all()
    expect(sitemaps.map((row) => row.url)).toContain('https://example.com/sitemap_index.xml')
    expect(sitemaps.find((row) => row.url === 'https://example.com/sitemap_index.xml')).toMatchObject({
      type: 'Sitemap Index', status: 'Success', urlCount: 32, parentUrl: null, submittedAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/),
    })
    // The list counts as read, so an empty one would mean "Bing has none".
    expect(db.select().from(sitemapListSyncs).where(eq(sitemapListSyncs.projectId, projectId)).all()).toMatchObject([{ engine: 'bing', syncRunId: runId }])

    const snapshots = new Map(db.select().from(bingSiteSnapshots).where(eq(bingSiteSnapshots.projectId, projectId)).all().map((row) => [row.kind, row]))
    expect(snapshots.size).toBe(12)
    expect(snapshots.get('url-submission-quota')).toMatchObject({ status: 'ok', payload: { dailyQuota: 100, monthlyQuota: 2700 } })
    expect(snapshots.get('crawl-settings')?.payload).toMatchObject({ crawlBoostEnabled: false, crawlRate: expect.any(Array) })
    expect(snapshots.get('blocked-urls')).toMatchObject({ status: 'ok', payload: [] })
    // Owner-only reads with a delegated key are recorded, not failed.
    expect(snapshots.get('site-roles')).toMatchObject({ status: 'unauthorized', payload: null })
    expect(snapshots.get('connected-pages')).toMatchObject({ status: 'unauthorized' })

    const demand = db.select().from(bingKeywordDemand).where(eq(bingKeywordDemand.projectId, projectId)).all()
    expect(new Set(demand.map((row) => row.query))).toEqual(new Set(['garage floor coating', 'epoxy contractor near me']))
    expect(demand.every((row) => row.country === 'us' && row.language === 'en-US')).toBe(true)
    expect(demand.filter((row) => row.query === 'garage floor coating')).toHaveLength(3)
  })

  it('keeps the replacement Bing data when a cancelled traffic request returns late', async () => {
    const replacementCalls = mockBing()
    const replacementFetch = globalThis.fetch
    const pending = Promise.withResolvers<Response>()
    const requested = Promise.withResolvers<string>()
    globalThis.fetch = (input) => {
      requested.resolve(new URL(String(input)).pathname.split('/').pop()!)
      return pending.promise
    }

    const first = queueRun()
    const opts = { config: buildConfig(), sleep: instantSleep }
    const work = executeBingSync(db, first, projectId, opts)
    expect(await Promise.race([requested.promise, work])).toBe('GetRankAndTrafficStats')
    const finishedAt = new Date().toISOString()
    db.update(runs).set({ status: RunStatuses.cancelled, finishedAt }).where(eq(runs.id, first)).run()
    globalThis.fetch = replacementFetch

    const replacement = queueRun()
    await expect(executeBingSync(db, replacement, projectId, opts)).resolves.toBe(true)
    const calls = replacementCalls.length
    pending.resolve(new Response(fixture('GetRankAndTrafficStats.json'), { status: 200 }))
    await expect(work).resolves.toBe(false)

    expect(replacementCalls).toHaveLength(calls)
    expect(run(first)).toMatchObject({ status: RunStatuses.cancelled, finishedAt })
    // Each sync reports one outcome: the replacement's, then the cancelled one.
    expect(trackEvent.mock.calls.filter(([event]) => event === 'feature.completed').map(([, props]) => props)).toEqual([
      expect.objectContaining({ status: 'succeeded' }),
      expect.objectContaining({ status: 'cancelled', reasonCode: 'CANCELLED_BY_USER' }),
    ])
    const traffic = db.select().from(bingTrafficDaily).all()
    expect(traffic).toHaveLength(4)
    expect(new Set(traffic.map(row => row.syncRunId))).toEqual(new Set([replacement]))
  })

  it('reports nothing for a sync cancelled before it started, and one outcome for the next sync', async () => {
    const calls = mockBing()
    const cancelled = queueRun()
    const finishedAt = new Date().toISOString()
    db.update(runs).set({ status: RunStatuses.cancelled, finishedAt }).where(eq(runs.id, cancelled)).run()
    await expect(executeBingSync(db, cancelled, projectId, { config: buildConfig(), sleep: instantSleep })).resolves.toBe(false)
    expect(calls).toEqual([])
    expect(run(cancelled)).toMatchObject({ status: RunStatuses.cancelled, startedAt: null, finishedAt })
    expect(trackEvent.mock.calls.filter(([event]) => event === 'feature.completed')).toEqual([])

    // The same sync, queued and not cancelled, reports its one outcome.
    await expect(executeBingSync(db, queueRun(), projectId, { config: buildConfig(), sleep: instantSleep })).resolves.toBe(true)
    expect(trackEvent.mock.calls.filter(([event]) => event === 'feature.completed').map(([, props]) => props)).toEqual([
      expect.objectContaining({ status: 'succeeded' }),
    ])
  })

  it('upserts on a re-sync and drops a sitemap Bing stopped listing', async () => {
    mockBing()
    await executeBingSync(db, queueRun(), projectId, { config: buildConfig(), sleep: instantSleep })
    const before = db.select().from(bingSitemaps).where(eq(bingSitemaps.projectId, projectId)).all().length

    const onlyIndex = JSON.stringify({ d: [JSON.parse(fixture('GetFeeds.json')).d[0]] })
    mockBing((method) => {
      if (method === 'GetFeeds') return { status: 200, body: onlyIndex }
      if (method === 'GetFeedDetails') return { status: 200, body: onlyIndex }
      return undefined
    })
    const second = queueRun()
    await executeBingSync(db, second, projectId, { config: buildConfig(), sleep: instantSleep })

    expect(db.select().from(bingTrafficDaily).where(eq(bingTrafficDaily.projectId, projectId)).all()).toHaveLength(4)
    expect(db.select().from(bingQueryStats).where(eq(bingQueryStats.projectId, projectId)).all()).toHaveLength(3)
    const after = db.select().from(bingSitemaps).where(eq(bingSitemaps.projectId, projectId)).all()
    expect(before).toBeGreaterThan(1)
    expect(after.map((row) => row.url)).toEqual(['https://example.com/sitemap_index.xml'])
    expect(after[0]!.syncRunId).toBe(second)
  })

  it('marks the run partial when one section fails and keeps the rest', async () => {
    mockBing((method) => (method === 'GetCrawlStats'
      ? { status: 400, body: '{"ErrorCode":8,"Message":"ERROR!!! InvalidParameter"}' }
      : undefined))
    const runId = queueRun()
    await executeBingSync(db, runId, projectId, { config: buildConfig(), sleep: instantSleep })

    expect(run(runId).status).toBe(RunStatuses.partial)
    expect(run(runId).error).toMatch(/crawl-stats/)
    expect(db.select().from(bingTrafficDaily).where(eq(bingTrafficDaily.projectId, projectId)).all()).toHaveLength(4)
    expect(db.select().from(bingCrawlStats).where(eq(bingCrawlStats.projectId, projectId)).all()).toHaveLength(0)
  })

  it('keeps the last good site setting when a later read fails', async () => {
    mockBing()
    await executeBingSync(db, queueRun(), projectId, { config: buildConfig(), sleep: instantSleep })
    const bingModule = await import('@canonry/canonry-integration-bing')
    // The client has exhausted its own retries. Later owner-only reads still
    // return ignored ErrorCode14 responses; they must not replace this cause.
    const upstreamFailure = new BingApiError('Bing API error (503): unavailable', 503)
    upstreamFailure.retryCount = 4
    const read = vi.spyOn(bingModule, 'getUrlSubmissionQuota').mockRejectedValue(upstreamFailure)
    try {
      await executeBingSync(db, queueRun(), projectId, { config: buildConfig(), sleep: instantSleep })
    } finally {
      read.mockRestore()
    }

    const quota = db.select().from(bingSiteSnapshots).where(eq(bingSiteSnapshots.kind, 'url-submission-quota')).get()
    expect(quota).toMatchObject({ status: 'failed', payload: { dailyQuota: 100, monthlyQuota: 2700 } })
    expect(quota?.error).toMatch(/503/)
    // The partial site section still saved twelve status/payload records;
    // telemetry must count them alongside the other eighteen refreshed rows.
    expect(trackEvent.mock.calls.filter(([event]) => event === 'feature.completed').at(-1)).toEqual([
      'feature.completed',
      expect.objectContaining({ status: 'partial', reasonCode: 'HTTP_5XX', operationKind: 'data-refresh', counts: { rows: 30, items: 7, attempts: 6, failures: 1, skipped: 1 }, diagnostics: { phase: 'provider-request', httpStatus: 503, retryCount: 4, remainingWork: 1 } }),
      { errorCode: 'HTTP_5XX' },
    ])
  })

  it.each([
    { context: 'an ignored owner-only response', earlierFailure: false },
    { context: 'an earlier 503 followed by successful reads', earlierFailure: true },
  ])('reports a later SQLite write failure after $context', async ({ earlierFailure }) => {
    mockBing((method) => {
      if (method === 'GetSiteRoles' || (earlierFailure && method === 'GetConnectedPages')) {
        return { status: 200, body: '{"d":[]}' }
      }
      return undefined
    })
    const bingModule = await import('@canonry/canonry-integration-bing')
    const upstreamFailure = new BingApiError('Bing API error (503): unavailable', 503)
    upstreamFailure.retryCount = 4
    const read = earlierFailure
      ? vi.spyOn(bingModule, 'getUrlSubmissionQuota').mockRejectedValue(upstreamFailure)
      : undefined
    // Fail the actual final snapshot insert after the preceding reads have
    // reached Bing and been stored. No mocked DB method chooses the outcome.
    db.run(sql`
      CREATE TRIGGER fail_bing_site_roles BEFORE INSERT ON bing_site_snapshots
      WHEN NEW.kind = 'site-roles'
      BEGIN SELECT RAISE(ABORT, 'site snapshot storage unavailable'); END
    `)
    const runId = queueRun()
    try {
      await executeBingSync(db, runId, projectId, { config: buildConfig(), sleep: instantSleep })
    } finally {
      db.run(sql`DROP TRIGGER fail_bing_site_roles`)
      read?.mockRestore()
    }

    expect(run(runId)).toMatchObject({ status: RunStatuses.partial, error: 'site: site snapshot storage unavailable' })
    expect(db.select().from(bingSiteSnapshots).where(eq(bingSiteSnapshots.projectId, projectId)).all()).toHaveLength(11)
    expect(trackEvent.mock.calls.filter(([event]) => event === 'feature.completed')).toEqual([
      ['feature.completed', expect.objectContaining({
        status: 'partial', reasonCode: 'UNKNOWN', errorName: 'SqliteError', operationKind: 'data-refresh',
        counts: { rows: 35, items: 7, attempts: 7, failures: 1, skipped: 0 },
        diagnostics: { phase: 'persistence', remainingWork: 1 },
      }), { errorCode: 'UNKNOWN' }],
    ])
  })

  it('stops calling Bing for the rest of the run once the account is throttled', async () => {
    // A throttle that outlasted the client's retries surfaces as a throttle
    // BingApiError; stub the first read so the test does not wait out real backoff.
    const bingModule = await import('@canonry/canonry-integration-bing')
    const upstreamFailure = new BingApiError('Bing API rate limit exceeded', 429, null, '120')
    upstreamFailure.retryCount = 4
    const spy = vi.spyOn(bingModule, 'getRankAndTrafficStats').mockRejectedValue(upstreamFailure)
    const calls = mockBing()
    const runId = queueRun()
    try {
      await executeBingSync(db, runId, projectId, { config: buildConfig(), sleep: instantSleep })
    } finally {
      spy.mockRestore()
    }

    // No later section reached Bing.
    expect(calls).toEqual([])
    expect(run(runId).status).toBe(RunStatuses.failed)
    expect(run(runId).error).toMatch(/throttled/i)
    expect(trackEvent.mock.calls.filter(([event]) => event === 'feature.completed')).toEqual([
      ['feature.completed', expect.objectContaining({ operationKind: 'data-refresh', errorName: 'BingApiError', counts: { rows: 0, items: 7, attempts: 1, failures: 1, skipped: 6 }, diagnostics: { phase: 'provider-request', httpStatus: 429, retryCount: 4, retryAfterBucket: '1m_to_5m', remainingWork: 7 } }), { errorCode: 'RATE_LIMITED' }],
    ])
  })

  it('renews a sign-in once per run, fails at once with the cause when it ends, and works after the next sign-in', async () => {
    const config = buildConfig()
    Object.assign(config.bing!, { clientId: 'client-id', clientSecret: 'client-secret' })
    delete config.bing!.connections![0]!.apiKey
    db.insert(projects).values({
      id: 'twin', name: 'twin', displayName: 'Twin', canonicalDomain: DOMAIN, country: 'US', language: 'en', createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
    }).run()
    onTestFinished(() => { db.delete(projects).where(eq(projects.id, 'twin')).run() })
    // Bing accepts only the last token it gave out, until the person takes the access back. `then` happens during a call to `at`.
    const bing = { at: undefined as string | undefined, then: () => {}, ended: false, token: '' }
    const takeBack = () => { bing.ended = true }
    const calls = mockBing((method, url, init) => {
      if (method === bing.at) bing.then()
      if (method === 'token') {
        if (bing.ended) return { status: 400, body: '{"error":"invalid_grant"}' }
        bing.token = `${new URLSearchParams(String(init.body)).get('refresh_token')}-access`
        return { status: 200, body: JSON.stringify({ access_token: bing.token, token_type: 'bearer', expires_in: 3599 }) }
      }
      const accepted = !bing.ended && !url.searchParams.has('apikey') && new Headers(init.headers).get('authorization') === `Bearer ${bing.token}`
      return accepted ? undefined : { status: 400, body: '{"ErrorCode":18,"Message":"ERROR!!! InvalidToken"}' }
    })
    const save = vi.fn((change: (draft: CanonryConfig) => unknown) => change(config))
    const lastOutcome = () => trackEvent.mock.calls.filter(([event]) => event === 'feature.completed').at(-1)
    const failedFor = (reasonCode: string) => ['feature.completed', expect.objectContaining({ status: 'failed', reasonCode }), { errorCode: reasonCode }]
    /** Signs in, and queues a run for when the access token has run out. */
    const signIn = (grantId: string, at?: string, then = takeBack) => {
      Object.assign(bing, { at, then, ended: false })
      calls.length = 0
      config.bing!.connections![0]!.oauth = {
        grantId, accountKey: 'account', accessToken: 'old', refreshToken: `${grantId}-refresh`, tokenExpiresAt: '2026-01-01T01:00:00Z',
      }
      return { runId: queueRun(), before: structuredClone(config.bing!.connections![0]!) }
    }
    const sync = (runId: string) => executeBingSync(db, runId, projectId, {
      config, getCredential: project => bingCredentialFor(db, config, project, save), sleep: instantSleep,
    })

    // One end in each part of a run that carries on after other failures, for each project that can have
    // made the connection. Only that one may connect again, unless it is gone.
    const again = 'Sign in again. From the CLI: `canonry bing connect harborline-coatings --sign-in`.'
    for (const [index, { method, madeBy, repair }] of [
      { method: 'GetPageStats', madeBy: projectId, repair: again },
      { method: 'GetCrawlSettings', madeBy: 'deleted-project', repair: again },
      { method: 'GetKeywordStats', madeBy: 'twin', repair: BING_RECONNECT_ELSEWHERE },
    ].entries()) {
      config.bing!.connections![0]!.createdByProjectId = madeBy
      const { runId, before } = signIn(`grant-${index}`, method)
      await expect(sync(runId)).rejects.toThrow('The Bing sign-in ended.')

      expect(calls.filter(call => call === 'token')).toHaveLength(2)
      expect(calls.slice(-2)).toEqual([method, 'token'])
      expect(run(runId)).toMatchObject({ status: RunStatuses.failed, error: `The Bing sign-in ended. ${repair}` })
      expect(lastOutcome()).toEqual(failedFor('INVALID_CREDENTIALS'))
      // What the run read before that stays, and so do the site and the connection.
      expect(new Set(db.select().from(bingTrafficDaily).all().map(row => row.syncRunId))).toEqual(new Set([runId]))
      expect(config.bing!.connections).toEqual([
        { ...before, oauth: { ...before.oauth, accessToken: `grant-${index}-refresh-access`, tokenExpiresAt: expect.any(String) } },
      ])
      expect(save).toHaveBeenCalledTimes(index + 1)
    }

    // Somebody connects an API key or disconnects meanwhile. Every later call would fail for that, so none goes out.
    const connection = { ...config.bing!.connections![0]!, oauth: undefined }
    for (const changed of [[{ ...connection, apiKey: 'newer-key' }], []]) {
      config.bing!.connections = [{ ...connection }]
      const { runId } = signIn('grant-3', 'GetPageStats', () => { config.bing!.connections = changed })
      await expect(sync(runId)).rejects.toThrow('The Bing connection changed while Canonry was using it.')
      expect(calls.at(-1)).toBe('GetPageStats')
      expect(run(runId)).toMatchObject({ status: RunStatuses.failed, error: 'The Bing connection changed while Canonry was using it. Try again.' })
      expect(lastOutcome()).toEqual(failedFor('OPERATION_IN_PROGRESS'))
      expect(config.bing!.connections).toBe(changed)
    }
    config.bing!.connections = [{ ...connection }]

    // Tokens that cannot be saved are not used: the next start would not have them.
    const unsaved = signIn('grant-4')
    save.mockImplementation(() => { throw new Error('EROFS: read-only file system') })
    await expect(sync(unsaved.runId)).rejects.toThrow('Canonry could not save the renewed Bing sign-in.')
    expect(run(unsaved.runId)).toMatchObject({ status: RunStatuses.failed, error: expect.stringContaining('Make sure that the server can write its config.yaml') })
    expect(lastOutcome()).toEqual(failedFor('INTERNAL'))
    expect(calls).toEqual(['token'])
    expect(config.bing!.connections).toEqual([unsaved.before])
    save.mockReset()

    // A record that lost a part of its sign-in, by hand say, is no connection.
    for (const part of ['grantId', 'accountKey', 'refreshToken'] as const) {
      const { runId } = signIn('grant-5')
      config.bing!.connections![0]!.oauth![part] = ''
      await expect(sync(runId)).rejects.toThrow('No Bing connection found for this project.')
      expect(calls).toEqual([])
    }

    const { runId } = signIn('grant-6')
    await expect(sync(runId)).resolves.toBe(true)
    expect(run(runId)).toMatchObject({ status: RunStatuses.completed, error: null })
    expect(calls.filter(call => call === 'token')).toHaveLength(1)
    expect(save).toHaveBeenCalledOnce()
  })

  it('refreshes keyword demand only for queries not read in the last week, and is no success of a sync with none due', async () => {
    const now = new Date('2026-11-04T12:00:00Z')
    db.insert(bingKeywordDemand).values({
      id: crypto.randomUUID(), projectId, query: 'garage floor coating', country: 'us', language: 'en-US',
      date: '2026-10-25', impressions: 10, broadImpressions: 20, syncRunId: null, syncedAt: '2026-11-01T00:00:00Z',
    }).run()
    const asked: string[] = []
    let answer: (method: string) => ReturnType<Responder> = () => undefined
    mockBing((method, url) => {
      if (method === 'GetKeywordStats') asked.push(url.searchParams.get('q') ?? '')
      return answer(method)
    })
    const sync = async () => {
      const runId = queueRun()
      await executeBingSync(db, runId, projectId, { config: buildConfig(), sleep: instantSleep, now: () => now })
      return run(runId)
    }
    await sync()
    expect(asked).toEqual(['epoxy contractor near me'])
    expect(BING_KEYWORD_DEMAND_MAX_PER_SYNC).toBeGreaterThan(0)

    // Both queries are read now, so each later sync asks Bing for the other six sections only.
    // A partial run passes for a success, so one that stored no answer at all has to be failed.
    const invalid = { status: 400, body: '{"ErrorCode":8,"Message":"ERROR!!! InvalidParameter"}' }
    const notAuthorized = { status: 400, body: fixture('GetSiteRoles.error.json') }
    const traffic = (days: string) => (method: string) => (method === 'GetRankAndTrafficStats' ? { status: 200, body: `{"d":[${days}]}` } : invalid)
    db.run(sql`
      CREATE TRIGGER refuse_bing_traffic BEFORE INSERT ON bing_traffic_daily WHEN NEW.clicks = 99
      BEGIN SELECT RAISE(ABORT, 'database or disk is full'); END
    `)
    onTestFinished(() => { db.run(sql`DROP TRIGGER refuse_bing_traffic`) })
    for (const { bing, answers, status, outcome, rows, failures } of [
      { bing: 'fails every read', answers: () => invalid, status: RunStatuses.failed, outcome: 'failed', rows: 12, failures: 6 },
      // It refuses the owner's settings to other accounts, which is no failure. Here it refuses the whole site.
      { bing: 'refuses the account', answers: () => notAuthorized, status: RunStatuses.failed, outcome: 'failed', rows: 12, failures: 5 },
      {
        bing: 'gives an answer that cannot be stored', answers: traffic('{"Date":"/Date(1762214400000-0800)/","Clicks":99,"Impressions":100}'),
        status: RunStatuses.failed, outcome: 'failed', rows: 12, failures: 6,
      },
      // An empty list is an answer: a new site has no traffic yet.
      { bing: 'answers one section', answers: traffic(''), status: RunStatuses.partial, outcome: 'partial', rows: 12, failures: 5 },
      // The settings section failed, and still stored the one it could read.
      {
        bing: 'answers one setting', answers: (method: string) => (method === 'GetCrawlSettings' ? undefined : invalid),
        status: RunStatuses.partial, outcome: 'partial', rows: 12, failures: 6,
      },
      { bing: 'is back', answers: () => undefined, status: RunStatuses.completed, outcome: 'succeeded', rows: 30, failures: 0 },
    ]) {
      answer = answers
      expect(await sync(), bing).toMatchObject({ status, error: failures === 0 ? null : expect.stringContaining('sitemaps: ') })
      expect(trackEvent.mock.calls.filter(([event]) => event === 'feature.completed').at(-1)?.[1], bing).toMatchObject({
        status: outcome, counts: { rows, items: 7, attempts: 6, failures, skipped: 1 },
        diagnostics: { remainingWork: failures, ...(failures > 0 ? { phase: 'provider-request', httpStatus: 400 } : {}) },
      })
    }
    expect(asked).toEqual(['epoxy contractor near me'])
  })

  it('fails the run with the setup step when no site is selected', async () => {
    const calls = mockBing()
    const runId = queueRun()
    await expect(executeBingSync(db, runId, projectId, { config: buildConfig(null), sleep: instantSleep })).rejects.toThrow(/set-site/)
    expect(run(runId)).toMatchObject({ status: RunStatuses.failed })
    expect(calls).toHaveLength(0)
  })
})
