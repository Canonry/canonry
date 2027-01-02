import { test, expect, onTestFinished } from 'vitest'
import { createClient, migrate, MIGRATION_VERSIONS } from '../src/index.js'
import { insertLegacyProject, insertLegacyRow } from './legacy-rows.js'

test('v130 classifies stored pages from fetch, indexability and canonical evidence without overwriting newer states', () => {
  const db = createClient(':memory:')
  onTestFinished(() => db.$client.close())
  const now = '2026-07-01T00:00:00.000Z'
  const common = { project_id: 'p', run_id: 'r', created_at: now, updated_at: now }
  migrate(db, MIGRATION_VERSIONS.filter(m => m.version < 130))
  insertLegacyProject(db, { id: 'p', createdAt: now })
  insertLegacyRow(db, 'runs', { id: 'r', project_id: 'p', kind: 'site-audit', status: 'completed', created_at: now })
  insertLegacyRow(db, 'site_crawl_attempts', { ...common, id: 'a', attempt_number: 1, state: 'completed' })

  const pages = [
    ['home', 'html', 'indexable', 'eligible'],
    ['private', 'html', 'noindex', 'hidden'],
    ['blocked', 'html', 'blocked', 'hidden'],
    ['unsure', 'html', 'unknown', 'unchecked'],
    ['canonical', 'html', 'indexable', 'hidden'],
    ['reason', 'html', 'indexable', 'hidden'],
    ['robots', 'robots-blocked', 'indexable', 'hidden'],
    ['llms-full.txt', 'non-html', 'noindex', 'resource'],
    ['moved', 'redirect', 'noindex', 'redirect'],
    ['timeout', 'fetch-error', 'indexable', 'failed'],
    ['queued', 'discovered', 'indexable', 'unchecked'],
  ] as const
  for (const [id, fetchState, indexability] of pages) {
    insertLegacyRow(db, 'site_crawl_pages', {
      ...common, id, attempt_id: 'a', node_key: id, url: `https://example.com/${id}`, path: `/${id}`, parent_path: '/',
      fetch_state: fetchState, indexability_state: indexability,
      canonical_node_key: id === 'canonical' ? 'home' : null,
      indexability_reasons: id === 'reason' ? ['canonical-to-other'] : [],
    })
  }

  const through130 = MIGRATION_VERSIONS.filter(m => m.version <= 130)
  migrate(db, through130)
  const readStates = () => Object.fromEntries(db.$client.prepare('SELECT id, health_state FROM site_crawl_pages').raw().all() as [string, string][])
  const expected = Object.fromEntries(pages.map(([id, , , state]) => [id, state]))
  expect(readStates()).toEqual(expected)

  // A retried upgrade fills missing values but leaves a new crawl's verdict alone.
  db.$client.exec("UPDATE site_crawl_pages SET health_state = 'eligible' WHERE id = 'private'")
  db.$client.exec("UPDATE site_crawl_pages SET health_state = NULL WHERE id = 'timeout'")
  db.$client.exec('DELETE FROM _migrations WHERE version = 130')
  migrate(db, through130)
  expect(readStates()).toEqual({ ...expected, private: 'eligible' })
})
