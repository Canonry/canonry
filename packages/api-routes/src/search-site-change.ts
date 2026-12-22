import { and, eq, inArray } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { operationInProgress, RunKinds, RunStatuses } from '@canonry/canonry-contracts'
import {
  bingCoverageSnapshots, bingCrawlStats, bingKeywordStats, bingPageStats, bingQueryStats,
  bingSiteSnapshots, bingSitemaps, bingTrafficDaily, bingUrlInspections,
  gscCoverageSnapshots, gscDailyTotals, gscDataWatermarks, gscQueryDailyTotals,
  disconnectedSearchSites, gscSearchData, gscSitemaps, gscUrlInspections, projects, runs, sitemapListSyncs,
} from '@canonry/canonry-db'
import { writeAuditLog } from './helpers.js'

type Database = FastifyInstance['db']
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0]

const searchSites = {
  google: {
    tables: [gscSearchData, gscDailyTotals, gscQueryDailyTotals, gscDataWatermarks, gscUrlInspections, gscCoverageSnapshots, gscSitemaps],
    runs: [RunKinds['gsc-sync'], RunKinds['inspect-sitemap']],
  },
  bing: {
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

/** The site a project's kept history belongs to while its connection is removed. */
export function keptSearchHistory(db: Database | Transaction, engine: keyof typeof searchSites, projectId: string) {
  return db.select({ siteUrl: disconnectedSearchSites.siteUrl, disconnectedAt: disconnectedSearchSites.disconnectedAt })
    .from(disconnectedSearchSites)
    .where(and(eq(disconnectedSearchSites.projectId, projectId), eq(disconnectedSearchSites.engine, engine)))
    .get()
}

/**
 * Site-specific evidence has no property ID. Retire it in the caller's transaction.
 *
 * Disconnecting Bing (no next site) keeps the evidence and records its site, so
 * selecting that site again continues it. Any other site clears it: rows from
 * two sites cannot be told apart. Search Console still clears on disconnect.
 */
export function retireSearchSiteEvidence(
  tx: Transaction,
  engine: keyof typeof searchSites,
  canonicalDomain: string,
  previousSite: string | null | undefined,
  nextSite: string | null | undefined,
  actor = 'api',
): void {
  if (isSameSearchSite(previousSite, nextSite)) return

  const sharing = tx.select({ id: projects.id }).from(projects).where(eq(projects.canonicalDomain, canonicalDomain))
  const active = tx.select({ id: runs.id }).from(runs).where(and(
    inArray(runs.projectId, sharing),
    inArray(runs.kind, searchSites[engine].runs),
    inArray(runs.status, [RunStatuses.running, RunStatuses.queued]),
  )).get()
  if (active) throw operationInProgress('A site sync or inspection is in progress. Retry the connection change when it finishes.', { runId: active.id })

  const disconnectedAt = new Date().toISOString()
  for (const project of sharing.all()) {
    // Which sitemaps an engine holds is a current fact, so it goes either way.
    let removed = tx.delete(sitemapListSyncs).where(and(
      eq(sitemapListSyncs.projectId, project.id), eq(sitemapListSyncs.engine, engine),
    )).run().changes
    const kept = keptSearchHistory(tx, engine, project.id)
    tx.delete(disconnectedSearchSites).where(and(
      eq(disconnectedSearchSites.projectId, project.id), eq(disconnectedSearchSites.engine, engine),
    )).run()
    if (engine === 'bing' && previousSite && !nextSite) {
      tx.insert(disconnectedSearchSites).values({ projectId: project.id, engine, siteUrl: previousSite, disconnectedAt }).run()
      continue
    }
    if (!previousSite && kept && isSameSearchSite(kept.siteUrl, nextSite)) continue
    for (const table of searchSites[engine].tables) {
      removed += tx.delete(table).where(eq(table.projectId, project.id)).run().changes
    }
    if (removed) writeAuditLog(tx, {
      projectId: project.id,
      actor,
      action: engine === 'google' ? 'gsc.data-cleared' : 'bing.data-cleared',
      entityType: engine === 'google' ? 'google_connection' : 'bing_connection',
      entityId: canonicalDomain,
      diff: { previousSite: previousSite ?? null, nextSite: nextSite ?? null, removed },
    })
  }
}

export function changeSearchSite<T>(
  db: Database,
  engine: keyof typeof searchSites,
  canonicalDomain: string,
  previousSite: string | null | undefined,
  nextSite: string | null | undefined,
  write: (tx: Transaction) => T,
  actor = 'api',
): T {
  return db.transaction((tx) => {
    retireSearchSiteEvidence(tx, engine, canonicalDomain, previousSite, nextSite, actor)
    return write(tx)
  })
}
