import { onTestFinished, expect, test } from 'vitest'
import { createClient, migrate, MIGRATION_VERSIONS } from '../src/index.js'
import { insertLegacyProject } from './legacy-rows.js'

const NOW = '2026-12-01T00:00:00.000Z'

function before(version: number) {
  const db = createClient(':memory:')
  onTestFinished(() => { db.$client.close() })
  migrate(db, MIGRATION_VERSIONS.filter(mv => mv.version < version))
  insertLegacyProject(db, { id: 'p', createdAt: NOW })
  return db
}

test('v250 stores each manifest once, keeps a differing copy and drops only redundant indexes', () => {
  const db = before(250)
  const sqlite = db.$client
  sqlite.pragma('foreign_keys = OFF')
  const good = JSON.stringify({ id: 'm1', source: 'https://example.com/list', version: 'v1' })
  const odd = JSON.stringify({ id: 'm1', source: 'https://example.com/other', version: 'v1' })
  for (const table of ['crawler_verification_manifests_hourly', 'ai_user_fetch_verification_manifests_hourly']) {
    const insert = sqlite.prepare(`INSERT INTO ${table}
      (project_id, source_id, ts_hour, bot_id, verification_status, path_normalized, status, manifest_id, manifest_json, hits, created_at, updated_at)
      VALUES ('p', 's', ?, 'bot', 'verified', '/', 200, 'm1', ?, 3, '${NOW}', '${NOW}')`)
    insert.run('2026-12-01T00', good)
    insert.run('2026-12-01T01', good)
    insert.run('2026-12-01T02', odd)
    insert.run('2026-12-01T03', null)
  }
  // These rows have no parent, and the upgrade still copies every one.
  sqlite.pragma('foreign_keys = ON')
  const indexes = () => new Map((sqlite.prepare("SELECT m.name AS tbl, i.name AS name, (SELECT group_concat(name) FROM pragma_index_info(i.name)) AS cols FROM sqlite_schema m, pragma_index_list(m.name) i WHERE m.type = 'table'").all() as { tbl: string; name: string; cols: string }[])
    .map(row => [row.name, row]))
  const original = indexes()

  migrate(db, MIGRATION_VERSIONS.filter(mv => mv.version <= 250))

  expect(sqlite.prepare('SELECT id, manifest_json FROM traffic_verification_manifests').all()).toEqual([{ id: 'm1', manifest_json: good }])
  for (const table of ['crawler_verification_manifests_hourly', 'ai_user_fetch_verification_manifests_hourly']) {
    expect(sqlite.prepare(`SELECT manifest_json, hits FROM ${table} ORDER BY ts_hour`).all())
      .toEqual([null, null, odd, null].map(manifest_json => ({ manifest_json, hits: 3 })))
  }
  const after = indexes()
  const dropped = [...original.values()].filter(row => !after.has(row.name))
  // No read uses this one: it leads with the page and not the project.
  const unused = ['idx_ga_traffic_page']
  expect(dropped.map(row => row.name)).toEqual(expect.arrayContaining(unused))
  expect(dropped).toHaveLength(9)
  for (const gone of dropped.filter(row => !unused.includes(row.name))) {
    expect([...after.values()].some(row => row.tbl === gone.tbl && row.cols.startsWith(gone.cols)), gone.name).toBe(true)
  }
})

test('v251 keeps every Search Console row and value, and an older version can still write', () => {
  const db = before(251)
  const sqlite = db.$client
  const run = (id: string) => sqlite.prepare(`INSERT INTO runs (id, project_id, kind, status, trigger, created_at) VALUES (?, 'p', 'gsc-sync', 'completed', 'manual', '${NOW}')`).run(id)
  run('r1')
  run('r2')
  const insert = sqlite.prepare(`INSERT INTO gsc_search_data
    (id, project_id, sync_run_id, date, query, page, country, device, clicks, impressions, ctr, position, created_at)
    VALUES (?, 'p', ?, '2026-11-30', ?, 'https://example.com/', ?, ?, ?, ?, '0.25', '3.5', '${NOW}')`)
  insert.run('a', 'r1', 'one', 'usa', 'MOBILE', 1, 4)
  // Two equal rows stay two rows.
  insert.run('b', 'r1', 'one', 'usa', 'MOBILE', 1, 4)
  insert.run('c', 'r2', 'two', null, null, 0, 7)
  // A row whose run is gone is kept too.
  sqlite.pragma('foreign_keys = OFF')
  insert.run('x', 'gone', 'lost', null, null, 2, 9)
  sqlite.pragma('foreign_keys = ON')
  const columns = 'project_id, sync_run_id, date, query, page, country, device, clicks, impressions, ctr, position, created_at'
  const rows = () => sqlite.prepare(`SELECT ${columns} FROM gsc_search_data ORDER BY rowid`).all()
  const original = rows()
  expect(original).toHaveLength(4)

  migrate(db)

  expect(rows()).toEqual(original)
  insert.run('d', 'r2', 'three', null, null, 0, 1)
  expect(rows()).toHaveLength(5)
  sqlite.prepare("DELETE FROM runs WHERE id = 'r1'").run()
  expect(rows()).toHaveLength(3)
})
