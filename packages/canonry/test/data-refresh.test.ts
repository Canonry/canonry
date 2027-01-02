import Fastify from 'fastify'
import { and, eq } from 'drizzle-orm'
import { describe, expect, onTestFinished, test, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import { apiKeys, projects, runs } from '@canonry/canonry-db'

import { gaRefreshDays, refreshIntegration, type DataRefreshClient } from '../src/data-refresh.js'
import { CliError, EXIT_SYSTEM_ERROR, EXIT_USER_ERROR } from '../src/cli-error.js'
import { refreshKinds, RunKinds, RunStatuses, RunTriggers, USAGE_TELEMETRY_HEADERS, type RunTrigger } from '@canonry/canonry-contracts'
import { apiRoutes, hashApiKey } from '@canonry/canonry-api-routes'
import { createScheduledRefreshClient } from '../src/scheduled-refresh-client.js'
import * as gaIntegration from '../../integration-google-analytics/src/index.js'
import { addLogListener, type LogEntry } from '../src/logger.js'

/** A rejection shaped like the production `ApiClient` throws it: the server's code verbatim plus its HTTP status. */
function codedError(code: string, message: string, httpStatus: number): CliError {
  return new CliError({
    code,
    message,
    exitCode: httpStatus >= 500 ? EXIT_SYSTEM_ERROR : EXIT_USER_ERROR,
    details: { httpStatus },
  })
}

function makeClient(overrides: Partial<DataRefreshClient> = {}): DataRefreshClient {
  return {
    gscSync: vi.fn(async () => ({ id: 'gsc-run', status: 'queued' })),
    bingInspectSitemap: vi.fn(async () => ({ id: 'bing-run', status: 'queued' })),
    bingSync: vi.fn(async () => ({ id: 'bing-sync-run', status: 'queued' })),
    gaSync: vi.fn(async () => ({ synced: true })),
    triggerGbpSync: vi.fn(async () => ({ runId: 'gbp-run', status: 'running' })),
    triggerAdsSync: vi.fn(async () => ({ runId: 'ads-run', status: 'queued' })),
    triggerGoogleAdsSync: vi.fn(async () => ({ id: 'google-ads-run', status: 'queued' })),
    triggerGtmSync: vi.fn(async () => ({ id: 'gtm-run', status: 'queued' })),
    webAnalyticsSync: vi.fn(async () => ({ syncs: [] })),
    socialStatsSync: vi.fn(async () => ({ syncs: [] })),
    failedRun: vi.fn(async () => null),
    ...overrides,
  }
}

describe('gaRefreshDays', () => {
  test('covers the closed report month through day 3, and 30 days otherwise', () => {
    // 2026-09-01..2026-10-03 is 33 days; 2025-12-01..2026-01-01 is 32.
    expect(gaRefreshDays(new Date('2026-10-03T23:59:59Z'))).toBe(33)
    expect(gaRefreshDays(new Date('2026-01-01T00:00:00Z'))).toBe(32)
    // February is short: 2026-02-01..2026-03-02 is exactly 30 days.
    expect(gaRefreshDays(new Date('2026-03-02T12:00:00Z'))).toBe(30)
    expect(gaRefreshDays(new Date('2026-03-03T12:00:00Z'))).toBe(31)
    expect(gaRefreshDays(new Date('2026-10-04T00:00:00Z'))).toBe(30)
  })

  test('asks the scheduled GA sync for the report-day window', async () => {
    const client = makeClient()
    await refreshAllIntegrations(client, 'proj', new Date('2026-10-02T06:00:00Z'))
    expect(client.gaSync).toHaveBeenCalledWith('proj', { days: 32 })
  })
})

test.each([
  [RunKinds['ga-sync'], 'gaSync', { days: 32 }],
  [RunKinds['web-analytics-sync'], 'webAnalyticsSync', {}],
] as const)('dispatches %s alone with its scheduled options', async (kind, method, body) => {
  const client = makeClient()
  await refreshIntegration(client, 'proj', kind, new Date('2026-10-02T06:00:00Z'), () => false)
  expect(client[method]).toHaveBeenCalledExactlyOnceWith('proj', body)
  for (const [name, sync] of Object.entries(client)) {
    if (name !== method) expect(sync).not.toHaveBeenCalled()
  }
})

// The authenticated host test exercises scheduling, overlap, and claimant
// isolation. Run each adapter here against the same deterministic client.
async function refreshAllIntegrations(client: DataRefreshClient, name: string, now = new Date()) {
  await Promise.all(refreshKinds.map(kind => refreshIntegration(client, name, kind, now, () => false)))
}

describe('scheduled integration requests', () => {
  test('fans out every integration sync for the project with explicit Google provider calls', async () => {
    const client = makeClient()

    await refreshAllIntegrations(client, 'proj', new Date('2026-09-28T12:00:00Z'))

    expect(client.gscSync).toHaveBeenCalledTimes(1)
    expect(client.gscSync).toHaveBeenCalledWith('proj', {})
    expect(client.bingInspectSitemap).toHaveBeenCalledWith('proj', {})
    expect(client.bingSync).toHaveBeenCalledWith('proj')
    expect(client.gaSync).toHaveBeenCalledWith('proj', { days: 30 })
    expect(client.triggerGbpSync).toHaveBeenCalledWith('proj', {})
    // Existing `ads` remains OpenAI / ChatGPT Ads, rather than being reused
    // for Google Ads. The Google provider calls are independently explicit.
    expect(client.triggerAdsSync).toHaveBeenCalledWith('proj')
    expect(client.triggerGoogleAdsSync).toHaveBeenCalledWith('proj')
    expect(client.triggerGtmSync).toHaveBeenCalledWith('proj')
    // Every connected web analytics provider, at the sync's default window.
    expect(client.webAnalyticsSync).toHaveBeenCalledWith('proj', {})
  })

  test('one integration failing does not block the others and never throws', async () => {
    const client = makeClient({
      bingInspectSitemap: vi.fn(async () => {
        throw new Error('Bing is not connected for this project')
      }),
    })

    await expect(refreshAllIntegrations(client, 'proj')).resolves.toBeUndefined()

    // The remaining eight still fired despite the Bing sweep rejecting.
    expect(client.gscSync).toHaveBeenCalledTimes(1)
    expect(client.bingSync).toHaveBeenCalledTimes(1)
    expect(client.gaSync).toHaveBeenCalledTimes(1)
    expect(client.triggerGbpSync).toHaveBeenCalledTimes(1)
    expect(client.triggerAdsSync).toHaveBeenCalledTimes(1)
    expect(client.triggerGoogleAdsSync).toHaveBeenCalledTimes(1)
    expect(client.triggerGtmSync).toHaveBeenCalledTimes(1)
    expect(client.webAnalyticsSync).toHaveBeenCalledTimes(1)
  })

  test('all integrations failing still resolves (fire-and-forget)', async () => {
    const boom = vi.fn(async () => {
      throw new Error('not connected')
    })
    const client = makeClient({
      gscSync: boom,
      bingInspectSitemap: boom,
      bingSync: boom,
      gaSync: boom,
      triggerGbpSync: boom,
      triggerAdsSync: boom,
      triggerGoogleAdsSync: boom,
      triggerGtmSync: boom,
      webAnalyticsSync: boom,
    })

    await expect(refreshAllIntegrations(client, 'proj')).resolves.toBeUndefined()
    expect(boom).toHaveBeenCalledTimes(9)
  })

  test('logs refreshed only for the synchronous GA, web analytics and social stats syncs and queued, with the run id, for the rest', async () => {
    const entries: LogEntry[] = []
    const remove = addLogListener(entry => { if (entry.module === 'DataRefresh') entries.push(entry) })
    const client = makeClient({
      // An endpoint that refuses (not connected) still logs as a failure.
      bingInspectSitemap: vi.fn(async () => { throw new Error('No Bing site configured') }),
    })

    try {
      await refreshAllIntegrations(client, 'proj', new Date('2026-09-28T12:00:00Z'))
    } finally {
      remove()
    }

    const byIntegration = Object.fromEntries(entries.map(entry => [entry.integration, entry]))
    expect(byIntegration.ga).toMatchObject({ action: 'integration.refreshed', projectName: 'proj' })
    expect(byIntegration.bing).toMatchObject({ action: 'integration.refresh-failed', error: 'No Bing site configured' })
    // A queued run's real outcome lands later on its run row, so the log
    // names the run instead of claiming the sync succeeded.
    expect(byIntegration.gsc).toMatchObject({ action: 'integration.queued', runId: 'gsc-run', runStatus: 'queued' })
    expect(byIntegration.gbp).toMatchObject({ action: 'integration.queued', runId: 'gbp-run', runStatus: 'running' })
    expect(byIntegration.ads).toMatchObject({ action: 'integration.queued', runId: 'ads-run', runStatus: 'queued' })
    expect(byIntegration['google-ads']).toMatchObject({ action: 'integration.queued', runId: 'google-ads-run', runStatus: 'queued' })
    expect(byIntegration.gtm).toMatchObject({ action: 'integration.queued', runId: 'gtm-run', runStatus: 'queued' })
    expect(byIntegration['bing-sync']).toMatchObject({ action: 'integration.queued', runId: 'bing-sync-run', runStatus: 'queued' })
    expect(byIntegration['web-analytics']).toMatchObject({ action: 'integration.refreshed', projectName: 'proj' })
    expect(entries.filter(entry => entry.action === 'integration.refreshed').map(entry => entry.integration)).toEqual(['ga', 'web-analytics', 'social-stats'])
    expect(entries).toHaveLength(10)
  })

  test('logs integration.skipped at info for integrations that were never connected, and no refresh-failed', async () => {
    const entries: LogEntry[] = []
    const remove = addLogListener(entry => { if (entry.module === 'DataRefresh') entries.push(entry) })
    const client = makeClient({
      triggerAdsSync: vi.fn(async () => { throw codedError('INTEGRATION_NOT_CONNECTED', 'No ads connection for this project. Run "canonry ads connect" first.', 400) }),
      triggerGbpSync: vi.fn(async () => { throw codedError('INTEGRATION_NOT_CONNECTED', 'No GBP connection found for this project. Run "canonry gbp connect" first.', 400) }),
      triggerGoogleAdsSync: vi.fn(async () => { throw codedError('INTEGRATION_NOT_CONNECTED', 'No Google Ads OAuth connection is available for this project.', 400) }),
      triggerGtmSync: vi.fn(async () => { throw codedError('INTEGRATION_NOT_CONNECTED', 'No Google Tag Manager OAuth connection is available for this project.', 400) }),
    })

    try {
      await refreshAllIntegrations(client, 'proj', new Date('2026-09-28T12:00:00Z'))
    } finally {
      remove()
    }

    const skipped = entries.filter(entry => entry.action === 'integration.skipped')
    expect(skipped).toHaveLength(4)
    expect(skipped.map(entry => entry.integration)).toEqual(['gbp', 'ads', 'google-ads', 'gtm'])
    for (const entry of skipped) {
      expect(entry.level).toBe('info')
      expect(entry).toMatchObject({ projectName: 'proj', reason: 'not-connected' })
    }
    expect(entries.filter(entry => entry.action === 'integration.refresh-failed')).toHaveLength(0)
    expect(entries).toHaveLength(10)
  })

  test('names only the GA failure saved by its response despite competing runs', async () => {
    const db = createTestDatabase()
    const app = Fastify()
    const entries: LogEntry[] = []
    const remove = addLogListener(entry => { if (entry.module === 'DataRefresh') entries.push(entry) })
    onTestFinished(async () => {
      remove()
      vi.restoreAllMocks()
      vi.useRealTimers()
      await app.close()
      db.$client.close()
    })
    const startedAt = '2026-09-28T12:00:00.000Z'
    const runError = 'GA4 request failed: ' + 'x'.repeat(400)
    for (const project of ['proj', 'other']) db.insert(projects).values({
      id: project, name: project, displayName: 'Project', canonicalDomain: `${project}.test`,
      country: 'US', language: 'en', providers: [], createdAt: startedAt, updatedAt: startedAt,
    }).run()
    const seedFailure = (id: string, createdAt: string, trigger: RunTrigger = RunTriggers.manual) => db.insert(runs).values({
      id, projectId: 'proj', kind: RunKinds['ga-sync'], status: RunStatuses.failed,
      trigger, createdAt, startedAt: createdAt, finishedAt: createdAt,
      error: runError,
    }).onConflictDoNothing().run()
    seedFailure('old-failure', '2026-09-28T11:59:59.999Z')
    vi.spyOn(gaIntegration, 'getAccessToken').mockImplementation(async () => {
      seedFailure('concurrent-manual-failure', '2026-09-28T12:00:01.500Z')
      seedFailure('concurrent-scheduled-failure', '2026-09-28T12:00:01.750Z', RunTriggers.scheduled)
      vi.setSystemTime(new Date('2026-09-28T12:00:01.800Z'))
      throw new Error(runError)
    })
    const surfaces: unknown[] = []
    app.addHook('onRequest', async request => {
      if (request.url.endsWith('/ga/sync')) surfaces.push(request.headers[USAGE_TELEMETRY_HEADERS.surface])
      if (request.url.includes('/runs/')) {
        // This failure arrives after the refresh captured its end time.
        vi.setSystemTime(new Date('2026-09-28T12:00:02.000Z'))
        seedFailure('later-manual-failure', '2026-09-28T12:00:02.000Z')
      }
    })
    const token = 'cnry_test_scheduler'
    db.insert(apiKeys).values({
      id: 'scheduler-key', name: 'scheduler', keyHash: hashApiKey(token),
      keyPrefix: token.slice(0, 9), createdAt: startedAt,
    }).run()
    await app.register(apiRoutes, {
      db, routePrefix: '/canonry/api/v1',
      ga4CredentialStore: {
        getConnection: () => ({
          projectName: 'proj', propertyId: '123', clientEmail: 'test@example.test',
          privateKey: 'fake-key', createdAt: startedAt, updatedAt: startedAt,
        }),
        upsertConnection: connection => connection,
        deleteConnection: () => false,
      },
    })
    const api = createScheduledRefreshClient(app, '/canonry/', token)
    const invalid = createScheduledRefreshClient(app, '/canonry/', 'revoked-key')
    await expect(invalid.getProject('proj')).rejects.toMatchObject({ code: 'AUTH_INVALID', exitCode: 1, details: { httpStatus: 401 } })
    await expect(api.getProject('proj')).resolves.toMatchObject({ id: 'proj' })
    let responseError: unknown
    const client = makeClient({
      gaSync: async () => {
        vi.setSystemTime(new Date('2026-09-28T12:00:01.000Z'))
        try {
          return await api.gaSync('proj')
        } catch (error) {
          responseError = error
          throw error
        }
      },
      failedRun: api.failedRun.bind(api),
    })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(startedAt))

    await refreshAllIntegrations(client, 'proj', new Date(startedAt))
    const saved = db.select().from(runs).where(and(
      eq(runs.projectId, 'proj'), eq(runs.kind, RunKinds['ga-sync']),
      eq(runs.createdAt, '2026-09-28T12:00:01.000Z'),
    )).get()!
    expect(surfaces).toEqual(['system'])
    expect(saved.status).toBe(RunStatuses.failed)
    const runId = saved.id
    expect(responseError).toMatchObject({ code: 'INTERNAL_ERROR', details: { httpStatus: 500, runId } })
    expect(entries.find(entry => entry.integration === 'ga')).toMatchObject({
      action: 'integration.refresh-failed', level: 'warn',
      error: 'An unexpected error occurred', runId, runError: runError.slice(0, 300),
    })

    // A receipt must still identify this project's failed GA run in the window.
    const assertUncorrelated = async (reason: unknown) => {
      entries.length = 0
      await refreshAllIntegrations(makeClient({
        gaSync: async () => { throw reason },
        failedRun: api.failedRun.bind(api),
      }), 'proj', new Date(startedAt))
      const failed = entries.find(entry => entry.integration === 'ga')
      expect(failed).toMatchObject({ action: 'integration.refresh-failed', level: 'warn', error: 'An unexpected error occurred' })
      expect(failed).not.toHaveProperty('runId')
      expect(failed).not.toHaveProperty('runError')
    }
    for (const invalid of [
      { projectId: 'other' }, { kind: RunKinds['gsc-sync'] }, { status: RunStatuses.running },
      { createdAt: '2026-09-28T11:59:59.999Z' }, { createdAt: '2026-09-28T12:00:03.000Z' },
    ]) {
      db.update(runs).set({ ...saved, ...invalid }).where(eq(runs.id, runId)).run()
      await assertUncorrelated(responseError)
    }
    db.delete(runs).where(eq(runs.id, runId)).run()
    await assertUncorrelated(responseError)
    // Older servers omit a receipt; neither concurrent run is a substitute.
    await assertUncorrelated(codedError('INTERNAL_ERROR', 'An unexpected error occurred', 500))
  })

  test('a real 400 still logs refresh-failed at warn and never looks up a run', async () => {
    const entries: LogEntry[] = []
    const remove = addLogListener(entry => { if (entry.module === 'DataRefresh') entries.push(entry) })
    const failedRun = vi.fn(async () => null)
    const client = makeClient({
      gaSync: vi.fn(async () => { throw codedError('VALIDATION_ERROR', 'Invalid "only" value "x".', 400) }),
      failedRun,
    })

    try {
      await refreshAllIntegrations(client, 'proj', new Date('2026-09-28T12:00:00.000Z'))
    } finally {
      remove()
    }

    expect(failedRun).not.toHaveBeenCalled()
    expect(entries.find(entry => entry.integration === 'ga')).toMatchObject({
      action: 'integration.refresh-failed', level: 'warn', error: 'Invalid "only" value "x".',
    })
  })

  test('does not look up a run when a queued integration fails with a 5xx', async () => {
    const entries: LogEntry[] = []
    const remove = addLogListener(entry => { if (entry.module === 'DataRefresh') entries.push(entry) })
    const failedRun = vi.fn(async () => null)
    const client = makeClient({
      gscSync: vi.fn(async () => { throw codedError('INTERNAL_ERROR', 'boom', 500) }),
      failedRun,
    })

    try {
      await refreshAllIntegrations(client, 'proj', new Date('2026-09-28T12:00:00.000Z'))
    } finally {
      remove()
    }

    expect(failedRun).not.toHaveBeenCalled()
    expect(entries.find(entry => entry.integration === 'gsc')).toMatchObject({
      action: 'integration.refresh-failed', level: 'warn', error: 'boom',
    })
  })

  test('a failed run lookup keeps today\'s line', async () => {
    const entries: LogEntry[] = []
    const remove = addLogListener(entry => { if (entry.module === 'DataRefresh') entries.push(entry) })
    const client = makeClient({
      gaSync: vi.fn(async () => { throw new CliError({ code: 'INTERNAL_ERROR', message: 'boom', exitCode: EXIT_SYSTEM_ERROR, details: { httpStatus: 500, runId: 'failed-run' } }) }),
      failedRun: vi.fn(async () => { throw new Error('run read is down') }),
    })

    try {
      await refreshAllIntegrations(client, 'proj', new Date('2026-09-28T12:00:00.000Z'))
    } finally {
      remove()
    }

    const failed = entries.find(entry => entry.integration === 'ga')
    expect(failed).toMatchObject({ action: 'integration.refresh-failed', level: 'warn', error: 'boom' })
    expect(failed).not.toHaveProperty('runId')
  })
})
