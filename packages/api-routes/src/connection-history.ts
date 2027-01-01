import { and, eq, getTableName, sql } from 'drizzle-orm'
import type { SQLiteColumn, SQLiteTable } from 'drizzle-orm/sqlite-core'
import type { FastifyInstance } from 'fastify'
import { archivedConnectionHistory } from '@canonry/canonry-db'

type Transaction = Parameters<Parameters<FastifyInstance['db']['transaction']>[0]>[0]

/** A connection, and the tables its syncs fill from the one site or property it has selected. */
export interface HistorySource {
  connection: 'gsc' | 'bing' | 'ga4'
  tables: readonly (SQLiteTable & { projectId: SQLiteColumn })[]
}

const ARCHIVE_CHUNK_ROWS = 500

/** Archives without a property are kept, but nothing brings them back. */
const NO_PROPERTY = ''

/** Every column but SQLite's own row number: another property's rows may have taken it by the time these return. */
function columnsOf(tx: Transaction, table: string) {
  return tx.all<{ name: string; required: number }>(sql`SELECT name, "notnull" AS required FROM pragma_table_info(${table})
    WHERE NOT (pk = 1 AND upper(type) = 'INTEGER' AND (SELECT count(*) FROM pragma_table_info(${table}) WHERE pk > 0) = 1)`)
}

function holdsRows(tx: Transaction, table: string, projectId: string): boolean {
  return tx.get(sql`SELECT 1 FROM ${sql.identifier(table)} WHERE project_id = ${projectId} LIMIT 1`) !== undefined
}

function archiveOf(source: HistorySource, projectId: string, propertyId: string) {
  return and(
    eq(archivedConnectionHistory.projectId, projectId),
    eq(archivedConnectionHistory.connection, source.connection),
    eq(archivedConnectionHistory.propertyId, propertyId),
  )
}

export function hasArchivedHistory(tx: Transaction, source: HistorySource, projectId: string, propertyId: string | null): boolean {
  return propertyId !== null && tx.select({ propertyId: archivedConnectionHistory.propertyId }).from(archivedConnectionHistory)
    .where(archiveOf(source, projectId, propertyId)).limit(1).get() !== undefined
}

/**
 * Moves the project's live rows into the archive of the property they came from,
 * or into one without a property when that is unknown. An older archive of the same
 * table and property loses its property: the live rows are newer, and `gsc_search_data`
 * has no unique key to keep a day from counting twice.
 */
function archiveLiveRows(tx: Transaction, source: HistorySource, projectId: string, propertyId: string | null, archivedAt: string): number {
  let archived = 0
  for (const table of source.tables) {
    const name = getTableName(table)
    if (!holdsRows(tx, name, projectId)) continue
    if (propertyId) {
      tx.update(archivedConnectionHistory).set({ propertyId: NO_PROPERTY })
        .where(and(archiveOf(source, projectId, propertyId), eq(archivedConnectionHistory.tableName, name))).run()
    }
    const columns = columnsOf(tx, name).map(column => column.name)
    const values = sql.join(columns.map(column => sql.identifier(column)), sql`, `)
    tx.run(sql`
      INSERT INTO archived_connection_history (project_id, connection, property_id, table_name, columns, rows, archived_at)
      SELECT ${projectId}, ${source.connection}, ${propertyId ?? NO_PROPERTY}, ${name}, ${JSON.stringify(columns)}, json_group_array(json_array(${values})), ${archivedAt}
      FROM (
        SELECT *, (row_number() OVER () - 1) / ${sql.raw(String(ARCHIVE_CHUNK_ROWS))} AS archive_chunk
        FROM ${sql.identifier(name)} WHERE project_id = ${projectId}
      ) GROUP BY archive_chunk`)
    archived += tx.delete(table).where(eq(table.projectId, projectId)).run().changes
  }
  return archived
}

/**
 * Moves a property's archived rows back into the live tables. A table that holds
 * rows again keeps its archive.
 *
 * A row whose sync run was deleted meanwhile returns without that link, or stays
 * out when the link is required. Anything else that does not fit fails the whole
 * change and loses nothing.
 */
function restoreConnectionHistory(tx: Transaction, source: HistorySource, projectId: string, propertyId: string): number {
  let restored = 0
  for (const table of source.tables) {
    const name = getTableName(table)
    const archive = and(archiveOf(source, projectId, propertyId), eq(archivedConnectionHistory.tableName, name))
    const shapes = tx.selectDistinct({ columns: archivedConnectionHistory.columns }).from(archivedConnectionHistory).where(archive).all()
    if (shapes.length === 0 || holdsRows(tx, name, projectId)) continue
    const live = new Map(columnsOf(tx, name).map(column => [column.name, column.required]))
    for (const { columns } of shapes) {
      const kept = columns.flatMap((column, index) => live.has(column) ? [{ column, value: sql`json_extract(archived.value, ${`$[${index}]`})` }] : [])
      const run = kept.find(({ column }) => column === 'sync_run_id')?.value
      restored += tx.run(sql`
        INSERT INTO ${sql.identifier(name)} (${sql.join(kept.map(({ column }) => sql.identifier(column)), sql`, `)})
        SELECT ${sql.join(kept.map(({ column, value }) => column === 'sync_run_id' ? sql`(SELECT id FROM runs WHERE id = ${value})` : value), sql`, `)}
        FROM archived_connection_history AS history, json_each(history.rows) AS archived
        WHERE history.project_id = ${projectId} AND history.connection = ${source.connection} AND history.property_id = ${propertyId}
          AND history.table_name = ${name} AND history.columns = ${JSON.stringify(columns)}
          ${run && live.get('sync_run_id') ? sql`AND EXISTS (SELECT 1 FROM runs WHERE id = ${run})` : sql``}`).changes
    }
    tx.delete(archivedConnectionHistory).where(archive).run()
  }
  return restored
}

/**
 * Puts away the live rows, which came from `from` (null when unknown), and brings
 * back what was kept for `to`. The live tables hold one site or property at a time.
 * Rows that already came from `to` stay.
 */
export function moveConnectionHistory(
  tx: Transaction, source: HistorySource, projectId: string, from: string | null, to: string | null,
): { archived: number; restored: number } {
  const archived = from === to ? 0 : archiveLiveRows(tx, source, projectId, from, new Date().toISOString())
  return { archived, restored: to ? restoreConnectionHistory(tx, source, projectId, to) : 0 }
}
