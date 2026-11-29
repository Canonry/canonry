import { describe, expect, test, vi } from 'vitest'

import { gaRefreshDays, refreshAllIntegrations, type DataRefreshClient } from '../src/data-refresh.js'
import { CliError, EXIT_SYSTEM_ERROR, EXIT_USER_ERROR } from '../src/cli-error.js'
import { RunKinds } from '@canonry/canonry-contracts'
import { syncRunClaimKey } from '@canonry/canonry-api-routes'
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
    latestFailedRun: vi.fn(async () => null),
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

describe('refreshAllIntegrations', () => {
  test('holds one claim per integration while its scheduled call is pending and clears every claim', async () => {
    const claims = new Set<string>()
    const pending = Array.from({ length: 8 }, () => deferred<void>())
    const client = makeClient({
      gscSync: vi.fn(async () => { await pending[0]!.promise; return { id: 'gsc-run', status: 'queued' } }),
      bingInspectSitemap: vi.fn(async () => { await pending[1]!.promise; return { id: 'bing-run', status: 'queued' } }),
      gaSync: vi.fn(async () => { await pending[2]!.promise; return { synced: true } }),
      triggerGbpSync: vi.fn(async () => { await pending[3]!.promise; return { runId: 'gbp-run', status: 'running' } }),
      triggerAdsSync: vi.fn(async () => { await pending[4]!.promise; return { runId: 'ads-run', status: 'queued' } }),
      triggerGoogleAdsSync: vi.fn(async () => { await pending[5]!.promise; return { id: 'google-ads-run', status: 'queued' } }),
      triggerGtmSync: vi.fn(async () => { await pending[6]!.promise; return { id: 'gtm-run', status: 'queued' } }),
      bingSync: vi.fn(async () => { await pending[7]!.promise; return { id: 'bing-sync-run', status: 'queued' } }),
    })

    const refresh = refreshAllIntegrations(client, 'proj', new Date('2026-09-28T12:00:00Z'), {
      add: (key) => claims.add(key),
      delete: (key) => claims.delete(key),
    })
    await vi.waitFor(() => expect(claims.has(syncRunClaimKey('proj', RunKinds['gsc-sync']))).toBe(true))
    expect(claims).toEqual(new Set([
      syncRunClaimKey('proj', RunKinds['gsc-sync']),
      syncRunClaimKey('proj', RunKinds['bing-inspect-sitemap']),
      syncRunClaimKey('proj', RunKinds['bing-sync']),
      syncRunClaimKey('proj', RunKinds['ga-sync']),
      syncRunClaimKey('proj', RunKinds['gbp-sync']),
      syncRunClaimKey('proj', RunKinds['ads-sync']),
      syncRunClaimKey('proj', RunKinds['google-ads-sync']),
      syncRunClaimKey('proj', RunKinds['gtm-sync']),
    ]))
    pending.forEach(item => item.resolve())
    await refresh
    expect(claims).toHaveLength(0)
  })

  test('clears a claim when an endpoint refuses before inserting a run', async () => {
    const claims = new Set<string>()
    const client = makeClient({
      gscSync: vi.fn(async () => { throw new Error('No GSC connection') }),
    })

    await refreshAllIntegrations(client, 'proj', new Date('2026-09-28T12:00:00Z'), {
      add: (key) => claims.add(key),
      delete: (key) => claims.delete(key),
    })
    expect(claims).toHaveLength(0)
  })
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
  })

  test('one integration failing does not block the others and never throws', async () => {
    const client = makeClient({
      bingInspectSitemap: vi.fn(async () => {
        throw new Error('Bing is not connected for this project')
      }),
    })

    await expect(refreshAllIntegrations(client, 'proj')).resolves.toBeUndefined()

    // The remaining seven still fired despite the Bing sweep rejecting.
    expect(client.gscSync).toHaveBeenCalledTimes(1)
    expect(client.bingSync).toHaveBeenCalledTimes(1)
    expect(client.gaSync).toHaveBeenCalledTimes(1)
    expect(client.triggerGbpSync).toHaveBeenCalledTimes(1)
    expect(client.triggerAdsSync).toHaveBeenCalledTimes(1)
    expect(client.triggerGoogleAdsSync).toHaveBeenCalledTimes(1)
    expect(client.triggerGtmSync).toHaveBeenCalledTimes(1)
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
    })

    await expect(refreshAllIntegrations(client, 'proj')).resolves.toBeUndefined()
    expect(boom).toHaveBeenCalledTimes(8)
  })

  test('logs refreshed only for the synchronous GA sync and queued, with the run id, for the rest', async () => {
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
    expect(entries.filter(entry => entry.action === 'integration.refreshed').map(entry => entry.integration)).toEqual(['ga'])
    expect(entries).toHaveLength(8)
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
    expect(entries).toHaveLength(8)
  })

  test('names the failed run when the GA sync fails with a 5xx', async () => {
    const entries: LogEntry[] = []
    const remove = addLogListener(entry => { if (entry.module === 'DataRefresh') entries.push(entry) })
    const latestFailedRun = vi.fn(async () => ({ id: 'ga-run-1', error: { message: 'GA4 said no' }, createdAt: '2026-09-28T12:00:01.000Z' }))
    const client = makeClient({
      gaSync: vi.fn(async () => { throw codedError('INTERNAL_ERROR', 'An unexpected error occurred', 500) }),
      latestFailedRun,
    })

    try {
      await refreshAllIntegrations(client, 'proj', new Date('2026-09-28T12:00:00.000Z'))
    } finally {
      remove()
    }

    expect(latestFailedRun).toHaveBeenCalledWith('proj', RunKinds['ga-sync'], '2026-09-28T12:00:00.000Z')
    expect(entries.find(entry => entry.integration === 'ga')).toMatchObject({
      action: 'integration.refresh-failed', level: 'warn',
      error: 'An unexpected error occurred', runId: 'ga-run-1', runError: 'GA4 said no',
    })
  })

  test('keeps today\'s line when the 5xx has no matching failed run', async () => {
    const entries: LogEntry[] = []
    const remove = addLogListener(entry => { if (entry.module === 'DataRefresh') entries.push(entry) })
    const client = makeClient({
      gaSync: vi.fn(async () => { throw codedError('INTERNAL_ERROR', 'An unexpected error occurred', 500) }),
      latestFailedRun: vi.fn(async () => null),
    })

    try {
      await refreshAllIntegrations(client, 'proj', new Date('2026-09-28T12:00:00.000Z'))
    } finally {
      remove()
    }

    const failed = entries.find(entry => entry.integration === 'ga')
    expect(failed).toMatchObject({ action: 'integration.refresh-failed', level: 'warn', error: 'An unexpected error occurred' })
    expect(failed).not.toHaveProperty('runId')
    expect(failed).not.toHaveProperty('runError')
  })

  test('a real 400 still logs refresh-failed at warn and never looks up a run', async () => {
    const entries: LogEntry[] = []
    const remove = addLogListener(entry => { if (entry.module === 'DataRefresh') entries.push(entry) })
    const latestFailedRun = vi.fn(async () => null)
    const client = makeClient({
      gaSync: vi.fn(async () => { throw codedError('VALIDATION_ERROR', 'Invalid "only" value "x".', 400) }),
      latestFailedRun,
    })

    try {
      await refreshAllIntegrations(client, 'proj', new Date('2026-09-28T12:00:00.000Z'))
    } finally {
      remove()
    }

    expect(latestFailedRun).not.toHaveBeenCalled()
    expect(entries.find(entry => entry.integration === 'ga')).toMatchObject({
      action: 'integration.refresh-failed', level: 'warn', error: 'Invalid "only" value "x".',
    })
  })

  test('truncates the stored error to 300 characters on the failed line', async () => {
    const entries: LogEntry[] = []
    const remove = addLogListener(entry => { if (entry.module === 'DataRefresh') entries.push(entry) })
    const client = makeClient({
      gaSync: vi.fn(async () => { throw codedError('INTERNAL_ERROR', 'boom', 500) }),
      latestFailedRun: vi.fn(async () => ({ id: 'ga-run-1', error: { message: 'x'.repeat(400) }, createdAt: '2026-09-28T12:00:01.000Z' })),
    })

    try {
      await refreshAllIntegrations(client, 'proj', new Date('2026-09-28T12:00:00.000Z'))
    } finally {
      remove()
    }

    const failed = entries.find(entry => entry.integration === 'ga')
    expect(failed?.runError).toBe('x'.repeat(300))
  })

  test('does not look up a run when a queued integration fails with a 5xx', async () => {
    const entries: LogEntry[] = []
    const remove = addLogListener(entry => { if (entry.module === 'DataRefresh') entries.push(entry) })
    const latestFailedRun = vi.fn(async () => null)
    const client = makeClient({
      gscSync: vi.fn(async () => { throw codedError('INTERNAL_ERROR', 'boom', 500) }),
      latestFailedRun,
    })

    try {
      await refreshAllIntegrations(client, 'proj', new Date('2026-09-28T12:00:00.000Z'))
    } finally {
      remove()
    }

    expect(latestFailedRun).not.toHaveBeenCalled()
    expect(entries.find(entry => entry.integration === 'gsc')).toMatchObject({
      action: 'integration.refresh-failed', level: 'warn', error: 'boom',
    })
  })

  test('a failed run lookup keeps today\'s line', async () => {
    const entries: LogEntry[] = []
    const remove = addLogListener(entry => { if (entry.module === 'DataRefresh') entries.push(entry) })
    const client = makeClient({
      gaSync: vi.fn(async () => { throw codedError('INTERNAL_ERROR', 'boom', 500) }),
      latestFailedRun: vi.fn(async () => { throw new Error('runs list is down') }),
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

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}
