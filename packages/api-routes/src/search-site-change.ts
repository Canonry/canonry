import { and, eq, inArray } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { operationInProgress, RunKinds, RunStatuses } from '@canonry/canonry-contracts'
import {
  bingCoverageSnapshots, bingCrawlStats, bingInboundLinks, bingLinkedPages, bingLinkSyncs, bingKeywordStats, bingPageStats, bingQueryStats,
  bingSiteSnapshots, bingSitemaps, bingTrafficDaily, bingUrlInspections,
  gscAiPageMonths, gscAiPageReads, gscSurfaceCoverage, gscSurfaceDailyTotals, gscCoverageSnapshots, gscDailyTotals, gscDataWatermarks, gscQueryDailyTotals,
  gscSearchData, gscSitemaps, gscIssueNotifyState, gscUrlInspections, projects, runs, sitemapListSyncs, storedSearchSites,
} from '@canonry/canonry-db'
import { moveConnectionHistory } from './connection-history.js'
import { writeAuditLog } from './helpers.js'

type Database = FastifyInstance['db']
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

const searchSites = {
  google: {
    connection: 'gsc',
    tables: [gscSearchData, gscDailyTotals, gscQueryDailyTotals, gscDataWatermarks, gscSurfaceDailyTotals, gscSurfaceCoverage, gscAiPageMonths, gscAiPageReads, gscUrlInspections, gscCoverageSnapshots, gscSitemaps],
    runs: [RunKinds['gsc-sync'], RunKinds['inspect-sitemap']],
  },
  bing: {
    connection: 'bing',
    // Keyword demand measures a query in a market independently of the site.
    tables: [bingTrafficDaily, bingKeywordStats, bingQueryStats, bingPageStats, bingCrawlStats, bingCoverageSnapshots, bingSiteSnapshots, bingSitemaps, bingUrlInspections, bingLinkSyncs, bingLinkedPages, bingInboundLinks],
    runs: [RunKinds['bing-sync'], RunKinds['bing-inspect'], RunKinds['bing-inspect-sitemap']],
  },
} as const

function siteIdentity(site: string | null | undefined): string | null {
  if (!site) return null
  if (/^sc-domain:/i.test(site)) return site.toLowerCase()
  return URL.parse(site)?.href ?? site
}

export function isSameSearchSite(left: string | null | undefined, right: string | null | undefined): boolean {
  return siteIdentity(left) === siteIdentity(right)
}

type Engine = keyof typeof searchSites

function siteRecord(engine: Engine, projectId: string) {
  return and(eq(storedSearchSites.projectId, projectId), eq(storedSearchSites.engine, engine))
}

/** The site the project's live rows came from. Undefined for rows stored before sites were recorded. */
function recordedSite(tx: Transaction, engine: Engine, projectId: string): string | undefined {
  return tx.select().from(storedSearchSites).where(siteRecord(engine, projectId)).get()?.site
}

/**
 * Rows a running sync still writes would land in the next site's tables, so a project
 * whose live rows change site waits for its own runs. A project whose rows already come
 * from the next site has nothing to wait for: every run records its site before it writes.
 */
function refuseDuringSync(
  tx: Transaction, engine: Engine, projectIds: string[], previousSite: string | null | undefined, nextSite: string | null | undefined,
): void {
  const moving = projectIds.filter(projectId => (recordedSite(tx, engine, projectId) ?? siteIdentity(previousSite)) !== siteIdentity(nextSite))
  const active = tx.select({ id: runs.id }).from(runs).where(and(
    inArray(runs.projectId, moving),
    inArray(runs.kind, searchSites[engine].runs),
    inArray(runs.status, [RunStatuses.running, RunStatuses.queued]),
  )).get()
  if (active) throw operationInProgress('A site sync or inspection is in progress. Retry the connection change when it finishes.', { runId: active.id })
}

function recordMove(
  tx: Transaction, engine: Engine, projectId: string, domain: string, actor: string,
  diff: { previousSite: string | null; nextSite: string | null; archived: number; restored: number },
): void {
  if (!diff.archived && !diff.restored) return
  writeAuditLog(tx, {
    projectId,
    actor,
    action: engine === 'google' ? 'gsc.history-moved' : 'bing.history-moved',
    entityType: engine === 'google' ? 'google_connection' : 'bing_connection',
    entityId: domain,
    diff,
  })
}

/**
 * Puts away the history of the site the project leaves, and brings back what was kept
 * for the one it selects. The rows came from the site recorded with them. Only rows
 * stored before sites were recorded are taken for those of `selected`.
 */
