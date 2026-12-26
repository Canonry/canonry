import { captureTelemetryEvents } from './helpers/capture-telemetry.js'
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase } from '../../db/test/fixture.js'
import {
  backlinkDomainRanks,
  backlinkDomains,
  backlinkSummaries,
  ccReleaseSyncs,
  competitors,
  projects,
  type DatabaseClient,
} from '@canonry/canonry-db'
import { executeReleaseSync, syncLatestReleaseOnSchedule, type ReleaseSyncDeps } from '../src/commoncrawl-sync.js'

const trackEvent = captureTelemetryEvents()

let tmpDir: string
let db: DatabaseClient

function iso(n: number): string {
  return new Date(n).toISOString()
}

function makeDeps(overrides: Partial<ReleaseSyncDeps> = {}): ReleaseSyncDeps {
  let t = 1_700_000_000_000
  const now = overrides.now ?? (() => new Date(t++ * 1))
  return {
    downloadFile: overrides.downloadFile ?? (async ({ destPath }) => {
      await fs.mkdir(path.dirname(destPath), { recursive: true })
      await fs.writeFile(destPath, 'fake')
      return { bytes: 4, sha256: 'fake-sha', cached: false, elapsedMs: 0 }
    }),
    queryBacklinks: overrides.queryBacklinks ?? (async () => []),
    queryDomainRanks: overrides.queryDomainRanks ?? (async () => ({ sitesInRelease: 1_000, rows: [] })),
    loadDuckdb: overrides.loadDuckdb ?? (() => ({ DuckDBInstance: {} })),
    now,
    cacheDir: overrides.cacheDir ?? path.join(tmpDir, 'cache'),
    enqueueAutoExtract: overrides.enqueueAutoExtract,
  }
}

function insertProject(id: string, name: string, domain: string, opts: { autoExtractBacklinks?: boolean } = {}): void {
  const now = new Date().toISOString()
  db.insert(projects).values({
    id, name, displayName: name, canonicalDomain: domain,
    country: 'US', language: 'en', providers: '[]',
    autoExtractBacklinks: opts.autoExtractBacklinks ? 1 : 0,
    createdAt: now, updatedAt: now,
  }).run()
}

function insertSyncRow(id: string, release: string): void {
  const now = new Date().toISOString()
  db.insert(ccReleaseSyncs).values({
    id, release, status: 'queued', createdAt: now, updatedAt: now,
  }).run()
}

beforeEach(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cc-sync-'))
  db = createTestDatabase()
})

afterEach(async () => {
  db.$client.close()
  await fs.rm(tmpDir, { recursive: true, force: true })
})

