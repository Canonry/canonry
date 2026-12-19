import { describe, test, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import Database from 'better-sqlite3'
import { eq } from 'drizzle-orm'
import { isIndependentRefreshKind, refreshKinds, SchedulableRunKinds } from '@canonry/canonry-contracts'
import { allSchedules, createClient, migrate, MIGRATION_VERSIONS, projects, scheduledRefreshes, schedules } from '../src/index.js'
import { insertLegacyProject, insertLegacyRow } from './legacy-rows.js'

/**
 * Regression tests for the schedules table after v53 (kind dimension)
 * and v54 (cleanup of resurrected legacy index).
 *
 * The bug being guarded against: `MIGRATION_SQL` runs on every server boot
 * before versioned migrations. It used to create the standalone
 * `idx_schedules_project` (UNIQUE single-column on project_id), which
 * conflicted with v53's `(project_id, kind)` semantics. On the second boot
 * after v53, the legacy index was re-created and any insert of a second
 * schedule kind for the same project failed with
 * `UNIQUE constraint failed: schedules.project_id`.
 */

function buildDbPath(): { tmpDir: string; dbPath: string } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-schedules-'))
  return { tmpDir, dbPath: path.join(tmpDir, 'data.db') }
}

// Reads the file in-process, so the test needs no system `sqlite3` binary.
function listSchedulesIndexes(dbPath: string): string[] {
  const db = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    return (db.prepare(
      "SELECT name FROM sqlite_master WHERE tbl_name='schedules' AND type='index' AND name NOT LIKE 'sqlite_autoindex_%' ORDER BY name",
    ).all() as Array<{ name: string }>).map(row => row.name)
  } finally {
    db.close()
  }
}

function seedProject(db: ReturnType<typeof createClient>): string {
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  db.insert(projects).values({
    id,
    name: 'demo',
    displayName: 'Demo',
    canonicalDomain: 'example.com',
    ownedDomains: '[]',
    country: 'US',
    language: 'en',
    tags: '[]',
    labels: '{}',
    providers: '[]',
    locations: '[]',
    defaultLocation: null,
    autoExtractBacklinks: 0,
    configSource: 'api',
    configRevision: 1,
    createdAt: now,
    updatedAt: now,
  }).run()
  return id
}

test('a rollback lists only supported schedules and records a deleted bundle firing for independent timers', () => {
  const db = createClient(':memory:')
  try {
    migrate(db, MIGRATION_VERSIONS.filter(m => m.version <= 238))
    const created = '2026-09-09T04:00:00.000Z'
    const due = '2026-09-23T04:00:00.000Z'
    const next = '2026-10-07T04:00:00.000Z'
    const recurrence = { everyDays: 14, startDate: '2026-09-09', time: '00:00' }
    insertLegacyProject(db, { id: 'p', createdAt: created })
    const timer = { project_id: 'p', cron_expr: '0 4 * * *', created_at: created, updated_at: due }
    for (const kind of ['data-refresh', 'ads-sync', 'gbp-sync']) {
      insertLegacyRow(db, 'schedules', { ...timer, id: kind, kind, integration_enabled: kind === SchedulableRunKinds['ads-sync'] ? false : null })
    }
    const independent = refreshKinds.filter(isIndependentRefreshKind)
    for (const kind of independent) {
      const active = kind !== SchedulableRunKinds['gsc-sync']
      insertLegacyRow(db, 'schedules', {
        ...timer, id: `timer-${kind}`, kind, enabled: false, integration_enabled: active, enabled_at: active ? created : null,
        cron_expr: '', timezone: 'America/New_York', recurrence, last_run_at: due, last_refresh_reserved_at: due, next_run_at: active ? next : null,
      })
    }
    insertLegacyRow(db, 'scheduled_refreshes', {
      id: 'pending', project_id: 'p', kind: 'ga-sync', due_at: due,
      schedule_id: 'timer-ga-sync', schedule_version: due, revision: 'property-42',
    })
    migrate(db)
    migrate(db, MIGRATION_VERSIONS.filter(m => m.version <= 236))

    // Pre-upgrade servers return every row, including disabled timers, to a strict MCP enum.
    const legacyKinds = db.$client.prepare('SELECT kind FROM schedules WHERE project_id = ? ORDER BY kind').pluck().all('p')
    expect(legacyKinds).toEqual(['ads-sync', 'data-refresh', 'gbp-sync'])
    const receipt = () => db.select().from(scheduledRefreshes).where(eq(scheduledRefreshes.kind, 'ga-sync')).get()
    expect(receipt()).toMatchObject({ id: 'pending', scheduleId: 'timer-ga-sync', scheduleVersion: due, revision: 'property-42', finishedAt: null })

    insertLegacyRow(db, 'schedules', { ...timer, id: 'sweep', kind: 'answer-visibility' })
    db.$client.prepare("UPDATE schedules SET last_run_at = ? WHERE id = 'data-refresh'").run(due)
    db.$client.exec("DELETE FROM schedules WHERE id = 'data-refresh'")
    migrate(db)
    expect(receipt()).toMatchObject({ scheduleId: 'data-refresh', dueAt: due, finishedAt: due })
    const rows = db.select().from(allSchedules).all()
    expect(rows.map(row => row.kind).sort()).toEqual([...independent, 'ads-sync', 'answer-visibility', 'gbp-sync'].sort())
    expect(rows.find(row => row.id === 'timer-gsc-sync')).toMatchObject({ integrationEnabled: false, enabledAt: null, nextRunAt: null })
    expect(rows.find(row => row.id === 'timer-ga-sync')).toMatchObject({
      kind: 'ga-sync', enabled: false, integrationEnabled: true, enabledAt: created, recurrence, timezone: 'America/New_York',
      lastRunAt: due, lastRefreshReservedAt: due, nextRunAt: next, updatedAt: due,
    })
    db.$client.exec("DELETE FROM projects WHERE id = 'p'")
    expect(db.select().from(allSchedules).all()).toEqual([])
    expect(db.select().from(scheduledRefreshes).all()).toEqual([])
  } finally {
    db.$client.close()
  }
})

