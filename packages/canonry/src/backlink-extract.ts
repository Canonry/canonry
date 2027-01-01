import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { and, desc, eq } from 'drizzle-orm'
import type { DatabaseClient } from '@canonry/canonry-db'
import {
  backlinkDomains,
  backlinkSummaries,
  ccReleaseSyncs,
  projects,
  runs,
} from '@canonry/canonry-db'
import {
  ccReleasePaths,
  queryBacklinks,
  queryDomainRanks,
  loadDuckdb as defaultLoadDuckdb,
  type BacklinkRow,
} from '@canonry/canonry-integration-commoncrawl'
import {
  BacklinkSources,
  CcReleaseSyncStatuses,
  OutcomeReasonCodes,
  OutcomeStatuses,
  RunStatuses,
  computeBacklinkSummaryMetrics,
  describeError,
  type OutcomeReasonCode,
} from '@canonry/canonry-contracts'
import { competitorDomains, domainsWithoutRank, storeDomainRanks } from './domain-ranks.js'
import { createLogger } from './logger.js'
import { outcomeFailure } from './outcome-telemetry.js'
import { startRunOutcome } from './sync-outcome.js'

const log = createLogger('BacklinkExtract')

export interface BacklinkExtractDeps {
  queryBacklinks: typeof queryBacklinks
  queryDomainRanks: typeof queryDomainRanks
  loadDuckdb: () => unknown
  now: () => Date
}

export interface ExecuteBacklinkExtractOptions {
  release?: string
  deps?: Partial<BacklinkExtractDeps>
}

function defaultDeps(): BacklinkExtractDeps {
  return {
    queryBacklinks,
    queryDomainRanks,
    loadDuckdb: defaultLoadDuckdb,
    now: () => new Date(),
  }
}

