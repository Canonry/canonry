import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  bingUrlInspections,
  createClient,
  gscUrlInspections,
  migrate,
  MIGRATION_VERSIONS,
  type DatabaseClient,
} from '../src/index.js'
import { insertLegacyProject, insertLegacyRow } from './legacy-rows.js'

// v244 adds `local_blocked` / `local_block_reason` (issue #357) to both
// sitemap inspection tables. Both columns are nullable with no default, so
// every inspection stored before it reads as unchecked, and an older writer
// that omits the columns still inserts.

const LOCAL_BLOCK_VERSION = 244
const NOW = '2026-10-05T00:00:00.000Z'

/** Migrated from nothing, or from a copy of an older database. */
function tempDb(versions = MIGRATION_VERSIONS, older?: Buffer): DatabaseClient {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-inspection-local-block-'))
  const file = path.join(tmpDir, 'test.db')
  if (older) fs.writeFileSync(file, older)
  const db = createClient(file)
  onTestFinished(() => {
    db.$client.close()
    fs.rmSync(tmpDir, { recursive: true, force: true })
  })
  migrate(db, versions)
  return db
}

function columns(db: DatabaseClient, table: string) {
  return (db.all(sql.raw(`PRAGMA table_info('${table}')`)) as Array<{ name: string; notnull: number; dflt_value: string | null }>)
    .filter((entry) => entry.name === 'local_blocked' || entry.name === 'local_block_reason')
}

/** Every table, index and trigger, with the SQL that made it. */
function schema(db: DatabaseClient) {
  return db.all(sql.raw("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name"))
}

