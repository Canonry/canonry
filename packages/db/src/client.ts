import { chmodSync, mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from 'better-sqlite3'
import { drizzle } from 'drizzle-orm/better-sqlite3'

export type DatabaseClient = ReturnType<typeof createClient>

// Only connections we opened can safely be reopened on a different thread.
// A caller-supplied handle can have its own VFS, temporary tables or settings.
export interface ReaderFile { path: string; dev: bigint; ino: bigint }
const readerFiles = new WeakMap<Database.Database, ReaderFile>()

export function readerFile(db: DatabaseClient): ReaderFile | undefined {
  return readerFiles.get(db.$client)
}

export function openReader(file: ReaderFile): DatabaseClient {
  const checkIdentity = () => {
    const stat = statSync(file.path, { bigint: true })
    if (stat.dev !== file.dev || stat.ino !== file.ino) throw new Error('Database file changed')
  }
  checkIdentity()
  const sqlite = new Database(file.path, { readonly: true, fileMustExist: true })
  try {
    checkIdentity()
    sqlite.pragma('query_only = ON')
    sqlite.pragma('temp_store = MEMORY')
    return drizzle<Record<string, unknown>>(sqlite)
  } catch (error) {
    sqlite.close()
    throw error
  }
}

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
    // SQLite resolves relative paths at open time. A later chdir or a
    // replacement at the same path must never redirect a queued report.
    const [{ file }] = sqlite.pragma('database_list') as { file: string }[]
    if (file) {
      const { dev, ino } = statSync(file, { bigint: true })
      readerFiles.set(sqlite, { path: file, dev, ino })
    }
  }
  // SQL builders infer rows from their table arguments. Keep createServer's
  // client compatible with callers that also register a relational schema.
  return drizzle<Record<string, unknown>>(sqlite)
}
