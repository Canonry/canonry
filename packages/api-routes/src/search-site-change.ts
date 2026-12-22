import { and, eq, inArray } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { operationInProgress, RunKinds, RunStatuses } from '@canonry/canonry-contracts'
import {
  archivedConnectionHistory, bingCoverageSnapshots, bingCrawlStats, bingKeywordStats, bingPageStats, bingQueryStats,
  bingSiteSnapshots, bingSitemaps, bingTrafficDaily, bingUrlInspections,
  gscCoverageSnapshots, gscDailyTotals, gscDataWatermarks, gscQueryDailyTotals,
  gscSearchData, gscSitemaps, gscUrlInspections, projects, runs, sitemapListSyncs,
} from '@canonry/canonry-db'
import { moveConnectionHistory, restoreConnectionHistory } from './connection-history.js'
import { writeAuditLog } from './helpers.js'

type Database = FastifyInstance['db']
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

const searchSites = {
  google: {
    connection: 'gsc',
    tables: [gscSearchData, gscDailyTotals, gscQueryDailyTotals, gscDataWatermarks, gscUrlInspections, gscCoverageSnapshots, gscSitemaps],
    runs: [RunKinds['gsc-sync'], RunKinds['inspect-sitemap']],
  },
  bing: {
    connection: 'bing',
    // Keyword demand measures a query in a market independently of the site.
    tables: [bingTrafficDaily, bingKeywordStats, bingQueryStats, bingPageStats, bingCrawlStats, bingCoverageSnapshots, bingSiteSnapshots, bingSitemaps, bingUrlInspections],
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

/** Rows a running sync still writes would land in the next site's tables. */
function refuseDuringSync(tx: Transaction, engine: Engine, projectIds: string[]): void {
  const active = tx.select({ id: runs.id }).from(runs).where(and(
    inArray(runs.projectId, projectIds),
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

/** Puts away the history of the site the project leaves, and brings back what was kept for the one it selects. */
function moveHistory(
  tx: Transaction, engine: Engine, projectId: string, domain: string,
  previousSite: string | null | undefined, nextSite: string | null | undefined, actor: string,
): void {
  // Which sitemaps an engine holds is a current fact, read again by the next sync.
  tx.delete(sitemapListSyncs).where(and(
    eq(sitemapListSyncs.projectId, projectId), eq(sitemapListSyncs.engine, engine),
  )).run()
  const moved = moveConnectionHistory(tx, searchSites[engine], projectId, siteIdentity(previousSite), siteIdentity(nextSite))
  recordMove(tx, engine, projectId, domain, actor, { previousSite: previousSite ?? null, nextSite: nextSite ?? null, ...moved })
}

function projectsOnDomain(tx: Transaction, canonicalDomain: string): string[] {
  return tx.select({ id: projects.id }).from(projects).where(eq(projects.canonicalDomain, canonicalDomain)).all().map(project => project.id)
}

/** Refuses a site change now that `changeSearchSite` would refuse later, before the caller commits anything else. */
export function assertSearchSiteCanChange(
  tx: Transaction, engine: Engine, canonicalDomain: string, previousSite: string | null | undefined, nextSite: string | null | undefined,
): void {
  if (!isSameSearchSite(previousSite, nextSite)) refuseDuringSync(tx, engine, projectsOnDomain(tx, canonicalDomain))
}

/** The site each engine's connection on a domain has selected, if any. */
export type SearchSiteLookup = (engine: Engine, canonicalDomain: string) => string | null | undefined

/**
 * A connection can come back without `changeSearchSite`, with an older copy of the
 * config file. That file is read at start, so this runs then: each selected site gets
 * back what was kept for it, before a job collects new rows.
 */
export function restoreSearchHistory(db: Database, siteOf: SearchSiteLookup, onError: (projectId: string, error: unknown) => void): void {
  const kept = db.selectDistinct({ projectId: projects.id, domain: projects.canonicalDomain, connection: archivedConnectionHistory.connection })
    .from(archivedConnectionHistory).innerJoin(projects, eq(projects.id, archivedConnectionHistory.projectId)).all()
  for (const { projectId, domain, connection } of kept) {
    const engine = (['google', 'bing'] as const).find(name => searchSites[name].connection === connection)
    const site = engine && siteOf(engine, domain)
    const propertyId = siteIdentity(site)
    if (!engine || !site || !propertyId) continue
    try {
      db.transaction((tx) => {
        const restored = restoreConnectionHistory(tx, searchSites[engine], projectId, propertyId)
        recordMove(tx, engine, projectId, domain, 'system', { previousSite: null, nextSite: site, archived: 0, restored })
      })
    } catch (error) {
      onError(projectId, error)
    }
  }
}

/** A project that changes domain takes on that domain's connections, so the site its rows belong to changes too. */
export function moveSearchHistoryToDomain(
  tx: Transaction, projectId: string, previousDomain: string, nextDomain: string, siteOf: SearchSiteLookup | undefined, actor = 'api',
): void {
  if (!siteOf || previousDomain === nextDomain) return
  for (const engine of ['google', 'bing'] as const) {
    const previousSite = siteOf(engine, previousDomain)
    const nextSite = siteOf(engine, nextDomain)
    if (isSameSearchSite(previousSite, nextSite)) continue
    refuseDuringSync(tx, engine, [projectId])
    moveHistory(tx, engine, projectId, nextDomain, previousSite, nextSite, actor)
  }
}

/**
 * Site-specific evidence has no property ID, so the live tables hold one site at
 * a time. Leaving a site archives its rows, and selecting a site brings back
 * what was archived for it. Rows of an unknown site, which earlier versions left
 * on a domain change, are archived without one before a site is selected.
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
    if (!isSameSearchSite(previousSite, nextSite)) {
      for (const projectId of projectsOnDomain(tx, canonicalDomain)) moveHistory(tx, engine, projectId, canonicalDomain, previousSite, nextSite, actor)
    }
    return write(tx)
  })
}