describe('inspection local block (v244)', () => {
  it('is registered under its name', () => {
    expect(MIGRATION_VERSIONS.find((mv) => mv.version === LOCAL_BLOCK_VERSION)?.name).toBe('inspection-local-block')
  })

  it('upgrades v243 inspections on both tables to unchecked', () => {
    const db = tempDb(MIGRATION_VERSIONS.filter((mv) => mv.version < LOCAL_BLOCK_VERSION))
    expect(columns(db, 'gsc_url_inspections')).toEqual([])
    expect(columns(db, 'bing_url_inspections')).toEqual([])
    insertLegacyProject(db, { id: 'legacy-project', createdAt: NOW })
    insertLegacyRow(db, 'gsc_url_inspections', {
      id: 'legacy-gsc',
      project_id: 'legacy-project',
      url: 'https://example.com/page',
      inspected_at: NOW,
      created_at: NOW,
    })
    insertLegacyRow(db, 'bing_url_inspections', {
      id: 'legacy-bing',
      project_id: 'legacy-project',
      url: 'https://example.com/page',
      inspected_at: NOW,
      created_at: NOW,
    })

    migrate(db)

    expect(columns(db, 'gsc_url_inspections')).toMatchObject([
      { name: 'local_blocked', notnull: 0, dflt_value: null },
      { name: 'local_block_reason', notnull: 0, dflt_value: null },
    ])
    expect(columns(db, 'bing_url_inspections')).toMatchObject([
      { name: 'local_blocked', notnull: 0, dflt_value: null },
      { name: 'local_block_reason', notnull: 0, dflt_value: null },
    ])
    expect(db.select({ localBlocked: gscUrlInspections.localBlocked, localBlockReason: gscUrlInspections.localBlockReason })
      .from(gscUrlInspections).where(eq(gscUrlInspections.id, 'legacy-gsc')).get())
      .toEqual({ localBlocked: null, localBlockReason: null })
    expect(db.select({ localBlocked: bingUrlInspections.localBlocked, localBlockReason: bingUrlInspections.localBlockReason })
      .from(bingUrlInspections).where(eq(bingUrlInspections.id, 'legacy-bing')).get())
      .toEqual({ localBlocked: null, localBlockReason: null })
  })

  it('lets an older writer that omits the columns insert', () => {
    const db = tempDb()
    insertLegacyProject(db, { id: 'project-1', createdAt: NOW })
    insertLegacyRow(db, 'gsc_url_inspections', {
      id: 'old-writer',
      project_id: 'project-1',
      url: 'https://example.com/page',
      inspected_at: NOW,
      created_at: NOW,
    })
    expect(db.select({ localBlocked: gscUrlInspections.localBlocked, localBlockReason: gscUrlInspections.localBlockReason })
      .from(gscUrlInspections).where(eq(gscUrlInspections.id, 'old-writer')).get())
      .toEqual({ localBlocked: null, localBlockReason: null })
  })

  // v8's own three migrations were numbered from 242, 243 and 244 while main
  // shipped those versions, so a database that opened both a v8 preview and main
  // skipped some of one or the other, depending on which ran first.
  it('catches up a database that applied the v8 migrations under their earlier numbers (v248)', () => {
    const previewNames = ['create-project-notes', 'ga-page-metrics', 'add-backlink-domain-ranks']
    const current = schema(tempDb())
    const beforeBoth = tempDb(MIGRATION_VERSIONS.filter((mv) => mv.version < 242)).$client.serialize()
    for (const first of [242, 243, 244]) {
      for (let main = first - 1; main <= 244; main += 1) {
        const order = `main to v${main}, then the preview numbered from v${first}`
        const db = tempDb(MIGRATION_VERSIONS.filter((mv) => mv.version <= main), beforeBoth)
        migrate(db, [
          ...MIGRATION_VERSIONS.filter((mv) => mv.version < first),
          ...MIGRATION_VERSIONS.filter((mv) => previewNames.includes(mv.name)).map((mv, index) => ({ ...mv, version: first + index })),
        ])
        expect(schema(db), order).not.toEqual(current)
        const notes = db.all(sql`SELECT 1 FROM sqlite_master WHERE name = 'project_notes'`).map(() => ({ id: 'note-1', body: 'Kept' }))
        insertLegacyProject(db, { id: 'project-1', createdAt: NOW })
        for (const note of notes) {
          insertLegacyRow(db, 'project_notes', {
            ...note, project_id: 'project-1', occurred_on: '2026-12-21', author_name: 'Sam', created_at: NOW, updated_at: NOW,
          })
        }

        migrate(db)

        expect(schema(db), order).toEqual(current)
        expect(db.all(sql`SELECT id, body FROM project_notes`), order).toEqual(notes)
      }
    }
  })

  it('is idempotent when the statement runs again', () => {
    const db = tempDb(MIGRATION_VERSIONS.filter((mv) => mv.version <= LOCAL_BLOCK_VERSION))
    insertLegacyProject(db, { id: 'project-1', createdAt: NOW })
    insertLegacyRow(db, 'bing_url_inspections', {
      id: 'b1',
      project_id: 'project-1',
      url: 'https://example.com/page',
      inspected_at: NOW,
      created_at: NOW,
    })
    db.update(bingUrlInspections)
      .set({ localBlocked: true, localBlockReason: 'robots-disallow' })
      .where(eq(bingUrlInspections.id, 'b1')).run()
    const migration = MIGRATION_VERSIONS.filter((mv) => mv.version === LOCAL_BLOCK_VERSION)
    // A retry after a crash between the ALTER and the `_migrations` row re-runs
    // the hook, which skips columns that already exist.
    db.$client.prepare('DELETE FROM _migrations WHERE version = ?').run(LOCAL_BLOCK_VERSION)
    expect(() => migrate(db, migration)).not.toThrow()
    expect(() => migrate(db)).not.toThrow()
    expect(db.select({ localBlocked: bingUrlInspections.localBlocked, localBlockReason: bingUrlInspections.localBlockReason })
      .from(bingUrlInspections).where(eq(bingUrlInspections.id, 'b1')).get())
      .toEqual({ localBlocked: true, localBlockReason: 'robots-disallow' })
    expect(db.$client.prepare('SELECT COUNT(*) AS count FROM _migrations WHERE version = ?').get(LOCAL_BLOCK_VERSION))
      .toEqual({ count: 1 })
  })
})
