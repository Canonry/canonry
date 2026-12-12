import { chmodSync, mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'

export type DatabaseClient = ReturnType<typeof createClient>

export function createClient(databasePath: string) {
  if (/^postgres(?:ql)?:\/\//i.test(databasePath.trim())) {
    throw new Error(
      'PostgreSQL connection URIs are not supported yet: @canonry/canonry-db uses better-sqlite3 and expects a local SQLite file path or ":memory:".',
    )
  }

  const isMemory = databasePath === ':memory:'
  if (!isMemory) {
    mkdirSync(dirname(databasePath), { recursive: true })
  }
  const sqlite = new Database(databasePath)
  if (!isMemory) {
    try {
      chmodSync(databasePath, 0o600)
    } catch {
      // Best-effort on filesystems that ignore POSIX modes.
    }
  }
  sqlite.pragma('journal_mode = WAL')
  sqlite.pragma('synchronous = NORMAL')
  sqlite.pragma('foreign_keys = ON')
  sqlite.pragma('busy_timeout = 5000')
  sqlite.pragma('cache_size = -64000')
  sqlite.pragma('temp_store = MEMORY')
  if (!isMemory) {
    sqlite.pragma('mmap_size = 268435456')
  }
  // SQL builders infer rows from their table arguments. Keep createServer's
  // client compatible with callers that also register a relational schema.
  return drizzle<Record<string, unknown>>(sqlite)
}
