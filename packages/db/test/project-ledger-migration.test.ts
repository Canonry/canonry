import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  createClient,
  migrate,
  MIGRATION_VERSIONS,
  ProjectLedgerAttemptConflict,
  ProjectLedgerReceiptConflict,
  ProjectLedgerRepository,
  projectLedgerAttempts,
  projects,
  runs,
  type DatabaseClient,
  type RecordProjectLedgerAttemptInput,
} from '../src/index.js'
import { insertLegacyProject, insertLegacyRow } from './legacy-rows.js'

// v226 adds the durable ledger for billable provider attempts (#1568): one
// row per attempt, integer micro-USD costs, receipts that supersede estimates,
// and replay protection. The project link is deliberately not a foreign key,
// so a project's charges survive its deletion and never move to a project
// recreated under the same name.

const LEDGER_VERSION = 226
const NOW = '2026-11-29T00:00:00.000Z'
const LATER = '2026-11-29T00:01:00.000Z'

const UNITS = { inputTokens: 100, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 50, searchCount: 0 }

function tempDb(versions = MIGRATION_VERSIONS): { db: DatabaseClient; dbPath: string } {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'canonry-project-ledger-'))
  onTestFinished(() => fs.rmSync(tmpDir, { recursive: true, force: true }))
  const dbPath = path.join(tmpDir, 'test.db')
  const db = createClient(dbPath)
  migrate(db, versions)
  return { db, dbPath }
}

function columns(db: DatabaseClient, table: string): Array<{ name: string; notnull: number; dflt_value: string | null; pk: number }> {
  return db.all(sql.raw(`PRAGMA table_info('${table}')`)) as Array<{ name: string; notnull: number; dflt_value: string | null; pk: number }>
}

function seedProject(db: DatabaseClient, name = 'acme'): { projectId: string } {
  const projectId = crypto.randomUUID()
  db.insert(projects).values({
    id: projectId, name, displayName: name, canonicalDomain: 'example.com',
    country: 'US', language: 'en', createdAt: NOW, updatedAt: NOW,
  }).run()
  return { projectId }
}

function attemptInput(overrides: Partial<RecordProjectLedgerAttemptInput> & { projectId: string | null }): RecordProjectLedgerAttemptInput {
  return {
    id: crypto.randomUUID(),
    projectId: overrides.projectId,
    fundingSource: 'project-budget',
    feature: 'sweep',
    trigger: 'manual',
    provider: 'claude',
    model: 'claude-sonnet-4-6',
    attemptedAt: NOW,
    units: { ...UNITS },
    priceSource: 'default',
    cost: { basis: 'estimated', amountMicros: 1500, coverage: 'full' },
    now: NOW,
    ...overrides,
  }
}

