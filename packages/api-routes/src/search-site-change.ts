import { and, eq, getTableName, inArray, sql } from 'drizzle-orm'
import type { FastifyInstance } from 'fastify'
import { operationInProgress, RunKinds, RunStatuses } from '@canonry/canonry-contracts'
import {
  archivedSearchHistory, bingCoverageSnapshots, bingCrawlStats, bingKeywordStats, bingPageStats, bingQueryStats,
  bingSiteSnapshots, bingSitemaps, bingTrafficDaily, bingUrlInspections,
  gscCoverageSnapshots, gscDailyTotals, gscDataWatermarks, gscQueryDailyTotals,
  gscSearchData, gscSitemaps, gscUrlInspections, projects, runs, sitemapListSyncs,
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

type Engine = keyof typeof searchSites

const ARCHIVE_CHUNK_ROWS = 500

function columnsOf(tx: Transaction, table: string) {
  return tx.all<{ name: string; required: number }>(sql`SELECT name, "notnull" AS required FROM pragma_table_info(${table})`)
}

function archiveOf(engine: Engine, projectId: string, site: string) {
  return and(
    eq(archivedSearchHistory.projectId, projectId), eq(archivedSearchHistory.engine, engine), eq(archivedSearchHistory.siteUrl, site),
  )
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
      tx.delete(archivedSearchHistory).where(and(archiveOf(engine, projectId, site), eq(archivedSearchHistory.tableName, name))).run()
      const columns = columnsOf(tx, name).map(column => column.name)
      const values = sql.join(columns.map(column => sql.identifier(column)), sql`, `)
      tx.run(sql`
        INSERT INTO archived_search_history (project_id, engine, site_url, table_name, columns, rows, archived_at)
        SELECT ${projectId}, ${engine}, ${site}, ${name}, ${JSON.stringify(columns)}, json_group_array(json_array(${values})), ${archivedAt}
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
    const shapes = tx.selectDistinct({ columns: archivedSearchHistory.columns }).from(archivedSearchHistory)
      .where(and(archive, eq(archivedSearchHistory.tableName, name))).all()
    for (const { columns } of shapes) {
      const kept = columns.flatMap((column, index) => live.has(column) ? [{ column, value: sql`json_extract(archived.value, ${`$[${index}]`})` }] : [])
      const run = kept.find(({ column }) => column === 'sync_run_id')?.value
      restored += tx.run(sql`
        INSERT INTO ${sql.identifier(name)} (${sql.join(kept.map(({ column }) => sql.identifier(column)), sql`, `)})
        SELECT ${sql.join(kept.map(({ column, value }) => column === 'sync_run_id' ? sql`(SELECT id FROM runs WHERE id = ${value})` : value), sql`, `)}
        FROM archived_search_history AS history, json_each(history.rows) AS archived
        WHERE history.project_id = ${projectId} AND history.engine = ${engine} AND history.site_url = ${site}
          AND history.table_name = ${name} AND history.columns = ${JSON.stringify(columns)}
          ${run && live.get('sync_run_id') ? sql`AND EXISTS (SELECT 1 FROM runs WHERE id = ${run})` : sql``}`).changes
    }
  }
  tx.delete(archivedSearchHistory).where(archive).run()
  return restored
}

/**
 * Site-specific evidence has no property ID, so the live tables hold one site at
 * a time. Leaving a site archives its rows, and selecting a site brings back
 * what was archived for it. Rows from an unknown site are deleted. Runs in the
 * caller's transaction.
 */
export function retireSearchSiteEvidence(
  tx: Transaction,
  engine: Engine,
  canonicalDomain: string,
  previousSite: string | null | undefined,
  nextSite: string | null | undefined,
  actor = 'api',
): void {
  if (isSameSearchSite(previousSite, nextSite)) return
  const from = siteIdentity(previousSite)
  const to = siteIdentity(nextSite)

  const sharing = tx.select({ id: projects.id }).from(projects).where(eq(projects.canonicalDomain, canonicalDomain))
  const active = tx.select({ id: runs.id }).from(runs).where(and(
    inArray(runs.projectId, sharing),
    inArray(runs.kind, searchSites[engine].runs),
    inArray(runs.status, [RunStatuses.running, RunStatuses.queued]),
  )).get()
  if (active) throw operationInProgress('A site sync or inspection is in progress. Retry the connection change when it finishes.', { runId: active.id })

  const now = new Date().toISOString()
  for (const project of sharing.all()) {
    // Which sitemaps an engine holds is a current fact, read again by the next sync.
    tx.delete(sitemapListSyncs).where(and(
      eq(sitemapListSyncs.projectId, project.id), eq(sitemapListSyncs.engine, engine),
    )).run()
    const removed = removeLiveRows(tx, engine, project.id, from, now)
    const restored = to ? restoreArchive(tx, engine, project.id, to) : 0
    if (removed || restored) writeAuditLog(tx, {
      projectId: project.id,
      actor,
      action: engine === 'google' ? 'gsc.history-moved' : 'bing.history-moved',
      entityType: engine === 'google' ? 'google_connection' : 'bing_connection',
      entityId: canonicalDomain,
      diff: { previousSite: previousSite ?? null, nextSite: nextSite ?? null, archived: from ? removed : 0, deleted: from ? 0 : removed, restored },
    })
  }
}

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
    retireSearchSiteEvidence(tx, engine, canonicalDomain, previousSite, nextSite, actor)
    return write(tx)
  })
}
