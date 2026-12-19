import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { RunStatuses } from '@canonry/canonry-contracts'
import { createClient, gscCoverageSnapshots, gscSearchData, migrate, projects, runs } from '@canonry/canonry-db'
import { GoogleApiError, GoogleAuthError } from '@canonry/canonry-integration-google'
import type { CanonryConfig } from '../src/config.js'

const trackEvent = vi.hoisted(() => vi.fn())
const fetchSearchAnalyticsMock = vi.hoisted(() => vi.fn())
const inspectUrlMock = vi.hoisted(() => vi.fn())
const refreshAccessTokenMock = vi.hoisted(() => vi.fn())
const fetchAndParseSitemapMock = vi.hoisted(() => vi.fn())
const listSitemapsMock = vi.hoisted(() => vi.fn())

vi.mock('../src/telemetry.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/telemetry.js')>()),
  trackEvent,
}))
vi.mock('@canonry/canonry-integration-google', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@canonry/canonry-integration-google')>()),
  fetchSearchAnalytics: fetchSearchAnalyticsMock,
  // The sync also stores the sitemap list; these tests are about its outcome.
  listSitemaps: listSitemapsMock,
  inspectUrl: inspectUrlMock,
  refreshAccessToken: refreshAccessTokenMock,
}))
vi.mock('../src/sitemap-parser.js', () => ({ fetchAndParseSitemap: fetchAndParseSitemapMock }))
// Instant pacing and a five-URL budget, so a sweep, its retries and an over-budget sitemap run in milliseconds.
vi.mock('../src/gsc-inspect-paced.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/gsc-inspect-paced.js')>()
  return {
    ...actual,
    INSPECT_SWEEP_MAX_URLS: 5,
    inspectUrlsPaced: ((urls, callbacks, deps) =>
      actual.inspectUrlsPaced(urls, callbacks, { ...deps, sleep: async () => {}, jitter: () => 0 })) as typeof actual.inspectUrlsPaced,
  }
})

const { executeGscSync } = await import('../src/gsc-sync.js')
const { executeInspectSitemap } = await import('../src/gsc-inspect-sitemap.js')
const { SyncRunStopped } = await import('../src/sync-claim.js')

const DOMAIN = 'harborline.example.com'
const PROPERTY = 'sc-domain:harborline.example.com'
const NOW = '2026-10-09T12:00:00.000Z'