describe('executeReleaseSync', () => {
  it('fails the sync row when the release id is invalid — no download attempted', async () => {
    const syncId = crypto.randomUUID()
    insertSyncRow(syncId, 'not-a-release')
    await expect(
      executeReleaseSync(db, syncId, { release: 'not-a-release', deps: makeDeps() }),
    ).rejects.toThrow(/Invalid release id/)
    const row = db.select().from(ccReleaseSyncs).where(eq(ccReleaseSyncs.id, syncId)).get()
    expect(row?.status).toBe('failed')
    expect(row?.error).toMatch(/Invalid release id/)
  })

  it('drives status downloading → querying → ready and populates rows per project', async () => {
    insertProject('p1', 'roots', 'roots.io')
    insertProject('p2', 'laravel', 'laravel.com')
    // A release ranks whole domains, so a site on a subdomain is read as its domain, and one on a shared platform not at all.
    db.insert(competitors).values([
      { id: 'c2', projectId: 'p2', domain: 'docs.framework.example', createdAt: iso(1) },
      { id: 'c3', projectId: 'p2', domain: 'framework.wordpress.com', createdAt: iso(1) },
    ]).run()

    const syncId = crypto.randomUUID()
    const release = 'cc-main-2026-jan-feb-mar'
    insertSyncRow(syncId, release)

    const statusesSeen: string[] = []
    const ranksReads: { file: string; targets: string[]; status: string | undefined }[] = []
    const deps = makeDeps({
      downloadFile: async ({ destPath }) => {
        const row = db.select().from(ccReleaseSyncs).where(eq(ccReleaseSyncs.id, syncId)).get()
        if (row) statusesSeen.push(row.status)
        await fs.mkdir(path.dirname(destPath), { recursive: true })
        await fs.writeFile(destPath, 'fake')
        return { bytes: destPath.includes('vertices') ? 111 : 222, sha256: destPath.includes('vertices') ? 'vsha' : 'esha', cached: false, elapsedMs: 10 }
      },
      queryBacklinks: async ({ targets }) => {
        const row = db.select().from(ccReleaseSyncs).where(eq(ccReleaseSyncs.id, syncId)).get()
        if (row) statusesSeen.push(row.status)
        expect(new Set(targets)).toEqual(new Set(['roots.io', 'laravel.com']))
        return [
          { targetDomain: 'roots.io', linkingDomain: 'github.com', numHosts: 20000 },
          { targetDomain: 'roots.io', linkingDomain: 'reddit.com', numHosts: 8000 },
          { targetDomain: 'laravel.com', linkingDomain: 'stackoverflow.com', numHosts: 15000 },
        ]
      },
      queryDomainRanks: async ({ ranksPath, targets }) => {
        const row = db.select().from(ccReleaseSyncs).where(eq(ccReleaseSyncs.id, syncId)).get()
        ranksReads.push({ file: path.basename(ranksPath), targets: [...targets].sort(), status: row?.status })
        return { sitesInRelease: 10_000, rows: [{ domain: 'roots.io', rank: 100, harmonicCentrality: 12.5 }, { domain: 'rival.example', rank: 1, harmonicCentrality: 90 }] }
      },
    })
    db.insert(competitors).values({ id: 'c1', projectId: 'p1', domain: 'rival.example', createdAt: iso(1) }).run()

    await executeReleaseSync(db, syncId, { release, deps })

    expect(statusesSeen).toContain('downloading')
    expect(statusesSeen).toContain('querying')

    // One read of the ranks file covers every project and competitor, before the release reads as ready.
    expect(ranksReads).toEqual([
      { file: `${release}-domain-ranks.txt.gz`, targets: ['framework.example', 'laravel.com', 'rival.example', 'roots.io'], status: 'querying' },
    ])
    const ranks = db.select().from(backlinkDomainRanks).orderBy(backlinkDomainRanks.domain).all()
    expect(ranks.map(r => [r.domain, r.releaseId, r.rank, r.domainAuthority])).toEqual([
      ['framework.example', release, null, 0],
      ['laravel.com', release, null, 0],
      ['rival.example', release, 1, 100],
      ['roots.io', release, 100, 50],
    ])

    const row = db.select().from(ccReleaseSyncs).where(eq(ccReleaseSyncs.id, syncId)).get()
    expect(row?.status).toBe('ready')
    expect(row?.vertexBytes).toBe(111)
    expect(row?.edgesBytes).toBe(222)
    expect(row?.vertexSha256).toBe('vsha')
    expect(row?.edgesSha256).toBe('esha')
    expect(row?.projectsProcessed).toBe(2)
    expect(row?.domainsDiscovered).toBe(3)
    expect(row?.downloadStartedAt).toBeTruthy()
    expect(row?.downloadFinishedAt).toBeTruthy()
    expect(row?.queryStartedAt).toBeTruthy()
    expect(row?.queryFinishedAt).toBeTruthy()

    const rootsDomains = db.select().from(backlinkDomains)
      .where(eq(backlinkDomains.projectId, 'p1')).all()
    expect(rootsDomains).toHaveLength(2)
    expect(rootsDomains.map((r) => r.linkingDomain).sort()).toEqual(['github.com', 'reddit.com'])
    expect(rootsDomains.every((r) => r.release === release)).toBe(true)
    expect(rootsDomains.every((r) => r.releaseSyncId === syncId)).toBe(true)
    expect(rootsDomains.every((r) => r.targetDomain === 'roots.io')).toBe(true)

    const laravelDomains = db.select().from(backlinkDomains)
      .where(eq(backlinkDomains.projectId, 'p2')).all()
    expect(laravelDomains).toHaveLength(1)

    const rootsSummary = db.select().from(backlinkSummaries)
      .where(eq(backlinkSummaries.projectId, 'p1')).get()
    expect(rootsSummary?.totalLinkingDomains).toBe(2)
    expect(rootsSummary?.totalHosts).toBe(28000)
    expect(rootsSummary?.targetDomain).toBe('roots.io')
    expect(rootsSummary?.release).toBe(release)

    const laravelSummary = db.select().from(backlinkSummaries)
      .where(eq(backlinkSummaries.projectId, 'p2')).get()
    expect(laravelSummary?.totalLinkingDomains).toBe(1)
    expect(laravelSummary?.totalHosts).toBe(15000)
  })

  it('computes top10HostsShare as the share of hosts from the 10 largest linking domains', async () => {
    insertProject('p1', 'big', 'big.example')
    const syncId = crypto.randomUUID()
    const release = 'cc-main-2026-jan-feb-mar'
    insertSyncRow(syncId, release)

    const rows = Array.from({ length: 12 }, (_, i) => ({
      targetDomain: 'big.example',
      linkingDomain: `linker${i}.test`,
      numHosts: 12 - i, // 12, 11, ..., 1
    }))
    await executeReleaseSync(db, syncId, {
      release,
      deps: makeDeps({ queryBacklinks: async () => rows }),
    })
    const summary = db.select().from(backlinkSummaries)
      .where(eq(backlinkSummaries.projectId, 'p1')).get()
    const top10Hosts = 12 + 11 + 10 + 9 + 8 + 7 + 6 + 5 + 4 + 3
    const totalHosts = top10Hosts + 2 + 1
    const expectedShare = top10Hosts / totalHosts
    expect(Number(summary!.top10HostsShare)).toBeCloseTo(expectedShare, 4)
  })

  it('marks the sync failed and rethrows when a download fails', async () => {
    insertProject('p1', 'roots', 'roots.io')
    const syncId = crypto.randomUUID()
    const release = 'cc-main-2026-jan-feb-mar'
    insertSyncRow(syncId, release)

    await expect(
      executeReleaseSync(db, syncId, {
        release,
        deps: makeDeps({
          downloadFile: async () => { throw new Error('boom') },
        }),
      }),
    ).rejects.toThrow(/boom/)

    const row = db.select().from(ccReleaseSyncs).where(eq(ccReleaseSyncs.id, syncId)).get()
    expect(row?.status).toBe('failed')
    expect(row?.error).toMatch(/boom/)
  })

  it('fails before downloading when the DuckDB plugin cannot load, and reports the plugin as missing', async () => {
    insertProject('p1', 'roots', 'roots.io')
    const syncId = crypto.randomUUID()
    const release = 'cc-main-2026-jan-feb-mar'
    insertSyncRow(syncId, release)
    const downloadFile = vi.fn()

    await expect(
      executeReleaseSync(db, syncId, {
        release,
        deps: makeDeps({
          downloadFile,
          loadDuckdb: () => { throw Object.assign(new Error('@duckdb/node-api is installed but failed to load (x).'), { code: 'MISSING_DEPENDENCY' }) },
        }),
      }),
    ).rejects.toThrow(/failed to load/)

    expect(downloadFile).not.toHaveBeenCalled()
    const row = db.select().from(ccReleaseSyncs).where(eq(ccReleaseSyncs.id, syncId)).get()
    expect(row?.status).toBe('failed')
    expect(row?.downloadStartedAt).toBeNull()
    expect(trackEvent.mock.calls[0]?.[1]).toMatchObject({ feature: 'backlinks', operation: 'sync', status: 'failed', reasonCode: 'NOT_CONNECTED' })
  })

  it('keeps the completion stamp and the stored rows when a completed release is synced again and fails', async () => {
    // The sources route and the `backlinks.source.connected` doctor check read
    // `queryFinishedAt` to keep projects connected through a re-sync, because
    // the rows of the earlier sync are still the project's data.
    insertProject('p1', 'demo', 'example.com')
    const syncId = crypto.randomUUID()
    const release = 'cc-main-2026-jan-feb-mar'
    insertSyncRow(syncId, release)
    await executeReleaseSync(db, syncId, {
      release,
      deps: makeDeps({ queryBacklinks: async () => [{ targetDomain: 'example.com', linkingDomain: 'linker.example.org', numHosts: 5 }] }),
    })
    const completed = db.select().from(ccReleaseSyncs).where(eq(ccReleaseSyncs.id, syncId)).get()
    expect(completed?.queryFinishedAt).toBeTruthy()

    await expect(
      executeReleaseSync(db, syncId, {
        release,
        deps: makeDeps({ downloadFile: async () => { throw new Error('boom') } }),
      }),
    ).rejects.toThrow(/boom/)

    const row = db.select().from(ccReleaseSyncs).where(eq(ccReleaseSyncs.id, syncId)).get()
    expect(row).toMatchObject({ status: 'failed', queryFinishedAt: completed!.queryFinishedAt })
    expect(db.select().from(backlinkSummaries).all()).toMatchObject([{ projectId: 'p1', totalLinkingDomains: 1 }])
  })

  it('is idempotent under re-run: wipes prior rows and re-inserts under the same sync id', async () => {
    insertProject('p1', 'roots', 'roots.io')
    const syncId = crypto.randomUUID()
    const release = 'cc-main-2026-jan-feb-mar'
    insertSyncRow(syncId, release)

    const firstRows = [{ targetDomain: 'roots.io', linkingDomain: 'a.com', numHosts: 5 }]
    await executeReleaseSync(db, syncId, {
      release,
      deps: makeDeps({
        queryBacklinks: async () => firstRows,
        queryDomainRanks: async () => ({ sitesInRelease: 10_000, rows: [{ domain: 'roots.io', rank: 100, harmonicCentrality: 12.5 }] }),
      }),
    })
    expect(db.select().from(backlinkDomains).all()).toHaveLength(1)

    const secondRows = [
      { targetDomain: 'roots.io', linkingDomain: 'b.com', numHosts: 7 },
      { targetDomain: 'roots.io', linkingDomain: 'c.com', numHosts: 3 },
    ]
    // The ranks file is gone upstream, then cannot be read, then lists nobody: each time
    // the backlinks still land and the stored score stays.
    const download = makeDeps().downloadFile
    let ranksReads = 0
    for (const [ranks, readsSoFar] of [
      ['missing', 0],
      [async () => { throw new Error('truncated file') }, 1],
      [async () => ({ sitesInRelease: 0, rows: [] }), 2],
    ] as const) {
      await executeReleaseSync(db, syncId, {
        release,
        deps: makeDeps({
          queryBacklinks: async () => secondRows,
          downloadFile: async (request) => {
            if (ranks === 'missing' && request.url.endsWith('-domain-ranks.txt.gz')) throw new Error('HTTP 404 Not Found')
            return download(request)
          },
          queryDomainRanks: async () => {
            ranksReads += 1
            if (ranks === 'missing') throw new Error('a missing file must not be read')
            return ranks()
          },
        }),
      })
      expect(ranksReads).toBe(readsSoFar)
      expect(db.select().from(ccReleaseSyncs).where(eq(ccReleaseSyncs.id, syncId)).get()?.status).toBe('ready')
      expect(db.select().from(backlinkDomainRanks).all().map(r => [r.domain, r.domainAuthority])).toEqual([['roots.io', 50]])
    }
    const all = db.select().from(backlinkDomains).all()
    expect(all).toHaveLength(2)
    expect(all.map((r) => r.linkingDomain).sort()).toEqual(['b.com', 'c.com'])

    const summary = db.select().from(backlinkSummaries).all()
    expect(summary).toHaveLength(1)
    expect(summary[0]!.totalLinkingDomains).toBe(2)
  })

  it('fans a single domain row out to every project that tracks the same canonical domain', async () => {
    insertProject('p-us', 'site-us', 'example.com')
    insertProject('p-uk', 'site-uk', 'example.com')

    const syncId = crypto.randomUUID()
    const release = 'cc-main-2026-jan-feb-mar'
    insertSyncRow(syncId, release)

    let duckdbTargets: string[] = []
    await executeReleaseSync(db, syncId, {
      release,
      deps: makeDeps({
        queryBacklinks: async ({ targets }) => {
          duckdbTargets = targets
          return [
            { targetDomain: 'example.com', linkingDomain: 'github.com', numHosts: 100 },
            { targetDomain: 'example.com', linkingDomain: 'reddit.com', numHosts: 50 },
          ]
        },
      }),
    })

    // DuckDB should only see the domain once (dedup for cheaper scans).
    expect(duckdbTargets).toEqual(['example.com'])

    const usRows = db.select().from(backlinkDomains)
      .where(eq(backlinkDomains.projectId, 'p-us')).all()
    const ukRows = db.select().from(backlinkDomains)
      .where(eq(backlinkDomains.projectId, 'p-uk')).all()
    expect(usRows).toHaveLength(2)
    expect(ukRows).toHaveLength(2)
    expect(usRows.map((r) => r.linkingDomain).sort()).toEqual(['github.com', 'reddit.com'])
    expect(ukRows.map((r) => r.linkingDomain).sort()).toEqual(['github.com', 'reddit.com'])

    const usSummary = db.select().from(backlinkSummaries)
      .where(eq(backlinkSummaries.projectId, 'p-us')).get()
    const ukSummary = db.select().from(backlinkSummaries)
      .where(eq(backlinkSummaries.projectId, 'p-uk')).get()
    expect(usSummary?.totalLinkingDomains).toBe(2)
    expect(usSummary?.totalHosts).toBe(150)
    expect(ukSummary?.totalLinkingDomains).toBe(2)
    expect(ukSummary?.totalHosts).toBe(150)

    const syncRow = db.select().from(ccReleaseSyncs).where(eq(ccReleaseSyncs.id, syncId)).get()
    expect(syncRow?.projectsProcessed).toBe(2)
    // domainsDiscovered counts pre-fan-out rows, not the expanded inserts.
    expect(syncRow?.domainsDiscovered).toBe(2)
  })

  it('fires enqueueAutoExtract only for projects with autoExtractBacklinks=1', async () => {
    insertProject('p-on', 'alpha', 'alpha.com', { autoExtractBacklinks: true })
    insertProject('p-off', 'beta', 'beta.com')

    const syncId = crypto.randomUUID()
    const release = 'cc-main-2026-jan-feb-mar'
    insertSyncRow(syncId, release)

    const calls: Array<{ projectId: string; release: string }> = []
    await executeReleaseSync(db, syncId, {
      release,
      deps: makeDeps({
        queryBacklinks: async () => [],
        enqueueAutoExtract: (info) => calls.push(info),
      }),
    })

    expect(calls).toEqual([{ projectId: 'p-on', release }])
  })

  it('swallows enqueueAutoExtract callback errors so one failure does not break the sync', async () => {
    insertProject('p-a', 'alpha', 'alpha.com', { autoExtractBacklinks: true })
    insertProject('p-b', 'beta', 'beta.com', { autoExtractBacklinks: true })

    const syncId = crypto.randomUUID()
    const release = 'cc-main-2026-jan-feb-mar'
    insertSyncRow(syncId, release)

    const seen: string[] = []
    await executeReleaseSync(db, syncId, {
      release,
      deps: makeDeps({
        queryBacklinks: async () => [],
        enqueueAutoExtract: ({ projectId }) => {
          seen.push(projectId)
          if (projectId === 'p-a') throw new Error('enqueue boom')
        },
      }),
    })

    expect(seen.sort()).toEqual(['p-a', 'p-b'])
    const row = db.select().from(ccReleaseSyncs).where(eq(ccReleaseSyncs.id, syncId)).get()
    expect(row?.status).toBe('ready')
  })

  it('succeeds with zero projects — marks ready with projectsProcessed=0 and no query invocation', async () => {
    const syncId = crypto.randomUUID()
    const release = 'cc-main-2026-jan-feb-mar'
    insertSyncRow(syncId, release)

    let queryCalls = 0
    await executeReleaseSync(db, syncId, {
      release,
      deps: makeDeps({
        queryBacklinks: async () => { queryCalls++; return [] },
      }),
    })
    expect(queryCalls).toBe(0)
    const row = db.select().from(ccReleaseSyncs).where(eq(ccReleaseSyncs.id, syncId)).get()
    expect(row?.status).toBe('ready')
    expect(row?.projectsProcessed).toBe(0)
    expect(row?.domainsDiscovered).toBe(0)
    expect(iso(0)).toMatch(/^1970/)
  })
})

