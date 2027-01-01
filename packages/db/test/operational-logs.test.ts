import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { sql } from 'drizzle-orm'
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from 'vitest'
import { createClient, migrate, MIGRATION_VERSIONS, OperationalLogStore } from '../src/index.js'

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-09-11T00:00:03.000Z'))
})
afterEach(() => vi.useRealTimers())

function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-operational-logs-'))
  const dbPath = path.join(dir, 'runtime.db')
  const db = createClient(dbPath)
  migrate(db)
  onTestFinished(() => {
    db.$client.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  return { db, dbPath }
}

function append(store: OperationalLogStore, n: number, extra: Record<string, unknown> = {}) {
  store.append({
    ts: '2026-09-11T00:00:00.000Z', level: 'info', module: 'Runner', action: `run.${n}`,
    projectId: 'project_1', runId: 'run_1', requestId: `request_${n}`, actor: 'scheduler', ...extra,
  })
}

test('drops capture promptly under a writer lock and preserves the application busy timeout', () => {
  const { db, dbPath } = fixture()
  const store = new OperationalLogStore(db)
  const lock = createClient(dbPath)
  try {
    lock.$client.exec('BEGIN IMMEDIATE')
    const started = performance.now()
    expect(() => append(store, 1)).not.toThrow()
    const elapsed = performance.now() - started
    expect(db.$client.pragma('busy_timeout', { simple: true })).toBe(5_000)
    expect(elapsed).toBeLessThan(500)
  } finally {
    lock.$client.exec('ROLLBACK')
    lock.$client.close()
  }
  expect(store.list({ limit: 10 })).toMatchObject({ entries: [], captureErrors: 1 })
  append(store, 2)
  expect(store.list({ limit: 10 })).toMatchObject({ entries: [{ action: 'run.2' }], captureErrors: 1 })
  expect(db.$client.pragma('busy_timeout', { simple: true })).toBe(5_000)
})

test('fails log pruning promptly under a writer lock and restores a custom busy timeout', () => {
  const { db, dbPath } = fixture()
  const store = new OperationalLogStore(db)
  db.$client.pragma('busy_timeout = 1200')
  const lock = createClient(dbPath)
  try {
    lock.$client.exec('BEGIN IMMEDIATE')
    const started = performance.now()
    expect(() => store.list({ limit: 1 })).toThrow()
    expect(performance.now() - started).toBeLessThan(500)
    expect(db.$client.pragma('busy_timeout', { simple: true })).toBe(1_200)
  } finally {
    lock.$client.exec('ROLLBACK')
    lock.$client.close()
  }
  expect(store.list({ limit: 1 }).entries).toEqual([])
  expect(db.$client.pragma('busy_timeout', { simple: true })).toBe(1_200)
})

test('keeps a week of a busy server on disk, and a short tail in memory', () => {
  const { db } = fixture()
  expect(new OperationalLogStore(db).list({ limit: 1 }).retentionPolicy).toEqual({ maxEntries: 100_000, maxAgeSeconds: 604_800 })
  expect(new OperationalLogStore(db, { retention: 'process' }).list({ limit: 1 }).retentionPolicy).toMatchObject({ maxEntries: 10_000 })
  db.$client.close()
})

test('persists entries, cursor namespace, and eviction state across a SQLite restart', () => {
  const { db, dbPath } = fixture()
  const first = new OperationalLogStore(db, { maxEntries: 2 })
  append(first, 1)
  append(first, 2)
  const page = first.list({ limit: 1 })
  append(first, 3)
  db.$client.close()

  const reopened = createClient(dbPath)
  migrate(reopened)
  const second = new OperationalLogStore(reopened, { maxEntries: 2 })
  const surviving = second.list({ limit: 10 })
  expect(surviving).toMatchObject({ retention: 'durable', dropped: 1, truncated: 0, nextCursor: null, captureErrors: 0 })
  expect(surviving.entries.map(({ cursor: _cursor, ...entry }) => entry)).toEqual([2, 3].map(n => ({
    ts: '2026-09-11T00:00:00.000Z', level: 'info', module: 'Runner', action: `run.${n}`,
    projectId: 'project_1', runId: 'run_1',
    context: { projectId: 'project_1', runId: 'run_1', requestId: `request_${n}`, actor: 'scheduler' },
  })))
  expect(() => second.list({ limit: 1, cursor: page.nextCursor! })).toThrow(/stale/)
  reopened.$client.close()
})

test('treats equivalent ISO time representations as the same inclusive filter boundary', () => {
  const { db } = fixture()
  const store = new OperationalLogStore(db, { now: () => new Date('2026-09-11T00:00:01.000Z'), retention: 'process' })
  store.append({ ts: '2026-09-11T00:00:00.000Z', level: 'info', module: 'TimeFixture', action: 'event' })
  expect(store.list({ limit: 10, since: '2026-09-11T00:00:00Z', until: '2026-09-11T00:00:00Z' }).entries).toHaveLength(1)
  store.append({ ts: '2026-09-11T00:00:00Z', level: 'info', module: 'TimeFixture', action: 'event' })
  expect(store.list({ limit: 10, since: '2026-09-11T00:00:00.000Z', until: '2026-09-11T00:00:00.000Z' }).entries).toHaveLength(2)
})

test('migration 155 upgrades an already-migrated database and fresh databases carry audit identities', () => {
  const { db } = fixture()
  const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-operational-logs-legacy-'))
  const legacyPath = path.join(legacyDir, 'legacy.db')
  const legacy = createClient(legacyPath)
  migrate(legacy, MIGRATION_VERSIONS.filter(migration => migration.version < 155))
  migrate(legacy)
  const runtimeTable = legacy.all<{ name: string }>(sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'runtime_logs'`)
  const auditColumns = legacy.all<{ name: string }>(sql`PRAGMA table_info(audit_log)`).map(column => column.name)
  expect(runtimeTable).toHaveLength(1)
  expect(auditColumns).toEqual(expect.arrayContaining(['credential_id', 'request_id']))
  expect(db.all<{ name: string }>(sql`PRAGMA table_info(audit_log)`).map(column => column.name))
    .toEqual(expect.arrayContaining(['credential_id', 'request_id']))
  legacy.$client.close()
  fs.rmSync(legacyDir, { recursive: true, force: true })
})

test('evicts by bounded count and age, including while idle until the next read', () => {
  const { db } = fixture()
  let now = new Date('2026-09-11T00:00:00.000Z')
  const store = new OperationalLogStore(db, { maxEntries: 2, maxAgeMs: 1_000, now: () => now })
  append(store, 1)
  append(store, 2)
  append(store, 3)
  expect(store.list({ limit: 10 }).entries.map(entry => entry.action)).toEqual(['run.2', 'run.3'])
  now = new Date('2026-09-11T00:00:02.000Z')
  expect(store.list({ limit: 10 })).toMatchObject({ entries: [], dropped: 3 })
})

test('enforces retention on append alone, including expired arrivals and overlapping limits', () => {
  const { db } = fixture()
  let now = new Date('2026-09-11T00:00:00.000Z')
  const store = new OperationalLogStore(db, { maxEntries: 2, maxAgeMs: 1_000, now: () => now })
  append(store, 1)
  append(store, 2, { ts: '2026-09-11T00:00:00.500Z' })
  now = new Date('2026-09-11T00:00:01.500Z')
  append(store, 3, { ts: now.toISOString() })
  // Inspect storage directly so list-time cleanup cannot conceal a failed append bound.
  expect(db.all(sql`SELECT sequence, action FROM runtime_logs ORDER BY sequence`)).toEqual([
    { sequence: 2, action: 'run.2' },
    { sequence: 3, action: 'run.3' },
  ])
  expect(db.all(sql`SELECT next_sequence, dropped FROM runtime_log_metadata`)).toEqual([
    { next_sequence: 4, dropped: 1 },
  ])

  append(store, 4)
  expect(db.all(sql`SELECT sequence, action FROM runtime_logs ORDER BY sequence`)).toEqual([
    { sequence: 3, action: 'run.3' },
  ])
  expect(db.all(sql`SELECT next_sequence, dropped FROM runtime_log_metadata`)).toEqual([
    { next_sequence: 5, dropped: 3 },
  ])
  expect(db.$client.pragma('busy_timeout', { simple: true })).toBe(5_000)
})

test('rolls back the appended entry and sequence when retention fails', () => {
  const { db } = fixture()
  const store = new OperationalLogStore(db, { maxEntries: 1 })
  append(store, 1)
  db.run(sql.raw(`
    CREATE TRIGGER runtime_logs_reject_delete
    BEFORE DELETE ON runtime_logs
    BEGIN SELECT RAISE(ABORT, 'simulated retention failure'); END
  `))
  append(store, 2)
  expect(db.all(sql`SELECT sequence, action FROM runtime_logs`)).toEqual([
    { sequence: 1, action: 'run.1' },
  ])
  expect(db.all(sql`SELECT next_sequence, dropped, capture_errors FROM runtime_log_metadata`)).toEqual([
    { next_sequence: 2, dropped: 0, capture_errors: 1 },
  ])
  db.run(sql.raw('DROP TRIGGER runtime_logs_reject_delete'))
  append(store, 3)
  expect(db.all(sql`SELECT sequence, action FROM runtime_logs`)).toEqual([
    { sequence: 2, action: 'run.3' },
  ])
  expect(store.list({ limit: 10 })).toMatchObject({ dropped: 1, captureErrors: 1 })
})

test('paginates stable same-timestamp filters and rejects foreign or changed-filter cursors', () => {
  const { db } = fixture()
  const store = new OperationalLogStore(db)
  append(store, 1)
  append(store, 2)
  append(store, 3, { actor: 'cli' })
  const first = store.list({ limit: 1, actor: 'scheduler', projectId: 'project_1' })
  expect(first.entries.map(entry => entry.action)).toEqual(['run.1'])
  expect(store.list({ limit: 10, actor: 'scheduler', projectId: 'project_1', cursor: first.nextCursor! }).entries.map(entry => entry.action)).toEqual(['run.2'])
  expect(() => store.list({ limit: 10, actor: 'cli', projectId: 'project_1', cursor: first.nextCursor! })).toThrow(/filters/)
  const foreignFixture = fixture()
  const other = new OperationalLogStore(foreignFixture.db)
  other.append({ ts: '2026-09-11T00:00:01.000Z', level: 'info', module: 'x', action: 'x' })
  const foreignCursor = other.list({ limit: 1 }).entries[0]!.cursor
  expect(() => store.list({ limit: 10, cursor: foreignCursor })).toThrow(/different database/)
})

test('saves which provider an entry came from, and only its name', () => {
  const { db } = fixture()
  const store = new OperationalLogStore(db)
  append(store, 1, { provider: 'claude', providerResponse: { content: [{ type: 'text', text: 'raw-answer-text' }] } })
  append(store, 2, { context: { provider: 'gemini' } })
  append(store, 3, { provider: { name: 'openai', apiResponse: 'raw-provider-payload' } })
  append(store, 4, { provider: 'x'.repeat(300) })
  append(store, 5)
  const entries = store.list({ limit: 10 }).entries
  expect(entries.map(entry => entry.context.provider)).toEqual(['claude', 'gemini', '[OMITTED]', 'x'.repeat(256), undefined])
  expect(entries[4]!.context).not.toHaveProperty('provider')
  expect(JSON.stringify(db.all(sql.raw('SELECT context FROM runtime_logs')))).not.toMatch(/raw-answer-text|raw-provider-payload/)
})

test('persists redacted bytes, validates filters, and exposes nonrecursive write capture failures', () => {
  const { db } = fixture()
  const store = new OperationalLogStore(db)
  store.append({
    ts: '2026-09-11T00:00:00.000Z', level: 'error', module: 'http', action: 'request.failed',
    msg: 'token=secret-value', requestId: 'request_1', credentialId: 'key_123', authorization: 'Bearer secret-value',
  })
  const entries = store.list({ requestId: 'request_1' }).entries
  expect(entries[0]!.context.credentialId).toBe('key_123')
  expect(JSON.stringify(entries)).not.toContain('secret-value')
  expect(JSON.stringify(db.all(sql.raw('SELECT msg, context FROM runtime_logs')))).not.toContain('secret-value')
  expect(() => store.list({ since: 'not-an-iso-time' })).toThrow()
  db.run(sql.raw(`
    CREATE TRIGGER runtime_logs_reject_insert
    BEFORE INSERT ON runtime_logs
    BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END
  `))
  store.append({ ts: '2026-09-11T00:00:00.000Z', level: 'info', module: 'x', action: 'x' })
  expect(store.list({ limit: 10 }).captureErrors).toBe(1)
  db.run(sql.raw('DROP TABLE runtime_logs'))
  expect(() => store.list({})).toThrow()
})
