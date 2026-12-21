import crypto from 'node:crypto'
import { and, asc, desc, eq, inArray, sql, type SQL } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import {
  backlinkDomainRanks,
  backlinkDomains,
  backlinkSummaries,
  ccReleaseSyncs,
  runs,
  type DatabaseClient,
} from '@canonry/canonry-db'
import {
  AppError,
  BacklinkDomainChangeFilters,
  BacklinkSources,
  CcReleaseSyncStatuses,
  OutcomeReasonCodes,
  OutcomeStatuses,
  RunKinds,
  RunStatuses,
  RunTriggers,
  backlinkDomainChangeFilterSchema,
  backlinkSourceSchema,
  describeError,
  domainAuthorityScore,
  escapeLikePattern,
  missingDependency,
  normalizeProjectDomain,
  parseDecimalInteger,
  parseRunError,
  validationError,
  type BacklinkDomainChangeFilter,
  type BacklinkHistoryEntry,
  type BacklinkListResponse,
  type BacklinkSource,
  type BacklinkSourceAvailabilityDto,
  type BacklinkSourcesResponseDto,
  type BacklinkSummaryDto,
  type BacklinksInstallResultDto,
  type BacklinksInstallStatusDto,
  type CcAvailableRelease,
  type CcCachedRelease,
  type CcReleaseSyncDto,
  type CcReleaseSyncStatus,
  type RunDto,
} from '@canonry/canonry-contracts'
import {
  compareReleaseIds,
  isValidReleaseId,
  queryDomainRanks,
  type DomainRankRecord,
  type QueryDomainRanksOptions,
} from '@canonry/canonry-integration-commoncrawl'
import { resolveProject } from './helpers.js'
import { backlinkCrawlerExclusionClause } from './backlinks-filter.js'
import { readCommonCrawlSourceState } from './backlinks-source-state.js'
import { withFeatureOutcome } from './feature-outcome.js'

export interface BacklinksRoutesOptions {
  /**
   * Synchronous probe of whether `@duckdb/node-api` is installed in the plugin dir.
   * Omit in environments that can't host DuckDB (e.g. the cloud API): mutating
   * routes will then return `MISSING_DEPENDENCY`, while read routes still serve
   * whatever sync history exists in the database.
   */
  getBacklinksStatus?: () => BacklinksInstallStatusDto
  /** Callback that performs the install; must be idempotent. Optional in cloud. */
  onInstallBacklinks?: () => Promise<BacklinksInstallResultDto>
  /** Fired after a `cc_release_syncs` row is created or re-queued. */
  onReleaseSyncRequested?: (syncId: string, release: string) => void
  /** Fired after a `runs` row with `kind='backlink-extract'` is created. */
  onBacklinkExtractRequested?: (runId: string, projectId: string, release?: string) => void
  /** Fired when the user asks to prune a cached release. */
  onBacklinksPruneCache?: (release: string) => void
  /** Reports cached-release metadata from the filesystem. */
  listCachedReleases?: () => CcCachedRelease[]
  /**
   * Probes Common Crawl upstream to discover the latest published release.
   * Implementations should cache the result for a few minutes — this fires on
   * page loads. Returns `null` when no candidate slug responds 200.
   */
  discoverLatestRelease?: () => Promise<CcAvailableRelease | null>
}

const BACKLINKS_UNSUPPORTED_MESSAGE =
  'Backlinks sync and install are only available from a local canonry install. Run `canonry backlinks install` locally to use this feature.'

const NON_TERMINAL_SYNC_STATUSES: ReadonlySet<CcReleaseSyncStatus> = new Set([
  CcReleaseSyncStatuses.queued,
  CcReleaseSyncStatuses.downloading,
  CcReleaseSyncStatuses.querying,
])

