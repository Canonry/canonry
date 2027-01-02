import { constants, copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute } from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'
import { inject, onTestFinished } from 'vitest'
import type { DatabaseFixture } from '../../../test-setup/migrated-database.js'
import { createClient, type DatabaseClient } from '../src/client.js'
import { migrate, MIGRATION_VERSIONS } from '../src/migrate.js'

let cached: { path: string; bytes: Buffer } | undefined

function memoryClient(fixture: DatabaseFixture): DatabaseClient {
  if (cached?.path !== fixture.image) cached = { path: fixture.image, bytes: readFileSync(fixture.image) }
  // better-sqlite3 copies the bytes into a new writable SQLite allocation.
  const sqlite = new Database(cached.bytes)
  try {
    sqlite.exec(fixture.memoryPragmas)
    return drizzle<Record<string, unknown>>(sqlite)
  } catch (error) {
    sqlite.close()
    throw error
  }
}

/**
 * A private, fully migrated database for a test. Disk fixtures still open
 * through createClient so the WAL, reader identity and permissions are real.
 * Existing installations must run migrations against their own data.
 */
export function createTestDatabase(path = ':memory:'): DatabaseClient {
  const fixture = inject('canonryMigratedDatabase')
  if (!fixture || (path !== ':memory:' && (!isAbsolute(path) || existsSync(path)))) {
    const db = createClient(path)
    try {
      migrate(db)
      return db
    } catch (error) {
      db.$client.close()
      throw error
    }
  }

  let db: DatabaseClient
  if (path === ':memory:') {
    db = memoryClient(fixture)
  } else {
    mkdirSync(dirname(path), { recursive: true })
    copyFileSync(fixture.image, path, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE)
    db = createClient(path)
  }
  try {
    // The migration ledger is the only prepopulated table with a clock
    // default. Its cutover timestamps must belong to this test, not startup.
    db.$client.exec('UPDATE _migrations SET applied_at = CURRENT_TIMESTAMP')
    return db
  } catch (error) {
    db.$client.close()
    throw error
  }
}

/** Single-connection persistence tests can start at the current schema or
 * deliberately build an older installation with the original migrations. */
export function createSchemaFixture(through?: number): DatabaseClient {
  const db = through === undefined ? createTestDatabase() : createClient(':memory:')
  onTestFinished(() => { db.$client.close() })
  if (through !== undefined) migrate(db, MIGRATION_VERSIONS.filter(m => m.version <= through))
  return db
}
