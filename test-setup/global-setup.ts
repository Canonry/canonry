/**
 * Runs once per Vitest run, before any worker starts.
 *
 * Migrates an empty in-memory database with the real `migrate()` and gives
 * every project the replay script from `migrated-database.ts`. The script is
 * checked first: replayed into another empty database, it must reproduce the
 * migrated schema and rows, or the run stops here.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestProject } from 'vitest/node'
import { createClient, migrate } from '../packages/db/src/index.js'
import { buildReplayScript, snapshotDatabase } from './migrated-database.js'

export default function setup(project: TestProject) {
  const migrated = createClient(':memory:')
  const replayed = createClient(':memory:')
  try {
    try {
      migrate(migrated)
    } catch (error) {
      // A broken migration is reported by the tests that run it, not by
      // stopping every project here: they fall back to the real migrations.
      console.warn('test-setup/global-setup.ts: migrate() failed, so tests run the real migrations.', error)
      return
    }
    const script = buildReplayScript(migrated.$client)
    replayed.$client.exec(script)
    if (snapshotDatabase(replayed.$client) !== snapshotDatabase(migrated.$client)) {
      throw new Error(
        'test-setup/global-setup.ts: the replayed database differs from the migrated one. '
        + 'A migration probably uses a SQLite feature buildReplayScript() does not copy; '
        + 'extend test-setup/migrated-database.ts.',
      )
    }
    // Send paths to workers, never a multi-megabyte buffer per test file.
    // The replay has no WAL or free pages left over from table rebuilds.
    const dir = mkdtempSync(join(tmpdir(), 'canonry-schema-'))
    const cleanup = () => rmSync(dir, { recursive: true, force: true })
    try {
      const image = join(dir, 'empty.sqlite')
      const sql = join(dir, 'empty.sql')
      writeFileSync(image, replayed.$client.serialize(), { mode: 0o600 })
      writeFileSync(sql, script, { mode: 0o600 })
      // Connection settings are not part of SQLite's serialized image.
      const memoryPragmas = ['journal_mode', 'synchronous', 'foreign_keys', 'busy_timeout', 'cache_size', 'temp_store']
        .map(name => `PRAGMA ${name} = ${String(replayed.$client.pragma(name, { simple: true }))};`).join('\n')
      project.provide('canonryMigratedDatabase', { image, sql, memoryPragmas })
      return cleanup
    } catch (error) {
      cleanup()
      throw error
    }
  } finally {
    migrated.$client.close()
    replayed.$client.close()
  }
}