describe('backlinks sync outcome telemetry', () => {
  const release = 'cc-main-2026-jan-feb-mar'
  const synced = { feature: 'backlinks', operation: 'sync', durationBucket: expect.any(String) }

  it('reports a sync once it is ready, with the linking domains and hosts it found, triggered as asked', async () => {
    insertProject('p1', 'roots', 'roots.io')
    const queryBacklinks = async () => [
      { targetDomain: 'roots.io', linkingDomain: 'github.com', numHosts: 20000 },
      { targetDomain: 'roots.io', linkingDomain: 'reddit.com', numHosts: 8000 },
    ]
    for (const [window, trigger] of [[release, undefined], ['cc-main-2026-apr-may-jun', 'scheduled']] as const) {
      const syncId = crypto.randomUUID()
      insertSyncRow(syncId, window)
      await executeReleaseSync(db, syncId, { release: window, trigger, deps: makeDeps({ queryBacklinks }) })
    }
    expect(trackEvent.mock.calls).toEqual([
      ['feature.completed', { ...synced, trigger: 'manual', status: 'succeeded', counts: { domains: 2, links: 28000 } }, undefined],
      ['feature.completed', { ...synced, trigger: 'scheduled', surface: 'system', status: 'succeeded', counts: { domains: 2, links: 28000 } }, undefined],
    ])
  })

  it('reports a failed sync by reason and error class, never its text', async () => {
    const syncId = crypto.randomUUID()
    insertSyncRow(syncId, release)
    await expect(executeReleaseSync(db, syncId, { release: 'not-a-release', deps: makeDeps() })).rejects.toThrow()
    await expect(executeReleaseSync(db, syncId, {
      release,
      deps: makeDeps({ downloadFile: async () => { throw Object.assign(new Error('socket hang up fetching https://data.commoncrawl.org/x'), { code: 'ECONNRESET' }) } }),
    })).rejects.toThrow()
    expect(trackEvent.mock.calls).toEqual([
      ['feature.completed', { ...synced, trigger: 'manual', status: 'failed', reasonCode: 'VALIDATION', errorName: 'Error' }, { errorCode: 'VALIDATION' }],
      ['feature.completed', { ...synced, trigger: 'manual', status: 'failed', reasonCode: 'NETWORK', errorName: 'Error' }, { errorCode: 'NETWORK' }],
    ])
    expect(JSON.stringify(trackEvent.mock.calls)).not.toContain('commoncrawl.org')
  })

  it('reports a schedule tick that never reaches a release sync, and marks the release it does request', async () => {
    const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }
    const scheduledReleases = new Set<string>()
    const tick = (probe: () => Promise<{ release: string } | null>, requestSync: (release: string) => Promise<unknown> = async () => ({})) =>
      syncLatestReleaseOnSchedule('roots', { db, probe, requestSync, scheduledReleases, log })

    await tick(async () => { throw Object.assign(new Error('getaddrinfo ENOTFOUND data.commoncrawl.org'), { code: 'ENOTFOUND' }) })
    await tick(async () => null)
    db.insert(ccReleaseSyncs).values({ id: 'ready', release, status: 'ready', createdAt: iso(0), updatedAt: iso(0) }).run()
    await tick(async () => ({ release }))
    const missingPlugin = Object.assign(new Error('@duckdb/node-api is not installed.'), { code: 'MISSING_DEPENDENCY' })
    await tick(async () => ({ release: 'cc-main-2026-apr-may-jun' }), async () => { throw missingPlugin })
    // A request the API accepts starts the release sync, which reports itself.
    const markedDuringRequest: boolean[] = []
    await tick(async () => ({ release: 'cc-main-2026-apr-may-jun' }), async (requested) => { markedDuringRequest.push(scheduledReleases.has(requested)) })

    const scheduled = { ...synced, trigger: 'scheduled', surface: 'system' }
    expect(trackEvent.mock.calls).toEqual([
      ['feature.completed', { ...scheduled, status: 'failed', reasonCode: 'NETWORK', errorName: 'Error' }, { errorCode: 'NETWORK' }],
      ['feature.completed', { ...scheduled, status: 'failed', reasonCode: 'NOT_FOUND' }, { errorCode: 'NOT_FOUND' }],
      ['feature.completed', { ...scheduled, status: 'skipped', reasonCode: 'NOT_DUE' }, { errorCode: 'NOT_DUE' }],
      ['feature.completed', { ...scheduled, status: 'failed', reasonCode: 'NOT_CONNECTED', errorName: 'Error' }, { errorCode: 'NOT_CONNECTED' }],
    ])
    expect(markedDuringRequest).toEqual([true])
    expect(scheduledReleases.size).toBe(0)
  })
})
