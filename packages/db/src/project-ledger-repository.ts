import {
  CostBases,
  ProjectLedgerCostCoverages,
  ProjectLedgerFundingSources,
  projectLedgerCostSchema,
  type ProjectLedgerAttempt,
  type ProjectLedgerCost,
  type ProjectLedgerFeature,
  type ProjectLedgerFundingSource,
  type ProjectLedgerSummary,
  type ProviderUsage,
  type RunTrigger,
} from '@canonry/canonry-contracts'
import { isDeepStrictEqual } from 'node:util'
import { asc, eq, isNull, sql } from 'drizzle-orm'
import type { DatabaseClient } from './client.js'
import { projectLedgerAttempts, projects } from './schema.js'

type LedgerTx = Pick<DatabaseClient, 'select' | 'insert' | 'update'>
type LedgerRow = typeof projectLedgerAttempts.$inferSelect

export class ProjectLedgerAttemptConflict extends Error {
  constructor(id: string) {
    super(`Project ledger attempt ${id} already exists with a different payload`)
    this.name = 'ProjectLedgerAttemptConflict'
  }
}

export class ProjectLedgerReceiptConflict extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProjectLedgerReceiptConflict'
  }
}

export interface RecordProjectLedgerAttemptInput {
  /** Caller-supplied identity: recording the same id twice is a replay, not a second attempt. */
  id: string
  /** Null for install work with no project. Validated to exist on write. */
  projectId: string | null
  fundingSource: ProjectLedgerFundingSource
  feature: ProjectLedgerFeature
  trigger: RunTrigger
  provider: string
  model: string
  attemptedAt: string
  units: ProviderUsage
  priceSource: 'default' | 'override' | null
  /** `reported` records an already-settled attempt; `estimated` and `unknown` record an open one. */
  cost: ProjectLedgerCost
  /** Outstanding hold this attempt carries; must be 0 on a reported record. */
  reservedMicros?: number
  now: string
}

export interface RecordProjectLedgerRetryInput extends RecordProjectLedgerAttemptInput {
  /** The first attempt this one retries. Must exist, belong to the same project, and not itself be a retry. */
  retryOf: string
}

export interface SettleProjectLedgerAttemptInput {
  attemptId: string
  /** The provider's receipt identity; replaying the same key is a no-op. */
  receiptKey: string
  receiptCostMicros: number
  settledAt: string
  now: string
}

function requireNonEmpty(value: string, label: string): void {
  if (typeof value !== 'string' || value.trim().length === 0) throw new Error(`Project ledger ${label} must be a non-empty string`)
}

function requireIsoTimestamp(value: string, label: string): void {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) throw new Error(`Project ledger ${label} must be an ISO 8601 timestamp`)
}

