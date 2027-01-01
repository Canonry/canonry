import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { and, eq, inArray } from 'drizzle-orm'
import { RunStatuses, serializeRunError } from '@canonry/canonry-contracts'
import { enablePage, googleApiOff, GOOGLE_SIGN_IN_ENDED, SEARCH_CONSOLE_API } from '../../contracts/test/fixtures/google-refusals.js'
import { createTestDatabase } from '../../db/test/fixture.js'
import { gscCoverageSnapshots, gscDailyTotals, gscDataWatermarks, gscQueryDailyTotals, gscReportBreakdowns, gscSearchData, gscSurfaceDailyTotals, gscUrlInspections, projects, runs } from '@canonry/canonry-db'
import { GoogleApiError, GoogleAuthError } from '@canonry/canonry-integration-google'
import type { CanonryConfig } from '../src/config.js'
import { addLogListener, type LogEntry } from '../src/logger.js'

const trackEvent = vi.hoisted(() => vi.fn())
const fetchSearchAnalyticsMock = vi.hoisted(() => vi.fn())
const fetchGscReportMock = vi.hoisted(() => vi.fn())
const fetchGscReportBreakdownMock = vi.hoisted(() => vi.fn())
const inspectUrlMock = vi.hoisted(() => vi.fn())
const refreshAccessTokenMock = vi.hoisted(() => vi.fn())
const fetchAndParseSitemapMock = vi.hoisted(() => vi.fn())
const listSitemapsMock = vi.hoisted(() => vi.fn())
const fetchSiteUrlMock = vi.hoisted(() => vi.fn(async (_url: string) => new Response('', { status: 404 })))
/** Every wait a sweep asks for (each rate slot, each retry backoff), and a worker count a test can pin. */
const paced = vi.hoisted(() => ({ waits: [] as number[], concurrency: undefined as number | undefined }))

vi.mock('../src/telemetry.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/telemetry.js')>()),
  trackEvent,
}))
vi.mock('@canonry/canonry-integration-google', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@canonry/canonry-integration-google')>()),
  fetchSearchAnalytics: fetchSearchAnalyticsMock,
  // The sync also stores the days of Google's other reports and the sitemap list; these tests are about its outcome.
  fetchGscReport: fetchGscReportMock,
  fetchGscReportBreakdown: fetchGscReportBreakdownMock,
  listSitemaps: listSitemapsMock,
  inspectUrl: inspectUrlMock,
  refreshAccessToken: refreshAccessTokenMock,
}))
vi.mock('../src/sitemap-parser.js', () => ({ fetchAndParseSitemap: fetchAndParseSitemapMock }))
// The sweep also reads each page of the site, whose host does not resolve. A test that gives it no page gets a 404.
vi.mock('../src/sitemap-fetch.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/sitemap-fetch.js')>()
  const fetchSiteUrl: typeof actual.fetchSiteUrl = (url, ...rest) => url.includes('.example.com') ? fetchSiteUrlMock(url) : actual.fetchSiteUrl(url, ...rest)
  return { ...actual, fetchSiteUrl }
})
// Instant pacing and a five-URL budget, so a sweep, its retries and an over-budget sitemap run in milliseconds.
vi.mock('../src/gsc-inspect-paced.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/gsc-inspect-paced.js')>()
  return {
    ...actual,
    INSPECT_SWEEP_MAX_URLS: 5,
    inspectUrlsPaced: ((urls, callbacks, deps) => actual.inspectUrlsPaced(urls, callbacks, {
      ...deps,
      sleep: async (ms: number) => {
        paced.waits.push(ms)
      },
      jitter: () => 0,
      concurrency: paced.concurrency ?? deps.concurrency,
    })) as typeof actual.inspectUrlsPaced,
  }
})

const { executeGscSync } = await import('../src/gsc-sync.js')
const { executeInspectSitemap } = await import('../src/gsc-inspect-sitemap.js')
const { SyncRunStopped } = await import('../src/sync-claim.js')
const { INSPECT_BASE_DELAY_MS } = await import('../src/gsc-inspect-paced.js')

const DOMAIN = 'harborline.example.com'
const PROPERTY = 'sc-domain:harborline.example.com'
const NOW = '2026-10-09T12:00:00.000Z'

function setup(options: { trigger?: 'manual' | 'scheduled'; kind?: 'gsc-sync' | 'inspect-sitemap' } = {}) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-gsc-outcome-test-'))
  onTestFinished(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
  const db = createTestDatabase(path.join(tmpDir, 'test.db'))
  onTestFinished(() => { db.$client.close() })
  // Two projects of one domain, which share its connection.
  for (const [id, name] of [['proj_gsc', 'harborline'], ['another-project', 'sibling']] as const) db.insert(projects).values({
    id, name, displayName: name, canonicalDomain: DOMAIN,
    country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW,
  }).run()
  db.insert(runs).values({
    id: 'run_1', projectId: 'proj_gsc', kind: options.kind ?? 'gsc-sync', status: 'queued',
    trigger: options.trigger ?? 'manual', createdAt: NOW,
  }).run()
  return db
}