describe('project ledger storage (v226)', () => {
  it('registers the v226 ledger migration', () => {
    expect(MIGRATION_VERSIONS.find(mv => mv.version === LEDGER_VERSION)?.name).toBe('project-ledger-attempts')
  })

  it('creates the ledger table with the documented columns', () => {
    const { db } = tempDb()
    const ledgerColumns = columns(db, 'project_ledger_attempts')
    expect(ledgerColumns.map(column => column.name)).toEqual([
      'id', 'project_id', 'funding_source', 'feature', 'trigger', 'provider', 'model', 'attempted_at',
      'units', 'currency', 'price_source', 'cost_basis', 'cost_coverage', 'estimated_cost_micros',
      'receipt_cost_micros', 'receipt_key', 'settled_at', 'reserved_micros', 'retry_of', 'revision',
      'created_at', 'updated_at', 'original_cost_basis', 'original_cost_coverage', 'original_reserved_micros',
    ])
    expect(ledgerColumns.find(column => column.name === 'id')).toMatchObject({ pk: 1, notnull: 0 })
    expect(ledgerColumns.find(column => column.name === 'project_id')).toMatchObject({ notnull: 0 })
    expect(ledgerColumns.find(column => column.name === 'currency')).toMatchObject({ notnull: 1, dflt_value: "'USD'" })
    expect(ledgerColumns.find(column => column.name === 'reserved_micros')).toMatchObject({ notnull: 1, dflt_value: '0' })
    expect(ledgerColumns.find(column => column.name === 'revision')).toMatchObject({ notnull: 1, dflt_value: '1' })
    expect(ledgerColumns.find(column => column.name === 'receipt_key')).toMatchObject({ notnull: 0 })
    expect(ledgerColumns.find(column => column.name === 'retry_of')).toMatchObject({ notnull: 0 })
    expect(ledgerColumns.find(column => column.name === 'original_cost_basis')).toMatchObject({ notnull: 1, dflt_value: "'unknown'" })
    expect(ledgerColumns.find(column => column.name === 'original_cost_coverage')).toMatchObject({ notnull: 1, dflt_value: "'unknown'" })
    expect(ledgerColumns.find(column => column.name === 'original_reserved_micros')).toMatchObject({ notnull: 1, dflt_value: '0' })
  })

  it('upgrades a v225 database without touching existing rows', () => {
    const { db } = tempDb(MIGRATION_VERSIONS.filter(mv => mv.version < LEDGER_VERSION))
    const projectId = 'legacy-project'
    const runId = 'legacy-run'
    insertLegacyProject(db, { id: projectId, createdAt: NOW })
    insertLegacyRow(db, 'runs', { id: runId, project_id: projectId, status: 'completed', created_at: NOW })
    insertLegacyRow(db, 'query_snapshots', {
      id: 'legacy-snapshot', run_id: runId, query_text: 'best widgets', provider: 'claude', citation_state: 'not-cited', created_at: NOW,
    })

    migrate(db)

    expect(db.select({ modes: projects.providerDispatchModes }).from(projects).where(eq(projects.id, projectId)).get())
      .toEqual({ modes: {} })
    expect(db.select().from(runs).where(eq(runs.id, runId)).get()).toMatchObject({ id: runId, projectId })
    expect(db.select().from(projectLedgerAttempts).all()).toEqual([])
  })

  it('acceptance 1: estimate 1,500 settles at 1,200, replays, then a 300 retry totals 1,500 across two attempts', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    const { projectId } = seedProject(db)

    const first = repo.recordAttempt(attemptInput({ projectId }))
    expect(first.cost).toEqual({ basis: 'estimated', amountMicros: 1500, coverage: 'full' })

    const settled = repo.settleAttempt({
      attemptId: first.id, receiptKey: 'rcpt-1', receiptCostMicros: 1200, settledAt: LATER, now: LATER,
    })
    expect(settled).toMatchObject({
      receiptCostMicros: 1200, receiptKey: 'rcpt-1', settledAt: LATER, reservedMicros: 0, revision: 2,
    })
    expect(settled.cost).toEqual({ basis: 'reported', amountMicros: 1200, coverage: 'full' })
    expect(settled.estimatedCostMicros).toBe(1500)

    const replayed = repo.settleAttempt({
      attemptId: first.id, receiptKey: 'rcpt-1', receiptCostMicros: 1200, settledAt: LATER, now: '2026-11-29T00:02:00.000Z',
    })
    expect(replayed).toEqual(settled)

    const retry = repo.recordRetry({
      ...attemptInput({ projectId, cost: { basis: 'estimated', amountMicros: 300, coverage: 'full' } }),
      retryOf: first.id,
    })
    expect(retry.retryOf).toBe(first.id)

    expect(repo.listProjectAttempts(projectId)).toHaveLength(2)
    expect(repo.summarizeProject(projectId)).toEqual({
      projectId, attempts: 2, reportedMicros: 1200, estimatedMicros: 300,
      reservedMicros: 0, unknownAttempts: 0, totalMicros: 1500, coverage: 'full',
    })
  })

  it('acceptance 2: charges and liabilities survive migration, results clear, restart, and a same-name recreate', () => {
    const { db, dbPath } = tempDb(MIGRATION_VERSIONS.filter(mv => mv.version < LEDGER_VERSION))
    const legacyProjectId = 'legacy-project'
    insertLegacyProject(db, { id: legacyProjectId, name: 'acme', createdAt: NOW })
    insertLegacyRow(db, 'runs', { id: 'legacy-run', project_id: legacyProjectId, status: 'completed', created_at: NOW })
    migrate(db)

    const repo = new ProjectLedgerRepository(db)
    const attempt = repo.recordAttempt(attemptInput({ projectId: legacyProjectId, reservedMicros: 500 }))

    // Clear run history, as POST /projects/:name/results/clear does: only the runs go.
    db.delete(runs).where(eq(runs.id, 'legacy-run')).run()
    expect(repo.readAttempt(attempt.id)).toMatchObject({ id: attempt.id })

    // Restart: close and reopen the same file.
    db.$client.close()
    const db2 = createClient(dbPath)
    try {
      migrate(db2)
      const repo2 = new ProjectLedgerRepository(db2)
      expect(repo2.readAttempt(attempt.id)).toMatchObject({ id: attempt.id })

      // Recreate a different project with the same name.
      db2.delete(projects).where(eq(projects.id, legacyProjectId)).run()
      const { projectId: newProjectId } = seedProject(db2, 'acme')
      expect(newProjectId).not.toBe(legacyProjectId)

      expect(repo2.listProjectAttempts(legacyProjectId)).toHaveLength(1)
      expect(repo2.summarizeProject(legacyProjectId)).toMatchObject({
        attempts: 1, estimatedMicros: 1500, reservedMicros: 500, totalMicros: 1500,
      })
      expect(repo2.listProjectAttempts(newProjectId)).toEqual([])
      expect(repo2.summarizeProject(newProjectId)).toMatchObject({ attempts: 0, totalMicros: 0 })
    } finally {
      db2.$client.close()
    }
  })

  it('acceptance 3: an unknown amount and a provider-confirmed zero read back distinctly', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    const { projectId } = seedProject(db)

    const unknown = repo.recordAttempt(attemptInput({
      projectId, cost: { basis: 'unknown', amountMicros: null, coverage: 'unknown' },
    }))
    const zero = repo.recordAttempt(attemptInput({
      projectId, cost: { basis: 'reported', amountMicros: 0, coverage: 'full' },
    }))

    expect(unknown.cost).toEqual({ basis: 'unknown', amountMicros: null, coverage: 'unknown' })
    expect(zero.cost).toEqual({ basis: 'reported', amountMicros: 0, coverage: 'full' })
    expect(zero.settledAt).toBe(NOW)
    expect(repo.readAttempt(unknown.id)?.cost).toEqual({ basis: 'unknown', amountMicros: null, coverage: 'unknown' })
    expect(repo.readAttempt(zero.id)?.cost).toEqual({ basis: 'reported', amountMicros: 0, coverage: 'full' })
  })

  it('stores install work with no project', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    repo.recordAttempt(attemptInput({ projectId: null, fundingSource: 'install' }))
    expect(repo.listProjectAttempts(null)).toHaveLength(1)
    expect(repo.summarizeProject(null)).toMatchObject({ attempts: 1, totalMicros: 1500 })
  })

  it('replays an identical record and conflicts on a different payload for the same id', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    const { projectId } = seedProject(db)
    const input = attemptInput({ projectId })

    const first = repo.recordAttempt(input)
    expect(repo.recordAttempt(input)).toEqual(first)
    expect(repo.listProjectAttempts(projectId)).toHaveLength(1)

    expect(() => repo.recordAttempt({
      ...input, cost: { basis: 'estimated', amountMicros: 999, coverage: 'full' },
    })).toThrow(ProjectLedgerAttemptConflict)
  })

  it('refuses a replayed receipt key on another attempt and a different key after settlement', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    const { projectId } = seedProject(db)
    const first = repo.recordAttempt(attemptInput({ projectId }))
    const second = repo.recordAttempt(attemptInput({ projectId }))
    repo.settleAttempt({ attemptId: first.id, receiptKey: 'rcpt-1', receiptCostMicros: 1200, settledAt: LATER, now: LATER })

    expect(() => repo.settleAttempt({
      attemptId: second.id, receiptKey: 'rcpt-1', receiptCostMicros: 1200, settledAt: LATER, now: LATER,
    })).toThrow(ProjectLedgerReceiptConflict)
    expect(() => repo.settleAttempt({
      attemptId: first.id, receiptKey: 'rcpt-2', receiptCostMicros: 1200, settledAt: LATER, now: LATER,
    })).toThrow(ProjectLedgerReceiptConflict)
  })

  it('settles an unknown attempt with its receipt', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    const { projectId } = seedProject(db)
    const unknown = repo.recordAttempt(attemptInput({
      projectId, cost: { basis: 'unknown', amountMicros: null, coverage: 'unknown' },
    }))
    const settled = repo.settleAttempt({
      attemptId: unknown.id, receiptKey: 'rcpt-9', receiptCostMicros: 700, settledAt: LATER, now: LATER,
    })
    expect(settled.cost).toEqual({ basis: 'reported', amountMicros: 700, coverage: 'full' })
    expect(repo.summarizeProject(projectId)).toMatchObject({ reportedMicros: 700, unknownAttempts: 0 })
  })

  it('replay 1: an unknown record replayed after settlement returns the settled row with unchanged totals', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    const { projectId } = seedProject(db)
    const input = attemptInput({
      projectId, cost: { basis: 'unknown', amountMicros: null, coverage: 'unknown' },
    })
    const recorded = repo.recordAttempt(input)
    expect(recorded.cost).toEqual({ basis: 'unknown', amountMicros: null, coverage: 'unknown' })

    const settled = repo.settleAttempt({
      attemptId: recorded.id, receiptKey: 'rcpt-7', receiptCostMicros: 700, settledAt: LATER, now: LATER,
    })
    expect(settled).toMatchObject({ revision: 2, receiptCostMicros: 700, receiptKey: 'rcpt-7', reservedMicros: 0 })
    expect(settled.cost).toEqual({ basis: 'reported', amountMicros: 700, coverage: 'full' })

    const totalsBefore = repo.summarizeProject(projectId)
    const replayed = repo.recordAttempt(input)
    expect(replayed).toEqual(settled)
    expect(replayed).toMatchObject({ revision: 2, receiptCostMicros: 700, reservedMicros: 0 })
    expect(repo.summarizeProject(projectId)).toEqual(totalsBefore)
  })

  it('replay 2: a receipt replay is a no-op for the same key and amount and a conflict for the same key with a different amount', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    const { projectId } = seedProject(db)
    const first = repo.recordAttempt(attemptInput({ projectId }))
    const settled = repo.settleAttempt({
      attemptId: first.id, receiptKey: 'rcpt-1', receiptCostMicros: 1200, settledAt: LATER, now: LATER,
    })

    const replayed = repo.settleAttempt({
      attemptId: first.id, receiptKey: 'rcpt-1', receiptCostMicros: 1200, settledAt: LATER, now: '2026-11-29T00:02:00.000Z',
    })
    expect(replayed).toEqual(settled)

    const totalsBefore = repo.summarizeProject(projectId)
    expect(() => repo.settleAttempt({
      attemptId: first.id, receiptKey: 'rcpt-1', receiptCostMicros: 1300, settledAt: LATER, now: '2026-11-29T00:03:00.000Z',
    })).toThrow(ProjectLedgerReceiptConflict)
    expect(repo.readAttempt(first.id)).toMatchObject({ receiptCostMicros: 1200, receiptKey: 'rcpt-1' })
    expect(repo.summarizeProject(projectId)).toEqual(totalsBefore)
  })

  it('replay 3: a recorded attempt replays after its project is deleted, and new attempts for the deleted project still fail', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    const { projectId } = seedProject(db)
    const input = attemptInput({ projectId })
    const recorded = repo.recordAttempt(input)
    const totalsBefore = repo.summarizeProject(projectId)

    db.delete(projects).where(eq(projects.id, projectId)).run()

    const replayed = repo.recordAttempt(input)
    expect(replayed).toEqual(recorded)
    expect(replayed.projectId).toBe(projectId)
    expect(repo.listProjectAttempts(projectId)).toHaveLength(1)
    expect(repo.summarizeProject(projectId)).toEqual(totalsBefore)

    expect(() => repo.recordAttempt(attemptInput({ projectId }))).toThrow(/unknown project/i)
    expect(repo.listProjectAttempts(projectId)).toHaveLength(1)
  })

  it('refuses retries of retries, cross-project retries, and retries of unknown attempts', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    const { projectId } = seedProject(db)
    const { projectId: otherProjectId } = seedProject(db, 'other')
    const first = repo.recordAttempt(attemptInput({ projectId }))
    const retry = repo.recordRetry({ ...attemptInput({ projectId }), retryOf: first.id })

    expect(() => repo.recordRetry({ ...attemptInput({ projectId }), retryOf: retry.id })).toThrow(/never retried/i)
    expect(() => repo.recordRetry({ ...attemptInput({ projectId: otherProjectId }), retryOf: first.id })).toThrow(/same project/i)
    expect(() => repo.recordRetry({ ...attemptInput({ projectId }), retryOf: 'no-such-attempt' })).toThrow(/unknown attempt/i)
  })

  it('refuses records against unknown projects and reported records with a reservation', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    const { projectId } = seedProject(db)
    expect(() => repo.recordAttempt(attemptInput({ projectId: 'no-such-project' }))).toThrow(/unknown project/i)
    expect(() => repo.recordAttempt(attemptInput({
      projectId, cost: { basis: 'reported', amountMicros: 100, coverage: 'full' }, reservedMicros: 50,
    }))).toThrow(/no reservation/i)
  })

  it('releases a reservation once, and settling consumes it', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    const { projectId } = seedProject(db)

    const held = repo.recordAttempt(attemptInput({ projectId, reservedMicros: 500 }))
    const released = repo.releaseReservation({ attemptId: held.id, now: '2026-11-29T00:02:00.000Z' })
    expect(released).toMatchObject({ reservedMicros: 0, revision: 2 })
    expect(repo.releaseReservation({ attemptId: held.id, now: '2026-11-29T00:03:00.000Z' }).revision).toBe(2)

    const held2 = repo.recordAttempt(attemptInput({ projectId, reservedMicros: 700 }))
    const settled = repo.settleAttempt({
      attemptId: held2.id, receiptKey: 'rcpt-2', receiptCostMicros: 100, settledAt: LATER, now: LATER,
    })
    expect(settled.reservedMicros).toBe(0)
    expect(repo.summarizeProject(projectId)).toMatchObject({ reservedMicros: 0 })
  })

  it('summarizes the epic release acceptance: $42 reported + $8 estimated + $6 reserved reads $50 used', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    const { projectId } = seedProject(db)
    repo.recordAttempt(attemptInput({
      projectId, cost: { basis: 'reported', amountMicros: 42_000_000, coverage: 'full' },
    }))
    repo.recordAttempt(attemptInput({
      projectId, cost: { basis: 'estimated', amountMicros: 8_000_000, coverage: 'full' }, reservedMicros: 6_000_000,
    }))
    repo.recordAttempt(attemptInput({
      projectId, cost: { basis: 'unknown', amountMicros: null, coverage: 'unknown' },
    }))
    expect(repo.summarizeProject(projectId)).toEqual({
      projectId, attempts: 3, reportedMicros: 42_000_000, estimatedMicros: 8_000_000,
      reservedMicros: 6_000_000, unknownAttempts: 1, totalMicros: 50_000_000, coverage: 'partial',
    })
  })

  it('indexes the ledger by project and retry, and the receipt key uniquely where set', () => {
    const { db } = tempDb()
    const indexes = (db.all(sql.raw("SELECT name, sql FROM sqlite_master WHERE type = 'index' AND tbl_name = 'project_ledger_attempts'")) as Array<{ name: string; sql: string | null }>)
    const names = indexes.map(row => row.name)
    expect(names).toEqual(expect.arrayContaining([
      'idx_project_ledger_attempts_project',
      'idx_project_ledger_attempts_retry',
      'idx_project_ledger_attempts_receipt_key',
    ]))
    expect(indexes.find(row => row.name === 'idx_project_ledger_attempts_receipt_key')?.sql)
      .toContain('WHERE receipt_key IS NOT NULL')

    const indexColumns = (name: string): string[] =>
      (db.all(sql.raw(`PRAGMA index_info('${name}')`)) as Array<{ name: string }>).map(row => row.name)
    expect(indexColumns('idx_project_ledger_attempts_project')).toEqual(['project_id'])
    expect(indexColumns('idx_project_ledger_attempts_retry')).toEqual(['retry_of'])
    expect(indexColumns('idx_project_ledger_attempts_receipt_key')).toEqual(['receipt_key'])
  })
})

