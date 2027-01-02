import { test, expect, onTestFinished } from 'vitest'
import { createClient, migrate, MIGRATION_VERSIONS } from '../src/index.js'
import { insertLegacyProject, insertLegacyRow } from './legacy-rows.js'

test('v105 recovers only reported models from v104 snapshots and preserves stamped models on replay', () => {
  const db = createClient(':memory:')
  onTestFinished(() => db.$client.close())
  migrate(db, MIGRATION_VERSIONS.filter(m => m.version < 105))
  const sqlite = db.$client
  expect(sqlite.prepare("SELECT name FROM pragma_table_info('query_snapshots')").pluck().all()).not.toContain('served_model')

  const now = '2026-06-01T00:00:00.000Z'
  insertLegacyProject(db, { id: 'p', createdAt: now })
  insertLegacyRow(db, 'runs', { id: 'r', project_id: 'p', kind: 'answer-visibility', status: 'completed', trigger: 'manual', started_at: now, created_at: now })
  function seed(id: string, provider: string, model: string | null, raw: unknown) {
    insertLegacyRow(db, 'query_snapshots', {
      id, run_id: 'r', query_text: 'best widgets', provider, model, citation_state: 'not-cited', created_at: now,
      raw_response: typeof raw === 'string' || raw === null ? raw : { model, groundingSources: [], searchQueries: [], apiResponse: raw },
    })
  }
  seed('dated', 'openai', 'gpt-5.4', { model: 'gpt-5.4-2026-03-05' })
  seed('tier', 'openai', 'gpt-5.6', { model: 'gpt-5.6-sol' })
  seed('matching', 'claude', 'claude-sonnet-4-6', { model: 'claude-sonnet-4-6' })
  seed('sonar', 'perplexity', 'sonar', { model: 'sonar' })
  seed('gemini', 'gemini', 'gemini-3-flash-preview', { candidates: [], usageMetadata: {} })
  seed('null', 'openai', 'gpt-5.4', null)
  seed('empty', 'openai', 'gpt-5.4', '')
  seed('truncated', 'openai', 'gpt-5.4', '{truncated…')
  seed('scalar', 'cdp', null, '"just a string"')
  seed('legacy', 'openai', 'gpt-5.4', '{"model":"gpt-5.4","groundingSources":[]}')

  migrate(db)
  const state = () => sqlite.prepare('SELECT id, model, served_model FROM query_snapshots ORDER BY id').raw().all()
  const expected = [
    ['dated', 'gpt-5.4', 'gpt-5.4-2026-03-05'],
    ['empty', 'gpt-5.4', null],
    ['gemini', 'gemini-3-flash-preview', null],
    ['legacy', 'gpt-5.4', null],
    ['matching', 'claude-sonnet-4-6', 'claude-sonnet-4-6'],
    ['null', 'gpt-5.4', null],
    ['scalar', null, null],
    ['sonar', 'sonar', 'sonar'],
    ['tier', 'gpt-5.6', 'gpt-5.6-sol'],
    ['truncated', 'gpt-5.4', null],
  ]
  expect(state()).toEqual(expected)
  const versions = () => sqlite.prepare('SELECT version, name FROM _migrations ORDER BY version').all()
  const upgraded = versions()
  expect(upgraded).toContainEqual({ version: 105, name: 'query-snapshot-served-model' })
  migrate(db)
  expect(versions()).toEqual(upgraded)
  expect(state()).toEqual(expected)

  // Retry the actual migration over a partial backfill. The saved verdict wins over a conflicting envelope.
  sqlite.exec("UPDATE query_snapshots SET served_model = 'stamped-at-insert' WHERE id = 'dated'")
  sqlite.exec("UPDATE query_snapshots SET served_model = NULL WHERE id = 'tier'")
  sqlite.exec('DELETE FROM _migrations WHERE version >= 105')
  migrate(db, MIGRATION_VERSIONS.filter(m => m.version <= 105))
  expect(state()).toEqual([['dated', 'gpt-5.4', 'stamped-at-insert'], ...expected.slice(1)])
})