function config(connection: { propertyId?: string | null; tokenExpiresAt?: string; madeBy?: string } = {}): CanonryConfig {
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
        createdByProjectId: connection.madeBy,
        scopes: [],
        createdAt: NOW,
        updatedAt: NOW,
      }],
    },
  } as unknown as CanonryConfig
}

/** What the client throws while the Search Console API is off, and what the run then says. */
const apiOff = () => new GoogleApiError(`GSC API error (403): ${JSON.stringify(googleApiOff(SEARCH_CONSOLE_API))}`, 403)
const API_OFF = 'The Google Search Console API is not enabled for your Google Cloud project (project 123456789). '
  + `Enable it on this page, wait a few minutes, then try again: ${enablePage(SEARCH_CONSOLE_API.service)}`

/** What the refresh throws after the sign-in ended, and what a run of each project on the domain then says. */
const signInEnded = () => new GoogleAuthError(
  `Token refresh failed (400): ${GOOGLE_SIGN_IN_ENDED.error}: ${GOOGLE_SIGN_IN_ENDED.error_description}`, undefined, GOOGLE_SIGN_IN_ENDED.error,
)
const SIGN_IN_ENDED = [
  { madeBy: 'proj_gsc', stored: 'The Google sign-in ended. Reconnect Google Search Console from the project. From the CLI: `canonry google connect harborline`. The saved data and property stay.' },
  {
    madeBy: 'another-project',
    stored: 'The Google sign-in ended. Reconnect Google Search Console from the project that made the connection, which is another project with this domain. '
      + 'From the CLI: `canonry google connect <project>`. The saved data and property stay.',
  },
]

function searchRow(page: string) {
  return { keys: ['harborline coatings', page, 'usa', 'DESKTOP', '2026-10-01'], clicks: 3, impressions: 40, ctr: 0.075, position: 4.2 }
}

/** Google's report for one day. */
const oneDay = () => ({ rows: [{ keys: ['2026-10-01'], clicks: 1, impressions: 9, ctr: 1 / 9 }] })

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
  fetchGscReportMock.mockReset()
  fetchGscReportMock.mockResolvedValue(oneDay())
  fetchGscReportBreakdownMock.mockReset()
  fetchGscReportBreakdownMock.mockResolvedValue([])
  listSitemapsMock.mockReset()
  listSitemapsMock.mockResolvedValue([])
  paced.waits.length = 0
  paced.concurrency = undefined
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