function setup(options: { trigger?: 'manual' | 'scheduled'; kind?: 'gsc-sync' | 'inspect-sitemap' } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-gsc-outcome-test-'))
  onTestFinished(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
  const db = createClient(path.join(tmpDir, 'test.db'))
  migrate(db)
  db.insert(projects).values({
    id: 'proj_gsc', name: 'harborline', displayName: 'Harborline', canonicalDomain: DOMAIN,
    country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW,
  }).run()
  db.insert(runs).values({
    id: 'run_1', projectId: 'proj_gsc', kind: options.kind ?? 'gsc-sync', status: 'queued',
    trigger: options.trigger ?? 'manual', createdAt: NOW,
  }).run()
  return db
}

function config(connection: { propertyId?: string | null; tokenExpiresAt?: string } = {}): CanonryConfig {
  return {
    google: {
      clientId: 'cid',
      clientSecret: 'csec',
      connections: [{
        domain: DOMAIN,
        connectionType: 'gsc',
        accessToken: 'tok',
        refreshToken: 'rt',
        tokenExpiresAt: connection.tokenExpiresAt ?? new Date(Date.now() + 3_600_000).toISOString(),
        propertyId: connection.propertyId === undefined ? PROPERTY : connection.propertyId,
        scopes: [],
        createdAt: NOW,
        updatedAt: NOW,
      }],
    },
  } as unknown as CanonryConfig
}

function searchRow(page: string) {
  return { keys: ['harborline coatings', page, 'usa', 'DESKTOP', '2026-10-01'], clicks: 3, impressions: 40, ctr: 0.075, position: 4.2 }
}

function featureCompleted() {
  const calls = trackEvent.mock.calls.filter((call) => call[0] === 'feature.completed')
  expect(calls).toHaveLength(1)
  return calls[0]!.slice(1)
}

beforeEach(() => {
  trackEvent.mockReset()
  fetchSearchAnalyticsMock.mockReset()
  inspectUrlMock.mockReset()
  refreshAccessTokenMock.mockReset()
  fetchAndParseSitemapMock.mockReset()
  listSitemapsMock.mockReset()
  listSitemapsMock.mockResolvedValue([])
})

it.each([
  ['gsc-sync', executeGscSync],
  ['inspect-sitemap', executeInspectSitemap],
] as const)('%s discards a refresh after reauthorization and resumes with the current grant', async (kind, execute) => {
  const db = setup({ kind })
  const settings = config({ tokenExpiresAt: '2020-01-01T00:00:00Z' })
  const saveConfigPatch = vi.fn()
  const pending = Promise.withResolvers<{ access_token: string; expires_in: number }>()
  refreshAccessTokenMock.mockReturnValueOnce(pending.promise)
  fetchSearchAnalyticsMock.mockResolvedValue([])
  fetchAndParseSitemapMock.mockResolvedValue(['https://harborline.example.com/'])
  inspectUrlMock.mockResolvedValue({ inspectionResult: { indexStatusResult: { verdict: 'PASS' } } })
  const run = execute(db, 'run_1', 'proj_gsc', { config: settings, saveConfigPatch })
  const entry = settings.google!.connections![0]!
  settings.google!.connections![0] = { ...entry, grantId: 'new-grant', accessToken: 'new-token', tokenExpiresAt: '2099-01-01T00:00:00Z' }
  pending.resolve({ access_token: 'stale', expires_in: 3600 })
  await expect(run).rejects.toMatchObject({ code: 'OPERATION_IN_PROGRESS' })
  expect(saveConfigPatch).not.toHaveBeenCalled()
  expect(fetchSearchAnalyticsMock).not.toHaveBeenCalled()
  expect(fetchAndParseSitemapMock).not.toHaveBeenCalled()
  expect(db.select().from(runs).get()).toMatchObject({ status: 'failed' })
  db.insert(runs).values({ id: 'run_2', projectId: 'proj_gsc', kind, status: 'queued', trigger: 'manual', createdAt: NOW }).run()
  await execute(db, 'run_2', 'proj_gsc', { config: settings, saveConfigPatch })
  const calls = [...fetchSearchAnalyticsMock.mock.calls, ...inspectUrlMock.mock.calls]
  expect(calls[0]?.[0]).toBe('new-token')
  expect(refreshAccessTokenMock).toHaveBeenCalledOnce()
})

describe('search_console sync outcome', () => {
  it('keeps the replacement Search Console data when a cancelled request returns late', async () => {
    const db = setup({ trigger: 'scheduled' })
    const settings = config()
    const pending = Promise.withResolvers<ReturnType<typeof searchRow>[]>()
    const requested = Promise.withResolvers<string>()
    fetchSearchAnalyticsMock.mockImplementationOnce((_token: string, _property: string, opts: { endDate: string }) => {
      requested.resolve(opts.endDate)
      return pending.promise
    })
    const work = executeGscSync(db, 'run_1', 'proj_gsc', { config: settings })
    const date = await Promise.race([requested.promise, work.then(() => { throw new Error('The expected Search Console request did not start') })])
    const finishedAt = new Date().toISOString()
    db.update(runs).set({ status: RunStatuses.cancelled, finishedAt }).where(eq(runs.id, 'run_1')).run()
    db.insert(runs).values({
      id: 'run_2', projectId: 'proj_gsc', kind: 'gsc-sync', status: 'queued', trigger: 'manual', createdAt: finishedAt,
    }).run()
    const old = searchRow('https://harborline.example.com/decks')
    const replacement = searchRow('https://harborline.example.com/patios')
    old.keys[4] = date
    replacement.keys[4] = date
    fetchSearchAnalyticsMock.mockImplementation(async (_token: string, _property: string, opts: { dimensions?: string[] }) =>
      opts.dimensions ? [] : [replacement])
    await expect(executeGscSync(db, 'run_2', 'proj_gsc', { config: settings })).resolves.toBe(true)
    const calls = fetchSearchAnalyticsMock.mock.calls.length

    pending.resolve([old])
    await expect(work).resolves.toBe(false)
    expect(fetchSearchAnalyticsMock).toHaveBeenCalledTimes(calls)
    expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({
      status: RunStatuses.cancelled, finishedAt, syncSummary: null,
    })
    expect(db.select().from(gscSearchData).all()).toMatchObject([{ page: replacement.keys[1], date, syncRunId: 'run_2' }])
    expect(db.select().from(gscCoverageSnapshots).all()).toMatchObject([{ syncRunId: 'run_2' }])
    // Each sync reports one outcome: the replacement's success, then the cancelled one.
    expect(trackEvent.mock.calls.filter(([event]) => event === 'feature.completed').map(([, props]) => props)).toEqual([
      expect.objectContaining({ status: 'succeeded' }),
      expect.objectContaining({ status: 'cancelled', reasonCode: 'CANCELLED_BY_USER' }),
    ])
  })

  it('reports rows and distinct pages after the sync is saved', async () => {
    const db = setup()
    fetchSearchAnalyticsMock.mockImplementation(async (_token: string, _property: string, opts: { dimensions?: string[] }) =>
      opts.dimensions ? [] : [searchRow('https://harborline.example.com/'), searchRow('https://harborline.example.com/'), searchRow('https://harborline.example.com/decks')])

    await executeGscSync(db, 'run_1', 'proj_gsc', { config: config() })

    expect(featureCompleted()).toEqual([
      {
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'search_console', operation: 'sync', trigger: 'manual', status: 'succeeded',
        durationBucket: 'under_1s', counts: { rows: 3, urls: 2 },
      },
      undefined,
    ])
  })

  it('reports nothing for a sync cancelled before it started, and one outcome for the next sync', async () => {
    const db = setup()
    db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: NOW }).where(eq(runs.id, 'run_1')).run()
    fetchSearchAnalyticsMock.mockImplementation(async (_token: string, _property: string, opts: { dimensions?: string[] }) =>
      opts.dimensions ? [] : [searchRow('https://harborline.example.com/')])
    await expect(executeGscSync(db, 'run_1', 'proj_gsc', { config: config() })).resolves.toBe(false)
    expect(fetchSearchAnalyticsMock).not.toHaveBeenCalled()
    expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({ status: RunStatuses.cancelled, startedAt: null, finishedAt: NOW })
    expect(trackEvent.mock.calls.filter((call) => call[0] === 'feature.completed')).toEqual([])

    // The same sync, queued and not cancelled, reports its one outcome.
    db.insert(runs).values({ id: 'run_2', projectId: 'proj_gsc', kind: 'gsc-sync', status: 'queued', trigger: 'manual', createdAt: NOW }).run()
    await expect(executeGscSync(db, 'run_2', 'proj_gsc', { config: config() })).resolves.toBe(true)
    expect(featureCompleted()).toEqual([expect.objectContaining({ status: 'succeeded' }), undefined])
  })

  it('reports a sync whose request fails after a cancel as cancelled, not failed', async () => {
    const db = setup()
    fetchSearchAnalyticsMock.mockImplementation(async () => {
      db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: NOW }).where(eq(runs.id, 'run_1')).run()
      throw new GoogleApiError('GSC API error (403): no access', 403)
    })
    await expect(executeGscSync(db, 'run_1', 'proj_gsc', { config: config() })).resolves.toBe(false)
    expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({ status: RunStatuses.cancelled, finishedAt: NOW, error: null })
    expect(featureCompleted()).toEqual([
      expect.objectContaining({ status: 'cancelled', reasonCode: 'CANCELLED_BY_USER' }), { errorCode: 'CANCELLED_BY_USER' },
    ])
  })

  // The sitemap list's write rechecks the run (answers), and a failed list is
  // logged and skipped, so the completed write is what finds the cancel (fails).
  it.each(['answers', 'fails'] as const)('reports a sync cancelled while Google lists its sitemaps as cancelled, once, when the list %s', async (answer) => {
    const db = setup()
    fetchSearchAnalyticsMock.mockImplementation(async (_token: string, _property: string, opts: { dimensions?: string[] }) =>
      opts.dimensions ? [] : [searchRow('https://harborline.example.com/')])
    listSitemapsMock.mockImplementationOnce(async () => {
      db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: NOW }).where(eq(runs.id, 'run_1')).run()
      if (answer === 'fails') throw new GoogleApiError('GSC API error (500): backend error', 500)
      return [{ path: 'https://harborline.example.com/sitemap.xml' }]
    })
    await expect(executeGscSync(db, 'run_1', 'proj_gsc', { config: config() })).resolves.toBe(false)
    expect(listSitemapsMock).toHaveBeenCalledOnce()
    expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({ status: RunStatuses.cancelled, finishedAt: NOW, error: null })
    expect(db.select().from(gscCoverageSnapshots).all()).toEqual([])
    expect(featureCompleted()).toEqual([
      expect.objectContaining({ status: 'cancelled', reasonCode: 'CANCELLED_BY_USER' }), { errorCode: 'CANCELLED_BY_USER' },
    ])
  })

  it.each([0, 1, 2])('stops paging Search Console once its run is cancelled during request %i of 3', async (cancelAt) => {
    const db = setup()
    let call = 0
    // What the check before the cancelled request's next page did. The sync
    // catches whatever the request throws, so this is asserted after the run.
    let nextPage: unknown = 'never checked'
    fetchSearchAnalyticsMock.mockImplementation(async (_token: string, _property: string, opts: { dimensions?: string[]; beforeRequest?: () => void }) => {
      if (!opts.beforeRequest) throw new Error('Each Search Console request must check its run before every page')
      opts.beforeRequest()
      if (call++ === cancelAt) {
        db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: NOW }).where(eq(runs.id, 'run_1')).run()
        try {
          opts.beforeRequest()
          nextPage = 'requested'
        } catch (err) {
          nextPage = err
          throw err
        }
      }
      return opts.dimensions ? [] : [searchRow('https://harborline.example.com/')]
    })
    await expect(executeGscSync(db, 'run_1', 'proj_gsc', { config: config() })).resolves.toBe(false)
    expect(nextPage).toBeInstanceOf(SyncRunStopped)
    expect(fetchSearchAnalyticsMock).toHaveBeenCalledTimes(cancelAt + 1)
    expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({ status: RunStatuses.cancelled, finishedAt: NOW })
    expect(featureCompleted()).toEqual([
      expect.objectContaining({ status: 'cancelled', reasonCode: 'CANCELLED_BY_USER' }), { errorCode: 'CANCELLED_BY_USER' },
    ])
  })

  it('reports a property with no search data as skipped', async () => {
    const db = setup({ trigger: 'scheduled' })
    fetchSearchAnalyticsMock.mockResolvedValue([])

    await executeGscSync(db, 'run_1', 'proj_gsc', { config: config() })

    expect(featureCompleted()).toEqual([
      {
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'search_console', operation: 'sync', trigger: 'scheduled', surface: 'system', status: 'skipped',
        reasonCode: 'NO_DATA', durationBucket: 'under_1s', counts: { rows: 0, urls: 0 },
      },
      { errorCode: 'NO_DATA' },
    ])
  })

  it('reports an unselected property, a revoked grant and a refused property by reason', async () => {
    const cases: Array<{ config: CanonryConfig; arrange?: () => void; reasonCode: string; errorName: string }> = [
      { config: config({ propertyId: null }), reasonCode: 'PROPERTY_NOT_FOUND', errorName: 'Error' },
      {
        config: config({ tokenExpiresAt: '2026-01-01T00:00:00.000Z' }),
        arrange: () => refreshAccessTokenMock.mockRejectedValue(new GoogleAuthError('Token refresh failed (400): invalid_grant')),
        reasonCode: 'INVALID_CREDENTIALS',
        errorName: 'GoogleAuthError',
      },
      {
        config: config(),
        arrange: () => fetchSearchAnalyticsMock.mockRejectedValue(new GoogleApiError('GSC API error (403): no access', 403)),
        reasonCode: 'PERMISSION_MISSING',
        errorName: 'GoogleApiError',
      },
    ]
    for (const testCase of cases) {
      trackEvent.mockReset()
      const db = setup()
      testCase.arrange?.()
      await expect(executeGscSync(db, 'run_1', 'proj_gsc', { config: testCase.config })).rejects.toThrow()
      expect(featureCompleted()).toEqual([
        {
          operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'search_console', operation: 'sync', trigger: 'manual', status: 'failed',
          reasonCode: testCase.reasonCode, errorName: testCase.errorName, durationBucket: 'under_1s',
        },
        { errorCode: testCase.reasonCode },
      ])
    }
  })
})

