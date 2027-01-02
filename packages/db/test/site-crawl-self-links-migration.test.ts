import { test, expect, onTestFinished } from 'vitest'
import { createClient, migrate, MIGRATION_VERSIONS } from '../src/index.js'
import { insertLegacyProject, insertLegacyRow } from './legacy-rows.js'

test('v132 removes stored self-links and preserves both directions of a real link on retry', () => {
  const db = createClient(':memory:')
  onTestFinished(() => db.$client.close())
  migrate(db, MIGRATION_VERSIONS.filter(m => m.version < 132))
  const now = '2026-07-01T00:00:00.000Z'
  const common = { project_id: 'p', run_id: 'r', created_at: now, updated_at: now }
  insertLegacyProject(db, { id: 'p', createdAt: now })
  insertLegacyRow(db, 'runs', { id: 'r', project_id: 'p', kind: 'site-audit', status: 'completed', created_at: now })
  insertLegacyRow(db, 'site_crawl_attempts', { ...common, id: 'attempt', attempt_number: 1, state: 'completed' })
  for (const [from, to] of [['a', 'a'], ['a', 'b'], ['b', 'a']]) {
    insertLegacyRow(db, 'site_crawl_edges', {
      ...common, id: `${from}-${to}`, edge_key: `${from}-${to}`, attempt_id: 'attempt', relation: 'anchor',
      source_node_key: from, source_url: `https://example.com/${from}`,
      target_node_key: to, target_url: `https://example.com/${to}`,
    })
  }
  const keys = () => db.$client.prepare('SELECT edge_key FROM site_crawl_edges ORDER BY edge_key').pluck().all()
  const through132 = MIGRATION_VERSIONS.filter(m => m.version <= 132)
  migrate(db, through132)
  expect(keys()).toEqual(['a-b', 'b-a'])

  db.$client.exec('DELETE FROM _migrations WHERE version = 132')
  migrate(db)
  expect(keys()).toEqual(['a-b', 'b-a'])
})
