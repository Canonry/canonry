import { onTestFinished, expect, test } from 'vitest'
import { createClient, migrate, MIGRATION_VERSIONS } from '../src/index.js'
import { insertLegacyProject } from './legacy-rows.js'

const NOW = '2026-12-01T00:00:00.000Z'

test('v250 stores each manifest once, keeps a differing copy and drops only redundant indexes', () => {
  const db = createClient(':memory:')
  onTestFinished(() => { db.$client.close() })
  migrate(db, MIGRATION_VERSIONS.filter(mv => mv.version < 250))
  insertLegacyProject(db, { id: 'p', createdAt: NOW })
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
  const indexes = () => new Map((sqlite.prepare("SELECT m.name AS tbl, i.name AS name, (SELECT group_concat(name) FROM pragma_index_info(i.name)) AS cols FROM sqlite_schema m, pragma_index_list(m.name) i WHERE m.type = 'table'").all() as { tbl: string; name: string; cols: string }[])
    .map(row => [row.name, row]))
  const before = indexes()

  migrate(db)

  expect(sqlite.prepare('SELECT id, manifest_json FROM traffic_verification_manifests').all()).toEqual([{ id: 'm1', manifest_json: good }])
  for (const table of ['crawler_verification_manifests_hourly', 'ai_user_fetch_verification_manifests_hourly']) {
    expect(sqlite.prepare(`SELECT manifest_json, hits FROM ${table} ORDER BY ts_hour`).all())
      .toEqual([null, null, odd, null].map(manifest_json => ({ manifest_json, hits: 3 })))
  }
  const after = indexes()
  const dropped = [...before.values()].filter(row => !after.has(row.name))
  // No read uses these two: each leads with text and not the project.
  const unused = ['idx_ga_traffic_page', 'idx_gsc_search_query']
  expect(dropped.map(row => row.name)).toEqual(expect.arrayContaining(unused))
  expect(dropped).toHaveLength(10)
  for (const gone of dropped.filter(row => !unused.includes(row.name))) {
    expect([...after.values()].some(row => row.tbl === gone.tbl && row.cols.startsWith(gone.cols)), gone.name).toBe(true)
  }
})