// v227 preserves the record as created (arberx 2 Dec follow-up): a replay is
// compared against the original cost basis, coverage and reservation, never
// against the row as settled — settlement overwrites the basis/coverage and
// consumes the reservation. `project-budget` funding requires a project, and
// attempt history orders by the instant each timestamp denotes.

const ORIGINALS_VERSION = 227

describe('project ledger originals (v227)', () => {
  it('is the newest migration version', () => {
    expect(MIGRATION_VERSIONS.find(mv => mv.version === ORIGINALS_VERSION)?.name).toBe('project-ledger-originals')
  })

  it('upgrades a v226 database, backfilling the original record', () => {
    const { db } = tempDb(MIGRATION_VERSIONS.filter(mv => mv.version < ORIGINALS_VERSION))
    const projectId = 'upgrade-project'
    // v226-shaped rows, seeded raw: the v227 repository cannot write them,
    // because its insert names columns the v226 table does not have yet.
    insertLegacyRow(db, 'project_ledger_attempts', {
      id: 'upgrade-estimated', project_id: projectId, funding_source: 'project-budget', feature: 'sweep',
      trigger: 'manual', provider: 'claude', model: 'claude-sonnet-4-6', attempted_at: NOW, units: UNITS,
      currency: 'USD', price_source: 'default', cost_basis: 'estimated', cost_coverage: 'partial',
      estimated_cost_micros: 1500, receipt_cost_micros: null, receipt_key: null, settled_at: null,
      reserved_micros: 500, retry_of: null, revision: 1, created_at: NOW, updated_at: NOW,
    })
    insertLegacyRow(db, 'project_ledger_attempts', {
      id: 'upgrade-unknown-settled', project_id: projectId, funding_source: 'project-budget', feature: 'sweep',
      trigger: 'manual', provider: 'claude', model: 'claude-sonnet-4-6', attempted_at: NOW, units: UNITS,
      currency: 'USD', price_source: 'default', cost_basis: 'reported', cost_coverage: 'full',
      estimated_cost_micros: null, receipt_cost_micros: 700, receipt_key: 'rcpt-7', settled_at: LATER,
      reserved_micros: 0, retry_of: null, revision: 2, created_at: NOW, updated_at: LATER,
    })
    insertLegacyRow(db, 'project_ledger_attempts', {
      id: 'upgrade-reported-zero', project_id: projectId, funding_source: 'project-budget', feature: 'sweep',
      trigger: 'manual', provider: 'claude', model: 'claude-sonnet-4-6', attempted_at: NOW, units: UNITS,
      currency: 'USD', price_source: 'default', cost_basis: 'reported', cost_coverage: 'full',
      estimated_cost_micros: null, receipt_cost_micros: 0, receipt_key: null, settled_at: NOW,
      reserved_micros: 0, retry_of: null, revision: 1, created_at: NOW, updated_at: NOW,
    })

    migrate(db)

    const rows = db.select().from(projectLedgerAttempts).all()
    const byId = new Map(rows.map(row => [row.id, row]))
    // The creation basis is recovered exactly: a receipt key means the row
    // settled after recording, a receipt with no key was reported at creation.
    expect(byId.get('upgrade-estimated')).toMatchObject({
      originalCostBasis: 'estimated', originalCostCoverage: 'partial', originalReservedMicros: 500,
    })
    // Coverage of an already-settled row cannot be recovered (settlement
    // overwrote it to full), so the backfill takes the current value; the
    // basis and reservation are exact.
    expect(byId.get('upgrade-unknown-settled')).toMatchObject({
      originalCostBasis: 'unknown', originalCostCoverage: 'full', originalReservedMicros: 0,
    })
    expect(byId.get('upgrade-reported-zero')).toMatchObject({
      originalCostBasis: 'reported', originalCostCoverage: 'full', originalReservedMicros: 0,
    })
  })

  it('replay 4: a hold replayed with a different reservation conflicts, and an identical replay after settlement still succeeds', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    const { projectId } = seedProject(db)
    const input = attemptInput({ projectId, reservedMicros: 100 })
    const recorded = repo.recordAttempt(input)
    expect(recorded.reservedMicros).toBe(100)

    const totalsBefore = repo.summarizeProject(projectId)
    expect(() => repo.recordAttempt({ ...input, reservedMicros: 900 })).toThrow(ProjectLedgerAttemptConflict)
    expect(repo.readAttempt(recorded.id)).toMatchObject({ reservedMicros: 100, revision: 1 })
    expect(repo.summarizeProject(projectId)).toEqual(totalsBefore)

    const settled = repo.settleAttempt({
      attemptId: recorded.id, receiptKey: 'rcpt-4', receiptCostMicros: 80, settledAt: LATER, now: LATER,
    })
    expect(settled).toMatchObject({ reservedMicros: 0, revision: 2 })
    // The identical replay still succeeds after settlement: the comparison
    // reads the preserved original reservation, not the consumed one.
    expect(repo.recordAttempt(input)).toEqual(settled)
    expect(repo.summarizeProject(projectId)).toMatchObject({ reservedMicros: 0, reportedMicros: 80 })
  })

  it('replay 5: a reported zero replayed as unknown conflicts', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    const { projectId } = seedProject(db)
    const recorded = repo.recordAttempt(attemptInput({
      projectId, cost: { basis: 'reported', amountMicros: 0, coverage: 'full' },
    }))
    expect(recorded.cost).toEqual({ basis: 'reported', amountMicros: 0, coverage: 'full' })

    const totalsBefore = repo.summarizeProject(projectId)
    expect(() => repo.recordAttempt(attemptInput({
      projectId, id: recorded.id, cost: { basis: 'unknown', amountMicros: null, coverage: 'unknown' },
    }))).toThrow(ProjectLedgerAttemptConflict)
    expect(repo.readAttempt(recorded.id)).toMatchObject({ receiptCostMicros: 0, revision: 1 })
    expect(repo.summarizeProject(projectId)).toEqual(totalsBefore)
  })

  it('replay 6: an unknown attempt settled at 1,200 rejects a replay claiming 1,200 was reported at creation', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    const { projectId } = seedProject(db)
    const input = attemptInput({
      projectId, cost: { basis: 'unknown', amountMicros: null, coverage: 'unknown' },
    })
    const recorded = repo.recordAttempt(input)

    const settled = repo.settleAttempt({
      attemptId: recorded.id, receiptKey: 'rcpt-6', receiptCostMicros: 1200, settledAt: LATER, now: LATER,
    })
    expect(settled.cost).toEqual({ basis: 'reported', amountMicros: 1200, coverage: 'full' })

    const totalsBefore = repo.summarizeProject(projectId)
    expect(() => repo.recordAttempt(attemptInput({
      projectId, id: recorded.id, cost: { basis: 'reported', amountMicros: 1200, coverage: 'full' },
    }))).toThrow(ProjectLedgerAttemptConflict)
    expect(repo.readAttempt(recorded.id)).toMatchObject({ receiptCostMicros: 1200, revision: 2 })
    expect(repo.summarizeProject(projectId)).toEqual(totalsBefore)

    // The identical unknown replay still returns the settled row.
    expect(repo.recordAttempt(input)).toEqual(settled)
  })

  it('refuses project-budget charges with no project', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    expect(() => repo.recordAttempt(attemptInput({ projectId: null, fundingSource: 'project-budget' })))
      .toThrow(/project-budget.*requires a project/i)
    expect(repo.listProjectAttempts(null)).toEqual([])
  })

  it('orders attempt history by instant, not by timestamp spelling', () => {
    const { db } = tempDb()
    const repo = new ProjectLedgerRepository(db)
    const { projectId } = seedProject(db)
    // Same date: 13:00Z is the earlier instant, but its spelling sorts after
    // 09:00-05:00 (14:00Z). Recorded in the wrong order on purpose: the list
    // must still come back by instant.
    const later = repo.recordAttempt(attemptInput({ projectId, attemptedAt: '2026-11-29T09:00:00.000-05:00' }))
    const earlier = repo.recordAttempt(attemptInput({ projectId, attemptedAt: '2026-11-29T13:00:00.000Z' }))
    expect(repo.listProjectAttempts(projectId).map(attempt => attempt.id)).toEqual([earlier.id, later.id])
  })
})