it.each([
  ['gsc-sync', executeGscSync],
  ['inspect-sitemap', executeInspectSitemap],
] as const)('%s passes its run check to the token refresh, which refuses once the run is cancelled', async (kind, execute) => {
  const db = setup({ kind })
  const saveConfigPatch = vi.fn()
  let refusal: unknown
  refreshAccessTokenMock.mockImplementationOnce(async (_client: unknown, _refreshToken: string, options?: { beforeRequest?: () => void }) => {
    // The client runs this check before each attempt, a retry included
    // (oauth.test.ts). Here the mock calls it as the client would: once while
    // the run is running, which passes, and again after the cancel, which
    // refuses.
    options?.beforeRequest?.()
    db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: NOW }).where(eq(runs.id, 'run_1')).run()
    try {
      options?.beforeRequest?.()
    } catch (err) {
      refusal = err
      throw err
    }
    return { access_token: 'fresh', expires_in: 3600 }
  })
  fetchSearchAnalyticsMock.mockResolvedValue([])
  fetchAndParseSitemapMock.mockResolvedValue(['https://harborline.example.com/'])

  await expect(execute(db, 'run_1', 'proj_gsc', { config: config({ tokenExpiresAt: '2020-01-01T00:00:00Z' }), saveConfigPatch })).resolves.toBe(false)
  expect(refusal).toBeInstanceOf(SyncRunStopped)
  // The cancelled run saves no token and asks Google for nothing else.
  expect(saveConfigPatch).not.toHaveBeenCalled()
  expect(fetchSearchAnalyticsMock).not.toHaveBeenCalled()
  expect(fetchAndParseSitemapMock).not.toHaveBeenCalled()
  expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({ status: RunStatuses.cancelled, finishedAt: NOW })
  expect(featureCompleted()).toEqual([expect.objectContaining({ status: 'cancelled', reasonCode: 'CANCELLED_BY_USER' }), { errorCode: 'CANCELLED_BY_USER' }])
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
    const work = executeGscSync(db, 'run_1', 'proj_gsc', { config: settings, days: 30 })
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
    await expect(executeGscSync(db, 'run_2', 'proj_gsc', { config: settings, days: 30 })).resolves.toBe(true)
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

    await executeGscSync(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })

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
    await expect(executeGscSync(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })).resolves.toBe(false)
    expect(fetchSearchAnalyticsMock).not.toHaveBeenCalled()
    expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({ status: RunStatuses.cancelled, startedAt: null, finishedAt: NOW })
    expect(trackEvent.mock.calls.filter((call) => call[0] === 'feature.completed')).toEqual([])

    // The same sync, queued and not cancelled, reports its one outcome.
    db.insert(runs).values({ id: 'run_2', projectId: 'proj_gsc', kind: 'gsc-sync', status: 'queued', trigger: 'manual', createdAt: NOW }).run()
    await expect(executeGscSync(db, 'run_2', 'proj_gsc', { config: config(), days: 30 })).resolves.toBe(true)
    expect(featureCompleted()).toEqual([expect.objectContaining({ status: 'succeeded' }), undefined])
  })

  it('reports a sync whose request fails after a cancel as cancelled, not failed', async () => {
    const db = setup()
    fetchSearchAnalyticsMock.mockImplementation(async () => {
      db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: NOW }).where(eq(runs.id, 'run_1')).run()
      throw new GoogleApiError('GSC API error (403): no access', 403)
    })
    await expect(executeGscSync(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })).resolves.toBe(false)
    expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({ status: RunStatuses.cancelled, finishedAt: NOW, error: null })
    expect(featureCompleted()).toEqual([
      expect.objectContaining({ status: 'cancelled', reasonCode: 'CANCELLED_BY_USER' }), { errorCode: 'CANCELLED_BY_USER' },
    ])
  })

  // Each write rechecks the run (answers). A request that fails is logged and
  // skipped, so the next step or the completed write finds the cancel (fails).
  it.each([
    ['AI numbers', 'answers'], ['AI numbers', 'fails'], ['pages behind them', 'answers'], ['pages behind them', 'fails'],
    ['sitemap list', 'answers'], ['sitemap list', 'fails'],
  ] as const)('reports a sync cancelled while Google is asked for the %s as cancelled, once, when the request %s', async (request, answer) => {
    const db = setup()
    fetchSearchAnalyticsMock.mockImplementation(async (_token: string, _property: string, opts: { dimensions?: string[] }) =>
      opts.dimensions ? [] : [searchRow('https://harborline.example.com/')])
    const forReport = request !== 'sitemap list'
    const failures: string[] = []
    const removeListener = addLogListener(({ action }) => {
      if (action.endsWith('failed')) failures.push(action)
    })
    onTestFinished(() => {
      removeListener()
    })
    const mock = { 'AI numbers': fetchGscReportMock, 'pages behind them': fetchGscReportBreakdownMock, 'sitemap list': listSitemapsMock }[request]
    mock.mockImplementationOnce(async () => {
      db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: NOW }).where(eq(runs.id, 'run_1')).run()
      if (answer === 'fails') throw new GoogleApiError('GSC API error (500): backend error', 500)
      return {
        'AI numbers': oneDay(),
        'pages behind them': [{ date: '2026-10-01', value: 'https://harborline.example.com/', clicks: 1, impressions: 9, position: null }],
        'sitemap list': [{ path: 'https://harborline.example.com/sitemap.xml' }],
      }[request]
    })
    await expect(executeGscSync(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })).resolves.toBe(false)
    if (forReport) expect(fetchGscReportMock).toHaveBeenCalledOnce()
    expect(listSitemapsMock).toHaveBeenCalledTimes(forReport ? 0 : 1)
    expect(db.select().from(gscSurfaceDailyTotals).all().length > 0).toBe(request !== 'AI numbers')
    expect(db.select().from(gscReportBreakdowns).all()).toEqual([])
    // Finding the cancel is not a failure of the request.
    expect(failures).toEqual(answer === 'answers' ? [] : [forReport ? 'failed' : 'sitemaps.failed'])
    expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({ status: RunStatuses.cancelled, finishedAt: NOW, error: null })
    expect(db.select().from(gscCoverageSnapshots).all()).toEqual([])
    expect(featureCompleted()).toEqual([
      expect.objectContaining({ status: 'cancelled', reasonCode: 'CANCELLED_BY_USER' }), { errorCode: 'CANCELLED_BY_USER' },
    ])
  })

  it.each([0, 1, 2])('stops paging Search Console and saves no late answer once its run is cancelled during request %i of 3', async (cancelAt) => {
    const db = setup()
    let call = 0
    // What the check before the cancelled request's next page did.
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
        }
      }
      const row = searchRow('https://harborline.example.com/')
      return [opts.dimensions ? { ...row, keys: opts.dimensions.map(name => name === 'date' ? row.keys[4]! : row.keys[0]!) } : row]
    })
    await expect(executeGscSync(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })).resolves.toBe(false)
    expect([gscSearchData, gscDailyTotals, gscQueryDailyTotals, gscDataWatermarks].map(table => db.select().from(table).all().length))
      .toEqual([0, 1, 2, 2].map(report => report < cancelAt ? 1 : 0))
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

    await executeGscSync(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })

    expect(featureCompleted()).toEqual([
      {
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'search_console', operation: 'sync', trigger: 'scheduled', surface: 'system', status: 'skipped',
        reasonCode: 'NO_DATA', durationBucket: 'under_1s', counts: { rows: 0, urls: 0 },
      },
      { errorCode: 'NO_DATA' },
    ])
  })

  it('reports an unselected property, a sign-in that ended, a refused property and an API that is off by reason, and stores the cause on the run', async () => {
    const cases: Array<{ config: CanonryConfig; arrange?: () => void; reasonCode: string; errorName: string; stored: string }> = [
      { config: config({ propertyId: null }), reasonCode: 'PROPERTY_NOT_FOUND', errorName: 'Error', stored: expect.stringMatching(/^No GSC property selected\. /) },
      ...SIGN_IN_ENDED.map(({ madeBy, stored }) => ({
        config: config({ tokenExpiresAt: '2026-01-01T00:00:00.000Z', madeBy }),
        arrange: () => refreshAccessTokenMock.mockRejectedValue(signInEnded()),
        reasonCode: 'INVALID_CREDENTIALS',
        errorName: 'GoogleAuthError',
        stored,
      })),
      {
        config: config(),
        arrange: () => fetchSearchAnalyticsMock.mockRejectedValue(new GoogleApiError('GSC API error (403): no access', 403)),
        reasonCode: 'PERMISSION_MISSING',
        errorName: 'GoogleApiError',
        stored: 'GSC API error (403): no access',
      },
      { config: config(), arrange: () => fetchSearchAnalyticsMock.mockRejectedValue(apiOff()), reasonCode: 'PERMISSION_MISSING', errorName: 'GoogleApiError', stored: API_OFF },
    ]
    for (const testCase of cases) {
      trackEvent.mockReset()
      const db = setup()
      testCase.arrange?.()
      await expect(executeGscSync(db, 'run_1', 'proj_gsc', { config: testCase.config })).rejects.toThrow()
      expect(db.select().from(runs).get()).toMatchObject({ status: 'failed', error: testCase.stored })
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

    await executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })

    expect(featureCompleted()).toEqual([
      {
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'search_console', operation: 'inspect', trigger: 'scheduled', surface: 'system', status: 'succeeded',
        durationBucket: 'under_1s', counts: { urls: 3, failures: 0, skipped: 0 },
      },
      undefined,
    ])
  })

  it('stores on its own rows whether the site blocks each page and what Google names on it, and an unread page as unknown', async () => {
    const db = setup({ kind: 'inspect-sitemap' })
    const page = (name: string) => `https://harborline.example.com/${name}`
    db.insert(gscUrlInspections).values({ id: 'earlier', projectId: 'proj_gsc', url: page('hidden'), inspectedAt: '2026-01-01', createdAt: '2026-01-01' }).run()
    fetchAndParseSitemapMock.mockResolvedValue(['hidden', 'open', 'gone'].map(page))
    const issues = [{ issueMessage: 'Bad date', severity: 'WARNING' }]
    const crawled = { indexStatusResult: { ...indexed.inspectionResult.indexStatusResult, lastCrawlTime: '2026-01-01T00:00:00Z', pageFetchState: 'SUCCESSFUL' } }
    // Google named a problem on one page, none on another, and an unreadable answer for the third.
    inspectUrlMock.mockImplementation(async (_token: string, url: string) => url.endsWith('/hidden')
      ? { inspectionResult: { ...crawled, richResultsResult: { detectedItems: [{ richResultType: 'FAQ', items: [{ issues }] }] } } }
      : url.endsWith('/open') ? { inspectionResult: crawled } : { inspectionResult: { ...indexed.inspectionResult, richResultsResult: { detectedItems: [null] } } })
    fetchSiteUrlMock.mockImplementation(async (url) => {
      if (url.endsWith('/robots.txt')) return new Response('User-agent: googlebot\nDisallow: /hidden\nUser-agent: *\nDisallow: /')
      return new Response('', { status: url.endsWith('/open') ? 200 : 404 })
    })
    onTestFinished(() => { fetchSiteUrlMock.mockImplementation(async () => new Response('', { status: 404 })) })

    await executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })

    const rows = db.select({ run: gscUrlInspections.syncRunId, url: gscUrlInspections.url, blocked: gscUrlInspections.localBlocked, reason: gscUrlInspections.localBlockReason, issues: gscUrlInspections.richResultIssues })
      .from(gscUrlInspections).orderBy(gscUrlInspections.url, gscUrlInspections.inspectedAt).all()
    expect(rows).toEqual([
      { run: 'run_1', url: page('gone'), blocked: null, reason: null, issues: null },
      { run: null, url: page('hidden'), blocked: null, reason: null, issues: null },
      { run: 'run_1', url: page('hidden'), blocked: true, reason: 'robots-disallow', issues: [{ richResultType: 'FAQ', message: 'Bad date', severity: 'WARNING', itemCount: 1, itemNames: [] }] },
      { run: 'run_1', url: page('open'), blocked: false, reason: null, issues: [] },
    ])
  })

  it('stops a cancel that lands while it reads the site, and writes no coverage', async () => {
    const db = setup({ kind: 'inspect-sitemap' })
    fetchAndParseSitemapMock.mockResolvedValue(urls(3))
    inspectUrlMock.mockResolvedValue(indexed)
    fetchSiteUrlMock.mockImplementationOnce(async () => {
      db.update(runs).set({ status: RunStatuses.cancelled, finishedAt: '2026-01-01T00:00:00.000Z' }).run()
      return new Response('', { status: 404 })
    })
    await expect(executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })).resolves.toBe(false)
    expect(db.select().from(runs).get()).toMatchObject({ status: RunStatuses.cancelled, error: null })
    expect(db.select().from(gscCoverageSnapshots).all()).toEqual([])
  })

  it('reports URLs Google refused as partial with the refusal class, and as failed with the stored cause when it refused them all', async () => {
    const db = setup({ kind: 'inspect-sitemap' })
    fetchAndParseSitemapMock.mockResolvedValue(urls(3))
    inspectUrlMock.mockImplementation(async (_token: string, url: string) => {
      if (url.endsWith('/p1')) throw new GoogleApiError('GSC API error (400): invalid url', 400)
      return indexed
    })

    await executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })

    expect(featureCompleted()).toEqual([
      {
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'search_console', operation: 'inspect', trigger: 'manual', status: 'partial', reasonCode: 'HTTP_4XX',
        errorName: 'GoogleApiError', durationBucket: 'under_1s', counts: { urls: 2, failures: 1, skipped: 0 },
      },
      { errorCode: 'HTTP_4XX' },
    ])
    expect(db.select().from(runs).get()).toMatchObject({ status: 'partial', error: 'GSC API error (400): invalid url' })

    // Three pages are too few to trip the breaker, so the run itself has to say why.
    const refused = setup({ kind: 'inspect-sitemap' })
    inspectUrlMock.mockRejectedValue(new GoogleApiError('GSC API error (400): invalid url', 400))
    await executeInspectSitemap(refused, 'run_1', 'proj_gsc', { config: config(), days: 30 })
    expect(refused.select().from(runs).get()).toMatchObject({ status: 'failed', error: 'GSC API error (400): invalid url' })
  })

  it.each(SIGN_IN_ENDED)('stores where an ended sign-in is renewed: made by $madeBy', async ({ madeBy, stored }) => {
    const db = setup({ kind: 'inspect-sitemap' })
    refreshAccessTokenMock.mockRejectedValue(signInEnded())
    await expect(executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config({ tokenExpiresAt: '2026-01-01T00:00:00.000Z', madeBy }) })).rejects.toThrow()
    expect(db.select().from(runs).get()).toMatchObject({ status: 'failed', error: stored })
  })

  it('reports a sitemap past the daily inspection budget as partial on quota, and as failed when Google refused every page it checked', async () => {
    const db = setup({ kind: 'inspect-sitemap' })
    fetchAndParseSitemapMock.mockResolvedValue(urls(6))
    inspectUrlMock.mockResolvedValue(indexed)

    await executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })

    expect(featureCompleted()).toEqual([
      {
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'search_console', operation: 'inspect', trigger: 'manual', status: 'partial', reasonCode: 'QUOTA_EXCEEDED',
        durationBucket: 'under_1s', counts: { urls: 5, failures: 0, skipped: 1 },
      },
      { errorCode: 'QUOTA_EXCEEDED' },
    ])

    // Google never saw the page past the budget, so that page cannot make a check that read nothing partial.
    // A 401 is not retried and does not trip the breaker, so the sweep runs to its end.
    trackEvent.mockReset()
    const refused = setup({ kind: 'inspect-sitemap' })
    inspectUrlMock.mockRejectedValue(new GoogleApiError('Access token expired or revoked', 401))
    await executeInspectSitemap(refused, 'run_1', 'proj_gsc', { config: config(), days: 30 })
    expect(refused.select().from(runs).get()).toMatchObject({ status: 'failed', error: 'Access token expired or revoked' })
    expect(featureCompleted()[0]).toMatchObject({ status: 'failed', reasonCode: 'INVALID_CREDENTIALS', counts: { urls: 0, failures: 5, skipped: 1 } })
  })

  // An API that is off refuses every page alike. The sweep stops at the first
  // one, and must not guess at the quota or the property's access.
  it.each([
    {
      cause: 'a throttle', refusal: () => new GoogleApiError('Google API rate limit exceeded', 429), stopsAtFirst: false, reasonCode: 'RATE_LIMITED',
      stored: expect.stringMatching(/^URL inspection aborted after .*likely .*quota.* Last error: Google API rate limit exceeded$/),
    },
    { cause: 'an API that is off', refusal: apiOff, stopsAtFirst: true, reasonCode: 'PERMISSION_MISSING', stored: API_OFF },
  ])('reports a stopped sweep by its cause, not the wrapper error: $cause', async ({ refusal, stopsAtFirst, reasonCode, stored }) => {
    const db = setup({ kind: 'inspect-sitemap' })
    paced.concurrency = 1
    fetchAndParseSitemapMock.mockResolvedValue(urls(5))
    inspectUrlMock.mockRejectedValue(refusal())

    await expect(executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })).rejects.toThrow()

    expect(inspectUrlMock.mock.calls.length === 1).toBe(stopsAtFirst)
    expect(db.select().from(runs).get()).toMatchObject({ status: 'failed', error: stored })
    expect(featureCompleted()).toEqual([
      {
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'search_console', operation: 'inspect', trigger: 'manual', status: 'failed', reasonCode,
        errorName: 'GoogleApiError', durationBucket: 'under_1s',
      },
      { errorCode: reasonCode },
    ])
  })

  it('reports an empty sitemap as skipped for lack of data', async () => {
    const db = setup({ kind: 'inspect-sitemap' })
    fetchAndParseSitemapMock.mockResolvedValue([])

    await expect(executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })).rejects.toThrow(/No URLs/)

    expect(featureCompleted()).toEqual([
      {
        operationId: expect.stringMatching(/^[0-9a-f-]{36}$/), feature: 'search_console', operation: 'inspect', trigger: 'manual', status: 'skipped', reasonCode: 'NO_DATA',
        errorName: 'Error', durationBucket: 'under_1s',
      },
      { errorCode: 'NO_DATA' },
    ])
  })

  const CANCEL_ERROR = serializeRunError({ message: 'Cancelled by user' })
  /** What POST /runs/:id/cancel writes: a conditional move from queued or running to cancelled. */
  const cancelRun = (db: ReturnType<typeof setup>, runId: string) => db.update(runs)
    .set({ status: RunStatuses.cancelled, finishedAt: NOW, error: CANCEL_ERROR })
    .where(and(eq(runs.id, runId), inArray(runs.status, [RunStatuses.queued, RunStatuses.running])))
    .run().changes
  /** Let every pending continuation run. */
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((resolve) => setImmediate(resolve))
  }
  const outcomes = () => trackEvent.mock.calls.filter(([event]) => event === 'feature.completed').map(([, props]) => props)
  const cancelledOutcome = [expect.objectContaining({ status: 'cancelled', reasonCode: 'CANCELLED_BY_USER' }), { errorCode: 'CANCELLED_BY_USER' }]
  const expiredToken = '2020-01-01T00:00:00.000Z'

  it('reports nothing for an inspection cancelled while queued, and one outcome for the next inspection', async () => {
    const db = setup({ kind: 'inspect-sitemap' })
    // An expired token makes its refresh the inspection's first Google request.
    const settings = config({ tokenExpiresAt: expiredToken })
    const saveConfigPatch = vi.fn()
    refreshAccessTokenMock.mockResolvedValue({ access_token: 'fresh', expires_in: 3600 })
    fetchAndParseSitemapMock.mockResolvedValue(urls(2))
    inspectUrlMock.mockResolvedValue(indexed)
    expect(cancelRun(db, 'run_1')).toBe(1)

    await expect(executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: settings, saveConfigPatch })).resolves.toBe(false)
    expect(refreshAccessTokenMock).not.toHaveBeenCalled()
    expect(fetchAndParseSitemapMock).not.toHaveBeenCalled()
    expect(inspectUrlMock).not.toHaveBeenCalled()
    expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({
      status: RunStatuses.cancelled, startedAt: null, finishedAt: NOW, error: CANCEL_ERROR,
    })
    expect(outcomes()).toEqual([])

    // The next inspection, queued and not cancelled, runs and reports its one outcome.
    db.insert(runs).values({ id: 'run_2', projectId: 'proj_gsc', kind: 'inspect-sitemap', status: 'queued', trigger: 'manual', createdAt: NOW }).run()
    await expect(executeInspectSitemap(db, 'run_2', 'proj_gsc', { config: settings, saveConfigPatch })).resolves.toBe(true)
    expect(inspectUrlMock.mock.calls.map(([token, url]) => [token, url])).toEqual(urls(2).map((url) => ['fresh', url]))
    expect(db.select().from(runs).where(eq(runs.id, 'run_2')).get()).toMatchObject({ status: RunStatuses.completed, error: null })
    expect(db.select().from(gscCoverageSnapshots).all()).toMatchObject([{ syncRunId: 'run_2' }])
    expect(featureCompleted()).toEqual([expect.objectContaining({ status: 'succeeded', counts: { urls: 2, failures: 0, skipped: 0 } }), undefined])
  })

  it.each(['answers', 'fails'] as const)('stops an inspection cancelled while Google refreshes its token, when the refresh %s', async (answer) => {
    const db = setup({ kind: 'inspect-sitemap' })
    const saveConfigPatch = vi.fn()
    let cancelled = 0
    refreshAccessTokenMock.mockImplementationOnce(async () => {
      cancelled = cancelRun(db, 'run_1')
      if (answer === 'fails') throw new GoogleAuthError('Token refresh failed (400): invalid_grant')
      return { access_token: 'fresh', expires_in: 3600 }
    })
    fetchAndParseSitemapMock.mockResolvedValue(urls(2))
    inspectUrlMock.mockResolvedValue(indexed)

    await expect(executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config({ tokenExpiresAt: expiredToken }), saveConfigPatch })).resolves.toBe(false)
    expect(cancelled).toBe(1)
    // The cancelled run saves no refreshed token, reads no sitemap and inspects nothing.
    expect(saveConfigPatch).not.toHaveBeenCalled()
    expect(fetchAndParseSitemapMock).not.toHaveBeenCalled()
    expect(inspectUrlMock).not.toHaveBeenCalled()
    expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({ status: RunStatuses.cancelled, finishedAt: NOW, error: CANCEL_ERROR })
    expect(featureCompleted()).toEqual(cancelledOutcome)
  })

  it('stops an inspection cancelled while its sitemap downloads, before any worker waits for a rate slot', async () => {
    const db = setup({ kind: 'inspect-sitemap' })
    let cancelled = 0
    fetchAndParseSitemapMock.mockImplementationOnce(async () => {
      cancelled = cancelRun(db, 'run_1')
      return urls(5)
    })
    fetchAndParseSitemapMock.mockResolvedValue(urls(5))
    inspectUrlMock.mockResolvedValue(indexed)

    await expect(executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })).resolves.toBe(false)
    await settle()
    expect(cancelled).toBe(1)
    // Every sweep of the property queues behind one rate gate, so a stopped sweep takes no slot on it.
    expect(paced.waits).toEqual([])
    expect(inspectUrlMock).not.toHaveBeenCalled()
    expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({ status: RunStatuses.cancelled, finishedAt: NOW, error: CANCEL_ERROR })
    expect(featureCompleted()).toEqual(cancelledOutcome)

    // The next sweep of the property waits for its own five requests and nothing else.
    trackEvent.mockReset()
    db.insert(runs).values({ id: 'run_2', projectId: 'proj_gsc', kind: 'inspect-sitemap', status: 'queued', trigger: 'manual', createdAt: NOW }).run()
    await expect(executeInspectSitemap(db, 'run_2', 'proj_gsc', { config: config(), days: 30 })).resolves.toBe(true)
    expect(paced.waits).toEqual(Array.from({ length: 5 }, () => INSPECT_BASE_DELAY_MS))
    expect(featureCompleted()).toEqual([expect.objectContaining({ status: 'succeeded', counts: { urls: 5, failures: 0, skipped: 0 } }), undefined])
  })

  it('stops reading a sitemap index once the inspection is cancelled, and fetches none of its children', async () => {
    const db = setup({ kind: 'inspect-sitemap' })
    const requested: string[] = []
    let cancelled = 0
    const server = http.createServer((req, res) => {
      requested.push(req.url ?? '')
      const { port } = server.address() as AddressInfo
      res.writeHead(200, { 'Content-Type': 'application/xml' })
      if (req.url === '/sitemap_index.xml') {
        // The cancel lands while the index downloads.
        cancelled = cancelRun(db, 'run_1')
        res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex>\n${['a', 'b', 'c'].map((name) => `  <sitemap><loc>http://127.0.0.1:${port}/${name}.xml</loc></sitemap>`).join('\n')}\n</sitemapindex>`)
        return
      }
      res.end(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset><url><loc>http://127.0.0.1:${port}${req.url}-page</loc></url></urlset>`)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    onTestFinished(() => {
      server.closeAllConnections()
      server.close()
    })
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    // The real parser, against a URL-prefix property it may read from this machine.
    const { fetchAndParseSitemap } = await vi.importActual<typeof import('../src/sitemap-parser.js')>('../src/sitemap-parser.js')
    fetchAndParseSitemapMock.mockImplementationOnce(fetchAndParseSitemap)
    inspectUrlMock.mockResolvedValue(indexed)

    await expect(executeInspectSitemap(db, 'run_1', 'proj_gsc', {
      config: config({ propertyId: `${origin}/` }),
      sitemapUrl: `${origin}/sitemap_index.xml`,
    })).resolves.toBe(false)
    expect(cancelled).toBe(1)
    // The index names three child sitemaps, and none is fetched after the cancel.
    expect(requested).toEqual(['/sitemap_index.xml'])
    expect(paced.waits).toEqual([])
    expect(inspectUrlMock).not.toHaveBeenCalled()
    expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({ status: RunStatuses.cancelled, finishedAt: NOW, error: CANCEL_ERROR })
    expect(featureCompleted()).toEqual(cancelledOutcome)
  })

  it('stops an inspection cancelled mid-sweep at its next request, and saves nothing from the response in flight', async () => {
    const db = setup({ kind: 'inspect-sitemap' })
    fetchAndParseSitemapMock.mockResolvedValue(urls(3))
    const inFlight = Promise.withResolvers<typeof indexed>()
    let cancelled = 0
    inspectUrlMock.mockImplementationOnce(() => {
      cancelled = cancelRun(db, 'run_1')
      return inFlight.promise
    })
    inspectUrlMock.mockResolvedValue(indexed)
    const logs: LogEntry[] = []
    const removeListener = addLogListener((entry) => {
      if (entry.module === 'InspectSitemap') logs.push(entry)
    })
    onTestFinished(() => {
      removeListener()
    })

    const work = executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })
    // The other workers stop at their next request. The sweep waits for the one in flight.
    await expect(Promise.race([work, settle().then(() => 'still running')])).resolves.toBe('still running')
    expect(cancelled).toBe(1)
    expect(inspectUrlMock).toHaveBeenCalledOnce()

    // The next inspection runs while the cancelled one's response is still out.
    db.insert(runs).values({ id: 'run_2', projectId: 'proj_gsc', kind: 'inspect-sitemap', status: 'queued', trigger: 'manual', createdAt: NOW }).run()
    await expect(executeInspectSitemap(db, 'run_2', 'proj_gsc', { config: config(), days: 30 })).resolves.toBe(true)
    // The response lands late. The cancelled sweep then stops, and saves nothing of it.
    inFlight.resolve(indexed)
    await expect(work).resolves.toBe(false)
    expect(db.select({ url: gscUrlInspections.url, syncRunId: gscUrlInspections.syncRunId }).from(gscUrlInspections).all()
      .sort((a, b) => a.url.localeCompare(b.url))).toEqual(urls(3).map((url) => ({ url, syncRunId: 'run_2' })))
    expect(db.select().from(gscCoverageSnapshots).all()).toMatchObject([{ syncRunId: 'run_2' }])
    expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({ status: RunStatuses.cancelled, finishedAt: NOW, error: CANCEL_ERROR })
    // The stop is neither retried nor logged as a failed page.
    expect(logs.map((entry) => entry.action).filter((action) => action === 'inspect.retry' || action === 'inspect.url-failed')).toEqual([])
    // Each inspection reports one outcome: the next one's success, then the
    // cancelled one's, once its response is in.
    expect(outcomes()).toEqual([expect.objectContaining({ status: 'succeeded' }), cancelledOutcome[0]])
  })

  // A retryable failure must not be retried either: its backoff and its retry's
  // slot would hold the rate gate that every sweep of the property shares.
  it.each([
    [400, 'invalid url'],
    [429, 'quota exceeded'],
    [503, 'backend error'],
  ] as const)('stops the worker whose request fails with a %i after a cancel, retries nothing, and reports the run as cancelled', async (status, detail) => {
    const db = setup({ kind: 'inspect-sitemap' })
    // One worker, so the page after the failed one is that worker's next request.
    paced.concurrency = 1
    const pages = urls(3)
    fetchAndParseSitemapMock.mockResolvedValue(pages)
    let cancelled = 0
    inspectUrlMock.mockImplementation(async (_token: string, url: string) => {
      if (url !== pages[1]) return indexed
      cancelled = cancelRun(db, 'run_1')
      throw new GoogleApiError(`GSC API error (${status}): ${detail}`, status)
    })
    const failedPages: unknown[] = []
    const removeListener = addLogListener((entry) => {
      if (entry.module === 'InspectSitemap' && entry.action === 'inspect.url-failed') failedPages.push(entry.url)
    })
    onTestFinished(() => {
      removeListener()
    })

    await expect(executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })).resolves.toBe(false)
    await settle()
    expect(cancelled).toBe(1)
    // The worker stops at the failure: no backoff, no slot and no request for the
    // last page, and the cancelled run logs no failed page.
    expect(inspectUrlMock.mock.calls.map(([, url]) => url)).toEqual(pages.slice(0, 2))
    expect(paced.waits).toEqual([INSPECT_BASE_DELAY_MS, INSPECT_BASE_DELAY_MS])
    expect(failedPages).toEqual([])
    expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({ status: RunStatuses.cancelled, finishedAt: NOW, error: CANCEL_ERROR })
    // The page inspected before the cancel stays saved; the run's coverage snapshot is never written.
    expect(db.select({ url: gscUrlInspections.url }).from(gscUrlInspections).all().map((row) => row.url)).toEqual(pages.slice(0, 1))
    expect(db.select().from(gscCoverageSnapshots).all()).toEqual([])
    expect(featureCompleted()).toEqual(cancelledOutcome)
  })

  it('reports an inspection cancelled after its last page is saved as cancelled, and writes no coverage', async () => {
    const db = setup({ kind: 'inspect-sitemap' })
    const pages = urls(3)
    fetchAndParseSitemapMock.mockResolvedValue(pages)
    inspectUrlMock.mockResolvedValue(indexed)
    // The cancel lands once the last page is saved, before the run records its result.
    let saved = 0
    let cancelled = 0
    const removeListener = addLogListener((entry) => {
      if (entry.module === 'InspectSitemap' && entry.action === 'inspect.url-done' && ++saved === pages.length) cancelled = cancelRun(db, 'run_1')
    })
    onTestFinished(() => {
      removeListener()
    })

    await expect(executeInspectSitemap(db, 'run_1', 'proj_gsc', { config: config(), days: 30 })).resolves.toBe(false)
    expect(cancelled).toBe(1)
    expect(db.select().from(runs).where(eq(runs.id, 'run_1')).get()).toMatchObject({ status: RunStatuses.cancelled, finishedAt: NOW, error: CANCEL_ERROR })
    // Every page was saved before the cancel and stays saved; the run's coverage snapshot is never written.
    expect(db.select({ url: gscUrlInspections.url }).from(gscUrlInspections).all().map((row) => row.url).sort()).toEqual(pages)
    expect(db.select().from(gscCoverageSnapshots).all()).toEqual([])
    expect(featureCompleted()).toEqual(cancelledOutcome)
  })
})