function mapSyncRow(row: typeof ccReleaseSyncs.$inferSelect): CcReleaseSyncDto {
  return {
    id: row.id,
    release: row.release,
    status: row.status as CcReleaseSyncStatus,
    phaseDetail: row.phaseDetail ?? null,
    vertexPath: row.vertexPath ?? null,
    edgesPath: row.edgesPath ?? null,
    vertexSha256: row.vertexSha256 ?? null,
    edgesSha256: row.edgesSha256 ?? null,
    vertexBytes: row.vertexBytes ?? null,
    edgesBytes: row.edgesBytes ?? null,
    projectsProcessed: row.projectsProcessed ?? null,
    domainsDiscovered: row.domainsDiscovered ?? null,
    downloadStartedAt: row.downloadStartedAt ?? null,
    downloadFinishedAt: row.downloadFinishedAt ?? null,
    queryStartedAt: row.queryStartedAt ?? null,
    queryFinishedAt: row.queryFinishedAt ?? null,
    error: row.error ?? null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/**
 * Converts a Common Crawl harmonic-centrality rank and total ranked sites into
 * Canonry's 0..100 log-scale domain authority score.
 */
export function domainAuthorityFromRank(rank: number | null, sitesInRelease: number | null): number | null {
  if (rank === null || sitesInRelease === null) return null
  return domainAuthorityScore(rank, sitesInRelease)
}

export interface FetchAndPersistDomainRankOptions {
  rankQueryOptions?: QueryDomainRanksOptions
  queryDomainRanksImpl?: typeof queryDomainRanks
  now?: () => Date
}

export interface FetchAndPersistDomainRankResult {
  domainAuthority: number | null
  record: DomainRankRecord | null
  error?: string
}

/**
 * Fetches a domain's Common Crawl rank BEFORE opening a DB transaction and
 * persists it into `backlink_domain_ranks`. A 404/miss or fetch error is
 * non-fatal and leaves existing stored ranks untouched.
 */
export async function fetchAndPersistDomainRank(
  db: DatabaseClient,
  targetDomain: string,
  releaseId: string,
  opts: FetchAndPersistDomainRankOptions = {},
): Promise<FetchAndPersistDomainRankResult> {
  const domain = normalizeProjectDomain(targetDomain)
  if (!domain || !isValidReleaseId(releaseId)) {
    return { domainAuthority: null, record: null }
  }

  const fetchRank = opts.queryDomainRanksImpl ?? queryDomainRanks
  let record: DomainRankRecord | null
  try {
    record = await fetchRank(domain, releaseId, opts.rankQueryOptions)
  } catch (err) {
    return { domainAuthority: null, record: null, error: describeError(err) }
  }
  if (!record) {
    return { domainAuthority: null, record: null }
  }

  const domainAuthority = domainAuthorityFromRank(record.rank, record.sitesInRelease)
  const fetchedAt = (opts.now?.() ?? new Date()).toISOString()

  db.transaction((tx) => {
    tx.insert(backlinkDomainRanks).values({
      domain,
      releaseId,
      rank: record.rank,
      harmonicCentrality: record.harmonicCentrality,
      domainAuthority,
      fetchedAt,
    }).onConflictDoUpdate({
      target: [backlinkDomainRanks.domain, backlinkDomainRanks.releaseId],
      set: {
        rank: record.rank,
        harmonicCentrality: record.harmonicCentrality,
        domainAuthority,
        fetchedAt,
      },
    }).run()
  })

  return { domainAuthority, record }
}

/** Reads stored `domainAuthority` values keyed by `releaseId` for one domain. */
export function readDomainAuthorityMap(
  db: DatabaseClient,
  targetDomain: string,
  releaseIds?: readonly string[],
): Map<string, number | null> {
  const domain = normalizeProjectDomain(targetDomain)
  if (!domain) return new Map()
  if (releaseIds && releaseIds.length === 0) return new Map()

  const condition = releaseIds
    ? and(eq(backlinkDomainRanks.domain, domain), inArray(backlinkDomainRanks.releaseId, [...releaseIds]))
    : eq(backlinkDomainRanks.domain, domain)

  const rows = db
    .select({
      releaseId: backlinkDomainRanks.releaseId,
      domainAuthority: backlinkDomainRanks.domainAuthority,
    })
    .from(backlinkDomainRanks)
    .where(condition)
    .all()

  return new Map(rows.map((row) => [row.releaseId, row.domainAuthority ?? null]))
}

/** Reads stored `domainAuthority` values keyed by `release` across one or more target domains. */
export function readDomainAuthorityForReleases(
  db: DatabaseClient,
  rows: ReadonlyArray<{ release: string; targetDomain: string }>,
): Map<string, number | null> {
  const releasesByDomain = new Map<string, string[]>()
  for (const row of rows) {
    const domain = normalizeProjectDomain(row.targetDomain)
    if (!domain) continue
    const list = releasesByDomain.get(domain) ?? []
    list.push(row.release)
    releasesByDomain.set(domain, list)
  }

  const out = new Map<string, number | null>()
  for (const [domain, releases] of releasesByDomain) {
    const byRelease = readDomainAuthorityMap(db, domain, releases)
    for (const [release, score] of byRelease) {
      out.set(release, score)
    }
  }
  return out
}

function readDomainAuthority(
  db: DatabaseClient,
  targetDomain: string,
  releaseId: string,
  source: BacklinkSource,
): number | null {
  if (source !== BacklinkSources.commoncrawl) return null
  return readDomainAuthorityMap(db, targetDomain, [releaseId]).get(releaseId) ?? null
}

function mapSummaryRow(
  row: typeof backlinkSummaries.$inferSelect,
  domainAuthority: number | null = null,
): BacklinkSummaryDto {
  return {
    projectId: row.projectId,
    release: row.release,
    targetDomain: row.targetDomain,
    totalLinkingDomains: row.totalLinkingDomains,
    totalHosts: row.totalHosts,
    top10HostsShare: row.top10HostsShare,
    queriedAt: row.queriedAt,
    source: row.source,
    domainAuthority,
  }
}

function parseChangeFilter(value: string | undefined): BacklinkDomainChangeFilter {
  if (value === undefined || value === '') return BacklinkDomainChangeFilters.all
  const parsed = backlinkDomainChangeFilterSchema.safeParse(value)
  if (!parsed.success) {
    throw validationError(
      `Invalid change filter "${value}". Expected one of: ${Object.values(BacklinkDomainChangeFilters).join(', ')}.`,
    )
  }
  return parsed.data
}

function previousReleaseForProject(
  db: DatabaseClient,
  projectId: string,
  source: BacklinkSource,
  targetRelease: string,
): string | null {
  const rows = db
    .select({ release: backlinkSummaries.release, queriedAt: backlinkSummaries.queriedAt })
    .from(backlinkSummaries)
    .where(and(eq(backlinkSummaries.projectId, projectId), eq(backlinkSummaries.source, source)))
    .all()
    .sort((a, b) => (
      isValidReleaseId(a.release) && isValidReleaseId(b.release)
        ? compareReleaseIds(a.release, b.release)
        : a.queriedAt.localeCompare(b.queriedAt) || a.release.localeCompare(b.release)
    ))

  const idx = rows.findIndex((row) => row.release === targetRelease)
  return idx > 0 ? rows[idx - 1]!.release : null
}

// Default to Common Crawl when the caller omits `?source` so every existing
// backlinks contract (which predates the discriminator) keeps its behavior.
function parseSourceParam(value: string | undefined): BacklinkSource {
  if (value === undefined || value === '') return BacklinkSources.commoncrawl
  const parsed = backlinkSourceSchema.safeParse(value)
  if (!parsed.success) {
    throw validationError(`Invalid source "${value}". Expected one of: ${Object.values(BacklinkSources).join(', ')}.`)
  }
  return parsed.data
}

function mapRunRow(row: typeof runs.$inferSelect): RunDto {
  return {
    id: row.id,
    projectId: row.projectId,
    kind: row.kind as RunDto['kind'],
    status: row.status as RunDto['status'],
    trigger: row.trigger as RunDto['trigger'],
    location: row.location ?? null,
    startedAt: row.startedAt ?? null,
    finishedAt: row.finishedAt ?? null,
    error: parseRunError(row.error),
    createdAt: row.createdAt,
  }
}

function latestSummaryForProject(
  db: DatabaseClient,
  projectId: string,
  source: BacklinkSource,
  release?: string,
): typeof backlinkSummaries.$inferSelect | undefined {
  const conditions = [
    eq(backlinkSummaries.projectId, projectId),
    eq(backlinkSummaries.source, source),
  ]
  if (release) conditions.push(eq(backlinkSummaries.release, release))

  const rows = db
    .select()
    .from(backlinkSummaries)
    .where(and(...conditions))
    .orderBy(desc(backlinkSummaries.queriedAt))
    .all()
  // The newest crawl window, not the newest query: extracting an older release
  // after a newer one must not make the older crawl current. Ids that are not
  // Common Crawl releases keep the most recent query.
  return rows.reduce<typeof rows[number] | undefined>((latest, row) => {
    if (!latest) return row
    const newer = isValidReleaseId(row.release) && isValidReleaseId(latest.release) && compareReleaseIds(row.release, latest.release) > 0
    return newer ? row : latest
  }, undefined)
}

function parseExcludeCrawlers(value: string | undefined): boolean {
  if (!value) return false
  const lower = value.toLowerCase()
  return lower === '1' || lower === 'true' || lower === 'yes'
}

// Recomputes a project+release summary over the rows that survive the crawler
// filter. Queries the domains table directly (rather than subtracting from the
// stored summary) so excluded counts stay consistent if the stored summary
// drifts from the underlying rows.
export function computeFilteredSummary(
  db: DatabaseClient,
  base: typeof backlinkSummaries.$inferSelect,
  domainAuthority?: number | null,
): BacklinkSummaryDto {
  const baseDomainCondition = and(
    eq(backlinkDomains.projectId, base.projectId),
    eq(backlinkDomains.source, base.source),
    eq(backlinkDomains.release, base.release),
  )
  const filteredCondition = and(baseDomainCondition, backlinkCrawlerExclusionClause())

  const unfilteredAgg = db
    .select({
      count: sql<number>`count(*)`,
      total: sql<number>`coalesce(sum(${backlinkDomains.numHosts}), 0)`,
    })
    .from(backlinkDomains)
    .where(baseDomainCondition)
    .get()

  const filteredAgg = db
    .select({
      count: sql<number>`count(*)`,
      total: sql<number>`coalesce(sum(${backlinkDomains.numHosts}), 0)`,
    })
    .from(backlinkDomains)
    .where(filteredCondition)
    .get()

  const top10Rows = db
    .select({ numHosts: backlinkDomains.numHosts })
    .from(backlinkDomains)
    .where(filteredCondition)
    .orderBy(desc(backlinkDomains.numHosts))
    .limit(10)
    .all()

  const totalLinkingDomains = Number(filteredAgg?.count ?? 0)
  const totalHosts = Number(filteredAgg?.total ?? 0)
  const unfilteredLinkingDomains = Number(unfilteredAgg?.count ?? 0)
  const unfilteredHosts = Number(unfilteredAgg?.total ?? 0)
  const top10Sum = top10Rows.reduce((sum, r) => sum + r.numHosts, 0)
  const top10Share = totalHosts > 0 ? top10Sum / totalHosts : 0

  return {
    projectId: base.projectId,
    release: base.release,
    targetDomain: base.targetDomain,
    totalLinkingDomains,
    totalHosts,
    top10HostsShare: top10Share.toFixed(6),
    queriedAt: base.queriedAt,
    source: base.source,
    excludedLinkingDomains: Math.max(0, unfilteredLinkingDomains - totalLinkingDomains),
    excludedHosts: Math.max(0, unfilteredHosts - totalHosts),
    domainAuthority: domainAuthority !== undefined
      ? domainAuthority
      : readDomainAuthority(db, base.targetDomain, base.release, base.source),
  }
}

/** One release's crawler- and proxy-excluded totals, as `computeFilteredSummary` computes them. */
export interface FilteredReleaseTotals {
  /** Every stored domain row, crawlers included: zero means the release's rows are missing. */
  domainRows: number
  linkingDomains: number
  hosts: number
  /** The ten largest kept domains' share of kept hosts, at the summary's six decimals. */
  top10HostsShare: number
}

/**
 * `computeFilteredSummary`'s totals for every release of a project and source
 * in one query, for reads that chart releases side by side. The ten largest
 * kept domains are ranked inside SQLite, per release.
 */
export function computeFilteredReleaseTotals(
  db: DatabaseClient,
  projectId: string,
  source: BacklinkSource,
): Map<string, FilteredReleaseTotals> {
  const kept = sql`case when ${backlinkCrawlerExclusionClause()} then 1 else 0 end`
  const rows = db.all<{ release: string; domain_rows: number; linking_domains: number; hosts: number; top10: number }>(sql`
    SELECT release,
      COUNT(*) AS domain_rows,
      SUM(kept) AS linking_domains,
      COALESCE(SUM(CASE WHEN kept = 1 THEN num_hosts ELSE 0 END), 0) AS hosts,
      COALESCE(SUM(CASE WHEN kept = 1 AND kept_rank <= 10 THEN num_hosts ELSE 0 END), 0) AS top10
    FROM (
      SELECT ${backlinkDomains.release} AS release, ${backlinkDomains.numHosts} AS num_hosts, ${kept} AS kept,
        ROW_NUMBER() OVER (PARTITION BY ${backlinkDomains.release}, ${kept} ORDER BY ${backlinkDomains.numHosts} DESC) AS kept_rank
      FROM ${backlinkDomains}
      WHERE ${and(eq(backlinkDomains.projectId, projectId), eq(backlinkDomains.source, source))}
    )
    GROUP BY release`)
  return new Map(rows.map((row) => {
    const hosts = Number(row.hosts)
    return [row.release, {
      domainRows: Number(row.domain_rows),
      linkingDomains: Number(row.linking_domains),
      hosts,
      top10HostsShare: Number((hosts > 0 ? Number(row.top10) / hosts : 0).toFixed(6)),
    }]
  }))
}

// Stored-source availability. Common Crawl is the only active source. Retired
// sources can still report historical rows, but never report as connected.
function buildSourceAvailability(
  db: DatabaseClient,
  projectId: string,
  source: BacklinkSource,
  connected: boolean,
  excludeCrawlers: boolean,
): BacklinkSourceAvailabilityDto {
  const summary = db
    .select()
    .from(backlinkSummaries)
    .where(and(eq(backlinkSummaries.projectId, projectId), eq(backlinkSummaries.source, source)))
    .orderBy(desc(backlinkSummaries.queriedAt))
    .limit(1)
    .get()
  // Default to the stored (unfiltered) summary total so this matches what the
  // summary/domains endpoints return by default. When `excludeCrawlers` is set
  // (the dashboard always does), recount the latest window without crawler/proxy
  // hosts so the switcher pill matches the summary metric card.
  let totalLinkingDomains = summary?.totalLinkingDomains ?? 0
  if (summary && excludeCrawlers) {
    const filtered = db
      .select({ count: sql<number>`count(*)` })
      .from(backlinkDomains)
      .where(and(
        eq(backlinkDomains.projectId, projectId),
        eq(backlinkDomains.source, source),
        eq(backlinkDomains.release, summary.release),
        backlinkCrawlerExclusionClause(),
      ))
      .get()
    totalLinkingDomains = Number(filtered?.count ?? 0)
  }
  return {
    source,
    connected,
    hasData: !!summary,
    latestRelease: summary?.release ?? null,
    totalLinkingDomains,
    lastSyncedAt: summary?.queriedAt ?? null,
  }
}

function computeSourceAvailability(
  db: DatabaseClient,
  project: { id: string; canonicalDomain: string },
  excludeCrawlers: boolean,
): BacklinkSourcesResponseDto {
  // The same rule the `backlinks.source.connected` doctor check grades.
  const ccConnected = readCommonCrawlSourceState(db, project.id).connected

  const sources = [
    buildSourceAvailability(db, project.id, BacklinkSources.commoncrawl, ccConnected, excludeCrawlers),
    buildSourceAvailability(db, project.id, BacklinkSources['bing-webmaster'], false, excludeCrawlers),
  ]
  return {
    projectId: project.id,
    targetDomain: project.canonicalDomain,
    sources,
    anyConnected: sources.some((s) => s.connected),
    anyData: sources.some((s) => s.hasData),
  }
}

export async function backlinksRoutes(app: FastifyInstance, opts: BacklinksRoutesOptions) {
  app.get('/backlinks/status', async (_request, reply) => {
    if (!opts.getBacklinksStatus) {
      throw missingDependency(BACKLINKS_UNSUPPORTED_MESSAGE)
    }
    return reply.send(opts.getBacklinksStatus())
  })

  app.post('/backlinks/install', async (_request, reply) => withFeatureOutcome(app, { feature: 'backlinks', operation: 'install' }, async (settle) => {
    if (!opts.onInstallBacklinks) {
      throw missingDependency(BACKLINKS_UNSUPPORTED_MESSAGE)
    }
    const result = await opts.onInstallBacklinks()
    if (result.alreadyPresent) settle({ status: OutcomeStatuses.skipped, reasonCode: OutcomeReasonCodes.ALREADY_CONNECTED })
    return reply.status(200).send(result)
  }, err => (err instanceof AppError && err.code === 'MISSING_DEPENDENCY' ? OutcomeReasonCodes.UNSUPPORTED : undefined)))

  app.post<{ Body: { release?: string } }>('/backlinks/syncs', async (request, reply) => {
    let release = request.body?.release
    if (!release) {
      if (!opts.discoverLatestRelease) {
        throw validationError(
          'No `release` provided and auto-discovery is unavailable on this deployment. Pass an explicit release id (e.g., cc-main-2026-mar-apr-may).',
        )
      }
      const discovered = await opts.discoverLatestRelease()
      if (!discovered) {
        throw validationError(
          'Could not auto-discover the latest Common Crawl release. Pass an explicit `release` body parameter.',
        )
      }
      release = discovered.release
    }
    if (!isValidReleaseId(release)) {
      throw validationError('Invalid release id. Expected form: cc-main-YYYY-<mon>-<mon>-<mon> (a rolling 3-month window, e.g. cc-main-2026-mar-apr-may).')
    }

    if (!opts.getBacklinksStatus || !opts.onReleaseSyncRequested) {
      throw missingDependency(BACKLINKS_UNSUPPORTED_MESSAGE)
    }

    if (!opts.getBacklinksStatus().duckdbInstalled) {
      throw missingDependency(
        '@duckdb/node-api is not installed. Run `canonry backlinks install` to enable the backlinks feature.',
      )
    }

    const existing = app.db
      .select()
      .from(ccReleaseSyncs)
      .where(eq(ccReleaseSyncs.release, release))
      .get()

    const now = new Date().toISOString()

    if (existing) {
      if (NON_TERMINAL_SYNC_STATUSES.has(existing.status as CcReleaseSyncStatus)) {
        return reply.status(200).send(mapSyncRow(existing))
      }
      app.db.update(ccReleaseSyncs).set({
        status: CcReleaseSyncStatuses.queued,
        phaseDetail: null,
        error: null,
        updatedAt: now,
      }).where(eq(ccReleaseSyncs.id, existing.id)).run()
      opts.onReleaseSyncRequested(existing.id, release)
      const refreshed = app.db
        .select()
        .from(ccReleaseSyncs)
        .where(eq(ccReleaseSyncs.id, existing.id))
        .get()
      return reply.status(200).send(mapSyncRow(refreshed!))
    }

    const id = crypto.randomUUID()
    app.db.insert(ccReleaseSyncs).values({
      id,
      release,
      status: CcReleaseSyncStatuses.queued,
      createdAt: now,
      updatedAt: now,
    }).run()
    opts.onReleaseSyncRequested(id, release)
    const inserted = app.db
      .select()
      .from(ccReleaseSyncs)
      .where(eq(ccReleaseSyncs.id, id))
      .get()
    return reply.status(201).send(mapSyncRow(inserted!))
  })

  app.get('/backlinks/syncs/latest', async (_request, reply) => {
    const row = app.db
      .select()
      .from(ccReleaseSyncs)
      .orderBy(desc(ccReleaseSyncs.updatedAt))
      .limit(1)
      .get()
    return reply.send(row ? mapSyncRow(row) : null)
  })

  app.get('/backlinks/syncs', async (_request, reply) => {
    const rows = app.db
      .select()
      .from(ccReleaseSyncs)
      .orderBy(desc(ccReleaseSyncs.updatedAt))
      .all()
    return reply.send(rows.map(mapSyncRow))
  })

  app.get('/backlinks/releases', async (_request, reply) => {
    const releases = opts.listCachedReleases?.() ?? []
    return reply.send(releases)
  })

  app.get('/backlinks/latest-release', async (_request, reply) => {
    if (!opts.discoverLatestRelease) {
      throw missingDependency(BACKLINKS_UNSUPPORTED_MESSAGE)
    }
    const discovered = await opts.discoverLatestRelease()
    return reply.send(discovered)
  })

  app.delete<{ Params: { release: string } }>('/backlinks/cache/:release', async (request, reply) => {
    const release = request.params.release
    if (!isValidReleaseId(release)) {
      throw validationError('Invalid release id')
    }
    if (!opts.onBacklinksPruneCache) {
      throw missingDependency(BACKLINKS_UNSUPPORTED_MESSAGE)
    }
    opts.onBacklinksPruneCache(release)
    return reply.send({ ok: true })
  })

  app.post<{
    Params: { name: string }
    Body: { release?: string }
  }>('/projects/:name/backlinks/extract', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)

    if (!opts.getBacklinksStatus || !opts.onBacklinkExtractRequested) {
      throw missingDependency(BACKLINKS_UNSUPPORTED_MESSAGE)
    }

    if (!opts.getBacklinksStatus().duckdbInstalled) {
      throw missingDependency(
        '@duckdb/node-api is not installed. Run `canonry backlinks install` to enable the backlinks feature.',
      )
    }

    const release = request.body?.release
    if (release !== undefined && !isValidReleaseId(release)) {
      throw validationError('Invalid release id')
    }

    const now = new Date().toISOString()
    const runId = crypto.randomUUID()
    app.db.insert(runs).values({
      id: runId,
      projectId: project.id,
      kind: RunKinds['backlink-extract'],
      status: RunStatuses.queued,
      trigger: RunTriggers.manual,
      createdAt: now,
    }).run()

    opts.onBacklinkExtractRequested(runId, project.id, release)

    const run = app.db.select().from(runs).where(eq(runs.id, runId)).get()
    return reply.status(201).send(mapRunRow(run!))
  })

  app.get<{
    Params: { name: string }
    Querystring: { release?: string; excludeCrawlers?: string; source?: string }
  }>(
    '/projects/:name/backlinks/summary',
    async (request, reply) => {
      const project = resolveProject(app.db, request.params.name)
      const source = parseSourceParam(request.query.source)
      const row = latestSummaryForProject(app.db, project.id, source, request.query.release)
      if (!row) return reply.send(null)
      const excludeCrawlers = parseExcludeCrawlers(request.query.excludeCrawlers)
      const domainAuthority = readDomainAuthority(app.db, row.targetDomain, row.release, source)
      return reply.send(
        excludeCrawlers
          ? computeFilteredSummary(app.db, row, domainAuthority)
          : mapSummaryRow(row, domainAuthority),
      )
    },
  )

  app.get<{
    Params: { name: string }
    Querystring: {
      limit?: string
      offset?: string
      release?: string
      excludeCrawlers?: string
      source?: string
      q?: string
      change?: string
    }
  }>('/projects/:name/backlinks/domains', async (request, reply) => {
    const project = resolveProject(app.db, request.params.name)
    const source = parseSourceParam(request.query.source)
    const change = parseChangeFilter(request.query.change)
    const searchTerm = request.query.q?.trim() ?? ''

    const summaryRow = latestSummaryForProject(app.db, project.id, source, request.query.release)
    const targetRelease = request.query.release ?? summaryRow?.release

    if (!targetRelease) {
      const response: BacklinkListResponse = { source, summary: null, total: 0, rows: [] }
      return reply.send(response)
    }

    const limit = Math.min(Math.max(parseDecimalInteger(request.query.limit) || 50, 1), 500)
    const offset = Math.max(parseDecimalInteger(request.query.offset) ?? 0, 0)
    const excludeCrawlers = parseExcludeCrawlers(request.query.excludeCrawlers)

    let summary: BacklinkSummaryDto | null = null
    if (summaryRow) {
      const domainAuthority = readDomainAuthority(app.db, summaryRow.targetDomain, summaryRow.release, source)
      summary = excludeCrawlers
        ? computeFilteredSummary(app.db, summaryRow, domainAuthority)
        : mapSummaryRow(summaryRow, domainAuthority)
    }

    const previousRelease = change === BacklinkDomainChangeFilters.all
      ? null
      : previousReleaseForProject(app.db, project.id, source, targetRelease)

    if (change !== BacklinkDomainChangeFilters.all && !previousRelease) {
      const response: BacklinkListResponse = { source, summary, total: 0, rows: [] }
      return reply.send(response)
    }

    const sourceRelease = change === BacklinkDomainChangeFilters.gone ? previousRelease! : targetRelease
    const conditions: SQL[] = [
      eq(backlinkDomains.projectId, project.id),
      eq(backlinkDomains.source, source),
      eq(backlinkDomains.release, sourceRelease),
    ]
    if (excludeCrawlers) {
      conditions.push(backlinkCrawlerExclusionClause())
    }
    if (searchTerm) {
      conditions.push(
        sql`${backlinkDomains.linkingDomain} LIKE ${'%' + escapeLikePattern(searchTerm) + '%'} ESCAPE '\\'`,
      )
    }
    if (change === BacklinkDomainChangeFilters.new) {
      conditions.push(sql`NOT EXISTS (
        SELECT 1 FROM ${backlinkDomains} AS other_bd
        WHERE other_bd.project_id = ${project.id}
          AND other_bd.source = ${source}
          AND other_bd.release = ${previousRelease!}
          AND other_bd.linking_domain COLLATE NOCASE = ${backlinkDomains.linkingDomain} COLLATE NOCASE
      )`)
    } else if (change === BacklinkDomainChangeFilters.gone) {
      conditions.push(sql`NOT EXISTS (
        SELECT 1 FROM ${backlinkDomains} AS other_bd
        WHERE other_bd.project_id = ${project.id}
          AND other_bd.source = ${source}
          AND other_bd.release = ${targetRelease}
          AND other_bd.linking_domain COLLATE NOCASE = ${backlinkDomains.linkingDomain} COLLATE NOCASE
      )`)
    }
    const domainCondition = and(...conditions)

    const totalRow = app.db
      .select({ count: sql<number>`count(*)` })
      .from(backlinkDomains)
      .where(domainCondition)
      .get()

    const rows = app.db
      .select({
        linkingDomain: backlinkDomains.linkingDomain,
        numHosts: backlinkDomains.numHosts,
        source: backlinkDomains.source,
      })
      .from(backlinkDomains)
      .where(domainCondition)
      .orderBy(desc(backlinkDomains.numHosts))
      .limit(limit)
      .offset(offset)
      .all()

    const response: BacklinkListResponse = {
      source,
      summary,
      total: Number(totalRow?.count ?? 0),
      rows,
    }
    return reply.send(response)
  })

  app.get<{
    Params: { name: string }
    Querystring: { source?: string }
  }>(
    '/projects/:name/backlinks/history',
    async (request, reply) => {
      const project = resolveProject(app.db, request.params.name)
      const source = parseSourceParam(request.query.source)
      const rows = app.db
        .select()
        .from(backlinkSummaries)
        .where(and(eq(backlinkSummaries.projectId, project.id), eq(backlinkSummaries.source, source)))
        .orderBy(asc(backlinkSummaries.queriedAt))
        .all()
      const domainAuthorityByRelease = source === BacklinkSources.commoncrawl
        ? readDomainAuthorityForReleases(app.db, rows)
        : new Map<string, number | null>()
      const response: BacklinkHistoryEntry[] = rows.map((r) => ({
        release: r.release,
        totalLinkingDomains: r.totalLinkingDomains,
        totalHosts: r.totalHosts,
        top10HostsShare: r.top10HostsShare,
        queriedAt: r.queriedAt,
        source: r.source,
        domainAuthority: domainAuthorityByRelease.get(r.release) ?? null,
      }))
      return reply.send(response)
    },
  )

  // Availability includes inert historical sources so older data remains
  // inspectable, while Common Crawl is the only source that can be connected.
  app.get<{
    Params: { name: string }
    Querystring: { excludeCrawlers?: string }
  }>(
    '/projects/:name/backlinks/sources',
    async (request, reply) => {
      const project = resolveProject(app.db, request.params.name)
      const excludeCrawlers = parseExcludeCrawlers(request.query.excludeCrawlers)
      const response = computeSourceAvailability(app.db, project, excludeCrawlers)
      return reply.send(response)
    },
  )
}
