import { test, expect, onTestFinished } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { createClient, migrate, MIGRATION_VERSIONS } from '../src/index.js'

function freshDb(prefix: string) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  onTestFinished(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createClient(dbPath)
  onTestFinished(() => db.$client.close())
  return { db, dbPath }
}

function recordedVersions(dbPath: string): Array<{ version: number; name: string }> {
  const sqlite = new Database(dbPath, { readonly: true })
  try {
    return sqlite
      .prepare('SELECT version, name FROM _migrations ORDER BY version')
      .all() as Array<{ version: number; name: string }>
  } finally {
    sqlite.close()
  }
}

test('an upgrading migrate() applies exactly the versions above the recorded maximum', () => {
  // The path where an out-of-order version disappears: `getAppliedVersion` is read
  // once, and everything at or below it is skipped. Boot an "older binary" that stops
  // at 98, then boot the current list over it.
  const BASELINE = 98
  const { db, dbPath } = freshDb('canonry-migration-invariants-upgrade-')

  const older = MIGRATION_VERSIONS.filter((mv) => mv.version <= BASELINE)
  migrate(db, older)
  expect(recordedVersions(dbPath).map((r) => r.version)).toEqual(older.map((mv) => mv.version))

  migrate(db)

  const recorded = recordedVersions(dbPath)
  expect(recorded.map((r) => r.version)).toEqual(MIGRATION_VERSIONS.map((mv) => mv.version))

  const newlyApplied = recorded.filter((r) => r.version > BASELINE)
  expect(newlyApplied.map((r) => r.name)).toEqual(
    MIGRATION_VERSIONS.filter((mv) => mv.version > BASELINE).map((mv) => mv.name),
  )
})
