import { describe, expect, it } from 'vitest'
import { CostBases } from '../src/answer-evidence.js'
import {
  ProjectLedgerCostCoverages,
  ProjectLedgerFeatures,
  ProjectLedgerFundingSources,
  projectLedgerAttemptSchema,
  projectLedgerCostSchema,
  projectLedgerSummarySchema,
} from '../src/project-ledger.js'
import { RunTriggers } from '../src/run.js'

// The DTO refines are the ledger's money invariants: an unknown cost is null
// (never a zero that would read as a real charge), a receipt is the only
// thing that settles an attempt, and settling consumes the reservation. Each
// case below is a producer mistake that would otherwise corrupt the books
// silently; the schema is the boundary that refuses it.

const BASE_COST = {
  basis: CostBases.estimated,
  amountMicros: 1500,
  coverage: ProjectLedgerCostCoverages.full,
} as const

const BASE_ATTEMPT = {
  id: 'attempt-1',
  projectId: 'project-1',
  fundingSource: ProjectLedgerFundingSources['project-budget'],
  feature: ProjectLedgerFeatures.sweep,
  trigger: RunTriggers.manual,
  provider: 'claude',
  model: 'claude-sonnet-4-6',
  attemptedAt: '2026-11-29T00:00:00.000Z',
  units: { inputTokens: 100, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 50, searchCount: 0 },
  currency: 'USD' as const,
  priceSource: 'default' as const,
  cost: BASE_COST,
  estimatedCostMicros: 1500,
  receiptCostMicros: null,
  receiptKey: null,
  settledAt: null,
  reservedMicros: 0,
  retryOf: null,
  revision: 1,
  createdAt: '2026-11-29T00:00:00.000Z',
  updatedAt: '2026-11-29T00:00:00.000Z',
}

describe('project ledger cost', () => {
  it('accepts an estimated cost with a full amount', () => {
    expect(projectLedgerCostSchema.parse(BASE_COST)).toEqual(BASE_COST)
  })

  it('accepts a provider-confirmed zero as a reported amount of 0', () => {
    expect(projectLedgerCostSchema.parse({
      basis: CostBases.reported, amountMicros: 0, coverage: ProjectLedgerCostCoverages.full,
    })).toEqual({ basis: 'reported', amountMicros: 0, coverage: 'full' })
  })

  it('accepts an unknown cost only with a null amount and unknown coverage', () => {
    expect(projectLedgerCostSchema.parse({
      basis: CostBases.unknown, amountMicros: null, coverage: ProjectLedgerCostCoverages.unknown,
    })).toEqual({ basis: 'unknown', amountMicros: null, coverage: 'unknown' })
  })

  it('rejects an unknown cost that carries an amount', () => {
    expect(() => projectLedgerCostSchema.parse({
      basis: CostBases.unknown, amountMicros: 0, coverage: ProjectLedgerCostCoverages.unknown,
    })).toThrow(/unknown cost has no amount/i)
  })

  it('rejects an unknown cost that claims coverage', () => {
    expect(() => projectLedgerCostSchema.parse({
      basis: CostBases.unknown, amountMicros: null, coverage: ProjectLedgerCostCoverages.full,
    })).toThrow(/unknown coverage/i)
  })

  it('rejects a reported or estimated cost with no amount', () => {
    expect(() => projectLedgerCostSchema.parse({
      basis: CostBases.reported, amountMicros: null, coverage: ProjectLedgerCostCoverages.full,
    })).toThrow(/always has one/i)
    expect(() => projectLedgerCostSchema.parse({
      basis: CostBases.estimated, amountMicros: null, coverage: ProjectLedgerCostCoverages.full,
    })).toThrow(/always has one/i)
  })
})

describe('project ledger attempt', () => {
  it('accepts an unsettled estimate', () => {
    expect(projectLedgerAttemptSchema.parse(BASE_ATTEMPT)).toEqual(BASE_ATTEMPT)
  })

  it('accepts a settled attempt whose reported cost is the receipt', () => {
    const settled = {
      ...BASE_ATTEMPT,
      cost: { basis: CostBases.reported, amountMicros: 1200, coverage: ProjectLedgerCostCoverages.full },
      receiptCostMicros: 1200,
      receiptKey: 'rcpt-1',
      settledAt: '2026-11-29T00:01:00.000Z',
      revision: 2,
    }
    expect(projectLedgerAttemptSchema.parse(settled)).toEqual(settled)
  })

  it('rejects a receipt with no settlement time', () => {
    expect(() => projectLedgerAttemptSchema.parse({ ...BASE_ATTEMPT, receiptCostMicros: 1200, receiptKey: 'rcpt-1' }))
      .toThrow(/settles the attempt/i)
  })

  it('rejects a receipt whose amount differs from the reported cost', () => {
    expect(() => projectLedgerAttemptSchema.parse({
      ...BASE_ATTEMPT,
      cost: { basis: CostBases.reported, amountMicros: 1100, coverage: ProjectLedgerCostCoverages.full },
      receiptCostMicros: 1200,
      receiptKey: 'rcpt-1',
      settledAt: '2026-11-29T00:01:00.000Z',
    })).toThrow(/settles the attempt/i)
  })

  it('rejects a settled attempt that still carries a reservation', () => {
    expect(() => projectLedgerAttemptSchema.parse({
      ...BASE_ATTEMPT,
      cost: { basis: CostBases.reported, amountMicros: 1200, coverage: ProjectLedgerCostCoverages.full },
      receiptCostMicros: 1200,
      receiptKey: 'rcpt-1',
      settledAt: '2026-11-29T00:01:00.000Z',
      reservedMicros: 500,
    })).toThrow(/consumes its reservation/i)
  })
})

describe('project ledger summary', () => {
  it('accepts the epic release-acceptance figures: $42 reported + $8 estimated + $6 reserved reads $50 used', () => {
    expect(projectLedgerSummarySchema.parse({
      projectId: 'project-1',
      attempts: 3,
      reportedMicros: 42_000_000,
      estimatedMicros: 8_000_000,
      reservedMicros: 6_000_000,
      unknownAttempts: 0,
      totalMicros: 50_000_000,
      coverage: ProjectLedgerCostCoverages.full,
    })).toMatchObject({ totalMicros: 50_000_000, reservedMicros: 6_000_000 })
  })
})
