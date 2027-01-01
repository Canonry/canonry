import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { sql } from 'drizzle-orm'
import { expect, onTestFinished, test } from 'vitest'
import {
  createClient, gscReportBreakdowns, gscSurfaceCoverage, gscSurfaceDailyTotals, migrate, MIGRATION_VERSIONS, type DatabaseClient, type MigrationVersion,
} from '../src/index.js'
import { insertLegacyProject, insertLegacyRow } from './legacy-rows.js'

// v8's own migrations took their numbers from 242 up and moved on each time main
// shipped one of them, so a database that opened both a v8 preview and main skipped
// some of one or the other, depending on which ran first and on that preview's numbers.
// One that opened two previews can skip main's versions before the first and after it.

const NOW = '2026-10-05T00:00:00.000Z'

/** Migrated from nothing, or from a copy of an older database. */
function tempDb(versions = MIGRATION_VERSIONS, older?: Buffer): DatabaseClient {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-v8-preview-'))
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

/**
 * Every table, index and trigger, with the words of the SQL that made it. The words are
 * sorted, because added columns stand in the order their migrations happened to run.
 */
function schema(db: DatabaseClient) {
  return (db.all(sql.raw("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name")) as Array<{ type: string; name: string; sql: string }>)
    .map((entry) => ({ ...entry, sql: entry.sql.split(/[\s,()]+/).sort().join(' ') }))
}

/** v8's own, before the repair. Most previews had the first three, the last ones all of them. */
const v8Own = ['create-project-notes', 'ga-page-metrics', 'add-backlink-domain-ranks', 'gsc-report-details', 'v8-preview-report-days']
  .map((name) => MIGRATION_VERSIONS.find((mv) => mv.name === name)!)
const firstThree = v8Own.slice(0, 3)
/** Where the previews saved Google's AI figures, before 7.215.0 had tables for them. */
const report: MigrationVersion[] = [
  {
    version: 0,
    name: 'gsc-report-days',
    statements: [
      `CREATE TABLE IF NOT EXISTS gsc_report_days (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        scope TEXT NOT NULL,
        search_type TEXT NOT NULL,
        date TEXT NOT NULL,
        clicks INTEGER NOT NULL,
        impressions INTEGER NOT NULL,
        position REAL,
        aggregation TEXT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (project_id, scope, search_type, date)
      ) WITHOUT ROWID`,
      `CREATE TABLE IF NOT EXISTS gsc_report_breakdowns (
        project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        scope TEXT NOT NULL,
        search_type TEXT NOT NULL,
        dimension TEXT NOT NULL,
        date TEXT NOT NULL,
        value TEXT NOT NULL,
        clicks INTEGER NOT NULL,
        impressions INTEGER NOT NULL,
        position REAL,
        PRIMARY KEY (project_id, scope, search_type, dimension, date, value)
      ) WITHOUT ROWID`,
    ],
  },
  { version: 0, name: 'drop-gsc-ai-daily-totals', statements: ['DROP TABLE IF EXISTS gsc_ai_daily_totals'] },
]

/** A preview's own repair: main's versions before that preview's, and what v8 had by then. */
const repair = (version: number, first: number, own: MigrationVersion[]): MigrationVersion => ({
  version,
  name: 'v8-preview-repair',
  statements: [],
  run: (db) => {
    for (const mv of [...MIGRATION_VERSIONS.filter((main) => main.version >= 242 && main.version < first), ...own]) {
      for (const statement of mv.statements) {
        // A column that is already there counts as added.
        try { db.run(sql.raw(statement)) } catch (error) { if (!String((error as Error).cause).includes('duplicate column name')) throw error }
      }
      mv.run?.(db)
    }
  },
})

/** The preview whose own migrations began at `first`, as it stood when its last one was `last`. */
function preview(first: number, last: number): MigrationVersion[] {
  const own = first === 250 ? v8Own : first === 245 ? firstThree : [...firstThree, ...report]
  const rest = first === 245
    // A repair, a table since replaced, and its replacement.
    ? [
        repair(248, 245, firstThree),
        { version: 249, name: 'gsc-ai-daily-totals', statements: ['CREATE TABLE IF NOT EXISTS gsc_ai_daily_totals (id TEXT PRIMARY KEY)'] },
        { version: 250, name: 'gsc-report-days', statements: report.flatMap((mv) => mv.statements) },
      ]
    : [repair(first + 5, first, own)]
  return [...MIGRATION_VERSIONS.filter((mv) => mv.version < first), ...own.map((mv, index) => ({ ...mv, version: first + index })), ...rest]
    .filter((mv) => mv.version <= last)
}

test('a database that applied the v8 migrations under their earlier numbers catches up (v258)', () => {
  /** The newest of main's versions, which all come before v8's own. */
  const newest = firstThree[0]!.version - 1
  const current = schema(tempDb())
  const beforeBoth = tempDb(MIGRATION_VERSIONS.filter((mv) => mv.version < 242)).$client.serialize()
  const previews = [[242, 244], [243, 245], [244, 246], [245, 247], [245, 248], [245, 249], [245, 250], [246, 251], [248, 253], [249, 254], [250, 255]] as const
  /** The only preview that left out main's v243 and did not run it again wherever main had passed its v248. */
  const again = [245, 250] as const
  const afterFirst = tempDb(preview(...previews[0]), beforeBoth).$client.serialize()
  for (const [older, [first, last]] of [...previews.map((ran) => [beforeBoth, ran] as const), [afterFirst, again] as const]) {
    // Where main had gone as far as the preview, the preview ran nothing.
    for (let main = first - 1; main < last && main <= newest; main += 1) {
      const order = `${older === afterFirst ? 'the first preview, ' : ''}main to v${main}, then the preview numbered from v${first} to v${last}`
      const db = tempDb(MIGRATION_VERSIONS.filter((mv) => mv.version <= main), older)
      migrate(db, preview(first, last))
      // The last preview's own repair left nothing missing after main's newest.
      if (first < 250 || main < newest) expect(schema(db), order).not.toEqual(current)
      const notes = db.all(sql`SELECT 1 FROM sqlite_master WHERE name = 'project_notes'`).map(() => ({ id: 'note-1', body: 'Kept' }))
      insertLegacyProject(db, { id: 'project-1', createdAt: NOW })
      for (const note of notes) {
        insertLegacyRow(db, 'project_notes', {
          ...note, project_id: 'project-1', occurred_on: '2026-12-21', author_name: 'Sam', created_at: NOW, updated_at: NOW,
        })
      }
      insertLegacyRow(db, 'runs', { id: 'run-1', project_id: 'project-1', kind: 'gsc-sync', status: 'completed', trigger: 'manual', created_at: NOW })
      insertLegacyRow(db, 'gsc_search_data', {
        id: 'row-1', project_id: 'project-1', sync_run_id: 'run-1', date: '2026-10-01', query: 'bakery', page: '/', impressions: 4, created_at: NOW,
      })
      // A row without its parent must not stop the repair where that copies its table.
      db.$client.pragma('foreign_keys = OFF')
      insertLegacyRow(db, 'crawler_verification_manifests_hourly', {
        project_id: 'project-1', source_id: 'gone', ts_hour: '2026-10-01T00', bot_id: 'bot', verification_status: 'verified', path_normalized: '/', status: 200,
        manifest_id: 'list-1', hits: 3, created_at: NOW, updated_at: NOW,
      })
      db.$client.pragma('foreign_keys = ON')

      migrate(db)

      expect(schema(db), order).toEqual(current)
      expect(db.all(sql`SELECT id, body FROM project_notes`), order).toEqual(notes)
      // Only v251 takes the id away: where main ran it already, the whole table is not copied again.
      expect(db.all(sql`SELECT id, query, impressions FROM gsc_search_data`), order).toEqual([{ id: main < 251 ? null : 'row-1', query: 'bakery', impressions: 4 }])
      expect(db.all(sql`SELECT hits FROM crawler_verification_manifests_hourly`), order).toEqual([{ hits: 3 }])
    }
  }
})

test("the days of Google's AI figures that a v8 preview saved stay (v257)", () => {
  const db = tempDb(preview(249, 254))
  for (const id of ['project-1', 'project-2']) insertLegacyProject(db, { id, createdAt: NOW })
  const day = (scope: string, type: string, date: string, impressions: number, position: number | null = null, project = 'project-1') => insertLegacyRow(db, 'gsc_report_days', {
    project_id: project, scope, search_type: type, date: `2026-11-${date}`, clicks: 1, impressions, position, aggregation: 'byProperty', created_at: `2026-12-${date}T00:00:00Z`,
  })
  // The preview saved a zero for each day without an impression, also for those before Google first showed the site.
  for (const [date, impressions] of [['01', 0], ['02', 100], ['03', 0], ['04', 50]] as const) day('overall', 'web', date, impressions, 4.5)
  for (const [date, impressions] of [['01', 0], ['02', 0], ['03', 10], ['04', 0]] as const) day('generativeAi', 'web', date, impressions)
  // Google showed another site a day earlier.
  day('overall', 'web', '01', 30, 2, 'project-2')
  // A sync broke off here and left a day unread.
  for (const date of ['02', '04']) day('overall', 'discover', date, 20)
  const part = { project_id: 'project-1', scope: 'generativeAi', search_type: 'web', dimension: 'page', date: '2026-11-03', value: 'https://example.com/a', clicks: 1, impressions: 10, position: null }
  insertLegacyRow(db, 'gsc_report_breakdowns', part)
  insertLegacyRow(db, 'archived_connection_history', {
    project_id: 'project-1', connection: 'gsc', property_id: 'sc-domain:example.org', table_name: 'gsc_report_breakdowns',
    columns: JSON.stringify(Object.keys(part)), rows: JSON.stringify([Object.values(part)]), archived_at: NOW,
  })

  migrate(db)

  expect(db.select().from(gscSurfaceDailyTotals).all().map(({ scope, type, date, impressions, position, aggregation }) => [scope, type, date, impressions, position, aggregation])).toEqual([
    ['generativeAi', 'web', '2026-11-03', 10, null, 'byProperty'],
    ['overall', 'discover', '2026-11-02', 20, null, 'byProperty'], ['overall', 'discover', '2026-11-04', 20, null, 'byProperty'],
    ['overall', 'web', '2026-11-02', 100, 4.5, 'byProperty'], ['overall', 'web', '2026-11-04', 50, 4.5, 'byProperty'],
    ['overall', 'web', '2026-11-01', 30, 2, 'byProperty'],
  ])
  const read = { projectId: 'project-1', coveredFrom: '2026-11-02', coveredThrough: '2026-11-04', detailedFrom: '2026-11-02', detailedThrough: '2026-11-04', syncedAt: '2026-12-04T00:00:00Z' }
  const first = { coveredFrom: '2026-11-01', coveredThrough: '2026-11-01', detailedFrom: '2026-11-01', detailedThrough: '2026-11-01', syncedAt: '2026-12-01T00:00:00Z' }
  expect(db.select().from(gscSurfaceCoverage).all()).toEqual([
    { ...read, scope: 'generativeAi', type: 'web' }, { ...read, scope: 'overall', type: 'web' }, { projectId: 'project-2', scope: 'overall', type: 'web', ...first },
  ])
  expect(db.select().from(gscReportBreakdowns).all()).toEqual([
    { projectId: 'project-1', scope: 'generativeAi', type: 'web', dimension: 'page', date: '2026-11-03', value: 'https://example.com/a', clicks: 1, impressions: 10, position: null },
  ])
  // What was put away for another site fits the table again too.
  expect(db.all(sql`SELECT json_extract(columns, '$[2]') AS renamed FROM archived_connection_history`)).toEqual([{ renamed: 'type' }])
  expect(db.all(sql`SELECT name FROM sqlite_master WHERE name = 'gsc_report_days'`)).toEqual([])
})

test("what main saved of Google's figures wins over what a v8 preview saved (v257)", () => {
  const db = tempDb(MIGRATION_VERSIONS.filter((mv) => mv.version <= 249))
  migrate(db, preview(249, 254))
  insertLegacyProject(db, { id: 'project-1', createdAt: NOW })
  insertLegacyRow(db, 'gsc_surface_daily_totals', { project_id: 'project-1', scope: 'overall', type: 'web', date: '2026-11-03', clicks: 2, impressions: 200 })
  insertLegacyRow(db, 'gsc_surface_coverage', {
    project_id: 'project-1', scope: 'overall', type: 'web', covered_from: '2026-11-01', covered_through: '2026-11-03', synced_at: NOW,
  })
  for (const date of ['2026-11-02', '2026-11-03']) {
    insertLegacyRow(db, 'gsc_report_days', {
      project_id: 'project-1', scope: 'overall', search_type: 'web', date, clicks: 1, impressions: 20, position: 3, aggregation: 'byProperty', created_at: NOW,
    })
  }

  migrate(db)

  const days = db.select().from(gscSurfaceDailyTotals).orderBy(gscSurfaceDailyTotals.date).all()
  expect(days.map(({ date, clicks, impressions }) => [date, clicks, impressions])).toEqual([['2026-11-02', 1, 20], ['2026-11-03', 2, 200]])
  // No day counts as read with its pages, countries and devices, so the next sync reads them all.
  expect(db.select().from(gscSurfaceCoverage).all()).toEqual([
    { projectId: 'project-1', scope: 'overall', type: 'web', coveredFrom: '2026-11-01', coveredThrough: '2026-11-03', detailedFrom: null, detailedThrough: null, syncedAt: NOW },
  ])
})
