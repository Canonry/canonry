import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getTableName, is } from 'drizzle-orm'
import { getTableConfig, SQLiteSyncDialect, SQLiteTable } from 'drizzle-orm/sqlite-core'
import { expect, test } from 'vitest'
import * as schema from '../src/index.js'

interface MigratedIndex {
  name: string
  isUnique: number
  partial: number
  columns: string
}

test('a fresh migration records each version, checkpoints the WAL and creates the declared schema', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-parity-'))
  const dbPath = path.join(tmpDir, 'parity.db')
  const db = schema.createClient(dbPath)
  const sqlite = db.$client
  try {
    // Pass a copy to exercise every real migration instead of the cached snapshot.
    schema.migrate(db, [...schema.MIGRATION_VERSIONS])
    expect(sqlite.pragma('foreign_keys', { simple: true })).toBe(1)
    expect(fs.statSync(`${dbPath}-wal`).size).toBe(0)

    // Bootstrap SQL precedes v2. An out-of-order or reused version would be
    // silently skipped by an installation that recorded a higher version.
    const declared = schema.MIGRATION_VERSIONS.map(({ version, name }) => ({ version, name }))
    expect(declared.map(v => v.version)).toEqual(declared.map((_, i) => i + 2))
    expect(new Set(declared.map(v => v.name)).size).toBe(declared.length)
    expect(sqlite.prepare('SELECT version, name FROM _migrations ORDER BY version').all()).toEqual(declared)

    const columns = sqlite.prepare<[string], { name: string; pk: number; required: number }>(
      'SELECT name, pk, "notnull" AS required FROM pragma_table_info(?) ORDER BY pk',
    )
    const dialect = new SQLiteSyncDialect()
    const indexSql = sqlite.prepare<[string], string>("SELECT sql FROM sqlite_schema WHERE type = 'index' AND name = ?").pluck()
    const indexes = sqlite.prepare<[string], MigratedIndex>(`
      SELECT lower(i.name) AS name, i."unique" AS isUnique, i.partial,
             (SELECT json_group_array(name ORDER BY seqno) FROM pragma_index_info(i.name)) AS columns
      FROM pragma_index_list(?) AS i
    `)
    // Each id is one constraint. Matching its rows independently would accept
    // separate project and run references in place of a single project/run key.
    const references = sqlite.prepare<[string], string>(`
      SELECT json_array("table", on_delete, on_update,
                        json_group_array("from" ORDER BY seq), json_group_array("to" ORDER BY seq))
      FROM pragma_foreign_key_list(?) GROUP BY id
    `).pluck()
    const missing: string[] = []
    const tables = Object.values(schema).filter(value => is(value, SQLiteTable))
    expect(tables.length).toBeGreaterThan(0)
    for (const table of tables) {
      const config = getTableConfig(table)
      const name = config.name
      const actualColumns = columns.all(name)
      const columnNames = new Set(actualColumns.map(c => c.name))
      if (columnNames.size === 0) {
        missing.push(`table ${name}`)
        continue
      }
      for (const column of config.columns) {
        if (!columnNames.has(column.name)) missing.push(`column ${name}.${column.name}`)
      }
      const primary = [...config.columns.filter(c => c.primary), ...config.primaryKeys.flatMap(k => k.columns)]
      expect.soft(actualColumns.filter(c => c.pk).map(c => c.name), `${name} primary key`).toEqual(primary.map(c => c.name))

      const actualIndexes = indexes.all(name)
      const uniqueKeys = [...config.columns.filter(c => c.isUnique).map(c => [c]), ...config.uniqueConstraints.map(k => k.columns)]
      for (const key of uniqueKeys) {
        const tuple = JSON.stringify(key.map(c => c.name))
        if (!actualIndexes.some(i => i.isUnique && !i.partial && i.columns === tuple)) missing.push(`${name} UNIQUE ${tuple}`)
      }
      for (const { config: index } of config.indexes) {
        const actual = actualIndexes.find(i => i.name === index.name.toLowerCase())
        if (!actual) missing.push(`index ${name}.${index.name}`)
        else if (index.unique) {
          const tuple = index.columns.map(c => {
            if (!('name' in c)) throw new Error(`Unsupported expression in unique index ${index.name}`)
            return c.name
          })
          expect.soft(actual, index.name).toMatchObject({ isUnique: 1, partial: Number(!!index.where), columns: JSON.stringify(tuple) })
          if (index.where) {
            const query = dialect.sqlToQuery(index.where)
            expect(query.params).toEqual([])
            const predicate = query.sql.replaceAll(`"${name}".`, '').replaceAll(/"(\w+)"/g, '$1')
            expect.soft(indexSql.get(index.name)?.split(/\bWHERE\s+/i)[1], index.name).toBe(predicate)
          }
        }
      }

      const expected = config.foreignKeys.map(key => {
        const ref = key.reference()
        const parent = getTableName(ref.foreignTable)
        const action = (key.onDelete ?? 'no action').toUpperCase()
        const update = (key.onUpdate ?? 'no action').toUpperCase()
        const fields = ref.columns.map(c => c.name)
        // SQLite skips an entire tuple when a sibling is null. A TEXT
        // primary key alone does not entail NOT NULL on a rowid table.
        if (fields.includes('project_id') && ref.columns.every(c => c.name === 'project_id' || c.notNull)) {
          for (const field of fields) {
            if (field === 'project_id') continue
            // The persistence suites exercise the insert and update
            // guards on these two legacy TEXT primary keys (v240–241).
            if (name === 'sentiment_results' && field === 'work_item_id') continue
            if (name === 'site_crawl_run_requests' && field === 'run_id') continue
            expect.soft(actualColumns.find(c => c.name === field)?.required, `${name}.${field}`).toBe(1)
          }
        }
        return JSON.stringify([parent, action, update, fields, ref.foreignColumns.map(c => c.name)])
      })
      expect.soft(references.all(name).sort(), `${name} foreign keys`).toEqual(expected.sort())
    }
    expect(missing).toEqual([])

    // A project delete cascades one row at a time, and SQLite looks up the rows
    // pointing at each one. With no index it reads that whole table every time:
    // a project with 16,000 runs would block the server for about two hours.
    const keys = sqlite.prepare<[], { child: string; parent: string; action: string; columns: string }>(`
      SELECT t.name AS child, f."table" AS parent, f.on_delete AS action, json_group_array(f."from" ORDER BY f.seq) AS columns
      FROM sqlite_schema AS t, pragma_foreign_key_list(t.name) AS f
      WHERE t.type = 'table' GROUP BY t.name, f.id
    `).all()
    const unindexed: string[] = []
    const deletedWithProject = new Set(['projects'])
    // A Set also visits the tables added while it is being walked.
    for (const parent of deletedWithProject) {
      for (const key of keys.filter(k => k.parent === parent)) {
        const fields = JSON.parse(key.columns) as string[]
        const plan = sqlite.prepare<string[], { detail: string }>(
          `EXPLAIN QUERY PLAN SELECT 1 FROM "${key.child}" WHERE ${fields.map(f => `"${f}" = ?`).join(' AND ')}`,
        ).all(...fields)
        if (plan.some(step => step.detail.startsWith('SCAN'))) unindexed.push(`${key.child}(${fields.join(', ')}) -> ${parent}`)
        if (key.action === 'CASCADE') deletedWithProject.add(key.child)
      }
    }
    expect([...deletedWithProject]).toEqual(expect.arrayContaining(['runs', 'traffic_sources', 'query_snapshots']))
    expect(unindexed).toEqual([])
  } finally {
    sqlite.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
