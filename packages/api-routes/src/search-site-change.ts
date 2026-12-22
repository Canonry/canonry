import { and, eq, getTableName, inArray, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { operationInProgress, RunKinds, RunStatuses } from '@canonry/canonry-contracts'
import {
  archivedConnectionHistory, bingCoverageSnapshots, bingCrawlStats, bingKeywordStats, bingPageStats, bingQueryStats,
  bingSiteSnapshots, bingSitemaps, bingTrafficDaily, bingUrlInspections,
  gscCoverageSnapshots, gscDailyTotals, gscDataWatermarks, gscQueryDailyTotals,
  gscSearchData, gscSitemaps, gscUrlInspections, projects, runs, sitemapListSyncs,
} from '@canonry/canonry-db'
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

const ARCHIVE_CHUNK_ROWS = 500

function columnsOf(tx: Transaction, table: string) {
  return tx.all<{ name: string; required: number }>(sql`SELECT name, "notnull" AS required FROM pragma_table_info(${table})`)
}

function archiveOf(engine: Engine, projectId: string, site: string) {
  return and(
    eq(archivedConnectionHistory.projectId, projectId),
    eq(archivedConnectionHistory.connection, searchSites[engine].connection),
    eq(archivedConnectionHistory.propertyId, site),
  )
}

function hasArchive(tx: Transaction, engine: Engine, projectId: string, site: string | null | undefined): boolean {
  const identity = siteIdentity(site)
  return identity !== null && tx.select({ site: archivedConnectionHistory.propertyId }).from(archivedConnectionHistory)
    .where(archiveOf(engine, projectId, identity)).limit(1).get() !== undefined
}

/**
 * Takes the project's live rows out, into the archive when their site is known.
 * Live rows replace an older archive of the same table and site: they are newer,
 * and `gsc_search_data` has no unique key to keep a day from counting twice.
 */
function removeLiveRows(tx: Transaction, engine: Engine, projectId: string, site: string | null, archivedAt: string): number {
  let removed = 0
  for (const table of searchSites[engine].tables) {
    const name = getTableName(table)
    const live = tx.get(sql`SELECT 1 FROM ${sql.identifier(name)} WHERE project_id = ${projectId} LIMIT 1`)
    if (!live) continue
    if (site) {
      tx.delete(archivedConnectionHistory).where(and(archiveOf(engine, projectId, site), eq(archivedConnectionHistory.tableName, name))).run()
      const columns = columnsOf(tx, name).map(column => column.name)
      const values = sql.join(columns.map(column => sql.identifier(column)), sql`, `)
      tx.run(sql`
        INSERT INTO archived_connection_history (project_id, connection, property_id, table_name, columns, rows, archived_at)
        SELECT ${projectId}, ${searchSites[engine].connection}, ${site}, ${name}, ${JSON.stringify(columns)}, json_group_array(json_array(${values})), ${archivedAt}
        FROM (
          SELECT *, (row_number() OVER () - 1) / ${sql.raw(String(ARCHIVE_CHUNK_ROWS))} AS archive_chunk
          FROM ${sql.identifier(name)} WHERE project_id = ${projectId}
        ) GROUP BY archive_chunk`)
    }
    removed += tx.delete(table).where(eq(table.projectId, projectId)).run().changes
  }
  return removed
}

/**
 * Moves a site's archived rows back into the live tables.
 *
 * A sync run deleted meanwhile takes its rows with it, as it would have in the
 * live table: its link becomes NULL, or the row goes when the link is required.
 * Anything else that does not fit fails the whole change and loses nothing.
 */
function restoreArchive(tx: Transaction, engine: Engine, projectId: string, site: string): number {
  const archive = archiveOf(engine, projectId, site)
  let restored = 0
  for (const table of searchSites[engine].tables) {
    const name = getTableName(table)
    const live = new Map(columnsOf(tx, name).map(column => [column.name, column.required]))
    const shapes = tx.selectDistinct({ columns: archivedConnectionHistory.columns }).from(archivedConnectionHistory)
      .where(and(archive, eq(archivedConnectionHistory.tableName, name))).all()
    for (const { columns } of shapes) {
      const kept = columns.flatMap((column, index) => live.has(column) ? [{ column, value: sql`json_extract(archived.value, ${`$[${index}]`})` }] : [])
      const run = kept.find(({ column }) => column === 'sync_run_id')?.value
      restored += tx.run(sql`
        INSERT INTO ${sql.identifier(name)} (${sql.join(kept.map(({ column }) => sql.identifier(column)), sql`, `)})
        SELECT ${sql.join(kept.map(({ column, value }) => column === 'sync_run_id' ? sql`(SELECT id FROM runs WHERE id = ${value})` : value), sql`, `)}
        FROM archived_connection_history AS history, json_each(history.rows) AS archived
        WHERE history.project_id = ${projectId} AND history.connection = ${searchSites[engine].connection} AND history.property_id = ${site}
          AND history.table_name = ${name} AND history.columns = ${JSON.stringify(columns)}
          ${run && live.get('sync_run_id') ? sql`AND EXISTS (SELECT 1 FROM runs WHERE id = ${run})` : sql``}`).changes
    }
  }
  tx.delete(archivedConnectionHistory).where(archive).run()
  return restored
}

/** Rows a running sync still writes would land in the next site's tables. */
function refuseDuringSync(tx: Transaction, engine: Engine, projectIds: string[]): void {
  const active = tx.select({ id: runs.id }).from(runs).where(and(
    inArray(runs.projectId, projectIds),
    inArray(runs.kind, searchSites[engine].runs),
    inArray(runs.status, [RunStatuses.running, RunStatuses.queued]),
  )).get()
  if (active) throw operationInProgress('A site sync or inspection is in progress. Retry the connection change when it finishes.', { runId: active.id })
}

/** Puts away the history of the site the project leaves, and brings back what was kept for the one it selects. */
function moveHistory(
  tx: Transaction, engine: Engine, projectId: string, domain: string,
  previousSite: string | null | undefined, nextSite: string | null | undefined, actor: string,
): void {
  const from = siteIdentity(previousSite)
  const to = siteIdentity(nextSite)
  // Which sitemaps an engine holds is a current fact, read again by the next sync.
  tx.delete(sitemapListSyncs).where(and(
    eq(sitemapListSyncs.projectId, projectId), eq(sitemapListSyncs.engine, engine),
  )).run()
  const removed = removeLiveRows(tx, engine, projectId, from, new Date().toISOString())
  const restored = to ? restoreArchive(tx, engine, projectId, to) : 0
  if (removed || restored) writeAuditLog(tx, {
    projectId,
    actor,
    action: engine === 'google' ? 'gsc.history-moved' : 'bing.history-moved',
    entityType: engine === 'google' ? 'google_connection' : 'bing_connection',
    entityId: domain,
    diff: { previousSite: previousSite ?? null, nextSite: nextSite ?? null, archived: from ? removed : 0, deleted: from ? 0 : removed, restored },
  })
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

/** A project that changes domain takes on that domain's connections, so the site its rows belong to changes too. */
export function moveSearchHistoryToDomain(
  tx: Transaction, projectId: string, previousDomain: string, nextDomain: string, siteOf: SearchSiteLookup | undefined, actor = 'api',
): void {
  if (!siteOf || previousDomain === nextDomain) return
  for (const engine of ['google', 'bing'] as const) {
    const previousSite = siteOf(engine, previousDomain)
    const nextSite = siteOf(engine, nextDomain)
    if (isSameSearchSite(previousSite, nextSite)) continue
    // A project can hold rows on a domain without a site: earlier versions left them
    // there on a domain change. Whose they are is unknown, so the project keeps them,
    // unless its next site has history of its own to bring back.
    if (!previousSite && !hasArchive(tx, engine, projectId, nextSite)) continue
    refuseDuringSync(tx, engine, [projectId])
    moveHistory(tx, engine, projectId, nextDomain, previousSite, nextSite, actor)
  }
}

/**
 * Site-specific evidence has no property ID, so the live tables hold one site at
 * a time. Leaving a site archives its rows, and selecting a site brings back
 * what was archived for it. Rows from an unknown site are deleted.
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