describe('schedules table after v53/v54', () => {
  test('after a single migrate(), only the (project_id, kind) unique index exists', () => {
    const { tmpDir, dbPath } = buildDbPath()
    try {
      migrate(createClient(dbPath))
      const indexes = listSchedulesIndexes(dbPath)
      expect(indexes).toContain('idx_schedules_project_kind')
      expect(indexes).not.toContain('idx_schedules_project')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('after a SECOND migrate() (simulating server reboot), the legacy single-column index does not resurrect', () => {
    const { tmpDir, dbPath } = buildDbPath()
    try {
      migrate(createClient(dbPath))
      // Simulate reboot: reopen and migrate again.
      migrate(createClient(dbPath))
      const indexes = listSchedulesIndexes(dbPath)
      expect(indexes).toContain('idx_schedules_project_kind')
      expect(indexes).not.toContain('idx_schedules_project')
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })

  test('a project can hold both an answer-visibility AND a traffic-sync schedule after reboot', () => {
    const { tmpDir, dbPath } = buildDbPath()
    try {
      migrate(createClient(dbPath))
      // Reboot.
      const db2 = createClient(dbPath)
      migrate(db2)

      const projectId = seedProject(db2)
      const now = new Date().toISOString()

      db2.insert(schedules).values({
        id: crypto.randomUUID(),
        projectId,
        kind: 'answer-visibility',
        cronExpr: '0 6 * * *',
        preset: 'daily',
        timezone: 'UTC',
        enabled: true,
        providers: [],
        sourceId: null,
        lastRunAt: null,
        nextRunAt: null,
        createdAt: now,
        updatedAt: now,
      }).run()

      // This insert used to fail with `UNIQUE constraint failed: schedules.project_id`
      // on any DB that booted past v53 a second time.
      db2.insert(schedules).values({
        id: crypto.randomUUID(),
        projectId,
        kind: 'traffic-sync',
        cronExpr: '*/15 * * * *',
        preset: null,
        timezone: 'UTC',
        enabled: true,
        providers: [],
        sourceId: 'src-test',
        lastRunAt: null,
        nextRunAt: null,
        createdAt: now,
        updatedAt: now,
      }).run()

      const rows = db2
        .select()
        .from(schedules)
        .where(eq(schedules.projectId, projectId))
        .all()
      expect(rows).toHaveLength(2)
      const kinds = rows.map(r => r.kind).sort()
      expect(kinds).toEqual(['answer-visibility', 'traffic-sync'])
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