function moveHistory(
  tx: Transaction, engine: Engine, projectId: string, domain: string,
  selected: string | null | undefined, nextSite: string | null | undefined, actor: string,
): void {
  const stored = recordedSite(tx, engine, projectId)
  const next = siteIdentity(nextSite)
  if (stored === next) return
  const previous = stored ?? siteIdentity(selected)
  // Which sitemaps an engine holds is a current fact, read again by the next sync.
  if (previous !== next) {
    tx.delete(sitemapListSyncs).where(and(eq(sitemapListSyncs.projectId, projectId), eq(sitemapListSyncs.engine, engine))).run()
    // The next site's first inspection is a silent baseline again, not news against this site's.
    if (engine === 'google') tx.delete(gscIssueNotifyState).where(eq(gscIssueNotifyState.projectId, projectId)).run()
  }
  const moved = moveConnectionHistory(tx, searchSites[engine], projectId, previous, next)
  tx.delete(storedSearchSites).where(siteRecord(engine, projectId)).run()
  if (next) tx.insert(storedSearchSites).values({ projectId, engine, site: next }).run()
  recordMove(tx, engine, projectId, domain, actor, { previousSite: previous, nextSite: nextSite ?? null, ...moved })
}

/**
 * Every job and route calls this before it stores rows of the selected `site`. The
 * config file can change outside the product, with an older copy put back or a
 * connection taken out. Another site's rows are then put away here, and what was
 * kept for this one returns, before new rows join it.
 */
export function claimSearchSite(db: Database, engine: Engine, project: { id: string; canonicalDomain: string }, site: string): void {
  db.transaction(tx => moveHistory(tx, engine, project.id, project.canonicalDomain, site, site, 'system'), { behavior: 'immediate' })
}

function projectsOnDomain(tx: Transaction, canonicalDomain: string): string[] {
  return tx.select({ id: projects.id }).from(projects).where(eq(projects.canonicalDomain, canonicalDomain)).all().map(project => project.id)
}

/** Refuses a site change now that `changeSearchSite` would refuse later, before the caller commits anything else. */
export function assertSearchSiteCanChange(
  tx: Transaction, engine: Engine, canonicalDomain: string, previousSite: string | null | undefined, nextSite: string | null | undefined,
): void {
  refuseDuringSync(tx, engine, projectsOnDomain(tx, canonicalDomain), previousSite, nextSite)
}

/** The site each engine's connection on a domain has selected, if any. */
export type SearchSiteLookup = (engine: Engine, canonicalDomain: string) => string | null | undefined

/**
 * A project that changes domain takes on that domain's connections, so the site its rows
 * belong to changes too. A preview only checks that they could move now: moving a large
 * history can pause the server for a minute, even in a transaction that is rolled back.
 */
export function moveSearchHistoryToDomain(
  tx: Transaction, projectId: string, previousDomain: string, nextDomain: string, siteOf: SearchSiteLookup | undefined, mode: 'commit' | 'preview' = 'commit',
): void {
  if (!siteOf || previousDomain === nextDomain) return
  for (const engine of ['google', 'bing'] as const) {
    const previousSite = siteOf(engine, previousDomain)
    const nextSite = siteOf(engine, nextDomain)
    refuseDuringSync(tx, engine, [projectId], previousSite, nextSite)
    if (mode === 'commit') moveHistory(tx, engine, projectId, nextDomain, previousSite, nextSite, 'api')
  }
}

/**
 * Site-specific evidence has no property ID, so the live tables hold one site at
 * a time, recorded in `stored_search_sites`. Leaving a site archives its rows, and
 * selecting a site brings back what was archived for it. Rows of an unknown site,
 * which earlier versions left on a domain change, are archived without one before
 * a site is selected.
 *
 * `write` saves the connection. If it throws, no history moves.
 */
export function changeSearchSite<T>(
  db: Database,
  engine: Engine,
  canonicalDomain: string,
  previousSite: string | null | undefined,
  nextSite: string | null | undefined,
  write: (tx: Transaction) => T,
  actor = 'api',
): T {
  return db.transaction((tx) => {
    assertSearchSiteCanChange(tx, engine, canonicalDomain, previousSite, nextSite)
    for (const projectId of projectsOnDomain(tx, canonicalDomain)) moveHistory(tx, engine, projectId, canonicalDomain, previousSite, nextSite, actor)
    return write(tx)
  })
}