function requireNonNegativeInt(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Project ledger ${label} must be a non-negative integer`)
}

function requireProject(tx: LedgerTx, projectId: string): void {
  const project = tx.select({ id: projects.id }).from(projects).where(eq(projects.id, projectId)).get()
  if (!project) throw new Error(`Project ledger attempt references an unknown project: ${projectId}`)
}

/** The current cost state of a stored row: the receipt after settlement, the estimate before it, unknown when neither exists. */
function rowCost(row: LedgerRow): ProjectLedgerCost {
  if (row.receiptCostMicros !== null) {
    return { basis: CostBases.reported, amountMicros: row.receiptCostMicros, coverage: row.costCoverage }
  }
  if (row.estimatedCostMicros !== null) {
    return { basis: CostBases.estimated, amountMicros: row.estimatedCostMicros, coverage: row.costCoverage }
  }
  return { basis: CostBases.unknown, amountMicros: null, coverage: ProjectLedgerCostCoverages.unknown }
}

function toAttemptDto(row: LedgerRow): ProjectLedgerAttempt {
  return {
    id: row.id,
    projectId: row.projectId,
    fundingSource: row.fundingSource,
    feature: row.feature,
    trigger: row.trigger,
    provider: row.provider,
    model: row.model,
    attemptedAt: row.attemptedAt,
    units: row.units,
    currency: row.currency,
    priceSource: row.priceSource,
    cost: rowCost(row),
    estimatedCostMicros: row.estimatedCostMicros,
    receiptCostMicros: row.receiptCostMicros,
    receiptKey: row.receiptKey,
    settledAt: row.settledAt,
    reservedMicros: row.reservedMicros,
    retryOf: row.retryOf,
    revision: row.revision,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

/**
 * Whether a stored row is the replay of this record input. The comparison
 * runs against the record as created — the original cost basis, coverage and
 * reservation preserved at record time — never against the row as settled:
 * settlement overwrites the basis/coverage and consumes the reservation, so
 * a replay that differs from the original (a 100-micro hold replayed as 900,
 * an unknown replay of a reported zero, a reported replay of an originally
 * unknown attempt) must conflict even when the settled row happens to carry
 * the same amount. An identical replay after settlement still returns the
 * settled row unchanged, with the same revision, charge and reservation
 * balance. The estimate and the creation-time receipt are already preserved
 * (`estimatedCostMicros` is never overwritten; a creation-time receipt is
 * never re-settled), so only the basis, coverage and reservation need their
 * own original columns.
 */
function isSameRecord(row: LedgerRow, input: RecordProjectLedgerAttemptInput, retryOf: string | null): boolean {
  if (row.projectId !== input.projectId
    || row.fundingSource !== input.fundingSource
    || row.feature !== input.feature
    || row.trigger !== input.trigger
    || row.provider !== input.provider
    || row.model !== input.model
    || row.attemptedAt !== input.attemptedAt
    || !isDeepStrictEqual(row.units, input.units)
    || row.priceSource !== input.priceSource
    || row.retryOf !== retryOf) return false
  if (row.originalCostBasis !== input.cost.basis
    || row.originalCostCoverage !== input.cost.coverage
    || row.originalReservedMicros !== (input.reservedMicros ?? 0)) return false
  if (input.cost.basis === CostBases.unknown) return true
  if (input.cost.basis === CostBases.estimated) return row.estimatedCostMicros === input.cost.amountMicros
  return row.receiptCostMicros === input.cost.amountMicros
}

/** Synchronous transactional storage; no provider or other asynchronous I/O belongs in these methods. */
export class ProjectLedgerRepository {
  constructor(private readonly db: DatabaseClient) {}

  recordAttempt(input: RecordProjectLedgerAttemptInput): ProjectLedgerAttempt {
    return this.record(input, null)
  }

  recordRetry(input: RecordProjectLedgerRetryInput): ProjectLedgerAttempt {
    return this.db.transaction(tx => {
      const first = tx.select().from(projectLedgerAttempts).where(eq(projectLedgerAttempts.id, input.retryOf)).get()
      if (!first) throw new Error(`Project ledger retry references an unknown attempt: ${input.retryOf}`)
      if (first.retryOf !== null) throw new Error('Project ledger retries are never retried')
      if (first.projectId !== input.projectId) throw new Error('Project ledger retry must belong to the same project as its first attempt')
      return this.recordIn(tx, input, input.retryOf)
    }, { behavior: 'immediate' })
  }

  private record(input: RecordProjectLedgerAttemptInput, retryOf: string | null): ProjectLedgerAttempt {
    return this.db.transaction(tx => this.recordIn(tx, input, retryOf), { behavior: 'immediate' })
  }

  private recordIn(tx: LedgerTx, input: RecordProjectLedgerAttemptInput, retryOf: string | null): ProjectLedgerAttempt {
    requireNonEmpty(input.id, 'attempt id')
    requireNonEmpty(input.provider, 'provider')
    requireNonEmpty(input.model, 'model')
    requireIsoTimestamp(input.attemptedAt, 'attemptedAt')
    requireIsoTimestamp(input.now, 'now')
    const cost = projectLedgerCostSchema.parse(input.cost)
    const reservedMicros = input.reservedMicros ?? 0
    requireNonNegativeInt(reservedMicros, 'reservedMicros')
    if (cost.basis === CostBases.reported && reservedMicros !== 0) {
      throw new Error('A reported project ledger attempt carries no reservation')
    }

    // A replay is answered from the durable row before any project check, so
    // a recorded attempt still replays after its project is deleted; only a
    // genuinely new attempt for a deleted project is refused below. The same
    // order applies to the funding check: a replay of a row recorded before
    // this rule still returns the row; only a new unattributed charge is
    // refused.
    const existing = tx.select().from(projectLedgerAttempts).where(eq(projectLedgerAttempts.id, input.id)).get()
    if (existing) {
      if (isSameRecord(existing, input, retryOf)) return toAttemptDto(existing)
      throw new ProjectLedgerAttemptConflict(input.id)
    }
    if (input.fundingSource === ProjectLedgerFundingSources['project-budget'] && input.projectId === null) {
      throw new Error('Project ledger project-budget funding requires a project')
    }
    if (input.projectId !== null) requireProject(tx, input.projectId)

    const row = tx.insert(projectLedgerAttempts).values({
      id: input.id,
      projectId: input.projectId,
      fundingSource: input.fundingSource,
      feature: input.feature,
      trigger: input.trigger,
      provider: input.provider,
      model: input.model,
      attemptedAt: input.attemptedAt,
      units: input.units,
      currency: 'USD',
      priceSource: input.priceSource,
      costBasis: cost.basis,
      costCoverage: cost.coverage,
      estimatedCostMicros: cost.basis === CostBases.estimated ? cost.amountMicros : null,
      receiptCostMicros: cost.basis === CostBases.reported ? cost.amountMicros : null,
      receiptKey: null,
      settledAt: cost.basis === CostBases.reported ? input.now : null,
      reservedMicros,
      // The record as created, preserved independently of settlement: the
      // replay comparison in isSameRecord reads these, never the settled row.
      originalCostBasis: cost.basis,
      originalCostCoverage: cost.coverage,
      originalReservedMicros: reservedMicros,
      retryOf,
      revision: 1,
      createdAt: input.now,
      updatedAt: input.now,
    }).returning().get()
    return toAttemptDto(row)
  }

  /**
   * Settle an attempt with its provider receipt. The receipt supersedes the
   * estimate and consumes the reservation. Replaying the same receipt key is
   * a no-op; settling with a different key after settlement, or the same key
   * on another attempt, is a conflict.
   */
  settleAttempt(input: SettleProjectLedgerAttemptInput): ProjectLedgerAttempt {
    requireNonEmpty(input.attemptId, 'attempt id')
    requireNonEmpty(input.receiptKey, 'receipt key')
    requireNonNegativeInt(input.receiptCostMicros, 'receiptCostMicros')
    requireIsoTimestamp(input.settledAt, 'settledAt')
    requireIsoTimestamp(input.now, 'now')
    return this.db.transaction(tx => {
      const row = tx.select().from(projectLedgerAttempts).where(eq(projectLedgerAttempts.id, input.attemptId)).get()
      if (!row) throw new Error(`Project ledger attempt not found: ${input.attemptId}`)
      if (row.receiptCostMicros !== null) {
        if (row.receiptKey === input.receiptKey) {
          if (row.receiptCostMicros !== input.receiptCostMicros) {
            throw new ProjectLedgerReceiptConflict(`Receipt ${input.receiptKey} for project ledger attempt ${input.attemptId} was already settled at a different amount`)
          }
          return toAttemptDto(row)
        }
        throw new ProjectLedgerReceiptConflict(`Project ledger attempt ${input.attemptId} is already settled under a different receipt`)
      }
      try {
        const settled = tx.update(projectLedgerAttempts).set({
          receiptCostMicros: input.receiptCostMicros,
          receiptKey: input.receiptKey,
          settledAt: input.settledAt,
          costBasis: CostBases.reported,
          // A receipt is the provider's final charge for the attempt, so it
          // covers the whole attempt even when the estimate was partial.
          costCoverage: ProjectLedgerCostCoverages.full,
          reservedMicros: 0,
          revision: row.revision + 1,
          updatedAt: input.now,
        }).where(eq(projectLedgerAttempts.id, input.attemptId)).returning().get()
        return toAttemptDto(settled)
      } catch (error) {
        if (error instanceof Error && /UNIQUE constraint failed.*receipt_key/i.test(error.message)) {
          throw new ProjectLedgerReceiptConflict(`Receipt ${input.receiptKey} is already settled on another project ledger attempt`)
        }
        throw error
      }
    }, { behavior: 'immediate' })
  }

  /** Release an attempt's outstanding reservation. A settled attempt holds none, so releasing it changes nothing. */
  releaseReservation(input: { attemptId: string; now: string }): ProjectLedgerAttempt {
    requireNonEmpty(input.attemptId, 'attempt id')
    requireIsoTimestamp(input.now, 'now')
    return this.db.transaction(tx => {
      const row = tx.select().from(projectLedgerAttempts).where(eq(projectLedgerAttempts.id, input.attemptId)).get()
      if (!row) throw new Error(`Project ledger attempt not found: ${input.attemptId}`)
      if (row.reservedMicros === 0) return toAttemptDto(row)
      const released = tx.update(projectLedgerAttempts).set({
        reservedMicros: 0, revision: row.revision + 1, updatedAt: input.now,
      }).where(eq(projectLedgerAttempts.id, input.attemptId)).returning().get()
      return toAttemptDto(released)
    }, { behavior: 'immediate' })
  }

  readAttempt(attemptId: string): ProjectLedgerAttempt | undefined {
    const row = this.db.select().from(projectLedgerAttempts).where(eq(projectLedgerAttempts.id, attemptId)).get()
    return row ? toAttemptDto(row) : undefined
  }

  /**
   * Attempts in the order they were attempted, by the instant each denotes.
   * The stored timestamps are text, so a plain string sort would order a
   * `09:00-05:00` attempt before a `13:00Z` one on the same date even though
   * the first denotes the later moment (14:00Z); `datetime()` normalizes
   * each timestamp to UTC before comparing. Reads by immutable project id,
   * so a deleted project's rows stay readable.
   */
  listProjectAttempts(projectId: string | null): ProjectLedgerAttempt[] {
    return this.db.select().from(projectLedgerAttempts)
      .where(projectId === null ? isNull(projectLedgerAttempts.projectId) : eq(projectLedgerAttempts.projectId, projectId))
      .orderBy(sql`datetime(${projectLedgerAttempts.attemptedAt})`, asc(projectLedgerAttempts.id))
      .all().map(toAttemptDto)
  }

  /**
   * What a project has spent, reserved, and left unknown. `totalMicros` is
   * the used figure: settled receipts plus unsettled estimates — the estimate
   * a receipt superseded never counts twice, and a reservation is a liability,
   * not spend. Reads by immutable project id, so a deleted project's summary
   * stays readable and a project recreated under the same name starts at zero.
   */
  summarizeProject(projectId: string | null): ProjectLedgerSummary {
    const row = this.db.select({
      attempts: sql<number>`count(*)`,
      reported: sql<number>`coalesce(sum(${projectLedgerAttempts.receiptCostMicros}), 0)`,
      estimated: sql<number>`coalesce(sum(CASE WHEN ${projectLedgerAttempts.receiptCostMicros} IS NULL THEN ${projectLedgerAttempts.estimatedCostMicros} ELSE 0 END), 0)`,
      reserved: sql<number>`coalesce(sum(${projectLedgerAttempts.reservedMicros}), 0)`,
      unknownAttempts: sql<number>`coalesce(sum(CASE WHEN ${projectLedgerAttempts.costBasis} = ${CostBases.unknown} THEN 1 ELSE 0 END), 0)`,
      partialAttempts: sql<number>`coalesce(sum(CASE WHEN ${projectLedgerAttempts.costCoverage} = ${ProjectLedgerCostCoverages.partial} THEN 1 ELSE 0 END), 0)`,
    }).from(projectLedgerAttempts)
      .where(projectId === null ? isNull(projectLedgerAttempts.projectId) : eq(projectLedgerAttempts.projectId, projectId))
      .get()!
    const coverage = row.attempts === 0
      ? ProjectLedgerCostCoverages.full
      : row.unknownAttempts === row.attempts
        ? ProjectLedgerCostCoverages.unknown
        : row.unknownAttempts > 0 || row.partialAttempts > 0
          ? ProjectLedgerCostCoverages.partial
          : ProjectLedgerCostCoverages.full
    return {
      projectId,
      attempts: row.attempts,
      reportedMicros: row.reported,
      estimatedMicros: row.estimated,
      reservedMicros: row.reserved,
      unknownAttempts: row.unknownAttempts,
      totalMicros: row.reported + row.estimated,
      coverage,
    }
  }
}