describe('search_console inspect outcome', () => {
  const urls = (count: number) => Array.from({ length: count }, (_, i) => `https://harborline.example.com/p${i}`)
  const indexed = { inspectionResult: { indexStatusResult: { verdict: 'PASS', indexingState: 'INDEXING_ALLOWED' } } }

  it('reports every sitemap URL inspected', async () => {
    const db = setup({ kind: 'inspect-sitemap', trigger: 'scheduled' })
    fetchAndParseSitemapMock.mockResolvedValue(urls(3))
    inspectUrlMock.mockResolvedValue(indexed)

    await executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config() })

    expect(featureCompleted()).toEqual([
      {
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'search_console', operation: 'inspect', trigger: 'scheduled', surface: 'system', status: 'succeeded',
        durationBucket: 'under_1s', counts: { urls: 3, failures: 0, skipped: 0 },
      },
      undefined,
    ])
  })

  it('reports URLs Google refused as partial with the refusal class', async () => {
    const db = setup({ kind: 'inspect-sitemap' })
    fetchAndParseSitemapMock.mockResolvedValue(urls(3))
    inspectUrlMock.mockImplementation(async (_token: string, url: string) => {
      if (url.endsWith('/p1')) throw new GoogleApiError('GSC API error (400): invalid url', 400)
      return indexed
    })

    await executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config() })

    expect(featureCompleted()).toEqual([
      {
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'search_console', operation: 'inspect', trigger: 'manual', status: 'partial', reasonCode: 'HTTP_4XX',
        errorName: 'GoogleApiError', durationBucket: 'under_1s', counts: { urls: 2, failures: 1, skipped: 0 },
      },
      { errorCode: 'HTTP_4XX' },
    ])
  })

  it('reports a sitemap past the daily inspection budget as partial on quota', async () => {
    const db = setup({ kind: 'inspect-sitemap' })
    fetchAndParseSitemapMock.mockResolvedValue(urls(6))
    inspectUrlMock.mockResolvedValue(indexed)

    await executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config() })

    expect(featureCompleted()).toEqual([
      {
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'search_console', operation: 'inspect', trigger: 'manual', status: 'partial', reasonCode: 'QUOTA_EXCEEDED',
        durationBucket: 'under_1s', counts: { urls: 5, failures: 0, skipped: 1 },
      },
      { errorCode: 'QUOTA_EXCEEDED' },
    ])
  })

  it('reports a throttled sweep the breaker stopped by the throttle, not the wrapper error', async () => {
    const db = setup({ kind: 'inspect-sitemap' })
    fetchAndParseSitemapMock.mockResolvedValue(urls(5))
    inspectUrlMock.mockRejectedValue(new GoogleApiError('Google API rate limit exceeded', 429))

    await expect(executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config() })).rejects.toThrow(/aborted/)

    expect(featureCompleted()).toEqual([
      {
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'search_console', operation: 'inspect', trigger: 'manual', status: 'failed', reasonCode: 'RATE_LIMITED',
        errorName: 'GoogleApiError', durationBucket: 'under_1s',
      },
      { errorCode: 'RATE_LIMITED' },
    ])
  })

  it('reports an empty sitemap as skipped for lack of data', async () => {
    const db = setup({ kind: 'inspect-sitemap' })
    fetchAndParseSitemapMock.mockResolvedValue([])

    await expect(executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config() })).rejects.toThrow(/No URLs/)

    expect(featureCompleted()).toEqual([
      {
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'search_console', operation: 'inspect', trigger: 'manual', status: 'skipped', reasonCode: 'NO_DATA',
        errorName: 'Error', durationBucket: 'under_1s',
      },
      { errorCode: 'NO_DATA' },
    ])
  })
})
