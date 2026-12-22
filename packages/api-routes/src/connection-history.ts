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

function columnsOf(tx: Transaction, table: string) {
  return tx.all<{ name: string; required: number }>(sql`SELECT name, "notnull" AS required FROM pragma_table_info(${table})`)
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
 * Takes the project's live rows out, into the archive when their property is known.
 * Live rows replace an older archive of the same table and property: they are newer,
 * and `gsc_search_data` has no unique key to keep a day from counting twice.
 */
function removeLiveRows(tx: Transaction, source: HistorySource, projectId: string, propertyId: string | null, archivedAt: string): number {
  let removed = 0
  for (const table of source.tables) {
    const name = getTableName(table)
    const live = tx.get(sql`SELECT 1 FROM ${sql.identifier(name)} WHERE project_id = ${projectId} LIMIT 1`)
    if (!live) continue
    if (propertyId) {
      tx.delete(archivedConnectionHistory).where(and(archiveOf(source, projectId, propertyId), eq(archivedConnectionHistory.tableName, name))).run()
      const columns = columnsOf(tx, name).map(column => column.name)
      const values = sql.join(columns.map(column => sql.identifier(column)), sql`, `)
      tx.run(sql`
        INSERT INTO archived_connection_history (project_id, connection, property_id, table_name, columns, rows, archived_at)
        SELECT ${projectId}, ${source.connection}, ${propertyId}, ${name}, ${JSON.stringify(columns)}, json_group_array(json_array(${values})), ${archivedAt}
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
 * Moves a property's archived rows back into the live tables.
 *
 * A sync run deleted meanwhile takes its rows with it, as it would have in the
 * live table: its link becomes NULL, or the row goes when the link is required.
 * Anything else that does not fit fails the whole change and loses nothing.
 */
function restoreArchive(tx: Transaction, source: HistorySource, projectId: string, propertyId: string): number {
  const archive = archiveOf(source, projectId, propertyId)
  let restored = 0
  for (const table of source.tables) {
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
        WHERE history.project_id = ${projectId} AND history.connection = ${source.connection} AND history.property_id = ${propertyId}
          AND history.table_name = ${name} AND history.columns = ${JSON.stringify(columns)}
          ${run && live.get('sync_run_id') ? sql`AND EXISTS (SELECT 1 FROM runs WHERE id = ${run})` : sql``}`).changes
    }
  }
  tx.delete(archivedConnectionHistory).where(archive).run()
  return restored
}

/**
 * Puts away the live rows, which came from `from`, and brings back what was kept
 * for `to`. The live tables hold one site or property at a time, so rows whose
 * property is unknown (null) are deleted.
 */
export function moveConnectionHistory(
  tx: Transaction, source: HistorySource, projectId: string, from: string | null, to: string | null,
): { archived: number; deleted: number; restored: number } {
  const removed = removeLiveRows(tx, source, projectId, from, new Date().toISOString())
  const restored = to ? restoreArchive(tx, source, projectId, to) : 0
  return { archived: from ? removed : 0, deleted: from ? 0 : removed, restored }
}
