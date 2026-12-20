import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { getTableName, is } from 'drizzle-orm'
import { getTableConfig, SQLiteTable } from 'drizzle-orm/sqlite-core'
import { expect, test } from 'vitest'
import { createClient, migrate, MIGRATION_VERSIONS } from '../src/index.js'
import * as schema from '../src/schema.js'

interface ForeignKey {
  from: string
  table: string
  to: string
  on_delete: string
}

test('a fresh migration records each version, checkpoints the WAL and creates the declared schema', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-parity-'))
  const dbPath = path.join(tmpDir, 'parity.db')
  const db = createClient(dbPath)
  const sqlite = db.$client
  try {
    // Pass a copy to exercise every real migration instead of the cached snapshot.
    migrate(db, [...MIGRATION_VERSIONS])
    expect(fs.statSync(`${dbPath}-wal`).size).toBe(0)

    // Bootstrap SQL precedes v2. An out-of-order or reused version would be
    // silently skipped by an installation that recorded a higher version.
    const declared = MIGRATION_VERSIONS.map(({ version, name }) => ({ version, name }))
    expect(declared.map(v => v.version)).toEqual(declared.map((_, i) => i + 2))
    expect(new Set(declared.map(v => v.name)).size).toBe(declared.length)
    expect(sqlite.prepare('SELECT version, name FROM _migrations ORDER BY version').all()).toEqual(declared)

    const columns = sqlite.prepare('SELECT name FROM pragma_table_info(?)').pluck()
    const indexes = sqlite.prepare('SELECT lower(name) FROM pragma_index_list(?)').pluck()
    const references = sqlite.prepare('SELECT * FROM pragma_foreign_key_list(?)')
    const missing: string[] = []
    let tablesChecked = 0
    let foreignKeysChecked = 0
    for (const table of Object.values(schema)) {
      if (!is(table, SQLiteTable)) continue
      tablesChecked++
      const config = getTableConfig(table)
      const name = config.name
      const columnNames = new Set(columns.all(name))
      if (columnNames.size === 0) {
        missing.push(`table ${name}`)
        continue
      }
      for (const column of config.columns) {
        if (!columnNames.has(column.name)) missing.push(`column ${name}.${column.name}`)
      }
      const indexNames = new Set(indexes.all(name))
      for (const index of config.indexes) {
        if (!indexNames.has(index.config.name.toLowerCase())) missing.push(`index ${name}.${index.config.name}`)
      }

      const actual = references.all(name) as ForeignKey[]
      for (const key of config.foreignKeys) {
        const ref = key.reference()
        const parent = getTableName(ref.foreignTable)
        const action = (key.onDelete ?? 'no action').toUpperCase()
        for (const [i, column] of ref.columns.entries()) {
          foreignKeysChecked++
          const target = ref.foreignColumns[i]!.name
          if (!actual.some(fk => fk.from === column.name && fk.table === parent && fk.to === target && fk.on_delete === action)) {
            missing.push(`${name}.${column.name} REFERENCES ${parent}.${target} ON DELETE ${action}`)
          }
        }
      }
    }
    expect(tablesChecked).toBeGreaterThan(50)
    expect(foreignKeysChecked).toBeGreaterThan(90)
    expect(missing).toEqual([])
  } finally {
    sqlite.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
})
