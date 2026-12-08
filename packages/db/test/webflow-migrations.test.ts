import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, onTestFinished, test } from 'vitest'
import { createClient, migrate, MIGRATION_VERSIONS } from '../src/index.js'
import { insertLegacyProject, insertLegacyRow } from './legacy-rows.js'

test('upgrades v226 projects, enforces active sync and pending slug ownership, and cascades saved evidence', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wf-migrations-'))
  const db = createClient(join(dir, 'fixture.db'))
  onTestFinished(() => {
    db.$client.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const now = '2026-11-01T00:00:00.000Z'
  migrate(db, MIGRATION_VERSIONS.filter(row => row.version <= 226))
  insertLegacyProject(db, { id: 'shop', createdAt: now })
  const target = MIGRATION_VERSIONS.filter(row => row.version <= 228)
  migrate(db, target)
  const run = (id: string, status: string) => insertLegacyRow(db, 'webflow_snapshot_runs', {
    id, project_id: 'shop', site_id: 'site', connection_created_at: now, full: true,
    status, resume_key: id, started_at: now, updated_at: now,
  })
  run('current', 'running')
  insertLegacyRow(db, 'webflow_snapshot_observations', { snapshot_id: 'current', identity: 'page', observation: {} })
  const draft = (reference: string, item: string | null) => insertLegacyRow(db, 'webflow_draft_create_attempts', {
    destination: 'site', reference_hash: reference, slug_hash: 'same-slug', item_id: item,
  })
  draft('pending', null)
  migrate(db, target)
  expect(() => run('another', 'running')).toThrow(/UNIQUE/)
  run('previous', 'completed')
  expect(() => draft('another', null)).toThrow(/UNIQUE/)
  draft('adopted', 'known-id')
  const sql = db.$client
  const totals = () => sql.prepare('SELECT (SELECT count(*) FROM webflow_snapshot_runs) AS runs, (SELECT count(*) FROM webflow_snapshot_observations) AS observations').get()
  expect(totals()).toEqual({ runs: 2, observations: 1 })
  sql.prepare('DELETE FROM projects WHERE id = ?').run('shop')
  expect(totals()).toEqual({ runs: 0, observations: 0 })
})