export async function executeBacklinkExtract(
  db: DatabaseClient,
  runId: string,
  projectId: string,
  opts: ExecuteBacklinkExtractOptions = {},
): Promise<void> {
  const deps = { ...defaultDeps(), ...opts.deps }
  const startedAt = deps.now().toISOString()
  // Auto-extracts after a release sync are queued as scheduled runs.
  const reportOutcome = startRunOutcome(db, runId, 'backlinks', 'extract')
  let refusal: OutcomeReasonCode | undefined

  db.update(runs).set({ status: RunStatuses.running, startedAt }).where(eq(runs.id, runId)).run()

  try {
    const project = db.select().from(projects).where(eq(projects.id, projectId)).get()
    if (!project) {
      refusal = OutcomeReasonCodes.NOT_FOUND
      throw new Error(`Project not found: ${projectId}`)
    }

    const sync = opts.release
      ? db.select().from(ccReleaseSyncs).where(eq(ccReleaseSyncs.release, opts.release)).get()
      : db.select().from(ccReleaseSyncs)
          .where(eq(ccReleaseSyncs.status, CcReleaseSyncStatuses.ready))
          .orderBy(desc(ccReleaseSyncs.createdAt))
          .limit(1)
          .get()

    // Every refusal below is a release that is not synced and cached here yet.
    refusal = OutcomeReasonCodes.NO_DATA
    if (!sync) {
      throw new Error('No ready release sync available — run `canonry backlinks sync` first')
    }
    if (sync.status !== CcReleaseSyncStatuses.ready) {
      throw new Error(`Release ${sync.release} is not ready (status=${sync.status})`)
    }
    if (!sync.vertexPath || !sync.edgesPath) {
      throw new Error(`Release ${sync.release} is missing cached file paths`)
    }
    if (!fs.existsSync(sync.vertexPath) || !fs.existsSync(sync.edgesPath)) {
      throw new Error(
        `Cache for release ${sync.release} is missing from disk (expected at ${sync.vertexPath}). ` +
        `The sync record exists in the database, but the ~16 GB dump was deleted or never present on this machine. ` +
        `Re-sync this release from the Backlinks admin page to restore the cache.`,
      )
    }

    refusal = undefined
    const duckdb = deps.loadDuckdb()
    const rows = await deps.queryBacklinks({
      vertexPath: sync.vertexPath,
      edgesPath: sync.edgesPath,
      targets: [project.canonicalDomain],
      duckdb,
    })

    const queriedAt = deps.now().toISOString()
    const syncId = sync.id
    const release = sync.release
    const targetDomain = project.canonicalDomain

    db.transaction((tx) => {
      tx.delete(backlinkDomains).where(
        and(
          eq(backlinkDomains.projectId, projectId),
          eq(backlinkDomains.source, BacklinkSources.commoncrawl),
          eq(backlinkDomains.release, release),
        ),
      ).run()

      if (rows.length > 0) {
        const INSERT_CHUNK_SIZE = 500
        const values = rows.map((r) => ({
          id: crypto.randomUUID(),
          projectId,
          releaseSyncId: syncId,
          source: BacklinkSources.commoncrawl,
          release,
          targetDomain,
          linkingDomain: r.linkingDomain,
          numHosts: r.numHosts,
          createdAt: queriedAt,
        }))
        for (let i = 0; i < values.length; i += INSERT_CHUNK_SIZE) {
          tx.insert(backlinkDomains).values(values.slice(i, i + INSERT_CHUNK_SIZE)).run()
        }
      }

      const summary = computeSummary(rows)
      tx.insert(backlinkSummaries).values({
        id: crypto.randomUUID(),
        projectId,
        releaseSyncId: syncId,
        source: BacklinkSources.commoncrawl,
        release,
        targetDomain,
        totalLinkingDomains: summary.totalLinkingDomains,
        totalHosts: summary.totalHosts,
        top10HostsShare: summary.top10HostsShare,
        queriedAt,
        createdAt: queriedAt,
      }).onConflictDoUpdate({
        target: [backlinkSummaries.projectId, backlinkSummaries.source, backlinkSummaries.release],
        set: {
          releaseSyncId: syncId,
          targetDomain,
          totalLinkingDomains: summary.totalLinkingDomains,
          totalHosts: summary.totalHosts,
          top10HostsShare: summary.top10HostsShare,
          queriedAt,
        },
      }).run()
    })

    // A project or competitor added after the release sync is ranked from the file it left behind.
    const ranksPath = path.join(path.dirname(sync.vertexPath), ccReleasePaths(release).ranksFilename)
    const unranked = domainsWithoutRank(db, release, [targetDomain, ...competitorDomains(db, projectId)])
    if (unranked.length > 0 && fs.existsSync(ranksPath)) {
      await storeDomainRanks(db, { release, ranksPath, domains: unranked, duckdb, queryDomainRanks: deps.queryDomainRanks, now: deps.now })
    }

    const finishedAt = deps.now().toISOString()
    db.update(runs).set({ status: RunStatuses.completed, finishedAt }).where(eq(runs.id, runId)).run()

    log.info('extract.completed', { runId, projectId, release, rows: rows.length })
    const summary = computeSummary(rows)
    reportOutcome({ status: OutcomeStatuses.succeeded, counts: { domains: summary.totalLinkingDomains, links: summary.totalHosts } })
  } catch (err) {
    const errorMsg = describeError(err)
    const finishedAt = deps.now().toISOString()
    db.update(runs).set({
      status: RunStatuses.failed, error: errorMsg, finishedAt,
    }).where(eq(runs.id, runId)).run()
    log.error('extract.failed', { runId, projectId, error: errorMsg })
    reportOutcome({ status: OutcomeStatuses.failed, ...outcomeFailure(err, refusal) })
    throw err
  }
}

export interface BacklinkExtractQueue {
  enqueue(runId: string, projectId: string, release?: string): Promise<void>
}

/**
 * Serialize DuckDB backlink extractions one at a time in FIFO order so a
 * Common Crawl release sync with many auto-extract projects never launches
 * concurrent ~16 GB graph scans that contend on RAM and disk I/O. Each job's
 * rejection is forwarded to its caller without stalling subsequent queued jobs.
 */
export function createBacklinkExtractQueue(
  runExtract: (runId: string, projectId: string, release?: string) => Promise<void>,
): BacklinkExtractQueue {
  let tail: Promise<void> = Promise.resolve()
  return {
    enqueue(runId: string, projectId: string, release?: string): Promise<void> {
      const result = tail.then(() => runExtract(runId, projectId, release))
      tail = result.then(() => undefined, () => undefined)
      return result
    },
  }
}

interface SummaryMetrics {
  totalLinkingDomains: number
  totalHosts: number
  top10HostsShare: string
}

function computeSummary(rows: BacklinkRow[]): SummaryMetrics {
  return computeBacklinkSummaryMetrics(rows)
}
